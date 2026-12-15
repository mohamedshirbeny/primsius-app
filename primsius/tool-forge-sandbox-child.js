"use strict";

// Runs inside the sandboxed child process, never in the server. It loads one
// generated tool, optionally its test fixture, and reports a single JSON line.
//
// The guards below are the in-process half of the sandbox (the parent supplies
// the other half: a separate process, a memory cap, a hard kill, a stripped
// environment and a private temp directory). They are layered on purpose:
// generated code is model-written, so nothing here is trusted to behave.
//
// What the guards do:
//   - no network module can be required (net, tls, http, https, http2, dgram,
//     dns, undici, WebSocket/EventSource/fetch);
//   - no process spawning, workers, inspector or native addons;
//   - filesystem access is limited to the sandbox directory;
//   - the process environment carries no provider keys.
// A determined program could still try to escape through internals; the
// permission model flag the parent adds where Node supports it closes the fs and
// child-process routes at the runtime level. This is defense in depth, not a
// kernel jail, and the forge never runs generated code in the server process.

const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

const jobPath = process.argv[2];
const job = JSON.parse(fs.readFileSync(jobPath, "utf8"));
const sandboxRoot = path.resolve(job.dir);
const violations = [];

function violation(kind, detail) {
  const error = new Error(`sandbox violation (${kind}): ${detail}`);
  error.code = "FORGE_SANDBOX_VIOLATION";
  violations.push({ kind, detail: String(detail).slice(0, 300) });
  return error;
}

const BLOCKED_MODULES = new Set([
  "net", "tls", "http", "https", "http2", "dgram", "dns", "dns/promises", "undici",
  "child_process", "cluster", "worker_threads", "inspector", "inspector/promises",
  "vm", "repl", "node:net", "node:tls", "node:http", "node:https", "node:http2",
  "node:dgram", "node:dns", "node:child_process", "node:worker_threads", "node:inspector",
]);

function insideSandbox(target) {
  const resolved = path.resolve(sandboxRoot, String(target));
  return resolved === sandboxRoot || resolved.startsWith(`${sandboxRoot}${path.sep}`);
}

const FS_PATH_ARGUMENTS = new Set([
  "readFile", "readFileSync", "writeFile", "writeFileSync", "appendFile", "appendFileSync",
  "open", "openSync", "readdir", "readdirSync", "mkdir", "mkdirSync", "rm", "rmSync",
  "unlink", "unlinkSync", "stat", "statSync", "lstat", "lstatSync", "access", "accessSync",
  "copyFile", "copyFileSync", "rename", "renameSync", "createReadStream", "createWriteStream",
  "truncate", "truncateSync", "chmod", "chmodSync", "realpath", "realpathSync", "opendir",
  "opendirSync", "watch", "watchFile", "utimes", "utimesSync",
]);

function guardFileSystem() {
  for (const name of Object.keys(fs)) {
    const original = fs[name];
    if (typeof original !== "function" || !FS_PATH_ARGUMENTS.has(name)) continue;
    fs[name] = function guarded(...args) {
      if (args.length && typeof args[0] === "string" && !insideSandbox(args[0])) {
        throw violation("filesystem", `${name} outside the sandbox: ${args[0]}`);
      }
      return original.apply(this, args);
    };
  }
  const promises = fs.promises;
  if (promises && typeof promises === "object") {
    for (const name of Object.keys(promises)) {
      const original = promises[name];
      if (typeof original !== "function" || !FS_PATH_ARGUMENTS.has(name)) continue;
      promises[name] = function guarded(...args) {
        if (args.length && typeof args[0] === "string" && !insideSandbox(args[0])) {
          throw violation("filesystem", `fs.promises.${name} outside the sandbox: ${args[0]}`);
        }
        return original.apply(this, args);
      };
    }
  }
}

function guardModules() {
  const originalLoad = Module._load;
  Module._load = function guardedLoad(request, parent, isMain) {
    const bare = String(request).replace(/^node:/, "");
    if (BLOCKED_MODULES.has(request) || BLOCKED_MODULES.has(bare)) {
      throw violation("module", `blocked module ${bare}`);
    }
    if (bare === "fs" || bare.startsWith("fs/")) {
      const loaded = originalLoad.apply(this, arguments);
      return loaded;
    }
    return originalLoad.apply(this, arguments);
  };
  process.binding = () => { throw violation("process", "process.binding is not available in the sandbox"); };
  process.dlopen = () => { throw violation("process", "native addons are not available in the sandbox"); };
  globalThis.fetch = () => { throw violation("network", "fetch is not available in the sandbox"); };
  for (const name of ["WebSocket", "EventSource", "XMLHttpRequest"]) {
    if (name in globalThis) {
      try { delete globalThis[name]; } catch { globalThis[name] = undefined; }
    }
  }
}

