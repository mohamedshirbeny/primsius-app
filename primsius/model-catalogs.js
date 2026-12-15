"use strict";
const ProviderConfig = require("./public/provider-config.js");
const PROVIDER_IDS = ProviderConfig.PROVIDER_IDS;
const CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CATALOG_PAGES = 5;
const MAX_CATALOG_MODELS = 1000;
const MAX_DISCOVERED_MODELS = 100;
const PROVIDER_ENDPOINTS = Object.freeze({
  gemini: "https://generativelanguage.googleapis.com/v1beta/models",
  openai: "https://api.openai.com/v1/models",
  anthropic: "https://api.anthropic.com/v1/models",
  groq: "https://api.groq.com/openai/v1/models",
  deepseek: "https://api.deepseek.com/models",
});
const cache = new Map();
const latestErrors = new Map();
function getDefinition(id) {
  return PROVIDER_IDS.includes(id) ? ProviderConfig.PROVIDERS[id] : null;
}
function safeModelId(value, providerId) {
  if (typeof value !== "string") return "";
  let id = value.trim();
  if (providerId === "gemini" && id.startsWith("models/")) id = id.slice("models/".length);
  if (!id || id.length > 120 || !/^[A-Za-z0-9._/-]+$/.test(id) || id.startsWith("/") || id.endsWith("/") || id.includes("..")) return "";
  if (id.split("/").some((part) => !part || part === "." || part === "..")) return "";
  return id;
}
function extractRawModels(id, data) {
  if (id === "gemini") return Array.isArray(data?.models) ? data.models : [];
  return Array.isArray(data?.data) ? data.data : [];
}
function extractModelId(id, item) {
  const raw = id === "gemini" ? item?.name : item?.id;
  return safeModelId(raw, id);
}
function isUsableCatalogEntry(id, item) {
  if (!item || typeof item !== "object") return false;
  if (id === "gemini") return Array.isArray(item.supportedGenerationMethods) && item.supportedGenerationMethods.includes("generateContent");
  if (id === "anthropic") return !item.lifecycle || item.lifecycle === "active";
  if (id === "groq") return item.active !== false;
  if (id === "openai") {
    if (!item.shutdown_date) return true;
    const shutdown = Date.parse(item.shutdown_date);
    return !Number.isFinite(shutdown) || shutdown > Date.now();
  }
  if (id === "deepseek") {
    const inputs = item.input_modalities;
    const outputs = item.output_modalities;
    return (!Array.isArray(inputs) || inputs.includes("text")) && (!Array.isArray(outputs) || outputs.includes("text"));
  }
  return false;
}
function displayNameFor(item, id) {
  const value = id === "gemini" ? item?.displayName : item?.display_name || item?.name;
  return typeof value === "string" && value.length <= 200 ? value : "";
}
function normalizedCapabilities(id, item, base) {
  const capabilities = { ...base };
  if (id === "anthropic" && item?.capabilities && typeof item.capabilities === "object") {
    const image = item.capabilities.image_input?.supported;
    const structured = item.capabilities.structured_outputs?.supported;
    if (typeof image === "boolean") capabilities.imageInput = image;
    if (typeof structured === "boolean") {
      capabilities.structuredOutput = structured ? "json_schema" : false;
      capabilities.structuredOutputModes = structured ? ["json_schema"] : [];
    }
  }
  if (id === "deepseek" && Array.isArray(item?.input_modalities)) {
    capabilities.imageInput = item.input_modalities.includes("image");
  }
  if (id === "gemini" && typeof item?.temperature === "number") {
    capabilities.temperature = true;
    capabilities.temperatureMin = 0;
    capabilities.temperatureMax = Number.isFinite(item.maxTemperature) ? item.maxTemperature : null;
  }
  return capabilities;
}
function normalizeCatalog(id, records) {
  const definition = getDefinition(id);
  const seen = new Set();
  const accepted = [];
  const known = [];
  const discovered = [];
  for (const item of records.slice(0, MAX_CATALOG_MODELS * MAX_CATALOG_PAGES)) {
    const modelId = extractModelId(id, item);
    if (!modelId || seen.has(modelId) || !isUsableCatalogEntry(id, item)) continue;
    seen.add(modelId);
    const displayName = displayNameFor(item, id);
    const knownCapabilities = definition.modelCapabilities[modelId];
    if (knownCapabilities) {
      const capabilities = normalizedCapabilities(id, item, knownCapabilities);
      known.push({ id: modelId, capabilities });
      accepted.push({ id: modelId, displayName });
    } else {
      discovered.push({ id: modelId, displayName });
    }
  }
  return {
    listedCount: seen.size,
    verifiedCount: known.length,
    unverifiedCount: discovered.length,
    models: known,
    discoveredModels: discovered.slice(0, MAX_DISCOVERED_MODELS),
  };
}
function buildAuthHeaders(id, apiKey) {
  if (id === "gemini") return { "x-goog-api-key": apiKey };
  if (id === "anthropic") return { "x-api-key": apiKey, "anthropic-version": "2023-06-01" };
  return { Authorization: `Bearer ${apiKey}` };
}
async function fetchCatalogPage(url, headers, fetchImpl, timeoutMs) {
  const response = await fetchImpl(url, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response?.ok) throw Object.assign(new Error("تعذر جلب كتالوج النماذج من المزود."), { status: response?.status === 429 ? 429 : 502 });
  try {
    return await response.json();
  } catch {
    throw Object.assign(new Error("أعاد المزود استجابة كتالوج غير صالحة."), { status: 502 });
  }
}
async function fetchCatalog(id, apiKey, fetchImpl, timeoutMs) {
  const endpoint = PROVIDER_ENDPOINTS[id];
  const headers = buildAuthHeaders(id, apiKey);
  const records = [];
  let cursor = "";
  for (let page = 0; page < MAX_CATALOG_PAGES && records.length < MAX_CATALOG_MODELS; page += 1) {
    const url = new URL(endpoint);
    if (id === "gemini") {
      url.searchParams.set("pageSize", "1000");
      if (cursor) url.searchParams.set("pageToken", cursor);
    } else if (id === "anthropic") {
      url.searchParams.set("limit", "1000");
      if (cursor) url.searchParams.set("after_id", cursor);
    }
    const data = await fetchCatalogPage(url.toString(), headers, fetchImpl, timeoutMs);
    records.push(...extractRawModels(id, data));
    if (id === "gemini" && typeof data?.nextPageToken === "string" && data.nextPageToken) cursor = data.nextPageToken;
    else if (id === "anthropic" && data?.has_more === true && typeof data.last_id === "string" && data.last_id) cursor = data.last_id;
    else break;
    if (page === MAX_CATALOG_PAGES - 1) break;
  }
  return normalizeCatalog(id, records);
}
function getProviderCatalog(id, options = {}) {
  const definition = getDefinition(id);
  if (!definition) throw Object.assign(new Error("مزود النماذج غير مدعوم."), { status: 404 });
  const env = options.env || process.env;
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const cached = cache.get(id);
  const isFresh = Boolean(cached && now - cached.refreshedAt >= 0 && now - cached.refreshedAt < CACHE_TTL_MS);
  const hasDynamicCatalog = definition.catalogMode === "dynamic" && isFresh;
  const models = hasDynamicCatalog ? cached.models : definition.models.map((model) => ({ id: model, capabilities: { ...definition.modelCapabilities[model] } }));
  const modelCapabilities = Object.fromEntries(models.map((model) => [model.id, { ...model.capabilities }]));
  const defaultCapabilities = modelCapabilities[definition.defaultModel] || { ...definition.capabilities };
  const discoveredModels = hasDynamicCatalog ? cached.discoveredModels : [];
  const source = hasDynamicCatalog ? "api" : "static";
  return {
    models: models.map((model) => model.id),
    modelCapabilities,
    capabilities: { ...defaultCapabilities },
    imageInput: defaultCapabilities.imageInput === true,
    discoveredModels: discoveredModels.map((model) => ({ ...model })),
    catalog: {
      mode: definition.catalogMode,
      source,
      refreshedAt: hasDynamicCatalog ? cached.refreshedAt : null,
      listedCount: hasDynamicCatalog ? cached.listedCount : definition.models.length,
      verifiedCount: models.length,
      unverifiedCount: hasDynamicCatalog ? cached.unverifiedCount : 0,
      cacheTtlMs: CACHE_TTL_MS,
      lastError: latestErrors.get(id) || "",
    },
    configured: Boolean(env[definition.keyName]),
  };
}
function providerStatus(env = process.env, now = Date.now()) {
  const base = require("./provider-adapters.js").providerStatus(env);
  return Object.fromEntries(PROVIDER_IDS.map((id) => {
    const catalog = getProviderCatalog(id, { env, now });
    return [id, { ...base[id], ...catalog }];
  }));
}
async function refreshProviderCatalog(id, options = {}) {
  const definition = getDefinition(id);
  if (!definition) throw Object.assign(new Error("مزود النماذج غير مدعوم."), { status: 404 });
  if (definition.catalogMode !== "dynamic") return getProviderCatalog(id, options);
  const env = options.env || process.env;
  const apiKey = env[definition.keyName];
  if (typeof apiKey !== "string" || !apiKey) {
    throw Object.assign(new Error(`لا يمكن تحديث قائمة ${definition.label} قبل إضافة مفتاح الخادم.`), { status: 503 });
  }
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new TypeError("Fetch API is unavailable.");
  try {
    const result = await fetchCatalog(id, apiKey, fetchImpl, options.timeoutMs || 10_000);
    const refreshedAt = Number.isFinite(options.now) ? options.now : Date.now();
    cache.set(id, { ...result, refreshedAt });
    latestErrors.delete(id);
    return getProviderCatalog(id, { env, now: refreshedAt });
  } catch (error) {
    latestErrors.set(id, "تعذر تحديث القائمة؛ سيبقى الخيار المحلي متاحًا.");
    throw Object.assign(new Error("تعذر تحديث كتالوج النماذج؛ القائمة المحلية لم تتغير."), { status: Number.isInteger(error?.status) ? error.status : 502 });
  }
}
function clearCache() {
  cache.clear();
  latestErrors.clear();
}
module.exports = Object.freeze({
  PROVIDER_ENDPOINTS,
  getProviderCatalog,
  providerStatus,
  refreshProviderCatalog,
  clearCache,
  constants: Object.freeze({ CACHE_TTL_MS, MAX_CATALOG_PAGES, MAX_CATALOG_MODELS, MAX_DISCOVERED_MODELS }),
});
