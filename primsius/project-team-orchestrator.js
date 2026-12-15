"use strict";

const { randomUUID } = require("node:crypto");
const ProjectTeamReview = require("./public/project-team-review.js");

const MAX_GOAL_CHARS = 2000;
const TERMINAL = new Set(["completed", "failed", "cancelled"]);
const ROLE_DEFINITIONS = Object.freeze([
  Object.freeze({ id: "frontend", label: "الواجهة الأمامية" }),
  Object.freeze({ id: "backend", label: "الخلفية والبيانات" }),
  Object.freeze({ id: "tests", label: "الاختبارات" }),
]);
const ROLE_BY_ID = new Map(ROLE_DEFINITIONS.map((role) => [role.id, role]));
const ROLE_FILE_PATHS = Object.freeze({
  frontend: Object.freeze(["index.html", "styles.css"]),
  backend: Object.freeze(["database.json"]),
  tests: Object.freeze(["app.js"]),
});
const FIELD_BY_PATH = Object.freeze(Object.fromEntries(Object.entries(ProjectTeamReview.FILES).map(([path, definition]) => [path, definition.field])));

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function requireProjectId(value) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 120 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw Object.assign(new Error("معرّف المشروع غير صالح."), { status: 400 });
  }
  return value.trim();
}

function validateTeamRequest(input) {
  if (!isPlainObject(input) || Object.keys(input).some((key) => !["projectId", "goal", "roles", "projectFiles", "selectedFiles", "providerId", "model"].includes(key))) {
    throw Object.assign(new Error("طلب فريق المشروع غير صالح."), { status: 400 });
  }
  const projectId = requireProjectId(input.projectId);
  const goal = typeof input.goal === "string" ? input.goal.trim() : "";
  if (goal.length < 3 || goal.length > MAX_GOAL_CHARS) {
    throw Object.assign(new Error(`اكتب هدفًا للفريق لا يتجاوز ${MAX_GOAL_CHARS} حرف.`), { status: 400 });
  }
  const roles = input.roles == null ? ROLE_DEFINITIONS.map((role) => role.id) : input.roles;
  if (!Array.isArray(roles) || roles.length < 1 || roles.length > ROLE_DEFINITIONS.length
    || roles.some((role) => typeof role !== "string" || !ROLE_BY_ID.has(role))
    || new Set(roles).size !== roles.length) {
    throw Object.assign(new Error("اختيارات أدوار الفريق غير صالحة."), { status: 400 });
  }
  const selectedFiles = input.selectedFiles == null
    ? (input.projectFiles == null ? [] : ProjectTeamReview.FILE_PATHS.filter((path) => Object.hasOwn(input.projectFiles, FIELD_BY_PATH[path])))
    : input.selectedFiles;
  if (!Array.isArray(selectedFiles) || selectedFiles.length > ProjectTeamReview.FILE_PATHS.length
    || selectedFiles.some((file) => typeof file !== "string" || !ProjectTeamReview.FILE_PATHS.includes(file))
    || new Set(selectedFiles).size !== selectedFiles.length) {
    throw Object.assign(new Error("قائمة ملفات المشروع المحددة غير صالحة."), { status: 400 });
  }
  let projectFiles = null;
  if (input.projectFiles != null) {
    if (!isPlainObject(input.projectFiles) || !selectedFiles.length) {
      throw Object.assign(new Error("محتوى الملفات يجب أن يقتصر على ملفات المشروع المحددة."), { status: 400 });
    }
    const selectedFields = selectedFiles.map((file) => FIELD_BY_PATH[file]);
    if (Object.keys(input.projectFiles).some((field) => !selectedFields.includes(field))
      || selectedFields.some((field) => !Object.hasOwn(input.projectFiles, field))) {
      throw Object.assign(new Error("محتوى الملفات لا يطابق قائمة الملفات المحددة."), { status: 400 });
    }
    projectFiles = {};
    for (const file of selectedFiles) {
      const field = FIELD_BY_PATH[file];
      const content = input.projectFiles[field];
      const maximum = ProjectTeamReview.FILES[file].maxChars;
      if (typeof content !== "string" || content.length > maximum) {
        throw Object.assign(new Error(`محتوى الملف المحدد «${file}» غير صالح أو يتجاوز الحد المسموح.`), { status: 400 });
      }
      projectFiles[field] = content;
    }
  } else if (selectedFiles.length) {
    throw Object.assign(new Error("يلزم إرسال محتوى كل ملف محدد للمراجعة."), { status: 400 });
  }
  const providerId = input.providerId == null ? null : input.providerId;
  const model = input.model == null ? null : input.model;
  if ((providerId == null) !== (model == null)
    || (providerId != null && (typeof providerId !== "string" || !/^[a-z0-9_-]{1,40}$/.test(providerId)))
    || (model != null && (typeof model !== "string" || !model.trim() || model.length > 120))) {
    throw Object.assign(new Error("اختيار مزود المشروع أو الموديل غير صالح."), { status: 400 });
  }
  if (providerId && (!projectFiles || !selectedFiles.length)) {
    throw Object.assign(new Error("مقترحات المزود تتطلب ملفًا واحدًا محددًا على الأقل."), { status: 400 });
  }
  return { projectId, goal, roles: [...roles], projectFiles, selectedFiles: [...selectedFiles], providerId, model };
}

