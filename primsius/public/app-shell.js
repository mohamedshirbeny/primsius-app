"use strict";

// The app shell: one page, three sections, one navigation.
//
//   #/office            the office: departments, staff, a meeting
//   #/board             the board: a panel and a decision
//   #/project/<id>      one project: its facts, its tools, its decisions
//
// Nothing here invents a number. Facts, gaps, tools results and decisions all come
// from the server, and an unreachable server is said out loud.

const shell = {
  projects: [],
  projectId: "",
  tools: {},
  loaded: { office: false, board: false },
  busy: false,
};

const $ = (id) => document.getElementById(id);

function esc(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function arabicDigits(value) {
  return String(value).replace(/[0-9]/g, (digit) => String.fromCharCode(0x0660 + Number(digit)));
}

function fmtDate(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return new Intl.DateTimeFormat("ar-EG", { year: "numeric", month: "long", day: "numeric" }).format(date);
}

function money(value, currency) {
  if (value == null || value === "") return "—";
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  return `${arabicDigits(number.toLocaleString("en-US"))} ${currency || "جنيه"}`;
}

// ---------------------------------------------------------------- tools

const TOOLS = {
  tentel: [{
    id: "quote",
    title: "عرض سعر — مسودة",
    note: "يُبنى على قائمة أسعار تجريبية معلَّمة، ولا يُرسل إلى أحد. الهدف أن ترى الأرقام قبل أن تعِد العميل.",
    endpoint: "/api/business/quote",
    pdfName: "tentel-quote-draft.pdf",
    fields: [
      { name: "customer", label: "العميل", type: "text", placeholder: "اسم الشركة" },
      { name: "lines", label: "عدد الخطوط", type: "number" },
      { name: "lineType", label: "نوع الخط", type: "select", options: [["landline", "أرضي"], ["leased", "مؤجر"]] },
      { name: "marginPercent", label: "الهامش ٪", type: "number" },
    ],
    summary: (data) => {
      const quote = data.quote || {};
      const rows = [
        ["الإجمالي", money(quote.total, "جنيه")],
        ["تكلفة WE", money(quote.unitCostTotal, "جنيه")],
        ["قيمة الهامش", money(quote.marginValue, "جنيه")],
        ["صلاحية العرض", quote.validityDays ? `${arabicDigits(quote.validityDays)} يومًا` : "—"],
      ];
      return { rows, missing: quote.missing || [], note: quote.sample ? "الأسعار تجريبية ومعلَّمة كتجريبية." : "" };
    },
  }],
  "dr-shark": [{
    id: "feasibility",
    title: "ورقة قرار جدوى",
    note: "تُملأ من أرقامك أنت. أي خانة ناقصة تظهر كبيانات ناقصة، ولا تُخمَّن.",
    endpoint: "/api/business/feasibility",
    pdfName: "feasibility-sheet.pdf",
    fields: [
      { name: "price", label: "سعر البيع للعبوة", type: "number", value: "25" },
      { name: "unitCost", label: "تكلفة العبوة", type: "number", value: "15.2" },
      { name: "monthlyVolume", label: "الكمية الشهرية", type: "number", value: "500" },
      { name: "fixedMonthlyCost", label: "المصاريف الثابتة شهريًا", type: "number" },
      { name: "biggestRisk", label: "أكبر خطر متوقع", type: "text", placeholder: "مثال: سعر الكيس المطبوع" },
    ],
    summary: (data) => {
      const sheet = data.sheet || {};
      const rows = [
        ["القرار", sheet.call || "—"],
        ["هامش الوحدة", money(sheet.contribution, "جنيه")],
        ["نقطة التعادل", sheet.breakEvenUnits == null ? "—" : `${arabicDigits(sheet.breakEvenUnits)} عبوة`],
        ["الربح الشهري", money(sheet.monthlyProfit, "جنيه")],
      ];
      return { rows, missing: sheet.missing || [], note: (sheet.reasoning || []).join(" ") };
    },
  }],
  vverse: [],
  prometheus: [{
    id: "forge",
    title: "أدوات مولّدة (tool-forge)",
    kind: "listing",
    note: "كل أداة ولّدها tool-forge داخل التطبيق، وحالتها. القائمة للقراءة فقط؛ لا شيء يُنفَّذ من هنا.",
    endpoint: "/api/forge",
  }],
};

// ---------------------------------------------------------------- sections

function setConn(text, offline) {
  const node = $("app-conn");
  if (!node) return;
  node.textContent = text;
  node.classList.toggle("is-off", Boolean(offline));
}

async function getJson(url) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `تعذر تحميل البيانات (${response.status}).`);
  }
  return response.json();
}

