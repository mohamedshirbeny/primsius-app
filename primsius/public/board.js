"use strict";

// Wrapped in a function scope so the office and the board can share one page:
// two classic scripts that both declare `state` would collide.
(function () {
// Board page: pick a panel, type a decision, read the seats. All text is Arabic
// RTL; the numbers come from the server so the page never invents a seat count.

const state = { panels: [], pending: [], selected: "all", lastDecision: "", running: false, project: "" };

// In the one-app shell the office section already owns "empty-seats"/"empty-title",
// so the board falls back to its prefixed ids.
const el = (id) => document.getElementById(id) || document.getElementById(`board-${id}`);

const STANCE = {
  go: { label: "نفّذ", cls: "stance-go" },
  wait: { label: "انتظر", cls: "stance-wait" },
  no: { label: "لا", cls: "stance-no" },
  out_of_lens: { label: "خارج العدسة", cls: "stance-out" },
};

const EXAMPLES = [
  "هل أبدأ اختبار ٥٠٠ عبوة الآن أم أنتظر؟",
  "هل أخفض سعر العبوة إلى ٢٠ جنيهًا؟",
  "هل أوظّف شخصًا للتعبئة بدل أن أعبّئ بنفسي؟",
];

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function setStatus(text, isError) {
  const node = el("status");
  node.textContent = text || "";
  node.classList.toggle("is-error", Boolean(isError));
}

function renderPanels() {
  const grid = el("panel-grid");
  const everyone = `<button class="panel-chip" type="button" data-panel="all" aria-pressed="${state.selected === "all"}">
      <span class="chip-label">الجميع</span><span class="chip-count">${state.totalLive || ""}</span>
    </button>`;
  const chips = state.panels.map((panel) => `
    <button class="panel-chip" type="button" data-panel="${escapeHtml(panel.id)}" aria-pressed="${state.selected === panel.id}">
      <span class="chip-label">${escapeHtml(panel.label)}</span><span class="chip-count">${panel.count}</span>
    </button>`).join("");
  grid.innerHTML = everyone + chips;
  for (const button of grid.querySelectorAll(".panel-chip")) {
    button.addEventListener("click", () => {
      state.selected = button.dataset.panel;
      renderPanels();
      el("panel-hint").textContent = state.selected === "all"
        ? "«الجميع» يدعو كل المقاعد؛ قد يتفق كثيرون، وهذا نفسه نتيجة تُقال."
        : "التخصص الواحد يجلس وحده افتراضيًا. «الجميع» يدعو كل المقاعد.";
    });
  }
}

function renderExamples() {
  const row = el("examples");
  row.innerHTML = EXAMPLES.map((text) => `<button class="example-chip" type="button">${escapeHtml(text)}</button>`).join("");
  for (const button of row.querySelectorAll(".example-chip")) {
    button.addEventListener("click", () => { el("decision").value = button.textContent; el("decision").focus(); });
  }
}

function renderEmptySeats() {
  const list = el("empty-seats");
  if (!state.pending.length) {
    list.innerHTML = `<li>لا مقاعد خالية الآن: كل مقعد يقوم على مصدر قُرئ.</li>`;
    return;
  }
  list.innerHTML = state.pending.map((seat) => `<li><span class="empty-name">${escapeHtml(seat.name)}</span> — ${escapeHtml(seat.reason)}</li>`).join("");
}

function seatCard(read) {
  const stance = STANCE[read.stance] || { label: read.stance, cls: "stance-out" };
  const lines = read.lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("");
  const source = read.source
    ? `<span class="seat-source">المصدر: <a href="${escapeHtml(read.source.url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(read.source.title || read.source.url)}</a></span>`
    : `<span class="seat-source">بلا مصدر — مقعد غير مبني</span>`;
  return `<article class="seat">
    <div class="seat-top">
      <span class="seat-name">${escapeHtml(read.name)}</span>
      <span class="stance ${stance.cls}">${escapeHtml(stance.label)}</span>
    </div>
    <span class="seat-disc">${escapeHtml(read.disciplineLabel || "")}</span>
    <ul class="seat-lines">${lines}</ul>
    ${source}
  </article>`;
}

function renderResult(payload) {
  const { result, report } = payload;
  const results = el("results");
  const reads = result.reads.map((read) => ({ ...read, disciplineLabel: (result.disciplineLabels || {})[read.discipline] || "" }));
  const rows = reads.map((read) => {
    const stance = STANCE[read.stance] || { label: read.stance };
    const on = read.stance === "out_of_lens" ? "خارج العدسة، لا موقف" : (read.onWhat || "لا خلاف مسجّل مع بقية العدسات");
    return `<tr><td>${escapeHtml(read.name)}</td><td>${escapeHtml(stance.label)}</td><td>${escapeHtml(on)}</td></tr>`;
  }).join("");
  results.innerHTML = `
    <section class="board-card">
      <div class="result-head">
        <p class="result-panel">${escapeHtml(result.panel.label)}</p>
        <p class="result-note">${escapeHtml(result.panelNote || "")}</p>
      </div>
      <p class="board-hint">${escapeHtml(result.missingEvidence || "")}</p>
      <div class="result-grid">${reads.map(seatCard).join("")}</div>
    </section>
    <section class="board-card">
      <h2 class="board-card-title">أين يتفقون وأين يختلفون</h2>
      <p class="board-hint">${escapeHtml((report.sections.find((s) => s.heading === "أين يتفقون وأين يختلفون") || {}).paragraphs?.[0] || "")}</p>
      <table class="matrix"><thead><tr><th>المستشار</th><th>الموقف</th><th>على أي شيء</th></tr></thead><tbody>${rows}</tbody></table>
    </section>
    <section class="board-card settle">
      <h2 class="board-card-title">السؤال الذي يحسم القرار</h2>
      <p class="settle-q">${escapeHtml(result.settlingQuestion)}</p>
      <p class="settle-num">الرقم الغائب الذي يغيّر الجواب: <strong>${escapeHtml(result.missingNumber || "لا رقم غائب يمنع القرار الآن")}</strong></p>
    </section>`;
  results.hidden = false;
  el("download").disabled = false;
}

async function loadIndex() {
  const response = await fetch("/api/board/index", { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("تعذر تحميل فهرس المجلس.");
  const data = await response.json();
  state.panels = data.disciplines;
  state.pending = data.pending;
  state.totalLive = data.live;
  el("board-counts").textContent = `${data.live} مقعدًا مبنيًا في ${data.disciplines.length} تخصصًا · ${data.empty} مقعد خالٍ · كل مبدأ بمصدر قُرئ`;
  renderPanels();
  renderEmptySeats();
}

async function run() {
  if (state.running) return;
  const decision = el("decision").value.trim();
  if (!decision) { setStatus("اكتب القرار أولًا.", true); return; }
  state.running = true;
  el("run").disabled = true;
  setStatus("المجلس يقرأ…");
  try {
    const body = { decision, context: {} };
    if (state.selected !== "all") body.panel = { discipline: state.selected };
    else body.panel = "all";
    if (state.project) body.projectId = state.project;
    const response = await fetch("/api/board/decide", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "تعذر تشغيل المجلس.");
    payload.result.disciplineLabels = payload.disciplineLabels || {};
    state.lastDecision = decision;
    renderResult(payload);
    setStatus(`انتهى: ${payload.result.panel.label}.`);
    // A link can ask for the answer without moving the page (?quiet=1), which is
    // how a screenshot of the whole board is taken without a scrolled viewport.
    const quiet = new URLSearchParams((location.hash.split("?")[1] || "")).get("quiet") === "1";
    if (!quiet) el("results").scrollIntoView({ block: "start" });
  } catch (error) {
    setStatus(error.message || "تعذر تشغيل المجلس.", true);
  } finally {
    state.running = false;
    el("run").disabled = false;
  }
}

async function download() {
  const decision = el("decision").value.trim() || state.lastDecision;
  if (!decision) { setStatus("اكتب القرار أولًا.", true); return; }
  setStatus("يجهّز الـPDF…");
  try {
    const body = { decision, context: {} };
    body.panel = state.selected === "all" ? "all" : { discipline: state.selected };
    const response = await fetch("/api/board/decide.pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error("تعذر إنشاء الـPDF.");
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "board-decision.pdf";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setStatus("التقرير نُزّل.");
  } catch (error) {
    setStatus(error.message || "تعذر إنشاء الـPDF.", true);
  }
}

el("run").addEventListener("click", run);
el("download").addEventListener("click", download);
renderExamples();

const inShell = Boolean(document.getElementById("app-nav"));
const ready = loadIndex().catch((error) => { setStatus(error.message, true); });

// The shell drives the board through these hooks so a link can open a panel and
// put a question in front of it without a second copy of the page.
window.PrimsiusBoard = {
  ready,
  run: async () => { await ready; return run(); },
  setDecision(text) { el("decision").value = String(text || ""); },
  setPanel(panel) { state.selected = panel || "all"; renderPanels(); },
  setProject(id) { state.project = String(id || ""); },
};

if (!inShell) {
  // A decision can arrive in the link (?panel=finance&decision=...), which makes a
  // specific question shareable and lets the page be checked without clicking.
  const params = new URLSearchParams(location.search);
  const linkedPanel = params.get("panel");
  const linkedDecision = params.get("decision");
  if (linkedDecision) el("decision").value = linkedDecision;
  if (linkedPanel) state.selected = linkedPanel;

  ready.then(() => (linkedDecision ? run() : null)).catch((error) => setStatus(error.message, true));
}
})();
