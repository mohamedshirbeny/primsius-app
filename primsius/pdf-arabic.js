"use strict";

// Arabic shaping and bidi-lite for the PDF renderer.
//
// The PDF text operators write glyphs left to right, so an Arabic line has to
// arrive here already shaped (isolated/final/initial/medial forms) and already
// in visual order. The form table in pdf-arabic-forms.json is not typed in by
// hand: it is derived from the font's own cmap plus Unicode NFKC decomposition,
// so a presentation form always points at the letter it actually belongs to.
//
// Joining rules implemented here are the standard ones:
//   - a letter takes a medial form when the previous letter joins forward and a
//     following Arabic letter joins backward;
//   - a right-joining letter (ا د ذ ر ز و and the hamza forms) never joins
//     forward, so it can only be isolated or final;
//   - lam + alef becomes the lam-alef ligature, final if it joins what precedes it;
//   - tashkeel is transparent: it does not break joining and keeps its place.

const FORMS = require("./pdf-arabic-forms.json");

const ARABIC_START = 0x0600;
const ARABIC_END = 0x06ff;
const PRESENTATION_START = 0xfe70;
const PRESENTATION_END = 0xfeff;
const LAM = 0x0644;
const ALEFS = new Set([0x0627, 0x0622, 0x0623, 0x0625]);
const LAM_ALEF_ISOLATED = 0xfefb;
const LAM_ALEF_FINAL = 0xfefc;

function isTashkeel(codePoint) {
  return (codePoint >= 0x064b && codePoint <= 0x0652) || codePoint === 0x0670 || codePoint === 0x0640 || codePoint === 0x0653 || codePoint === 0x0654 || codePoint === 0x0655;
}

function isArabicLetter(codePoint) {
  return codePoint >= ARABIC_START && codePoint <= ARABIC_END && !isTashkeel(codePoint);
}

function isPresentationForm(codePoint) {
  return codePoint >= PRESENTATION_START && codePoint <= PRESENTATION_END;
}

function formOf(codePoint) {
  return FORMS[String.fromCodePoint(codePoint)] || null;
}

function joinsForward(codePoint) {
  const entry = formOf(codePoint);
  return Boolean(entry && entry.dual);
}

function joinsBackward(codePoint) {
  // Every Arabic letter connects to what precedes it; the hamza and the
  // standalone marks do not, and they are not letters in this table.
  return isArabicLetter(codePoint) && Boolean(formOf(codePoint));
}

function isArabicDigit(codePoint) {
  // Arabic-Indic digits sit inside the Arabic block but read left to right, so
  // they must not be reversed with the run around them: ٢٠٢٦ stays ٢٠٢٦.
  return (codePoint >= 0x0660 && codePoint <= 0x0669) || (codePoint >= 0x06f0 && codePoint <= 0x06f9);
}

function isRtl(codePoint) {
  return isArabicLetter(codePoint) || isPresentationForm(codePoint);
}

// Digits (Arabic-Indic or Latin) and the separators inside a number belong to the
// run they sit in: «عبوة ٥ لتر» keeps the ٥ between the two words instead of
// jumping to one end of the line.
function isNumberCharacter(codePoint) {
  if (isArabicDigit(codePoint)) return true;
  if (codePoint >= 0x30 && codePoint <= 0x39) return true;
  return codePoint === 0x2e || codePoint === 0x2c || codePoint === 0x25 || codePoint === 0x2f || codePoint === 0x3a || codePoint === 0x2d;
}

// Shapes one logical run of Arabic text into presentation forms, in logical order.
function shapeArabic(text) {
  const codePoints = [...String(text)].map((character) => character.codePointAt(0));
  const output = [];
  for (let index = 0; index < codePoints.length; index += 1) {
    const current = codePoints[index];
    if (isTashkeel(current)) { output.push(current); continue; }
    if (!isArabicLetter(current)) { output.push(current); continue; }

    // Lam + alef is one glyph, not two.
    if (current === LAM) {
      let next = index + 1;
      while (next < codePoints.length && isTashkeel(codePoints[next])) next += 1;
      if (next < codePoints.length && ALEFS.has(codePoints[next])) {
        let previous = index - 1;
        while (previous >= 0 && isTashkeel(codePoints[previous])) previous -= 1;
        const connectedBefore = previous >= 0 && joinsForward(codePoints[previous]);
        output.push(connectedBefore ? LAM_ALEF_FINAL : LAM_ALEF_ISOLATED);
        index = next;
        continue;
      }
    }

    let previous = index - 1;
    while (previous >= 0 && isTashkeel(codePoints[previous])) previous -= 1;
    let following = index + 1;
    while (following < codePoints.length && isTashkeel(codePoints[following])) following += 1;

    const connectsBack = previous >= 0 && joinsForward(codePoints[previous]);
    const connectsForward = following < codePoints.length && joinsBackward(codePoints[following]);
    const entry = formOf(current);

    if (!entry) { output.push(current); continue; }
    if (connectsBack && connectsForward && entry.medial != null) output.push(entry.medial);
    else if (connectsBack && entry.final != null) output.push(entry.final);
    else if (connectsForward && entry.initial != null) output.push(entry.initial);
    else output.push(entry.isolated);
  }
  return output;
}

