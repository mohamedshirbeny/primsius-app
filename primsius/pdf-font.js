"use strict";

// A very small TrueType reader: just enough of the file to place text in a PDF.
//
// It reads the tables a PDF font descriptor and a CID font need (head, hhea,
// maxp, hmtx, cmap, OS/2, name), maps a character to a glyph id through the
// font's own cmap, and reports advance widths in font units. The font file
// itself is embedded whole, so glyf/loca never need parsing here.
//
// This exists because Primsius ships with no npm packages. A dependency that
// only runs when producing a report would break that promise for everyone.

function readTableDirectory(buffer) {
  const version = buffer.readUInt32BE(0);
  if (version === 0x4f54544f) throw new Error("OTF/CFF fonts are not supported; use a TrueType (.ttf) font.");
  if (version !== 0x00010000 && version !== 0x74727565) throw new Error("Not a TrueType font file.");
  const numTables = buffer.readUInt16BE(4);
  const tables = new Map();
  for (let index = 0; index < numTables; index += 1) {
    const offset = 12 + index * 16;
    const tag = buffer.toString("ascii", offset, offset + 4);
    const tableOffset = buffer.readUInt32BE(offset + 8);
    const length = buffer.readUInt32BE(offset + 12);
    if (tableOffset + length > buffer.length) throw new Error(`Font table ${tag} runs past the end of the file.`);
    tables.set(tag, { offset: tableOffset, length });
  }
  return tables;
}

function parseCmapFormat4(buffer, offset) {
  const segCountX2 = buffer.readUInt16BE(offset + 6);
  const segCount = segCountX2 / 2;
  const endCodes = offset + 14;
  const startCodes = endCodes + segCountX2 + 2;
  const idDeltas = startCodes + segCountX2;
  const idRangeOffsets = idDeltas + segCountX2;
  const map = new Map();
  for (let segment = 0; segment < segCount; segment += 1) {
    const end = buffer.readUInt16BE(endCodes + segment * 2);
    const start = buffer.readUInt16BE(startCodes + segment * 2);
    const delta = buffer.readInt16BE(idDeltas + segment * 2);
    const rangeOffset = buffer.readUInt16BE(idRangeOffsets + segment * 2);
    if (start === 0xffff) continue;
    for (let code = start; code <= end && code !== 0x10000; code += 1) {
      let glyph;
      if (rangeOffset === 0) {
        glyph = (code + delta) & 0xffff;
      } else {
        const glyphAddress = idRangeOffsets + segment * 2 + rangeOffset + (code - start) * 2;
        if (glyphAddress + 1 >= buffer.length) continue;
        glyph = buffer.readUInt16BE(glyphAddress);
        if (glyph !== 0) glyph = (glyph + delta) & 0xffff;
      }
      if (glyph) map.set(code, glyph);
    }
  }
  return map;
}

function parseCmapFormat12(buffer, offset) {
  const groups = buffer.readUInt32BE(offset + 12);
  const map = new Map();
  for (let index = 0; index < groups; index += 1) {
    const groupOffset = offset + 16 + index * 12;
    const startChar = buffer.readUInt32BE(groupOffset);
    const endChar = buffer.readUInt32BE(groupOffset + 4);
    const startGlyph = buffer.readUInt32BE(groupOffset + 8);
    for (let code = startChar; code <= endChar; code += 1) map.set(code, startGlyph + (code - startChar));
  }
  return map;
}

function parseCmap(buffer, table) {
  const offset = table.offset;
  const numSubtables = buffer.readUInt16BE(offset + 2);
  const candidates = [];
  for (let index = 0; index < numSubtables; index += 1) {
    const record = offset + 4 + index * 8;
    const platformId = buffer.readUInt16BE(record);
    const encodingId = buffer.readUInt16BE(record + 2);
    const subtableOffset = offset + buffer.readUInt32BE(record + 4);
    const format = buffer.readUInt16BE(subtableOffset);
    // Prefer the full Unicode table (3,10 / format 12) over the BMP one.
    const score = format === 12 ? 3 : format === 4 ? (platformId === 3 ? 2 : 1) : 0;
    if (score) candidates.push({ score, format, subtableOffset, platformId, encodingId });
  }
  candidates.sort((a, b) => b.score - a.score);
  for (const candidate of candidates) {
    const map = candidate.format === 12 ? parseCmapFormat12(buffer, candidate.subtableOffset) : parseCmapFormat4(buffer, candidate.subtableOffset);
    if (map.size) return map;
  }
  throw new Error("The font has no usable Unicode cmap subtable.");
}

