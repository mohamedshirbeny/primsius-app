"use strict";

// Wrapped in a function scope so the office and the board can share one page:
// two classic scripts that both declare `state` would collide.
(function () {
// The office page: departments are the 13 disciplines, staff are the board seats,
// a meeting is the existing board decision path. Nothing here invents a seat or a
// fact; counts and facts come from the server.

const state = { index: null, projects: [], picked: new Set(), project: "", lastDecision: "", busy: false };
let fromLink = false;
// In the one-app shell the office is a section, not the page: the shell owns
// routing and the project strip opens the project section.
const inShell = Boolean(document.getElementById("app-nav"));

const el = (id) => document.getElementById(id);
const STANCE = {
  go: { label: "نفّذ", cls: "stance-go" },
  wait: { label: "انتظر", cls: "stance-wait" },
  no: { label: "لا", cls: "stance-no" },
  out_of_lens: { label: "خارج العدسة", cls: "stance-out" },
};

function esc(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Arabic-Indic digits with a space before them: a Latin digit set against an
// Arabic word loses its space in the shaped line ("و3" is not a typo).
function arabicDigits(value) {
  return String(value).replace(/[0-9]/g, (digit) => String.fromCharCode(0x0660 + Number(digit)));
}

function initials(name) {
  return String(name || "?").split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("");
}

function setStatus(text, isError) {
  const node = el("office-status");
  node.textContent = text || "";
  node.classList.toggle("is-error", Boolean(isError));
}

// The source line already carries a date for most facts ("ذاكرة: ... (٢٠٢٦-١٢-٠٩)").
// Show the fact's own date only when the source has no year of its own, so the
// reader does not see the same date twice on one line.
function sourceWithDate(fact) {
  return /(20\d\d|٢٠\d\d)/.test(String(fact.source || "")) ? fact.source : `${fact.source} · ${fact.date}`;
}

function renderProjects() {
  const strip = el("project-strip");
  strip.innerHTML = state.projects.map((project) => `
    <button class="project-chip" type="button" data-project="${esc(project.id)}" aria-pressed="${state.project === project.id}">
      <span class="project-name">${esc(project.name)}</span>
      <span class="project-kind">${esc(project.kind)}</span>
      <span class="project-meta">${project.facts} واقعة موثقة · ${project.missing} ناقصة</span>
    </button>`).join("");
  for (const button of strip.querySelectorAll(".project-chip")) {
    button.addEventListener("click", () => {
      if (inShell) { location.hash = `#/project/${button.dataset.project}`; return; }
      state.project = state.project === button.dataset.project ? "" : button.dataset.project;
      el("meeting-project").value = state.project;
      renderProjects();
      showProjectFacts(state.project);
    });
  }
}

async function showProjectFacts(id) {
  const box = el("project-facts");
  if (!id) { box.hidden = true; box.innerHTML = ""; return; }
  const response = await fetch(`/api/projects/${encodeURIComponent(id)}`);
  if (!response.ok) { box.hidden = true; return; }
  const data = await response.json();
  box.hidden = false;
  box.innerHTML = `
    <p class="office-hint">ما نعرفه عن ${esc(data.project.name)}، ومن أين، ومتى. وما لا نعرفه مذكور كما هو.</p>
    ${data.facts.map((fact) => `<div class="fact"><span class="fact-line">${esc(fact.statement)}</span><span class="fact-src">${esc(sourceWithDate(fact))}</span></div>`).join("")}
    <div class="drawer-label">معلومات ناقصة</div>
    <ul class="missing-list">${data.missing.map((item) => `<li>${esc(item.statement)} — ${esc(item.why)}</li>`).join("")}</ul>`;
}

function renderDepartments() {
  const grid = el("dept-grid");
  grid.innerHTML = state.index.disciplines.map((dept) => {
    const names = dept.seats.slice(0, 3).map((seat) => seat.name).join("، ");
    const more = dept.count > 3 ? ` و${arabicDigits(dept.count - 3)} آخرين` : "";
    return `<button class="dept" type="button" data-dept="${esc(dept.id)}" aria-pressed="false">
      <span class="dept-top"><span class="dept-name">${esc(dept.label)}</span><span class="dept-count">${dept.count}</span></span>
      <span class="dept-staff">${esc(names)}${esc(more)}</span>
    </button>`;
  }).join("");
  for (const button of grid.querySelectorAll(".dept")) {
    button.addEventListener("click", () => openDepartment(button.dataset.dept, button));
  }
}

function openDepartment(id, button) {
  const dept = state.index.disciplines.find((item) => item.id === id);
  if (!dept) return;
  for (const other of el("dept-grid").querySelectorAll(".dept")) other.setAttribute("aria-pressed", String(other === button));
  const detail = el("dept-detail");
  detail.hidden = false;
  el("dept-detail-title").textContent = `${dept.label} — ${dept.count} مقعدًا`;
  el("staff-grid").innerHTML = dept.seats.map((seat) => `
    <button class="staff" type="button" data-seat="${esc(seat.id)}">
      <span class="avatar">${esc(initials(seat.name))}</span>
      <span class="staff-name">${esc(seat.name)}</span>
    </button>`).join("");
  for (const staff of el("staff-grid").querySelectorAll(".staff")) {
    staff.addEventListener("click", () => openSeat(staff.dataset.seat));
  }
  if (!fromLink && !inShell) detail.scrollIntoView({ block: "nearest" });
}

async function openSeat(id) {
  const response = await fetch(`/api/board/lens?id=${encodeURIComponent(id)}`);
  if (!response.ok) { setStatus("تعذر فتح هذا المقعد.", true); return; }
  const lens = await response.json();
  const drawer = el("staff-drawer");
  drawer.hidden = false;
  drawer.innerHTML = `
    <div class="drawer-head">
      <div>
        <div class="drawer-name">${esc(lens.name)}</div>
        <div class="drawer-disc">${esc(lens.disciplineLabel)}</div>
      </div>
      <button class="drawer-close" type="button" id="drawer-close">إغلاق</button>
    </div>
    <div class="drawer-grid">
      <div class="drawer-block"><div class="drawer-label">الأسئلة الثلاثة</div><div class="drawer-text"><ol>${lens.questions.map((q) => `<li>${esc(q)}</li>`).join("")}</ol></div></div>
      <div class="drawer-block"><div class="drawer-label">يرفض على الفور</div><div class="drawer-text">${esc(lens.rejects)}</div></div>
      <div class="drawer-block"><div class="drawer-label">الرقم الذي يطلبه</div><div class="drawer-text">${esc(lens.numberDemanded)}</div></div>
      <div class="drawer-block"><div class="drawer-label">طريقة فشله المعروفة</div><div class="drawer-text">${esc(lens.failureMode)}</div></div>
      <div class="drawer-block">
        <div class="drawer-label">المبدأ ومصدره</div>
        <div class="drawer-text">${esc(lens.principle.claim)}</div>
        <p class="quote">${esc(lens.principle.quote)}</p>
        <div class="fact-src">${esc(lens.principle.sourceTitle)} — <a href="${esc(lens.principle.sourceUrl)}" target="_blank" rel="noreferrer noopener">${esc(lens.principle.sourceUrl)}</a> · قُرئ ${esc(lens.principle.readAt)}</div>
      </div>
    </div>`;
  el("drawer-close").addEventListener("click", () => { drawer.hidden = true; });
}

function renderPicks() {
  const box = el("meeting-picks");
  box.innerHTML = state.index.disciplines.map((dept) => `
    <button class="pick" type="button" data-dept="${esc(dept.id)}" aria-pressed="${state.picked.has(dept.id)}">${esc(dept.label)} (${dept.count})</button>`).join("");
  for (const button of box.querySelectorAll(".pick")) {
    button.addEventListener("click", () => {
      const id = button.dataset.dept;
      if (state.picked.has(id)) state.picked.delete(id); else state.picked.add(id);
      renderPicks();
    });
  }
}

function renderEmptySeats() {
  const list = el("empty-seats");
  list.innerHTML = state.index.pending.length
    ? state.index.pending.map((seat) => `<li><strong>${esc(seat.name)}</strong> — ${esc(seat.reason)}</li>`).join("")
    : "<li>لا مقاعد خالية: كل مقعد يقوم على مصدر قُرئ.</li>";
}

function seatCard(read, labels) {
  const stance = STANCE[read.stance] || { label: read.stance, cls: "stance-out" };
  const source = read.source
    ? `<span class="seat-source">المصدر: <a href="${esc(read.source.url)}" target="_blank" rel="noreferrer noopener">${esc(read.source.title || read.source.url)}</a></span>`
    : "";
  return `<article class="seat">
    <div class="seat-top"><span class="seat-name">${esc(read.name)}</span><span class="stance ${stance.cls}">${esc(stance.label)}</span></div>
    <span class="seat-source">${esc(labels[read.discipline] || "")}</span>
    <ul class="seat-lines">${read.lines.map((line) => `<li>${esc(line)}</li>`).join("")}</ul>
    ${source}
  </article>`;
}

function renderResult(payload) {
  const { result, report, disciplineLabels } = payload;
  const rows = result.reads.map((read) => {
    const stance = STANCE[read.stance] || { label: read.stance };
    const on = read.stance === "out_of_lens" ? "خارج العدسة، لا موقف" : (read.onWhat || "لا خلاف مسجّل");
    return `<tr><td>${esc(read.name)}</td><td>${esc(stance.label)}</td><td>${esc(on)}</td></tr>`;
  }).join("");
  const projectBlock = result.project ? `
    <section class="office-card">
      <h2 class="office-card-title">وقائع ${esc(result.project.project.name)}</h2>
      ${result.project.facts.map((fact) => `<div class="fact"><span class="fact-line">${esc(fact.statement)}</span><span class="fact-src">${esc(fact.source)} · ${esc(fact.date)}</span></div>`).join("")}
      <div class="drawer-label" style="margin-top:10px">معلومات ناقصة</div>
      <ul class="missing-list">${result.project.missing.map((item) => `<li>${esc(item.statement)} — ${esc(item.why)}</li>`).join("")}</ul>
    </section>` : "";
  const box = el("office-results");
  box.hidden = false;
  box.innerHTML = `
    <section class="office-card">
      <div class="result-head"><p class="result-panel">${esc(result.panel.label)}</p><p class="result-note">${esc(result.panelNote || "")}</p></div>
      <div class="result-grid">${result.reads.map((read) => seatCard(read, disciplineLabels || {})).join("")}</div>
    </section>
    ${projectBlock}
    <section class="office-card">
      <h2 class="office-card-title">أين يتفقون وأين يختلفون</h2>
      <p class="office-hint">${esc((report.sections.find((s) => s.heading === "أين يتفقون وأين يختلفون") || {}).paragraphs?.[0] || "")}</p>
      <table class="matrix"><thead><tr><th>المستشار</th><th>الموقف</th><th>على أي شيء</th></tr></thead><tbody>${rows}</tbody></table>
    </section>
    <section class="office-card">
      <h2 class="office-card-title">السؤال الذي يحسم القرار</h2>
      <p class="settle-q">${esc(result.settlingQuestion)}</p>
      <p class="settle-num">الرقم الغائب الذي يغيّر الجواب: <strong>${esc(result.missingNumber || "لا رقم غائب يمنع القرار الآن")}</strong></p>
    </section>`;
  el("meeting-pdf").disabled = false;
}

function meetingBody() {
  const decision = el("meeting-decision").value.trim();
  const body = { decision, context: {} };
  const picked = [...state.picked];
  body.panel = picked.length === 1 ? { discipline: picked[0] } : picked.length > 1 ? { disciplines: picked } : "all";
  const project = el("meeting-project").value;
  if (project) body.projectId = project;
  return body;
}

async function runMeeting() {
  if (state.busy) return;
  const body = meetingBody();
  if (!body.decision) { setStatus("اكتب القرار أولًا.", true); return; }
  state.busy = true;
  el("meeting-run").disabled = true;
  setStatus("الاجتماع جارٍ…");
  try {
    const response = await fetch("/api/board/decide", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "تعذر عقد الاجتماع.");
    state.lastDecision = body.decision;
    renderResult(payload);
    setStatus(`انتهى الاجتماع: ${payload.result.panel.label}.`);
    if (!fromLink) el("office-results").scrollIntoView({ block: "start" });
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    state.busy = false;
    el("meeting-run").disabled = false;
  }
}

async function downloadMinutes() {
  const body = meetingBody();
  if (!body.decision) body.decision = state.lastDecision;
  if (!body.decision) { setStatus("اكتب القرار أولًا.", true); return; }
  setStatus("يجهّز المحضر…");
  try {
    const response = await fetch("/api/board/decide.pdf", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error("تعذر إنشاء المحضر.");
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = "board-decision.pdf";
    document.body.appendChild(link); link.click(); link.remove();
    URL.revokeObjectURL(url);
    setStatus("المحضر نُزّل.");
  } catch (error) {
    setStatus(error.message, true);
  }
}

async function boot() {
  // resolves once the office is drawn
  const [indexResponse, projectsResponse] = await Promise.all([
    fetch("/api/board/index"),
    fetch("/api/projects"),
  ]);
  if (!indexResponse.ok) throw new Error("تعذر تحميل المكتب.");
  state.index = await indexResponse.json();
  state.projects = projectsResponse.ok ? (await projectsResponse.json()).projects : [];
  el("office-counts").textContent = `${state.index.live} موظفًا في ${state.index.disciplines.length} قسمًا · ${state.index.empty} مقعد خالٍ · ${state.projects.length} مشاريع`;
  renderProjects();
  renderDepartments();
  renderPicks();
  renderEmptySeats();
  el("meeting-project").innerHTML = `<option value="">بلا مشروع</option>` +
    state.projects.map((project) => `<option value="${esc(project.id)}">${esc(project.name)}</option>`).join("");
}

el("meeting-run").addEventListener("click", runMeeting);
el("meeting-pdf").addEventListener("click", downloadMinutes);

// A meeting can arrive in the link (?dept=pricing&project=dr-shark&decision=...),
// which makes a meeting shareable and lets the page be checked without clicking.
const ready = boot().catch((error) => { setStatus(error.message, true); });

window.PrimsiusOffice = {
  ready,
  async open({ dept, project, decision } = {}) {
    await ready;
    if (project) { state.project = project; el("meeting-project").value = project; renderProjects(); await showProjectFacts(project); }
    if (dept) {
      for (const value of String(dept).split(",")) if (value) state.picked.add(value);
      renderPicks();
      const first = String(dept).split(",")[0];
      const button = el("dept-grid").querySelector(`.dept[data-dept="${first}"]`);
      if (button) openDepartment(first, button);
    }
    if (decision) { fromLink = true; el("meeting-decision").value = decision; await runMeeting(); }
    if (fromLink) window.scrollTo(0, 0);
  },
};

if (!inShell) {
  // A meeting can arrive in the link (?dept=pricing&project=dr-shark&decision=...),
  // which makes a meeting shareable and lets the page be checked without clicking.
  const params = new URLSearchParams(location.search);
  ready.then(() => window.PrimsiusOffice.open({
    dept: params.get("dept"),
    project: params.get("project"),
    decision: params.get("decision"),
  })).catch((error) => setStatus(error.message, true));
}
})();
