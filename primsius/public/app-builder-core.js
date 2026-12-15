(function attachBuilderCore(root, factory) {
  const core = factory();
  if (typeof module === "object" && module.exports) module.exports = core;
  if (root) root.PrimsiusBuilderCore = core;
})(typeof globalThis === "undefined" ? null : globalThis, function makeBuilderCore() {
  "use strict";

  const MAX_PROJECTS = 25;
  const MAX_SOURCE_CHARS = 60000;
  const MAX_DATABASE_SCHEMA_CHARS = 12000;
  const MAX_DATABASE_TABLES = 8;
  const MAX_DATABASE_FIELDS = 16;
  const MAX_CHECKPOINTS_PER_PROJECT = 10;
  const MAX_DIFF_LINES = 12;
  const MAX_PROJECT_MEMORY_CHARS = 5000;
  const MAX_PROJECT_CONTEXT_CHARS = 60000;
  const MAX_PROJECT_CONTEXT_NOTE_CHARS = 3000;
  const MAX_PROJECT_CONTEXT_FILE_CHARS = 12000;
  const MAX_PROJECT_CONTEXT_NOTES = 24;
  const MAX_PROJECT_CONTEXT_FILES = 8;
  const DEFAULT_DATABASE_SCHEMA = '{\n  "tables": []\n}';
  const RESERVED_DATABASE_NAMES = new Set(["id", "_id", "createdat", "updatedat", "__proto__", "prototype", "constructor"]);

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
  }

  function escapeClosingTag(value, tagName) {
    const pattern = new RegExp(`<\\/${tagName}`, "gi");
    return String(value ?? "").replace(pattern, `<\\/${tagName}`);
  }

  function projectSignature(project) {
    const source = JSON.stringify([project?.name || "", project?.html || "", project?.css || "", project?.js || "", project?.database || DEFAULT_DATABASE_SCHEMA]);
    let hash = 2166136261;
    for (let index = 0; index < source.length; index += 1) {
      hash ^= source.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  }

  function compareText(before, after) {
    const oldLines = String(before ?? "").split("\n");
    const newLines = String(after ?? "").split("\n");
    if (oldLines.length === newLines.length && oldLines.every((line, index) => line === newLines[index])) {
      return { addedCount: 0, removedCount: 0, added: [], removed: [] };
    }
    let prefix = 0;
    while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix += 1;
    let oldEnd = oldLines.length - 1;
    let newEnd = newLines.length - 1;
    while (oldEnd >= prefix && newEnd >= prefix && oldLines[oldEnd] === newLines[newEnd]) {
      oldEnd -= 1;
      newEnd -= 1;
    }
    const removed = oldLines.slice(prefix, oldEnd + 1);
    const added = newLines.slice(prefix, newEnd + 1);
    return {
      addedCount: added.length,
      removedCount: removed.length,
      added: added.slice(0, MAX_DIFF_LINES),
      removed: removed.slice(0, MAX_DIFF_LINES),
    };
  }

  function compareProjects(checkpoint, current) {
    const files = [
      { id: "name", label: "اسم المشروع", before: checkpoint?.name, after: current?.name },
      { id: "html", label: "HTML", before: checkpoint?.html, after: current?.html },
      { id: "css", label: "CSS", before: checkpoint?.css, after: current?.css },
      { id: "js", label: "JavaScript", before: checkpoint?.js, after: current?.js },
      { id: "database", label: "مخطط قاعدة البيانات", before: checkpoint?.database || DEFAULT_DATABASE_SCHEMA, after: current?.database || DEFAULT_DATABASE_SCHEMA },
    ];
    const changes = files.map((file) => ({ id: file.id, label: file.label, ...compareText(file.before, file.after) }))
      .filter((change) => change.addedCount || change.removedCount);
    return { changed: changes.length > 0, changes };
  }

  function parseDatabaseSchema(source) {
    if (typeof source === "string" && source.length > MAX_DATABASE_SCHEMA_CHARS) {
      throw new Error(`مخطط قاعدة البيانات يتجاوز ${MAX_DATABASE_SCHEMA_CHARS} حرف.`);
    }
    let parsed = source;
    if (typeof source === "string") {
      try { parsed = JSON.parse(source); }
      catch { throw new Error("صيغة JSON لمخطط قاعدة البيانات غير صالحة."); }
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !Array.isArray(parsed.tables)) {
      throw new Error('يجب أن يحتوي مخطط قاعدة البيانات على قائمة "tables".');
    }
    if (parsed.tables.length > MAX_DATABASE_TABLES) throw new Error(`الحد الأقصى ${MAX_DATABASE_TABLES} جداول لكل مشروع.`);
    const tableNames = new Set();
    const tables = parsed.tables.map((table) => {
      if (!table || typeof table !== "object" || Array.isArray(table) || typeof table.name !== "string" || !Array.isArray(table.fields)) {
        throw new Error("تعريف أحد الجداول غير صالح؛ يلزم name وfields.");
      }
      const name = table.name.trim();
      const foldedTableName = name.toLowerCase();
      if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(name) || RESERVED_DATABASE_NAMES.has(foldedTableName) || tableNames.has(foldedTableName)) {
        throw new Error(`اسم الجدول «${name.slice(0, 40)}» غير صالح أو مكرر.`);
      }
      if (table.fields.length < 1 || table.fields.length > MAX_DATABASE_FIELDS) {
        throw new Error(`يحتاج الجدول «${name}» إلى حقل واحد على الأقل وبحد أقصى ${MAX_DATABASE_FIELDS} حقلًا.`);
      }
      tableNames.add(foldedTableName);
      const fieldNames = new Set();
      const fields = table.fields.map((field) => {
        if (!field || typeof field !== "object" || Array.isArray(field) || typeof field.name !== "string") {
          throw new Error(`تعريف أحد حقول «${name}» غير صالح.`);
        }
        const fieldName = field.name.trim();
        const foldedFieldName = fieldName.toLowerCase();
        if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(fieldName) || RESERVED_DATABASE_NAMES.has(foldedFieldName) || fieldNames.has(foldedFieldName)) {
          throw new Error(`اسم الحقل «${fieldName.slice(0, 40)}» في «${name}» غير صالح أو مكرر.`);
        }
        if (!["text", "number", "boolean"].includes(field.type)) {
          throw new Error(`نوع الحقل «${fieldName}» يجب أن يكون text أو number أو boolean.`);
        }
        if (field.required != null && typeof field.required !== "boolean") throw new Error(`قيمة required للحقل «${fieldName}» يجب أن تكون true أو false.`);
        const maxLength = field.type === "text" ? (field.maxLength == null ? 500 : field.maxLength) : undefined;
        if (field.type === "text" && (!Number.isInteger(maxLength) || maxLength < 1 || maxLength > 2000)) {
          throw new Error(`maxLength للحقل «${fieldName}» يجب أن يكون عددًا بين 1 و2000.`);
        }
        fieldNames.add(foldedFieldName);
        return { name: fieldName, type: field.type, required: field.required === true, ...(field.type === "text" ? { maxLength } : {}) };
      });
      return { name, fields };
    });
    return { tables };
  }

  const MAX_QUALITY_FINDINGS = 80;

  function lineNumberAt(source, offset) {
    return String(source ?? "").slice(0, Math.max(0, offset)).split("\n").length;
  }

  function maskJavaScriptNonCode(source) {
    const chars = String(source || "").split("");
    let state = "code";
    let quote = "";
    const blank = (index) => { if (chars[index] !== "\n" && chars[index] !== "\r") chars[index] = " "; };
    for (let index = 0; index < chars.length; index += 1) {
      const current = chars[index];
      const next = chars[index + 1];
      if (state === "line-comment") {
        if (current === "\n" || current === "\r") state = "code";
        else blank(index);
        continue;
      }
      if (state === "block-comment") {
        if (current === "*" && next === "/") { blank(index); blank(index + 1); index += 1; state = "code"; }
        else blank(index);
        continue;
      }
      if (state === "string") {
        blank(index);
        if (current === "\\" && index + 1 < chars.length) { blank(index + 1); index += 1; }
        else if (current === quote) state = "code";
        continue;
      }
      if (current === "/" && next === "/") { blank(index); blank(index + 1); index += 1; state = "line-comment"; continue; }
      if (current === "/" && next === "*") { blank(index); blank(index + 1); index += 1; state = "block-comment"; continue; }
      if (current === "'" || current === '"' || current === "`") { quote = current; blank(index); state = "string"; }
    }
    return chars.join("");
  }

  function maskJavaScriptRegexLiterals(source) {
    const chars = String(source || "").split("");
    const blank = (start, end) => {
      for (let index = start; index < end; index += 1) if (chars[index] !== "\n" && chars[index] !== "\r") chars[index] = " ";
    };
    const regexAfter = new Set(["start", "(", "[", "{", ",", ";", ":", "=", "==", "===", "!", "?", "&", "&&", "|", "||", "+", "-", "*", "%", "^", "~", "<", ">", "=>", "return", "throw", "case", "delete", "void", "typeof", "instanceof", "in", "of", "yield", "await", "else", "do", "control-close"]);
    const controlWords = new Set(["if", "while", "for", "with", "switch", "catch"]);
    const parentheses = [];
    let previous = "start";
    let previousWord = "";
    let index = 0;
    while (index < chars.length) {
      const character = chars[index];
      if (/\s/.test(character)) { index += 1; continue; }
      if (character === "/" && regexAfter.has(previous)) {
        let escaped = false;
        let inClass = false;
        let close = -1;
        for (let cursor = index + 1; cursor < chars.length && chars[cursor] !== "\n" && chars[cursor] !== "\r"; cursor += 1) {
          const current = chars[cursor];
          if (escaped) { escaped = false; continue; }
          if (current === "\\") { escaped = true; continue; }
          if (current === "[") { inClass = true; continue; }
          if (current === "]") { inClass = false; continue; }
          if (current === "/" && !inClass) { close = cursor; break; }
        }
        if (close >= 0) {
          let end = close + 1;
          while (/[A-Za-z]/.test(chars[end] || "")) end += 1;
          blank(index, end);
          index = end;
          previous = "value";
          previousWord = "";
          continue;
        }
      }
      if (/[A-Za-z_$]/.test(character)) {
        let end = index + 1;
        while (/[\w$]/.test(chars[end] || "")) end += 1;
        const word = source.slice(index, end);
        previous = ["return", "throw", "case", "delete", "void", "typeof", "instanceof", "in", "of", "yield", "await", "else", "do"].includes(word) ? word : "value";
        previousWord = word;
        index = end;
        continue;
      }
      if (character === "(") {
        parentheses.push(controlWords.has(previousWord));
        previous = "(";
        previousWord = "";
        index += 1;
        continue;
      }
      if (character === ")") {
        previous = parentheses.pop() ? "control-close" : "value";
        previousWord = "";
        index += 1;
        continue;
      }
      if (character === "]" || character === "}") previous = "value";
      else if (character === "+" || character === "-") previous = chars[index + 1] === character ? "value" : character;
      else if (character === "&" || character === "|") previous = chars[index + 1] === character ? character + character : character;
      else previous = character;
      previousWord = "";
      index += 1;
    }
    return chars.join("");
  }

  function maskCssNonCode(source) {
    const chars = String(source || "").split("");
    let state = "code";
    let quote = "";
    const blank = (index) => { if (chars[index] !== "\n" && chars[index] !== "\r") chars[index] = " "; };
    for (let index = 0; index < chars.length; index += 1) {
      const current = chars[index];
      const next = chars[index + 1];
      if (state === "comment") {
        if (current === "*" && next === "/") { blank(index); blank(index + 1); index += 1; state = "code"; }
        else blank(index);
        continue;
      }
      if (state === "string") {
        blank(index);
        if (current === "\\" && index + 1 < chars.length) { blank(index + 1); index += 1; }
        else if (current === quote) state = "code";
        continue;
      }
      if (current === "/" && next === "*") { blank(index); blank(index + 1); index += 1; state = "comment"; continue; }
      if (current === "'" || current === '"') { quote = current; blank(index); state = "string"; }
    }
    return chars.join("");
  }

  function skipJavaScriptTrivia(source, start) {
    let index = start;
    while (index < source.length) {
      if (/\s/.test(source[index])) { index += 1; continue; }
      if (source[index] === "/" && source[index + 1] === "/") {
        index += 2;
        while (index < source.length && source[index] !== "\n" && source[index] !== "\r") index += 1;
        continue;
      }
      if (source[index] === "/" && source[index + 1] === "*") {
        const close = source.indexOf("*/", index + 2);
        return close < 0 ? source.length : skipJavaScriptTrivia(source, close + 2);
      }
      break;
    }
    return index;
  }

  function readDatabaseTableArgument(source, start) {
    const index = skipJavaScriptTrivia(source, start);
    if (source[index] === ")" || index >= source.length) return { kind: "missing" };
    const quote = source[index];
    if (quote !== "'" && quote !== '"' && quote !== "`") return { kind: "dynamic" };
    let end = index + 1;
    let escaped = false;
    while (end < source.length) {
      const character = source[end];
      if (escaped) { escaped = false; end += 1; continue; }
      if (character === "\\") { escaped = true; end += 1; continue; }
      if (character === quote) break;
      if (quote === "`" && character === "$" && source[end + 1] === "{") return { kind: "dynamic" };
      end += 1;
    }
    if (end >= source.length || escaped) return { kind: "dynamic" };
    const value = source.slice(index + 1, end);
    return /^[A-Za-z][A-Za-z0-9_]*$/.test(value) ? { kind: "literal", value } : { kind: "dynamic" };
  }

  function skipCssTrivia(source, start) {
    let index = start;
    while (index < source.length) {
      if (/\s/.test(source[index])) { index += 1; continue; }
      if (source[index] === "/" && source[index + 1] === "*") {
        const close = source.indexOf("*/", index + 2);
        return close < 0 ? source.length : skipCssTrivia(source, close + 2);
      }
      break;
    }
    return index;
  }

  function readCssResource(source, start, requiresParen) {
    const index = skipCssTrivia(source, start);
    const quote = source[index];
    if (quote === "'" || quote === '"') {
      let end = index + 1;
      let escaped = false;
      while (end < source.length) {
        const character = source[end];
        if (escaped) { escaped = false; end += 1; continue; }
        if (character === "\\") { escaped = true; end += 1; continue; }
        if (character === quote) break;
        end += 1;
      }
      return end < source.length ? { value: source.slice(index + 1, end), end: end + 1 } : null;
    }
    if (requiresParen && source.slice(index, index + 4).toLowerCase() === "url(") return null;
    let end = index;
    while (end < source.length && source[end] !== ")" && !/[;\n]/.test(source[end])) end += 1;
    const value = source.slice(index, end).replace(/\/\*[\s\S]*?\*\//g, "").trim();
    return value ? { value, end } : null;
  }

  function firstExternalCssResource(source, code) {
    let first = null;
    const isExternal = (value) => !/^(?:data:|blob:|#)/i.test(String(value || "").trim());
    const imports = /@import\b/gi;
    let match;
    while ((match = imports.exec(code))) {
      const after = skipCssTrivia(source, match.index + match[0].length);
      if (code.slice(after, after + 4).toLowerCase() === "url(") continue;
      const resource = readCssResource(source, after, false);
      if (resource && isExternal(resource.value) && (first == null || match.index < first)) first = match.index;
    }
    const urls = /\burl\s*\(/gi;
    while ((match = urls.exec(code))) {
      const resource = readCssResource(source, urls.lastIndex, true);
      if (resource && isExternal(resource.value) && (first == null || match.index < first)) first = match.index;
    }
    return first;
  }

  function parseHtmlAttributes(openingTag) {
    const source = String(openingTag || "").replace(/^<[A-Za-z][\w:-]*/i, "").replace(/\/?\s*>$/, "");
    const attributes = Object.create(null);
    const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let match;
    while ((match = pattern.exec(source))) {
      const name = match[1].toLowerCase();
      if (!Object.hasOwn(attributes, name)) attributes[name] = match[2] ?? match[3] ?? match[4] ?? "";
    }
    return attributes;
  }

  function accessibleText(source) {
    return String(source || "")
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<img\b([^>]*)>/gi, (_whole, attrs) => {
        const alt = parseHtmlAttributes(`<img ${attrs}>`).alt;
        return alt ? ` ${alt} ` : " ";
      })
      .replace(/<[^>]*>/g, " ")
      .replace(/&nbsp;|&#160;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/\s+/g, " ")
      .trim();
  }

  function maskMarkupBodies(source) {
    return String(source || "")
      .replace(/<!--[\s\S]*?-->/g, (block) => block.replace(/[^\n]/g, " "))
      .replace(/(<(script|style)\b(?:"[^"]*"|'[^']*'|[^'">])*>)[\s\S]*?<\/\s*\2\s*>/gi, (block, opening) => {
        const remainder = block.slice(opening.length);
        return opening + remainder.replace(/[^\n]/g, " ");
      });
  }

  function addQualityFinding(findings, { id, area, title, message, file, source, offset, severity = "review" }) {
    if (findings.length >= MAX_QUALITY_FINDINGS) return;
    const line = lineNumberAt(source, offset);
    if (findings.some((finding) => finding.id === id && finding.file === file && finding.line === line)) return;
    findings.push({ id, area, severity, title, message, file, line });
  }

  const MAX_STATIC_PREVIEW_ITERATIONS = 10_000_000;

  function findLoopBodyEnd(source, start) {
    let index = skipJavaScriptTrivia(source, start);
    if (source[index] === "{") {
      let depth = 0;
      for (let cursor = index; cursor < source.length; cursor += 1) {
        if (source[cursor] === "{") depth += 1;
        else if (source[cursor] === "}" && --depth === 0) return { body: source.slice(index + 1, cursor), end: cursor + 1 };
      }
      return { body: source.slice(index + 1), end: source.length };
    }
    let parentheses = 0;
    let brackets = 0;
    let braces = 0;
    for (let cursor = index; cursor < source.length; cursor += 1) {
      const character = source[cursor];
      if (character === "(") parentheses += 1;
      else if (character === ")") parentheses = Math.max(0, parentheses - 1);
      else if (character === "[") brackets += 1;
      else if (character === "]") brackets = Math.max(0, brackets - 1);
      else if (character === "{") braces += 1;
      else if (character === "}") braces = Math.max(0, braces - 1);
      else if (character === ";" && parentheses === 0 && brackets === 0 && braces === 0) return { body: source.slice(index, cursor + 1), end: cursor + 1 };
    }
    return { body: source.slice(index), end: source.length };
  }

  function doWhileBody(source, whileOffset) {
    let close = whileOffset - 1;
    while (close >= 0 && /\s/.test(source[close])) close -= 1;
    if (source[close] !== "}") return null;
    let depth = 0;
    let open = -1;
    for (let index = close; index >= 0; index -= 1) {
      if (source[index] === "}") depth += 1;
      else if (source[index] === "{" && --depth === 0) { open = index; break; }
    }
    if (open < 0 || !/\bdo\s*$/.test(source.slice(0, open))) return null;
    return source.slice(open + 1, close);
  }

  function analyzePreviewExecutionSafety({ html = "", js = "" } = {}) {
    const findings = [];
    let hasBlockingFinding = false;
    const scripts = [{ source: String(js || ""), file: "JavaScript" }];
    const inlineScriptPattern = /(<script\b(?:"[^"]*"|'[^']*'|[^'">])*>)([\s\S]*?)<\/script\s*>/gi;
    for (const match of String(html || "").matchAll(inlineScriptPattern)) {
      const attributes = parseHtmlAttributes(match[1]);
      const type = (attributes.type || "text/javascript").toLowerCase();
      if (!attributes.src && (!type || type === "module" || type === "text/javascript" || type === "application/javascript")) {
        scripts.push({ source: match[2], file: "HTML", baseOffset: match.index + match[1].length });
      }
    }
    const tagPattern = /<[A-Za-z][\w:-]*(?:"[^"]*"|'[^']*'|[^'">])*>/g;
    const eventAttributePattern = /\s(on[a-z]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
    const visibleMarkup = maskMarkupBodies(String(html || ""));
    for (const tag of visibleMarkup.matchAll(tagPattern)) {
      let attribute;
      while ((attribute = eventAttributePattern.exec(tag[0]))) {
        const source = attribute[2] ?? attribute[3] ?? attribute[4] ?? "";
        if (!source) continue;
        const valueOffset = attribute[0].lastIndexOf(source);
        scripts.push({ source, file: "HTML", baseOffset: tag.index + attribute.index + Math.max(0, valueOffset) });
      }
      eventAttributePattern.lastIndex = 0;
      const attributes = parseHtmlAttributes(tag[0]);
      const href = String(attributes.href || "").trim();
      if (/^javascript\s*:/i.test(href)) {
        const code = href.slice(href.indexOf(":") + 1);
        if (code.trim()) scripts.push({ source: code, file: "HTML", baseOffset: tag.index + Math.max(0, tag[0].indexOf(href)) + href.indexOf(":") + 1 });
      }
    }

    for (const script of scripts) {
      const code = maskJavaScriptRegexLiterals(maskJavaScriptNonCode(script.source));
      const candidates = [];
      const addMatches = (expression, kind, getDetails = () => ({})) => {
        expression.lastIndex = 0;
        let match;
        while ((match = expression.exec(code))) candidates.push({ offset: match.index, end: expression.lastIndex, kind, ...getDetails(match) });
      };
      addMatches(/\bwhile\s*\(\s*(?:true|1|!0)\s*\)/g, "constant");
      addMatches(/\bfor\s*\(\s*;\s*;\s*\)/g, "constant");
      addMatches(/\bfor\s*\(\s*(?:let|var|const)\s+([A-Za-z_$][\w$]*)\s*=\s*(\d+)\s*;\s*\1\s*(<|<=)\s*(\d{7,})\s*;\s*\1\s*\+\+\s*\)/g, "large-counted", (match) => ({
        start: Number(match[2]),
        bound: Number(match[4]),
        inclusive: match[3] === "<=",
      }));

      for (const candidate of candidates) {
        const isDoWhile = candidate.kind === "constant" && /\bwhile\b/.test(code.slice(candidate.offset, candidate.end));
        const priorDoBody = isDoWhile ? doWhileBody(code, candidate.offset) : null;
        const body = priorDoBody == null ? findLoopBodyEnd(code, candidate.end).body : priorDoBody;
        const hasPossibleExit = /\b(?:break|return|throw)\b/.test(body);
        const iterationCount = candidate.kind === "large-counted"
          ? Math.max(0, candidate.bound - candidate.start + (candidate.inclusive ? 1 : 0))
          : 0;
        if (candidate.kind === "large-counted" && iterationCount < MAX_STATIC_PREVIEW_ITERATIONS) continue;
        const blocking = !hasPossibleExit;
        if (blocking) hasBlockingFinding = true;
        const id = candidate.kind === "large-counted" ? "large-counted-loop" : "constant-true-loop";
        const title = candidate.kind === "large-counted"
          ? (blocking ? "حلقة بعدّاد تتجاوز حد المعاينة الآمن" : "حلقة كبيرة تحتاج مراجعة")
          : (blocking ? "حلقة لا نهائية واضحة؛ أُوقفت المعاينة" : "حلقة بشرط ثابت تحتاج مراجعة");
        const message = candidate.kind === "large-counted"
          ? `فحص ساكن رصد حلقة for معيارية بحد ${iterationCount.toLocaleString("en-US")} دورة على الأقل. ${blocking ? "لن تُشغّل المعاينة." : "يوجد مسار خروج محتمل، لكن لا يمكن إثبات وصول التنفيذ إليه."} قلّل العمل أو قسّمه إلى دفعات.`
          : (blocking
            ? "الشرط ثابت التحقق ولا يظهر داخل جسم الحلقة break أو return أو throw. أُوقفت المعاينة قبل تشغيل الشيفرة؛ أزل الحلقة أو حوّلها إلى عمل محدود/مجدول."
            : "رُصد شرط حلقة ثابت مع break أو return أو throw محتمل؛ لا يستطيع الفحص إثبات وصول التنفيذ لمسار الخروج، لذا راجع الحلقة بعناية.");
        const source = script.file === "HTML" ? String(html || "") : script.source;
        const offset = (script.baseOffset || 0) + candidate.offset;
        addQualityFinding(findings, {
          id, area: "security", severity: blocking ? "blocking" : "review", title, message,
          file: script.file, source, offset,
        });
      }
    }

    return { safeToRun: !hasBlockingFinding, findings };
  }

  function analyzeProjectQuality({ html, css, js, schema }) {
    const findings = [];
    const allIds = new Set();
    const htmlVisible = maskMarkupBodies(html);
    const labelRanges = [];
    const markupTag = /<[A-Za-z][\w:-]*(?:"[^"]*"|'[^']*'|[^'">])*>/g;
    let markupMatch;
    while ((markupMatch = markupTag.exec(htmlVisible))) {
      const openingTag = markupMatch[0];
      const tagName = openingTag.match(/^<([A-Za-z][\w:-]*)/)[1].toLowerCase();
      const attributes = parseHtmlAttributes(openingTag);
      if (attributes.id) allIds.add(attributes.id);
      if (tagName === "label") labelRanges.push({ start: markupMatch.index, end: -1, id: attributes.for || "" });
    }
    const labels = [...html.matchAll(/<label\b(?:"[^"]*"|'[^']*'|[^'">])*>([\s\S]*?)<\/label\s*>/gi)];
    for (const label of labels) {
      const openingTag = label[0].match(/^<label\b(?:"[^"]*"|'[^']*'|[^'">])*>/i)?.[0] || "<label>";
      const openingAttributes = parseHtmlAttributes(openingTag);
      const range = labelRanges.find((item) => item.start === label.index);
      if (range) range.end = label.index + label[0].length;
      if (openingAttributes.for && !allIds.has(openingAttributes.for)) {
        addQualityFinding(findings, { id: "label-target", area: "accessibility", title: "تسمية حقل لا تشير إلى عنصر", message: `لا يوجد عنصر بالمعرّف «${openingAttributes.for}».`, file: "HTML", source: html, offset: label.index });
      }
    }

    const interactiveBlocks = new Map();
    for (const block of html.matchAll(/<(button|a)\b(?:"[^"]*"|'[^']*'|[^'">])*>([\s\S]*?)<\/\1\s*>/gi)) {
      interactiveBlocks.set(block.index, block[2]);
    }
    const accessibilityRefs = [];
    const tags = /<[A-Za-z][\w:-]*(?:"[^"]*"|'[^']*'|[^'">])*>/g;
    let tagMatch;
    while ((tagMatch = tags.exec(htmlVisible))) {
      const openingTag = tagMatch[0];
      const tagName = openingTag.match(/^<([A-Za-z][\w:-]*)/)[1].toLowerCase();
      const attributes = parseHtmlAttributes(openingTag);
      const offset = tagMatch.index;
      if (attributes["aria-labelledby"] || attributes["aria-describedby"]) {
        accessibilityRefs.push({ value: `${attributes["aria-labelledby"] || ""} ${attributes["aria-describedby"] || ""}`.trim(), offset });
      }
      if (tagName === "img" && attributes.alt == null && attributes["aria-hidden"] !== "true" && attributes.role !== "presentation" && attributes.role !== "none") {
        addQualityFinding(findings, { id: "image-alt", area: "accessibility", title: "صورة بلا نص بديل", message: "أضف alt وصفيًا أو alt فارغًا للصورة الزخرفية.", file: "HTML", source: html, offset });
      }
      if (["button", "a"].includes(tagName)) {
        const innerText = accessibleText(interactiveBlocks.get(offset) || "");
        const hasName = Boolean(attributes["aria-label"]?.trim() || attributes["aria-labelledby"]?.trim() || attributes.title?.trim() || innerText);
        if (!hasName) addQualityFinding(findings, { id: "interactive-name", area: "accessibility", title: "عنصر تفاعلي بلا اسم واضح", message: `أضف نصًا مرئيًا أو aria-label إلى <${tagName}>.`, file: "HTML", source: html, offset });
      }
      if (["input", "select", "textarea"].includes(tagName)) {
        const inputType = (attributes.type || "text").toLowerCase();
        if (tagName === "input" && inputType === "hidden") continue;
        const wrappedByLabel = labelRanges.some((range) => range.start <= offset && range.end >= offset);
        const explicitLabel = attributes.id && labels.some((label) => {
          const openingTag = label[0].match(/^<label\b(?:"[^"]*"|'[^']*'|[^'">])*>/i)?.[0] || "<label>";
          return parseHtmlAttributes(openingTag).for === attributes.id;
        });
        const inputName = inputType === "image" ? attributes.alt : attributes.value;
        const hasAccessibleName = Boolean(attributes["aria-label"]?.trim() || attributes["aria-labelledby"]?.trim() || attributes.title?.trim() || inputName?.trim() || wrappedByLabel || explicitLabel);
        if (!hasAccessibleName) addQualityFinding(findings, { id: "form-label", area: "accessibility", title: "حقل نموذج بلا تسمية", message: "اربط الحقل بعنصر label أو أضف aria-label مناسبًا.", file: "HTML", source: html, offset });
      }
      for (const [attribute, value] of Object.entries(attributes)) {
        if (/^on[a-z]+$/i.test(attribute)) {
          addQualityFinding(findings, { id: "inline-handler", area: "security", title: "معالج JavaScript مضمن في HTML", message: `المعالج ${attribute} يزيد صعوبة مراجعة حدود الثقة؛ انقله إلى مستمع أحداث في JavaScript بعد مراجعته.`, file: "HTML", source: html, offset });
        }
      }
      for (const attribute of ["href", "src", "action", "formaction", "poster", "data"]) {
        const value = String(attributes[attribute] || "").trim();
        if (/^javascript\s*:/i.test(value)) {
          addQualityFinding(findings, { id: "javascript-url", area: "security", title: "عنوان JavaScript قابل للتنفيذ", message: "استبدل javascript: برمز حدث واضح واختبر مصدر القيمة قبل عرضه.", file: "HTML", source: html, offset });
        }
        const resourceAttribute = ["src", "poster", "data"].includes(attribute)
          || (attribute === "href" && (tagName === "link" || tagName === "script"))
          || ((attribute === "action" || attribute === "formaction") && value);
        if (resourceAttribute && value && !/^(?:data:|blob:|#)/i.test(value)) {
          addQualityFinding(findings, { id: "blocked-resource", area: "compatibility", title: "مورد أو إرسال نموذج محظور في بيئة التشغيل", message: "السياسة الحالية تسمح بالموارد المضمنة وdata/blob فقط، وتحظر تحميل الموارد وإرسال النماذج إلى وجهات أخرى.", file: "HTML", source: html, offset });
        }
      }
      if (tagName === "a" && String(attributes.target || "").toLowerCase() === "_blank" && !/\bnoopener\b/i.test(attributes.rel || "")) {
        addQualityFinding(findings, { id: "blank-rel", area: "security", title: "رابط نافذة جديدة بلا noopener", message: "أضف rel=\"noopener\" (ويمكن إضافة noreferrer) إلى target=\"_blank\".", file: "HTML", source: html, offset });
      }
    }
    for (const reference of accessibilityRefs) {
      const missing = reference.value.split(/\s+/).filter((id) => id && !allIds.has(id));
      if (missing.length) addQualityFinding(findings, { id: "aria-reference", area: "accessibility", title: "مرجع ARIA غير موجود", message: `المعرّف غير موجود: ${missing.slice(0, 3).join(", ")}.`, file: "HTML", source: html, offset: reference.offset });
    }

    if (!/<title\b[^>]*>\s*[^<\s][\s\S]*?<\/title\s*>/i.test(html)) {
      addQualityFinding(findings, { id: "page-title", area: "accessibility", title: "عنوان الصفحة غير ظاهر في المصدر", message: "أضف عنصر title داخل head لتوضيح اسم الصفحة في المتصفح وقارئات الشاشة.", file: "HTML", source: html, offset: 0 });
    }

    const schemaTables = new Set((schema?.tables || []).map((table) => table.name.toLowerCase()));
    const databaseErrors = [];
    const dynamicDatabaseCalls = [];
    const scriptSources = [{ source: js, file: "JavaScript", baseOffset: 0 }];
    const inlineScriptPattern = /(<script\b(?:"[^"]*"|'[^']*'|[^'">])*>)([\s\S]*?)<\/script\s*>/gi;
    for (const script of html.matchAll(inlineScriptPattern)) {
      const scriptTag = script[1];
      const attrs = parseHtmlAttributes(scriptTag);
      const type = (attrs.type || "text/javascript").toLowerCase();
      if (!attrs.src && (!type || type === "module" || type === "text/javascript" || type === "application/javascript")) {
        scriptSources.push({ source: script[2], file: "HTML", baseOffset: script.index + script[1].length });
      }
    }
    const databaseMethods = new Set(["list", "create", "update", "remove"]);
    for (const script of scriptSources) {
      const code = script.source;
      const executable = maskJavaScriptNonCode(code);
      const callPattern = /\b(?:window\s*\.\s*)?PrimsiusDB\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g;
      let call;
      while ((call = callPattern.exec(executable))) {
        if (!databaseMethods.has(call[1])) {
          databaseErrors.push(`طريقة ${call[1]} غير متاحة`);
          addQualityFinding(findings, { id: "database-api-method", area: "quality", title: "طريقة قاعدة بيانات غير مدعومة", message: `PrimsiusDB.${call[1]}() خارج واجهة list/create/update/remove.`, file: script.file, source: script.file === "HTML" ? html : code, offset: script.baseOffset + call.index });
          continue;
        }
        const tableArgument = readDatabaseTableArgument(code, callPattern.lastIndex);
        if (tableArgument.kind === "missing") {
          databaseErrors.push(`طريقة ${call[1]} بلا اسم جدول`);
          addQualityFinding(findings, { id: "database-missing-table", area: "quality", title: "استدعاء قاعدة بيانات بلا جدول", message: `PrimsiusDB.${call[1]}() يحتاج اسم جدول كأول وسيط.`, file: script.file, source: script.file === "HTML" ? html : code, offset: script.baseOffset + call.index });
        } else if (tableArgument.kind === "dynamic") {
          dynamicDatabaseCalls.push({ script, index: call.index });
        } else if (!schemaTables.has(tableArgument.value.toLowerCase())) {
          databaseErrors.push(`الجدول ${tableArgument.value} غير موجود`);
          addQualityFinding(findings, { id: "database-table-reference", area: "quality", title: "مرجع إلى جدول غير موجود", message: `PrimsiusDB.${call[1]}() يشير إلى «${tableArgument.value}» غير الموجود في المخطط.`, file: script.file, source: script.file === "HTML" ? html : code, offset: script.baseOffset + call.index });
        }
      }
    }
    for (const call of dynamicDatabaseCalls) {
      addQualityFinding(findings, { id: "database-dynamic-reference", area: "quality", title: "اسم جدول ديناميكي يحتاج مراجعة", message: "تعذّر مطابقة اسم الجدول آليًا؛ يلزم مراجعة يدوية للتأكد من مطابقته للمخطط قبل التنزيل.", file: call.script.file, source: call.script.file === "HTML" ? html : call.script.source, offset: call.script.baseOffset + call.index });
    }

    const jsPatterns = [
      { id: "eval", expression: /\beval\s*\(/g, title: "تشغيل نص ككود", message: "راجع الحاجة إلى eval؛ تجنب تمرير نص غير موثوق إلى منفّذ JavaScript." },
      { id: "dynamic-code", expression: /\b(?:new\s+)?Function\s*\(/g, title: "إنشاء كود ديناميكي", message: "راجع إنشاء الدوال من نص؛ استخدم وظائف ثابتة ومراجعة بدلًا منه." },
      { id: "document-write", expression: /\bdocument\s*\.\s*write(?:ln)?\s*\(/g, title: "كتابة مباشرة إلى المستند", message: "document.write قد يستبدل الصفحة أو يفسر نصًا كـHTML؛ فضّل واجهات DOM آمنة." },
      { id: "html-injection", expression: /\b(?:innerHTML|outerHTML)\s*=(?!=)|\binsertAdjacentHTML\s*\(/g, title: "إدراج HTML خام", message: "تحقق من مصدر البيانات أو استخدم textContent وعُقد DOM عند عرض قيم المستخدم." },
      { id: "network-api", expression: /\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\s*\(|\bEventSource\s*\(|\bsendBeacon\s*\(|\bimportScripts\s*\(/g, title: "طلب شبكة من كود التطبيق", message: "المعاينة والحزمة الحالية تحظر اتصالات الشبكة؛ هذا الطلب لن يعمل ضمن سياسة العزل." },
      { id: "browser-storage", expression: /\blocalStorage\b|\bsessionStorage\b|\bdocument\s*\.\s*cookie\b/g, title: "تخزين متصفح داخل المعاينة المعزولة", message: "قد يفشل التخزين أو لا يتاح في أصل sandbox المعزول؛ استخدم قاعدة المشروع المحلية أو اختبر السلوك صراحةً." },
    ];
    for (const script of scriptSources) {
      const executable = maskJavaScriptNonCode(script.source);
      for (const pattern of jsPatterns) {
        pattern.expression.lastIndex = 0;
        let match;
        while ((match = pattern.expression.exec(executable))) {
          const source = script.file === "HTML" ? html : script.source;
          addQualityFinding(findings, { id: pattern.id, area: pattern.id === "network-api" || pattern.id === "browser-storage" ? "compatibility" : "security", title: pattern.title, message: pattern.message, file: script.file, source, offset: script.baseOffset + match.index });
          if (match[0].length === 0) pattern.expression.lastIndex += 1;
        }
      }
    }

    const cssCode = maskCssNonCode(css);
    const cssResourceOffset = firstExternalCssResource(css, cssCode);
    if (cssResourceOffset != null) {
      addQualityFinding(findings, { id: "css-resource", area: "compatibility", title: "مرجع مورد CSS محظور", message: "المعاينة والحزمة تسمحان بالأنماط المضمنة وdata/blob فقط؛ أدرج الأصول داخل المشروع أو راجعها يدويًا.", file: "CSS", source: css, offset: cssResourceOffset });
    }
    const outlinePattern = /\boutline\s*:\s*(?:none|0)(?:\s*!important)?\s*(?:;|})/i;
    const removesFocusOutline = outlinePattern.test(cssCode);
    if (removesFocusOutline && !/:(?:focus|focus-visible)\b/i.test(cssCode)) {
      const outlineMatch = cssCode.match(outlinePattern);
      addQualityFinding(findings, { id: "focus-outline", area: "accessibility", title: "مؤشر تركيز لوحة المفاتيح قد يكون مخفيًا", message: "إذا أزلت outline، وفّر نمط focus أو focus-visible واضحًا للعناصر التفاعلية.", file: "CSS", source: css, offset: outlineMatch?.index || 0 });
    }
    const motionPattern = /\b(?:animation|transition)\s*:\s*([^;}]+)(?:;|})/i;
    const motionMatch = cssCode.match(motionPattern);
    const motionValue = motionMatch?.[1]?.trim().toLowerCase() || "";
    const hasMotion = Boolean(motionMatch && motionValue !== "none" && !/^(?:0|0s|0ms)(?:\s|$)/.test(motionValue));
    if (hasMotion && !/@media\s*\([^)]*prefers-reduced-motion/i.test(cssCode)) {
      addQualityFinding(findings, { id: "reduced-motion", area: "accessibility", title: "لا يظهر دعم تقليل الحركة", message: "إذا كان التحريك ملحوظًا، أضف تفضيل prefers-reduced-motion لتقليل الحركة للمستخدمين الذين يطلبون ذلك.", file: "CSS", source: css, offset: motionMatch?.index || 0 });
    }

    const previewSafety = analyzePreviewExecutionSafety({ html, js });
    findings.push(...previewSafety.findings);
    const schemaUsagePassed = Boolean(schema) && databaseErrors.length === 0;
    const schemaUsageMessage = !schema
      ? "يُستكمل فحص مراجع الجداول بعد إصلاح مخطط البيانات."
      : databaseErrors.length
        ? databaseErrors.slice(0, 3).join("؛ ")
        : dynamicDatabaseCalls.length
          ? "اجتازت المراجع الثابتة القابلة للفحص المطابقة؛ الأسماء الديناميكية تحتاج مراجعة يدوية ولا يمكن إثباتها بهذا الفحص."
          : "تطابقت مراجع الجداول الثابتة القابلة للفحص مع واجهة CRUD والمخطط.";
    return { findings, schemaUsagePassed, schemaUsageMessage, previewSafety };
  }

  function validateProject(project) {
    const name = String(project?.name || "").trim();
    const html = String(project?.html || "");
    const css = String(project?.css || "");
    const js = String(project?.js || "");
    const database = typeof project?.database === "string" ? project.database : DEFAULT_DATABASE_SCHEMA;
    const checks = [
      { id: "name", label: "اسم المشروع موجود", passed: Boolean(name) },
      { id: "markup", label: "محتوى HTML موجود", passed: Boolean(html.trim()) },
      { id: "size", label: "حجم ملفات الواجهة ضمن الحد الآمن", passed: [html, css, js].every((part) => part.length <= MAX_SOURCE_CHARS) },
      { id: "database-size", label: "حجم مخطط قاعدة البيانات ضمن الحد الآمن", passed: database.length <= MAX_DATABASE_SCHEMA_CHARS },
    ];

    const markupWithoutScripts = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "").replace(/<!--[\s\S]*?-->/g, "");
    const ids = [...markupWithoutScripts.matchAll(/\bid\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)]
      .map((match) => (match[1] ?? match[2] ?? match[3] ?? "").trim())
      .filter(Boolean);
    checks.push({ id: "ids", label: "معرّفات العناصر غير مكررة", passed: ids.length === new Set(ids).size });

    let databasePassed = true;
    let databaseMessage = "تم التحقق من الجداول والحقول المسموح بها.";
    let parsedSchema = null;
    try { parsedSchema = parseDatabaseSchema(database); }
    catch (error) { databasePassed = false; databaseMessage = error.message; }
    checks.push({ id: "database-schema", label: "مخطط قاعدة البيانات صالح", passed: databasePassed, ...(databasePassed ? {} : { message: databaseMessage }) });

    const quality = analyzeProjectQuality({ html, css, js, schema: parsedSchema });
    checks.push({
      id: "database-usage",
      label: "مراجع الجداول الثابتة القابلة للفحص تطابق المخطط",
      passed: databasePassed ? quality.schemaUsagePassed : null,
      ...(quality.schemaUsageMessage ? { message: quality.schemaUsageMessage } : {}),
    });

    const previewSafetyBlocked = !quality.previewSafety.safeToRun;
    checks.push({
      id: "preview-safety",
      label: "لا تظهر حلقة مباشرة قد تحتجز المعاينة",
      passed: !previewSafetyBlocked,
      ...(previewSafetyBlocked ? { message: "أُوقفت المعاينة قبل تنفيذ حلقة واضحة بلا مسار خروج ظاهر." } : {}),
    });

    const inlineScripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)].map((match) => match[1]);
    const scripts = [...inlineScripts, js].filter((script) => script.trim());
    const canCompileHere = typeof process !== "undefined" && Boolean(process.versions?.node);
    let syntaxPassed = canCompileHere ? true : null;
    if (canCompileHere) {
      for (const script of scripts) {
        try {
          // Compilation only: source code is never run by this validator.
          new Function(script);
        } catch {
          syntaxPassed = false;
          break;
        }
      }
    }
    checks.push({ id: "syntax", label: "صياغة JavaScript سليمة", passed: syntaxPassed });
    return { passed: checks.every((check) => check.passed !== false), checks, findings: quality.findings };
  }

  function buildDocument(project, options = {}) {
    const name = escapeHtml(String(project?.name || "تطبيقي"));
    const css = escapeClosingTag(project?.css || "", "style");
    const js = escapeClosingTag(project?.js || "", "script");
    const html = String(project?.html || "");
    let offlineDatabaseShim = "";
    try {
      if (parseDatabaseSchema(project?.database || DEFAULT_DATABASE_SCHEMA).tables.length) {
        offlineDatabaseShim = `<script>(() => { const unavailable = () => Promise.reject(new Error("قاعدة البيانات متاحة داخل معاينة Primsius المحلية فقط.")); window.PrimsiusDB = Object.freeze({ list: unavailable, create: unavailable, update: unavailable, remove: unavailable }); })();<\\/script>`;
      }
    } catch {}
    const instrument = options.token ? `<script>
      (() => {
        const token = ${JSON.stringify(String(options.token))};
        const send = (type, details = {}) => parent.postMessage({ channel: "primsius-preview", token, type, ...details }, "*");
        window.addEventListener("error", (event) => send("error", { message: String(event.message || "خطأ JavaScript").slice(0, 240) }));
        window.addEventListener("unhandledrejection", (event) => send("error", { message: String(event.reason?.message || event.reason || "وعد غير معالج").slice(0, 240) }));
        window.addEventListener("load", () => send("ready"), { once: true });
      })();
    <\\/script>` : "";

    return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">
<title>${name}</title>
<style>${css}</style>
${instrument}
</head>
<body>
${html}
${offlineDatabaseShim}
<script>${js}<\\/script>
</body>
</html>`;
  }

  function safeTimestamp(value, fallback = Date.now()) {
    const timestamp = Number(value);
    return Number.isSafeInteger(timestamp) && timestamp >= 0 && timestamp <= 8_640_000_000_000_000 ? timestamp : fallback;
  }

  function safeProjectContext(context) {
    const source = context && typeof context === "object" ? context : {};
    let remaining = MAX_PROJECT_CONTEXT_CHARS;
    const bounded = (value, limit) => {
      const text = typeof value === "string" ? value : "";
      const result = text.slice(0, Math.min(limit, remaining));
      remaining -= result.length;
      return result;
    };
    const memory = bounded(source.memory, MAX_PROJECT_MEMORY_CHARS);
    const notes = Array.isArray(source.notes) ? source.notes.slice(0, MAX_PROJECT_CONTEXT_NOTES).map((item) => {
      if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id) return null;
      return {
        id: item.id.slice(0, 120),
        kind: item.kind === "decision" ? "decision" : "note",
        title: bounded(item.title, 120).trim().slice(0, 120) || (item.kind === "decision" ? "قرار" : "ملاحظة"),
        content: bounded(item.content, MAX_PROJECT_CONTEXT_NOTE_CHARS),
        createdAt: safeTimestamp(item.createdAt),
        updatedAt: safeTimestamp(item.updatedAt, safeTimestamp(item.createdAt)),
      };
    }).filter(Boolean) : [];
    const files = Array.isArray(source.files) ? source.files.slice(0, MAX_PROJECT_CONTEXT_FILES).map((item) => {
      if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id) return null;
      const name = String(item.name || "").replace(/[\\/\u0000-\u001f]/g, "_").trim().slice(0, 180);
      if (!/\.(txt|md|json|csv)$/i.test(name)) return null;
      return {
        id: item.id.slice(0, 120),
        name,
        content: bounded(item.content, MAX_PROJECT_CONTEXT_FILE_CHARS),
        createdAt: safeTimestamp(item.createdAt),
      };
    }).filter(Boolean) : [];
    return { memory, notes, files };
  }

  function safeProject(project) {
    const source = project && typeof project === "object" ? project : {};
    const clean = (value) => typeof value === "string" ? value.slice(0, MAX_SOURCE_CHARS) : "";
    const cleanDatabase = (value) => {
      if (typeof value === "string") return value.slice(0, MAX_DATABASE_SCHEMA_CHARS);
      if (value && typeof value === "object") {
        try { return JSON.stringify(value).slice(0, MAX_DATABASE_SCHEMA_CHARS); } catch {}
      }
      return DEFAULT_DATABASE_SCHEMA;
    };
    const checkpoints = Array.isArray(source.checkpoints) ? source.checkpoints.slice(0, MAX_CHECKPOINTS_PER_PROJECT).map((item) => {
      if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id) return null;
      return {
        id: item.id.slice(0, 120),
        name: clean(item.name).trim().slice(0, 80) || "نقطة حفظ",
        ...(typeof item.label === "string" && item.label.trim() ? { label: clean(item.label).trim().slice(0, 80) } : {}),
        html: clean(item.html),
        css: clean(item.css),
        js: clean(item.js),
        database: cleanDatabase(item.database),
        createdAt: safeTimestamp(item.createdAt),
      };
    }).filter(Boolean) : [];
    return {
      id: typeof source.id === "string" ? source.id.slice(0, 120) : "",
      name: clean(source.name).trim().slice(0, 80) || "تطبيقي",
      html: clean(source.html),
      css: clean(source.css),
      js: clean(source.js),
      database: cleanDatabase(source.database),
      createdAt: safeTimestamp(source.createdAt),
      updatedAt: safeTimestamp(source.updatedAt),
      checkpoints,
      context: safeProjectContext(source.context),
    };
  }

  function parseGeneratedProject(responseText) {
    let text = String(responseText || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    const firstBrace = text.indexOf("{");
    const lastBrace = text.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) text = text.slice(firstBrace, lastBrace + 1);
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw new Error("لم أستطع قراءة مشروع من رد الذكاء الاصطناعي؛ جرّب وصفًا أبسط."); }
    const source = parsed && typeof parsed === "object" && parsed.project && typeof parsed.project === "object" ? parsed.project : parsed;
    if (!source || typeof source !== "object" || typeof source.html !== "string" || !source.html.trim()) {
      throw new Error("رد الذكاء الاصطناعي لا يحتوي على صفحة HTML صالحة.");
    }
    const fields = { html: source.html, css: source.css ?? "", js: source.js ?? "" };
    if ([fields.html, fields.css, fields.js].some((value) => typeof value !== "string" || value.length > MAX_SOURCE_CHARS)) {
      throw new Error("أحد ملفات المشروع الناتج أكبر من الحد المسموح.");
    }
    const databaseSource = source.database == null ? DEFAULT_DATABASE_SCHEMA : (typeof source.database === "string" ? source.database : JSON.stringify(source.database));
    let database;
    try { database = JSON.stringify(parseDatabaseSchema(databaseSource), null, 2); }
    catch (error) { throw new Error(`مخطط قاعدة البيانات الناتج غير صالح: ${error.message}`); }
    return {
      name: typeof source.name === "string" && source.name.trim() ? source.name.trim().slice(0, 80) : "تطبيق جديد",
      html: fields.html,
      css: fields.css,
      js: fields.js,
      database,
    };
  }

  return {
    MAX_PROJECTS,
    MAX_SOURCE_CHARS,
    MAX_DATABASE_SCHEMA_CHARS,
    MAX_DATABASE_TABLES,
    MAX_DATABASE_FIELDS,
    MAX_CHECKPOINTS_PER_PROJECT,
    MAX_PROJECT_MEMORY_CHARS,
    MAX_PROJECT_CONTEXT_CHARS,
    MAX_PROJECT_CONTEXT_NOTE_CHARS,
    MAX_PROJECT_CONTEXT_FILE_CHARS,
    MAX_PROJECT_CONTEXT_NOTES,
    MAX_PROJECT_CONTEXT_FILES,
    DEFAULT_DATABASE_SCHEMA,
    analyzePreviewExecutionSafety,
    buildDocument,
    compareProjects,
    parseDatabaseSchema,
    parseGeneratedProject,
    projectSignature,
    safeProject,
    safeProjectContext,
    validateProject,
  };
});
