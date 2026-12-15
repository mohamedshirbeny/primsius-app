"use strict";

// The decision log.
//
// Every board decision that names a project is written down beside that project,
// so a project section can show what was decided, when, and by which panel. It
// stores the question and the shape of the answer, not the advisor text: the
// report itself stays reproducible from the board.

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");

const MAX_ENTRIES = 500;

function defaultFile() {
  return process.env.PRIMSIUS_DECISIONS_FILE || path.join(os.homedir(), ".primsius", "decisions.json");
}

function text(value, max) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max);
}

function createDecisionLog(options = {}) {
  const file = path.resolve(options.file || defaultFile());

  function read() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      return Array.isArray(raw && raw.decisions) ? raw.decisions : [];
    } catch {
      return [];
    }
  }

  function write(list) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ version: 1, decisions: list }, null, 2), "utf8");
    fs.renameSync(temp, file);
  }

  function record(input = {}) {
    const projectId = text(input.projectId, 60);
    const question = text(input.question, 400);
    if (!projectId || !question) {
      const error = new Error("القرار يحتاج مشروعًا وسؤالًا.");
      error.status = 400;
      throw error;
    }
    const counts = input.counts && typeof input.counts === "object" ? input.counts : {};
    const entry = {
      id: `dec-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`,
      projectId,
      question,
      panelLabel: text(input.panelLabel, 140),
      seats: Number.isInteger(input.seats) ? input.seats : null,
      counts: {
        go: Number.isInteger(counts.go) ? counts.go : 0,
        wait: Number.isInteger(counts.wait) ? counts.wait : 0,
        no: Number.isInteger(counts.no) ? counts.no : 0,
        outOfLens: Number.isInteger(counts.outOfLens) ? counts.outOfLens : 0,
      },
      costOfBeingWrong: text(input.costOfBeingWrong, 400),
      settlingQuestion: text(input.settlingQuestion, 400),
      savedAt: new Date().toISOString(),
    };
    const list = read();
    list.unshift(entry);
    write(list.slice(0, MAX_ENTRIES));
    return entry;
  }

  function list(projectId) {
    const all = read();
    if (!projectId) return all;
    return all.filter((entry) => entry.projectId === projectId);
  }

  function clear() { write([]); }

  return { file, record, list, clear };
}

module.exports = Object.freeze({ createDecisionLog, MAX_ENTRIES });