function loadTool(entry) {
  const modulePath = path.resolve(sandboxRoot, entry);
  if (!insideSandbox(modulePath)) throw violation("filesystem", `entry outside the sandbox: ${entry}`);
  const tool = require(modulePath);
  if (!tool || typeof tool !== "object") throw new Error("The tool module must export an object.");
  if (typeof tool.run !== "function") throw new Error("The tool module must export a run(args) function.");
  if (typeof tool.id !== "string" || !/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/.test(tool.id)) {
    throw new Error("The tool module must export a lowercase id such as text.word_count.");
  }
  if (typeof tool.description !== "string" || !tool.description.trim()) throw new Error("The tool module must export a description.");
  return tool;
}

function deepEqual(actual, expected) {
  if (actual === expected) return true;
  if (typeof actual !== typeof expected || actual === null || expected === null) return false;
  if (typeof actual !== "object") return false;
  if (Array.isArray(actual) !== Array.isArray(expected)) return false;
  const actualKeys = Object.keys(actual).sort();
  const expectedKeys = Object.keys(expected).sort();
  if (actualKeys.length !== expectedKeys.length) return false;
  for (let index = 0; index < actualKeys.length; index += 1) {
    if (actualKeys[index] !== expectedKeys[index]) return false;
    if (!deepEqual(actual[actualKeys[index]], expected[expectedKeys[index]])) return false;
  }
  return true;
}

async function runCases(tool, fixture) {
  const cases = Array.isArray(fixture) ? fixture : fixture?.cases;
  if (!Array.isArray(cases) || cases.length === 0) throw new Error("The test fixture must export a non-empty cases array.");
  if (cases.length > 20) throw new Error("The test fixture may not exceed 20 cases.");
  const results = [];
  for (const [index, testCase] of cases.entries()) {
    const name = typeof testCase?.name === "string" ? testCase.name.slice(0, 120) : `case ${index + 1}`;
    try {
      if (!testCase || typeof testCase !== "object" || Array.isArray(testCase)) throw new Error("Each case must be an object.");
      const output = await tool.run(testCase.args === undefined ? {} : testCase.args, { sandbox: true });
      if (testCase.expectError === true) {
        results.push({ name, pass: false, error: "expected the tool to throw, but it returned" });
        continue;
      }
      if (testCase.expect !== undefined && !deepEqual(output, testCase.expect)) {
        results.push({ name, pass: false, error: `expected ${JSON.stringify(testCase.expect)}, got ${JSON.stringify(output)}`.slice(0, 400) });
        continue;
      }
      const serialized = JSON.stringify(output === undefined ? null : output);
      if (serialized.length > 20000) {
        results.push({ name, pass: false, error: "returned value is too large" });
        continue;
      }
      results.push({ name, pass: true });
    } catch (error) {
      if (error && error.code === "FORGE_SANDBOX_VIOLATION") throw error;
      if (testCase && testCase.expectError === true) {
        results.push({ name, pass: true, threw: true });
        continue;
      }
      results.push({ name, pass: false, error: String(error && error.message ? error.message : error).slice(0, 400) });
    }
  }
  return results;
}

async function main() {
  guardModules();
  guardFileSystem();
  const tool = loadTool(job.entry || "tool.js");
  if (job.mode === "invoke") {
    const args = job.args && typeof job.args === "object" && !Array.isArray(job.args) ? job.args : {};
    const result = await tool.run(args, { sandbox: true });
    const serialized = JSON.stringify(result === undefined ? null : result);
    if (serialized.length > 20000) throw new Error("The tool returned more than 20000 bytes of JSON.");
    return { ok: true, toolId: tool.id, result: JSON.parse(serialized) };
  }
  const fixture = require(path.resolve(sandboxRoot, job.testEntry || "tool.test.js"));
  const cases = await runCases(tool, fixture);
  const passed = cases.every((item) => item.pass);
  return { ok: passed, toolId: tool.id, description: tool.description, cases };
}

main().then((result) => {
  process.stdout.write(`\n__FORGE_RESULT__${JSON.stringify({ ...result, violations })}\n`);
  process.exitCode = 0;
}).catch((error) => {
  process.stdout.write(`\n__FORGE_RESULT__${JSON.stringify({
    ok: false,
    error: String(error && error.message ? error.message : error).slice(0, 600),
    violations,
  })}\n`);
  process.exitCode = 0;
});
