"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const ProviderConfig = require("../public/provider-config.js");
const ProviderAdapters = require("../provider-adapters.js");
const ModelCatalogs = require("../model-catalogs.js");

function mockEnv() {
  return Object.fromEntries(ProviderConfig.PROVIDER_IDS.map((id) => [ProviderConfig.PROVIDERS[id].keyName, ""]));
}
function response(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}
function catalogPayload(id) {
  const model = ProviderConfig.PROVIDERS[id].defaultModel;
  const unknown = `${model}-unverified-test`;
  if (id === "gemini") return { models: [
    { name: `models/${model}`, displayName: "Gemini documented default", supportedGenerationMethods: ["generateContent"], temperature: 0.7, maxTemperature: 1.5 },
    { name: `models/${unknown}`, displayName: "Unknown Gemini", supportedGenerationMethods: ["generateContent"] },
  ] };
  if (id === "openai") return { object: "list", data: [
    { id: model, object: "model", owned_by: "openai" },
    { id: unknown, object: "model", owned_by: "openai" },
  ] };
  if (id === "anthropic") return { data: [
    { id: model, type: "model", display_name: "Claude documented default", lifecycle: "active", capabilities: { image_input: { supported: false }, structured_outputs: { supported: true } } },
    { id: unknown, type: "model", display_name: "Unknown Claude", lifecycle: "active", capabilities: { image_input: { supported: true } } },
  ], has_more: false, first_id: model, last_id: unknown };
  if (id === "groq") return { object: "list", data: [
    { id: model, object: "model", active: true, context_window: 10000 },
    { id: unknown, object: "model", active: true, context_window: 10000 },
  ] };
  if (id === "deepseek") return { object: "list", data: [
    { id: model, object: "model", input_modalities: ["text", "image"], output_modalities: ["text"], context_window: 64000 },
    { id: unknown, object: "model", input_modalities: ["text"], output_modalities: ["text"] },
  ] };
  throw new Error(`No mocked catalog for ${id}`);
}

test("provider status exposes static fallback metadata without network calls or credentials", () => {
  ModelCatalogs.clearCache();
  const env = mockEnv();
  const status = ModelCatalogs.providerStatus(env);
  for (const id of ProviderConfig.PROVIDER_IDS) {
    assert.equal(status[id].configured, false);
    assert.deepEqual(status[id].models, [ProviderConfig.PROVIDERS[id].defaultModel]);
    assert.equal(status[id].catalog.mode, id === "glm" ? "static" : "dynamic");
    assert.equal(status[id].catalog.source, "static");
    assert.ok(status[id].modelCapabilities[status[id].defaultModel]);
  }
  assert.equal(JSON.stringify(status).includes("mock-secret"), false);
});

test("dynamic catalogs are fetched only with a server key and merge capability data conservatively", async () => {
  ModelCatalogs.clearCache();
  for (const id of ["gemini", "openai", "anthropic", "groq", "deepseek"]) {
    const env = mockEnv();
    const keyName = ProviderConfig.PROVIDERS[id].keyName;
    const secret = `mock-${id}-catalog-secret`;
    env[keyName] = secret;
    const calls = [];
    const result = await ModelCatalogs.refreshProviderCatalog(id, {
      env,
      now: 1_000_000,
      fetchImpl: async (url, options) => {
        calls.push({ url: new URL(url), options });
        return response(catalogPayload(id));
      },
    });
    assert.equal(calls.length, 1, id);
    assert.equal(calls[0].options.method, "GET", id);
    if (id === "gemini") assert.equal(calls[0].options.headers["x-goog-api-key"], secret);
    else if (id === "anthropic") {
      assert.equal(calls[0].options.headers["x-api-key"], secret);
      assert.equal(calls[0].options.headers["anthropic-version"], "2023-06-01");
    } else assert.equal(calls[0].options.headers.Authorization, `Bearer ${secret}`, id);
    assert.deepEqual(result.models, [ProviderConfig.PROVIDERS[id].defaultModel], id);
    assert.equal(result.catalog.source, "api", id);
    assert.equal(result.catalog.unverifiedCount, 1, id);
    assert.equal(result.discoveredModels[0].id, `${ProviderConfig.PROVIDERS[id].defaultModel}-unverified-test`, id);
    assert.equal(JSON.stringify(result).includes(secret), false, id);
    assert.equal(JSON.stringify(result).includes(keyName), false, id);
    if (id === "anthropic") {
      assert.equal(result.modelCapabilities[result.models[0]].imageInput, false);
      assert.equal(result.modelCapabilities[result.models[0]].structuredOutput, "json_schema");
    }
    if (id === "deepseek") assert.equal(result.modelCapabilities[result.models[0]].imageInput, true);
    if (id === "gemini") assert.equal(result.modelCapabilities[result.models[0]].temperatureMax, 1.5);
  }
});

