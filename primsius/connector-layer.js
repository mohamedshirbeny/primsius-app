"use strict";

const { isIP } = require("node:net");

const MAX_ARGUMENT_CHARS = 16_000;
const MAX_REQUEST_BODY_BYTES = 32 * 1024;
const MAX_RESPONSE_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 12_000;
const ID_PATTERN = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const ENV_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const HEADER_PATTERN = /^[A-Za-z0-9-]+$/;
const SAFE_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const READ_METHODS = new Set(["GET", "HEAD"]);

class ConnectorError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "ConnectorError";
    this.code = code;
    this.status = status;
  }
}

function fail(code, message, status) {
  throw new ConnectorError(code, message, status);
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function cloneJsonObject(value, maximumChars = MAX_ARGUMENT_CHARS, code = "invalid_arguments") {
  if (!isPlainObject(value)) fail(code, "يجب أن تكون البيانات كائن JSON عاديًا.", 400);
  let serialized;
  try { serialized = JSON.stringify(value); } catch { fail(code, "تعذر قراءة بيانات الموصل.", 400); }
  if (typeof serialized !== "string" || serialized.length > maximumChars) {
    fail(code, "بيانات الموصل أكبر من الحد المسموح.", 413);
  }
  try { return JSON.parse(serialized); } catch { fail(code, "صيغة بيانات الموصل غير صالحة.", 400); }
}

function normalizeDefinition(source) {
  if (!isPlainObject(source) || typeof source.id !== "string" || !ID_PATTERN.test(source.id)
    || typeof source.name !== "string" || !source.name.trim() || typeof source.description !== "string") {
    throw new TypeError("Connector definition requires a safe id, name, and description.");
  }
  let baseUrl;
  try { baseUrl = new URL(source.baseUrl); } catch { throw new TypeError("Connector baseUrl must be a valid HTTPS URL."); }
  if (baseUrl.protocol !== "https:" || baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) {
    throw new TypeError("Connector baseUrl must use HTTPS and cannot contain credentials, query, or fragment data.");
  }
  const hostname = baseUrl.hostname.replace(/^\[|\]$/g, "");
  if (isIP(hostname) !== 0 || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new TypeError("Connector baseUrl cannot target a local or private network host or an IP literal.");
  }
  if (!Array.isArray(source.allowedHosts) || !source.allowedHosts.length
    || source.allowedHosts.some((host) => typeof host !== "string" || !host || host !== host.toLowerCase())) {
    throw new TypeError("Connector must declare exact lowercase allowlisted hostnames.");
  }
  const allowedHosts = [...new Set(source.allowedHosts)];
  if (!allowedHosts.includes(baseUrl.hostname)) throw new TypeError("Connector baseUrl host must be in its exact allowlist.");
  if (!Array.isArray(source.operations) || source.operations.length > 50) {
    throw new TypeError("Connector must declare a bounded operation list.");
  }
  const operationIds = new Set();
  const operations = source.operations.map((operation) => {
    if (!isPlainObject(operation) || typeof operation.id !== "string" || !ID_PATTERN.test(operation.id)
      || operationIds.has(operation.id) || typeof operation.name !== "string" || !operation.name.trim()
      || typeof operation.description !== "string" || !["read", "write"].includes(operation.access)
      || typeof operation.method !== "string" || !SAFE_METHODS.has(operation.method)
      || (operation.access === "read" && !READ_METHODS.has(operation.method))
      || (operation.access === "write" && READ_METHODS.has(operation.method))
      || typeof operation.path !== "string" || !operation.path.startsWith("/") || operation.path.startsWith("//")
      || operation.path.includes("\\") || /[?#]/.test(operation.path) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(operation.path)
      || /%2e|%2f|%5c/i.test(operation.path) || typeof operation.validateArgs !== "function"
      || typeof operation.encodeArgs !== "function") {
      throw new TypeError("Connector operation must be a unique, typed, fixed-path operation with a valid access level.");
    }
    operationIds.add(operation.id);
    return Object.freeze({
      id: operation.id,
      name: operation.name.trim(),
      description: operation.description,
      access: operation.access,
      method: operation.method,
      path: operation.path,
      validateArgs: operation.validateArgs,
      encodeArgs: operation.encodeArgs,
    });
  });
  const credentialEnv = source.credentialEnv == null ? null : source.credentialEnv;
  if (credentialEnv != null && (typeof credentialEnv !== "string" || !ENV_PATTERN.test(credentialEnv))) {
    throw new TypeError("Connector credentialEnv must be an environment variable name, never a credential value.");
  }
  const authHeader = source.authHeader == null ? "Authorization" : source.authHeader;
  const authScheme = source.authScheme == null ? "Bearer" : source.authScheme;
  if (typeof authHeader !== "string" || !HEADER_PATTERN.test(authHeader)
    || typeof authScheme !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(authScheme)) {
    throw new TypeError("Connector authentication header configuration is invalid.");
  }
  const timeoutMs = Number.isInteger(source.timeoutMs) ? source.timeoutMs : DEFAULT_TIMEOUT_MS;
  if (timeoutMs < 1000 || timeoutMs > 30_000) throw new TypeError("Connector timeout must be between 1 and 30 seconds.");
  return Object.freeze({
    id: source.id,
    name: source.name.trim(),
    description: source.description,
    enabled: source.enabled === true,
    baseUrl: baseUrl.toString().replace(/\/$/, ""),
    allowedHosts: Object.freeze(allowedHosts),
    credentialEnv,
    authHeader,
    authScheme,
    timeoutMs,
    operations: Object.freeze(operations),
  });
}

function normalizeEncodedRequest(value, method) {
  if (!isPlainObject(value)) fail("invalid_arguments", "لم ينتج الموصل طلبًا صالحًا.", 400);
  const keys = Object.keys(value);
  if (keys.some((key) => !["query", "body"].includes(key))) {
    fail("invalid_arguments", "الموصل لا يستطيع تحديد عنوان الطلب أو ترويساته من بيانات المستخدم.", 400);
  }
  const query = value.query == null ? {} : value.query;
  if (!isPlainObject(query) || Object.keys(query).length > 40) fail("invalid_arguments", "معلمات الاستعلام غير صالحة.", 400);
  const normalizedQuery = new URLSearchParams();
  for (const [key, item] of Object.entries(query)) {
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(key)
      || !(typeof item === "string" || typeof item === "number" && Number.isFinite(item) || typeof item === "boolean")) {
      fail("invalid_arguments", "معلمات الاستعلام غير صالحة.", 400);
    }
    normalizedQuery.append(key, String(item));
  }
  let body;
  if (Object.hasOwn(value, "body")) {
    if (READ_METHODS.has(method)) fail("invalid_arguments", "لا يسمح بإرسال جسم طلب لأداة قراءة.", 400);
    body = cloneJsonObject(value.body, MAX_REQUEST_BODY_BYTES, "invalid_arguments");
    if (Buffer.byteLength(JSON.stringify(body), "utf8") > MAX_REQUEST_BODY_BYTES) {
      fail("invalid_arguments", "بيانات الطلب أكبر من الحد المسموح.", 413);
    }
  }
  return { query: normalizedQuery, body };
}

async function readBoundedJson(response) {
  const contentType = response.headers?.get?.("content-type") || "";
  if (!/^application\/(?:[a-z0-9.+-]*\+)?json(?:\s*;|$)/i.test(contentType)) {
    fail("upstream_content_type", "أعاد الموصل استجابة غير متوقعة.", 502);
  }
  if (!response.body || typeof response.body.getReader !== "function") {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) fail("upstream_too_large", "استجابة الخدمة أكبر من الحد الآمن.", 502);
    try { return JSON.parse(text); } catch { fail("upstream_invalid_json", "أعادت الخدمة بيانات غير صالحة.", 502); }
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        fail("upstream_too_large", "استجابة الخدمة أكبر من الحد الآمن.", 502);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock?.();
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { fail("upstream_invalid_json", "أعادت الخدمة بيانات غير صالحة.", 502); }
}

function createConnectorRegistry(options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new TypeError("Connector registry requires a fetch implementation.");
  const connectors = new Map();

  function register(source) {
    const definition = normalizeDefinition(source);
    if (connectors.has(definition.id)) throw new TypeError("Connector ids must be unique.");
    connectors.set(definition.id, definition);
    return definition.id;
  }

  function publicCatalog() {
    return {
      version: 1,
      policy: {
        defaultEnabled: false,
        credentials: "server-only",
        destinations: "fixed-https-host-allowlist",
        permissions: "separate-read-write",
        writeApproval: "per-call",
        userSuppliedUrls: false,
      },
      connectors: [...connectors.values()].map((connector) => {
        const configured = connector.credentialEnv ? Boolean(env[connector.credentialEnv]) : false;
        return {
          id: connector.id,
          name: connector.name,
          description: connector.description,
          enabled: connector.enabled,
          configured,
          status: !connector.enabled ? "disabled" : configured ? "ready" : "needs_credentials",
          operations: connector.operations.map(({ id, name, description, access }) => ({ id, name, description, access })),
        };
      }),
    };
  }

  async function invoke(connectorId, operationId, rawArgs = {}, context = {}) {
    const connector = connectors.get(connectorId);
    if (!connector) fail("unknown_connector", "الموصل المطلوب غير معروف.", 404);
    const operation = connector.operations.find((item) => item.id === operationId);
    if (!operation) fail("unknown_operation", "عملية الموصل المطلوبة غير معروفة.", 404);
    if (context.scope === "project") fail("scope_denied", "لا تتاح الموصلات الخارجية داخل محادثة مشروع.", 403);
    const permissions = isPlainObject(context.permissions) ? context.permissions : {};
    const connectorGrant = isPlainObject(permissions[connector.id]) ? permissions[connector.id] : {};
    if (connectorGrant[operation.access] !== true) fail("permission_denied", "صلاحية الموصل المطلوبة غير مفعّلة.", 403);
    if (operation.access === "write" && context.approved !== true) fail("approval_required", "يلزم تأكيد المستخدم لهذه العملية قبل إرسالها.", 403);
    if (!connector.enabled) fail("connector_disabled", "هذا الموصل معطّل افتراضيًا.", 503);
    const apiKey = connector.credentialEnv ? env[connector.credentialEnv] : "";
    if (!apiKey) fail("connector_not_configured", "لم تُعدّ بيانات اعتماد هذا الموصل على الخادم.", 503);

    const raw = cloneJsonObject(rawArgs);
    let args;
    try { args = operation.validateArgs(raw); } catch { fail("invalid_arguments", "مدخلات العملية غير صالحة.", 400); }
    if (!isPlainObject(args)) fail("invalid_arguments", "مدخلات العملية غير صالحة.", 400);
    const encoded = normalizeEncodedRequest(operation.encodeArgs(args), operation.method);
    const base = new URL(connector.baseUrl);
    const target = new URL(operation.path, `${base.toString().replace(/\/$/, "")}/`);
    if (target.protocol !== "https:" || !connector.allowedHosts.includes(target.hostname)
      || target.hostname !== base.hostname || target.username || target.password || target.hash || target.search) {
      fail("unsafe_destination", "وجهة الموصل غير مسموحة.", 500);
    }
    for (const [key, value] of encoded.query.entries()) target.searchParams.append(key, value);
    const headers = new Headers({ Accept: "application/json", [connector.authHeader]: `${connector.authScheme} ${apiKey}` });
    const requestInit = { method: operation.method, headers, redirect: "error", signal: AbortSignal.timeout(connector.timeoutMs) };
    if (encoded.body !== undefined) {
      headers.set("Content-Type", "application/json");
      requestInit.body = JSON.stringify(encoded.body);
    }
    let response;
    try {
      response = await fetchImpl(target.toString(), requestInit);
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") fail("upstream_timeout", "انتهت مهلة الاتصال بالخدمة.", 504);
      fail("upstream_unavailable", "تعذر الاتصال بالخدمة الخارجية.", 502);
    }
    if (!response.ok) fail("upstream_error", "لم تقبل الخدمة الخارجية الطلب.", response.status >= 500 ? 502 : 400);
    return { connector: connector.id, operation: operation.id, data: await readBoundedJson(response) };
  }

  return Object.freeze({ register, publicCatalog, invoke });
}

const registry = createConnectorRegistry();

module.exports = {
  ConnectorError,
  createConnectorRegistry,
  registry,
  constants: Object.freeze({ MAX_ARGUMENT_CHARS, MAX_REQUEST_BODY_BYTES, MAX_RESPONSE_BYTES, DEFAULT_TIMEOUT_MS }),
};
