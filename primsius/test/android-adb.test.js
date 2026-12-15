"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const Android = require("../android-adb.js");

function mockSpawn(calls, outputFor) {
  return (executable, args, options) => {
    calls.push({ executable, args, options });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    const stdinChunks = [];
    if (options.stdio[0] === "pipe") child.stdin = { end: (chunk) => { if (chunk) stdinChunks.push(Buffer.from(chunk)); } };
    child.kill = () => { child.killed = true; };
    process.nextTick(() => {
      const output = outputFor(args, Buffer.concat(stdinChunks));
      if (output.error) child.emit("error", output.error);
      else {
        if (output.stdout) child.stdout.emit("data", output.stdout);
        if (output.stderr) child.stderr.emit("data", Buffer.from(output.stderr));
        child.emit("close", output.code ?? 0);
      }
    });
    return child;
  };
}

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);

test("normalizes only bounded Android taps, swipes, simple text, and safe keys", () => {
  const resolution = { width: 1080, height: 2400 };
  assert.deepEqual(Android.normalizeAction({ type: "tap", x: 1079, y: 2399 }, resolution), { type: "tap", x: 1079, y: 2399 });
  assert.deepEqual(Android.normalizeAction({ type: "swipe", x1: 1, y1: 2, x2: 3, y2: 4, durationMs: 500 }, resolution), { type: "swipe", x1: 1, y1: 2, x2: 3, y2: 4, durationMs: 500 });
  assert.deepEqual(Android.normalizeAction({ type: "text", text: "سلام 123" }), { type: "text", text: "سلام 123" });
  assert.deepEqual(Android.normalizeAction({ type: "key", key: "Back" }), { type: "key", key: "Back" });
  for (const action of [
    { type: "tap", x: 1080, y: 0 },
    { type: "tap", x: -1, y: 0 },
    { type: "tap", x: 1.5, y: 0 },
    { type: "swipe", x1: 0, y1: 0, x2: 1, y2: 1, durationMs: 50 },
    { type: "text", text: "hello; rm -rf /" },
    { type: "text", text: "x".repeat(241) },
    { type: "key", key: "Power" },
    { type: "tap", x: 1, y: 1, extra: true },
  ]) assert.throws(() => Android.normalizeAction(action, resolution), { code: "invalid_action" });
  assert.throws(() => Android.normalizeSerial("../device"), { code: "invalid_device" });
});

test("wireless ADB setup accepts private IPv4 targets and six-digit one-time codes only", () => {
  assert.deepEqual(Android.normalizeWirelessEndpoint("192.168.1.25", "37123"), { host: "192.168.1.25", port: 37123, endpoint: "192.168.1.25:37123" });
  assert.deepEqual(Android.normalizeWirelessEndpoint("10.0.0.8", 5555), { host: "10.0.0.8", port: 5555, endpoint: "10.0.0.8:5555" });
  assert.equal(Android.normalizePairingCode("012345"), "012345");
  for (const [host, port] of [["8.8.8.8", 5555], ["172.32.0.1", 5555], ["localhost", 5555], ["192.168.1.2", 0], ["192.168.1.2", 65536]]) {
    assert.throws(() => Android.normalizeWirelessEndpoint(host, port), { code: "invalid_endpoint" });
  }
  for (const code of ["12345", "1234567", "abc123", "123 45"]) assert.throws(() => Android.normalizePairingCode(code), { code: "invalid_pairing_code" });
});