test("Anthropic catalog explicitly disabling structured outputs removes its supported modes", async () => {
  ModelCatalogs.clearCache();
  const env = mockEnv();
  env.ANTHROPIC_API_KEY = "mock-anthropic-key";
  const model = ProviderConfig.PROVIDERS.anthropic.defaultModel;
  const result = await ModelCatalogs.refreshProviderCatalog("anthropic", {
    env,
    fetchImpl: async () => response({ data: [{ id: model, lifecycle: "active", capabilities: { structured_outputs: { supported: false } } }] }),
  });
  assert.equal(result.modelCapabilities[model].structuredOutput, false);
  assert.deepEqual(result.modelCapabilities[model].structuredOutputModes, []);
  assert.deepEqual(ProviderConfig.structuredOutputModesFor(result.modelCapabilities[model]), []);
});

test("Gemini and Anthropic mocked catalogs follow documented pagination tokens", async () => {
  ModelCatalogs.clearCache();
  for (const id of ["gemini", "anthropic"]) {
    const env = mockEnv();
    env[ProviderConfig.PROVIDERS[id].keyName] = `mock-${id}-key`;
    const calls = [];
    await ModelCatalogs.refreshProviderCatalog(id, {
      env,
      fetchImpl: async (url) => {
        const parsed = new URL(url);
        calls.push(parsed);
        if (id === "gemini" && calls.length === 1) return response({
          models: [{ name: `models/${ProviderConfig.PROVIDERS[id].defaultModel}`, supportedGenerationMethods: ["generateContent"] }],
          nextPageToken: "page-2",
        });
        if (id === "gemini") return response({ models: [{ name: "models/gemini-future-unverified", supportedGenerationMethods: ["generateContent"] }] });
        if (calls.length === 1) return response({
          data: [{ id: ProviderConfig.PROVIDERS[id].defaultModel, lifecycle: "active" }], has_more: true, last_id: "cursor-2",
        });
        return response({ data: [{ id: "claude-future-unverified", lifecycle: "active" }], has_more: false, last_id: "claude-future-unverified" });
      },
    });
    assert.equal(calls.length, 2, id);
    if (id === "gemini") assert.equal(calls[1].searchParams.get("pageToken"), "page-2");
    if (id === "anthropic") assert.equal(calls[1].searchParams.get("after_id"), "cursor-2");
  }
});

test("missing keys, provider failures, cache expiry, and static-only GLM stay fail-closed", async () => {
  ModelCatalogs.clearCache();
  let calls = 0;
  await assert.rejects(ModelCatalogs.refreshProviderCatalog("gemini", { env: mockEnv(), fetchImpl: async () => { calls += 1; } }), { status: 503 });
  assert.equal(calls, 0);
  const env = mockEnv();
  env.GEMINI_API_KEY = "mock-gemini-key";
  await assert.rejects(ModelCatalogs.refreshProviderCatalog("gemini", { env, fetchImpl: async () => response({}, 401) }), { status: 502 });
  assert.equal(ModelCatalogs.getProviderCatalog("gemini", { env }).catalog.source, "static");
  assert.match(ModelCatalogs.getProviderCatalog("gemini", { env }).catalog.lastError, /تعذر تحديث/);
  const staticGlm = await ModelCatalogs.refreshProviderCatalog("glm", { env: mockEnv(), fetchImpl: async () => { calls += 1; } });
  assert.equal(staticGlm.catalog.mode, "static");
  assert.equal(calls, 0);
  const cached = await ModelCatalogs.refreshProviderCatalog("openai", {
    env: { ...mockEnv(), OPENAI_API_KEY: "mock-openai-key" },
    now: 5_000,
    fetchImpl: async () => response({ data: [{ id: ProviderConfig.PROVIDERS.openai.defaultModel }] }),
  });
  assert.equal(cached.catalog.source, "api");
  assert.equal(ModelCatalogs.getProviderCatalog("openai", { now: 5_000 + ModelCatalogs.constants.CACHE_TTL_MS - 1 }).catalog.source, "api");
  assert.equal(ModelCatalogs.getProviderCatalog("openai", { now: 5_000 + ModelCatalogs.constants.CACHE_TTL_MS }).catalog.source, "static");
});

test("chat adapter rejects undiscovered models and enforces selected-model image capabilities", () => {
  const model = ProviderConfig.PROVIDERS.deepseek.defaultModel;
  const capabilities = { ...ProviderConfig.PROVIDERS.deepseek.capabilities, imageInput: false };
  assert.throws(() => ProviderAdapters.buildRequest("deepseek", {
    model: "invented-model", availableModels: [model], messages: [{ role: "user", content: "Hi" }],
  }), { status: 400 });
  assert.throws(() => ProviderAdapters.buildRequest("deepseek", {
    model, availableModels: [model], modelCapabilities: { [model]: capabilities }, image: { mimeType: "image/png", data: "AQID" },
    messages: [{ role: "user", content: "Hi" }],
  }), { status: 400 });
});
