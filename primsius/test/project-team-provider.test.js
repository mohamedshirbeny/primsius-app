"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createBackgroundTaskManager } = require("../background-tasks.js");
const ProviderAdapters = require("../provider-adapters.js");
const ProviderConfig = require("../public/provider-config.js");
const Team = require("../project-team-orchestrator.js");
const ProjectTeamProvider = require("../project-team-provider.js");
const Review = require("../public/project-team-review.js");

function providerFixture(env = { OPENAI_API_KEY: "unit-test-key" }) {
  return { env, getProviderStatus: () => ProviderAdapters.providerStatus(env) };
}

function noChanges(role) {
  return { role, summary: `${role} review`, proposals: [`Review ${role}.`], changes: [] };
}

function requestFixture(overrides = {}) {
  return {
    projectId: "local-project-id-never-sent-to-provider",
    goal: "راجع حالة الهاتف",
    roles: ["frontend", "backend", "tests"],
    providerId: "openai",
    model: "gpt-5.4-mini",
    selectedFiles: ["index.html"],
    projectFiles: { html: "<main>local</main>" },
    ...overrides,
  };
}

test("provider team adapter sends one structured request with only goal and selected file content", async () => {
  const fixture = providerFixture();
  let calls = 0;
  let captured;
  const adapter = ProjectTeamProvider.createProviderTeamAdapter({
    ...fixture,
    callProvider: async (providerId, options) => {
      calls += 1;
      captured = { providerId, options };
      return { text: JSON.stringify({ workers: [noChanges("frontend"), noChanges("backend"), noChanges("tests")] }), toolCalls: [] };
    },
  });

  const result = await adapter(requestFixture());
  assert.equal(calls, 1);
  assert.equal(captured.providerId, "openai");
  assert.equal(captured.options.model, "gpt-5.4-mini");
  assert.equal(captured.options.stream, false);
  assert.equal(captured.options.maxResponseBytes, ProjectTeamProvider.MAX_PROVIDER_RESPONSE_BYTES);
  assert.equal(captured.options.structuredOutput, "json_schema");
  assert.equal(ProviderConfig.validateStructuredSchema(captured.options.outputSchema), "");
  const payload = JSON.parse(captured.options.messages[0].content);
  assert.deepEqual(Object.keys(payload).sort(), ["goal", "roleScope", "selectedFiles"]);
  assert.deepEqual(payload.selectedFiles, { "index.html": "<main>local</main>" });
  assert.equal(JSON.stringify(payload).includes("local-project-id-never-sent-to-provider"), false);
  assert.equal(JSON.stringify(payload).includes("UNSELECTED_SECRET"), false);
  assert.deepEqual(payload.roleScope.map((role) => role.editableFiles), [["index.html"], [], []]);
  assert.deepEqual(result.workers.map((worker) => worker.role), ["frontend", "backend", "tests"]);
});

test("provider selection fails closed for missing keys or unverified models without switching providers", async () => {
  let calls = 0;
  const noKey = providerFixture({ OPENAI_API_KEY: "", GEMINI_API_KEY: "" });
  const adapter = ProjectTeamProvider.createProviderTeamAdapter({
    ...noKey,
    callProvider: async () => { calls += 1; throw new Error("unexpected network call"); },
  });
  await assert.rejects(adapter(requestFixture()), (error) => error.status === 503 && /OPENAI_API_KEY/.test(error.message));

  const configured = providerFixture();
  const unverifiedModel = ProjectTeamProvider.createProviderTeamAdapter({
    ...configured,
    callProvider: async () => { calls += 1; throw new Error("unexpected network call"); },
  });
  await assert.rejects(unverifiedModel(requestFixture({ model: "gpt-unverified" })), (error) => error.status === 400 && /كتالوج/.test(error.message));
  assert.equal(calls, 0);
});

test("providers limited to JSON Object use that exact mode without silently changing the selection", async () => {
  const fixture = providerFixture({ GROQ_API_KEY: "unit-test-groq" });
  let captured;
  const adapter = ProjectTeamProvider.createProviderTeamAdapter({
    ...fixture,
    callProvider: async (providerId, options) => {
      captured = { providerId, options };
      return { text: JSON.stringify({ workers: [noChanges("frontend"), noChanges("backend"), noChanges("tests")] }), toolCalls: [] };
    },
  });
  await adapter(requestFixture({ providerId: "groq", model: "llama-3.3-70b-versatile" }));
  assert.equal(captured.providerId, "groq");
  assert.equal(captured.options.structuredOutput, "json_object");
  assert.equal(Object.hasOwn(captured.options, "outputSchema"), false);
});

