"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const net = require("node:net");
const path = require("node:path");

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
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Local test server did not become ready.");
}

test("app-builder endpoint reports missing keys and validates requests without provider calls", async (t) => {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", GEMINI_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GROQ_API_KEY: "", DEEPSEEK_API_KEY: "", GLM_API_KEY: "" },
    stdio: "ignore",
  });
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });

  const base = `http://127.0.0.1:${port}`;
  const statusResponse = await waitForServer(`${base}/api/providers`, child);
  const statusData = await statusResponse.json();
  assert.equal(statusData.providers.gemini.configured, false);
  assert.equal(statusData.providers.deepseek.configured, false);
  assert.equal(statusData.providers.gemini.imageInput, true);
  assert.equal(statusData.providers.deepseek.imageInput, true);

  const connectorResponse = await fetch(`${base}/api/connectors`);
  assert.equal(connectorResponse.status, 200);
  const connectorData = await connectorResponse.json();
  assert.deepEqual(connectorData.connectors, []);
  assert.equal(connectorData.policy.credentials, "server-only");
  assert.equal(connectorData.policy.userSuppliedUrls, false);
  assert.equal(JSON.stringify(connectorData).includes("API_KEY"), false);
  const noActionRoute = await fetch(`${base}/api/connectors/invoke`, { method: "POST" });
  assert.equal(noActionRoute.status, 403);

  const pageResponse = await fetch(`${base}/`);
  assert.equal(pageResponse.status, 200);
  assert.match(await pageResponse.text(), /tool-layer\.js/);
  const toolsResponse = await fetch(`${base}/tool-layer.js`);
  assert.equal(toolsResponse.status, 200);
  assert.match(toolsResponse.headers.get("content-type"), /javascript/);
  assert.match(await toolsResponse.text(), /PrimsiusToolLayer/);

  const missingKeyResponse = await fetch(`${base}/api/app-builder`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "gemini", prompt: "أنشئ صفحة بسيطة" }),
  });
  assert.equal(missingKeyResponse.status, 503);
  assert.match((await missingKeyResponse.json()).error, /لم يُضف مفتاح Gemini/);

  const invalidResponse = await fetch(`${base}/api/app-builder`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "unknown", prompt: "وصف" }),
  });
  assert.equal(invalidResponse.status, 400);

  const imageOnly = await fetch(`${base}/api/app-builder`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "gemini", prompt: "", image: { mimeType: "image/jpeg", data: "AQID" } }),
  });
  assert.equal(imageOnly.status, 503);
  assert.match((await imageOnly.json()).error, /لم يُضف مفتاح Gemini/);

  const unsupportedImageProvider = await fetch(`${base}/api/app-builder`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "groq", prompt: "وصف", image: { mimeType: "image/jpeg", data: "AQID" } }),
  });
  assert.equal(unsupportedImageProvider.status, 400);

  const invalidImage = await fetch(`${base}/api/app-builder`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "gemini", prompt: "وصف", image: { mimeType: "image/svg+xml", data: "AQID" } }),
  });
  assert.equal(invalidImage.status, 400);

  const oversizedImage = await fetch(`${base}/api/app-builder`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "gemini", prompt: "وصف", image: { mimeType: "image/jpeg", data: Buffer.alloc(3 * 1024 * 1024 + 1).toString("base64") } }),
  });
  assert.equal(oversizedImage.status, 413);
});

