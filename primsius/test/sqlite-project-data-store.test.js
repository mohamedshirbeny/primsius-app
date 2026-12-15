"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const sqliteSupport = require("../export-runtime/sqlite-support.js").detectSQLiteSupport();
// SQLite is a capability, not a version number. On a Node build without
// node:sqlite these cases skip with the reason instead of failing the suite;
// the JSON export path is what every declared engine can run.
const SQLITE_SKIP = sqliteSupport.available ? false : `node:sqlite غير متاح في Node ${sqliteSupport.version} (${sqliteSupport.reason})`;
const { DatabaseSync } = sqliteSupport.available ? require("node:sqlite") : {};
const { createSQLiteProjectDataStore } = require("../export-runtime/sqlite-project-data-store.js");

const { MAX_PROJECT_RECORDS, MAX_DATABASE_BYTES } = require("../project-data-store.js");

const schema = {
  tables: [{
    name: "tasks",
    fields: [
      { name: "title", type: "text", required: true, maxLength: 80 },
      { name: "done", type: "boolean" },
      { name: "score", type: "number" },
    ],
  }],
};

async function createFixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-sqlite-store-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createSQLiteProjectDataStore({ directory });
  store.initialize(schema);
  t.after(() => { try { store.close(); } catch {} });
  return { directory, store };
}

test("SQLite store persists typed CRUD records across restarts and preserves the schema boundary", { skip: SQLITE_SKIP }, async (t) => {
  const { directory, store } = await createFixture(t);
  const created = store.create("project-1", schema, "tasks", { title: "locally stored", done: false, score: 3.5 });
  assert.match(created.id, /^[a-f0-9-]{36}$/i);
  assert.equal(created.title, "locally stored");
  assert.equal(created.done, false);
  assert.equal(created.score, 3.5);

  assert.throws(() => store.create("project-1", schema, "tasks", { title: "bad", extra: "not in schema" }), /غير موجود/);
  assert.throws(() => store.create("project-1", schema, "tasks", { title: "bad", done: "yes" }), /true أو false/);
  assert.throws(() => store.create("project-1", schema, "unknown", { title: "bad" }), /الجدول غير موجود/);

  const payloadText = "quoted ' value; DROP TABLE tasks; --";
  const injectionText = store.create("project-1", schema, "tasks", { title: payloadText });
  assert.equal(store.list("project-1", schema, "tasks").items[1].title, payloadText, "record values are bound as parameters, not SQL");

  const updated = store.update("project-1", schema, "tasks", created.id, { done: true });
  assert.equal(updated.title, "locally stored");
  assert.equal(updated.done, true);
  assert.equal(updated.score, 3.5);
  assert.deepEqual(store.delete("project-1", schema, "tasks", injectionText.id), { deleted: true, id: injectionText.id });
  assert.throws(() => store.update("project-1", schema, "tasks", created.id, { unknown: true }), /غير موجود/);
  assert.throws(() => store.delete("project-1", schema, "tasks", "not-a-uuid"), /معرّف السجل/);

  store.close();
  const reopened = createSQLiteProjectDataStore({ directory });
  t.after(() => { try { reopened.close(); } catch {} });
  reopened.initialize(schema);
  const listed = reopened.list("project-1", schema, "tasks");
  assert.equal(listed.total, 1);
  assert.equal(listed.items[0].id, created.id);
  assert.equal(listed.items[0].done, true);
  assert.equal(listed.items[0].createdAt, created.createdAt);
  assert.equal(listed.items[0].updatedAt, updated.updatedAt);

  const databasePath = path.join(directory, "database.sqlite");
  const file = await fs.readFile(databasePath);
  assert.equal(file.subarray(0, 16).toString("utf8"), "SQLite format 3\u0000");
  assert.ok(file.length <= MAX_DATABASE_BYTES);
  assert.equal((await fs.stat(databasePath)).mode & 0o077, 0);
  assert.equal((await fs.stat(directory)).mode & 0o077, 0);
});

