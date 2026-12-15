"use strict";

// A standards checklist, not a council seat. Safety and compliance for a filled
// powder pouch and the heat sealer that closes it are answered by published
// standards and rules, never by an advisor's opinion. Every item below carries a
// public source that was read; anything I could not source is listed as a gap
// instead of being asserted.

const READ_AT = "2026-12-14";

const ITEMS = [
  {
    id: "food-contact",
    area: "ملامسة الغذاء",
    requirement: "كل مادة تلامس الغذاء (الفيلم، البولي إيثيلين، اللاصق) يجب أن تكون مطابقة للتشريع المطبّق، ومعها إقرار مطابقة من المورد.",
    why: "المادة غير المطابقة تجعل المنتج غير قانوني حتى لو كان التصنيع سليمًا.",
    action: "اطلب من مورد الفيلم إقرار مطابقة مكتوبًا (Declaration of Compliance) قبل الطباعة.",
    source: {
      title: "European Commission — Food contact materials",
      url: "https://food.ec.europa.eu/food-safety/chemical-safety/food-contact-materials_en",
      quote: "To ensure a high level of food safety, all food contact materials must comply with Regulation (EC) No 1935/2004 on materials and articles intended to come into contact with food when placed on the European market.",
      readAt: READ_AT,
    },
  },
  {
    id: "hazard-analysis",
    area: "سلامة الغذاء",
    requirement: "خطة سلامة غذاء مكتوبة تشمل تحليل الأخطار وضوابط وقائية مرتبطة بكل خطر مُحدَّد.",
    why: "الضوابط الوقائية هي الفرق بين خطة مكتوبة وثقة غير موثقة.",
    action: "اكتب تحليل أخطار لخط التعبئة: تلوث، رطوبة، حشرات، تسرب، وتأكد من ضابط لكل خطر.",
    source: {
      title: "US FDA — FSMA Final Rule for Preventive Controls for Human Food",
      url: "https://www.fda.gov/food/food-safety-modernization-act-fsma/fsma-final-rule-preventive-controls-human-food",
      quote: "This rule, which became final in September 2015, requires food facilities to have a food safety plan in place that includes an analysis of hazards and risk-based preventive controls to minimize or prevent the identified hazards.",
      readAt: READ_AT,
    },
  },
  {
    id: "haccp",
    area: "نظام إدارة",
    requirement: "نظام إدارة سلامة غذاء مبني على مبادئ HACCP ونقاط التحكم الحرجة.",
    why: "الاعتماد على نظام معروف يجعل خطتك قابلة للتدقيق من طرف ثالث.",
    action: "اختر نظامًا (ISO 22000 أو ما يعادله محليًا) وابنِ عليه سجلاتك بدل أوراق متفرقة.",
    source: {
      title: "ISO — ISO 22000 food safety management",
      url: "https://www.iso.org/standard/22000",
      quote: "The standard integrates the principles of the Hazard Analysis and Critical Control Point (HACCP) system and application steps developed by the Codex Alimentarius Commission.",
      readAt: READ_AT,
    },
  },
  {
    id: "codex",
    area: "مراجع الممارسة",
    requirement: "ممارسات صحية موثقة من مرجع دولي (Codex) بدل خبرة شخصية.",
    why: "المرجع الدولي يعطيك لغة مشتركة مع أي مدقق أو عميل مؤسسي لاحقًا.",
    action: "اختر مدونة ممارسة من Codex تناسب مسحوقًا جافًا، وطبّق بنودها كقائمة تحقق دورية.",
    source: {
      title: "FAO/WHO — Codex Alimentarius codes of practice",
      url: "https://www.fao.org/fao-who-codexalimentarius/codex-texts/codes-of-practice/en/",
      quote: "The Codex Alimentarius Commission was created in 1963 by FAO and WHO to develop food standards, guidelines and related texts such as codes of practice under the Joint FAO/WHO Food Standards Programme.",
      readAt: READ_AT,
    },
  },
];

// Items a real compliance file needs but that I could not source from a page I
// actually read. They stay here, named, instead of being asserted from memory.
const GAPS = [
  { id: "seal-integrity", area: "سلاكة اللحام الحراري", note: "اختبار سلاكة العبوة (شد، تسريب، عينة فارغة) يحتاج معيارًا مقاسًا أو شهادة مورد؛ لم أقرأ صفحة تحمل هذا المعيار بعد." },
  { id: "labelling", area: "البطاقة", note: "بطاقة الغذاء (المكونات، الوزن الصافي، بيانات المُنتج) تحتاج نص اللائحة المحلية المطبقة؛ لم أقرأها بعد." },
  { id: "local-registration", area: "التسجيل المحلي", note: "تسجيل المنتج والمنشأة لدى الجهة المحلية (NFSA في مصر) يحتاج نصًا رسميًا منشورًا؛ لم أقرأه بعد." },
  { id: "sealer-safety", area: "سلامة الماكينة", note: "سلامة مشغّل ماكينة اللحام (حرارة، حماية يدين) تحتاج دليل الماكينة أو معيارًا مقاسًا؛ لم أقرأه بعد." },
];

function checklist() {
  return {
    kind: "compliance-checklist",
    title: "قائمة تحقق الامتثال: عبوة مسحوق ٣٥ جرامًا واللحام الحراري",
    note: "هذه قائمة معايير لا مقعد في مجلس. كل بند بمصدر قُرئ، والبنود التي لا مصدر لها مذكورة كفجوات.",
    readAt: READ_AT,
    items: ITEMS,
    gaps: GAPS,
  };
}

function toMarkdown(data = checklist()) {
  const lines = [`# ${data.title}`, "", data.note, ""];
  lines.push(`تاريخ قراءة المصادر: ${data.readAt}`, "");
  lines.push("## بنود موثقة", "");
  for (const item of data.items) {
    lines.push(`### ${item.area}: ${item.requirement}`, "");
    lines.push(`- لماذا: ${item.why}`);
    lines.push(`- ما تفعله: ${item.action}`);
    lines.push(`- المصدر: ${item.source.title} — ${item.source.url}`);
    lines.push(`- نص المصدر: "${item.source.quote}"`, "");
  }
  lines.push("## فجوات مفتوحة (لا مصدر بعد)", "");
  for (const gap of data.gaps) lines.push(`- ${gap.area}: ${gap.note}`);
  lines.push("");
  return lines.join("\n");
}

module.exports = Object.freeze({ checklist, toMarkdown, ITEMS, GAPS, READ_AT });
