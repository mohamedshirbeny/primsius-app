"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const ConnectorLayer = require("../connector-layer.js");

function fixtureConnector(overrides = {}) {
  return {
    id: "sample.calendar",
    name: "تقويم تجريبي",
    description: "موصل للاختبارات فقط.",
    enabled: true,
    baseUrl: "https://api.example.test",
    allowedHosts: ["api.example.test"],
    credentialEnv: "SAMPLE_CALENDAR_TOKEN",
    operations: [
      {
        id: "events.search",
        name: "البحث عن أحداث",
        description: "قراءة أحداث محددة.",
        access: "read",
        method: "GET",
        path: "/v1/events",
        validateArgs(args) {
          if (typeof args.query !== "string" || args.query.length > 80) throw new Error("bad query");
          return { query: args.query };
        },
        encodeArgs(args) { return { query: { q: args.query } }; },
      },
      {
        id: "events.create",
        name: "إضافة حدث",
        description: "إنشاء حدث تجريبي.",
        access: "write",
        method: "POST",
        path: "/v1/events",
        validateArgs(args) {
          if (typeof args.title !== "string" || !args.title.trim()) throw new Error("bad title");
          return { title: args.title.trim() };
        },
        encodeArgs(args) { return { body: { title: args.title } }; },
      },
    ],
    ...overrides,
  };
}

test("the production registry starts empty and exposes only safe connector policy metadata", () => {
  const catalog = ConnectorLayer.registry.publicCatalog();
  assert.deepEqual(catalog.connectors, []);
  assert.equal(catalog.policy.defaultEnabled, false);
  assert.equal(catalog.policy.credentials, "server-only");
  assert.equal(catalog.policy.destinations, "fixed-https-host-allowlist");
  assert.equal(catalog.policy.permissions, "separate-read-write");
  assert.equal(catalog.policy.writeApproval, "per-call");
  assert.equal(catalog.policy.userSuppliedUrls, false);
});

test("definitions reject HTTP, private hosts, host mismatches, unsafe paths, and incorrect access methods", () => {
  const registry = ConnectorLayer.createConnectorRegistry({ env: {}, fetchImpl: async () => { throw new Error("must not fetch"); } });
  const safe = fixtureConnector();
  assert.throws(() => registry.register({ ...safe, baseUrl: "http://api.example.test" }), /HTTPS/);
  assert.throws(() => registry.register({ ...safe, baseUrl: "https://127.0.0.1" , allowedHosts: ["127.0.0.1"] }), /private network/);
  assert.throws(() => registry.register({ ...safe, baseUrl: "https://[::1]", allowedHosts: ["[::1]"] }), /IP literal/);
  assert.throws(() => registry.register({ ...safe, baseUrl: "https://172.16.0.1", allowedHosts: ["172.16.0.1"] }), /IP literal/);
  assert.throws(() => registry.register({ ...safe, allowedHosts: ["other.example.test"] }), /exact allowlist/);
  assert.throws(() => registry.register(fixtureConnector({ operations: [
    { ...safe.operations[0], path: "/v1/../secrets" },
  ] })), /fixed-path/);
  assert.throws(() => registry.register(fixtureConnector({ operations: [
    { ...safe.operations[0], access: "write", method: "GET" },
  ] })), /fixed-path/);
});

