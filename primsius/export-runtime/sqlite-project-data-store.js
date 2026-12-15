"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const BuilderCore = require("../public/app-builder-core.js");
const ProjectDataStore = require("../project-data-store.js");
const os = require("node:os");
const { assertSQLiteSupport } = require("./sqlite-support.js");

// `node:sqlite` is loaded only after the capability check, so a Node build
// without it produces one actionable error instead of a stack trace from a
// module that may not exist.
const { DatabaseSync } = (() => {
  try {
    return require("node:sqlite");
  } catch (error) {
    const failure = new Error(`وحدة node:sqlite غير متاحة في هذا الإصدار من Node (${process.versions.node}). استخدم Node.js 24 أو أحدث، أو أعد التصدير بقاعدة JSON.`);
    failure.code = "sqlite_unavailable";
    failure.cause = error;
    throw failure;
  }
})();

const MAX_DATABASE_BYTES = ProjectDataStore.MAX_DATABASE_BYTES;
const MAX_PROJECT_RECORDS = ProjectDataStore.MAX_PROJECT_RECORDS;
const MAX_RETURNED_ROWS = ProjectDataStore.MAX_RETURNED_ROWS;
const MAX_SQLITE_PAGES = Math.floor(MAX_DATABASE_BYTES / 4096);
const ROW_ID_PATTERN = /^[a-f0-9-]{36}$/i;

