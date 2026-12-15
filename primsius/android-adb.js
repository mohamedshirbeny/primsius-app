"use strict";

const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

const APPROVAL_TTL_MS = 30_000;
const MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024;
const MAX_TEXT_LENGTH = 240;
const MAX_SWIPE_DURATION_MS = 2_000;
const MAX_WIRELESS_SETUP_TIMEOUT_MS = 15_000;
const ANDROID_KEYS = Object.freeze({
  Back: 4, Home: 3, Enter: 66, Tab: 61, Delete: 67, Escape: 111,
  ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22,
  PageUp: 92, PageDown: 93, Space: 62,
});
const SERIAL_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

class AndroidControlError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "AndroidControlError";
    this.code = code;
    this.status = status;
  }
}

function findAdb(env = process.env, platform = process.platform) {
  const pathValue = env.PATH || env.Path || "";
  const extensions = platform === "win32" ? [".exe", ""] : [""];
  for (const directory of pathValue.split(path.delimiter).filter(Boolean)) {
    for (const name of ["adb", "adb.exe"]) {
      for (const extension of extensions) {
        const candidate = path.join(directory, `${name}${extension}`);
        try {
          const info = fs.statSync(candidate);
          if (info.isFile() && (platform === "win32" || (info.mode & 0o111))) return candidate;
        } catch {}
      }
    }
  }
  return null;
}

function invalid(message, code = "invalid_action") {
  return new AndroidControlError(code, message, 400);
}

function normalizeSerial(value) {
  if (typeof value !== "string" || !SERIAL_PATTERN.test(value)) throw invalid("اختر جهاز Android صالحًا من الأجهزة المتصلة.", "invalid_device");
  return value;
}

function normalizeWirelessEndpoint(host, port) {
  if (typeof host !== "string" || net.isIP(host.trim()) !== 4) throw invalid("استخدم عنوان IPv4 مباشرًا للهاتف على الشبكة المحلية.", "invalid_endpoint");
  const normalizedHost = host.trim();
  const octets = normalizedHost.split(".").map(Number);
  const privateAddress = octets[0] === 10
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168)
    || (octets[0] === 169 && octets[1] === 254);
  if (!privateAddress) throw invalid("Wireless debugging متاح لعناوين IPv4 الخاصة بالشبكة المحلية فقط.", "invalid_endpoint");
  const parsedPort = typeof port === "string" && /^\d{1,5}$/.test(port) ? Number(port) : port;
  if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) throw invalid("أدخل منفذًا صحيحًا من 1 إلى 65535.", "invalid_endpoint");
  return { host: normalizedHost, port: parsedPort, endpoint: `${normalizedHost}:${parsedPort}` };
}

function normalizePairingCode(value) {
  if (typeof value !== "string" || !/^\d{6}$/.test(value)) throw invalid("أدخل رمز الاقتران المؤقت المكوّن من 6 أرقام.", "invalid_pairing_code");
  return value;
}

function normalizeAction(rawAction, resolution = null) {
  if (!rawAction || typeof rawAction !== "object" || Array.isArray(rawAction) || typeof rawAction.type !== "string") {
    throw invalid("إجراء Android غير صالح.");
  }
  const maxX = Number.isInteger(resolution?.width) ? Math.min(32767, resolution.width - 1) : 32767;
  const maxY = Number.isInteger(resolution?.height) ? Math.min(32767, resolution.height - 1) : 32767;
  const point = (x, y) => Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x <= maxX && y <= maxY;
  if (rawAction.type === "tap" && Object.keys(rawAction).every((key) => ["type", "x", "y"].includes(key)) && point(rawAction.x, rawAction.y)) {
    return { type: "tap", x: rawAction.x, y: rawAction.y };
  }
  if (rawAction.type === "swipe" && Object.keys(rawAction).every((key) => ["type", "x1", "y1", "x2", "y2", "durationMs"].includes(key))
    && point(rawAction.x1, rawAction.y1) && point(rawAction.x2, rawAction.y2)
    && Number.isInteger(rawAction.durationMs) && rawAction.durationMs >= 100 && rawAction.durationMs <= MAX_SWIPE_DURATION_MS) {
    return { type: "swipe", x1: rawAction.x1, y1: rawAction.y1, x2: rawAction.x2, y2: rawAction.y2, durationMs: rawAction.durationMs };
  }
  if (rawAction.type === "text" && Object.keys(rawAction).every((key) => ["type", "text"].includes(key))
    && typeof rawAction.text === "string" && rawAction.text.length > 0 && rawAction.text.length <= MAX_TEXT_LENGTH
    && /^[\p{L}\p{N} .,!?_-]+$/u.test(rawAction.text)) {
    return { type: "text", text: rawAction.text };
  }
  if (rawAction.type === "key" && Object.keys(rawAction).every((key) => ["type", "key"].includes(key))
    && Object.hasOwn(ANDROID_KEYS, rawAction.key)) {
    return { type: "key", key: rawAction.key };
  }
  throw invalid("الإجراء غير مدعوم. استخدم نقرة أو سحبًا محدودًا أو نصًا بسيطًا أو مفتاحًا من القائمة الآمنة.");
}

