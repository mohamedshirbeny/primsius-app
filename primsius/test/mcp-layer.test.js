"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const McpLayer = require("../mcp-layer.js");

function fixtureConnector(overrides = {}) {
  return {
    id: "sample.calendar",
    name: "تقويم اختباري",
    description: "موصل MCP غير حي للاختبارات.",
    enabled: true,
    endpoint: "https://mcp.example.test/mcp",
    allowedHosts: ["mcp.example.test"],
    tools: [
      {
        id: "events.search",
        name: "البحث عن أحداث",
        description: "قراءة أحداث محددة.",
        access: "read",
        mcpName: "events_search",
        validateArgs(args) {
          if (typeof args.query !== "string" || args.query.length > 80 || Object.keys(args).some((key) => key !== "query")) throw new Error("invalid query");
          return { query: args.query.trim() };
        },
      },
      {
        id: "events.create",
        name: "إضافة حدث",
        description: "إنشاء حدث.",
        access: "write",
        mcpName: "events_create",
        validateArgs(args) {
          if (typeof args.title !== "string" || !args.title.trim() || args.title.length > 120 || Object.keys(args).some((key) => key !== "title")) throw new Error("invalid title");
          return { title: args.title.trim() };
        },
      },
    ],
    ...overrides,
  };
}

function createMockRequest(options = {}) {
  const calls = [];
  const requestJson = async (url, init, pinnedAddress) => {
    const payload = JSON.parse(init.body);
    calls.push({ url, init, payload, pinnedAddress });
    if (options.responseFor) return options.responseFor(payload, calls.at(-1));
    if (payload.method === "initialize") {
      return {
        status: 200,
        headers: new Headers({ "Content-Type": "application/json", "Mcp-Session-Id": "fixture-session" }),
        text: JSON.stringify({ jsonrpc: "2.0", id: payload.id, result: { protocolVersion: McpLayer.constants.PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } } }),
      };
    }
    if (payload.method === "notifications/initialized") return { status: 202, headers: new Headers(), text: "" };
    if (payload.method === "tools/list") {
      const tools = options.upstreamTools || [{ name: "events_search", inputSchema: { type: "object" } }, { name: "events_create", inputSchema: { type: "object" } }];
      return { status: 200, headers: new Headers({ "Content-Type": "application/json" }), text: JSON.stringify({ jsonrpc: "2.0", id: payload.id, result: { tools } }) };
    }
    if (payload.method === "tools/call") {
      return { status: 200, headers: new Headers({ "Content-Type": "application/json" }), text: JSON.stringify({ jsonrpc: "2.0", id: payload.id, result: { content: [{ type: "text", text: "fixture result" }] } }) };
    }
    throw new Error(`Unexpected MCP method: ${payload.method}`);
  };
  return { calls, requestJson };
}

function registryFixture(options = {}) {
  const mock = createMockRequest(options);
  const registry = McpLayer.createMcpRegistry({
    env: options.env || {},
    resolveHost: options.resolveHost || (async () => ({ address: "93.184.216.34", family: 4 })),
    requestJson: options.requestJson || mock.requestJson,
    now: options.now || (() => 1000),
  });
  registry.register(fixtureConnector(options.definition || {}));
  if (!options.disabled) registry.setEnabled("sample.calendar", true);
  return { registry, ...mock };
}

test("the production registry is empty and advertises default-deny MCP policy", () => {
  const catalog = McpLayer.createMcpRegistry({ env: {} }).publicCatalog();
  assert.deepEqual(catalog.connectors, []);
  assert.equal(catalog.protocol.name, "MCP");
  assert.equal(catalog.protocol.supportsSse, false);
  assert.equal(catalog.protocol.supportsStdio, false);
  assert.equal(catalog.policy.defaultEnabled, false);
  assert.equal(catalog.policy.destinations, "fixed-https-public-host-allowlist");
  assert.equal(catalog.policy.permissions, "separate-read-write");
  assert.equal(catalog.policy.writeApproval, "single-use-per-call");
  assert.equal(catalog.policy.shellExecution, false);
});

