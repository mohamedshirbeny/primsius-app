"use strict";

// The tool forge: a missing capability described in plain language becomes a
// module with a manifest, a test fixture, and a hash — but only after the
// fixture passes inside the sandbox, and it stays disabled until the user
// approves it on a review card.
//
// Rules this file enforces:
//   - generated code runs only in the sandbox (child process, hard timeout,
//     memory cap, no network, no filesystem outside its temp dir, no keys);
//   - a tool registers only after its fixture passes with no sandbox violation;
//   - registered != callable: invoke refuses anything not explicitly approved;
//   - every tool keeps its source, its test, its creation prompt and a hash, so
//     it can be audited and removed in one call;
//   - a spec that fails twice is discarded and logged, not retried forever;
//   - generated tools are read-only and network-free. Nothing generated can
//     reach an external site, so nothing generated needs the device approval
//     path that governs external actions.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const Sandbox = require("./tool-forge-sandbox.js");

const MAX_DESCRIPTION_CHARS = 600;
const MIN_DESCRIPTION_CHARS = 8;
const MAX_SOURCE_CHARS = 24000;
const MAX_TEST_CHARS = 12000;
const TOOL_ID_PATTERN = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
const BLOCKED_SOURCE_PATTERNS = [
  { pattern: /require\(\s*["'](?:node:)?(?:net|tls|http2?|https|dgram|dns|child_process|cluster|worker_threads|inspector|undici)["']\s*\)/, reason: "network_or_process_module" },
  { pattern: /\bimport\s*\(/, reason: "dynamic_import" },
  { pattern: /process\.env/, reason: "environment_access" },
  { pattern: /process\.binding|process\.dlopen/, reason: "process_internals" },
];

function nowIso(now) {
  return new Date(now()).toISOString();
}

function normalizeDescription(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function specHash(description) {
  return crypto.createHash("sha256").update(normalizeDescription(description).toLowerCase(), "utf8").digest("hex");
}

function contentHash({ source, test, prompt }) {
  return crypto.createHash("sha256").update(`${source}\u0000${test}\u0000${prompt}`, "utf8").digest("hex");
}

function createToolForge(options = {}) {
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const rootDir = path.resolve(options.rootDir || path.join(require("node:os").homedir(), ".primsius", "forge"));
  const toolsDir = path.join(rootDir, "tools");
  const logPath = path.join(rootDir, "forge-log.jsonl");
  const attemptsPath = path.join(rootDir, "attempts.json");
  const maxAttempts = Number.isSafeInteger(options.maxAttempts) ? options.maxAttempts : 2;
  const timeoutMs = Number.isSafeInteger(options.timeoutMs) ? options.timeoutMs : Sandbox.DEFAULT_TIMEOUT_MS;
  const memoryMb = Number.isSafeInteger(options.memoryMb) ? options.memoryMb : Sandbox.DEFAULT_MEMORY_MB;
  const sandbox = options.sandbox || Sandbox.runSandbox;
  const generator = typeof options.generator === "function" ? options.generator : null;

  function ensureDirectories() {
    fs.mkdirSync(toolsDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(rootDir, 0o700); } catch {}
  }

  function log(event) {
    ensureDirectories();
    const line = JSON.stringify({ at: nowIso(now), ...event });
    fs.appendFileSync(logPath, `${line}\n`, { mode: 0o600 });
    return line;
  }

  function readAttempts() {
    try { return JSON.parse(fs.readFileSync(attemptsPath, "utf8")) || {}; }
    catch { return {}; }
  }

  function writeAttempts(state) {
    ensureDirectories();
    const temporary = `${attemptsPath}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, attemptsPath);
  }

  function toolDirectory(id) {
    return path.join(toolsDir, id);
  }

  function readManifest(id) {
    try {
      return JSON.parse(fs.readFileSync(path.join(toolDirectory(id), "manifest.json"), "utf8"));
    } catch {
      return null;
    }
  }

  function writeManifest(manifest) {
    const directory = toolDirectory(manifest.id);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = path.join(directory, `manifest.json.${process.pid}.tmp`);
    fs.writeFileSync(temporary, JSON.stringify(manifest, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, path.join(directory, "manifest.json"));
  }

  function list() {
    ensureDirectories();
    const entries = [];
    for (const name of fs.readdirSync(toolsDir)) {
      if (!TOOL_ID_PATTERN.test(name)) continue;
      const manifest = readManifest(name);
      if (!manifest) continue;
      entries.push(manifest);
    }
    return entries.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  function get(id) {
    if (typeof id !== "string" || !TOOL_ID_PATTERN.test(id)) return null;
    return readManifest(id);
  }

  function reviewCard(id) {
    const manifest = get(id);
    if (!manifest) return null;
    const directory = toolDirectory(id);
    const read = (file) => {
      try { return fs.readFileSync(path.join(directory, file), "utf8"); }
      catch { return null; }
    };
    return {
      id: manifest.id,
      description: manifest.description,
      status: manifest.status,
      access: manifest.access,
      network: manifest.network,
      input: manifest.input,
      creationPrompt: manifest.creationPrompt,
      hash: manifest.hash,
      createdAt: manifest.createdAt,
      updatedAt: manifest.updatedAt,
      fixture: manifest.fixture,
      sandbox: manifest.sandbox,
      decisions: manifest.decisions || [],
      source: read("tool.js"),
      test: read("tool.test.js"),
    };
  }

  function validateGeneration(output) {
    const problems = [];
    if (!output || typeof output !== "object") return { problems: ["generator returned nothing"], source: "", test: "" };
    const source = typeof output.source === "string" ? output.source : "";
    const test = typeof output.test === "string" ? output.test : "";
    if (!source.trim()) problems.push("missing source");
    if (!test.trim()) problems.push("missing test");
    if (source.length > MAX_SOURCE_CHARS) problems.push("source too large");
    if (test.length > MAX_TEST_CHARS) problems.push("test too large");
    if (typeof output.id !== "string" || !TOOL_ID_PATTERN.test(output.id)) problems.push("invalid tool id");
    if (output.access != null && output.access !== "read") problems.push("generated tools must be read-only");
    for (const { pattern, reason } of BLOCKED_SOURCE_PATTERNS) {
      if (pattern.test(source) || pattern.test(test)) problems.push(reason);
    }
    return { problems, source, test };
  }

  async function runFixture({ source, test }) {
    return sandbox({
      mode: "test",
      files: { "tool.js": source, "tool.test.js": test },
      entry: "tool.js",
      testEntry: "tool.test.js",
      timeoutMs,
      memoryMb,
    });
  }

  async function propose({ description, requestId } = {}) {
    const prompt = normalizeDescription(description);
    if (prompt.length < MIN_DESCRIPTION_CHARS || prompt.length > MAX_DESCRIPTION_CHARS) {
      throw Object.assign(new Error(`اكتب وصفًا للأداة المطلوبة بين ${MIN_DESCRIPTION_CHARS} و${MAX_DESCRIPTION_CHARS} حرف.`), { status: 400 });
    }
    if (!generator) {
      throw Object.assign(new Error("مولّد الأدوات غير مهيأ: لا يوجد مزود نماذج متاح لتوليد الشيفرة."), { status: 503 });
    }
    const hash = specHash(prompt);
    const attempts = readAttempts();
    const record = attempts[hash] || { count: 0, description: prompt, firstAt: nowIso(now), lastAt: null, discarded: false, reasons: [] };
    if (record.discarded) {
      log({ event: "refused_discarded", spec: hash, requestId });
      return {
        status: "discarded",
        reason: "هذه الفكرة فشلت مرتين، فلا يُعاد توليدها تلقائيًا. عدّل الوصف أو اكتب الأداة بنفسك.",
        attempts: record.count,
        reasons: record.reasons,
      };
    }
    if (record.count >= maxAttempts) {
      record.discarded = true;
      attempts[hash] = record;
      writeAttempts(attempts);
      log({ event: "discarded", spec: hash, attempts: record.count, requestId });
      return { status: "discarded", reason: "فشلت المحاولتان؛ أُهملت الفكرة وسُجل الفشل.", attempts: record.count, reasons: record.reasons };
    }

    log({ event: "proposed", spec: hash, requestId, prompt });
    let output;
    try {
      output = await generator({ description: prompt, contract: FORGE_CONTRACT });
    } catch (error) {
      record.count += 1;
      record.lastAt = nowIso(now);
      record.reasons.push({ at: record.lastAt, reason: `generator: ${error.message}` });
      if (record.count >= maxAttempts) record.discarded = true;
      attempts[hash] = record;
      writeAttempts(attempts);
      log({ event: "generation_failed", spec: hash, requestId, reason: error.message, attempt: record.count, discarded: record.discarded });
      if (record.discarded) log({ event: "discarded", spec: hash, requestId, attempts: record.count, reasons: record.reasons });
      return {
        status: record.discarded ? "discarded" : "rejected",
        reason: `تعذر توليد الأداة: ${error.message}`,
        attempts: record.count,
      };
    }

    const { problems, source, test } = validateGeneration(output);
    if (problems.length) {
      record.count += 1;
      record.lastAt = nowIso(now);
      record.reasons.push({ at: record.lastAt, reason: `validation: ${problems.join(", ")}` });
      if (record.count >= maxAttempts) record.discarded = true;
      attempts[hash] = record;
      writeAttempts(attempts);
      log({ event: "generation_rejected", spec: hash, requestId, problems, attempt: record.count, discarded: record.discarded });
      if (record.discarded) log({ event: "discarded", spec: hash, requestId, attempts: record.count, reasons: record.reasons });
      return {
        status: record.discarded ? "discarded" : "rejected",
        reason: `المولّد أرجع أداة غير صالحة: ${problems.join(", ")}`,
        attempts: record.count,
      };
    }

    const id = output.id;
    if (get(id)) {
      record.count += 1;
      record.lastAt = nowIso(now);
      record.reasons.push({ at: record.lastAt, reason: `duplicate id ${id}` });
      if (record.count >= maxAttempts) record.discarded = true;
      attempts[hash] = record;
      writeAttempts(attempts);
      log({ event: "generation_rejected", spec: hash, requestId, reason: "duplicate_id", id, attempt: record.count });
      return { status: record.discarded ? "discarded" : "rejected", reason: `المعرّف ${id} مستخدم بالفعل؛ لم يُستبدل.`, attempts: record.count };
    }

    const fixture = await runFixture({ source, test });
    const violations = Array.isArray(fixture.violations) ? fixture.violations : [];
    const passed = fixture.ok === true && violations.length === 0 && fixture.timedOut !== true;
    if (!passed) {
      record.count += 1;
      record.lastAt = nowIso(now);
      const reason = violations.length
        ? `sandbox violation: ${violations.map((item) => item.kind).join(", ")}`
        : (fixture.error || (Array.isArray(fixture.cases) ? fixture.cases.filter((item) => !item.pass).map((item) => `${item.name}: ${item.error}`).join("; ") : "unknown failure"));
      record.reasons.push({ at: record.lastAt, reason });
      if (record.count >= maxAttempts) record.discarded = true;
      attempts[hash] = record;
      writeAttempts(attempts);
      if (record.discarded) log({ event: "discarded", spec: hash, requestId, attempts: record.count, reasons: record.reasons });
      log({
        event: "test_failed",
        spec: hash,
        requestId,
        id,
        reason,
        timedOut: fixture.timedOut === true,
        violations,
        attempt: record.count,
        discarded: record.discarded,
      });
      return {
        status: record.discarded ? "discarded" : "rejected",
        reason: fixture.timedOut === true
          ? `لم تنتهِ الأداة خلال ${timeoutMs} مللي ثانية فأُنهيت بالقوة؛ رُفضت.`
          : violations.length
            ? `الشيفرة المولدة حاولت فعل شيء محظور في صندوق الاختبار (${violations.map((item) => item.kind).join(", ")})؛ رُفضت.`
            : `فشل اختبار الأداة: ${reason}`,
        attempts: record.count,
        timedOut: fixture.timedOut === true,
        violations,
      };
    }

    const manifest = {
      version: 1,
      id,
      description: typeof output.description === "string" && output.description.trim()
        ? output.description.trim().slice(0, 300)
        : prompt.slice(0, 300),
      access: "read",
      network: false,
      input: output.input && typeof output.input === "object" ? output.input : { type: "object", properties: {} },
      creationPrompt: prompt,
      hash: contentHash({ source, test, prompt }),
      status: "pending_approval",
      createdAt: nowIso(now),
      updatedAt: nowIso(now),
      decisions: [],
      fixture: {
        cases: Array.isArray(fixture.cases) ? fixture.cases.length : 0,
        names: Array.isArray(fixture.cases) ? fixture.cases.map((item) => item.name).slice(0, 20) : [],
      },
      sandbox: {
        node: process.version,
        timeoutMs,
        memoryMb,
        permissionModel: fixture.permissionModel || null,
        durationMs: fixture.durationMs || null,
      },
      generator: output.generator || null,
      attempts: record.count + 1,
    };
    const directory = toolDirectory(id);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(directory, "tool.js"), source, { mode: 0o600 });
    fs.writeFileSync(path.join(directory, "tool.test.js"), test, { mode: 0o600 });
    writeManifest(manifest);
    record.count += 1;
    record.lastAt = nowIso(now);
    record.registered = id;
    attempts[hash] = record;
    writeAttempts(attempts);
    log({ event: "registered", spec: hash, requestId, id, hash: manifest.hash, status: manifest.status });
    return { status: "registered", tool: reviewCard(id) };
  }

  function decide(id, action, meta = {}) {
    const manifest = get(id);
    if (!manifest) throw Object.assign(new Error("الأداة غير موجودة."), { status: 404 });
    if (manifest.status === "removed") throw Object.assign(new Error("أُزيلت هذه الأداة."), { status: 410 });
    manifest.status = action;
    manifest.updatedAt = nowIso(now);
    manifest.decisions = [...(manifest.decisions || []), { action, at: manifest.updatedAt, by: meta.by || "user", reason: meta.reason || null }];
    writeManifest(manifest);
    log({ event: action, id, by: meta.by || "user", reason: meta.reason || null });
    return manifest;
  }

  function approve(id, meta = {}) {
    const manifest = get(id);
    if (!manifest) throw Object.assign(new Error("الأداة غير موجودة."), { status: 404 });
    if (manifest.status === "approved") return manifest;
    if (manifest.status !== "pending_approval") {
      throw Object.assign(new Error(`لا يمكن اعتماد أداة في الحالة «${manifest.status}».`), { status: 409 });
    }
    return decide(id, "approved", meta);
  }

  function reject(id, meta = {}) {
    const manifest = get(id);
    if (!manifest) throw Object.assign(new Error("الأداة غير موجودة."), { status: 404 });
    if (manifest.status !== "pending_approval") {
      throw Object.assign(new Error(`لا يمكن رفض أداة في الحالة «${manifest.status}».`), { status: 409 });
    }
    return decide(id, "rejected", meta);
  }

  function remove(id, meta = {}) {
    const manifest = get(id);
    if (!manifest) throw Object.assign(new Error("الأداة غير موجودة."), { status: 404 });
    fs.rmSync(toolDirectory(id), { recursive: true, force: true });
    log({ event: "removed", id, by: meta.by || "user", hash: manifest.hash });
    return { id, removed: true };
  }

  async function invoke(id, args = {}) {
    const manifest = get(id);
    if (!manifest) throw Object.assign(new Error("الأداة غير موجودة."), { status: 404 });
    if (manifest.status !== "approved") {
      throw Object.assign(new Error("هذه الأداة لم تُعتمد بعد؛ لا يمكن تشغيلها."), { status: 403, code: "not_approved" });
    }
    const directory = toolDirectory(id);
    let source;
    let test;
    try {
      source = fs.readFileSync(path.join(directory, "tool.js"), "utf8");
      test = fs.readFileSync(path.join(directory, "tool.test.js"), "utf8");
    } catch {
      throw Object.assign(new Error("ملفات الأداة مفقودة؛ أعد توليدها."), { status: 410 });
    }
    const currentHash = contentHash({ source, test, prompt: manifest.creationPrompt });
    if (currentHash !== manifest.hash) {
      log({ event: "hash_mismatch", id, expected: manifest.hash, actual: currentHash });
      throw Object.assign(new Error("تغيّرت شيفرة الأداة بعد تسجيلها؛ رُفض التشغيل حتى تُراجع من جديد."), { status: 409, code: "hash_mismatch" });
    }
    if (args != null && (typeof args !== "object" || Array.isArray(args))) {
      throw Object.assign(new Error("مدخلات الأداة يجب أن تكون كائنًا."), { status: 400 });
    }
    if (JSON.stringify(args).length > 12000) throw Object.assign(new Error("مدخلات الأداة أكبر من الحد المسموح."), { status: 413 });
    const result = await sandbox({
      mode: "invoke",
      files: { "tool.js": source },
      entry: "tool.js",
      args,
      timeoutMs,
      memoryMb,
    });
    if (result.ok !== true || (result.violations && result.violations.length)) {
      log({ event: "invoke_failed", id, reason: result.error || "violation", violations: result.violations || [] });
      throw Object.assign(new Error(result.error || "فشل تشغيل الأداة داخل صندوق الاختبار."), { status: 502, code: "invoke_failed" });
    }
    log({ event: "invoked", id });
    return { id, result: result.result };
  }

  return {
    paths: { rootDir, toolsDir, logPath, attemptsPath },
    contract: FORGE_CONTRACT,
    list,
    get,
    reviewCard,
    propose,
    approve,
    reject,
    remove,
    invoke,
    log,
    specHash,
  };
}

const FORGE_CONTRACT = [
  "أنتج وحدة JavaScript (CommonJS) تمثل أداة واحدة، مع اختبار لها.",
  "الوحدة يجب أن تصدّر: module.exports = { id, description, input, run }.",
  "- id: أحرف صغيرة وأرقام ونقطة/شرطة سفلية فقط، مثل text.word_count.",
  "- description: جملة عربية قصيرة تشرح ما تفعله.",
  "- input: مخطط JSON مبسط { type: \"object\", properties: {...}, required: [...] }.",
  "- run: دالة async (args) => نتيجة قابلة للتحويل إلى JSON، بلا أي شبكة أو ملفات أو بيئة.",
  "ملف الاختبار يجب أن يصدّر: module.exports = { cases: [{ name, args, expect }] }،",
  "حيث expect هو الناتج المتوقع بالكامل، أو استخدم expectError: true إذا كان يجب أن ترمي الأداة خطأ.",
  "قيود إلزامية: لا require لأي من net أو tls أو http أو https أو dgram أو dns أو child_process،",
  "لا fetch، لا process.env، لا قراءة ملفات، ولا import().",
  "أعد JSON فقط بالشكل: {\"id\":\"...\",\"description\":\"...\",\"input\":{...},\"source\":\"نص الشيفرة\",\"test\":\"نص الاختبار\"}.",
].join("\n");

// Default generator: one model call, JSON output, no tools.
function createProviderGenerator({ callProvider, resolveProvider, providerId, apiKey, model, timeoutMs = 90_000 }) {
  if (typeof callProvider !== "function") throw new TypeError("createProviderGenerator needs a callProvider function.");
  return async function generate({ description, contract }) {
    const provider = resolveProvider(providerId);
    if (!provider) throw new Error(`مزود غير معروف: ${providerId}`);
    if (!apiKey) throw new Error(`لا يوجد مفتاح ${provider.label} في إعداد الخادم؛ أضفه إلى .env.local لتوليد أدوات.`);
    const result = await callProvider(providerId, {
      apiKey,
      model: model || provider.defaultModel,
      system: `أنت مولّد أدوات لبرنامج Primsius. اتبع العقد التالي بدقة وأعد JSON صالحًا فقط بلا Markdown.\n${contract}`,
      messages: [{ role: "user", content: `الأداة المطلوبة:\n<request>\n${description}\n</request>` }],
      outputMode: "json",
      temperature: 0.2,
      maxOutputTokens: 4000,
      timeoutMs,
    });
    if (!result || typeof result.text !== "string" || !result.text.trim()) throw new Error("لم يرجع المزود شيفرة صالحة.");
    let parsed;
    try { parsed = JSON.parse(result.text); }
    catch { throw new Error("رد المزود ليس JSON صالحًا."); }
    return { ...parsed, generator: { provider: providerId, model: model || provider.defaultModel } };
  };
}

module.exports = Object.freeze({
  createToolForge,
  createProviderGenerator,
  FORGE_CONTRACT,
  MAX_DESCRIPTION_CHARS,
  specHash,
  contentHash,
});
