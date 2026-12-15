"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const Config = require("../public/provider-config.js");
const Adapters = require("../provider-adapters.js");
const Orchestrator = require("../conversation-orchestrator.js");

const MOCK_KEY = "unit-test-key-never-sent";
const USER_MESSAGE = [{ role: "user", content: "Hello" }];
const TOOL = [{ name: "get_weather", description: "Return local weather", parameters: {
  type: "object", properties: { city: { type: "string" } }, required: ["city"], additionalProperties: false,
} }];
const TEST_SCHEMA = { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false };

function mockEnv() {
  return Object.fromEntries(Config.PROVIDER_IDS.map((id) => [Config.PROVIDERS[id].keyName, ""]));
}

function providerBody(id, body) {
  return Adapters.buildRequest(id, { apiKey: MOCK_KEY, messages: USER_MESSAGE, ...body }).body;
}

test("provider catalog exposes six public API adapters and no credential values", () => {
  assert.deepEqual(Adapters.PROVIDER_IDS, ["gemini", "openai", "anthropic", "groq", "deepseek", "glm"]);
  const status = Adapters.providerStatus({ ...mockEnv(), GROQ_API_KEY: MOCK_KEY });
  assert.equal(status.groq.configured, true);
  assert.equal(status.gemini.configured, false);
  assert.equal(JSON.stringify(status).includes(MOCK_KEY), false);
  assert.equal(status.deepseek.defaultModel, "deepseek-flash");
  assert.equal(status.groq.imageInput, false);
  assert.equal(status.glm.imageInput, true);
});

test("provider configuration persists only allowed model selections and falls back safely", () => {
  assert.equal(Config.PROVIDERS.gemini.defaultModel, "gemini-4-hydrogen");
  assert.equal(Config.PROVIDERS.openai.defaultModel, "gpt-5.4-mini");
  assert.equal(Config.PROVIDERS.anthropic.defaultModel, "claude-sonnet-5-5");
  assert.equal(Config.PROVIDERS.deepseek.defaultModel, "deepseek-flash");
  assert.equal(Config.PROVIDERS.glm.defaultModel, "glm-5.4");
  assert.equal(Config.normalizeProviderId("unknown"), "gemini");
  assert.deepEqual(Config.normalizeModels({ gemini: "invalid", groq: "llama-3.3-70b-versatile" }).gemini, "gemini-4-hydrogen");
  assert.equal(Config.normalizeModels({ groq: "llama-3.3-70b-versatile" }).groq, "llama-3.3-70b-versatile");
});

test("structured-output settings preserve unknown choices and schema text for explicit review", () => {
  const mode = `future-mode-${"x".repeat(80)}`;
  const schemaText = "{".repeat(Config.MAX_STRUCTURED_SCHEMA_CHARS + 10);
  assert.deepEqual(Config.normalizeStructuredOutput({ mode, schemaText }), { mode, schemaText });
});

