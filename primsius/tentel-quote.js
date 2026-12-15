"use strict";

// Tentel quote generator.
//
// A few lines about the customer become a complete draft quote: the WE cost, the
// margin, the total, the validity period and the assumptions, rendered as an
// Arabic RTL PDF.
//
// The rule that shapes this file: it never invents a price. Until a real WE price
// list is supplied it runs on synthetic sample data that is labelled as sample on
// every line, and any missing input produces a "بيانات ناقصة" entry naming exactly
// what is missing. Nothing here sends anything; the output is a draft.

const path = require("node:path");
const { createReportRenderer } = require("./pdf-report.js");

const DEFAULT_VALIDITY_DAYS = 14;
const SAMPLE_NOTE = "أسعار تجريبية للعرض فقط — ليست قائمة أسعار WE الحقيقية";

// Synthetic sample price list. Every entry is marked sample and carries its own
// assumption so a reader cannot mistake it for a real cost.
const SAMPLE_PRICING = Object.freeze({
  sample: true,
  currency: "EGP",
  source: "synthetic-sample-data",
  items: {
    "landline-per-line": { label: "خط أرضي — لكل خط", unitCost: 180, unit: "خط/شهر", assumption: "سعر تجريبي لكل خط أرضي شهريًا" },
    "leased-2mb": { label: "خط مؤجر ٢ ميجابت", unitCost: 2400, unit: "خط/شهر", assumption: "سعر تجريبي للخط المؤجر ٢ ميجابت شهريًا" },
    "leased-10mb": { label: "خط مؤجر ١٠ ميجابت", unitCost: 7800, unit: "خط/شهر", assumption: "سعر تجريبي للخط المؤجر ١٠ ميجابت شهريًا" },
    "installation": { label: "تركيب وتوصيل", unitCost: 900, unit: "تركيب", assumption: "سعر تجريبي للتركيب لكل موقع" },
  },
});

function normalizeText(value) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
}

function toNumber(value) {
  const number = Number(String(value).replace(/,/g, ""));
  return Number.isFinite(number) ? number : null;
}

// Parses the short customer description. Anything it cannot read stays missing;
// nothing is defaulted into a price.
function parseRequest(input = {}) {
  const text = normalizeText(input.text || "");
  const request = {
    customer: normalizeText(input.customer),
    site: normalizeText(input.site),
    area: normalizeText(input.area),
    lines: toNumber(input.lines),
    lineType: normalizeText(input.lineType).toLowerCase(),
    marginPercent: toNumber(input.marginPercent),
    raw: text,
  };
  if (text) {
    const lines = /(\d{1,4})\s*(?:خط|خطوط|line|lines)/i.exec(text);
    if (request.lines == null && lines) request.lines = Number(lines[1]);
    if (!request.customer) {
      const customer = /(?:لشركة|لشركه|لعميل|عميل|customer)\s+([^\n،,]{2,60}?)(?=\s+في\s|\s+بـ|\s+ب\s|،|,|$)/i.exec(text)
        || /(?:لشركة|لشركه|لعميل|عميل|customer)\s+([^\n،,]{2,60})/i.exec(text);
      if (customer) request.customer = normalizeText(customer[1]);
    }
    if (request.marginPercent == null) {
      const margin = /هامش\s*(\d{1,3})\s*%?/i.exec(text);
      if (margin) request.marginPercent = Number(margin[1]);
    }
    if (!request.area) {
      const area = /(?:في|بـ|ب)\s*(القاهرة|الجيزة|الإسكندرية|الاسكندرية|العلمين|العاصمة الإدارية|العاصمه الاداريه|السادس من أكتوبر|اكتوبر|مدينة نصر|المعادي|الشيخ زايد|التجمع|المنصورة|أسيوط|اسيوط)/.exec(text);
      if (area) request.area = normalizeText(area[1]);
    }
    if (!request.lineType) {
      if (/مؤجر|leased|lease/i.test(text)) request.lineType = "leased";
      else if (/أرضي|ارضى|landline|أرضى/i.test(text)) request.lineType = "landline";
    }
    if (!request.site && /(موقع|site|فرع|مبنى)/i.test(text)) request.site = normalizeText(text.slice(0, 80));
  }
  return request;
}

function priceListFrom(options = {}) {
  if (options.pricing && typeof options.pricing === "object" && options.pricing.items) {
    return { sample: options.pricing.sample === true, currency: options.pricing.currency || "EGP", source: options.pricing.source || "supplied", items: options.pricing.items };
  }
  return SAMPLE_PRICING;
}