function sanitizeWorkerOutput(value, projectFiles = null, allowedPaths = ProjectTeamReview.FILE_PATHS) {
  if (!isPlainObject(value) || Object.keys(value).some((key) => !["summary", "proposals", "changes"].includes(key))) {
    throw new Error("أعاد العامل نتيجة غير قابلة للمراجعة؛ لم تُقبل أي تغييرات.");
  }
  const summary = typeof value.summary === "string" ? value.summary.trim().slice(0, 1200) : "";
  const proposals = value.proposals == null ? [] : value.proposals;
  if (!summary || !Array.isArray(proposals) || proposals.length > 8
    || proposals.some((proposal) => typeof proposal !== "string" || !proposal.trim() || proposal.length > 300)) {
    throw new Error("صيغة نتيجة العامل غير صالحة؛ لم تُقبل أي تغييرات.");
  }
  const changes = value.changes == null ? [] : value.changes;
  if (!Array.isArray(changes) || changes.length > 8 || (changes.length && !projectFiles)) {
    throw new Error("صيغة تغييرات العامل غير صالحة؛ لم تُقبل أي تغييرات.");
  }
  const workingFiles = projectFiles ? { ...projectFiles } : null;
  const cleanChanges = changes.map((change) => {
    const clean = ProjectTeamReview.validateChange(change, workingFiles, allowedPaths);
    if (workingFiles) workingFiles[ProjectTeamReview.FILES[clean.path].field] = clean.after;
    return clean;
  });
  return { summary, proposals: proposals.map((proposal) => proposal.trim()), changes: cleanChanges };
}

function createMockWorkerAdapter({ delayMs = 80 } = {}) {
  const proposalByRole = {
    frontend: ["حوّل الهدف إلى حالات واجهة واضحة ومتجاوبة.", "راجع الوصولية ورسائل الحالات والأخطاء قبل أي تعديل."],
    backend: ["حدّد حدود البيانات والصلاحيات المطلوبة دون كتابة أو تنفيذ backend.", "تحقق من عزل بيانات هذا المشروع عن أي مشروع آخر."],
    tests: ["غطّ المسار الأساسي والحالات الفارغة وحالات الفشل.", "أضف اختبارات لعزل المشروع والإيقاف والاستئناف والإلغاء."],
  };
  return async function mockWorker({ role, roleLabel, goal, signal, projectFiles }) {
    if (delayMs > 0) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, delayMs);
        const abort = () => {
          clearTimeout(timer);
          reject(Object.assign(new Error("تم إلغاء العامل."), { name: "AbortError" }));
        };
        if (signal?.aborted) abort();
        else signal?.addEventListener("abort", abort, { once: true });
      });
    }
    if (signal?.aborted) throw Object.assign(new Error("تم إلغاء العامل."), { name: "AbortError" });
    return {
      summary: `محاكاة محلية لدور «${roleLabel}» على الهدف: «${goal.slice(0, 180)}». هذه نتيجة اختبار وليست تعديلًا برمجيًا.`,
      proposals: proposalByRole[role],
      changes: projectFiles ? [ProjectTeamReview.makeMockChange(role, projectFiles)].filter(Boolean) : [],
    };
  };
}

