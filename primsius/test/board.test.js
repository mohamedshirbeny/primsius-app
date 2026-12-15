"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Board = require("../board.js");
const { createReportRenderer } = require("../pdf-report.js");

const SHARK = "هل يدخل Dr. Shark في اختبار ٥٠٠ عبوة معبأة يدويًا الآن أم ينتظر؟";
const SHARK_CONTEXT = { retailPrice: 25, packagingCost: 4, unitCost: null, reversible: true, product: "عبوة ٣٥ جرام", channel: "retail", customer: "مستهلك نهائي" };

test("every built lens produces a read, and every seat is accounted for", () => {
  const result = Board.decide(SHARK, SHARK_CONTEXT, { panel: "all" });
  assert.equal(result.reads.length, Board.LENSES.length);
  assert.equal(result.reads.length + result.pendingSeats.length, 65, "every named seat is either built or listed as empty");
  for (const read of result.reads) {
    assert.ok(read.name);
    assert.ok(["go", "wait", "no", "out_of_lens"].includes(read.stance));
    assert.ok(read.lines.length >= 1 && read.lines.length <= Board.MAX_LINES_PER_ADVISOR, `${read.name} stays inside the line budget`);
  }
  for (const seat of result.pendingSeats) assert.ok(seat.reason, `${seat.name} says why it is empty`);
});

test("an out-of-lens decision gets an out-of-lens answer, not an opinion", () => {
  const result = Board.decide("هل أوظّف محاسبًا جديدًا الشهر القادم؟", { topic: "hiring" });
  const outside = result.reads.filter((read) => read.stance === "out_of_lens");
  assert.ok(outside.length > 0, "some lenses do not cover hiring");
  for (const read of outside) {
    assert.equal(read.needs.length, 0, "an out-of-lens read demands nothing");
    assert.match(read.lines.join(" "), /خارج عدستي/);
  }
  assert.equal(result.participating, result.reads.length - outside.length);
});

test("a principle without a public source is refused instead of being filled from memory", () => {
  const broken = {
    id: "memory-only",
    name: "بلا مصدر",
    appliesWhen: ["decision"],
    questions: ["س١", "س٢", "س٣"],
    rejects: "شيء",
    numberDemanded: "رقم",
    failureMode: "طريقة",
    principles: [{ claim: "مبدأ من الذاكرة", readAt: "2026-12-14" }],
    assess: () => ({ stance: "go", lines: ["x"], needs: [] }),
  };
  assert.throws(() => Board.loadBoard({ lenses: [broken] }), /رابط مصدر/);
  const noQuoteDate = { ...broken, principles: [{ claim: "مبدأ", sourceUrl: "https://example.com/x" }] };
  assert.throws(() => Board.loadBoard({ lenses: [noQuoteDate] }), /تاريخ قراءة/);
});

