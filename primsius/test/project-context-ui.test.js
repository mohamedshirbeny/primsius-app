"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { TextEncoder } = require("node:util");
const BuilderCore = require("../public/app-builder-core.js");
const ToolLayer = require("../public/tool-layer.js");
const SyncCore = require("../public/sync-core.js");
const McpInvocation = require("../public/mcp-invocation.js");
const ProviderConfig = require("../public/provider-config.js");
const ProviderRecommendations = require("../public/provider-recommendations.js");
const ChatStream = require("../public/chat-stream.js");

test("loads sync-core before the application bootstrap", () => {
  const html = fs.readFileSync(require.resolve("../public/index.html"), "utf8");
  const syncCoreIndex = html.indexOf('<script src="/sync-core.js" defer></script>');
  const mcpClientIndex = html.indexOf('<script src="/mcp-invocation.js" defer></script>');
  const teamReviewIndex = html.indexOf('<script src="/project-team-review.js" defer></script>');
  const providerConfigIndex = html.indexOf('<script src="/provider-config.js" defer></script>');
  const providerRecommendationsIndex = html.indexOf('<script src="/provider-recommendations.js" defer></script>');
  const chatStreamIndex = html.indexOf('<script src="/chat-stream.js" defer></script>');
  const appIndex = html.indexOf('<script src="/app.js" defer></script>');
  assert.ok(syncCoreIndex >= 0);
  assert.ok(mcpClientIndex > syncCoreIndex);
  assert.ok(teamReviewIndex > mcpClientIndex);
  assert.ok(providerConfigIndex > teamReviewIndex);
  assert.ok(providerRecommendationsIndex > providerConfigIndex);
  assert.ok(chatStreamIndex > providerRecommendationsIndex);
  assert.ok(appIndex > chatStreamIndex);
});

function createAppHarness() {
  const store = new Map();
  store.set("primsius-v1", JSON.stringify({
    projects: [
      { id: "p1", name: "مشروع أول", html: "<main>1</main>", context: { memory: "ذاكرة أولى", notes: [{ id: "n1", kind: "decision", title: "قرار أول", content: "خيار خاص" }], files: [{ id: "f1", name: "brief.md", content: "مرجع خاص" }] } },
      { id: "p2", name: "مشروع ثان", html: "<main>2</main>", context: { memory: "ذاكرة ثانية", notes: [], files: [] } },
    ],
    chats: [],
    tasks: [],
    memory: "ذاكرة عامة",
    chatProjectId: "p1",
    currentChatId: null,
  }));
  const listeners = {};
  const app = { innerHTML: "", addEventListener(type, listener) { listeners[type] = listener; } };
  const elements = new Map([
    ["app", app],
    ["toast-region", { append() {} }],
  ]);
  const preflightFrames = [];
  const document = {
    body: { append(frame) { frame.onload?.(); } },
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, { style: {}, scrollTop: 0, scrollHeight: 0, addEventListener() {}, focus() {}, setSelectionRange() {}, querySelector() { return null; } });
      return elements.get(id);
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement(tag) {
      if (tag === "iframe") {
        const attributes = {};
        const messages = [];
        const contentWindow = { postMessage(message) {
          messages.push(message);
          if (message.channel === "primsius-preview-source") {
            queueMicrotask(() => listeners["window:message"]?.({
              source: contentWindow,
              data: { channel: "primsius-preview", token: message.token, type: "ready" },
            }));
          }
        } };
        const frame = { attributes, contentWindow, messages, dispatchMessage(data) { listeners["window:message"]?.({ source: contentWindow, data }); }, setAttribute(name, value) { attributes[name] = value; }, remove() { this.removed = true; } };
        preflightFrames.push(frame);
        return frame;
      }
      return { className: "", textContent: "", remove() {}, click() {} };
    },
  };
  let latestChatRequest = null;
  const chatRequests = [];
  const chatReplies = [];
  const confirmationPrompts = [];
  let confirmationResponse = true;
  const backgroundTasks = [];
  const backgroundActions = [];
  const projectTeamTasks = [];
  const projectTeamActions = [];
  const projectTeamRequests = [];
  const projectTeamReviewRequests = [];
  const pendingTeamReviews = new Map();
  const exportedBlobs = [];
  let latestBackgroundRequest = null;
  const providerStatus = Object.fromEntries(ProviderConfig.PROVIDER_IDS.map((id) => {
    const provider = ProviderConfig.PROVIDERS[id];
    return [id, { label: provider.label, keyName: provider.keyName, configured: ["gemini", "deepseek"].includes(id), defaultModel: provider.defaultModel, models: [...provider.models], imageInput: provider.capabilities.imageInput, capabilities: { ...provider.capabilities } }];
  }));
  const connectorStatus = {
    version: 1,
    policy: { credentials: "server-only", userSuppliedUrls: false },
    connectors: [],
  };
  const deviceStatus = {
    computer: { connected: true, platform: "linux", permissions: { read: false, write: false, screenCapture: false, desktopInput: false }, workspace: { exists: false, label: "Primsius-Workspace" }, capabilities: { listTextFiles: true, readTextFiles: true, writeTextFiles: true, screenCapture: false, desktopInput: false, keyboardAndMouse: false, launchApplications: false } },
    mobile: { connected: false, available: false, devices: [], permissions: { control: false, screenCapture: false }, capabilities: { control: false, screenCapture: false } },
  };
  const deviceFiles = [];
  const deviceDeleteRequests = [];
  const screenCaptureRequests = [];
  const desktopInputRequests = [];
  const mobileInputRequests = [];
  const mobileCaptureRequests = [];
  const mobileWirelessRequests = [];
  const syncRequests = [];
  const mcpRequests = [];
  const mcpReviews = new Map();
  let mcpRequestGate = null;
  const fetch = async (url, options = {}) => {
    if (url === "/api/sync?since=0") return { ok: true, json: async () => ({ revision: 0, changed: false }) };
    if (url === "/api/sync" && options.method === "PUT") {
      const body = JSON.parse(options.body);
      syncRequests.push(body);
      return { ok: true, json: async () => ({ revision: 0, data: body.data, changed: false }) };
    }
    if (url === "/api/providers") return { ok: true, json: async () => ({ providers: providerStatus }) };
    if (url === "/api/connectors") return { ok: true, json: async () => connectorStatus };
    if (["/api/connectors/review", "/api/connectors/approval", "/api/connectors/invoke"].includes(url) && options.method === "POST") {
      const body = JSON.parse(options.body);
      mcpRequests.push({ url, body });
      const gate = mcpRequestGate;
      mcpRequestGate = null;
      if (gate) await gate.promise;
      if (url === "/api/connectors/review") {
        const connector = connectorStatus.connectors.find((item) => item.id === body.connectorId);
        const tool = connector?.operations?.find((item) => item.id === body.toolId);
        const args = { ...body.args };
        if (typeof args.query === "string") args.query = args.query.trim();
        if (typeof args.title === "string") args.title = args.title.trim();
        const review = { reviewToken: `mock-review-${mcpReviews.size + 1}`, expiresInMs: 30_000, connector: connector.id, connectorName: connector.name, tool: tool.id, toolName: tool.name, description: tool.description, access: tool.access, args };
        mcpReviews.set(review.reviewToken, review);
        return { ok: true, json: async () => review };
      }
      if (url === "/api/connectors/approval") return { ok: true, json: async () => ({ approvalToken: "mock-approval-once", expiresInMs: 30_000 }) };
      return { ok: true, json: async () => ({ connector: body.connectorId, tool: body.toolId, data: { accepted: true, args: body.args } }) };
    }
    if (url === "/api/device/status") return { ok: true, json: async () => JSON.parse(JSON.stringify(deviceStatus)) };
    if (url === "/api/device/mobile/status") return { ok: true, json: async () => ({ mobile: JSON.parse(JSON.stringify(deviceStatus.mobile)) }) };
    if (url === "/api/device/mobile/wireless/approval" && options.method === "POST") {
      mobileWirelessRequests.push({ url, body: JSON.parse(options.body) });
      return { ok: true, json: async () => ({ approvalToken: "wireless-once" }) };
    }
    if (url === "/api/device/mobile/wireless" && options.method === "POST") {
      const body = JSON.parse(options.body);
      mobileWirelessRequests.push({ url, body });
      return { ok: true, json: async () => body.operation === "pair" ? { paired: true, endpoint: `${body.host}:${body.port}` } : { connected: true, endpoint: `${body.host}:${body.port}` } };
    }
    if (url === "/api/device/mobile/permissions" && options.method === "POST") {
      deviceStatus.mobile.permissions = JSON.parse(options.body);
      return { ok: true, json: async () => ({ permissions: { ...deviceStatus.mobile.permissions } }) };
    }
    if (url === "/api/device/mobile/input/approval" && options.method === "POST") {
      mobileInputRequests.push({ url, body: JSON.parse(options.body) });
      return { ok: true, json: async () => ({ approvalToken: "mobile-input-once" }) };
    }
    if (url === "/api/device/mobile/input" && options.method === "POST") {
      const body = JSON.parse(options.body);
      mobileInputRequests.push({ url, body });
      return { ok: true, json: async () => ({ type: body.action.type, performed: true, serial: body.serial }) };
    }
    if (url === "/api/device/mobile/screen-capture/approval" && options.method === "POST") {
      mobileCaptureRequests.push({ url, body: JSON.parse(options.body) });
      return { ok: true, json: async () => ({ approvalToken: "mobile-capture-once" }) };
    }
    if (url === "/api/device/mobile/screen-capture" && options.method === "POST") {
      const body = JSON.parse(options.body);
      mobileCaptureRequests.push({ url, body });
      return { ok: true, json: async () => ({ mimeType: "image/png", data: "iVBORw0KGgo=", size: 8 }) };
    }
    if (url === "/api/device/permissions" && options.method === "POST") {
      deviceStatus.computer.permissions = JSON.parse(options.body);
      return { ok: true, json: async () => ({ permissions: { ...deviceStatus.computer.permissions } }) };
    }
    if (url === "/api/device/screen-capture/approval" && options.method === "POST") {
      screenCaptureRequests.push({ url, body: JSON.parse(options.body) });
      return { ok: true, json: async () => ({ approvalToken: "capture-once" }) };
    }
    if (url === "/api/device/screen-capture" && options.method === "POST") {
      const body = JSON.parse(options.body);
      screenCaptureRequests.push({ url, body });
      if (!body.approvalToken) return { ok: false, status: 403, json: async () => ({ error: "approval_required" }) };
      return { ok: true, json: async () => ({ mimeType: "image/png", data: "iVBORw0KGgo=", size: 8 }) };
    }
    if (url === "/api/device/desktop-input/approval" && options.method === "POST") {
      desktopInputRequests.push({ url, body: JSON.parse(options.body), signal: options.signal });
      return { ok: true, json: async () => ({ approvalToken: "input-once" }) };
    }
    if (url === "/api/device/desktop-input" && options.method === "POST") {
      const body = JSON.parse(options.body);
      desktopInputRequests.push({ url, body, signal: options.signal });
      if (!body.approvalToken) return { ok: false, status: 403, json: async () => ({ error: "approval_required" }) };
      return { ok: true, json: async () => ({ type: body.action.type, performed: true }) };
    }
    if (url === "/api/device/files" && options.method === "PUT") {
      const body = JSON.parse(options.body);
      if (!body.approvalToken) return { ok: false, status: 403, json: async () => ({ error: "approval_required" }) };
      const existing = deviceFiles.find((item) => item.name === body.name);
      if (existing) existing.content = body.content;
      else deviceFiles.push({ name: body.name, content: body.content });
      return { ok: true, json: async () => ({ file: { name: body.name } }) };
    }
    if (url === "/api/device/preview-write" && options.method === "POST") {
      const { name } = JSON.parse(options.body);
      return { ok: true, json: async () => ({ name, exists: deviceFiles.some((file) => file.name === name), operation: deviceFiles.some((file) => file.name === name) ? "replace" : "create" }) };
    }
    if (url === "/api/device/preview-delete" && options.method === "POST") {
      const body = JSON.parse(options.body);
      deviceDeleteRequests.push({ url, body });
      const file = deviceFiles.find((item) => item.name === body.name);
      if (!file) return { ok: false, status: 404, json: async () => ({ error: "الملف غير موجود" }) };
      return { ok: true, json: async () => ({ previewToken: "delete-preview-once", name: file.name, size: file.content.length }) };
    }
    if (url === "/api/device/delete-approvals" && options.method === "POST") {
      const body = JSON.parse(options.body);
      deviceDeleteRequests.push({ url, body });
      return { ok: true, json: async () => ({ approvalToken: "delete-once" }) };
    }
    if (url === "/api/device/files" && options.method === "DELETE") {
      const body = JSON.parse(options.body);
      deviceDeleteRequests.push({ url, body });
      if (body.approvalToken !== "delete-once") return { ok: false, status: 403, json: async () => ({ error: "approval_required" }) };
      const index = deviceFiles.findIndex((item) => item.name === body.name);
      if (index < 0) return { ok: false, status: 404, json: async () => ({ error: "الملف غير موجود" }) };
      const [file] = deviceFiles.splice(index, 1);
      return { ok: true, json: async () => ({ file: { name: file.name, deleted: true, size: file.content.length } }) };
    }
    if (url === "/api/device/files") return { ok: true, json: async () => ({ files: deviceFiles.map((file) => ({ name: file.name, size: file.content.length })) }) };
    if (url.startsWith("/api/device/file?name=")) {
      const name = decodeURIComponent(url.split("=")[1]);
      const file = deviceFiles.find((item) => item.name === name);
      return file ? { ok: true, json: async () => ({ file: { ...file } }) } : { ok: false, status: 404, json: async () => ({ error: "missing" }) };
    }
    if (url === "/api/device/approvals" && options.method === "POST") return { ok: true, json: async () => ({ approvalToken: "test-approval" }) };
    if (url === "/api/background-tasks" && options.method === "POST") {
      const input = JSON.parse(options.body);
      latestBackgroundRequest = input;
      const task = { id: `bg-${backgroundTasks.length + 1}`, type: "app-generation", title: `إنشاء تطبيق: ${input.prompt || "من صورة مرجعية"}`, status: "queued", progress: 0, message: "في قائمة الانتظار.", createdAt: Date.now(), updatedAt: Date.now() };
      backgroundTasks.unshift(task);
      return { ok: true, status: 202, json: async () => ({ task }) };
    }
    if (url === "/api/background-tasks") return { ok: true, json: async () => ({ tasks: backgroundTasks }) };
    const backgroundRoute = url.match(/^\/api\/background-tasks\/([^/]+)\/(pause|resume|cancel)$/);
    if (backgroundRoute) {
      const task = backgroundTasks.find((item) => item.id === backgroundRoute[1]);
      if (!task) return { ok: false, status: 404, json: async () => ({ error: "المهمة غير موجودة." }) };
      const action = backgroundRoute[2];
      backgroundActions.push({ id: task.id, action });
      task.status = action === "pause" ? "paused" : action === "resume" ? "queued" : "cancelled";
      task.updatedAt = Date.now();
      return { ok: true, json: async () => ({ task }) };
    }
    if (url === "/api/project-teams/review" && options.method === "POST") {
      const input = JSON.parse(options.body);
      projectTeamReviewRequests.push(input);
      const reviewToken = `team-review-${projectTeamReviewRequests.length}`;
      const review = { reviewToken, projectId: input.projectId, providerId: input.providerId, providerLabel: providerStatus[input.providerId]?.label || input.providerId, model: input.model, selectedFiles: input.selectedFiles, selectedChars: input.goal.length + Object.values(input.projectFiles).reduce((sum, content) => sum + content.length, 0), roleCount: 3, expiresAt: Date.now() + 300000 };
      pendingTeamReviews.set(reviewToken, input);
      return { ok: true, json: async () => ({ review }) };
    }
    if (url === "/api/project-teams" && options.method === "POST") {
      const input = JSON.parse(options.body);
      projectTeamRequests.push(input);
      const reviewed = pendingTeamReviews.get(input.reviewToken);
      if (!reviewed) return { ok: false, status: 403, json: async () => ({ error: "review expired" }) };
      pendingTeamReviews.delete(input.reviewToken);
      const task = {
        id: `team-${projectTeamTasks.length + 1}`,
        projectId: reviewed.projectId,
        workflow: "project-team",
        mode: "provider",
        providerId: reviewed.providerId,
        model: reviewed.model,
        selectedFiles: reviewed.selectedFiles,
        title: `فريق المشروع: ${reviewed.goal}`,
        status: "queued",
        progress: 0,
        message: "في قائمة الانتظار.",
        workers: ["frontend", "backend", "tests"].map((role) => ({ role, label: role, status: "queued" })),
        reviewOnly: true,
        approvalRequired: true,
        applied: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      projectTeamTasks.unshift(task);
      return { ok: true, status: 202, json: async () => ({ task }) };
    }
    if (url.startsWith("/api/project-teams?")) {
      const projectId = new URL(url, "http://localhost").searchParams.get("projectId");
      return { ok: true, json: async () => ({ tasks: projectTeamTasks.filter((task) => task.projectId === projectId) }) };
    }
    const projectTeamRoute = url.match(/^\/api\/project-teams\/([^/]+)\/(pause|resume|cancel|applied)$/);
    if (projectTeamRoute && options.method === "POST") {
      const body = JSON.parse(options.body);
      const task = projectTeamTasks.find((item) => item.id === projectTeamRoute[1] && item.projectId === body.projectId);
      if (!task) return { ok: false, status: 404, json: async () => ({ error: "مهمة الفريق غير موجودة ضمن هذا المشروع." }) };
      const action = projectTeamRoute[2];
      projectTeamActions.push({ id: task.id, projectId: body.projectId, action });
      if (action === "applied") {
        task.applied = true;
        task.rollbackCheckpointId = body.checkpointId;
      } else task.status = action === "pause" ? "paused" : action === "resume" ? "queued" : "cancelled";
      task.updatedAt = Date.now();
      return { ok: true, json: async () => ({ task }) };
    }
    if (url === "/api/chat") {
      latestChatRequest = JSON.parse(options.body);
      chatRequests.push(latestChatRequest);
      const reply = chatReplies.length ? chatReplies.shift() : "رد تجريبي";
      if (reply && typeof reply === "object" && reply.headers?.get && reply.body?.getReader) return reply;
      return { ok: true, json: async () => reply && typeof reply === "object" ? reply : ({ reply }) };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  const window = { PrimsiusProviderConfig: ProviderConfig, PrimsiusProviderRecommendations: ProviderRecommendations, PrimsiusBuilderCore: BuilderCore, PrimsiusToolLayer: ToolLayer, PrimsiusSyncCore: SyncCore, PrimsiusMcpInvocation: McpInvocation, addEventListener(type, listener) { listeners[`window:${type}`] = listener; }, removeEventListener(type, listener) { if (listeners[`window:${type}`] === listener) delete listeners[`window:${type}`]; }, confirm(message) { confirmationPrompts.push(String(message)); return confirmationResponse; } };
  window.projectTeamTasks = projectTeamTasks;
  window.projectTeamActions = projectTeamActions;
  window.projectTeamRequests = projectTeamRequests;
  window.projectTeamReviewRequests = projectTeamReviewRequests;
  const context = vm.createContext({
    window,
    document,
    PrimsiusChatStream: ChatStream,
    localStorage: { getItem: (key) => store.get(key) || null, setItem: (key, value) => store.set(key, value) },
    fetch,
    TextEncoder,
    FormData: class { constructor(form) { this.form = form; } get(name) { return this.form.fields[name]; } getAll(name) { const value = this.form.fields[name]; return Array.isArray(value) ? value : value == null ? [] : [value]; } },
    AbortController,
    setTimeout,
    clearTimeout,
    Blob: class { constructor(parts, options) { exportedBlobs.push({ parts: [...parts], options }); } },
    URL: { createObjectURL() { return "blob:test"; }, revokeObjectURL() {} },
    exportedBlobs,
    requestAnimationFrame: (callback) => callback(),
    setInterval: () => 0,
    clearInterval() {},
    console,
  });
  vm.runInContext(fs.readFileSync(require.resolve("../public/project-team-review.js"), "utf8"), context);
  vm.runInContext("window.PrimsiusProjectTeamReview = PrimsiusProjectTeamReview", context);
  vm.runInContext(fs.readFileSync(require.resolve("../public/app.js"), "utf8"), context);
  return { app, context, listeners, store, backgroundTasks, backgroundActions, deviceStatus, deviceFiles, deviceDeleteRequests, screenCaptureRequests, desktopInputRequests, mobileInputRequests, mobileCaptureRequests, mobileWirelessRequests, syncRequests, mcpRequests, mcpReviews, connectorStatus, confirmationPrompts, chatRequests, projectTeamReviewRequests, projectTeamRequests, preflightFrames, deferNextMcpRequest() { let release; const promise = new Promise((resolve) => { release = resolve; }); mcpRequestGate = { promise }; return release; }, setConfirmResponse(value) { confirmationResponse = value === true; }, setBackgroundTasks(tasks) { backgroundTasks.splice(0, backgroundTasks.length, ...tasks); }, queueChatReplies: (replies) => chatReplies.push(...replies), get latestChatRequest() { return latestChatRequest; }, get latestBackgroundRequest() { return latestBackgroundRequest; } };
}

async function waitForChatIdle(harness) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && vm.runInContext("state.busy", harness.context)) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(vm.runInContext("state.busy", harness.context), false);
}

