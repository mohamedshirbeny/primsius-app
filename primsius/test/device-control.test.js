"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createDeviceController, validateFileName } = require("../device-control.js");

async function makeWorkspace(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-device-test-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  return { temp, root: path.join(temp, "Primsius-Workspace") };
}

async function approval(controller, name, content) {
  const preview = await controller.previewWrite(name, content);
  return { ...controller.createWriteApproval(name, content, preview.operation), operation: preview.operation };
}

test("computer controller reports capabilities and keeps permissions disabled by default", async (t) => {
  const { root } = await makeWorkspace(t);
  const controller = createDeviceController({ workspaceDir: root, screenCapture: { isAvailable: () => false, async capture() { throw new Error("unavailable"); } }, desktopInput: { isAvailable: () => false, async execute() { throw new Error("unavailable"); } } });
  const status = await controller.getStatus();
  assert.equal(status.computer.connected, true);
  assert.deepEqual(status.computer.permissions, { read: false, write: false, screenCapture: false, desktopInput: false });
  assert.equal(status.computer.workspace.exists, false);
  assert.equal(status.computer.capabilities.screenCapture, false);
  assert.equal(status.computer.capabilities.keyboardAndMouse, false);
  assert.equal(status.mobile.connected, false);
  await assert.rejects(controller.listFiles(), { code: "permission_denied", status: 403 });
  assert.throws(() => controller.createWriteApproval("notes.txt", "hello"), { code: "permission_denied", status: 403 });
});

test("screen capture requires its own grant and a fresh single-use approval", async (t) => {
  const { root } = await makeWorkspace(t);
  let tokenId = 0;
  let captures = 0;
  const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const controller = createDeviceController({
    workspaceDir: root,
    makeToken: () => `approval-${++tokenId}`,
    screenCapture: { isAvailable: () => true, async capture() { captures += 1; return { mimeType: "image/png", data: image }; } },
  });
  controller.setPermissions({ read: true, write: false });
  assert.equal((await controller.getStatus()).computer.capabilities.screenCapture, true);
  assert.throws(() => controller.createScreenCaptureApproval(), { code: "permission_denied", status: 403 });
  await assert.rejects(controller.captureScreen("missing"), { code: "permission_denied", status: 403 });
  assert.equal(captures, 0);

  controller.setPermissions({ read: false, write: false, screenCapture: true });
  const approval = controller.createScreenCaptureApproval();
  const captured = await controller.captureScreen(approval.approvalToken);
  assert.equal(captured.mimeType, "image/png");
  assert.deepEqual(captured.data, image);
  assert.equal(captured.size, image.length);
  await assert.rejects(controller.captureScreen(approval.approvalToken), { code: "approval_required", status: 403 });
  assert.equal(captures, 1);
});

test("revoking and restoring screen-capture permission invalidates pending approvals", async (t) => {
  const { root } = await makeWorkspace(t);
  let captures = 0;
  const controller = createDeviceController({
    workspaceDir: root,
    screenCapture: { isAvailable: () => true, async capture() { captures += 1; return { mimeType: "image/png", data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]) }; } },
  });
  controller.setPermissions({ read: false, write: false, screenCapture: true });
  const pending = controller.createScreenCaptureApproval();
  controller.setPermissions({ read: false, write: false, screenCapture: false });
  controller.setPermissions({ read: false, write: false, screenCapture: true });
  await assert.rejects(controller.captureScreen(pending.approvalToken), { code: "approval_required", status: 403 });
  assert.equal(captures, 0);
  const fresh = controller.createScreenCaptureApproval();
  await controller.captureScreen(fresh.approvalToken);
  assert.equal(captures, 1);
});

