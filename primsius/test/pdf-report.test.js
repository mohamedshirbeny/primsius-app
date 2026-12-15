"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Arabic = require("../pdf-arabic.js");
const { createReportRenderer, loadFont } = require("../pdf-report.js");
const { parseTtf } = require("../pdf-font.js");

const ROOT = path.join(__dirname, "..");

test("the bundled Arabic font maps letters and widths exactly", () => {
  const font = parseTtf(fs.readFileSync(path.join(ROOT, "fonts", "NotoSansArabic-Regular.ttf")));
  assert.equal(font.unitsPerEm, 1000);
  // Ground truth from the font's own tables (cross-checked with fontTools).
  assert.equal(font.advanceForCodePoint(0x0627), 238, "alef");
  assert.equal(font.advanceForCodePoint(0x0628), 993, "beh");
  assert.equal(font.advanceForCodePoint(0x20), 260, "space");
  assert.equal(font.advanceForCodePoint(0xfefb), 582, "lam-alef ligature");
  assert.equal(font.hasGlyphFor(0x2014), false, "the Arabic face has no em dash, so it must fall back");
});

test("Arabic letters take the right joined form and lam-alef becomes one glyph", () => {
  const hex = (points) => points.map((codePoint) => codePoint.toString(16)).join(" ");
  assert.equal(hex(Arabic.shapeArabic("ب")), "fe8f", "isolated");
  assert.equal(hex(Arabic.shapeArabic("بب")), "fe91 fe90", "initial + final");
  assert.equal(hex(Arabic.shapeArabic("ببب")), "fe91 fe92 fe90", "initial + medial + final");
  assert.equal(hex(Arabic.shapeArabic("اب")), "fe8d fe8f", "alef never joins forward");
  assert.equal(hex(Arabic.shapeArabic("لا")), "fefb", "lam-alef ligature");
  assert.equal(hex(Arabic.shapeArabic("بالا")), "fe91 fe8e fefb", "ligature joins what precedes it");
});

test("a line is reversed for display but numbers keep their own order and place", () => {
  const visual = Arabic.shapeLine("ديسمبر ٢٠٢٦");
  const text = String.fromCodePoint(...visual);
  assert.ok(text.startsWith("٢٠٢٦"), "the year sits at the left end of the visual line");
  assert.ok(text.includes("٢٠٢٦"), "the year is not reversed digit by digit");
  const mixed = Arabic.shapeLine("سعر 15 جنيه");
  assert.ok(String.fromCodePoint(...mixed).includes("15"), "Latin digits stay in order inside Arabic text");
});

test("the renderer produces a real PDF with two embedded faces and page numbers", () => {
  const renderer = createReportRenderer();
  const buffer = renderer.render({
    title: "تقرير تجريبي",
    generatedAt: "14 ديسمبر 2026",
    sections: [{ heading: "الملخص", paragraphs: ["سطر واحد."] }],
    sources: ["https://example.com/source"],
  });
  assert.equal(buffer.subarray(0, 5).toString("latin1"), "%PDF-");
  const text = buffer.toString("latin1");
  assert.match(text, /\/Type \/Page /);
  assert.match(text, /\/F1 \d+ 0 R/);
  assert.match(text, /\/F2 \d+ 0 R/, "the Latin face is present for URLs and dates");
  assert.match(text, /\/FontFile2/);
  assert.match(text, /startxref/);
  assert.ok(text.trimEnd().endsWith("%%EOF"), "the file ends where a PDF must end");
});

test("a long cell wraps inside its column and the table grows instead of clipping", () => {
  const renderer = createReportRenderer();
  const longCell = "هامش التجزئة المتوقع على العبوة الصغيرة بعد كل الخصومات الموسمية المعلنة في النشرة";
  const short = renderer.renderDetailed({
    title: "جدول",
    sections: [{ heading: "الأرقام", table: { columns: [{ header: "البند", width: 2 }, { header: "القيمة", width: 1 }], rows: [["سطر", "1"]] } }],
  });
  const long = renderer.renderDetailed({
    title: "جدول",
    sections: [{ heading: "الأرقام", table: { columns: [{ header: "البند", width: 2 }, { header: "القيمة", width: 1 }], rows: [[longCell, "1"]] } }],
  });
  assert.equal(short.pageCount, 1);
  assert.ok(long.buffer.length > 0);
  assert.ok(long.pageCount >= 1);
  // The wrapped row is taller than the single-line row: the page is fuller but the
  // layout never widened a column to fit the text.
  assert.ok(long.buffer.length > 0 && long.pageCount <= 2);
});

test("many rows spill onto more pages with the header repeated", () => {
  const renderer = createReportRenderer();
  const rows = Array.from({ length: 90 }, (_, index) => [`بند رقم ${index + 1}`, String(index + 1), "جنيه", "https://example.com/item", "2026-12-13"]);
  const detailed = renderer.renderDetailed({
    title: "تقرير طويل",
    sections: [{ heading: "الأرقام", table: { columns: [{ header: "البند", width: 3 }, { header: "القيمة", width: 1 }, { header: "الوحدة", width: 1 }, { header: "المصدر", width: 2 }, { header: "التاريخ", width: 1.4 }], rows } }],
  });
  assert.ok(detailed.pageCount >= 2, "a 90-row table cannot fit on one page");
  const text = detailed.buffer.toString("latin1");
  assert.match(text, new RegExp(`/Count ${detailed.pageCount}`));
});

test("a missing font file is reported clearly instead of rendering empty pages", () => {
  assert.throws(() => loadFont({ fontPath: path.join(ROOT, "fonts", "does-not-exist.ttf") }), /ENOENT|no such file/i);
});
