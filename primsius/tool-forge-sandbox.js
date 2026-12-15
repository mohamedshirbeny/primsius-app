"use strict";

// The process half of the tool sandbox. One child process per run, a hard kill
// at the deadline, a capped heap, a stripped environment (no provider keys, no
// inherited HOME), a private temp directory, and Node's permission model where
// the runtime supports it. The child adds the in-process guards.

const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const CHILD_SCRIPT = path.join(__dirname, "tool-forge-sandbox-child.js");
const RESULT_MARKER = "__FORGE_RESULT__";
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MEMORY_MB = 96;

function permissionFlagsAvailable() {
  const flags = process.allowedNodeEnvironmentFlags;
  if (!flags) return null;
  if (flags.has("--permission")) return "--permission";
  if (flags.has("--experimental-permission")) return "--experimental-permission";
  return null;
}

function minimalEnvironment(home) {
  // Only what Node itself needs. Every provider key, token and path from the
  // server environment is dropped here rather than filtered out later.
  const env = { HOME: home, TMPDIR: home, NODE_ENV: "production" };
  if (process.env.PATH) env.PATH = process.env.PATH;
  return env;
}

function createSandboxDirectory() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "primsius-forge-run-"));
  fs.chmodSync(directory, 0o700);
  fs.copyFileSync(CHILD_SCRIPT, path.join(directory, "sandbox-child.js"));
  fs.chmodSync(path.join(directory, "sandbox-child.js"), 0o600);
  return directory;
}

function cleanup(directory) {
  try { fs.rmSync(directory, { recursive: true, force: true }); } catch { /* best effort */ }
}

function extractResult(stdout) {
  const lines = String(stdout || "").split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (!line.startsWith(RESULT_MARKER)) continue;
    try { return JSON.parse(line.slice(RESULT_MARKER.length)); } catch { return null; }
  }
  return null;
}

// job: { mode: "test" | "invoke", files: {name: content}, entry, testEntry, args, timeoutMs, memoryMb }
async function runSandbox(job) {
  const timeoutMs = Number.isSafeInteger(job.timeoutMs) ? job.timeoutMs : DEFAULT_TIMEOUT_MS;
  const memoryMb = Number.isSafeInteger(job.memoryMb) ? job.memoryMb : DEFAULT_MEMORY_MB;
  const directory = createSandboxDirectory();
  const startedAt = Date.now();
  try {
    for (const [name, content] of Object.entries(job.files || {})) {
      const target = path.join(directory, name);
      if (!target.startsWith(`${directory}${path.sep}`)) throw new Error("Sandbox file name escapes the sandbox directory.");
      fs.writeFileSync(target, content, { mode: 0o600 });
    }
    const jobFile = path.join(directory, "job.json");
    fs.writeFileSync(jobFile, JSON.stringify({
      dir: directory,
      mode: job.mode,
      entry: job.entry || "tool.js",
      testEntry: job.testEntry || "tool.test.js",
      args: job.args && typeof job.args === "object" && !Array.isArray(job.args) ? job.args : {},
    }), { mode: 0o600 });

    const permission = permissionFlagsAvailable();
    const args = [`--max-old-space-size=${memoryMb}`];
    if (permission) args.push(permission, `--allow-fs-read=${directory}`, `--allow-fs-write=${directory}`);
    args.push(path.join(directory, "sandbox-child.js"), jobFile);

    return await new Promise((resolve) => {
      const child = spawn(process.execPath, args, {
        cwd: directory,
        env: minimalEnvironment(directory),
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      let killedForMemory = false;
      const timer = setTimeout(() => {
        timedOut = true;
        try { child.kill("SIGKILL"); } catch {}
      }, timeoutMs);
      const stdoutLimit = 256 * 1024;
      child.stdout.on("data", (chunk) => {
        if (stdout.length < stdoutLimit) stdout += chunk.toString("utf8").slice(0, stdoutLimit);
      });
      child.stderr.on("data", (chunk) => {
        if (stderr.length < 16 * 1024) stderr += chunk.toString("utf8").slice(0, 16 * 1024);
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        resolve({ ok: false, timedOut, error: `تعذر تشغيل صندوق الاختبار: ${error.message}`, stderr, stdout, durationMs: Date.now() - startedAt, permissionModel: permission });
      });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        if (/heap out of memory|Allocation failed/i.test(stderr)) killedForMemory = true;
        const parsed = timedOut ? null : extractResult(stdout);
        if (timedOut) {
          resolve({
            ok: false,
            timedOut: true,
            error: `توقف التنفيذ بعد ${timeoutMs} مللي ثانية وأُنهي بالقوة.`,
            stderr: stderr.slice(0, 2000),
            durationMs: Date.now() - startedAt,
            permissionModel: permission,
          });
          return;
        }
        if (!parsed) {
          resolve({
            ok: false,
            timedOut: false,
            memoryExceeded: killedForMemory,
            error: killedForMemory
              ? `تجاوز التنفيذ حد الذاكرة ${memoryMb} ميجابايت وأُنهي.`
              : `انتهى التنفيذ بلا نتيجة صالحة (code=${code}, signal=${signal}).`,
            stderr: stderr.slice(0, 2000),
            durationMs: Date.now() - startedAt,
            permissionModel: permission,
          });
          return;
        }
        resolve({
          ...parsed,
          ok: parsed.ok === true,
          timedOut: false,
          memoryExceeded: killedForMemory,
          stderr: stderr.slice(0, 2000),
          durationMs: Date.now() - startedAt,
          permissionModel: permission,
        });
      });
    });
  } finally {
    cleanup(directory);
  }
}

module.exports = Object.freeze({
  RESULT_MARKER,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MEMORY_MB,
  permissionFlagsAvailable,
  runSandbox,
  createSandboxDirectory,
  cleanup,
  extractResult,
  randomRunId: () => crypto.randomBytes(8).toString("hex"),
});