test("provider status and picker expose six providers with their documented image capabilities", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  for (const id of ProviderConfig.PROVIDER_IDS) assert.match(harness.app.innerHTML, new RegExp(`value=\"${id}\"`));
  assert.match(harness.app.innerHTML, /OpenAI/);
  assert.match(harness.app.innerHTML, /Claude/);
  assert.match(harness.app.innerHTML, /Groq/);
  assert.match(harness.app.innerHTML, /GLM/);
  assert.match(harness.app.innerHTML, /غير مربوط/);
  vm.runInContext("state.provider='groq'; renderApp()", harness.context);
  assert.match(harness.app.innerHTML, /المزود المختار لا يدعم الصور/);
  vm.runInContext("openSettings()", harness.context);
  for (const label of ["OpenAI", "Claude", "Groq", "DeepSeek", "GLM"]) assert.match(harness.app.innerHTML, new RegExp(label));
  assert.match(harness.app.innerHTML, /GROQ_API_KEY/);
  assert.match(harness.app.innerHTML, /ترشيح حسب نوع المهمة/);
  assert.match(harness.app.innerHTML, /لا يحدث تبديل تلقائي/);
  assert.match(harness.app.innerHTML, /تحليل صورة/);
  assert.match(harness.app.innerHTML, /اختيار للمسودة/);
});

test("model picker displays verified model capabilities and disables unverified catalog entries", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  vm.runInContext(`
    state.providers.openai = {
      ...state.providers.openai,
      configured: true,
      models: ["gpt-5.4-mini"],
      modelCapabilities: { "gpt-5.4-mini": { text: true, imageInput: true, streaming: true, nativeToolCalls: false, structuredOutput: "json_schema", temperature: false } },
      catalog: { mode: "dynamic", source: "api", verifiedCount: 1, unverifiedCount: 1 },
      discoveredModels: [{ id: "gpt-future-unverified", displayName: "Future GPT (unverified)" }],
    };
    state.models.openai = "gpt-5.4-mini";
    state.settingsOpen = true;
    state.settingsDraft = { provider: "openai", models: { ...state.models } };
    renderApp();
  `, harness.context);
  assert.match(harness.app.innerHTML, /value="gpt-5\.4-mini"/);
  assert.match(harness.app.innerHTML, /value="gpt-future-unverified" disabled/);
  assert.match(harness.app.innerHTML, /قدرات GPT-5\.4 mini/);
  assert.match(harness.app.innerHTML, /إدخال الصور/);
  assert.match(harness.app.innerHTML, /استدعاء الأدوات · لا/);
  assert.match(harness.app.innerHTML, /غير متاح للاختيار حتى توثيق قدراته/);
});

