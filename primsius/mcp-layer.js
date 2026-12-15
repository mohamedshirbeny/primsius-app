"use strict";

const crypto = require("node:crypto");
const dns = require("node:dns/promises");
const https = require("node:https");
const net = require("node:net");
const { URL } = require("node:url");

const MAX_ARGUMENT_CHARS = 16_000;
const MAX_REQUEST_BYTES = 32 * 1024;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_TOOLS_PER_SERVER = 128;
const MAX_PENDING_APPROVALS = 1000;
const MAX_PENDING_REVIEWS = 1000;
const DEFAULT_TIMEOUT_MS = 12_000;
const APPROVAL_TTL_MS = 30_000;
const PROTOCOL_VERSION = "2025-03-26";
const ID_PATTERN = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const MCP_TOOL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const ENV_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const HEADER_PATTERN = /^[A-Za-z0-9-]+$/;
const SAFE_METHODS = new Set(["GET", "HEAD"]);

class McpError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "McpError";
    this.code = code;
    this.status = status;
  }
}

function fail(code, message, status = 400) {
  throw new McpError(code, message, status);
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function cloneJsonObject(value, maximumChars = MAX_ARGUMENT_CHARS) {
  if (!isPlainObject(value)) fail("invalid_arguments", "مدخلات أداة MCP يجب أن تكون كائن JSON عاديًا.");
  let serialized;
  try { serialized = JSON.stringify(value); } catch { fail("invalid_arguments", "تعذر قراءة مدخلات أداة MCP."); }
  if (typeof serialized !== "string" || serialized.length > maximumChars) fail("payload_too_large", "مدخلات أداة MCP أكبر من الحد المسموح.", 413);
  try { return JSON.parse(serialized); } catch { fail("invalid_arguments", "صيغة مدخلات أداة MCP غير صالحة."); }
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function isPublicIPv4(address) {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 0 || b === 168)) return false;
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 192 && b === 0 && c === 2) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  if (a === 255) return false;
  return true;
}

function ipv6ToBigInt(address) {
  let input = address.toLowerCase().split("%")[0];
  if (input.includes(".")) {
    const lastColon = input.lastIndexOf(":");
    const ipv4 = input.slice(lastColon + 1);
    if (net.isIP(ipv4) !== 4) return null;
    const parts = ipv4.split(".").map(Number);
    input = `${input.slice(0, lastColon)}:${((parts[0] << 8) | parts[1]).toString(16)}:${((parts[2] << 8) | parts[3]).toString(16)}`;
  }
  const halves = input.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const zeros = halves.length === 2 ? 8 - left.length - right.length : 0;
  if (zeros < 0 || (halves.length === 1 && left.length !== 8)) return null;
  const groups = [...left, ...Array(zeros).fill("0"), ...right];
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.reduce((value, group) => (value << 16n) | BigInt(`0x${group}`), 0n);
}

function isPublicIPv6(address) {
  const numeric = ipv6ToBigInt(address);
  if (numeric == null) return false;
  const globalStart = 0x20000000000000000000000000000000n; // 2000::/3
  const globalEnd = 0x40000000000000000000000000000000n;
  if (numeric < globalStart || numeric >= globalEnd) return false;
  const hasPrefix = (prefix, prefixLength) => {
    const mask = ((1n << BigInt(prefixLength)) - 1n) << BigInt(128 - prefixLength);
    return (numeric & mask) === (prefix & mask);
  };
  const nonGlobalRanges = [
    [0x20010000000000000000000000000000n, 23], // IETF protocol assignments, including Teredo and benchmarking
    [0x20010db8000000000000000000000000n, 32], // documentation
    [0x20020000000000000000000000000000n, 16], // 6to4
    [0x3fff0000000000000000000000000000n, 20], // documentation
  ];
  if (nonGlobalRanges.some(([prefix, bits]) => hasPrefix(prefix, bits))) return false;
  return true;
}

function isPublicAddress(address) {
  const version = net.isIP(address);
  if (version === 4) return isPublicIPv4(address);
  if (version === 6) return isPublicIPv6(address);
  return false;
}

