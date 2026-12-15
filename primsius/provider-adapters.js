"use strict";

const ProviderConfig = require("./public/provider-config.js");
const PROVIDER_TRANSPORTS = Object.freeze({
  gemini: { protocol: "gemini-generate-content", endpoint: "https://generativelanguage.googleapis.com/v1beta/models" },
  openai: { protocol: "openai-chat-completions", endpoint: "https://api.openai.com/v1/chat/completions" },
  anthropic: { protocol: "anthropic-messages", endpoint: "https://api.anthropic.com/v1/messages" },
  groq: { protocol: "openai-chat-completions", endpoint: "https://api.groq.com/openai/v1/chat/completions" },
  deepseek: { protocol: "openai-chat-completions", endpoint: "https://api.deepseek.com/chat/completions" },
  glm: { protocol: "openai-chat-completions", endpoint: "https://api.z.ai/api/paas/v4/chat/completions" },
});
const PROVIDER_IDS = ProviderConfig.PROVIDER_IDS;
const PROVIDERS = Object.freeze(Object.fromEntries(PROVIDER_IDS.map((id) => [id, Object.freeze({
  ...ProviderConfig.PROVIDERS[id],
  ...PROVIDER_TRANSPORTS[id],
})])));
const API_TIMEOUT_MS = 120_000;

function resolveProvider(id, env = process.env) {
  const definition = PROVIDERS[id];
  if (!definition) return null;
  return {
    ...definition,
    models: [...definition.models],
    modelCapabilities: Object.fromEntries(Object.entries(definition.modelCapabilities).map(([model, capabilities]) => [model, { ...capabilities }])),
    configured: Boolean(env[definition.keyName]),
    imageInput: definition.capabilities.imageInput,
    capabilities: { ...definition.capabilities },
  };
}

function providerStatus(env = process.env) {
  return Object.fromEntries(PROVIDER_IDS.map((id) => {
    const provider = resolveProvider(id, env);
    return [id, {
      label: provider.label,
      configured: provider.configured,
      keyName: provider.keyName,
      defaultModel: provider.defaultModel,
      models: provider.models,
      modelCapabilities: provider.modelCapabilities,
      protocol: provider.protocol,
      imageInput: provider.imageInput,
      capabilities: provider.capabilities,
    }];
  }));
}

function makeImagePart(image, protocol) {
  if (!image) return null;
  const url = `data:${image.mimeType};base64,${image.data}`;
  if (protocol === "gemini-generate-content") return { inlineData: { mimeType: image.mimeType, data: image.data } };
  if (protocol === "anthropic-messages") return { type: "image", source: { type: "base64", media_type: image.mimeType, data: image.data } };
  return { type: "image_url", image_url: { url } };
}

function normalizeToolDefinitions(tools) {
  if (!Array.isArray(tools)) return [];
  return tools.slice(0, 64).filter((tool) => tool && typeof tool.name === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(tool.name))
    .map((tool) => ({
      name: tool.name,
      description: typeof tool.description === "string" ? tool.description.slice(0, 1000) : "",
      parameters: tool.parameters && typeof tool.parameters === "object" && !Array.isArray(tool.parameters)
        ? tool.parameters : { type: "object", properties: {} },
    }));
}