test("read operations require a separate read grant, never accept a user URL, and keep credentials server-side", async () => {
  let requests = 0;
  let observedUrl;
  let observedHeaders;
  const registry = ConnectorLayer.createConnectorRegistry({
    env: { SAMPLE_CALENDAR_TOKEN: "fixture-secret-value" },
    fetchImpl: async (url, init) => {
      requests += 1;
      observedUrl = url;
      observedHeaders = init.headers;
      return new Response(JSON.stringify({ events: [{ title: "اختبار" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  registry.register(fixtureConnector());
  const catalog = registry.publicCatalog();
  assert.equal(catalog.connectors[0].status, "ready");
  assert.equal(JSON.stringify(catalog).includes("fixture-secret-value"), false);
  assert.equal(JSON.stringify(catalog).includes("SAMPLE_CALENDAR_TOKEN"), false);

  await assert.rejects(registry.invoke("sample.calendar", "events.search", { query: "team", url: "https://attacker.invalid" }, {
    permissions: { "sample.calendar": { read: false } },
  }), { code: "permission_denied" });
  assert.equal(requests, 0);

  await assert.rejects(registry.invoke("sample.calendar", "events.search", { query: "team", url: "https://attacker.invalid" }, {
    scope: "project",
    permissions: { "sample.calendar": { read: true } },
  }), { code: "scope_denied" });
  assert.equal(requests, 0);

  const result = await registry.invoke("sample.calendar", "events.search", { query: "team", url: "https://attacker.invalid" }, {
    permissions: { "sample.calendar": { read: true, write: false } },
  });
  assert.equal(requests, 1);
  assert.equal(observedUrl, "https://api.example.test/v1/events?q=team");
  assert.equal(new Headers(observedHeaders).get("authorization"), "Bearer fixture-secret-value");
  assert.deepEqual(result.data.events, [{ title: "اختبار" }]);
  assert.equal(JSON.stringify(result).includes("fixture-secret-value"), false);
});

test("write operations need an independent write grant and a fresh per-call approval", async () => {
  let requests = 0;
  const registry = ConnectorLayer.createConnectorRegistry({
    env: { SAMPLE_CALENDAR_TOKEN: "fixture-secret-value" },
    fetchImpl: async (_url, init) => {
      requests += 1;
      assert.equal(init.method, "POST");
      assert.deepEqual(JSON.parse(init.body), { title: "Demo" });
      return new Response(JSON.stringify({ id: "event-1" }), { headers: { "Content-Type": "application/json" } });
    },
  });
  registry.register(fixtureConnector());
  const permissions = { "sample.calendar": { read: false, write: true } };

  await assert.rejects(registry.invoke("sample.calendar", "events.create", { title: " Demo " }, { permissions }), { code: "approval_required" });
  assert.equal(requests, 0);
  await assert.rejects(registry.invoke("sample.calendar", "events.create", { title: "Demo" }, {
    permissions: { "sample.calendar": { read: true, write: false } }, approved: true,
  }), { code: "permission_denied" });
  assert.equal(requests, 0);

  const result = await registry.invoke("sample.calendar", "events.create", { title: " Demo " }, { permissions, approved: true });
  assert.equal(requests, 1);
  assert.deepEqual(result.data, { id: "event-1" });
});

test("disabled or unconfigured connectors do not call a service", async () => {
  let requests = 0;
  const disabled = ConnectorLayer.createConnectorRegistry({
    env: { SAMPLE_CALENDAR_TOKEN: "fixture-secret-value" },
    fetchImpl: async () => { requests += 1; throw new Error("must not fetch"); },
  });
  disabled.register(fixtureConnector({ enabled: false }));
  await assert.rejects(disabled.invoke("sample.calendar", "events.search", { query: "x" }, {
    permissions: { "sample.calendar": { read: true } },
  }), { code: "connector_disabled" });

  const unconfigured = ConnectorLayer.createConnectorRegistry({ env: {}, fetchImpl: async () => { requests += 1; } });
  unconfigured.register(fixtureConnector());
  await assert.rejects(unconfigured.invoke("sample.calendar", "events.search", { query: "x" }, {
    permissions: { "sample.calendar": { read: true } },
  }), { code: "connector_not_configured" });
  assert.equal(requests, 0);
});

test("remote responses are JSON-only and size-bounded", async () => {
  const nonJson = ConnectorLayer.createConnectorRegistry({
    env: { SAMPLE_CALENDAR_TOKEN: "fixture-secret-value" },
    fetchImpl: async () => new Response("<html>unexpected</html>", { headers: { "Content-Type": "text/html" } }),
  });
  nonJson.register(fixtureConnector());
  await assert.rejects(nonJson.invoke("sample.calendar", "events.search", { query: "x" }, {
    permissions: { "sample.calendar": { read: true } },
  }), { code: "upstream_content_type" });

  const oversized = ConnectorLayer.createConnectorRegistry({
    env: { SAMPLE_CALENDAR_TOKEN: "fixture-secret-value" },
    fetchImpl: async () => new Response(JSON.stringify({ data: "x".repeat(ConnectorLayer.constants.MAX_RESPONSE_BYTES + 1) }), {
      headers: { "Content-Type": "application/json" },
    }),
  });
  oversized.register(fixtureConnector());
  await assert.rejects(oversized.invoke("sample.calendar", "events.search", { query: "x" }, {
    permissions: { "sample.calendar": { read: true } },
  }), { code: "upstream_too_large" });
});
