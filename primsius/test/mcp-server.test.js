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
  throw new Error("MCP test server did not start.");
}

test("MCP API reports the empty default catalog and guards settings, approval, and invocation endpoints", async (t) => {
  const port = await freePort();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-mcp-test-"));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", PRIMSIUS_PROJECT_DATA_DIR: dataDir, GEMINI_API_KEY: "", DEEPSEEK_API_KEY: "" },
    stdio: "ignore",
  });
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
  const base = `http://127.0.0.1:${port}`;
  await waitForServer(`${base}/api/connectors`, child);

  const catalogResponse = await fetch(`${base}/api/connectors`);
  assert.equal(catalogResponse.status, 200);
  const catalog = await catalogResponse.json();
  assert.equal(catalog.protocol.name, "MCP");
  assert.equal(catalog.protocol.supportsSse, false);
  assert.equal(catalog.protocol.supportsStdio, false);
  assert.equal(catalog.mcpPolicy.defaultEnabled, false);
  assert.equal(catalog.mcpPolicy.shellExecution, false);
  assert.deepEqual(catalog.connectors, []);

  const send = async (route, body, origin = base) => fetch(`${base}${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify(body),
  });
  for (const route of ["/api/connectors/settings", "/api/connectors/review", "/api/connectors/approval", "/api/connectors/invoke"]) {
    assert.equal((await send(route, { connectorId: "sample.calendar", toolId: "events.create" }, "https://outside.example")).status, 403);
    assert.equal((await send(route, { connectorId: "sample.calendar", toolId: "events.create" }, null)).status, 403);
  }

  const unknownSettings = await send("/api/connectors/settings", { connectorId: "sample.calendar", enabled: true });
  assert.equal(unknownSettings.status, 404);
  assert.equal((await unknownSettings.json()).code, "unknown_connector");

  const invalidReview = await send("/api/connectors/review", { connectorId: "sample.calendar" });
  assert.equal(invalidReview.status, 400);

  const unknownReview = await send("/api/connectors/review", { connectorId: "sample.calendar", toolId: "events.create", args: { title: "x" } });
  assert.equal(unknownReview.status, 404);
  assert.equal((await unknownReview.json()).code, "unknown_connector");

  const invalidApproval = await send("/api/connectors/approval", { connectorId: "sample.calendar", toolId: "events.create" });
  assert.equal(invalidApproval.status, 400);
  const unknownApproval = await send("/api/connectors/approval", { reviewToken: "unknown-review-token" });
  assert.equal(unknownApproval.status, 403);
  assert.equal((await unknownApproval.json()).code, "review_required");

  const unknownInvocation = await send("/api/connectors/invoke", { connectorId: "sample.calendar", toolId: "events.search", args: { query: "x" } });
  assert.equal(unknownInvocation.status, 404);
  assert.equal((await unknownInvocation.json()).code, "unknown_connector");
});