test("all providers build their official request shape and keep API keys in headers only", () => {
  const env = mockEnv();
  for (const id of Adapters.PROVIDER_IDS) {
    const request = Adapters.buildRequest(id, { apiKey: MOCK_KEY, messages: USER_MESSAGE, env });
    if (id === "gemini") assert.match(request.url, new RegExp(`models/${Config.PROVIDERS[id].defaultModel}:generateContent$`));
    else assert.equal(request.body.model, Config.PROVIDERS[id].defaultModel, id);
    assert.equal(JSON.stringify(request.body).includes(MOCK_KEY), false, id);
    assert.match(request.url, /^https:\/\//, id);
    if (id === "gemini") {
      assert.match(request.url, /models\/gemini-4-hydrogen:generateContent$/);
      assert.equal(request.headers["x-goog-api-key"], MOCK_KEY);
      assert.deepEqual(request.body.contents[0], { role: "user", parts: [{ text: "Hello" }] });
    } else if (id === "anthropic") {
      assert.equal(request.url, "https://api.anthropic.com/v1/messages");
      assert.equal(request.headers["x-api-key"], MOCK_KEY);
      assert.equal(request.headers["anthropic-version"], "2023-06-01");
      assert.deepEqual(request.body.messages, [{ role: "user", content: "Hello" }]);
    } else {
      assert.equal(request.headers.Authorization, `Bearer ${MOCK_KEY}`);
      assert.equal(request.body.messages.at(-1).content, "Hello");
    }
  }

  const openai = Adapters.buildRequest("openai", { apiKey: MOCK_KEY, messages: USER_MESSAGE });
  assert.equal(openai.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(openai.body.max_completion_tokens, 1500);
  assert.equal(Object.hasOwn(openai.body, "max_tokens"), false);
});

test("request adapters convert image input only for documented image-capable defaults", () => {
  const image = { mimeType: "image/png", data: "AQID" };
  const gemini = Adapters.buildRequest("gemini", { apiKey: MOCK_KEY, messages: USER_MESSAGE, image, system: "System" });
  assert.deepEqual(gemini.body.contents[0].parts[1], { inlineData: { mimeType: "image/png", data: "AQID" } });
  assert.deepEqual(gemini.body.systemInstruction, { parts: [{ text: "System" }] });

  const anthropic = Adapters.buildRequest("anthropic", { apiKey: MOCK_KEY, messages: USER_MESSAGE, image });
  assert.deepEqual(anthropic.body.messages[0].content[1], { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } });

  for (const id of ["openai", "deepseek", "glm"]) {
    const request = Adapters.buildRequest(id, { apiKey: MOCK_KEY, messages: USER_MESSAGE, image });
    assert.deepEqual(request.body.messages.at(-1).content[1], { type: "image_url", image_url: { url: "data:image/png;base64,AQID" } }, id);
  }
  assert.throws(() => Adapters.buildRequest("groq", { apiKey: MOCK_KEY, messages: USER_MESSAGE, image }), { status: 400 });
});

test("tool definitions and normalized tool calls map across all provider protocols", () => {
  for (const id of Adapters.PROVIDER_IDS) {
    const body = providerBody(id, { tools: TOOL });
    if (id === "gemini") assert.deepEqual(body.tools[0].functionDeclarations[0], TOOL[0]);
    else if (id === "anthropic") assert.deepEqual(body.tools[0], { name: TOOL[0].name, description: TOOL[0].description, input_schema: TOOL[0].parameters });
    else assert.deepEqual(body.tools[0], { type: "function", function: TOOL[0] });
  }

  const gemini = Adapters.normalizeResponse("gemini", { candidates: [{
    content: { parts: [{ text: "Sunny" }, { functionCall: { name: "get_weather", args: { city: "Cairo" } } }] }, finishReason: "STOP",
  }] });
  assert.equal(gemini.text, "Sunny");
  assert.deepEqual(gemini.toolCalls, [{ id: "", name: "get_weather", arguments: { city: "Cairo" } }]);

  const anthropic = Adapters.normalizeResponse("anthropic", { content: [
    { type: "text", text: "Sunny" }, { type: "tool_use", id: "toolu_1", name: "get_weather", input: { city: "Cairo" } },
  ], stop_reason: "tool_use" });
  assert.equal(anthropic.text, "Sunny");
  assert.deepEqual(anthropic.toolCalls, [{ id: "toolu_1", name: "get_weather", arguments: { city: "Cairo" } }]);

  const completion = { choices: [{ message: { content: "Sunny", tool_calls: [{
    id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"Cairo"}' },
  }] }, finish_reason: "tool_calls" }] };
  for (const id of ["openai", "groq", "deepseek", "glm"]) {
    const result = Adapters.normalizeResponse(id, completion);
    assert.equal(result.text, "Sunny", id);
    assert.deepEqual(result.toolCalls, [{ id: "call_1", name: "get_weather", arguments: { city: "Cairo" } }], id);
  }
});