function validateStructuredOutput(options, capabilities, tools, stream) {
  const mode = options.structuredOutput == null ? "off" : options.structuredOutput;
  if (mode === "off") {
    if (options.outputSchema != null && options.outputMode !== "json") throw Object.assign(new Error("لا يُرسل مخطط JSON عند اختيار النص العادي."), { status: 400 });
    if (options.outputMode === "json" && options.outputSchema != null) {
      const schemaError = ProviderConfig.validateStructuredSchema(options.outputSchema);
      if (schemaError) throw Object.assign(new Error(schemaError), { status: 400 });
    }
    return { mode, schema: null };
  }
  if (!ProviderConfig.STRUCTURED_OUTPUT_MODES.includes(mode)) {
    throw Object.assign(new Error("تنسيق المخرجات المنظمة غير صالح؛ اختر النص العادي أو تنسيقًا موثقًا."), { status: 400 });
  }
  if (!ProviderConfig.supportsStructuredOutputMode(capabilities, mode)) {
    throw Object.assign(new Error(`المزود أو الموديل المحدد لا يدعم تنسيق ${mode === "json_schema" ? "JSON Schema" : "JSON Object"}؛ غيّر التنسيق يدويًا أو اختر موديلًا موثق الدعم.`), { status: 400 });
  }
  if (stream && capabilities.structuredOutputWithStreaming === false) {
    throw Object.assign(new Error("المزود يدعم هذا التنسيق دون بث فقط؛ لم يُرسل الطلب. اختر النص العادي أو مزودًا آخر يدعم البث مع التنسيق المحدد."), { status: 400 });
  }
  if (tools.length && capabilities.structuredOutputWithTools === false) {
    throw Object.assign(new Error("المزود لا يدعم الجمع بين هذا التنسيق واستدعاء الأدوات؛ لم يُرسل الطلب. أوقف الأدوات أو اختر النص العادي."), { status: 400 });
  }

  let schema = null;
  if (mode === "json_schema") {
    schema = options.outputSchema;
    const schemaError = ProviderConfig.validateStructuredSchema(schema);
    if (schemaError) throw Object.assign(new Error(schemaError), { status: 400 });
  } else if (options.outputSchema != null) {
    throw Object.assign(new Error("لا يُرسل مخطط مع وضع JSON Object؛ اختر JSON Schema إذا أردت فرض مخطط."), { status: 400 });
  }
  return { mode, schema };
}

