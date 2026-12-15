"use strict";

// Skills library.
//
// One folder per skill, each with a SKILL.md that starts with front matter
// (name + one-line description) followed by the instructions. The agent is
// shown only the names and descriptions; a body is loaded only when a task
// actually matches it, so the instruction text never crowds the context of
// unrelated work.

const fs = require("node:fs");
const path = require("node:path");

const MAX_NAME_CHARS = 80;
const MAX_DESCRIPTION_CHARS = 220;
const MAX_BODY_CHARS = 20000;
const SLUG_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

function parseFrontMatter(source) {
  const text = String(source || "").replace(/\r\n/g, "\n");
  if (!text.startsWith("---\n")) return null;
  const end = text.indexOf("\n---", 4);
  if (end < 0) return null;
  const header = text.slice(4, end);
  const body = text.slice(text.indexOf("\n", end + 4) + 1).trim();
  const fields = {};
  for (const line of header.split("\n")) {
    const match = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line.trim());
    if (match) fields[match[1].toLowerCase()] = match[2].trim();
  }
  return { fields, body };
}

function createSkillLibrary(options = {}) {
  const directory = path.resolve(options.directory || path.join(__dirname, "skills"));
  const maxBodyChars = Number.isSafeInteger(options.maxBodyChars) ? options.maxBodyChars : MAX_BODY_CHARS;

  function readSkill(slug) {
    if (!SLUG_PATTERN.test(slug)) return null;
    const file = path.join(directory, slug, "SKILL.md");
    if (!file.startsWith(`${directory}${path.sep}`)) return null;
    let raw;
    try { raw = fs.readFileSync(file, "utf8"); }
    catch { return null; }
    const parsed = parseFrontMatter(raw);
    if (!parsed) return { slug, error: "missing_front_matter" };
    const name = (parsed.fields.name || "").slice(0, MAX_NAME_CHARS).trim();
    const description = (parsed.fields.description || "").slice(0, MAX_DESCRIPTION_CHARS).trim();
    if (!name || !description) return { slug, error: "missing_name_or_description" };
    if (!parsed.body) return { slug, error: "empty_body" };
    return { slug, name, description, instructions: parsed.body.slice(0, maxBodyChars), truncated: parsed.body.length > maxBodyChars };
  }

  function slugs() {
    let entries;
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); }
    catch { return []; }
    return entries.filter((entry) => entry.isDirectory() && SLUG_PATTERN.test(entry.name)).map((entry) => entry.name).sort();
  }

  // What the agent is allowed to see up front: names and descriptions only.
  function index() {
    const items = [];
    for (const slug of slugs()) {
      const skill = readSkill(slug);
      if (!skill || skill.error) continue;
      items.push({ slug: skill.slug, name: skill.name, description: skill.description });
    }
    return items;
  }

  function load(slug) {
    const skill = readSkill(String(slug || ""));
    if (!skill || skill.error) return null;
    return skill;
  }

  function tokens(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((word) => word.length > 2);
  }

  // Deliberately conservative: a skill body is loaded when the task shares real
  // words with the skill's name or description. A tie or an empty query returns
  // nothing, because loading the wrong instructions is worse than loading none.
  function match(query, { limit = 3 } = {}) {
    const queryTokens = new Set(tokens(query));
    if (!queryTokens.size) return [];
    const scored = [];
    for (const skill of index()) {
      const skillTokens = new Set([...tokens(skill.name), ...tokens(skill.description)]);
      let score = 0;
      for (const token of queryTokens) {
        if (skillTokens.has(token)) score += 1;
        else if ([...skillTokens].some((candidate) => candidate.includes(token) || token.includes(candidate))) score += 0.5;
      }
      if (score > 0) scored.push({ slug: skill.slug, name: skill.name, description: skill.description, score });
    }
    scored.sort((a, b) => b.score - a.score || a.slug.localeCompare(b.slug));
    if (!scored.length) return [];
    const best = scored[0].score;
    const top = scored.filter((item) => item.score === best);
    if (top.length > 1 && top.length === scored.length) return [];
    return scored.slice(0, limit);
  }

  return { directory, index, load, match, slugs };
}

module.exports = Object.freeze({ createSkillLibrary, parseFrontMatter, MAX_DESCRIPTION_CHARS });
