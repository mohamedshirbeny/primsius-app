"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const BuilderCore = require("./public/app-builder-core.js");

const MAX_PROJECT_RECORDS = 1000;
const MAX_DATABASE_BYTES = 1024 * 1024;
const MAX_RETURNED_ROWS = 100;
const MAX_APPROVALS = 500;
const APPROVAL_TTL_MS = 30_000;
const ROW_ID_PATTERN = /^[a-f0-9-]{36}$/i;

function requireProjectId(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 120) {
    throw Object.assign(new Error("معرّف المشروع غير صالح."), { status: 400 });
  }
  return value;
}

function requireOperation(value, allowReset = true) {
  const allowed = allowReset ? ["create", "update", "delete", "reset"] : ["create", "update", "delete"];
  if (!allowed.includes(value)) throw Object.assign(new Error("العملية المطلوبة غير مدعومة."), { status: 400 });
  return value;
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function approvalDigest(payload) {
  const schema = BuilderCore.parseDatabaseSchema(payload.schema);
  const operation = requireOperation(payload.operation);
  const projectId = requireProjectId(payload.projectId);
  const table = operation === "reset" ? "" : String(payload.table || "");
  const id = operation === "update" || operation === "delete" ? String(payload.id || "") : "";
  const record = operation === "create" || operation === "update" ? (payload.record || {}) : null;
  return crypto.createHash("sha256").update(canonical({ projectId, operation, table, id, record, schema })).digest("hex");
}

function makeApprovalManager() {
  const approvals = new Map();
  return {
    create(payload) {
      const now = Date.now();
      for (const [token, approval] of approvals) if (approval.expiresAt <= now) approvals.delete(token);
      while (approvals.size >= MAX_APPROVALS) approvals.delete(approvals.keys().next().value);
      const token = crypto.randomBytes(24).toString("base64url");
      approvals.set(token, { digest: approvalDigest(payload), expiresAt: now + APPROVAL_TTL_MS });
      return { approvalToken: token, expiresInMs: APPROVAL_TTL_MS };
    },
    consume(token, payload) {
      if (typeof token !== "string" || !token || token.length > 100) return false;
      const approval = approvals.get(token);
      approvals.delete(token);
      if (!approval || approval.expiresAt <= Date.now()) return false;
      const digest = approvalDigest(payload);
      return crypto.timingSafeEqual(Buffer.from(approval.digest, "hex"), Buffer.from(digest, "hex"));
    },
  };
}

class ProjectDataStore {
  constructor(options = {}) {
    this.directory = path.resolve(options.directory || path.join(require("node:os").homedir(), ".primsius", "project-data"));
    this.locks = new Map();
    this.approvals = makeApprovalManager();
  }

  filePath(projectId) {
    const id = requireProjectId(projectId);
    const digest = crypto.createHash("sha256").update(id).digest("hex");
    return path.join(this.directory, `${digest}.json`);
  }

  async withProjectLock(projectId, action) {
    const file = this.filePath(projectId);
    const key = file;
    const previous = this.locks.get(key) || Promise.resolve();
    const current = previous.then(action, action);
    this.locks.set(key, current);
    try { return await current; }
    finally { if (this.locks.get(key) === current) this.locks.delete(key); }
  }

  async readDocument(projectId) {
    const file = this.filePath(projectId);
    try {
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > MAX_DATABASE_BYTES) throw Object.assign(new Error("ملف قاعدة بيانات المشروع تالف أو أكبر من الحد الآمن."), { status: 500 });
      await fs.chmod(file, 0o600).catch(() => {});
      const parsed = JSON.parse(await fs.readFile(file, "utf8"));
      if (!parsed || parsed.version !== 1 || !parsed.tables || typeof parsed.tables !== "object" || Array.isArray(parsed.tables)) {
        throw Object.assign(new Error("تعذر قراءة قاعدة بيانات المشروع."), { status: 500 });
      }
      return parsed;
    } catch (error) {
      if (error.code === "ENOENT") return { version: 1, tables: {} };
      throw error;
    }
  }

  async writeDocument(projectId, document) {
    const serialized = JSON.stringify(document);
    if (Buffer.byteLength(serialized, "utf8") > MAX_DATABASE_BYTES) {
      throw Object.assign(new Error("تجاوزت قاعدة بيانات المشروع حد 1 ميجابايت."), { status: 413 });
    }
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const directoryStat = await fs.lstat(this.directory);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) throw Object.assign(new Error("مجلد قواعد بيانات المشاريع غير آمن."), { status: 500 });
    await fs.chmod(this.directory, 0o700).catch(() => {});
    const file = this.filePath(projectId);
    const temporary = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, serialized, { encoding: "utf8", mode: 0o600, flag: "wx" });
      await fs.rename(temporary, file);
      await fs.chmod(file, 0o600).catch(() => {});
    } catch (error) {
      await fs.unlink(temporary).catch(() => {});
      throw error;
    }
  }

  resolveTable(schemaSource, tableName) {
    const schema = BuilderCore.parseDatabaseSchema(schemaSource);
    const table = schema.tables.find((item) => item.name === tableName);
    if (!table) throw Object.assign(new Error("الجدول غير موجود في مخطط قاعدة البيانات الحالي."), { status: 400 });
    return { schema, table };
  }

  cleanRecord(table, record, options = {}) {
    if (!record || typeof record !== "object" || Array.isArray(record)) throw Object.assign(new Error("بيانات السجل غير صالحة."), { status: 400 });
    const allowed = new Set(table.fields.map((field) => field.name));
    for (const key of Object.keys(record)) {
      if (!allowed.has(key)) throw Object.assign(new Error(`الحقل «${key.slice(0, 40)}» غير موجود في المخطط.`), { status: 400 });
    }
    const clean = {};
    for (const field of table.fields) {
      if (!Object.hasOwn(record, field.name)) {
        if (!options.partial && field.required) throw Object.assign(new Error(`الحقل «${field.name}» مطلوب.`), { status: 400 });
        continue;
      }
      const value = record[field.name];
      if (field.type === "text") {
        if (typeof value !== "string" || value.length > field.maxLength) throw Object.assign(new Error(`الحقل «${field.name}» يجب أن يكون نصًا حتى ${field.maxLength} حرفًا.`), { status: 400 });
      } else if (field.type === "number") {
        if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 1_000_000_000_000) throw Object.assign(new Error(`الحقل «${field.name}» يجب أن يكون رقمًا محدودًا.`), { status: 400 });
      } else if (field.type === "boolean" && typeof value !== "boolean") {
        throw Object.assign(new Error(`الحقل «${field.name}» يجب أن يكون true أو false.`), { status: 400 });
      }
      clean[field.name] = value;
    }
    return clean;
  }

  async list(projectId, schemaSource, tableName) {
    const { table } = this.resolveTable(schemaSource, tableName);
    return this.withProjectLock(projectId, async () => {
      const document = await this.readDocument(projectId);
      const rows = Array.isArray(document.tables[table.name]) ? document.tables[table.name] : [];
      return { items: rows.slice(-MAX_RETURNED_ROWS), total: rows.length, limit: MAX_RETURNED_ROWS };
    });
  }

  async create(projectId, schemaSource, tableName, record) {
    const { table } = this.resolveTable(schemaSource, tableName);
    const clean = this.cleanRecord(table, record);
    return this.withProjectLock(projectId, async () => {
      const document = await this.readDocument(projectId);
      const rows = Array.isArray(document.tables[table.name]) ? document.tables[table.name] : [];
      const totalRows = Object.values(document.tables).reduce((sum, value) => sum + (Array.isArray(value) ? value.length : 0), 0);
      if (totalRows >= MAX_PROJECT_RECORDS) throw Object.assign(new Error(`الحد الأقصى ${MAX_PROJECT_RECORDS} سجلًا لكل مشروع.`), { status: 413 });
      const now = Date.now();
      const row = { id: crypto.randomUUID(), ...clean, createdAt: now, updatedAt: now };
      document.tables[table.name] = [...rows, row];
      await this.writeDocument(projectId, document);
      return row;
    });
  }

  async update(projectId, schemaSource, tableName, id, record) {
    const { table } = this.resolveTable(schemaSource, tableName);
    if (typeof id !== "string" || !ROW_ID_PATTERN.test(id)) throw Object.assign(new Error("معرّف السجل غير صالح."), { status: 400 });
    const patch = this.cleanRecord(table, record, { partial: true });
    return this.withProjectLock(projectId, async () => {
      const document = await this.readDocument(projectId);
      const rows = Array.isArray(document.tables[table.name]) ? document.tables[table.name] : [];
      const index = rows.findIndex((row) => row.id === id);
      if (index < 0) throw Object.assign(new Error("السجل غير موجود."), { status: 404 });
      const updated = { ...rows[index], ...patch, updatedAt: Date.now() };
      for (const field of table.fields) {
        if (field.required && !Object.hasOwn(updated, field.name)) throw Object.assign(new Error(`الحقل «${field.name}» مطلوب.`), { status: 400 });
      }
      document.tables[table.name] = rows.map((row, rowIndex) => rowIndex === index ? updated : row);
      await this.writeDocument(projectId, document);
      return updated;
    });
  }

  async delete(projectId, schemaSource, tableName, id) {
    this.resolveTable(schemaSource, tableName);
    if (typeof id !== "string" || !ROW_ID_PATTERN.test(id)) throw Object.assign(new Error("معرّف السجل غير صالح."), { status: 400 });
    return this.withProjectLock(projectId, async () => {
      const document = await this.readDocument(projectId);
      const rows = Array.isArray(document.tables[tableName]) ? document.tables[tableName] : [];
      const row = rows.find((item) => item.id === id);
      if (!row) throw Object.assign(new Error("السجل غير موجود."), { status: 404 });
      document.tables[tableName] = rows.filter((item) => item.id !== id);
      await this.writeDocument(projectId, document);
      return { deleted: true, id };
    });
  }

  async reset(projectId) {
    return this.withProjectLock(projectId, async () => {
      const file = this.filePath(projectId);
      try { await fs.unlink(file); return { cleared: true }; }
      catch (error) {
        if (error.code === "ENOENT") return { cleared: true };
        throw error;
      }
    });
  }

  createApproval(payload) { return this.approvals.create(payload); }
  consumeApproval(token, payload) { return this.approvals.consume(token, payload); }
}

function createProjectDataStore(options) {
  return new ProjectDataStore(options);
}

module.exports = {
  MAX_DATABASE_BYTES,
  MAX_PROJECT_RECORDS,
  MAX_RETURNED_ROWS,
  ProjectDataStore,
  createProjectDataStore,
};