function buildRequest(id, options = {}) {
  const provider = resolveProvider(id, options.env || process.env);
  if (!provider) throw Object.assign(new Error("Unsupported provider."), { status: 400 });
  const availableModels = Array.isArray(options.availableModels) ? options.availableModels : provider.models;
  if (Array.isArray(options.availableModels) && !availableModels.length) throw Object.assign(new Error("لا يوجد موديل موثق ومتاح لهذا المزود حاليًا."), { status: 400 });
  if (options.model != null && (typeof options.model !== "string" || !availableModels.includes(options.model))) {
    throw Object.assign(new Error("الموديل المحدد غير موجود في قائمة النماذج المسموحة لهذا المزود."), { status: 400 });
  }
  const model = typeof options.model === "string" ? options.model : provider.defaultModel;
  const modelCapabilities = { ...(options.modelCapabilities?.[model] || provider.modelCapabilities[model] || provider.capabilities) };
  const selectedProvider = { ...provider, imageInput: modelCapabilities.imageInput === true, capabilities: modelCapabilities };
  if (options.image && !modelCapabilities.imageInput) {
    throw Object.assign(new Error(`${provider.label} لا يدعم إدخال الصور في الموديل المحدد.`), { status: 400 });
  }
  const tools = normalizeToolDefinitions(options.tools);
  const structured = validateStructuredOutput(options, modelCapabilities, tools, options.stream === true);
  const legacyJsonOutput = options.outputMode === "json";
  const outputMode = structured.mode !== "off" ? structured.mode : legacyJsonOutput && modelCapabilities.structuredOutput ? "json" : "text";
  const system = typeof options.system === "string" ? options.system : "";
  const messages = Array.isArray(options.messages) ? options.messages : [];
  const stream = options.stream === true;
  if (stream && !modelCapabilities.streaming) throw Object.assign(new Error(`${provider.label} لا يدعم البث.`), { status: 400 });
  if (outputMode === "json" && stream && modelCapabilities.structuredOutputWithStreaming === false) {
    throw Object.assign(new Error(`${provider.label} لا يدعم الجمع بين المخرجات المنظمة والبث في هذا المسار.`), { status: 400 });
  }
  if (outputMode === "json" && tools.length && modelCapabilities.structuredOutputWithTools === false) {
    throw Object.assign(new Error(`${provider.label} لا يدعم الجمع بين المخرجات المنظمة واستدعاء الأدوات في هذا المسار.`), { status: 400 });
  }

  if (provider.protocol === "gemini-generate-content") {
    const contents = messages.map((message, index) => ({
      role: message.role === "assistant" ? "model" : "user",
      parts: [
        { text: String(message.content || "") },
        ...(options.image && index === messages.length - 1 ? [makeImagePart(options.image, provider.protocol)] : []),
      ],
    }));
    const generationConfig = {
      ...(modelCapabilities.temperature ? { temperature: options.temperature ?? 0.7 } : {}),
      maxOutputTokens: options.maxOutputTokens ?? 1500,
      ...(["json", "json_schema", "json_object"].includes(outputMode) ? {
        responseMimeType: "application/json",
        ...((outputMode === "json_schema" ? structured.schema : options.outputSchema) ? { responseJsonSchema: outputMode === "json_schema" ? structured.schema : options.outputSchema } : {}),
      } : {}),
    };
    const body = {
      contents,
      generationConfig,
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      ...(tools.length ? { tools: [{ functionDeclarations: tools }] } : {}),
    };
    const action = stream ? "streamGenerateContent?alt=sse" : "generateContent";
    return {
      provider: selectedProvider,
      url: `${provider.endpoint}/${encodeURIComponent(model)}:${action}`,
      headers: { "Content-Type": "application/json", "x-goog-api-key": options.apiKey },
      body,
      stream,
    };
  }

  if (provider.protocol === "anthropic-messages") {
    const anthropicMessages = messages.map((message, index) => ({
      role: message.role === "assistant" ? "assistant" : "user",
      content: options.image && index === messages.length - 1
        ? [{ type: "text", text: String(message.content || "") }, makeImagePart(options.image, provider.protocol)]
        : String(message.content || ""),
    }));
    const body = {
      model,
      max_tokens: options.maxOutputTokens ?? 1500,
      messages: anthropicMessages,
      ...(system ? { system } : {}),
      ...(stream ? { stream: true } : {}),
      ...(tools.length ? { tools: tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })) } : {}),
      ...(outputMode === "json_schema" ? { output_config: { format: { type: "json_schema", schema: structured.schema } } }
        : outputMode === "json" && options.outputSchema ? { output_config: { format: { type: "json_schema", schema: options.outputSchema } } } : {}),
      ...(modelCapabilities.temperature && options.temperature != null ? { temperature: options.temperature } : {}),
    };
    return {
      provider: selectedProvider,
      url: provider.endpoint,
      headers: { "Content-Type": "application/json", "x-api-key": options.apiKey, "anthropic-version": "2023-06-01" },
      body,
      stream,
    };
  }

  const chatMessages = [
    ...(system ? [{ role: "system", content: system }] : []),
    ...messages.map((message, index) => ({
      role: message.role === "assistant" ? "assistant" : "user",
      content: options.image && index === messages.length - 1
        ? [{ type: "text", text: String(message.content || "") }, makeImagePart(options.image, provider.protocol)]
        : String(message.content || ""),
    })),
  ];
  const responseFormat = outputMode === "json_schema"
    ? (provider.id === "openai"
      ? { type: "json_schema", json_schema: { name: "primsius_response", strict: true, schema: structured.schema } }
      : null)
    : outputMode === "json_object" ? { type: "json_object" }
      : outputMode !== "json" ? null
        : modelCapabilities.structuredOutput === "json_schema" && options.outputSchema
          ? { type: "json_schema", json_schema: { name: "primsius_response", strict: true, schema: options.outputSchema } }
          : { type: "json_object" };
  const body = {
    model,
    messages: chatMessages,
    ...(modelCapabilities.temperature ? { temperature: options.temperature ?? 0.7 } : {}),
    ...(provider.id === "openai"
      ? { max_completion_tokens: options.maxOutputTokens ?? 1500 }
      : { max_tokens: options.maxOutputTokens ?? 1500 }),
    ...(stream ? { stream: true } : {}),
    ...(stream && provider.id === "openai" ? { stream_options: { include_usage: true } } : {}),
    ...(tools.length ? { tools: tools.map((tool) => ({ type: "function", function: tool })) } : {}),
    ...(responseFormat ? { response_format: responseFormat } : {}),
  };
  return { provider: selectedProvider, url: provider.endpoint, headers: { "Content-Type": "application/json", Authorization: `Bearer ${options.apiKey}` }, body, stream };
}

function tokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

// Token usage as the provider reported it. Nothing is estimated: a provider that
// sends no usage yields null fields, and the caller must record "unknown" rather
// than invent a number.
function normalizeUsage(id, data) {
  const provider = PROVIDERS[id];
  if (!provider || !data || typeof data !== "object") return null;
  if (provider.protocol === "gemini-generate-content") {
    const usage = data.usageMetadata;
    if (!usage || typeof usage !== "object") return null;
    const promptTokens = tokenCount(usage.promptTokenCount);
    const completionTokens = tokenCount(usage.candidatesTokenCount);
    const totalTokens = tokenCount(usage.totalTokenCount) ?? (promptTokens != null && completionTokens != null ? promptTokens + completionTokens : null);
    return { promptTokens, completionTokens, totalTokens };
  }
  if (provider.protocol === "anthropic-messages") {
    const usage = data.usage;
    if (!usage || typeof usage !== "object") return null;
    const promptTokens = tokenCount(usage.input_tokens);
    const completionTokens = tokenCount(usage.output_tokens);
    return { promptTokens, completionTokens, totalTokens: promptTokens != null && completionTokens != null ? promptTokens + completionTokens : null };
  }
  const usage = data.usage;
  if (!usage || typeof usage !== "object") return null;
  const promptTokens = tokenCount(usage.prompt_tokens);
  const completionTokens = tokenCount(usage.completion_tokens);
  const totalTokens = tokenCount(usage.total_tokens) ?? (promptTokens != null && completionTokens != null ? promptTokens + completionTokens : null);
  return { promptTokens, completionTokens, totalTokens };
}

function normalizeToolCall(name, args, id = "") {
  let parsed = args;
  if (typeof args === "string") {
    try { parsed = JSON.parse(args); } catch { parsed = null; }
  }
  const normalizedArgs = args == null ? {} : parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  return { id: typeof id === "string" ? id : "", name: typeof name === "string" ? name : "", arguments: normalizedArgs };
}

function normalizeResponse(id, data, options = {}) {
  const provider = PROVIDERS[id];
  if (!provider) throw Object.assign(new Error("Unsupported provider."), { status: 400 });
  let text = "";
  let toolCalls = [];
  if (provider.protocol === "gemini-generate-content") {
    const parts = data?.candidates?.[0]?.content?.parts || [];
    text = parts.map((part) => typeof part.text === "string" ? part.text : "").join("");
    toolCalls = parts.filter((part) => part.functionCall).map((part) => normalizeToolCall(part.functionCall.name, part.functionCall.args));
  } else if (provider.protocol === "anthropic-messages") {
    const blocks = Array.isArray(data?.content) ? data.content : [];
    text = blocks.filter((block) => block.type === "text" && typeof block.text === "string").map((block) => block.text).join("");
    toolCalls = blocks.filter((block) => block.type === "tool_use").map((block) => normalizeToolCall(block.name, block.input, block.id));
  } else {
    const message = data?.choices?.[0]?.message;
    text = typeof message?.content === "string" ? message.content : "";
    toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls.map((call) => normalizeToolCall(call?.function?.name, call?.function?.arguments, call?.id)) : [];
  }
  return { text: options.preserveText === true ? text : text.trim(), toolCalls, finishReason: data?.choices?.[0]?.finish_reason || data?.candidates?.[0]?.finishReason || data?.stop_reason || null, usage: normalizeUsage(id, data) };
}

