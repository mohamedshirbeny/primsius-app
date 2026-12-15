"use strict";

// Tentel prospect list.
//
// The list is assembled from rows a research run actually read on public pages;
// this module does not fetch anything itself and does not scrape behind a login.
// Every row must carry the URL it came from and the date it was read, and a phone
// number is kept only when that same page published it. A row without a source is
// dropped, not repaired.

const { createResearchMemory } = require("./research-memory.js");

const MAX_ROWS = 200;
const MAX_TEXT = 160;

function normalize(value) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
}

function isHttpUrl(value) {
  try {
    const parsed = new URL(String(value));
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch { return false; }
}

function validateRow(row, index) {
  const problems = [];
  if (!row || typeof row !== "object" || Array.isArray(row)) return { problems: [`صف ${index + 1} غير صالح`] };
  const name = normalize(row.name);
  const address = normalize(row.address);
  const need = normalize(row.expectedNeed);
  const sourceUrl = normalize(row.sourceUrl);
  const readAt = normalize(row.readAt);
  if (!name) problems.push(`صف ${index + 1}: الاسم مفقود`);
  if (!isHttpUrl(sourceUrl)) problems.push(`صف ${index + 1}: لا مصدر عام صالح`);
  if (!readAt || !Number.isFinite(Date.parse(readAt))) problems.push(`صف ${index + 1}: تاريخ القراءة مفقود`);
  // A phone number is only acceptable when the same page that named the company
  // published it. Otherwise the cell stays empty.
  const phone = normalize(row.phone);
  const phoneSource = normalize(row.phoneSourceUrl);
  const phoneAllowed = Boolean(phone) && phoneSource === sourceUrl && isHttpUrl(phoneSource);
  if (problems.length) return { problems };
  return {
    problems,
    row: {
      name: name.slice(0, MAX_TEXT),
      address: address.slice(0, MAX_TEXT),
      area: normalize(row.area).slice(0, MAX_TEXT),
      expectedNeed: need.slice(0, MAX_TEXT),
      phone: phoneAllowed ? phone.slice(0, 40) : "",
      phoneNote: phone && !phoneAllowed ? "لم يُنشر على الصفحة نفسها" : "",
      sourceUrl,
      sourceTitle: normalize(row.sourceTitle).slice(0, MAX_TEXT),
      readAt: new Date(readAt).toISOString().slice(0, 10),
    },
  };
}

function buildProspectList(input = {}, options = {}) {
  const rows = Array.isArray(input.rows) ? input.rows.slice(0, MAX_ROWS) : [];
  const accepted = [];
  const rejected = [];
  rows.forEach((row, index) => {
    const { problems, row: clean } = validateRow(row, index);
    if (problems.length) rejected.push(...problems);
    else accepted.push(clean);
  });
  const memory = options.memory || (options.storePath ? createResearchMemory({ storePath: options.storePath }) : null);
  const stored = [];
  if (memory) {
    for (const row of accepted) {
      try {
        memory.record({
          topic: "قايمة عملاء Tentel",
          key: row.name,
          value: row.expectedNeed || row.address || row.name,
          unit: "",
          kind: "statement",
          sourceUrl: row.sourceUrl,
          sourceTitle: row.sourceTitle,
          readAt: row.readAt,
        });
        stored.push(row.name);
      } catch { /* a row that cannot be stored is still returned in the list */ }
    }
  }
  return {
    kind: "tentel-prospect-list",
    rows: accepted,
    rejected,
    stored: stored.length,
    note: "كل صف يحمل مصدره وتاريخ قراءته. الأرقام تظهر فقط إن نشرتها الصفحة نفسها، والخلايا غير المنشورة تُترك فارغة.",
  };
}

function prospectsToReport(list, options = {}) {
  return {
    title: "قايمة عملاء Tentel المحتملين",
    subtitle: `${list.rows.length} جهة · مصادر عامة فقط`,
    generatedAt: new Date(Number.isFinite(options.now) ? options.now : Date.now()).toISOString().slice(0, 10),
    sections: [
      {
        heading: "القايمة",
        table: {
          columns: [
            { header: "الجهة", width: 2.4 },
            { header: "العنوان", width: 2.6 },
            { header: "الاحتياج المتوقع", width: 2.4 },
            { header: "الهاتف", width: 1.4 },
            { header: "المصدر", width: 2.2 },
            { header: "تاريخ القراءة", width: 1.2 },
          ],
          rows: list.rows.length
            ? list.rows.map((row) => [row.name, row.address || "—", row.expectedNeed || "—", row.phone || "—", row.sourceUrl, row.readAt])
            : [["لا صفوف موثقة", "—", "—", "—", "—", "—"]],
        },
      },
      ...(list.rejected.length ? [{ heading: "صفوف لم تُقبل", paragraphs: list.rejected }] : []),
    ],
    sources: list.rows.map((row) => ({ title: row.name, url: row.sourceUrl, readAt: row.readAt })),
  };
}

module.exports = Object.freeze({ buildProspectList, prospectsToReport, validateRow });