test("the PDF keeps the matrix and page numbers and stays readable", () => {
  const result = Board.decide(SHARK, SHARK_CONTEXT, { panel: "all" });
  const report = Board.decisionToReport(result);
  const matrix = report.sections.find((section) => section.heading.includes("يتفقون"));
  assert.ok(matrix && matrix.table && matrix.table.rows.length >= 1, "the agreement matrix is present");
  const perAdvisor = report.sections.find((section) => section.heading.includes("قراءة كل مستشار"));
  assert.equal(perAdvisor.table.rows.length, result.reads.length);
  for (const row of perAdvisor.table.rows) {
    const words = String(row[2]).split(/\s+/).filter(Boolean).length;
    assert.ok(words <= 60, `${row[0]} speaks in a few lines, not a page (${words} words)`);
  }
  assert.ok(report.sections.some((section) => section.heading.includes("السؤال الذي يحسم")));
  assert.ok(report.sections.some((section) => section.heading.includes("البيانات الناقصة")));
  const pdf = createReportRenderer().render(report);
  assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.match(pdf.toString("latin1"), /\/Type \/Page /);
  assert.ok(report.sources.length >= 5, "each participating advisor brings its source");
  assert.ok(report.sources.every((source) => /^https?:\/\//.test(source.url)));
});

test("a unanimous board says the question was not testing anything", () => {
  const single = {
    id: "one",
    name: "عدسة واحدة",
    discipline: "feasibility",
    appliesWhen: ["decision"],
    questions: ["س١", "س٢", "س٣"],
    rejects: "شيء",
    numberDemanded: "رقم",
    failureMode: "طريقة",
    principles: [{ claim: "مبدأ", sourceUrl: "https://example.com/a", readAt: "2026-12-14" }],
    assess: () => ({ stance: "go", lines: ["نفّذ"], needs: [] }),
  };
  const twin = { ...single, id: "two", name: "عدسة ثانية", principles: [{ claim: "مبدأ", sourceUrl: "https://example.com/b", readAt: "2026-12-14" }] };
  const result = Board.decide("قرار اختبار", { decision: "test" }, { board: { lenses: [single, twin], pending: [] } });
  assert.equal(result.unanimous, true);
  assert.match(result.unanimousNote, /لم يكن يختبر/);
  const report = Board.decisionToReport(result);
  assert.ok(report.sections.some((section) => section.heading === "تحذير"));
});

test("a discipline panel returns only that discipline's seats", () => {
  const finance = Board.decide(SHARK, SHARK_CONTEXT, { panel: { discipline: "finance" } });
  const financeIds = Board.LENSES.filter((lens) => Board.sitsIn(lens, "finance")).map((lens) => lens.id);
  assert.ok(finance.reads.length > 0);
  assert.deepEqual(finance.reads.map((read) => read.id).sort(), financeIds.sort());
  assert.ok(finance.reads.every((read) => read.discipline === "finance" || (Board.LENSES.find((lens) => lens.id === read.id).alsoDisciplines || []).includes("finance")));
  assert.match(finance.panel.label, /التمويل/);
});

test("the full board convenes every seat, and a default decision does not", () => {
  const all = Board.decide(SHARK, SHARK_CONTEXT, { panel: "all" });
  assert.equal(all.reads.length, Board.LENSES.length);
  const auto = Board.decide(SHARK, SHARK_CONTEXT);
  assert.ok(auto.reads.length < Board.LENSES.length, "the default does not silently convene every seat");
  assert.equal(new Set(auto.reads.map((read) => read.discipline)).size, 1, "one discipline by default");
  assert.equal(auto.panel.auto, true);
  assert.match(auto.panelNote, /panel/);
});

test("the social panel sits six seats because two seats also belong to it", () => {
  const social = Board.decide(SHARK, SHARK_CONTEXT, { panel: { discipline: "social" } });
  assert.equal(social.reads.length, 6);
  assert.ok(social.reads.some((read) => read.id === "vaynerchuk"));
  assert.ok(social.reads.some((read) => read.id === "hormozi"));
});

test("the strategy panel includes Porter", () => {
  const strategy = Board.decide(SHARK, SHARK_CONTEXT, { panel: { discipline: "strategy" } });
  assert.ok(strategy.reads.some((read) => read.id === "porter"));
  assert.ok(strategy.reads.every((read) => read.discipline === "strategy"));
});

test("the board index stays readable: grouped by discipline with counts, empty seats named", () => {
  const index = Board.boardIndex();
  assert.equal(index.disciplines.length, 13);
  assert.equal(index.total, index.live + index.empty);
  assert.ok(index.live >= 60);
  assert.ok(index.empty >= 1);
  for (const discipline of index.disciplines) {
    assert.ok(discipline.label);
    assert.equal(discipline.count, discipline.seats.length);
    assert.ok(discipline.count > 0);
  }
  for (const seat of index.pending) assert.ok(seat.reason && seat.reason.length > 10);
});

test("every seat carries a discipline and every principle carries a source", () => {
  for (const lens of Board.LENSES) {
    assert.ok(Board.DISCIPLINES[lens.discipline], `${lens.id} has a known discipline`);
    const principle = lens.principles[0];
    assert.match(principle.sourceUrl, /^https?:\/\//);
    assert.ok(principle.readAt);
    assert.ok(principle.quote && principle.quote.length > 15, `${lens.id} keeps a verbatim quote`);
  }
});

test("the compliance checklist is sourced and kept apart from the board", () => {
  const Compliance = require("../compliance-checklist.js");
  const data = Compliance.checklist();
  assert.ok(data.items.length >= 3);
  for (const item of data.items) {
    assert.match(item.source.url, /^https?:\/\//);
    assert.ok(item.source.quote.length > 20);
    assert.ok(item.source.readAt);
  }
  assert.ok(data.gaps.length >= 1, "unsourced requirements are named as gaps, not asserted");
  const markdown = Compliance.toMarkdown(data);
  assert.match(markdown, /فجوات مفتوحة/);
  assert.equal(Board.LENSES.some((lens) => lens.id === "compliance"), false, "compliance is not a board seat");
});

test("the report subtitle never glues a digit to an Arabic word", () => {
  const result = Board.decide(SHARK, SHARK_CONTEXT, { panel: "all" });
  const report = Board.decisionToReport(result);
  assert.match(report.subtitle, /^[\u0600-\u06FF]/);
  assert.equal(/[0-9][\u0600-\u06FF]/.test(report.subtitle), false, report.subtitle);
  assert.match(report.subtitle, /عدسة|عدسات/);
});
