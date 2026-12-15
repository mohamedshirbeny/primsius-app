"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createSQLiteProjectDataStore } = require("../export-runtime/sqlite-project-data-store.js");
const { acquireSQLiteRuntimeLock } = require("../export-runtime/sqlite-runtime-lock.js");
const { atomicInstallDatabase } = require("../export-runtime/sqlite-backup.js");const sqliteSupport = require("../export-runtime/sqlite-support.js").detectSQLiteSupport();
// SQLite is a capability, not a version number. On a Node build without
// node:sqlite these cases skip with the reason instead of failing the suite;
// the JSON export path is what every declared engine can run.
const SQLITE_SKIP = sqliteSupport.available ? false : `node:sqlite غير متاح في Node ${sqliteSupport.version} (${sqliteSupport.reason})`;


const ROOT = path.join(__dirname, "..");
const schema = { tables: [{ name: "notes", fields: [{ name: "title", type: "text", required: true, maxLength: 80 }] }] };

async function createBundle(t, tempRoot) {
  const bundle = path.join(tempRoot, "bundle");
  await fs.mkdir(path.join(bundle, "public"), { recursive: true });
  await fs.mkdir(path.join(bundle, "export-runtime"), { recursive: true });
  for (const file of ["public/app-builder-core.js", "project-data-store.js", "export-runtime/sqlite-support.js", "export-runtime/sqlite-project-data-store.js", "export-runtime/sqlite-runtime-lock.js", "export-runtime/sqlite-backup.js"]) {
    const target = path.join(bundle, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(path.join(ROOT, file), target);
  }
  const projectId = `export-${crypto.randomBytes(16).toString("hex")}`;
  await fs.writeFile(path.join(bundle, "public", "project.json"), JSON.stringify({ projectId, name: "Notes", databaseMode: "sqlite", schema }), { mode: 0o600 });
  const dataDirectory = path.join(tempRoot, "app-data");
  const store = createSQLiteProjectDataStore({ directory: dataDirectory });
  store.initialize(schema);
  const original = store.create(projectId, schema, "notes", { title: "saved snapshot" });
  store.close();
  t.after(() => fs.rm(tempRoot, { recursive: true, force: true }));
  return { bundle, dataDirectory, projectId, original };
}

function cli(bundle, dataDirectory, ...args) {
  return spawnSync(process.execPath, [path.join(bundle, "export-runtime", "sqlite-backup.js"), ...args], {
    cwd: bundle,
    env: { ...process.env, PRIMSIUS_EXPORT_DATA_DIR: dataDirectory },
    encoding: "utf8",
    timeout: 20_000,
  });
}

test("SQLite backup CLI requires explicit restore approval, validates backups, and leaves JSON data untouched", { skip: SQLITE_SKIP }, async (t) => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-sqlite-cli-"));
  const { bundle, dataDirectory, projectId, original } = await createBundle(t, tempRoot);
  const database = path.join(dataDirectory, "database.sqlite");
  const jsonPath = path.join(dataDirectory, `${crypto.createHash("sha256").update(projectId).digest("hex")}.json`);
  const legacyJSON = JSON.stringify({ version: 1, tables: { notes: [{ id: "json-record", title: "leave separate", createdAt: 1, updatedAt: 1 }] } });
  await fs.writeFile(jsonPath, legacyJSON, { mode: 0o600 });
  const backupPath = path.join(tempRoot, "notes-backup.sqlite");

  const activeLock = acquireSQLiteRuntimeLock(dataDirectory, "test-running-app");
  const blockedBackup = cli(bundle, dataDirectory, "backup", backupPath);
  assert.notEqual(blockedBackup.status, 0);
  assert.match(blockedBackup.stderr, /مقفول بالفعل/);
  activeLock.release();

  const backup = cli(bundle, dataDirectory, "backup", backupPath);
  assert.equal(backup.status, 0, backup.stderr || backup.stdout);
  const backupBytes = await fs.readFile(backupPath);
  assert.equal(backupBytes.subarray(0, 16).toString("utf8"), "SQLite format 3\u0000");
  assert.equal((await fs.stat(backupPath)).mode & 0o077, 0, "backup file is private");
  assert.match(backup.stdout, /اكتمل النسخ الاحتياطي/);
  const validationDirectory = path.join(tempRoot, "validation-data");
  const validator = createSQLiteProjectDataStore({ directory: validationDirectory });
  validator.initialize(schema);
  assert.equal(validator.validateBackup(backupBytes, schema, projectId).projectId, projectId);
  assert.throws(() => validator.validateBackup(backupBytes, schema, `export-${"f".repeat(32)}`), /تطبيق مُصدّر آخر/);
  validator.close();
  const duplicateBackup = cli(bundle, dataDirectory, "backup", backupPath);
  assert.notEqual(duplicateBackup.status, 0);
  assert.match(duplicateBackup.stderr, /موجود بالفعل/);
  assert.deepEqual(await fs.readFile(backupPath), backupBytes, "an existing backup is never overwritten");

  let store = createSQLiteProjectDataStore({ directory: dataDirectory });
  store.initialize(schema);
  store.create(projectId, schema, "notes", { title: "new local row" });
  store.close();
  const beforeRefusedRestore = await fs.readFile(database);
  const refused = cli(bundle, dataDirectory, "restore", backupPath);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /تتطلب الاستعادة تأكيدًا/);
  assert.match(refused.stdout, /ستُستبدل البيانات الحالية بالكامل/);
  assert.deepEqual(await fs.readFile(database), beforeRefusedRestore, "a missing confirmation changes nothing");

  const restored = cli(bundle, dataDirectory, "restore", backupPath, "--yes");
  assert.equal(restored.status, 0, restored.stderr || restored.stdout);
  assert.match(restored.stdout, /تم قبول الاستبدال عبر --yes/);
  assert.match(restored.stdout, /معرّف النسخة يطابق هذا التطبيق/);
  assert.match(restored.stdout, /اكتملت الاستعادة: 1 سجلًا/);
  store = createSQLiteProjectDataStore({ directory: dataDirectory });
  store.initialize(schema);
  const rows = store.list(projectId, schema, "notes");
  store.close();
  assert.equal(rows.total, 1);
  assert.equal(rows.items[0].id, original.id);
  assert.equal(rows.items[0].title, "saved snapshot");
  assert.equal(await fs.readFile(jsonPath, "utf8"), legacyJSON, "SQLite restore never imports or alters JSON data");

  const unboundStore = createSQLiteProjectDataStore({ directory: path.join(tempRoot, "legacy-backup-data") });
  unboundStore.initialize(schema);
  unboundStore.create(projectId, schema, "notes", { title: "manual legacy copy" });
  const unboundBytes = unboundStore.exportBackup(schema);
  unboundStore.close();
  const unboundPath = path.join(tempRoot, "legacy-manual-copy.sqlite");
  await fs.writeFile(unboundPath, unboundBytes, { mode: 0o600 });
  const beforeUnboundRestore = await fs.readFile(database);
  const unboundRefused = cli(bundle, dataDirectory, "restore", unboundPath);
  assert.notEqual(unboundRefused.status, 0);
  assert.match(unboundRefused.stdout, /لا تحتوي معرّف تطبيق/);
  assert.deepEqual(await fs.readFile(database), beforeUnboundRestore, "an unbound backup is not imported without explicit consent");
  const unboundApproved = cli(bundle, dataDirectory, "restore", unboundPath, "--yes");
  assert.equal(unboundApproved.status, 0, unboundApproved.stderr || unboundApproved.stdout);
  assert.match(unboundApproved.stdout, /لا تحتوي معرّف تطبيق/);
  store = createSQLiteProjectDataStore({ directory: dataDirectory });
  store.initialize(schema);
  assert.equal(store.list(projectId, schema, "notes").items[0].title, "manual legacy copy");
  store.close();

  const corruptPath = path.join(tempRoot, "broken.sqlite");
  await fs.writeFile(corruptPath, Buffer.alloc(200, 0x20));
  const beforeInvalidRestore = await fs.readFile(database);
  const invalid = cli(bundle, dataDirectory, "restore", corruptPath, "--yes");
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /ليس قاعدة SQLite/);
  assert.deepEqual(await fs.readFile(database), beforeInvalidRestore, "an invalid source cannot replace current data");
});

test("SQLite file replacement restores the original bytes if post-install validation fails", { skip: SQLITE_SKIP }, async (t) => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-sqlite-rollback-"));
  t.after(() => fs.rm(tempRoot, { recursive: true, force: true }));
  const store = createSQLiteProjectDataStore({ directory: tempRoot });
  store.initialize(schema);
  store.create("project-1", schema, "notes", { title: "original" });
  store.close();
  const database = path.join(tempRoot, "database.sqlite");
  const before = await fs.readFile(database);

  assert.throws(() => atomicInstallDatabase(database, Buffer.alloc(200, 0x20), schema), /ليس قاعدة SQLite/);
  assert.deepEqual(await fs.readFile(database), before, "the previous database is restored byte-for-byte");
  const leftovers = (await fs.readdir(tempRoot)).filter((name) => name.includes(".restore") || name.includes(".rollback"));
  assert.deepEqual(leftovers, [], "temporary and rollback files are cleaned after a successful rollback");
});
