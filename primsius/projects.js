"use strict";

// Projects as records, not vibes. Each fact carries where it came from and when it
// was read; each unknown is named. The board reads a project's facts before it
// answers a decision that names that project, and says what is still missing
// instead of filling the gap.

const READ_AT = "2026-12-14";

const PROJECTS = [
  {
    id: "dr-shark",
    name: "Dr. Shark",
    kind: "منتج استهلاكي — مسحوق تنظيف في عبوة ٣٥ جرامًا",
    aliases: ["dr shark", "dr. shark", "شارك", "دكتور شارك", "العبوة", "المسحوق"],
    facts: [
      { id: "fill", statement: "الوزن ٣٥ جرامًا للعبوة", source: "ذاكرة: knowledge/facts/dr-shark-unit-economics.md", date: "2026-12-09" },
      { id: "powder", statement: "تكلفة المسحوق ٠٫٣٢ جنيه/جرام أي ١١٫٢٠ جنيهًا للعبوة", source: "ذاكرة: dr-shark-unit-economics (قول المستخدم 2026-11-27، مثبت 2026-12-09)", date: "2026-12-09" },
      { id: "packaging", statement: "التعبئة بحد أقصى ٤ جنيهات شاملة الكيس والملصق والتعبئة اليدوية", source: "ذاكرة: dr-shark-unit-economics (٢٠٢٦-١٢-٠٩)", date: "2026-12-09" },
      { id: "retail", statement: "سعر البيع ٢٥ جنيهًا", source: "ذاكرة: dr-shark-unit-economics (٢٠٢٦-١٢-٠٩)", date: "2026-12-09" },
      { id: "unit-cost", statement: "تكلفة العبوة ١٥٫٢٠ جنيهًا، وهامش مباشر ٩٫٨٠ جنيهًا، أي ٣٩ بالمئة، قبل أي خصم للمحل", source: "محسوب من الوقائع أعلاه", date: "2026-12-09" },
      { id: "breakeven", statement: "نقطة التعادل ١٤٢ عبوة بالبيع المباشر، ورأس المال يعود بعد ٣٦٠ من ٥٠٠", source: "ذاكرة: دراسة الجدوى v2 (٢٠٢٦-١٢-٠٩)", date: "2026-12-09" },
      { id: "seal", statement: "لاصق على شكل زعنفة يُغلق العبوة، والتعبئة يدوية", source: "طلب المستخدم (٢٠٢٦-١٢-١٤)", date: "2026-12-14" },
    ],
    missing: [
      { id: "pouch-quote", statement: "عرض سعر الكيس المطبوع", why: "هو الرقم الذي يحدد إن كان البيع عبر محل يترك هامشًا أصلًا" },
      { id: "shop-margin", statement: "نسبة أو مبلغ ربح المحل", why: "٥ جنيهات افتراض غير متحقق؛ الهامش عبر المحل قد يكون صفرًا" },
      { id: "dish-test", statement: "عدد الأطباق التي تغسلها العبوة فعلًا", why: "بدونه لا تُعرف تكلفة الطبق مقابل المنافس" },
    ],
    context: { product: "عبوة ٣٥ جرام معبأة يدويًا", retailPrice: 25, packagingCost: 4, unitCost: 15.2, channel: "retail", customer: "مستهلك نهائي" },
  },
  {
    id: "tentel",
    name: "Tentel",
    kind: "شركة اتصالات — بيع خدمات WE للشركات",
    aliases: ["tentel", "تنتل", "WE", "وي", "skywalk", "سكاي ووك"],
    facts: [
      { id: "model", statement: "Tentel تبيع خدمات WE بنموذج مدير حساب، وأعلى الهوامش في الخطوط الأرضية والخطوط المؤجرة", source: "ذاكرة: comms/chat/mohamed--tentel-we-sales-skywalk--2026-12-02.md", date: "2026-12-02" },
      { id: "brand", statement: "لا تستخدم شعار WE في أي مادة تسويقية", source: "ذاكرة: نفس المحادثة (٢٠٢٦-١٢-٠٢)", date: "2026-12-02" },
      { id: "contact", statement: "التواصل باسم الشركة مع رقمه الشخصي وبريده", source: "ذاكرة: نفس المحادثة (٢٠٢٦-١٢-٠٢)", date: "2026-12-02" },
      { id: "skywalk", statement: "عرض Skywalk متوقف بانتظار تحققه من معلومة قبل الإرسال", source: "ذاكرة: نفس المحادثة (٢٠٢٦-١٢-٠٢ ٢٣:٣٦)", date: "2026-12-02" },
    ],
    missing: [
      { id: "commission", statement: "شروط العمولة من WE", why: "بدونها لا يمكن حساب ربح أي صفقة" },
      { id: "price-list", statement: "قائمة أسعار WE الرسمية", why: "أي عرض سعر بلا قائمتها تخمين" },
      { id: "skywalk-fact", statement: "المعلومة التي أوقف الإرسال لأجلها", why: "لم تُسجَّل، فالرسالة ما زالت موقوفة" },
    ],
    context: { channel: "b2b", customer: "شركة", product: "خدمة اتصالات", reversible: true },
  },
  {
    id: "vverse",
    name: "Vverse",
    kind: "تطبيق ويب — مولّد مخططات بالذكاء الاصطناعي",
    aliases: ["vverse", "فيرس", "المولّد", "الخطط"],
    facts: [
      { id: "launch", statement: "منشور إطلاق على LinkedIn في ٢٠٢٦-١٢-٠٦: ٢٧٩ ظهورًا، ٩٣ تشغيل فيديو، ٠ متابع جديد", source: "ذاكرة: comms/chat/mohamed--vverse-traction-check--2026-12-08.md", date: "2026-12-08" },
      { id: "github", statement: "مستودع GitHub في ١٤ يومًا: ١٣٨ مشاهدة، ٣ زوار فريدين، ٠ نجمة", source: "ذاكرة: نفس المحادثة (٢٠٢٦-١٢-٠٨)", date: "2026-12-08" },
      { id: "supabase", statement: "٨ توليدات كلها اختبارات داخلية، ٠ مخطط محفوظ، ٠ حساب", source: "ذاكرة: نفس المحادثة (٢٠٢٦-١٢-٠٨)", date: "2026-12-08" },
      { id: "conclusion", statement: "لا مستخدم حقيقي بعد؛ المشكلة في الوصول لا في المنتج", source: "ذاكرة: نفس المحادثة (٢٠٢٦-١٢-٠٨)", date: "2026-12-08" },
    ],
    missing: [
      { id: "first-user", statement: "أول مستخدم حقيقي غيرك", why: "كل الأرقام حتى الآن من اختبارات داخلية" },
      { id: "pricing", statement: "هل يدفع أحد مقابل الخطة", why: "لم يُسأل أحد عن الدفع بعد" },
      { id: "aventures", statement: "رد A Ventures", why: "أُرسل ٢٠٢٦-١٢-٠٦ ولا رد حتى الآن" },
    ],
    context: { product: "مولّد مخططات", channel: "web", customer: "مهندس/مقاول", reversible: true },
  },
  {
    id: "prometheus",
    name: "Prometheus",
    kind: "بريميسيوس — تطبيقك المحلي: مكتب، مجلس، ومشاريع في مكان واحد",
    aliases: ["prometheus", "primsius", "بريميسيوس"],
    facts: [
      { id: "local", statement: "يعمل على حاسوبك بلا خدمة خارجية، وكل ملفاته داخل المشروع", source: "package.json (بلا حزم خارجية) وserver.js", date: READ_AT },
      { id: "sections", statement: "تطبيق واحد بثلاثة أقسام: المكتب، المجلس، المشاريع", source: "public/app.html وpublic/app-shell.js", date: READ_AT },
      { id: "seats", statement: "المجلس ٦٢ مقعدًا مشغولًا و٣ مقاعد خالية في ١٣ تخصصًا", source: "/api/board/index (بيانات board.js)", date: READ_AT },
      { id: "install", statement: "الواجهة تُثبَّت على الهاتف كتطبيق، وتفتح بلا شريط متصفح، وتقول بوضوح إن الحاسوب غير متاح", source: "public/manifest.webmanifest وpublic/sw.js وpublic/offline.html", date: READ_AT },
      { id: "distribution", statement: "لا يُدفع الكود إلى GitHub ولا يُنشر على أي خدمة؛ كل إصدار ملف مضغوط واحد", source: "تعليمات المستخدم عبر المحادثة (٢٠٢٦-١٢-١٤)", date: READ_AT },
    ],
    missing: [
      { id: "tls", statement: "شهادة TLS موثوقة على الهاتف", why: "بدونها لا يُفتح التطبيق على الشبكة المحلية ولا يُثبَّت على الشاشة الرئيسية" },
      { id: "first-screen", statement: "ترتيب الأقسام الذي تريده على الشاشة الأولى", why: "لم يُطلب ترتيب محدد؛ الترتيب الحالي اختيار مني" },
      { id: "notifications", statement: "هل تريد إشعارات على الهاتف", why: "لا إشعارات مبنية، ولا طلب صريح بها" },
    ],
    context: { product: "تطبيق محلي", channel: "phone", customer: "المستخدم نفسه", reversible: true },
  },
];

function list() {
  return PROJECTS.map((project) => ({
    id: project.id,
    name: project.name,
    kind: project.kind,
    facts: project.facts.length,
    missing: project.missing.length,
  }));
}

function get(id) {
  return PROJECTS.find((project) => project.id === String(id || "").toLowerCase()) || null;
}

// A decision names a project when it contains the project name or one of its
// aliases. Nothing is guessed from a similar-sounding word.
function findProject(text) {
  const haystack = String(text || "").toLowerCase();
  if (!haystack.trim()) return null;
  let best = null;
  for (const project of PROJECTS) {
    for (const alias of [project.name, ...project.aliases]) {
      const needle = String(alias).toLowerCase();
      if (needle && haystack.includes(needle) && (!best || needle.length > best.needle.length)) {
        best = { project, needle };
      }
    }
  }
  return best ? best.project : null;
}

function contextFor(project) {
  return { ...project.context, project: project.name, projectId: project.id };
}

function factsFor(project) {
  return {
    project: { id: project.id, name: project.name, kind: project.kind },
    facts: project.facts,
    missing: project.missing,
  };
}

module.exports = Object.freeze({ PROJECTS, list, get, findProject, contextFor, factsFor, READ_AT });
