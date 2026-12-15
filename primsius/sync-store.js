"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const SyncCore = require("./public/sync-core.js");
const BuilderCore = require("./public/app-builder-core.js");

const MAX_SYNC_BYTES = 8 * 1024 * 1024;
const MAX_CHATS = 500;
const MAX_MESSAGES_PER_CHAT = 2000;
const MAX_MESSAGE_CHARS = 12000;
const MAX_CHAT_ID_CHARS = 120;
const MAX_SYNC_REVISIONS = 5;

function httpError(message, status) {
  return Object.assign(new Error(message), { status });
}

function finiteTime(value, fallback = Date.now()) {
  const time = Number(value);
  return Number.isSafeInteger(time) && time >= 0 && time <= 8_640_000_000_000_000 ? time : fallback;
}

function requireId(value, label) {
  if (typeof value !== "string" || !value.trim() || value.length > MAX_CHAT_ID_CHARS) {
    throw httpError(`${label} معرّفها غير صالح.`, 400);
  }
  return value;
}

function normalizeChat(chat) {
  if (!chat || typeof chat !== "object" || Array.isArray(chat) || !Array.isArray(chat.messages)) {
    throw httpError("تحتوي المزامنة على محادثة غير صالحة.", 400);
  }
  if (chat.messages.length > MAX_MESSAGES_PER_CHAT) throw httpError("تحتوي إحدى المحادثات على رسائل أكثر من الحد المسموح.", 413);
  const messages = chat.messages.map((message) => {
    if (!message || typeof message !== "object" || Array.isArray(message)
      || !["user", "assistant"].includes(message.role)
      || typeof message.content !== "string" || message.content.length > MAX_MESSAGE_CHARS) {
      throw httpError("تحتوي المزامنة على رسالة غير صالحة أو أطول من الحد المسموح.", 400);
    }
    const clean = {
      role: message.role,
      content: message.content,
      createdAt: finiteTime(message.createdAt),
    };
    if (message.attachment && typeof message.attachment === "object" && typeof message.attachment.name === "string") {
      clean.attachment = { name: message.attachment.name.slice(0, 180), mimeType: "image/jpeg" };
    }
    return clean;
  });
  return {
    id: requireId(chat.id, "المحادثة"),
    title: typeof chat.title === "string" ? chat.title.slice(0, 100) : "محادثة جديدة",
    projectId: typeof chat.projectId === "string" ? chat.projectId.slice(0, MAX_CHAT_ID_CHARS) : null,
    createdAt: finiteTime(chat.createdAt),
    updatedAt: finiteTime(chat.updatedAt),
    messages,
  };
}

function normalizeProject(project) {
  if (!project || typeof project !== "object" || Array.isArray(project)) {
    throw httpError("تحتوي المزامنة على مشروع غير صالح.", 400);
  }
  requireId(project.id, "المشروع");
  for (const field of ["name", "html", "css", "js"]) {
    if (project[field] != null && typeof project[field] !== "string") throw httpError("تحتوي المزامنة على ملف مشروع غير صالح.", 400);
  }
  if ([project.html, project.css, project.js].some((part) => typeof part === "string" && part.length > 60000)) {
    throw httpError("أحد ملفات المشروع أكبر من الحد المسموح.", 413);
  }
  const context = project.context && typeof project.context === "object" && !Array.isArray(project.context) ? project.context : {};
  const contextMemory = context.memory == null ? "" : context.memory;
  const notes = context.notes == null ? [] : context.notes;
  const files = context.files == null ? [] : context.files;
  if (typeof contextMemory !== "string" || contextMemory.length > 5000 || !Array.isArray(notes) || notes.length > 24 || !Array.isArray(files) || files.length > 8) {
    throw httpError("ذاكرة المشروع أو عدد عناصر سياقه أكبر من الحد المسموح.", 413);
  }
  let contextChars = contextMemory.length;
  for (const note of notes) {
    if (!note || typeof note !== "object" || typeof note.title !== "string" || typeof note.content !== "string"
      || note.title.length > 120 || note.content.length > 3000) throw httpError("تحتوي المزامنة على ملاحظة مشروع غير صالحة.", 400);
    contextChars += note.title.length + note.content.length;
  }
  for (const file of files) {
    if (!file || typeof file !== "object" || typeof file.name !== "string" || !/\.(txt|md|json|csv)$/i.test(file.name)
      || typeof file.content !== "string" || file.content.length > 12000) throw httpError("يحتوي سياق المشروع على ملف غير صالح.", 400);
    contextChars += file.content.length;
  }
  if (contextChars > 60000) throw httpError("سياق المشروع أكبر من الحد المسموح.", 413);
  const checkpoints = project.checkpoints == null ? [] : project.checkpoints;
  if (!Array.isArray(checkpoints) || checkpoints.length > 10) throw httpError("عدد نقاط حفظ المشروع أكبر من الحد المسموح.", 413);
  for (const checkpoint of checkpoints) {
    if (!checkpoint || typeof checkpoint !== "object") throw httpError("تحتوي المزامنة على نقطة حفظ غير صالحة.", 400);
    for (const field of ["name", "html", "css", "js"]) {
      if (checkpoint[field] != null && typeof checkpoint[field] !== "string") throw httpError("تحتوي المزامنة على نقطة حفظ غير صالحة.", 400);
      if (typeof checkpoint[field] === "string" && checkpoint[field].length > 60000) throw httpError("نقطة حفظ المشروع أكبر من الحد المسموح.", 413);
    }
  }
  const safeContext = {
    ...context,
    notes: notes.map((note) => ({ ...note, createdAt: finiteTime(note.createdAt), updatedAt: finiteTime(note.updatedAt) })),
    files: files.map((file) => ({ ...file, createdAt: finiteTime(file.createdAt) })),
  };
  const safeCheckpoints = checkpoints.map((checkpoint) => ({ ...checkpoint, createdAt: finiteTime(checkpoint.createdAt) }));
  return BuilderCore.safeProject({
    ...project,
    createdAt: finiteTime(project.createdAt),
    updatedAt: finiteTime(project.updatedAt),
    context: safeContext,
    checkpoints: safeCheckpoints,
  });
}

