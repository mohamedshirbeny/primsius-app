"use strict";

const MAX_ARGUMENT_CHARS = 16_000;
const MAX_PROVIDER_TOOLS = 64;
const CONNECTOR_ID_PATTERN = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const TOOL_ID_PATTERN = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function serializeArguments(value) {
  if (!isPlainObject(value)) return null;
  try {
    const text = JSON.stringify(value);
    return typeof text === "string" && text.length <= MAX_ARGUMENT_CHARS ? text : null;
  } catch {
    return null;
  }
}

function parseMcpToolRequest(providerResponse) {
  if (typeof providerResponse !== "string") return null;
  const text = providerResponse.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  let envelope;
  try { envelope = JSON.parse(text); } catch { return null; }
  if (!isPlainObject(envelope) || !Object.hasOwn(envelope, "mcp_call")) return null;
  if (Object.keys(envelope).length !== 1) return { invalid: true };
  const call = envelope.mcp_call;
  if (!isPlainObject(call) || Object.keys(call).some((key) => !["connector_id", "tool_id", "arguments"].includes(key))
    || typeof call.connector_id !== "string" || !CONNECTOR_ID_PATTERN.test(call.connector_id)
    || typeof call.tool_id !== "string" || !TOOL_ID_PATTERN.test(call.tool_id)) {
    return { invalid: true };
  }
  const args = call.arguments == null ? {} : call.arguments;
  const serialized = serializeArguments(args);
  if (serialized == null) return { invalid: true };
  return { connectorId: call.connector_id, toolId: call.tool_id, arguments: JSON.parse(serialized) };
}

function normalizeCatalog(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const result = [];
  for (const item of value) {
    if (!isPlainObject(item) || typeof item.connectorId !== "string" || !CONNECTOR_ID_PATTERN.test(item.connectorId)
      || typeof item.toolId !== "string" || !TOOL_ID_PATTERN.test(item.toolId)
      || typeof item.connectorName !== "string" || typeof item.toolName !== "string"
      || typeof item.description !== "string" || !["read", "write"].includes(item.access)) continue;
    const key = `${item.connectorId}\u0000${item.toolId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      connectorId: item.connectorId,
      connectorName: item.connectorName,
      toolId: item.toolId,
      toolName: item.toolName,
      description: item.description,
      access: item.access,
      providerName: `mcp_tool_${result.length}`,
    });
    if (result.length >= 256) break;
  }
  return result;
}

function providerToolDefinitions(value) {
  return normalizeCatalog(value).slice(0, MAX_PROVIDER_TOOLS).map((tool) => ({
    name: tool.providerName,
    description: `${tool.connectorName} · ${tool.toolName}: ${tool.description}`.slice(0, 1000),
    parameters: { type: "object", properties: {}, additionalProperties: true },
  }));
}

function parseNativeToolRequest(providerResponse, toolCatalog) {
  if (!isPlainObject(providerResponse) || !Object.hasOwn(providerResponse, "toolCalls")) return null;
  const calls = providerResponse.toolCalls;
  if (!Array.isArray(calls)) return { invalid: true };
  if (calls.length === 0) return null;
  if (calls.length !== 1) return { invalid: true };
  const call = calls[0];
  if (!isPlainObject(call) || typeof call.name !== "string") return { invalid: true };
  const catalog = normalizeCatalog(toolCatalog);
  const tool = catalog.find((item) => item.providerName === call.name);
  if (!tool) return { invalid: true };
  const args = call.arguments == null ? {} : call.arguments;
  const serialized = serializeArguments(args);
  if (serialized == null) return { invalid: true };
  return { connectorId: tool.connectorId, toolId: tool.toolId, arguments: JSON.parse(serialized) };
}

function createConversationOrchestrator({ mcpRegistry } = {}) {
  if (!mcpRegistry || typeof mcpRegistry.createInvocationReview !== "function") {
    throw new TypeError("Conversation orchestrator requires an MCP registry with server-side review support.");
  }

  function interpretProviderResponse(providerResponse, options = {}) {
    const catalog = normalizeCatalog(options.toolCatalog);
    const nativeRequest = parseNativeToolRequest(providerResponse, catalog);
    if (nativeRequest?.invalid) {
      return { kind: "reply", reply: "لم أتمكن من تجهيز طلب الأداة بأمان؛ راجع طلبك وحاول مرة أخرى." };
    }
    const text = typeof providerResponse === "string"
      ? providerResponse
      : isPlainObject(providerResponse) && typeof providerResponse.text === "string" ? providerResponse.text : "";
    if (isPlainObject(providerResponse) && isPlainObject(providerResponse.validation)) {
      return { kind: "reply", reply: text, validation: providerResponse.validation };
    }
    const request = nativeRequest || parseMcpToolRequest(text);
    if (!request) return { kind: "reply", reply: text };
    if (request.invalid) {
      return { kind: "reply", reply: "لم أتمكن من تجهيز طلب الأداة بأمان؛ راجع طلبك وحاول مرة أخرى." };
    }
    if (options.projectScoped === true) {
      return { kind: "reply", reply: "لا تتاح موصلات MCP داخل محادثات المشاريع." };
    }
    const tool = catalog.find((item) => item.connectorId === request.connectorId && item.toolId === request.toolId);
    if (!tool) {
      return { kind: "reply", reply: "طلب الأداة غير متاح أو لا تملك الصلاحية اللازمة له." };
    }

    try {
      const review = mcpRegistry.createInvocationReview(request.connectorId, request.toolId, request.arguments);
      if (!review || typeof review.reviewToken !== "string" || !review.reviewToken
        || Object.hasOwn(review, "approvalToken") || review.connector !== request.connectorId || review.tool !== request.toolId
        || review.access !== tool.access || !isPlainObject(review.args)) {
        return { kind: "reply", reply: "لم يستطع الخادم إنشاء مراجعة آمنة للأداة؛ لم يُرسل أي استدعاء." };
      }
      return {
        kind: "mcp_pending",
        pendingMcpCall: {
          reviewToken: review.reviewToken,
          expiresInMs: review.expiresInMs,
          connector: review.connector,
          connectorName: review.connectorName,
          tool: review.tool,
          toolName: review.toolName,
          description: review.description,
          access: review.access,
          args: review.args,
        },
      };
    } catch {
      return { kind: "reply", reply: "تعذر إعداد مراجعة الأداة؛ لم يُرسل أي استدعاء. تحقق من إعدادات الموصل وصلاحياته." };
    }
  }

  async function runTurn({ providerCall, toolCatalog = [], projectScoped = false } = {}) {
    if (typeof providerCall !== "function") throw new TypeError("Conversation turn requires a provider adapter function.");
    const catalog = normalizeCatalog(toolCatalog).slice(0, MAX_PROVIDER_TOOLS);
    const providerResponse = await providerCall({ mcpTools: projectScoped ? [] : catalog });
    return interpretProviderResponse(providerResponse, { toolCatalog: catalog, projectScoped });
  }

  return Object.freeze({ interpretProviderResponse, runTurn });
}

module.exports = {
  createConversationOrchestrator,
  parseMcpToolRequest,
  parseNativeToolRequest,
  normalizeCatalog,
  providerToolDefinitions,
  constants: Object.freeze({ MAX_ARGUMENT_CHARS, MAX_PROVIDER_TOOLS }),
};
