"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const ChatStream = require("../public/chat-stream.js");

function sseResponse(frames, chunks = null) {
  const bytes = Buffer.from(frames, "utf8");
  const parts = chunks || [bytes];
  return new Response(Readable.toWeb(Readable.from(parts)), {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

test("chat stream consumer decodes split SSE frames and UTF-8 deltas before finalizing", async () => {
  const source = [
    'event: delta\ndata: {"text":"مرحبا "}\n\n',
    'event: delta\ndata: {"text":"🌍"}\n\n',
    'event: done\ndata: {"reply":"مرحبا 🌍"}\n\n',
  ].join("");
  const bytes = Buffer.from(source, "utf8");
  const deltas = [];
  const result = await ChatStream.consume(sseResponse(source, [bytes.subarray(0, 25), bytes.subarray(25, 54), bytes.subarray(54, 77), bytes.subarray(77)]), {
    onDelta: (text) => deltas.push(text),
  });
  assert.deepEqual(deltas, ["مرحبا ", "🌍"]);
  assert.deepEqual(result, { reply: "مرحبا 🌍", pendingMcpCall: null });
});

test("pending tool review is returned as structured data and is not treated as reply text", async () => {
  const review = { reviewToken: "mock-review-token", connector: "sample.calendar", tool: "events.search", args: { query: "today" } };
  const response = sseResponse([
    `event: pending\ndata: ${JSON.stringify({ pendingMcpCall: review })}\n\n`,
    `event: done\ndata: ${JSON.stringify({ pendingMcpCall: review })}\n\n`,
  ].join(""));
  const deltas = [];
  const result = await ChatStream.consume(response, { onDelta: (text) => deltas.push(text) });
  assert.deepEqual(deltas, []);
  assert.deepEqual(result, { reply: "", pendingMcpCall: review });
});

test("stream consumer returns structured validation status separately from the exact provider text", async () => {
  const raw = ' {"answer":42} ';
  const validation = { valid: false, message: "فشل التحقق من JSON Schema: $.answer يجب أن يكون نصًا.", errors: ["$.answer"] };
  const response = sseResponse([
    `event: delta\ndata: ${JSON.stringify({ text: raw })}\n\n`,
    `event: done\ndata: ${JSON.stringify({ reply: raw, validation })}\n\n`,
  ].join(""));
  const deltas = [];
  const result = await ChatStream.consume(response, { onDelta: (text) => deltas.push(text) });
  assert.deepEqual(deltas, [raw]);
  assert.deepEqual(result, { reply: raw, pendingMcpCall: null, validation });
});

test("stream error payloads and incomplete streams fail with clear errors", async () => {
  await assert.rejects(
    ChatStream.consume(sseResponse('event: error\ndata: {"error":"Provider unavailable"}\n\n')),
    /Provider unavailable/,
  );
  await assert.rejects(
    ChatStream.consume(sseResponse('event: delta\ndata: {"text":"partial"}\n\n')),
    /انقطع تدفق الرد/,
  );
});

test("chat stream consumer accepts a legacy JSON response", async () => {
  const response = new Response(JSON.stringify({ reply: "Complete reply" }), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
  assert.deepEqual(await ChatStream.consume(response), { reply: "Complete reply", pendingMcpCall: null });
});
