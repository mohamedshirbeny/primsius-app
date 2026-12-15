"use strict";

// A small PDF writer for Arabic reports: real tables, RTL text, page numbers and
// a sources section. No dependencies: the font is embedded as a CIDFontType2 with
// Identity-H encoding, and the text is shaped before it reaches the page (see
// pdf-arabic.js).
//
// Layout is measured, never guessed: every cell is wrapped to its column width,
// a row grows instead of clipping, and a row that does not fit moves to the next
// page with the header repeated. The pages are meant to be rendered and looked
// at; the tests measure text against column edges rather than trusting the maths.

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { parseTtf } = require("./pdf-font.js");
const Arabic = require("./pdf-arabic.js");

const PAGE = Object.freeze({ width: 595.28, height: 841.89 });
const MARGIN = 46;
const FONT_SIZE = 10;
const TITLE_SIZE = 18;
const HEADING_SIZE = 13;
const LEADING = 1.55;

function loadFont(options = {}) {
  const file = options.fontPath || path.join(__dirname, "fonts", "NotoSansArabic-Regular.ttf");
  const latinFile = options.latinFontPath || path.join(__dirname, "fonts", "DejaVuSans.ttf");
  const regular = fs.readFileSync(file);
  const latin = fs.readFileSync(latinFile);
  // Two faces, because Noto Sans Arabic has no Latin glyphs: a URL or a date
  // drawn with it becomes a row of empty boxes.
  return { regularBuffer: regular, regular: parseTtf(regular), latinBuffer: latin, latin: parseTtf(latin) };
}