function normalizeSyncData(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw httpError("بيانات المزامنة غير صالحة.", 400);
  if (value.chats != null && !Array.isArray(value.chats)) throw httpError("قائمة المحادثات غير صالحة.", 400);
  if (value.projects != null && !Array.isArray(value.projects)) throw httpError("قائمة المشاريع غير صالحة.", 400);
  if (typeof value.memory !== "string" || value.memory.length > 5000) throw httpError("الذاكرة العامة غير صالحة أو أطول من الحد المسموح.", 400);
  const sourceChats = value.chats || [];
  const sourceProjects = value.projects || [];
  if (sourceChats.length > MAX_CHATS) throw httpError(`لا يمكن مزامنة أكثر من ${MAX_CHATS} محادثة.`, 413);
  if (sourceProjects.length > 25) throw httpError("لا يمكن مزامنة أكثر من 25 مشروعًا.", 413);

  const chatIds = new Set();
  const chats = sourceChats.map((chat) => {
    const normalized = normalizeChat(chat);
    if (chatIds.has(normalized.id)) throw httpError("تحتوي المزامنة على معرّفات محادثات مكررة.", 400);
    chatIds.add(normalized.id);
    return normalized;
  });
  const projectIds = new Set();
  let checkpointChars = 0;
  const projects = sourceProjects.map((project) => {
    const normalized = normalizeProject(project);
    if (projectIds.has(normalized.id)) throw httpError("تحتوي المزامنة على معرّفات مشاريع مكررة.", 400);
    projectIds.add(normalized.id);
    checkpointChars += normalized.checkpoints.reduce((sum, point) => sum + [point.name, point.html, point.css, point.js].reduce((total, part) => total + (typeof part === "string" ? part.length : 0), 0), 0);
    return normalized;
  });
  if (checkpointChars > 1_000_000) throw httpError("إجمالي نقاط الحفظ يتجاوز الحد الآمن.", 413);
  const normalizedChats = chats.map((chat) => ({ ...chat, projectId: projectIds.has(chat.projectId) ? chat.projectId : null }));
  const data = {
    chats: normalizedChats,
    projects,
    memory: value.memory,
    memoryUpdatedAt: finiteTime(value.memoryUpdatedAt, 0),
  };
  if (Buffer.byteLength(JSON.stringify(data), "utf8") > MAX_SYNC_BYTES) throw httpError("حجم بيانات المزامنة أكبر من 8 ميجابايت.", 413);
  return data;
}

function ensurePrivateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(directory, 0o700); } catch {}
}

function readOrCreateKey(keyPath, storePath) {
  try {
    const key = fs.readFileSync(keyPath);
    if (key.length !== 32) throw new Error("ملف مفتاح مزامنة Primsius غير صالح؛ احتفظ بنسخة من ملفات المزامنة قبل إصلاحه.");
    try { fs.chmodSync(keyPath, 0o600); } catch {}
    return key;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (fs.existsSync(storePath)) throw new Error("ملف مفتاح المزامنة غير موجود؛ بيانات المزامنة المشفرة لم تُعدّل. استعد المفتاح الأصلي من النسخة الاحتياطية.");
    const key = crypto.randomBytes(32);
    ensurePrivateDirectory(path.dirname(keyPath));
    try {
      fs.writeFileSync(keyPath, key, { mode: 0o600, flag: "wx" });
      try { fs.chmodSync(keyPath, 0o600); } catch {}
      return key;
    } catch (writeError) {
      if (writeError.code !== "EEXIST") throw writeError;
      const existing = fs.readFileSync(keyPath);
      if (existing.length !== 32) throw new Error("ملف مفتاح مزامنة Primsius غير صالح.");
      try { fs.chmodSync(keyPath, 0o600); } catch {}
      return existing;
    }
  }
}

