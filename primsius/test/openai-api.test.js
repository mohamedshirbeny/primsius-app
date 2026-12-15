"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { createApiKeyStore } = require("../api-keys.js");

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

function makeProviderMock() {
  return `"use strict";
const { Readable } = require("node:stream");
const originalFetch = globalThis.fetch;
const text = "Mock answer.";
const usage = { promptTokenCount: 7, candidatesTokenCount: 3, totalTokenCount: 10 };
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  if (url.hostname !== "generativelanguage.googleapis.com") {
    if (["127.0.0.1", "localhost", "::1"].includes(url.hostname)) return originalFetch(input, options);
    throw new Error("External network access is disabled in the OpenAI-compatible API test.");
  }
  if (url.pathname.endsWith(":generateContent")) {
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }], usageMetadata: usage }) };
  }
  const first = "data: " + JSON.stringify({ candidates: [{ content: { parts: [{ text: "Mock " }] } }] }) + "\\n\\n";
  const second = "data: " + JSON.stringify({ candidates: [{ content: { parts: [{ text: "answer." }] } }], usageMetadata: usage }) + "\\n\\n";
  return { ok: true, body: Readable.from([Buffer.from(first), Buffer.from(second), Buffer.from("data: [DONE]\\n\\n")]) };
};
`;
}

async function startServer(t, extraEnv = {}) {
  const port = await freePort();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-v1-test-"));
  const preload = path.join(directory, "mock-provider.cjs");
  await fs.writeFile(preload, makeProviderMock(), { mode: 0o600 });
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
      ...extraEnv,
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
  return { base, directory };
}

async function createKey(base, body = {}) {
  const response = await fetch(`${base}/api/api-keys`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ label: "test client", providers: ["gemini"], ...body }),
  });
  assert.equal(response.status, 201);
  return response.json();
}

