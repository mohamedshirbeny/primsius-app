"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const ToolLayer = require("../public/tool-layer.js");

function createHarness(permission = {}) {
  const state = {
    tasks: [{ id: "task-1", title: "خطة أسبوعية", details: "خاصة", dueDate: "2026-12-20", priority: "high", target: "general", done: false }],
    projects: [{ id: "project-1", name: "مشروع تجريبي", html: "must not leak", updatedAt: 123 }],
    memory: "تفضيل خاص",
  };
  let approvals = 0;
  let renders = 0;
  let saves = 0;
  const runtime = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => permission,
    requestApproval: async () => { approvals += 1; return true; },
    persist: () => { saves += 1; return true; },
    render: () => { renders += 1; },
  });
  return { state, runtime, get approvals() { return approvals; }, get renders() { return renders; }, get saves() { return saves; } };
}

test("catalog exposes distinct read and write tools while all permissions default off", () => {
  const catalog = ToolLayer.getCatalog();
  assert.ok(catalog.tools.some((tool) => tool.access === "read"));
  assert.ok(catalog.tools.some((tool) => tool.access === "write"));
  assert.ok(catalog.tools.some((tool) => tool.id === "computer.files.read"));
  assert.ok(catalog.tools.some((tool) => tool.id === "computer.files.write"));
  assert.ok(catalog.tools.some((tool) => tool.id === "computer.files.delete" && tool.access === "write" && tool.approval === "per-call"));
  assert.ok(catalog.tools.some((tool) => tool.id === "computer.screen.capture"));
  assert.ok(catalog.tools.some((tool) => tool.id === "computer.input.action" && tool.access === "desktopInput" && tool.approval === "per-call"));
  assert.deepEqual(ToolLayer.defaultPermissions(), { "primsius.local": { read: false, write: false } });
  assert.deepEqual(ToolLayer.normalizePermissions({ "primsius.local": { read: true, write: "yes" }, "unknown.integration": { read: true, write: true } }), {
    "primsius.local": { read: true, write: false },
  });
});

test("computer tools require live device grants and remain unavailable in project chats", async () => {
  let deviceCalls = 0;
  const state = { tasks: [], projects: [], memory: "" };
  const denied = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.local": { read: true, write: true } }),
    deviceRequest: async () => { deviceCalls += 1; return { files: [] }; },
  });
  await assert.rejects(denied.invoke("computer.files.list"), { code: "permission_denied" });
  assert.equal(deviceCalls, 0);

  const granted = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.computer": { read: true, write: true } }),
    deviceRequest: async () => { deviceCalls += 1; return { files: [] }; },
  });
  await assert.rejects(granted.invoke("computer.files.list", {}, { scope: "project" }), { code: "scope_denied" });
  assert.equal(deviceCalls, 0);
});

test("screen capture has a separate grant and requires consent before obtaining a one-time capture token", async () => {
  const state = { tasks: [], projects: [], memory: "" };
  const calls = [];
  const onlyFileRead = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.computer": { read: true, write: false, screenCapture: false } }),
    deviceRequest: async () => { calls.push("device"); return {}; },
  });
  await assert.rejects(onlyFileRead.invoke("computer.screen.capture"), { code: "permission_denied" });
  assert.deepEqual(calls, []);

  const runtime = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.computer": { read: false, write: false, screenCapture: true } }),
    requestApproval: async ({ tool }) => { calls.push(`consent:${tool.id}`); return true; },
    deviceRequest: async (url, options = {}) => {
      calls.push(url);
      if (url === "/api/device/screen-capture/approval") return { approvalToken: "capture-once" };
      assert.deepEqual(JSON.parse(options.body), { approvalToken: "capture-once" });
      return { mimeType: "image/png", data: "AQID", size: 3 };
    },
  });
  const result = await runtime.invoke("computer.screen.capture");
  assert.deepEqual(result.data, { mimeType: "image/png", imageData: "AQID", size: 3 });
  assert.deepEqual(calls, ["consent:computer.screen.capture", "/api/device/screen-capture/approval", "/api/device/screen-capture"]);
  await assert.rejects(runtime.invoke("computer.screen.capture", {}, { scope: "project" }), { code: "scope_denied" });
});

