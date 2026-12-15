"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline/promises");
const crypto = require("node:crypto");
const BuilderCore = require("../public/app-builder-core.js");
const ProjectDataStore = require("../project-data-store.js");
const { acquireSQLiteRuntimeLock } = require("./sqlite-runtime-lock.js");
const { createSQLiteProjectDataStore } = require("./sqlite-project-data-store.js");

const MAX_DATABASE_BYTES = ProjectDataStore.MAX_DATABASE_BYTES;
const ROOT = path.resolve(__dirname, "..");

function usage() {
  return "الاستخدام:\n  node export-runtime/sqlite-backup.js backup /path/to/backup.sqlite\n  node export-runtime/sqlite-backup.js restore /path/to/backup.sqlite [--yes]";
}

function readProject() {
  const project = JSON.parse(fs.readFileSync(path.join(ROOT, "public", "project.json"), "utf8"));
  if (project.databaseMode !== "sqlite") throw new Error("أداة النسخ والاستعادة متاحة لحزم SQLite فقط؛ لم تُنقل أو تُحوّل بيانات JSON.");
  if (typeof project.projectId !== "string" || !/^export-[a-f0-9]{32}$/.test(project.projectId)) throw new Error("معرّف التطبيق المصدّر غير صالح.");
  return { project, schema: BuilderCore.parseDatabaseSchema(project.schema) };
}

function getDataDirectory(project) {
  return process.env.PRIMSIUS_EXPORT_DATA_DIR
    ? path.resolve(process.env.PRIMSIUS_EXPORT_DATA_DIR)
    : path.join(os.homedir(), ".primsius", "exported-projects", project.projectId.slice("export-".length));
}

function requireSafeDatabaseFile(filename, options = {}) {
  let stat;
  try { stat = fs.lstatSync(filename); }
  catch (error) {
    if (error.code === "ENOENT" && options.allowMissing) return null;
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error("ملف قاعدة SQLite غير آمن؛ يلزم ملف عادي غير مرتبط أو رابط رمزي.");
  if (!options.allowOversized && stat.size > MAX_DATABASE_BYTES) throw new Error("ملف SQLite أكبر من حد 1 ميجابايت.");
  return stat;
}

function readPrivateSnapshot(filename) {
  const before = requireSafeDatabaseFile(filename);
  const noFollow = fs.constants.O_NOFOLLOW || 0;
  const descriptor = fs.openSync(filename, fs.constants.O_RDONLY | noFollow);
  try {
    const opened = fs.fstatSync(descriptor);
    if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new Error("تغيّر ملف SQLite أثناء فتحه؛ أُوقفت العملية.");
    }
    if (opened.size < 100 || opened.size > MAX_DATABASE_BYTES) throw new Error("ملف SQLite فارغ أو أكبر من حد 1 ميجابايت.");
    const bytes = fs.readFileSync(descriptor);
    const after = fs.fstatSync(descriptor);
    if (bytes.length !== opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs) {
      throw new Error("تغيّر ملف SQLite أثناء قراءته؛ أُوقفت العملية.");
    }
    return bytes;
  } finally {
    fs.closeSync(descriptor);
  }
}