function quoteIdentifier(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function sqliteType(field) {
  return field.type === "text" ? "TEXT" : field.type === "boolean" ? "INTEGER" : "REAL";
}

function encodeValue(field, value) {
  if (value == null) return null;
  return field.type === "boolean" ? (value ? 1 : 0) : value;
}

function decodeRow(table, row) {
  if (!row) return null;
  const result = { id: row.id };
  for (const field of table.fields) {
    const value = row[field.name];
    if (value !== null && value !== undefined) result[field.name] = field.type === "boolean" ? value === 1 : value;
  }
  result.createdAt = row.createdAt;
  result.updatedAt = row.updatedAt;
  return result;
}

function tableDefinition(table) {
  const columns = [
    `${quoteIdentifier("id")} TEXT PRIMARY KEY NOT NULL`,
    `${quoteIdentifier("createdAt")} INTEGER NOT NULL`,
    `${quoteIdentifier("updatedAt")} INTEGER NOT NULL`,
  ];
  for (const field of table.fields) {
    const name = quoteIdentifier(field.name);
    const nullable = field.required ? " NOT NULL" : "";
    let check = "";
    if (field.type === "text") check = ` CHECK (${name} IS NULL OR (typeof(${name}) = 'text' AND length(${name}) <= ${field.maxLength}))`;
    else if (field.type === "number") check = ` CHECK (${name} IS NULL OR (typeof(${name}) IN ('integer', 'real') AND abs(${name}) <= 1000000000000))`;
    else check = ` CHECK (${name} IS NULL OR ${name} IN (0, 1))`;
    columns.push(`${name} ${sqliteType(field)}${nullable}${check}`);
  }
  return `CREATE TABLE ${quoteIdentifier(table.name)} (${columns.join(", ")}) STRICT`;
}

const META_TABLE_DEFINITION = 'CREATE TABLE "_primsius_meta" ("key" TEXT PRIMARY KEY NOT NULL, "value" TEXT NOT NULL) STRICT';

function sqliteError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

// DatabaseSync.serialize()/deserialize() only exist on newer Node builds, so a
// backup must not depend on them. Both helpers fall back to a private temp file:
// VACUUM INTO writes a complete, standalone database file, which is the same
// bytes serialize() would hand back, and opening that file is the equivalent of
// deserialize(). Node 24 still takes the in-memory path.
function snapshotDatabase(database) {
  if (typeof database.serialize === "function") return Buffer.from(database.serialize());
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "primsius-sqlite-snapshot-"));
  try {
    const file = path.join(directory, "snapshot.sqlite");
    database.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    return fs.readFileSync(file);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function openDatabaseFromBytes(bytes) {
  if (typeof DatabaseSync.prototype.deserialize === "function") {
    const database = new DatabaseSync(":memory:", { timeout: 5000 });
    database.deserialize(bytes);
    return { database, cleanup() { try { database.close(); } catch {} } };
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "primsius-sqlite-open-"));
  const file = path.join(directory, "candidate.sqlite");
  fs.writeFileSync(file, bytes, { mode: 0o600 });
  let database;
  try {
    database = new DatabaseSync(file, { timeout: 5000 });
  } catch (error) {
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  return {
    database,
    cleanup() {
      try { database.close(); } catch {}
      fs.rmSync(directory, { recursive: true, force: true });
    },
  };
}

class SQLiteProjectDataStore {
  constructor(options = {}) {
    // Capability check, not a version comparison: Node builds differ in
    // whether `node:sqlite` is present and unflagged. The database is never
    // swapped for another storage engine here; the caller gets one clear error.
    assertSQLiteSupport("تخزين SQLite في الحزمة");
    this.directory = path.resolve(options.directory || path.join(require("node:os").homedir(), ".primsius", "exported-projects"));
    if (this.directory === path.parse(this.directory).root) throw new Error("لا يمكن استخدام جذر القرص كمجلد بيانات للتطبيق.");
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const directoryStat = fs.lstatSync(this.directory);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) throw new Error("مجلد قاعدة بيانات SQLite غير آمن.");
    fs.chmodSync(this.directory, 0o700);

    this.file = path.join(this.directory, "database.sqlite");
    try {
      const existing = fs.lstatSync(this.file);
      if (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1 || existing.size > MAX_DATABASE_BYTES) {
        throw new Error("ملف SQLite غير آمن أو أكبر من حد 1 ميجابايت.");
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }

    this.validator = ProjectDataStore.createProjectDataStore({ directory: this.directory });
    this.database = new DatabaseSync(this.file, { timeout: 5000 });
    try {
      fs.chmodSync(this.file, 0o600);
      this.database.exec("PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF;");
      this.database.exec(`PRAGMA max_page_count = ${MAX_SQLITE_PAGES};`);
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  resolveTable(schemaSource, tableName) {
    return this.validator.resolveTable(schemaSource, tableName);
  }

  cleanRecord(table, record, options) {
    return this.validator.cleanRecord(table, record, options);
  }

  verifyTable(table, database = this.database) {
    const info = database.prepare(`PRAGMA table_info(${quoteIdentifier(table.name)})`).all();
    const expected = [
      { name: "id", type: "TEXT", notnull: 1, pk: 1 },
      { name: "createdAt", type: "INTEGER", notnull: 1, pk: 0 },
      { name: "updatedAt", type: "INTEGER", notnull: 1, pk: 0 },
      ...table.fields.map((field) => ({ name: field.name, type: sqliteType(field), notnull: field.required ? 1 : 0, pk: 0 })),
    ];
    if (info.length !== expected.length || expected.some((column, index) => {
      const actual = info[index];
      return !actual || actual.name !== column.name || String(actual.type).toUpperCase() !== column.type || actual.notnull !== column.notnull || actual.pk !== column.pk;
    })) {
      throw Object.assign(new Error(`بنية جدول «${table.name}» في SQLite لا تطابق مخطط التطبيق؛ لم تُعدّل البيانات.`), { status: 500 });
    }
  }

  validateBackup(bytes, schemaSource = this.schema, expectedProjectId = "") {
    const schema = BuilderCore.parseDatabaseSchema(schemaSource);
    if (!(Buffer.isBuffer(bytes) || bytes instanceof Uint8Array) || bytes.length < 100 || bytes.length > MAX_DATABASE_BYTES) {
      throw sqliteError("ملف SQLite فارغ أو أكبر من حد 1 ميجابايت.");
    }
    bytes = Buffer.from(bytes);
    if (bytes.subarray(0, 16).toString("utf8") !== "SQLite format 3\u0000") {
      throw sqliteError("الملف المحدد ليس قاعدة SQLite صالحة.");
    }

    let opened;
    try {
      opened = openDatabaseFromBytes(bytes);
      const candidate = opened.database;
      candidate.exec("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON;");
      const integrity = candidate.prepare("PRAGMA integrity_check").all();
      if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") {
        throw sqliteError("فشل فحص سلامة قاعدة SQLite؛ لم تُستعد البيانات.");
      }
      const pageSize = Number(candidate.prepare("PRAGMA page_size").get().page_size);
      const pageCount = Number(candidate.prepare("PRAGMA page_count").get().page_count);
      if (pageSize !== 4096 || !Number.isSafeInteger(pageCount) || pageCount > MAX_SQLITE_PAGES) {
        throw sqliteError("إعدادات صفحات قاعدة SQLite لا تطابق حدود هذا التطبيق.");
      }

      const serializedSchema = JSON.stringify(schema);
      const metadata = candidate.prepare('SELECT "key", "value" FROM "_primsius_meta" ORDER BY "key"').all();
      const metadataMap = new Map(metadata.map((item) => [item.key, item.value]));
      const savedProjectId = metadataMap.get("projectId") || "";
      if ((metadata.length !== 1 && metadata.length !== 2)
        || metadataMap.size !== metadata.length
        || metadataMap.get("schema") !== serializedSchema
        || [...metadataMap.keys()].some((key) => !["schema", "projectId"].includes(key))
        || (metadataMap.has("projectId") && !/^export-[a-f0-9]{32}$/.test(savedProjectId))) {
        throw sqliteError("مخطط ملف SQLite لا يطابق مخطط التطبيق الحالي.");
      }
      if (expectedProjectId && savedProjectId && savedProjectId !== expectedProjectId) {
        throw sqliteError("هذه النسخة مرتبطة بتطبيق مُصدّر آخر؛ لم تُستبدل البيانات.", 409);
      }

      const expectedNames = ["_primsius_meta", ...schema.tables.map((table) => table.name)].sort();
      const objects = candidate.prepare("SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
      if (objects.length !== expectedNames.length || objects.some((object, index) => {
        const expectedName = expectedNames[index];
        if (object.type !== "table" || object.name !== expectedName) return true;
        const expectedSql = expectedName === "_primsius_meta"
          ? META_TABLE_DEFINITION
          : tableDefinition(schema.tables.find((table) => table.name === expectedName));
        return object.sql !== expectedSql;
      })) {
        throw sqliteError("ملف SQLite يحتوي بنية أو كائنات لا يعرّفها مخطط التطبيق.");
      }
      const tableList = candidate.prepare("PRAGMA table_list").all().filter((item) => item.schema === "main" && !item.name.startsWith("sqlite_"));
      if (tableList.length !== expectedNames.length || tableList.some((item) => item.type !== "table" || item.strict !== 1)) {
        throw sqliteError("جداول ملف SQLite لا تستخدم القيود الصارمة المتوقعة.");
      }
      const metaInfo = candidate.prepare('PRAGMA table_info("_primsius_meta")').all();
      const expectedMeta = [
        { name: "key", type: "TEXT", notnull: 1, pk: 1 },
        { name: "value", type: "TEXT", notnull: 1, pk: 0 },
      ];
      if (metaInfo.length !== expectedMeta.length || expectedMeta.some((column, index) => {
        const actual = metaInfo[index];
        return !actual || actual.name !== column.name || String(actual.type).toUpperCase() !== column.type || actual.notnull !== column.notnull || actual.pk !== column.pk;
      })) throw sqliteError("جدول بيانات تعريف SQLite غير مطابق.");
      for (const table of schema.tables) this.verifyTable(table, candidate);

      const prepared = new Map();
      const seenIds = new Set();
      let total = 0;
      for (const table of schema.tables) {
        const rows = candidate.prepare(`SELECT * FROM ${quoteIdentifier(table.name)} ORDER BY rowid ASC`).all();
        const validatedRows = rows.map((row) => {
          if (typeof row.id !== "string" || !ROW_ID_PATTERN.test(row.id) || seenIds.has(row.id)) {
            throw sqliteError(`معرّف أحد سجلات «${table.name}» غير صالح أو مكرر.`);
          }
          if (!Number.isSafeInteger(row.createdAt) || row.createdAt < 0 || !Number.isSafeInteger(row.updatedAt) || row.updatedAt < 0) {
            throw sqliteError(`تاريخ أحد سجلات «${table.name}» غير صالح.`);
          }
          const record = Object.fromEntries(table.fields.filter((field) => row[field.name] !== null).map((field) => [field.name, field.type === "boolean" ? row[field.name] === 1 : row[field.name]]));
          let clean;
          try { clean = this.cleanRecord(table, record); }
          catch (error) { throw sqliteError(`سجل غير صالح في جدول «${table.name}»: ${error.message}`); }
          seenIds.add(row.id);
          total += 1;
          return { id: row.id, ...clean, createdAt: row.createdAt, updatedAt: row.updatedAt };
        });
        prepared.set(table.name, validatedRows);
      }
      if (total > MAX_PROJECT_RECORDS) throw sqliteError(`يتجاوز ملف SQLite الحد الأقصى ${MAX_PROJECT_RECORDS} سجلًا لكل مشروع.`, 413);
      return { schema, prepared, total, pageSize, pageCount, projectId: savedProjectId };
    } catch (error) {
      if (Number.isInteger(error.status)) throw error;
      throw sqliteError(`تعذر فتح أو التحقق من ملف SQLite: ${error.message || "ملف غير صالح"}`);
    } finally {
      opened?.cleanup();
    }
  }

  exportBackup(schemaSource = this.schema, projectId = "") {
    this.ensureSchema(schemaSource);
    let bytes = snapshotDatabase(this.database);
    if (projectId) {
      if (!/^export-[a-f0-9]{32}$/.test(projectId)) throw sqliteError("معرّف التطبيق المصدّر غير صالح.", 400);
      const opened = openDatabaseFromBytes(bytes);
      try {
        opened.database.prepare('INSERT INTO "_primsius_meta" ("key", "value") VALUES (?, ?)').run("projectId", projectId);
        bytes = snapshotDatabase(opened.database);
      } finally { opened.cleanup(); }
    }
    this.validateBackup(bytes, schemaSource, projectId);
    return bytes;
  }

  restoreBackup(bytes, schemaSource = this.schema, projectId = "") {
    const { schema, prepared, total } = this.validateBackup(bytes, schemaSource, projectId);
    this.ensureSchema(schema);
    return this.withTransaction(() => {
      for (const table of schema.tables) this.database.prepare(`DELETE FROM ${quoteIdentifier(table.name)}`).run();
      for (const table of schema.tables) {
        const fields = ["id", "createdAt", "updatedAt", ...table.fields.map((field) => field.name)];
        const sql = `INSERT INTO ${quoteIdentifier(table.name)} (${fields.map(quoteIdentifier).join(", ")}) VALUES (${fields.map(() => "?").join(", ")})`;
        const insert = this.database.prepare(sql);
        for (const row of prepared.get(table.name)) {
          const values = [row.id, row.createdAt, row.updatedAt, ...table.fields.map((field) => encodeValue(field, row[field.name]))];
          insert.run(...values);
        }
      }
      return { restored: total };
    });
  }

  initialize(schemaSource) {
    const schema = BuilderCore.parseDatabaseSchema(schemaSource);
    const serializedSchema = JSON.stringify(schema);
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.database.exec('CREATE TABLE IF NOT EXISTS "_primsius_meta" ("key" TEXT PRIMARY KEY NOT NULL, "value" TEXT NOT NULL) STRICT');
      const savedSchema = this.database.prepare('SELECT "value" FROM "_primsius_meta" WHERE "key" = ?').get("schema");
      if (savedSchema) {
        if (savedSchema.value !== serializedSchema) {
          throw Object.assign(new Error("مخطط التطبيق تغيّر عن قاعدة SQLite الموجودة؛ لم تُنقل البيانات أو تُعدّل. استخدم تصدير بيانات مستقلًا أو مجلد بيانات جديدًا."), { status: 409 });
        }
        for (const table of schema.tables) this.verifyTable(table);
      } else {
        for (const table of schema.tables) this.database.exec(tableDefinition(table));
        this.database.prepare('INSERT INTO "_primsius_meta" ("key", "value") VALUES (?, ?)').run("schema", serializedSchema);
        for (const table of schema.tables) this.verifyTable(table);
      }
      this.database.exec("COMMIT");
    } catch (error) {
      try { this.database.exec("ROLLBACK"); } catch {}
      throw error;
    }
    this.schema = schema;
  }

  ensureSchema(schemaSource) {
    const schema = BuilderCore.parseDatabaseSchema(schemaSource);
    if (!this.schema || JSON.stringify(schema) !== JSON.stringify(this.schema)) this.initialize(schema);
    return schema;
  }

  withTransaction(action) {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      this.database.exec("COMMIT");
      fs.chmodSync(this.file, 0o600);
      return result;
    } catch (error) {
      try { this.database.exec("ROLLBACK"); } catch {}
      if (error.errcode === 13 || /SQLITE_FULL/i.test(error.message || "")) {
        throw Object.assign(new Error("تجاوزت قاعدة بيانات SQLite حد 1 ميجابايت."), { status: 413 });
      }
      throw error;
    }
  }

  countRows(schema) {
    return schema.tables.reduce((total, table) => total + Number(this.database.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table.name)}`).get().count), 0);
  }

  list(projectId, schemaSource, tableName) {
    const schema = this.ensureSchema(schemaSource);
    const { table } = this.resolveTable(schema, tableName);
    const rows = this.database.prepare(`SELECT * FROM ${quoteIdentifier(table.name)} ORDER BY rowid ASC`).all();
    return { items: rows.slice(-MAX_RETURNED_ROWS).map((row) => decodeRow(table, row)), total: rows.length, limit: MAX_RETURNED_ROWS };
  }

  create(projectId, schemaSource, tableName, record) {
    const schema = this.ensureSchema(schemaSource);
    const { table } = this.resolveTable(schema, tableName);
    const clean = this.cleanRecord(table, record);
    return this.withTransaction(() => {
      if (this.countRows(schema) >= MAX_PROJECT_RECORDS) throw Object.assign(new Error(`الحد الأقصى ${MAX_PROJECT_RECORDS} سجلًا لكل مشروع.`), { status: 413 });
      const now = Date.now();
      const row = { id: crypto.randomUUID(), ...clean, createdAt: now, updatedAt: now };
      const fields = ["id", "createdAt", "updatedAt", ...table.fields.map((field) => field.name)];
      const values = [row.id, row.createdAt, row.updatedAt, ...table.fields.map((field) => encodeValue(field, clean[field.name]))];
      const sql = `INSERT INTO ${quoteIdentifier(table.name)} (${fields.map(quoteIdentifier).join(", ")}) VALUES (${fields.map(() => "?").join(", ")})`;
      this.database.prepare(sql).run(...values);
      return row;
    });
  }

  update(projectId, schemaSource, tableName, id, record) {
    const schema = this.ensureSchema(schemaSource);
    const { table } = this.resolveTable(schema, tableName);
    if (typeof id !== "string" || !ROW_ID_PATTERN.test(id)) throw Object.assign(new Error("معرّف السجل غير صالح."), { status: 400 });
    const patch = this.cleanRecord(table, record, { partial: true });
    return this.withTransaction(() => {
      const existingRaw = this.database.prepare(`SELECT * FROM ${quoteIdentifier(table.name)} WHERE "id" = ?`).get(id);
      if (!existingRaw) throw Object.assign(new Error("السجل غير موجود."), { status: 404 });
      const existing = decodeRow(table, existingRaw);
      const merged = { ...existing, ...patch, updatedAt: Date.now() };
      const schemaValues = Object.fromEntries(table.fields.map((field) => [field.name, merged[field.name]]).filter(([, value]) => value !== undefined));
      const cleanMerged = this.cleanRecord(table, schemaValues);
      const fields = Object.keys(patch);
      const updates = [...fields.map((field) => `${quoteIdentifier(field)} = ?`), '"updatedAt" = ?'];
      const values = [...fields.map((field) => encodeValue(table.fields.find((item) => item.name === field), cleanMerged[field])), merged.updatedAt, id];
      this.database.prepare(`UPDATE ${quoteIdentifier(table.name)} SET ${updates.join(", ")} WHERE "id" = ?`).run(...values);
      return { id, ...cleanMerged, createdAt: existing.createdAt, updatedAt: merged.updatedAt };
    });
  }

  delete(projectId, schemaSource, tableName, id) {
    const schema = this.ensureSchema(schemaSource);
    this.resolveTable(schema, tableName);
    if (typeof id !== "string" || !ROW_ID_PATTERN.test(id)) throw Object.assign(new Error("معرّف السجل غير صالح."), { status: 400 });
    return this.withTransaction(() => {
      const result = this.database.prepare(`DELETE FROM ${quoteIdentifier(tableName)} WHERE "id" = ?`).run(id);
      if (Number(result.changes) !== 1) throw Object.assign(new Error("السجل غير موجود."), { status: 404 });
      return { deleted: true, id };
    });
  }

  importRecords(schemaSource, sourceTables) {
    const schema = this.ensureSchema(schemaSource);
    if (!sourceTables || typeof sourceTables !== "object" || Array.isArray(sourceTables)) {
      throw Object.assign(new Error("بيانات جداول JSON القديمة غير صالحة."), { status: 400 });
    }
    const knownTables = new Set(schema.tables.map((table) => table.name));
    if (Object.keys(sourceTables).some((name) => !knownTables.has(name))) {
      throw Object.assign(new Error("ملف JSON يحتوي جدولًا غير موجود في مخطط التطبيق الحالي."), { status: 400 });
    }
    const seenIds = new Set();
    const prepared = new Map();
    let total = 0;
    for (const table of schema.tables) {
      const rows = sourceTables[table.name] == null ? [] : sourceTables[table.name];
      if (!Array.isArray(rows)) throw Object.assign(new Error(`سجلات جدول «${table.name}» في JSON غير صالحة.`), { status: 400 });
      const validated = rows.map((row) => {
        if (!row || typeof row !== "object" || Array.isArray(row)) throw Object.assign(new Error(`أحد سجلات «${table.name}» غير صالح.`), { status: 400 });
        const allowed = new Set(["id", "createdAt", "updatedAt", ...table.fields.map((field) => field.name)]);
        if (Object.keys(row).some((key) => !allowed.has(key))) throw Object.assign(new Error(`أحد سجلات «${table.name}» يحتوي حقلًا غير معرّف.`), { status: 400 });
        if (typeof row.id !== "string" || !ROW_ID_PATTERN.test(row.id) || seenIds.has(row.id)) {
          throw Object.assign(new Error(`معرّف أحد سجلات «${table.name}» غير صالح أو مكرر.`), { status: 400 });
        }
        if (!Number.isSafeInteger(row.createdAt) || row.createdAt < 0 || !Number.isSafeInteger(row.updatedAt) || row.updatedAt < 0) {
          throw Object.assign(new Error(`تاريخ أحد سجلات «${table.name}» غير صالح.`), { status: 400 });
        }
        const record = Object.fromEntries(table.fields.filter((field) => Object.hasOwn(row, field.name)).map((field) => [field.name, row[field.name]]));
        const clean = this.cleanRecord(table, record);
        seenIds.add(row.id);
        total += 1;
        return { id: row.id, ...clean, createdAt: row.createdAt, updatedAt: row.updatedAt };
      });
      prepared.set(table.name, validated);
    }
    if (total > MAX_PROJECT_RECORDS) throw Object.assign(new Error(`يتجاوز ملف JSON الحد الأقصى ${MAX_PROJECT_RECORDS} سجلًا لكل مشروع.`), { status: 413 });
    return this.withTransaction(() => {
      if (this.countRows(schema) !== 0) throw Object.assign(new Error("قاعدة SQLite تحتوي بيانات؛ لم يُستورد أي سجل."), { status: 409 });
      for (const table of schema.tables) {
        const fields = ["id", "createdAt", "updatedAt", ...table.fields.map((field) => field.name)];
        const sql = `INSERT INTO ${quoteIdentifier(table.name)} (${fields.map(quoteIdentifier).join(", ")}) VALUES (${fields.map(() => "?").join(", ")})`;
        const insert = this.database.prepare(sql);
        for (const row of prepared.get(table.name)) {
          const values = [row.id, row.createdAt, row.updatedAt, ...table.fields.map((field) => encodeValue(field, row[field.name]))];
          insert.run(...values);
        }
      }
      return { imported: total };
    });
  }

  createApproval(payload) { return this.validator.createApproval(payload); }
  consumeApproval(token, payload) { return this.validator.consumeApproval(token, payload); }
  close() { this.database.close(); }
}

function createSQLiteProjectDataStore(options = {}) {
  return new SQLiteProjectDataStore(options);
}

module.exports = { SQLiteProjectDataStore, createSQLiteProjectDataStore };
