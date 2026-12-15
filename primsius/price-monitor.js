"use strict";

// Competitor and price monitor.
//
// A scheduled run checks a configured list of public sources, compares each value
// against what the research memory already holds, and reports only what changed —
// with the source URL and the read date for each change. When nothing changed the
// run produces nothing at all, so a quiet day is genuinely quiet.
//
// This module does not fetch: the caller supplies the values it read from public
// pages. That keeps the network decision (and its permission) outside the monitor.

const { createResearchMemory } = require("./research-memory.js");

const TOPIC = "مراقبة أسعار ومنافسين";

function normalize(value) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
}

function toNumber(value) {
  const number = Number(String(value).replace(/,/g, ""));
  return Number.isFinite(number) ? number : null;
}

// readings: [{ sourceId, label, value, unit, sourceUrl, readAt, kind }]
function compareReadings(readings = [], options = {}) {
  const memory = options.memory || createResearchMemory({ storePath: options.storePath });
  const changes = [];
  const unchanged = [];
  const rejected = [];
  for (const reading of Array.isArray(readings) ? readings : []) {
    const label = normalize(reading?.label);
    const sourceUrl = normalize(reading?.sourceUrl);
    if (!label || !sourceUrl) { rejected.push(`قراءة بلا اسم أو مصدر: ${label || "—"}`); continue; }
    const previous = memory.factsFor(TOPIC, { includeStale: true }).filter((fact) => fact.key === label.toLowerCase() && fact.sourceUrl === sourceUrl);
    const latest = previous.sort((a, b) => String(b.readAt).localeCompare(String(a.readAt)))[0] || null;
    const currentValue = normalize(reading.value);
    const change = !latest || normalize(latest.value) !== currentValue;
    if (!change) {
      unchanged.push({ label, value: currentValue });
      continue;
    }
    const before = latest ? toNumber(latest.value) : null;
    const after = toNumber(currentValue);
    changes.push({
      label,
      sourceUrl,
      readAt: normalize(reading.readAt) || new Date().toISOString().slice(0, 10),
      unit: normalize(reading.unit),
      before: latest ? latest.value : null,
      after: currentValue,
      deltaPercent: before != null && after != null && before !== 0 ? Math.round(((after - before) / before) * 1000) / 10 : null,
      previousReadAt: latest ? latest.readAt : null,
    });
    memory.record({
      topic: TOPIC,
      key: label,
      value: currentValue,
      unit: normalize(reading.unit),
      kind: reading.kind || "price",
      sourceUrl,
      readAt: normalize(reading.readAt) || new Date().toISOString().slice(0, 10),
    });
  }
  return {
    kind: "price-monitor-run",
    changed: changes.length > 0,
    changes,
    unchangedCount: unchanged.length,
    rejected,
    // Silent by design: an empty changes array is the "nothing to report" signal.
    summary: changes.length ? `${changes.length} تغير يستاهل التقرير` : "",
  };
}

function changesToReport(result, options = {}) {
  return {
    title: "ما تغيّر في الأسعار والعروض",
    subtitle: `${result.changes.length} تغير`,
    generatedAt: new Date(Number.isFinite(options.now) ? options.now : Date.now()).toISOString().slice(0, 10),
    sections: [{
      heading: "التغييرات",
      table: {
        columns: [
          { header: "البند", width: 2.6 },
          { header: "قبل", width: 1.2 },
          { header: "بعد", width: 1.2 },
          { header: "الفرق", width: 1 },
          { header: "المصدر", width: 2.6 },
          { header: "تاريخ القراءة", width: 1.2 },
        ],
        rows: result.changes.map((change) => [
          change.label,
          change.before == null ? "جديد" : change.before,
          change.after,
          change.deltaPercent == null ? "—" : `${change.deltaPercent}%`,
          change.sourceUrl,
          change.readAt,
        ]),
      },
    }],
    sources: result.changes.map((change) => ({ url: change.sourceUrl, readAt: change.readAt })),
  };
}

module.exports = Object.freeze({ compareReadings, changesToReport, TOPIC });
