"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Projects = require("../projects.js");
const Board = require("../board.js");

test("every project exists with facts, sources, dates and named gaps", () => {
  const list = Projects.list();
  assert.deepEqual(list.map((project) => project.id).sort(), ["dr-shark", "prometheus", "tentel", "vverse"]);
  for (const project of Projects.PROJECTS) {
    assert.ok(project.facts.length >= 3, `${project.id} has facts`);
    for (const fact of project.facts) {
      assert.ok(fact.statement.length > 10);
      assert.ok(fact.source.length > 5, `${project.id}/${fact.id} names its source`);
      assert.match(fact.date, /^\d{4}-\d{2}-\d{2}$/);
    }
    assert.ok(project.missing.length >= 1, `${project.id} names what is missing`);
    for (const gap of project.missing) assert.ok(gap.why && gap.why.length > 10);
  }
});

test("a decision names a project by its name or an alias, and never by a guess", () => {
  assert.equal(Projects.findProject("هل أبدأ اختبار ٥٠٠ عبوة لـ Dr. Shark الآن؟").id, "dr-shark");
  assert.equal(Projects.findProject("عرض Skywalk لشركة Tentel").id, "tentel");
  assert.equal(Projects.findProject("هل أنشر مولّد Vverse على LinkedIn؟").id, "vverse");
  assert.equal(Projects.findProject("هل أنشر بريميسيوس على GitHub؟").id, "prometheus");
  assert.equal(Projects.findProject("هل أوظف محاسبًا؟"), null);
});

test("a project decision carries its facts into the report and names the gaps", () => {
  const project = Projects.findProject("هل أبدأ اختبار Dr. Shark الآن؟");
  const result = Board.decide("هل أبدأ اختبار Dr. Shark الآن؟", Projects.contextFor(project), { panel: { discipline: "pricing" }, project: Projects.factsFor(project) });
  assert.equal(result.project.project.id, "dr-shark");
  const report = Board.decisionToReport(result);
  const factsSection = report.sections.find((section) => section.heading.includes("وقائع"));
  assert.ok(factsSection, "the project's facts are a section of the report");
  assert.equal(factsSection.table.rows.length, project.facts.length);
  assert.match(factsSection.paragraphs.join(" "), /الناقص/);
  // the recorded unit cost is used, so the board no longer calls it missing
  const missing = result.reads.flatMap((read) => read.needs || []);
  assert.equal(missing.includes("تكلفة المنتج لكل عبوة"), false);
});

test("a lens opens in full for the office page", () => {
  const lens = Board.lensDetail("porter");
  assert.ok(lens);
  assert.equal(lens.questions.length, 3);
  assert.ok(lens.rejects && lens.numberDemanded && lens.failureMode);
  assert.match(lens.principle.sourceUrl, /^https?:\/\//);
  assert.ok(lens.disciplineLabel.length > 3);
  assert.equal(Board.lensDetail("nobody"), null);
});