test("provider and model selections save locally without exposing credentials", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  vm.runInContext("openSettings()", harness.context);
  harness.listeners.change({ target: { id: "settings-provider", value: "openai" } });
  assert.match(harness.app.innerHTML, /GPT-5\.4 mini/);
  harness.listeners.change({ target: { id: "settings-model", value: "gpt-5.4-mini" } });
  harness.listeners.click({ target: { closest: () => ({ dataset: { action: "save-settings" } }) } });
  const saved = JSON.parse(harness.store.get("primsius-v1"));
  assert.equal(saved.provider, "openai");
  assert.equal(saved.models.openai, "gpt-5.4-mini");
  assert.equal(JSON.stringify(saved).includes("API_KEY"), false);
  assert.equal(JSON.stringify(saved).includes("unit-test-key"), false);
});

test("recommendation selection is explicit, local, and remains an unsaved draft until Save is clicked", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  vm.runInContext("openSettings()", harness.context);
  harness.listeners.change({ target: { id: "recommendation-task", value: "native_tool_calls" } });
  assert.match(harness.app.innerHTML, /استدعاء أدوات أصلي/);
  harness.listeners.click({ target: { closest: () => ({ dataset: { action: "apply-provider-recommendation", provider: "openai", model: "gpt-5.4-mini" } }) } });
  assert.equal(vm.runInContext("state.provider", harness.context), "gemini");
  assert.equal(vm.runInContext("state.settingsDraft.provider", harness.context), "openai");
  assert.equal(vm.runInContext("state.settingsDraft.models.openai", harness.context), "gpt-5.4-mini");
  assert.equal(harness.latestChatRequest, null);
  assert.match(harness.app.innerHTML, /المحدد في المسودة/);
  harness.listeners.click({ target: { closest: () => ({ dataset: { action: "save-settings" } }) } });
  assert.equal(vm.runInContext("state.provider", harness.context), "openai");
});

test("version 9 backup import restores provider, model, and structured-output settings", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  const backup = {
    format: "primsius-backup", version: 9,
    state: { chats: [], tasks: [], projects: [], provider: "glm", models: { glm: "glm-5.4", openai: "invented-model" }, structuredOutput: { mode: "json_object", schemaText: "preserved" }, memory: "" },
  };
  await vm.runInContext("importBackup(importFile)", Object.assign(harness.context, { importFile: { size: 100, text: async () => JSON.stringify(backup) } }));
  const restored = JSON.parse(harness.store.get("primsius-v1"));
  assert.equal(restored.provider, "glm");
  assert.equal(restored.models.glm, "glm-5.4");
  assert.equal(restored.models.openai, "gpt-5.4-mini");
  assert.deepEqual(restored.structuredOutput, { mode: "json_object", schemaText: "preserved" });
  assert.equal(JSON.stringify(restored).includes("invented-model"), false);
});

test("project context UI renders and project/general chat requests stay isolated", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  vm.runInContext("state.view='apps'; state.activeProjectId='p1'; renderApp();", harness.context);
  assert.match(harness.app.innerHTML, /سياق المشروع/);
  assert.match(harness.app.innerHTML, /قرار أول/);
  assert.match(harness.app.innerHTML, /brief\.md/);
  harness.listeners.change({ target: { dataset: { toolPermission: "read", integrationId: "primsius.local" }, checked: true } });

  vm.runInContext("state.view='chat'; state.currentChatId=null; state.chatProjectId=null; renderApp();", harness.context);
  harness.listeners.change({ target: { id: "chat-project-picker", value: "p2" } });
  const saved = JSON.parse(harness.store.get("primsius-v1"));
  assert.equal(saved.chats[0].projectId, "p2");
  assert.equal(saved.chatProjectId, "p2");
  vm.runInContext("sendMessage('سؤال داخل المشروع');", harness.context);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(harness.latestChatRequest.memory, "");
  assert.equal(harness.latestChatRequest.projectContext.id, "p2");
  assert.equal(harness.latestChatRequest.projectContext.memory, "ذاكرة ثانية");
  assert.deepEqual(harness.latestChatRequest.toolIds, []);
  assert.doesNotMatch(JSON.stringify(harness.latestChatRequest), /ذاكرة عامة|ذاكرة أولى|مرجع خاص/);

  vm.runInContext("selectChatProject(null); sendMessage('سؤال عام');", harness.context);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(harness.latestChatRequest.projectContext, null);
  assert.equal(harness.latestChatRequest.memory, "ذاكرة عامة");
  assert.ok(harness.latestChatRequest.toolIds.includes("memory.read"));
  assert.doesNotMatch(JSON.stringify(harness.latestChatRequest), /ذاكرة ثانية|قرار أول|brief\.md/);
});