function runAdb(executable, args, options = {}) {
  const spawnProcess = options.spawn || spawn;
  const maxOutputBytes = options.maxOutputBytes || MAX_SCREENSHOT_BYTES;
  const timeoutMs = options.timeoutMs || 10_000;
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) return reject(new AndroidControlError("action_cancelled", "أُلغي إجراء Android.", 499));
    let child;
    try {
      child = spawnProcess(executable, args, { shell: false, windowsHide: true, stdio: [options.stdinData == null ? "ignore" : "pipe", "pipe", "pipe"] });
    } catch (cause) {
      return reject(Object.assign(new Error(cause.message || "تعذر تشغيل ADB."), { code: cause.code || "adb_failed" }));
    }
    const stdout = [];
    let outputBytes = 0;
    let stderr = "";
    let settled = false;
    let timer;
    const cleanup = () => options.signal?.removeEventListener("abort", abort);
    const finish = (error, output) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      if (error) reject(error); else resolve(output);
    };
    const abort = () => {
      child.kill?.();
      finish(new AndroidControlError("action_cancelled", "أُلغي إجراء Android.", 499));
    };
    timer = setTimeout(() => {
      child.kill?.();
      finish(Object.assign(new Error("انتهت مهلة أمر ADB."), { code: "adb_timeout" }));
    }, timeoutMs);
    if (options.stdinData != null) child.stdin?.end(options.stdinData);
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) { abort(); return; }
    child.stdout?.on("data", (chunk) => {
      outputBytes += chunk.length;
      if (outputBytes > maxOutputBytes) {
        child.kill?.();
        finish(Object.assign(new Error("تجاوز خرج ADB الحد المسموح."), { code: "adb_output_too_large" }));
        return;
      }
      stdout.push(Buffer.from(chunk));
    });
    child.stderr?.on("data", (chunk) => { stderr = (stderr + chunk.toString("utf8")).slice(-2048); });
    child.once("error", (cause) => finish(Object.assign(new Error(cause.message || "تعذر تشغيل ADB."), { code: cause.code || "adb_failed" })));
    child.once("close", (code) => {
      if (settled) return;
      if (code === 0) finish(null, Buffer.concat(stdout));
      else finish(Object.assign(new Error(stderr.trim() || "فشل أمر ADB."), { code: "adb_failed", exitCode: code }));
    });
  });
}

