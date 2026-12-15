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
  throw new Error("Project-team test server did not start.");
}

test("project-team HTTP API requires a configured explicit provider and a one-use pre-send review token", async (t) => {
  const port = await freePort();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-team-server-"));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", PRIMSIUS_PROJECT_DATA_DIR: dataDir, GEMINI_API_KEY: "", DEEPSEEK_API_KEY: "" },
    stdio: "ignore",
  });
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
  const base = `http://127.0.0.1:${port}`;
  await waitForServer(`${base}/api/providers`, child);
  const headers = { "Content-Type": "application/json", Origin: base };
  const send = (route, body, origin = base) => fetch(`${base}${route}`, { method: "POST", headers: { ...headers, Origin: origin }, body: JSON.stringify(body) });

  const providers = await (await fetch(`${base}/api/providers`)).json();
  assert.equal(providers.providers.gemini.configured, false);
  assert.equal(Object.hasOwn(providers.providers.gemini, "apiKey"), false);

  const reviewPayload = {
    projectId: "project-A",
    goal: "Review a local change",
    providerId: "gemini",
    model: "gemini-4-hydrogen",
    selectedFiles: ["index.html"],
    projectFiles: { html: "<main>local</main>" },
  };
  const foreignOrigin = await send("/api/project-teams/review", reviewPayload, "https://outside.example");
  assert.equal(foreignOrigin.status, 403);
  const missingKeyReview = await send("/api/project-teams/review", reviewPayload);
  assert.equal(missingKeyReview.status, 503);
  const missingKeyBody = await missingKeyReview.json();
  assert.match(missingKeyBody.error, /GEMINI_API_KEY/);
  assert.doesNotMatch(JSON.stringify(missingKeyBody), /<main>local/);

  const bypassReview = await send("/api/project-teams", reviewPayload);
  assert.equal(bypassReview.status, 400);
  assert.match((await bypassReview.json()).error, /رمز مراجعة مشاركة/);

  const projectAList = await fetch(`${base}/api/project-teams?projectId=project-A`, { headers: { Origin: base } });
  assert.equal(projectAList.status, 200);
  assert.deepEqual((await projectAList.json()).tasks, []);
});