test("chat UI opts into SSE and keeps generated text on the escaped Markdown path", () => {
  const source = fs.readFileSync(require.resolve("../public/app.js"), "utf8");
  assert.match(source, /stream: true/);
  assert.match(source, /PrimsiusChatStream\.consume\(response,\s*\{\s*onDelta/);
  assert.match(source, /renderMarkdown\(streamedMessage\.content\)/);
  assert.match(source, /streamedMessage\.interrupted = Boolean\(streamedMessage\.content\)/);
  assert.match(source, /message\.interrupted \? `<span class="message-stream-status interrupted">/);
});

test("chat UI keeps and labels partial text when an SSE error interrupts generation", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  const stream = [
    `event: delta\ndata: ${JSON.stringify({ text: "partial answer" })}\n\n`,
    `event: error\ndata: ${JSON.stringify({ error: "mock stream failure" })}\n\n`,
  ].join("");
  harness.queueChatReplies([new Response(stream, { headers: { "Content-Type": "text/event-stream" } })]);
  vm.runInContext("state.view='chat'; selectChatProject(null); sendMessage('begin stream')", harness.context);
  await waitForChatIdle(harness);
  const saved = JSON.parse(harness.store.get("primsius-v1"));
  const assistant = saved.chats[0].messages.at(-1);
  assert.equal(assistant.content, "partial answer");
  assert.equal(assistant.interrupted, true);
  assert.match(harness.app.innerHTML, /الرد توقف قبل اكتماله/);
  assert.match(harness.app.innerHTML, /mock stream failure/);
});

test("builder renders escaped non-blocking quality findings with source locations", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  vm.runInContext(`
    state.projects[0].html = '<html><head><title>Test</title></head><body><main><img src="/image.png"><button onclick="run()"></button></main></body></html>';
    state.projects[0].database = JSON.stringify({ tables: [{ name: 'tasks', fields: [{ name: 'title', type: 'text' }] }] });
    state.projects[0].js = 'PrimsiusDB.list(selectedTable);';
    state.view = 'apps'; state.activeProjectId = 'p1';
    const result = BuilderCore.validateProject(currentProject());
    state.projectTest = { signature: BuilderCore.projectSignature(currentProject()), passed: result.passed, pending: false, checks: result.checks, findings: result.findings };
    renderApp();
  `, harness.context);
  assert.match(harness.app.innerHTML, /مراجعة إضافية/);
  assert.match(harness.app.innerHTML, /راجعها حسب الحاجة/);
  assert.match(harness.app.innerHTML, /صورة بلا نص بديل/);
  assert.match(harness.app.innerHTML, /مراجع الجداول الثابتة القابلة للفحص/);
  assert.match(harness.app.innerHTML, /اسم جدول ديناميكي يحتاج مراجعة/);
  assert.match(harness.app.innerHTML, /مراجعة يدوية/);
  assert.match(harness.app.innerHTML, /API التصدير المحلي يعيد فحوص المصدر والمخطط ولا يشغّل اختبار Runtime/);
  assert.match(harness.app.innerHTML, /HTML · السطر 1/);
  assert.match(harness.app.innerHTML, /&lt;button&gt;/);
  assert.doesNotMatch(harness.app.innerHTML, /<button onclick="run\(\)"><\/button>/);
});

test("builder exposes an explicit local JSON or SQLite export choice and keeps JSON as the default", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  vm.runInContext("state.view='apps'; state.activeProjectId='p1'; renderApp()", harness.context);
  assert.match(harness.app.innerHTML, /id="export-database-mode"/);
  assert.match(harness.app.innerHTML, /value="json" selected>JSON · Node\.js 20\+/);
  assert.match(harness.app.innerHTML, /value="sqlite" >SQLite · Node\.js 24\+/);
  assert.match(harness.app.innerHTML, /SQLite ينشئ قاعدة منفصلة ولا ينقل بيانات JSON الموجودة/);
  harness.listeners.change({ target: { id: "export-database-mode", value: "sqlite" } });
  vm.runInContext("renderApp()", harness.context);
  assert.equal(vm.runInContext("state.exportDatabaseMode", harness.context), "sqlite");
  assert.match(harness.app.innerHTML, /value="sqlite" selected>SQLite · Node\.js 24\+/);
});

test("builder stops a clearly infinite loop before loading its live preview", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  vm.runInContext("state.view='apps'; state.activeProjectId='p1'; state.projects[0].js='while (true) {}'; renderApp();", harness.context);
  const frame = vm.runInContext("document.getElementById('builder-preview')", harness.context);
  const notice = vm.runInContext("document.getElementById('preview-safety-notice')", harness.context);
  assert.equal(frame.src, "about:blank");
  assert.equal(notice.hidden, false);
  assert.match(notice.textContent, /أُوقفت المعاينة قبل تشغيل الشيفرة/);
  await vm.runInContext("runProjectTests()", harness.context);
  assert.equal(vm.runInContext("state.projectTest.passed", harness.context), false);
  assert.equal(vm.runInContext("state.projectTest.checks.find((check) => check.id === 'preview-safety').passed", harness.context), false);
  assert.match(harness.app.innerHTML, /بعضها يوقف المعاينة والتنزيل/);
});

test("project team UI previews exact selected context before provider send and never applies proposals automatically", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  vm.runInContext("state.view='apps'; state.activeProjectId='p1'; renderApp();", harness.context);
  assert.match(harness.app.innerHTML, /مقترحات فريق المشروع/);
  assert.match(harness.app.innerHTML, /Gemini/);
  const before = vm.runInContext("state.projects.find((project) => project.id === 'p1').html", harness.context);

  await vm.runInContext("startProjectTeamTask({fields:{goal:'راجع تجربة الهاتف',selectedFiles:['index.html','styles.css','app.js','database.json']}})", harness.context);
  assert.deepEqual(harness.projectTeamReviewRequests[0], {
    projectId: "p1",
    goal: "راجع تجربة الهاتف",
    providerId: "gemini",
    model: "gemini-4-hydrogen",
    selectedFiles: ["index.html", "styles.css", "app.js", "database.json"],
    projectFiles: { html: "<main>1</main>", css: "", js: "", database: BuilderCore.DEFAULT_DATABASE_SCHEMA },
  });
  assert.equal(harness.projectTeamRequests.length, 0);
  assert.equal(harness.context.window.projectTeamTasks.length, 0);
  assert.match(harness.app.innerHTML, /راجع سياق المشاركة أولًا/);
  assert.match(harness.app.innerHTML, /لم يُرسل أي محتوى إلى المزود بعد/);
  assert.match(harness.app.innerHTML, /&lt;main&gt;1&lt;\/main&gt;/);
  assert.match(harness.app.innerHTML, /الاسم والمعرّف لا يُرسلان إلى المزود/);
  assert.match(harness.app.innerHTML, /خادم Primsius المحلي لإعداد المعاينة فقط/);

  await vm.runInContext("sendProjectTeamReview()", harness.context);
  assert.deepEqual(harness.projectTeamRequests, [{ reviewToken: "team-review-1" }]);
  assert.equal(harness.context.window.projectTeamTasks[0].applied, false);
  assert.equal(harness.context.window.projectTeamTasks[0].mode, "provider");
  assert.match(harness.app.innerHTML, /إيقاف مؤقت/);
  assert.match(harness.app.innerHTML, /إلغاء المهمة/);
  assert.match(harness.app.innerHTML, /المزود: Gemini/);
  assert.equal(vm.runInContext("state.projects.find((project) => project.id === 'p1').html", harness.context), before);
  assert.equal(Object.hasOwn(JSON.parse(harness.store.get("primsius-v1")), "projectTeamTasks"), false);

  await vm.runInContext("controlProjectTeamTask('team-1','pause')", harness.context);
  assert.deepEqual(harness.context.window.projectTeamActions, [{ id: "team-1", projectId: "p1", action: "pause" }]);
  vm.runInContext("state.activeProjectId='p2'; renderApp();", harness.context);
  assert.doesNotMatch(harness.app.innerHTML, /فريق المشروع: راجع تجربة الهاتف/);
  assert.match(harness.app.innerHTML, /لا توجد مهام فريق لهذا المشروع/);
});

test("project-team provider action remains disabled when the selected provider has no server key", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  vm.runInContext("state.view='apps'; state.activeProjectId='p1'; state.providers.gemini.configured=false; renderApp();", harness.context);
  assert.match(harness.app.innerHTML, /مفتاح GEMINI_API_KEY غير مضبوط/);
  assert.match(harness.app.innerHTML, /مراجعة سياق المشاركة<\/button>/);
  assert.match(harness.app.innerHTML, /type="submit" disabled/);
  await vm.runInContext("startProjectTeamTask({fields:{goal:'راجع التطبيق',selectedFiles:['index.html']}})", harness.context);
  assert.equal(harness.projectTeamReviewRequests.length, 0);
});

test("project-team patch review shows exact diffs, applies only after confirmation, reruns tests, and rolls back", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  const beforeHtml = "<main>1</main>";
  const afterHtml = `${beforeHtml}\n<!-- Primsius mock proposal: frontend review marker -->\n`;
  const beforeJs = "";
  const afterJs = "// Primsius mock proposal: backend review marker\n";
  const task = {
    id: "team-apply",
    projectId: "p1",
    status: "completed",
    title: "فريق المشروع: مراجعة آمنة",
    progress: 100,
    workers: [
      { role: "frontend", label: "الواجهة الأمامية", status: "completed", proposals: ["إضافة مؤشر تجريبي"], changes: [{ path: "index.html", before: beforeHtml, after: afterHtml }] },
      { role: "backend", label: "الخلفية", status: "completed", proposals: ["إضافة تعليق تجريبي"], changes: [{ path: "app.js", before: beforeJs, after: afterJs }] },
    ],
    changes: [
      { role: "frontend", label: "الواجهة الأمامية", path: "index.html", before: beforeHtml, after: afterHtml },
      { role: "backend", label: "الخلفية", path: "app.js", before: beforeJs, after: afterJs },
    ],
    applied: false,
  };
  harness.context.seedTask = task;
  harness.context.window.projectTeamTasks.push(task);
  vm.runInContext("state.view='apps'; state.activeProjectId='p1'; state.projectTeamTasks=[JSON.parse(JSON.stringify(seedTask))]; state.projectTest={signature:BuilderCore.projectSignature(currentProject()),passed:true,pending:false,checks:[]}; window.teamTestRuns=0; runProjectTests=async function(){ window.teamTestRuns+=1; state.projectTest={signature:BuilderCore.projectSignature(currentProject()),passed:true,pending:false,checks:[{id:'preview',label:'preview',passed:true}]}; }; renderApp();", harness.context);
  assert.match(harness.app.innerHTML, /فحص المقترح في نسخة مؤقتة/);
  assert.doesNotMatch(harness.app.innerHTML, /تطبيق التغييرات المعروضة/);
  assert.match(harness.app.innerHTML, /\+ &lt;!-- Primsius mock proposal: frontend review marker --&gt;/);
  assert.match(harness.app.innerHTML, /\+ \/\/ Primsius mock proposal: backend review marker/);

  await vm.runInContext("applyProjectTeamChanges('team-apply')", harness.context);
  assert.equal(harness.confirmationPrompts.length, 0, "apply remains unavailable before a passing preflight");
  assert.equal(vm.runInContext("projectTeamChangesApplicable(state.projectTeamTasks.find((item) => item.id === 'team-apply'), currentProject())", harness.context), true);
  const preflightPromise = vm.runInContext("runProjectTeamPreflight('team-apply')", harness.context);
  const preflightFrame = harness.preflightFrames.at(-1);
  const sourceMessage = preflightFrame.messages.find((message) => message.channel === "primsius-preview-source");
  for (const [requestId, operation] of [["preflight-read", "list"], ["preflight-write", "create"]]) {
    preflightFrame.dispatchMessage({ channel: "primsius-preview", token: sourceMessage.token, type: "database-request", requestId, operation, table: "tasks", record: { title: "must not save" } });
  }
  await preflightPromise;
  assert.equal(vm.runInContext("state.projectTeamPreflights['team-apply'].passed", harness.context), true);
  assert.equal(harness.preflightFrames.at(-1).attributes.sandbox, "allow-scripts");
  assert.equal(harness.preflightFrames.at(-1).removed, true);
  const databaseReplies = preflightFrame.messages.filter((message) => message.channel === "primsius-preview-database-result");
  assert.equal(databaseReplies[0].ok, true);
  assert.equal(JSON.stringify(databaseReplies[0].data), JSON.stringify({ items: [], total: 0, limit: 100 }));
  assert.equal(databaseReplies[1].ok, false);
  assert.match(databaseReplies[1].error, /كتابة قاعدة البيانات معطلة/);
  assert.match(harness.app.innerHTML, /لم تُطبّق الفروق على المشروع المحفوظ/);
  assert.match(harness.app.innerHTML, /تطبيق التغييرات المعروضة/);
  await vm.runInContext("applyProjectTeamChanges('team-apply')", harness.context);
  assert.match(harness.confirmationPrompts[0], /موافقة منفصلة عن الفحص/);
  assert.equal(vm.runInContext("currentProject().html", harness.context), afterHtml);
  assert.equal(vm.runInContext("currentProject().js", harness.context), afterJs);
  assert.equal(vm.runInContext("currentProject().checkpoints[0].label", harness.context), "قبل تطبيق فريق المشروع");
  assert.equal(vm.runInContext("state.projectTest.passed", harness.context), true);
  assert.equal(harness.context.window.teamTestRuns, 1);
  assert.deepEqual(harness.context.window.projectTeamActions.at(-1), { id: "team-apply", projectId: "p1", action: "applied" });

  await vm.runInContext("rollbackProjectTeamChanges('team-apply')", harness.context);
  assert.equal(vm.runInContext("currentProject().html", harness.context), beforeHtml);
  assert.equal(vm.runInContext("currentProject().js", harness.context), beforeJs);
  assert.equal(harness.context.window.teamTestRuns, 2);
  assert.equal(harness.confirmationPrompts.length, 2);
});

test("a failed team preflight blocks confirmation and leaves the saved project unchanged", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  const before = "<main>1</main>";
  const task = {
    id: "team-failed-preflight", projectId: "p1", status: "completed", title: "فحص يجب أن يفشل", progress: 100,
    changes: [{ role: "frontend", label: "الواجهة", path: "index.html", before, after: '<main id="duplicate"></main><div id="duplicate"></div>' }],
    applied: false,
  };
  harness.context.seedTask = task;
  harness.context.window.projectTeamTasks.push(task);
  vm.runInContext("state.view='apps'; state.activeProjectId='p1'; state.projectTeamTasks=[JSON.parse(JSON.stringify(seedTask))]; renderApp();", harness.context);

  await vm.runInContext("runProjectTeamPreflight('team-failed-preflight')", harness.context);
  assert.equal(vm.runInContext("state.projectTeamPreflights['team-failed-preflight'].passed", harness.context), false);
  assert.match(harness.app.innerHTML, /لم يجتز الفحص المعزول/);
  assert.match(harness.app.innerHTML, /معرّفات العناصر غير مكررة/);
  assert.doesNotMatch(harness.app.innerHTML, /تطبيق التغييرات المعروضة/);
  await vm.runInContext("applyProjectTeamChanges('team-failed-preflight')", harness.context);
  assert.equal(harness.confirmationPrompts.length, 0);
  assert.equal(vm.runInContext("currentProject().html", harness.context), before);
});

test("team preflight never creates an iframe for a candidate with an obvious infinite loop", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  const task = {
    id: "team-infinite-loop", projectId: "p1", status: "completed", title: "مراجعة حلقة", progress: 100,
    changes: [{ role: "backend", label: "JavaScript", path: "app.js", before: "", after: "while (true) {}" }],
    applied: false,
  };
  harness.context.seedTask = task;
  harness.context.window.projectTeamTasks.push(task);
  vm.runInContext("state.view='apps'; state.activeProjectId='p1'; state.projectTeamTasks=[JSON.parse(JSON.stringify(seedTask))]; renderApp();", harness.context);

  await vm.runInContext("runProjectTeamPreflight('team-infinite-loop')", harness.context);
  const result = vm.runInContext("state.projectTeamPreflights['team-infinite-loop']", harness.context);
  assert.equal(result.passed, false);
  assert.equal(result.checks.find((check) => check.id === "preview").passed, false);
  assert.ok(harness.preflightFrames.length === 0, "candidate source was rejected before iframe creation");
  assert.match(harness.app.innerHTML, /حلقة لا نهائية واضحة/);
  assert.doesNotMatch(harness.app.innerHTML, /تطبيق التغييرات المعروضة/);
  await vm.runInContext("applyProjectTeamChanges('team-infinite-loop')", harness.context);
  assert.equal(harness.confirmationPrompts.length, 0);
  assert.equal(vm.runInContext("currentProject().js", harness.context), "");
});

test("backup validation migrates legacy projects and rejects dangling chat project links", () => {
  const harness = createAppHarness();
  const legacy = {
    format: "primsius-backup",
    version: 3,
    state: { chats: [{ id: "old-chat", messages: [{ role: "user", content: "قديم" }] }], projects: [{ id: "old-project", name: "قديم", html: "<main>قديم</main>" }] },
  };
  harness.context.legacyBackup = legacy;
  const migrated = JSON.parse(JSON.stringify(vm.runInContext("validateBackup(legacyBackup)", harness.context)));
  assert.deepEqual(migrated.projects[0].context, { memory: "", notes: [], files: [] });
  assert.equal(migrated.chats[0].projectId, null);

  const current = {
    format: "primsius-backup",
    version: 6,
    state: {
      currentChatId: "scoped-chat",
      consumedBackgroundTaskIds: ["generated-1", "generated-1", null, "x".repeat(121), "generated-2"],
      chats: [
        { id: "scoped-chat", projectId: "p1", messages: [{ role: "user", content: "داخل المشروع" }] },
        { id: "orphan-chat", projectId: "missing-project", messages: [{ role: "user", content: "قديم" }] },
      ],
      projects: [{ id: "p1", name: "مشروع", html: "<main>مشروع</main>", context: { memory: "سياق محفوظ", notes: [], files: [] } }],
    },
  };
  harness.context.currentBackup = current;
  const imported = JSON.parse(JSON.stringify(vm.runInContext("validateBackup(currentBackup)", harness.context)));
  assert.equal(imported.chats[0].projectId, "p1");
  assert.equal(imported.chats[1].projectId, null);
  assert.equal(imported.chatProjectId, "p1");
  assert.equal(imported.projects[0].context.memory, "سياق محفوظ");
  assert.deepEqual(imported.consumedBackgroundTaskIds, ["generated-1", "generated-2"]);
});

test("backup export includes only the latest 200 imported background-task IDs", () => {
  const harness = createAppHarness();
  const importedIds = Array.from({ length: 205 }, (_, index) => `generated-${index}`);
  harness.context.importedIdsForExport = importedIds;
  vm.runInContext("state.consumedBackgroundTaskIds = importedIdsForExport; exportBackup();", harness.context);
  const backup = JSON.parse(harness.context.exportedBlobs[0].parts[0]);
  assert.equal(backup.version, 9);
  assert.deepEqual(backup.state.consumedBackgroundTaskIds, importedIds.slice(-200));
});

test("integrations UI keeps read and write permissions separate and persists them", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  vm.runInContext("state.view='integrations'; renderApp();", harness.context);
  assert.match(harness.app.innerHTML, /السماح بالقراءة/);
  assert.match(harness.app.innerHTML, /السماح بالكتابة/);
  assert.match(harness.app.innerHTML, /تأكيدًا منفصلًا قبل كل تعديل/);
  assert.match(harness.app.innerHTML, /أدوات البيانات المحلية/);
  assert.match(harness.app.innerHTML, /أدوات مساحة الكمبيوتر/);
  assert.match(harness.app.innerHTML, /إدارة صلاحيات الكمبيوتر/);
  assert.match(harness.app.innerHTML, /طبقة موصلات الخدمات الخارجية/);
  assert.match(harness.app.innerHTML, /لا يوجد موصل خدمة محدد أو متصل بعد/);
  assert.match(harness.app.innerHTML, /بيانات الاعتماد لا تظهر للمتصفح/);
  assert.deepEqual(JSON.parse(vm.runInContext("JSON.stringify(state.toolPermissions)", harness.context)), { "primsius.local": { read: false, write: false } });

  harness.listeners.change({ target: { dataset: { toolPermission: "read", integrationId: "primsius.local" }, checked: true } });
  let saved = JSON.parse(harness.store.get("primsius-v1"));
  assert.equal(saved.toolPermissions["primsius.local"].read, true);
  assert.equal(saved.toolPermissions["primsius.local"].write, false);

  harness.listeners.change({ target: { dataset: { toolPermission: "write", integrationId: "primsius.local" }, checked: true } });
  saved = JSON.parse(harness.store.get("primsius-v1"));
  assert.equal(saved.toolPermissions["primsius.local"].read, true);
  assert.equal(saved.toolPermissions["primsius.local"].write, true);
  const tools = harness.context.window.PrimsiusTools;
  assert.equal(tools.list().tools.length, 14);
  const created = await tools.invoke("tasks.create", { title: "مهمة من الأداة" });
  assert.equal(created.data.title, "مهمة من الأداة");
  assert.equal(JSON.parse(harness.store.get("primsius-v1")).tasks[0].title, "مهمة من الأداة");
  harness.listeners.change({ target: { dataset: { toolPermission: "read", integrationId: "primsius.local" }, checked: false } });
  await assert.rejects(tools.invoke("tasks.list"), { code: "permission_denied" });

  const backup = { format: "primsius-backup", version: 5, state: { chats: [], toolPermissions: { "primsius.local": { read: false, write: true } } } };
  harness.context.backupForPermissions = backup;
  const imported = JSON.parse(JSON.stringify(vm.runInContext("validateBackup(backupForPermissions)", harness.context)));
  assert.deepEqual(imported.toolPermissions, { "primsius.local": { read: false, write: false } });
});

function mcpTestConnector(access) {
  return {
    id: "mock.calendar",
    name: "تقويم محلي للاختبار",
    description: "موصل اختبار لا يتصل بأي خدمة.",
    enabled: true,
    configured: true,
    status: "ready",
    transport: "mcp-streamable-http-json",
    permissions: { read: access === "read", write: access === "write" },
    operations: [{ id: access === "read" ? "events.search" : "events.create", name: access === "read" ? "البحث عن أحداث" : "إضافة حدث", description: "أداة محاكاة محلية.", access }],
  };
}
function dispatchAction(harness, action) {
  harness.listeners.click({ target: { closest: () => ({ dataset: { action } }) } });
}
function pendingConversationMcp(access = "read", extra = {}) {
  const write = access === "write";
  return { pendingMcpCall: {
    reviewToken: "server-review-token-test-only",
    expiresInMs: 30_000,
    connector: "mock.calendar",
    connectorName: "تقويم محلي للاختبار",
    tool: write ? "events.create" : "events.search",
    toolName: write ? "إضافة حدث" : "البحث عن أحداث",
    description: "مراجعة تجريبية من الخادم.",
    access,
    args: write ? { title: "موعد معتمد" } : { query: "الأسبوع القادم" },
    ...extra,
  } };
}
async function flushUiTasks() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}
async function prepareMcpUi(harness, access, argsText) {
  harness.connectorStatus.connectors = [mcpTestConnector(access)];
  await vm.runInContext("refreshConnectorStatus()", harness.context);
  vm.runInContext("state.view='integrations'; renderApp()", harness.context);
  harness.listeners.change({ target: { id: "mcp-connector-picker", value: "mock.calendar", dataset: {} } });
  harness.listeners.change({ target: { id: "mcp-tool-picker", value: access === "read" ? "events.search" : "events.create", dataset: {} } });
  if (argsText) harness.listeners.input({ target: { id: "mcp-arguments-editor", value: argsText } });
}

test("empty production MCP catalog stays idle; a reviewed read requires a second explicit click", async () => {
  const empty = createAppHarness();
  await flushUiTasks();
  vm.runInContext("state.view='integrations'; renderApp()", empty.context);
  assert.match(empty.app.innerHTML, /لا توجد أدوات MCP مسجلة/);
  assert.deepEqual(empty.mcpRequests, []);

  const harness = createAppHarness();
  await flushUiTasks();
  await prepareMcpUi(harness, "read", '{"query":"  urgent  "}');
  assert.deepEqual(harness.mcpRequests, [], "selecting a tool and editing arguments must not call review or invocation APIs");
  dispatchAction(harness, "mcp-review-invocation");
  await flushUiTasks();
  assert.deepEqual(harness.mcpRequests.map((request) => request.url), ["/api/connectors/review"]);
  assert.deepEqual(harness.mcpRequests[0].body, { connectorId: "mock.calendar", toolId: "events.search", args: { query: "  urgent  " } });
  assert.match(harness.app.innerHTML, /المدخلات المعيارية الدقيقة التي راجعها الخادم/);
  assert.match(harness.app.innerHTML, /&quot;query&quot;: &quot;urgent&quot;/);
  assert.doesNotMatch(harness.app.innerHTML, /mock-review/);
  assert.equal(harness.store.get("primsius-v1").includes("mock-review"), false);
  assert.equal(harness.mcpRequests.some((request) => request.url !== "/api/connectors/review"), false);

  dispatchAction(harness, "mcp-execute-reviewed");
  await flushUiTasks();
  assert.deepEqual(harness.mcpRequests.map((request) => request.url), ["/api/connectors/review", "/api/connectors/invoke"]);
  assert.deepEqual(harness.mcpRequests[1].body, { connectorId: "mock.calendar", toolId: "events.search", args: { query: "urgent" }, reviewToken: "mock-review-1" });
  assert.match(harness.app.innerHTML, /نتيجة الأداة/);
  assert.equal(harness.mcpRequests.some((request) => request.url === "/api/connectors/approval"), false);
});

test("a write displays normalized arguments before one-use approval and invocation", async () => {
  const harness = createAppHarness();
  await flushUiTasks();
  await prepareMcpUi(harness, "write", '{"title":"  Weekly review  "}');
  assert.deepEqual(harness.mcpRequests, []);
  dispatchAction(harness, "mcp-review-invocation");
  await flushUiTasks();
  assert.deepEqual(harness.mcpRequests.map((request) => request.url), ["/api/connectors/review"]);
  assert.match(harness.app.innerHTML, /Weekly review/);
  assert.match(harness.app.innerHTML, /أوافق على هذا الإجراء والمدخلات وأنفّذ الآن/);

  dispatchAction(harness, "mcp-execute-reviewed");
  await flushUiTasks();
  assert.deepEqual(harness.mcpRequests.map((request) => request.url), ["/api/connectors/review", "/api/connectors/approval", "/api/connectors/invoke"]);
  assert.deepEqual(harness.mcpRequests[1].body, { reviewToken: "mock-review-1" });
  assert.deepEqual(harness.mcpRequests[2].body, { connectorId: "mock.calendar", toolId: "events.create", args: { title: "Weekly review" }, approvalToken: "mock-approval-once" });
  assert.equal(harness.mcpRequests[2].body.reviewToken, undefined);
  assert.equal(harness.mcpRequests.some((request) => request.url === "/api/connectors/invoke" && request.body.approvalToken !== "mock-approval-once"), false);
});

test("invalid JSON and edited reviewed arguments cannot reach approval or invocation; duplicate clicks are blocked", async () => {
  const invalid = createAppHarness();
  await flushUiTasks();
  await prepareMcpUi(invalid, "write", "{\"title\":");
  dispatchAction(invalid, "mcp-review-invocation");
  await flushUiTasks();
  assert.deepEqual(invalid.mcpRequests, []);

  const stale = createAppHarness();
  await flushUiTasks();
  await prepareMcpUi(stale, "write", '{"title":"First"}');
  dispatchAction(stale, "mcp-review-invocation");
  await flushUiTasks();
  stale.listeners.input({ target: { id: "mcp-arguments-editor", value: '{"title":"Changed"}', selectionStart: 18, selectionEnd: 18 } });
  dispatchAction(stale, "mcp-execute-reviewed");
  await flushUiTasks();
  assert.deepEqual(stale.mcpRequests.map((request) => request.url), ["/api/connectors/review"]);

  const duplicate = createAppHarness();
  await flushUiTasks();
  await prepareMcpUi(duplicate, "read", '{"query":"one"}');
  const release = duplicate.deferNextMcpRequest();
  dispatchAction(duplicate, "mcp-review-invocation");
  dispatchAction(duplicate, "mcp-review-invocation");
  assert.equal(duplicate.mcpRequests.length, 1);
  release();
  await flushUiTasks();
  assert.deepEqual(duplicate.mcpRequests.map((request) => request.url), ["/api/connectors/review"]);
  dispatchAction(duplicate, "mcp-cancel-review");
});

test("conversation MCP read waits for explicit approval and keeps review tokens out of provider requests", async () => {
  const harness = createAppHarness();
  await flushUiTasks();
  harness.queueChatReplies([pendingConversationMcp("read"), "ملخص تجريبي من الأداة."]);
  vm.runInContext("state.chatProjectId=null; sendMessage('ابحث عن مواعيدي');", harness.context);
  await flushUiTasks();

  assert.equal(harness.chatRequests.length, 1);
  assert.deepEqual(harness.mcpRequests, [], "a server-created review must not invoke an MCP endpoint");
  assert.equal(vm.runInContext("Boolean(state.conversationMcpPending)", harness.context), true);
  assert.match(harness.app.innerHTML, /المدخلات المعيارية التي راجعها الخادم/);
  assert.match(harness.app.innerHTML, /ستُرسل نتيجة الأداة إلى Gemini/);
  assert.match(harness.app.innerHTML, /&quot;query&quot;: &quot;الأسبوع القادم&quot;/);
  assert.doesNotMatch(harness.app.innerHTML, /server-review-token-test-only/);
  assert.doesNotMatch(JSON.stringify(harness.chatRequests), /server-review-token-test-only|approvalToken/);
  assert.match(harness.app.innerHTML, /textarea[^>]*disabled/);

  vm.runInContext("sendMessage('رسالة أثناء المراجعة');", harness.context);
  assert.equal(harness.chatRequests.length, 1, "chat must remain paused until the user chooses");
  dispatchAction(harness, "conversation-mcp-execute");
  await flushUiTasks();

  assert.deepEqual(harness.mcpRequests.map((request) => request.url), ["/api/connectors/invoke"]);
  assert.equal(harness.mcpRequests[0].body.reviewToken, "server-review-token-test-only");
  assert.equal(harness.chatRequests.length, 2);
  assert.equal(harness.chatRequests[1].toolCalls, 1);
  assert.match(JSON.stringify(harness.chatRequests[1].messages), /الأسبوع القادم/);
  assert.match(JSON.stringify(harness.chatRequests[1].messages), /tool_result/);
  assert.doesNotMatch(JSON.stringify(harness.chatRequests[1]), /server-review-token-test-only|approvalToken/);
  const saved = JSON.parse(harness.store.get("primsius-v1"));
  assert.deepEqual(saved.chats[0].messages.map((message) => message.role), ["user", "assistant"]);
  assert.equal(saved.chats[0].messages.at(-1).content, "ملخص تجريبي من الأداة.");
});

test("conversation MCP writes request one-use approval only after the explicit review-card action", async () => {
  const harness = createAppHarness();
  await flushUiTasks();
  harness.queueChatReplies([pendingConversationMcp("write"), "اكتمل الموعد بعد موافقتك."]);
  vm.runInContext("state.chatProjectId=null; sendMessage('أضف موعدًا');", harness.context);
  await flushUiTasks();
  assert.deepEqual(harness.mcpRequests, []);
  assert.match(harness.app.innerHTML, /كتابة/);
  assert.match(harness.app.innerHTML, /الكتابة لا تبدأ إلا بعد ضغط زر الموافقة/);

  dispatchAction(harness, "conversation-mcp-execute");
  await flushUiTasks();
  assert.deepEqual(harness.mcpRequests.map((request) => request.url), ["/api/connectors/approval", "/api/connectors/invoke"]);
  assert.deepEqual(harness.mcpRequests[0].body, { reviewToken: "server-review-token-test-only" });
  assert.equal(harness.mcpRequests[1].body.approvalToken, "mock-approval-once");
  assert.equal(harness.mcpRequests[1].body.reviewToken, undefined);
  assert.equal(harness.chatRequests.length, 2);
  assert.doesNotMatch(JSON.stringify(harness.chatRequests), /server-review-token-test-only|mock-approval-once|approvalToken/);
  assert.equal(JSON.parse(harness.store.get("primsius-v1")).chats[0].messages.at(-1).content, "اكتمل الموعد بعد موافقتك.");
});

test("cancelling a conversation MCP review sends no invocation and records the cancellation", async () => {
  const harness = createAppHarness();
  await flushUiTasks();
  harness.queueChatReplies([pendingConversationMcp("write")]);
  vm.runInContext("state.chatProjectId=null; sendMessage('أضف موعدًا');", harness.context);
  await flushUiTasks();
  dispatchAction(harness, "conversation-mcp-cancel");
  await flushUiTasks();

  assert.deepEqual(harness.mcpRequests, []);
  assert.equal(vm.runInContext("state.conversationMcpPending", harness.context), null);
  const saved = JSON.parse(harness.store.get("primsius-v1"));
  assert.match(saved.chats[0].messages.at(-1).content, /تم إلغاء طلب/);
  assert.match(saved.chats[0].messages.at(-1).content, /لم يُرسل أي استدعاء/);
});

test("project chats reject even a malformed server attempt to create a conversation MCP review", async () => {
  const harness = createAppHarness();
  await flushUiTasks();
  harness.queueChatReplies([pendingConversationMcp("read"), "لم يُسمح بالطلب."]);
  vm.runInContext("state.chatProjectId='p1'; sendMessage('داخل المشروع');", harness.context);
  await flushUiTasks();
  assert.deepEqual(harness.mcpRequests, []);
  assert.equal(vm.runInContext("state.conversationMcpPending", harness.context), null);
  assert.match(JSON.parse(harness.store.get("primsius-v1")).chats[0].messages.at(-1).content, /لم يُسمح بطلب أداة MCP/);
});

test("the browser rejects a provider response that contains an approval token", async () => {
  const harness = createAppHarness();
  await flushUiTasks();
  harness.queueChatReplies([pendingConversationMcp("write", { approvalToken: "must-never-be-accepted" })]);
  vm.runInContext("state.chatProjectId=null; sendMessage('أضف موعدًا');", harness.context);
  await flushUiTasks();
  assert.deepEqual(harness.mcpRequests, []);
  assert.equal(vm.runInContext("state.conversationMcpPending", harness.context), null);
  assert.match(harness.app.innerHTML, /مراجعة MCP صالحة/);
  assert.doesNotMatch(harness.app.innerHTML, /must-never-be-accepted/);
});

test("devices page exposes only the bounded local text workspace and requires write permission for saves", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  vm.runInContext("state.view='devices'; renderApp();", harness.context);
  assert.match(harness.app.innerHTML, /متصل بالخادم على Linux/);
  assert.match(harness.app.innerHTML, /Primsius-Workspace/);
  assert.match(harness.app.innerHTML, /مساحة ملفات الكمبيوتر/);
  assert.match(harness.app.innerHTML, /حذف ملف واحد بعد التأكيد/);
  assert.match(harness.app.innerHTML, /لا تشغيل تطبيقات/);
  assert.match(harness.app.innerHTML, /Android Debug Bridge/);
  assert.match(harness.app.innerHTML, /تأكيد منفصل لكل إجراء/);
  assert.doesNotMatch(harness.app.innerHTML, /data-action="device-info"/);

  await vm.runInContext("changeDevicePermission('read', true)", harness.context);
  await vm.runInContext("changeDevicePermission('write', true)", harness.context);
  await vm.runInContext("saveDeviceFile({fields:{name:'hello.txt',content:'hello workspace'}})", harness.context);
  assert.deepEqual(harness.deviceFiles, [{ name: "hello.txt", content: "hello workspace" }]);
  assert.deepEqual(harness.deviceStatus.computer.permissions, { read: true, write: true, screenCapture: false, desktopInput: false });
  assert.equal(Object.hasOwn(JSON.parse(harness.store.get("primsius-v1")).toolPermissions || {}, "primsius.computer"), false);
  assert.match(harness.app.innerHTML, /hello\.txt/);
  assert.match(harness.app.innerHTML, /hello workspace/);
  await vm.runInContext("deleteDeviceFile('hello.txt')", harness.context);
  assert.equal(harness.confirmationPrompts.length, 2);
  assert.match(harness.confirmationPrompts[1], /hello\.txt/);
  assert.match(harness.confirmationPrompts[1], /١٥ بايت/);
  assert.match(harness.confirmationPrompts[1], /لا يمكن التراجع عن الحذف/);
  assert.deepEqual(harness.deviceDeleteRequests.map((request) => request.url), ["/api/device/preview-delete", "/api/device/delete-approvals", "/api/device/files"]);
  assert.deepEqual(harness.deviceFiles, []);
  assert.equal(vm.runInContext("state.deviceBusy", harness.context), false);
});

test("Android wireless UI confirms pair and connect separately and clears temporary credentials", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  harness.deviceStatus.mobile.capabilities = { control: false, screenCapture: false, wirelessSetup: true };
  vm.runInContext("state.view='devices'; state.mobileStatus={connected:false,permissions:{control:false,screenCapture:false},capabilities:{wirelessSetup:true}}; renderApp();", harness.context);
  assert.match(harness.app.innerHTML, /android-wireless-pair-form/);
  assert.match(harness.app.innerHTML, /android-wireless-connect-form/);
  assert.match(harness.app.innerHTML, /رمز الاقتران يُرسل إلى ADB على هذا الكمبيوتر ولا يُحفظ/);

  const pairForm = { id: "android-wireless-pair-form", fields: { host: "192.168.1.25", port: "37123", code: "123456" }, reset() { this.fields = {}; } };
  let prevented = false;
  harness.listeners.submit({ target: pairForm, preventDefault() { prevented = true; } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(prevented, true);
  assert.deepEqual(pairForm.fields, {});
  assert.match(harness.confirmationPrompts[0], /إقران هذا الكمبيوتر بالهاتف عند 192\.168\.1\.25:37123/);
  assert.match(harness.confirmationPrompts[0], /لا يفعّل الاقتران صلاحية التحكم أو التقاط الشاشة/);
  assert.deepEqual(harness.mobileWirelessRequests.map((request) => request.url), ["/api/device/mobile/wireless/approval", "/api/device/mobile/wireless"]);
  assert.deepEqual(harness.mobileWirelessRequests[0].body, { operation: "pair", host: "192.168.1.25", port: 37123, code: "123456" });
  assert.equal(harness.mobileWirelessRequests[1].body.approvalToken, "wireless-once");
  assert.equal(harness.mobileWirelessRequests[1].body.code, "123456");

  const connectForm = { id: "android-wireless-connect-form", fields: { host: "192.168.1.25", port: "45821" }, reset() { this.fields = {}; } };
  harness.listeners.submit({ target: connectForm, preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(connectForm.fields, {});
  assert.match(harness.confirmationPrompts[1], /اتصالًا لاسلكيًا بالهاتف عند 192\.168\.1\.25:45821/);
  assert.match(harness.confirmationPrompts[1], /ستبقى صلاحيتا التحكم والتقاط الشاشة منفصلتين ومغلقتين/);
  assert.deepEqual(harness.mobileWirelessRequests.slice(2).map((request) => request.url), ["/api/device/mobile/wireless/approval", "/api/device/mobile/wireless"]);
  assert.deepEqual(harness.mobileWirelessRequests[2].body, { operation: "connect", host: "192.168.1.25", port: 45821 });
  assert.equal(Object.hasOwn(harness.mobileWirelessRequests[3].body, "code"), false);
  assert.deepEqual(harness.deviceStatus.mobile.permissions, { control: false, screenCapture: false });

  harness.setConfirmResponse(false);
  const declinedForm = { id: "android-wireless-connect-form", fields: { host: "192.168.1.25", port: "45821" }, reset() { this.fields = {}; } };
  harness.listeners.submit({ target: declinedForm, preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.confirmationPrompts.length, 3);
  assert.deepEqual(declinedForm.fields, {});
  assert.equal(harness.mobileWirelessRequests.length, 4);
  assert.equal(vm.runInContext("state.deviceBusy", harness.context), false);
});

test("declining the device file-delete confirmation leaves the file untouched", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  await vm.runInContext("changeDevicePermission('write', true)", harness.context);
  harness.deviceFiles.push({ name: "keep.txt", content: "do not remove" });
  harness.setConfirmResponse(false);
  await vm.runInContext("deleteDeviceFile('keep.txt')", harness.context);
  assert.equal(harness.confirmationPrompts.length, 1);
  assert.deepEqual(harness.deviceDeleteRequests.map((request) => request.url), ["/api/device/preview-delete"]);
  assert.deepEqual(harness.deviceFiles, [{ name: "keep.txt", content: "do not remove" }]);
  assert.equal(vm.runInContext("state.deviceBusy", harness.context), false);
});

test("chat invokes an allowed write tool, passes its result back, and stores only the final answer", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  harness.listeners.change({ target: { dataset: { toolPermission: "write", integrationId: "primsius.local" }, checked: true } });
  harness.queueChatReplies([
    JSON.stringify({ tool_call: { id: "tasks.create", arguments: { title: "مهمة عبر المحادثة" } } }),
    "تمت إضافة المهمة إلى قائمتك.",
  ]);
  vm.runInContext("state.chatProjectId=null; sendMessage('أضف مهمة إلى قائمتي');", harness.context);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const saved = JSON.parse(harness.store.get("primsius-v1"));
  assert.equal(saved.tasks[0].title, "مهمة عبر المحادثة");
  assert.deepEqual(saved.chats[0].messages.map((message) => message.role), ["user", "assistant"]);
  assert.equal(saved.chats[0].messages[1].content, "تمت إضافة المهمة إلى قائمتك.");
  assert.deepEqual(harness.latestChatRequest.toolIds, ["tasks.create", "tasks.set_done"]);
  assert.match(harness.latestChatRequest.messages.at(-1).content, /<tool_result>/);
});

test("chat asks before reading a computer file and discloses the selected provider before content is sent", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  await vm.runInContext("changeDevicePermission('read', true)", harness.context);
  harness.deviceFiles.push({ name: "brief.md", content: "confidential workspace notes" });
  harness.queueChatReplies([
    JSON.stringify({ tool_call: { id: "computer.files.read", arguments: { name: "brief.md" } } }),
    "تمت مراجعة الملف.",
  ]);
  vm.runInContext("state.chatProjectId=null; sendMessage('راجع brief.md');", harness.context);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.ok(harness.latestChatRequest.toolIds.includes("computer.files.read"));
  assert.equal(harness.confirmationPrompts.length, 1);
  assert.match(harness.confirmationPrompts[0], /brief\.md/);
  assert.match(harness.confirmationPrompts[0], /Gemini/);
  assert.match(harness.confirmationPrompts[0], /يُرسل محتوى الملف/);
  assert.match(JSON.stringify(harness.latestChatRequest.messages), /confidential workspace notes/);
  const saved = JSON.parse(harness.store.get("primsius-v1"));
  assert.equal(saved.chats[0].messages.at(-1).content, "تمت مراجعة الملف.");
  assert.doesNotMatch(JSON.stringify(saved.chats[0].messages), /confidential workspace notes/);
});

test("a declined file-read prompt keeps workspace content out of the provider request", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  await vm.runInContext("changeDevicePermission('read', true)", harness.context);
  harness.deviceFiles.push({ name: "private.txt", content: "must remain local" });
  harness.setConfirmResponse(false);
  harness.queueChatReplies([
    JSON.stringify({ tool_call: { id: "computer.files.read", arguments: { name: "private.txt" } } }),
    "لم تتم قراءة الملف.",
  ]);
  vm.runInContext("state.chatProjectId=null; sendMessage('اقرأ private.txt');", harness.context);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(harness.confirmationPrompts.length, 1);
  assert.doesNotMatch(JSON.stringify(harness.latestChatRequest.messages), /must remain local/);
  assert.match(JSON.stringify(harness.latestChatRequest.messages), /approval_denied/);
});

test("project conversations cannot read computer files even when the device read grant is enabled", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  await vm.runInContext("changeDevicePermission('read', true)", harness.context);
  harness.deviceFiles.push({ name: "private.txt", content: "project must not see this" });
  harness.queueChatReplies([
    JSON.stringify({ tool_call: { id: "computer.files.read", arguments: { name: "private.txt" } } }),
    "لا يمكنني قراءة ملفات الكمبيوتر داخل محادثة مشروع.",
  ]);
  vm.runInContext("state.chatProjectId='p1'; sendMessage('اقرأ private.txt');", harness.context);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.deepEqual(harness.latestChatRequest.toolIds, []);
  assert.equal(harness.confirmationPrompts.length, 0);
  assert.doesNotMatch(JSON.stringify(harness.latestChatRequest.messages), /project must not see this/);
  assert.match(JSON.stringify(harness.latestChatRequest.messages), /scope_denied/);
});

test("computer writes require a preview-bound confirmation and then save the approved content", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  await vm.runInContext("changeDevicePermission('write', true)", harness.context);
  harness.deviceFiles.push({ name: "notes.txt", content: "old text" });
  harness.queueChatReplies([
    JSON.stringify({ tool_call: { id: "computer.files.write", arguments: { name: "notes.txt", content: "approved replacement" } } }),
    "تم تحديث الملف بعد موافقتك.",
  ]);
  vm.runInContext("state.chatProjectId=null; sendMessage('حدّث notes.txt');", harness.context);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.ok(harness.latestChatRequest.toolIds.includes("computer.files.write"));
  assert.equal(harness.confirmationPrompts.length, 1);
  assert.match(harness.confirmationPrompts[0], /notes\.txt/);
  assert.match(harness.confirmationPrompts[0], /استبدال ملف موجود/);
  assert.match(harness.confirmationPrompts[0], /approved replacement/);
  assert.deepEqual(harness.deviceFiles, [{ name: "notes.txt", content: "approved replacement" }]);
});

test("chat deletion names one file and size, requires confirmation, and never sends file content", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  await vm.runInContext("changeDevicePermission('write', true)", harness.context);
  harness.deviceFiles.push({ name: "private.txt", content: "content must stay out of provider" });
  harness.queueChatReplies([
    JSON.stringify({ tool_call: { id: "computer.files.delete", arguments: { name: "private.txt" } } }),
    "حُذف الملف بعد تأكيدك.",
  ]);
  vm.runInContext("state.chatProjectId=null; sendMessage('احذف private.txt');", harness.context);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.ok(harness.latestChatRequest.toolIds.includes("computer.files.delete"));
  assert.equal(harness.confirmationPrompts.length, 1);
  assert.match(harness.confirmationPrompts[0], /private\.txt/);
  assert.match(harness.confirmationPrompts[0], /حذف نهائي لملف واحد/);
  assert.match(harness.confirmationPrompts[0], /لن يُحذف أي ملف آخر/);
  assert.doesNotMatch(JSON.stringify(harness.latestChatRequest.messages), /content must stay out of provider/);
  assert.deepEqual(harness.deviceDeleteRequests.map((request) => request.url), ["/api/device/preview-delete", "/api/device/delete-approvals", "/api/device/files"]);
  assert.deepEqual(harness.deviceFiles, []);
});

test("chat captures and sends a screen image only after provider-specific confirmation", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  harness.deviceStatus.computer.capabilities.screenCapture = true;
  await vm.runInContext("changeDevicePermission('screenCapture', true)", harness.context);
  harness.queueChatReplies([
    JSON.stringify({ tool_call: { id: "computer.screen.capture", arguments: {} } }),
    "راجعت الشاشة وأرسلت لك ملخصًا.",
  ]);
  vm.runInContext("state.chatProjectId=null; sendMessage('راجع ما يظهر على الشاشة');", harness.context);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.ok(harness.latestChatRequest.toolIds.includes("computer.screen.capture"));
  assert.equal(harness.confirmationPrompts.length, 1);
  assert.match(harness.confirmationPrompts[0], /التقاط الشاشة الحالية كاملة/);
  assert.match(harness.confirmationPrompts[0], /Gemini/);
  assert.deepEqual(harness.screenCaptureRequests.map((item) => item.url), ["/api/device/screen-capture/approval", "/api/device/screen-capture"]);
  assert.deepEqual(harness.latestChatRequest.image, { mimeType: "image/png", data: "iVBORw0KGgo=" });
  assert.doesNotMatch(JSON.stringify(harness.latestChatRequest.messages), /iVBORw0KGgo=/);
  assert.doesNotMatch(JSON.stringify(JSON.parse(harness.store.get("primsius-v1")).chats), /iVBORw0KGgo=/);
});

test("declining screen sharing does not create a capture approval or send an image", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  harness.deviceStatus.computer.capabilities.screenCapture = true;
  await vm.runInContext("changeDevicePermission('screenCapture', true)", harness.context);
  harness.setConfirmResponse(false);
  harness.queueChatReplies([
    JSON.stringify({ tool_call: { id: "computer.screen.capture", arguments: {} } }),
    "لم ألتقط الشاشة.",
  ]);
  vm.runInContext("state.chatProjectId=null; sendMessage('اعرض الشاشة');", harness.context);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(harness.confirmationPrompts.length, 1);
  assert.deepEqual(harness.screenCaptureRequests, []);
  assert.equal(harness.latestChatRequest.image, null);
  assert.doesNotMatch(JSON.stringify(harness.latestChatRequest.messages), /iVBORw0KGgo=/);
});

test("chat shows the exact desktop input action and executes it only after confirmation", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  harness.deviceStatus.computer.capabilities.keyboardAndMouse = true;
  harness.deviceStatus.computer.capabilities.desktopInput = true;
  await vm.runInContext("changeDevicePermission('desktopInput', true)", harness.context);
  const action = { type: "type", text: "Save this draft" };
  harness.queueChatReplies([
    JSON.stringify({ tool_call: { id: "computer.input.action", arguments: action } }),
    "تمت الكتابة بعد تأكيدك.",
  ]);
  vm.runInContext("state.chatProjectId=null; sendMessage('اكتب النص في النافذة الحالية');", harness.context);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.ok(harness.latestChatRequest.toolIds.includes("computer.input.action"));
  assert.equal(harness.confirmationPrompts.length, 1);
  assert.match(harness.confirmationPrompts[0], /Save this draft/);
  assert.match(harness.confirmationPrompts[0], /3 ثوانٍ/);
  assert.match(harness.confirmationPrompts[0], /إيقاف الرد لإلغاء الانتظار/);
  assert.deepEqual(harness.desktopInputRequests.map((item) => item.url), ["/api/device/desktop-input/approval", "/api/device/desktop-input"]);
  assert.deepEqual(harness.desktopInputRequests[0].body.action, action);
  assert.deepEqual(harness.desktopInputRequests[1].body.action, action);
  assert.equal(harness.desktopInputRequests[1].body.approvalToken, "input-once");
  assert.ok(harness.desktopInputRequests.every((item) => item.signal && item.signal.aborted === false));
});

test("chat confirms an Android action by device and exact gesture before sending it", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  const mobile = { connected: true, available: true, devices: [{ serial: "emulator-5554", model: "Pixel" }], permissions: { control: false, screenCapture: false }, capabilities: { control: true, screenCapture: true } };
  harness.deviceStatus.mobile = mobile;
  vm.runInContext(`state.mobileStatus = ${JSON.stringify(mobile)}`, harness.context);
  await vm.runInContext("changeMobilePermission('control', true)", harness.context);
  const action = { serial: "emulator-5554", action: { type: "tap", x: 20, y: 30 } };
  harness.queueChatReplies([
    JSON.stringify({ tool_call: { id: "mobile.input.action", arguments: action } }),
    "نفذت النقرة بعد تأكيدك.",
  ]);
  vm.runInContext("state.chatProjectId=null; sendMessage('اضغط على الهاتف');", harness.context);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(harness.latestChatRequest.toolIds.includes("mobile.input.action"));
  assert.equal(harness.confirmationPrompts.length, 1);
  assert.match(harness.confirmationPrompts[0], /emulator-5554/);
  assert.match(harness.confirmationPrompts[0], /نقرة عند \(20, 30\)/);
  assert.deepEqual(harness.mobileInputRequests.map((item) => item.url), ["/api/device/mobile/input/approval", "/api/device/mobile/input"]);
  assert.deepEqual(harness.mobileInputRequests[0].body, action);
  assert.deepEqual(harness.mobileInputRequests[1].body, { ...action, approvalToken: "mobile-input-once" });
});

test("chat sends an Android screenshot to the selected provider only after a fresh confirmation", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  const mobile = { connected: true, available: true, devices: [{ serial: "emulator-5554", model: "Pixel" }], permissions: { control: false, screenCapture: false }, capabilities: { control: true, screenCapture: true } };
  harness.deviceStatus.mobile = mobile;
  vm.runInContext(`state.mobileStatus = ${JSON.stringify(mobile)}`, harness.context);
  await vm.runInContext("changeMobilePermission('screenCapture', true)", harness.context);
  harness.queueChatReplies([
    JSON.stringify({ tool_call: { id: "mobile.screen.capture", arguments: { serial: "emulator-5554" } } }),
    "حللت الشاشة بعد موافقتك.",
  ]);
  vm.runInContext("state.chatProjectId=null; sendMessage('حلل شاشة الهاتف');", harness.context);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(harness.latestChatRequest.toolIds.includes("mobile.screen.capture"));
  assert.equal(harness.confirmationPrompts.length, 1);
  assert.match(harness.confirmationPrompts[0], /Gemini/);
  assert.deepEqual(harness.mobileCaptureRequests.map((item) => item.url), ["/api/device/mobile/screen-capture/approval", "/api/device/mobile/screen-capture"]);
  assert.deepEqual(harness.latestChatRequest.image, { mimeType: "image/png", data: "iVBORw0KGgo=" });
  assert.doesNotMatch(JSON.stringify(harness.latestChatRequest.messages), /iVBORw0KGgo=/);
  assert.doesNotMatch(JSON.stringify(JSON.parse(harness.store.get("primsius-v1")).chats), /iVBORw0KGgo=/);
});

test("declining a desktop input action prevents any device request", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  harness.deviceStatus.computer.capabilities.keyboardAndMouse = true;
  harness.deviceStatus.computer.capabilities.desktopInput = true;
  await vm.runInContext("changeDevicePermission('desktopInput', true)", harness.context);
  harness.setConfirmResponse(false);
  harness.queueChatReplies([
    JSON.stringify({ tool_call: { id: "computer.input.action", arguments: { type: "click", x: 20, y: 30 } } }),
    "لم أنفّذ النقرة.",
  ]);
  vm.runInContext("state.chatProjectId=null; sendMessage('اضغط الزر');", harness.context);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(harness.confirmationPrompts.length, 1);
  assert.match(harness.confirmationPrompts[0], /\(20, 30\)/);
  assert.deepEqual(harness.desktopInputRequests, []);
  assert.match(JSON.stringify(harness.latestChatRequest.messages), /approval_denied/);
});

test("background task center shows progress and dispatches pause controls", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  harness.setBackgroundTasks([{ id: "task-42", type: "app-generation", title: "إنشاء تطبيق تجريبي", status: "running", progress: 42, message: "جارٍ إنشاء الملفات", createdAt: Date.now(), updatedAt: Date.now() }]);
  vm.runInContext("state.view='background-tasks'; state.backgroundTasks=[{id:'task-42', type:'app-generation', title:'إنشاء تطبيق تجريبي', status:'running', progress:42, message:'جارٍ إنشاء الملفات', createdAt:Date.now(), updatedAt:Date.now()}]; renderApp();", harness.context);
  assert.match(harness.app.innerHTML, /المهام الخلفية/);
  assert.match(harness.app.innerHTML, /aria-valuenow="42"/);
  assert.match(harness.app.innerHTML, /إيقاف مؤقت/);
  assert.match(harness.app.innerHTML, /إلغاء المهمة/);

  await vm.runInContext("controlBackgroundTask('task-42','pause')", harness.context);
  assert.deepEqual(harness.backgroundActions, [{ id: "task-42", action: "pause" }]);
  assert.equal(vm.runInContext("state.backgroundTasks[0].status", harness.context), "paused");
});

test("app generation submits a background task and navigates to its progress view", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  vm.runInContext("state.providers.gemini.configured=true; state.builderProvider='gemini'; state.appBuilderPrompt='صفحة متجر بسيطة'; state.view='apps';", harness.context);
  await vm.runInContext("generateProjectFromPrompt()", harness.context);
  assert.equal(harness.backgroundTasks.length, 1);
  assert.equal(harness.backgroundTasks[0].status, "queued");
  assert.equal(vm.runInContext("state.view", harness.context), "background-tasks");
  assert.match(harness.app.innerHTML, /إيقاف مؤقت/);
  assert.equal(vm.runInContext("state.appBuilderPrompt", harness.context), "");
});

test("reference screenshot is submitted to Gemini for generation but never persisted in the browser", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  vm.runInContext("state.providers.gemini.configured=true; state.builderProvider='gemini'; state.appBuilderPrompt=''; state.builderReferenceImage={name:'screen.jpg', mimeType:'image/jpeg', data:'AQID', preview:'data:image/jpeg;base64,AQID'}; state.view='apps'; renderApp();", harness.context);
  assert.match(harness.app.innerHTML, /screen\.jpg/);
  assert.match(harness.app.innerHTML, /ستُرسل إلى Gemini/);
  await vm.runInContext("generateProjectFromPrompt()", harness.context);
  assert.equal(harness.latestBackgroundRequest.provider, "gemini");
  assert.equal(harness.latestBackgroundRequest.prompt, "");
  assert.deepEqual(harness.latestBackgroundRequest.image, { mimeType: "image/jpeg", data: "AQID" });
  assert.equal(JSON.stringify([...harness.store.entries()]).includes("AQID"), false);
  assert.equal(vm.runInContext("state.builderReferenceImage", harness.context), null);
});

test("completed background results are saved locally once and survive task-list refreshes", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  const completed = {
    id: "complete-job",
    type: "app-generation",
    title: "إنشاء تطبيق تجريبي",
    status: "completed",
    progress: 100,
    message: "اكتملت المهمة.",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    result: { project: { name: "متجر تجريبي", html: "<main><h1>مرحبا</h1></main>", css: "main { color: teal; }", js: "" } },
  };
  harness.setBackgroundTasks([completed]);
  await vm.runInContext("state.view='background-tasks'; refreshBackgroundTasks()", harness.context);
  assert.equal(JSON.parse(harness.store.get("primsius-v1")).projects[0].name, "متجر تجريبي");
  assert.deepEqual(JSON.parse(harness.store.get("primsius-v1")).consumedBackgroundTaskIds, ["complete-job"]);
  await vm.runInContext("refreshBackgroundTasks()", harness.context);
  assert.equal(JSON.parse(harness.store.get("primsius-v1")).projects.length, 3);
});


test("sync status and manual sync are visible and actionable", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(harness.app.innerHTML, /sync-status-pill/);
  assert.match(harness.app.innerHTML, /مزامنة الآن/);
  const before = harness.syncRequests.length;
  harness.listeners.click({ target: { closest: () => ({ dataset: { action: "sync-now" } }) } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(harness.syncRequests.length > before);
});

test("memory and project-context edits update sync timestamps and backup keeps the memory timestamp", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  vm.runInContext("state.memoryUpdatedAt = 10", harness.context);
  harness.listeners.input({ target: { id: "memory-area", value: "ذاكرة محدثة" } });
  assert.ok(vm.runInContext("state.memoryUpdatedAt", harness.context) > 10);

  vm.runInContext("state.projects[0].updatedAt = 20; state.view = 'apps'; state.activeProjectId = 'p1'; renderApp()", harness.context);
  harness.listeners.input({ target: { id: "project-memory", value: "سياق مشروع محدث" } });
  assert.ok(vm.runInContext("state.projects[0].updatedAt", harness.context) > 20);

  vm.runInContext("state.projects[0].updatedAt = 30", harness.context);
  harness.listeners.click({ target: { closest: () => ({ dataset: { action: "delete-project-note", id: "n1" } }) }, stopPropagation() {} });
  assert.ok(vm.runInContext("state.projects[0].updatedAt", harness.context) > 30);
  assert.equal(vm.runInContext("state.projects[0].context.notes.length", harness.context), 0);

  vm.runInContext("state.memoryUpdatedAt = 77; exportBackup()", harness.context);
  const backup = JSON.parse(harness.context.exportedBlobs.at(-1).parts[0]);
  assert.equal(backup.version, 9);
  assert.equal(backup.state.memoryUpdatedAt, 77);
});
test("structured-output choice and JSON Schema persist and reach chat without changing format", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  const schemaText = JSON.stringify({ type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false });
  vm.runInContext("openSettings()", harness.context);
  harness.listeners.change({ target: { id: "settings-structured-output", value: "json_schema" } });
  harness.listeners.input({ target: { id: "settings-output-schema", value: schemaText } });
  harness.listeners.click({ target: { closest: () => ({ dataset: { action: "save-settings" } }) } });
  const saved = JSON.parse(harness.store.get("primsius-v1"));
  assert.deepEqual(saved.structuredOutput, { mode: "json_schema", schemaText });

  vm.runInContext("sendMessage('أجب بالمخطط المحدد');", harness.context);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(harness.latestChatRequest.structuredOutput, "json_schema");
  assert.deepEqual(harness.latestChatRequest.outputSchema, JSON.parse(schemaText));
});

test("schema validation failure is displayed beside unchanged output and blocks tool-envelope execution", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  const schemaText = JSON.stringify({ type: "object", properties: { answer: { type: "string" } } });
  vm.runInContext("openSettings()", harness.context);
  harness.listeners.change({ target: { id: "settings-structured-output", value: "json_schema" } });
  harness.listeners.input({ target: { id: "settings-output-schema", value: schemaText } });
  harness.listeners.click({ target: { closest: () => ({ dataset: { action: "save-settings" } }) } });

  const raw = JSON.stringify({ tool_call: { id: "tasks.add", arguments: { title: "must stay text" } } });
  const validation = { valid: false, message: "فشل التحقق من JSON Schema: $ يجب أن يكون من النوع object.", errors: ["مخالفة مخطط وهمية"] };
  harness.queueChatReplies([new Response([
    `event: delta\ndata: ${JSON.stringify({ text: raw })}\n\n`,
    `event: done\ndata: ${JSON.stringify({ reply: raw, validation })}\n\n`,
  ].join(""), { headers: { "Content-Type": "text/event-stream" } })]);
  vm.runInContext("state.chatProjectId=null; sendMessage('أعد JSON حسب المخطط');", harness.context);
  await flushUiTasks();

  assert.equal(harness.chatRequests.length, 1);
  assert.equal(vm.runInContext("state.chats[0].messages.at(-1).content", harness.context), raw);
  assert.match(vm.runInContext("state.error", harness.context), /فشل التحقق من JSON Schema/);
  assert.match(harness.app.innerHTML, /فشل التحقق من JSON Schema/);
});

test("saved structured-output choice remains unchanged when the selected model cannot use it", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  const schemaText = JSON.stringify({ type: "object", properties: { answer: { type: "string" } } });
  vm.runInContext("openSettings()", harness.context);
  harness.listeners.change({ target: { id: "settings-structured-output", value: "json_schema" } });
  harness.listeners.input({ target: { id: "settings-output-schema", value: schemaText } });
  harness.listeners.click({ target: { closest: () => ({ dataset: { action: "save-settings" } }) } });

  vm.runInContext("openSettings()", harness.context);
  harness.listeners.change({ target: { id: "settings-provider", value: "deepseek" } });
  assert.match(harness.app.innerHTML, /JSON Schema · غير مدعوم لهذا المزوّد\/الموديل/);
  harness.listeners.click({ target: { closest: () => ({ dataset: { action: "save-settings" } }) } });
  assert.deepEqual(JSON.parse(harness.store.get("primsius-v1")).structuredOutput, { mode: "json_schema", schemaText });

  vm.runInContext("sendMessage('لا تغيّر التنسيق');", harness.context);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(harness.chatRequests.length, 0);
  assert.match(vm.runInContext("state.error", harness.context), /لا يدعم JSON Schema/);
  assert.equal(vm.runInContext("state.structuredOutput.mode", harness.context), "json_schema");
});

test("JSON Schema setting remains attached to the same user choice after MCP review and continuation", async () => {
  const harness = createAppHarness();
  await flushUiTasks();
  const schemaText = JSON.stringify({ type: "object", properties: { summary: { type: "string" } }, required: ["summary"], additionalProperties: false });
  vm.runInContext("openSettings()", harness.context);
  harness.listeners.change({ target: { id: "settings-structured-output", value: "json_schema" } });
  harness.listeners.input({ target: { id: "settings-output-schema", value: schemaText } });
  harness.listeners.click({ target: { closest: () => ({ dataset: { action: "save-settings" } }) } });

  harness.connectorStatus.connectors = [mcpTestConnector("read")];
  harness.queueChatReplies([pendingConversationMcp("read"), "ملخص مطابق للاختيار."]);
  vm.runInContext("state.chatProjectId=null; sendMessage('لخّص مواعيدي بالمخطط');", harness.context);
  await flushUiTasks();
  assert.equal(harness.chatRequests.length, 1);
  assert.equal(harness.chatRequests[0].structuredOutput, "json_schema");
  assert.deepEqual(harness.chatRequests[0].outputSchema, JSON.parse(schemaText));

  dispatchAction(harness, "conversation-mcp-execute");
  await flushUiTasks();
  assert.equal(harness.chatRequests.length, 2);
  assert.equal(harness.chatRequests[1].structuredOutput, "json_schema");
  assert.deepEqual(harness.chatRequests[1].outputSchema, JSON.parse(schemaText));
  assert.match(JSON.stringify(harness.chatRequests[1].messages), /tool_result/);
});


test("unknown saved structured-output modes are preserved and rejected clearly before chat", async () => {
  const harness = createAppHarness();
  await new Promise((resolve) => setImmediate(resolve));
  const mode = `unverified-format-${"x".repeat(60)}`;
  harness.context.unknownStructuredMode = mode;
  vm.runInContext("state.structuredOutput = ProviderConfig.normalizeStructuredOutput({ mode: unknownStructuredMode, schemaText: 'keep this schema text' }); persist();", harness.context);
  vm.runInContext("sendMessage('لا تخمّن التنسيق');", harness.context);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(harness.chatRequests.length, 0);
  assert.match(vm.runInContext("state.error", harness.context), /التنسيق المحفوظ غير موثق/);
  assert.equal(vm.runInContext("state.structuredOutput.mode", harness.context), mode);
  assert.equal(JSON.parse(harness.store.get("primsius-v1")).structuredOutput.schemaText, "keep this schema text");
});
