"use strict";

// The installable shell: a manifest, an offline worker, one app page with three
// sections, and a decision log that keeps what was decided about a project.
// These assertions check what a phone would actually receive, not what the code
// intends to send.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { spawn } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const PUBLIC = path.join(ROOT, "public");

function pngSize(file) {
  const buffer = fs.readFileSync(path.join(PUBLIC, file));
  assert.equal(buffer.subarray(1, 4).toString("ascii"), "PNG", `${file} is a PNG`);
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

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

async function startServer(t) {
  const port = await freePort();
  const decisionsFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "primsius-dec-")), "decisions.json");
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      PRIMSIUS_DECISIONS_FILE: decisionsFile,
      GEMINI_API_KEY: "",
      DEEPSEEK_API_KEY: "",
    },
    stdio: "ignore",
  });
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && child.exitCode === null) {
    try { const response = await fetch(`${base}/api/ping`); if (response.ok) return { base, decisionsFile }; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("server did not start");
}

test("the manifest is installable and its icons are the size they claim", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC, "manifest.webmanifest"), "utf8"));
  assert.equal(manifest.start_url, "/app.html");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.dir, "rtl");
  assert.equal(manifest.lang, "ar");
  assert.match(manifest.name, /Primsius/);
  const sizes = manifest.icons.map((icon) => icon.sizes);
  assert.ok(sizes.includes("192x192"));
  assert.ok(sizes.includes("512x512"));
  assert.ok(manifest.icons.some((icon) => icon.purpose === "maskable"));
  assert.deepEqual(pngSize("icons/icon-192.png"), { width: 192, height: 192 });
  assert.deepEqual(pngSize("icons/icon-512.png"), { width: 512, height: 512 });
  assert.deepEqual(pngSize("icons/icon-512-maskable.png"), { width: 512, height: 512 });
  assert.deepEqual(pngSize("icons/apple-touch-icon.png"), { width: 180, height: 180 });
});

test("the offline worker caches the shell and answers an unreachable server in words", () => {
  const worker = fs.readFileSync(path.join(PUBLIC, "sw.js"), "utf8");
  assert.match(worker, /addEventListener\("install"/);
  assert.match(worker, /addEventListener\("activate"/);
  assert.match(worker, /addEventListener\("fetch"/);
  assert.match(worker, /"\/app\.html"/);
  assert.match(worker, /"\/offline\.html"/);
  assert.match(worker, /"\/offline\.js"/);
  assert.match(worker, /لا اتصال ببرنامج Primsius/);
  // Every precached file has to exist, or install fails and the app is never offline-ready.
  const listed = [...worker.matchAll(/^\s+"(\/[^"]+)",$/gm)].map((match) => match[1]);
  assert.ok(listed.length >= 10);
  for (const entry of listed) {
    assert.ok(fs.existsSync(path.join(PUBLIC, entry)), `precached file exists: ${entry}`);
  }
});

test("the offline page says what happened and carries no inline script", () => {
  const html = fs.readFileSync(path.join(PUBLIC, "offline.html"), "utf8");
  assert.match(html, /لا اتصال ببرنامج Primsius على حاسوبك/);
  assert.match(html, /البيانات كلها هناك/);
  assert.match(html, /src="\/offline\.js"/);
  assert.doesNotMatch(html, /<script>/);
});

test("one app page holds the office, the board and the projects with one navigation", () => {
  const html = fs.readFileSync(path.join(PUBLIC, "app.html"), "utf8");
  assert.match(html, /dir="rtl"/);
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /rel="manifest"/);
  assert.match(html, /apple-mobile-web-app-capable/);
  for (const view of ["office", "board", "project"]) {
    assert.match(html, new RegExp(`data-view="${view}"`), `section ${view}`);
  }
  assert.match(html, /class="app-nav"/);
  assert.equal((html.match(/data-nav="/g) || []).length, 3);
  for (const script of ["/pwa.js", "/office.js", "/board.js", "/app-shell.js"]) {
    assert.match(html, new RegExp(`src="${script.replace(".", "\\.")}"`), script);
  }
  assert.doesNotMatch(html, /<script>/, "no inline script: the CSP forbids it");
});

test("the server serves the manifest, the worker with its scope, and a reachable ping", async (t) => {
  const { base } = await startServer(t);
  const manifest = await fetch(`${base}/manifest.webmanifest`);
  assert.equal(manifest.status, 200);
  assert.match(manifest.headers.get("content-type"), /application\/manifest\+json/);

  const worker = await fetch(`${base}/sw.js`);
  assert.equal(worker.status, 200);
  assert.equal(worker.headers.get("service-worker-allowed"), "/");

  const ping = await (await fetch(`${base}/api/ping`)).json();
  assert.equal(ping.ok, true);

  const app = await fetch(`${base}/app.html`);
  assert.equal(app.status, 200);
  assert.match(await app.text(), /بريميسيوس/);
});

test("a decision that names a project is written next to it", async (t) => {
  const { base, decisionsFile } = await startServer(t);

  const empty = await (await fetch(`${base}/api/projects/dr-shark/decisions`)).json();
  assert.deepEqual(empty.decisions, []);

  const response = await fetch(`${base}/api/board/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ decision: "هل أخفض سعر العبوة إلى ٢٠ جنيهًا؟", panel: { discipline: "pricing" }, projectId: "dr-shark" }),
  });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.ok(payload.savedDecision);
  assert.equal(payload.savedDecision.projectId, "dr-shark");

  const stored = await (await fetch(`${base}/api/projects/dr-shark/decisions`)).json();
  assert.equal(stored.decisions.length, 1);
  assert.match(stored.decisions[0].question, /٢٠ جنيهًا/);
  assert.equal(stored.decisions[0].counts.go + stored.decisions[0].counts.wait + stored.decisions[0].counts.no + stored.decisions[0].counts.outOfLens, stored.decisions[0].seats);
  assert.ok(fs.existsSync(decisionsFile));

  const other = await (await fetch(`${base}/api/projects/tentel/decisions`)).json();
  assert.equal(other.decisions.length, 0, "a decision stays with its own project");

  const unknown = await fetch(`${base}/api/projects/nope/decisions`);
  assert.equal(unknown.status, 404);
});

test("a decision without a project is not logged against one", async (t) => {
  const { base } = await startServer(t);
  const response = await fetch(`${base}/api/board/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ decision: "هل أوظّف شخصًا للتعبئة؟", panel: { discipline: "operations" } }),
  });
  const payload = await response.json();
  assert.equal(payload.savedDecision, null);
});
