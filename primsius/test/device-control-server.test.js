"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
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

test("server refuses a non-loopback bind before remote-device authentication exists", async (t) => {
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: "0", HOST: "0.0.0.0", GEMINI_API_KEY: "", DEEPSEEK_API_KEY: "" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
  const outcome = await Promise.race([
    new Promise((resolve) => child.once("exit", (code) => resolve(code))),
    new Promise((resolve) => setTimeout(() => resolve("timeout"), 2000)),
  ]);
  assert.notEqual(outcome, "timeout", "server unexpectedly stayed up on a network interface");
  assert.notEqual(outcome, 0);
  assert.match(stderr, /restricted to 127\.0\.0\.1/);
});

test("delete API previews one workspace file and enforces a fresh single-use approval", async (t) => {
  const port = await freePort();
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-delete-api-"));
  const workspace = path.join(temp, "workspace");
  await fs.mkdir(workspace);
  const name = "old.txt";
  const content = "one approved file";
  await fs.writeFile(path.join(workspace, name), content, "utf8");
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", PRIMSIUS_DEVICE_WORKSPACE: workspace, GEMINI_API_KEY: "", DEEPSEEK_API_KEY: "" },
    stdio: "ignore",
  });
  t.after(async () => {
    if (child.exitCode === null) child.kill("SIGTERM");
    await fs.rm(temp, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  await waitForServer(`${base}/api/device/status`, child);
  const origin = base;
  const permissions = await fetch(`${base}/api/device/permissions`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ read: false, write: true }),
  });
  assert.equal(permissions.status, 200);

  const previewResponse = await fetch(`${base}/api/device/preview-delete`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json();
  assert.equal(preview.name, name);
  assert.equal(preview.size, Buffer.byteLength(content));
  const missingApproval = await fetch(`${base}/api/device/files`, {
    method: "DELETE",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  assert.equal(missingApproval.status, 403);
  assert.equal(await fs.readFile(path.join(workspace, name), "utf8"), content);
  const approvalResponse = await fetch(`${base}/api/device/delete-approvals`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ previewToken: preview.previewToken }),
  });
  assert.equal(approvalResponse.status, 200);
  const { approvalToken } = await approvalResponse.json();
  const deleted = await fetch(`${base}/api/device/files`, {
    method: "DELETE",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ name, approvalToken }),
  });
  assert.equal(deleted.status, 200);
  assert.deepEqual((await deleted.json()).file, { name, deleted: true, size: Buffer.byteLength(content) });
  await assert.rejects(fs.access(path.join(workspace, name)));
  const replay = await fetch(`${base}/api/device/files`, {
    method: "DELETE",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ name, approvalToken }),
  });
  assert.equal(replay.status, 403);
});

