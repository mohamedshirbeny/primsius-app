"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const {
  DEFAULT_DATABASE_SCHEMA,
  MAX_CHECKPOINTS_PER_PROJECT,
  MAX_PROJECT_CONTEXT_CHARS,
  analyzePreviewExecutionSafety,
  buildDocument,
  compareProjects,
  parseDatabaseSchema,
  parseGeneratedProject,
  projectSignature,
  safeProject,
  validateProject,
} = require("../public/app-builder-core.js");

const baseProject = {
  id: "project-1",
  name: "تجربة آمنة",
  html: '<main id="app"><h1>أهلًا</h1></main>',
  css: "main { color: teal; }",
  js: "document.querySelector('h1').textContent = 'جاهز';",
};

test("accepts a basic project and reports each static check", () => {
  const result = validateProject(baseProject);
  assert.equal(result.passed, true);
  assert.equal(result.checks.length, 9);
  assert.ok(result.checks.every((check) => check.passed));
});

test("reports practical security, accessibility, and runtime compatibility findings without mutating or blocking the project", () => {
  const project = {
    ...baseProject,
    html: '<html><head></head>\n<body>\n<img src="/photo.png">\n<button onclick="run()"></button>\n<a href="https://example.com" target="_blank">Open</a>\n<input id="name">\n</body></html>',
    css: '* { outline: none; animation: spin 2s infinite; background: url("/photo.png"); }',
    js: 'eval("run()")\nfetch("/api")\ndocument.body.innerHTML = value;',
  };
  const before = JSON.stringify(project);
  const result = validateProject(project);
  const ids = new Set(result.findings.map((finding) => finding.id));

  assert.equal(result.passed, true, "review-only findings do not disable preview or export");
  for (const id of ["image-alt", "blocked-resource", "inline-handler", "interactive-name", "blank-rel", "form-label", "page-title", "eval", "network-api", "html-injection", "css-resource", "focus-outline", "reduced-motion"]) {
    assert.ok(ids.has(id), `expected ${id} finding`);
  }
  assert.ok(result.findings.every((finding) => finding.file && Number.isInteger(finding.line) && finding.line > 0));
  assert.equal(result.findings.find((finding) => finding.id === "image-alt").line, 3);
  assert.equal(JSON.stringify(project), before, "analysis leaves source code unchanged");
});

test("blocks preview for obvious constant loops and very large counted loops without a visible exit", () => {
  const cases = [
    { js: "while (true) {}" },
    { js: "for (;;) { /* never exits */ }" },
    { js: "do { run(); } while (1);" },
    { js: "for (let i = 0; i < 10000000; i++) { work(); }" },
    { html: "<script>while (!0) {}</script>", js: "" },
    { html: '<button onclick="while (true) {}">Run</button>', js: "" },
    { html: '<a href="javascript:while (true) {}">Run</a>', js: "" },
  ];
  for (const source of cases) {
    const result = validateProject({ ...baseProject, ...source });
    const safety = result.checks.find((check) => check.id === "preview-safety");
    assert.equal(safety.passed, false, JSON.stringify(source));
    assert.equal(result.passed, false, JSON.stringify(source));
    assert.ok(result.findings.some((finding) => finding.severity === "blocking"), JSON.stringify(source));
  }
});

test("keeps likely controlled loops runnable but warns, and ignores loop text in comments and strings", () => {
  const controlled = validateProject({ ...baseProject, js: "while (true) { if (ready) break; }" });
  assert.equal(controlled.checks.find((check) => check.id === "preview-safety").passed, true);
  assert.ok(controlled.findings.some((finding) => finding.id === "constant-true-loop" && finding.severity === "review"));

  const harmless = validateProject({ ...baseProject, js: 'const example = "while (true) {}"; // for (;;) {}\n/* do { spin(); } while (true); */' });
  assert.equal(harmless.checks.find((check) => check.id === "preview-safety").passed, true);
  assert.equal(harmless.findings.some((finding) => finding.id === "constant-true-loop" || finding.id === "large-counted-loop"), false);
});

test("does not mistake tag-shaped text inside inline scripts for real event-handler markup", () => {
  const project = validateProject({
    ...baseProject,
    html: `<script>const example = '<button onclick="while (true) {}">';</script>`,
    js: "",
  });
  assert.equal(project.checks.find((check) => check.id === "preview-safety").passed, true);
  assert.equal(project.findings.some((finding) => finding.id === "constant-true-loop" && finding.severity === "blocking"), false);
});

