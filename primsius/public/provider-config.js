"use strict";

(function registerProviderConfig(root, factory) {
  const config = factory();
  if (typeof module === "object" && module.exports) module.exports = config;
  if (root) root.PrimsiusProviderConfig = config;
})(typeof globalThis === "object" ? globalThis : this, () => {
  const STRUCTURED_OUTPUT_MODES = Object.freeze(["json_schema", "json_object"]);
  const MAX_STRUCTURED_SCHEMA_CHARS = 16_384;
  const MAX_STRUCTURED_SCHEMA_DEPTH = 12;
  const MAX_STRUCTURED_SCHEMA_NODES = 256;
  const MAX_STRUCTURED_OUTPUT_CHARS = 65_536;
  const MAX_STRUCTURED_OUTPUT_DEPTH = 32;
  const MAX_STRUCTURED_OUTPUT_NODES = 10_000;
  const MAX_STRUCTURED_VALIDATION_ERRORS = 20;
  const STRUCTURED_SCHEMA_KEYWORDS = Object.freeze([
    "type", "properties", "required", "additionalProperties", "items", "enum", "const",
    "minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties",
  ]);
  const STRUCTURED_SCHEMA_KEYWORD_HELP = STRUCTURED_SCHEMA_KEYWORDS.join(", ");
  const SCHEMA_TYPES = Object.freeze(["object", "array", "string", "number", "integer", "boolean", "null"]);
  const definitions = {
    gemini: {
      id: "gemini", shortLabel: "Gemini", label: "Gemini API", keyName: "GEMINI_API_KEY",
      defaultModel: "gemini-flash-lite-latest", modelLabel: "Gemini Flash-Lite (latest)", catalogMode: "dynamic",
      capabilities: { text: true, imageInput: true, streaming: true, nativeToolCalls: true, structuredOutput: "json_schema", structuredOutputModes: ["json_schema"], temperature: true },
    },
    openai: {
      id: "openai", shortLabel: "OpenAI", label: "OpenAI API", keyName: "OPENAI_API_KEY",
      defaultModel: "gpt-5.4-mini", modelLabel: "GPT-5.4 mini", catalogMode: "dynamic",
      capabilities: { text: true, imageInput: true, streaming: true, nativeToolCalls: true, structuredOutput: "json_schema", structuredOutputModes: ["json_schema", "json_object"], temperature: false },
    },
    anthropic: {
      id: "anthropic", shortLabel: "Claude", label: "Anthropic Claude API", keyName: "ANTHROPIC_API_KEY",
      defaultModel: "claude-sonnet-5-5", modelLabel: "Claude Sonnet 5.5", catalogMode: "dynamic",
      capabilities: { text: true, imageInput: true, streaming: true, nativeToolCalls: true, structuredOutput: "json_schema", structuredOutputModes: ["json_schema"], temperature: false },
    },
    groq: {
      id: "groq", shortLabel: "Groq", label: "Groq API", keyName: "GROQ_API_KEY",
      defaultModel: "llama-3.3-70b-versatile", modelLabel: "Llama 3.3 70B Versatile", catalogMode: "dynamic",
      capabilities: { text: true, imageInput: false, streaming: true, nativeToolCalls: true, structuredOutput: "json_object", structuredOutputModes: ["json_object"], temperature: true, structuredOutputWithStreaming: false, structuredOutputWithTools: false },
    },
    deepseek: {
      id: "deepseek", shortLabel: "DeepSeek", label: "DeepSeek API", keyName: "DEEPSEEK_API_KEY",
      defaultModel: "deepseek-flash", modelLabel: "DeepSeek Flash", catalogMode: "dynamic",
      capabilities: { text: true, imageInput: true, streaming: true, nativeToolCalls: true, structuredOutput: "json_object", structuredOutputModes: ["json_object"], temperature: true },
    },
    glm: {
      id: "glm", shortLabel: "GLM (Z.ai)", label: "Z.AI / GLM API", keyName: "GLM_API_KEY",
      defaultModel: "glm-5.4", modelLabel: "GLM-5.4", catalogMode: "static",
      capabilities: { text: true, imageInput: true, streaming: true, nativeToolCalls: true, structuredOutput: "json_object", structuredOutputModes: ["json_object"], temperature: true },
    },
  };
  const ids = Object.freeze(Object.keys(definitions));
  for (const definition of Object.values(definitions)) {
    definition.models = Object.freeze([definition.defaultModel]);
    definition.modelCapabilities = Object.freeze({ [definition.defaultModel]: Object.freeze({
      ...definition.capabilities,
      structuredOutputModes: Object.freeze([...definition.capabilities.structuredOutputModes]),
    }) });
    definition.capabilities = Object.freeze({
      ...definition.capabilities,
      structuredOutputModes: Object.freeze([...definition.capabilities.structuredOutputModes]),
    });
    Object.freeze(definition);
  }
  Object.freeze(definitions);

  function defaults() {
    return Object.fromEntries(ids.map((id) => [id, definitions[id].defaultModel]));
  }

  function initialStatus() {
    return Object.fromEntries(ids.map((id) => {
      const definition = definitions[id];
      return [id, {
        label: definition.label,
        configured: false,
        keyName: definition.keyName,
        defaultModel: definition.defaultModel,
        models: [...definition.models],
        modelCapabilities: Object.fromEntries(Object.entries(definition.modelCapabilities).map(([model, capabilities]) => [model, { ...capabilities, structuredOutputModes: [...capabilities.structuredOutputModes] }])),
        imageInput: definition.capabilities.imageInput,
        protocol: "",
        capabilities: { ...definition.capabilities, structuredOutputModes: [...definition.capabilities.structuredOutputModes] },
        catalog: { mode: definition.catalogMode, source: "static", refreshedAt: null, listedCount: definition.models.length, verifiedCount: definition.models.length, unverifiedCount: 0 },
        discoveredModels: [],
      }];
    }));
  }

  function normalizeProviderId(value, fallback = "gemini") {
    return ids.includes(value) ? value : (ids.includes(fallback) ? fallback : ids[0]);
  }

  function capabilitiesForModel(id, model, status = null) {
    const providerId = normalizeProviderId(id);
    const statusEntry = status && status[providerId];
    const fromStatus = statusEntry?.modelCapabilities && statusEntry.modelCapabilities[model];
    const capabilities = fromStatus || definitions[providerId].modelCapabilities[model];
    return capabilities && typeof capabilities === "object" ? { ...capabilities } : null;
  }

  function structuredOutputModesFor(capabilities) {
    if (!capabilities || typeof capabilities !== "object" || capabilities.structuredOutput === false) return [];
    const declared = Array.isArray(capabilities.structuredOutputModes)
      ? capabilities.structuredOutputModes
      : [capabilities.structuredOutput];
    return [...new Set(declared.filter((mode) => STRUCTURED_OUTPUT_MODES.includes(mode)))];
  }

  function supportsStructuredOutputMode(capabilities, mode) {
    return STRUCTURED_OUTPUT_MODES.includes(mode) && structuredOutputModesFor(capabilities).includes(mode);
  }

  function isRecord(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === null
      || (Object.getPrototypeOf(prototype) === null && Object.prototype.toString.call(value) === "[object Object]");
  }

  function schemaPath(path, key) {
    const safeKey = typeof key === "string" && key.length > 120 ? `${key.slice(0, 120)}…` : key;
    return `${path}[${JSON.stringify(safeKey)}]`;
  }

  function matchesSchemaType(value, type) {
    if (type === "object") return isRecord(value);
    if (type === "array") return Array.isArray(value);
    if (type === "string") return typeof value === "string";
    if (type === "number") return typeof value === "number" && Number.isFinite(value);
    if (type === "integer") return typeof value === "number" && Number.isInteger(value);
    if (type === "boolean") return typeof value === "boolean";
    return type === "null" && value === null;
  }

  function validateSchemaNode(schema, path, depth, state) {
    if (!isRecord(schema)) return `${path} يجب أن يكون كائن مخطط JSON Schema.`;
    state.nodes += 1;
    if (depth > MAX_STRUCTURED_SCHEMA_DEPTH) return `تجاوز مخطط JSON Schema حد العمق ${MAX_STRUCTURED_SCHEMA_DEPTH}.`;
    if (state.nodes > MAX_STRUCTURED_SCHEMA_NODES) return `تجاوز مخطط JSON Schema حد ${MAX_STRUCTURED_SCHEMA_NODES} عقدة.`;

    const supported = new Set(STRUCTURED_SCHEMA_KEYWORDS);
    for (const key of Object.keys(schema)) {
      if (!supported.has(key)) {
        return `مفردة JSON Schema غير مدعومة عند ${schemaPath(path, key)}؛ المفردات المدعومة: ${STRUCTURED_SCHEMA_KEYWORD_HELP}.`;
      }
    }
    if (typeof schema.type !== "string" || !SCHEMA_TYPES.includes(schema.type)) {
      return `${path}.type يجب أن يكون نوعًا واحدًا من: ${SCHEMA_TYPES.join(", ")}.`;
    }
    const type = schema.type;
    const typeKeywords = {
      object: ["properties", "required", "additionalProperties", "minProperties", "maxProperties"],
      array: ["items", "minItems", "maxItems"],
      string: ["minLength", "maxLength"],
      number: ["minimum", "maximum"],
      integer: ["minimum", "maximum"],
      boolean: [],
      null: [],
    }[type];
    for (const key of Object.keys(schema)) {
      if (!["type", "enum", "const", ...typeKeywords].includes(key)) {
        return `${path}.${key} لا ينطبق على type: ${type} في المجموعة المدعومة.`;
      }
    }

    if (Object.hasOwn(schema, "enum")) {
      if (!Array.isArray(schema.enum) || schema.enum.length < 1 || schema.enum.length > 64) {
        return `${path}.enum يجب أن تكون مصفوفة من قيمة واحدة إلى 64 قيمة.`;
      }
      if (schema.enum.some((value) => !matchesSchemaType(value, type))) return `${path}.enum تحتوي قيمة لا تطابق type: ${type}.`;
    }
    if (Object.hasOwn(schema, "const") && !matchesSchemaType(schema.const, type)) {
      return `${path}.const يجب أن تطابق type: ${type}.`;
    }

    const rangeKeywords = type === "number" || type === "integer"
      ? ["minimum", "maximum"]
      : type === "string" ? ["minLength", "maxLength"]
        : type === "array" ? ["minItems", "maxItems"]
          : type === "object" ? ["minProperties", "maxProperties"] : [];
    for (const key of rangeKeywords) {
      if (!Object.hasOwn(schema, key)) continue;
      const value = schema[key];
      const numeric = type === "number" || type === "integer";
      const valid = numeric ? typeof value === "number" && Number.isFinite(value)
        : Number.isInteger(value) && value >= 0 && value <= MAX_STRUCTURED_OUTPUT_CHARS;
      if (!valid) return `${path}.${key} ${numeric ? "يجب أن يكون رقمًا محدودًا" : `يجب أن يكون عددًا صحيحًا بين 0 و${MAX_STRUCTURED_OUTPUT_CHARS}`} في المجموعة المدعومة.`;
    }
    for (const [minimum, maximum] of [["minimum", "maximum"], ["minLength", "maxLength"], ["minItems", "maxItems"], ["minProperties", "maxProperties"]]) {
      if (Object.hasOwn(schema, minimum) && Object.hasOwn(schema, maximum) && schema[minimum] > schema[maximum]) {
        return `${path}.${minimum} لا يجوز أن يتجاوز ${maximum}.`;
      }
    }

    if (type === "object") {
      if (Object.hasOwn(schema, "additionalProperties") && typeof schema.additionalProperties !== "boolean") {
        return `${path}.additionalProperties يقبل true أو false فقط في المجموعة المدعومة.`;
      }
      if (Object.hasOwn(schema, "properties")) {
        if (!isRecord(schema.properties)) return `${path}.properties يجب أن يكون كائنًا.`;
        const propertyNames = Object.keys(schema.properties);
        if (propertyNames.length > 64 || propertyNames.some((key) => key.length > 120)) return `${path}.properties يتجاوز حد 64 خاصية أو 120 حرفًا للاسم.`;
        for (const key of propertyNames) {
          const error = validateSchemaNode(schema.properties[key], schemaPath(`${path}.properties`, key), depth + 1, state);
          if (error) return error;
        }
      }
      if (Object.hasOwn(schema, "required")) {
        if (!Array.isArray(schema.required) || schema.required.length > 64
          || schema.required.some((key) => typeof key !== "string")
          || new Set(schema.required).size !== schema.required.length) {
          return `${path}.required يجب أن تكون قائمة أسماء فريدة لا تتجاوز 64 اسمًا.`;
        }
        if (schema.required.some((key) => !Object.hasOwn(schema.properties || {}, key))) {
          return `${path}.required لا يجوز أن تسمي خاصية غير موجودة في properties.`;
        }
      }
    }
    if (type === "array" && Object.hasOwn(schema, "items")) {
      const error = validateSchemaNode(schema.items, `${path}.items`, depth + 1, state);
      if (error) return error;
    }
    return "";
  }

  function validateStructuredSchema(schema) {
    if (!schema || typeof schema !== "object" || Array.isArray(schema) || schema.type !== "object") {
      return "يجب أن يكون جذر مخطط JSON Schema كائنًا (type: object).";
    }
    let serialized;
    try { serialized = JSON.stringify(schema); }
    catch { return "تعذر تسلسل مخطط JSON Schema؛ راجع بنيته."; }
    if (typeof serialized !== "string" || serialized.length > MAX_STRUCTURED_SCHEMA_CHARS) {
      return `يجب ألا يتجاوز مخطط JSON Schema ${MAX_STRUCTURED_SCHEMA_CHARS.toLocaleString("en-US")} حرفًا.`;
    }
    return validateSchemaNode(schema, "$", 0, { nodes: 0 });
  }

  function addValidationError(state, message) {
    if (state.errors.length < MAX_STRUCTURED_VALIDATION_ERRORS - 1) state.errors.push(message);
    else if (state.errors.length === MAX_STRUCTURED_VALIDATION_ERRORS - 1) state.errors.push("توجد أخطاء إضافية لم تُعرض.");
  }

  function sameJsonValue(left, right) {
    if (left === right) return true;
    if (!left || !right || typeof left !== "object" || typeof right !== "object" || Array.isArray(left) !== Array.isArray(right)) return false;
    if (Array.isArray(left)) return left.length === right.length && left.every((item, index) => sameJsonValue(item, right[index]));
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    return leftKeys.length === rightKeys.length
      && leftKeys.every((key, index) => key === rightKeys[index] && sameJsonValue(left[key], right[key]));
  }

  function validateValue(value, schema, path, state, depth) {
    if (state.errors.length >= MAX_STRUCTURED_VALIDATION_ERRORS) return;
    if (depth > MAX_STRUCTURED_OUTPUT_DEPTH) {
      addValidationError(state, `${path} تجاوز حد عمق الرد ${MAX_STRUCTURED_OUTPUT_DEPTH}.`);
      return;
    }
    state.nodes += 1;
    if (state.nodes > MAX_STRUCTURED_OUTPUT_NODES) {
      addValidationError(state, `تجاوز الرد حد ${MAX_STRUCTURED_OUTPUT_NODES} عقدة للتحقق المحلي.`);
      return;
    }
    if (!matchesSchemaType(value, schema.type)) {
      addValidationError(state, `${path} يجب أن يكون من النوع ${schema.type}.`);
      return;
    }
    if (Object.hasOwn(schema, "const") && !sameJsonValue(value, schema.const)) addValidationError(state, `${path} لا يطابق const.`);
    if (Array.isArray(schema.enum) && !schema.enum.some((item) => sameJsonValue(value, item))) addValidationError(state, `${path} لا يطابق أي قيمة في enum.`);

    if (schema.type === "string") {
      const length = Array.from(value).length;
      if (Number.isInteger(schema.minLength) && length < schema.minLength) addValidationError(state, `${path} أقصر من minLength (${schema.minLength}).`);
      if (Number.isInteger(schema.maxLength) && length > schema.maxLength) addValidationError(state, `${path} أطول من maxLength (${schema.maxLength}).`);
    } else if (schema.type === "number" || schema.type === "integer") {
      if (typeof schema.minimum === "number" && value < schema.minimum) addValidationError(state, `${path} أصغر من minimum (${schema.minimum}).`);
      if (typeof schema.maximum === "number" && value > schema.maximum) addValidationError(state, `${path} أكبر من maximum (${schema.maximum}).`);
    } else if (schema.type === "array") {
      if (Number.isInteger(schema.minItems) && value.length < schema.minItems) addValidationError(state, `${path} يحتوي عناصر أقل من minItems (${schema.minItems}).`);
      if (Number.isInteger(schema.maxItems) && value.length > schema.maxItems) addValidationError(state, `${path} يحتوي عناصر أكثر من maxItems (${schema.maxItems}).`);
      if (schema.items) value.forEach((item, index) => validateValue(item, schema.items, `${path}[${index}]`, state, depth + 1));
    } else if (schema.type === "object") {
      const keys = Object.keys(value);
      if (Number.isInteger(schema.minProperties) && keys.length < schema.minProperties) addValidationError(state, `${path} يحتوي خصائص أقل من minProperties (${schema.minProperties}).`);
      if (Number.isInteger(schema.maxProperties) && keys.length > schema.maxProperties) addValidationError(state, `${path} يحتوي خصائص أكثر من maxProperties (${schema.maxProperties}).`);
      for (const key of schema.required || []) if (!Object.hasOwn(value, key)) addValidationError(state, `${schemaPath(path, key)} خاصية مطلوبة.`);
      for (const key of keys) {
        if (Object.hasOwn(schema.properties || {}, key)) validateValue(value[key], schema.properties[key], schemaPath(path, key), state, depth + 1);
        else if (schema.additionalProperties === false) addValidationError(state, `${schemaPath(path, key)} خاصية إضافية غير مسموح بها.`);
      }
    }
  }

  function validateStructuredOutputResponse(mode, schema, text) {
    if (!STRUCTURED_OUTPUT_MODES.includes(mode)) return { valid: true, message: "", errors: [] };
    if (typeof text !== "string") return { valid: false, message: "لم يُرجع المزود نصًا للتحقق.", errors: ["لم يُرجع المزود نصًا للتحقق."] };
    if (text.length > MAX_STRUCTURED_OUTPUT_CHARS) {
      const message = `تجاوز رد المزود حد ${MAX_STRUCTURED_OUTPUT_CHARS.toLocaleString("en-US")} حرفًا للتحقق المحلي؛ احتُفظ بالنص كما وصل.`;
      return { valid: false, message, errors: [message] };
    }
    let value;
    try { value = JSON.parse(text); }
    catch (error) {
      const detail = typeof error?.message === "string" ? ` ${error.message.slice(0, 180)}` : "";
      const message = `رد المزود ليس JSON صالحًا.${detail}`;
      return { valid: false, message, errors: [message] };
    }
    if (!isRecord(value)) {
      const message = "يجب أن يكون جذر رد JSON كائنًا.";
      return { valid: false, message, errors: [message] };
    }
    if (mode === "json_object") return { valid: true, message: "", errors: [] };
    const schemaError = validateStructuredSchema(schema);
    if (schemaError) return { valid: false, message: `تعذر التحقق من JSON Schema: ${schemaError}`, errors: [schemaError] };
    const state = { errors: [], nodes: 0 };
    validateValue(value, schema, "$", state, 0);
    const message = state.errors.length ? `فشل التحقق من JSON Schema: ${state.errors.join(" ")}` : "";
    return { valid: state.errors.length === 0, message, errors: state.errors };
  }

  function normalizeStructuredOutput(value) {
    const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    const mode = source.mode === "off" || STRUCTURED_OUTPUT_MODES.includes(source.mode)
      ? source.mode
      : typeof source.mode === "string" ? source.mode : "off";
    return {
      mode,
      schemaText: typeof source.schemaText === "string" ? source.schemaText : "",
    };
  }

  function normalizeModels(value, status = initialStatus()) {
    const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    return Object.fromEntries(ids.map((id) => {
      const statusEntry = status[id] || {};
      const candidates = Array.isArray(statusEntry.models) ? statusEntry.models : [...definitions[id].models];
      const available = candidates.filter((model) => typeof model === "string" && model.length <= 120 && capabilitiesForModel(id, model, status));
      const fallback = available.includes(statusEntry.defaultModel) ? statusEntry.defaultModel : (available[0] || definitions[id].defaultModel);
      return [id, typeof source[id] === "string" && available.includes(source[id]) ? source[id] : fallback];
    }));
  }

  function displayName(id) {
    return definitions[normalizeProviderId(id)].shortLabel;
  }

  function modelDisplayName(id, model) {
    const definition = definitions[normalizeProviderId(id)];
    return model === definition.defaultModel ? definition.modelLabel : String(model || definition.defaultModel);
  }

  return Object.freeze({
    PROVIDER_IDS: ids,
    PROVIDERS: definitions,
    STRUCTURED_OUTPUT_MODES,
    MAX_STRUCTURED_SCHEMA_CHARS,
    MAX_STRUCTURED_OUTPUT_CHARS,
    STRUCTURED_SCHEMA_KEYWORDS,
    defaults,
    initialStatus,
    normalizeProviderId,
    normalizeModels,
    normalizeStructuredOutput,
    validateStructuredSchema,
    validateStructuredOutputResponse,
    capabilitiesForModel,
    structuredOutputModesFor,
    supportsStructuredOutputMode,
    displayName,
    modelDisplayName,
  });
});
