"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createSkillLibrary } = require("../skills.js");

const ROOT = path.join(__dirname, "..", "skills");

test("the library ships the research skills and the five business ones", () => {
  const library = createSkillLibrary({ directory: ROOT });
  assert.deepEqual(library.slugs(), [
    "advisory-board",
    "competitor-price-monitor",
    "competitor-prices",
    "feasibility-sheet",
    "organized-report",
    "tentel-prospects",
    "tentel-quote",
    "tentel-quote-generator",
  ]);
  const index = library.index();
  assert.equal(index.length, 8);
  for (const skill of index) {
    assert.ok(skill.name.length > 0);
    assert.ok(skill.description.length > 0);
    assert.ok(skill.description.length <= 220, `${skill.slug} description stays one line`);
  }
});

test("the index exposes names and descriptions but never the instructions", () => {
  const library = createSkillLibrary({ directory: ROOT });
  const index = library.index();
  const serialized = JSON.stringify(index);
  assert.equal(serialized.includes("instructions"), false);
  assert.equal(serialized.includes("بنية العرض"), false, "the quote skill's body is not in the index");
  for (const skill of index) {
    assert.deepEqual(Object.keys(skill).sort(), ["description", "name", "slug"]);
  }
});

test("a body loads only when it is asked for by slug", () => {
  const library = createSkillLibrary({ directory: ROOT });
  const skill = library.load("tentel-quote");
  assert.equal(skill.name, "عرض سعر Tentel");
  assert.match(skill.instructions, /بنية العرض/);
  assert.match(skill.instructions, /يُسعَّر بعد التأكيد/);
  assert.equal(library.load("does-not-exist"), null);
  assert.equal(library.load("../../etc/passwd"), null, "a path never escapes the skills directory");
});

test("a task that matches a skill returns it, and an unrelated task returns nothing", () => {
  const library = createSkillLibrary({ directory: ROOT });
  const quote = library.match("اعمل عرض سعر Tentel لعميل في السادس من أكتوبر");
  assert.ok(["tentel-quote", "tentel-quote-generator"].includes(quote[0].slug));
  const comparison = library.match("قارن أسعار المنافسين في المنظفات");
  assert.equal(comparison[0].slug, "competitor-prices");
  const report = library.match("عايز تقرير منظم بجداول عن أسعار السوق");
  assert.equal(report[0].slug, "organized-report");
  assert.deepEqual(library.match(""), []);
  assert.deepEqual(library.match("xyzzy"), []);
});

test("a malformed skill is skipped instead of breaking the index", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-skills-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.mkdir(path.join(directory, "good"), { recursive: true });
  await fs.writeFile(path.join(directory, "good", "SKILL.md"), "---\nname: مهارة سليمة\ndescription: وصف سطر واحد.\n---\n\nنص التعليمات.\n");
  await fs.mkdir(path.join(directory, "no-front-matter"), { recursive: true });
  await fs.writeFile(path.join(directory, "no-front-matter", "SKILL.md"), "نص بلا ترويسة.\n");
  await fs.mkdir(path.join(directory, "no-body"), { recursive: true });
  await fs.writeFile(path.join(directory, "no-body", "SKILL.md"), "---\nname: بلا نص\ndescription: وصف.\n---\n");
  const library = createSkillLibrary({ directory });
  assert.deepEqual(library.index().map((skill) => skill.slug), ["good"]);
  assert.equal(library.load("no-front-matter"), null);
  assert.equal(library.load("no-body"), null);
});
