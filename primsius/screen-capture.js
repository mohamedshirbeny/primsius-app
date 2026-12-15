"use strict";

const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const MAX_SCREEN_CAPTURE_BYTES = 2 * 1024 * 1024;
const PROCESS_TIMEOUT_MS = 12_000;

function findExecutable(names, env = process.env, platform = process.platform) {
  const pathValue = env.PATH || env.Path || "";
  const directories = pathValue.split(path.delimiter).filter(Boolean);
  const extensions = platform === "win32"
    ? String(env.PATHEXT || ".EXE;.CMD;.BAT").split(";").filter(Boolean)
    : [""];
  for (const directory of directories) {
    for (const name of names) {
      const candidates = path.extname(name) ? [name] : extensions.map((extension) => `${name}${extension}`);
      for (const candidate of candidates) {
        const fullPath = path.join(directory, candidate);
        try {
          fsSync.accessSync(fullPath, fsSync.constants.X_OK);
          return fullPath;
        } catch {}
      }
    }
  }
  return null;
}

function detectCommand(platform, env, exists = findExecutable) {
  if (platform === "darwin") {
    const screencapture = exists(["screencapture"], env, platform) || (fsSync.existsSync("/usr/sbin/screencapture") ? "/usr/sbin/screencapture" : null);
    return screencapture ? { kind: "file", executable: screencapture, args: (output) => ["-t", "jpg", "-x", output], extension: ".jpg" } : null;
  }
  if (platform === "win32") {
    const powershell = exists(["powershell.exe", "pwsh.exe"], env, platform);
    return powershell ? { kind: "stdout", executable: powershell, args: () => ["-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", windowsCaptureScript()] } : null;
  }
  if (platform === "linux") {
    if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return null;
    if (env.WAYLAND_DISPLAY) {
      const grim = exists(["grim"], env, platform);
      if (grim) return { kind: "file", executable: grim, args: (output) => [output], extension: ".png" };
    }
    const gnome = exists(["gnome-screenshot"], env, platform);
    if (gnome) return { kind: "file", executable: gnome, args: (output) => ["--file", output], extension: ".png" };
    const scrot = exists(["scrot"], env, platform);
    if (scrot) return { kind: "file", executable: scrot, args: (output) => [output], extension: ".png" };
    const imagemagick = exists(["import"], env, platform);
    if (imagemagick) return { kind: "file", executable: imagemagick, args: (output) => ["-window", "root", output], extension: ".png" };
  }
  return null;
}

function windowsCaptureScript() {
  const script = String.raw`Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
$source = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
$sourceGraphics = [System.Drawing.Graphics]::FromImage($source)
$sourceGraphics.CopyFromScreen($bounds.X, $bounds.Y, 0, 0, $source.Size)
$scale = [Math]::Min(1.0, 1600.0 / $bounds.Width)
$width = [Math]::Max(1, [int][Math]::Round($bounds.Width * $scale))
$height = [Math]::Max(1, [int][Math]::Round($bounds.Height * $scale))
$target = New-Object System.Drawing.Bitmap($width, $height)
$graphics = [System.Drawing.Graphics]::FromImage($target)
$graphics.DrawImage($source, 0, 0, $width, $height)
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
$encoder = [System.Drawing.Imaging.Encoder]::Quality
$parameters = New-Object System.Drawing.Imaging.EncoderParameters(1)
$parameters.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter($encoder, [long]72)
$memory = New-Object System.IO.MemoryStream
$target.Save($memory, $codec, $parameters)
$bytes = $memory.ToArray()
[Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)
$memory.Dispose(); $graphics.Dispose(); $sourceGraphics.Dispose(); $target.Dispose(); $source.Dispose()`;
  return Buffer.from(script, "utf16le").toString("base64");
}

function runProcess(executable, args, options = {}) {
  const maxStdout = options.maxStdout || 512 * 1024;
  const maxStderr = options.maxStderr || 8 * 1024;
  const spawnProcess = options.spawn || spawn;
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnProcess(executable, args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      reject(error);
      return;
    }
    const stdout = [];
    const stderr = [];
    let stdoutSize = 0;
    let stderrSize = 0;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(Object.assign(new Error("انتهت مهلة التقاط الشاشة."), { code: "capture_timeout" }));
    }, options.timeoutMs || PROCESS_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => {
      stdoutSize += chunk.length;
      if (stdoutSize > maxStdout) {
        child.kill();
        finish(Object.assign(new Error("تجاوزت لقطة الشاشة الحد الآمن للحجم."), { code: "capture_too_large" }));
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      if (stderrSize >= maxStderr) return;
      const bounded = chunk.subarray(0, maxStderr - stderrSize);
      stderr.push(bounded);
      stderrSize += bounded.length;
    });
    child.once("error", (error) => finish(error));
    child.once("close", (code) => {
      if (settled) return;
      if (code !== 0) {
        const message = Buffer.concat(stderr).toString("utf8").trim();
        finish(Object.assign(new Error(message || "تعذر التقاط شاشة الكمبيوتر في هذه الجلسة."), { code: "capture_failed" }));
        return;
      }
      finish(null, { stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) });
    });
  });
}

function imageMimeType(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  return "";
}

function createScreenCapture(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const exists = options.findExecutable || findExecutable;
  const spawnProcess = options.spawn || spawn;
  const tempDirectory = options.tempDirectory || os.tmpdir();
  const command = () => detectCommand(platform, env, exists);

  async function capture() {
    const target = command();
    if (!target) throw Object.assign(new Error("التقاط الشاشة غير متاح على هذا الكمبيوتر أو في هذه الجلسة."), { code: "screen_capture_unavailable" });
    let image;
    if (target.kind === "stdout") {
      const result = await runProcess(target.executable, target.args(), { maxStdout: MAX_SCREEN_CAPTURE_BYTES, spawn: spawnProcess });
      image = result.stdout;
    } else {
      const directory = await fs.mkdtemp(path.join(tempDirectory, "primsius-screen-"));
      try {
        await fs.chmod(directory, 0o700);
        const output = path.join(directory, `capture${target.extension}`);
        await runProcess(target.executable, target.args(output), { maxStdout: 64 * 1024, spawn: spawnProcess });
        image = await fs.readFile(output);
      } finally {
        await fs.rm(directory, { recursive: true, force: true });
      }
    }
    if (image.length > MAX_SCREEN_CAPTURE_BYTES) throw Object.assign(new Error("لقطة الشاشة أكبر من الحد الآمن البالغ 2 ميجابايت."), { code: "capture_too_large" });
    const mimeType = imageMimeType(image);
    if (!mimeType) throw Object.assign(new Error("لم يُرجع نظام التشغيل صورة شاشة صالحة."), { code: "capture_invalid_image" });
    return { mimeType, data: image };
  }

  return { isAvailable: () => Boolean(command()), capture, constants: { MAX_SCREEN_CAPTURE_BYTES, PROCESS_TIMEOUT_MS } };
}

module.exports = { createScreenCapture, detectCommand, findExecutable, imageMimeType, windowsCaptureScript, constants: { MAX_SCREEN_CAPTURE_BYTES, PROCESS_TIMEOUT_MS } };
