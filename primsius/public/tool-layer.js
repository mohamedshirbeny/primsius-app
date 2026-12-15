"use strict";

(function attachToolLayer(root) {
  const TOOL_DEFINITIONS = [
    { id: "tasks.list", integrationId: "primsius.local", name: "عرض المهام", access: "read", description: "قراءة قائمة المهام وعناوينها ومواعيدها وحالاتها." },
    { id: "projects.list", integrationId: "primsius.local", name: "عرض المشاريع", access: "read", description: "قراءة أسماء المشاريع المحلية ومعرّفاتها فقط." },
    { id: "memory.read", integrationId: "primsius.local", name: "قراءة الذاكرة", access: "read", description: "قراءة الذاكرة العامة المحفوظة في هذا المتصفح." },
    { id: "tasks.create", integrationId: "primsius.local", name: "إضافة مهمة", access: "write", description: "إضافة مهمة محلية جديدة بعد تأكيد منفصل." },
    { id: "tasks.set_done", integrationId: "primsius.local", name: "تغيير حالة مهمة", access: "write", description: "إكمال مهمة أو إعادة فتحها بعد تأكيد منفصل." },
    { id: "computer.files.list", integrationId: "primsius.computer", name: "عرض ملفات مساحة Primsius", access: "read", description: "عرض أسماء الملفات المدعومة داخل مساحة الكمبيوتر المخصصة." },
    { id: "computer.files.read", integrationId: "primsius.computer", name: "قراءة ملف من الكمبيوتر", access: "read", approval: "per-call", description: "قراءة ملف نصي داخل مساحة Primsius بعد موافقتك; محتواه يُرسل إلى مزود الذكاء الاصطناعي المختار." },
    { id: "computer.files.write", integrationId: "primsius.computer", name: "كتابة ملف على الكمبيوتر", access: "write", approval: "per-call", description: "إنشاء ملف نصي أو استبداله داخل مساحة Primsius، مع معاينة وموافقة جديدة قبل كل حفظ." },
    { id: "computer.files.delete", integrationId: "primsius.computer", name: "حذف ملف من الكمبيوتر", access: "write", approval: "per-call", description: "حذف ملف نصي واحد من مساحة Primsius بعد معاينة اسمه وحجمه وموافقة جديدة مرتبطة بالملف نفسه." },
    { id: "computer.screen.capture", integrationId: "primsius.computer", name: "التقاط الشاشة", access: "screenCapture", approval: "per-call", description: "التقاط صورة للشاشة وإرسالها إلى مزود الذكاء الاصطناعي المختار بعد موافقة منفصلة." },
    { id: "computer.input.action", integrationId: "primsius.computer", name: "إجراء واحد بلوحة المفاتيح أو الفأرة", access: "desktopInput", approval: "per-call", description: "تنفيذ نقرة واحدة أو كتابة نص أو ضغط مفتاح مسموح بعد عرض الإجراء وطلب موافقة جديدة." },
    { id: "mobile.device.status", integrationId: "primsius.mobile", name: "حالة جهاز Android", access: "read", description: "عرض أجهزة Android المتصلة والمصرّح بها عبر ADB." },
    { id: "mobile.screen.capture", integrationId: "primsius.mobile", name: "التقاط شاشة Android", access: "screenCapture", approval: "per-call", description: "التقاط شاشة Android وإرسالها إلى مزود الذكاء الاصطناعي المختار بعد موافقة منفصلة." },
    { id: "mobile.input.action", integrationId: "primsius.mobile", name: "إجراء واحد على Android", access: "control", approval: "per-call", description: "تنفيذ نقرة أو سحب محدود أو كتابة نص بسيط أو مفتاح مسموح بعد عرض الإجراء وطلب موافقة جديدة." },
  ];
  const INTEGRATIONS = [
    { id: "primsius.local", name: "بيانات Primsius المحلية", description: "المهام والمشاريع والذاكرة المحفوظة في هذا المتصفح.", available: true },
    { id: "primsius.computer", name: "مساحة ملفات الكمبيوتر", description: "ملفات نصية محددة على الجهاز الذي يشغّل خادم Primsius.", available: true },
    { id: "primsius.mobile", name: "جهاز Android عبر ADB", description: "إجراءات محدودة على جهاز Android متصل ومصرّح به من نظام Android.", available: true },
  ];
  const TOOL_BY_ID = new Map(TOOL_DEFINITIONS.map((tool) => [tool.id, tool]));

  class ToolLayerError extends Error {
    constructor(code, message) {
      super(message);
      this.name = "ToolLayerError";
      this.code = code;
    }
  }

  function getCatalog() {
    return {
      integrations: INTEGRATIONS.map((integration) => ({ ...integration })),
      tools: TOOL_DEFINITIONS.map((tool) => ({ ...tool })),
    };
  }

  function defaultPermissions() {
    return { "primsius.local": { read: false, write: false } };
  }

  function normalizePermissions(value) {
    const normalized = defaultPermissions();
    const local = value && typeof value === "object" && !Array.isArray(value) ? value["primsius.local"] : null;
    if (local && typeof local === "object" && !Array.isArray(local)) {
      normalized["primsius.local"] = { read: local.read === true, write: local.write === true };
    }
    return normalized;
  }

  function assertArgs(args) {
    if (args == null) return {};
    if (typeof args !== "object" || Array.isArray(args)) {
      throw new ToolLayerError("invalid_arguments", "يجب أن تكون مدخلات الأداة كائنًا.");
    }
    let serialized;
    try { serialized = JSON.stringify(args); } catch { throw new ToolLayerError("invalid_arguments", "تعذر قراءة مدخلات الأداة."); }
    if (serialized.length > 16000) throw new ToolLayerError("invalid_arguments", "مدخلات الأداة أكبر من الحد المسموح.");
    return args;
  }

  function normalizeDesktopInputAction(args) {
    const keys = ["Enter", "Tab", "Escape", "Backspace", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Space"];
    if (args.type === "click" && Object.keys(args).every((key) => ["type", "x", "y"].includes(key))
      && Number.isInteger(args.x) && Number.isInteger(args.y) && args.x >= 0 && args.y >= 0 && args.x <= 16383 && args.y <= 16383) {
      return { type: "click", x: args.x, y: args.y };
    }
    if (args.type === "type" && Object.keys(args).every((key) => ["type", "text"].includes(key))
      && typeof args.text === "string" && args.text.length > 0 && args.text.length <= 1000 && !/[\u0000-\u001f\u007f-\u009f]/u.test(args.text)) {
      return { type: "type", text: args.text };
    }
    if (args.type === "key" && Object.keys(args).every((key) => ["type", "key"].includes(key)) && keys.includes(args.key)) {
      return { type: "key", key: args.key };
    }
    throw new ToolLayerError("invalid_desktop_action", "يسمح بإجراء واحد: نقرة مفردة ضمن الإحداثيات، أو نص قصير بلا محارف تحكم، أو مفتاح من القائمة الآمنة.");
  }

  function normalizeAndroidAction(args) {
    if (!args || typeof args.serial !== "string" || !args.serial.trim() || !args.action || typeof args.action !== "object" || Array.isArray(args.action)) {
      throw new ToolLayerError("invalid_arguments", "معرّف جهاز Android وإجراء صالح مطلوبان.");
    }
    const action = args.action;
    const keys = ["Back", "Home", "Enter", "Tab", "Delete", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Space"];
    const exact = (allowed) => Object.keys(action).every((key) => allowed.includes(key));
    if (action.type === "tap" && exact(["type", "x", "y"]) && Number.isInteger(action.x) && Number.isInteger(action.y) && action.x >= 0 && action.y >= 0 && action.x <= 32767 && action.y <= 32767) {
      return { serial: args.serial.trim(), action: { type: "tap", x: action.x, y: action.y } };
    }
    if (action.type === "swipe" && exact(["type", "x1", "y1", "x2", "y2", "durationMs"])
      && [action.x1, action.y1, action.x2, action.y2].every((value) => Number.isInteger(value) && value >= 0 && value <= 32767)
      && Number.isInteger(action.durationMs) && action.durationMs >= 100 && action.durationMs <= 2000) {
      return { serial: args.serial.trim(), action: { type: "swipe", x1: action.x1, y1: action.y1, x2: action.x2, y2: action.y2, durationMs: action.durationMs } };
    }
    if (action.type === "text" && exact(["type", "text"]) && typeof action.text === "string" && action.text.length > 0 && action.text.length <= 240 && /^[\p{L}\p{N} .,!?_-]+$/u.test(action.text)) {
      return { serial: args.serial.trim(), action: { type: "text", text: action.text } };
    }
    if (action.type === "key" && exact(["type", "key"]) && keys.includes(action.key)) {
      return { serial: args.serial.trim(), action: { type: "key", key: action.key } };
    }
    throw new ToolLayerError("invalid_arguments", "استخدم نقرة أو سحبًا محدودًا أو نصًا بسيطًا أو مفتاحًا من القائمة الآمنة.");
  }

  function makeId() {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function cleanTask(task) {
    return {
      id: String(task.id),
      title: String(task.title || ""),
      details: String(task.details || ""),
      dueDate: String(task.dueDate || ""),
      priority: ["low", "normal", "high"].includes(task.priority) ? task.priority : "normal",
      target: ["general", "computer", "mobile"].includes(task.target) ? task.target : "general",
      done: Boolean(task.done),
      createdAt: Number(task.createdAt) || 0,
      updatedAt: Number(task.updatedAt) || 0,
    };
  }

  function createRuntime(dependencies) {
    if (!dependencies || typeof dependencies.getState !== "function" || typeof dependencies.getPermissions !== "function") {
      throw new TypeError("Tool runtime requires state and permission readers.");
    }
    const requestApproval = dependencies.requestApproval;
    const persist = dependencies.persist;
    const render = dependencies.render;

    async function invoke(toolId, rawArgs = {}, context = {}) {
      const tool = TOOL_BY_ID.get(toolId);
      if (!tool) throw new ToolLayerError("unknown_tool", "الأداة المطلوبة غير معروفة.");
      const args = assertArgs(rawArgs);
      if (context && context.scope === "project") {
        throw new ToolLayerError("scope_denied", "لا تتاح أدوات البيانات العامة داخل محادثة مشروع.");
      }
      const rawGrants = dependencies.getPermissions();
      const grants = rawGrants && typeof rawGrants === "object" && !Array.isArray(rawGrants) ? rawGrants : {};
      if (grants[tool.integrationId]?.[tool.access] !== true) {
        const permissionLabels = { read: "القراءة", write: "الكتابة", screenCapture: "التقاط الشاشة", desktopInput: "إدخال الكمبيوتر" };
        throw new ToolLayerError("permission_denied", `صلاحية ${permissionLabels[tool.access] || "الجهاز"} لهذه الأداة غير مفعّلة.`);
      }

      const state = dependencies.getState();
      if (!state || typeof state !== "object") throw new ToolLayerError("runtime_unavailable", "بيانات Primsius المحلية غير متاحة.");
      if (toolId === "computer.files.list") {
        if (typeof dependencies.deviceRequest !== "function") throw new ToolLayerError("runtime_unavailable", "التحكم المحلي بالكمبيوتر غير متاح.");
        try {
          const data = await dependencies.deviceRequest("/api/device/files");
          return { tool: toolId, data: { workspace: data.workspace, files: Array.isArray(data.files) ? data.files.slice(0, 200) : [] } };
        } catch (error) {
          throw new ToolLayerError(error.code || "device_error", error.message || "تعذر عرض ملفات مساحة Primsius.");
        }
      }
      if (toolId === "computer.files.read") {
        if (typeof args.name !== "string" || !args.name.trim()) throw new ToolLayerError("invalid_arguments", "اسم الملف المطلوب قراءته غير صالح.");
        if (typeof dependencies.deviceRequest !== "function") throw new ToolLayerError("runtime_unavailable", "التحكم المحلي بالكمبيوتر غير متاح.");
        if (typeof requestApproval !== "function") throw new ToolLayerError("approval_required", "يلزم إذنك قبل قراءة الملف وإرساله إلى مزود الذكاء الاصطناعي.");
        const approved = await requestApproval({ tool: { ...tool }, args: { name: args.name.trim() } });
        if (approved !== true) throw new ToolLayerError("approval_denied", "لم تتم الموافقة على قراءة الملف.");
        try {
          const data = await dependencies.deviceRequest(`/api/device/file?name=${encodeURIComponent(args.name.trim())}`);
          const file = data.file || {};
          const content = typeof file.content === "string" ? file.content : "";
          return { tool: toolId, data: { name: String(file.name || args.name), content: content.slice(0, 8000), truncated: content.length > 8000, size: Number(file.size) || 0 } };
        } catch (error) {
          throw new ToolLayerError(error.code || "device_error", error.message || "تعذر قراءة الملف المحدد.");
        }
      }
      if (toolId === "computer.screen.capture") {
        if (typeof dependencies.deviceRequest !== "function") throw new ToolLayerError("runtime_unavailable", "التقاط شاشة الكمبيوتر غير متاح.");
        if (typeof requestApproval !== "function") throw new ToolLayerError("approval_required", "يلزم إذنك قبل التقاط الشاشة وإرسالها إلى مزود الذكاء الاصطناعي.");
        const approved = await requestApproval({ tool: { ...tool }, args: {} });
        if (approved !== true) throw new ToolLayerError("approval_denied", "لم تتم الموافقة على التقاط الشاشة.");
        try {
          const token = await dependencies.deviceRequest("/api/device/screen-capture/approval", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
          const image = await dependencies.deviceRequest("/api/device/screen-capture", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approvalToken: token.approvalToken }) });
          return { tool: toolId, data: { mimeType: image.mimeType, imageData: image.data, size: Number(image.size) || 0 } };
        } catch (error) {
          throw new ToolLayerError(error.code || "device_error", error.message || "تعذر التقاط شاشة الكمبيوتر.");
        }
      }
      if (toolId === "computer.input.action") {
        if (typeof dependencies.deviceRequest !== "function") throw new ToolLayerError("runtime_unavailable", "إدخال الكمبيوتر غير متاح.");
        if (typeof requestApproval !== "function") throw new ToolLayerError("approval_required", "يلزم إذنك قبل استخدام لوحة المفاتيح أو الفأرة.");
        const action = normalizeDesktopInputAction(args);
        const approved = await requestApproval({ tool: { ...tool }, args: action });
        if (approved !== true) throw new ToolLayerError("approval_denied", "لم تتم الموافقة على إجراء الكمبيوتر.");
        try {
          const approval = await dependencies.deviceRequest("/api/device/desktop-input/approval", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }), signal: context.signal });
          const result = await dependencies.deviceRequest("/api/device/desktop-input", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, approvalToken: approval.approvalToken }), signal: context.signal });
          return { tool: toolId, data: result };
        } catch (error) {
          throw new ToolLayerError(error.code || "device_error", error.message || "تعذر تنفيذ إجراء الكمبيوتر.");
        }
      }
      if (toolId === "mobile.device.status") {
        if (typeof dependencies.deviceRequest !== "function") throw new ToolLayerError("runtime_unavailable", "التحكم في Android غير متاح.");
        try {
          const data = await dependencies.deviceRequest("/api/device/mobile/status");
          return { tool: toolId, data: data.mobile || { connected: false, devices: [] } };
        } catch (error) {
          throw new ToolLayerError(error.code || "device_error", error.message || "تعذر قراءة حالة Android.");
        }
      }
      if (toolId === "mobile.screen.capture") {
        if (typeof dependencies.deviceRequest !== "function") throw new ToolLayerError("runtime_unavailable", "التقاط شاشة Android غير متاح.");
        if (typeof requestApproval !== "function") throw new ToolLayerError("approval_required", "يلزم إذنك قبل التقاط شاشة Android وإرسالها للمزود.");
        const serial = typeof args.serial === "string" ? args.serial.trim() : "";
        if (!serial) throw new ToolLayerError("invalid_arguments", "معرّف جهاز Android مطلوب.");
        const approved = await requestApproval({ tool: { ...tool }, args: { serial } });
        if (approved !== true) throw new ToolLayerError("approval_denied", "لم تتم الموافقة على التقاط شاشة Android.");
        try {
          const token = await dependencies.deviceRequest("/api/device/mobile/screen-capture/approval", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serial }) });
          const image = await dependencies.deviceRequest("/api/device/mobile/screen-capture", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serial, approvalToken: token.approvalToken }) });
          return { tool: toolId, data: { mimeType: image.mimeType, imageData: image.data, size: Number(image.size) || 0 } };
        } catch (error) {
          throw new ToolLayerError(error.code || "device_error", error.message || "تعذر التقاط شاشة Android.");
        }
      }
      if (toolId === "mobile.input.action") {
        if (typeof dependencies.deviceRequest !== "function") throw new ToolLayerError("runtime_unavailable", "التحكم في Android غير متاح.");
        if (typeof requestApproval !== "function") throw new ToolLayerError("approval_required", "يلزم إذنك قبل تنفيذ إجراء على Android.");
        const approvedAction = normalizeAndroidAction(args);
        const approved = await requestApproval({ tool: { ...tool }, args: approvedAction });
        if (approved !== true) throw new ToolLayerError("approval_denied", "لم تتم الموافقة على إجراء Android.");
        try {
          const approval = await dependencies.deviceRequest("/api/device/mobile/input/approval", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(approvedAction) });
          const result = await dependencies.deviceRequest("/api/device/mobile/input", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...approvedAction, approvalToken: approval.approvalToken }) });
          return { tool: toolId, data: result };
        } catch (error) {
          throw new ToolLayerError(error.code || "device_error", error.message || "تعذر تنفيذ إجراء Android.");
        }
      }
      if (toolId === "computer.files.delete") {
        if (typeof args.name !== "string" || !args.name.trim() || Object.keys(args).some((key) => key !== "name")) {
          throw new ToolLayerError("invalid_arguments", "اسم ملف واحد مطلوب للحذف.");
        }
        if (typeof dependencies.deviceRequest !== "function") throw new ToolLayerError("runtime_unavailable", "التحكم المحلي بالكمبيوتر غير متاح.");
        if (typeof requestApproval !== "function") throw new ToolLayerError("approval_required", "يلزم إذنك قبل حذف ملف.");
        const name = args.name.trim();
        let preview;
        try {
          preview = await dependencies.deviceRequest("/api/device/preview-delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
        } catch (error) {
          throw new ToolLayerError(error.code || "device_error", error.message || "تعذر معاينة الملف قبل حذفه.");
        }
        const approved = await requestApproval({ tool: { ...tool }, args: { name }, preview });
        if (approved !== true) throw new ToolLayerError("approval_denied", "لم تتم الموافقة على حذف الملف.");
        try {
          const token = await dependencies.deviceRequest("/api/device/delete-approvals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ previewToken: preview.previewToken }) });
          const result = await dependencies.deviceRequest("/api/device/files", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, approvalToken: token.approvalToken }) });
          return { tool: toolId, data: result.file };
        } catch (error) {
          throw new ToolLayerError(error.code || "device_error", error.message || "تعذر حذف الملف المحدد.");
        }
      }
      if (tool.access === "write") {
        if (toolId === "tasks.create" && (typeof args.title !== "string" || !args.title.trim())) {
          throw new ToolLayerError("invalid_arguments", "عنوان المهمة مطلوب.");
        }
        if (toolId === "tasks.set_done") {
          if (typeof args.id !== "string" || !args.id.trim() || typeof args.done !== "boolean") {
            throw new ToolLayerError("invalid_arguments", "معرّف المهمة وحالتها الجديدة مطلوبان.");
          }
          if (!(Array.isArray(state.tasks) ? state.tasks : []).some((task) => task.id === args.id)) {
            throw new ToolLayerError("not_found", "لم يتم العثور على المهمة.");
          }
        }
        let devicePreview = null;
        if (toolId === "computer.files.write") {
          if (typeof args.name !== "string" || !args.name.trim() || typeof args.content !== "string") {
            throw new ToolLayerError("invalid_arguments", "اسم الملف ومحتواه النصي مطلوبان.");
          }
          if (Object.keys(args).some((key) => !["name", "content"].includes(key))) {
            throw new ToolLayerError("invalid_arguments", "أداة الكمبيوتر تقبل اسم الملف ومحتواه فقط.");
          }
          if (typeof dependencies.deviceRequest !== "function") throw new ToolLayerError("runtime_unavailable", "التحكم المحلي بالكمبيوتر غير متاح.");
          try {
            devicePreview = await dependencies.deviceRequest("/api/device/preview-write", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: args.name.trim(), content: args.content }) });
          } catch (error) {
            throw new ToolLayerError(error.code || "device_error", error.message || "تعذر معاينة ملف الكمبيوتر.");
          }
        }
        if (typeof requestApproval !== "function") {
          throw new ToolLayerError("approval_required", "يلزم تأكيد المستخدم قبل تنفيذ هذا التعديل.");
        }
        const approved = await requestApproval({ tool: { ...tool }, args, preview: devicePreview });
        if (approved !== true) throw new ToolLayerError("approval_denied", "لم تتم الموافقة على تنفيذ التعديل.");
        if (toolId === "computer.files.write") {
          try {
            const approvalInput = { name: args.name.trim(), content: args.content, operation: devicePreview.operation };
            const token = await dependencies.deviceRequest("/api/device/approvals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(approvalInput) });
            const result = await dependencies.deviceRequest("/api/device/files", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...approvalInput, approvalToken: token.approvalToken }) });
            return { tool: toolId, data: result.file };
          } catch (error) {
            throw new ToolLayerError(error.code || "device_error", error.message || "تعذر حفظ ملف الكمبيوتر.");
          }
        }
      }

      if (toolId === "tasks.list") {
        const tasks = Array.isArray(state.tasks) ? state.tasks : [];
        return { tool: toolId, data: tasks.slice(0, 500).map(cleanTask) };
      }
      if (toolId === "projects.list") {
        const projects = Array.isArray(state.projects) ? state.projects : [];
        return { tool: toolId, data: projects.slice(0, 100).map((project) => ({ id: String(project.id), name: String(project.name || "مشروع"), updatedAt: Number(project.updatedAt) || 0 })) };
      }
      if (toolId === "memory.read") {
        return { tool: toolId, data: { memory: typeof state.memory === "string" ? state.memory.slice(0, 5000) : "" } };
      }
      if (toolId === "tasks.create") {
        const title = typeof args.title === "string" ? args.title.trim().slice(0, 140) : "";
        if (!title) throw new ToolLayerError("invalid_arguments", "عنوان المهمة مطلوب.");
        const dueDate = typeof args.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.dueDate) ? args.dueDate : "";
        const task = {
          id: makeId(),
          title,
          details: typeof args.details === "string" ? args.details.trim().slice(0, 1000) : "",
          dueDate,
          priority: ["low", "normal", "high"].includes(args.priority) ? args.priority : "normal",
          target: ["general", "computer", "mobile"].includes(args.target) ? args.target : "general",
          done: false,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        const previous = Array.isArray(state.tasks) ? state.tasks : [];
        state.tasks = [task, ...previous];
        if (typeof persist === "function" && persist() === false) {
          state.tasks = previous;
          throw new ToolLayerError("persistence_failed", "تعذر حفظ المهمة؛ لم يتم اعتماد التغيير.");
        }
        if (typeof render === "function") render();
        return { tool: toolId, data: cleanTask(task) };
      }
      if (toolId === "tasks.set_done") {
        if (typeof args.id !== "string" || !args.id.trim() || typeof args.done !== "boolean") {
          throw new ToolLayerError("invalid_arguments", "معرّف المهمة وحالتها الجديدة مطلوبان.");
        }
        const previous = Array.isArray(state.tasks) ? state.tasks : [];
        const index = previous.findIndex((task) => task.id === args.id);
        if (index < 0) throw new ToolLayerError("not_found", "لم يتم العثور على المهمة.");
        const next = previous.slice();
        next[index] = { ...next[index], done: args.done, updatedAt: Date.now() };
        state.tasks = next;
        if (typeof persist === "function" && persist() === false) {
          state.tasks = previous;
          throw new ToolLayerError("persistence_failed", "تعذر حفظ التغيير؛ بقيت المهمة كما كانت.");
        }
        if (typeof render === "function") render();
        return { tool: toolId, data: cleanTask(next[index]) };
      }
      throw new ToolLayerError("unknown_tool", "الأداة المطلوبة غير معروفة.");
    }

    return { list: getCatalog, invoke };
  }

  const api = { ToolLayerError, getCatalog, defaultPermissions, normalizePermissions, normalizeAndroidAction, createRuntime };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.PrimsiusToolLayer = api;
})(typeof window !== "undefined" ? window : globalThis);