function normalizeDefinition(source) {
  if (!isPlainObject(source) || typeof source.id !== "string" || !ID_PATTERN.test(source.id)
    || typeof source.name !== "string" || !source.name.trim() || typeof source.description !== "string") {
    throw new TypeError("MCP connector requires a safe id, name, and description.");
  }
  const rawEndpoint = typeof source.endpoint === "string" ? source.endpoint : "";
  const rawPath = rawEndpoint.match(/^https:\/\/[^/?#]+([^?#]*)/i)?.[1] || "/";
  if (rawPath.includes("\\") || /(?:^|\/)(?:\.{1,2})(?:\/|$)/.test(rawPath) || /%2e|%2f|%5c/i.test(rawPath)) {
    throw new TypeError("MCP endpoint path must be fixed and traversal-free.");
  }
  let endpoint;
  try { endpoint = new URL(source.endpoint); } catch { throw new TypeError("MCP endpoint must be a valid HTTPS URL."); }
  const hostname = endpoint.hostname.replace(/^\[|\]$/g, "");
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
    || net.isIP(hostname) !== 0 || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new TypeError("MCP endpoint must be HTTPS on a DNS hostname, without credentials, query, or fragment data.");
  }
  if (endpoint.port && endpoint.port !== "443") throw new TypeError("MCP endpoints may use only the standard HTTPS port.");
  if (!Array.isArray(source.allowedHosts) || source.allowedHosts.length !== 1
    || source.allowedHosts[0] !== hostname || source.allowedHosts[0] !== source.allowedHosts[0].toLowerCase()) {
    throw new TypeError("MCP connector must declare its exact lowercase endpoint hostname in the allowlist.");
  }
  const path = endpoint.pathname;
  if (path.includes("\\") || /(?:^|\/)(?:\.{1,2})(?:\/|$)/.test(path) || /%2e|%2f|%5c/i.test(path)) {
    throw new TypeError("MCP endpoint path must be fixed and traversal-free.");
  }
  if (!Array.isArray(source.tools) || source.tools.length < 1 || source.tools.length > MAX_TOOLS_PER_SERVER) {
    throw new TypeError(`MCP connector must define between 1 and ${MAX_TOOLS_PER_SERVER} allowlisted tools.`);
  }
  const toolIds = new Set();
  const mcpNames = new Set();
  const tools = source.tools.map((tool) => {
    if (!isPlainObject(tool) || typeof tool.id !== "string" || !ID_PATTERN.test(tool.id) || toolIds.has(tool.id)
      || typeof tool.name !== "string" || !tool.name.trim() || typeof tool.description !== "string"
      || !["read", "write"].includes(tool.access) || typeof tool.mcpName !== "string"
      || !MCP_TOOL_NAME_PATTERN.test(tool.mcpName) || mcpNames.has(tool.mcpName)
      || typeof tool.validateArgs !== "function") {
      throw new TypeError("Each MCP tool must have a unique static id, name, access level, upstream name, and validator.");
    }
    toolIds.add(tool.id);
    mcpNames.add(tool.mcpName);
    return Object.freeze({
      id: tool.id,
      name: tool.name.trim(),
      description: tool.description,
      access: tool.access,
      mcpName: tool.mcpName,
      validateArgs: tool.validateArgs,
    });
  });
  const credentialEnv = source.credentialEnv == null ? null : source.credentialEnv;
  if (credentialEnv != null && (typeof credentialEnv !== "string" || !ENV_PATTERN.test(credentialEnv))) {
    throw new TypeError("MCP credentials must be referenced by an environment variable name.");
  }
  const authHeader = source.authHeader == null ? "Authorization" : source.authHeader;
  const authScheme = source.authScheme == null ? "Bearer" : source.authScheme;
  if (typeof authHeader !== "string" || !HEADER_PATTERN.test(authHeader)
    || typeof authScheme !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(authScheme)) {
    throw new TypeError("MCP authentication header settings are invalid.");
  }
  const timeoutMs = Number.isInteger(source.timeoutMs) ? source.timeoutMs : DEFAULT_TIMEOUT_MS;
  if (timeoutMs < 1000 || timeoutMs > 30_000) throw new TypeError("MCP timeout must be between 1 and 30 seconds.");
  return Object.freeze({
    id: source.id,
    name: source.name.trim(),
    description: source.description,
    endpoint: endpoint.toString(),
    hostname,
    allowedHosts: Object.freeze([...source.allowedHosts]),
    credentialEnv,
    authHeader,
    authScheme,
    timeoutMs,
    tools: Object.freeze(tools),
  });
}

function defaultResolvePublicHost(hostname) {
  return dns.lookup(hostname, { all: true, verbatim: true }).then((addresses) => {
    if (!Array.isArray(addresses) || addresses.length === 0 || addresses.some((item) => !isPublicAddress(item.address))) {
      fail("unsafe_destination", "وجهة MCP تُحل إلى عنوان غير عام أو غير مسموح.", 403);
    }
    return addresses[0];
  }).catch((error) => {
    if (error instanceof McpError) throw error;
    fail("destination_resolution_failed", "تعذر التحقق من عنوان خدمة MCP.", 502);
  });
}

function defaultRequestJson(url, init, pinnedAddress) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const request = https.request({
      protocol: "https:",
      hostname: parsed.hostname,
      port: parsed.port || 443,
      path: `${parsed.pathname}${parsed.search}`,
      method: init.method || "POST",
      headers: init.headers,
      signal: init.signal,
      servername: parsed.hostname,
      lookup: (_hostname, _options, callback) => callback(null, pinnedAddress.address, net.isIP(pinnedAddress.address)),
    }, (response) => {
      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) {
          request.destroy(new McpError("upstream_too_large", "استجابة خدمة MCP أكبر من الحد الآمن.", 502));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => {
        const headers = new Headers();
        for (const [key, value] of Object.entries(response.headers)) {
          if (Array.isArray(value)) headers.set(key, value.join(", "));
          else if (value != null) headers.set(key, String(value));
        }
        resolve({ status: response.statusCode || 0, headers, text: Buffer.concat(chunks).toString("utf8") });
      });
      response.on("error", reject);
    });
    request.setTimeout(init.timeoutMs, () => request.destroy(Object.assign(new Error("MCP request timed out"), { name: "TimeoutError" })));
    request.on("error", reject);
    request.end(init.body);
  });
}

