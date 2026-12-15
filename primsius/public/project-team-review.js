(function attachProjectTeamReview(root, factory) {
  const review = factory();
  if (typeof module === "object" && module.exports) module.exports = review;
  if (root) root.PrimsiusProjectTeamReview = review;
})(typeof globalThis === "undefined" ? null : globalThis, function makeProjectTeamReview() {
  "use strict";

  const FILES = Object.freeze({
    "index.html": Object.freeze({ field: "html", label: "HTML", maxChars: 60000 }),
    "styles.css": Object.freeze({ field: "css", label: "CSS", maxChars: 60000 }),
    "app.js": Object.freeze({ field: "js", label: "JavaScript", maxChars: 60000 }),
    "database.json": Object.freeze({ field: "database", label: "مخطط قاعدة البيانات", maxChars: 12000 }),
  });
  const SNAPSHOT_FIELDS = Object.freeze(["html", "css", "js", "database"]);
  const DEFAULT_DATABASE_SCHEMA = '{\n  "tables": []\n}';
  const MOCK_MARKERS = Object.freeze({
    frontend: Object.freeze({ path: "index.html", marker: "<!-- Primsius mock proposal: frontend review marker -->" }),
    backend: Object.freeze({ path: "app.js", marker: "// Primsius mock proposal: backend review marker" }),
    tests: Object.freeze({ path: "app.js", marker: "// Primsius mock proposal: test review marker" }),
  });
  const FILE_PATHS = Object.freeze(Object.keys(FILES));

  function isPlainObject(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === null || (Object.prototype.toString.call(value) === "[object Object]" && Object.getPrototypeOf(prototype) === null);
  }

  function validateProjectFiles(value) {
    if (!isPlainObject(value) || Object.keys(value).some((key) => !SNAPSHOT_FIELDS.includes(key))) {
      throw Object.assign(new Error("ملفات المشروع المرفقة للمراجعة غير صالحة."), { status: 400 });
    }
    const files = {
      html: value.html,
      css: value.css,
      js: value.js,
      database: value.database == null ? DEFAULT_DATABASE_SCHEMA : value.database,
    };
    for (const [field, content] of Object.entries(files)) {
      const maximum = field === "database" ? 12000 : 60000;
      if (typeof content !== "string" || content.length > maximum) {
        throw Object.assign(new Error(`محتوى ملف المشروع «${field}» غير صالح أو يتجاوز الحد المسموح.`), { status: 400 });
      }
    }
    if (!files.html.trim()) throw Object.assign(new Error("ملف HTML للمشروع فارغ؛ لا يمكن إعداد مقترح قابل للتطبيق."), { status: 400 });
    return files;
  }

  function validateChange(change, files, allowedPaths = FILE_PATHS) {
    if (!isPlainObject(change) || Object.keys(change).some((key) => !["path", "before", "after"].includes(key))
      || typeof change.path !== "string" || !Object.hasOwn(FILES, change.path)) {
      throw new Error("مسار المقترح غير مسموح؛ لم تُقبل أي تغييرات.");
    }
    if (!Array.isArray(allowedPaths) || !allowedPaths.includes(change.path)) {
      throw new Error("المقترح يغيّر ملفًا غير محدد للمشاركة أو خارج نطاق الدور؛ لم تُقبل أي تغييرات.");
    }
    const definition = FILES[change.path];
    if (typeof change.before !== "string" || typeof change.after !== "string"
      || change.before.length > definition.maxChars || change.after.length > definition.maxChars) {
      throw new Error("محتوى المقترح غير صالح أو أكبر من الحد؛ لم تُقبل أي تغييرات.");
    }
    if (files && change.before !== files[definition.field]) {
      throw new Error("أساس المقترح لا يطابق الملف الحالي؛ أُوقف إعداد التغيير.");
    }
    if (change.before === change.after) throw new Error("المقترح لا يغيّر الملف؛ لم تُقبل أي تغييرات.");
    return { path: change.path, before: change.before, after: change.after };
  }

  function makeMockChange(role, files) {
    const template = MOCK_MARKERS[role];
    if (!template) return null;
    const definition = FILES[template.path];
    const before = files[definition.field];
    if (typeof before !== "string") return null;
    if (before.split("\n").includes(template.marker)) return null;
    const separator = before && !before.endsWith("\n") ? "\n" : "";
    const after = `${before}${separator}${template.marker}\n`;
    if (after.length > definition.maxChars) return null;
    return validateChange({ path: template.path, before, after }, files);
  }

  function applyChangesToFiles(snapshot, changes) {
    const files = validateProjectFiles(snapshot);
    if (!Array.isArray(changes) || changes.length > 24) throw new Error("قائمة تغييرات المشروع غير صالحة.");
    for (const rawChange of changes) {
      const change = validateChange(rawChange, files);
      files[FILES[change.path].field] = change.after;
    }
    return files;
  }

  function createPreflightProject(project, changes) {
    if (!isPlainObject(project)) throw new Error("نسخة المشروع المقترحة غير صالحة.");
    const snapshot = validateProjectFiles({
      html: project.html,
      css: project.css,
      js: project.js,
      database: project.database == null ? DEFAULT_DATABASE_SCHEMA : project.database,
    });
    return { name: typeof project.name === "string" ? project.name : "", ...applyChangesToFiles(snapshot, changes) };
  }

  function diffHunk(change, contextLines = 2) {
    const before = String(change?.before ?? "").split("\n");
    const after = String(change?.after ?? "").split("\n");
    let prefix = 0;
    while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix += 1;
    let beforeEnd = before.length - 1;
    let afterEnd = after.length - 1;
    while (beforeEnd >= prefix && afterEnd >= prefix && before[beforeEnd] === after[afterEnd]) {
      beforeEnd -= 1;
      afterEnd -= 1;
    }
    const lines = [];
    const prefixStart = Math.max(0, prefix - contextLines);
    for (let index = prefixStart; index < prefix; index += 1) lines.push(`  ${before[index]}`);
    for (let index = prefix; index <= beforeEnd; index += 1) lines.push(`− ${before[index]}`);
    for (let index = prefix; index <= afterEnd; index += 1) lines.push(`+ ${after[index]}`);
    const suffixStart = beforeEnd + 1;
    for (let offset = 0; offset < contextLines && suffixStart + offset < before.length; offset += 1) {
      lines.push(`  ${before[suffixStart + offset]}`);
    }
    return { lines, removedCount: Math.max(0, beforeEnd - prefix + 1), addedCount: Math.max(0, afterEnd - prefix + 1) };
  }

  function changesAreApplied(snapshot, changes) {
    if (!Array.isArray(changes) || !changes.length) return false;
    let files;
    try { files = validateProjectFiles(snapshot); } catch { return false; }
    const finalByField = new Map();
    for (const change of changes) {
      if (!change || !Object.hasOwn(FILES, change.path) || typeof change.after !== "string") return false;
      finalByField.set(FILES[change.path].field, change.after);
    }
    return [...finalByField].every(([field, expected]) => files[field] === expected);
  }

  return Object.freeze({
    FILES,
    FILE_PATHS,
    SNAPSHOT_FIELDS,
    DEFAULT_DATABASE_SCHEMA,
    applyChangesToFiles,
    createPreflightProject,
    changesAreApplied,
    diffHunk,
    makeMockChange,
    validateChange,
    validateProjectFiles,
  });
});
