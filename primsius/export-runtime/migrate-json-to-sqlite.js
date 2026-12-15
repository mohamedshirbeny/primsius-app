"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline/promises");
const { stdin, stdout } = require("node:process");
const BuilderCore = require("../public/app-builder-core.js");
const ProjectDataStore = require("../project-data-store.js");
const { createSQLiteProjectDataStore } = require("./sqlite-project-data-store.js");

function usage() {
  return "الاستخدام: node migrate-json-to-sqlite.js /path/to/<project-hash>.json [--yes]";
}

function readSource(filePath, project) {
  let stat;
  try { stat = fs.lstatSync(filePath); }
  catch (error) { throw new Error(error.code === "ENOENT" ? "ملف JSON المصدر غير موجود." : "تعذر فحص ملف JSON المصدر."); }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > ProjectDataStore.MAX_DATABASE_BYTES
    || (process.platform !== "win32" && (stat.mode & 0o077) !== 0)) {
    throw new Error("ملف JSON المصدر يجب أن يكون ملفًا عاديًا خاصًا لا يتجاوز 1 ميجابايت.");
  }
  const expectedName = `${crypto.createHash("sha256").update(project.projectId).digest("hex")}.json`;
  if (path.basename(filePath) !== expectedName) throw new Error(`اسم الملف لا يطابق معرّف هذا التطبيق؛ الملف المتوقع: ${expectedName}.`);
  let document;
  try { document = JSON.parse(fs.readFileSync(filePath, "utf8")); }
  catch { throw new Error("ملف JSON المصدر غير صالح."); }
  if (!document || document.version !== 1 || !document.tables || typeof document.tables !== "object" || Array.isArray(document.tables)) {
    throw new Error("صيغة ملف JSON غير مدعومة؛ يلزم ملف الإصدار 1 الناتج عن تطبيق Primsius.");
  }
  return document;
}

function dataDirectory(project) {
  return process.env.PRIMSIUS_EXPORT_DATA_DIR
    ? path.resolve(process.env.PRIMSIUS_EXPORT_DATA_DIR)
    : path.join(os.homedir(), ".primsius", "exported-projects", project.projectId.slice("export-".length));
}

function prepareDataDirectory(directory) {
  if (directory === path.parse(directory).root) throw new Error("لا يمكن استخدام جذر القرص كمجلد بيانات للتطبيق.");
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("مجلد بيانات التطبيق غير آمن.");
  fs.chmodSync(directory, 0o700);
}

async function confirmImport({ sourcePath, targetPath, recordCount, skipPrompt }) {
  console.log(`ملف المصدر: ${sourcePath}`);
  console.log(`قاعدة SQLite الجديدة: ${targetPath}`);
  console.log(`عدد السجلات التي ستُنقل: ${recordCount}`);
  console.log("سيظل ملف JSON الأصلي كما هو. لن تُستبدل قاعدة SQLite موجودة.");
  if (skipPrompt) return;
  if (!stdin.isTTY || !stdout.isTTY) throw new Error("استخدم الطرفية التفاعلية للتأكيد، أو أعد الأمر مع --yes بعد مراجعة المسارات وعدد السجلات.");
  const prompt = readline.createInterface({ input: stdin, output: stdout });
  try {
    const answer = await prompt.question("اكتب IMPORT للمتابعة: ");
    if (answer.trim() !== "IMPORT") throw new Error("أُلغي الاستيراد؛ لم تُكتب قاعدة البيانات.");
  } finally {
    prompt.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const sourceArgument = args.find((value) => value !== "--yes");
  const skipPrompt = args.includes("--yes");
  if (!sourceArgument || args.filter((value) => value !== "--yes").length !== 1 || args.some((value) => value.startsWith("--") && value !== "--yes")) {
    throw new Error(usage());
  }
  const sourcePath = path.resolve(sourceArgument);
  const projectPath = path.join(__dirname, "..", "public", "project.json");
  const project = JSON.parse(fs.readFileSync(projectPath, "utf8"));
  if (project.databaseMode !== "sqlite") throw new Error("هذا الخيار متاح لحزم SQLite فقط.");
  require("./sqlite-support.js").assertSQLiteSupport("استيراد SQLite");
  project.schema = BuilderCore.parseDatabaseSchema(project.schema);
  const source = readSource(sourcePath, project);
  const validator = ProjectDataStore.createProjectDataStore({ directory: path.dirname(sourcePath) });
  let recordCount = 0;
  for (const [tableName, rows] of Object.entries(source.tables)) {
    const table = project.schema.tables.find((item) => item.name === tableName);
    if (!table) throw new Error(`ملف JSON يحتوي جدولًا غير موجود في التطبيق: ${tableName}.`);
    if (!Array.isArray(rows)) throw new Error(`سجلات جدول «${tableName}» في JSON غير صالحة.`);
    for (const row of rows) {
      if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error(`أحد سجلات «${tableName}» غير صالح.`);
      const allowed = new Set(["id", "createdAt", "updatedAt", ...table.fields.map((field) => field.name)]);
      if (Object.keys(row).some((key) => !allowed.has(key))) throw new Error(`أحد سجلات «${tableName}» يحتوي حقلًا غير معرّف.`);
      if (typeof row.id !== "string" || !/^[a-f0-9-]{36}$/i.test(row.id)
        || !Number.isSafeInteger(row.createdAt) || row.createdAt < 0
        || !Number.isSafeInteger(row.updatedAt) || row.updatedAt < 0) {
        throw new Error(`معرّف أو تاريخ أحد سجلات «${tableName}» غير صالح.`);
      }
      const record = Object.fromEntries(table.fields.filter((field) => Object.hasOwn(row, field.name)).map((field) => [field.name, row[field.name]]));
      validator.cleanRecord(table, record);
      recordCount += 1;
    }
  }
  if (recordCount > ProjectDataStore.MAX_PROJECT_RECORDS) throw new Error(`يتجاوز الملف حد ${ProjectDataStore.MAX_PROJECT_RECORDS} سجلًا.`);

  const directory = dataDirectory(project);
  const targetPath = path.join(directory, "database.sqlite");
  try { fs.lstatSync(targetPath); throw new Error("قاعدة SQLite موجودة بالفعل؛ لم يُستبدل أي ملف."); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  await confirmImport({ sourcePath, targetPath, recordCount, skipPrompt });
  prepareDataDirectory(directory);
  const tempDirectory = path.join(directory, `.primsius-sqlite-import-${crypto.randomUUID()}`);
  fs.mkdirSync(tempDirectory, { mode: 0o700 });
  const tempPath = path.join(tempDirectory, "database.sqlite");
  let store;
  try {
    store = createSQLiteProjectDataStore({ directory: tempDirectory });
    store.initialize(project.schema);
    const result = store.importRecords(project.schema, source.tables);
    store.close();
    store = null;
    fs.copyFileSync(tempPath, targetPath, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(targetPath, 0o600);
    console.log(`הושלם: نُقلت ${result.imported} سجلًا. ملف JSON الأصلي لم يتغير.`);
  } finally {
    if (store) { try { store.close(); } catch {} }
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error.message || "تعذر استيراد قاعدة JSON.");
  process.exitCode = 1;
});