test("pre-send review token binds the exact request, expires, and can be consumed once without calling a provider", () => {
  const fixture = providerFixture();
  let now = 1_000;
  let tokenIndex = 0;
  const store = ProjectTeamProvider.createProjectTeamReviewStore({
    ...fixture,
    now: () => now,
    createToken: () => `review-token-${String(++tokenIndex).padStart(32, "0")}`,
  });
  const request = requestFixture();
  const review = store.prepare(request);
  assert.equal(review.providerId, "openai");
  assert.equal(review.model, "gpt-5.4-mini");
  assert.deepEqual(review.selectedFiles, ["index.html"]);
  assert.equal(review.selectedChars, request.goal.length + request.projectFiles.html.length);
  assert.deepEqual(store.consume(review.reviewToken), Team.validateTeamRequest(request));
  assert.throws(() => store.consume(review.reviewToken), (error) => error.status === 403);

  const expired = store.prepare(request);
  now += ProjectTeamProvider.REVIEW_TOKEN_TTL_MS + 1;
  assert.throws(() => store.consume(expired.reviewToken), (error) => error.status === 403);
});

test("team orchestrator returns provider diffs only for selected role-owned files and never applies them", async () => {
  const backgroundTasks = createBackgroundTaskManager({ maxTasks: 12 });
  let sent;
  const teamAdapter = async (input) => {
    sent = input;
    const files = input.projectFiles;
    return { workers: [
      { role: "frontend", summary: "واجهة", proposals: ["تحسين الواجهة"], changes: [{ path: "index.html", before: files.html, after: `${files.html}\n<!-- reviewed -->` }] },
      noChanges("backend"),
      { role: "tests", summary: "اختبارات", proposals: ["تحقق من الحالة"], changes: [{ path: "app.js", before: files.js, after: `${files.js}\n// reviewed test` }] },
    ] };
  };
  const tasks = Team.createProjectTeamOrchestrator({ backgroundTasks, teamAdapter });
  const source = { html: "<main>one</main>", js: "export const value = 1;" };
  const submitted = tasks.submit(requestFixture({
    projectId: "p-provider-scope",
    providerId: "openai",
    model: "gpt-5.4-mini",
    selectedFiles: ["index.html", "app.js"],
    projectFiles: source,
  }));
  const deadline = Date.now() + 2000;
  let completed;
  while (Date.now() < deadline) {
    completed = tasks.get(submitted.id, "p-provider-scope");
    if (["completed", "failed"].includes(completed.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(completed.status, "completed");
  assert.equal(completed.mode, "provider");
  assert.deepEqual(sent.selectedFiles, ["index.html", "app.js"]);
  assert.deepEqual(Object.keys(sent.projectFiles).sort(), ["html", "js"]);
  assert.deepEqual(completed.changes.map((change) => change.path), ["index.html", "app.js"]);
  assert.equal(completed.applied, false);
  assert.equal(completed.reviewOnly, true);
});

test("provider proposals that target an unselected or role-owned-out-of-scope file are rejected", async () => {
  const backgroundTasks = createBackgroundTaskManager({ maxTasks: 12 });
  const tasks = Team.createProjectTeamOrchestrator({
    backgroundTasks,
    teamAdapter: async (input) => ({ workers: [
      { role: "frontend", summary: "bad", proposals: ["bad"], changes: [{ path: "app.js", before: "", after: "// not allowed" }] },
      noChanges("backend"),
      noChanges("tests"),
    ] }),
  });
  const submitted = tasks.submit(requestFixture());
  const deadline = Date.now() + 2000;
  let failed;
  while (Date.now() < deadline) {
    failed = tasks.get(submitted.id, submitted.projectId);
    if (["completed", "failed"].includes(failed.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(failed.status, "failed");
  assert.equal(failed.applied, false);
  assert.deepEqual(failed.changes, []);
  assert.match(failed.error, /غير محدد للمشاركة أو خارج نطاق الدور/);
});
