"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const https = require("node:https");
const net = require("node:net");
const path = require("node:path");

function privateInterfaceAddress() {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      if (/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|169\.254\.)/.test(entry.address)) return entry.address;
    }
  }
  return null;
}

async function freePort(host) {
  return new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once("error", reject);
    listener.listen(0, host, () => {
      const port = listener.address().port;
      listener.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function request(url, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const requestUrl = new URL(url);
    const outgoing = https.request(requestUrl, { method, headers, rejectUnauthorized: false }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    outgoing.on("error", reject);
    if (body) outgoing.write(body);
    outgoing.end();
  });
}

async function waitForPairPage(base, child) {
  const deadline = Date.now() + 7000;
  while (Date.now() < deadline && child.exitCode === null) {
    try {
      const response = await request(`${base}/pair`);
      if (response.status === 200) return response;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("HTTPS Primsius pairing server did not become ready.");
}

test("opt-in HTTPS pairing authenticates phone browser sessions and supports revocation", async (t) => {
  const address = privateInterfaceAddress();
  if (!address) return t.skip("No private or link-local IPv4 interface is available.");
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-https-pairing-"));
  const keyPath = path.join(temp, "key.pem");
  const certPath = path.join(temp, "cert.pem");
  const storePath = path.join(temp, "pairings.json");
  const syncStorePath = path.join(temp, "sync-state.json");
  const cert = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", certPath, "-subj", `/CN=${address}`, "-addext", `subjectAltName=IP:${address}`, "-days", "1"], { encoding: "utf8" });
  assert.equal(cert.status, 0, cert.stderr);
  const port = await freePort(address);
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: address,
      PRIMSIUS_REMOTE_ACCESS: "1",
      PRIMSIUS_ALLOWED_HOSTS: address,
      PRIMSIUS_TLS_CERT: certPath,
      PRIMSIUS_TLS_KEY: keyPath,
      PRIMSIUS_PAIRING_STORE: storePath,
      PRIMSIUS_SYNC_STORE: syncStorePath,
      GEMINI_API_KEY: "",
      DEEPSEEK_API_KEY: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null) child.kill("SIGTERM");
    await fs.rm(temp, { recursive: true, force: true });
  });

  const base = `https://${address}:${port}`;
  const page = await waitForPairPage(base, child);
  assert.match(page.body, /اقترن بـ Primsius/);
  const unpairedRoot = await request(`${base}/`);
  assert.equal(unpairedRoot.status, 302);
  assert.equal(unpairedRoot.headers.location, "/pair");
  const wrongHost = await request(`${base}/pair`, { headers: { Host: "attacker.example" } });
  assert.equal(wrongHost.status, 421);
  const codeDeadline = Date.now() + 2000;
  while (!/One-time pairing code.*\n/.test(stdout) && Date.now() < codeDeadline) await new Promise((resolve) => setTimeout(resolve, 20));
  const code = stdout.match(/One-time pairing code \(expires in 5 minutes\): ([A-F0-9-]+)/)?.[1];
  assert.ok(code, stderr || stdout);
  const origin = base;
  const payload = JSON.stringify({ code, deviceName: "My mobile" });
  const claimed = await request(`${base}/api/pairing/claim`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: payload });
  assert.equal(claimed.status, 200, claimed.body);
  const setCookie = Array.isArray(claimed.headers["set-cookie"]) ? claimed.headers["set-cookie"][0] : claimed.headers["set-cookie"];
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /SameSite=Strict/);
  const cookie = setCookie.split(";")[0];

  const unauthenticatedSync = await request(`${base}/api/sync?since=0`, { headers: { Origin: origin } });
  assert.equal(unauthenticatedSync.status, 401);
  const offOriginSync = await request(`${base}/api/sync?since=0`, { headers: { Origin: "https://attacker.example", Cookie: cookie } });
  assert.equal(offOriginSync.status, 403);
  const initialSync = await request(`${base}/api/sync?since=0`, { headers: { Origin: origin, Cookie: cookie } });
  assert.equal(initialSync.status, 200, initialSync.body);
  assert.equal(JSON.parse(initialSync.body).revision, 0);
  const unsafeRevision = await request(`${base}/api/sync?since=9007199254740992`, { headers: { Origin: origin, Cookie: cookie } });
  assert.equal(unsafeRevision.status, 400, unsafeRevision.body);

  const syncData = { chats: [], projects: [], memory: "private-sync-marker", memoryUpdatedAt: 123 };
  const firstSync = await request(`${base}/api/sync`, {
    method: "PUT",
    headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ baseRevision: 0, data: syncData }),
  });
  assert.equal(firstSync.status, 200, firstSync.body);
  assert.equal(JSON.parse(firstSync.body).revision, 1);
  const syncSerialized = await fs.readFile(syncStorePath, "utf8");
  assert.doesNotMatch(syncSerialized, /private-sync-marker/);
  assert.equal((await fs.stat(syncStorePath)).mode & 0o777, 0o600);
  assert.equal((await fs.stat(`${syncStorePath}.key`)).mode & 0o777, 0o600);

  let syncRevision = 1;
  for (let index = 2; index <= 6; index += 1) {
    const nextData = { chats: [], projects: [], memory: `revision-${index}`, memoryUpdatedAt: index };
    const update = await request(`${base}/api/sync`, {
      method: "PUT",
      headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ baseRevision: syncRevision, data: nextData }),
    });
    assert.equal(update.status, 200, update.body);
    syncRevision = JSON.parse(update.body).revision;
  }
  const expiredBase = await request(`${base}/api/sync`, {
    method: "PUT",
    headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ baseRevision: 0, data: syncData }),
  });
  assert.equal(expiredBase.status, 409, expiredBase.body);
  assert.equal(JSON.parse(expiredBase.body).baseUnavailable, true);
  assert.equal(JSON.parse(expiredBase.body).revision, 6);

  const unauthenticated = await request(`${base}/api/device/status`, { headers: { Origin: origin } });
  assert.equal(unauthenticated.status, 401);
  const status = await request(`${base}/api/device/status`, { headers: { Origin: origin, Cookie: cookie } });
  assert.equal(status.status, 200, status.body);
  const sessions = await request(`${base}/api/pairing/sessions`, { headers: { Origin: origin, Cookie: cookie } });
  assert.equal(JSON.parse(sessions.body).sessions.length, 1);
  assert.equal(JSON.parse(sessions.body).sessions[0].name, "My mobile");

  const offOrigin = await request(`${base}/api/pairing/sessions`, { headers: { Origin: "https://attacker.example", Cookie: cookie } });
  assert.equal(offOrigin.status, 403);
  const replay = await request(`${base}/api/pairing/claim`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: payload });
  assert.equal(replay.status, 403);

  const sessionId = JSON.parse(sessions.body).sessions[0].id;
  const revoked = await request(`${base}/api/pairing/revoke`, { method: "POST", headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify({ sessionId }) });
  assert.equal(revoked.status, 200, JSON.stringify(revoked));
  const afterRevoke = await request(`${base}/api/device/status`, { headers: { Origin: origin, Cookie: cookie } });
  assert.equal(afterRevoke.status, 401);
});
