"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const SyncStore = require("../sync-store.js");

async function temporaryStore(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-sync-store-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const storePath = path.join(directory, "sync-state.json");
  return { directory, storePath, keyPath: `${storePath}.key` };
}

function emptyData(overrides = {}) {
  return { chats: [], projects: [], memory: "", memoryUpdatedAt: 0, ...overrides };
}

function chat(id, content) {
  return { id, title: id, createdAt: 1, updatedAt: 1, messages: [{ role: "user", content, createdAt: 1 }] };
}

test("stores encrypted snapshots with private files and reopens persisted data", async (t) => {
  const paths = await temporaryStore(t);
  const store = SyncStore.createSyncStore(paths);
  const secretMarker = "sync-content-must-not-be-plaintext";
  const result = store.update({ baseRevision: 0, data: emptyData({ memory: secretMarker, memoryUpdatedAt: 123 }) });
  assert.equal(result.revision, 1);
  assert.equal(result.changed, true);

  const serialized = await fs.readFile(paths.storePath, "utf8");
  assert.doesNotMatch(serialized, new RegExp(secretMarker));
  assert.equal(JSON.parse(serialized).algorithm, "aes-256-gcm");
  assert.equal((await fs.stat(paths.storePath)).mode & 0o777, 0o600);
  assert.equal((await fs.stat(paths.keyPath)).mode & 0o777, 0o600);
  assert.equal((await fs.stat(paths.directory)).mode & 0o777, 0o700);

  await fs.chmod(paths.directory, 0o755);
  await fs.chmod(paths.keyPath, 0o644);
  const reopened = SyncStore.createSyncStore(paths);
  assert.equal((await fs.stat(paths.keyPath)).mode & 0o777, 0o600);
  assert.equal((await fs.stat(paths.directory)).mode & 0o777, 0o700);
  assert.equal(reopened.get().revision, 1);
  assert.deepEqual(reopened.get().data, emptyData({ memory: secretMarker, memoryUpdatedAt: 123 }));
});

test("merges valid stale revisions and reports when the base revision has expired", async (t) => {
  const paths = await temporaryStore(t);
  const store = SyncStore.createSyncStore(paths);
  let knownRevision = 0;
  let data = emptyData();
  for (let index = 1; index <= 6; index += 1) {
    data = { ...data, chats: [...data.chats, chat(`chat-${index}`, `message-${index}`)] };
    const result = store.update({ baseRevision: knownRevision, data });
    knownRevision = result.revision;
  }
  assert.equal(knownRevision, 6);

  assert.throws(() => store.update({ baseRevision: 0, data: emptyData({ chats: [chat("stale", "from an offline device")] }) }), (error) => {
    assert.equal(error.status, 409);
    assert.equal(error.baseUnavailable, true);
    assert.equal(error.current.revision, 6);
    assert.equal(error.current.data.chats.length, 6);
    return true;
  });

  const merged = {
    ...data,
    chats: [...data.chats, chat("stale", "from an offline device")],
  };
  const recovered = store.update({ baseRevision: 6, data: merged });
  assert.equal(recovered.revision, 7);
  assert.ok(recovered.data.chats.some((item) => item.id === "stale"));
});

test("recovers from a missing key only when no encrypted data exists and detects tampering", async (t) => {
  const paths = await temporaryStore(t);
  const store = SyncStore.createSyncStore(paths);
  store.update({ baseRevision: 0, data: emptyData({ memory: "encrypted memory" }) });
  const original = await fs.readFile(paths.storePath);

  await fs.unlink(paths.keyPath);
  assert.throws(() => SyncStore.createSyncStore(paths), /المفتاح الأصلي/);
  await fs.writeFile(paths.keyPath, crypto.randomBytes(32), { mode: 0o600 });
  await fs.chmod(paths.keyPath, 0o600);
  await fs.writeFile(paths.storePath, Buffer.concat([original, Buffer.from("x")]), { mode: 0o600 });
  assert.throws(() => SyncStore.createSyncStore(paths), /تعذر فتح ملف المزامنة المشفر/);

  const freshPaths = { storePath: path.join(paths.directory, "fresh.json"), keyPath: path.join(paths.directory, "fresh.key") };
  const fresh = SyncStore.createSyncStore(freshPaths);
  assert.equal(fresh.get().revision, 0);
  await fs.unlink(freshPaths.keyPath);
  assert.equal(SyncStore.createSyncStore(freshPaths).get().revision, 0);
});

test("rejects malformed sync state and duplicate identifiers", () => {
  assert.throws(() => SyncStore.normalizeSyncData({ chats: [], projects: [], memory: 9 }), { status: 400 });
  assert.throws(() => SyncStore.normalizeSyncData({
    chats: [chat("duplicate", "one"), chat("duplicate", "two")],
    projects: [], memory: "", memoryUpdatedAt: 0,
  }), { status: 400 });
  assert.throws(() => SyncStore.normalizeSyncData({
    chats: [],
    projects: [{ id: "bad", name: "مشروع", html: "<x>", context: { notes: [{ title: 123, content: "نص" }] } }],
    memory: "", memoryUpdatedAt: 0,
  }), { status: 400 });
});

test("normalizes out-of-range timestamps in synchronized memory and project records", () => {
  const normalized = SyncStore.normalizeSyncData({
    chats: [{ ...chat("c1", "hello"), updatedAt: Number.MAX_VALUE }],
    projects: [{
      id: "p1", name: "مشروع", html: "<main></main>", createdAt: Number.MAX_VALUE, updatedAt: Number.MAX_VALUE,
      context: {
        memory: "ذاكرة",
        notes: [{ id: "n1", title: "ملاحظة", content: "نص", createdAt: Number.MAX_VALUE, updatedAt: Number.MAX_VALUE }],
        files: [{ id: "f1", name: "notes.txt", content: "نص", createdAt: Number.MAX_VALUE }],
      },
      checkpoints: [{ id: "cp1", name: "نقطة", html: "<main></main>", createdAt: Number.MAX_VALUE }],
    }],
    memory: "ذاكرة عامة", memoryUpdatedAt: Number.MAX_VALUE,
  });

  assert.equal(normalized.memoryUpdatedAt, 0);
  assert.ok(Number.isSafeInteger(normalized.chats[0].updatedAt));
  assert.ok(Number.isSafeInteger(normalized.projects[0].updatedAt));
  assert.ok(Number.isSafeInteger(normalized.projects[0].context.notes[0].updatedAt));
  assert.ok(Number.isSafeInteger(normalized.projects[0].context.files[0].createdAt));
  assert.ok(Number.isSafeInteger(normalized.projects[0].checkpoints[0].createdAt));
});