test("catalog-derived native MCP functions serialize through every supported provider adapter", () => {
  const definitions = Orchestrator.providerToolDefinitions([{
    connectorId: "sample.calendar", connectorName: "Test Calendar", toolId: "events.search",
    toolName: "Search events", description: "Search permitted calendar events.", access: "read",
  }]);
  assert.equal(definitions[0].name, "mcp_tool_0");
  for (const id of Adapters.PROVIDER_IDS) {
    const body = providerBody(id, { tools: definitions });
    if (id === "gemini") assert.equal(body.tools[0].functionDeclarations[0].name, "mcp_tool_0");
    else if (id === "anthropic") assert.equal(body.tools[0].name, "mcp_tool_0");
    else assert.equal(body.tools[0].function.name, "mcp_tool_0", id);
  }
});

test("malformed provider-native arguments are not silently normalized into an empty object", () => {
  const malformed = Adapters.normalizeResponse("openai", { choices: [{ message: { tool_calls: [
    { id: "call_bad", function: { name: "get_weather", arguments: "{invalid" } },
  ] } }] });
  assert.equal(malformed.toolCalls.length, 1);
  assert.equal(malformed.toolCalls[0].arguments, null);
});

test("JSON output uses each provider's supported format and rejects Groq incompatible combinations", () => {
  const gemini = providerBody("gemini", { outputMode: "json", outputSchema: TEST_SCHEMA });
  assert.equal(gemini.generationConfig.responseMimeType, "application/json");
  assert.deepEqual(gemini.generationConfig.responseJsonSchema, TEST_SCHEMA);

  const openai = providerBody("openai", { outputMode: "json", outputSchema: TEST_SCHEMA });
  assert.deepEqual(openai.response_format, { type: "json_schema", json_schema: { name: "primsius_response", strict: true, schema: TEST_SCHEMA } });
  const anthropic = providerBody("anthropic", { outputMode: "json", outputSchema: TEST_SCHEMA });
  assert.deepEqual(anthropic.output_config, { format: { type: "json_schema", schema: TEST_SCHEMA } });
  for (const id of ["groq", "deepseek", "glm"]) {
    assert.deepEqual(providerBody(id, { outputMode: "json", outputSchema: TEST_SCHEMA }).response_format, { type: "json_object" }, id);
  }
  assert.throws(() => Adapters.buildRequest("groq", { apiKey: MOCK_KEY, messages: USER_MESSAGE, outputMode: "json", stream: true }), { status: 400 });
  assert.throws(() => Adapters.buildRequest("groq", { apiKey: MOCK_KEY, messages: USER_MESSAGE, outputMode: "json", tools: TOOL }), { status: 400 });
});

test("explicit structured-output modes use only their documented provider request shapes", () => {
  const schemaModes = [
    ["gemini", (body) => {
      assert.equal(body.generationConfig.responseMimeType, "application/json");
      assert.deepEqual(body.generationConfig.responseJsonSchema, TEST_SCHEMA);
    }],
    ["openai", (body) => assert.deepEqual(body.response_format, {
      type: "json_schema", json_schema: { name: "primsius_response", strict: true, schema: TEST_SCHEMA },
    })],
    ["anthropic", (body) => assert.deepEqual(body.output_config, { format: { type: "json_schema", schema: TEST_SCHEMA } })],
  ];
  for (const [id, inspect] of schemaModes) inspect(providerBody(id, { structuredOutput: "json_schema", outputSchema: TEST_SCHEMA, stream: true }));

  for (const id of ["openai", "groq", "deepseek", "glm"]) {
    const body = providerBody(id, { structuredOutput: "json_object", stream: id !== "groq" });
    assert.deepEqual(body.response_format, { type: "json_object" }, id);
    assert.equal(Object.hasOwn(body, "output_config"), false, id);
  }
});