// Streaming usage arrives differently per protocol: Gemini repeats a cumulative
// usageMetadata, Anthropic splits input (message_start) from output
// (message_delta), and OpenAI-compatible providers send a final chunk that
// carries usage. Each frame reports only what it actually contains.
function streamUsage(id, data) {
  const provider = PROVIDERS[id];
  if (!provider || !data || typeof data !== "object") return null;
  if (provider.protocol === "gemini-generate-content") {
    if (!data.usageMetadata) return null;
    return { ...normalizeUsage(id, data), cumulative: true };
  }
  if (provider.protocol === "anthropic-messages") {
    if (data.type === "message_start" && data.message?.usage) {
      const usage = data.message.usage;
      return { promptTokens: tokenCount(usage.input_tokens), completionTokens: null, totalTokens: null, partial: true };
    }
    if (data.type === "message_delta" && data.usage) {
      return { promptTokens: null, completionTokens: tokenCount(data.usage.output_tokens), totalTokens: null, partial: true };
    }
    return null;
  }
  if (!data.usage) return null;
  return { ...normalizeUsage(id, data), cumulative: true };
}

function parseSseFrame(id, frame) {
  const dataLine = frame.split(/\r?\n/).find((line) => line.startsWith("data:"));
  if (!dataLine) return { text: "", toolDeltas: [] };
  const payload = dataLine.slice(5).trim();
  if (!payload || payload === "[DONE]") return { text: "", toolDeltas: [] };
  let data;
  try { data = JSON.parse(payload); } catch { return { text: "", toolDeltas: [] }; }
  const provider = PROVIDERS[id];
  const usage = streamUsage(id, data);
  const withUsage = (frame) => (usage ? { ...frame, usage } : frame);
  if (provider.protocol === "gemini-generate-content") {
    const parts = data?.candidates?.[0]?.content?.parts || [];
    return withUsage({ text: parts.map((part) => part.text || "").join(""), toolDeltas: parts.filter((part) => part.functionCall).map((part) => ({ id: "", name: part.functionCall.name, arguments: part.functionCall.args })) });
  }
  if (provider.protocol === "anthropic-messages") {
    if (data.type === "content_block_start" && data.content_block?.type === "tool_use") return { text: "", toolDeltas: [{ id: data.content_block.id, index: data.index, name: data.content_block.name, arguments: "" }] };
    if (data.type === "content_block_delta" && data.delta?.type === "text_delta") return { text: data.delta.text || "", toolDeltas: [] };
    if (data.type === "content_block_delta" && data.delta?.type === "input_json_delta") return withUsage({ text: "", toolDeltas: [{ id: "", index: data.index, name: "", arguments: data.delta.partial_json || "" }] });
    return withUsage({ text: "", toolDeltas: [] });
  }
  const delta = data?.choices?.[0]?.delta || {};
  return withUsage({ text: typeof delta.content === "string" ? delta.content : "", toolDeltas: Array.isArray(delta.tool_calls) ? delta.tool_calls.map((call) => ({ id: call.id || "", index: call.index, name: call.function?.name || "", arguments: call.function?.arguments || "" })) : [] });
}

async function consumeSse(id, response, options = {}) {
  if (!response.body) throw Object.assign(new Error("انقطع تدفق المزود قبل وصول النتيجة."), { status: 502 });
  let buffer = "";
  let text = "";
  let usage = null;
  const tools = new Map();
  const decoder = new TextDecoder();
  const mergeUsage = (incoming) => {
    if (!incoming) return;
    if (!usage) usage = { promptTokens: null, completionTokens: null, totalTokens: null };
    if (incoming.cumulative) {
      if (incoming.promptTokens != null) usage.promptTokens = incoming.promptTokens;
      if (incoming.completionTokens != null) usage.completionTokens = incoming.completionTokens;
      if (incoming.totalTokens != null) usage.totalTokens = incoming.totalTokens;
      return;
    }
    if (incoming.promptTokens != null) usage.promptTokens = incoming.promptTokens;
    if (incoming.completionTokens != null) usage.completionTokens = incoming.completionTokens;
  };
  const consumeFrame = (frame) => {
    const result = parseSseFrame(id, frame);
    mergeUsage(result.usage);
    text += result.text;
    if (result.text && typeof options.onTextDelta === "function") options.onTextDelta(result.text);
    for (const delta of result.toolDeltas) {
      const key = String(delta.index ?? delta.id ?? delta.name ?? "tool-0");
      const item = tools.get(key) || { id: delta.id || "", name: "", arguments: "" };
      if (delta.id) item.id = delta.id;
      if (delta.name) item.name += delta.name;
      if (typeof delta.arguments === "string") item.arguments += delta.arguments;
      else if (delta.arguments && typeof delta.arguments === "object") item.arguments = JSON.stringify(delta.arguments);
      tools.set(key, item);
    }
  };
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() || "";
    for (const frame of frames) consumeFrame(frame);
  }
  buffer += decoder.decode();
  if (buffer.trim()) consumeFrame(buffer);
  if (usage && usage.totalTokens == null && usage.promptTokens != null && usage.completionTokens != null) {
    usage.totalTokens = usage.promptTokens + usage.completionTokens;
  }
  return { text: options.preserveText === true ? text : text.trim(), toolCalls: [...tools.values()].map((call) => normalizeToolCall(call.name, call.arguments, call.id)), finishReason: null, usage };
}