function createAndroidAdb(options = {}) {
  const executable = options.executable || findAdb(options.env || process.env, options.platform || process.platform);
  const run = (args, runOptions = {}) => {
    if (!executable) return Promise.reject(Object.assign(new Error("ADB غير مثبت أو غير موجود في PATH."), { code: "adb_unavailable" }));
    return runAdb(executable, args, { ...options, ...runOptions });
  };
  async function listDevices() {
    const output = await run(["devices", "-l"], { maxOutputBytes: 64 * 1024 });
    return output.toString("utf8").split(/\r?\n/u).slice(1).map((line) => line.trim()).filter(Boolean).map((line) => {
      const [serial, state, ...details] = line.split(/\s+/u);
      const model = details.find((item) => item.startsWith("model:"))?.slice(6).replace(/_/gu, " ") || "Android";
      return { serial, state, model };
    }).filter((device) => SERIAL_PATTERN.test(device.serial));
  }
  async function getResolution(serial) {
    const output = await run(["-s", normalizeSerial(serial), "shell", "wm", "size"], { maxOutputBytes: 4096, timeoutMs: 5_000 });
    const matches = [...output.toString("utf8").matchAll(/(?:Physical|Override) size:\s*(\d+)x(\d+)/gu)];
    const match = matches.at(-1);
    return match ? { width: Number(match[1]), height: Number(match[2]) } : null;
  }
  async function pairWireless(host, port, rawCode) {
    const target = normalizeWirelessEndpoint(host, port);
    const code = normalizePairingCode(rawCode);
    try {
      await run(["pair", target.endpoint], { stdinData: `${code}\n`, maxOutputBytes: 16 * 1024, timeoutMs: MAX_WIRELESS_SETUP_TIMEOUT_MS });
    } catch {
      throw new AndroidControlError("adb_pair_failed", "تعذر اقتران الهاتف. تحقق من رمز الاقتران والمنفذ، وأن الهاتف والكمبيوتر على الشبكة نفسها.", 502);
    }
    return { paired: true, endpoint: target.endpoint };
  }
  async function connectWireless(host, port) {
    const target = normalizeWirelessEndpoint(host, port);
    let output;
    try {
      output = await run(["connect", target.endpoint], { maxOutputBytes: 16 * 1024, timeoutMs: 10_000 });
    } catch {
      throw new AndroidControlError("adb_connect_failed", "تعذر اتصال ADB اللاسلكي. تحقق من عنوان الهاتف ومنفذ التصحيح وأنهما على الشبكة نفسها.", 502);
    }
    const result = output.toString("utf8");
    if (!/\b(?:connected to|already connected to)\b/iu.test(result)) {
      throw new AndroidControlError("adb_connect_failed", "لم يؤكد ADB إنشاء الاتصال. تحقق من عنوان الهاتف ومنفذ التصحيح.", 502);
    }
    return { connected: true, endpoint: target.endpoint };
  }
  return {
    isAvailable: () => Boolean(executable),
    listDevices,
    getResolution,
    pairWireless,
    connectWireless,
    async execute(serial, rawAction, executionOptions = {}) {
      const selected = normalizeSerial(serial);
      const devices = await listDevices();
      if (!devices.some((device) => device.serial === selected && device.state === "device")) {
        throw new AndroidControlError("device_unavailable", "جهاز Android غير متصل أو لم يمنح إذن تصحيح USB.", 503);
      }
      const resolution = await getResolution(selected).catch(() => null);
      const action = normalizeAction(rawAction, resolution);
      const prefix = ["-s", selected, "shell", "input"];
      let args;
      if (action.type === "tap") args = [...prefix, "tap", String(action.x), String(action.y)];
      else if (action.type === "swipe") args = [...prefix, "swipe", String(action.x1), String(action.y1), String(action.x2), String(action.y2), String(action.durationMs)];
      else if (action.type === "text") args = [...prefix, "text", action.text.replace(/ /gu, "%s")];
      else args = [...prefix, "keyevent", String(ANDROID_KEYS[action.key])];
      await run(args, { signal: executionOptions.signal, maxOutputBytes: 4096 });
      return { type: action.type, performed: true, serial: selected };
    },
    async capture(serial, executionOptions = {}) {
      const selected = normalizeSerial(serial);
      const devices = await listDevices();
      if (!devices.some((device) => device.serial === selected && device.state === "device")) {
        throw new AndroidControlError("device_unavailable", "جهاز Android غير متصل أو لم يمنح إذن تصحيح USB.", 503);
      }
      const data = await run(["-s", selected, "exec-out", "screencap", "-p"], { signal: executionOptions.signal, maxOutputBytes: MAX_SCREENSHOT_BYTES });
      if (data.length < 8 || data[0] !== 0x89 || data.toString("ascii", 1, 4) !== "PNG") {
        throw new AndroidControlError("capture_invalid_image", "لم يُرجع Android صورة PNG صالحة.", 502);
      }
      return { mimeType: "image/png", data, size: data.length };
    },
  };
}