function createProjectTeamOrchestrator({ backgroundTasks, workerAdapter = createMockWorkerAdapter(), teamAdapter = null, createId = randomUUID, now = Date.now, maxTasks = 12 } = {}) {
  if (!backgroundTasks || typeof backgroundTasks.submit !== "function"
    || !["get", "list", "pause", "resume", "cancel"].every((method) => typeof backgroundTasks[method] === "function")) {
    throw new TypeError("Project team orchestrator requires a background task manager.");
  }
  if (typeof workerAdapter !== "function") throw new TypeError("Project team orchestrator requires a worker adapter.");
  if (teamAdapter != null && typeof teamAdapter !== "function") throw new TypeError("Project team orchestrator requires a team adapter.");

  const records = new Map();

  function publicTask(record) {
    return {
      id: record.id,
      projectId: record.projectId,
      workflow: "project-team",
      mode: record.mode,
      ...(record.providerId ? { providerId: record.providerId, model: record.model } : {}),
      selectedFiles: [...record.selectedFiles],
      title: record.title,
      status: record.status,
      progress: record.progress,
      message: record.message,
      workers: record.workers.map((worker) => ({
        role: worker.role,
        label: worker.label,
        status: worker.status,
        ...(worker.summary ? { summary: worker.summary } : {}),
        ...(worker.proposals ? { proposals: [...worker.proposals] } : {}),
        ...(worker.changes ? { changes: worker.changes.map((change) => ({ role: worker.role, label: worker.label, ...change })) } : {}),
        ...(worker.error ? { error: worker.error } : {}),
      })),
      changes: record.workers.flatMap((worker) => (worker.changes || []).map((change) => ({ role: worker.role, label: worker.label, ...change }))),
      reviewOnly: true,
      approvalRequired: true,
      applied: record.applied === true,
      ...(record.appliedAt ? { appliedAt: record.appliedAt } : {}),
      ...(record.rollbackCheckpointId ? { rollbackCheckpointId: record.rollbackCheckpointId } : {}),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      ...(record.startedAt ? { startedAt: record.startedAt } : {}),
      ...(record.finishedAt ? { finishedAt: record.finishedAt } : {}),
      ...(record.error ? { error: record.error } : {}),
    };
  }

  function touch(record, fields = {}) {
    Object.assign(record, fields, { updatedAt: now() });
  }

  function trimRecords() {
    while (records.size >= maxTasks) {
      const oldest = [...records.values()].find((record) => TERMINAL.has(record.status));
      if (!oldest) throw Object.assign(new Error("وصلت إلى الحد الأقصى لمهام فرق المشاريع النشطة."), { code: "team_task_limit" });
      records.delete(oldest.id);
    }
  }

  async function checkpoint(record, context, message) {
    if (context.signal.aborted || record.status === "cancelled") {
      throw Object.assign(new Error("تم إلغاء مهمة الفريق."), { name: "AbortError" });
    }
    if (record.status === "pausing") touch(record, { status: "paused", message: String(message || "الفريق متوقف عند نقطة آمنة.").slice(0, 240) });
    await context.checkpoint(message);
    if (context.signal.aborted || record.status === "cancelled") {
      throw Object.assign(new Error("تم إلغاء مهمة الفريق."), { name: "AbortError" });
    }
    if (record.status === "paused" || record.status === "pausing") {
      touch(record, { status: "running", message: "استؤنف عمل الفريق عند نقطة آمنة." });
    }
  }

  function submit(input) {
    const request = validateTeamRequest(input);
    trimRecords();
    const createdAt = now();
    const record = {
      id: "",
      projectId: request.projectId,
      projectFiles: request.projectFiles ? { ...request.projectFiles } : null,
      selectedFiles: [...request.selectedFiles],
      providerId: request.providerId,
      model: request.model,
      mode: request.providerId ? "provider" : "mock",
      goal: request.goal,
      title: `فريق المشروع: ${request.goal.slice(0, 72)}`,
      status: "queued",
      progress: 0,
      message: "في قائمة الانتظار.",
      workers: request.roles.map((role) => ({ role, label: ROLE_BY_ID.get(role).label, status: "queued" })),
      createdAt,
      updatedAt: createdAt,
    };

    const task = backgroundTasks.submit({
      type: "project-team",
      title: record.title,
      run: async (context) => {
        if (record.status === "cancelled" || context.signal.aborted) throw Object.assign(new Error("تم إلغاء مهمة الفريق."), { name: "AbortError" });
        touch(record, { status: "running", progress: Math.max(1, record.progress), startedAt: now(), message: "بدأ تنسيق الأدوار المتخصصة." });
        context.report(1, record.message);
        try {
          if (record.mode === "provider") {
            if (!teamAdapter) throw Object.assign(new Error("تدفق مقترحات المزود غير مهيأ؛ لم يُرسل أي طلب."), { status: 503 });
            await checkpoint(record, context, "توقف الفريق قبل إرسال المقترحات للمزود.");
            const activeWorker = record.workers[0];
            if (activeWorker) activeWorker.status = "running";
            touch(record, { status: "running", progress: Math.max(record.progress, 8), message: "يرسل الفريق سياق الملفات المحددة إلى المزود لطلب JSON منظم واحد." });
            context.report(record.progress, record.message);
            const rawResult = await teamAdapter({
              providerId: record.providerId,
              model: record.model,
              roles: record.workers.map((worker) => ({ role: worker.role, roleLabel: worker.label })),
              projectId: record.projectId,
              goal: record.goal,
              selectedFiles: [...record.selectedFiles],
              projectFiles: record.projectFiles ? { ...record.projectFiles } : null,
              signal: context.signal,
            });
            if (context.signal.aborted || record.status === "cancelled") throw Object.assign(new Error("تم إلغاء مهمة الفريق."), { name: "AbortError" });
            if (!isPlainObject(rawResult) || Object.keys(rawResult).some((key) => key !== "workers")
              || !Array.isArray(rawResult.workers) || rawResult.workers.length !== record.workers.length) {
              throw new Error("أعاد المزود قائمة أدوار غير مكتملة أو غير صالحة؛ لم تُقبل أي تغييرات.");
            }
            const workingFiles = record.projectFiles ? { ...record.projectFiles } : null;
            for (let index = 0; index < record.workers.length; index += 1) {
              const worker = record.workers[index];
              const rawWorker = rawResult.workers[index];
              if (!isPlainObject(rawWorker) || rawWorker.role !== worker.role) {
                throw new Error("ترتيب أدوار استجابة المزود غير صالح؛ لم تُقبل أي تغييرات.");
              }
              const rolePaths = ROLE_FILE_PATHS[worker.role].filter((file) => record.selectedFiles.includes(file));
              const output = sanitizeWorkerOutput({
                summary: rawWorker.summary,
                proposals: rawWorker.proposals,
                changes: rawWorker.changes,
              }, workingFiles, rolePaths);
              worker.summary = output.summary;
              worker.proposals = output.proposals;
              worker.changes = output.changes;
              if (workingFiles) {
                for (const change of output.changes) workingFiles[FIELD_BY_PATH[change.path]] = change.after;
              }
              worker.status = "completed";
              record.progress = Math.max(record.progress, Math.floor(((index + 1) / record.workers.length) * 94));
              touch(record, { message: `اكتمل دور ${worker.label}؛ تُراجع النتيجة قبل أي تطبيق.` });
              context.report(record.progress, record.message);
            }
            if (workingFiles) record.projectFiles = workingFiles;
            await checkpoint(record, context, "توقف الفريق بعد استلام المخرجات المنظمة.");
            touch(record, { status: "completed", progress: 100, message: "اكتمل الفريق؛ المقترحات المنظمة للمراجعة فقط.", finishedAt: now() });
            context.report(99, record.message);
            return { reviewOnly: true, approvalRequired: true, applied: false };
          }
          for (let index = 0; index < record.workers.length; index += 1) {
            await checkpoint(record, context, `توقف الفريق قبل بدء دور ${record.workers[index].label}.`);
            const worker = record.workers[index];
            touch(record, { status: "running", message: `يعمل مساعد ${worker.label}.` });
            worker.status = "running";
            const startProgress = Math.floor((index / record.workers.length) * 90) + 4;
            record.progress = Math.max(record.progress, startProgress);
            context.report(record.progress, record.message);
            const rawOutput = await workerAdapter({ role: worker.role, roleLabel: worker.label, projectId: record.projectId, goal: record.goal, projectFiles: record.projectFiles ? { ...record.projectFiles } : null, signal: context.signal });
            if (context.signal.aborted || record.status === "cancelled") throw Object.assign(new Error("تم إلغاء مهمة الفريق."), { name: "AbortError" });
            const output = sanitizeWorkerOutput(rawOutput, record.projectFiles);
            worker.summary = output.summary;
            worker.proposals = output.proposals;
            worker.changes = output.changes;
            if (record.projectFiles) {
              for (const change of output.changes) record.projectFiles[ProjectTeamReview.FILES[change.path].field] = change.after;
            }
            worker.status = "completed";
            record.progress = Math.max(record.progress, Math.floor(((index + 1) / record.workers.length) * 94));
            touch(record, { message: `اكتمل دور ${worker.label}؛ تُراجع النتيجة قبل أي تطبيق.` });
            context.report(record.progress, record.message);
            await checkpoint(record, context, `توقف الفريق بعد اكتمال دور ${worker.label}.`);
          }
          touch(record, { status: "completed", progress: 100, message: "اكتمل الفريق؛ المخرجات مقترحات للمراجعة فقط.", finishedAt: now() });
          context.report(99, record.message);
          return { reviewOnly: true, approvalRequired: true, applied: false };
        } catch (error) {
          const cancelled = context.signal.aborted || error?.name === "AbortError" || record.status === "cancelled";
          const runningWorker = record.workers.find((worker) => worker.status === "running");
          if (runningWorker) {
            runningWorker.status = cancelled ? "cancelled" : "failed";
            if (!cancelled) runningWorker.error = String(error?.message || "تعذر إكمال هذا الدور.").slice(0, 240);
          }
          for (const worker of record.workers) if (["queued", "paused"].includes(worker.status)) worker.status = cancelled ? "cancelled" : "skipped";
          if (cancelled) touch(record, { status: "cancelled", message: "أُلغيت مهمة الفريق عند نقطة آمنة.", finishedAt: now() });
          else touch(record, { status: "failed", message: "تعذر إكمال مهمة الفريق.", error: String(error?.message || "حدث خطأ غير متوقع.").slice(0, 300), finishedAt: now() });
          throw error;
        }
      },
    });
    record.id = task.id || createId();
    if (records.has(record.id)) {
      backgroundTasks.cancel(record.id);
      throw Object.assign(new Error("تعذر إنشاء معرّف فريد لمهمة الفريق."), { code: "duplicate_team_task" });
    }
    records.set(record.id, record);
    return publicTask(record);
  }

  function get(id, projectId) {
    const record = records.get(id);
    if (!record || record.projectId !== requireProjectId(projectId)) return null;
    return publicTask(record);
  }

  function list(projectId) {
    const scope = requireProjectId(projectId);
    return [...records.values()]
      .filter((record) => record.projectId === scope)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(publicTask);
  }

  function control(id, projectId, action) {
    const record = records.get(id);
    if (!record || record.projectId !== requireProjectId(projectId)) return null;
    if (!["pause", "resume", "cancel"].includes(action)) throw Object.assign(new Error("التحكم المطلوب غير مدعوم."), { status: 400 });
    const task = backgroundTasks[action](id);
    if (!task) return null;
    if (action === "pause" && !TERMINAL.has(record.status)) {
      if (task.status === "paused") {
        for (const worker of record.workers) if (worker.status === "queued") worker.status = "paused";
        touch(record, { status: "paused", message: "الفريق متوقف قبل بدء الدور التالي." });
      } else if (task.status === "pausing" || task.status === "running") {
        touch(record, { status: "pausing", message: "سيتوقف الفريق عند أقرب نقطة آمنة." });
      }
    } else if (action === "resume" && record.status === "paused") {
      for (const worker of record.workers) if (worker.status === "paused") worker.status = "queued";
      touch(record, { status: task.status === "queued" ? "queued" : "running", message: task.status === "queued" ? "عادت المهمة إلى قائمة التنفيذ." : "استؤنف عمل الفريق." });
    } else if (action === "cancel" && !TERMINAL.has(record.status)) {
      for (const worker of record.workers) if (["queued", "paused", "running"].includes(worker.status)) worker.status = "cancelled";
      touch(record, { status: "cancelled", message: "أُلغيت مهمة الفريق.", finishedAt: now() });
    }
    return publicTask(record);
  }

  function markApplied(id, projectId, checkpointId) {
    const record = records.get(id);
    if (!record || record.projectId !== requireProjectId(projectId)) return null;
    if (typeof checkpointId !== "string" || !checkpointId || checkpointId.length > 120) {
      throw Object.assign(new Error("معرّف نقطة الاسترجاع غير صالح."), { status: 400 });
    }
    if (record.status !== "completed" || !record.workers.some((worker) => worker.changes?.length)) {
      throw Object.assign(new Error("لا توجد مقترحات مكتملة قابلة للتطبيق لهذه المهمة."), { status: 409 });
    }
    if (record.applied) {
      if (record.rollbackCheckpointId !== checkpointId) throw Object.assign(new Error("سبق تسجيل تطبيق مختلف لهذه المهمة."), { status: 409 });
      return publicTask(record);
    }
    touch(record, { applied: true, appliedAt: now(), rollbackCheckpointId: checkpointId });
    return publicTask(record);
  }

  return Object.freeze({ submit, get, list, markApplied, pause: (id, projectId) => control(id, projectId, "pause"), resume: (id, projectId) => control(id, projectId, "resume"), cancel: (id, projectId) => control(id, projectId, "cancel") });
}

module.exports = {
  MAX_GOAL_CHARS,
  ROLE_FILE_PATHS,
  ROLE_DEFINITIONS,
  createMockWorkerAdapter,
  createProjectTeamOrchestrator,
  requireProjectId,
  sanitizeWorkerOutput,
  validateTeamRequest,
};