function safeProviderError(provider, status) {
  const error = new Error(status === 429
    ? "بلغ المزود حد الاستخدام الحالي. حاول لاحقًا أو اختر مزودًا آخر."
    : `تعذر على ${provider.label} إكمال الطلب. راجع إعداد الخادم أو حاول لاحقًا.`);
  error.status = status === 429 ? 429 : 502;
  return error;
}

function oversizedProviderResponse(maxBytes) {
  return Object.assign(new Error(`تجاوز رد المزود حد الحجم البالغ ${maxBytes} بايت؛ رُفضت النتيجة.`), { status: 502 });
}

async function readProviderJson(response, maxBytes = 0) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) return response.json().catch(() => ({}));
  const reader = response.body?.getReader?.();
  if (reader) {
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        totalBytes += chunk.length;
        if (totalBytes > maxBytes) {
          try { await reader.cancel(); } catch {}
          throw oversizedProviderResponse(maxBytes);
        }
        chunks.push(chunk);
      }
    } finally {
      try { reader.releaseLock(); } catch {}
    }
    try { return JSON.parse(Buffer.concat(chunks, totalBytes).toString("utf8")); }
    catch { return {}; }
  }
  if (typeof response.text === "function") {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) throw oversizedProviderResponse(maxBytes);
    try { return JSON.parse(text); } catch { return {}; }
  }
  const data = await response.json().catch(() => ({}));
  if (Buffer.byteLength(JSON.stringify(data) || "", "utf8") > maxBytes) throw oversizedProviderResponse(maxBytes);
  return data;
}

async function callProvider(id, options = {}) {
  const request = buildRequest(id, options);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new TypeError("Fetch API is unavailable.");
  const timeout = AbortSignal.timeout(options.timeoutMs || API_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const response = await fetchImpl(request.url, {
    method: "POST",
    headers: request.headers,
    body: JSON.stringify(request.body),
    signal,
  });
  if (!response.ok) {
    const providerError = safeProviderError(request.provider, response.status);
    providerError.message = `${providerError.message} [HTTP ${response.status}]`;
    throw providerError;
  }
  const preserveText = (options.structuredOutput != null && options.structuredOutput !== "off") || options.outputMode === "json";
  if (request.stream) return consumeSse(id, response, { onTextDelta: options.onTextDelta, preserveText });
  const data = await readProviderJson(response, options.maxResponseBytes);
  const result = normalizeResponse(id, data, { preserveText });
  if (!result.text && result.toolCalls.length === 0 && !preserveText) {
    throw Object.assign(new Error(`لم يُرجع ${request.provider.label} ردًا نصيًا. جرّب رسالة أخرى.`), { status: 502 });
  }
  return result;
}

module.exports = Object.freeze({
  PROVIDERS,
  PROVIDER_IDS,
  resolveProvider,
  providerStatus,
  buildRequest,
  normalizeResponse,
  parseSseFrame,
  normalizeUsage,
  callProvider,
  constants: Object.freeze({ API_TIMEOUT_MS }),
});
