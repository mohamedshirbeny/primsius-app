"use strict";

// Natural-language scheduling, conservative by design.
//
// "كل يوم ٨ الصبح ابعتلي بريف" becomes a recurring schedule with a timezone.
// The parser never guesses: a bare hour with no morning/evening marker and no
// 24-hour form is refused and the question is handed back to the user, because a
// reminder that fires at the wrong half of the day is worse than one that asks.
//
// Parsing and saving are separate steps. `parse()` only proposes; the proposal
// carries the sentence to show the user. `save()` refuses anything that was not
// explicitly confirmed.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const MAX_TEXT_CHARS = 200;
const WEEKDAYS = Object.freeze({
  "الاحد": 0, "الأحد": 0, "احد": 0, "أحد": 0, "sunday": 0,
  "الاتنين": 1, "الإتنين": 1, "الاثنين": 1, "اثنين": 1, "monday": 1,
  "التلات": 2, "الثلاثاء": 2, "ثلاثاء": 2, "tuesday": 2,
  "الاربع": 3, "الأربع": 3, "الاربعاء": 3, "الأربعاء": 3, "wednesday": 3,
  "الخميس": 4, "خميس": 4, "thursday": 4,
  "الجمعة": 5, "جمعة": 5, "friday": 5,
  "السبت": 6, "سبت": 6, "saturday": 6,
});
const WEEKDAY_NAMES = Object.freeze(["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"]);

function toLatinDigits(value) {
  return String(value || "").replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
}

function normalize(value) {
  return toLatinDigits(value)
    .replace(/[\u064B-\u0652\u0670\u0640]/g, "")   // tashkeel and tatweel: «مساءً» and «مساء» must match
    .replace(/[إأآا]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

// Weekday words are matched in their normalized form so «جمعة» and «جمعه» both hit.
function weekdayIndex(text) {
  for (const [word, index] of Object.entries(WEEKDAYS)) {
    if (text.includes(normalize(word))) return index;
  }
  return null;
}

function isValidTimezone(zone) {
  if (typeof zone !== "string" || !zone.trim()) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return true; }
  catch { return false; }
}

// Hour/minute in the sentence, plus whether the sentence said morning or evening.
function parseTime(text) {
  const match = /(?:الساعه|الساعة)?\s*(\d{1,2})(?::(\d{2}))?\s*(?:دقيقه|دقيقة)?\s*(?:ال)?(صباحا|صباح|صبح|ص|مساءا|مساء|بالليل|ليل|م|ظهرا|ظهر)?/.exec(text);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  if (!Number.isInteger(hour) || hour > 23 || !Number.isInteger(minute) || minute > 59) return null;
  const marker = match[3] || "";
  const evening = /^(مساء|مساءا|بالليل|ليل|م|ظهرا|ظهر)$/.test(marker);
  const morning = /^(صباحا|صباح|صبح|ص)$/.test(marker);
  if (hour > 12 && (morning || evening)) return { ambiguous: true, reason: "hour_with_marker" };
  if (hour === 12 && morning) return { hour: 0, minute };
  if (hour === 12 && evening) return { hour: 12, minute };
  if (hour > 12) return { hour, minute };
  if (morning) return { hour: hour === 12 ? 0 : hour, minute };
  if (evening) return { hour: hour === 12 ? 12 : hour + 12, minute };
  return { ambiguous: true, reason: "no_am_pm", hour, minute };
}

function cronFor({ kind, hour, minute, weekday, dayOfMonth }) {
  if (kind === "daily") return `${minute} ${hour} * * *`;
  if (kind === "weekly") return `${minute} ${hour} * * ${weekday}`;
  return `${minute} ${hour} ${dayOfMonth} * *`;
}

function describe({ kind, hour, minute, weekday, dayOfMonth, timezone }) {
  const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  if (kind === "daily") return `كل يوم الساعة ${time} بتوقيت ${timezone}`;
  if (kind === "weekly") return `كل ${WEEKDAY_NAMES[weekday]} الساعة ${time} بتوقيت ${timezone}`;
  return `كل شهر يوم ${dayOfMonth} الساعة ${time} بتوقيت ${timezone}`;
}

function parseSchedule(input = {}) {
  const raw = String(input.text || "").slice(0, MAX_TEXT_CHARS);
  const text = normalize(raw);
  if (!text) return { ok: false, reason: "empty", question: "اكتب الجدولة، مثل: كل يوم ٨ الصبح ابعتلي بريف." };

  const timezone = input.timezone == null ? "Africa/Cairo" : String(input.timezone);
  if (!isValidTimezone(timezone)) {
    return { ok: false, reason: "bad_timezone", question: `المنطقة الزمنية «${timezone}» غير معروفة. استخدم اسمًا مثل Africa/Cairo.` };
  }

  let kind = null;
  let weekday = null;
  let dayOfMonth = null;
  if (/كل\s*يوم|يوميا|يوميًا|every day|daily/.test(text)) kind = "daily";
  else if (/كل\s*شهر|شهريا|شهريًا|monthly/.test(text)) kind = "monthly";
  else if (/كل\s*(?:اسبوع|جمعه)|اسبوعيا|أسبوعيًا|weekly/.test(text)) kind = "weekly";

  const foundWeekday = weekdayIndex(text);
  if (foundWeekday != null) { weekday = foundWeekday; if (!kind) kind = "weekly"; }

  const monthDay = /يوم\s*(\d{1,2})/.exec(text);
  if (kind === "monthly") {
    if (!monthDay) return { ok: false, reason: "day_of_month_missing", question: "أي يوم في الشهر؟ مثال: كل شهر يوم ١ الساعة ٩ الصبح." };
    dayOfMonth = Number(monthDay[1]);
    if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 28) {
      return { ok: false, reason: "day_of_month_invalid", question: "اختر يومًا بين ١ و٢٨ حتى يعمل الموعد في كل شهر." };
    }
  }
  if (kind === "weekly" && weekday == null) {
    return { ok: false, reason: "weekday_missing", question: "أي يوم في الأسبوع؟ مثال: كل جمعة الساعة ١٠ الصبح." };
  }
  if (!kind) {
    return { ok: false, reason: "frequency_missing", question: "كل إيه؟ مثال: كل يوم، أو كل جمعة، أو كل شهر يوم ١." };
  }

  // «كل شهر يوم ١ الساعة ٩ الصبح»: the day-of-month number must not be read as
  // the hour, so it is removed from the text the time parser sees.
  const timeText = kind === "monthly" ? text.replace(/يوم\s*\d{1,2}/, " ") : text;
  const time = parseTime(timeText);
  if (!time) return { ok: false, reason: "time_missing", question: "الساعة كام؟ مثال: كل يوم ٨ الصبح." };
  if (time.ambiguous && time.reason === "no_am_pm") {
    return {
      ok: false,
      reason: "ambiguous_hour",
      question: `«${time.hour}» صباحًا أم مساءً؟ اكتب «${time.hour} الصبح» أو «${time.hour} مساءً».`,
    };
  }
  if (time.ambiguous) {
    return { ok: false, reason: "ambiguous_hour", question: "اكتب الساعة بصيغة ٢٤ ساعة بلا صباح/مساء، أو أضف الصبح أو مساءً." };
  }

  const schedule = {
    kind,
    hour: time.hour,
    minute: time.minute,
    weekday: kind === "weekly" ? weekday : null,
    dayOfMonth: kind === "monthly" ? dayOfMonth : null,
    timezone,
  };
  const cron = cronFor(schedule);
  return {
    ok: true,
    needsConfirmation: true,
    schedule: { ...schedule, cron },
    description: describe(schedule),
    confirmationText: `هتتنفذ ${describe(schedule)}. تحب أحفظها؟`,
  };
}

