"use strict";

// The advisory board has to be reachable the same way the other business tools
// are: a POST from the app itself, refusing a foreign Origin, returning the
// matrix as JSON and the same report as an Arabic RTL PDF.

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const net = require("node:net");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const DECISION = "هل يدخل Dr. Shark في اختبار ٥٠٠ عبوة معبأة يدويًا الآن أم ينتظر؟";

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
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      PRIMSIUS_DECISIONS_FILE: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "primsius-bapi-")), "decisions.json"),
      GEMINI_API_KEY: "",
      DEEPSEEK_API_KEY: "",
    },
    stdio: "ignore",
  });
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && child.exitCode === null) {
    try { const response = await fetch(`${base}/api/providers`); if (response.ok) return { base }; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("Board API test server did not start.");
}

const context = { retailPrice: 25, packagingCost: 4, unitCost: null, reversible: true, product: "عبوة ٣٥ جرام", channel: "retail", customer: "مستهلك نهائي" };

test("POST /api/board/decide returns every seat and the settling question", async (t) => {
  const { base } = await startServer(t);
  const response = await fetch(`${base}/api/board/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ decision: DECISION, context }),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.result.reads.length >= 8);
  assert.ok(body.result.settlingQuestion.length > 0);
  assert.ok(body.result.missingNumber.length > 0);
  assert.ok(body.report.sections.some((section) => section.heading.includes("يتفقون")));
});

test("POST /api/board/decide.pdf returns a PDF that keeps the matrix and page numbers", async (t) => {
  const { base } = await startServer(t);
  const response = await fetch(`${base}/api/board/decide.pdf`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ decision: DECISION, context }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/pdf");
  const pdf = Buffer.from(await response.arrayBuffer());
  assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  const raw = pdf.toString("latin1");
  assert.match(raw, /\/Type \/Page /);
  assert.ok(pdf.length > 8000, "the report carries the matrix, not a stub");
});

test("the board refuses a foreign Origin and an empty decision", async (t) => {
  const { base } = await startServer(t);
  const foreign = await fetch(`${base}/api/board/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://attacker.example" },
    body: JSON.stringify({ decision: DECISION, context }),
  });
  assert.equal(foreign.status, 403);
  const empty = await fetch(`${base}/api/board/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ decision: "   ", context }),
  });
  assert.equal(empty.status, 400);
});

test("GET /api/board/index groups seats by discipline with counts", async (t) => {
  const { base } = await startServer(t);
  const response = await fetch(`${base}/api/board/index`);
  assert.equal(response.status, 200);
  const index = await response.json();
  assert.equal(index.disciplines.length, 13);
  assert.ok(index.live >= 60);
  assert.ok(index.pending.length >= 1);
  for (const discipline of index.disciplines) assert.equal(discipline.count, discipline.seats.length);
});

test("a panel request convenes one discipline, and the PDF names it", async (t) => {
  const { base } = await startServer(t);
  const response = await fetch(`${base}/api/board/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ decision: DECISION, context, panel: { discipline: "finance" } }),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.result.reads.length > 0);
  assert.ok(body.result.reads.every((read) => read.discipline === "finance"));
  assert.match(body.result.panel.label, /التمويل/);
  assert.ok(body.disciplineLabels.finance);
  const pdf = await fetch(`${base}/api/board/decide.pdf`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ decision: DECISION, context, panel: { discipline: "finance" } }),
  });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
});

test("a default decision does not convene every seat, and the page is served", async (t) => {
  const { base } = await startServer(t);
  const response = await fetch(`${base}/api/board/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ decision: DECISION, context }),
  });
  const body = await response.json();
  const index = await (await fetch(`${base}/api/board/index`)).json();
  assert.ok(body.result.reads.length < index.live, "no silent full board");
  assert.equal(new Set(body.result.reads.map((read) => read.discipline)).size, 1);
  const page = await fetch(`${base}/board.html`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /مجلس المستشارين/);
  assert.match(html, /dir="rtl"/);
});

test("the compliance checklist is served apart from the board", async (t) => {
  const { base } = await startServer(t);
  const json = await fetch(`${base}/api/compliance/checklist`);
  assert.equal(json.status, 200);
  const data = await json.json();
  assert.ok(data.items.length >= 3);
  assert.ok(data.gaps.length >= 1);
  const md = await fetch(`${base}/api/compliance/checklist.md`);
  assert.equal(md.status, 200);
  assert.match(await md.text(), /قائمة تحقق/);
});

test("the office page and its data are served, and a project decision reads the project", async (t) => {
  const { base } = await startServer(t);
  const page = await fetch(`${base}/office.html`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /المكتب الافتراضي/);

  const projects = await (await fetch(`${base}/api/projects`)).json();
  assert.equal(projects.projects.length, 4);

  const facts = await (await fetch(`${base}/api/projects/dr-shark`)).json();
  assert.ok(facts.facts.length >= 5);
  assert.ok(facts.missing.length >= 1);

  const lens = await (await fetch(`${base}/api/board/lens?id=porter`)).json();
  assert.equal(lens.name, "Michael Porter");

  const response = await fetch(`${base}/api/board/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ decision: "هل أبدأ اختبار Dr. Shark الآن؟", panel: { discipline: "pricing" } }),
  });
  const body = await response.json();
  assert.equal(body.result.project.project.id, "dr-shark");
  assert.ok(body.result.project.facts.length >= 5);
});
