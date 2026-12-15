"use strict";

// Feasibility decision sheet.
//
// One page, not a report: price, unit cost, break-even, the biggest risk, and a
// yes/no call with three lines of reasoning. Every input it does not have is named
// as missing instead of being filled with an assumption, and a sheet with missing
// inputs never gives a yes.

function normalize(value) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
}

function toNumber(value) {
  const number = Number(String(value).replace(/,/g, ""));
  return Number.isFinite(number) ? number : null;
}

function buildDecisionSheet(input = {}) {
  const price = toNumber(input.price);
  const unitCost = toNumber(input.unitCost);
  const monthlyVolume = toNumber(input.monthlyVolume);
  const fixedCost = toNumber(input.fixedMonthlyCost) ?? 0;
  const missing = [];
  if (price == null) missing.push("سعر البيع للوحدة");
  if (unitCost == null) missing.push("تكلفة الوحدة");
  if (monthlyVolume == null) missing.push("الكمية الشهرية المتوقعة");
  const biggestRisk = normalize(input.biggestRisk);
  if (!biggestRisk) missing.push("أكبر خطر متوقع");

  const contribution = price != null && unitCost != null ? Math.round((price - unitCost) * 100) / 100 : null;
  const breakEvenUnits = contribution != null && contribution > 0 ? Math.ceil(fixedCost / contribution) : null;
  const monthlyProfit = contribution != null && monthlyVolume != null ? Math.round((contribution * monthlyVolume - fixedCost) * 100) / 100 : null;

  let call = "بيانات ناقصة";
  let reasoning = [];
  if (!missing.length) {
    if (contribution <= 0) {
      call = "لا";
      reasoning = [
        "سعر البيع لا يغطي تكلفة الوحدة، فكل وحدة تبيعها تخسر.",
        `الفارق للوحدة ${contribution} قبل أي مصاريف ثابتة.`,
        "لا تبدأ قبل إعادة تسعير أو تخفيض التكلفة.",
      ];
    } else if (breakEvenUnits != null && monthlyVolume < breakEvenUnits) {
      call = "لا — الآن";
      reasoning = [
        `تحتاج ${breakEvenUnits} وحدة شهريًا لتغطية الثابت، والكمية المتوقعة ${monthlyVolume}.`,
        `هامش الوحدة ${contribution}.`,
        "ارفع الكمية أو خفّض الثابت قبل البدء.",
      ];
    } else if (monthlyProfit != null && monthlyProfit > 0) {
      call = "نعم";
      reasoning = [
        `هامش الوحدة ${contribution} ويغطي الثابت عند ${breakEvenUnits ?? "—"} وحدة.`,
        `الربح الشهري المتوقع ${monthlyProfit}.`,
        `أكبر خطر: ${biggestRisk}.`,
      ];
    } else {
      call = "بحاجة لمراجعة";
      reasoning = ["الأرقام متوازنة بلا هامش أمان واضح.", `هامش الوحدة ${contribution}.`, `أكبر خطر: ${biggestRisk || "—"}.`];
    }
  }

  return {
    kind: "feasibility-sheet",
    title: normalize(input.title) || "ورقة قرار جدوى",
    price, unitCost, monthlyVolume, fixedCost,
    contribution, breakEvenUnits, monthlyProfit,
    biggestRisk: biggestRisk || null,
    call,
    reasoning,
    missing,
    inputs: normalize(input.note).slice(0, 400),
  };
}

function sheetToReport(sheet, options = {}) {
  const money = (value) => (value == null ? "—" : Number(value).toLocaleString("en-US"));
  const sections = [{
    heading: "الأرقام",
    table: {
      columns: [{ header: "البند", width: 2 }, { header: "القيمة", width: 1.4 }],
      rows: [
        ["سعر البيع للوحدة", money(sheet.price)],
        ["تكلفة الوحدة", money(sheet.unitCost)],
        ["هامش الوحدة", money(sheet.contribution)],
        ["الثابت الشهري", money(sheet.fixedCost)],
        ["نقطة التعادل (وحدات)", sheet.breakEvenUnits == null ? "—" : String(sheet.breakEvenUnits)],
        ["الكمية الشهرية المتوقعة", sheet.monthlyVolume == null ? "—" : String(sheet.monthlyVolume)],
        ["الربح الشهري المتوقع", money(sheet.monthlyProfit)],
      ],
    },
  }];
  if (sheet.missing.length) {
    sections.push({ heading: "بيانات ناقصة", paragraphs: [`لم يُصدر قرار. المطلوب: ${sheet.missing.join("، ")}.`] });
  }
  sections.push({
    heading: `القرار: ${sheet.call}`,
    paragraphs: sheet.reasoning.length ? sheet.reasoning : ["لا قرار قبل استكمال البيانات الناقصة."],
  });
  return {
    title: sheet.title,
    subtitle: "ورقة قرار — صفحة واحدة",
    generatedAt: new Date(Number.isFinite(options.now) ? options.now : Date.now()).toISOString().slice(0, 10),
    sections,
    sources: [],
  };
}

module.exports = Object.freeze({ buildDecisionSheet, sheetToReport });
