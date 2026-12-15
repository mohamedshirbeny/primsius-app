"use strict";

// SQLite in the exported package rides on Node's built-in `node:sqlite`.
// That module is not present in every Node build the app declares support for
// (it arrived in Node 22.5 behind a flag and is unflagged from 22.13 / 24),
// so the package asks the runtime whether the capability exists instead of
// comparing version numbers. A hard version gate used to throw on Node 22
// builds where `node:sqlite` was in fact available, and it gave the JSON
// default no way to boot at all.
//
// Nothing here changes storage silently: if the capability is missing the
// caller must stop with a clear message. Falling back from SQLite to JSON
// would swap a project's database behind the user's back.

const REQUIRED_MAJOR = 22;

let cached = null;

function nodeVersion() {
  return String(process.versions.node || "");
}

function probeDatabaseSync(DatabaseSync) {
  const database = new DatabaseSync(":memory:");
  try {
    database.exec('CREATE TABLE "_primsius_probe" ("value" TEXT NOT NULL) STRICT');
    database.exec('INSERT INTO "_primsius_probe" ("value") VALUES (\'ok\')');
    const row = database.prepare('SELECT "value" FROM "_primsius_probe"').get();
    if (!row || row.value !== "ok") throw new Error("SQLite probe returned an unexpected row.");
  } finally {
    try { database.close(); } catch { /* the probe database is disposable */ }
  }
}

function detectSQLiteSupport() {
  if (cached) return cached;
  const major = Number.parseInt(nodeVersion().split(".")[0], 10);
  const base = { version: nodeVersion(), requiredMajor: REQUIRED_MAJOR };
  if (!Number.isInteger(major) || major < REQUIRED_MAJOR) {
    cached = {
      ...base,
      available: false,
      experimental: false,
      reason: "node_too_old",
      message: `تخزين SQLite يحتاج Node.js ${REQUIRED_MAJOR} أو أحدث مع وحدة node:sqlite؛ هذا الإصدار هو ${nodeVersion()}.`,
    };
    return cached;
  }
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require("node:sqlite"));
  } catch (error) {
    cached = {
      ...base,
      available: false,
      experimental: false,
      reason: error && error.code ? error.code : "sqlite_module_missing",
      message: `وحدة node:sqlite غير متاحة في هذا الإصدار من Node (${nodeVersion()}). استخدم Node.js 24 أو أحدث، أو أعد التصدير بقاعدة JSON.`,
    };
    return cached;
  }
  if (typeof DatabaseSync !== "function") {
    cached = {
      ...base,
      available: false,
      experimental: false,
      reason: "sqlite_module_incomplete",
      message: `وحدة node:sqlite موجودة في ${nodeVersion()} لكنها لا توفر DatabaseSync. استخدم Node.js 24 أو أحدث، أو أعد التصدير بقاعدة JSON.`,
    };
    return cached;
  }
  try {
    probeDatabaseSync(DatabaseSync);
  } catch (error) {
    cached = {
      ...base,
      available: false,
      experimental: false,
      reason: "sqlite_probe_failed",
      message: `تعذر تشغيل SQLite المدمج في Node (${nodeVersion()}): ${error && error.message ? error.message : "خطأ غير معروف"}. استخدم Node.js 24 أو أحدث، أو أعد التصدير بقاعدة JSON.`,
    };
    return cached;
  }
  cached = { ...base, available: true, experimental: major < 24, reason: null, message: null };
  return cached;
}

function assertSQLiteSupport(action = "تشغيل قاعدة SQLite") {
  const support = detectSQLiteSupport();
  if (!support.available) {
    const error = new Error(`${action} غير ممكن في هذه البيئة. ${support.message}`);
    error.code = "sqlite_unavailable";
    error.sqliteSupport = support;
    throw error;
  }
  return support;
}

function sqliteSupportSummary() {
  const support = detectSQLiteSupport();
  return {
    available: support.available,
    version: support.version,
    requiredMajor: support.requiredMajor,
    experimental: support.experimental,
    reason: support.reason,
  };
}

module.exports = Object.freeze({ REQUIRED_MAJOR, detectSQLiteSupport, assertSQLiteSupport, sqliteSupportSummary });
