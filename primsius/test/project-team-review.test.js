"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const Review = require("../public/project-team-review.js");

const base = {
  html: "<main>أهلًا</main>",
  css: "body { color: teal; }",
  js: "",
  database: Review.DEFAULT_DATABASE_SCHEMA,
};

test("project review accepts only virtual files owned by the selected project", () => {
  for (const path of ["../outside.js", "/etc/passwd", "index.html/../../secret", "C:\\temp\\app.js"]) {
    assert.throws(() => Review.validateChange({ path, before: "", after: "changed" }, base), /مسار المقترح غير مسموح/);
  }
  assert.throws(() => Review.validateProjectFiles({ ...base, extra: "outside" }), /ملفات المشروع المرفقة/);
  assert.throws(() => Review.validateProjectFiles({ ...base, html: "" }), /HTML للمشروع فارغ/);
});

test("review applies ordered diffs only when each exact before-image matches", () => {
  const first = Review.makeMockChange("backend", base);
  const afterFirst = { ...base, js: first.after };
  const second = Review.makeMockChange("tests", afterFirst);
  const updated = Review.applyChangesToFiles(base, [first, second]);
  assert.equal(updated.js, `${first.after}// Primsius mock proposal: test review marker\n`);
  assert.equal(Review.changesAreApplied(updated, [first, second]), true);
  assert.throws(() => Review.applyChangesToFiles({ ...base, js: "newer content" }, [first]), /أساس المقترح لا يطابق/);
});

test("preflight builds a separate candidate copy and refuses stale file snapshots", () => {
  const project = Object.freeze({ id: "local-project", name: "Local", ...base, context: Object.freeze({ memory: "private" }) });
  const before = { ...project };
  const change = { path: "index.html", before: project.html, after: "<main>candidate</main>" };
  const candidate = Review.createPreflightProject(project, [change]);
  assert.deepEqual(candidate, { name: "Local", ...base, html: change.after });
  assert.deepEqual(project, before, "the saved project object and context remain unchanged");
  assert.throws(() => Review.createPreflightProject(project, [{ ...change, before: "stale" }]), /أساس المقترح لا يطابق/);
});

test("preflight accepts plain project and diff objects from another JavaScript realm", () => {
  const fixture = vm.runInNewContext("({project:{name:'Cross realm',html:'<main>old</main>',css:'',js:'',database:'{\\\"tables\\\":[]}'},changes:[{path:'index.html',before:'<main>old</main>',after:'<main>new</main>'}]})");
  const candidate = Review.createPreflightProject(fixture.project, fixture.changes);
  assert.equal(candidate.html, "<main>new</main>");
  assert.equal(fixture.project.html, "<main>old</main>");
});

test("line diff lists exact removed and added content", () => {
  const diff = Review.diffHunk({ before: "<main>\nقديم\n</main>", after: "<main>\nجديد\n</main>" });
  assert.deepEqual(diff, {
    lines: ["  <main>", "− قديم", "+ جديد", "  </main>"],
    removedCount: 1,
    addedCount: 1,
  });
});

test("mock role proposals are non-empty, bounded, and do not alter code behavior", () => {
  const html = Review.makeMockChange("frontend", base);
  const js = Review.makeMockChange("backend", base);
  const testNote = Review.makeMockChange("tests", { ...base, js: js.after });
  assert.equal(html.path, "index.html");
  assert.equal(js.path, "app.js");
  assert.equal(testNote.before, js.after);
  assert.match(html.after, /<!-- Primsius mock proposal: frontend review marker -->/);
  assert.match(js.after, /^\/\/ Primsius mock proposal: backend review marker/m);
  assert.match(testNote.after, /^\/\/ Primsius mock proposal: test review marker/m);
  assert.equal(Review.makeMockChange("frontend", { ...base, html: `${base.html}\n<!-- Primsius mock proposal: frontend review marker -->\n` }), null);
});