test("desktop input requires a separate grant and an exact single-use approval", async (t) => {
  const { root } = await makeWorkspace(t);
  const executed = [];
  let tokenId = 0;
  const controller = createDeviceController({
    workspaceDir: root,
    makeToken: () => `approval-${++tokenId}`,
    desktopInputFocusDelayMs: 0,
    desktopInput: { isAvailable: () => true, async execute(action) { executed.push(action); } },
  });
  assert.throws(() => controller.createDesktopInputApproval({ type: "click", x: 12, y: 34 }), { code: "permission_denied", status: 403 });
  controller.setPermissions({ read: false, write: false, desktopInput: true });
  const approved = controller.createDesktopInputApproval({ type: "click", x: 12, y: 34 });
  await assert.rejects(controller.executeDesktopInput({ type: "click", x: 12, y: 35 }, approved.approvalToken), { code: "approval_required", status: 403 });
  await assert.rejects(controller.executeDesktopInput({ type: "click", x: 12, y: 34 }, approved.approvalToken), { code: "approval_required", status: 403 });
  assert.deepEqual(executed, []);

  const fresh = controller.createDesktopInputApproval({ type: "key", key: "Enter" });
  assert.deepEqual(await controller.executeDesktopInput({ type: "key", key: "Enter" }, fresh.approvalToken), { type: "key", performed: true });
  await assert.rejects(controller.executeDesktopInput({ type: "key", key: "Enter" }, fresh.approvalToken), { code: "approval_required", status: 403 });
  assert.deepEqual(executed, [{ type: "key", key: "Enter" }]);
});

test("cancelling during the focus handoff prevents desktop input", async (t) => {
  const { root } = await makeWorkspace(t);
  const executed = [];
  const controller = createDeviceController({
    workspaceDir: root,
    desktopInputFocusDelayMs: 100,
    desktopInput: { isAvailable: () => true, async execute(action) { executed.push(action); } },
  });
  controller.setPermissions({ read: false, write: false, desktopInput: true });
  const action = { type: "key", key: "Enter" };
  const approved = controller.createDesktopInputApproval(action);
  const cancellation = new AbortController();
  const pending = controller.executeDesktopInput(action, approved.approvalToken, { signal: cancellation.signal });
  cancellation.abort();
  await assert.rejects(pending, { code: "action_cancelled", status: 499 });
  assert.deepEqual(executed, []);
});

test("revoking and restoring desktop-input permission invalidates pending actions", async (t) => {
  const { root } = await makeWorkspace(t);
  const executed = [];
  const controller = createDeviceController({ workspaceDir: root, desktopInput: { isAvailable: () => true, async execute(action) { executed.push(action); } } });
  controller.setPermissions({ read: false, write: false, desktopInput: true });
  const pending = controller.createDesktopInputApproval({ type: "type", text: "hello" });
  controller.setPermissions({ read: false, write: false, desktopInput: false });
  controller.setPermissions({ read: false, write: false, desktopInput: true });
  await assert.rejects(controller.executeDesktopInput({ type: "type", text: "hello" }, pending.approvalToken), { code: "approval_required", status: 403 });
  assert.deepEqual(executed, []);
});

test("file names are confined to a bounded text-file allowlist", () => {
  assert.equal(validateFileName("ملاحظات.md"), "ملاحظات.md");
  for (const name of ["../secret.txt", "sub/file.txt", ".env", "notes.exe", "CON.txt", "trailing. ", "bad\\name.md"]) {
    assert.throws(() => validateFileName(name), { code: "invalid_name" }, name);
  }
});

test("file listing and reading stay in the workspace and skip symlinks and unsupported files", async (t) => {
  const { temp, root } = await makeWorkspace(t);
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, "readme.md"), "مرحبا", "utf8");
  await fs.writeFile(path.join(root, "binary.exe"), "ignore");
  await fs.writeFile(path.join(temp, "outside.txt"), "خارج النطاق", "utf8");
  await fs.symlink(path.join(temp, "outside.txt"), path.join(root, "linked.txt"));
  const controller = createDeviceController({ workspaceDir: root });
  controller.setPermissions({ read: true, write: false });
  const listed = await controller.listFiles();
  assert.deepEqual(listed.files.map((file) => file.name), ["readme.md"]);
  const contents = await controller.readTextFile("readme.md");
  assert.equal(contents.content, "مرحبا");
  await assert.rejects(controller.readTextFile("linked.txt"), { status: 403 });
  await assert.rejects(controller.readTextFile("../outside.txt"), { code: "invalid_name" });
  await assert.rejects(controller.readTextFile("binary.exe"), { code: "invalid_name" });
});