function createScheduleStore(options = {}) {
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const storePath = path.resolve(options.storePath || path.join(require("node:os").homedir(), ".primsius", "schedules.json"));
  let state = load();

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
      return { version: 1, schedules: Array.isArray(parsed?.schedules) ? parsed.schedules : [] };
    } catch (error) {
      if (error.code === "ENOENT") return { version: 1, schedules: [] };
      throw new Error(`تعذر قراءة الجدولات: ${error.message}`);
    }
  }

  function persist() {
    fs.mkdirSync(path.dirname(storePath), { recursive: true, mode: 0o700 });
    const temporary = `${storePath}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, storePath);
    try { fs.chmodSync(storePath, 0o600); } catch {}
  }

  // Saving requires the caller to say the user saw the parsed schedule.
  function save(proposal, { confirmed = false, title = "", attachPdf = false } = {}) {
    if (!proposal || proposal.ok !== true || !proposal.schedule) {
      throw Object.assign(new Error("لا يمكن حفظ جدولة لم تُفهم بالكامل."), { status: 400 });
    }
    if (confirmed !== true) {
      throw Object.assign(new Error("الجدولة تحتاج تأكيدًا صريحًا بعد عرضها على المستخدم."), { status: 409, code: "confirmation_required" });
    }
    const record = {
      id: `sched-${crypto.randomBytes(6).toString("hex")}`,
      title: String(title || "").slice(0, 120) || "تذكير مجدول",
      ...proposal.schedule,
      description: proposal.description,
      // When set, the task that fires can attach a generated PDF report.
      attachPdf: options.attachPdf === true,
      createdAt: new Date(now()).toISOString(),
      updatedAt: new Date(now()).toISOString(),
      enabled: true,
    };
    state.schedules.push(record);
    persist();
    return record;
  }

  function update(id, patch = {}, { confirmed = false } = {}) {
    const record = state.schedules.find((item) => item.id === id);
    if (!record) return null;
    if (confirmed !== true) throw Object.assign(new Error("تعديل الجدولة يحتاج تأكيدًا صريحًا."), { status: 409, code: "confirmation_required" });
    if (patch.text != null) {
      const proposal = parseSchedule({ text: patch.text, timezone: patch.timezone || record.timezone });
      if (!proposal.ok) throw Object.assign(new Error(proposal.question), { status: 400 });
      Object.assign(record, proposal.schedule, { description: proposal.description });
    } else {
      if (patch.timezone != null) {
        if (!isValidTimezone(patch.timezone)) throw Object.assign(new Error("المنطقة الزمنية غير معروفة."), { status: 400 });
        record.timezone = patch.timezone;
      }
      if (Number.isInteger(patch.hour) && patch.hour >= 0 && patch.hour <= 23) record.hour = patch.hour;
      if (Number.isInteger(patch.minute) && patch.minute >= 0 && patch.minute <= 59) record.minute = patch.minute;
    }
    record.cron = cronFor(record);
    record.description = describe(record);
    record.updatedAt = new Date(now()).toISOString();
    if (patch.title != null) record.title = String(patch.title).slice(0, 120);
    if (typeof patch.enabled === "boolean") record.enabled = patch.enabled;
    if (typeof patch.attachPdf === "boolean") record.attachPdf = patch.attachPdf;
    persist();
    return record;
  }

  function remove(id) {
    const index = state.schedules.findIndex((item) => item.id === id);
    if (index < 0) return false;
    state.schedules.splice(index, 1);
    persist();
    return true;
  }

  function list() {
    return state.schedules.map((record) => ({ ...record }));
  }

  return { storePath, save, update, remove, list };
}

module.exports = Object.freeze({ parseSchedule, createScheduleStore, isValidTimezone, cronFor, WEEKDAY_NAMES });
