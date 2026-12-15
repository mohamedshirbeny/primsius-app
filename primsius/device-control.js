"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const ScreenCapture = require("./screen-capture.js");
const DesktopInput = require("./desktop-input.js");

const MAX_TEXT_BYTES = 64 * 1024;
const MAX_FILES = 200;
const APPROVAL_TTL_MS = 30_000;
const DEFAULT_DESKTOP_INPUT_FOCUS_DELAY_MS = 3_000;
const ALLOWED_EXTENSIONS = new Set([".txt", ".md", ".json", ".csv", ".html", ".css", ".js"]);
const RESERVED_WINDOWS_NAMES = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

class DeviceControlError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "DeviceControlError";
    this.code = code;
    this.status = status;
  }
}

function validateFileName(value) {
  if (typeof value !== "string") throw new DeviceControlError("invalid_name", "اسم الملف مطلوب.");
  const name = value.trim();
  if (!name || name.length > 120 || name.startsWith(".") || name.endsWith(".") || name.endsWith(" ")
    || /[\\/\0<>:"|?*\u0000-\u001f]/u.test(name) || name === "." || name === ".."
    || RESERVED_WINDOWS_NAMES.test(name) || !ALLOWED_EXTENSIONS.has(path.extname(name).toLowerCase())) {
    throw new DeviceControlError("invalid_name", "استخدم اسم ملف نصي مباشرًا بامتداد TXT أو MD أو JSON أو CSV أو HTML أو CSS أو JS.");
  }
  return name;
}

function validateContent(value) {
  if (typeof value !== "string") throw new DeviceControlError("invalid_content", "محتوى الملف يجب أن يكون نصًا.");
  if (Buffer.byteLength(value, "utf8") > MAX_TEXT_BYTES) {
    throw new DeviceControlError("file_too_large", `الحد الأقصى للملف ${MAX_TEXT_BYTES} بايت.`, 413);
  }
  return value;
}

function createDeviceController(options = {}) {
  const workspaceDir = path.resolve(options.workspaceDir || process.env.PRIMSIUS_DEVICE_WORKSPACE || path.join(os.homedir(), "Primsius-Workspace"));
  const now = typeof options.now === "function" ? options.now : Date.now;
  const desktopInputFocusDelayMs = Number.isFinite(options.desktopInputFocusDelayMs)
    ? Math.max(0, Math.min(10_000, Math.round(options.desktopInputFocusDelayMs)))
    : DEFAULT_DESKTOP_INPUT_FOCUS_DELAY_MS;
  const makeToken = typeof options.makeToken === "function" ? options.makeToken : () => crypto.randomBytes(32).toString("base64url");
  const screenCapture = options.screenCapture || ScreenCapture.createScreenCapture(options.screenCaptureOptions);
  const desktopInput = options.desktopInput || DesktopInput.createDesktopInput(options.desktopInputOptions);
  let permissions = { read: false, write: false, screenCapture: false, desktopInput: false };
  const approvals = new Map();
  const deletePreviews = new Map();
  const deleteApprovals = new Map();
  const screenApprovals = new Map();
  const inputApprovals = new Map();

  function error(code, message, status) {
    return new DeviceControlError(code, message, status);
  }

  function getPermissions() {
    return { ...permissions };
  }

  function setPermissions(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)
      || typeof value.read !== "boolean" || typeof value.write !== "boolean"
      || (Object.hasOwn(value, "screenCapture") && typeof value.screenCapture !== "boolean")
      || (Object.hasOwn(value, "desktopInput") && typeof value.desktopInput !== "boolean")) {
      throw error("invalid_permissions", "إعدادات صلاحيات الجهاز غير صالحة.");
    }
    const nextScreenCapture = value.screenCapture === true;
    const nextDesktopInput = value.desktopInput === true;
    if (permissions.read !== value.read || permissions.write !== value.write) approvals.clear();
    if (permissions.write !== value.write) {
      deletePreviews.clear();
      deleteApprovals.clear();
    }
    if (permissions.screenCapture !== nextScreenCapture) screenApprovals.clear();
    if (permissions.desktopInput !== nextDesktopInput) inputApprovals.clear();
    permissions = { read: value.read, write: value.write, screenCapture: nextScreenCapture, desktopInput: nextDesktopInput };
    return getPermissions();
  }

  function requirePermission(kind) {
    if (permissions[kind] !== true) {
      const labels = { read: "القراءة", write: "الكتابة", screenCapture: "التقاط الشاشة" };
      throw error("permission_denied", `صلاحية ${labels[kind] || "الجهاز"} غير مفعّلة لهذا الكمبيوتر.`, 403);
    }
  }

  async function getWorkspaceInfo() {
    try {
      const info = await fs.lstat(workspaceDir);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw error("workspace_invalid", "مساحة ملفات Primsius يجب أن تكون مجلدًا محليًا عاديًا.", 400);
      }
      return { exists: true, label: path.basename(workspaceDir) || "Primsius-Workspace" };
    } catch (cause) {
      if (cause.code === "ENOENT") return { exists: false, label: path.basename(workspaceDir) || "Primsius-Workspace" };
      throw cause;
    }
  }

  async function ensureWorkspace(create = false) {
    if (create) await fs.mkdir(workspaceDir, { recursive: true, mode: 0o700 });
    let info;
    try { info = await fs.lstat(workspaceDir); } catch (cause) {
      if (cause.code === "ENOENT") throw error("workspace_missing", "مساحة الملفات غير موجودة بعد. احفظ ملفًا لإنشائها.", 404);
      throw cause;
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw error("workspace_invalid", "مساحة ملفات Primsius يجب أن تكون مجلدًا محليًا عاديًا.", 400);
    }
    return workspaceDir;
  }

  async function getStatus() {
    const workspace = await getWorkspaceInfo();
    return {
      computer: {
        connected: true,
        platform: process.platform,
        runtime: "node",
        permissions: getPermissions(),
        workspace,
        capabilities: {
          listTextFiles: true,
          readTextFiles: true,
          writeTextFiles: true,
          screenCapture: screenCapture.isAvailable() === true,
          desktopInput: desktopInput.isAvailable() === true,
          keyboardAndMouse: desktopInput.isAvailable() === true,
          launchApplications: false,
        },
      },
      mobile: { connected: false },
      policy: { writeApproval: "single-use-per-save", screenCaptureApproval: "single-use-per-capture", desktopInputApproval: "single-use-per-action", workspaceOnly: true },
    };
  }

  function createScreenCaptureApproval() {
    requirePermission("screenCapture");
    if (screenCapture.isAvailable() !== true) throw error("screen_capture_unavailable", "التقاط الشاشة غير متاح على هذا الكمبيوتر أو في هذه الجلسة.", 503);
    const token = makeToken();
    screenApprovals.set(token, { expiresAt: now() + APPROVAL_TTL_MS });
    for (const [key, value] of screenApprovals) if (value.expiresAt < now()) screenApprovals.delete(key);
    return { approvalToken: token, expiresInMs: APPROVAL_TTL_MS };
  }

  async function captureScreen(approvalToken) {
    requirePermission("screenCapture");
    const token = typeof approvalToken === "string" ? approvalToken : "";
    const approval = screenApprovals.get(token);
    screenApprovals.delete(token);
    if (!approval || approval.expiresAt < now()) throw error("approval_required", "يلزم تأكيد جديد قبل التقاط الشاشة.", 403);
    if (screenCapture.isAvailable() !== true) throw error("screen_capture_unavailable", "التقاط الشاشة غير متاح على هذا الكمبيوتر أو في هذه الجلسة.", 503);
    let image;
    try {
      image = await screenCapture.capture();
    } catch (cause) {
      const status = cause.code === "capture_too_large" ? 413 : cause.code === "screen_capture_unavailable" ? 503 : 500;
      throw error(cause.code || "capture_failed", cause.message || "تعذر التقاط شاشة الكمبيوتر.", status);
    }
    if (!image || !["image/png", "image/jpeg"].includes(image.mimeType) || !Buffer.isBuffer(image.data)) {
      throw error("capture_invalid_image", "لم يُرجع نظام التشغيل صورة شاشة صالحة.", 502);
    }
    if (image.data.length > ScreenCapture.constants.MAX_SCREEN_CAPTURE_BYTES) {
      throw error("capture_too_large", "لقطة الشاشة أكبر من الحد الآمن البالغ 2 ميجابايت.", 413);
    }
    return { mimeType: image.mimeType, data: image.data, size: image.data.length };
  }

  function createDesktopInputApproval(rawAction) {
    requirePermission("desktopInput");
    if (desktopInput.isAvailable() !== true) throw error("desktop_input_unavailable", "إدخال لوحة المفاتيح والفأرة غير متاح في هذه الجلسة.", 503);
    let action;
    try { action = DesktopInput.normalizeAction(rawAction); }
    catch (cause) { throw error(cause.code || "invalid_desktop_action", cause.message || "إجراء الكمبيوتر غير صالح.", 400); }
    const token = makeToken();
    const digest = crypto.createHash("sha256").update(JSON.stringify(action)).digest("hex");
    inputApprovals.set(token, { digest, expiresAt: now() + APPROVAL_TTL_MS });
    for (const [key, value] of inputApprovals) if (value.expiresAt < now()) inputApprovals.delete(key);
    return { approvalToken: token, expiresInMs: APPROVAL_TTL_MS };
  }

  async function executeDesktopInput(rawAction, approvalToken, executionOptions = {}) {
    requirePermission("desktopInput");
    let action;
    try { action = DesktopInput.normalizeAction(rawAction); }
    catch (cause) { throw error(cause.code || "invalid_desktop_action", cause.message || "إجراء الكمبيوتر غير صالح.", 400); }
    const token = typeof approvalToken === "string" ? approvalToken : "";
    const approval = inputApprovals.get(token);
    inputApprovals.delete(token);
    const digest = crypto.createHash("sha256").update(JSON.stringify(action)).digest("hex");
    if (!approval || approval.expiresAt < now() || approval.digest !== digest) {
      throw error("approval_required", "يلزم تأكيد جديد لإجراء لوحة المفاتيح أو الفأرة هذا.", 403);
    }
    const signal = executionOptions?.signal;
    if (signal?.aborted) throw error("action_cancelled", "أُوقف إجراء الكمبيوتر قبل التنفيذ.", 499);
    if (desktopInputFocusDelayMs > 0) {
      await new Promise((resolve, reject) => {
        let timer;
        const cleanup = () => signal?.removeEventListener("abort", abort);
        const abort = () => {
          clearTimeout(timer);
          cleanup();
          reject(error("action_cancelled", "أُوقف إجراء الكمبيوتر قبل التنفيذ.", 499));
        };
        timer = setTimeout(() => { cleanup(); resolve(); }, desktopInputFocusDelayMs);
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
      });
    }
    if (signal?.aborted) throw error("action_cancelled", "أُوقف إجراء الكمبيوتر قبل التنفيذ.", 499);
    if (desktopInput.isAvailable() !== true) throw error("desktop_input_unavailable", "إدخال لوحة المفاتيح والفأرة غير متاح في هذه الجلسة.", 503);
    try {
      await desktopInput.execute(action, { signal });
    } catch (cause) {
      if (cause.code === "input_cancelled") throw error("action_cancelled", "أُوقف إجراء الكمبيوتر.", 499);
      const status = ["desktop_input_unavailable", "input_unavailable"].includes(cause.code) ? 503 : 500;
      throw error(cause.code || "desktop_input_failed", cause.message || "تعذر تنفيذ إجراء الكمبيوتر.", status);
    }
    return { type: action.type, performed: true };
  }

  async function listFiles() {
    requirePermission("read");
    const root = await ensureWorkspace(false);
    const entries = await fs.readdir(root, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      if (!entry.isFile() || entry.isSymbolicLink()) continue;
      let name;
      try { name = validateFileName(entry.name); } catch { continue; }
      const filePath = path.join(root, name);
      try {
        const info = await fs.lstat(filePath);
        if (!info.isFile() || info.isSymbolicLink()) continue;
        files.push({ name, size: info.size, updatedAt: info.mtimeMs });
      } catch (cause) {
        if (cause.code !== "ENOENT") throw cause;
      }
      if (files.length >= MAX_FILES) break;
    }
    files.sort((a, b) => a.name.localeCompare(b.name, "ar"));
    return { workspace: path.basename(root), files };
  }

  async function readTextFile(rawName) {
    requirePermission("read");
    const name = validateFileName(rawName);
    const root = await ensureWorkspace(false);
    const filePath = path.join(root, name);
    let handle;
    try {
      handle = await fs.open(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      const info = await handle.stat();
      if (!info.isFile()) throw error("not_a_file", "المسار المحدد ليس ملفًا عاديًا.", 400);
      if (info.size > MAX_TEXT_BYTES) throw error("file_too_large", `الحد الأقصى للقراءة ${MAX_TEXT_BYTES} بايت.`, 413);
      const buffer = await handle.readFile();
      const content = buffer.toString("utf8");
      if (!Buffer.from(content, "utf8").equals(buffer)) throw error("not_text", "هذا الملف لا يحتوي على نص UTF-8 صالح.", 415);
      return { name, content, size: buffer.length, updatedAt: info.mtimeMs };
    } catch (cause) {
      if (cause.code === "ENOENT") throw error("not_found", "لم يتم العثور على الملف داخل مساحة Primsius.", 404);
      if (cause.code === "ELOOP") throw error("symlink_denied", "لا يمكن فتح رابط رمزي من مساحة الملفات.", 403);
      throw cause;
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  async function previewWrite(rawName, rawContent) {
    requirePermission("write");
    const name = validateFileName(rawName);
    validateContent(rawContent);
    let exists = false;
    try {
      const root = await ensureWorkspace(false);
      const info = await fs.lstat(path.join(root, name));
      if (info.isSymbolicLink()) throw error("symlink_denied", "لا يمكن الكتابة فوق رابط رمزي.", 403);
      if (!info.isFile()) throw error("not_a_file", "المسار المحدد ليس ملفًا عاديًا.", 400);
      exists = true;
    } catch (cause) {
      if (cause.code !== "ENOENT" && cause.code !== "workspace_missing") throw cause;
    }
    if (exists && !permissions.read) {
      throw error("read_required_for_overwrite", "يوجد ملف بهذا الاسم. فعّل القراءة لمراجعته قبل استبداله.", 403);
    }
    return { name, operation: exists ? "replace" : "create", exists };
  }

  function createWriteApproval(rawName, rawContent, operation) {
    requirePermission("write");
    const name = validateFileName(rawName);
    const content = validateContent(rawContent);
    if (!["create", "replace"].includes(operation)) throw error("invalid_operation", "نوع الحفظ غير صالح.");
    const token = makeToken();
    const digest = crypto.createHash("sha256").update(name).update("\0").update(operation).update("\0").update(content).digest("hex");
    approvals.set(token, { digest, operation, expiresAt: now() + APPROVAL_TTL_MS });
    for (const [key, value] of approvals) if (value.expiresAt < now()) approvals.delete(key);
    return { approvalToken: token, expiresInMs: APPROVAL_TTL_MS };
  }

  async function writeTextFile({ name: rawName, content: rawContent, approvalToken, operation }) {
    requirePermission("write");
    const name = validateFileName(rawName);
    const content = validateContent(rawContent);
    const token = typeof approvalToken === "string" ? approvalToken : "";
    const approval = approvals.get(token);
    approvals.delete(token);
    const digest = crypto.createHash("sha256").update(name).update("\0").update(String(operation || "")).update("\0").update(content).digest("hex");
    if (!approval || approval.expiresAt < now() || approval.operation !== operation || approval.digest !== digest) {
      throw error("approval_required", "يلزم تأكيد جديد لهذا الملف ومحتواه قبل الحفظ.", 403);
    }

    const root = await ensureWorkspace(true);
    const target = path.join(root, name);
    try {
      const existing = await fs.lstat(target);
      if (existing.isSymbolicLink()) throw error("symlink_denied", "لا يمكن استبدال رابط رمزي داخل مساحة الملفات.", 403);
      if (!existing.isFile()) throw error("not_a_file", "المسار المحدد ليس ملفًا عاديًا.", 400);
      if (operation !== "replace") throw error("target_changed", "تغير الملف منذ المعاينة. راجعه واطلب الموافقة من جديد.", 409);
      if (!permissions.read) throw error("read_required_for_overwrite", "فعّل القراءة لمراجعة الملف قبل استبداله.", 403);
    } catch (cause) {
      if (cause.code !== "ENOENT") throw cause;
      if (operation !== "create") throw error("target_changed", "تغير الملف منذ المعاينة. راجعه واطلب الموافقة من جديد.", 409);
    }

    const temporary = path.join(root, `.primsius-${crypto.randomBytes(12).toString("hex")}.tmp`);
    let handle;
    try {
      handle = await fs.open(temporary, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
      await handle.writeFile(content, "utf8");
      await handle.sync();
      await handle.close();
      handle = null;
      if (operation === "create") {
        await fs.link(temporary, target);
        await fs.unlink(temporary);
      } else {
        await fs.rename(temporary, target);
      }
      const info = await fs.stat(target);
      return { name, size: info.size, updatedAt: info.mtimeMs };
    } catch (cause) {
      await handle?.close().catch(() => {});
      await fs.unlink(temporary).catch(() => {});
      throw cause;
    }
  }

  function fileFingerprint(info) {
    return { dev: info.dev, ino: info.ino, size: info.size, mtimeMs: info.mtimeMs };
  }

  function matchesFingerprint(info, fingerprint) {
    return info.isFile() && !info.isSymbolicLink()
      && info.dev === fingerprint.dev && info.ino === fingerprint.ino
      && info.size === fingerprint.size && info.mtimeMs === fingerprint.mtimeMs;
  }

  async function readDeleteTarget(root, name, fingerprint = null) {
    let info;
    try { info = await fs.lstat(path.join(root, name)); }
    catch (cause) {
      if (cause.code === "ENOENT") throw error(fingerprint ? "target_changed" : "not_found", fingerprint ? "تغير الملف منذ المعاينة. راجعه واطلب الموافقة من جديد." : "الملف غير موجود داخل مساحة Primsius.", fingerprint ? 409 : 404);
      throw cause;
    }
    if (info.isSymbolicLink()) throw error("symlink_denied", "لا يمكن حذف رابط رمزي من مساحة الملفات.", 403);
    if (!info.isFile()) throw error("not_a_file", "يمكن حذف ملف عادي واحد فقط، وليس مجلدًا أو عنصرًا آخر.", 400);
    if (fingerprint && !matchesFingerprint(info, fingerprint)) {
      throw error("target_changed", "تغير الملف منذ المعاينة. راجعه واطلب الموافقة من جديد.", 409);
    }
    return info;
  }

  async function createDeletePreview(rawName) {
    requirePermission("write");
    const name = validateFileName(rawName);
    const root = await ensureWorkspace(false);
    const info = await readDeleteTarget(root, name);
    const previewToken = makeToken();
    const fingerprint = fileFingerprint(info);
    deletePreviews.set(previewToken, { name, fingerprint, expiresAt: now() + APPROVAL_TTL_MS });
    for (const [key, value] of deletePreviews) if (value.expiresAt < now()) deletePreviews.delete(key);
    return { previewToken, name, size: info.size, updatedAt: info.mtimeMs, expiresInMs: APPROVAL_TTL_MS };
  }

  async function createDeleteApproval(previewToken) {
    requirePermission("write");
    const preview = deletePreviews.get(typeof previewToken === "string" ? previewToken : "");
    deletePreviews.delete(typeof previewToken === "string" ? previewToken : "");
    if (!preview || preview.expiresAt < now()) throw error("approval_required", "يلزم معاينة الملف وطلب موافقة جديدة قبل حذفه.", 403);
    const root = await ensureWorkspace(false);
    await readDeleteTarget(root, preview.name, preview.fingerprint);
    const approvalToken = makeToken();
    deleteApprovals.set(approvalToken, { ...preview, expiresAt: now() + APPROVAL_TTL_MS });
    for (const [key, value] of deleteApprovals) if (value.expiresAt < now()) deleteApprovals.delete(key);
    return { approvalToken, expiresInMs: APPROVAL_TTL_MS };
  }

  async function deleteTextFile(rawName, approvalToken) {
    requirePermission("write");
    const name = validateFileName(rawName);
    const token = typeof approvalToken === "string" ? approvalToken : "";
    const approval = deleteApprovals.get(token);
    deleteApprovals.delete(token);
    if (!approval || approval.expiresAt < now() || approval.name !== name) {
      throw error("approval_required", "يلزم تأكيد جديد لهذا الملف قبل حذفه.", 403);
    }
    const root = await ensureWorkspace(false);
    await readDeleteTarget(root, name, approval.fingerprint);
    try { await fs.unlink(path.join(root, name)); }
    catch (cause) {
      if (cause.code === "ENOENT") throw error("target_changed", "تغير الملف منذ المعاينة. راجعه واطلب الموافقة من جديد.", 409);
      throw cause;
    }
    return { name, deleted: true, size: approval.fingerprint.size };
  }

  return {
    getStatus,
    getPermissions,
    setPermissions,
    createScreenCaptureApproval,
    captureScreen,
    createDesktopInputApproval,
    executeDesktopInput,
    listFiles,
    readTextFile,
    previewWrite,
    createWriteApproval,
    writeTextFile,
    createDeletePreview,
    createDeleteApproval,
    deleteTextFile,
    constants: { MAX_TEXT_BYTES, MAX_FILES, APPROVAL_TTL_MS, DESKTOP_INPUT_FOCUS_DELAY_MS: desktopInputFocusDelayMs },
  };
}

module.exports = { DeviceControlError, createDeviceController, validateFileName, validateContent };