function buildQuote(input = {}, options = {}) {
  const request = parseRequest(input);
  const pricing = priceListFrom(options);
  const marginPercent = request.marginPercent ?? toNumber(input.marginPercent ?? options.marginPercent);
  const missing = [];

  if (!request.customer) missing.push("اسم العميل");
  if (!request.area) missing.push("المنطقة");
  if (request.lines == null) missing.push("عدد الخطوط");
  if (!request.lineType) missing.push("نوع الخط (أرضي أم مؤجر)");
  if (marginPercent == null) missing.push("نسبة الهامش");

  const items = [];
  let unitCostTotal = 0;
  if (request.lineType && request.lines != null) {
    const key = request.lineType === "leased"
      ? (request.lines >= 5 ? "leased-10mb" : "leased-2mb")
      : "landline-per-line";
    const item = pricing.items[key];
    if (!item) missing.push(`سعر البند ${key}`);
    else {
      const cost = item.unitCost * request.lines;
      unitCostTotal += cost;
      items.push({ key, label: item.label, quantity: request.lines, unitCost: item.unitCost, total: cost, unit: item.unit, assumption: item.assumption });
    }
    const install = pricing.items.installation;
    if (install) {
      unitCostTotal += install.unitCost;
      items.push({ key: "installation", label: install.label, quantity: 1, unitCost: install.unitCost, total: install.unitCost, unit: install.unit, assumption: install.assumption });
    }
  }

  const total = marginPercent == null ? null : Math.round(unitCostTotal * (1 + marginPercent / 100) * 100) / 100;
  const marginValue = total == null ? null : Math.round((total - unitCostTotal) * 100) / 100;
  const validityDays = Number.isSafeInteger(input.validityDays) && input.validityDays > 0 ? input.validityDays : DEFAULT_VALIDITY_DAYS;

  return {
    kind: "tentel-quote-draft",
    status: "draft",
    customer: request.customer || null,
    site: request.site || null,
    area: request.area || null,
    lines: request.lines,
    lineType: request.lineType || null,
    items,
    unitCostTotal: Math.round(unitCostTotal * 100) / 100,
    marginPercent: marginPercent == null ? null : marginPercent,
    marginValue,
    total,
    currency: pricing.currency,
    validityDays,
    sample: pricing.sample === true,
    pricingSource: pricing.source,
    missing,
    assumptions: [
      ...items.map((item) => item.assumption),
      "الأسعار شهرية ولا تشمل الضريبة.",
      "لا يشمل العرض أي أعمال مدنية أو تمديدات داخلية.",
      pricing.sample ? SAMPLE_NOTE : "الأسعار مأخوذة من القائمة الموردة.",
    ],
    generatedAt: new Date(Number.isFinite(options.now) ? options.now : Date.now()).toISOString().slice(0, 10),
  };
}

// The quote as a report the PDF renderer already knows how to draw.
function quoteToReport(quote) {
  const money = (value) => (value == null ? "—" : `${Number(value).toLocaleString("en-US")} ${quote.currency}`);
  const sections = [
    {
      heading: "بيانات العميل",
      paragraphs: [
        `العميل: ${quote.customer || "—"}`,
        `الموقع: ${quote.site || "—"}`,
        `المنطقة: ${quote.area || "—"}`,
        `نوع الخط: ${quote.lineType === "leased" ? "خط مؤجر" : quote.lineType === "landline" ? "خط أرضي" : "—"} · العدد: ${quote.lines == null ? "—" : quote.lines}`,
      ],
    },
  ];
  if (quote.missing.length) {
    sections.push({
      heading: "بيانات ناقصة",
      paragraphs: [`لم يُحسب سعر نهائي. المطلوب: ${quote.missing.join("، ")}.`],
    });
  }
  sections.push({
    heading: "البنود",
    table: {
      columns: [
        { header: "البند", width: 3 },
        { header: "الكمية", width: 1 },
        { header: "سعر الوحدة", width: 1.5 },
        { header: "الإجمالي", width: 1.5 },
      ],
      rows: quote.items.length
        ? quote.items.map((item) => [item.label, String(item.quantity), money(item.unitCost), money(item.total)])
        : [["لا بنود قابلة للتسعير", "—", "—", "—"]],
    },
  });
  sections.push({
    heading: "الإجمالي",
    table: {
      columns: [{ header: "البند", width: 3 }, { header: "القيمة", width: 2 }],
      rows: [
        ["تكلفة WE", money(quote.unitCostTotal)],
        [`الهامش (${quote.marginPercent == null ? "—" : `${quote.marginPercent}%`})`, money(quote.marginValue)],
        ["الإجمالي قبل الضريبة", money(quote.total)],
      ],
    },
  });
  sections.push({
    heading: "الافتراضات والصلاحية",
    paragraphs: [
      ...quote.assumptions,
      `صلاحية العرض: ${quote.validityDays} يومًا من تاريخ الإصدار.`,
      "هذا عرض مبدئي للمراجعة فقط، ولا يُعد التزامًا تعاقديًا قبل التأكيد الكتابي.",
    ],
  });
  return {
    title: `عرض سعر Tentel${quote.customer ? ` — ${quote.customer}` : ""}`,
    subtitle: quote.sample ? `${SAMPLE_NOTE} · مسودة للمراجعة` : "مسودة للمراجعة",
    generatedAt: quote.generatedAt,
    sections,
    sources: quote.sample ? [] : [{ title: "قائمة أسعار WE", url: quote.pricingSource }],
  };
}

function renderQuotePdf(quote, options = {}) {
  const renderer = options.renderer || createReportRenderer(options.rendererOptions);
  return renderer.render(quoteToReport(quote));
}

module.exports = Object.freeze({ buildQuote, parseRequest, quoteToReport, renderQuotePdf, SAMPLE_PRICING, SAMPLE_NOTE });