test("conversation catalog is limited to configured, enabled, individually authorized tools", () => {
  const { registry } = registryFixture({ env: { MCP_TOKEN: "test-secret" }, definition: { credentialEnv: "MCP_TOKEN" } });
  assert.deepEqual(registry.conversationCatalog(), []);
  registry.setPermissions("sample.calendar", { read: true });
  assert.deepEqual(registry.conversationCatalog().map(({ connectorId, toolId, access }) => ({ connectorId, toolId, access })), [
    { connectorId: "sample.calendar", toolId: "events.search", access: "read" },
  ]);
  assert.doesNotMatch(JSON.stringify(registry.conversationCatalog()), /test-secret|MCP_TOKEN/);
  registry.setPermissions("sample.calendar", { write: true });
  assert.deepEqual(registry.conversationCatalog().map((tool) => tool.toolId).sort(), ["events.create", "events.search"]);
  registry.setEnabled("sample.calendar", false);
  assert.deepEqual(registry.conversationCatalog(), []);

  const unconfigured = registryFixture({ definition: { credentialEnv: "MISSING_MCP_TOKEN" } }).registry;
  unconfigured.setPermissions("sample.calendar", { read: true });
  assert.deepEqual(unconfigured.conversationCatalog(), []);
});

test("manifest validation rejects unsafe URLs, ports, hosts, methods, names, and duplicate tools", () => {
  const registry = McpLayer.createMcpRegistry({ env: {}, resolveHost: async () => ({ address: "93.184.216.34", family: 4 }), requestJson: async () => { throw new Error("no network"); } });
  const base = fixtureConnector();
  assert.throws(() => registry.register({ ...base, endpoint: "http://mcp.example.test/mcp" }), /HTTPS/);
  assert.throws(() => registry.register({ ...base, endpoint: "https://127.0.0.1/mcp", allowedHosts: ["127.0.0.1"] }), /DNS hostname/);
  assert.throws(() => registry.register({ ...base, endpoint: "https://localhost/mcp", allowedHosts: ["localhost"] }), /DNS hostname/);
  assert.throws(() => registry.register({ ...base, endpoint: "https://mcp.example.test:8443/mcp" }), /standard HTTPS port/);
  assert.throws(() => registry.register({ ...base, endpoint: "https://mcp.example.test/a/../mcp" }), /traversal-free/);
  assert.throws(() => registry.register({ ...base, allowedHosts: ["other.example.test"] }), /exact lowercase/);
  assert.throws(() => registry.register({ ...base, tools: [{ ...base.tools[0], access: "admin" }] }), /access level/);
  assert.throws(() => registry.register({ ...base, tools: [base.tools[0], { ...base.tools[1], mcpName: base.tools[0].mcpName }] }), /access level/);
});

test("permissions are independent and closed by default; disabled connectors never resolve or call out", async () => {
  let resolves = 0;
  let requests = 0;
  const registry = McpLayer.createMcpRegistry({
    env: {},
    resolveHost: async () => { resolves += 1; return { address: "93.184.216.34", family: 4 }; },
    requestJson: async () => { requests += 1; throw new Error("must not run"); },
  });
  registry.register(fixtureConnector({ enabled: true }));
  const defaultEntry = registry.publicCatalog().connectors[0];
  assert.equal(defaultEntry.enabled, false);
  assert.equal(defaultEntry.status, "disabled");
  assert.equal(registry.publicCatalog().connectors[0].permissions.read, false);
  assert.equal(registry.publicCatalog().connectors[0].permissions.write, false);
  await assert.rejects(registry.invoke("sample.calendar", "events.search", { query: "x" }), { code: "permission_denied" });
  registry.setPermissions("sample.calendar", { read: true, write: false });
  await assert.rejects(registry.invoke("sample.calendar", "events.search", { query: "x" }), { code: "connector_disabled" });
  registry.setEnabled("sample.calendar", true);
  assert.equal(registry.publicCatalog().connectors[0].status, "ready");
  registry.setEnabled("sample.calendar", false);
  assert.equal(resolves, 0);
  assert.equal(requests, 0);
  assert.throws(() => registry.setPermissions("sample.calendar", { read: "yes" }), { code: "invalid_permissions" });
});

