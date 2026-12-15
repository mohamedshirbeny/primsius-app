"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_CODE_LIFETIME_MS = 5 * 60 * 1000;
const DEFAULT_SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 12;
const MAX_ATTEMPTS = 5;
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;

function digest(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function normalizeCode(value) {
  return typeof value === "string" ? value.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
}

function safeName(value) {
  if (typeof value !== "string") return "متصفح مقترن";
  const cleaned = value.replace(/[\u0000-\u001f\u007f<>]/g, " ").trim().slice(0, 48);
  return cleaned || "متصفح مقترن";
}

function createPairingManager({
  storePath = path.join(require("node:os").homedir(), ".primsius", "pairings.json"),
  codeLifetimeMs = DEFAULT_CODE_LIFETIME_MS,
  sessionLifetimeMs = DEFAULT_SESSION_LIFETIME_MS,
  now = () => Date.now(),
} = {}) {
  let sessions = [];
  let pairingCode = null;
  let lastPersistedAt = 0;
  const attempts = new Map();

  try {
    const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
    if (Array.isArray(parsed.sessions)) {
      sessions = parsed.sessions.filter((item) => item && typeof item.id === "string"
        && typeof item.tokenHash === "string" && /^[a-f0-9]{64}$/.test(item.tokenHash)
        && typeof item.name === "string" && Number.isFinite(item.expiresAt));
    }
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }

  function persist() {
    const directory = path.dirname(storePath);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporaryPath = `${storePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(temporaryPath, JSON.stringify({ version: 1, sessions }), { mode: 0o600 });
    fs.renameSync(temporaryPath, storePath);
    try { fs.chmodSync(storePath, 0o600); } catch {}
    lastPersistedAt = now();
  }

  function pruneExpired() {
    const before = sessions.length;
    sessions = sessions.filter((item) => item.expiresAt > now());
    if (sessions.length !== before) persist();
  }

  function createCode() {
    const raw = crypto.randomBytes(8).toString("hex").toUpperCase();
    pairingCode = { digest: digest(raw), expiresAt: now() + codeLifetimeMs };
    return { code: raw.match(/.{1,4}/g).join("-"), expiresAt: pairingCode.expiresAt };
  }

  function claim({ code, deviceName, ip = "unknown" } = {}) {
    const currentTime = now();
    const key = String(ip).slice(0, 80);
    let attempt = attempts.get(key);
    if (!attempt || currentTime - attempt.startedAt >= ATTEMPT_WINDOW_MS) {
      if (!attempt && attempts.size >= 1000) {
        for (const [source, record] of attempts) {
          if (currentTime - record.startedAt >= ATTEMPT_WINDOW_MS) attempts.delete(source);
        }
        if (attempts.size >= 1000) attempts.delete(attempts.keys().next().value);
      }
      attempt = { count: 0, startedAt: currentTime };
      attempts.set(key, attempt);
    }
    if (attempt.count >= MAX_ATTEMPTS) {
      throw Object.assign(new Error("تجاوزت محاولات الاقتران المسموحة؛ حاول بعد 10 دقائق."), { status: 429 });
    }

    const normalized = normalizeCode(code);
    const suppliedDigest = digest(normalized);
    const codeMatches = pairingCode && pairingCode.expiresAt > currentTime
      && normalized.length === 16
      && crypto.timingSafeEqual(Buffer.from(suppliedDigest, "hex"), Buffer.from(pairingCode.digest, "hex"));
    if (!codeMatches) {
      attempt.count += 1;
      throw Object.assign(new Error("رمز الاقتران غير صالح أو انتهت صلاحيته."), { status: 403 });
    }

    pruneExpired();
    if (sessions.length >= MAX_SESSIONS) {
      throw Object.assign(new Error("وصلت إلى الحد الأقصى للأجهزة المقترنة؛ ألغِ جلسة قديمة أولًا."), { status: 409 });
    }

    const previousCode = pairingCode;
    pairingCode = null;
    attempts.delete(key);
    const token = crypto.randomBytes(32).toString("base64url");
    const session = {
      id: crypto.randomUUID(),
      tokenHash: digest(token),
      name: safeName(deviceName),
      createdAt: currentTime,
      lastSeenAt: currentTime,
      expiresAt: currentTime + sessionLifetimeMs,
    };
    sessions.push(session);
    try {
      persist();
    } catch (error) {
      sessions.pop();
      pairingCode = previousCode;
      throw error;
    }
    return { token, session: publicSession(session, true) };
  }

  function publicSession(session, current = false) {
    return { id: session.id, name: session.name, createdAt: session.createdAt, lastSeenAt: session.lastSeenAt, expiresAt: session.expiresAt, current };
  }

  function authenticate(token) {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    pruneExpired();
    const tokenHash = digest(token);
    const session = sessions.find((item) => item.tokenHash === tokenHash);
    if (!session) return null;
    const currentTime = now();
    if (currentTime - session.lastSeenAt > 5 * 60 * 1000) {
      session.lastSeenAt = currentTime;
      if (currentTime - lastPersistedAt > 60 * 1000) persist();
    }
    return { id: session.id, name: session.name };
  }

  function listSessions(currentId) {
    pruneExpired();
    return sessions.map((item) => publicSession(item, item.id === currentId));
  }

  function revoke(sessionId) {
    const before = sessions.length;
    sessions = sessions.filter((item) => item.id !== sessionId);
    if (sessions.length === before) return false;
    persist();
    return true;
  }

  return { createCode, claim, authenticate, listSessions, revoke };
}

module.exports = { createPairingManager, normalizeCode, safeName, DEFAULT_CODE_LIFETIME_MS, DEFAULT_SESSION_LIFETIME_MS };
