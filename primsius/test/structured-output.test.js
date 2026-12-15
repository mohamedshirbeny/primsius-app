"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const Config = require("../public/provider-config.js");
const Adapters = require("../provider-adapters.js");

const SCHEMA = {
  type: "object",
  properties: {
    answer: { type: "string", minLength: 2, maxLength: 40 },
    score: { type: "number", minimum: 0, maximum: 10 },
    tags: { type: "array", minItems: 1, maxItems: 3, items: { type: "string" } },
    details: {
      type: "object",
      properties: { approved: { type: "boolean" } },
      required: ["approved"],
      additionalProperties: false,
    },
  },
  required: ["answer", "score", "tags", "details"],
  additionalProperties: false,
};

const MOCK_KEY = "local-test-key-only";

test("supported JSON Schema subset validates nested objects, arrays, types, and numeric/string bounds", () => {
  assert.equal(Config.validateStructuredSchema(SCHEMA), "");
  const raw = ' \n{"answer":"تمام","score":8,"tags":["ok"],"details":{"approved":true}}\n ';
  const result = Config.validateStructuredOutputResponse("json_schema", SCHEMA, raw);
  assert.deepEqual(result, { valid: true, message: "", errors: [] });
});

test("schema output validation reports missing, wrong-type, extra, and out-of-range values", () => {
  const result = Config.validateStructuredOutputResponse("json_schema", SCHEMA,
    '{"answer":"x","score":11,"tags":[],"details":{"approved":"yes","other":1},"extra":true}');
  assert.equal(result.valid, false);
  assert.match(result.message, /فشل التحقق/);
  assert.match(result.message, /minLength/);
  assert.match(result.message, /maximum/);
  assert.match(result.message, /minItems/);
  assert.match(result.message, /approved.*النوع boolean/);
  assert.match(result.message, /خاصية إضافية غير مسموح/);
  assert.match(result.message, /\$\["extra"\]/);
});

test("invalid JSON and non-object JSON roots fail without changing the supplied provider text", () => {
  const raw = '  {"answer": nope}  ';
  const invalidJson = Config.validateStructuredOutputResponse("json_schema", SCHEMA, raw);
  assert.equal(invalidJson.valid, false);
  assert.match(invalidJson.message, /ليس JSON صالحًا/);
  assert.equal(raw, '  {"answer": nope}  ');

  const arrayRoot = Config.validateStructuredOutputResponse("json_schema", SCHEMA, "[1,2]");
  assert.deepEqual(arrayRoot, { valid: false, message: "يجب أن يكون جذر رد JSON كائنًا.", errors: ["يجب أن يكون جذر رد JSON كائنًا."] });
});

test("JSON Object mode checks exact JSON syntax and object root but does not impose a schema", () => {
  assert.equal(Config.validateStructuredOutputResponse("json_object", null, ' {"free": [1, true]}\n').valid, true);
  assert.equal(Config.validateStructuredOutputResponse("json_object", null, "not json").valid, false);
  assert.equal(Config.validateStructuredOutputResponse("json_object", null, "null").valid, false);
});

test("unsupported schema keywords are rejected at the exact nested path", () => {
  for (const schema of [
    { type: "object", patternProperties: {} },
    { type: "object", properties: { name: { type: "string", pattern: "^A" } } },
    { type: "object", properties: { answer: { type: "string", format: "email" } } },
    { type: "object", properties: { answer: { type: "string", $ref: "#/defs/x" } } },
    { type: "object", additionalProperties: { type: "string" } },
  ]) {
    const error = Config.validateStructuredSchema(schema);
    assert.match(error, /غير مدعومة|يقبل true أو false فقط/);
  }
  assert.match(Config.validateStructuredSchema({ type: "object", properties: { name: { type: "string", pattern: "x" } } }), /\$\.properties\["name"\]\["pattern"\]/);
});

test("schema shape and values are bounded and semantically checked", () => {
  assert.match(Config.validateStructuredSchema({ type: "object", properties: { count: { type: "integer", minimum: 4, maximum: 2 } } }), /لا يجوز أن يتجاوز/);
  assert.match(Config.validateStructuredSchema({ type: "object", required: ["missing"] }), /غير موجودة في properties/);
  assert.match(Config.validateStructuredSchema({ type: "object", properties: { value: { type: "string", minLength: -1 } } }), /minLength/);

  let deeplyNested = { type: "string" };
  for (let index = 0; index < Config.STRUCTURED_SCHEMA_KEYWORDS.length; index += 1) {
    deeplyNested = { type: "object", properties: { nested: deeplyNested } };
  }
  assert.match(Config.validateStructuredSchema(deeplyNested), /حد العمق/);
});

test("response validation has explicit character and visited-node limits", () => {
  const oversized = Config.validateStructuredOutputResponse("json_object", null, " ".repeat(Config.MAX_STRUCTURED_OUTPUT_CHARS + 1));
  assert.equal(oversized.valid, false);
  assert.match(oversized.message, /تجاوز رد المزود حد/);

  const schema = { type: "object", properties: { values: { type: "array", items: { type: "string" } } }, required: ["values"] };
  const raw = JSON.stringify({ values: Array(10_001).fill("x") });
  assert.ok(raw.length < Config.MAX_STRUCTURED_OUTPUT_CHARS);
  const tooManyNodes = Config.validateStructuredOutputResponse("json_schema", schema, raw);
  assert.equal(tooManyNodes.valid, false);
  assert.match(tooManyNodes.message, /تجاوز الرد حد 10000 عقدة/);
});

test("structured adapter normalization and SSE preserve exact whitespace for validation", async () => {
  const raw = ' \n{"answer":"mock"}\n  ';
  const normalized = Adapters.normalizeResponse("openai", {
    choices: [{ message: { content: raw } }],
  }, { preserveText: true });
  assert.equal(normalized.text, raw);

  const streamedText = [];
  const frame = `data: ${JSON.stringify({ choices: [{ delta: { content: raw } }] })}\n\n`;
  const result = await Adapters.callProvider("openai", {
    apiKey: MOCK_KEY,
    messages: [{ role: "user", content: "local mock" }],
    structuredOutput: "json_schema",
    outputSchema: SCHEMA,
    stream: true,
    onTextDelta: (delta) => streamedText.push(delta),
    fetchImpl: async () => ({ ok: true, body: Readable.from([Buffer.from(frame), Buffer.from("data: [DONE]\n\n")]) }),
  });
  assert.equal(result.text, raw);
  assert.equal(streamedText.join(""), raw);
});