async function loadProjects() {
  const data = await getJson("/api/projects");
  shell.projects = data.projects || [];
  return shell.projects;
}

function renderProjectTabs() {
  const box = $("project-tabs");
  box.innerHTML = shell.projects.map((project) => `
    <button class="proj-tab" type="button" data-project="${esc(project.id)}" aria-pressed="${shell.projectId === project.id}">
      <span class="proj-tab-name">${esc(project.name)}</span>
      <span class="proj-tab-kind">${esc(project.kind)}</span>
    </button>`).join("");
  for (const button of box.querySelectorAll(".proj-tab")) {
    button.addEventListener("click", () => { location.hash = `#/project/${button.dataset.project}`; });
  }
}

function toolCard(projectId, tool) {
  if (tool.kind === "listing") {
    return `<div class="tool-card" data-tool="${esc(tool.id)}">
      <div class="tool-title">${esc(tool.title)}</div>
      <p class="tool-note">${esc(tool.note)}</p>
      <div class="office-actions">
        <button class="office-primary" type="button" data-run-tool="${esc(tool.id)}">اعرض القائمة</button>
      </div>
      <p class="office-status" data-tool-status role="status" aria-live="polite"></p>
      <div class="tool-out" data-tool-out hidden></div>
    </div>`;
  }
  const fields = tool.fields.map((field) => {
    const value = field.value == null ? "" : ` value="${esc(field.value)}"`;
    if (field.type === "select") {
      return `<label class="tool-field"><span>${esc(field.label)}</span>
        <select data-field="${esc(field.name)}">${field.options.map(([key, label]) => `<option value="${esc(key)}">${esc(label)}</option>`).join("")}</select>
      </label>`;
    }
    return `<label class="tool-field"><span>${esc(field.label)}</span>
      <input data-field="${esc(field.name)}" type="${field.type === "number" ? "number" : "text"}" step="any"${value} placeholder="${esc(field.placeholder || "")}">
    </label>`;
  }).join("");
  return `<div class="tool-card" data-tool="${esc(tool.id)}">
    <div class="tool-title">${esc(tool.title)}</div>
    <p class="tool-note">${esc(tool.note)}</p>
    <div class="tool-fields">${fields}</div>
    <div class="office-actions">
      <button class="office-primary" type="button" data-run-tool="${esc(tool.id)}">احسب</button>
      <button class="office-ghost" type="button" data-pdf-tool="${esc(tool.id)}">نزّل PDF</button>
    </div>
    <p class="office-status" data-tool-status role="status" aria-live="polite"></p>
    <div class="tool-out" data-tool-out hidden></div>
  </div>`;
}

function readToolFields(card) {
  const body = {};
  for (const input of card.querySelectorAll("[data-field]")) {
    const name = input.dataset.field;
    const raw = input.value;
    body[name] = input.type === "number" ? (raw === "" ? null : Number(raw)) : raw;
  }
  return body;
}

function renderToolResult(card, tool, data) {
  const out = card.querySelector("[data-tool-out]");
  const status = card.querySelector("[data-tool-status]");
  const summary = tool.summary(data);
  status.textContent = "";
  status.classList.remove("is-error");
  out.hidden = false;
  out.innerHTML = `
    ${summary.rows.map(([key, value]) => `<div class="kv"><span>${esc(key)}</span><b>${esc(value)}</b></div>`).join("")}
    ${summary.missing.length ? `<div class="tool-missing">بيانات ناقصة: ${esc(summary.missing.join("، "))}</div>` : ""}
    ${summary.note ? `<div class="decision-meta">${esc(summary.note)}</div>` : ""}`;
}