test("structured-output adapter rejects unknown modes, unsupported combinations, and invalid schemas", () => {
  const request = (id, options = {}) => Adapters.buildRequest(id, { apiKey: MOCK_KEY, messages: USER_MESSAGE, ...options });
  assert.throws(() => request("gemini", { structuredOutput: "xml" }), { status: 400, message: /تنسيق المخرجات المنظمة غير صالح/ });
  assert.throws(() => request("gemini", { structuredOutput: "json_object" }), { status: 400, message: /لا يدعم تنسيق JSON Object/ });
  assert.throws(() => request("deepseek", { structuredOutput: "json_schema", outputSchema: TEST_SCHEMA }), { status: 400, message: /لا يدعم تنسيق JSON Schema/ });
  assert.throws(() => request("openai", { structuredOutput: "json_schema" }), { status: 400, message: /جذر مخطط JSON Schema/ });
  assert.throws(() => request("openai", { structuredOutput: "json_schema", outputSchema: [] }), { status: 400, message: /جذر مخطط JSON Schema/ });
  assert.throws(() => request("openai", { structuredOutput: "json_schema", outputSchema: { type: "object", description: "x".repeat(Config.MAX_STRUCTURED_SCHEMA_CHARS) } }), { status: 400, message: /لا يتجاوز/ });
  assert.throws(() => request("openai", { structuredOutput: "json_object", outputSchema: TEST_SCHEMA }), { status: 400, message: /لا يُرسل مخطط/ });
  assert.throws(() => request("openai", { structuredOutput: "off", outputSchema: TEST_SCHEMA }), { status: 400, message: /لا يُرسل مخطط/ });
  assert.throws(() => request("groq", { structuredOutput: "json_object", stream: true }), { status: 400, message: /دون بث فقط/ });
  assert.throws(() => request("groq", { structuredOutput: "json_object", tools: TOOL }), { status: 400, message: /استدعاء الأدوات/ });
});

test("SSE parsers recognize text and tool deltas for Gemini, Anthropic, and Chat Completions", () => {
  assert.deepEqual(Adapters.parseSseFrame("gemini", 'data: {"candidates":[{"content":{"parts":[{"text":"Hi"},{"functionCall":{"name":"get_weather","args":{"city":"Cairo"}}}]}}]}'), {
    text: "Hi", toolDeltas: [{ id: "", name: "get_weather", arguments: { city: "Cairo" } }],
  });
  assert.deepEqual(Adapters.parseSseFrame("anthropic", 'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}'), { text: "Hi", toolDeltas: [] });
  assert.deepEqual(Adapters.parseSseFrame("anthropic", 'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"city\\":\\"Cairo\\"}"}}'), {
    text: "", toolDeltas: [{ id: "", index: 1, name: "", arguments: '{"city":"Cairo"}' }],
  });
  assert.deepEqual(Adapters.parseSseFrame("openai", 'data: {"choices":[{"delta":{"content":"Hi","tool_calls":[{"index":0,"id":"call_1","function":{"name":"get_weather","arguments":"{\\"city\\":"}}]}}]}'), {
    text: "Hi", toolDeltas: [{ id: "call_1", index: 0, name: "get_weather", arguments: '{"city":' }],
  });
});

test("mock SSE responses are consumed into unified text and complete tool calls", async () => {
  const streams = {
    gemini: [
      'data: {"candidates":[{"content":{"parts":[{"text":"Hello"},{"functionCall":{"name":"get_weather","args":{"city":"Cairo"}}}]}}]}',
      "data: [DONE]",
    ].join("\n\n"),
    anthropic: [
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"get_weather","input":{}}}',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"city\\":\\"Cairo\\"}"}}',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hello"}}',
      'event: message_stop\ndata: {"type":"message_stop"}',
    ].join("\n\n"),
    openai: [
      'data: {"choices":[{"delta":{"content":"Hello"}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"get_weather","arguments":"{\\"city\\":"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"Cairo\\"}"}}]}}]}',
      "data: [DONE]",
    ].join("\n\n"),
  };

  for (const id of ["gemini", "anthropic", "openai"]) {
    const result = await Adapters.callProvider(id, {
      apiKey: MOCK_KEY,
      messages: USER_MESSAGE,
      stream: true,
      tools: TOOL,
      fetchImpl: async () => ({ ok: true, body: Readable.from([Buffer.from(streams[id], "utf8")]) }),
    });
    assert.equal(result.text, "Hello", id);
    assert.deepEqual(result.toolCalls, [{ id: id === "anthropic" ? "toolu_1" : id === "openai" ? "call_1" : "", name: "get_weather", arguments: { city: "Cairo" } }], id);
  }
});

