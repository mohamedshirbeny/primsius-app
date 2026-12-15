"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createDecisionLog, MAX_ENTRIES } = require("../decisions.js");

function freshLog() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "primsius-log-")), "decisions.json");
  return createDecisionLog({ file });
}

test("a recorded decision keeps its project, question and shape", () => {
  const log = freshLog();
  const entry = log.record({
    projectId: "dr-shark",
    question: "هل أخفض السعر؟",
    panelLabel: "التسعير (2 مقاعد)",
    seats: 2,
    counts: { go: 1, wait: 1 },
    costOfBeingWrong: "تكلفة الدفعة",
    settlingQuestion: "ما أرضية التكلفة؟",
  });
  assert.match(entry.id, /^dec-/);
  assert.equal(entry.projectId, "dr-shark");
  assert.deepEqual(entry.counts, { go: 1, wait: 1, no: 0, outOfLens: 0 });
  assert.ok(entry.savedAt);
  assert.equal(log.list("dr-shark").length, 1);
  assert.equal(log.list("tentel").length, 0);
});

test("the log survives a restart and keeps newest first", () => {
  const log = freshLog();
  log.record({ projectId: "a", question: "أول قرار" });
  log.record({ projectId: "a", question: "ثاني قرار" });
  const reopened = createDecisionLog({ file: log.file });
  const entries = reopened.list("a");
  assert.equal(entries.length, 2);
  assert.equal(entries[0].question, "ثاني قرار");
});

test("a decision without a project or a question is refused", () => {
  const log = freshLog();
  assert.throws(() => log.record({ question: "بلا مشروع" }), /مشروع/);
  assert.throws(() => log.record({ projectId: "a" }), /سؤال/);
});

test("the log is capped so it cannot grow without limit", () => {
  const log = freshLog();
  for (let index = 0; index < MAX_ENTRIES + 5; index += 1) {
    log.record({ projectId: "a", question: `قرار ${index}` });
  }
  const entries = log.list("a");
  assert.equal(entries.length, MAX_ENTRIES);
  assert.match(entries[0].question, new RegExp(`${MAX_ENTRIES + 4}`));
});

test("a corrupt file does not take the log down", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "primsius-bad-")), "decisions.json");
  fs.writeFileSync(file, "{ not json", "utf8");
  const log = createDecisionLog({ file });
  assert.deepEqual(log.list(), []);
  assert.ok(log.record({ projectId: "a", question: "بعد التلف" }));
});