function validateSnapshot(bytes, schema, projectId = "") {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "primsius-sqlite-validate-"));
  let store;
  try {
    store = createSQLiteProjectDataStore({ directory });
    store.initialize(schema);
    return store.validateBackup(bytes, schema, projectId);
  } finally {
    try { store?.close(); } catch {}
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function syncDirectory(directory) {
  if (process.platform === "win32") return;
  let descriptor;
  try {
    descriptor = fs.openSync(directory, fs.constants.O_RDONLY);
    fs.fsyncSync(descriptor);
  } catch (error) {
    if (!["EINVAL", "ENOTSUP", "EOPNOTSUPP", "EBADF"].includes(error.code)) throw error;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function writeDirectExclusive(filename, bytes) {
  let descriptor;
  let identity;
  try {
    descriptor = fs.openSync(filename, "wx", 0o600);
    fs.fchmodSync(descriptor, 0o600);
    const stat = fs.fstatSync(descriptor);
    identity = { dev: stat.dev, ino: stat.ino };
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
  } catch (error) {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch {}
      descriptor = undefined;
    }
    if (identity) {
      try {
        const current = fs.lstatSync(filename);
        if (current.dev === identity.dev && current.ino === identity.ino) fs.unlinkSync(filename);
      } catch {}
    }
    throw error;
  }
}

function writeExclusiveFile(filename, bytes) {
  const directory = path.dirname(filename);
  const temporary = path.join(directory, `.${path.basename(filename)}.${crypto.randomUUID()}.tmp`);
  let descriptor;
  let identity;
  let linked = false;
  try {
    descriptor = fs.openSync(temporary, "wx", 0o600);
    fs.fchmodSync(descriptor, 0o600);
    const stat = fs.fstatSync(descriptor);
    identity = { dev: stat.dev, ino: stat.ino };
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    try {
      fs.linkSync(temporary, filename);
      linked = true;
    } catch (error) {
      if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EINVAL"].includes(error.code)) throw error;
      writeDirectExclusive(filename, bytes);
    }
    syncDirectory(directory);
  } catch (error) {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch {}
      descriptor = undefined;
    }
    if (linked && identity) {
      try {
        const current = fs.lstatSync(filename);
        if (current.dev === identity.dev && current.ino === identity.ino) fs.unlinkSync(filename);
      } catch {}
    }
    throw error;
  } finally {
    if (descriptor !== undefined) try { fs.closeSync(descriptor); } catch {}
    try { fs.unlinkSync(temporary); } catch {}
  }
  syncDirectory(directory);
}

function ensureParentDirectory(filename) {
  const parent = path.dirname(filename);
  const stat = fs.statSync(parent);
  if (!stat.isDirectory()) throw new Error("المجلد المحدد للملف ليس مجلدًا.");
  return parent;
}

function formatBytes(bytes) {
  return `${bytes.toLocaleString("en-US")} بايت`;
}

function askForRestoreConfirmation(filename, details, yes) {
  const currentDatabase = details.currentExists ? "ستُستبدل البيانات الحالية بالكامل." : "لا توجد قاعدة حالية؛ ستُنشأ من النسخة.";
  const summary = [
    `ملف النسخة: ${filename}`,
    `الحجم: ${formatBytes(details.bytes)}`,
    `السجلات: ${details.total}`,
    `الجداول: ${details.tables.map(([name, count]) => `${name} (${count})`).join("، ") || "لا توجد جداول"}`,
    `الوجهة: ${details.target}`,
    details.backupIdentity,
    currentDatabase,
  ];
  console.log("معاينة الاستعادة — لا تُستورد بيانات JSON ولا تُغيّر المخططات تلقائيًا:");
  console.log(summary.map((line) => `- ${line}`).join("\n"));
  if (yes) {
    console.log("تم قبول الاستبدال عبر --yes.");
    return Promise.resolve(true);
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return Promise.reject(new Error("تتطلب الاستعادة تأكيدًا تفاعليًا؛ راجع المعاينة ثم أعد التشغيل مع --yes للموافقة صراحةً."));
  }
  const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
  return terminal.question("اكتب RESTORE لاستبدال قاعدة البيانات الحالية: ").then((answer) => {
    terminal.close();
    if (answer.trim() !== "RESTORE") throw new Error("أُلغيت الاستعادة؛ لم تُستبدل البيانات.");
    return true;
  }, (error) => {
    terminal.close();
    throw error;
  });
}

function atomicInstallDatabase(target, bytes, schema, projectId = "") {
  const directory = path.dirname(target);
  const suffix = crypto.randomUUID();
  const staged = path.join(directory, `.database.sqlite.${suffix}.restore`);
  const rollback = path.join(directory, `.database.sqlite.${suffix}.rollback`);
  const existing = requireSafeDatabaseFile(target, { allowMissing: true });
  if (existing && existing.size > MAX_DATABASE_BYTES) throw new Error("قاعدة البيانات الحالية أكبر من حد 1 ميجابايت؛ احفظها أو أزلها يدويًا قبل الاستعادة.");
  let oldPreserved = false;
  let installed = false;

  try {
    writeExclusiveFile(staged, bytes);
    if (existing) {
      if (process.platform === "win32") {
        fs.renameSync(target, rollback);
        oldPreserved = true;
      } else {
        fs.copyFileSync(target, rollback, fs.constants.COPYFILE_EXCL);
        fs.chmodSync(rollback, 0o600);
        const rollbackDescriptor = fs.openSync(rollback, fs.constants.O_RDONLY);
        try { fs.fsyncSync(rollbackDescriptor); }
        finally { fs.closeSync(rollbackDescriptor); }
        oldPreserved = true;
        syncDirectory(directory);
      }
    }

    fs.renameSync(staged, target);
    installed = true;
    fs.chmodSync(target, 0o600);
    syncDirectory(directory);
    const installedBytes = readPrivateSnapshot(target);
    validateSnapshot(installedBytes, schema, projectId);
  } catch (error) {
    try { fs.unlinkSync(staged); } catch {}
    if (oldPreserved) {
      try {
        if (installed) fs.unlinkSync(target);
        fs.renameSync(rollback, target);
        syncDirectory(directory);
      } catch (rollbackError) {
        throw new Error(`فشلت الاستعادة (${error.message}) وتعذر رد النسخة السابقة (${rollbackError.message})؛ احتفظ بملف التراجع ${rollback}.`);
      }
    } else if (installed) {
      try { fs.unlinkSync(target); syncDirectory(directory); } catch {}
    }
    throw error;
  }

  if (oldPreserved) {
    try { fs.unlinkSync(rollback); }
    catch (error) { return { rollbackPath: rollback, warning: `تعذر حذف نسخة التراجع؛ بقيت في ${rollback} (${error.message}).` }; }
    try { syncDirectory(directory); }
    catch (error) { return { rollbackPath: "", warning: `اكتملت الاستعادة لكن تعذرت مزامنة مجلد البيانات (${error.message}).` }; }
  }
  return { rollbackPath: "", warning: "" };
}

async function run(argv = process.argv.slice(2)) {
  const args = [...argv];
  const yes = args.includes("--yes");
  const positional = args.filter((item) => item !== "--yes");
  if (args.some((item) => item.startsWith("--") && item !== "--yes")) throw new Error(usage());
  const [command, file] = positional;
  if (!command || command === "--help" || command === "help") throw new Error(usage());
  if (!["backup", "restore"].includes(command) || !file || positional.length !== 2 || (yes && command !== "restore")) throw new Error(usage());

  const { project, schema } = readProject();
  const dataDirectory = getDataDirectory(project);
  const lock = acquireSQLiteRuntimeLock(dataDirectory, command === "backup" ? "نسخ احتياطي" : "استعادة نسخة");
  try {
    const target = path.join(dataDirectory, "database.sqlite");
    if (command === "backup") {
      requireSafeDatabaseFile(target);
      const destination = path.resolve(file);
      ensureParentDirectory(destination);
      if (fs.existsSync(destination)) throw new Error("ملف النسخ موجود بالفعل؛ اختر اسمًا جديدًا حتى لا تُستبدل نسخة سابقة.");
      const store = createSQLiteProjectDataStore({ directory: dataDirectory });
      let bytes;
      let validation;
      try {
        store.initialize(schema);
        bytes = store.exportBackup(schema, project.projectId);
        validation = store.validateBackup(bytes, schema, project.projectId);
      } finally { store.close(); }
      writeExclusiveFile(destination, bytes);
      console.log(`اكتمل النسخ الاحتياطي إلى ${destination} (${formatBytes(bytes.length)}؛ ${validation.total} سجلًا).`);
      return { destination, bytes: bytes.length, total: validation.total };
    }

    const source = path.resolve(file);
    if (path.resolve(source) === path.resolve(target)) throw new Error("ملف المصدر هو قاعدة البيانات المستخدمة؛ اختر ملف نسخة منفصلًا.");
    const bytes = readPrivateSnapshot(source);
    const validation = validateSnapshot(bytes, schema, project.projectId);
    const current = requireSafeDatabaseFile(target, { allowMissing: true });
    const currentExists = Boolean(current);
    const details = {
      bytes: bytes.length,
      total: validation.total,
      tables: [...validation.prepared].map(([name, rows]) => [name, rows.length]),
      target,
      currentExists,
      backupIdentity: validation.projectId
        ? "معرّف النسخة يطابق هذا التطبيق."
        : "تنبيه: النسخة لا تحتوي معرّف تطبيق؛ تحقّق من مصدرها قبل الاستعادة.",
    };
    await askForRestoreConfirmation(source, details, yes);
    const result = atomicInstallDatabase(target, bytes, schema, project.projectId);
    console.log(`اكتملت الاستعادة: ${validation.total} سجلًا في ${target}.`);
    if (result.warning) console.error(`تنبيه: ${result.warning}`);
    return { target, total: validation.total, warning: result.warning };
  } finally {
    lock.release();
  }
}

if (require.main === module) {
  run().catch((error) => {
    console.error(`خطأ: ${error.message || "تعذر تنفيذ العملية."}`);
    process.exitCode = 1;
  });
}

module.exports = {
  atomicInstallDatabase,
  readPrivateSnapshot,
  run,
  validateSnapshot,
};