test("desktop input requires a live grant, validates one action, and requests consent before execution", async () => {
  const state = { tasks: [], projects: [], memory: "" };
  const calls = [];
  const signals = [];
  const denied = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.computer": { desktopInput: false } }),
    requestApproval: async () => { calls.push("consent"); return true; },
    deviceRequest: async () => { calls.push("device"); return {}; },
  });
  await assert.rejects(denied.invoke("computer.input.action", { type: "click", x: 5, y: 6 }), { code: "permission_denied" });
  assert.deepEqual(calls, []);

  const action = { type: "type", text: "safe text" };
  const runtime = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.computer": { desktopInput: true } }),
    requestApproval: async ({ tool, args }) => { calls.push({ kind: "consent", tool, args }); return true; },
    deviceRequest: async (url, options = {}) => {
      signals.push(options.signal);
      calls.push({ kind: "device", url, body: options.body ? JSON.parse(options.body) : null });
      if (url === "/api/device/desktop-input/approval") return { approvalToken: "input-once" };
      return { type: "type", performed: true };
    },
  });
  const cancellation = new AbortController();
  const result = await runtime.invoke("computer.input.action", action, { signal: cancellation.signal });
  assert.deepEqual(result.data, { type: "type", performed: true });
  assert.equal(calls[0].kind, "consent");
  assert.equal(calls[0].tool.id, "computer.input.action");
  assert.deepEqual(calls[0].args, action);
  assert.deepEqual(calls[1], { kind: "device", url: "/api/device/desktop-input/approval", body: { action } });
  assert.deepEqual(calls[2], { kind: "device", url: "/api/device/desktop-input", body: { action, approvalToken: "input-once" } });
  assert.deepEqual(signals, [cancellation.signal, cancellation.signal]);

  calls.length = 0;
  await assert.rejects(runtime.invoke("computer.input.action", { type: "key", key: "Ctrl+Delete" }), { code: "invalid_desktop_action" });
  await assert.rejects(runtime.invoke("computer.input.action", { type: "click", x: 12.5, y: 5 }), { code: "invalid_desktop_action" });
  assert.deepEqual(calls, []);

  const refusal = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.computer": { desktopInput: true } }),
    requestApproval: async () => false,
    deviceRequest: async (url) => { calls.push(url); return {}; },
  });
  await assert.rejects(refusal.invoke("computer.input.action", { type: "key", key: "Enter" }), { code: "approval_denied" });
  assert.deepEqual(calls, []);
});

test("Android control requires a live grant and a fresh confirmation tied to the exact device action", async () => {
  const calls = [];
  const state = { tasks: [], projects: [], memory: "" };
  const denied = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.mobile": { read: true, control: false } }),
    requestApproval: async () => { calls.push("consent"); return true; },
    deviceRequest: async () => { calls.push("device"); return {}; },
  });
  await assert.rejects(denied.invoke("mobile.input.action", { serial: "phone-1", action: { type: "tap", x: 2, y: 3 } }), { code: "permission_denied" });
  assert.deepEqual(calls, []);

  const action = { serial: "phone-1", action: { type: "swipe", x1: 1, y1: 2, x2: 5, y2: 6, durationMs: 400 } };
  const runtime = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.mobile": { read: true, control: true, screenCapture: false } }),
    requestApproval: async ({ tool, args }) => { calls.push({ kind: "consent", tool, args }); return true; },
    deviceRequest: async (url, options = {}) => {
      calls.push({ kind: "device", url, body: options.body ? JSON.parse(options.body) : null });
      if (url.endsWith("/approval")) return { approvalToken: "mobile-once" };
      return { type: "swipe", performed: true, serial: "phone-1" };
    },
  });
  assert.deepEqual(await runtime.invoke("mobile.input.action", action), { tool: "mobile.input.action", data: { type: "swipe", performed: true, serial: "phone-1" } });
  assert.equal(calls[0].kind, "consent");
  assert.deepEqual(calls[0].args, action);
  assert.deepEqual(calls[1], { kind: "device", url: "/api/device/mobile/input/approval", body: action });
  assert.deepEqual(calls[2], { kind: "device", url: "/api/device/mobile/input", body: { ...action, approvalToken: "mobile-once" } });
  await assert.rejects(runtime.invoke("mobile.input.action", { ...action, action: { ...action.action, durationMs: 0 } }), { code: "invalid_arguments" });
  await assert.rejects(runtime.invoke("mobile.input.action", action, { scope: "project" }), { code: "scope_denied" });
});

test("Android screenshot is shared with the selected provider only after per-image approval", async () => {
  const state = { tasks: [], projects: [], memory: "" };
  const calls = [];
  const runtime = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.mobile": { read: true, control: false, screenCapture: true } }),
    requestApproval: async ({ tool, args }) => { calls.push({ tool: tool.id, args }); return true; },
    deviceRequest: async (url, options = {}) => {
      calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
      if (url.endsWith("/approval")) return { approvalToken: "capture-once" };
      return { mimeType: "image/png", data: "AQID", size: 3 };
    },
  });
  const result = await runtime.invoke("mobile.screen.capture", { serial: "phone-1" });
  assert.deepEqual(result.data, { mimeType: "image/png", imageData: "AQID", size: 3 });
  assert.deepEqual(calls[0], { tool: "mobile.screen.capture", args: { serial: "phone-1" } });
  assert.deepEqual(calls[1], { url: "/api/device/mobile/screen-capture/approval", body: { serial: "phone-1" } });
  assert.deepEqual(calls[2], { url: "/api/device/mobile/screen-capture", body: { serial: "phone-1", approvalToken: "capture-once" } });
});