function readName(buffer, table) {
  try {
    const offset = table.offset;
    const count = buffer.readUInt16BE(offset + 2);
    const stringOffset = offset + buffer.readUInt16BE(offset + 4);
    for (let index = 0; index < count; index += 1) {
      const record = offset + 6 + index * 12;
      const platformId = buffer.readUInt16BE(record);
      const nameId = buffer.readUInt16BE(record + 6);
      if (nameId !== 6 && nameId !== 4) continue;
      const length = buffer.readUInt16BE(record + 8);
      const start = stringOffset + buffer.readUInt16BE(record + 10);
      const raw = buffer.subarray(start, start + length);
      if (platformId === 3) {
        let text = "";
        for (let cursor = 0; cursor + 1 < raw.length; cursor += 2) text += String.fromCharCode(raw.readUInt16BE(cursor));
        if (text) return text;
      } else if (platformId === 1) {
        const text = raw.toString("latin1");
        if (text) return text;
      }
    }
  } catch { /* a missing name table is not fatal */ }
  return "";
}

function parseTtf(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError("parseTtf needs a Buffer.");
  const tables = readTableDirectory(buffer);
  for (const required of ["head", "hhea", "hmtx", "maxp", "cmap"]) {
    if (!tables.has(required)) throw new Error(`The font is missing the ${required} table.`);
  }
  const head = tables.get("head").offset;
  const unitsPerEm = buffer.readUInt16BE(head + 18);
  const xMin = buffer.readInt16BE(head + 36);
  const yMin = buffer.readInt16BE(head + 38);
  const xMax = buffer.readInt16BE(head + 40);
  const yMax = buffer.readInt16BE(head + 42);
  const indexToLocFormat = buffer.readInt16BE(head + 50);

  const hhea = tables.get("hhea").offset;
  const ascent = buffer.readInt16BE(hhea + 4);
  const descent = buffer.readInt16BE(hhea + 6);
  const numberOfHMetrics = buffer.readUInt16BE(hhea + 34);

  const numGlyphs = buffer.readUInt16BE(tables.get("maxp").offset + 4);
  const hmtx = tables.get("hmtx").offset;
  const cmap = parseCmap(buffer, tables.get("cmap"));

  function advanceFor(glyphId) {
    if (!Number.isInteger(glyphId) || glyphId < 0 || glyphId >= numGlyphs) return 0;
    const index = Math.min(glyphId, numberOfHMetrics - 1);
    return buffer.readUInt16BE(hmtx + index * 4);
  }

  let capHeight = null;
  if (tables.has("OS/2")) {
    const os2 = tables.get("OS/2").offset;
    const version = buffer.readUInt16BE(os2);
    if (version >= 2) capHeight = buffer.readInt16BE(os2 + 88);
  }

  return {
    unitsPerEm,
    numGlyphs,
    ascent,
    descent,
    bbox: { xMin, yMin, xMax, yMax },
    capHeight: capHeight || Math.round(ascent * 0.7),
    indexToLocFormat,
    name: readName(buffer, tables.get("name")) || "Embedded",
    hasGlyphFor(codePoint) { return cmap.has(codePoint); },
    glyphIdFor(codePoint) { return cmap.get(codePoint) || 0; },
    advanceFor,
    advanceForCodePoint(codePoint) { return advanceFor(cmap.get(codePoint) || 0); },
    measure(text) {
      let total = 0;
      for (const character of String(text)) total += advanceFor(cmap.get(character.codePointAt(0)) || 0);
      return total;
    },
    cmapSize: cmap.size,
  };
}

module.exports = Object.freeze({ parseTtf, readTableDirectory, parseCmap });