async function runListing(tool, card) {
  const status = card.querySelector("[data-tool-status]");
  const out = card.querySelector("[data-tool-out]");
  status.textContent = "جارٍ التحميل…";
  status.classList.remove("is-error");
  try {
    const data = await getJson(tool.endpoint);
    const tools = data.tools || [];
    out.hidden = false;
    out.innerHTML = tools.length
      ? tools.map((item) => `<div class="kv"><span>${esc(item.name || item.id)}</span><b>${esc(item.status || "")}</b></div>`).join("")
      : `<div class="decision-meta">لا أدوات مولّدة بعد. تُبنى من أداة tool-forge عندما تحتاج واحدة.</div>`;
    status.textContent = `${arabicDigits(tools.length)} أداة.`;
  } catch (error) {
    status.textContent = error.message;
    status.classList.add("is-error");
  }
}

async function runTool(projectId, tool, card) {
  const status = card.querySelector("[data-tool-status]");
  status.textContent = "جارٍ الحساب…";
  status.classList.remove("is-error");
  try {
    const response = await fetch(tool.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(readToolFields(card)),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "تعذر تنفيذ الأداة.");
    renderToolResult(card, tool, data);
  } catch (error) {
    status.textContent = error.message;
    status.classList.add("is-error");
  }
}

