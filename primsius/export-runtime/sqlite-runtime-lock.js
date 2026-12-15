"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function acquireSQLiteRuntimeLock(directory, purpose = "تشغيل التطبيق") {
  const resolved = path.resolve(directory);
  if (resolved === path.parse(resolved).root) throw new Error("لا يمكن استخدام جذر القرص كمجلد بيانات للتطبيق.");
  fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
  const directoryStat = fs.lstatSync(resolved);
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) throw new Error("مجلد بيانات SQLite غير آمن.");
  fs.chmodSync(resolved, 0o700);

  const lockPath = path.join(resolved, ".primsius-runtime.lock");
  const record = { pid: process.pid, token: crypto.randomBytes(24).toString("hex"), purpose, startedAt: new Date().toISOString() };
  let descriptor;
  try {
    descriptor = fs.openSync(lockPath, "wx", 0o600);
    fs.writeFileSync(descriptor, JSON.stringify(record), "utf8");
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
  } catch (error) {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch {}
      try { fs.unlinkSync(lockPath); } catch {}
    }
    if (error.code === "EEXIST") {
      throw new Error("مجلد بيانات SQLite مقفول بالفعل. أوقف التطبيق الآخر أولًا؛ إذا تعطل سابقًا، احذف .primsius-runtime.lock بعد التأكد من عدم وجود عملية تستخدم البيانات.");
    }
    throw error;
  }

  let released = false;
  function release() {
    if (released) return;
    released = true;
    try {
      const stat = fs.lstatSync(lockPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return;
      const saved = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      if (saved.token === record.token && saved.pid === record.pid) fs.unlinkSync(lockPath);
    } catch (error) {
      if (error.code !== "ENOENT") return;
    }
  }

  return { path: lockPath, release };
}

module.exports = { acquireSQLiteRuntimeLock };
