"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const net = require("node:net");

const ROOT = path.join(__dirname, "..");

async function freePort() {
  return new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      const { port } = listener.address();
      listener.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

async function waitForServer(url, child) {
  const deadline = Date.now() + 7000;
  while (Date.now() < deadline && child.exitCode === null) {
    try { const response = await fetch(url); if (response.ok) return response; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`Test server did not start at ${url}.`);
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function unzipEntries(archive) {
  const signature = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const endOffset = archive.lastIndexOf(signature);
  assert.notEqual(endOffset, -1, "ZIP end-of-central-directory record exists");
  const count = archive.readUInt16LE(endOffset + 10);
  let cursor = archive.readUInt32LE(endOffset + 16);
  const entries = new Map();
  for (let index = 0; index < count; index += 1) {
    assert.equal(archive.readUInt32LE(cursor), 0x02014b50, "central directory header is valid");
    const method = archive.readUInt16LE(cursor + 10);
    const expectedCrc = archive.readUInt32LE(cursor + 16);
    const compressedSize = archive.readUInt32LE(cursor + 20);
    const uncompressedSize = archive.readUInt32LE(cursor + 24);
    const nameLength = archive.readUInt16LE(cursor + 28);
    const extraLength = archive.readUInt16LE(cursor + 30);
    const commentLength = archive.readUInt16LE(cursor + 32);
    const localOffset = archive.readUInt32LE(cursor + 42);
    const name = archive.toString("utf8", cursor + 46, cursor + 46 + nameLength);
    const localNameLength = archive.readUInt16LE(localOffset + 26);
    const localExtraLength = archive.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = archive.subarray(dataStart, dataStart + compressedSize);
    const content = method === 8 ? zlib.inflateRawSync(compressed) : method === 0 ? Buffer.from(compressed) : null;
    assert.ok(content, `supported ZIP compression for ${name}`);
    assert.equal(content.length, uncompressedSize, `uncompressed size for ${name}`);
    assert.equal(crc32(content), expectedCrc, `CRC for ${name}`);
    entries.set(name, content);
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function extractEntries(entries, directory) {
  for (const [name, content] of entries) {
    const target = path.resolve(directory, name);
    assert.ok(target.startsWith(`${path.resolve(directory)}${path.sep}`), "archive entries cannot escape the extraction directory");
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, { mode: 0o600 });
  }
}

async function postJson(base, route, body, origin = base) {
  return fetch(`${base}${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify(body),
  });
}

test("export endpoint creates a runnable sandboxed ZIP and preserves local CRUD approvals", async (t) => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-export-test-"));
  t.after(() => fs.rm(tempRoot, { recursive: true, force: true }));
  const sourceDataDir = path.join(tempRoot, "source-data");
  const exportPort = await freePort();
  const exportServer = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(exportPort), HOST: "127.0.0.1", PRIMSIUS_PROJECT_DATA_DIR: sourceDataDir, GEMINI_API_KEY: "", DEEPSEEK_API_KEY: "" },
    stdio: "ignore",
  });
  t.after(() => { if (exportServer.exitCode === null) exportServer.kill("SIGTERM"); });
  const exportBase = `http://127.0.0.1:${exportPort}`;
  await waitForServer(`${exportBase}/api/providers`, exportServer);

  const schema = { tables: [{ name: "notes", fields: [{ name: "title", type: "text", required: true, maxLength: 120 }, { name: "done", type: "boolean" }] }] };
  const project = {
    id: "project-export-test-1",
    name: "تطبيق تصدير آمن",
    html: '<main><h1>ملاحظاتي</h1><button id="add">إضافة</button></main>',
    css: "body { color: #164b3e; }",
    js: "document.querySelector('h1').dataset.ready = 'yes';",
    database: JSON.stringify(schema),
  };
  const foreign = await postJson(exportBase, "/api/project-export", { project }, "https://outside.example");
  assert.equal(foreign.status, 403);
  const invalid = await postJson(exportBase, "/api/project-export", { project: { ...project, database: "{bad" } });
  assert.equal(invalid.status, 400);
  const unknownTable = await postJson(exportBase, "/api/project-export", { project: { ...project, js: 'PrimsiusDB.list("missing");' } });
  assert.equal(unknownTable.status, 400);
  assert.match((await unknownTable.json()).error, /missing/);

  const exportResponse = await postJson(exportBase, "/api/project-export", { project });
  assert.equal(exportResponse.status, 200);
  assert.match(exportResponse.headers.get("content-type"), /application\/zip/);
  assert.match(exportResponse.headers.get("content-disposition"), /^attachment; filename="primsius-[a-z0-9-]+-\d{4}-\d{2}-\d{2}\.zip"$/);
  const archive = Buffer.from(await exportResponse.arrayBuffer());
  assert.ok(archive.length > 1000);
  const entries = unzipEntries(archive);
  for (const required of ["README.md", "package.json", "server.js", "project-data-store.js", "public/index.html", "public/runtime.js", "public/styles.css", "public/preview.html", "public/app-builder-core.js", "public/project.json"]) {
    assert.ok(entries.has(required), `ZIP includes ${required}`);
  }
  assert.equal(entries.has(".env.local"), false);
  assert.equal(entries.has("node_modules/"), false);
  const metadata = JSON.parse(entries.get("public/project.json").toString("utf8"));
  assert.equal(metadata.name, project.name);
  assert.match(metadata.projectId, /^export-[a-f0-9]{32}$/);
  assert.equal(metadata.databaseMode, "json");
  assert.equal(entries.has("export-runtime/sqlite-backup.js"), false, "JSON bundles do not gain SQLite tooling or migration behavior");
  assert.equal(entries.has("export-runtime/sqlite-runtime-lock.js"), false);
  assert.equal(JSON.parse(entries.get("package.json").toString("utf8")).engines.node, ">=20");
  assert.deepEqual(metadata.schema, { tables: [{ name: "notes", fields: [{ name: "title", type: "text", required: true, maxLength: 120 }, { name: "done", type: "boolean", required: false }] }] });
  assert.match(entries.get("public/index.html").toString("utf8"), /sandbox="allow-scripts"/);
  assert.doesNotMatch(entries.get("public/index.html").toString("utf8"), /allow-same-origin/);
  assert.match(entries.get("public/preview.html").toString("utf8"), /event\.source !== parent/);
  assert.doesNotMatch(entries.get("public/preview.html").toString("utf8"), /location\.search/);
  assert.doesNotMatch(archive.toString("utf8"), /GEMINI_API_KEY|DEEPSEEK_API_KEY/);

  const bundleDir = path.join(tempRoot, "bundle");
  await fs.mkdir(bundleDir);
  await extractEntries(entries, bundleDir);
  const runtimePort = await freePort();
  const exportedDataDir = path.join(tempRoot, "exported-data");
  const exportedServer = spawn(process.execPath, [path.join(bundleDir, "server.js")], {
    cwd: bundleDir,
    env: { ...process.env, PORT: String(runtimePort), PRIMSIUS_EXPORT_DATA_DIR: exportedDataDir },
    stdio: "ignore",
  });
  t.after(() => { if (exportedServer.exitCode === null) exportedServer.kill("SIGTERM"); });
  const base = `http://127.0.0.1:${runtimePort}`;
  await waitForServer(`${base}/api/project`, exportedServer);

  const projectResponse = await fetch(`${base}/api/project`);
  assert.equal(projectResponse.status, 200);
  assert.equal(projectResponse.headers.get("access-control-allow-origin"), null);
  const exportedProject = (await projectResponse.json()).project;
  assert.equal(exportedProject.name, project.name);
  assert.deepEqual(exportedProject.schema, metadata.schema);
  assert.doesNotMatch(JSON.stringify(exportedProject), /API_KEY/);

  const shell = await fetch(`${base}/`);
  assert.equal(shell.status, 200);
  assert.match(shell.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.match(await shell.text(), /sandbox="allow-scripts"/);
  const preview = await fetch(`${base}/preview.html`);
  assert.equal(preview.status, 200);
  assert.match(preview.headers.get("content-security-policy"), /connect-src 'none'/);
  assert.match(preview.headers.get("content-security-policy"), /form-action 'none'/);

  const payload = { projectId: exportedProject.projectId, schema: exportedProject.schema, operation: "create", table: "notes", record: { title: "local", done: false } };
  const foreignMutation = await postJson(base, "/api/project-data", payload, "https://outside.example");
  assert.equal(foreignMutation.status, 403);
  const blocked = await postJson(base, "/api/project-data", payload);
  assert.equal(blocked.status, 403);
  const mismatchedSchema = await postJson(base, "/api/project-data", { ...payload, schema: { tables: [] } });
  assert.equal(mismatchedSchema.status, 400);

  const approvalResponse = await postJson(base, "/api/project-data/approval", payload);
  assert.equal(approvalResponse.status, 200);
  const { approvalToken } = await approvalResponse.json();
  const createdResponse = await postJson(base, "/api/project-data", { ...payload, approvalToken });
  assert.equal(createdResponse.status, 201);
  const created = (await createdResponse.json()).item;
  assert.equal(created.title, "local");
  assert.equal(typeof created.id, "string");
  const replay = await postJson(base, "/api/project-data", { ...payload, approvalToken });
  assert.equal(replay.status, 403);
  const listedResponse = await postJson(base, "/api/project-data", { projectId: exportedProject.projectId, schema: exportedProject.schema, operation: "list", table: "notes" });
  assert.equal(listedResponse.status, 200);
  assert.equal((await listedResponse.json()).items[0].id, created.id);
  const racedPayload = { ...payload, record: { title: "single-use", done: true } };
  const racedApproval = await postJson(base, "/api/project-data/approval", racedPayload);
  const racedToken = (await racedApproval.json()).approvalToken;
  const raceResults = await Promise.all([
    postJson(base, "/api/project-data", { ...racedPayload, approvalToken: racedToken }),
    postJson(base, "/api/project-data", { ...racedPayload, approvalToken: racedToken }),
  ]);
  assert.deepEqual(raceResults.map((response) => response.status).sort(), [201, 403]);
  const databaseFile = path.join(exportedDataDir, `${crypto.createHash("sha256").update(exportedProject.projectId).digest("hex")}.json`);
  const stats = await fs.stat(databaseFile);
  assert.ok((stats.mode & 0o077) === 0, "exported project data file is private to the current user");
});

const sqliteSupport = require("../export-runtime/sqlite-support.js").detectSQLiteSupport();
const SQLITE_SKIP = sqliteSupport.available ? false : `node:sqlite غير متاح في Node ${sqliteSupport.version} (${sqliteSupport.reason})`;

test("SQLite export runs with built-in storage, keeps approvals and isolation, and never imports or replaces JSON data", { skip: SQLITE_SKIP }, async (t) => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-sqlite-export-test-"));
  t.after(() => fs.rm(tempRoot, { recursive: true, force: true }));
  const exportPort = await freePort();
  const exportServer = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(exportPort), HOST: "127.0.0.1", PRIMSIUS_PROJECT_DATA_DIR: path.join(tempRoot, "source-data"), GEMINI_API_KEY: "", DEEPSEEK_API_KEY: "" },
    stdio: "ignore",
  });
  t.after(() => { if (exportServer.exitCode === null) exportServer.kill("SIGTERM"); });
  const exportBase = `http://127.0.0.1:${exportPort}`;
  await waitForServer(`${exportBase}/api/providers`, exportServer);

  const schema = { tables: [{ name: "notes", fields: [{ name: "title", type: "text", required: true, maxLength: 120 }, { name: "done", type: "boolean" }, { name: "score", type: "number" }] }] };
  const project = {
    id: "project-sqlite-export-test",
    name: "تطبيق SQLite محلي",
    html: '<html><head><title>SQLite</title></head><body><main><h1>Notes</h1></main></body></html>',
    css: "body { color: #164b3e; }",
    js: "document.querySelector('h1').dataset.ready = 'yes';",
    database: JSON.stringify(schema),
  };
  const badMode = await postJson(exportBase, "/api/project-export", { project, databaseMode: "postgres" });
  assert.equal(badMode.status, 400);
  assert.match((await badMode.json()).error, /json أو sqlite/);

  const exportResponse = await postJson(exportBase, "/api/project-export", { project, databaseMode: "sqlite" });
  assert.equal(exportResponse.status, 200);
  const entries = unzipEntries(Buffer.from(await exportResponse.arrayBuffer()));
  for (const required of ["README.md", "package.json", "server.js", "project-data-store.js", "export-runtime/sqlite-project-data-store.js", "export-runtime/sqlite-runtime-lock.js", "export-runtime/sqlite-backup.js", "export-runtime/migrate-json-to-sqlite.js", "public/project.json"]) {
    assert.ok(entries.has(required), `SQLite ZIP includes ${required}`);
  }
  assert.equal(entries.has("node_modules/"), false);
  const metadata = JSON.parse(entries.get("public/project.json").toString("utf8"));
  assert.equal(metadata.databaseMode, "sqlite");
  assert.equal(JSON.parse(entries.get("package.json").toString("utf8")).engines.node, ">=24");
  assert.match(entries.get("README.md").toString("utf8"), /لا تُحوّل بيانات JSON الموجودة تلقائيًا/);
  assert.match(entries.get("README.md").toString("utf8"), /node:sqlite/);
  assert.match(entries.get("README.md").toString("utf8"), /node export-runtime\/migrate-json-to-sqlite\.js/);
  assert.match(entries.get("README.md").toString("utf8"), /node export-runtime\/sqlite-backup\.js backup/);
  assert.match(entries.get("README.md").toString("utf8"), /node export-runtime\/sqlite-backup\.js restore/);
  assert.match(entries.get("README.md").toString("utf8"), /RESTORE/);
  assert.match(entries.get("README.md").toString("utf8"), /نسخة تراجع/);
  assert.doesNotMatch(entries.get("public/index.html").toString("utf8"), /allow-same-origin/);

  const bundleDir = path.join(tempRoot, "sqlite-bundle");
  await fs.mkdir(bundleDir);
  await extractEntries(entries, bundleDir);
  const dataDir = path.join(tempRoot, "shared-data");
  await fs.mkdir(dataDir);
  const legacyJsonPath = path.join(dataDir, `${crypto.createHash("sha256").update(metadata.projectId).digest("hex")}.json`);
  const legacyJson = JSON.stringify({ version: 1, tables: { notes: [{ id: "legacy", title: "keep me", done: false, createdAt: 1, updatedAt: 1 }] } });
  await fs.writeFile(legacyJsonPath, legacyJson, { mode: 0o600 });

  const runtimePort = await freePort();
  const exportedServer = spawn(process.execPath, [path.join(bundleDir, "server.js")], {
    cwd: bundleDir,
    env: { ...process.env, PORT: String(runtimePort), PRIMSIUS_EXPORT_DATA_DIR: dataDir },
    stdio: "ignore",
  });
  t.after(() => { if (exportedServer.exitCode === null) exportedServer.kill("SIGTERM"); });
  const base = `http://127.0.0.1:${runtimePort}`;
  await waitForServer(`${base}/api/project`, exportedServer);
  const exportedProject = (await (await fetch(`${base}/api/project`)).json()).project;
  assert.deepEqual(exportedProject.schema, metadata.schema);
  assert.equal(exportedProject.name, project.name);
  assert.equal((await fs.readFile(legacyJsonPath, "utf8")), legacyJson, "existing JSON data is not changed or imported");
  const sqliteFile = path.join(dataDir, "database.sqlite");
  assert.equal((await fs.readFile(sqliteFile)).subarray(0, 16).toString("utf8"), "SQLite format 3\u0000");
  const dataDirStat = await fs.stat(dataDir);
  assert.equal(dataDirStat.mode & 0o077, 0, "SQLite data directory is private");
  const sqliteStat = await fs.stat(sqliteFile);
  assert.equal(sqliteStat.mode & 0o077, 0, "SQLite database is private");

  const payload = { projectId: exportedProject.projectId, schema: exportedProject.schema, operation: "list", table: "notes" };
  const initialList = await postJson(base, "/api/project-data", payload);
  assert.equal(initialList.status, 200);
  assert.equal((await initialList.json()).total, 0, "new SQLite database is separate from legacy JSON data");
  const createPayload = { ...payload, operation: "create", record: { title: "sqlite", done: false, score: 3.5 } };
  const unapproved = await postJson(base, "/api/project-data", createPayload);
  assert.equal(unapproved.status, 403);
  const approval = await postJson(base, "/api/project-data/approval", createPayload);
  assert.equal(approval.status, 200);
  const approvalToken = (await approval.json()).approvalToken;
  const createdResponse = await postJson(base, "/api/project-data", { ...createPayload, approvalToken });
  assert.equal(createdResponse.status, 201);
  const created = (await createdResponse.json()).item;
  assert.equal(created.title, "sqlite");
  assert.equal(created.done, false);
  assert.equal(created.score, 3.5);
  assert.equal((await postJson(base, "/api/project-data", { ...createPayload, approvalToken })).status, 403, "approval token is single-use");

  const updatePayload = { ...payload, operation: "update", id: created.id, record: { done: true } };
  const updateApproval = await postJson(base, "/api/project-data/approval", updatePayload);
  const updatedResponse = await postJson(base, "/api/project-data", { ...updatePayload, approvalToken: (await updateApproval.json()).approvalToken });
  assert.equal(updatedResponse.status, 200);
  assert.equal((await updatedResponse.json()).item.done, true);
  assert.equal((await postJson(base, "/api/project-data", { ...payload, schema: { tables: [] } })).status, 400);

  const deletePayload = { ...payload, operation: "delete", id: created.id };
  const deleteApproval = await postJson(base, "/api/project-data/approval", deletePayload);
  const deletedResponse = await postJson(base, "/api/project-data", { ...deletePayload, approvalToken: (await deleteApproval.json()).approvalToken });
  assert.equal(deletedResponse.status, 200);
  assert.deepEqual(await deletedResponse.json(), { deleted: true, id: created.id });
  assert.equal((await fs.readFile(legacyJsonPath, "utf8")), legacyJson, "legacy JSON fixture remains byte-for-byte unchanged");

  const migrationDir = path.join(tempRoot, "migration-data");
  await fs.mkdir(migrationDir);
  const migrationJsonPath = path.join(migrationDir, `${crypto.createHash("sha256").update(metadata.projectId).digest("hex")}.json`);
  const migratedRow = { id: crypto.randomUUID(), title: "imported safely", done: true, score: 5.25, createdAt: 123, updatedAt: 456 };
  const migrationJson = JSON.stringify({ version: 1, tables: { notes: [migratedRow] } });
  await fs.writeFile(migrationJsonPath, migrationJson, { mode: 0o600 });
  const migrationScript = path.join(bundleDir, "export-runtime", "migrate-json-to-sqlite.js");
  const migrationEnv = { ...process.env, PRIMSIUS_EXPORT_DATA_DIR: migrationDir };
  const wrongNamePath = path.join(migrationDir, "wrong-name.json");
  await fs.writeFile(wrongNamePath, migrationJson, { mode: 0o600 });
  const wrongNameImport = spawnSync(process.execPath, [migrationScript, wrongNamePath, "--yes"], { cwd: bundleDir, env: migrationEnv, encoding: "utf8" });
  assert.notEqual(wrongNameImport.status, 0, "the source filename must be bound to this exported project");
  assert.match(wrongNameImport.stderr, /اسم الملف لا يطابق/);

  const invalidDir = path.join(tempRoot, "invalid-migration-data");
  await fs.mkdir(invalidDir);
  const invalidSourcePath = path.join(invalidDir, `${crypto.createHash("sha256").update(metadata.projectId).digest("hex")}.json`);
  await fs.writeFile(invalidSourcePath, JSON.stringify({ version: 1, tables: { notes: [{ ...migratedRow, unexpected: "rejected" }] } }), { mode: 0o600 });
  const invalidImport = spawnSync(process.execPath, [migrationScript, invalidSourcePath, "--yes"], { cwd: bundleDir, env: { ...process.env, PRIMSIUS_EXPORT_DATA_DIR: invalidDir }, encoding: "utf8" });
  assert.notEqual(invalidImport.status, 0, "records outside the declared schema are rejected");
  assert.match(invalidImport.stderr, /حقلًا غير معرّف/);
  assert.equal(await fs.access(path.join(invalidDir, "database.sqlite")).then(() => true, () => false), false);

  if (process.platform !== "win32") {
    const insecureDir = path.join(tempRoot, "insecure-migration-data");
    await fs.mkdir(insecureDir);
    const insecurePath = path.join(insecureDir, `${crypto.createHash("sha256").update(metadata.projectId).digest("hex")}.json`);
    await fs.writeFile(insecurePath, migrationJson, { mode: 0o644 });
    await fs.chmod(insecurePath, 0o644);
    const insecureImport = spawnSync(process.execPath, [migrationScript, insecurePath, "--yes"], { cwd: bundleDir, env: { ...process.env, PRIMSIUS_EXPORT_DATA_DIR: insecureDir }, encoding: "utf8" });
    assert.notEqual(insecureImport.status, 0, "the importer rejects a source file readable by other users");
    assert.match(insecureImport.stderr, /ملف JSON المصدر يجب أن يكون ملفًا عاديًا خاصًا/);
    assert.equal(await fs.access(path.join(insecureDir, "database.sqlite")).then(() => true, () => false), false);
  }

  const unconfirmedMigration = spawnSync(process.execPath, [migrationScript, migrationJsonPath], { cwd: bundleDir, env: migrationEnv, encoding: "utf8" });
  assert.notEqual(unconfirmedMigration.status, 0, "the one-time importer requires an explicit interactive confirmation or --yes");
  assert.equal(await fs.access(path.join(migrationDir, "database.sqlite")).then(() => true, () => false), false);
  const migration = spawnSync(process.execPath, [migrationScript, migrationJsonPath, "--yes"], { cwd: bundleDir, env: migrationEnv, encoding: "utf8" });
  assert.equal(migration.status, 0, migration.stderr || migration.stdout);
  assert.match(migration.stdout, /نُقلت 1 سجلًا/);
  assert.equal(await fs.readFile(migrationJsonPath, "utf8"), migrationJson, "the original JSON file remains unchanged after import");
  const migratedDb = new (require("node:sqlite").DatabaseSync)(path.join(migrationDir, "database.sqlite"));
  assert.deepEqual({ ...migratedDb.prepare('SELECT "id", "title", "done", "score", "createdAt", "updatedAt" FROM "notes"').get() }, { ...migratedRow, done: 1 });
  migratedDb.close();
  const migratedDatabaseBytes = await fs.readFile(path.join(migrationDir, "database.sqlite"));
  const overwriteAttempt = spawnSync(process.execPath, [migrationScript, migrationJsonPath, "--yes"], { cwd: bundleDir, env: migrationEnv, encoding: "utf8" });
  assert.notEqual(overwriteAttempt.status, 0, "the importer refuses to replace an existing SQLite database");
  assert.match(overwriteAttempt.stderr, /قاعدة SQLite موجودة بالفعل/);
  assert.deepEqual(await fs.readFile(path.join(migrationDir, "database.sqlite")), migratedDatabaseBytes, "refused overwrite leaves SQLite bytes unchanged");
});