function pdfEscape(text) {
  return String(text).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

class PdfDocument {
  constructor() {
    this.objects = [];
  }

  addObject(body) {
    this.objects.push(body);
    return this.objects.length;
  }

  build(rootId, infoId) {
    const chunks = [Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n", "latin1")];
    let length = chunks[0].length;
    const offsets = [];
    for (let index = 0; index < this.objects.length; index += 1) {
      offsets[index] = length;
      const body = Buffer.isBuffer(this.objects[index]) ? this.objects[index] : Buffer.from(this.objects[index], "latin1");
      const header = Buffer.from(`${index + 1} 0 obj\n`, "latin1");
      const footer = Buffer.from("\nendobj\n", "latin1");
      chunks.push(header, body, footer);
      length += header.length + body.length + footer.length;
    }
    const xrefOffset = length;
    let xref = `xref\n0 ${this.objects.length + 1}\n0000000000 65535 f \n`;
    for (const offset of offsets) xref += `${String(offset).padStart(10, "0")} 00000 n \n`;
    xref += `trailer\n<< /Size ${this.objects.length + 1} /Root ${rootId} 0 R${infoId ? ` /Info ${infoId} 0 R` : ""} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    chunks.push(Buffer.from(xref, "latin1"));
    return Buffer.concat(chunks);
  }
}

function toUnicodeCMap(glyphMap) {
  const entries = [...glyphMap.entries()].sort((a, b) => a[0] - b[0]);
  let body = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /PrimsiusRTL def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n`;
  for (let index = 0; index < entries.length; index += 100) {
    const slice = entries.slice(index, index + 100);
    body += `${slice.length} beginbfchar\n`;
    for (const [gid, codePoint] of slice) {
      body += `<${gid.toString(16).padStart(4, "0")}> <${codePoint.toString(16).padStart(4, "0")}>\n`;
    }
    body += "endbfchar\n";
  }
  body += "endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n";
  return body;
}

class Page {
  constructor(doc, width, height) {
    this.doc = doc;
    this.width = width;
    this.height = height;
    this.operations = [];
  }

  drawGlyphs(x, y, glyphIds, size, fontKey) {
    if (!glyphIds.length) return;
    const hex = glyphIds.map((gid) => gid.toString(16).padStart(4, "0")).join("");
    this.operations.push(`BT /${fontKey} ${size} Tf 1 0 0 1 ${x.toFixed(3)} ${y.toFixed(3)} Tm <${hex}> Tj ET`);
  }

  rect(x, y, width, height, { fill = null, stroke = null, lineWidth = 0.6 } = {}) {
    const ops = [];
    if (fill) ops.push(`${fill} rg`);
    if (stroke) ops.push(`${stroke} RG`, `${lineWidth} w`);
    ops.push(`${x.toFixed(3)} ${y.toFixed(3)} ${width.toFixed(3)} ${height.toFixed(3)} re`);
    if (fill && stroke) ops.push("B");
    else if (fill) ops.push("f");
    else ops.push("S");
    this.operations.push(ops.join(" "));
  }

  line(x1, y1, x2, y2, { stroke = "0.55 0.55 0.55", lineWidth = 0.5 } = {}) {
    this.operations.push(`${stroke} RG ${lineWidth} w ${x1.toFixed(3)} ${y1.toFixed(3)} m ${x2.toFixed(3)} ${y2.toFixed(3)} l S`);
  }

  content() {
    return this.operations.join("\n");
  }
}

function createReportRenderer(options = {}) {
  const fonts = options.fonts || loadFont(options);
  const pageWidth = options.pageWidth || PAGE.width;
  const pageHeight = options.pageHeight || PAGE.height;
  const margin = options.margin || MARGIN;

  function buildDocument(report) {
    const doc = new PdfDocument();
    const glyphMap = new Map();
    const latinGlyphMap = new Map();
    const registerGlyph = (gid, codePoint) => { if (!glyphMap.has(gid)) glyphMap.set(gid, codePoint); };
    const registerLatinGlyph = (gid, codePoint) => { if (!latinGlyphMap.has(gid)) latinGlyphMap.set(gid, codePoint); };

    // --- font objects -------------------------------------------------------
    const fontFileId = doc.addObject(Buffer.concat([
      Buffer.from(`<< /Length ${fonts.regularBuffer.length} /Length1 ${fonts.regularBuffer.length} >>\nstream\n`, "latin1"),
      fonts.regularBuffer,
      Buffer.from("\nendstream", "latin1"),
    ]));
    const descriptorId = doc.addObject(`<< /Type /FontDescriptor /FontName /PrimsiusArabic /Flags 4 /FontBBox [${fonts.regular.bbox.xMin} ${fonts.regular.bbox.yMin} ${fonts.regular.bbox.xMax} ${fonts.regular.bbox.yMax}] /ItalicAngle 0 /Ascent ${fonts.regular.ascent} /Descent ${fonts.regular.descent} /CapHeight ${fonts.regular.capHeight} /StemV 80 /FontFile2 ${fontFileId} 0 R >>`);
    const cidFontId = doc.addObject(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /PrimsiusArabic /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descriptorId} 0 R /DW 600 /W [${[...Array(fonts.regular.numGlyphs).keys()].map((gid) => `${gid} [${Math.round(fonts.regular.advanceFor(gid) * 1000 / fonts.regular.unitsPerEm)}]`).join(" ")}] /CIDToGIDMap /Identity >>`);

    const pages = [];
    let page = new Page(doc, pageWidth, pageHeight);
    pages.push(page);
    let cursorY = pageHeight - margin;

    function newPage() {
      page = new Page(doc, pageWidth, pageHeight);
      pages.push(page);
      cursorY = pageHeight - margin;
    }

    // Text placement: shaped, measured, and drawn run by run so Arabic comes from
    // the Arabic face and Latin/URLs/dates come from a face that has those glyphs.
    const faceFor = (kind) => (kind === "arabic" ? fonts.regular : fonts.latin);
    const keyFor = (kind) => (kind === "arabic" ? "F1" : "F2");

    // A neutral like «—» or «/» belongs to the Arabic run for ordering, but the
    // Arabic face has no glyph for it. Each code point therefore picks the face
    // that actually has a glyph, and neighbours with the same face are drawn
    // together. Without this the dash and the slash come out as empty boxes.
    function visualRuns(text) {
      const codePoints = Arabic.visualOrder(text);
      const ordered = [];
      let segment = null;
      for (const codePoint of codePoints) {
        const face = fonts.regular.hasGlyphFor(codePoint) ? "arabic" : "latin";
        if (!segment || segment.font !== face) {
          segment = { font: face, codePoints: [] };
          ordered.push(segment);
        }
        segment.codePoints.push(codePoint);
      }
      return ordered;
    }

    function runWidth(codePoints, font, size) {
      return codePoints.reduce((sum, codePoint) => sum + font.advanceForCodePoint(codePoint), 0) / font.unitsPerEm * size;
    }

    function textWidth(text, size) {
      return visualRuns(text).reduce((sum, run) => sum + runWidth(run.codePoints, faceFor(run.font), size), 0);
    }

    function writeLine(text, { size = FONT_SIZE, align = "right", x = margin, maxWidth = pageWidth - margin * 2, y = cursorY, color = "0.09 0.13 0.12" } = {}) {
      const runs = visualRuns(text);
      const widths = runs.map((run) => runWidth(run.codePoints, faceFor(run.font), size));
      const width = widths.reduce((sum, value) => sum + value, 0);
      let startX = x;
      if (align === "right") startX = x + maxWidth - width;
      else if (align === "center") startX = x + (maxWidth - width) / 2;
      page.operations.push(`${color} rg`);
      let cursorX = startX;
      runs.forEach((run, index) => {
        const font = faceFor(run.font);
        const glyphIds = run.codePoints.map((codePoint) => font.glyphIdFor(codePoint));
        run.codePoints.forEach((codePoint, position) => {
          if (run.font === "arabic") registerGlyph(glyphIds[position], codePoint);
          else registerLatinGlyph(glyphIds[position], codePoint);
        });
        page.drawGlyphs(cursorX, y, glyphIds, size, keyFor(run.font));
        cursorX += widths[index];
      });
      return width;
    }

    function wrapText(text, { size = FONT_SIZE, maxWidth }) {
      const words = String(text).split(/\s+/).filter(Boolean);
      const lines = [];
      let current = "";
      const append = (word) => {
        const candidate = current ? `${current} ${word}` : word;
        if (!current || textWidth(candidate, size) <= maxWidth) current = candidate;
        else { lines.push(current); current = word; }
      };
      for (const word of words) {
        let rest = word;
        // A URL or a long unbroken token is cut to fit rather than allowed to
        // run into the next column.
        while (textWidth(rest, size) > maxWidth && rest.length > 1) {
          let cut = rest.length - 1;
          while (cut > 1 && textWidth(rest.slice(0, cut), size) > maxWidth) cut -= 1;
          if (current) { lines.push(current); current = ""; }
          lines.push(rest.slice(0, cut));
          rest = rest.slice(cut);
        }
        append(rest);
      }
      if (current) lines.push(current);
      return lines.length ? lines : [""];
    }

    // --- title block -------------------------------------------------------
    const titleLines = wrapText(report.title || "تقرير", { size: TITLE_SIZE, maxWidth: pageWidth - margin * 2 });
    for (const line of titleLines) {
      writeLine(line, { size: TITLE_SIZE, y: cursorY });
      cursorY -= TITLE_SIZE * LEADING;
    }
    cursorY -= 4;
    if (report.subtitle) {
      for (const line of wrapText(report.subtitle, { size: FONT_SIZE + 1, maxWidth: pageWidth - margin * 2 })) {
        writeLine(line, { size: FONT_SIZE + 1, y: cursorY, color: "0.42 0.48 0.45" });
        cursorY -= (FONT_SIZE + 1) * LEADING;
      }
    }
    if (report.generatedAt) {
      cursorY -= 2;
      writeLine(`أُنشئ في ${report.generatedAt}`, { size: FONT_SIZE - 1, y: cursorY, color: "0.42 0.48 0.45" });
      cursorY -= (FONT_SIZE - 1) * LEADING;
    }
    cursorY -= 12;

    // --- sections ----------------------------------------------------------
    for (const section of Array.isArray(report.sections) ? report.sections : []) {
      if (section.heading) {
        if (cursorY - HEADING_SIZE * LEADING < margin + 40) newPage();
        writeLine(section.heading, { size: HEADING_SIZE, y: cursorY });
        cursorY -= HEADING_SIZE * LEADING + 2;
      }
      for (const paragraph of Array.isArray(section.paragraphs) ? section.paragraphs : []) {
        for (const line of wrapText(paragraph, { size: FONT_SIZE, maxWidth: pageWidth - margin * 2 })) {
          if (cursorY - FONT_SIZE * LEADING < margin + 30) newPage();
          writeLine(line, { size: FONT_SIZE, y: cursorY });
          cursorY -= FONT_SIZE * LEADING;
        }
        cursorY -= 3;
      }
      if (section.table) {
        cursorY = drawTable(section.table);
      }
      cursorY -= 8;
    }

    // --- table -------------------------------------------------------------
    function drawTable(table) {
      const columns = Array.isArray(table.columns) ? table.columns : [];
      if (!columns.length) return cursorY;
      const available = pageWidth - margin * 2;
      const declared = columns.reduce((sum, column) => sum + (Number(column.width) || 1), 0);
      const widths = columns.map((column) => ((Number(column.width) || 1) / declared) * available);
      const padding = 5;
      const headerSize = FONT_SIZE - 0.5;
      const cellSize = FONT_SIZE - 0.5;

      const measureRow = (row, size) => {
        const cellLines = row.map((cell, index) => wrapText(String(cell ?? ""), { size, maxWidth: widths[index] - padding * 2 }));
        const lineCount = Math.max(...cellLines.map((lines) => lines.length), 1);
        return { cellLines, lineCount, height: lineCount * size * LEADING + padding * 2 };
      };

      const header = measureRow(columns.map((column) => column.header || ""), headerSize);

      const drawRow = (row, size, isHeader) => {
        const measured = measureRow(row, size);
        if (cursorY - measured.height < margin + 30) {
          newPage();
          drawHeaderAgain();
        }
        const top = cursorY;
        const bottom = cursorY - measured.height;
        // Right-to-left: the first column is drawn at the right edge.
        let xRight = margin + available;
        for (let index = 0; index < columns.length; index += 1) {
          const width = widths[index];
          const x = xRight - width;
          if (isHeader) page.rect(x, bottom, width, measured.height, { fill: "0.91 0.95 0.93", stroke: "0.75 0.80 0.78" });
          else page.rect(x, bottom, width, measured.height, { stroke: "0.85 0.87 0.86" });
          let lineY = top - padding - size;
          for (const line of measured.cellLines[index]) {
            writeLine(line, { size, x: x + padding, maxWidth: width - padding * 2, y: lineY });
            lineY -= size * LEADING;
          }
          xRight = x;
        }
        cursorY = bottom;
        return measured.height;
      };

      const drawHeaderAgain = () => { drawRow(columns.map((column) => column.header || ""), headerSize, true); };

      drawRow(columns.map((column) => column.header || ""), headerSize, true);
      for (const row of Array.isArray(table.rows) ? table.rows : []) drawRow(row, cellSize, false);
      return cursorY;
    }

    // --- sources -----------------------------------------------------------
    const sources = Array.isArray(report.sources) ? report.sources.filter(Boolean) : [];
    if (sources.length) {
      if (cursorY - 80 < margin + 40) newPage();
      cursorY -= 10;
      writeLine("المصادر", { size: HEADING_SIZE, y: cursorY });
      cursorY -= HEADING_SIZE * LEADING + 2;
      for (const [index, source] of sources.entries()) {
        const label = typeof source === "string" ? source : source.url;
        const title = typeof source === "object" && source.title ? `${source.title} — ` : "";
        const readAt = typeof source === "object" && source.readAt ? ` — قُرئ ${source.readAt}` : "";
        for (const line of wrapText(`${index + 1}. ${title}${label}${readAt}`, { size: FONT_SIZE - 1, maxWidth: pageWidth - margin * 2 })) {
          if (cursorY - (FONT_SIZE - 1) * LEADING < margin + 30) newPage();
          writeLine(line, { size: FONT_SIZE - 1, y: cursorY, color: "0.30 0.36 0.34" });
          cursorY -= (FONT_SIZE - 1) * LEADING;
        }
      }
    }

    // --- page numbers (second pass: the total is only known now) ------------
    const total = pages.length;
    for (const [index, item] of pages.entries()) {
      const arabicDigits = (value) => String(value).replace(/[0-9]/g, (digit) => String.fromCharCode(0x0660 + Number(digit)));
      const label = `صفحة ${arabicDigits(index + 1)} من ${arabicDigits(total)}`;
      const codePoints = Arabic.shapeLine(label);
      for (const codePoint of codePoints) registerGlyph(fonts.regular.glyphIdFor(codePoint), codePoint);
      item.operations.push("0.45 0.50 0.48 rg");
      const width = codePoints.reduce((sum, codePoint) => sum + fonts.regular.advanceForCodePoint(codePoint), 0) / fonts.regular.unitsPerEm * (FONT_SIZE - 1);
      item.drawGlyphs(margin + (pageWidth - margin * 2 - width) / 2, margin - 18, codePoints.map((codePoint) => fonts.regular.glyphIdFor(codePoint)), FONT_SIZE - 1, "F1");
    }

    // --- assemble ----------------------------------------------------------
    const toUnicodeId = doc.addObject(Buffer.concat([
      Buffer.from(`<< /Length ${Buffer.byteLength(toUnicodeCMap(glyphMap), "latin1")} >>\nstream\n`, "latin1"),
      Buffer.from(toUnicodeCMap(glyphMap), "latin1"),
      Buffer.from("\nendstream", "latin1"),
    ]));
    const type0Id = doc.addObject(`<< /Type /Font /Subtype /Type0 /BaseFont /PrimsiusArabic /Encoding /Identity-H /DescendantFonts [${cidFontId} 0 R] /ToUnicode ${toUnicodeId} 0 R >>`);

    const latinFileId = doc.addObject(Buffer.concat([
      Buffer.from(`<< /Length ${fonts.latinBuffer.length} /Length1 ${fonts.latinBuffer.length} >>\nstream\n`, "latin1"),
      fonts.latinBuffer,
      Buffer.from("\nendstream", "latin1"),
    ]));
    const latinDescriptorId = doc.addObject(`<< /Type /FontDescriptor /FontName /PrimsiusLatin /Flags 4 /FontBBox [${fonts.latin.bbox.xMin} ${fonts.latin.bbox.yMin} ${fonts.latin.bbox.xMax} ${fonts.latin.bbox.yMax}] /ItalicAngle 0 /Ascent ${fonts.latin.ascent} /Descent ${fonts.latin.descent} /CapHeight ${fonts.latin.capHeight} /StemV 80 /FontFile2 ${latinFileId} 0 R >>`);
    const latinCidId = doc.addObject(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /PrimsiusLatin /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${latinDescriptorId} 0 R /DW 600 /W [${[...Array(fonts.latin.numGlyphs).keys()].map((gid) => `${gid} [${Math.round(fonts.latin.advanceFor(gid) * 1000 / fonts.latin.unitsPerEm)}]`).join(" ")}] /CIDToGIDMap /Identity >>`);
    const latinToUnicodeId = doc.addObject(Buffer.concat([
      Buffer.from(`<< /Length ${Buffer.byteLength(toUnicodeCMap(latinGlyphMap), "latin1")} >>\nstream\n`, "latin1"),
      Buffer.from(toUnicodeCMap(latinGlyphMap), "latin1"),
      Buffer.from("\nendstream", "latin1"),
    ]));
    const latinType0Id = doc.addObject(`<< /Type /Font /Subtype /Type0 /BaseFont /PrimsiusLatin /Encoding /Identity-H /DescendantFonts [${latinCidId} 0 R] /ToUnicode ${latinToUnicodeId} 0 R >>`);

    const pageIds = [];
    for (const item of pages) {
      const content = Buffer.from(item.content(), "latin1");
      const compressed = zlib.deflateSync(content);
      const contentId = doc.addObject(Buffer.concat([
        Buffer.from(`<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`, "latin1"),
        compressed,
        Buffer.from("\nendstream", "latin1"),
      ]));
      const pageId = doc.addObject(`<< /Type /Page /Parent PAGES_ID 0 R /MediaBox [0 0 ${pageWidth.toFixed(2)} ${pageHeight.toFixed(2)}] /Resources << /Font << /F1 ${type0Id} 0 R /F2 ${latinType0Id} 0 R >> >> /Contents ${contentId} 0 R >>`);
      pageIds.push(pageId);
    }
    const pagesId = doc.addObject(`<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] >>`);
    for (const pageId of pageIds) {
      doc.objects[pageId - 1] = doc.objects[pageId - 1].replace("PAGES_ID", String(pagesId));
    }
    const catalogId = doc.addObject(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
    // The title is Arabic, so it goes in as UTF-16BE hex. Writing it as a latin1
    // literal string is how a stray byte becomes an unterminated PDF string.
    const titleHex = Buffer.from(`\ufeff${report.title || "تقرير"}`, "utf16le");
    const titleBytes = Buffer.from([...titleHex].filter((_, index) => index % 2 === 1).map((byte, index) => (index % 2 === 0 ? titleHex[index * 2 + 1] : byte)));
    const utf16be = Buffer.from(Buffer.from(`\ufeff${report.title || "تقرير"}`, "utf16le")).swap16();
    const infoId = doc.addObject(`<< /Title <${utf16be.toString("hex").toUpperCase()}> /Producer (Primsius) >>`);
    return { buffer: doc.build(catalogId, infoId), pageCount: pages.length };
  }

  return { render: (report) => buildDocument(report).buffer, renderDetailed: buildDocument, fonts };
}

module.exports = Object.freeze({ createReportRenderer, loadFont, PAGE });
