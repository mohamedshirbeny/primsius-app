"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");

const ROOT = path.join(__dirname, "..");

const TOOL_JSON = {
  id: "text.word_count",
  description: "عدّ الكلمات في نص.",
  input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  source: `"use strict";
module.exports = {
  id: "text.word_count",
  description: "عدّ الكلمات في نص.",
  input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  async run(args) {
    const text = typeof args.text === "string" ? args.text : "";
    return { count: text.split(/\\s+/).filter(Boolean).length };
  },
};
`,
  test: `"use strict";
module.exports = { cases: [{ name: "counts words", args: { text: "a b c" }, expect: { count: 3 } }] };
`,
};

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

function makeProviderMock(payload) {
  return `"use strict";
const { Readable } = require("node:stream");
const originalFetch = globalThis.fetch;
const payload = ${JSON.stringify(JSON.stringify(payload))};
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  if (url.hostname !== "generativelanguage.googleapis.com") {
    if (["127.0.0.1", "localhost", "::1"].includes(url.hostname)) return originalFetch(input, options);
    throw new Error("External network access is disabled in the forge test.");
  }
  const body = JSON.stringify({ candidates: [{ content: { parts: [{ text: payload }] }, finishReason: "STOP" }] });
  return { ok: true, json: async () => JSON.parse(body), body: Readable.from([Buffer.from("data: " + body + "\\n\\n")]) };
};
`;
}

async function startServer(t) {
  const port = await freePort();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-forge-server-"));
  const preload = path.join(directory, "mock-provider.cjs");
  await fs.writeFile(preload, makeProviderMock(TOOL_JSON), { mode: 0o600 });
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
      PRIMSIUS_API_KEY_STORE: path.join(directory, "api-keys.json"),
      PRIMSIUS_USAGE_LEDGER: path.join(directory, "api-usage.jsonl"),
      PRIMSIUS_FORGE_DIR: path.join(directory, "forge"),
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require=${preload}`].filter(Boolean).join(" "),
    },
    stdio: "ignore",
  });
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && child.exitCode === null) {
    try { const response = await fetch(`${base}/api/providers`); if (response.ok) break; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return { base };
}

async function waitForTask(base, taskId) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const task = (await (await fetch(`${base}/api/background-tasks/${taskId}`)).json()).task;
    if (["completed", "failed", "cancelled"].includes(task.status)) return task;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("forge task did not finish");
}

test("the forge runs end to end over HTTP and stays disabled until approved", async (t) => {
  const { base } = await startServer(t);
  const origin = { Origin: base };

  const propose = await fetch(`${base}/api/forge/propose`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...origin },
    body: JSON.stringify({ description: "أداة تعدّ الكلمات في نص عربي" }),
  });
  assert.equal(propose.status, 202);
  const task = await waitForTask(base, (await propose.json()).task.id);
  assert.equal(task.status, "completed", task.error);
  assert.equal(task.result.forge.status, "registered");

  const listed = await (await fetch(`${base}/api/forge`, { headers: origin })).json();
  assert.equal(listed.tools.length, 1);
  assert.equal(listed.pending, 1);
  assert.equal(listed.tools[0].status, "pending_approval");

  const card = await (await fetch(`${base}/api/forge/text.word_count`, { headers: origin })).json();
  assert.match(card.tool.source, /word_count/);
  assert.match(card.tool.test, /counts words/);
  assert.equal(card.tool.creationPrompt, "أداة تعدّ الكلمات في نص عربي");

  const early = await fetch(`${base}/api/forge/text.word_count/invoke`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...origin },
    body: JSON.stringify({ args: { text: "a b" } }),
  });
  assert.equal(early.status, 403, "an unapproved tool is not callable");

  const approve = await fetch(`${base}/api/forge/text.word_count/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...origin },
    body: "{}",
  });
  assert.equal(approve.status, 200);
  assert.equal((await approve.json()).tool.status, "approved");

  const invocation = await fetch(`${base}/api/forge/text.word_count/invoke`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...origin },
    body: JSON.stringify({ args: { text: "one two three" } }),
  });
  assert.equal(invocation.status, 200);
  assert.deepEqual((await invocation.json()).result, { count: 3 });

  const removed = await fetch(`${base}/api/forge/text.word_count/remove`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...origin },
    body: "{}",
  });
  assert.equal(removed.status, 200);
  assert.equal((await (await fetch(`${base}/api/forge`, { headers: origin })).json()).tools.length, 0);
});

test("forge routes refuse a foreign Origin", async (t) => {
  const { base } = await startServer(t);
  const foreign = { Origin: "https://attacker.example" };
  const propose = await fetch(`${base}/api/forge/propose`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...foreign },
    body: JSON.stringify({ description: "أداة تعدّ الكلمات في نص عربي" }),
  });
  assert.equal(propose.status, 403);
  const listed = await fetch(`${base}/api/forge`, { headers: foreign });
  assert.equal(listed.status, 403);
  const approve = await fetch(`${base}/api/forge/text.word_count/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...foreign },
    body: "{}",
  });
  assert.equal(approve.status, 403);
  const keys = await fetch(`${base}/api/api-keys`, { headers: foreign });
  assert.equal(keys.status, 403);
});
