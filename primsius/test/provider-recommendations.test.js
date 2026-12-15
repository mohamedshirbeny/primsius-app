"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const ProviderConfig = require("../public/provider-config.js");
const Recommendations = require("../public/provider-recommendations.js");

function statusForAll() {
  return Object.fromEntries(ProviderConfig.PROVIDER_IDS.map((id) => {
    const provider = ProviderConfig.PROVIDERS[id];
    return [id, {
      configured: false,
      defaultModel: provider.defaultModel,
      models: [...provider.models],
      modelCapabilities: Object.fromEntries(Object.entries(provider.modelCapabilities).map(([model, capabilities]) => [model, { ...capabilities }])),
    }];
  }));
}

test("image recommendations include only reviewed image-capable models", () => {
  const status = statusForAll();
  const result = Recommendations.getRecommendations("image_input", status, { provider: "groq", models: { groq: "llama-3.3-70b-versatile" } }, ProviderConfig);
  assert.ok(result.options.length > 0);
  assert.ok(result.options.every((item) => item.providerId !== "groq"));
  assert.ok(result.options.every((item) => item.reason.includes("إدخال الصور")));
  assert.equal(result.options.some((item) => item.providerId === "gemini"), true);
});

test("native tool-call recommendations reflect the reviewed model registry", () => {
  const result = Recommendations.getRecommendations("native_tool_calls", statusForAll(), {}, ProviderConfig);
  assert.deepEqual(result.options.map((item) => item.providerId).sort(), [...ProviderConfig.PROVIDER_IDS].sort());
  assert.ok(result.options.every((item) => item.reason.includes("مراجعتك وموافقتك")));
});

test("structured-output recommendations distinguish JSON Schema and JSON Object and exclude incompatible streaming", () => {
  const result = Recommendations.getRecommendations("structured_output", statusForAll(), {}, ProviderConfig);
  assert.ok(result.options.some((item) => item.capabilityMode === "JSON Schema"));
  assert.ok(result.options.some((item) => item.capabilityMode === "JSON Object"));
  assert.ok(result.options.every((item) => item.providerId !== "groq"));
  assert.equal(result.excluded.some((item) => item.providerId === "groq" && item.reason.includes("المتدفقة")), true);
  assert.ok(result.options.find((item) => item.capabilityMode === "JSON Object").reason.includes("لا يدعي تحققًا"));
});

test("unverified discovered IDs are never recommended, and recommendation calculation does not mutate state", () => {
  const status = statusForAll();
  status.openai.configured = true;
  status.openai.models.push("future-unverified-model");
  status.openai.discoveredModels = [{ id: "future-unverified-model" }];
  status.openai.modelCapabilities["future-unverified-model"] = { text: true, imageInput: true, streaming: true, nativeToolCalls: true, structuredOutput: "json_schema" };
  const before = JSON.stringify(status);
  const result = Recommendations.getRecommendations("image_input", status, { provider: "gemini", models: { gemini: "gemini-4-hydrogen" } }, ProviderConfig);
  assert.equal(result.options.some((item) => item.model === "future-unverified-model"), false);
  assert.equal(JSON.stringify(status), before);
});

test("models without the streaming capability required by the chat path are not recommended", () => {
  const status = statusForAll();
  status.openai.modelCapabilities["gpt-5.4-mini"].streaming = false;
  const result = Recommendations.getRecommendations("image_input", status, {}, ProviderConfig);
  assert.equal(result.options.some((item) => item.providerId === "openai"), false);
});

test("unknown task types fail closed with no candidate options", () => {
  const result = Recommendations.getRecommendations("automatic-provider-switch", statusForAll(), {}, ProviderConfig);
  assert.deepEqual(result, { task: null, options: [], excluded: [] });
});
