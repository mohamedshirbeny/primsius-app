"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ScreenCapture = require("../screen-capture.js");

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function mockCaptureProcess(image, calls) {
  return (executable, args, options) => {
    calls.push({ executable, args, options });
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    process.nextTick(() => {
      const outputPath = args[0] === "--file" ? args[1] : args[0];
      fsSync.writeFileSync(outputPath, image);
      child.stdout.end();
      child.stderr.end();
      child.emit("close", 0);
    });
    return child;
  };
}

test("screen capture capability requires a supported host command and a desktop session", () => {
  const find = (names) => names[0] === "grim" ? "/mock/grim" : null;
  assert.equal(ScreenCapture.detectCommand("linux", { PATH: "", WAYLAND_DISPLAY: "wayland-0" }, find)?.executable, "/mock/grim");
  assert.equal(ScreenCapture.detectCommand("linux", { PATH: "" }, find), null);
  assert.equal(ScreenCapture.detectCommand("freebsd", { PATH: "" }, find), null);
  assert.equal(ScreenCapture.imageMimeType(PNG_SIGNATURE), "image/png");
  assert.equal(ScreenCapture.imageMimeType(Buffer.from([1, 2, 3])), "");
});

test("capture uses a fixed no-shell command, validates the image, and removes its private temporary directory", async (t) => {
  const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-capture-test-"));
  t.after(() => fs.rm(tempDirectory, { recursive: true, force: true }));
  const calls = [];
  const adapter = ScreenCapture.createScreenCapture({
    platform: "linux",
    env: { PATH: "", WAYLAND_DISPLAY: "wayland-0" },
    findExecutable: (names) => names[0] === "grim" ? "/mock/grim" : null,
    spawn: mockCaptureProcess(PNG_SIGNATURE, calls),
    tempDirectory,
  });

  assert.equal(adapter.isAvailable(), true);
  const result = await adapter.capture();
  assert.equal(result.mimeType, "image/png");
  assert.deepEqual(result.data, PNG_SIGNATURE);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].executable, "/mock/grim");
  assert.equal(calls[0].options.shell, false);
  assert.equal((await fs.readdir(tempDirectory)).length, 0);
});

test("capture rejects oversized images and cleans up temporary data", async (t) => {
  const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-capture-limit-"));
  t.after(() => fs.rm(tempDirectory, { recursive: true, force: true }));
  const image = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(ScreenCapture.constants.MAX_SCREEN_CAPTURE_BYTES)]);
  const adapter = ScreenCapture.createScreenCapture({
    platform: "linux",
    env: { PATH: "", DISPLAY: ":0" },
    findExecutable: (names) => names[0] === "gnome-screenshot" ? "/mock/gnome-screenshot" : null,
    spawn: mockCaptureProcess(image, []),
    tempDirectory,
  });

  await assert.rejects(adapter.capture(), { code: "capture_too_large" });
  assert.equal((await fs.readdir(tempDirectory)).length, 0);
});

test("Windows capture command is PowerShell encoded and does not invoke a shell", () => {
  const command = ScreenCapture.detectCommand("win32", { PATH: "", PATHEXT: ".EXE" }, (names) => names[0] === "powershell.exe" ? "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" : null);
  assert.equal(command.executable, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  const script = Buffer.from(command.args().at(-1), "base64").toString("utf16le");
  assert.match(script, /OpenStandardOutput/);
  assert.match(script, /image\/jpeg/);
  assert.doesNotMatch(script, /Invoke-Expression|Start-Process/);
});