test("writes require write permission and a fresh one-time approval tied to filename and exact content", async (t) => {
  const { root } = await makeWorkspace(t);
  let time = 1000;
  let tokenId = 0;
  const controller = createDeviceController({ workspaceDir: root, now: () => time, makeToken: () => `approval-${++tokenId}` });
  controller.setPermissions({ read: false, write: true });

  await assert.rejects(controller.writeTextFile({ name: "notes.txt", content: "hello" }), { code: "approval_required", status: 403 });
  const mismatched = await approval(controller, "notes.txt", "hello");
  await assert.rejects(controller.writeTextFile({ name: "notes.txt", content: "changed", ...mismatched }), { code: "approval_required" });

  const token = await approval(controller, "notes.txt", "hello");
  const written = await controller.writeTextFile({ name: "notes.txt", content: "hello", ...token });
  assert.equal(written.name, "notes.txt");
  assert.equal(await fs.readFile(path.join(root, "notes.txt"), "utf8"), "hello");
  await assert.rejects(controller.writeTextFile({ name: "notes.txt", content: "hello", ...token }), { code: "approval_required" });

  const expiring = await approval(controller, "fresh.txt", "new content");
  time += controller.constants.APPROVAL_TTL_MS + 1;
  await assert.rejects(controller.writeTextFile({ name: "fresh.txt", content: "new content", ...expiring }), { code: "approval_required" });
});

test("changing file permissions invalidates pending write approvals", async (t) => {
  const { root } = await makeWorkspace(t);
  const controller = createDeviceController({ workspaceDir: root });
  controller.setPermissions({ read: false, write: true });
  const pending = await approval(controller, "pending.txt", "content");
  controller.setPermissions({ read: false, write: false });
  controller.setPermissions({ read: false, write: true });
  await assert.rejects(controller.writeTextFile({ name: "pending.txt", content: "content", ...pending }), { code: "approval_required", status: 403 });
  await assert.rejects(fs.access(path.join(root, "pending.txt")));
});

test("writes replace files atomically and reject symlink targets", async (t) => {
  const { temp, root } = await makeWorkspace(t);
  const controller = createDeviceController({ workspaceDir: root });
  controller.setPermissions({ read: true, write: true });
  const first = "old";
  await controller.writeTextFile({ name: "safe.txt", content: first, ...await approval(controller, "safe.txt", first) });
  const next = "new";
  await controller.writeTextFile({ name: "safe.txt", content: next, ...await approval(controller, "safe.txt", next) });
  assert.equal(await fs.readFile(path.join(root, "safe.txt"), "utf8"), next);

  const outside = path.join(temp, "outside.txt");
  await fs.writeFile(outside, "unchanged");
  await fs.unlink(path.join(root, "safe.txt"));
  await fs.symlink(outside, path.join(root, "safe.txt"));
  const content = "attempt";
  const symlinkApproval = controller.createWriteApproval("safe.txt", content, "replace");
  await assert.rejects(controller.writeTextFile({ name: "safe.txt", content, ...symlinkApproval, operation: "replace" }), { code: "symlink_denied", status: 403 });
  assert.equal(await fs.readFile(outside, "utf8"), "unchanged");
});

test("write-only access cannot replace an unseen file and changed targets invalidate approval", async (t) => {
  const { root } = await makeWorkspace(t);
  const controller = createDeviceController({ workspaceDir: root });
  controller.setPermissions({ read: false, write: true });
  const initial = "first";
  await controller.writeTextFile({ name: "note.txt", content: initial, ...await approval(controller, "note.txt", initial) });
  await assert.rejects(controller.previewWrite("note.txt", "replacement"), { code: "read_required_for_overwrite", status: 403 });

  const pending = "pending";
  const preview = await controller.previewWrite("other.txt", pending);
  const approvalToken = controller.createWriteApproval("other.txt", pending, preview.operation);
  await fs.writeFile(path.join(root, "other.txt"), "created elsewhere");
  await assert.rejects(controller.writeTextFile({ name: "other.txt", content: pending, ...approvalToken, operation: preview.operation }), { code: "target_changed", status: 409 });
  assert.equal(await fs.readFile(path.join(root, "other.txt"), "utf8"), "created elsewhere");
});

