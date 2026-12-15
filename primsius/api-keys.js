"use strict";

// API keys for the OpenAI-compatible endpoint (/v1). A key is the only thing a
// calling program holds, so the rules are narrow on purpose:
//
//   - the key itself is never stored, only its SHA-256 hash and a short prefix
//     for display; it is shown once, at creation;
//   - a key names the providers it may use and a monthly token ceiling;
//   - revoking a key takes effect on the next request, and revoked keys are
//     kept so the ledger can still resolve them;
//   - every call appends one line to the usage ledger.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const KEY_PREFIX = "psk_";
const KEY_PATTERN = /^psk_[A-Za-z0-9_-]{43}$/;
const MAX_LABEL_CHARS = 60;

function nowIso(now) {
  return new Date(now()).toISOString();
}

function monthKey(now) {
  return new Date(now()).toISOString().slice(0, 7);
}

function hashKey(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest("hex");
}

function publicRecord(record) {
  return {
    id: record.id,
    label: record.label,
    prefix: record.prefix,
    providers: [...record.providers],
    monthlyTokenCeiling: record.monthlyTokenCeiling,
    createdAt: record.createdAt,
    lastUsedAt: record.lastUsedAt,
    revokedAt: record.revokedAt,
  };
}

function createApiKeyStore(options = {}) {
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const storePath = path.resolve(options.storePath || path.join(require("node:os").homedir(), ".primsius", "api-keys.json"));
  const ledgerPath = path.resolve(options.ledgerPath || path.join(require("node:os").homedir(), ".primsius", "api-usage.jsonl"));
  const maxKeys = Number.isSafeInteger(options.maxKeys) ? options.maxKeys : 50;

  let state = load();

  function load() {
    try {
      const raw = fs.readFileSync(storePath, "utf8");
      const parsed = JSON.parse(raw);
      const records = Array.isArray(parsed?.keys) ? parsed.keys : [];
      return {
        version: 1,
        keys: records.filter((record) => record && typeof record.id === "string" && typeof record.hash === "string"),
      };
    } catch (error) {
      if (error.code === "ENOENT") return { version: 1, keys: [] };
      throw new Error(`تعذر قراءة ملف مفاتيح واجهة API: ${error.message}`);
    }
  }

  function persist() {
    fs.mkdirSync(path.dirname(storePath), { recursive: true, mode: 0o700 });
    const temporary = `${storePath}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, storePath);
    try { fs.chmodSync(storePath, 0o600); } catch {}
  }

  function validateProviders(providers, allowedProviderIds) {
    if (providers == null || providers === "all") return [...allowedProviderIds];
    if (!Array.isArray(providers) || !providers.length) {
      throw Object.assign(new Error("حدد مزودًا واحدًا على الأقل للمفتاح أو كل المزودين."), { status: 400 });
    }
    const unique = [...new Set(providers)];
    const unknown = unique.filter((id) => !allowedProviderIds.includes(id));
    if (unknown.length) throw Object.assign(new Error(`مزود غير معروف في نطاق المفتاح: ${unknown.join(", ")}`), { status: 400 });
    return unique;
  }

  function create({ label, providers, monthlyTokenCeiling } = {}, allowedProviderIds = []) {
    if (state.keys.filter((record) => !record.revokedAt).length >= maxKeys) {
      throw Object.assign(new Error(`وصلت إلى الحد الأقصى ${maxKeys} مفتاحًا نشطًا. أبطِل مفتاحًا أولًا.`), { status: 409 });
    }
    const cleanLabel = typeof label === "string" ? label.trim().slice(0, MAX_LABEL_CHARS) : "";
    if (!cleanLabel) throw Object.assign(new Error("اكتب اسمًا قصيرًا للمفتاح حتى تعرف أين تستخدمه."), { status: 400 });
    let ceiling = null;
    if (monthlyTokenCeiling != null) {
      if (!Number.isSafeInteger(monthlyTokenCeiling) || monthlyTokenCeiling < 0) {
        throw Object.assign(new Error("سقف التوكنز الشهري يجب أن يكون عددًا صحيحًا غير سالب."), { status: 400 });
      }
      ceiling = monthlyTokenCeiling;
    }
    const key = `${KEY_PREFIX}${crypto.randomBytes(32).toString("base64url")}`;
    const record = {
      id: `key-${crypto.randomBytes(9).toString("hex")}`,
      label: cleanLabel,
      prefix: key.slice(0, KEY_PREFIX.length + 6),
      hash: hashKey(key),
      providers: validateProviders(providers, allowedProviderIds),
      monthlyTokenCeiling: ceiling,
      createdAt: nowIso(now),
      lastUsedAt: null,
      revokedAt: null,
    };
    state.keys.push(record);
    persist();
    // The plaintext key leaves this function exactly once.
    return { key, record: publicRecord(record) };
  }

  function list() {
    return state.keys.map(publicRecord);
  }

  function get(id) {
    const record = state.keys.find((item) => item.id === id);
    return record ? publicRecord(record) : null;
  }

  function revoke(id) {
    const record = state.keys.find((item) => item.id === id);
    if (!record) return null;
    if (!record.revokedAt) {
      record.revokedAt = nowIso(now);
      persist();
    }
    return publicRecord(record);
  }

  function authenticate(token) {
    if (typeof token !== "string" || !KEY_PATTERN.test(token)) return null;
    const hash = hashKey(token);
    for (const record of state.keys) {
      const stored = Buffer.from(record.hash, "hex");
      const presented = Buffer.from(hash, "hex");
      if (stored.length === presented.length && crypto.timingSafeEqual(stored, presented)) {
        if (record.revokedAt) return null;
        return { ...publicRecord(record), revokedAt: null };
      }
    }
    return null;
  }

  function touch(id) {
    const record = state.keys.find((item) => item.id === id);
    if (!record) return;
    record.lastUsedAt = nowIso(now);
    persist();
  }

  function readLedger(limitLines = 0) {
    let raw;
    try { raw = fs.readFileSync(ledgerPath, "utf8"); }
    catch (error) {
      if (error.code === "ENOENT") return [];
      throw new Error(`تعذر قراءة سجل الاستخدام: ${error.message}`);
    }
    const lines = raw.split("\n").filter((line) => line.trim());
    const slice = limitLines > 0 ? lines.slice(-limitLines) : lines;
    const entries = [];
    for (const line of slice) {
      try { entries.push(JSON.parse(line)); } catch { /* a torn line is skipped, not fatal */ }
    }
    return entries;
  }

  function usageForMonth(keyId, month = monthKey(now)) {
    let tokens = 0;
    let calls = 0;
    for (const entry of readLedger()) {
      if (entry.keyId !== keyId || entry.month !== month) continue;
      calls += 1;
      if (Number.isSafeInteger(entry.totalTokens)) tokens += entry.totalTokens;
    }
    return { month, tokens, calls };
  }

  function ceilingState(record, month = monthKey(now)) {
    const usage = usageForMonth(record.id, month);
    if (record.monthlyTokenCeiling == null) return { ...usage, ceiling: null, remaining: null, exceeded: false };
    const remaining = Math.max(0, record.monthlyTokenCeiling - usage.tokens);
    return { ...usage, ceiling: record.monthlyTokenCeiling, remaining, exceeded: usage.tokens >= record.monthlyTokenCeiling };
  }

  function recordUsage(entry) {
    const month = typeof entry.at === "string" ? entry.at.slice(0, 7) : monthKey(now);
    const line = JSON.stringify({
      at: entry.at || nowIso(now),
      month,
      keyId: entry.keyId,
      keyLabel: entry.keyLabel,
      keyPrefix: entry.keyPrefix,
      provider: entry.provider,
      model: entry.model,
      stream: entry.stream === true,
      status: entry.status || "ok",
      promptTokens: Number.isSafeInteger(entry.promptTokens) ? entry.promptTokens : null,
      completionTokens: Number.isSafeInteger(entry.completionTokens) ? entry.completionTokens : null,
      totalTokens: Number.isSafeInteger(entry.totalTokens) ? entry.totalTokens : null,
      costUsd: Number.isFinite(entry.costUsd) ? entry.costUsd : null,
      costSource: entry.costSource || "unpriced",
      requestId: entry.requestId || null,
    });
    fs.mkdirSync(path.dirname(ledgerPath), { recursive: true, mode: 0o700 });
    fs.appendFileSync(ledgerPath, `${line}\n`, { mode: 0o600 });
    try { fs.chmodSync(ledgerPath, 0o600); } catch {}
    return JSON.parse(line);
  }

  return {
    paths: { storePath, ledgerPath },
    create,
    list,
    get,
    revoke,
    authenticate,
    touch,
    usageForMonth,
    ceilingState,
    recordUsage,
    readLedger,
    monthKey: () => monthKey(now),
  };
}

module.exports = Object.freeze({ createApiKeyStore, KEY_PREFIX, KEY_PATTERN, hashKey });