test("read calls use only the pinned HTTPS endpoint and the statically allowlisted MCP tool", async () => {
  const { registry, calls } = registryFixture();
  registry.setPermissions("sample.calendar", { read: true });
  await assert.rejects(registry.invoke("sample.calendar", "events.search", { query: "x", url: "https://attacker.invalid" }), { code: "invalid_arguments" });
  assert.equal(calls.length, 0);

  const review = registry.createInvocationReview("sample.calendar", "events.search", { query: " urgent " });
  assert.deepEqual(review.args, { query: "urgent" });
  const result = await registry.invoke("sample.calendar", "events.search", review.args, { reviewToken: review.reviewToken });
  assert.equal(result.connector, "sample.calendar");
  assert.deepEqual(result.data.content, [{ type: "text", text: "fixture result" }]);
  assert.deepEqual(calls.map((call) => call.payload.method), ["initialize", "notifications/initialized", "tools/list", "tools/call"]);
  assert.equal(calls[0].url, "https://mcp.example.test/mcp");
  assert.deepEqual(calls.at(-1).payload.params, { name: "events_search", arguments: { query: "urgent" } });
  assert.equal(calls.at(-1).init.headers.get("Mcp-Session-Id"), "fixture-session");
  assert.equal(calls.at(-1).pinnedAddress.address, "93.184.216.34");
  assert.equal(calls.at(-1).init.headers.has("authorization"), false);
});

test("write calls require exact fresh one-use approval bound to connector, tool, and normalized arguments", async () => {
  const { registry, calls } = registryFixture();
  registry.setPermissions("sample.calendar", { read: false, write: true });
  await assert.rejects(registry.invoke("sample.calendar", "events.create", { title: "Event" }), { code: "approval_required" });
  assert.equal(calls.length, 0);

  const review = registry.createInvocationReview("sample.calendar", "events.create", { title: " Event " });
  assert.deepEqual(review.args, { title: "Event" });
  const approval = registry.createWriteApproval(review.reviewToken);
  assert.equal(approval.expiresInMs, McpLayer.constants.APPROVAL_TTL_MS);
  await assert.rejects(registry.invoke("sample.calendar", "events.create", { title: "Other" }, { approvalToken: approval.approvalToken }), { code: "approval_required" });
  assert.equal(calls.length, 0);

  const result = await registry.invoke("sample.calendar", "events.create", { title: "Event" }, { approvalToken: approval.approvalToken });
  assert.equal(result.tool, "events.create");
  assert.deepEqual(calls.at(-1).payload.params, { name: "events_create", arguments: { title: "Event" } });
  await assert.rejects(registry.invoke("sample.calendar", "events.create", { title: "Event" }, { approvalToken: approval.approvalToken }), { code: "approval_required" });
});

test("write approval expires and is invalidated by permission revocation", async () => {
  let clock = 1000;
  const { registry, calls } = registryFixture({ now: () => clock });
  registry.setPermissions("sample.calendar", { write: true });
  const expiredReview = registry.createInvocationReview("sample.calendar", "events.create", { title: "Event" });
  const expired = registry.createWriteApproval(expiredReview.reviewToken);
  clock += McpLayer.constants.APPROVAL_TTL_MS;
  await assert.rejects(registry.invoke("sample.calendar", "events.create", { title: "Event" }, { approvalToken: expired.approvalToken }), { code: "approval_required" });
  const revokedReview = registry.createInvocationReview("sample.calendar", "events.create", { title: "Event" });
  const revoked = registry.createWriteApproval(revokedReview.reviewToken);
  registry.setPermissions("sample.calendar", { write: false });
  await assert.rejects(registry.invoke("sample.calendar", "events.create", { title: "Event" }, { approvalToken: revoked.approvalToken }), { code: "permission_denied" });
  assert.equal(calls.length, 0);
});

test("approval storage evicts expired and oldest pending tokens at a fixed bound", async () => {
  const { registry, calls } = registryFixture();
  registry.setPermissions("sample.calendar", { write: true });
  const tokens = [];
  for (let index = 0; index <= McpLayer.constants.MAX_PENDING_APPROVALS; index += 1) {
    const review = registry.createInvocationReview("sample.calendar", "events.create", { title: `Event ${index}` });
    tokens.push(registry.createWriteApproval(review.reviewToken).approvalToken);
  }
  await assert.rejects(registry.invoke("sample.calendar", "events.create", { title: "Event 0" }, { approvalToken: tokens[0] }), { code: "approval_required" });
  assert.equal(calls.length, 0);
  await registry.invoke("sample.calendar", "events.create", { title: `Event ${McpLayer.constants.MAX_PENDING_APPROVALS}` }, { approvalToken: tokens.at(-1) });
  assert.equal(calls.length, 4);
});