test("SQLite enforces the project record limit and only returns the latest 100 records", { skip: SQLITE_SKIP }, async (t) => {
  const { store } = await createFixture(t);
  for (let index = 0; index < MAX_PROJECT_RECORDS; index += 1) {
    store.create("project-1", schema, "tasks", { title: `task-${index}` });
  }
  const listed = store.list("project-1", schema, "tasks");
  assert.equal(listed.total, MAX_PROJECT_RECORDS);
  assert.equal(listed.limit, 100);
  assert.equal(listed.items.length, 100);
  assert.equal(listed.items[0].title, "task-900");
  assert.equal(listed.items.at(-1).title, "task-999");
  assert.throws(() => store.create("project-1", schema, "tasks", { title: "one too many" }), /الحد الأقصى/);
  assert.ok((await fs.stat(path.join(store.directory, "database.sqlite"))).size <= MAX_DATABASE_BYTES);
});

test("SQLite keeps the database under 1 MiB and rolls back a write that reaches the file-size cap", { skip: SQLITE_SKIP }, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-sqlite-size-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const largeSchema = { tables: [{ name: "payloads", fields: [{ name: "body", type: "text", required: true, maxLength: 2000 }] }] };
  const store = createSQLiteProjectDataStore({ directory });
  t.after(() => { try { store.close(); } catch {} });
  store.initialize(largeSchema);
  const body = "x".repeat(2000);
  let inserted = 0;
  let rejected;
  for (; inserted < MAX_PROJECT_RECORDS; inserted += 1) {
    try { store.create("project-size", largeSchema, "payloads", { body }); }
    catch (error) { rejected = error; break; }
  }
  assert.ok(rejected, "a database made from maximum-size values reaches the page cap before the record cap");
  assert.equal(rejected.status, 413);
  assert.match(rejected.message, /1 ميجابايت/);
  const databasePath = path.join(directory, "database.sqlite");
  assert.ok((await fs.stat(databasePath)).size <= MAX_DATABASE_BYTES);
  assert.equal(store.list("project-size", largeSchema, "payloads").total, inserted, "the failed insert is rolled back");
});

test("SQLite refuses an oversized database file and a symlink without touching the referenced file", { skip: SQLITE_SKIP }, async (t) => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-sqlite-file-"));
  t.after(() => fs.rm(tempRoot, { recursive: true, force: true }));

  const oversizedDir = path.join(tempRoot, "oversized");
  await fs.mkdir(oversizedDir);
  await fs.writeFile(path.join(oversizedDir, "database.sqlite"), Buffer.alloc(MAX_DATABASE_BYTES + 1));
  assert.throws(() => createSQLiteProjectDataStore({ directory: oversizedDir }), /أكبر من حد 1 ميجابايت/);

  if (process.platform === "win32") return t.skip("POSIX symlink protection is tested on POSIX systems.");
  const linkedDir = path.join(tempRoot, "linked");
  await fs.mkdir(linkedDir);
  const outsideFile = path.join(tempRoot, "outside.sqlite");
  const sentinel = Buffer.from("leave this file untouched");
  await fs.writeFile(outsideFile, sentinel);
  await fs.symlink(outsideFile, path.join(linkedDir, "database.sqlite"));
  assert.throws(() => createSQLiteProjectDataStore({ directory: linkedDir }), /ملف SQLite غير آمن/);
  assert.deepEqual(await fs.readFile(outsideFile), sentinel);
});

test("SQLite rejects a changed schema without migrating, deleting, or rewriting existing records", { skip: SQLITE_SKIP }, async (t) => {
  const { directory, store } = await createFixture(t);
  const original = store.create("project-1", schema, "tasks", { title: "preserve me" });
  store.close();

  const changedSchema = {
    tables: [{
      name: "tasks",
      fields: [
        { name: "title", type: "text", required: true, maxLength: 80 },
        { name: "done", type: "boolean" },
        { name: "score", type: "number" },
        { name: "category", type: "text", maxLength: 20 },
      ],
    }],
  };
  const changedStore = createSQLiteProjectDataStore({ directory });
  t.after(() => { try { changedStore.close(); } catch {} });
  assert.throws(() => changedStore.initialize(changedSchema), /مخطط التطبيق تغيّر/);
  changedStore.close();

  const reopened = createSQLiteProjectDataStore({ directory });
  t.after(() => { try { reopened.close(); } catch {} });
  reopened.initialize(schema);
  const listed = reopened.list("project-1", schema, "tasks");
  assert.equal(listed.total, 1);
  assert.equal(listed.items[0].id, original.id);
  assert.equal(listed.items[0].title, "preserve me");
});