function encryptDocument(document, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(document), "utf8"), cipher.final()]);
  return JSON.stringify({ version: 1, algorithm: "aes-256-gcm", iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: encrypted.toString("base64") });
}

function decryptDocument(serialized, key) {
  const envelope = JSON.parse(serialized);
  if (!envelope || envelope.version !== 1 || envelope.algorithm !== "aes-256-gcm"
    || typeof envelope.iv !== "string" || typeof envelope.tag !== "string" || typeof envelope.data !== "string") {
    throw new Error("ملف مزامنة Primsius غير صالح أو بإصدار غير مدعوم.");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "base64"));
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
  const clear = Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]).toString("utf8");
  return JSON.parse(clear);
}

function createSyncStore({ storePath = path.join(require("node:os").homedir(), ".primsius", "sync-state.json"), keyPath = `${storePath}.key` } = {}) {
  const absoluteStorePath = path.resolve(storePath);
  const absoluteKeyPath = path.resolve(keyPath);
  ensurePrivateDirectory(path.dirname(absoluteStorePath));
  ensurePrivateDirectory(path.dirname(absoluteKeyPath));
  const key = readOrCreateKey(absoluteKeyPath, absoluteStorePath);
  const emptyData = { chats: [], projects: [], memory: "", memoryUpdatedAt: 0 };
  let document = { version: 1, revision: 0, updatedAt: 0, data: emptyData, history: [{ revision: 0, updatedAt: 0, data: emptyData }] };

  if (fs.existsSync(absoluteStorePath)) {
    try {
      try { fs.chmodSync(absoluteStorePath, 0o600); } catch {}
      const stored = decryptDocument(fs.readFileSync(absoluteStorePath, "utf8"), key);
      if (!stored || stored.version !== 1 || !Number.isSafeInteger(stored.revision) || stored.revision < 0) throw new Error("ملف مزامنة Primsius غير صالح.");
      const currentData = normalizeSyncData(stored.data);
      const history = Array.isArray(stored.history) ? stored.history
        .filter((item) => item && Number.isSafeInteger(item.revision) && item.revision >= 0 && item.revision <= stored.revision)
        .map((item) => ({ revision: item.revision, updatedAt: finiteTime(item.updatedAt, 0), data: normalizeSyncData(item.data) })) : [];
      if (!history.some((item) => item.revision === stored.revision)) history.push({ revision: stored.revision, updatedAt: finiteTime(stored.updatedAt, 0), data: currentData });
      document = { version: 1, revision: stored.revision, updatedAt: finiteTime(stored.updatedAt, 0), data: currentData, history: history.sort((a, b) => a.revision - b.revision).slice(-MAX_SYNC_REVISIONS) };
    } catch (error) {
      throw new Error(`تعذر فتح ملف المزامنة المشفر: ${error.message}`);
    }
  }

  function persist(nextDocument) {
    ensurePrivateDirectory(path.dirname(absoluteStorePath));
    const temporaryPath = `${absoluteStorePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(temporaryPath, encryptDocument(nextDocument, key), { mode: 0o600 });
    fs.renameSync(temporaryPath, absoluteStorePath);
    try { fs.chmodSync(absoluteStorePath, 0o600); } catch {}
  }

  function snapshot() {
    return { revision: document.revision, updatedAt: document.updatedAt, data: document.data };
  }

  function update({ baseRevision, data } = {}) {
    if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) throw httpError("إصدار المزامنة الأساسي غير صالح.", 400);
    const incoming = normalizeSyncData(data);
    const base = document.history.find((item) => item.revision === baseRevision);
    if (!base) {
      throw Object.assign(httpError("تغيّرت بيانات المزامنة أثناء غياب هذا الجهاز. ستتم إعادة المحاولة بمزج محافظ.", 409), {
        current: snapshot(),
        baseUnavailable: true,
      });
    }
    const merged = normalizeSyncData(SyncCore.mergeSyncData({ local: incoming, remote: document.data, base: base.data }));
    if (SyncCore.sameSyncData(merged, document.data)) return { ...snapshot(), changed: false };

    const updatedAt = Date.now();
    const revision = document.revision + 1;
    const nextDocument = {
      version: 1,
      revision,
      updatedAt,
      data: merged,
      history: [...document.history, { revision, updatedAt, data: merged }].slice(-MAX_SYNC_REVISIONS),
    };
    persist(nextDocument);
    document = nextDocument;
    return { ...snapshot(), changed: true };
  }

  function revisionStatus(since) {
    return { revision: document.revision, updatedAt: document.updatedAt, changed: since !== document.revision };
  }

  return { get: snapshot, update, revisionStatus, storePath: absoluteStorePath, keyPath: absoluteKeyPath };
}

module.exports = {
  MAX_SYNC_BYTES,
  MAX_CHATS,
  MAX_MESSAGES_PER_CHAT,
  normalizeSyncData,
  createSyncStore,
};
