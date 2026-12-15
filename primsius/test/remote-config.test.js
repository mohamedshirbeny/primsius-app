"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const path = require("node:path");

function runServer(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
      cwd: path.join(__dirname, ".."),
      env: { ...process.env, PORT: "5116", PRIMSIUS_REMOTE_ACCESS: "1", PRIMSIUS_TLS_CERT: "", PRIMSIUS_TLS_KEY: "", GEMINI_API_KEY: "", DEEPSEEK_API_KEY: "", ...env },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("exit", (code) => resolve({ code, stderr }));
  });
}

test("remote mode refuses a public bind address", async () => {
  const result = await runServer({ HOST: "8.8.8.8", PRIMSIUS_ALLOWED_HOSTS: "8.8.8.8" });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /specific private IPv4 address/);
});

test("remote mode refuses to start without TLS certificate and key", async () => {
  const result = await runServer({ HOST: "192.168.1.77", PRIMSIUS_ALLOWED_HOSTS: "192.168.1.77" });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /requires PRIMSIUS_TLS_CERT and PRIMSIUS_TLS_KEY/);
});
