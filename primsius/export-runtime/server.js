"use strict";

const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { URL } = require("node:url");
const BuilderCore = require("./public/app-builder-core.js");
const ProjectDataStore = require("./project-data-store.js");

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const project = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, "project.json"), "utf8"));
const schema = BuilderCore.parseDatabaseSchema(project.schema);
// JSON is the default storage engine: it runs on every Node build the package
// declares (>= 20) with no extra capability. SQLite is opt-in per exported
// package and needs `node:sqlite`; the capability is checked before anything
// opens, so a missing module produces one readable message instead of a crash
// in the middle of startup. The engine is never swapped silently: a SQLite
// package that cannot reach SQLite stops and says so.
const databaseMode = project.databaseMode == null ? "json" : project.databaseMode;
if (!["json", "sqlite"].includes(databaseMode)) throw new Error("نوع قاعدة بيانات الحزمة غير صالح.");
if (databaseMode === "sqlite") {
  const support = require("./export-runtime/sqlite-support.js").detectSQLiteSupport();
  if (!support.available) {
    console.error(`تعذر تشغيل هذه الحزمة بقاعدة SQLite. ${support.message}`);
    console.error(`إصدار Node الحالي: ${process.versions.node}. هذا التطبيق صُدِّر لقاعدة SQLite ويمكن تشغيله على Node.js 24 أو أحدث، أو إعادة تصديره من Primsius بقاعدة JSON (databaseMode: "json") التي تعمل على Node.js 20 أو أحدث.`);
    process.exit(1);
  }
  if (support.experimental) {
    console.warn(`تنبيه: node:sqlite تجريبية في Node ${process.versions.node}؛ يوصى بـ Node.js 24 أو أحدث.`);
  }
}
const { acquireSQLiteRuntimeLock } = databaseMode === "sqlite" ? require("./export-runtime/sqlite-runtime-lock.js") : { acquireSQLiteRuntimeLock: null };
const MAX_BODY_BYTES = 32 * 1024;
const MAX_REQUESTS_PER_WINDOW = 120;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};
const allowedStaticFiles = new Map([
  ["/", "index.html"],
  ["/index.html", "index.html"],
  ["/runtime.js", "runtime.js"],
  ["/styles.css", "styles.css"],
  ["/preview.html", "preview.html"],
]);
const rateRequests = new Map();
const port = Number.parseInt(process.env.PORT || "4173", 10);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be an integer between 1 and 65535.");
const dataDirectory = process.env.PRIMSIUS_EXPORT_DATA_DIR
  ? path.resolve(process.env.PRIMSIUS_EXPORT_DATA_DIR)
  : path.join(os.homedir(), ".primsius", "exported-projects", project.projectId.slice("export-".length));
const runtimeLock = databaseMode === "sqlite" ? acquireSQLiteRuntimeLock(dataDirectory, "تشغيل التطبيق") : null;
let dataStore;
try {
  dataStore = databaseMode === "sqlite"
    ? require("./export-runtime/sqlite-project-data-store.js").createSQLiteProjectDataStore({ directory: dataDirectory })
    : ProjectDataStore.createProjectDataStore({ directory: dataDirectory });
  if (databaseMode === "sqlite") dataStore.initialize(schema);
} catch (error) {
  try { dataStore?.close(); } catch {}
  runtimeLock?.release();
  throw error;
}
if (runtimeLock) process.once("exit", runtimeLock.release);

function json(res, status, value) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  res.end(JSON.stringify(value));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("حجم الطلب أكبر من المسموح."), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
      catch { reject(Object.assign(new Error("تعذر قراءة بيانات الطلب."), { status: 400 })); }
    });
    req.on("error", reject);
  });
}

function localHostAndPort(hostHeader) {
  try {
    const parsed = new URL(`http://${String(hostHeader || "")}`);
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const requestPort = parsed.port ? Number(parsed.port) : 80;
    return ["localhost", "127.0.0.1", "::1"].includes(hostname) && requestPort === port;
  } catch {
    return false;
  }
}

function isSameRequestOrigin(req) {
  if (!localHostAndPort(req.headers.host)) return false;
  const origin = req.headers.origin;
  if (!origin) return ["GET", "HEAD"].includes(req.method);
  try {
    const parsed = new URL(origin);
    return parsed.protocol === "http:"
      && ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname.toLowerCase().replace(/^\[|\]$/g, ""))
      && parsed.host.toLowerCase() === String(req.headers.host || "").toLowerCase();
  } catch {
    return false;
  }
}

function checkRateLimit(req) {
  const ip = req.socket.remoteAddress || "local";
  const now = Date.now();
  const recent = (rateRequests.get(ip) || []).filter((time) => now - time < RATE_WINDOW_MS);
  if (recent.length >= MAX_REQUESTS_PER_WINDOW) return false;
  recent.push(now);
  rateRequests.set(ip, recent);
  if (rateRequests.size > 1000) {
    for (const [key, times] of rateRequests) {
      if (!times.some((time) => now - time < RATE_WINDOW_MS)) rateRequests.delete(key);
    }
  }
  return true;
}