test("chat endpoint validates bounded per-project context before attempting provider calls", async (t) => {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", GEMINI_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GROQ_API_KEY: "", DEEPSEEK_API_KEY: "", GLM_API_KEY: "" },
    stdio: "ignore",
  });
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
  const base = `http://127.0.0.1:${port}`;
  await waitForServer(`${base}/api/providers`, child);
  const send = (projectContext, memory = "global memory") => fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "gemini", messages: [{ role: "user", content: "سؤال" }], memory, projectContext }),
  });

  const unsafeFile = await send({ id: "p1", name: "مشروع", files: [{ id: "f1", name: "code.html", content: "<script>" }] });
  assert.equal(unsafeFile.status, 400);
  const oversizedMemory = await send({ id: "p1", name: "مشروع", memory: "x".repeat(5001) });
  assert.equal(oversizedMemory.status, 400);
  const valid = await send({ id: "p1", name: "مشروع", memory: "ذاكرة المشروع", notes: [], files: [] });
  assert.equal(valid.status, 503);
  assert.match((await valid.json()).error, /لم يُضف مفتاح Gemini/);

  const unknownTool = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "gemini", messages: [{ role: "user", content: "سؤال" }], toolIds: ["arbitrary.delete_everything"] }),
  });
  assert.equal(unknownTool.status, 400);
  const validTool = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "gemini", messages: [{ role: "user", content: "سؤال" }], toolIds: ["tasks.list"] }),
  });
  assert.equal(validTool.status, 503);

  const sendChat = (extra = {}) => fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "gemini", messages: [{ role: "user", content: "سؤال" }], ...extra }),
  });
  const unknownModel = await sendChat({ model: "invented-model" });
  assert.equal(unknownModel.status, 400);
  assert.match((await unknownModel.json()).error, /لم يُستبدل بموديل آخر/);
  const unknownMode = await sendChat({ structuredOutput: "xml" });
  assert.equal(unknownMode.status, 400);
  const unsupportedGeminiMode = await sendChat({ structuredOutput: "json_object" });
  assert.equal(unsupportedGeminiMode.status, 400);
  assert.match((await unsupportedGeminiMode.json()).error, /لا يدعم تنسيق JSON Object/);
  const schemaMissing = await sendChat({ structuredOutput: "json_schema" });
  assert.equal(schemaMissing.status, 400);
  const schemaInvalid = await sendChat({ structuredOutput: "json_schema", outputSchema: { type: "string" } });
  assert.equal(schemaInvalid.status, 400);
  const objectWithSchema = await sendChat({ structuredOutput: "json_object", outputSchema: { type: "object" } });
  assert.equal(objectWithSchema.status, 400);

  const groqStreamRestriction = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "groq", model: "llama-3.3-70b-versatile", messages: [{ role: "user", content: "سؤال" }], stream: true, structuredOutput: "json_object" }),
  });
  assert.equal(groqStreamRestriction.status, 400);
  assert.match((await groqStreamRestriction.json()).error, /دون بث فقط/);
  const groqToolsRestriction = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "groq", model: "llama-3.3-70b-versatile", messages: [{ role: "user", content: "سؤال" }], toolIds: ["tasks.list"], structuredOutput: "json_object" }),
  });
  assert.equal(groqToolsRestriction.status, 400);
  assert.match((await groqToolsRestriction.json()).error, /استدعاء الأدوات/);
  const validOpenAiStructured = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "openai", model: "gpt-5.4-mini", messages: [{ role: "user", content: "سؤال" }], structuredOutput: "json_object" }),
  });
  assert.equal(validOpenAiStructured.status, 503, "a supported format reaches the missing-key check");

  const boundedCalls = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "gemini", messages: [{ role: "user", content: "سؤال" }], toolCalls: 3 }),
  });
  assert.equal(boundedCalls.status, 503, "the maximum in-range count reaches the missing-key check");
  const tooManyCalls = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "gemini", messages: [{ role: "user", content: "سؤال" }], toolCalls: 4 }),
  });
  assert.equal(tooManyCalls.status, 400);
  assert.match((await tooManyCalls.json()).error, /عدد استدعاءات الأدوات/);
});

test("background task API queues jobs and exposes safe lifecycle state", async (t) => {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", GEMINI_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GROQ_API_KEY: "", DEEPSEEK_API_KEY: "", GLM_API_KEY: "" },
    stdio: "ignore",
  });
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });

  const base = `http://127.0.0.1:${port}`;
  await waitForServer(`${base}/api/providers`, child);
  const invalid = await fetch(`${base}/api/background-tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "unsupported", prompt: "وصف" }),
  });
  assert.equal(invalid.status, 400);

  const submitted = await fetch(`${base}/api/background-tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "gemini", prompt: "أنشئ صفحة بسيطة" }),
  });
  assert.equal(submitted.status, 202);
  const { task: initial } = await submitted.json();
  assert.equal(initial.type, "app-generation");
  assert.equal(initial.title, "إنشاء تطبيق: أنشئ صفحة بسيطة");
  assert.ok(["queued", "running", "failed"].includes(initial.status));

  let task;
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const response = await fetch(`${base}/api/background-tasks/${initial.id}`);
    assert.equal(response.status, 200);
    task = (await response.json()).task;
    if (["failed", "completed", "cancelled"].includes(task.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(task.status, "failed");
  assert.match(task.error, /لم يُضف مفتاح Gemini/);
  assert.equal(JSON.stringify(task).includes("GEMINI_API_KEY"), false);
  const list = await fetch(`${base}/api/background-tasks`);
  assert.deepEqual((await list.json()).tasks.map((item) => item.id), [initial.id]);

  const imageTaskResponse = await fetch(`${base}/api/background-tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ provider: "gemini", prompt: "", image: { mimeType: "image/jpeg", data: "AQID" } }),
  });
  assert.equal(imageTaskResponse.status, 202);
  const { task: imageTask } = await imageTaskResponse.json();
  assert.equal(imageTask.title, "إنشاء تطبيق: من صورة مرجعية");
  assert.doesNotMatch(JSON.stringify(imageTask), /AQID/);
  let finishedImageTask;
  const imageTaskDeadline = Date.now() + 3000;
  while (Date.now() < imageTaskDeadline) {
    const response = await fetch(`${base}/api/background-tasks/${imageTask.id}`);
    finishedImageTask = (await response.json()).task;
    if (["failed", "completed", "cancelled"].includes(finishedImageTask.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(finishedImageTask.status, "failed");
  assert.doesNotMatch(JSON.stringify(finishedImageTask), /AQID/);
  const missing = await fetch(`${base}/api/background-tasks/unknown-id`);
  assert.equal(missing.status, 404);
});