test("does not treat regex literals as executable loops and keeps blocking state beyond the finding cap", () => {
  const regexLiteral = validateProject({ ...baseProject, js: "const pattern = /while (true) {}/; if (ready) /for (;;) {}/.test(source);" });
  assert.equal(regexLiteral.checks.find((check) => check.id === "preview-safety").passed, true);

  const manyReviewsThenBlocker = [...Array.from({ length: 85 }, () => "while (true) { if (ready) break; }"), "while (true) {}"].join("\n");
  const safety = analyzePreviewExecutionSafety({ js: manyReviewsThenBlocker });
  assert.equal(safety.safeToRun, false);
  assert.equal(safety.findings.length, 80);
  assert.equal(safety.findings.some((finding) => finding.severity === "blocking"), false, "display cap should not change the safety decision");
  const validation = validateProject({ ...baseProject, js: manyReviewsThenBlocker });
  assert.equal(validation.checks.find((check) => check.id === "preview-safety").passed, false);
});

test("checks literal database API references against the declared schema and flags unverifiable dynamic tables", () => {
  const schema = JSON.stringify({ tables: [{ name: "tasks", fields: [{ name: "title", type: "text" }] }] });
  const valid = validateProject({ ...baseProject, database: schema, js: 'PrimsiusDB.list("tasks"); PrimsiusDB.create("tasks", { title: "ok" });' });
  assert.equal(valid.checks.find((check) => check.id === "database-usage").passed, true);

  const unknownTable = validateProject({ ...baseProject, database: schema, js: 'PrimsiusDB.list("missing");' });
  assert.equal(unknownTable.passed, false);
  assert.match(unknownTable.checks.find((check) => check.id === "database-usage").message, /missing/);
  assert.ok(unknownTable.findings.some((finding) => finding.id === "database-table-reference"));

  const dynamicTable = validateProject({ ...baseProject, database: schema, js: "PrimsiusDB.list(selectedTable);" });
  assert.equal(dynamicTable.checks.find((check) => check.id === "database-usage").passed, true);
  assert.ok(dynamicTable.findings.some((finding) => finding.id === "database-dynamic-reference"));

  const unknownMethod = validateProject({ ...baseProject, database: schema, js: 'PrimsiusDB.drop("tasks");' });
  assert.equal(unknownMethod.checks.find((check) => check.id === "database-usage").passed, false);
  assert.ok(unknownMethod.findings.some((finding) => finding.id === "database-api-method"));

  const commentedCode = validateProject({ ...baseProject, database: schema, js: 'const note = \'PrimsiusDB.drop("tasks")\'; // PrimsiusDB.list("missing")\n/* PrimsiusDB.drop("tasks") */' });
  assert.equal(commentedCode.checks.find((check) => check.id === "database-usage").passed, true);
  assert.equal(commentedCode.findings.some((finding) => finding.id === "database-api-method" || finding.id === "database-table-reference"), false);

  const missingTable = validateProject({ ...baseProject, database: schema, js: "PrimsiusDB.list();" });
  assert.equal(missingTable.checks.find((check) => check.id === "database-usage").passed, false);

  const harmlessCss = validateProject({ ...baseProject, css: '@import url(data:text/css,%2e%7B%7D); svg { filter: url("#shadow"); animation: none; } /* @import "https://example.com/x.css" */ .x::after { content: "url(https://example.com/x.png)"; }' });
  assert.equal(harmlessCss.findings.some((finding) => finding.id === "css-resource" || finding.id === "reduced-motion"), false);
  const dynamicTableReview = dynamicTable.findings.find((finding) => finding.id === "database-dynamic-reference");
  assert.match(dynamicTableReview.message, /مراجعة يدوية/);
});

test("blocks duplicate IDs and malformed JavaScript", () => {
  const duplicateIds = validateProject({ ...baseProject, html: '<div id="same"></div><section id="same"></section>' });
  assert.equal(duplicateIds.checks.find((check) => check.id === "ids").passed, false);
  const invalidScript = validateProject({ ...baseProject, js: "if (" });
  assert.equal(invalidScript.checks.find((check) => check.id === "syntax").passed, false);
  assert.equal(invalidScript.passed, false);
});

