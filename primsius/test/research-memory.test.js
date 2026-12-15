"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createResearchMemory } = require("../research-memory.js");

const DAY = 86400000;
const BASE = Date.parse("2026-12-14T08:00:00Z");

async function makeMemory(t, startAt = BASE) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-research-memory-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let clock = startAt;
  const storePath = path.join(directory, "memory.json");
  const memory = createResearchMemory({ storePath, now: () => clock });
  return { memory, directory, storePath, advance: (ms) => { clock += ms; }, set: (value) => { clock = value; } };
}

const FACT = {
  topic: "أسعار المنظفات",
  key: "سعر لتر منظف عادي",
  value: "15.98",
  unit: "جنيه/لتر",
  kind: "price",
  sourceUrl: "https://example.com/prices/detergent",
  sourceTitle: "نشرة أسعار المنظفات",
  readAt: "2026-12-13T21:00:00Z",
};

test("a fact keeps its value, unit, source URL and read date", async (t) => {
  const { memory } = await makeMemory(t);
  const result = memory.record(FACT);
  assert.equal(result.action, "added");
  const [fact] = memory.factsFor("أسعار المنظفات");
  assert.equal(fact.value, "15.98");
  assert.equal(fact.unit, "جنيه/لتر");
  assert.equal(fact.sourceUrl, FACT.sourceUrl);
  assert.equal(fact.readAt, "2026-12-13T21:00:00.000Z");
  assert.equal(fact.windowDays, 7, "a price keeps a weekly window");
  assert.equal(fact.status, "fresh");
  assert.equal(fact.daysLeft, 7);
});

test("a fact without a source URL is refused", async (t) => {
  const { memory } = await makeMemory(t);
  assert.throws(() => memory.record({ ...FACT, sourceUrl: "" }), /رابط مصدر/);
  assert.throws(() => memory.record({ ...FACT, sourceUrl: "ftp://example.com/x" }), /رابط مصدر/);
  assert.throws(() => memory.record({ ...FACT, sourceUrl: "not a url" }), /رابط مصدر/);
  assert.throws(() => memory.record({ ...FACT, readAt: "2030-01-01T00:00:00Z" }), /المستقبل/);
  assert.equal(memory.list().length, 0);
});

test("a contradicting value is kept beside the old one with both sources", async (t) => {
  const { memory } = await makeMemory(t);
  const first = memory.record(FACT);
  const second = memory.record({ ...FACT, value: "17.50", sourceUrl: "https://another.example/prices", readAt: "2026-12-14T07:00:00Z" });
  assert.equal(second.action, "conflict");
  assert.deepEqual(second.conflictsWith, [first.fact.id]);
  const facts = memory.factsFor("أسعار المنظفات");
  assert.equal(facts.length, 2, "neither fact replaces the other");
  const values = facts.map((fact) => fact.value).sort();
  assert.deepEqual(values, ["15.98", "17.50"]);
  const sources = facts.map((fact) => fact.sourceUrl).sort();
  assert.deepEqual(sources, ["https://another.example/prices", FACT.sourceUrl]);

  const brief = memory.brief("أسعار المنظفات");
  assert.equal(brief.conflicts.length, 1);
  assert.equal(brief.conflicts[0].length, 2);
  assert.deepEqual(brief.conflicts[0].map((fact) => fact.value).sort(), ["15.98", "17.50"]);
});

test("re-confirming the same value refreshes the date instead of duplicating the fact", async (t) => {
  const { memory } = await makeMemory(t);
  memory.record(FACT);
  const again = memory.record({ ...FACT, readAt: "2026-12-14T06:00:00Z" });
  assert.equal(again.action, "reconfirmed");
  assert.equal(memory.list().length, 1);
  assert.equal(again.fact.readAt, "2026-12-14T06:00:00.000Z");
  assert.equal(again.fact.confirmedCount, 2);
});

test("an expired window marks the fact stale and keeps it", async (t) => {
  const { memory, advance } = await makeMemory(t);
  memory.record(FACT);
  advance(8 * DAY);
  const stale = memory.factsFor("أسعار المنظفات");
  assert.equal(stale.length, 0, "a stale fact is not offered as current knowledge");
  const all = memory.factsFor("أسعار المنظفات", { includeStale: true });
  assert.equal(all.length, 1);
  assert.equal(all[0].status, "stale");
  assert.equal(memory.list().length, 1, "stale facts are never deleted");
});

test("a brief loads what is known and asks only for the delta", async (t) => {
  const { memory, advance } = await makeMemory(t);
  memory.record(FACT);
  memory.record({ topic: "أسعار المنظفات", key: "سعر لتر منظف مركز", value: "22", unit: "جنيه/لتر", kind: "price", sourceUrl: "https://example.com/prices/concentrate", readAt: "2026-12-01T00:00:00Z" });
  advance(9 * DAY);

  const brief = memory.brief("أسعار المنظفات", ["سعر لتر منظف عادي", "سعر لتر منظف مركز", "سعر عبوة 5 لتر"]);
  assert.equal(brief.counts.fresh, 0);
  assert.equal(brief.counts.stale, 2);
  assert.deepEqual(brief.missing, ["سعر عبوة 5 لتر"]);
  assert.deepEqual(brief.searchFor, ["سعر عبوة 5 لتر", "سعر لتر منظف عادي", "سعر لتر منظف مركز"].sort((a, b) => brief.searchFor.indexOf(a) - brief.searchFor.indexOf(b)));
  assert.equal(brief.fresh.length, 0, "nothing stale is presented as known");
});

test("a fresh brief returns the known facts and no search work for them", async (t) => {
  const { memory } = await makeMemory(t);
  memory.record(FACT);
  const brief = memory.brief("أسعار المنظفات", ["سعر لتر منظف عادي"]);
  assert.equal(brief.counts.fresh, 1);
  assert.deepEqual(brief.missing, []);
  assert.deepEqual(brief.searchFor, []);
  assert.equal(brief.fresh[0].value, "15.98");
});

test("facts survive a restart with their provenance", async (t) => {
  const { memory, storePath } = await makeMemory(t);
  memory.record(FACT);
  const reopened = createResearchMemory({ storePath, now: () => BASE });
  const [fact] = reopened.factsFor("أسعار المنظفات");
  assert.equal(fact.value, "15.98");
  assert.equal(fact.sourceUrl, FACT.sourceUrl);
  assert.equal(fact.readAt, "2026-12-13T21:00:00.000Z");
  const raw = await fs.readFile(storePath, "utf8");
  assert.match(raw, /"sourceUrl"/);
  assert.match(raw, /"windowDays": 7/);
});

test("a retracted fact stays out of the way without erasing the record", async (t) => {
  const { memory } = await makeMemory(t);
  const { fact } = memory.record(FACT);
  memory.retract(fact.id, "المصدر سحب النشرة");
  assert.equal(memory.factsFor("أسعار المنظفات").length, 0);
  assert.equal(memory.list().length, 0);
  const everything = memory.list({ includeRetracted: true });
  assert.equal(everything.length, 1);
  assert.equal(everything[0].retractReason, "المصدر سحب النشرة");
});
