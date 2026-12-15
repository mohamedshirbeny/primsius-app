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
  throw new Error("Project-data test server did not start.");
}

test("project database HTTP API enforces same-origin access and approval for every mutation", async (t) => {
  const port = await freePort();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-server-data-"));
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
  const schema = { tables: [{ name: "tasks", fields: [{ name: "title", type: "text", required: true, maxLength: 120 }, { name: "done", type: "boolean" }] }] };
  const basePayload = { projectId: "project-api-test", schema, table: "tasks" };
  const send = async (route, body, origin = base) => fetch(`${base}${route}`, {
    method: "POST",
    headers: { ...headers, Origin: origin },
    body: JSON.stringify(body),
  });
  const approve = async (payload) => {
    const response = await send("/api/project-data/approval", payload);
    assert.equal(response.status, 200);
    return (await response.json()).approvalToken;
  };

  const foreignOrigin = await send("/api/project-data", { ...basePayload, operation: "list" }, "https://outside.example");
  assert.equal(foreignOrigin.status, 403);

  const unapprovedWrite = await send("/api/project-data", { ...basePayload, operation: "create", record: { title: "blocked" } });
  assert.equal(unapprovedWrite.status, 403);

  const approvedCreate = { ...basePayload, operation: "create", record: { title: "first", done: false } };
  const mismatchedToken = await approve(approvedCreate);
  const altered = await send("/api/project-data", { ...approvedCreate, record: { title: "altered", done: false }, approvalToken: mismatchedToken });
  assert.equal(altered.status, 403);

  const createToken = await approve(approvedCreate);
  const createResponse = await send("/api/project-data", { ...approvedCreate, approvalToken: createToken });
  assert.equal(createResponse.status, 201);
  const created = (await createResponse.json()).item;
  assert.equal(created.title, "first");
  assert.equal(typeof created.id, "string");

  const listResponse = await send("/api/project-data", { ...basePayload, operation: "list" });
  assert.equal(listResponse.status, 200);
  const listed = await listResponse.json();
  assert.equal(listed.total, 1);
  assert.equal(listed.items[0].id, created.id);

  const invalidSchema = await send("/api/project-data", { ...basePayload, operation: "list", schema: { tables: [{ name: "constructor", fields: [{ name: "x", type: "text" }] }] } });
  assert.equal(invalidSchema.status, 400);

  const updatePayload = { ...basePayload, operation: "update", id: created.id, record: { done: true } };
  const updateToken = await approve(updatePayload);
  const updateResponse = await send("/api/project-data", { ...updatePayload, approvalToken: updateToken });
  assert.equal(updateResponse.status, 200);
  assert.equal((await updateResponse.json()).item.done, true);

  const deletePayload = { ...basePayload, operation: "delete", id: created.id };
  const deleteToken = await approve(deletePayload);
  const deleteResponse = await send("/api/project-data", { ...deletePayload, approvalToken: deleteToken });
  assert.equal(deleteResponse.status, 200);
  assert.deepEqual(await deleteResponse.json(), { deleted: true, id: created.id });

  const resetPayload = { projectId: basePayload.projectId, schema: { tables: [] }, operation: "reset" };
  const resetToken = await approve(resetPayload);
  const resetResponse = await send("/api/project-data", { ...resetPayload, approvalToken: resetToken });
  assert.equal(resetResponse.status, 200);
  assert.deepEqual(await resetResponse.json(), { cleared: true });
});