async function downloadToolPdf(projectId, tool, card) {
  const status = card.querySelector("[data-tool-status]");
  status.textContent = "جارٍ تجهيز PDF…";
  status.classList.remove("is-error");
  try {
    const response = await fetch(`${tool.endpoint}.pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(readToolFields(card)),
    });
    if (!response.ok) throw new Error("تعذر توليد PDF.");
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = tool.pdfName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    status.textContent = "نزل الملف.";
  } catch (error) {
    status.textContent = error.message;
    status.classList.add("is-error");
  }
}

function decisionsBlock(decisions) {
  if (!decisions.length) {
    return `<p class="decision-empty">لا قرار مسجَّل لهذا المشروع بعد. أي قرار تعقده من المكتب أو المجلس ويسمّي المشروع يُكتب هنا بتاريخه.</p>`;
  }
  return `<div class="decisions-list">${decisions.map((entry) => `
    <div class="decision-row">
      <div class="decision-q">${esc(entry.question)}</div>
      <div class="decision-meta">${esc(fmtDate(entry.savedAt))} · ${esc(entry.panelLabel || "لجنة")}</div>
      <div class="decision-counts">نفّذ ${arabicDigits(entry.counts.go)} · انتظر ${arabicDigits(entry.counts.wait)} · لا ${arabicDigits(entry.counts.no)} · خارج العدسة ${arabicDigits(entry.counts.outOfLens)}</div>
      ${entry.settlingQuestion ? `<div class="decision-meta">السؤال الذي يحسمه: ${esc(entry.settlingQuestion)}</div>` : ""}
    </div>`).join("")}</div>`;
}

async function renderProject(id) {
  const body = $("project-body");
  shell.projectId = id;
  renderProjectTabs();
  body.innerHTML = `<p class="office-status">جارٍ تحميل المشروع…</p>`;
  try {
    const [facts, decisions] = await Promise.all([
      getJson(`/api/projects/${encodeURIComponent(id)}`),
      getJson(`/api/projects/${encodeURIComponent(id)}/decisions`),
    ]);
    const project = facts.project;
    const tools = TOOLS[id] || [];
    body.innerHTML = `
      <section class="office-card">
        <div class="proj-head">
          <h1 class="proj-title">${esc(project.name)}</h1>
          <p class="proj-context">${esc(project.kind)}${project.context ? ` — ${esc(project.context)}` : ""}</p>
          <p class="proj-counts">${arabicDigits(facts.facts.length)} واقعة موثقة · ${arabicDigits(facts.missing.length)} معلومة ناقصة · ${arabicDigits(decisions.decisions.length)} قرار مسجَّل</p>
        </div>
      </section>

      <section class="office-card">
        <h2 class="office-card-title">وقائع موثقة</h2>
        <p class="office-hint">كل واقعة بمصدرها وتاريخ قراءتها. ما ليس هنا لا يُدَّعى.</p>
        ${facts.facts.map((fact) => `<div class="fact">
          <span class="fact-line">${esc(fact.statement)}</span>
          <span class="fact-src">${esc(fact.source)} · ${esc(fact.date)}</span>
        </div>`).join("")}
        <div class="drawer-label">معلومات ناقصة</div>
        <ul class="missing-list">${facts.missing.map((item) => `<li>${esc(item.statement)} — ${esc(item.why)}</li>`).join("")}</ul>
      </section>

      <section class="office-card">
        <h2 class="office-card-title">أدوات المشروع</h2>
        ${tools.length
          ? tools.map((tool) => toolCard(id, tool)).join("")
          : `<p class="decision-empty">لا أداة تنفيذية لهذا المشروع بعد. الأداة تُبنى عندما يصير لها مدخل حقيقي؛ ولن تُخترع أداة لتُملأ الفراغ.</p>`}
      </section>

      <section class="office-card">
        <h2 class="office-card-title">القرارات</h2>
        <p class="office-hint">كل قرار يسمّي هذا المشروع يُسجَّل هنا. افتحه في المجلس لتراه كاملًا.</p>
        ${decisionsBlock(decisions.decisions)}
        <div class="office-actions">
          <a class="office-ghost" href="#/board?project=${encodeURIComponent(id)}">افتح المجلس لهذا المشروع</a>
        </div>
      </section>`;

    for (const card of body.querySelectorAll(".tool-card")) {
      const tool = tools.find((item) => item.id === card.dataset.tool);
      if (!tool) continue;
      card.querySelector("[data-run-tool]").addEventListener("click", () => (tool.kind === "listing" ? runListing(tool, card) : runTool(id, tool, card)));
      card.querySelector("[data-pdf-tool]").addEventListener("click", () => downloadToolPdf(id, tool, card));
    }
  } catch (error) {
    body.innerHTML = `<section class="office-card"><p class="office-status is-error">${esc(error.message)}</p></section>`;
  }
}

// ---------------------------------------------------------------- router

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [path, query] = raw.split("?");
  const parts = path.split("/").filter(Boolean);
  return { view: parts[0] || "office", id: parts[1] || "", params: new URLSearchParams(query || "") };
}

function setNav(view) {
  const active = view === "project" ? "project" : view;
  for (const link of document.querySelectorAll(".app-nav a")) {
    if (link.dataset.nav === active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

async function route() {
  const { view, id, params } = parseHash();
  const target = view === "board" ? "board" : view === "project" ? "project" : "office";
  for (const section of document.querySelectorAll(".app-view")) {
    section.hidden = section.dataset.view !== target;
  }
  setNav(target);
  window.scrollTo(0, 0);

  if (target === "project") {
    const wanted = id || (shell.projects[0] && shell.projects[0].id);
    if (!wanted) { $("project-body").innerHTML = `<p class="office-status">لا مشاريع مسجلة.</p>`; return; }
    await renderProject(wanted);
    return;
  }

  if (target === "board" && window.PrimsiusBoard) {
    const decision = params.get("decision");
    const panel = params.get("panel");
    const project = params.get("project");
    if (panel) window.PrimsiusBoard.setPanel(panel);
    if (project) window.PrimsiusBoard.setProject(project);
    if (decision) window.PrimsiusBoard.setDecision(decision);
    if (decision && params.get("run") === "1") await window.PrimsiusBoard.run();
    return;
  }

  if (target === "office" && window.PrimsiusOffice) {
    const dept = params.get("dept");
    const project = params.get("project");
    const decision = params.get("decision");
    if (dept || project || decision) {
      await window.PrimsiusOffice.open({ dept, project, decision });
    }
  }
}

async function boot() {
  const ok = await (window.PrimsiusConnection ? window.PrimsiusConnection.check() : Promise.resolve(true));
  if (ok) setConn("متصل بحاسوبك", false);
  else setConn("لا اتصال بالحاسوب", true);
  try {
    await loadProjects();
  } catch (error) {
    setConn("لا اتصال بالحاسوب", true);
    $("project-body").innerHTML = `<section class="office-card"><p class="office-status is-error">${esc(error.message)}</p></section>`;
  }
  await route();
}

window.addEventListener("hashchange", () => { route().catch(() => {}); });
window.addEventListener("online", () => { setConn("جارٍ التحقق…", false); });
window.addEventListener("offline", () => { setConn("لا اتصال بالحاسوب", true); });
boot().catch(() => { setConn("لا اتصال بالحاسوب", true); });