test("device API is same-origin, workspace-scoped, and requires fresh approval for every write", async (t) => {
  const port = await freePort();
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-device-api-"));
  const workspace = path.join(temp, "workspace");
  const captureAvailable = process.platform === "linux";
  const desktopInputAvailable = process.platform === "linux";
  const inputLog = path.join(temp, "input.log");
  let testPath = process.env.PATH || "";
  if (captureAvailable) {
    const bin = path.join(temp, "bin");
    await fs.mkdir(bin);
    const fakeGrim = path.join(bin, "grim");
    await fs.writeFile(fakeGrim, "#!/bin/sh\nprintf '\\211PNG\\r\\n\\032\\n' > \"$1\"\n", "utf8");
    await fs.chmod(fakeGrim, 0o700);
    const fakeXdotool = path.join(bin, "xdotool");
    await fs.writeFile(fakeXdotool, "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$PRIMSIUS_INPUT_LOG\"\n", "utf8");
    await fs.chmod(fakeXdotool, 0o700);
    testPath = `${bin}${path.delimiter}${testPath}`;
  }
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PATH: testPath, WAYLAND_DISPLAY: captureAvailable ? "test-session" : process.env.WAYLAND_DISPLAY, DISPLAY: desktopInputAvailable ? ":primsius-test" : process.env.DISPLAY, PRIMSIUS_INPUT_LOG: inputLog, PORT: String(port), HOST: "127.0.0.1", PRIMSIUS_DEVICE_WORKSPACE: workspace, GEMINI_API_KEY: "", DEEPSEEK_API_KEY: "" },
    stdio: "ignore",
  });
  t.after(async () => {
    if (child.exitCode === null) child.kill("SIGTERM");
    await fs.rm(temp, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  const origin = base;
  await waitForServer(`${base}/api/device/status`, child);
  const status = await (await fetch(`${base}/api/device/status`)).json();
  assert.equal(status.computer.connected, true);
  assert.deepEqual(status.computer.permissions, { read: false, write: false, screenCapture: false, desktopInput: false });
  assert.equal(typeof status.computer.capabilities.screenCapture, "boolean");
  if (captureAvailable) assert.equal(status.computer.capabilities.screenCapture, true);
  assert.equal(typeof status.computer.capabilities.keyboardAndMouse, "boolean");
  if (desktopInputAvailable) assert.equal(status.computer.capabilities.keyboardAndMouse, true);
  assert.equal(status.computer.workspace.exists, false);
  assert.equal(status.mobile.connected, false);

  const deniedList = await fetch(`${base}/api/device/files`);
  assert.equal(deniedList.status, 403);
  const changedOrigin = await fetch(`${base}/api/device/permissions`, {
    method: "POST",
    headers: { Origin: "https://attacker.example", "Content-Type": "application/json" },
    body: JSON.stringify({ read: true, write: true }),
  });
  assert.equal(changedOrigin.status, 403);
  const offOriginCaptureApproval = await fetch(`${base}/api/device/screen-capture/approval`, {
    method: "POST",
    headers: { Origin: "https://attacker.example", "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(offOriginCaptureApproval.status, 403);
  const offOriginInputApproval = await fetch(`${base}/api/device/desktop-input/approval`, {
    method: "POST",
    headers: { Origin: "https://attacker.example", "Content-Type": "application/json" },
    body: JSON.stringify({ action: { type: "click", x: 12, y: 34 } }),
  });
  assert.equal(offOriginInputApproval.status, 403);
  const deniedCaptureApproval = await fetch(`${base}/api/device/screen-capture/approval`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(deniedCaptureApproval.status, 403);
  const deniedInputApproval = await fetch(`${base}/api/device/desktop-input/approval`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ action: { type: "click", x: 12, y: 34 } }),
  });
  assert.equal(deniedInputApproval.status, 403);

  const permissionResponse = await fetch(`${base}/api/device/permissions`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ read: true, write: true, screenCapture: captureAvailable, desktopInput: desktopInputAvailable }),
  });
  assert.equal(permissionResponse.status, 200);
  assert.deepEqual((await permissionResponse.json()).permissions, { read: true, write: true, screenCapture: captureAvailable, desktopInput: desktopInputAvailable });
  const initialList = await fetch(`${base}/api/device/files`);
  assert.equal(initialList.status, 404);

  if (captureAvailable) {
    const captureApprovalResponse = await fetch(`${base}/api/device/screen-capture/approval`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(captureApprovalResponse.status, 200);
    const { approvalToken: captureToken } = await captureApprovalResponse.json();
    const captured = await fetch(`${base}/api/device/screen-capture`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ approvalToken: captureToken }),
    });
    assert.equal(captured.status, 200);
    assert.deepEqual(await captured.json(), { mimeType: "image/png", data: "iVBORw0KGgo=", size: 8 });
    const captureReplay = await fetch(`${base}/api/device/screen-capture`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ approvalToken: captureToken }),
    });
    assert.equal(captureReplay.status, 403);
  }

  if (desktopInputAvailable) {
    const action = { type: "click", x: 12, y: 34 };
    const inputApproval = await fetch(`${base}/api/device/desktop-input/approval`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    assert.equal(inputApproval.status, 200);
    const { approvalToken: inputToken } = await inputApproval.json();
    const mismatch = await fetch(`${base}/api/device/desktop-input`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ action: { ...action, x: 13 }, approvalToken: inputToken }),
    });
    assert.equal(mismatch.status, 403);
    await assert.rejects(fs.readFile(inputLog));

    await fs.rm(inputLog, { force: true });
    const cancelApproval = await fetch(`${base}/api/device/desktop-input/approval`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    const { approvalToken: cancelToken } = await cancelApproval.json();
    const cancellation = new AbortController();
    const cancelledRequest = fetch(`${base}/api/device/desktop-input`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ action, approvalToken: cancelToken }),
      signal: cancellation.signal,
    });
    const abortTimer = setTimeout(() => cancellation.abort(), 100);
    await assert.rejects(cancelledRequest, { name: "AbortError" });
    clearTimeout(abortTimer);
    await new Promise((resolve) => setTimeout(resolve, 3200));
    await assert.rejects(fs.readFile(inputLog));

    const freshApproval = await fetch(`${base}/api/device/desktop-input/approval`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    const { approvalToken: freshInputToken } = await freshApproval.json();
    const inputResult = await fetch(`${base}/api/device/desktop-input`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ action, approvalToken: freshInputToken }),
    });
    assert.equal(inputResult.status, 200);
    assert.deepEqual(await inputResult.json(), { type: "click", performed: true });
    assert.deepEqual((await fs.readFile(inputLog, "utf8")).trim().split("\n"), ["mousemove", "12", "34", "click", "1"]);
    const inputReplay = await fetch(`${base}/api/device/desktop-input`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ action, approvalToken: freshInputToken }),
    });
    assert.equal(inputReplay.status, 403);
  }

  const name = "notes.txt";
  const content = "Primsius workspace test";
  const previewResponse = await fetch(`${base}/api/device/preview-write`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ name, content }),
  });
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json();
  assert.equal(preview.operation, "create");

  const approvalResponse = await fetch(`${base}/api/device/approvals`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ name, content, operation: preview.operation }),
  });
  assert.equal(approvalResponse.status, 200);
  const { approvalToken } = await approvalResponse.json();

  const missingApproval = await fetch(`${base}/api/device/files`, {
    method: "PUT",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ name, content, operation: preview.operation }),
  });
  assert.equal(missingApproval.status, 403);

  const saved = await fetch(`${base}/api/device/files`, {
    method: "PUT",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ name, content, operation: preview.operation, approvalToken }),
  });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).file.name, name);
  assert.equal(await fs.readFile(path.join(workspace, name), "utf8"), content);

  const replay = await fetch(`${base}/api/device/files`, {
    method: "PUT",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ name, content, operation: preview.operation, approvalToken }),
  });
  assert.equal(replay.status, 403);

  const listed = await fetch(`${base}/api/device/files`);
  assert.deepEqual((await listed.json()).files.map((file) => file.name), [name]);
  const read = await fetch(`${base}/api/device/file?name=${encodeURIComponent(name)}`);
  assert.equal((await read.json()).file.content, content);

  const traversal = await fetch(`${base}/api/device/file?name=${encodeURIComponent("../outside.txt")}`);
  assert.equal(traversal.status, 400);
});