function responseError(response) {
  if (response.status < 200 || response.status >= 300) {
    if (response.status >= 300 && response.status < 400) fail("redirect_rejected", "رفض عميل MCP إعادة توجيه خارج الوجهة الثابتة.", 502);
    fail("upstream_error", "لم تقبل خدمة MCP الطلب.", response.status >= 500 ? 502 : 400);
  }
  const contentType = response.headers?.get?.("content-type") || "";
  if (!/^application\/(?:[a-z0-9.+-]*\+)?json(?:\s*;|$)/i.test(contentType)) {
    fail("upstream_content_type", "تدعم هذه المرحلة استجابات MCP بصيغة JSON فقط.", 502);
  }
  const text = typeof response.text === "string" ? response.text : "";
  if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) fail("upstream_too_large", "استجابة خدمة MCP أكبر من الحد الآمن.", 502);
  try { return JSON.parse(text); } catch { fail("upstream_invalid_json", "أعادت خدمة MCP بيانات غير صالحة.", 502); }
}

function jsonRpcResult(response, id) {
  if (!isPlainObject(response) || response.jsonrpc !== "2.0" || response.id !== id) {
    fail("mcp_protocol_error", "استجابة خدمة MCP لا تطابق طلب JSON-RPC.", 502);
  }
  if (response.error) fail("mcp_remote_error", "أعادت خدمة MCP خطأً عند تنفيذ الطلب.", 502);
  if (!Object.hasOwn(response, "result") || !isPlainObject(response.result)) {
    fail("mcp_protocol_error", "استجابة خدمة MCP لا تحتوي نتيجة JSON-RPC صالحة.", 502);
  }
  return response.result;
}