test("ADB adapter selects only an authorized device and maps approved actions to fixed no-shell argv", async () => {
  const calls = [];
  const adapter = Android.createAndroidAdb({
    executable: "/mock/adb",
    spawn: mockSpawn(calls, (args) => {
      if (args[0] === "devices") return { stdout: Buffer.from("List of devices attached\nphone-1 device product:test model:Pixel_8\nphone-2 unauthorized usb:1\n") };
      if (args.includes("wm")) return { stdout: Buffer.from("Physical size: 1080x2400\n") };
      if (args.includes("screencap")) return { stdout: PNG };
      return { stdout: Buffer.alloc(0) };
    }),
  });
  assert.deepEqual(await adapter.listDevices(), [
    { serial: "phone-1", state: "device", model: "Pixel 8" },
    { serial: "phone-2", state: "unauthorized", model: "Android" },
  ]);
  assert.deepEqual(await adapter.getResolution("phone-1"), { width: 1080, height: 2400 });
  await adapter.execute("phone-1", { type: "tap", x: 20, y: 30 });
  await adapter.execute("phone-1", { type: "text", text: "hi there" });
  await adapter.execute("phone-1", { type: "key", key: "Home" });
  const image = await adapter.capture("phone-1");
  assert.equal(image.mimeType, "image/png");
  assert.deepEqual(image.data, PNG);
  assert.ok(calls.every((call) => call.options.shell === false));
  assert.deepEqual(calls.find((call) => call.args.includes("tap")).args, ["-s", "phone-1", "shell", "input", "tap", "20", "30"]);
  assert.deepEqual(calls.find((call) => call.args.includes("text")).args, ["-s", "phone-1", "shell", "input", "text", "hi%sthere"]);
  assert.deepEqual(calls.find((call) => call.args.includes("keyevent")).args, ["-s", "phone-1", "shell", "input", "keyevent", "3"]);
  assert.deepEqual(calls.find((call) => call.args.includes("screencap")).args, ["-s", "phone-1", "exec-out", "screencap", "-p"]);
});

test("wireless ADB pair keeps the pairing code off argv and connect uses the exact validated endpoint", async () => {
  const calls = [];
  const adapter = Android.createAndroidAdb({
    executable: "/mock/adb",
    spawn: mockSpawn(calls, (args, stdin) => {
      if (args[0] === "pair") return stdin.toString("utf8") === "123456\n" ? { stdout: Buffer.from("Successfully paired\n") } : { code: 1, stderr: Buffer.from("pair code missing") };
      if (args[0] === "connect") return { stdout: Buffer.from("connected to 192.168.1.25:5555\n") };
      return { code: 1, stderr: Buffer.from("unexpected command") };
    }),
  });
  assert.deepEqual(await adapter.pairWireless("192.168.1.25", 37123, "123456"), { paired: true, endpoint: "192.168.1.25:37123" });
  assert.deepEqual(await adapter.connectWireless("192.168.1.25", 5555), { connected: true, endpoint: "192.168.1.25:5555" });
  assert.deepEqual(calls.map((call) => call.args), [["pair", "192.168.1.25:37123"], ["connect", "192.168.1.25:5555"]]);
  assert.equal(calls[0].options.shell, false);
  assert.equal(calls[0].options.stdio[0], "pipe");
  await assert.rejects(adapter.pairWireless("192.168.1.25", 37123, "999999"), { code: "adb_pair_failed" });
});

test("controller keeps Android grants off and binds approvals to one device and one exact action", async () => {
  let now = 10;
  let tokenId = 0;
  const executed = [];
  const adb = {
    isAvailable: () => true,
    listDevices: async () => [{ serial: "phone-1", model: "Pixel", state: "device" }],
    getResolution: async () => ({ width: 100, height: 200 }),
    execute: async (serial, action) => { executed.push({ serial, action }); return { type: action.type, performed: true, serial }; },
    capture: async (serial) => ({ mimeType: "image/png", data: PNG, size: PNG.length, serial }),
    pairWireless: async (host, port, code) => ({ paired: true, endpoint: `${host}:${port}`, codeUsed: code }),
    connectWireless: async (host, port) => ({ connected: true, endpoint: `${host}:${port}` }),
  };
  const controller = Android.createAndroidController({ adb, now: () => now, makeToken: () => `token-${++tokenId}` });
  assert.deepEqual(controller.getPermissions(), { control: false, screenCapture: false });
  assert.equal((await controller.getStatus()).connected, true);
  await assert.rejects(controller.createActionApproval("phone-1", { type: "tap", x: 1, y: 2 }), { code: "permission_denied", status: 403 });

  controller.setPermissions({ control: true, screenCapture: true });
  const action = { type: "tap", x: 1, y: 2 };
  const pending = await controller.createActionApproval("phone-1", action);
  await assert.rejects(controller.executeAction("phone-1", { ...action, x: 2 }, pending.approvalToken), { code: "approval_required", status: 403 });
  await assert.rejects(controller.executeAction("phone-1", action, pending.approvalToken), { code: "approval_required", status: 403 });
  assert.deepEqual(executed, []);

  const fresh = await controller.createActionApproval("phone-1", action);
  assert.deepEqual(await controller.executeAction("phone-1", action, fresh.approvalToken), { type: "tap", performed: true, serial: "phone-1" });
  await assert.rejects(controller.executeAction("phone-1", action, fresh.approvalToken), { code: "approval_required", status: 403 });
  const anotherDevice = await controller.createActionApproval("phone-1", action);
  await assert.rejects(controller.executeAction("phone-2", action, anotherDevice.approvalToken), { code: "device_unavailable", status: 503 });

  const capture = await controller.createCaptureApproval("phone-1");
  const image = await controller.captureScreen("phone-1", capture.approvalToken);
  assert.deepEqual(image.data, PNG);
  await assert.rejects(controller.captureScreen("phone-1", capture.approvalToken), { code: "approval_required", status: 403 });
  const revoked = await controller.createActionApproval("phone-1", action);
  controller.setPermissions({ control: false, screenCapture: false });
  controller.setPermissions({ control: true, screenCapture: true });
  await assert.rejects(controller.executeAction("phone-1", action, revoked.approvalToken), { code: "approval_required", status: 403 });
  now += Android.constants.APPROVAL_TTL_MS + 1;
  const expiring = await controller.createCaptureApproval("phone-1");
  now += Android.constants.APPROVAL_TTL_MS + 1;
  await assert.rejects(controller.captureScreen("phone-1", expiring.approvalToken), { code: "approval_required" });
});