test("file deletion is workspace-only, preview-bound, single-use, and requires write permission", async (t) => {
  const { root } = await makeWorkspace(t);
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, "remove.txt"), "delete only after approval", "utf8");
  let tokenId = 0;
  const controller = createDeviceController({ workspaceDir: root, makeToken: () => `delete-${++tokenId}` });
  await assert.rejects(controller.createDeletePreview("remove.txt"), { code: "permission_denied", status: 403 });
  controller.setPermissions({ read: false, write: true });

  const preview = await controller.createDeletePreview("remove.txt");
  assert.equal(preview.name, "remove.txt");
  assert.equal(preview.size, Buffer.byteLength("delete only after approval"));
  const wrongNameApproval = await controller.createDeleteApproval(preview.previewToken);
  await assert.rejects(controller.deleteTextFile("other.txt", wrongNameApproval.approvalToken), { code: "approval_required", status: 403 });
  assert.equal(await fs.readFile(path.join(root, "remove.txt"), "utf8"), "delete only after approval");

  const freshPreview = await controller.createDeletePreview("remove.txt");
  const approved = await controller.createDeleteApproval(freshPreview.previewToken);
  assert.deepEqual(await controller.deleteTextFile("remove.txt", approved.approvalToken), { name: "remove.txt", deleted: true, size: preview.size });
  await assert.rejects(fs.access(path.join(root, "remove.txt")));
  await assert.rejects(controller.deleteTextFile("remove.txt", approved.approvalToken), { code: "approval_required", status: 403 });
});

test("delete approval is invalidated by target changes, symlinks, and permission revocation", async (t) => {
  const { temp, root } = await makeWorkspace(t);
  await fs.mkdir(root);
  const target = path.join(root, "changed.txt");
  await fs.writeFile(target, "original", "utf8");
  const outside = path.join(temp, "outside.txt");
  await fs.writeFile(outside, "keep this", "utf8");
  let tokenId = 0;
  const controller = createDeviceController({ workspaceDir: root, makeToken: () => `delete-${++tokenId}` });
  controller.setPermissions({ read: false, write: true });

  const changedPreview = await controller.createDeletePreview("changed.txt");
  const changedApproval = await controller.createDeleteApproval(changedPreview.previewToken);
  await fs.rename(target, path.join(root, "moved.txt"));
  await fs.writeFile(target, "replacement", "utf8");
  await assert.rejects(controller.deleteTextFile("changed.txt", changedApproval.approvalToken), { code: "target_changed", status: 409 });
  assert.equal(await fs.readFile(target, "utf8"), "replacement");

  await fs.unlink(target);
  await fs.symlink(outside, target);
  await assert.rejects(controller.createDeletePreview("changed.txt"), { code: "symlink_denied", status: 403 });
  await fs.unlink(target);
  await fs.writeFile(target, "safe", "utf8");

  const pendingPreview = await controller.createDeletePreview("changed.txt");
  const pendingApproval = await controller.createDeleteApproval(pendingPreview.previewToken);
  controller.setPermissions({ read: false, write: false });
  controller.setPermissions({ read: false, write: true });
  await assert.rejects(controller.deleteTextFile("changed.txt", pendingApproval.approvalToken), { code: "approval_required", status: 403 });
  assert.equal(await fs.readFile(target, "utf8"), "safe");
  assert.equal(await fs.readFile(outside, "utf8"), "keep this");
});

test("oversized file content is rejected before an approval is issued", async (t) => {
  const { root } = await makeWorkspace(t);
  const controller = createDeviceController({ workspaceDir: root });
  controller.setPermissions({ read: true, write: true });
  const content = "x".repeat(controller.constants.MAX_TEXT_BYTES + 1);
  assert.throws(() => controller.createWriteApproval("big.txt", content), { code: "file_too_large", status: 413 });
});
