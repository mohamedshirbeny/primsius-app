"use strict";

// Token pricing for the usage ledger. The table is data, not code, and it ships
// empty on purpose: a wrong price is worse than no price. A call whose model has
// no entry is logged with costUsd = null and costSource = "unpriced", so the
// ledger never shows a number nobody can trace back to a provider page.

const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_FILE = path.join(__dirname, "pricing.json");

function normalizeEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  const input = Number(entry.inputPerMillion);
  const output = Number(entry.outputPerMillion);
  if (!Number.isFinite(input) || input < 0 || !Number.isFinite(output) || output < 0) return null;
  return {
    inputPerMillion: input,
    outputPerMillion: output,
    currency: typeof entry.currency === "string" ? entry.currency : "USD",
    source: typeof entry.source === "string" ? entry.source : "",
    checkedAt: typeof entry.checkedAt === "string" ? entry.checkedAt : "",
  };
}

function loadPricing(options = {}) {
  const file = path.resolve(options.filePath || process.env.PRIMSIUS_PRICING_FILE || DEFAULT_FILE);
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    return { file, models: new Map(), error: error.code === "ENOENT" ? "pricing_file_missing" : "pricing_file_unreadable" };
  }
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch { return { file, models: new Map(), error: "pricing_file_invalid_json" }; }
  const models = new Map();
  const table = parsed && typeof parsed.models === "object" && parsed.models ? parsed.models : {};
  for (const [id, entry] of Object.entries(table)) {
    const normalized = normalizeEntry(entry);
    if (normalized && typeof id === "string" && id.includes("/")) models.set(id, normalized);
  }
  return { file, models, error: null };
}

function computeCost(pricing, providerId, model, usage) {
  const key = `${providerId}/${model}`;
  const entry = pricing?.models?.get?.(key);
  if (!entry) return { costUsd: null, costSource: "unpriced", pricingSource: null };
  const prompt = Number.isSafeInteger(usage?.promptTokens) ? usage.promptTokens : null;
  const completion = Number.isSafeInteger(usage?.completionTokens) ? usage.completionTokens : null;
  if (prompt == null && completion == null) return { costUsd: null, costSource: "unpriced", pricingSource: entry.source || null };
  const cost = ((prompt || 0) * entry.inputPerMillion + (completion || 0) * entry.outputPerMillion) / 1_000_000;
  return { costUsd: Number(cost.toFixed(8)), costSource: entry.source ? `pricing:${entry.source}` : "pricing", pricingSource: entry.source || null };
}

module.exports = Object.freeze({ DEFAULT_FILE, loadPricing, computeCost });
