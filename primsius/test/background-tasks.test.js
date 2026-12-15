"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createBackgroundTaskManager } = require("../background-tasks.js");

async function waitFor(manager, id, predicate, timeout = 1500) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const task = manager.get(id);
    if (predicate(task)) return task;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Background task ${id} did not reach the expected state.`);
}

test("background tasks report monotonic progress and retain results on completion", async () => {
  const manager = createBackgroundTaskManager({ createId: () => "complete-1" });
  const submitted = manager.submit({
    type: "test",
    title: "اختبار اكتمال",
    run: async ({ report }) => {
      report(30, "الخطوة الأولى");
      report(12, "لا يتراجع التقدم");
      return { value: 7 };
    },
  });
  assert.equal(submitted.status, "queued");
  const completed = await waitFor(manager, submitted.id, (task) => task.status === "completed");
  assert.equal(completed.progress, 100);
  assert.equal(completed.result.value, 7);
  assert.equal(completed.message, "اكتملت المهمة.");
});

test("running tasks pause at a cooperative checkpoint and can resume", async () => {
  let checkpointReached;
  const reached = new Promise((resolve) => { checkpointReached = resolve; });
  let releaseCheckpoint;
  const checkpointGate = new Promise((resolve) => { releaseCheckpoint = resolve; });
  const manager = createBackgroundTaskManager({ createId: () => "pause-1" });
  const submitted = manager.submit({
    type: "test",
    title: "اختبار الإيقاف",
    run: async ({ report, checkpoint }) => {
      report(20, "بدأت الخطوة");
      checkpointReached();
      await checkpointGate;
      await checkpoint("توقف عند نقطة آمنة.");
      report(80, "استؤنف العمل");
      return { ok: true };
    },
  });
  await reached;
  assert.equal(manager.pause(submitted.id).status, "pausing");
  releaseCheckpoint();
  const paused = await waitFor(manager, submitted.id, (task) => task.status === "paused");
  assert.equal(paused.message, "توقف عند نقطة آمنة.");
  assert.equal(manager.resume(submitted.id).status, "running");
  const completed = await waitFor(manager, submitted.id, (task) => task.status === "completed");
  assert.equal(completed.progress, 100);
});

test("queued tasks can be paused, resumed, and cancelled", async () => {
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const manager = createBackgroundTaskManager({ createId: (() => { let n = 0; return () => `queue-${++n}`; })() });
  const first = manager.submit({ type: "test", title: "الأولى", run: async () => { await firstGate; return "done"; } });
  const second = manager.submit({ type: "test", title: "الثانية", run: async () => "done" });
  await waitFor(manager, first.id, (task) => task.status === "running");
  assert.equal(manager.pause(second.id).status, "paused");
  assert.equal(manager.cancel(second.id).status, "cancelled");
  releaseFirst();
  await waitFor(manager, first.id, (task) => task.status === "completed");
  assert.equal(manager.get(second.id).status, "cancelled");
});

test("cancelling an active task aborts its runner and failures are recorded", async () => {
  const manager = createBackgroundTaskManager({ createId: (() => { let n = 0; return () => `end-${++n}`; })() });
  const cancellable = manager.submit({
    type: "test",
    title: "قابلة للإلغاء",
    run: ({ signal }) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
    }),
  });
  await waitFor(manager, cancellable.id, (task) => task.status === "running");
  assert.equal(manager.cancel(cancellable.id).status, "cancelled");

  const failed = manager.submit({ type: "test", title: "فاشلة", run: async () => { throw new Error("تعذر الاختبار"); } });
  const failure = await waitFor(manager, failed.id, (task) => task.status === "failed");
  assert.equal(failure.error, "تعذر الاختبار");
  assert.equal(failure.progress, 0);
});