test("wireless setup approvals bind the exact operation, private endpoint, code digest, expiry and one use", async () => {
  let now = 50;
  let tokenId = 0;
  const calls = [];
  const adb = {
    isAvailable: () => true,
    pairWireless: async (host, port, code) => { calls.push({ operation: "pair", host, port, code }); return { paired: true, endpoint: `${host}:${port}` }; },
    connectWireless: async (host, port) => { calls.push({ operation: "connect", host, port }); return { connected: true, endpoint: `${host}:${port}` }; },
  };
  const controller = Android.createAndroidController({ adb, now: () => now, makeToken: () => `wireless-${++tokenId}` });
  const approval = controller.createWirelessApproval("pair", "192.168.1.25", "37123", "123456");
  await assert.rejects(controller.executeWirelessSetup("pair", "192.168.1.25", 37123, "654321", approval.approvalToken), { code: "approval_required" });
  await assert.rejects(controller.executeWirelessSetup("pair", "192.168.1.26", 37123, "123456", approval.approvalToken), { code: "approval_required" });
  assert.deepEqual(calls, []);
  const fresh = controller.createWirelessApproval("pair", "192.168.1.25", 37123, "123456");
  assert.deepEqual(await controller.executeWirelessSetup("pair", "192.168.1.25", 37123, "123456", fresh.approvalToken), { paired: true, endpoint: "192.168.1.25:37123" });
  await assert.rejects(controller.executeWirelessSetup("pair", "192.168.1.25", 37123, "123456", fresh.approvalToken), { code: "approval_required" });
  const connect = controller.createWirelessApproval("connect", "192.168.1.25", 5555);
  assert.deepEqual(await controller.executeWirelessSetup("connect", "192.168.1.25", 5555, "", connect.approvalToken), { connected: true, endpoint: "192.168.1.25:5555" });
  const expired = controller.createWirelessApproval("connect", "192.168.1.25", 5555);
  now += Android.constants.APPROVAL_TTL_MS + 1;
  await assert.rejects(controller.executeWirelessSetup("connect", "192.168.1.25", 5555, "", expired.approvalToken), { code: "approval_required" });
  assert.throws(() => controller.createWirelessApproval("pair", "8.8.8.8", 5555, "123456"), { code: "invalid_endpoint" });
});

test("mobile status reports unavailable ADB without enabling device permissions", async () => {
  const controller = Android.createAndroidController({ adb: { isAvailable: () => false } });
  assert.deepEqual(await controller.getStatus(), {
    connected: false,
    available: false,
    devices: [],
    permissions: { control: false, screenCapture: false },
    capabilities: { control: false, screenCapture: false, wirelessSetup: false },
    message: "ADB غير مثبت أو غير موجود في PATH.",
  });
});