function chat(base, key, body = {}, headers = {}) {
  return fetch(`${base}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...headers,
    },
    body: JSON.stringify({ model: "gemini/gemini-4-hydrogen", messages: [{ role: "user", content: "مرحبا" }], ...body }),
  });
}

test("a valid key gets a non-streaming completion with usage, and the call lands in the ledger", async (t) => {
  const { base, directory } = await startServer(t);
  const created = await createKey(base);
  assert.match(created.key, /^psk_[A-Za-z0-9_-]{43}$/);
  assert.equal(created.record.prefix, created.key.slice(0, 10));

  const response = await chat(base, created.key);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.object, "chat.completion");
  assert.equal(body.model, "gemini/gemini-4-hydrogen");
  assert.equal(body.choices[0].message.content, "Mock answer.");
  assert.equal(body.choices[0].finish_reason, "STOP");
  assert.deepEqual(body.usage, { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 });

  const ledger = await fs.readFile(path.join(directory, "api-usage.jsonl"), "utf8");
  const entry = JSON.parse(ledger.trim().split("\n").at(-1));
  assert.equal(entry.keyId, created.record.id);
  assert.equal(entry.provider, "gemini");
  assert.equal(entry.model, "gemini-4-hydrogen");
  assert.equal(entry.totalTokens, 10);
  assert.equal(entry.costUsd, null, "no price is configured, so no cost is invented");
  assert.equal(entry.costSource, "unpriced");

  const keys = await (await fetch(`${base}/api/api-keys`, { headers: { Origin: base } })).json();
  assert.equal(keys.keys[0].usage.tokens, 10);
  assert.equal(JSON.stringify(keys).includes(created.key), false, "the key itself is never listed");
});

test("streaming and non-streaming return the same content", async (t) => {
  const { base } = await startServer(t);
  const created = await createKey(base);

  const plain = await (await chat(base, created.key)).json();
  const streamed = await chat(base, created.key, { stream: true });
  assert.equal(streamed.status, 200);
  assert.match(streamed.headers.get("content-type"), /text\/event-stream/);
  const frames = (await streamed.text()).split("\n\n").filter((line) => line.startsWith("data:"));
  const payloads = frames.map((frame) => frame.slice(5).trim()).filter((value) => value !== "[DONE]");
  const text = payloads
    .map((value) => JSON.parse(value))
    .map((chunk) => chunk.choices?.[0]?.delta?.content || "")
    .join("");
  assert.equal(text, plain.choices[0].message.content);
  assert.equal(frames.at(-1).trim(), "data: [DONE]");
  const usageChunk = payloads.map((value) => JSON.parse(value)).find((chunk) => chunk.usage);
  assert.equal(usageChunk.usage.total_tokens, 10);
});

test("missing, malformed and revoked keys get 401", async (t) => {
  const { base } = await startServer(t);
  const created = await createKey(base);

  const missing = await chat(base, null);
  assert.equal(missing.status, 401);
  assert.match(missing.headers.get("www-authenticate"), /Bearer/);
  assert.equal((await missing.json()).error.code, "invalid_api_key");

  const malformed = await chat(base, "psk_not-a-real-key");
  assert.equal(malformed.status, 401);

  const revoke = await fetch(`${base}/api/api-keys/revoke`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ id: created.record.id }),
  });
  assert.equal(revoke.status, 200);
  const revoked = await chat(base, created.key);
  assert.equal(revoked.status, 401);
});

test("a key over its monthly ceiling is refused before the provider is called", async (t) => {
  const { base } = await startServer(t);
  const created = await createKey(base, { monthlyTokenCeiling: 5 });
  const first = await chat(base, created.key);
  assert.equal(first.status, 200, "the first call is allowed; the ceiling is checked before each call");
  const second = await chat(base, created.key);
  assert.equal(second.status, 429);
  const body = await second.json();
  assert.equal(body.error.code, "monthly_token_ceiling_exceeded");
  assert.equal(body.error.type, "insufficient_quota");
});

test("an unknown model returns the documented model_not_found error", async (t) => {
  const { base } = await startServer(t);
  const created = await createKey(base);
  const unknown = await chat(base, created.key, { model: "gemini/does-not-exist" });
  assert.equal(unknown.status, 404);
  const body = await unknown.json();
  assert.equal(body.error.code, "model_not_found");
  assert.equal(body.error.param, "model");

  const unscoped = await chat(base, created.key, { model: "nonsense" });
  assert.equal(unscoped.status, 404);
  assert.equal((await unscoped.json()).error.code, "model_not_found");

  const otherProvider = await chat(base, created.key, { model: "openai/gpt-5.4-mini" });
  assert.equal(otherProvider.status, 403, "the key is scoped to gemini");
  assert.equal((await otherProvider.json()).error.code, "provider_not_in_key_scope");
});

test("a key never bypasses the origin guard, and /v1/models lists only reachable models", async (t) => {
  const { base } = await startServer(t);
  const created = await createKey(base);

  const foreign = await chat(base, created.key, {}, { Origin: "https://attacker.example" });
  assert.equal(foreign.status, 403);
  assert.equal((await foreign.json()).error.code, "origin_not_allowed");

  const models = await fetch(`${base}/v1/models`, { headers: { Authorization: `Bearer ${created.key}` } });
  assert.equal(models.status, 200);
  const list = await models.json();
  assert.equal(list.object, "list");
  assert.deepEqual(list.data.map((item) => item.id), ["gemini/gemini-4-hydrogen"]);
  assert.equal(list.data[0].owned_by, "gemini");

  const unauthenticated = await fetch(`${base}/v1/models`);
  assert.equal(unauthenticated.status, 401);

  const openaiScoped = await createKey(base, { label: "openai client", providers: ["openai"] });
  const emptyList = await (await fetch(`${base}/v1/models`, { headers: { Authorization: `Bearer ${openaiScoped.key}` } })).json();
  assert.deepEqual(emptyList.data, [], "a provider without a configured key is not offered");
});

test("the key store hashes keys, shows them once, and tracks the month", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-keys-unit-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createApiKeyStore({
    storePath: path.join(directory, "keys.json"),
    ledgerPath: path.join(directory, "usage.jsonl"),
    now: () => Date.parse("2026-12-14T08:00:00Z"),
  });
  const created = store.create({ label: "cli", providers: ["gemini"], monthlyTokenCeiling: 100 }, ["gemini", "openai"]);
  assert.match(created.key, /^psk_/);
  const raw = await fs.readFile(path.join(directory, "keys.json"), "utf8");
  assert.equal(raw.includes(created.key), false, "the plaintext key is never written to disk");
  assert.equal(raw.includes(require("node:crypto").createHash("sha256").update(created.key).digest("hex")), true);

  assert.equal(store.authenticate(created.key)?.id, created.record.id);
  assert.equal(store.authenticate(`${created.key}x`), null);
  assert.deepEqual(store.list()[0].providers, ["gemini"]);

  store.recordUsage({ keyId: created.record.id, keyLabel: "cli", keyPrefix: created.record.prefix, provider: "gemini", model: "m", promptTokens: 60, completionTokens: 40, totalTokens: 100 });
  const state = store.ceilingState(store.get(created.record.id));
  assert.equal(state.tokens, 100);
  assert.equal(state.exceeded, true);

  store.revoke(created.record.id);
  assert.equal(store.authenticate(created.key), null);
});