function createAndroidController(options = {}) {
  const adb = options.adb || createAndroidAdb(options.adbOptions);
  const now = typeof options.now === "function" ? options.now : Date.now;
  const makeToken = typeof options.makeToken === "function" ? options.makeToken : () => crypto.randomBytes(32).toString("base64url");
  let permissions = { control: false, screenCapture: false };
  const actionApprovals = new Map();
  const captureApprovals = new Map();
  const wirelessApprovals = new Map();
  const error = (code, message, status = 400) => new AndroidControlError(code, message, status);
  const requirePermission = (kind) => {
    if (permissions[kind] !== true) throw error("permission_denied", "صلاحية Android المطلوبة غير مفعّلة.", 403);
  };
  function prune(map) { for (const [token, item] of map) if (item.expiresAt < now()) map.delete(token); }
  async function getStatus() {
    const available = adb.isAvailable() === true;
    if (!available) return { connected: false, available: false, devices: [], permissions: { ...permissions }, capabilities: { control: false, screenCapture: false, wirelessSetup: false }, message: "ADB غير مثبت أو غير موجود في PATH." };
    try {
      const all = await adb.listDevices();
      const devices = all.filter((device) => device.state === "device").map(({ serial, model }) => ({ serial, model }));
      return { connected: devices.length > 0, available: true, devices, permissions: { ...permissions }, capabilities: { control: devices.length > 0, screenCapture: devices.length > 0, wirelessSetup: true } };
    } catch {
      return { connected: false, available: true, devices: [], permissions: { ...permissions }, capabilities: { control: false, screenCapture: false, wirelessSetup: true }, message: "تعذر قراءة حالة أجهزة ADB." };
    }
  }
  function setPermissions(value) {
    if (!value || typeof value !== "object" || Array.isArray(value) || typeof value.control !== "boolean" || typeof value.screenCapture !== "boolean") {
      throw error("invalid_permissions", "صلاحيات Android غير صالحة.");
    }
    if (permissions.control !== value.control) actionApprovals.clear();
    if (permissions.screenCapture !== value.screenCapture) captureApprovals.clear();
    permissions = { control: value.control, screenCapture: value.screenCapture };
    return { ...permissions };
  }
  async function createActionApproval(serial, rawAction) {
    requirePermission("control");
    const device = normalizeSerial(serial);
    const status = await getStatus();
    if (!status.devices.some((item) => item.serial === device)) throw error("device_unavailable", "اختر جهاز Android متصلًا ومخوّلًا عبر ADB.", 503);
    const resolution = await adb.getResolution(device).catch(() => null);
    let action;
    try { action = normalizeAction(rawAction, resolution); } catch (cause) { throw error(cause.code || "invalid_action", cause.message || "إجراء Android غير صالح."); }
    const token = makeToken();
    const digest = crypto.createHash("sha256").update(device).update("\0").update(JSON.stringify(action)).digest("hex");
    actionApprovals.set(token, { serial: device, action, digest, expiresAt: now() + APPROVAL_TTL_MS });
    prune(actionApprovals);
    return { action, approvalToken: token, expiresInMs: APPROVAL_TTL_MS };
  }
  async function executeAction(serial, rawAction, approvalToken, executionOptions = {}) {
    requirePermission("control");
    const device = normalizeSerial(serial);
    const approval = actionApprovals.get(typeof approvalToken === "string" ? approvalToken : "");
    actionApprovals.delete(typeof approvalToken === "string" ? approvalToken : "");
    const status = await getStatus();
    if (!status.devices.some((item) => item.serial === device)) throw error("device_unavailable", "جهاز Android غير متصل أو لم يمنح إذن تصحيح USB.", 503);
    const resolution = await adb.getResolution(device).catch(() => null);
    let action;
    try { action = normalizeAction(rawAction, resolution); } catch (cause) { throw error(cause.code || "invalid_action", cause.message || "إجراء Android غير صالح."); }
    const digest = crypto.createHash("sha256").update(device).update("\0").update(JSON.stringify(action)).digest("hex");
    if (!approval || approval.expiresAt < now() || approval.digest !== digest || approval.serial !== device) throw error("approval_required", "يلزم تأكيد جديد لهذا الإجراء المحدد على Android.", 403);
    try { return await adb.execute(device, action, executionOptions); }
    catch (cause) { throw error(cause.code || "android_action_failed", cause.message || "تعذر تنفيذ إجراء Android.", cause.status || 500); }
  }
  async function createCaptureApproval(serial) {
    requirePermission("screenCapture");
    const device = normalizeSerial(serial);
    const status = await getStatus();
    if (!status.devices.some((item) => item.serial === device)) throw error("device_unavailable", "اختر جهاز Android متصلًا ومخوّلًا عبر ADB.", 503);
    const token = makeToken();
    captureApprovals.set(token, { serial: device, expiresAt: now() + APPROVAL_TTL_MS });
    prune(captureApprovals);
    return { approvalToken: token, expiresInMs: APPROVAL_TTL_MS };
  }
  async function captureScreen(serial, approvalToken) {
    requirePermission("screenCapture");
    const device = normalizeSerial(serial);
    const token = typeof approvalToken === "string" ? approvalToken : "";
    const approval = captureApprovals.get(token);
    captureApprovals.delete(token);
    if (!approval || approval.expiresAt < now() || approval.serial !== device) throw error("approval_required", "يلزم تأكيد جديد قبل التقاط شاشة Android.", 403);
    try { return await adb.capture(device); }
    catch (cause) { throw error(cause.code || "android_capture_failed", cause.message || "تعذر التقاط شاشة Android.", cause.status || 500); }
  }
  function wirelessActionDigest(operation, host, port, code = "") {
    const target = normalizeWirelessEndpoint(host, port);
    if (!['pair', 'connect'].includes(operation)) throw error("invalid_wireless_action", "اختر اقترانًا أو اتصالًا لاسلكيًا صالحًا.");
    const pairingCode = operation === "pair" ? normalizePairingCode(code) : "";
    const codeDigest = pairingCode ? crypto.createHash("sha256").update(pairingCode).digest("hex") : "";
    const digest = crypto.createHash("sha256").update(operation).update("\0").update(target.endpoint).update("\0").update(codeDigest).digest("hex");
    return { operation, target, pairingCode, digest };
  }
  function createWirelessApproval(operation, host, port, code = "") {
    if (adb.isAvailable() !== true) throw error("adb_unavailable", "ADB غير مثبت أو غير موجود في PATH.", 503);
    const action = wirelessActionDigest(operation, host, port, code);
    const token = makeToken();
    wirelessApprovals.set(token, { operation: action.operation, endpoint: action.target.endpoint, digest: action.digest, expiresAt: now() + APPROVAL_TTL_MS });
    prune(wirelessApprovals);
    return { approvalToken: token, expiresInMs: APPROVAL_TTL_MS };
  }
  async function executeWirelessSetup(operation, host, port, code, approvalToken) {
    const action = wirelessActionDigest(operation, host, port, code);
    const token = typeof approvalToken === "string" ? approvalToken : "";
    const approval = wirelessApprovals.get(token);
    wirelessApprovals.delete(token);
    if (adb.isAvailable() !== true) throw error("adb_unavailable", "ADB غير مثبت أو غير موجود في PATH.", 503);
    if (!approval || approval.expiresAt < now() || approval.operation !== action.operation
      || approval.endpoint !== action.target.endpoint || approval.digest !== action.digest) {
      throw error("approval_required", "يلزم تأكيد جديد لعنوان ADB اللاسلكي المحدد.", 403);
    }
    try {
      return operation === "pair"
        ? await adb.pairWireless(action.target.host, action.target.port, action.pairingCode)
        : await adb.connectWireless(action.target.host, action.target.port);
    } catch (cause) {
      throw error(cause.code || "adb_wireless_setup_failed", cause.message || "تعذر إعداد ADB اللاسلكي.", cause.status || 500);
    }
  }
  return { getStatus, getPermissions: () => ({ ...permissions }), setPermissions, createActionApproval, executeAction, createCaptureApproval, captureScreen,
    createWirelessApproval, executeWirelessSetup,
    constants: { APPROVAL_TTL_MS, MAX_SCREENSHOT_BYTES, MAX_TEXT_LENGTH, MAX_SWIPE_DURATION_MS, MAX_WIRELESS_SETUP_TIMEOUT_MS, ANDROID_KEYS } };
}

module.exports = { AndroidControlError, findAdb, normalizeSerial, normalizeAction, runAdb, createAndroidAdb, createAndroidController,
  normalizeWirelessEndpoint, normalizePairingCode,
  constants: { APPROVAL_TTL_MS, MAX_SCREENSHOT_BYTES, MAX_TEXT_LENGTH, MAX_SWIPE_DURATION_MS, MAX_WIRELESS_SETUP_TIMEOUT_MS, ANDROID_KEYS } };
