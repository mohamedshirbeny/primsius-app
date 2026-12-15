"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Orchestrator = require("../conversation-orchestrator.js");

function toolCatalog() {
  return [
    { connectorId: "sample.calendar", connectorName: "تقويم اختباري", toolId: "events.search", toolName: "بحث الأحداث", description: "قراءة أحداث.", access: "read" },
    { connectorId: "sample.calendar", connectorName: "تقويم اختباري", toolId: "events.create", toolName: "إنشاء حدث", description: "إنشاء حدث.", access: "write" },
  ];
}

function requestJson() {
  return JSON.stringify({ mcp_call: { connector_id: "sample.calendar", tool_id: "events.search", arguments: { query: " next week " } } });
}

function fakeRegistry() {
  const calls = [];
  return {
    calls,
    createInvocationReview(connector, tool, args) {
      calls.push({ method: "review", connector, tool, args });
      const isWrite = tool === "events.create";
      const normalized = isWrite ? { title: args.title.trim() } : { query: args.query.trim() };
      return { reviewToken: "server-review-only", expiresInMs: 30000, connector, connectorName: "تقويم اختباري", tool, toolName: isWrite ? "إنشاء حدث" : "بحث الأحداث", description: isWrite ? "إنشاء حدث." : "قراءة أحداث.", access: isWrite ? "write" : "read", args: normalized };
    },
    async invoke() { calls.push({ method: "invoke" }); throw new Error("invoke must never run during orchestration review"); },
  };
}

test("native provider schemas are named from the normalized enabled catalog and stay within adapter limits", () => {
  const definitions = Orchestrator.providerToolDefinitions(toolCatalog());
  assert.deepEqual(definitions.map((item) => item.name), ["mcp_tool_0", "mcp_tool_1"]);
  assert.match(definitions[0].description, /تقويم اختباري · بحث الأحداث/);
  assert.deepEqual(definitions[0].parameters, { type: "object", properties: {}, additionalProperties: true });
  const largeCatalog = Array.from({ length: 70 }, (_, index) => ({
    connectorId: "sample.calendar", connectorName: "تقويم اختباري", toolId: `events.tool-${index}`,
    toolName: `حدث ${index}`, description: "قراءة.", access: "read",
  }));
  assert.equal(Orchestrator.providerToolDefinitions(largeCatalog).length, Orchestrator.constants.MAX_PROVIDER_TOOLS);
});

test("mocked provider MCP request becomes a pending review without invoking the connector", async () => {
  const registry = fakeRegistry();
  const orchestrator = Orchestrator.createConversationOrchestrator({ mcpRegistry: registry });
  let providerTools;
  const result = await orchestrator.runTurn({
    toolCatalog: toolCatalog(),
    providerCall: async ({ mcpTools }) => { providerTools = mcpTools; return requestJson(); },
  });

  assert.equal(result.kind, "mcp_pending");
  assert.equal(result.pendingMcpCall.reviewToken, "server-review-only");
  assert.equal(Object.hasOwn(result.pendingMcpCall, "approvalToken"), false);
  assert.deepEqual(result.pendingMcpCall.args, { query: "next week" });
  assert.deepEqual(registry.calls.map((call) => call.method), ["review"]);
  assert.equal(JSON.stringify(providerTools).includes("server-review-only"), false);
  assert.equal(JSON.stringify(providerTools).includes("approvalToken"), false);
});

test("native provider function calls become the same pending review and never invoke directly", async () => {
  const registry = fakeRegistry();
  const orchestrator = Orchestrator.createConversationOrchestrator({ mcpRegistry: registry });
  let providerTools;
  const providerName = Orchestrator.normalizeCatalog(toolCatalog())[0].providerName;
  const result = await orchestrator.runTurn({
    toolCatalog: toolCatalog(),
    providerCall: async ({ mcpTools }) => {
      providerTools = mcpTools;
      return { text: "", toolCalls: [{ id: "provider-call-id-is-untrusted", name: providerName, arguments: { query: " next week " } }] };
    },
  });

  assert.equal(result.kind, "mcp_pending");
  assert.equal(result.pendingMcpCall.access, "read");
  assert.deepEqual(result.pendingMcpCall.args, { query: "next week" });
  assert.equal(providerTools[0].providerName, providerName);
  assert.equal(Object.hasOwn(result.pendingMcpCall, "approvalToken"), false);
  assert.deepEqual(registry.calls.map((call) => call.method), ["review"]);
});