test("DNS results containing any private address are rejected before the network request", async () => {
  let requests = 0;
  const { registry } = registryFixture({ resolveHost: async () => ({ address: "10.1.2.3", family: 4 }), requestJson: async () => { requests += 1; } });
  registry.setPermissions("sample.calendar", { read: true });
  const review = registry.createInvocationReview("sample.calendar", "events.search", { query: "x" });
  await assert.rejects(registry.invoke("sample.calendar", "events.search", review.args, { reviewToken: review.reviewToken }), { code: "unsafe_destination" });
  assert.equal(requests, 0);
});

test("public-address checks reject private, loopback, link-local, documentation, and non-global IPv6 ranges", () => {
  for (const address of ["127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.2.4", "198.51.100.7", "::1", "fc00::1", "fe80::1", "2001:db8::1", "2001:0::1", "2001:2::1", "2001:10::1", "2002:1010::1", "3fff::1", "::ffff:8.8.8.8"]) {
    assert.equal(McpLayer.isPublicAddress(address), false, `${address} should be rejected`);
  }
  for (const address of ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"]) {
    assert.equal(McpLayer.isPublicAddress(address), true, `${address} should be accepted`);
  }
});

test("only JSON-RPC JSON responses are accepted; redirects, missing tools, and MCP tool errors fail closed", async () => {
  const redirect = registryFixture({ responseFor: async () => ({ status: 302, headers: new Headers({ Location: "https://attacker.invalid" }), text: "" }) });
  redirect.registry.setPermissions("sample.calendar", { read: true });
  const redirectReview = redirect.registry.createInvocationReview("sample.calendar", "events.search", { query: "x" });
  await assert.rejects(redirect.registry.invoke("sample.calendar", "events.search", redirectReview.args, { reviewToken: redirectReview.reviewToken }), { code: "redirect_rejected" });

  const hiddenTool = registryFixture({ upstreamTools: [{ name: "other_tool", inputSchema: { type: "object" } }] });
  hiddenTool.registry.setPermissions("sample.calendar", { read: true });
  const hiddenReview = hiddenTool.registry.createInvocationReview("sample.calendar", "events.search", { query: "x" });
  await assert.rejects(hiddenTool.registry.invoke("sample.calendar", "events.search", hiddenReview.args, { reviewToken: hiddenReview.reviewToken }), { code: "upstream_tool_unavailable" });

  const toolError = registryFixture({ responseFor: async (payload) => {
    if (payload.method === "initialize") return { status: 200, headers: new Headers({ "Content-Type": "application/json" }), text: JSON.stringify({ jsonrpc: "2.0", id: payload.id, result: { protocolVersion: McpLayer.constants.PROTOCOL_VERSION, capabilities: {} } }) };
    if (payload.method === "notifications/initialized") return { status: 202, headers: new Headers(), text: "" };
    if (payload.method === "tools/list") return { status: 200, headers: new Headers({ "Content-Type": "application/json" }), text: JSON.stringify({ jsonrpc: "2.0", id: payload.id, result: { tools: [{ name: "events_search" }] } }) };
    return { status: 200, headers: new Headers({ "Content-Type": "application/json" }), text: JSON.stringify({ jsonrpc: "2.0", id: payload.id, result: { isError: true, content: [] } }) };
  } });
  toolError.registry.setPermissions("sample.calendar", { read: true });
  const toolErrorReview = toolError.registry.createInvocationReview("sample.calendar", "events.search", { query: "x" });
  await assert.rejects(toolError.registry.invoke("sample.calendar", "events.search", toolErrorReview.args, { reviewToken: toolErrorReview.reviewToken }), { code: "mcp_tool_error" });

  const badJson = registryFixture({ responseFor: async () => ({ status: 200, headers: new Headers({ "Content-Type": "text/event-stream" }), text: "event: message\\ndata: {}\\n\\n" }) });
  badJson.registry.setPermissions("sample.calendar", { read: true });
  const badJsonReview = badJson.registry.createInvocationReview("sample.calendar", "events.search", { query: "x" });
  await assert.rejects(badJson.registry.invoke("sample.calendar", "events.search", badJsonReview.args, { reviewToken: badJsonReview.reviewToken }), { code: "upstream_content_type" });
});