test("mock SSE text deltas are surfaced incrementally even when frames arrive in split chunks", async () => {
  const frames = [
    'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":" 🌍"}}]}\n\n',
    "data: [DONE]\n\n",
  ].join("");
  const bytes = Buffer.from(frames, "utf8");
  const deltas = [];
  const result = await Adapters.callProvider("openai", {
    apiKey: MOCK_KEY,
    messages: USER_MESSAGE,
    stream: true,
    onTextDelta: (text) => deltas.push(text),
    fetchImpl: async () => ({ ok: true, body: Readable.from([bytes.subarray(0, 17), bytes.subarray(17, 59), bytes.subarray(59)]) }),
  });
  assert.deepEqual(deltas, ["Hello", " 🌍"]);
  assert.equal(result.text, "Hello 🌍");
});

test("aborting a mock SSE response interrupts adapter consumption", async () => {
  const controller = new AbortController();
  let fetchSignal;
  let abortObserved = false;
  let sent = false;
  const body = new Readable({
    read() {
      if (sent) return;
      sent = true;
      this.push(Buffer.from('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'));
    },
  });
  const pending = Adapters.callProvider("openai", {
    apiKey: MOCK_KEY,
    messages: USER_MESSAGE,
    stream: true,
    signal: controller.signal,
    fetchImpl: async (_url, options) => {
      fetchSignal = options.signal;
      options.signal.addEventListener("abort", () => {
        abortObserved = true;
        body.destroy(Object.assign(new Error("mock stream aborted"), { name: "AbortError" }));
      }, { once: true });
      return { ok: true, body };
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(fetchSignal.aborted, true);
  assert.equal(abortObserved, true);
});

test("provider errors are sanitized and mock fetch handles rate limits without live network calls", async () => {
  for (const [status, expectedStatus] of [[429, 429], [500, 502]]) {
    await assert.rejects(Adapters.callProvider("openai", {
      apiKey: MOCK_KEY,
      messages: USER_MESSAGE,
      fetchImpl: async (url, options) => {
        assert.equal(url, "https://api.openai.com/v1/chat/completions");
        assert.equal(options.headers.Authorization, `Bearer ${MOCK_KEY}`);
        return { ok: false, status };
      },
    }), (error) => {
      assert.equal(error.status, expectedStatus);
      assert.equal(error.message.includes(MOCK_KEY), false);
      return true;
    });
  }
  await assert.rejects(Adapters.callProvider("deepseek", {
    apiKey: MOCK_KEY,
    messages: USER_MESSAGE,
    fetchImpl: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: "" } }] }) }),
  }), { status: 502 });
});

test("provider JSON response bodies can be byte-capped before full parse", async () => {
  const largeBody = JSON.stringify({ choices: [{ message: { content: "x".repeat(2_000) } }] });
  await assert.rejects(Adapters.callProvider("openai", {
    apiKey: MOCK_KEY,
    messages: USER_MESSAGE,
    maxResponseBytes: 512,
    fetchImpl: async () => new Response(largeBody, { headers: { "Content-Type": "application/json" } }),
  }), (error) => error.status === 502 && /حد الحجم/.test(error.message));

  const result = await Adapters.callProvider("openai", {
    apiKey: MOCK_KEY,
    messages: USER_MESSAGE,
    maxResponseBytes: 2_048,
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: "bounded" } }] }), { headers: { "Content-Type": "application/json" } }),
  });
  assert.equal(result.text, "bounded");
});