function createMcpRegistry(options = {}) {
  const env = options.env || process.env;
  const resolveHost = options.resolveHost || defaultResolvePublicHost;
  const requestJson = options.requestJson || defaultRequestJson;
  const now = options.now || Date.now;
  const connectors = new Map();
  const permissions = new Map();
  const enabled = new Map();
  const approvals = new Map();
  const reviews = new Map();

  function getConnector(id) {
    const connector = connectors.get(id);
    if (!connector) fail("unknown_connector", "موصل MCP المطلوب غير معروف.", 404);
    return connector;
  }

  function validateToolArgs(connector, tool, rawArgs) {
    const raw = cloneJsonObject(rawArgs);
    let validated;
    try { validated = tool.validateArgs(raw); } catch { fail("invalid_arguments", "مدخلات أداة MCP غير صالحة."); }
    if (!isPlainObject(validated)) fail("invalid_arguments", "لم ينتج مدقق أداة MCP كائن JSON صالحًا.");
    return cloneJsonObject(validated);
  }

  function checkAvailability(connector) {
    if (enabled.get(connector.id) !== true) fail("connector_disabled", "موصل MCP معطّل افتراضيًا.", 503);
    if (connector.credentialEnv && !env[connector.credentialEnv]) fail("connector_not_configured", "لم تُعدّ بيانات اعتماد خدمة MCP على الخادم.", 503);
  }

  function checkPermission(connectorId, access) {
    const grant = permissions.get(connectorId) || { read: false, write: false };
    if (grant[access] !== true) fail("permission_denied", "صلاحية أداة MCP المطلوبة غير مفعّلة.", 403);
  }

  function resolveTool(connector, toolId) {
    const tool = connector.tools.find((item) => item.id === toolId);
    if (!tool) fail("unknown_tool", "أداة MCP المطلوبة غير معروفة.", 404);
    return tool;
  }

  function invalidatePending(connectorId) {
    for (const [token, review] of reviews) if (review.connectorId === connectorId) reviews.delete(token);
    for (const [token, approval] of approvals) if (approval.connectorId === connectorId) approvals.delete(token);
  }

  function prunePending(map, timestamp) {
    for (const [token, item] of map) if (item.expiresAt <= timestamp) map.delete(token);
    while (map.size >= (map === reviews ? MAX_PENDING_REVIEWS : MAX_PENDING_APPROVALS)) {
      map.delete(map.keys().next().value);
    }
  }

  function register(source) {
    const connector = normalizeDefinition(source);
    if (connectors.has(connector.id)) throw new TypeError("MCP connector ids must be unique.");
    connectors.set(connector.id, connector);
    permissions.set(connector.id, { read: false, write: false });
    enabled.set(connector.id, false);
    return connector.id;
  }

  function publicCatalog() {
    const list = [...connectors.values()].map((connector) => {
      const configured = connector.credentialEnv ? Boolean(env[connector.credentialEnv]) : true;
      const grant = permissions.get(connector.id) || { read: false, write: false };
      return {
        id: connector.id,
        name: connector.name,
        description: connector.description,
        enabled: enabled.get(connector.id) === true,
        configured,
        status: enabled.get(connector.id) !== true ? "disabled" : configured ? "ready" : "needs_credentials",
        transport: "mcp-streamable-http-json",
        permissions: { read: grant.read === true, write: grant.write === true },
        operations: connector.tools.map(({ id, name, description, access }) => ({ id, name, description, access })),
      };
    });
    return {
      protocol: { name: "MCP", transport: "HTTPS JSON-RPC only", protocolVersion: PROTOCOL_VERSION, supportsSse: false, supportsStdio: false },
      policy: { defaultEnabled: false, credentials: "server-only", destinations: "fixed-https-public-host-allowlist", permissions: "separate-read-write", writeApproval: "single-use-per-call", userSuppliedUrls: false, shellExecution: false },
      connectors: list,
    };
  }

  function conversationCatalog() {
    const tools = [];
    for (const connector of connectors.values()) {
      if (enabled.get(connector.id) !== true || (connector.credentialEnv && !env[connector.credentialEnv])) continue;
      const grant = permissions.get(connector.id) || { read: false, write: false };
      for (const tool of connector.tools) {
        if (grant[tool.access] !== true) continue;
        tools.push({
          connectorId: connector.id,
          connectorName: connector.name,
          toolId: tool.id,
          toolName: tool.name,
          description: tool.description,
          access: tool.access,
        });
        if (tools.length >= 256) return tools;
      }
    }
    return tools;
  }

  function setPermissions(connectorId, value) {
    getConnector(connectorId);
    if (!isPlainObject(value) || Object.keys(value).some((key) => !["read", "write"].includes(key))
      || Object.values(value).some((item) => typeof item !== "boolean")) {
      fail("invalid_permissions", "أذونات MCP تقبل قيم القراءة والكتابة المنطقية فقط.");
    }
    const previous = permissions.get(connectorId) || { read: false, write: false };
    const next = { read: Object.hasOwn(value, "read") ? value.read : previous.read, write: Object.hasOwn(value, "write") ? value.write : previous.write };
    permissions.set(connectorId, next);
    invalidatePending(connectorId);
    return { ...next };
  }

  function setEnabled(connectorId, value) {
    getConnector(connectorId);
    if (typeof value !== "boolean") fail("invalid_connector_state", "حالة موصل MCP يجب أن تكون قيمة منطقية.");
    enabled.set(connectorId, value);
    invalidatePending(connectorId);
    return value;
  }

  function createInvocationReview(connectorId, toolId, rawArgs = {}) {
    const connector = getConnector(connectorId);
    const tool = resolveTool(connector, toolId);
    checkPermission(connectorId, tool.access);
    checkAvailability(connector);
    const args = validateToolArgs(connector, tool, rawArgs);
    const timestamp = now();
    prunePending(reviews, timestamp);
    const token = crypto.randomBytes(32).toString("base64url");
    reviews.set(token, {
      connectorId,
      toolId,
      access: tool.access,
      args: canonicalJson(args),
      expiresAt: timestamp + APPROVAL_TTL_MS,
    });
    return {
      reviewToken: token,
      expiresInMs: APPROVAL_TTL_MS,
      connector: connector.id,
      connectorName: connector.name,
      tool: tool.id,
      toolName: tool.name,
      description: tool.description,
      access: tool.access,
      args,
    };
  }

  function createWriteApproval(reviewToken) {
    const timestamp = now();
    prunePending(reviews, timestamp);
    prunePending(approvals, timestamp);
    const review = typeof reviewToken === "string" ? reviews.get(reviewToken) : null;
    if (!review || review.expiresAt <= timestamp) fail("review_required", "يلزم مراجعة حديثة للأداة ومدخلاتها قبل إنشاء موافقة الكتابة.", 403);
    if (review.access !== "write") fail("approval_not_applicable", "الموافقة المنفصلة مخصصة لأدوات الكتابة.");

    const connector = getConnector(review.connectorId);
    resolveTool(connector, review.toolId);
    checkPermission(connector.id, "write");
    checkAvailability(connector);
    reviews.delete(reviewToken);
    const token = crypto.randomBytes(32).toString("base64url");
    approvals.set(token, {
      connectorId: review.connectorId,
      toolId: review.toolId,
      args: review.args,
      expiresAt: timestamp + APPROVAL_TTL_MS,
    });
    return { approvalToken: token, expiresInMs: APPROVAL_TTL_MS, connector: review.connectorId, tool: review.toolId };
  }

  async function invoke(connectorId, toolId, rawArgs = {}, context = {}) {
    const connector = getConnector(connectorId);
    const tool = resolveTool(connector, toolId);
    checkPermission(connectorId, tool.access);
    checkAvailability(connector);
    const args = validateToolArgs(connector, tool, rawArgs);
    if (tool.access === "write") {
      const token = typeof context.approvalToken === "string" ? context.approvalToken : "";
      const approval = approvals.get(token);
      if (!approval || approval.expiresAt <= now() || approval.connectorId !== connectorId || approval.toolId !== toolId
        || approval.args !== canonicalJson(args)) {
        fail("approval_required", "يلزم تأكيد حديث مطابق لأداة MCP وبياناتها قبل الكتابة.", 403);
      }
      approvals.delete(token);
    } else {
      const token = typeof context.reviewToken === "string" ? context.reviewToken : "";
      const review = reviews.get(token);
      if (!review || review.expiresAt <= now() || review.connectorId !== connectorId || review.toolId !== toolId
        || review.access !== "read" || review.args !== canonicalJson(args)) {
        fail("review_required", "يلزم تأكيد أحدث لمراجعة أداة القراءة ومدخلاتها قبل الإرسال.", 403);
      }
      reviews.delete(token);
    }

    const endpoint = new URL(connector.endpoint);
    if (endpoint.protocol !== "https:" || !connector.allowedHosts.includes(endpoint.hostname) || endpoint.hostname !== connector.hostname) {
      fail("unsafe_destination", "وجهة خدمة MCP غير مسموحة.", 403);
    }
    const invocationSignal = AbortSignal.timeout(connector.timeoutMs);
    let resolved;
    try {
      resolved = await Promise.race([
        resolveHost(connector.hostname),
        new Promise((_, reject) => {
          if (invocationSignal.aborted) reject(invocationSignal.reason);
          else invocationSignal.addEventListener("abort", () => reject(invocationSignal.reason), { once: true });
        }),
      ]);
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") fail("upstream_timeout", "انتهت مهلة الاتصال بخدمة MCP.", 504);
      if (error instanceof McpError) throw error;
      fail("destination_resolution_failed", "تعذر التحقق من عنوان خدمة MCP.", 502);
    }
    if (!resolved || !isPublicAddress(resolved.address)) fail("unsafe_destination", "وجهة MCP تُحل إلى عنوان غير عام.", 403);

    const headers = new Headers({ Accept: "application/json", "Content-Type": "application/json" });
    if (connector.credentialEnv) headers.set(connector.authHeader, `${connector.authScheme} ${env[connector.credentialEnv]}`);
    const session = { id: null };
    let rpcId = 0;
    const send = async (method, params, expectResult = true) => {
      const payload = { jsonrpc: "2.0", method };
      if (expectResult) payload.id = ++rpcId;
      if (params !== undefined) payload.params = params;
      const body = JSON.stringify(payload);
      if (Buffer.byteLength(body, "utf8") > MAX_REQUEST_BYTES) fail("payload_too_large", "طلب MCP أكبر من الحد المسموح.", 413);
      const requestHeaders = new Headers(headers);
      requestHeaders.set("MCP-Protocol-Version", PROTOCOL_VERSION);
      if (session.id) requestHeaders.set("Mcp-Session-Id", session.id);
      const response = await requestJson(endpoint.toString(), {
        method: "POST",
        headers: requestHeaders,
        body,
        timeoutMs: connector.timeoutMs,
        signal: invocationSignal,
      }, resolved);
      if (response?.status >= 300 && response.status < 400) fail("redirect_rejected", "رفض عميل MCP إعادة توجيه خارج الوجهة الثابتة.", 502);
      if (!expectResult) {
        if (![200, 202, 204].includes(response?.status)) responseError(response);
        return null;
      }
      const responseSession = response.headers?.get?.("mcp-session-id");
      if (responseSession) {
        if (!/^[A-Za-z0-9._~+-]{1,256}$/.test(responseSession)) fail("mcp_protocol_error", "أعادت خدمة MCP معرّف جلسة غير صالح.", 502);
        session.id = responseSession;
      }
      const parsed = responseError(response);
      return jsonRpcResult(parsed, rpcId);
    };

    try {
      const initialized = await send("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "Primsius", version: "2.3.0" },
      });
      if (initialized.protocolVersion !== PROTOCOL_VERSION || !isPlainObject(initialized.capabilities)) {
        fail("mcp_protocol_error", "استجابة التهيئة من خدمة MCP غير صالحة.", 502);
      }
      await send("notifications/initialized", undefined, false);
      const listed = await send("tools/list", {});
      if (!Array.isArray(listed.tools) || listed.tools.length > MAX_TOOLS_PER_SERVER) {
        fail("mcp_protocol_error", "قائمة أدوات خدمة MCP غير صالحة أو أكبر من الحد.", 502);
      }
      const upstreamMatches = listed.tools.filter((item) => isPlainObject(item) && item.name === tool.mcpName);
      if (upstreamMatches.length !== 1) fail("upstream_tool_unavailable", "الأداة المسموح بها غير موجودة مرة واحدة في خدمة MCP.", 502);
      const result = await send("tools/call", { name: tool.mcpName, arguments: args });
      if (result.isError === true) fail("mcp_tool_error", "أفادت خدمة MCP أن الأداة لم تكتمل بنجاح.", 502);
      return { connector: connector.id, tool: tool.id, data: result };
    } catch (error) {
      if (error instanceof McpError) throw error;
      if (error?.name === "TimeoutError" || error?.name === "AbortError") fail("upstream_timeout", "انتهت مهلة الاتصال بخدمة MCP.", 504);
      fail("upstream_unavailable", "تعذر الاتصال بخدمة MCP.", 502);
    }
  }

  return Object.freeze({ register, publicCatalog, conversationCatalog, setPermissions, setEnabled, createInvocationReview, createWriteApproval, invoke });
}

module.exports = {
  McpError,
  createMcpRegistry,
  isPublicAddress,
  constants: Object.freeze({ MAX_ARGUMENT_CHARS, MAX_REQUEST_BYTES, MAX_RESPONSE_BYTES, MAX_TOOLS_PER_SERVER, MAX_PENDING_APPROVALS, MAX_PENDING_REVIEWS, DEFAULT_TIMEOUT_MS, APPROVAL_TTL_MS, PROTOCOL_VERSION }),
};