test("credentials are reported as configured only and never returned in connector metadata", () => {
  const registry = McpLayer.createMcpRegistry({ env: { TEST_MCP_TOKEN: "never-return-this" } });
  registry.register(fixtureConnector({ credentialEnv: "TEST_MCP_TOKEN" }));
  const catalog = registry.publicCatalog();
  assert.equal(catalog.connectors[0].configured, true);
  assert.equal(JSON.stringify(catalog).includes("never-return-this"), false);
  assert.equal(JSON.stringify(catalog).includes("TEST_MCP_TOKEN"), false);
});

test("server-side review normalizes exact arguments without DNS, HTTP, or approval side effects", () => {
  let resolutions = 0;
  let requests = 0;
  const { registry } = registryFixture({
    resolveHost: async () => { resolutions += 1; throw new Error("review must not resolve DNS"); },
    requestJson: async () => { requests += 1; throw new Error("review must not send HTTP"); },
  });
  registry.setPermissions("sample.calendar", { read: true, write: true });

  const review = registry.createInvocationReview("sample.calendar", "events.create", { title: "  Exact  " });
  assert.deepEqual(review.args, { title: "Exact" });
  assert.equal(review.access, "write");
  assert.ok(review.reviewToken);
  assert.equal(Object.hasOwn(review, "approvalToken"), false);
  assert.equal(resolutions, 0);
  assert.equal(requests, 0);

  assert.throws(() => registry.createWriteApproval("not-a-review-token"), { code: "review_required" });
  assert.equal(resolutions, 0);
  assert.equal(requests, 0);
});

test("read invocations require and consume one exact, fresh server review", async () => {
  let clock = 1000;
  const { registry, calls } = registryFixture({ now: () => clock });
  registry.setPermissions("sample.calendar", { read: true });
  await assert.rejects(registry.invoke("sample.calendar", "events.search", { query: "x" }), { code: "review_required" });
  const review = registry.createInvocationReview("sample.calendar", "events.search", { query: "x" });
  await assert.rejects(registry.invoke("sample.calendar", "events.search", { query: "changed" }, { reviewToken: review.reviewToken }), { code: "review_required" });
  assert.equal(calls.length, 0);

  await registry.invoke("sample.calendar", "events.search", review.args, { reviewToken: review.reviewToken });
  await assert.rejects(registry.invoke("sample.calendar", "events.search", review.args, { reviewToken: review.reviewToken }), { code: "review_required" });
  assert.equal(calls.filter((call) => call.payload.method === "tools/call").length, 1);

  const expired = registry.createInvocationReview("sample.calendar", "events.search", { query: "later" });
  clock += McpLayer.constants.APPROVAL_TTL_MS;
  await assert.rejects(registry.invoke("sample.calendar", "events.search", expired.args, { reviewToken: expired.reviewToken }), { code: "review_required" });
  assert.equal(calls.filter((call) => call.payload.method === "tools/call").length, 1);
});

test("connector setting changes invalidate outstanding review artifacts and approvals", () => {
  const { registry } = registryFixture();
  registry.setPermissions("sample.calendar", { read: true, write: true });
  const readReview = registry.createInvocationReview("sample.calendar", "events.search", { query: "x" });
  const writeReview = registry.createInvocationReview("sample.calendar", "events.create", { title: "x" });
  const approval = registry.createWriteApproval(writeReview.reviewToken);
  registry.setEnabled("sample.calendar", false);
  assert.throws(() => registry.createWriteApproval(writeReview.reviewToken), { code: "review_required" });
  assert.throws(() => registry.createWriteApproval(readReview.reviewToken), { code: "review_required" });
  assert.equal(approval.connector, "sample.calendar");
});
