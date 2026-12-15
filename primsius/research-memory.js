"use strict";

// Research memory with provenance.
//
// Every fact keeps its value, unit, the exact source URL it came from, the date
// it was read, and a freshness window for its kind. A run loads what is already
// known for a topic and asks only for the delta instead of re-researching the
// same ground every night.
//
// Two rules matter more than the storage:
//   - a contradiction is never resolved silently. When the same key comes back
//     with a different value, both facts stay, both keep their own source, and
//     both are marked as conflicting with each other. The user decides.
//   - an expired window marks a fact stale; it never deletes it. A number with
//     no date on it is the problem this module exists to fix, so the date and
//     the source travel with the value forever.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const MAX_FACTS = 20000;
const MAX_VALUE_CHARS = 400;
const MAX_UNIT_CHARS = 24;
const MAX_SOURCE_URL_CHARS = 2000;
const MAX_TOPIC_CHARS = 120;
const MAX_KEY_CHARS = 160;

// Days a fact of each kind stays usable before it is marked stale. A price moves
// weekly, a tax rate yearly-ish, a specification rarely. Callers may override per
// fact, but the default is what makes "is this number still true?" answerable.
const FRESHNESS_WINDOWS_DAYS = Object.freeze({
  price: 7,
  rate: 30,
  fee: 30,
  count: 30,
  date: 90,
  spec: 180,
  statement: 30,
});

const DEFAULT_WINDOW_DAYS = 30;

function nowIso(now) {
  return new Date(now()).toISOString();
}

function normalizeText(value) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
}

function normalizeTopic(value) {
  return normalizeText(value).toLowerCase().slice(0, MAX_TOPIC_CHARS);
}

function normalizeKey(value) {
  return normalizeText(value).toLowerCase().slice(0, MAX_KEY_CHARS);
}

