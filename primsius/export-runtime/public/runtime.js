"use strict";

(() => {
  const frame = document.getElementById("app-frame");
  const status = document.getElementById("runtime-status");
  const title = document.getElementById("project-name");
  let project = null;
  let token = "";
  let firstLoadHandled = false;
  let appSignature = "";

  function setStatus(message, isError = false) {
    status.textContent = message;
    status.classList.toggle("error", isError);
  }

  function randomToken() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    const bytes = new Uint8Array(24);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  async function readJson(response) {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "تعذر الوصول إلى قاعدة البيانات المحلية.");
    return data;
  }

  function operationDescription(message) {
    const table = project.schema.tables.find((item) => item.name === message.table);
    if (!table) throw new Error("الجدول غير موجود في مخطط التطبيق.");
    if (!["list", "create", "update", "delete"].includes(message.operation)) throw new Error("طلب قاعدة البيانات غير مدعوم.");
    if (message.operation === "create" || message.operation === "update") {
      if (!message.record || typeof message.record !== "object" || Array.isArray(message.record) || JSON.stringify(message.record).length > 12000) {
        throw new Error("بيانات السجل غير صالحة أو أكبر من الحد.");
      }
    }
    if ((message.operation === "update" || message.operation === "delete") && (typeof message.id !== "string" || message.id.length > 64)) {
      throw new Error("معرّف السجل غير صالح.");
    }
    if (message.operation === "create") return `إضافة سجل جديد:\n${JSON.stringify(message.record, null, 2).slice(0, 1400)}`;
    if (message.operation === "update") return `تعديل السجل ${message.id}:\n${JSON.stringify(message.record, null, 2).slice(0, 1400)}`;
    if (message.operation === "delete") return `حذف نهائي للسجل ذي المعرّف:\n${message.id}`;
    return `قراءة سجلات جدول «${table.name}».`;
  }

  function reply(requestId, result) {
    if (!frame.contentWindow || !token) return;
    frame.contentWindow.postMessage({ channel: "primsius-preview-database-result", token, requestId, ...result }, "*");
  }

  async function handleDatabaseRequest(message) {
    const requestId = typeof message.requestId === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(message.requestId) ? message.requestId : "";
    if (!requestId) return;
    try {
      const detail = operationDescription(message);
      if (message.operation !== "list") {
        const action = message.operation === "create" ? "إضافة سجل" : message.operation === "update" ? "تعديل سجل" : "حذف سجل نهائيًا";
        if (!window.confirm(`تأكيد ${action} في التطبيق «${project.name}»؟\n\n${detail}\n\nسيُحفظ السجل محليًا على هذا الكمبيوتر.`)) {
          throw new Error("ألغى المستخدم العملية.");
        }
      }
      if (appSignature !== `${project.projectId}:${project.name}`) throw new Error("تغيّر التطبيق أثناء الطلب؛ حدّث الصفحة وأعد المحاولة.");
      const payload = {
        projectId: project.projectId,
        schema: project.schema,
        operation: message.operation,
        table: message.table,
      };
      if (message.id != null) payload.id = message.id;
      if (message.record != null) payload.record = message.record;
      if (message.operation !== "list") {
        const approval = await readJson(await fetch("/api/project-data/approval", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }));
        payload.approvalToken = approval.approvalToken;
      }
      const data = await readJson(await fetch("/api/project-data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }));
      reply(requestId, { ok: true, data });
    } catch (error) {
      reply(requestId, { ok: false, error: String(error.message || "تعذر تنفيذ طلب قاعدة البيانات.").slice(0, 240) });
    }
  }

  window.addEventListener("message", (event) => {
    const message = event.data;
    if (!frame.contentWindow || event.source !== frame.contentWindow || !message
      || message.channel !== "primsius-preview" || message.token !== token) return;
    if (message.type === "database-request") handleDatabaseRequest(message);
    else if (message.type === "ready") setStatus("التطبيق جاهز. تُحفظ بياناته محليًا.");
    else if (message.type === "error") setStatus(`خطأ في التطبيق: ${String(message.message || "غير معروف").slice(0, 200)}`, true);
  });

  async function start() {
    try {
      const response = await fetch("/api/project", { headers: { Accept: "application/json" } });
      const result = await readJson(response);
      project = result.project;
      if (!project || !project.projectId || !project.schema || !Array.isArray(project.schema.tables)) throw new Error("بيانات التطبيق غير مكتملة.");
      title.textContent = project.name || "تطبيق محلي";
      document.title = `${project.name || "تطبيق محلي"} — تشغيل محلي`;
      appSignature = `${project.projectId}:${project.name}`;
      token = randomToken();
      frame.addEventListener("load", () => {
        if (firstLoadHandled || !frame.contentWindow) return;
        firstLoadHandled = true;
        frame.contentWindow.postMessage({
          channel: "primsius-preview-source",
          token,
          project: { html: project.html, css: project.css, js: project.js },
        }, "*");
      }, { once: false });
      frame.src = "/preview.html";
      setStatus("جارٍ تحميل التطبيق داخل إطار معزول…");
    } catch (error) {
      setStatus(error.message || "تعذر تشغيل التطبيق.", true);
    }
  }

  start();
})();
