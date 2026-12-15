"use strict";

(function initializeChatStream(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.PrimsiusChatStream = api;
})(typeof globalThis !== "undefined" ? globalThis : null, function createChatStreamApi() {
  function errorFromPayload(payload, fallback = "تعذر إرسال الرسالة.") {
    return new Error(typeof payload?.error === "string" && payload.error ? payload.error : fallback);
  }

  async function consume(response, options = {}) {
    if (!response || typeof response.ok !== "boolean") throw new TypeError("A Fetch Response is required.");
    const onDelta = typeof options.onDelta === "function" ? options.onDelta : () => {};
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw errorFromPayload(payload);
    }

    const contentType = response.headers?.get?.("content-type") || "";
    if (!contentType.toLowerCase().includes("text/event-stream")) {
      const payload = await response.json().catch(() => ({}));
      if (payload.error) throw errorFromPayload(payload);
      return {
        reply: typeof payload.reply === "string" ? payload.reply : "",
        pendingMcpCall: payload.pendingMcpCall || null,
        ...(payload.validation && typeof payload.validation === "object" ? { validation: payload.validation } : {}),
      };
    }

    if (!response.body || typeof response.body.getReader !== "function") {
      throw new Error("انقطع تدفق الرد قبل اكتماله.");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let reply = "";
    let pendingMcpCall = null;
    let validation = null;
    let completed = false;

    function dispatch(frame) {
      const lines = frame.split(/\r?\n/);
      let event = "message";
      const data = [];
      for (const line of lines) {
        if (!line || line.startsWith(":")) continue;
        const separator = line.indexOf(":");
        const field = separator < 0 ? line : line.slice(0, separator);
        let value = separator < 0 ? "" : line.slice(separator + 1);
        if (value.startsWith(" ")) value = value.slice(1);
        if (field === "event") event = value;
        else if (field === "data") data.push(value);
      }
      if (!data.length) return;
      let payload;
      try { payload = JSON.parse(data.join("\n")); } catch { throw new Error("وصلت بيانات بث غير صالحة من الخادم."); }
      if (event === "delta") {
        if (typeof payload.text === "string" && payload.text) onDelta(payload.text);
      } else if (event === "pending") {
        pendingMcpCall = payload.pendingMcpCall || null;
      } else if (event === "error") {
        throw errorFromPayload(payload, "تعذر إكمال الرد.");
      } else if (event === "done") {
        if (typeof payload.reply === "string") reply = payload.reply;
        if (payload.pendingMcpCall) pendingMcpCall = payload.pendingMcpCall;
        if (payload.validation && typeof payload.validation === "object") validation = payload.validation;
        completed = true;
      }
    }

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() || "";
        for (const frame of frames) dispatch(frame);
      }
      buffer += decoder.decode();
      if (buffer.trim()) dispatch(buffer);
      if (!completed) throw new Error("انقطع تدفق الرد قبل اكتماله.");
      return { reply, pendingMcpCall, ...(validation ? { validation } : {}) };
    } catch (error) {
      try { await reader.cancel(error); } catch {}
      throw error;
    } finally {
      try { reader.releaseLock(); } catch {}
    }
  }

  return Object.freeze({ consume });
});