test("reading a computer file requires approval before its contents are fetched", async () => {
  const calls = [];
  const state = { tasks: [], projects: [], memory: "" };
  const denied = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.computer": { read: true, write: false } }),
    requestApproval: async (request) => { calls.push({ kind: "approval", request }); return false; },
    deviceRequest: async (url) => { calls.push({ kind: "device", url }); return { file: { name: "notes.txt", content: "private text" } }; },
  });
  await assert.rejects(denied.invoke("computer.files.read", { name: "notes.txt" }), { code: "approval_denied" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, "approval");
  assert.equal(calls[0].request.args.name, "notes.txt");

  calls.length = 0;
  const approved = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.computer": { read: true, write: false } }),
    requestApproval: async (request) => { calls.push({ kind: "approval", request }); return true; },
    deviceRequest: async (url) => { calls.push({ kind: "device", url }); return { file: { name: "notes.txt", content: "private text", size: 12 } }; },
  });
  const result = await approved.invoke("computer.files.read", { name: "notes.txt" });
  assert.deepEqual(result.data, { name: "notes.txt", content: "private text", truncated: false, size: 12 });
  assert.equal(calls[0].kind, "approval");
  assert.equal(calls[1].kind, "device");
  assert.equal(calls[1].url, "/api/device/file?name=notes.txt");
});

test("computer writes use a server preview and require fresh approval before creating a token and saving", async () => {
  const calls = [];
  const state = { tasks: [], projects: [], memory: "" };
  const runtime = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.computer": { read: false, write: true } }),
    requestApproval: async ({ tool, args, preview }) => {
      calls.push({ kind: "approval", tool, args, preview });
      return true;
    },
    deviceRequest: async (url, options = {}) => {
      calls.push({ kind: "device", url, body: options.body ? JSON.parse(options.body) : null });
      if (url === "/api/device/preview-write") return { name: "notes.txt", exists: true, operation: "replace" };
      if (url === "/api/device/approvals") return { approvalToken: "one-time-token" };
      if (url === "/api/device/files") return { file: { name: "notes.txt", size: 11 } };
      throw new Error(`Unexpected device route: ${url}`);
    },
  });
  const result = await runtime.invoke("computer.files.write", { name: "notes.txt", content: "new content" });
  assert.deepEqual(result.data, { name: "notes.txt", size: 11 });
  assert.equal(calls[0].url, "/api/device/preview-write");
  assert.equal(calls[1].kind, "approval");
  assert.equal(calls[1].tool.id, "computer.files.write");
  assert.equal(calls[1].args.name, "notes.txt");
  assert.equal(calls[1].preview.operation, "replace");
  assert.deepEqual(calls[2].body, { name: "notes.txt", content: "new content", operation: "replace" });
  assert.deepEqual(calls[3].body, { name: "notes.txt", content: "new content", operation: "replace", approvalToken: "one-time-token" });

  calls.length = 0;
  const rejected = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.computer": { write: true } }),
    requestApproval: async () => false,
    deviceRequest: async (url) => { calls.push(url); return { operation: "create" }; },
  });
  await assert.rejects(rejected.invoke("computer.files.write", { name: "new.txt", content: "no save" }), { code: "approval_denied" });
  assert.deepEqual(calls, ["/api/device/preview-write"]);
});

test("computer file deletion previews one file and requires explicit approval before deleting", async () => {
  const calls = [];
  const state = { tasks: [], projects: [], memory: "" };
  const runtime = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.computer": { write: true } }),
    requestApproval: async ({ tool, args, preview }) => {
      calls.push({ kind: "approval", tool, args, preview });
      return true;
    },
    deviceRequest: async (url, options = {}) => {
      const body = options.body ? JSON.parse(options.body) : null;
      calls.push({ kind: "device", url, body });
      if (url === "/api/device/preview-delete") return { name: "old.txt", size: 17, previewToken: "preview-once" };
      if (url === "/api/device/delete-approvals") return { approvalToken: "delete-once" };
      return { file: { name: "old.txt", deleted: true, size: 17 } };
    },
  });
  const result = await runtime.invoke("computer.files.delete", { name: "old.txt" });
  assert.deepEqual(result.data, { name: "old.txt", deleted: true, size: 17 });
  assert.equal(calls[0].url, "/api/device/preview-delete");
  assert.equal(calls[1].kind, "approval");
  assert.equal(calls[1].tool.id, "computer.files.delete");
  assert.deepEqual(calls[1].args, { name: "old.txt" });
  assert.deepEqual(calls[1].preview, { name: "old.txt", size: 17, previewToken: "preview-once" });
  assert.deepEqual(calls[2].body, { previewToken: "preview-once" });
  assert.deepEqual(calls[3], { kind: "device", url: "/api/device/files", body: { name: "old.txt", approvalToken: "delete-once" } });

  calls.length = 0;
  const refused = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.computer": { write: true } }),
    requestApproval: async () => false,
    deviceRequest: async (url) => { calls.push(url); return { name: "old.txt", size: 17, previewToken: "unused" }; },
  });
  await assert.rejects(refused.invoke("computer.files.delete", { name: "old.txt" }), { code: "approval_denied" });
  assert.deepEqual(calls, ["/api/device/preview-delete"]);
  await assert.rejects(runtime.invoke("computer.files.delete", { name: "old.txt", recursive: true }), { code: "invalid_arguments" });
});

