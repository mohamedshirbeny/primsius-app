"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const ROOT = path.join(__dirname, "..");

async function freePort() {
  return new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      const { port } = listener.address();
      listener.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

async function waitForServer(url, child) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && child.exitCode === null) {
    try { const response = await fetch(url); if (response.ok) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("Chat streaming test server did not start.");
}

function makeProviderMock(abortFile, structuredFile) {
  return `"use strict";
const fs = require("node:fs");
const { Readable } = require("node:stream");
const originalFetch = globalThis.fetch;
const frame = (text) => "data: " + JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }) + "\\n\\n";
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  if (url.hostname !== "generativelanguage.googleapis.com") {
    if (["127.0.0.1", "localhost", "::1"].includes(url.hostname)) return originalFetch(input, options);
    throw new Error("External network access is disabled in the chat streaming test.");
  }
  const request = JSON.parse(options.body);
  const prompt = request.contents.at(-1).parts[0].text;
  if (prompt.includes("mock:structured-output")) {
    fs.writeFileSync(${JSON.stringify(structuredFile)}, JSON.stringify(request));
    const text = prompt.includes("mock:structured-output-invalid-json") ? '  {"answer": nope}  '
      : prompt.includes("mock:structured-output-schema-failure") ? JSON.stringify({ answer: 42 })
        : prompt.includes("mock:structured-output-whitespace") ? ' \\n{"answer":"mock"}\\n '
          : JSON.stringify({ answer: "mock" });
    const payload = JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] });
    if (url.pathname.endsWith(":generateContent")) return { ok: true, json: async () => JSON.parse(payload) };
    return { ok: true, body: Readable.from([Buffer.from("data: " + payload + "\\n\\n"), Buffer.from("data: [DONE]\\n\\n")] ) };
  }
  if (prompt.includes("mock:rate-limit")) return { ok: false, status: 429 };
  if (prompt.includes("mock:tool-envelope")) {
    const payload = JSON.stringify({ mcp_call: { connector_id: "sample.calendar", tool_id: "events.search", arguments: { query: "private marker" } } });
    return { ok: true, body: Readable.from([Buffer.from(frame(payload))]) };
  }
  if (prompt.includes("mock:native-tool")) {
    const payload = "data: " + JSON.stringify({ candidates: [{ content: { parts: [{ functionCall: { name: "mcp_tool_0", args: { query: "private native marker" } } }] } }] }) + "\\n\\n";
    return { ok: true, body: Readable.from([Buffer.from(payload)]) };
  }
  if (prompt.includes("mock:slow-stream")) {
    let sent = false;
    const body = new Readable({ read() { if (!sent) { sent = true; this.push(Buffer.from(frame("First part"))); } } });
    options.signal.addEventListener("abort", () => {
      fs.writeFileSync(${JSON.stringify(abortFile)}, "aborted");
      body.destroy(Object.assign(new Error("mock request aborted"), { name: "AbortError" }));
    }, { once: true });
    return { ok: true, body };
  }
  return { ok: true, body: Readable.from([Buffer.from(frame("Hello ")), Buffer.from(frame("world.")), Buffer.from("data: [DONE]\\n\\n")] ) };
};
`;
}

test("chat route streams mock SSE, hides tool envelopes, reports errors, and aborts upstream on disconnect", async (t) => {
  const port = await freePort();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-chat-stream-test-"));
  const preload = path.join(directory, "mock-provider.cjs");
  const abortFile = path.join(directory, "upstream-aborted");
  const structuredFile = path.join(directory, "structured-request.json");
  await fs.writeFile(preload, makeProviderMock(abortFile, structuredFile), { mode: 0o600 });
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      GEMINI_API_KEY: "mock-key-used-only-by-local-test",
      OPENAI_API_KEY: "",
      ANTHROPIC_API_KEY: "",
      GROQ_API_KEY: "",
      DEEPSEEK_API_KEY: "",
      GLM_API_KEY: "",
      PRIMSIUS_PROJECT_DATA_DIR: path.join(directory, "project-data"),
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require=${preload}`].filter(Boolean).join(" "),
    },
    stdio: "ignore",
  });
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
  const base = `http://127.0.0.1:${port}`;
  await waitForServer(`${base}/api/providers`, child);
  const send = (content, extra = {}, signal) => fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "gemini", model: "gemini-4-hydrogen", messages: [{ role: "user", content }], stream: true, ...extra }),
    signal,
  });

  const normal = await send("mock:normal");
  assert.equal(normal.status, 200);
  assert.match(normal.headers.get("content-type"), /text\/event-stream/);
  const normalText = await normal.text();
  assert.match(normalText, /event: delta\ndata: \{"text":"Hello "\}/);
  assert.match(normalText, /event: delta\ndata: \{"text":"world\."\}/);
  assert.match(normalText, /event: done\ndata: \{"reply":"Hello world\."\}/);

  const schema = { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false };
  const structured = await send("mock:structured-output", { structuredOutput: "json_schema", outputSchema: schema });
  assert.equal(structured.status, 200);
  const structuredText = await structured.text();
  assert.match(structuredText, /mock/);
  assert.match(structuredText, /"validation":\{"valid":true/);
  const upstreamRequest = JSON.parse(await fs.readFile(structuredFile, "utf8"));
  assert.equal(upstreamRequest.generationConfig.responseMimeType, "application/json");
  assert.deepEqual(upstreamRequest.generationConfig.responseJsonSchema, schema);

  const invalidSchemaOutput = await send("mock:structured-output-schema-failure", { structuredOutput: "json_schema", outputSchema: schema });
  const invalidSchemaText = await invalidSchemaOutput.text();
  assert.equal(invalidSchemaOutput.status, 200);
  const invalidSchemaDone = JSON.parse(invalidSchemaText.match(/event: done\ndata: (.+)\n/)[1]);
  assert.equal(invalidSchemaDone.validation.valid, false);
  assert.match(invalidSchemaDone.validation.message, /\$\["answer"\] يجب أن يكون من النوع string/);
  assert.equal(invalidSchemaDone.reply, '{"answer":42}');

  const invalidJsonOutput = await send("mock:structured-output-invalid-json", { structuredOutput: "json_schema", outputSchema: schema });
  const invalidJsonText = await invalidJsonOutput.text();
  const invalidJsonDone = JSON.parse(invalidJsonText.match(/event: done\ndata: (.+)\n/)[1]);
  assert.equal(invalidJsonDone.validation.valid, false);
  assert.match(invalidJsonDone.validation.message, /ليس JSON صالحًا/);
  assert.equal(invalidJsonDone.reply, '  {"answer": nope}  ');

  const whitespaceOutput = await send("mock:structured-output-whitespace", { structuredOutput: "json_schema", outputSchema: schema });
  const whitespaceText = await whitespaceOutput.text();
  const whitespaceDone = JSON.parse(whitespaceText.match(/event: done\ndata: (.+)\n/)[1]);
  assert.equal(whitespaceDone.reply, ' \n{"answer":"mock"}\n ');
  assert.equal(whitespaceDone.validation.valid, true);

  const nonStreamOutput = await send("mock:structured-output-schema-failure-nonstream", {
    stream: false, structuredOutput: "json_schema", outputSchema: schema,
  });
  assert.equal(nonStreamOutput.status, 200);
  const nonStreamJson = await nonStreamOutput.json();
  assert.equal(nonStreamJson.reply, '{"answer":42}');
  assert.equal(nonStreamJson.validation.valid, false);

  const unsupportedSchema = await send("mock:unsupported-schema", {
    structuredOutput: "json_schema",
    outputSchema: { type: "object", properties: { answer: { type: "string", pattern: "^x" } } },
  });
  assert.equal(unsupportedSchema.status, 400);
  assert.match((await unsupportedSchema.json()).error, /مفردة JSON Schema غير مدعومة/);

  const toolEnvelope = await send("mock:tool-envelope");
  const toolText = await toolEnvelope.text();
  assert.equal(toolEnvelope.status, 200);
  assert.doesNotMatch(toolText, /mcp_call|private marker/);
  assert.match(toolText, /غير متاح/);
  assert.match(toolText, /event: done/);

  const nativeTool = await send("mock:native-tool");
  const nativeToolText = await nativeTool.text();
  assert.equal(nativeTool.status, 200);
  assert.doesNotMatch(nativeToolText, /private native marker|mcp_tool_0|functionCall/);
  assert.match(nativeToolText, /لم أتمكن من تجهيز طلب الأداة بأمان/);
  assert.doesNotMatch(nativeToolText, /event: pending/);

  const providerError = await send("mock:rate-limit");
  const errorText = await providerError.text();
  assert.match(errorText, /event: error/);
  assert.match(errorText, /"status":429/);
  assert.match(errorText, /بلغ المزود حد الاستخدام الحالي/);

  const controller = new AbortController();
  const slow = await send("mock:slow-stream", {}, controller.signal);
  const reader = slow.body.getReader();
  const first = await reader.read();
  assert.match(new TextDecoder().decode(first.value), /event: delta/);
  controller.abort();
  try { await reader.cancel(); } catch {}
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    try { await fs.access(abortFile); break; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  await fs.access(abortFile);
});