test("validates bounded declarative database schemas without accepting executable backend code", () => {
  const valid = parseDatabaseSchema(JSON.stringify({ tables: [{ name: "tasks", fields: [{ name: "title", type: "text", required: true }, { name: "done", type: "boolean" }] }] }));
  assert.equal(valid.tables[0].fields[0].maxLength, 500);
  assert.throws(() => parseDatabaseSchema('{"tables":[{"name":"constructor","fields":[{"name":"x","type":"text"}]}]}'), /غير صالح/);
  assert.throws(() => parseDatabaseSchema({ tables: [{ name: "tasks", fields: [{ name: "title", type: "code" }] }] }), /يجب أن يكون text أو number أو boolean/);
  assert.throws(() => parseDatabaseSchema("{"), /صيغة JSON/);
  assert.throws(() => parseDatabaseSchema("x".repeat(12001)), /يتجاوز/);
  assert.equal(parseDatabaseSchema(DEFAULT_DATABASE_SCHEMA).tables.length, 0);

  const invalidProject = validateProject({ ...baseProject, database: "{" });
  assert.equal(invalidProject.passed, false);
  assert.equal(invalidProject.checks.find((check) => check.id === "database-schema").passed, false);
});

test("does not use dynamic compilation in browser mode under a restrictive CSP", () => {
  const context = vm.createContext({ window: {} });
  vm.runInContext(fs.readFileSync(require.resolve("../public/app-builder-core.js"), "utf8"), context);
  const result = context.PrimsiusBuilderCore.validateProject({ ...baseProject, js: "const valid = true;" });
  assert.equal(result.passed, true);
  assert.equal(result.checks.find((check) => check.id === "syntax").passed, null);
});

test("caps imported source fields and supplies safe project defaults", () => {
  const imported = safeProject({ id: "x", name: " ", html: "x".repeat(70000), createdAt: 10 });
  assert.equal(imported.name, "تطبيقي");
  assert.equal(imported.html.length, 60000);
  assert.equal(imported.database, DEFAULT_DATABASE_SCHEMA);
  assert.equal(imported.createdAt, 10);
});

test("keeps checkpoint history bounded and sanitizes imported versions", () => {
  const checkpoints = Array.from({ length: MAX_CHECKPOINTS_PER_PROJECT + 2 }, (_, index) => ({
    id: `checkpoint-${index}`,
    name: `نسخة ${index}`,
    ...(index === 0 ? { label: "قبل تطبيق مقترح الفريق" } : {}),
    html: "<main>نسخة</main>",
    createdAt: index + 1,
  }));
  const imported = safeProject({ ...baseProject, checkpoints });
  assert.equal(imported.checkpoints.length, MAX_CHECKPOINTS_PER_PROJECT);
  assert.equal(imported.checkpoints[0].id, "checkpoint-0");
  assert.equal(imported.checkpoints[0].label, "قبل تطبيق مقترح الفريق");
  assert.equal(imported.checkpoints[0].css, "");
  assert.equal(imported.checkpoints[0].database, DEFAULT_DATABASE_SCHEMA);
  assert.equal(imported.checkpoints.at(-1).createdAt, MAX_CHECKPOINTS_PER_PROJECT);
});

test("keeps memory, notes, decisions, and text files inside their own bounded project context", () => {
  const first = safeProject({
    ...baseProject,
    context: {
      memory: "ذاكرة المشروع الأول",
      notes: [{ id: "n1", kind: "decision", title: "قرار", content: "نعتمد التصميم الأخضر" }],
      files: [{ id: "f1", name: "brief.md", content: "ملف المشروع الأول" }],
    },
  });
  const second = safeProject({ ...baseProject, id: "project-2" });
  assert.equal(first.context.memory, "ذاكرة المشروع الأول");
  assert.equal(first.context.notes[0].kind, "decision");
  assert.equal(first.context.files[0].content, "ملف المشروع الأول");
  assert.deepEqual(second.context, { memory: "", notes: [], files: [] });

  const bounded = safeProject({
    ...baseProject,
    context: { memory: "m".repeat(5000), notes: [{ id: "n1", title: "قرار", content: "x".repeat(3000) }], files: [{ id: "f1", name: "large.txt", content: "y".repeat(12000) }] },
  });
  const contextChars = bounded.context.memory.length
    + bounded.context.notes.reduce((sum, note) => sum + note.title.length + note.content.length, 0)
    + bounded.context.files.reduce((sum, file) => sum + file.content.length, 0);
  assert.ok(contextChars <= MAX_PROJECT_CONTEXT_CHARS);
  assert.equal(safeProject({ ...baseProject, context: { files: [{ id: "bad", name: "unsafe.html", content: "ignored" }] } }).context.files.length, 0);
});

