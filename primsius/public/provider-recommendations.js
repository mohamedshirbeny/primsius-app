"use strict";

(function registerProviderRecommendations(root, factory) {
  const moduleValue = factory();
  if (typeof module === "object" && module.exports) module.exports = moduleValue;
  if (root) root.PrimsiusProviderRecommendations = moduleValue;
})(typeof globalThis === "object" ? globalThis : this, () => {
  const TASKS = Object.freeze({
    image_input: Object.freeze({ id: "image_input", label: "تحليل صورة", description: "موديلات موثقة لقبول الصور ضمن المدخلات.", capability: "imageInput" }),
    native_tool_calls: Object.freeze({ id: "native_tool_calls", label: "استدعاء أدوات", description: "موديلات موثقة لاستدعاء الأدوات بصيغتها الأصلية.", capability: "nativeToolCalls" }),
    structured_output: Object.freeze({ id: "structured_output", label: "مخرجات منظمة", description: "موديلات موثقة لإخراج JSON؛ نوع الضمان يختلف حسب المزود.", capability: "structuredOutput" }),
  });

  function modelIds(providerId, entry, definition) {
    const candidates = Array.isArray(entry?.models) ? entry.models : definition?.models || [];
    return candidates.filter((model) => typeof model === "string" && model.length <= 120);
  }

  function capabilityFor(providerConfig, providerId, model, status) {
    const reviewed = providerConfig.PROVIDERS?.[providerId]?.modelCapabilities?.[model];
    if (!reviewed || typeof reviewed !== "object") return null;
    const fromStatus = status?.[providerId]?.modelCapabilities?.[model];
    return fromStatus && typeof fromStatus === "object" ? { ...reviewed, ...fromStatus } : { ...reviewed };
  }

  function matchReason(taskId, capabilities) {
    if (capabilities.streaming !== true) return null;
    if (taskId === "image_input" && capabilities.imageInput === true) {
      return { reason: "يدعم إدخال الصور حسب سجل القدرات المحلي المراجع.", mode: "إدخال الصور" };
    }
    if (taskId === "native_tool_calls" && capabilities.nativeToolCalls === true) {
      return { reason: "يدعم استدعاء الأدوات الأصلي. تنفيذ أدوات Primsius يظل خاضعًا لمراجعتك وموافقتك.", mode: "استدعاء أدوات أصلي" };
    }
    if (taskId === "structured_output" && capabilities.structuredOutput === "json_schema") {
      if (capabilities.structuredOutputWithStreaming === false) return null;
      return { reason: "يدعم المخرجات المنظمة بصيغة JSON Schema.", mode: "JSON Schema" };
    }
    if (taskId === "structured_output" && capabilities.structuredOutput === "json_object") {
      if (capabilities.structuredOutputWithStreaming === false) return null;
      return { reason: "يدعم وضع JSON Object؛ السجل لا يدعي تحققًا بمخطط JSON Schema.", mode: "JSON Object" };
    }
    return null;
  }

  function getRecommendations(taskId, status, selection, providerConfig) {
    const task = TASKS[taskId];
    if (!task || !providerConfig || typeof providerConfig.capabilitiesForModel !== "function") {
      return { task: task || null, options: [], excluded: [] };
    }
    const selected = selection && typeof selection === "object" ? selection : {};
    const options = [];
    const excluded = [];
    for (const providerId of providerConfig.PROVIDER_IDS) {
      const entry = status?.[providerId] || {};
      const definition = providerConfig.PROVIDERS[providerId];
      for (const model of modelIds(providerId, entry, definition)) {
        const capabilities = capabilityFor(providerConfig, providerId, model, status);
        if (!capabilities) continue;
        const match = matchReason(taskId, capabilities);
        if (match) {
          options.push({
            providerId,
            providerLabel: providerConfig.displayName(providerId),
            model,
            modelLabel: providerConfig.modelDisplayName(providerId, model),
            configured: entry.configured === true,
            current: selected.provider === providerId && selected.models?.[providerId] === model,
            capabilityMode: match.mode,
            reason: match.reason,
          });
        } else if (taskId === "structured_output" && capabilities.structuredOutput && capabilities.structuredOutputWithStreaming === false) {
          excluded.push({
            providerId,
            providerLabel: providerConfig.displayName(providerId),
            model,
            modelLabel: providerConfig.modelDisplayName(providerId, model),
            reason: "يستبعده هذا المسار لأن المحادثة المتدفقة الحالية لا تجمعه مع المخرجات المنظمة.",
          });
        }
      }
    }
    options.sort((a, b) => Number(b.current) - Number(a.current) || Number(b.configured) - Number(a.configured));
    return { task, options, excluded };
  }

  return Object.freeze({ TASKS, getRecommendations });
});
