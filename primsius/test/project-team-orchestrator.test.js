"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createBackgroundTaskManager } = require("../background-tasks.js");
const TeamOrchestrator = require("../project-team-orchestrator.js");
const ProjectTeamReview = require("../public/project-team-review.js");

async function waitFor(manager, id, projectId, predicate, timeout = 2500) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const task = manager.get(id, projectId);
    if (predicate(task)) return task;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Project team task ${id} did not reach the expected state.`);
}

function makeManager(options = {}) {
  const backgroundTasks = createBackgroundTaskManager({ maxTasks: 24, ...options });
  const teamTasks = TeamOrchestrator.createProjectTeamOrchestrator({ backgroundTasks, workerAdapter: async ({ role, roleLabel }) => ({ summary: `${roleLabel} reviewed`, proposals: [`Review ${role}.`] }), ...options });
  return { backgroundTasks, teamTasks };
}

test("project team validates role assignments and rejects malformed or oversized requests", () => {
  assert.throws(() => TeamOrchestrator.validateTeamRequest({ projectId: "p", goal: "x" }), /هدفًا/);
  assert.throws(() => TeamOrchestrator.validateTeamRequest({ projectId: "p", goal: "Build a feature", roles: ["frontend", "frontend"] }), /أدوار/);
  assert.throws(() => TeamOrchestrator.validateTeamRequest({ projectId: "p", goal: "Build a feature", extra: true }), /غير صالح/);
  assert.throws(() => TeamOrchestrator.validateTeamRequest({ projectId: "\u0000", goal: "Build a feature" }), /معرّف المشروع/);
  assert.equal(TeamOrchestrator.validateTeamRequest({ projectId: "p", goal: "Build a feature" }).roles.length, 3);
});

test("mock specialists run in order and return review-only proposals without applying changes", async () => {
  const visited = [];
  const { teamTasks } = makeManager({ workerAdapter: async ({ role, projectId, goal }) => {
    visited.push({ role, projectId, goal });
    return { summary: `${role} review`, proposals: [`Consider ${role}.`] };
  } });
  const submitted = teamTasks.submit({ projectId: "project-A", goal: "Add a welcome page" });
  const completed = await waitFor(teamTasks, submitted.id, "project-A", (task) => task.status === "completed");

  assert.deepEqual(visited.map((item) => item.role), ["frontend", "backend", "tests"]);
  assert.ok(visited.every((item) => item.projectId === "project-A" && item.goal === "Add a welcome page"));
  assert.deepEqual(completed.workers.map((worker) => worker.status), ["completed", "completed", "completed"]);
  assert.equal(completed.workflow, "project-team");
  assert.equal(completed.mode, "mock");
  assert.equal(completed.reviewOnly, true);
  assert.equal(completed.approvalRequired, true);
  assert.equal(completed.applied, false);
  assert.equal(completed.workers[0].summary, "frontend review");
  assert.equal(typeof teamTasks.apply, "undefined");
  assert.equal(completed.workers.some((worker) => Object.hasOwn(worker, "patch") || Object.hasOwn(worker, "diff")), false);
});

test("project task listings and controls are isolated by exact project ID", async () => {
  const { teamTasks } = makeManager();
  const taskA = teamTasks.submit({ projectId: "project-A", goal: "Plan A" });
  const taskB = teamTasks.submit({ projectId: "project-B", goal: "Plan B" });
  assert.equal(teamTasks.get(taskA.id, "project-B"), null);
  assert.equal(teamTasks.pause(taskA.id, "project-B"), null);
  assert.deepEqual(teamTasks.list("project-A").map((task) => task.id), [taskA.id]);
  const cancelled = teamTasks.cancel(taskB.id, "project-B");
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(teamTasks.list("project-A").map((task) => task.projectId), ["project-A"]);
});

test("running project teams pause at a safe boundary and resume without repeating a completed worker", async () => {
  let releaseFirstWorker;
  let firstWorkerStarted;
  const started = new Promise((resolve) => { firstWorkerStarted = resolve; });
  const firstWorkerGate = new Promise((resolve) => { releaseFirstWorker = resolve; });
  const backgroundTasks = createBackgroundTaskManager({ maxTasks: 24 });
  const teamTasks = TeamOrchestrator.createProjectTeamOrchestrator({
    backgroundTasks,
    workerAdapter: async ({ role }) => {
      if (role === "frontend") {
        firstWorkerStarted();
        await firstWorkerGate;
      }
      return { summary: `${role} done`, proposals: [] };
    },
  });
  const submitted = teamTasks.submit({ projectId: "project-pause", goal: "Pause safely" });
  await started;
  assert.equal(teamTasks.pause(submitted.id, "project-pause").status, "pausing");
  releaseFirstWorker();
  const paused = await waitFor(teamTasks, submitted.id, "project-pause", (task) => task.status === "paused");
  assert.equal(paused.workers[0].status, "completed");
  assert.equal(paused.workers[1].status, "queued");
  assert.equal(teamTasks.resume(submitted.id, "project-pause").status, "running");
  const completed = await waitFor(teamTasks, submitted.id, "project-pause", (task) => task.status === "completed");
  assert.deepEqual(completed.workers.map((worker) => worker.status), ["completed", "completed", "completed"]);
});

test("cancelling an active team aborts its worker and does not apply a proposal", async () => {
  const backgroundTasks = createBackgroundTaskManager({ maxTasks: 24 });
  const teamTasks = TeamOrchestrator.createProjectTeamOrchestrator({
    backgroundTasks,
    workerAdapter: ({ signal }) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
    }),
  });
  const submitted = teamTasks.submit({ projectId: "project-cancel", goal: "Cancel this work" });
  await waitFor(teamTasks, submitted.id, "project-cancel", (task) => task.status === "running");
  const cancelled = teamTasks.cancel(submitted.id, "project-cancel");
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.applied, false);
  assert.ok(cancelled.workers.every((worker) => worker.status === "cancelled"));
});

test("invalid worker outputs fail closed instead of exposing patches or applying data", async () => {
  const { teamTasks } = makeManager({ workerAdapter: async () => ({ summary: "unexpected", patch: "overwrite project" }) });
  const submitted = teamTasks.submit({ projectId: "project-invalid", goal: "Reject unsafe output" });
  const failed = await waitFor(teamTasks, submitted.id, "project-invalid", (task) => task.status === "failed");
  assert.equal(failed.applied, false);
  assert.match(failed.error, /نتيجة غير قابلة للمراجعة/);
  assert.deepEqual(failed.workers.map((worker) => worker.status), ["failed", "skipped", "skipped"]);
  assert.equal(failed.workers.some((worker) => Object.hasOwn(worker, "patch")), false);
});

test("mock team returns exact ordered diffs and records application only within the owning project", async () => {
  const backgroundTasks = createBackgroundTaskManager({ maxTasks: 24 });
  const teamTasks = TeamOrchestrator.createProjectTeamOrchestrator({ backgroundTasks });
  const projectFiles = { html: "<main>مرحبا</main>", css: "", js: "", database: ProjectTeamReview.DEFAULT_DATABASE_SCHEMA };
  const submitted = teamTasks.submit({ projectId: "project-review", goal: "راجع تحسينات المشروع", projectFiles });
  const completed = await waitFor(teamTasks, submitted.id, "project-review", (task) => task.status === "completed");

  assert.equal(completed.mode, "mock");
  assert.equal(completed.reviewOnly, true);
  assert.equal(completed.applied, false);
  assert.deepEqual(completed.changes.map((change) => change.path), ["index.html", "app.js", "app.js"]);
  assert.equal(completed.changes[0].before, projectFiles.html);
  assert.equal(completed.changes[1].before, "");
  assert.equal(completed.changes[2].before, completed.changes[1].after);
  assert.match(completed.changes[0].after, /frontend review marker/);
  assert.match(completed.changes[2].after, /test review marker/);
  assert.equal(teamTasks.markApplied(completed.id, "another-project", "checkpoint-a"), null);
  assert.equal(teamTasks.markApplied(completed.id, "project-review", "checkpoint-a").applied, true);
  assert.equal(teamTasks.get(completed.id, "project-review").rollbackCheckpointId, "checkpoint-a");
  assert.equal(teamTasks.markApplied(completed.id, "project-review", "checkpoint-a").applied, true);
  assert.throws(() => teamTasks.markApplied(completed.id, "project-review", "checkpoint-b"), /سبق تسجيل تطبيق مختلف/);
});

test("worker cannot introduce a traversal path or a patch based on another project version", async () => {
  const backgroundTasks = createBackgroundTaskManager({ maxTasks: 24 });
  const teamTasks = TeamOrchestrator.createProjectTeamOrchestrator({
    backgroundTasks,
    workerAdapter: async () => ({ summary: "review", proposals: ["unsafe"], changes: [{ path: "../outside.js", before: "", after: "malicious" }] }),
  });
  const submitted = teamTasks.submit({ projectId: "project-unsafe", goal: "رفض مسار غير آمن", projectFiles: { html: "<main></main>", css: "", js: "", database: ProjectTeamReview.DEFAULT_DATABASE_SCHEMA } });
  const failed = await waitFor(teamTasks, submitted.id, "project-unsafe", (task) => task.status === "failed");
  assert.match(failed.error, /مسار المقترح غير مسموح/);
  assert.equal(failed.applied, false);
  assert.deepEqual(failed.changes, []);
});
