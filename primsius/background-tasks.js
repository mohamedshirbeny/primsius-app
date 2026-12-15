"use strict";

const { randomUUID } = require("node:crypto");

const TERMINAL = new Set(["completed", "failed", "cancelled"]);
const ALLOWED_STATUSES = new Set(["queued", "running", "pausing", "paused", ...TERMINAL]);

function createBackgroundTaskManager({ maxTasks = 12, createId = randomUUID, now = Date.now } = {}) {
  const records = new Map();
  const queue = [];
  let activeTaskId = null;

  function touch(task) {
    task.updatedAt = now();
  }

  function publicTask(task) {
    const result = task.result === undefined ? {} : { result: task.result };
    const error = task.error ? { error: task.error } : {};
    return {
      id: task.id,
      type: task.type,
      title: task.title,
      status: task.status,
      progress: task.progress,
      message: task.message,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      ...(task.startedAt ? { startedAt: task.startedAt } : {}),
      ...(task.finishedAt ? { finishedAt: task.finishedAt } : {}),
      ...error,
      ...result,
    };
  }

  function trimCompleted() {
    while (records.size >= maxTasks) {
      const oldest = [...records.values()].find((task) => TERMINAL.has(task.status));
      if (!oldest) throw Object.assign(new Error("وصلت إلى الحد الأقصى للمهام النشطة."), { code: "task_limit" });
      records.delete(oldest.id);
      const queuedIndex = queue.indexOf(oldest.id);
      if (queuedIndex >= 0) queue.splice(queuedIndex, 1);
    }
  }

  function update(task, fields) {
    Object.assign(task, fields);
    touch(task);
  }

  function pump() {
    if (activeTaskId) return;
    const queuedIndex = queue.findIndex((id) => records.get(id)?.status === "queued");
    if (queuedIndex < 0) return;
    const taskId = queue.splice(queuedIndex, 1)[0];
    const task = records.get(taskId);
    if (!task) return;
    activeTaskId = task.id;
    void execute(task);
  }

  async function execute(task) {
    const controller = task.controller;
    try {
      if (task.status !== "queued") return;
      update(task, { status: "running", startedAt: now(), message: "بدأ تنفيذ المهمة." });
      const result = await task.run({
        signal: controller.signal,
        report(progress, message) {
          if (TERMINAL.has(task.status) || controller.signal.aborted) return;
          const safeProgress = Number.isFinite(progress) ? Math.max(task.progress, Math.min(99, Math.floor(progress))) : task.progress;
          update(task, { progress: safeProgress, message: String(message || task.message).slice(0, 240) });
        },
        async checkpoint(message) {
          if (controller.signal.aborted || task.status === "cancelled") throw Object.assign(new Error("تم إلغاء المهمة."), { name: "AbortError" });
          if (!task.pauseRequested) return;
          task.pauseRequested = false;
          task.pauseGate = {};
          task.pauseGate.promise = new Promise((resolve) => { task.pauseGate.resolve = resolve; });
          update(task, { status: "paused", message: String(message || "المهمة متوقفة مؤقتًا.").slice(0, 240) });
          await task.pauseGate.promise;
          task.pauseGate = null;
          if (controller.signal.aborted || task.status === "cancelled") throw Object.assign(new Error("تم إلغاء المهمة."), { name: "AbortError" });
          update(task, { status: "running", message: "استؤنف تنفيذ المهمة." });
        },
      });
      if (controller.signal.aborted || task.status === "cancelled") return;
      update(task, { status: "completed", progress: 100, message: "اكتملت المهمة.", result, finishedAt: now() });
    } catch (error) {
      if (task.status !== "cancelled") {
        if (controller.signal.aborted || error?.name === "AbortError") {
          update(task, { status: "cancelled", message: "أُلغيت المهمة.", finishedAt: now() });
        } else {
          update(task, { status: "failed", message: "تعذر إكمال المهمة.", error: String(error?.message || "حدث خطأ غير متوقع.").slice(0, 300), finishedAt: now() });
        }
      }
    } finally {
      if (activeTaskId === task.id) activeTaskId = null;
      pump();
    }
  }

  function submit({ type, title, run }) {
    if (typeof run !== "function") throw new TypeError("A background task requires a run function.");
    trimCompleted();
    const createdAt = now();
    const task = {
      id: createId(),
      type: String(type || "task").slice(0, 40),
      title: String(title || "مهمة جديدة").slice(0, 120),
      status: "queued",
      progress: 0,
      message: "في قائمة الانتظار.",
      createdAt,
      updatedAt: createdAt,
      run,
      controller: new AbortController(),
      pauseRequested: false,
      pauseGate: null,
    };
    records.set(task.id, task);
    queue.push(task.id);
    queueMicrotask(pump);
    return publicTask(task);
  }

  function get(id) {
    const task = records.get(id);
    return task ? publicTask(task) : null;
  }

  function list() {
    return [...records.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(publicTask);
  }

  function pause(id) {
    const task = records.get(id);
    if (!task) return null;
    if (task.status === "queued") {
      update(task, { status: "paused", message: "المهمة متوقفة قبل أن تبدأ." });
    } else if (task.status === "running") {
      task.pauseRequested = true;
      update(task, { status: "pausing", message: "سيتم الإيقاف المؤقت بعد انتهاء خطوة المزود الجارية." });
    }
    return publicTask(task);
  }

  function resume(id) {
    const task = records.get(id);
    if (!task) return null;
    if (task.status === "paused") {
      if (task.pauseGate) {
        update(task, { status: "running", message: "جارٍ استئناف المهمة." });
        task.pauseGate.resolve();
      } else {
        update(task, { status: "queued", message: "عادت المهمة إلى قائمة التنفيذ." });
        queueMicrotask(pump);
      }
    }
    return publicTask(task);
  }

  function cancel(id) {
    const task = records.get(id);
    if (!task) return null;
    if (!TERMINAL.has(task.status)) {
      update(task, { status: "cancelled", message: "أُلغيت المهمة.", finishedAt: now() });
      task.controller.abort();
      task.pauseGate?.resolve();
      if (activeTaskId !== task.id) queueMicrotask(pump);
    }
    return publicTask(task);
  }

  return { submit, get, list, pause, resume, cancel };
}

module.exports = { createBackgroundTaskManager, ALLOWED_STATUSES };