test("read tools require read permission and return only their declared data", async () => {
  const harness = createHarness({ "primsius.local": { read: true, write: false } });
  const tasks = await harness.runtime.invoke("tasks.list");
  assert.equal(tasks.data[0].title, "خطة أسبوعية");
  assert.equal(tasks.data[0].details, "خاصة");
  const projects = await harness.runtime.invoke("projects.list");
  assert.deepEqual(projects.data, [{ id: "project-1", name: "مشروع تجريبي", updatedAt: 123 }]);
  assert.equal("html" in projects.data[0], false);
  assert.deepEqual((await harness.runtime.invoke("memory.read")).data, { memory: "تفضيل خاص" });
  const denied = createHarness();
  await assert.rejects(denied.runtime.invoke("tasks.list"), { code: "permission_denied" });
});

test("project-scoped conversations cannot invoke general local tools even when read permission is granted", async () => {
  const harness = createHarness({ "primsius.local": { read: true, write: true } });
  await assert.rejects(harness.runtime.invoke("tasks.list", {}, { scope: "project" }), { code: "scope_denied" });
  assert.equal(harness.approvals, 0);
});

test("write tools require write permission plus a fresh per-call approval", async () => {
  const denied = createHarness({ "primsius.local": { read: true, write: false } });
  await assert.rejects(denied.runtime.invoke("tasks.create", { title: "مهمة جديدة" }), { code: "permission_denied" });
  assert.equal(denied.approvals, 0);

  let approvalCount = 0;
  const state = { tasks: [], projects: [], memory: "" };
  const runtime = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.local": { read: false, write: true } }),
    requestApproval: async ({ tool, args }) => { approvalCount += 1; assert.equal(tool.id, "tasks.create"); assert.equal(args.title, "اختبار" ); return true; },
    persist: () => true,
    render() {},
  });
  const result = await runtime.invoke("tasks.create", { title: "اختبار", extra: "ignored" });
  assert.equal(result.data.title, "اختبار");
  assert.equal(state.tasks.length, 1);
  assert.equal(approvalCount, 1);
});

test("write approval denial and missing approval callback block mutation", async () => {
  const state = { tasks: [], projects: [], memory: "" };
  const noCallback = ToolLayer.createRuntime({ getState: () => state, getPermissions: () => ({ "primsius.local": { write: true } }) });
  await assert.rejects(noCallback.invoke("tasks.create", { title: "لا تحفظ" }), { code: "approval_required" });
  const rejected = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.local": { write: true } }),
    requestApproval: async () => false,
  });
  await assert.rejects(rejected.invoke("tasks.create", { title: "لا تحفظ" }), { code: "approval_denied" });
  assert.equal(state.tasks.length, 0);
});

test("write tools validate input and revert state if persistence fails", async () => {
  const state = { tasks: [{ id: "task-1", title: "موجودة", done: false }], projects: [], memory: "" };
  const runtime = ToolLayer.createRuntime({
    getState: () => state,
    getPermissions: () => ({ "primsius.local": { write: true } }),
    requestApproval: async () => true,
    persist: () => false,
  });
  await assert.rejects(runtime.invoke("tasks.create", { title: " " }), { code: "invalid_arguments" });
  await assert.rejects(runtime.invoke("tasks.set_done", { id: "missing", done: true }), { code: "not_found" });
  await assert.rejects(runtime.invoke("tasks.set_done", { id: "task-1", done: true }), { code: "persistence_failed" });
  assert.equal(state.tasks[0].done, false);
  assert.equal(state.tasks.length, 1);
  await assert.rejects(runtime.invoke("arbitrary.function"), { code: "unknown_tool" });
  await assert.rejects(runtime.invoke("tasks.list", []), { code: "invalid_arguments" });
});