function validateDataPayload(body, approvalOnly = false) {
  if (!body || typeof body !== "object" || Array.isArray(body)
    || body.projectId !== project.projectId || typeof body.operation !== "string") {
    throw Object.assign(new Error("بيانات قاعدة بيانات المشروع غير صالحة."), { status: 400 });
  }
  const operation = body.operation;
  const allowedOperations = approvalOnly ? ["create", "update", "delete"] : ["list", "create", "update", "delete"];
  if (!allowedOperations.includes(operation)) throw Object.assign(new Error("العملية المطلوبة غير مدعومة."), { status: 400 });
  let requestedSchema;
  try { requestedSchema = BuilderCore.parseDatabaseSchema(body.schema); }
  catch (error) { throw Object.assign(new Error(error.message), { status: 400 }); }
  if (JSON.stringify(requestedSchema) !== JSON.stringify(schema)) {
    throw Object.assign(new Error("مخطط قاعدة البيانات لا يطابق مخطط التطبيق المُصدّر."), { status: 400 });
  }
  const payload = { projectId: project.projectId, schema, operation };
  if (typeof body.table !== "string" || body.table.length > 40 || !schema.tables.some((table) => table.name === body.table)) {
    throw Object.assign(new Error("الجدول غير موجود في مخطط قاعدة البيانات الحالي."), { status: 400 });
  }
  payload.table = body.table;
  if (operation === "create" || operation === "update") {
    if (!body.record || typeof body.record !== "object" || Array.isArray(body.record)) {
      throw Object.assign(new Error("بيانات السجل غير صالحة."), { status: 400 });
    }
    if (JSON.stringify(body.record).length > 12000) throw Object.assign(new Error("بيانات السجل تتجاوز الحد الآمن."), { status: 413 });
    payload.record = body.record;
  }
  if (operation === "update" || operation === "delete") {
    if (typeof body.id !== "string" || body.id.length > 64) throw Object.assign(new Error("معرّف السجل غير صالح."), { status: 400 });
    payload.id = body.id;
  }
  return { ...payload, approvalToken: typeof body.approvalToken === "string" ? body.approvalToken : "" };
}

function serveStatic(req, res, pathname) {
  if (!isSameRequestOrigin(req)) { json(res, 403, { error: "هذا المضيف أو المصدر غير مسموح." }); return; }
  if (!["GET", "HEAD"].includes(req.method)) { json(res, 405, { error: "طريقة الطلب غير مدعومة." }); return; }
  const filename = allowedStaticFiles.get(pathname);
  if (!filename) { json(res, 404, { error: "الملف المطلوب غير موجود." }); return; }
  const filePath = path.join(PUBLIC_DIR, filename);
  const isPreview = filename === "preview.html";
  const csp = isPreview
    ? "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'"
    : "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
  fs.readFile(filePath, (error, content) => {
    if (error) { json(res, 404, { error: "الملف المطلوب غير موجود." }); return; }
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[path.extname(filePath)] || "application/octet-stream",
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": csp,
    });
    if (req.method === "HEAD") res.end(); else res.end(content);
  });
}

async function handleApi(req, res, url) {
  res.setHeader("Cache-Control", "no-store");
  if (!isSameRequestOrigin(req)) { json(res, 403, { error: "واجهة التطبيق وواجهات البيانات تعمل من المصدر المحلي نفسه فقط." }); return; }
  if (url.pathname === "/api/project" && req.method === "GET") {
    json(res, 200, { project: { projectId: project.projectId, name: project.name, html: project.html, css: project.css, js: project.js, schema } });
    return;
  }
  if (!["/api/project-data", "/api/project-data/approval"].includes(url.pathname) || req.method !== "POST") {
    json(res, 404, { error: "واجهة API غير موجودة." });
    return;
  }
  if (!checkRateLimit(req)) { json(res, 429, { error: "تم إرسال طلبات كثيرة؛ انتظر قليلًا ثم حاول مجددًا." }); return; }
  try {
    const body = await readJsonBody(req);
    if (url.pathname.endsWith("/approval")) {
      const payload = validateDataPayload(body, true);
      json(res, 200, dataStore.createApproval(payload));
      return;
    }
    const input = validateDataPayload(body);
    if (["create", "update", "delete"].includes(input.operation) && !dataStore.consumeApproval(input.approvalToken, input)) {
      json(res, 403, { error: "يلزم تأكيد العملية من واجهة التطبيق؛ اطلب موافقة جديدة." });
      return;
    }
    if (input.operation === "list") {
      json(res, 200, await dataStore.list(input.projectId, schema, input.table));
    } else if (input.operation === "create") {
      json(res, 201, { item: await dataStore.create(input.projectId, schema, input.table, input.record) });
    } else if (input.operation === "update") {
      json(res, 200, { item: await dataStore.update(input.projectId, schema, input.table, input.id, input.record) });
    } else {
      json(res, 200, await dataStore.delete(input.projectId, schema, input.table, input.id));
    }
  } catch (error) {
    json(res, Number.isInteger(error.status) ? error.status : 500, { error: error.message || "تعذر تنفيذ عملية قاعدة البيانات." });
  }
}

const server = http.createServer((req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  const url = new URL(req.url, "http://localhost");
  if (url.pathname.startsWith("/api/")) {
    handleApi(req, res, url).catch((error) => {
      if (!res.headersSent) json(res, Number.isInteger(error.status) ? error.status : 500, { error: error.message || "تعذر تنفيذ الطلب." });
      else res.destroy();
    });
    return;
  }
  serveStatic(req, res, url.pathname);
});

if (runtimeLock) {
  const shutdown = () => {
    server.close(() => {
      try { dataStore.close(); } finally { runtimeLock.release(); }
    });
    server.closeAllConnections?.();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

server.listen(port, "127.0.0.1", () => {
  console.log(`التطبيق جاهز محليًا على http://127.0.0.1:${port}`);
  console.log("بياناته محلية؛ عمليات الكتابة تتطلب تأكيدًا في واجهة التطبيق.");
});