test("native write calls request a review only; approval and invocation remain separate UI actions", async () => {
  const registry = fakeRegistry();
  const orchestrator = Orchestrator.createConversationOrchestrator({ mcpRegistry: registry });
  const providerName = Orchestrator.normalizeCatalog(toolCatalog())[1].providerName;
  const result = await orchestrator.runTurn({
    toolCatalog: toolCatalog(),
    providerCall: async () => ({ text: "", toolCalls: [{ name: providerName, arguments: { title: "  review only  " } }] }),
  });

  assert.equal(result.kind, "mcp_pending");
  assert.equal(result.pendingMcpCall.access, "write");
  assert.deepEqual(registry.calls.map((call) => call.method), ["review"]);
  assert.equal(Object.hasOwn(result.pendingMcpCall, "approvalToken"), false);
});

test("native tool names, argument objects, and single-call limit are checked against the enabled catalog", () => {
  const registry = fakeRegistry();
  const orchestrator = Orchestrator.createConversationOrchestrator({ mcpRegistry: registry });
  const validName = Orchestrator.normalizeCatalog(toolCatalog())[0].providerName;
  const badResponses = [
    { text: "do not show", toolCalls: [{ name: "mcp_tool_9", arguments: { query: "x" } }] },
    { text: "do not show", toolCalls: [{ name: validName, arguments: ["x"] }] },
    { text: "do not show", toolCalls: [{ name: validName, arguments: { query: "x" } }, { name: validName, arguments: {} }] },
    { text: "do not show", toolCalls: [{ name: validName, arguments: { query: "x".repeat(17_000) } }] },
  ];
  for (const response of badResponses) {
    const result = orchestrator.interpretProviderResponse(response, { toolCatalog: toolCatalog() });
    assert.equal(result.kind, "reply");
    assert.match(result.reply, /لم أتمكن من تجهيز طلب الأداة بأمان/);
  }
  assert.deepEqual(registry.calls, []);
});

test("unavailable, malformed, and oversized tool requests fail closed without review creation", () => {
  const registry = fakeRegistry();
  const orchestrator = Orchestrator.createConversationOrchestrator({ mcpRegistry: registry });
  for (const text of [
    JSON.stringify({ mcp_call: { connector_id: "other.calendar", tool_id: "events.search", arguments: {} } }),
    JSON.stringify({ mcp_call: { connector_id: "sample.calendar", tool_id: "events.search", arguments: [], extra: true } }),
    JSON.stringify({ mcp_call: { connector_id: "sample.calendar", tool_id: "events.search", arguments: {} }, approvalToken: "must-not-be-trusted" }),
    JSON.stringify({ mcp_call: { connector_id: "sample.calendar", tool_id: "events.search", arguments: { query: "x".repeat(17000) } } }),
  ]) {
    const result = orchestrator.interpretProviderResponse(text, { toolCatalog: toolCatalog() });
    assert.equal(result.kind, "reply");
    assert.equal(Object.hasOwn(result, "pendingMcpCall"), false);
  }
  assert.deepEqual(registry.calls, []);
});

test("project-scoped chats do not expose MCP tools and reject a mocked MCP request", async () => {
  const registry = fakeRegistry();
  const orchestrator = Orchestrator.createConversationOrchestrator({ mcpRegistry: registry });
  let providerTools;
  const result = await orchestrator.runTurn({
    toolCatalog: toolCatalog(),
    projectScoped: true,
    providerCall: async ({ mcpTools }) => { providerTools = mcpTools; return requestJson(); },
  });
  assert.deepEqual(providerTools, []);
  assert.equal(result.kind, "reply");
  assert.match(result.reply, /لا تتاح موصلات MCP داخل محادثات المشاريع/);
  assert.deepEqual(registry.calls, []);
});

test("ordinary mocked provider replies pass through unchanged", async () => {
  const orchestrator = Orchestrator.createConversationOrchestrator({ mcpRegistry: fakeRegistry() });
  const result = await orchestrator.runTurn({ providerCall: async () => "إجابة تجريبية" });
  assert.deepEqual(result, { kind: "reply", reply: "إجابة تجريبية" });
});
