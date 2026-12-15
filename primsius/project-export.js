"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const BuilderCore = require("./public/app-builder-core.js");

const ROOT = __dirname;
const EXPORT_RUNTIME_DIR = path.join(ROOT, "export-runtime");
const UTF8_FLAG = 0x0800;
const ZIP_METHOD_DEFLATE = 8;
const MAX_EXPORT_BYTES = 512 * 1024;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function zipTimestamp(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((Math.floor(date.getSeconds() / 2)) & 0x1f),
    day: ((year - 1980) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f),
  };
}

function createZip(entries) {
  const localParts = [];
  const centralParts = [];
  const stamp = zipTimestamp();
  let localOffset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const content = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(String(entry.content), "utf8");
    if (!name.length || name.length > 0xffff || content.length > 0xffffffff) throw new Error("اسم أو محتوى ملف الحزمة أكبر من الحد.");
    const compressed = zlib.deflateRawSync(content, { level: 9 });
    const checksum = crc32(content);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(UTF8_FLAG, 6);
    localHeader.writeUInt16LE(ZIP_METHOD_DEFLATE, 8);
    localHeader.writeUInt16LE(stamp.time, 10);
    localHeader.writeUInt16LE(stamp.day, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(content.length, 22);
    localHeader.writeUInt16LE(name.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, name, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(UTF8_FLAG, 8);
    centralHeader.writeUInt16LE(ZIP_METHOD_DEFLATE, 10);
    centralHeader.writeUInt16LE(stamp.time, 12);
    centralHeader.writeUInt16LE(stamp.day, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(content.length, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0o100644 * 0x10000, 38);
    centralHeader.writeUInt32LE(localOffset, 42);
    centralParts.push(centralHeader, name);
    localOffset += localHeader.length + name.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(localOffset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

function validateExportProject(source, databaseMode = "json") {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    throw Object.assign(new Error("بيانات المشروع المطلوب تصديره غير صالحة."), { status: 400 });
  }
  if (!["json", "sqlite"].includes(databaseMode)) {
    throw Object.assign(new Error("نوع قاعدة البيانات للتصدير يجب أن يكون json أو sqlite."), { status: 400 });
  }
  if (typeof source.id !== "string" || !source.id.trim() || source.id.length > 120) {
    throw Object.assign(new Error("معرّف المشروع غير صالح."), { status: 400 });
  }
  if (typeof source.name !== "string" || !source.name.trim() || source.name.length > 80) {
    throw Object.assign(new Error("اسم المشروع غير صالح أو أكبر من الحد."), { status: 400 });
  }
  for (const field of ["html", "css", "js"]) {
    if (typeof source[field] !== "string" || source[field].length > BuilderCore.MAX_SOURCE_CHARS) {
      throw Object.assign(new Error(`ملف ${field.toUpperCase()} غير صالح أو أكبر من الحد.`), { status: 400 });
    }
  }
  const databaseSource = typeof source.database === "string" ? source.database : source.database == null ? BuilderCore.DEFAULT_DATABASE_SCHEMA : source.database;
  let schema;
  try { schema = BuilderCore.parseDatabaseSchema(databaseSource); }
  catch (error) { throw Object.assign(new Error(error.message), { status: 400 }); }
  const project = {
    id: source.id,
    name: source.name.trim(),
    html: source.html,
    css: source.css,
    js: source.js,
    database: JSON.stringify(schema, null, 2),
  };
  const validation = BuilderCore.validateProject(project);
  if (!validation.passed) {
    const failed = validation.checks.find((check) => check.passed === false);
    throw Object.assign(new Error(failed?.message || `يجب اجتياز اختبارات المشروع قبل التصدير: ${failed?.label || "فشل التحقق"}.`), { status: 400 });
  }
  return { project, schema, databaseMode };
}

function slugify(value) {
  const slug = String(value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  return slug || "primsius-app";
}

function makeReadme(projectName) {
  const safeName = String(projectName || "تطبيق محلي").replace(/[\u0000-\u001f\u007f`*_#[\]<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "تطبيق محلي";
  return `# ${safeName}\n\n` +
    "تطبيق Primsius محلي كامل يتضمن واجهة معزولة وخادم CRUD محدودًا بمخطط JSON. لا يحتاج إلى تثبيت حزم خارجية أو مفاتيح مزود ذكاء اصطناعي.\n\n" +
    "## التشغيل\n\n" +
    "يتطلب Node.js 20 أو أحدث. فك ضغط الحزمة ثم شغّل من مجلدها:\n\n" +
    "```bash\nnode server.js\n```\n\n" +
    "افتح الرابط المحلي الذي يظهر في الطرفية (المنفذ الافتراضي 4173). يمكن تغييره بمتغير البيئة `PORT`.\n\n" +
    "## قاعدة البيانات والحماية\n\n" +
    "- البيانات محلية على هذا الكمبيوتر داخل `~/.primsius/exported-projects/`، ويمكن تحديد مجلد آخر عبر `PRIMSIUS_EXPORT_DATA_DIR`.\n" +
    "- كل إنشاء أو تعديل أو حذف يعرض تأكيدًا مستقلًا؛ القراءة مقيدة بالجداول والحقول المعرفة في مخطط المشروع.\n" +
    "- الخادم يستمع على `127.0.0.1` فقط. لا يرفع التطبيق البيانات أو ينشرها على الإنترنت.\n" +
    "- تعمل الواجهة داخل iframe معزول بلا اتصال شبكي مباشر؛ يمر CRUD عبر الجسر المحدود إلى الخادم المحلي.\n" +
    "- لا يشغّل الخادم JavaScript أو backend يكتبه المشروع. لا تضف شيفرة خادم غير موثوقة إلى هذه الحزمة.\n" +
    "- قاعدة البيانات المصدرة مستقلة عن بيانات Primsius الأصلية ولا تتضمنها.\n\n" +
    "هذه الحزمة توفر قاعدة بيانات JSON محلية صغيرة، وليست قاعدة SQL أو نظام نشر عام أو خدمة متعددة المستخدمين.\n" +
    "\n## ملاحظة عن SQLite\n\n" +
    "قاعدة JSON هي الافتراضي لأنها تعمل على كل إصدارات Node.js المدعومة (`>=20`) بلا أي متطلبات إضافية. إن أردت SQLite، أعد تصدير المشروع من Primsius بقاعدة SQLite؛ تحتاج الحزمة حينها إلى Node.js 24 أو أحدث (أو Node.js 22.13 فأحدث حيث تكون `node:sqlite` متاحة)، وستتحقق الحزمة من ذلك عند التشغيل.\n";
}

function makeSQLiteReadme(projectName) {
  const safeName = String(projectName || "تطبيق محلي").replace(/[\u0000-\u001f\u007f`*_#[\]<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "تطبيق محلي";
  return `# ${safeName}\n\n` +
    "تطبيق Primsius محلي كامل، بواجهة معزولة وعمليات CRUD محدودة بمخطط JSON وتخزين SQLite على هذا الكمبيوتر. لا يتطلب حزم npm أو مفاتيح مزود ذكاء اصطناعي.\n\n" +
    "## التشغيل\n\n" +
    "يتطلب Node.js 24 أو أحدث. فك ضغط الحزمة ثم شغّل من مجلدها:\n\n" +
    "```bash\nnode server.js\n```\n\n" +
    "افتح الرابط المحلي الذي يظهر في الطرفية (المنفذ الافتراضي 4173). يمكن تغييره بمتغير البيئة `PORT`.\n\n" +
    "## قاعدة البيانات والحماية\n\n" +
    "- يستخدم الخادم SQLite المدمج في Node عبر `node:sqlite`؛ ملف قاعدة البيانات `database.sqlite` محفوظ داخل مجلد بيانات التطبيق في `~/.primsius/exported-projects/`، أو في المجلد المحدد بواسطة `PRIMSIUS_EXPORT_DATA_DIR`.\n" +
    "- **التحقق من الإصدار عند التشغيل:** يفحص الخادم وجود `node:sqlite` فعليًا قبل فتح أي شيء، ولا يقارن أرقام إصدارات. يوصى بـ Node.js 24 أو أحدث؛ يعمل أيضًا على Node.js 22.13 فأحدث حيث تكون `node:sqlite` متاحة بلا علم تشغيل، وتظهر رسالة تحذير بأنها تجريبية.\n" +
    "- **إن كانت `node:sqlite` غير متاحة** يتوقف الخادم فورًا برسالة واحدة واضحة تطلب Node.js 24 أو إعادة التصدير بقاعدة JSON، ولا يتحول إلى JSON من تلقاء نفسه لأن ذلك سيستبدل قاعدة بياناتك بتخزين آخر دون علمك.\n" +
    "- واجهة Node توثق SQLite في خط Node 24 على أنها تجريبية؛ لا يحتاج هذا الإصدار إلى تثبيت حزم، لكن واجهة SQLite قد تتغير في إصدارات Node المستقبلية. راجع [توثيق Node SQLite](https://nodejs.org/api/sqlite.html).\n" +
    "- لا تُحوّل بيانات JSON الموجودة تلقائيًا ولا تُستبدل. للاستيراد اليدوي الاختياري، شغّل `node export-runtime/migrate-json-to-sqlite.js /path/to/<project-hash>.json` من مجلد الحزمة؛ راجع المسارات والعدد، ثم اكتب `IMPORT` للتأكيد (أو استخدم `--yes` بعد مراجعتها). يُرفض الاستيراد إذا كانت SQLite موجودة أو كان المخطط/الملف غير مطابق، ويبقى JSON الأصلي كما هو. مع `PRIMSIUS_EXPORT_DATA_DIR` استخدم المجلد نفسه الذي حفظ البيانات القديمة فيه.\n" +
    "- للنسخ الاحتياطي، أوقف التطبيق ثم شغّل `node export-runtime/sqlite-backup.js backup /path/to/backup.sqlite`. تُربط النسخة الجديدة بمعرّف التطبيق والمخطط. للاستعادة، شغّل `node export-runtime/sqlite-backup.js restore /path/to/backup.sqlite`، راجع ملخص المخطط والحجم وعدد السجلات، ثم اكتب `RESTORE` أو مرّر `--yes` بعد المراجعة. تُرفض الملفات الأكبر من 1 ميجابايت أو غير السليمة أو المرتبطة بتطبيق آخر أو ذات المخطط/القيود المختلفة. النسخ اليدوية الأقدم بلا معرّف تُقبل فقط عند تطابق المخطط مع تحذير لمراجعة مصدرها. يُستبدل الملف الحالي مع نسخة تراجع؛ إذا فشل التثبيت تُعاد النسخة السابقة. يتبادل الخادم والأداة قفلًا لمنع النسخ أو الاستعادة أثناء تشغيل التطبيق. إذا أُوقف الخادم بالقوة وبقي ملف `.primsius-runtime.lock`، افحص العمليات أولًا ولا تحذف القفل إلا بعد التأكد من توقف التطبيق. لا تستورد الأداة JSON أو تحوّله.\n" +
    "- كل إنشاء أو تعديل أو حذف يعرض تأكيدًا مستقلًا؛ القراءة والكتابة مقيدتان بالجداول والحقول المعرفة في مخطط المشروع.\n" +
    "- الخادم يستمع على `127.0.0.1` فقط؛ لا يرفع البيانات أو ينشرها على الإنترنت. تعمل الواجهة في iframe معزول بلا اتصال شبكي مباشر.\n" +
    "- لا يشغّل الخادم JavaScript أو backend يكتبه المشروع. قاعدة الحزمة مستقلة عن بيانات Primsius الأصلية.\n";
}

function createProjectArchive(source, databaseMode = "json") {
  const { project, schema } = validateExportProject(source, databaseMode);
  const stablePart = crypto.createHash("sha256").update(project.id).digest("hex").slice(0, 32);
  const projectId = `export-${stablePart}`;
  const bundleProject = {
    projectId,
    name: project.name,
    databaseMode,
    html: project.html,
    css: project.css,
    js: project.js,
    schema,
  };
  const slug = slugify(project.name);
  const entries = [
    { name: "README.md", content: databaseMode === "sqlite" ? makeSQLiteReadme(project.name) : makeReadme(project.name) },
    { name: "package.json", content: JSON.stringify({
      name: slug,
      version: "1.0.0",
      private: true,
      description: `تطبيق محلي مولّد من مشروع Primsius: ${project.name}`,
      scripts: { start: "node server.js" },
      engines: { node: databaseMode === "sqlite" ? ">=24" : ">=20" },
    }, null, 2) + "\n" },
    { name: "server.js", content: fs.readFileSync(path.join(EXPORT_RUNTIME_DIR, "server.js")) },
    { name: "project-data-store.js", content: fs.readFileSync(path.join(ROOT, "project-data-store.js")) },
    ...(databaseMode === "sqlite" ? [
      { name: "export-runtime/sqlite-support.js", content: fs.readFileSync(path.join(EXPORT_RUNTIME_DIR, "sqlite-support.js")) },
      { name: "export-runtime/sqlite-project-data-store.js", content: fs.readFileSync(path.join(EXPORT_RUNTIME_DIR, "sqlite-project-data-store.js")) },
      { name: "export-runtime/sqlite-runtime-lock.js", content: fs.readFileSync(path.join(EXPORT_RUNTIME_DIR, "sqlite-runtime-lock.js")) },
      { name: "export-runtime/sqlite-backup.js", content: fs.readFileSync(path.join(EXPORT_RUNTIME_DIR, "sqlite-backup.js")) },
      { name: "export-runtime/migrate-json-to-sqlite.js", content: fs.readFileSync(path.join(EXPORT_RUNTIME_DIR, "migrate-json-to-sqlite.js")) },
    ] : []),
    { name: "public/index.html", content: fs.readFileSync(path.join(EXPORT_RUNTIME_DIR, "public", "index.html")) },
    { name: "public/runtime.js", content: fs.readFileSync(path.join(EXPORT_RUNTIME_DIR, "public", "runtime.js")) },
    { name: "public/styles.css", content: fs.readFileSync(path.join(EXPORT_RUNTIME_DIR, "public", "styles.css")) },
    { name: "public/preview.html", content: fs.readFileSync(path.join(ROOT, "public", "preview.html")) },
    { name: "public/app-builder-core.js", content: fs.readFileSync(path.join(ROOT, "public", "app-builder-core.js")) },
    { name: "public/project.json", content: JSON.stringify(bundleProject, null, 2) + "\n" },
  ];
  const archive = createZip(entries);
  if (archive.length > MAX_EXPORT_BYTES) throw Object.assign(new Error("حجم الحزمة المولدة تجاوز الحد الآمن."), { status: 413 });
  return { archive, projectId, filename: `primsius-${slug}-${new Date().toISOString().slice(0, 10)}.zip` };
}

module.exports = {
  MAX_EXPORT_BYTES,
  createProjectArchive,
  createZip,
  validateExportProject,
};
