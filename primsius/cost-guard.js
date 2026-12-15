"use strict";

// Cost guard: ceilings that stop work before a provider is called.
//
// The rule that matters: enforcement happens on the way in, not after the spend.
// `check()` is called before the request; `record()` is called after it. A
// ceiling that is reached refuses the next call and says which ceiling it was
// (run, day tokens, or day cost) and what the limit was.
//
// The guard keeps its own append-only log so that per-run accounting works even
// for calls that never touch the /v1 ledger (chat, project teams, the forge).

const fs = require("node:fs");
const path = require("node:path");

const MAX_ENTRIES_IN_MEMORY = 50000;

function dayKey(at) {
  return new Date(at).toISOString().slice(0, 10);
}

function normalizeLimit(value) {
  if (value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function createCostGuard(options = {}) {
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const logPath = path.resolve(options.logPath || path.join(require("node:os").homedir(), ".primsius", "cost-log.jsonl"));
  const limits = {
    perRunTokens: normalizeLimit(options.perRunTokens),
    perDayTokens: normalizeLimit(options.perDayTokens),
    perDayUsd: normalizeLimit(options.perDayUsd),
  };
  const entries = load();

  function load() {
    try {
      const raw = fs.readFileSync(logPath, "utf8");
      return raw.split("\n").filter((line) => line.trim()).slice(-MAX_ENTRIES_IN_MEMORY).flatMap((line) => {
        try { return [JSON.parse(line)]; } catch { return []; }
      });
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw new Error(`تعذر قراءة سجل التكلفة: ${error.message}`);
    }
  }

  function tokensOf(entry) {
    return Number.isSafeInteger(entry.totalTokens) ? entry.totalTokens : 0;
  }

  function runTotals(runId, at = now()) {
    let tokens = 0;
    let costUsd = 0;
    let calls = 0;
    for (const entry of entries) {
      if (entry.runId !== runId) continue;
      tokens += tokensOf(entry);
      costUsd += Number.isFinite(entry.costUsd) ? entry.costUsd : 0;
      calls += 1;
    }
    return { runId, tokens, costUsd, calls };
  }

  function dayTotals(at = now()) {
    const day = dayKey(at);
    let tokens = 0;
    let costUsd = 0;
    let calls = 0;
    for (const entry of entries) {
      if (dayKey(entry.at) !== day) continue;
      tokens += tokensOf(entry);
      costUsd += Number.isFinite(entry.costUsd) ? entry.costUsd : 0;
      calls += 1;
    }
    return { day, tokens, costUsd, calls };
  }

  // Call this immediately before a provider request.
  function check({ runId = "default" } = {}) {
    const run = runTotals(runId);
    if (limits.perRunTokens != null && run.tokens >= limits.perRunTokens) {
      return {
        allowed: false,
        ceiling: "run_tokens",
        limit: limits.perRunTokens,
        used: run.tokens,
        message: `توقف التشغيل: بلغ هذا التشغيل سقف ${limits.perRunTokens} توكن (استُخدم ${run.tokens}). ارفع السقف أو ابدأ تشغيلًا جديدًا.`,
      };
    }
    const day = dayTotals();
    if (limits.perDayTokens != null && day.tokens >= limits.perDayTokens) {
      return {
        allowed: false,
        ceiling: "day_tokens",
        limit: limits.perDayTokens,
        used: day.tokens,
        message: `توقف اليوم: بلغ مجموع ${day.day} سقف ${limits.perDayTokens} توكن (استُخدم ${day.tokens}). لا مزيد من النداءات اليوم إلا بعد رفع السقف.`,
      };
    }
    if (limits.perDayUsd != null && day.costUsd >= limits.perDayUsd) {
      return {
        allowed: false,
        ceiling: "day_cost",
        limit: limits.perDayUsd,
        used: Number(day.costUsd.toFixed(6)),
        message: `توقف اليوم: بلغ مجموع ${day.day} سقف ${limits.perDayUsd} دولار (استُخدم ${Number(day.costUsd.toFixed(6))}).`,
      };
    }
    return { allowed: true, ceiling: null, run, day, limits: { ...limits } };
  }

  function record(input = {}) {
    const entry = {
      at: new Date(Number.isFinite(input.at) ? input.at : now()).toISOString(),
      runId: String(input.runId || "default").slice(0, 80),
      taskId: input.taskId ? String(input.taskId).slice(0, 80) : null,
      taskType: input.taskType ? String(input.taskType).slice(0, 40) : null,
      keyId: input.keyId ? String(input.keyId).slice(0, 60) : null,
      provider: String(input.provider || "unknown").slice(0, 40),
      model: String(input.model || "unknown").slice(0, 120),
      promptTokens: Number.isSafeInteger(input.promptTokens) ? input.promptTokens : null,
      completionTokens: Number.isSafeInteger(input.completionTokens) ? input.completionTokens : null,
      totalTokens: Number.isSafeInteger(input.totalTokens) ? input.totalTokens : null,
      costUsd: Number.isFinite(input.costUsd) ? input.costUsd : null,
      costSource: input.costSource || "unpriced",
    };
    fs.mkdirSync(path.dirname(logPath), { recursive: true, mode: 0o700 });
    fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    try { fs.chmodSync(logPath, 0o600); } catch {}
    entries.push(entry);
    if (entries.length > MAX_ENTRIES_IN_MEMORY) entries.splice(0, entries.length - MAX_ENTRIES_IN_MEMORY);
    return entry;
  }

  function configure(next = {}) {
    if (Object.hasOwn(next, "perRunTokens")) limits.perRunTokens = normalizeLimit(next.perRunTokens);
    if (Object.hasOwn(next, "perDayTokens")) limits.perDayTokens = normalizeLimit(next.perDayTokens);
    if (Object.hasOwn(next, "perDayUsd")) limits.perDayUsd = normalizeLimit(next.perDayUsd);
    return { ...limits };
  }

  // Aggregates for the usage page: the same log, four cuts.
  function summary({ days = 14 } = {}) {
    const cutoff = now() - days * 86400000;
    const recent = entries.filter((entry) => Date.parse(entry.at) >= cutoff);
    const bucket = (keyName) => {
      const map = new Map();
      for (const entry of recent) {
        const key = entry[keyName] || "unknown";
        const current = map.get(key) || { key, tokens: 0, costUsd: 0, calls: 0 };
        current.tokens += tokensOf(entry);
        current.costUsd += Number.isFinite(entry.costUsd) ? entry.costUsd : 0;
        current.calls += 1;
        map.set(key, current);
      }
      return [...map.values()].sort((a, b) => b.tokens - a.tokens);
    };
    const byDay = new Map();
    for (const entry of recent) {
      const key = dayKey(entry.at);
      const current = byDay.get(key) || { key, tokens: 0, costUsd: 0, calls: 0 };
      current.tokens += tokensOf(entry);
      current.costUsd += Number.isFinite(entry.costUsd) ? entry.costUsd : 0;
      current.calls += 1;
      byDay.set(key, current);
    }
    const priced = recent.filter((entry) => Number.isFinite(entry.costUsd)).length;
    return {
      limits: { ...limits },
      today: dayTotals(),
      byProvider: bucket("provider"),
      byDay: [...byDay.values()].sort((a, b) => b.key.localeCompare(a.key)),
      byKey: bucket("keyId"),
      byTask: bucket("taskType"),
      totals: {
        calls: recent.length,
        tokens: recent.reduce((sum, entry) => sum + tokensOf(entry), 0),
        costUsd: Number(recent.reduce((sum, entry) => sum + (Number.isFinite(entry.costUsd) ? entry.costUsd : 0), 0).toFixed(6)),
        unpricedCalls: recent.length - priced,
      },
    };
  }

  return { logPath, check, record, configure, summary, runTotals, dayTotals, limits: () => ({ ...limits }) };
}

module.exports = Object.freeze({ createCostGuard });