// Splits a line into runs of Arabic and non-Arabic text. A run is a unit that
// keeps its own internal order; only the run order is reversed for RTL text.
// Spaces and punctuation carry no direction of their own. They stay with the run
// they are written in, so «ديسمبر ٢٠٢٦» keeps its space instead of having the
// number pulled into a separate run and glued to the word.
function isNeutral(codePoint) {
  return codePoint === 0x20 || codePoint === 0x09
    || codePoint === 0x2014 || codePoint === 0x2013 || codePoint === 0x060c
    || codePoint === 0x061f || codePoint === 0x061b
    || codePoint === 0x28 || codePoint === 0x29 || codePoint === 0xab || codePoint === 0xbb
    || codePoint === 0x22 || codePoint === 0x27 || codePoint === 0x21;
}

function splitRuns(text) {
  const runs = [];
  let current = null;
  for (const character of String(text)) {
    const codePoint = character.codePointAt(0);
    const rtl = isRtl(codePoint);
    if (current && (isNumberCharacter(codePoint) || isNeutral(codePoint))) { current.text += character; continue; }
    if (!current || current.rtl !== rtl) {
      current = { rtl, text: "" };
      runs.push(current);
    }
    current.text += character;
  }
  return runs;
}

// Reverse a run for display, then put every number back in its own order so the
// digits read left to right inside the reversed line.
function reverseKeepingNumbers(codePoints) {
  const reversed = [...codePoints].reverse();
  const result = [];
  let index = 0;
  while (index < reversed.length) {
    if (!isNumberCharacter(reversed[index])) { result.push(reversed[index]); index += 1; continue; }
    let end = index;
    while (end < reversed.length && isNumberCharacter(reversed[end])) end += 1;
    const chunk = reversed.slice(index, end).reverse();
    result.push(...chunk);
    index = end;
  }
  return result;
}

// Logical text -> visual order, shaped. Numbers and Latin words stay readable.
function shapeLine(text) {
  const runs = splitRuns(text);
  const shaped = runs.map((run) => (run.rtl ? shapeArabic(run.text) : [...run.text].map((character) => character.codePointAt(0))));
  const ordered = [];
  for (let index = shaped.length - 1; index >= 0; index -= 1) {
    const run = runs[index];
    const codePoints = shaped[index];
    if (run.rtl) ordered.push(...reverseKeepingNumbers(codePoints));
    else ordered.push(...codePoints);
  }
  return ordered;
}

// Whole-line visual order for a right-to-left paragraph: reverse the shaped
// sequence, then put every non-Arabic island (a Latin word, a number, a URL) back
// in its own order. A Latin word inside an Arabic sentence therefore stays where
// it was written instead of jumping to the far end of the line.
function visualOrder(text) {
  const shaped = shapeArabic(text);
  const reversed = [...shaped].reverse();
  const result = [];
  let index = 0;
  while (index < reversed.length) {
    if (isRtl(reversed[index])) { result.push(reversed[index]); index += 1; continue; }
    let end = index;
    while (end < reversed.length && !isRtl(reversed[end])) end += 1;
    // The space that separated this island from the Arabic word before it is now
    // sitting after the island; move it back so «تكلفة WE» keeps its gap.
    if (reversed[end] === 0x20 && end + 1 < reversed.length && isRtl(reversed[end + 1])) {
      result.push(0x20);
      result.push(...reversed.slice(index, end).reverse());
      index = end + 1;
      continue;
    }
    result.push(...reversed.slice(index, end).reverse());
    index = end;
  }
  return result;
}

function hasArabic(text) {
  return [...String(text)].some((character) => isArabicLetter(character.codePointAt(0)));
}

module.exports = Object.freeze({
  shapeArabic,
  shapeLine,
  visualOrder,
  splitRuns,
  hasArabic,
  isArabicLetter,
  isArabicDigit,
  isNumberCharacter,
  isNeutral,
  reverseKeepingNumbers,
  isTashkeel,
  joinsForward,
  FORMS,
});
