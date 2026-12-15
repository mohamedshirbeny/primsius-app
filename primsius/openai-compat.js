"use strict";

// OpenAI-compatible surface: /v1/chat/completions and /v1/models.
//
// Model ids are "<provider>/<model>" (for example gemini/gemini-4-hydrogen).
// That keeps one flat namespace while staying obvious about which configured
// provider actually serves the call, and it means a key's provider scope can be
// enforced by looking at the id alone.
//
// Everything in this file is pure: the server owns sockets, keys and providers,
// and passes the results in. That keeps the wire format testable on its own.

const MAX_MESSAGES = 64;
const MAX_MESSAGE_CHARS = 24000;
const MAX_TOTAL_CHARS = 120000;

const ERROR_TYPES = Object.freeze({
  400: "invalid_request_error",
  401: "invalid_request_error",
  403: "permission_error",
  404: "invalid_request_error",
  413: "invalid_request_error",
  429: "rate_limit_error",
  500: "server_error",
  502: "server_error",
  503: "service_unavailable",
  504: "server_error",
});

function errorBody(message, options = {}) {
  return {
    error: {
      message: String(message || "تعذر إكمال الطلب."),
      type: options.type || ERROR_TYPES[options.status] || "invalid_request_error",
      param: options.param == null ? null : options.param,
      code: options.code == null ? null : options.code,
    },
  };
}

function modelId(providerId, model) {
  return `${providerId}/${model}`;
}

function parseModelId(id) {
  if (typeof id !== "string") return null;
  const separator = id.indexOf("/");
  if (separator < 1 || separator === id.length - 1) return null;
  const providerId = id.slice(0, separator);
  const model = id.slice(separator + 1);
  if (!/^[a-z][a-z0-9_-]{1,30}$/.test(providerId)) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,120}$/.test(model)) return null;
  return { providerId, model };
}

function messageText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = [];
    for (const part of content) {
      if (typeof part === "string") { parts.push(part); continue; }
      if (!part || typeof part !== "object") return null;
      if (part.type !== "text" || typeof part.text !== "string") return null;
      parts.push(part.text);
    }
    return parts.join("\n");
  }
  return null;
}

function parseChatRequest(body) {
  const fail = (message, param, code = "invalid_request") => {
    throw Object.assign(new Error(message), { status: 400, param, code, type: "invalid_request_error" });
  };
  if (!body || typeof body !== "object" || Array.isArray(body)) fail("Request body must be a JSON object.", null);
  if (typeof body.model !== "string" || !body.model) fail("Missing required parameter: model.", "model", "missing_model");
  if (!Array.isArray(body.messages) || body.messages.length === 0) fail("Missing required parameter: messages.", "messages", "missing_messages");
  if (body.messages.length > MAX_MESSAGES) fail(`Too many messages (max ${MAX_MESSAGES}).`, "messages", "too_many_messages");
  const messages = [];
  let total = 0;
  for (const [index, message] of body.messages.entries()) {
    if (!message || typeof message !== "object" || Array.isArray(message)) fail(`messages[${index}] must be an object.`, `messages[${index}]`);
    if (!["system", "user", "assistant"].includes(message.role)) {
      fail(`messages[${index}].role must be system, user, or assistant.`, `messages[${index}].role`, "unsupported_role");
    }
    const text = messageText(message.content);
    if (text == null) {
      fail(`messages[${index}].content must be a string or an array of text parts; image and file parts are not supported on this endpoint.`, `messages[${index}].content`, "unsupported_content");
    }
    const content = text.trim();
    if (!content) fail(`messages[${index}].content is empty.`, `messages[${index}].content`);
    if (content.length > MAX_MESSAGE_CHARS) fail(`messages[${index}].content is too long.`, `messages[${index}].content`, "content_too_long");
    total += content.length;
    messages.push({ role: message.role, content });
  }
  if (total > MAX_TOTAL_CHARS) fail("Conversation is too long.", "messages", "conversation_too_long");
  if (body.stream != null && typeof body.stream !== "boolean") fail("stream must be a boolean.", "stream");
  let temperature;
  if (body.temperature != null) {
    if (typeof body.temperature !== "number" || !Number.isFinite(body.temperature) || body.temperature < 0 || body.temperature > 2) {
      fail("temperature must be a number between 0 and 2.", "temperature");
    }
    temperature = body.temperature;
  }
  let maxTokens;
  const requestedMax = body.max_completion_tokens ?? body.max_tokens;
  if (requestedMax != null) {
    if (!Number.isSafeInteger(requestedMax) || requestedMax < 1 || requestedMax > 8000) {
      fail("max_tokens must be an integer between 1 and 8000.", "max_tokens");
    }
    maxTokens = requestedMax;
  }
  return {
    model: body.model,
    messages,
    stream: body.stream === true,
    temperature,
    maxTokens,
  };
}

// The provider adapters speak (user|assistant) turns plus one system prompt, so
// system messages are lifted out and the rest keep their order.
function toProviderMessages(messages) {
  const system = messages.filter((message) => message.role === "system").map((message) => message.content).join("\n\n");
  const turns = messages.filter((message) => message.role !== "system").map((message) => ({ role: message.role, content: message.content }));
  if (!turns.length) turns.push({ role: "user", content: system });
  return { system, messages: turns };
}

function usageObject(usage) {
  const prompt = Number.isSafeInteger(usage?.promptTokens) ? usage.promptTokens : null;
  const completion = Number.isSafeInteger(usage?.completionTokens) ? usage.completionTokens : null;
  const total = Number.isSafeInteger(usage?.totalTokens) ? usage.totalTokens : (prompt != null && completion != null ? prompt + completion : null);
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: total };
}

function completionObject({ id, model, created, text, usage, finishReason }) {
  return {
    id,
    object: "chat.completion",
    created,
    model,
    choices: [{
      index: 0,
      message: { role: "assistant", content: text },
      logprobs: null,
      finish_reason: finishReason || "stop",
    }],
    usage: usageObject(usage),
  };
}

function chunkObject({ id, model, created, delta, finishReason, role }) {
  const choice = { index: 0, delta: {}, logprobs: null, finish_reason: finishReason || null };
  if (role) choice.delta.role = role;
  if (typeof delta === "string" && delta) choice.delta.content = delta;
  return { id, object: "chat.completion.chunk", created, model, choices: [choice] };
}

function usageChunk({ id, model, created, usage }) {
  return { id, object: "chat.completion.chunk", created, model, choices: [], usage: usageObject(usage) };
}

// Model list for one key: only providers that are configured (an API key exists
// on the server) and only those the key's scope allows.
function modelList({ providerStatus, keyProviders, created }) {
  const data = [];
  for (const [providerId, status] of Object.entries(providerStatus || {})) {
    if (!status || status.configured !== true) continue;
    if (Array.isArray(keyProviders) && !keyProviders.includes(providerId)) continue;
    for (const model of Array.isArray(status.models) ? status.models : []) {
      data.push({
        id: modelId(providerId, model),
        object: "model",
        created: created || 0,
        owned_by: providerId,
      });
    }
  }
  return { object: "list", data };
}

function newCompletionId() {
  return `chatcmpl-${require("node:crypto").randomBytes(12).toString("hex")}`;
}

module.exports = Object.freeze({
  MAX_MESSAGES,
  ERROR_TYPES,
  errorBody,
  modelId,
  parseModelId,
  parseChatRequest,
  toProviderMessages,
  usageObject,
  completionObject,
  chunkObject,
  usageChunk,
  modelList,
  newCompletionId,
});
