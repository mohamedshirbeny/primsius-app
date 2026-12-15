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
    try { const response = await fetch(url); if (response.ok) return response; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Local test server did not become ready.");
}

test("Android HTTP routes require separate grants and fresh approvals for exact actions and screenshots", async (t) => {
  const port = await freePort();
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-adb-api-"));
  const bin = path.join(temp, "bin");
  await fs.mkdir(bin);
  const adbLog = path.join(temp, "adb.log");
  const adb = path.join(bin, "adb");
  await fs.writeFile(adb, `#!/bin/sh
if [ "$1" = "devices" ]; then
  printf 'List of devices attached\\nemulator-5554 device product:test model:Pixel_8\\n'
  exit 0
fi
if [ "$3" = "shell" ] && [ "$4" = "wm" ]; then
  printf 'Physical size: 1080x2400\\n'
  exit 0
fi
if [ "$3" = "shell" ] && [ "$4" = "input" ]; then
  printf '%s\\n' "$*" >> "$PRIMSIUS_ADB_LOG"
  exit 0
fi
if [ "$3" = "exec-out" ]; then
  printf '\\211PNG\\r\\n\\032\\n'
  exit 0
fi
if [ "$1" = "pair" ]; then
  IFS= read -r pairing_code
  [ "$pairing_code" = "123456" ] || exit 1
  printf 'pair-ok\\n' >> "$PRIMSIUS_ADB_LOG"
  printf 'Successfully paired\\n'
  exit 0
fi
if [ "$1" = "connect" ]; then
  printf 'connect %s\\n' "$2" >> "$PRIMSIUS_ADB_LOG"
  printf 'connected to %s\\n' "$2"
  exit 0
fi
exit 1
`, "utf8");
  await fs.chmod(adb, 0o700);
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH || ""}`, PRIMSIUS_ADB_LOG: adbLog, PORT: String(port), HOST: "127.0.0.1", GEMINI_API_KEY: "", DEEPSEEK_API_KEY: "" },
    stdio: "ignore",
  });
  t.after(async () => {
    if (child.exitCode === null) child.kill("SIGTERM");
    await fs.rm(temp, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  const post = (route, body) => fetch(`${base}${route}`, { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  await waitForServer(`${base}/api/device/mobile/status`, child);
  let status = await (await fetch(`${base}/api/device/mobile/status`)).json();
  assert.equal(status.mobile.connected, true);
  assert.equal(status.mobile.capabilities.wirelessSetup, true);
  assert.deepEqual(status.mobile.devices, [{ serial: "emulator-5554", model: "Pixel 8" }]);
  assert.deepEqual(status.mobile.permissions, { control: false, screenCapture: false });
  const denied = await post("/api/device/mobile/input/approval", { serial: "emulator-5554", action: { type: "tap", x: 20, y: 30 } });
  assert.equal(denied.status, 403);

  const grants = await post("/api/device/mobile/permissions", { control: true, screenCapture: true });
  assert.equal(grants.status, 200);
  const action = { serial: "emulator-5554", action: { type: "tap", x: 20, y: 30 } };
  const approvalResponse = await post("/api/device/mobile/input/approval", action);
  assert.equal(approvalResponse.status, 200);
  const { approvalToken } = await approvalResponse.json();
  const mismatch = await post("/api/device/mobile/input", { serial: action.serial, action: { ...action.action, x: 21 }, approvalToken });
  assert.equal(mismatch.status, 403);
  await assert.rejects(fs.access(adbLog));
  const fresh = await post("/api/device/mobile/input/approval", action);
  const freshToken = (await fresh.json()).approvalToken;
  const performed = await post("/api/device/mobile/input", { ...action, approvalToken: freshToken });
  assert.equal(performed.status, 200);
  assert.deepEqual(await performed.json(), { type: "tap", performed: true, serial: "emulator-5554" });
  assert.match(await fs.readFile(adbLog, "utf8"), /input tap 20 30/);
  assert.equal((await post("/api/device/mobile/input", { ...action, approvalToken: freshToken })).status, 403);

  const captureApproval = await post("/api/device/mobile/screen-capture/approval", { serial: "emulator-5554" });
  const captureToken = (await captureApproval.json()).approvalToken;
  const capture = await post("/api/device/mobile/screen-capture", { serial: "emulator-5554", approvalToken: captureToken });
  assert.equal(capture.status, 200);
  const image = await capture.json();
  assert.equal(image.mimeType, "image/png");
  assert.equal(image.data, "iVBORw0KGgo=");
  assert.equal((await post("/api/device/mobile/screen-capture", { serial: "emulator-5554", approvalToken: captureToken })).status, 403);

  const foreignOrigin = await fetch(`${base}/api/device/mobile/wireless/approval`, {
    method: "POST", headers: { Origin: "https://attacker.example", "Content-Type": "application/json" },
    body: JSON.stringify({ operation: "pair", host: "192.168.1.25", port: 37123, code: "123456" }),
  });
  assert.equal(foreignOrigin.status, 403);
  const publicTarget = await post("/api/device/mobile/wireless/approval", { operation: "connect", host: "8.8.8.8", port: 5555 });
  assert.equal(publicTarget.status, 400);
  const pairPayload = { operation: "pair", host: "192.168.1.25", port: 37123, code: "123456" };
  const pairApproval = await post("/api/device/mobile/wireless/approval", pairPayload);
  assert.equal(pairApproval.status, 200);
  const pairToken = (await pairApproval.json()).approvalToken;
  const alteredCode = await post("/api/device/mobile/wireless", { ...pairPayload, code: "654321", approvalToken: pairToken });
  assert.equal(alteredCode.status, 403);
  assert.doesNotMatch(await fs.readFile(adbLog, "utf8"), /pair-ok/u);
  const freshPairApproval = await post("/api/device/mobile/wireless/approval", pairPayload);
  const freshPairToken = (await freshPairApproval.json()).approvalToken;
  const paired = await post("/api/device/mobile/wireless", { ...pairPayload, approvalToken: freshPairToken });
  assert.equal(paired.status, 200);
  assert.deepEqual(await paired.json(), { paired: true, endpoint: "192.168.1.25:37123" });
  assert.equal((await fs.readFile(adbLog, "utf8")).trim().split("\n").at(-1), "pair-ok");
  assert.equal((await post("/api/device/mobile/wireless", { ...pairPayload, approvalToken: freshPairToken })).status, 403);
  const connectPayload = { operation: "connect", host: "192.168.1.25", port: 5555 };
  const connectApproval = await post("/api/device/mobile/wireless/approval", connectPayload);
  const connectToken = (await connectApproval.json()).approvalToken;
  const connected = await post("/api/device/mobile/wireless", { ...connectPayload, approvalToken: connectToken });
  assert.equal(connected.status, 200);
  assert.deepEqual(await connected.json(), { connected: true, endpoint: "192.168.1.25:5555" });
  const adbLogContents = await fs.readFile(adbLog, "utf8");
  assert.match(adbLogContents, /connect 192\.168\.1\.25:5555/u);
  assert.doesNotMatch(adbLogContents, /123456/u);
});
