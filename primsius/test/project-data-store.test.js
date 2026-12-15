"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createProjectDataStore } = require("../project-data-store.js");

const schema = {
  tables: [{
    name: "notes",
    fields: [
      { name: "title", type: "text", required: true, maxLength: 80 },
      { name: "done", type: "boolean" },
      { name: "score", type: "number" },
    ],
  }],
};

async function makeStore(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-data-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return { directory, store: createProjectDataStore({ directory }) };
}

test("stores bounded typed project records persistently and supports CRUD", async (t) => {
  const { directory, store } = await makeStore(t);
  const created = await store.create("project-1", schema, "notes", { title: "تجربة", done: false, score: 3 });
  assert.match(created.id, /^[a-f0-9-]{36}$/i);
  assert.equal(created.title, "تجربة");
  assert.equal(created.done, false);

  const listed = await store.list("project-1", schema, "notes");
  assert.equal(listed.total, 1);
  assert.deepEqual(listed.items[0], created);

  const updated = await store.update("project-1", schema, "notes", created.id, { done: true, score: 4 });
  assert.equal(updated.title, "تجربة");
  assert.equal(updated.done, true);
  assert.equal(updated.score, 4);

  const files = await fs.readdir(directory);
  assert.equal(files.length, 1);
  const stat = await fs.stat(path.join(directory, files[0]));
  assert.equal(stat.mode & 0o777, 0o600);
  const directoryStat = await fs.stat(directory);
  assert.equal(directoryStat.mode & 0o777, 0o700);

  const reopened = createProjectDataStore({ directory });
  assert.equal((await reopened.list("project-1", schema, "notes")).items[0].done, true);
  assert.deepEqual(await reopened.delete("project-1", schema, "notes", created.id), { deleted: true, id: created.id });
  assert.equal((await reopened.list("project-1", schema, "notes")).total, 0);
});

test("rejects unknown fields, invalid types, missing required fields, and unsafe identifiers", async (t) => {
  const { store } = await makeStore(t);
  await assert.rejects(store.create("project-1", schema, "notes", { done: true }), /مطلوب/);
  await assert.rejects(store.create("project-1", schema, "notes", { title: "ok", extra: "no" }), /غير موجود/);
  await assert.rejects(store.create("project-1", schema, "notes", { title: "ok", done: "yes" }), /true أو false/);
  await assert.rejects(store.create("project-1", schema, "notes", { title: "x".repeat(81) }), /حتى 80/);
  await assert.rejects(store.list("x".repeat(121), schema, "notes"), /معرّف المشروع/);
  await assert.rejects(store.list("project-1", schema, "missing"), /الجدول غير موجود/);
});

test("mutation approvals bind exact project, operation, table and data and can only be used once", async (t) => {
  const { store } = await makeStore(t);
  const approvalPayload = { projectId: "project-1", schema, operation: "create", table: "notes", record: { title: "approved" } };
  const { approvalToken } = store.createApproval(approvalPayload);
  assert.equal(store.consumeApproval(approvalToken, { ...approvalPayload, record: { title: "changed" } }), false);
  assert.equal(store.consumeApproval(approvalToken, approvalPayload), false);

  const next = store.createApproval(approvalPayload);
  assert.equal(store.consumeApproval(next.approvalToken, approvalPayload), true);
  assert.equal(store.consumeApproval(next.approvalToken, approvalPayload), false);
});

test("reset clears only the addressed project's database", async (t) => {
  const { store } = await makeStore(t);
  await store.create("project-1", schema, "notes", { title: "one" });
  await store.create("project-2", schema, "notes", { title: "two" });
  assert.deepEqual(await store.reset("project-1"), { cleared: true });
  assert.equal((await store.list("project-1", schema, "notes")).total, 0);
  assert.equal((await store.list("project-2", schema, "notes")).total, 1);
});
