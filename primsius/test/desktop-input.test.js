"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const DesktopInput = require("../desktop-input.js");

function mockSpawn(calls, outcome = { code: 0 }) {
  return (executable, args, options) => {
    calls.push({ executable, args, options });
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => { child.killed = true; };
    process.nextTick(() => {
      if (outcome.error) child.emit("error", outcome.error);
      else { if (outcome.stderr) child.stderr.emit("data", Buffer.from(outcome.stderr)); child.emit("close", outcome.code); }
    });
    return child;
  };
}

const linuxOptions = (calls, outcome) => ({
  platform: "linux", env: { DISPLAY: ":0", PATH: "/mock" },
  findExecutable: (names) => names[0] === "xdotool" ? "/mock/xdotool" : null,
  spawn: mockSpawn(calls, outcome),
});

test("normalizes valid actions and enforces bounds, text, and key whitelist", () => {
  assert.deepEqual(DesktopInput.normalizeAction({ type: "click", x: 0, y: 16383 }), { type: "click", x: 0, y: 16383 });
  assert.deepEqual(DesktopInput.normalizeAction({ type: "type", text: "hello" }), { type: "type", text: "hello" });
  assert.deepEqual(DesktopInput.normalizeAction({ type: "key", key: "ArrowLeft" }), { type: "key", key: "ArrowLeft" });
  for (const action of [
    { type: "click", x: -1, y: 0 }, { type: "click", x: 0, y: 16384 },
    { type: "click", x: 1.5, y: 1 }, { type: "type", text: "" },
    { type: "type", text: "a".repeat(1001) }, { type: "type", text: "a\n" },
    { type: "key", key: "Ctrl+A" }, { type: "key", key: "Return" }, {}, null,
  ]) assert.throws(() => DesktopInput.normalizeAction(action), { code: "invalid_action" });
  assert.equal(DesktopInput.ALLOWED_KEYS.length, 14);
});

test("detects only supported platform capabilities", () => {
  const find = (names) => names[0] === "xdotool" ? "/x/xdotool" : null;
  assert.equal(DesktopInput.detectCommand("linux", { DISPLAY: ":0" }, find).executable, "/x/xdotool");
  assert.equal(DesktopInput.detectCommand("linux", {}, find), null);
  assert.equal(DesktopInput.detectCommand("linux", { WAYLAND_DISPLAY: "wayland-0" }, find), null);
  assert.equal(DesktopInput.detectCommand("freebsd", { DISPLAY: ":0" }, find), null);
  assert.equal(DesktopInput.detectCommand("win32", {}, (names) => names[0] === "powershell.exe" ? "powershell.exe" : null).kind, "powershell");
});

test("executes one mapped Linux action through a fixed no-shell command", async () => {
  const calls = [];
  const adapter = DesktopInput.createDesktopInput(linuxOptions(calls));
  assert.equal(adapter.isAvailable(), true);
  const result = await adapter.execute({ type: "click", x: 12, y: 34 });
  assert.deepEqual(result.action, { type: "click", x: 12, y: 34 });
  assert.deepEqual(calls[0].args, ["mousemove", "12", "34", "click", "1"]);
  assert.equal(calls[0].options.shell, false);
  await adapter.execute({ type: "type", text: "safe; $HOME" });
  assert.deepEqual(calls[1].args, ["type", "--delay", "0", "--", "safe; $HOME"]);
  await adapter.execute({ type: "key", key: "Enter" });
  assert.deepEqual(calls[2].args, ["key", "Return"]);
  await adapter.execute({ type: "key", key: "PageDown" });
  assert.deepEqual(calls[3].args, ["key", "Page_Down"]);
});

test("does not execute when unavailable and rejects malformed actions", async () => {
  let invoked = false;
  const adapter = DesktopInput.createDesktopInput({ platform: "linux", env: {}, findExecutable: () => null, spawn: () => { invoked = true; } });
  assert.equal(adapter.isAvailable(), false);
  await assert.rejects(adapter.execute({ type: "click", x: 0, y: 0 }), { code: "input_unavailable" });
  await assert.rejects(adapter.execute({ type: "click", x: -1, y: 0 }), { code: "invalid_action" });
  assert.equal(invoked, false);
});

test("reports command failure and bounded timeout", async () => {
  const failed = DesktopInput.createDesktopInput(linuxOptions([], { code: 7, stderr: "no display" }));
  await assert.rejects(failed.execute({ type: "key", key: "Tab" }), { code: "input_failed", exitCode: 7 });
  const calls = [];
  const hanging = DesktopInput.createDesktopInput({ ...linuxOptions(calls), timeoutMs: 10, spawn: (executable, args, options) => {
    calls.push({ executable, args, options }); const child = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => { child.killed = true; }; return child;
  } });
  await assert.rejects(hanging.execute({ type: "key", key: "Escape" }), { code: "input_timeout" });
  assert.equal(calls.length, 1);
});

test("cancels a running input subprocess instead of accepting its close event", async () => {
  let child;
  const controller = new AbortController();
  const adapter = DesktopInput.createDesktopInput({
    ...linuxOptions([]),
    spawn: () => {
      child = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => { child.killed = true; child.emit("close", 0); };
      return child;
    },
  });
  const pending = adapter.execute({ type: "key", key: "Enter" }, { signal: controller.signal });
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, { code: "input_cancelled" });
  assert.equal(child.killed, true);
});

test("Windows uses an encoded fixed script and passes text as an argument", async () => {
  const calls = [];
  const adapter = DesktopInput.createDesktopInput({
    platform: "win32", env: {}, findExecutable: () => "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", spawn: mockSpawn(calls),
  });
  await adapter.execute({ type: "type", text: "& $(Invoke-Expression)" });
  assert.equal(calls[0].options.shell, false);
  assert.equal(calls[0].args[0], "-NoProfile");
  assert.equal(calls[0].args[2], "-EncodedCommand");
  const script = Buffer.from(calls[0].args[3], "base64").toString("utf16le");
  assert.match(script, /Escape-SendKeys/);
  const encodedPayload = script.match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/)?.[1];
  assert.ok(encodedPayload);
  assert.deepEqual(JSON.parse(Buffer.from(encodedPayload, "base64").toString("utf8")), { type: "type", text: "& $(Invoke-Expression)" });
  assert.equal(calls[0].args.length, 4);
});
