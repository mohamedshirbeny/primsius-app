"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createCostGuard } = require("../cost-guard.js");

const BASE = Date.parse("2026-12-14T08:00:00Z");

async function makeGuard(t, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-cost-guard-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let clock = BASE;
  const logPath = path.join(directory, "cost-log.jsonl");
  const guard = createCostGuard({ logPath, now: () => clock, ...options });
  return { guard, logPath, advance: (ms) => { clock += ms; } };
}

const CALL = { runId: "run-1", taskType: "nightly", provider: "gemini", model: "gemini-4-hydrogen", promptTokens: 600, completionTokens: 400, totalTokens: 1000, costUsd: 0.002 };

test("a call under every ceiling is allowed", async (t) => {
  const { guard } = await makeGuard(t, { perRunTokens: 5000, perDayTokens: 20000, perDayUsd: 1 });
  assert.equal(guard.check({ runId: "run-1" }).allowed, true);
  guard.record(CALL);
  const after = guard.check({ runId: "run-1" });
  assert.equal(after.allowed, true);
  assert.equal(after.run.tokens, 1000);
});

test("the per-run ceiling stops the next call and names itself", async (t) => {
  const { guard } = await makeGuard(t, { perRunTokens: 1000 });
  guard.record(CALL);
  const decision = guard.check({ runId: "run-1" });
  assert.equal(decision.allowed, false);
  assert.equal(decision.ceiling, "run_tokens");
  assert.equal(decision.limit, 1000);
  assert.equal(decision.used, 1000);
  assert.match(decision.message, /سقف 1000 توكن/);
  assert.equal(guard.check({ runId: "run-2" }).allowed, true, "a different run has its own budget");
});

test("the per-day token ceiling stops work across runs", async (t) => {
  const { guard } = await makeGuard(t, { perDayTokens: 1500 });
  guard.record({ ...CALL, runId: "run-1", totalTokens: 1000 });
  assert.equal(guard.check({ runId: "run-2" }).allowed, true);
  guard.record({ ...CALL, runId: "run-2", totalTokens: 600 });
  const decision = guard.check({ runId: "run-3" });
  assert.equal(decision.allowed, false);
  assert.equal(decision.ceiling, "day_tokens");
  assert.equal(decision.used, 1600);
});

test("the per-day cost ceiling stops work and reports the spend", async (t) => {
  const { guard } = await makeGuard(t, { perDayUsd: 0.005 });
  guard.record({ ...CALL, costUsd: 0.004 });
  assert.equal(guard.check({ runId: "run-1" }).allowed, true);
  guard.record({ ...CALL, costUsd: 0.002 });
  const decision = guard.check({ runId: "run-1" });
  assert.equal(decision.allowed, false);
  assert.equal(decision.ceiling, "day_cost");
  assert.equal(decision.used, 0.006);
});

test("a new day starts with a fresh daily budget", async (t) => {
  const { guard, advance } = await makeGuard(t, { perDayTokens: 1000 });
  guard.record(CALL);
  assert.equal(guard.check({ runId: "run-1" }).allowed, false);
  advance(86400000);
  assert.equal(guard.check({ runId: "run-1" }).allowed, true);
});

test("an unpriced call still counts tokens, and its cost is not invented", async (t) => {
  const { guard } = await makeGuard(t, { perDayUsd: 0.001 });
  const entry = guard.record({ ...CALL, costUsd: null, costSource: "unpriced" });
  assert.equal(entry.costUsd, null);
  assert.equal(entry.costSource, "unpriced");
  assert.equal(guard.check({ runId: "run-1" }).allowed, true, "an unpriced call cannot trip a dollar ceiling it never claimed");
});

test("the summary cuts the same log by provider, day, key and task", async (t) => {
  const { guard } = await makeGuard(t);
  guard.record({ ...CALL, provider: "gemini", taskType: "nightly", keyId: "key-a", totalTokens: 1000, costUsd: 0.002 });
  guard.record({ ...CALL, provider: "groq", taskType: "forge", keyId: "key-b", totalTokens: 500, costUsd: 0.001 });
  guard.record({ ...CALL, provider: "gemini", taskType: "nightly", keyId: "key-a", totalTokens: 700, costUsd: null, costSource: "unpriced" });
  const summary = guard.summary();
  assert.equal(summary.totals.calls, 3);
  assert.equal(summary.totals.tokens, 2200);
  assert.equal(summary.totals.unpricedCalls, 1);
  assert.deepEqual(summary.byProvider.map((row) => [row.key, row.tokens]), [["gemini", 1700], ["groq", 500]]);
  assert.deepEqual(summary.byKey.map((row) => [row.key, row.calls]), [["key-a", 2], ["key-b", 1]]);
  assert.deepEqual(summary.byTask.map((row) => row.key).sort(), ["forge", "nightly"]);
  assert.equal(summary.byDay.length, 1);
  assert.equal(summary.byDay[0].key, "2026-12-14");
});

test("limits can be changed at runtime and survive a restart with the log", async (t) => {
  const { guard, logPath } = await makeGuard(t, { perRunTokens: 100 });
  guard.record(CALL);
  assert.equal(guard.check({ runId: "run-1" }).allowed, false);
  assert.deepEqual(guard.configure({ perRunTokens: 5000, perDayTokens: 90000 }), { perRunTokens: 5000, perDayTokens: 90000, perDayUsd: null });
  assert.equal(guard.check({ runId: "run-1" }).allowed, true);
  const reopened = createCostGuard({ logPath, now: () => BASE, perRunTokens: 5000 });
  assert.equal(reopened.runTotals("run-1").tokens, 1000, "the log is the source of truth after a restart");
});
