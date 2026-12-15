"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { parseSchedule, createScheduleStore } = require("../scheduling.js");

test("«كل يوم ٨ الصبح» becomes a daily 08:00 schedule in Cairo time", () => {
  const result = parseSchedule({ text: "كل يوم ٨ الصبح ابعتلي بريف" });
  assert.equal(result.ok, true);
  assert.deepEqual(result.schedule, { kind: "daily", hour: 8, minute: 0, weekday: null, dayOfMonth: null, timezone: "Africa/Cairo", cron: "0 8 * * *" });
  assert.match(result.confirmationText, /كل يوم الساعة 08:00/);
  assert.equal(result.needsConfirmation, true);
});

test("Arabic-Indic digits, evening hours and minutes are understood", () => {
  const evening = parseSchedule({ text: "كل يوم ٦:٣٠ مساءً" });
  assert.equal(evening.schedule.hour, 18);
  assert.equal(evening.schedule.minute, 30);
  assert.equal(evening.schedule.cron, "30 18 * * *");
  const noon = parseSchedule({ text: "كل يوم ١٢ الظهر" });
  assert.equal(noon.schedule.hour, 12);
});

test("an hour without morning or evening is refused instead of guessed", () => {
  const result = parseSchedule({ text: "كل يوم ٨ ابعتلي بريف" });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "ambiguous_hour");
  assert.match(result.question, /صباحًا أم مساءً/);
});

test("a missing time, frequency or weekday is asked about, not invented", () => {
  assert.equal(parseSchedule({ text: "كل يوم ابعتلي بريف" }).reason, "time_missing");
  assert.equal(parseSchedule({ text: "ابعتلي بريف ٨ الصبح" }).reason, "frequency_missing");
  assert.equal(parseSchedule({ text: "كل أسبوع ١٠ الصبح" }).reason, "weekday_missing");
  assert.equal(parseSchedule({ text: "كل شهر ٩ الصبح" }).reason, "day_of_month_missing");
  assert.equal(parseSchedule({ text: "" }).reason, "empty");
});

test("weekly and monthly schedules produce the right cron and description", () => {
  const weekly = parseSchedule({ text: "كل جمعة ١٠ الصبح" });
  assert.equal(weekly.ok, true);
  assert.equal(weekly.schedule.kind, "weekly");
  assert.equal(weekly.schedule.weekday, 5);
  assert.equal(weekly.schedule.cron, "0 10 * * 5");
  assert.match(weekly.description, /كل الجمعة/);

  const monthly = parseSchedule({ text: "كل شهر يوم ١ الساعة ٩ الصبح" });
  assert.equal(monthly.ok, true);
  assert.equal(monthly.schedule.dayOfMonth, 1);
  assert.equal(monthly.schedule.cron, "0 9 1 * *");
});

test("an unknown timezone is rejected", () => {
  const result = parseSchedule({ text: "كل يوم ٨ الصبح", timezone: "Mars/Olympus" });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "bad_timezone");
});

test("a schedule cannot be saved before the user confirms it", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-sched-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createScheduleStore({ storePath: path.join(directory, "schedules.json") });
  const proposal = parseSchedule({ text: "كل يوم ٨ الصبح ابعتلي بريف" });
  assert.throws(() => store.save(proposal, { title: "بريف" }), { code: "confirmation_required" });
  assert.equal(store.list().length, 0);
  const saved = store.save(proposal, { confirmed: true, title: "بريف الصبح" });
  assert.equal(saved.title, "بريف الصبح");
  assert.equal(saved.cron, "0 8 * * *");
  assert.equal(saved.timezone, "Africa/Cairo");
  assert.equal(saved.enabled, true);
  assert.equal(store.list().length, 1);
});

test("a saved schedule can be edited and deleted, and survives a restart", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-sched-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const storePath = path.join(directory, "schedules.json");
  const store = createScheduleStore({ storePath });
  const saved = store.save(parseSchedule({ text: "كل يوم ٨ الصبح" }), { confirmed: true, title: "بريف" });

  assert.throws(() => store.update(saved.id, { hour: 9 }), { code: "confirmation_required" });
  const edited = store.update(saved.id, { text: "كل يوم ٩:١٥ مساءً" }, { confirmed: true });
  assert.equal(edited.hour, 21);
  assert.equal(edited.minute, 15);
  assert.equal(edited.cron, "15 21 * * *");

  const reopened = createScheduleStore({ storePath });
  assert.equal(reopened.list().length, 1);
  assert.equal(reopened.list()[0].cron, "15 21 * * *");

  assert.equal(reopened.remove(saved.id), true);
  assert.equal(reopened.remove(saved.id), false);
  assert.equal(reopened.list().length, 0);
});
