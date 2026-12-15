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

test("catalog refresh route is same-origin, server-key-only, and leaves static GLM offline", async (t) => {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env,
      PORT: String(port), HOST: "127.0.0.1",
      GEMINI_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GROQ_API_KEY: "", DEEPSEEK_API_KEY: "", GLM_API_KEY: "",
    },
    stdio: "ignore",
  });
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
  const base = `http://127.0.0.1:${port}`;
  const status = await (await waitForServer(`${base}/api/providers`, child)).json();
  for (const id of ["gemini", "openai", "anthropic", "groq", "deepseek"]) {
    assert.equal(status.providers[id].catalog.mode, "dynamic");
    assert.equal(status.providers[id].catalog.source, "static");
    assert.equal(status.providers[id].configured, false);
  }
  assert.equal(status.providers.glm.catalog.mode, "static");
  assert.equal(status.providers.glm.catalog.source, "static");

  const blocked = await fetch(`${base}/api/providers/gemini/models/refresh`, {
    method: "POST", headers: { Origin: "https://evil.example" },
  });
  assert.equal(blocked.status, 403);

  const noKey = await fetch(`${base}/api/providers/gemini/models/refresh`, {
    method: "POST", headers: { Origin: base },
  });
  assert.equal(noKey.status, 503);
  assert.match((await noKey.json()).error, /مفتاح الخادم/);

  const staticOnly = await fetch(`${base}/api/providers/glm/models/refresh`, {
    method: "POST", headers: { Origin: base },
  });
  assert.equal(staticOnly.status, 200);
  const staticData = await staticOnly.json();
  assert.equal(staticData.provider.catalog.mode, "static");
  assert.equal(staticData.provider.catalog.source, "static");
  assert.equal(JSON.stringify(staticData).includes("mock-"), false);
});