test("SQLite exports a validated snapshot and restores it without changing schema or importing JSON", { skip: SQLITE_SKIP }, async (t) => {
  const { store } = await createFixture(t);
  const saved = store.create("project-1", schema, "tasks", { title: "from backup", done: true });
  const backup = store.exportBackup(schema);
  assert.equal(backup.subarray(0, 16).toString("utf8"), "SQLite format 3\u0000");
  assert.ok(backup.length <= MAX_DATABASE_BYTES);

  store.create("project-1", schema, "tasks", { title: "newer local row" });
  assert.deepEqual(store.restoreBackup(backup, schema), { restored: 1 });
  const restored = store.list("project-1", schema, "tasks");
  assert.equal(restored.total, 1);
  assert.deepEqual(restored.items[0], saved);

  const emptyBeforeReject = store.list("project-1", schema, "tasks");
  assert.throws(() => store.restoreBackup(Buffer.alloc(200, 0x20), schema), /ليس قاعدة SQLite/);
  assert.throws(() => store.restoreBackup(Buffer.alloc(MAX_DATABASE_BYTES + 1), schema), /أكبر من حد 1 ميجابايت/);
  assert.deepEqual(store.list("project-1", schema, "tasks"), emptyBeforeReject, "invalid backups leave current data untouched");

  const corrupted = Buffer.from(backup);
  corrupted[100] ^= 0xff;
  assert.throws(() => store.validateBackup(corrupted, schema), "a modified SQLite page is rejected");
  assert.deepEqual(store.list("project-1", schema, "tasks"), emptyBeforeReject, "integrity failures do not replace current data");

  const changedSchema = { tables: [{ name: "tasks", fields: [{ name: "title", type: "text", required: true, maxLength: 40 }] }] };
  const changedDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-sqlite-other-schema-"));
  t.after(() => fs.rm(changedDirectory, { recursive: true, force: true }));
  const changedStore = createSQLiteProjectDataStore({ directory: changedDirectory });
  changedStore.initialize(changedSchema);
  const changedBackup = changedStore.exportBackup(changedSchema);
  changedStore.close();
  assert.throws(() => store.restoreBackup(changedBackup, schema), /مخطط ملف SQLite لا يطابق/);
  assert.deepEqual(store.list("project-1", schema, "tasks"), emptyBeforeReject, "a schema mismatch never replaces the active records");

  // Build the tampered copy on disk rather than through serialize()/deserialize(),
  // which newer Node builds only expose. The bytes are what a restore would read.
  const tamperDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-sqlite-tamper-"));
  t.after(() => fs.rm(tamperDirectory, { recursive: true, force: true }));
  const tamperPath = path.join(tamperDirectory, "tampered.sqlite");
  await fs.writeFile(tamperPath, backup, { mode: 0o600 });
  const candidate = new DatabaseSync(tamperPath);
  candidate.exec('CREATE TABLE "unexpected" ("payload" TEXT) STRICT');
  candidate.close();
  const withExtraTable = await fs.readFile(tamperPath);
  assert.throws(() => store.validateBackup(withExtraTable, schema), /بنية أو كائنات/);
});

test("SQLite restore rolls back all deletions if insertion into the target fails", { skip: SQLITE_SKIP }, async (t) => {
  const { store: target } = await createFixture(t);
  const preserved = target.create("project-1", schema, "tasks", { title: "keep on failure" });

  const sourceDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-sqlite-source-"));
  t.after(() => fs.rm(sourceDirectory, { recursive: true, force: true }));
  const source = createSQLiteProjectDataStore({ directory: sourceDirectory });
  source.initialize(schema);
  source.create("project-1", schema, "tasks", { title: "restore candidate" });
  const backup = source.exportBackup(schema);
  source.close();

  target.database.exec(`CREATE TRIGGER "block_restore" BEFORE INSERT ON "tasks" BEGIN SELECT RAISE(ABORT, 'blocked restore'); END`);
  assert.throws(() => target.restoreBackup(backup, schema), /blocked restore/);
  target.database.exec('DROP TRIGGER "block_restore"');
  const afterFailure = target.list("project-1", schema, "tasks");
  assert.equal(afterFailure.total, 1);
  assert.equal(afterFailure.items[0].id, preserved.id);
  assert.equal(afterFailure.items[0].title, "keep on failure");
});