function parseReadAt(value) {
  if (value == null) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function isHttpUrl(value) {
  if (typeof value !== "string" || value.length > MAX_SOURCE_URL_CHARS) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function valuesDiffer(a, b) {
  const left = normalizeText(a);
  const right = normalizeText(b);
  if (left === right) return false;
  const leftNumber = Number(left.replace(/,/g, ""));
  const rightNumber = Number(right.replace(/,/g, ""));
  if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) return leftNumber !== rightNumber;
  return true;
}

function createResearchMemory(options = {}) {
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const storePath = path.resolve(options.storePath || path.join(require("node:os").homedir(), ".primsius", "research-memory.json"));

  let state = load();

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
      const facts = Array.isArray(parsed?.facts) ? parsed.facts.filter((fact) => fact && typeof fact.id === "string") : [];
      return { version: 1, facts };
    } catch (error) {
      if (error.code === "ENOENT") return { version: 1, facts: [] };
      throw new Error(`تعذر قراءة ذاكرة البحث: ${error.message}`);
    }
  }

  function persist() {
    fs.mkdirSync(path.dirname(storePath), { recursive: true, mode: 0o700 });
    const temporary = `${storePath}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, storePath);
    try { fs.chmodSync(storePath, 0o600); } catch {}
  }

  function windowFor(kind, override) {
    if (Number.isSafeInteger(override) && override > 0) return override;
    return FRESHNESS_WINDOWS_DAYS[kind] ?? DEFAULT_WINDOW_DAYS;
  }

  function freshness(fact, at = now()) {
    const readAt = Date.parse(fact.readAt);
    const expiresAt = readAt + fact.windowDays * 86400000;
    const ageDays = Math.max(0, Math.floor((at - readAt) / 86400000));
    const daysLeft = Math.ceil((expiresAt - at) / 86400000);
    return { ageDays, daysLeft, stale: at >= expiresAt, expiresAt: new Date(expiresAt).toISOString() };
  }

  function validate(input) {
    const topic = normalizeTopic(input?.topic);
    const key = normalizeKey(input?.key ?? input?.label);
    if (!topic) throw Object.assign(new Error("كل رقم أو حقيقة تحتاج موضوعًا (topic)."), { status: 400 });
    if (!key) throw Object.assign(new Error("كل حقيقة تحتاج مفتاحًا يصفها (key)، مثل «سعر كيلو المنظف»."), { status: 400 });
    if (!isHttpUrl(input?.sourceUrl)) {
      throw Object.assign(new Error("لا تُقبل حقيقة بلا رابط مصدر http(s) صحيح؛ الرقم بلا مصدر لا يُحفظ."), { status: 400 });
    }
    const value = normalizeText(input?.value);
    if (!value) throw Object.assign(new Error("قيمة الحقيقة فارغة."), { status: 400 });
    if (value.length > MAX_VALUE_CHARS) throw Object.assign(new Error("قيمة الحقيقة أطول من الحد المسموح."), { status: 413 });
    const unit = normalizeText(input?.unit).slice(0, MAX_UNIT_CHARS);
    const kind = typeof input?.kind === "string" && Object.hasOwn(FRESHNESS_WINDOWS_DAYS, input.kind) ? input.kind : "statement";
    const readAt = parseReadAt(input?.readAt || nowIso(now));
    if (!readAt) throw Object.assign(new Error("تاريخ قراءة الحقيقة غير صالح."), { status: 400 });
    if (Date.parse(readAt) > now() + 60000) throw Object.assign(new Error("تاريخ القراءة في المستقبل غير مقبول."), { status: 400 });
    return {
      topic,
      key,
      value,
      unit,
      kind,
      readAt,
      windowDays: windowFor(kind, input?.windowDays),
      sourceUrl: input.sourceUrl,
      sourceTitle: normalizeText(input?.sourceTitle).slice(0, 200),
      note: normalizeText(input?.note).slice(0, 300),
    };
  }

  // Adding a fact never overwrites. A same-key fact with a different value keeps
  // both rows and links them as a conflict; a same-key fact with an identical
  // value only refreshes the read date, which is a re-confirmation, not a change.
  function record(input) {
    const clean = validate(input);
    const sameKey = state.facts.filter((fact) => fact.topic === clean.topic && fact.key === clean.key);
    const identical = sameKey.find((fact) => !fact.retractedAt && !valuesDiffer(fact.value, clean.value) && normalizeText(fact.unit) === clean.unit);
    if (identical) {
      identical.readAt = clean.readAt;
      identical.windowDays = clean.windowDays;
      identical.sourceUrl = clean.sourceUrl;
      identical.sourceTitle = clean.sourceTitle || identical.sourceTitle;
      identical.confirmedCount = (identical.confirmedCount || 1) + 1;
      identical.updatedAt = nowIso(now);
      persist();
      return { fact: identical, action: "reconfirmed", conflictsWith: identical.conflictsWith || [] };
    }
    const fact = {
      id: `fact-${crypto.randomBytes(8).toString("hex")}`,
      ...clean,
      createdAt: nowIso(now),
      updatedAt: nowIso(now),
      confirmedCount: 1,
      conflictsWith: sameKey.filter((other) => !other.retractedAt).map((other) => other.id),
    };
    for (const other of sameKey) {
      if (other.retractedAt) continue;
      other.conflictsWith = [...new Set([...(other.conflictsWith || []), fact.id])];
      other.updatedAt = fact.createdAt;
    }
    state.facts.push(fact);
    if (state.facts.length > MAX_FACTS) state.facts = state.facts.slice(-MAX_FACTS);
    persist();
    return { fact, action: fact.conflictsWith.length ? "conflict" : "added", conflictsWith: fact.conflictsWith };
  }

  function decorate(fact, at = now()) {
    const info = freshness(fact, at);
    return {
      ...fact,
      status: info.stale ? "stale" : "fresh",
      ageDays: info.ageDays,
      daysLeft: info.daysLeft,
      expiresAt: info.expiresAt,
    };
  }

  function factsFor(topic, options = {}) {
    const normalized = normalizeTopic(topic);
    const at = now();
    const facts = state.facts
      .filter((fact) => fact.topic === normalized && !fact.retractedAt)
      .map((fact) => decorate(fact, at))
      .filter((fact) => options.includeStale === true || fact.status === "fresh");
    return facts.sort((a, b) => String(b.readAt).localeCompare(String(a.readAt)));
  }

  // The start of a run: what is already known, what has gone stale, what is
  // contested, and which expected keys still have nothing behind them.
  function brief(topic, expectedKeys = []) {
    const all = factsFor(topic, { includeStale: true });
    const fresh = all.filter((fact) => fact.status === "fresh");
    const stale = all.filter((fact) => fact.status === "stale");
    const conflictGroups = [];
    const seen = new Set();
    for (const fact of all) {
      const group = [fact.id, ...(fact.conflictsWith || [])].sort();
      const signature = group.join("|");
      if (!fact.conflictsWith?.length || seen.has(signature)) continue;
      seen.add(signature);
      conflictGroups.push(group.map((id) => all.find((item) => item.id === id)).filter(Boolean));
    }
    const knownKeys = new Set(all.map((fact) => fact.key));
    const missing = expectedKeys.map(normalizeKey).filter((key) => key && !knownKeys.has(key));
    return {
      topic: normalizeTopic(topic),
      fresh,
      stale,
      conflicts: conflictGroups,
      missing,
      counts: { fresh: fresh.length, stale: stale.length, conflicts: conflictGroups.length, missing: missing.length },
      // What a run should actually search for: only the delta.
      searchFor: [...missing, ...stale.map((fact) => fact.key)],
    };
  }

  // Kept for callers that sweep on a schedule; freshness is also computed on read,
  // so a fact never appears fresh just because nobody ran the sweep.
  function markStale(at = now()) {
    const changed = [];
    for (const fact of state.facts) {
      if (fact.retractedAt) continue;
      const info = freshness(fact, at);
      const status = info.stale ? "stale" : "fresh";
      if (fact.lastStatus !== status) {
        fact.lastStatus = status;
        fact.updatedAt = new Date(at).toISOString();
        changed.push({ id: fact.id, status });
      }
    }
    if (changed.length) persist();
    return changed;
  }

  function retract(id, reason) {
    const fact = state.facts.find((item) => item.id === id);
    if (!fact) return null;
    fact.retractedAt = nowIso(now);
    fact.retractReason = normalizeText(reason).slice(0, 200);
    persist();
    return fact;
  }

  function list(options = {}) {
    const at = now();
    return state.facts
      .filter((fact) => options.includeRetracted === true || !fact.retractedAt)
      .map((fact) => decorate(fact, at));
  }

  return { storePath, record, factsFor, brief, markStale, retract, list, freshness, windows: FRESHNESS_WINDOWS_DAYS };
}

module.exports = Object.freeze({ createResearchMemory, FRESHNESS_WINDOWS_DAYS, DEFAULT_WINDOW_DAYS });
