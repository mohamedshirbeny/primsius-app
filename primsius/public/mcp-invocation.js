"use strict";

(function attachMcpInvocation(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PrimsiusMcpInvocation = api;
})(typeof window === "object" ? window : globalThis, () => {
  const MAX_DRAFT_CHARS = 16_000;
  const ACCESS_LEVELS = new Set(["read", "write"]);

  function plainObject(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  }

  function parseDraft(text) {
    if (typeof text !== "string" || text.length > MAX_DRAFT_CHARS) {
      throw new Error(`مدخلات الأداة يجب أن تكون JSON لا يتجاوز ${MAX_DRAFT_CHARS.toLocaleString("ar-EG")} حرف.`);
    }
    let args;
    try { args = JSON.parse(text); } catch { throw new Error("راجع صيغة JSON؛ توجد فاصلة أو قيمة غير صالحة."); }
    if (!plainObject(args)) throw new Error("مدخلات MCP يجب أن تكون كائن JSON مثل {}.");
    return args;
  }

  function freezeJson(value) {
    if (Array.isArray(value)) {
      for (const item of value) freezeJson(item);
    } else if (plainObject(value)) {
      for (const item of Object.values(value)) freezeJson(item);
    }
    return Object.freeze(value);
  }

  function createMcpInvocationClient(fetchImpl = (...args) => fetch(...args)) {
    if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required.");
    const reviewedCalls = new WeakSet();

    async function post(path, body) {
      const response = await fetchImpl(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw Object.assign(new Error(data.error || "تعذر إكمال طلب MCP."), { code: data.code || "mcp_request_failed", status: response.status });
      return data;
    }

    function adoptReviewed(data, expected = {}) {
      if (!data || typeof data.connector !== "string" || typeof data.tool !== "string"
        || typeof data.reviewToken !== "string" || !data.reviewToken || Object.hasOwn(data, "approvalToken")
        || !ACCESS_LEVELS.has(data.access) || !plainObject(data.args)
        || typeof data.connectorName !== "string" || typeof data.toolName !== "string"
        || (expected.connector && data.connector !== expected.connector) || (expected.tool && data.tool !== expected.tool)) {
        throw new Error("لم يُرجع الخادم مراجعة MCP صالحة؛ لم يُرسل أي استدعاء.");
      }
      const reviewed = Object.freeze({
        reviewToken: data.reviewToken,
        connector: data.connector,
        connectorName: data.connectorName,
        tool: data.tool,
        toolName: data.toolName,
        description: typeof data.description === "string" ? data.description : "",
        access: data.access,
        args: freezeJson(JSON.parse(JSON.stringify(data.args))),
        expiresInMs: Number.isInteger(data.expiresInMs) ? data.expiresInMs : 0,
      });
      reviewedCalls.add(reviewed);
      return reviewed;
    }

    async function review({ connectorId, toolId, argsText }) {
      if (typeof connectorId !== "string" || typeof toolId !== "string") throw new Error("اختر موصل MCP وأداة مسجلة.");
      const args = parseDraft(argsText);
      const data = await post("/api/connectors/review", { connectorId, toolId, args });
      return adoptReviewed(data, { connector: connectorId, tool: toolId });
    }

    async function invokeReviewed(reviewed) {
      if (!reviewed || !reviewedCalls.has(reviewed)) throw new Error("لا توجد مراجعة حديثة صادرة من الخادم؛ راجع الاستدعاء أولًا.");
      reviewedCalls.delete(reviewed);
      let invokeAuthorization;
      if (reviewed.access === "write") {
        const approval = await post("/api/connectors/approval", { reviewToken: reviewed.reviewToken });
        if (typeof approval.approvalToken !== "string" || !approval.approvalToken) throw new Error("لم يُرجع الخادم موافقة كتابة صالحة؛ لم يُرسل الاستدعاء.");
        invokeAuthorization = { approvalToken: approval.approvalToken };
      } else {
        invokeAuthorization = { reviewToken: reviewed.reviewToken };
      }
      return post("/api/connectors/invoke", {
        connectorId: reviewed.connector,
        toolId: reviewed.tool,
        args: reviewed.args,
        ...invokeAuthorization,
      });
    }

    return Object.freeze({ review, adoptReviewed, invokeReviewed });
  }

  function invocationAvailability(connector, tool) {
    if (!connector || connector.transport !== "mcp-streamable-http-json") return { ready: false, reason: "موصل MCP غير متاح." };
    if (!tool || !ACCESS_LEVELS.has(tool.access)) return { ready: false, reason: "أداة MCP غير متاحة." };
    if (!connector.enabled) return { ready: false, reason: "فعّل الموصل أولًا من إعداداته." };
    if (!connector.configured) return { ready: false, reason: "بيانات اعتماد الخدمة غير مُعدّة على الخادم." };
    if (connector.permissions?.[tool.access] !== true) return { ready: false, reason: `فعّل صلاحية ${tool.access === "read" ? "القراءة" : "الكتابة"} أولًا.` };
    return { ready: true, reason: "جاهز للمراجعة." };
  }

  return Object.freeze({ MAX_DRAFT_CHARS, parseDraft, createMcpInvocationClient, invocationAvailability });
});
