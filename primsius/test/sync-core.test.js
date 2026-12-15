"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const SyncCore = require("../public/sync-core.js");

function message(role, content, createdAt) {
  return { role, content, createdAt };
}

function baseData() {
  return {
    chats: [{ id: "chat-1", title: "أصل", createdAt: 1, updatedAt: 1, messages: [message("user", "بداية", 1)] }],
    projects: [{
      id: "project-1", name: "اسم أساسي", html: "<main>قديم</main>", css: "", js: "", database: '{"tables":[]}', createdAt: 1, updatedAt: 1,
      context: {
        memory: "ذاكرة أصلية",
        notes: [{ id: "note-1", kind: "note", title: "ملاحظة", content: "أصل", createdAt: 1, updatedAt: 1 }],
        files: [{ id: "file-1", name: "brief.md", content: "مرجع", createdAt: 1 }],
      },
      checkpoints: [],
    }],
    memory: "ذاكرة عامة أصلية",
    memoryUpdatedAt: 1,
  };
}

test("merges independent conversation additions and keeps unrelated new chats", () => {
  const base = baseData();
  const local = structuredClone(base);
  const remote = structuredClone(base);
  local.chats[0].messages.push(message("assistant", "رد الجهاز الأول", 2));
  local.chats[0].updatedAt = 2;
  remote.chats[0].messages.push(message("assistant", "رد الجهاز الثاني", 3));
  remote.chats[0].updatedAt = 3;
  remote.chats.push({ id: "chat-2", title: "جديدة", createdAt: 4, updatedAt: 4, messages: [] });

  const merged = SyncCore.mergeSyncData({ local, remote, base });
  assert.deepEqual(merged.chats.map((chat) => chat.id).sort(), ["chat-1", "chat-2"]);
  assert.deepEqual(merged.chats.find((chat) => chat.id === "chat-1").messages.map((item) => item.content), ["بداية", "رد الجهاز الأول", "رد الجهاز الثاني"]);
});

test("respects deletions when the other device did not change the same record", () => {
  const base = baseData();
  const local = structuredClone(base);
  const remote = structuredClone(base);
  local.chats = [];
  local.projects[0].context.notes = [];
  remote.memory = "ذاكرة عامة أصلية";

  const merged = SyncCore.mergeSyncData({ local, remote, base });
  assert.equal(merged.chats.length, 0);
  assert.equal(merged.projects[0].context.notes.length, 0);
});

test("merges independent project fields and project-context collection edits", () => {
  const base = baseData();
  const local = structuredClone(base);
  const remote = structuredClone(base);
  local.projects[0].name = "اسم الجهاز الأول";
  local.projects[0].updatedAt = 10;
  local.projects[0].context.memory = "ذاكرة مشروع معدلة";
  local.projects[0].context.notes = [];
  local.projects[0].database = '{"tables":[{"name":"tasks","fields":[{"name":"title","type":"text"}]}]}';
  remote.projects[0].html = "<main>تعديل الجهاز الثاني</main>";
  remote.projects[0].updatedAt = 11;
  remote.projects[0].context.files.push({ id: "file-2", name: "extra.txt", content: "مرجع جديد", createdAt: 12 });

  const merged = SyncCore.mergeSyncData({ local, remote, base });
  const project = merged.projects[0];
  assert.equal(project.name, "اسم الجهاز الأول");
  assert.equal(project.html, "<main>تعديل الجهاز الثاني</main>");
  assert.equal(JSON.parse(project.database).tables[0].name, "tasks");
  assert.equal(project.context.memory, "ذاكرة مشروع معدلة");
  assert.deepEqual(project.context.notes, []);
  assert.deepEqual(project.context.files.map((file) => file.id), ["file-2", "file-1"]);
});

test("merges a cleared general memory using its updated timestamp", () => {
  const base = baseData();
  const local = { ...structuredClone(base), memory: "", memoryUpdatedAt: 20 };
  const remote = structuredClone(base);
  const merged = SyncCore.mergeSyncData({ local, remote, base });
  assert.equal(merged.memory, "");
  assert.equal(merged.memoryUpdatedAt, 20);
});

test("conservative merge without a retained base preserves records and is deterministic for identical data", () => {
  const local = { chats: [{ id: "local", messages: [] }], projects: [], memory: "محلي", memoryUpdatedAt: 4 };
  const remote = { chats: [{ id: "remote", messages: [] }], projects: [], memory: "بعيد", memoryUpdatedAt: 5 };
  const merged = SyncCore.mergeSyncData({ local, remote, base: null });
  assert.deepEqual(merged.chats.map((chat) => chat.id).sort(), ["local", "remote"]);
  assert.equal(merged.memory, "بعيد");
  assert.equal(SyncCore.sameSyncData(merged, structuredClone(merged)), true);
});
