"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const Quote = require("../tentel-quote.js");
const Prospects = require("../prospects.js");
const Monitor = require("../price-monitor.js");
const Feasibility = require("../feasibility.js");

async function tempStore(t) {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), "primsius-business-"));
  t.after(() => fsp.rm(directory, { recursive: true, force: true }));
  return path.join(directory, "memory.json");
}

test("a quote from a short description carries cost, margin, total and validity", () => {
  const quote = Quote.buildQuote({ text: "عرض سعر لشركة النور في السادس من أكتوبر، 12 خط أرضي، هامش 18%" }, { now: Date.parse("2026-12-14T08:45:00Z") });
  assert.equal(quote.customer, "النور");
  assert.equal(quote.area, "السادس من أكتوبر");
  assert.equal(quote.lines, 12);
  assert.equal(quote.marginPercent, 18);
  assert.deepEqual(quote.missing, []);
  assert.equal(quote.unitCostTotal, 3060);
  assert.equal(quote.total, 3610.8);
  assert.equal(quote.marginValue, 550.8);
  assert.equal(quote.validityDays, 14);
  assert.equal(quote.status, "draft");
  assert.equal(quote.sample, true, "the shipped price list is synthetic and says so");
});

test("a quote never invents a price: missing inputs are named and no total is produced", () => {
  const quote = Quote.buildQuote({ text: "عميل في الجيزة خط مؤجر" });
  assert.ok(quote.missing.includes("عدد الخطوط"));
  assert.ok(quote.missing.includes("نسبة الهامش"));
  assert.equal(quote.total, null);
  assert.equal(quote.marginValue, null);
  const report = Quote.quoteToReport(quote);
  const missingSection = report.sections.find((section) => section.heading === "بيانات ناقصة");
  assert.ok(missingSection, "the PDF gets an explicit missing-data section");
  assert.match(missingSection.paragraphs[0], /عدد الخطوط/);
});

test("the quote renders to a real PDF with the sample label on it", () => {
  const quote = Quote.buildQuote({ text: "لشركة النور في أكتوبر 4 خط أرضي هامش 15%" });
  const pdf = Quote.renderQuotePdf(quote);
  assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.ok(pdf.length > 100000, "the embedded fonts make a real document");
  assert.ok(quote.assumptions.some((line) => line.includes("تجريبية")));
});

test("a supplied price list replaces the sample and is no longer marked sample", () => {
  const quote = Quote.buildQuote(
    { text: "لشركة النور في أكتوبر 2 خط أرضي هامش 10%" },
    { pricing: { sample: false, source: "https://example.com/we-prices", currency: "EGP", items: { "landline-per-line": { label: "خط أرضي", unitCost: 200, unit: "خط/شهر", assumption: "من قائمة WE" } } } },
  );
  assert.equal(quote.sample, false);
  assert.equal(quote.unitCostTotal, 400);
  assert.equal(quote.total, 440);
  assert.equal(quote.pricingSource, "https://example.com/we-prices");
});

test("a prospect row without a public source is dropped, and a phone needs the same page", async (t) => {
  const storePath = await tempStore(t);
  const list = Prospects.buildProspectList({
    rows: [
      { name: "شركة النور", address: "6 أكتوبر", expectedNeed: "12 خط", sourceUrl: "https://example.com/nour", readAt: "2026-12-13", phone: "0221112222", phoneSourceUrl: "https://elsewhere.example/x" },
      { name: "شركة بلا مصدر", address: "الجيزة", expectedNeed: "4 خطوط" },
      { name: "شركة الدلتا", address: "المنصورة", expectedNeed: "خط مؤجر", sourceUrl: "https://example.com/delta", readAt: "2026-12-12", phone: "0223334444", phoneSourceUrl: "https://example.com/delta" },
    ],
  }, { storePath });
  assert.equal(list.rows.length, 2);
  assert.equal(list.rejected.length, 2, "the row without a source is reported, not repaired");
  const nour = list.rows.find((row) => row.name === "شركة النور");
  assert.equal(nour.phone, "", "a phone from another page is not kept");
  assert.equal(nour.phoneNote, "لم يُنشر على الصفحة نفسها");
  const delta = list.rows.find((row) => row.name === "شركة الدلتا");
  assert.equal(delta.phone, "0223334444", "a phone published on the same page is kept");
  assert.equal(list.stored, 2, "rows land in the research memory with their sources");
  const report = Prospects.prospectsToReport(list);
  assert.ok(report.sections[0].table.rows.length === 2);
  assert.ok(report.sources.every((source) => source.url && source.readAt));
});

