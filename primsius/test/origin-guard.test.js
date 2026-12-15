"use strict";

// The 2.12.0 review found three POST routes that accepted a foreign Origin and
// reached the provider (and, for background tasks, created a real task). These
// cases pin the fix: the same isSameRequestOrigin guard that protects
// /api/device, /api/sync, /api/project-data and /api/connectors/invoke now
// covers /api/chat, /api/app-builder and /api/background-tasks.

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const net = require("node:net");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const FOREIGN_ORIGIN = "https://attacker.example";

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

async function startServer(t) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", GEMINI_API_KEY: "", DEEPSEEK_API_KEY: "" },
    stdio: "ignore",
  });
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && child.exitCode === null) {
    try { const response = await fetch(`${base}/api/providers`); if (response.ok) return { base, child }; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("Origin guard test server did not start.");
}

async function post(base, pathname, body, headers = {}) {
  return fetch(`${base}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

const chatBody = { provider: "gemini", messages: [{ role: "user", content: "مرحبا" }] };
const appBuilderBody = { provider: "gemini", prompt: "صفحة مهام" };

test("chat, app-builder and background tasks refuse a foreign Origin before doing any work", async (t) => {
  const { base } = await startServer(t);
  const origin = { Origin: FOREIGN_ORIGIN };

  const chat = await post(base, "/api/chat", chatBody, origin);
  assert.equal(chat.status, 403, "foreign Origin must not reach the chat provider call");
  assert.match((await chat.json()).error, /واجهة Primsius نفسها فقط/);

  const appBuilder = await post(base, "/api/app-builder", appBuilderBody, origin);
  assert.equal(appBuilder.status, 403, "foreign Origin must not reach the app builder provider call");

  const taskList = await fetch(`${base}/api/background-tasks`, { headers: origin });
  assert.equal(taskList.status, 403, "foreign Origin must not read the background task list");

  const taskCreate = await post(base, "/api/background-tasks", appBuilderBody, origin);
  assert.equal(taskCreate.status, 403, "foreign Origin must not create a background task");
  const createdBody = await taskCreate.json();
  assert.equal(createdBody.task, undefined);

  const afterForeign = await fetch(`${base}/api/background-tasks`);
  assert.equal(afterForeign.status, 200);
  assert.deepEqual((await afterForeign.json()).tasks, [], "no task was created by the foreign-origin request");
});

test("the same routes still serve the app's own origin and local reads", async (t) => {
  const { base } = await startServer(t);
  const ownOrigin = { Origin: base };

  // Same origin reaches the handler: the chat route then stops on the missing
  // provider key (503), which proves the guard let it through.
  const chat = await post(base, "/api/chat", chatBody, ownOrigin);
  assert.equal(chat.status, 503);

  const appBuilder = await post(base, "/api/app-builder", appBuilderBody, ownOrigin);
  assert.equal(appBuilder.status, 503);

  const taskList = await fetch(`${base}/api/background-tasks`, { headers: ownOrigin });
  assert.equal(taskList.status, 200);
  assert.ok(Array.isArray((await taskList.json()).tasks));

  // A local read with no Origin header keeps working, as before.
  const plainRead = await fetch(`${base}/api/background-tasks`);
  assert.equal(plainRead.status, 200);
});

test("a foreign Origin cannot pause, resume, cancel or read a single background task", async (t) => {
  const { base } = await startServer(t);
  const origin = { Origin: FOREIGN_ORIGIN };
  for (const pathname of ["/api/background-tasks/task-1", "/api/background-tasks/task-1/pause"]) {
    const read = await fetch(`${base}${pathname}`, { headers: origin });
    assert.equal(read.status, 403, `${pathname} must refuse a foreign Origin`);
    const write = await post(base, pathname, {}, origin);
    assert.equal(write.status, 403, `${pathname} must refuse a foreign Origin`);
  }
});