test("compares a checkpoint with the current source and limits displayed diff lines", () => {
  const checkpoint = { ...baseProject, html: "<main>\nold\n</main>", css: "body { color: teal; }" };
  const current = { ...baseProject, html: "<main>\nnew\n</main>", css: "body { color: teal; }" };
  const comparison = compareProjects(checkpoint, current);
  assert.equal(comparison.changed, true);
  assert.deepEqual(comparison.changes.map((change) => change.id), ["html"]);
  assert.deepEqual(comparison.changes[0].removed, ["old"]);
  assert.deepEqual(comparison.changes[0].added, ["new"]);
  assert.equal(compareProjects(current, current).changed, false);

  const largeDiff = compareProjects({ ...baseProject, html: "old\n".repeat(20) }, { ...baseProject, html: "new\n".repeat(20) });
  assert.equal(largeDiff.changes.find((change) => change.id === "html").added.length, 12);
  assert.equal(largeDiff.changes.find((change) => change.id === "html").addedCount, 20);
  const schemaDiff = compareProjects({ ...baseProject, database: DEFAULT_DATABASE_SCHEMA }, { ...baseProject, database: '{"tables":[]}' });
  assert.equal(schemaDiff.changes[0].id, "database");
});

test("keeps preview in a sandbox-ready document with restrictive content policy", () => {
  const document = buildDocument(baseProject, { token: "token-1" });
  const hostedPreview = fs.readFileSync(require.resolve("../public/preview.html"), "utf8");
  assert.match(document, /default-src 'none'/);
  assert.match(document, /connect-src 'none'/);
  assert.match(document, /form-action 'none'/);
  assert.match(document, /parent\.postMessage/);
  assert.match(document, /token-1/);
  assert.ok(document.includes("<\\/script>"));
  assert.match(hostedPreview, /http-equiv="Content-Security-Policy"/);
  assert.match(hostedPreview, /connect-src 'none'/);
  assert.match(hostedPreview, /frame-src 'none'/);
});

test("escapes script-closing text supplied inside JavaScript", () => {
  const document = buildDocument({ ...baseProject, js: "const sample = '</script><script>danger()</script>';" });
  assert.ok(document.includes("<\\/script><script>danger()<\\/script>"));
  assert.doesNotMatch(document, /<\/script><script>danger\(\)/);
});

test("changes the publish signature whenever project source changes", () => {
  assert.notEqual(projectSignature(baseProject), projectSignature({ ...baseProject, css: "body { color: red; }" }));
  assert.notEqual(projectSignature(baseProject), projectSignature({ ...baseProject, database: '{"tables":[]}' }));
});

test("parses fenced AI output into a bounded project object", () => {
  const generated = parseGeneratedProject('```json\n{"name":"موقعي","html":"<main>مرحبا</main>","css":"main { color: teal; }","js":""}\n```');
  assert.deepEqual(generated, { name: "موقعي", html: "<main>مرحبا</main>", css: "main { color: teal; }", js: "", database: DEFAULT_DATABASE_SCHEMA });
  const fullStack = parseGeneratedProject(JSON.stringify({ html: "<main></main>", database: { tables: [{ name: "items", fields: [{ name: "title", type: "text" }] }] } }));
  assert.equal(JSON.parse(fullStack.database).tables[0].name, "items");
  assert.throws(() => parseGeneratedProject("not json"), /لم أستطع قراءة مشروع/);
  assert.throws(() => parseGeneratedProject(JSON.stringify({ html: "x".repeat(60001) })), /أكبر من الحد/);
  assert.throws(() => parseGeneratedProject(JSON.stringify({ html: "<main></main>", database: { tables: [{ name: "x", fields: [{ name: "bad", type: "javascript" }] }] } })), /مخطط قاعدة البيانات الناتج غير صالح/);
});

test("standalone HTML helper explains that server-only project data is unavailable offline", () => {
  const document = buildDocument({ ...baseProject, database: '{"tables":[{"name":"notes","fields":[{"name":"title","type":"text"}]}]}' });
  assert.match(document, /window\.PrimsiusDB/);
  assert.match(document, /متاحة داخل معاينة Primsius المحلية فقط/);
});