test("the monitor reports only what changed and stays silent otherwise", async (t) => {
  const storePath = await tempStore(t);
  const first = Monitor.compareReadings([
    { label: "سعر لتر منظف", value: "16.5", unit: "جنيه", sourceUrl: "https://example.com/prices", readAt: "2026-12-12" },
  ], { storePath });
  assert.equal(first.changed, true);
  assert.equal(first.changes[0].before, null, "a first reading has no previous value");

  const quiet = Monitor.compareReadings([
    { label: "سعر لتر منظف", value: "16.5", unit: "جنيه", sourceUrl: "https://example.com/prices", readAt: "2026-12-13" },
  ], { storePath });
  assert.equal(quiet.changed, false);
  assert.deepEqual(quiet.changes, []);
  assert.equal(quiet.summary, "", "no change means nothing to say");

  const moved = Monitor.compareReadings([
    { label: "سعر لتر منظف", value: "18", unit: "جنيه", sourceUrl: "https://example.com/prices", readAt: "2026-12-14" },
  ], { storePath });
  assert.equal(moved.changed, true);
  assert.equal(moved.changes[0].before, "16.5");
  assert.equal(moved.changes[0].after, "18");
  assert.equal(moved.changes[0].deltaPercent, 9.1);
  assert.equal(moved.changes[0].sourceUrl, "https://example.com/prices");
  assert.equal(moved.changes[0].readAt, "2026-12-14");
  const report = Monitor.changesToReport(moved);
  assert.equal(report.sections[0].table.rows.length, 1);
});

test("a feasibility sheet decides in three lines, or names what is missing", () => {
  const good = Feasibility.buildDecisionSheet({ price: 120, unitCost: 80, monthlyVolume: 50, fixedMonthlyCost: 1000, biggestRisk: "ارتفاع سعر الخام" });
  assert.equal(good.call, "نعم");
  assert.equal(good.breakEvenUnits, 25);
  assert.equal(good.monthlyProfit, 1000);
  assert.equal(good.reasoning.length, 3);

  const thin = Feasibility.buildDecisionSheet({ price: 100, unitCost: 95, monthlyVolume: 10, fixedMonthlyCost: 2000, biggestRisk: "سعر الخام" });
  assert.match(thin.call, /لا/);

  const incomplete = Feasibility.buildDecisionSheet({ price: 120 });
  assert.equal(incomplete.call, "بيانات ناقصة");
  assert.deepEqual(incomplete.missing, ["تكلفة الوحدة", "الكمية الشهرية المتوقعة", "أكبر خطر متوقع"]);
  const report = Feasibility.sheetToReport(incomplete);
  assert.ok(report.sections.some((section) => section.heading === "بيانات ناقصة"));
});

test("a decision sheet stays on one page", () => {
  const { createReportRenderer } = require("../pdf-report.js");
  const sheet = Feasibility.buildDecisionSheet({ price: 120, unitCost: 80, monthlyVolume: 50, fixedMonthlyCost: 1000, biggestRisk: "ارتفاع سعر الخام" });
  const detailed = createReportRenderer().renderDetailed(Feasibility.sheetToReport(sheet));
  assert.equal(detailed.pageCount, 1, "it is a sheet, not a report");
});
