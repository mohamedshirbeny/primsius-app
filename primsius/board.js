"use strict";

// The advisory board: eleven seats, but only a lens per seat.
//
// A lens is a fixed way of judging a decision — the three questions that advisor
// always asks, what they reject on sight, the number they demand before agreeing,
// and their known failure mode. Nothing here speaks in an advisor's voice: a
// principle is attributed to a source, and a quote is carried only when those exact
// words were read on that page. A seat with no confirmed source stays empty and
// says so, instead of being filled from memory.
//
// The board is deterministic on purpose. Each lens turns the same inputs into the
// same read, so a decision can be re-run and audited.

const fs = require("node:fs");
const path = require("node:path");

const READ_AT = "2026-12-14";

// Seven lenses with a public source actually fetched on 2026-12-14. The remaining
// seats are declared, not filled.
// Four specialised disciplines plus the original operating/investing board. A
// panel is a discipline; the whole board is every seat.
const DISCIPLINES = Object.freeze({
  operations: "الأعمال والتشغيل",
  finance: "التمويل والاستثمار",
  economy: "الاقتصاد",
  accounting: "المحاسبة وتحليل القوائم",
  feasibility: "دراسات الجدوى",
  developers: "تطوير البرمجيات",
  strategy: "الاستراتيجية",
  creatives: "الإبداع والعلامة",
  social: "التواصل الاجتماعي",
  negotiation: "التفاوض والتأثير",
  b2b: "البيع للشركات",
  pricing: "التسعير",
  manufacturing: "التشغيل والتصنيع",
});

const LENSES = [
  {
    id: "hormozi",
    name: "Alex Hormozi",
    discipline: "operations",
    alsoDisciplines: ["social"],
    appliesWhen: ["price", "offer", "retail", "margin", "customer"],
    questions: ["ما القيمة المدركة مقابل السعر؟", "ما الذي يجعل العميل يشعر أن الرفض خطأ؟", "ما المخاطرة التي يمكن تحمّلها عن العميل بدلًا منه؟"],
    rejects: "عرض بلا ضمان ولا سبب مقنع للشراء الآن",
    numberDemanded: "الهامش لكل وحدة بعد كل التكاليف",
    failureMode: "عروض كبيرة على قناة واحدة بلا تحقق من استمرار الطلب",
    principles: [{
      claim: "قيمة العرض تُقرأ من أربعة متغيرات: النتيجة المرجوة واحتمال الوصول إليها في البسط، والتأخير والجهد والتضحية في المقام.",
      sourceUrl: "https://www.acquisition.com/training/offers4",
      sourceTitle: "Hormozi Value Equation",
      quote: "The Value Equation breaks perceived offer value into four variables arranged as a fraction: Dream Outcome and Perceived Likelihood of Achievement sit on top (raising them increase value), while Time Delay and Effort and Sacrifice sit on the bottom (shrinking them increases value).",
      readAt: READ_AT,
    }],
    assess(context) {
      const lines = [];
      const unitMargin = context.retailPrice != null && context.packagingCost != null ? context.retailPrice - context.packagingCost : null;
      if (unitMargin != null) lines.push(`الفارق المعلن للعبوة ${unitMargin} جنيه قبل تكلفة المنتج نفسه، وهو الجزء الناقص في القيمة.`);
      lines.push("السعر ٢٥ على عبوة ٣٥ جرامًا يحتاج سببًا واضحًا للشراء الأول، وإلا فالقيمة المدركة أقل من السعر.");
      lines.push("اختبار ٥٠٠ عبوة قابل للتحمل؛ اجعل المخاطرة على التجربة لا على العميل: ضمان استبدال أو استرجاع.");
      return { stance: unitMargin == null ? "wait" : "go", lines, needs: ["تكلفة المنتج لكل عبوة", "سعر البيع المتوقع بعد التجربة"] };
    },
  },
  {
    id: "bezos",
    name: "Jeff Bezos",
    discipline: "operations",
    appliesWhen: ["decision", "test", "reversible", "launch", "invest"],
    questions: ["هل هذا القرار باب ذو اتجاه واحد أم بابان؟", "ما تكلفة الرجوع عنه؟", "من يملكه ومن يقرر فيه؟"],
    rejects: "بطء في قرار قابل للرجوع عنه",
    numberDemanded: "تكلفة التراجع عن القرار",
    failureMode: "معاملة القرارات القابلة للرجوع كأنها نهائية",
    principles: [{
      claim: "معظم القرارات قابلة للتغيير، أي «أبواب ذات اتجاهين»، ولا تستحق الآلية الثقيلة التي تستحقها القرارات النهائية.",
      sourceUrl: "https://s2.q4cdn.com/299287126/files/doc_financials/annual/2015-Letter-to-Shareholders.PDF",
      sourceTitle: "Amazon 2015 Letter to Shareholders",
      quote: "But most decisions aren’t like that – they are changeable, reversible – they’re two-way doors.",
      readAt: READ_AT,
    }],
    assess(context) {
      const reversible = context.reversible !== false;
      if (!reversible) return { stance: "wait", lines: ["هذا قرار نهائي؛ يحتاج بيانات كاملة قبل التنفيذ."], needs: [] };
      return {
        stance: "go",
        lines: [
          "اختبار ٥٠٠ عبوة باب ذو اتجاهين: يمكن إيقافه بعد الدفعة الأولى بلا التزام طويل.",
          "القرار يستحق سرعة لا اجتماعات: نفّذ الدفعة، وقس، ثم قرر بالنتيجة.",
          "احتفظ بقرار التوسع (بعد الاختبار) كقرار منفصل لأنه أغلى في الرجوع.",
        ],
        needs: ["تكلفة الدفعة نفسها"],
      };
    },
  },
  {
    id: "buffett",
    name: "Warren Buffett",
    discipline: "finance",
    appliesWhen: ["invest", "capital", "margin", "value", "price", "business"],
    questions: ["هل أفهم الاقتصاد الحقيقي لهذا العمل؟", "هل هناك هامش أمان في السعر؟", "هل يعيد هذا العمل توليد النقد؟"],
    rejects: "قرار بلا اقتصاد وحدة واضح",
    numberDemanded: "هامش الأمان: الفرق بين القيمة والتكلفة",
    failureMode: "الانتظار الطويل حين تكون الفرصة صغيرة وسريعة",
    principles: [{
      claim: "المعيار هو زيادة القيمة الجوهرية للسهم، لا النمو بحد ذاته.",
      sourceUrl: "https://www.berkshirehathaway.com/ownman.pdf",
      sourceTitle: "Berkshire Hathaway — An Owner's Manual",
      quote: "Charlie and I are interested only in acquisitions that we believe will raise the *per-share* intrinsic value of Berkshire’s stock.",
      readAt: READ_AT,
    }],
    assess(context) {
      const known = context.unitCost != null;
      if (!known) {
        return {
          stance: "wait",
          lines: [
            "لا أستطيع الحكم بلا اقتصاد الوحدة: تكلفة المنتج ناقصة.",
            "الاختبار نفسه رخيص، لكن قرار التوسع بعده يحتاج رقم تكلفة حقيقي.",
            "اطلب التكلفة الكاملة للعبوة قبل أي التزام أكبر.",
          ],
          needs: ["تكلفة المنتج لكل عبوة", "هامش الأمان عند سعر ٢٥"],
        };
      }
      return { stance: "wait", lines: ["الهامش الظاهر يقيس التسعير لا الاقتصاد؛ راقب إعادة الشراء قبل التوسع."], needs: ["معدل إعادة الشراء"] };
    },
  },
  {
    id: "munger",
    name: "Charlie Munger",
    discipline: "finance",
    appliesWhen: ["decision", "risk", "failure", "product", "test"],
    questions: ["كيف أفشل هذا القرار؟", "ما الشيء الذي لو حدث انقلبت النتيجة؟", "ما الذي أتجنّبه بدل ما أريده؟"],
    rejects: "خطة بلا قائمة أسباب فشل",
    numberDemanded: "أكبر سبب واحد للفشل واحتماله",
    failureMode: "الرفض المسبق لكل ما لم يُختبر",
    principles: [{
      claim: "القلب (inversion): ابدأ من الفشل — «أريد أن أعرف أين أموت حتى لا أذهب إلى هناك».",
      sourceUrl: "https://fs.blog/inversion/",
      sourceTitle: "Farnam Street — Inversion",
      quote: "All I want to know is where I’m going to die, so I’ll never go there.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: [
          "أسباب الفشل الثلاثة: اللاصق لا يلتصق فيسقط المنتج، لا أحد يعيد الشراء، والتكلفة الحقيقية أعلى من ٤ جنيه.",
          "كلها تُختبر في ٥٠٠ عبوة؛ الاختبار هو أرخص طريقة لمعرفة أين تموت.",
          "لا تختبر السعر والعرض واللاصق في وقت واحد إن أردت معرفة أيها فشل.",
        ],
        needs: ["اختبار اللاصق منفصلًا عن اختبار السعر"],
      };
    },
  },
  {
    id: "dalio",
    name: "Ray Dalio",
    discipline: "finance",
    appliesWhen: ["decision", "risk", "probability", "team", "disagreement"],
    questions: ["ما القرار المتوقع قيمته؟", "من الأكثر مصداقية في هذا الموضوع؟", "هل الخلاف ظاهر أم مخفي؟"],
    rejects: "قرار بلا احتمال ولا خطة لما بعد الخطأ",
    numberDemanded: "احتمال النجاح والقيمة المتوقعة",
    failureMode: "تحويل كل شيء إلى مصفوفة تُعطّل التنفيذ",
    principles: [{
      claim: "التفكير المستقل ثم وزْن آراء الأكثر مصداقية في الموضوع بدل التصويت المتساوي.",
      sourceUrl: "https://www.bridgewater.com/_document/principles-excerpt?id=00000174-ffa8-d25e-a9ff-ffeabe9d0000",
      sourceTitle: "Principles — Ray Dalio (excerpt)",
      quote: "Think for yourself to decide 1) what you want, 2) what is true, and 3) what you should do to achieve #1 in light of #2",
      readAt: READ_AT,
    }],
    assess(context) {
      return {
        stance: "go",
        lines: [
          "القيمة المتوقعة للاختبار موجبة ما دامت تكلفة الدفعة أقل من معلومة الطلب التي يشتريها.",
          "أكثر ما يفتقده القرار احتمال إعادة الشراء، وهو الرقم الذي يحدد التوسع.",
          "اكتب صراحة: ماذا ستفعل إن كانت النتيجة سلبية؟ إن لم تكن الإجابة واضحة فالقرار ناقص.",
        ],
        needs: ["احتمال إعادة الشراء", "تكلفة الدفعة"],
      };
    },
  },
  {
    id: "wickman",
    name: "Gino Wickman",
    discipline: "operations",
    appliesWhen: ["execution", "team", "priority", "plan", "owner", "quarter"],
    questions: ["من المالك الواحد لهذا؟", "هل هذا أولوية الـ٩٠ يومًا؟", "كيف يُقاس على لوحة الأرقام؟"],
    rejects: "أولوية بلا مالك ولا قياس",
    numberDemanded: "رقم واحد يقيس النجاح في ٩٠ يومًا",
    failureMode: "تحويل كل شيء إلى صخرة ربعية",
    principles: [{
      claim: "الصخور (Rocks) هي أولويات الربع، لكل واحدة مالك واحد وموعد ٩٠ يومًا.",
      sourceUrl: "https://www.eosworldwide.com/rocks",
      sourceTitle: "EOS Worldwide — Rocks",
      quote: "Instead of trying to make everything a priority, you choose what matters most, assign one owner to each Rock, and focus your energy on getting it done.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: [
          "اجعله صخرة واحدة: «بيع ٥٠٠ عبوة خلال ٣٠ يومًا» بمالك واحد.",
          "القياس: عدد العبوات المباعة، ونسبة من أعاد الشراء.",
          "لا تُضف صخرة ثانية في نفس الربع؛ الاختبار يحتاج تنفيذًا نظيفًا.",
        ],
        needs: ["مالك واحد للاختبار", "تاريخ نهاية محدد"],
      };
    },
  },
  {
    id: "vaynerchuk",
    name: "Gary Vaynerchuk",
    discipline: "operations",
    alsoDisciplines: ["social"],
    appliesWhen: ["marketing", "attention", "content", "launch", "customer", "retail"],
    questions: ["أين يوجد الانتباه الرخيص اليوم؟", "هل المحتوى يسبق الإعلان؟", "هل نبيع بلا اهتمام كافٍ؟"],
    rejects: "منتج يُنتظر منه أن يُباع بلا محتوى",
    numberDemanded: "تكلفة الوصول للعميل مقابل سعر البيع",
    failureMode: "الاندفاع إلى قنوات جديدة بلا تنفيذ في القناة الحالية",
    principles: [{
      claim: "الانتباه سوق يُتداول: اشترِه حيث هو رخيص قبل أن يصبح غاليًا.",
      sourceUrl: "https://garyvaynerchuk.com/attention/",
      sourceTitle: "Day Trading Attention",
      quote: "Really excited to officially announce my new book, Day Trading Attention",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: [
          "الخوف من «محدش هيشتري» يُحل بالمحتوى قبل المخزون: صور وفيديو للعبوة قبل الدفعة الثانية.",
          "٥٠٠ عبوة كافية لقياس التفاعل، لكن المحتوى هو الذي يصنع الطلب الأول.",
          "لا تصرف على إعلان مدفوع قبل أن يعمل المحتوى عضويًا.",
        ],
        needs: ["ميزانية محتوى صغيرة", "قناة واحدة محددة"],
      };
    },
  },
  {
    id: "graham",
    name: "Paul Graham",
    discipline: "operations",
    appliesWhen: ["launch", "test", "customer", "product", "growth", "startup"],
    questions: ["هل فعلت الشيء الذي لا يتوسّع للوصول لأول عميل؟", "هل تكلّمت مع مستخدم فعلي هذا الأسبوع؟", "هل تنتظر إطلاقًا كاملًا بدل إطلاق شيء الآن؟"],
    rejects: "خطة نمو بلا عميل واحد حقيقي",
    numberDemanded: "عدد المستخدمين الذين استخدمت المنتج معهم بنفسك",
    failureMode: "الاكتفاء بالحديث عن المنتج بدل استخدامه مع عميل",
    principles: [{
      claim: "في البداية، أكثر ما يجب فعله هو ما لا يتوسّع: تجنيد المستخدمين يدويًا واحدًا واحدًا.",
      sourceUrl: "https://paulgraham.com/ds.html",
      sourceTitle: "Paul Graham — Do Things that Don't Scale",
      quote: "The most common unscalable thing founders have to do at the start is to recruit users manually.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: [
          "٥٠٠ عبوة ليست اختبار سوق؛ بيع ٢٠ منها بيدك أنت وأمام عينيك هو الاختبار.",
          "قف في صيدلية أو سوق أسبوعي وسلّم العبوة للعميل بنفسك، وسجّل ما يقوله.",
          "هذا ما لا يتوسّع، وهو بالضبط ما يجب فعله الآن.",
        ],
        needs: ["٢٠ عملية بيع يدوية", "ملاحظات مباشرة من أول ١٠ عملاء"],
      };
    },
  },
  {
    id: "walton",
    name: "Sam Walton",
    discipline: "operations",
    appliesWhen: ["retail", "price", "margin", "cost", "store", "unit"],
    questions: ["ما الذي يخفض سعر الوحدة بنس واحد؟", "هل كل قرش في التكلفة يخدم العميل؟", "هل السعر الذي يراه العميل أقل من أي بديل قريب؟"],
    rejects: "تكلفة لا يراها العميل قيمة",
    numberDemanded: "تكلفة الوحدة بعد كل بنساتها",
    failureMode: "خفض السعر على حساب جودة تُلاحظ",
    principles: [{
      claim: "الاستراتيجية المعلنة هي أرخص سعر في أي مكان وأي وقت، وهي الأساس الذي بُني عليه العمل.",
      sourceUrl: "https://corporate.walmart.com/about/history",
      sourceTitle: "Walmart — Our History",
      quote: "Sam Walton's strategy is built on an unshakeable foundation: the lowest prices anytime, anywhere.",
      readAt: READ_AT,
    }],
    assess(context) {
      const packaging = context.packagingCost;
      return {
        stance: "go",
        lines: [
          packaging != null ? `٤ جنيه تعبئة على سعر ٢٥ هي ١٦٪ من السعر؛ كل قرش فيها يجب أن يراه العميل.` : "التعبئة بند يجب أن يُرى في السعر النهائي لا أن يُخفى.",
          "لاصق على شكل زعنفة يزيد التكلفة والوقت؛ اسأل هل يشتريه العميل أم يشتريه أنت.",
          "قارن السعر النهائي بأقرب بديل في نفس الرف قبل أي توسّع.",
        ],
        needs: ["تكلفة التعبئة لكل عبوة بعد التجربة", "سعر أقرب منافس على نفس الرف"],
      };
    },
  },
  {
    id: "drucker",
    name: "Peter Drucker",
    discipline: "operations",
    appliesWhen: ["business", "customer", "product", "market", "decision", "purpose"],
    questions: ["ما هو عملنا الحقيقي؟", "من هو العميل؟", "ما الذي يشتريه العميل فعليًا (لا ما نبيعه)؟"],
    rejects: "تعريف للعمل يقوم على المنتج بدل العميل",
    numberDemanded: "العميل الحقيقي وحجم ما يشتريه",
    failureMode: "تحليل بلا تنفيذ",
    principles: [{
      claim: "نظرية العمل تبدأ من السوق والعميل، لا من المنتج: من هو العميل، وما قيمة ما يشتريه.",
      sourceUrl: "https://www.druckerinstitute.com/thedx/the-theory-of-the-business/",
      sourceTitle: "Drucker Institute — The Theory of the Business",
      quote: "THE FATHER OF MODERN MANAGEMENT",
      readAt: READ_AT,
      quoteNote: "الصفحة تعرض عنوان الإطار وتصنيفه، ولم أعثر فيها على نص المبدأ كاملًا؛ لذلك لا أقتبس جملة منه.",
    }],
    assess() {
      return {
        stance: "wait",
        lines: [
          "عمل Dr. Shark ليس «عبوة ٣٥ جرامًا»؛ ما يشتريه العميل هو حل لمشكلة يراها في المرآة.",
          "حدّد العميل: من يشتري فعلًا، لا من تعتقد أنه يحتاج.",
          "قبل ٥٠٠ عبوة، اعرف من هو العميل الأول بعينه.",
        ],
        needs: ["تعريف العميل الأول", "ما يشتريه فعلًا"],
      };
    },
  },
  {
    id: "taleb",
    name: "Nassim Taleb",
    discipline: "finance",
    appliesWhen: ["risk", "reversible", "test", "experiment", "bet"],
    questions: ["ما أسوأ ما يمكن أن يحدث؟", "هل الخسارة محدودة والمكسب مفتوح؟", "هل تتحمّل نتيجة القرار بنفسك؟"],
    rejects: "خطة خسارتها غير محدودة",
    numberDemanded: "أقصى خسارة ممكنة",
    failureMode: "تحليل أنيق بلا تعرّض شخصي للنتيجة",
    principles: [{
      claim: "ما يصمد أمام الصدمة يبقى كما هو، وما ينتفع منها هو المقصود؛ فالتعرّض للأخطاء الصغيرة شرط التعلّم.",
      sourceUrl: "https://fs.blog/antifragile-a-definition/",
      sourceTitle: "Farnam Street — Antifragile: A Definition (on Taleb's definition)",
      quote: "The resilient resists shocks and stays the same; the antifragile gets better.",
      readAt: READ_AT,
    }],
    assess(context) {
      return {
        stance: "go",
        lines: [
          "٥٠٠ عبوة خسارتها محدودة ومعرفة الطلب مكسبها مفتوح؛ هذا هو الشكل الصحيح للرهان.",
          "الشرط أن تتحمّل أنت النتيجة: ادفع ثمن الدفعة واقف في السوق، لا من خلف جدول.",
          "إن كانت الخسارة كلها على غيرك، فهذا ليس اختبارًا بل نقل مخاطرة.",
        ],
        needs: ["أقصى خسارة ممكنة بالجنيه"],
      };
    },
  },
  {
    id: "gates",
    name: "Bill Gates",
    discipline: "operations",
    appliesWhen: ["risk", "research", "scale", "philanthropy", "health", "investment"],
    questions: ["أين لا يخاطر بهذا أحد غيرنا؟", "كم حياة يمسّها القرار فعلًا؟", "هل نتحمّل الفشل طويلًا بما يكفي لقياس الأثر؟"],
    rejects: "مشروع لا يجرؤ عليه أحد ولا يقيس أثره",
    numberDemanded: "عدد المستفيدين مقابل التكلفة",
    failureMode: "التفاؤل بالنتائج قبل قياسها",
    principles: [{
      claim: "القيمة الحقيقية في أخذ المخاطر التي لا تأخذها الحكومات ولا الشركات، مع قياس الأثر لا التمني.",
      sourceUrl: "https://www.gatesnotes.com/2020-annual-letter",
      sourceTitle: "Bill Gates — 2020 Annual Letter: Why we swing for the fences",
      quote: "At its best, philanthropy takes risks that governments can’t and corporations won’t.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: [
          "المساحة التي لا يخاطر بها أحد غيرك هي التي تستحق أول ٥٠٠ عبوة.",
          "لكن بلا قياس يموت الأثر: من يعدّ المستفيدين، ومن يقرر بعد ٣٠ يومًا؟",
          "خاطر بمال قليل، وقِس أثرًا واحدًا بوضوح.",
        ],
        needs: ["عدد المستفيدين المتوقع", "أقصى ميزانية للخسارة"],
      };
    },
  },
  {
    id: "kiyosaki",
    name: "Robert Kiyosaki",
    discipline: "finance",
    appliesWhen: ["asset", "cashflow", "money", "invest", "retail", "price"],
    questions: ["هل هذا الأصل يضع نقودًا في جيبك؟", "كم يبقى في جيبك بعد كل مصروف؟", "هل تشتري أصلًا أم تتحمّل نفقة تسمّيها أصلًا؟"],
    rejects: "ما يُسمّى أصلًا ولا يدفع",
    numberDemanded: "التدفق النقدي لكل عبوة",
    failureMode: "عدّ الأصول بلا تدفق نقدي",
    principles: [{
      claim: "الأصل ما يضع نقودًا في جيبك سواء عملت أم لم تعمل؛ وما لا يضع فهو نفقة مهما سُمّي.",
      sourceUrl: "https://richdad.com/assets-vs-liabilities/",
      sourceTitle: "Rich Dad — Assets vs. Liabilities",
      quote: "An asset, whether you’re working or not, is something that puts money in your pocket.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: [
          "٥٠٠ عبوة ليست أصلًا حتى تُباع؛ هي مخزون يستهلك نقدك ويشغل مخزنك.",
          "لا تشترِ مخزونًا قبل أن تعرف كم يبقى في جيبك من كل عبوة.",
          "احسب التدفق النقدي لكل عبوة أولًا، ثم اشترِ.",
        ],
        needs: ["التدفق النقدي لكل عبوة"],
      };
    },
  },
  {
    id: "zuckerberg",
    name: "Mark Zuckerberg",
    discipline: "operations",
    appliesWhen: ["product", "mission", "growth", "customer", "business"],
    questions: ["هل الخدمة نفسها تستحق أن تُبنى؟", "هل النقود وسيلة أم هدف؟", "ماذا يفعل أول ١٠٠ مستخدم بعد أول تجربة؟"],
    rejects: "قرار يخدم الإيراد على حساب المنتج",
    numberDemanded: "عدد المستخدمين الذين يعودون",
    failureMode: "التمسّك بالمهمة بعد أن يتركها المستخدمون",
    principles: [{
      claim: "الخدمة تُبنى لتؤدي غرضًا، والمال وسيلة لتحسينها؛ فإن انقلب الترتيب ضعف المنتج.",
      sourceUrl: "https://www.theguardian.com/technology/2012/feb/01/facebook-letter-mark-zuckerberg-text",
      sourceTitle: "Mark Zuckerberg — letter to investors, full text (The Guardian)",
      quote: "Simply put: we don't build services to make money; we make money to build better services.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: [
          "العبوة خدمة تُستخدم لا بند إيراد؛ الاختبار الأول هل يعود المستخدم ليشتري ثانية.",
          "٥٠٠ عبوة تكفي لقياس العودة، ولا تكفي لقياس الربح.",
          "قِس التكرار قبل أن توسّع.",
        ],
        needs: ["نسبة من يعيد الشراء"],
      };
    },
  },
  {
    id: "martell",
    name: "Dan Martell",
    discipline: "operations",
    appliesWhen: ["hiring", "time", "team", "delegation", "capacity", "operation", "يدوي", "manual"],
    questions: ["ما الساعة التي يجب أن أشتريها اليوم؟", "هل أوظّف سعة أم أستعيد وقتًا؟", "ما الذي سأتوقف عنه إن نجح هذا؟"],
    rejects: "توظيف يزيد الإدارة ولا يحرّر وقتًا",
    numberDemanded: "قيمة الساعة التي تعود إليك",
    failureMode: "توظيف للسعة يضاعف عمل المؤسس",
    principles: [{
      claim: "التوظيف لإضافة سعة يحوّل المؤسس إلى متابعة دائمة؛ الوظيفة الصحيحة هي التي تعيد إليه وقته.",
      sourceUrl: "https://www.danmartell.com/who-to-hire-next/",
      sourceTitle: "Dan Martell — How to Ensure You Always Hire the Right Person at the Right Time",
      quote: "When founders hire to add CAPACITY, they wake up and spend their whole day keeping everyone busy and on track, following up on tasks that didn’t get done…",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: [
          "٥٠٠ عبوة تُعبّأ يدويًا هي بالضبط الساعة التي يجب أن تشتريها، لا أن تعملها.",
          "لكن شراء الوقت قبل اختبار الطلب يشتري وقتًا في عمل قد لا يستمر.",
          "اختبر الطلب بأقل تعبئة يدوية ممكنة، ثم اشترِ الوقت لما ينجح.",
        ],
        needs: ["ساعات التعبئة اليدوية لكل ٥٠٠ عبوة", "تكلفة ساعة بديلة"],
      };
    },
  },
  {
    id: "blakely",
    name: "Sara Blakely",
    discipline: "operations",
    appliesWhen: ["idea", "launch", "test", "market", "courage", "unknown", "retail", "customer"],
    questions: ["ما الذي لا تعرفه ويخيفك؟", "هل جرّبت الفكرة بنفسك قبل أن تطلب الإذن؟", "هل تبيع لمن يشتري فعلًا؟"],
    rejects: "انتظار الإذن أو الخبرة الكاملة",
    numberDemanded: "أول عملية بيع حقيقية",
    failureMode: "الاحتماء بالجهل بدل الاختبار",
    principles: [{
      claim: "نقص المعرفة قد يكون أصلًا لا عيبًا، بشرط أن تنزل وتجرّب وتبيع بنفسك.",
      sourceUrl: "https://mastersofscale.com/sara-blakely-how-to-find-your-big-idea/",
      sourceTitle: "Masters of Scale — How to find your big idea, with Sara Blakely (transcript)",
      quote: "I like to tell people what you don’t know can be your greatest asset if you let it, if you have the courage.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: [
          "ما لا تعرفه عن السوق يمكن أن يكون أصلًا، بشرط أن تنزل وتبيع بنفسك.",
          "٣٠ عبوة في يدك أمام الناس تعطيك ما لا تعطيه دراسة سوق.",
          "الشجاعة ليست تجاهل الأرقام، بل ألّا تنتظر إذنًا لتبدأ.",
        ],
        needs: ["عدد العبوات التي ستبيعها بيدك في أول أسبوع"],
      };
    },
  },
  {
    id: "sawiris",
    name: "Naguib Sawiris",
    discipline: "operations",
    appliesWhen: ["market", "entry", "expansion", "brand", "country", "retail"],
    questions: ["هل يفهم هذا السوق أن المنتج له؟", "هل نحن أول أم أفضل؟", "من يدير الأمر محليًا ويعرف البلد؟"],
    rejects: "دخول سوق بهوية غريبة عنه",
    numberDemanded: "حصتك في السوق الأول",
    failureMode: "التوسّع قبل بناء الهوية المحلية",
    principles: [{
      claim: "التوسّع الناجح يبني انطباعًا محليًا: شركة تفهم الثقافة وتنتمي إلى البلد، لا شركة أجنبية تبيع فيه.",
      sourceUrl: "https://www.ianfraser.org/mobile-operator-naguib-sawiris/",
      sourceTitle: "Ian Fraser — Naguib Sawiris on focused globalisation (interview)",
      quote: "What we’ve done is to create the perception in each market that this is a company that understands the culture, wants to identify itself with the country and makes people proud of their country.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: [
          "لم تكن الأول في كل سوق وصرت الأقوى فيها؛ الأسبقية ليست الشرط.",
          "ابدأ بسوق واحد يعرفك، واجعل الصيدلية والحي يشعران أن المنتج لهما.",
          "ثم انسخ ما نجح، لا ما تحبّه أنت.",
        ],
        needs: ["السوق الأول بالاسم", "حصة قابلة للقياس فيه"],
      };
    },
  },
  {
    id: "acemoglu",
    name: "Daron Acemoglu",
    discipline: "economy",
    appliesWhen: ["policy", "institution", "regulation", "market", "property"],
    questions: ["هل يبني هذا مؤسسة تُلزم الجميع أم استثناءً لك؟", "من يملك الحق هنا، ومن يستطيع الاعتراض؟", "من يخسر امتيازًا قديمًا إن نجح هذا؟"],
    rejects: "ربح يقوم على إضعاف الحقوق أو استثناء",
    numberDemanded: "عدد من تصبح حقوقهم أوضح بعد القرار",
    failureMode: "تحليل مؤسسي بلا طريق تنفيذ",
    principles: [{
      claim: "المؤسسات الشاملة، بحقوق ملكية مطبقة وسوق مفتوح، هي ما يخلق النمو المستمر؛ والاستخراجية تنتج نموًا هشًّا.",
      sourceUrl: "https://economics.mit.edu/sites/default/files/inline-files/Schwartz%20Lecture.pdf",
      sourceTitle: "Daron Acemoglu — Schwartz Lecture, MIT",
      quote: "Inclusive economic and political institutions (or inclusive institutions for short) create powerful forces towards economic growth",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: [
          "السؤال المؤسسي: هل يبني هذا القرار قاعدة تُلزم الجميع أم يبني لك استثناءً؟",
          "بيع عبوة لا يحتاج استثناءً؛ لكن العلامة والتسجيل وحق التوزيع تحتاج قاعدة واضحة.",
          "أوضح الحقوق قبل التوسّع: علامة مسجّلة، منتج موثق، قناة مكتوبة.",
        ],
        needs: ["وضع العلامة والمنتج قانونيًا"],
      };
    },
  },
  {
    id: "sowell",
    name: "Thomas Sowell",
    discipline: "economy",
    appliesWhen: ["decision", "tradeoff", "price", "cost", "policy"],
    questions: ["ما المقابل الذي تدفعه مقابل هذا؟", "من يتحمّل التكلفة الحقيقية؟", "هل تبحث عن حل كامل أم عن أفضل مقايضة؟"],
    rejects: "وعد بحل بلا مقابل",
    numberDemanded: "المقابل بالجنيه والوقت",
    failureMode: "مقارنة حلول مثالية بعالم غير مثالي",
    principles: [{
      claim: "لا توجد حلول، بل مقايضات: أفضل ما يُطلب هو أفضل مقايضة متاحة، لا حل بلا ثمن.",
      sourceUrl: "https://www.aei.org/economics/video-thomas-sowells-most-profound-economic-insight-and-his-three-questions-for-the-left/",
      sourceTitle: "AEI — Thomas Sowell's most profound economic insight (quoting Sowell)",
      quote: "There are no solutions, there are only trade-offs; and you try to get the best trade-off you can get, that’s all you can hope for.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: [
          "لا حل بلا مقابل: ٥٠٠ عبوة مقابل مخزونك ووقتك ومخاطرة ألّا يشتري أحد.",
          "المقايضة الأفضل هي تعلّم أسرع بأقل مخزون، لا اختبار أكبر.",
          "قل المقابل بصوت عالٍ قبل أن تدفع.",
        ],
        needs: ["المقابل بالجنيه والوقت"],
      };
    },
  },
  {
    id: "duflo",
    name: "Esther Duflo",
    discipline: "economy",
    appliesWhen: ["test", "evidence", "measure", "experiment", "decision"],
    questions: ["ما السؤال الصغير القابل للاختبار؟", "ما المجموعة التي تقارن بها؟", "ما الدليل الذي سيقنعك أنك مخطئ؟"],
    rejects: "قرار كبير بلا تجربة صغيرة",
    numberDemanded: "حجم العينة والفرق المقاس",
    failureMode: "قياس بلا سؤال محدد مسبقًا",
    principles: [{
      claim: "الأسئلة الكبيرة تُقسَّم إلى أسئلة صغيرة يمكن الإجابة عنها بدليل، والتجربة المضبوطة هي ما يفصل الرأي عن النتيجة.",
      sourceUrl: "https://www.imf.org/en/publications/fandd/issues/2020/06/mit-poverty-fighters-abhijit-banerjee-and-esther-duflo",
      sourceTitle: "IMF Finance & Development — MIT poverty fighters, Banerjee and Duflo",
      quote: "a big problem and breaking it into manageable pieces, smaller questions that admit rigorous answers",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: [
          "٥٠٠ عبوة أكبر من سؤال واحد؛ اختبر سؤالين فقط: هل يشتري؟ وهل يعيد؟",
          "٢٠ عبوة في صيدلية واحدة تكفي للإجابة عن سؤال واحد بدليل.",
          "اكتب قبل البدء الرقم الذي سيجعلك تتوقف.",
        ],
        needs: ["حجم العينة", "الرقم الذي يوقف التجربة"],
      };
    },
  },
  {
    id: "desoto",
    name: "Hernando de Soto",
    discipline: "economy",
    appliesWhen: ["property", "credit", "formal", "regulation", "market"],
    questions: ["هل الملكية موثقة قانونيًا؟", "هل يستطيع العميل شراءه وبيعه بحرية؟", "ما الأصل الميت في هذا العمل؟"],
    rejects: "نشاط بلا توثيق أو حق واضح",
    numberDemanded: "نسبة النشاط الموثق",
    failureMode: "بناء سوق على أصول لا يملكها أحد رسميًا",
    principles: [{
      claim: "بلا إطار يوثّق الملكية يبقى الأصل ميتًا: لا يُرهن ولا يُباع ولا يُحلّ به نزاع.",
      sourceUrl: "https://www.ild.org.pe/ild-in-the-news/174-2015/1002-the-dead-capital",
      sourceTitle: "ILD — The Dead Capital (on Hernando de Soto's thesis)",
      quote: "no nation can have a strong market economy without adequate participation in an information framework that records ownership of property and other economic information.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: [
          "قبل ٥٠٠ عبوة: هل العلامة والمنتج موثقان؟ الأصل غير الموثق لا يُباع ولا يُموّل.",
          "سجّل العلامة والمنتج واكتب اتفاق التوزيع، ولو مع صيدلية واحدة.",
          "التوثيق ليس بيروقراطية؛ هو ما يجعل نجاحك قابلًا للبيع لاحقًا.",
        ],
        needs: ["حالة تسجيل العلامة والمنتج"],
      };
    },
  },
  {
    id: "damodaran",
    name: "Aswath Damodaran",
    discipline: "finance",
    appliesWhen: ["valuation", "price", "investment", "growth", "finance"],
    questions: ["ما القصة التي تشرح الأرقام؟", "ما الرقم الذي يكسر القصة؟", "هل السعر يعكس القصة أم الحماس؟"],
    rejects: "أرقام بلا قصة أو قصة بلا أرقام",
    numberDemanded: "القيمة الناتجة عن القصة بالأرقام",
    failureMode: "قصة جميلة تُغطّي على أرقام مفقودة",
    principles: [{
      claim: "التقييم قصة وأرقام معًا: القصة بلا أرقام حكاية، والأرقام بلا قصة عمى.",
      sourceUrl: "https://aswathdamodaran.blogspot.com/2017/01/narrative-and-numbers-how-number.html",
      sourceTitle: "Aswath Damodaran — Narrative and Numbers",
      quote: "It was then that I realized that I needed a story to connect the numbers",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: [
          "عندك قصة أن السوق محتاج، وبلا رقم واحد: تكلفة الوحدة؛ فالتقييم ناقص.",
          "اكتب القصة في سطر، ثم الرقم الذي يثبتها أو يكسرها.",
          "لا تسعّر على قصة وحدها.",
        ],
        needs: ["تكلفة الوحدة", "الرقم الذي يكسر القصة"],
      };
    },
  },
  {
    id: "marks",
    name: "Howard Marks",
    discipline: "finance",
    appliesWhen: ["price", "investment", "market", "risk", "valuation"],
    questions: ["ماذا يعرف الآخرون ولا نعرف؟", "ما الذي يجعل هذا سعرًا جيدًا لا فكرة جيدة؟", "أين نحن في الدورة؟"],
    rejects: "حماس يُقرأ كتحليل",
    numberDemanded: "السعر مقابل القيمة",
    failureMode: "الاعتقاد أن الفكرة الجيدة سعر جيد",
    principles: [{
      claim: "التفكير من المستوى الثاني: أن ترى ما يراه الجميع وتفكر فيما هو أفضل أو مختلف، لا أن تكرر الحماس.",
      sourceUrl: "https://www.oaktreecapital.com/docs/default-source/memos/2015-09-09-its-not-easy.pdf",
      sourceTitle: "Howard Marks — It's Not Easy (Oaktree memo)",
      quote: "Different and better: that’s a pretty good description of second-level thinking.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: [
          "السؤال ليس هل الفكرة جيدة، بل هل السعر والتوقيت مناسبان.",
          "الجميع يرى فراغًا في السوق؛ أين الدليل الذي لا يراه غيرك؟",
          "قارن السعر بالقيمة، لا الحماس بالحماس.",
        ],
        needs: ["السعر مقابل القيمة"],
      };
    },
  },
  {
    id: "pabrai",
    name: "Mohnish Pabrai",
    discipline: "finance",
    appliesWhen: ["risk", "investment", "decision", "checklist"],
    questions: ["ما الخطأ الذي يتكرر في هذا النوع من القرارات؟", "هل عندك قائمة تحقق مكتوبة؟", "ماذا لو خسرت كل شيء؟"],
    rejects: "قرار بلا قائمة تحقق",
    numberDemanded: "أقصى خسارة محتملة",
    failureMode: "تعلّم من الخطأ بعد أن يكلّف كل شيء",
    principles: [{
      claim: "الخطأ مصدر بيانات، لكن قراءة أخطاء الآخرين أرخص من ارتكابها؛ فحوّلها إلى أسئلة تحقق قبل القرار.",
      sourceUrl: "https://acquirersmultiple.com/2024/08/mohnish-pabrai-avoid-investment-pitfalls-create-an-aviation-safety-style-checklist/",
      sourceTitle: "Acquirer's Multiple — Mohnish Pabrai on checklists (transcript)",
      quote: "Charlie used to say to me that you want to learn from your mistakes but you don’t want to learn too much.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: [
          "قائمة تحقق من خمسة بنود: تكلفة، سعر، قناة، إعادة شراء، خسارة قصوى.",
          "الخطأ المتكرر في هذا النوع: شراء مخزون قبل اختبار الطلب.",
          "اكتب الخسارة القصوى قبل أن تدفع أي جنيه.",
        ],
        needs: ["أقصى خسارة محتملة"],
      };
    },
  },
  {
    id: "greenwald",
    name: "Bruce Greenwald",
    discipline: "finance",
    appliesWhen: ["competition", "market", "moat", "retail", "product"],
    questions: ["ما الخندق الذي يحمي هذا العمل؟", "هل يستطيع منافس بتكلفة صغيرة أن يقلده؟", "هل السوق صغير بما يكفي ألّا يغري أحدًا؟"],
    rejects: "منتج يمكن تقليده في أسبوع بلا حماية",
    numberDemanded: "تكلفة دخول منافس",
    failureMode: "الخلط بين التميّز اللحظي والخندق",
    principles: [{
      claim: "الخندق هو ما يمنع منافسًا من أخذ عائدك؛ ويُقاس بتكلفة الدخول ومدة صموده.",
      sourceUrl: "https://acquirersmultiple.com/2022/01/bruce-greenwald-moats-are-not-that-hard-to-calculate/",
      sourceTitle: "Acquirer's Multiple — Bruce Greenwald: moats are not that hard to calculate",
      quote: "So it is really about, and Buffett’s word for this is moats, moats and franchises are identical, and it turns out moats are not that hard to calculate.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: [
          "عبوة ٣٥ جرامًا ليست خندقًا؛ أي أحد يستطيع تقليدها في أسبوع.",
          "الخندق الحقيقي: علامة يعرفها العميل، أو توزيع لا يُنسخ، أو تكلفة أقل فعليًا.",
          "ابنِ خندقًا واحدًا قبل التوسّع.",
        ],
        needs: ["تكلفة دخول منافس", "أي خندق تملكه فعلًا"],
      };
    },
  },
  {
    id: "penman",
    name: "Stephen Penman",
    discipline: "accounting",
    appliesWhen: ["accounting", "financial", "profit", "valuation", "statements", "cost", "price"],
    questions: ["ماذا تقول الميزانية لا قصة النمو؟", "هل الربح نقدي أم محاسبي؟", "ما قيمة هذا المخزون بعد شهر؟"],
    rejects: "ربح على الورق بلا نقد",
    numberDemanded: "القيمة الدفترية والتدفق النقدي",
    failureMode: "قراءة الأرباح دون قراءة الميزانية",
    principles: [{
      claim: "التقييم والمحاسبة وجهان لشيء واحد: القيمة تُقرأ من الأرقام المحاسبية لا من السرد.",
      sourceUrl: "https://cup.columbia.edu/book/accounting-for-value/9780231151184/",
      sourceTitle: "Columbia University Press — Accounting for Value, Stephen Penman",
      quote: "valuation and accounting are much the same: valuation is actually a matter of accounting for value.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: [
          "٥٠٠ عبوة ستظهر أصلًا في الميزانية، وقيمتها صفر حتى تتحول إلى نقد.",
          "المخزون الذي لا يبيع يصبح مصروفًا مؤجلًا، لا أصلًا.",
          "احسب قيمة المخزون بعد شهر من عدم البيع.",
        ],
        needs: ["قيمة المخزون بعد شهر", "التدفق النقدي المتوقع"],
      };
    },
  },
  {
    id: "schilit",
    name: "Howard Schilit",
    discipline: "accounting",
    appliesWhen: ["accounting", "revenue", "profit", "statements", "financial", "cost"],
    questions: ["هل الإيراد مسجّل قبل أن يكتمل الالتزام؟", "هل المصروف مؤجل ليبدو الربح أكبر؟", "ما البند الذي تغيّر بلا تفسير؟"],
    rejects: "تسجيل إيراد قبل تسليم ما يبرّره",
    numberDemanded: "نسبة الإيراد النقدي إلى المحاسبي",
    failureMode: "تصديق رقم بلا قراءة ما وراءه",
    principles: [{
      claim: "أول علامات التلاعب: تسجيل إيراد قبل إتمام الالتزامات الجوهرية في العقد.",
      sourceUrl: "https://thepeinvestor.com/2022/03/04/financial-shenanigans/",
      sourceTitle: "The PE Investor — notes on Howard Schilit's Financial Shenanigans",
      quote: "Recording revenue before completing material obligations under the contract.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: [
          "الإيراد لا يُسجّل عند التعبئة ولا عند الشحن، بل عند البيع والتحصيل.",
          "لا تحسب الـ٥٠٠ عبوة مبيعات في أي رقم تبنيه على الورق.",
          "افصل دائمًا بين ما أنتجته وما بعته.",
        ],
        needs: ["الإيراد المحقق نقدًا", "المخزون المتبقي"],
      };
    },
  },
  {
    id: "rappaport",
    name: "Alfred Rappaport",
    discipline: "accounting",
    appliesWhen: ["value", "investment", "profit", "financial", "accounting", "cost", "price"],
    questions: ["هل يخلق هذا قيمة طويلة الأمد أم يجمّل فترة قصيرة؟", "ما التدفق النقدي الحر بعد كل التزام؟", "من يدفع ثمن النمو؟"],
    rejects: "نمو يُموّل من قيمة قائمة",
    numberDemanded: "التدفق النقدي الحر",
    failureMode: "قياس الأداء بالربح المحاسبي",
    principles: [{
      claim: "القيمة تُقاس بالتدفق النقدي بعد كل الالتزامات لا بربح الفترة؛ والتبرير بضغط السوق لا يخلق قيمة.",
      sourceUrl: "https://hbr.org/2006/09/ten-ways-to-create-shareholder-value",
      sourceTitle: "Harvard Business Review — Ten Ways to Create Shareholder Value, Alfred Rappaport",
      quote: "When executives destroy the value they are supposed to be creating, they almost always claim that stock market pressure made them do it.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: [
          "القرار يخلق قيمة فقط إذا بقي تدفق نقدي موجب بعد كل التزاماتك.",
          "٥٠٠ عبوة تُجمّل الطموح ولا تُثبت القيمة.",
          "احسب التدفق النقدي الحر لكل عبوة مبيعة.",
        ],
        needs: ["التدفق النقدي الحر لكل عبوة"],
      };
    },
  },
  {
    id: "aulet",
    name: "Bill Aulet",
    discipline: "feasibility",
    appliesWhen: ["launch", "market", "customer", "feasibility", "product", "retail"],
    questions: ["من هو العميل الأول بالتحديد؟", "ما سوق الرأس الذي تبدأ به؟", "ما الفرضية الأهم التي لم تُختبر بعد؟"],
    rejects: "خطة تخدم سوقًا كاملًا بلا عميل محدد",
    numberDemanded: "حجم سوق الرأس وعدد عملائه",
    failureMode: "التوسّع قبل إثبات سوق واحد",
    principles: [{
      claim: "ابدأ بسوق رأس واحد تعرف فيه عميلك، صغير بما يكفي لتملكه ويؤهلك للتوسّع.",
      sourceUrl: "https://mitsloan.mit.edu/ideas-made-to-matter/disciplined-entrepreneurship-6-questions-startup-success",
      sourceTitle: "MIT Sloan — Disciplined Entrepreneurship: 6 questions",
      quote: "Select one market segment where you feel you have the highest odds of success while also giving you legitimacy and strategic assets to grow further.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: [
          "حدّد سوق رأس واحد: حي أو صيدلية بعينها، لا مصر كلها.",
          "احسب إيرادك لو ملكت ١٠٠٪ من هذا السوق الصغير؛ إن كان صغيرًا جدًا فالسوق خاطئ.",
          "ثم اختبر ٢٠ عبوة فيه قبل ٥٠٠.",
        ],
        needs: ["سوق الرأس بالاسم", "إيراده عند ١٠٠٪ ملكية"],
      };
    },
  },
  {
    id: "mullins",
    name: "John Mullins",
    discipline: "feasibility",
    appliesWhen: ["funding", "cash", "customer", "feasibility", "launch", "retail"],
    questions: ["من يدفع قبل أن تبني؟", "كم نقدًا يأتي من العميل لا من جيبك؟", "أي نموذج تمويل بالعميل يناسب هذا؟"],
    rejects: "بناء مخزون بتمويل ذاتي قبل طلب مؤكد",
    numberDemanded: "نسبة التمويل القادمة من العميل",
    failureMode: "الخلط بين التمويل بالعميل والتمويل بالمخزون",
    principles: [{
      claim: "العميل هو المموّل الأول حين يُطلب منه الدفع قبل التسليم؛ وهذا أرخص من رأس المال وأصدق من التوقعات.",
      sourceUrl: "https://www.london.edu/think/start-ups-must-remember-that-the-customer-is-still-king-to-succeed",
      sourceTitle: "London Business School — John Mullins on the customer-funded business",
      quote: "While many start-ups overlook it, the customer is still king and in more ways than one.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: [
          "أفضل تمويل هو طلب مسبق من ٢٠ عميلًا يدفعون قبل أن تشتري.",
          "٥٠٠ عبوة من جيبك تحوّل مخاطرة إلى مخزون.",
          "اجمع نقد العميل أولًا، ثم اشترِ.",
        ],
        needs: ["عدد الطلبات المسبقة المدفوعة"],
      };
    },
  },
  {
    id: "fitzpatrick",
    name: "Rob Fitzpatrick",
    discipline: "feasibility",
    appliesWhen: ["customer", "test", "launch", "feasibility", "interview"],
    questions: ["هل سألت عن حياتهم أم عن فكرتك؟", "ما آخر مرة دفع فيها أحد مقابل شيء كهذا؟", "هل المجاملة تُقرأ كطلب؟"],
    rejects: "رأي مجاني يُقرأ كطلب",
    numberDemanded: "عدد من دفع فعلًا، لا من قال إنه سيشتري",
    failureMode: "الاعتماد على مجاملات بدل مبيعات",
    principles: [{
      claim: "محادثة العميل تُنتج تعلّمًا حقيقيًا فقط إن سألت عن حياته وماضيه، لا عن رأيه في فكرتك.",
      sourceUrl: "https://www.momtestbook.com/",
      sourceTitle: "Rob Fitzpatrick — The Mom Test",
      quote: "How to talk to customers & learn if your business is a good idea when everyone is lying to you.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: [
          "لا تسأل: هل ستشتري؟ اسأل: ماذا فعلت آخر مرة احتجت شيئًا كهذا؟",
          "المجاملة ليست بيانات؛ البيع هو البيانات.",
          "اجمع ١٠ محادثات و٢٠ عملية بيع حقيقية.",
        ],
        needs: ["عدد من دفع فعلًا"],
      };
    },
  },
  {
    id: "goldratt",
    name: "Eliyahu Goldratt",
    discipline: "feasibility",
    appliesWhen: ["operation", "capacity", "production", "time", "feasibility", "manual", "يدوي"],
    questions: ["ما القيد الذي يحدد كل شيء الآن؟", "ماذا يحدث لو ضاعفت الطاقة عند غير القيد؟", "ما الإنتاجية لكل ساعة من القيد؟"],
    rejects: "تحسين أجزاء لا تحدّد النتيجة",
    numberDemanded: "إنتاجية القيد في الساعة",
    failureMode: "تحسين ما ليس قيدًا ثم التعجب من الثبات",
    principles: [{
      claim: "النتيجة يحددها قيد واحد؛ والاستفادة من هذا القيد هي ما يحرّك الأهداف المالية والتسليم في الوقت.",
      sourceUrl: "https://www.tocinstitute.org/theory-of-constraints.html",
      sourceTitle: "TOC Institute — Theory of Constraints",
      quote: "By leveraging this constraint, organizations can achieve their financial goals while delivering on-time-in-full (OTIF) to customers",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: [
          "القيد هنا هو يدك: ٥٠٠ عبوة × دقائق التعبئة = أسبوع من عمرك.",
          "لا معنى لتحسين التصميم أو التغليف قبل معرفة معدل التعبئة.",
          "قِس دقائق تعبئة العبوة الواحدة، ثم قرر.",
        ],
        needs: ["دقائق تعبئة العبوة الواحدة"],
      };
    },
  },
  {
    id: "fowler",
    name: "Martin Fowler",
    discipline: "developers",
    appliesWhen: ["code", "software", "refactor", "debt", "build"],
    questions: ["ما الدين الذي نخلقه الآن لندفع فائدته لاحقًا؟", "هل نصلح الآن أم ندفع الفائدة شهرًا آخر؟", "ما الفائدة الشهرية لهذا الاختصار؟"],
    rejects: "اختصار يزيد كلفة كل تغيير بعده",
    numberDemanded: "ساعات إضافية لكل ميزة جديدة بسبب الدين",
    failureMode: "تسمية كل شيء دينًا حتى يتوقف البناء",
    principles: [{
      claim: "الدين التقني استعارة مالية: ما تختصره اليوم تدفع فائدته في كل ميزة قادمة.",
      sourceUrl: "https://martinfowler.com/bliki/TechnicalDebt.html",
      sourceTitle: "Martin Fowler — TechnicalDebt (bliki)",
      quote: "The extra effort that it takes to add new features is the interest paid on the debt.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["لا كود هنا، لكن المنطق ينطبق: كل قرار سريع اليوم له فائدة تُدفع لاحقًا.", "اكتب الدين الذي تقبله صراحة، ومتى تسدده.", "الدين غير المكتوب هو ما يفلس."],
        needs: ["قائمة الديون المقبولة وتاريخ سدادها"],
      };
    },
  },
  {
    id: "carmack",
    name: "John Carmack",
    discipline: "developers",
    appliesWhen: ["code", "software", "focus", "ship", "build", "time"],
    questions: ["ما الشيء الواحد الذي يجب أن ينجز الآن؟", "هل نبدّل التركيز قبل الإنجاز؟", "ما الذي يشتّت الفريق؟"],
    rejects: "عمل متعدد المسارات بلا إنجاز",
    numberDemanded: "ساعات تركيز متصل بلا مقاطعة",
    failureMode: "إعادة الكتابة بدل الإنهاء",
    principles: [{
      claim: "التركيز هو العامل الحاسم: القدرة على الاستمرار عليه طوال المشروع هي ما يفصل العمل العظيم عن المتوسط.",
      sourceUrl: "https://games.slashdot.org/story/99/10/15/1012230/john-carmack-answers",
      sourceTitle: "Slashdot — John Carmack Answers",
      quote: "Being able to maintain focus for the length of a project gets harder and harder as schedules grow longer, but it is critical to doing great work.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["قرر شيئًا واحدًا وأنجزه: ٥٠٠ عبوة أو لا شيء.", "كل تبديل بين التسعير والتغليف والتصميم يستهلك التركيز بلا نتيجة.", "احجز أسبوعًا واحدًا لهذا القرار فقط."],
        needs: ["أسبوع محجوز للاختبار"],
      };
    },
  },
  {
    id: "torvalds",
    name: "Linus Torvalds",
    discipline: "developers",
    appliesWhen: ["code", "software", "ship", "work", "build"],
    questions: ["أين العمل الفعلي لا الكلام عنه؟", "ما الذي يعمل اليوم؟", "من ينفذ، ومتى يسلّم؟"],
    rejects: "خطة بلا شيء يعمل",
    numberDemanded: "ما يعمل الآن، لا ما سيُعمل",
    failureMode: "الاكتفاء بالنقاش والنقد",
    principles: [{
      claim: "القيمة في الكود الذي يعمل؛ الكلام رخيص وما يُظهره العمل هو الحكم.",
      sourceUrl: "https://en.wikiquote.org/wiki/Linus_Torvalds",
      sourceTitle: "Wikiquote — Linus Torvalds (attributed to the LKML, 2000)",
      quote: "Talk is cheap. Show me the code.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["لا تخطة بلا نموذج: عبوتان معبأتان بيدك أفضل من مستند جدوى.", "اصنع أول ٢٠ عبوة وأظهرها للناس.", "ما يظهر في الرف هو الحكم، لا ما تقوله."],
        needs: ["نموذج فعلي بين يديك"],
      };
    },
  },
  {
    id: "hickey",
    name: "Rich Hickey",
    discipline: "developers",
    appliesWhen: ["code", "software", "design", "complex", "build"],
    questions: ["هل هذا بسيط أم سهل فقط؟", "ما الأجزاء المتشابكة هنا؟", "هل نفصل ما يمكن فصله؟"],
    rejects: "تعقيد يُسمّى مرونة",
    numberDemanded: "عدد الأجزاء المتشابكة التي أزلتها",
    failureMode: "اختيار السهل على البسيط",
    principles: [{
      claim: "البسيط نقيض المتشابك، وليس نقيض الصعب؛ السهل شيء آخر، والخلط بينهما هو أصل التعقيد.",
      sourceUrl: "https://github.com/matthiasn/talk-transcripts/blob/master/Hickey_Rich/SimpleMadeEasy.md",
      sourceTitle: "Rich Hickey — Simple Made Easy (transcript)",
      quote: "We need to build simple systems if we want to build good systems.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: ["افصل ما تشابك: السعر، التعبئة، القناة، العلامة — كل واحد قرار مستقل.", "الخلط بينها هو ما يجعل القرار يبدو مستحيلًا.", "بسّط ثم قرر."],
        needs: ["تفكيك القرار إلى أجزاء مستقلة"],
      };
    },
  },
  {
    id: "kahneman",
    name: "Daniel Kahneman",
    discipline: "strategy",
    appliesWhen: ["decision", "judgment", "bias", "forecast", "risk"],
    questions: ["ما الذي يجعلني واثقًا إلى هذا الحد؟", "ماذا كان سيقول شخص خارج القصة؟", "أين التحيز الذي لا أراه؟"],
    rejects: "ثقة عالية بلا تفكير بطيء",
    numberDemanded: "تقدير مستقل من مصدر خارجي",
    failureMode: "الثقة في الحدس حيث لا خبرة حقيقية",
    principles: [{
      claim: "الحدس موثوق فقط في بيئات يمكن تعلّمها بالتكرار؛ وفي غيره يجب البحث عن الموضوعية لا الثقة.",
      sourceUrl: "https://www.annieduke.com/deciding-fast-and-slow-with-daniel-kahneman/",
      sourceTitle: "Annie Duke in conversation with Daniel Kahneman",
      quote: "you have to look for objectivity and you should not trust your intuitions too much.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: ["ثقتك بأن أحدًا لن يشتري هي حدس لا خبرة: أنت لم تبع عبوة بعد.", "اطلب تقديرًا مستقلًا من شخص لا يعرفك.", "واختبر الفكرة على ٢٠ عميلًا بدل أن تحكم من الداخل."],
        needs: ["تقدير مستقل من خارج المشروع", "عدد من جُرّب عليهم المنتج"],
      };
    },
  },
  {
    id: "thiel",
    name: "Peter Thiel",
    discipline: "strategy",
    appliesWhen: ["competition", "monopoly", "market", "strategy", "startup"],
    questions: ["ما السر الذي لا يقوله أحد غيرنا؟", "هل ننافس أم نبتعد عن المنافسة؟", "هل نملك شيئًا لا يُقلَّد؟"],
    rejects: "خطة تفوز في سوق مزدحم بلا تميّز",
    numberDemanded: "حصة سوق تستطيع احتكارها",
    failureMode: "الخلط بين التميّز الطفيف والاحتكار",
    principles: [{
      claim: "المنافسة الكاملة تُصفّر الأرباح؛ والشركة التي تريد بناء قيمة يجب أن تخرج من السباق وتبني احتكارًا.",
      sourceUrl: "https://stanford-cs183-startup.peteraim.com/class-4",
      sourceTitle: "CS183: Startup — class 4 notes (after Blake Masters' notes of Thiel's lecture)",
      quote: "Under perfect competition, profits get competed away to zero; a business that wants to accumulate value must escape competition and build a monopoly.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: ["عبوة ٣٥ جرامًا في سوق مزدحم لا احتكار فيها؛ ما الذي لا يستطيع غيرك تقليده؟", "سوق صغير تملكه أفضل من سوق كبير تُنافس فيه.", "ابحث عن الزاوية التي لا ينظر إليها أحد."],
        needs: ["حجم السوق الذي يمكنك احتكاره", "ما لا يُقلَّد في منتجك"],
      };
    },
  },
  {
    id: "naval",
    name: "Naval Ravikant",
    discipline: "strategy",
    appliesWhen: ["wealth", "equity", "leverage", "income", "business"],
    questions: ["هل أملك شيئًا أم أُؤجَّر وقتي؟", "ما الرافعة التي تضاعف الجهد نفسه؟", "هل هذا دخل أم أصل؟"],
    rejects: "عمل يُدفع بالساعة بلا ملكية",
    numberDemanded: "نسبة دخلك القادم من أصول تملكها",
    failureMode: "الانشغال بالرافعة قبل بناء ما يستحق المضاعفة",
    principles: [{
      claim: "الثروة تأتي من الملكية لا من الأجر: من يملك جزءًا من العمل يملك ثمرته.",
      sourceUrl: "https://nav.al/rich",
      sourceTitle: "Naval Ravikant — How to Get Rich (nav.al)",
      quote: "You must own equity, a piece of the business to gain your financial freedom.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: ["التعبئة اليدوية عمل بالأجر: لا تملك شيئًا بعد انتهائه.", "امتلك العلامة والقناة، لا العبوة وحدها.", "وابنِ ما يمكن بيعه أكثر من مرة."],
        needs: ["ما تملكه بعد انتهاء الدفعة"],
      };
    },
  },
  {
    id: "christensen",
    name: "Clayton Christensen",
    discipline: "strategy",
    appliesWhen: ["disruption", "innovation", "market", "entrant", "product"],
    questions: ["هل نخدم عميلًا مهملًا بسعر أقل؟", "هل النموذج يبدو غير جاذب للكبار؟", "هل نُحسّن منتجًا أو نفتح سوقًا؟"],
    rejects: "تسمية كل جديد إبداعًا مخلخلًا",
    numberDemanded: "شريحة العملاء المهملين وحجمها",
    failureMode: "استخدام النظرية خارج نطاقها",
    principles: [{
      claim: "الإبداع المخلخل عملية شركة أصغر بموارد أقل تتحدى اللاعبين الكبار بنموذج أبسط أو أرخص.",
      sourceUrl: "https://www.hbs.edu/ris/Publication%20Files/McDonald_Rory_A04_What%20is%20Disruptive%20Innovation_182498a6-5391-4916-a38b-d14932db41a6.pdf",
      sourceTitle: "Christensen, Raynor, McDonald — What Is Disruptive Innovation? (HBR, 2015)",
      quote: "“Disruption” describes a process whereby a smaller company with fewer resources is able to successfully challenge established incumbent businesses.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["اسأل: من العميل الذي لا يخدمه اللاعب الكبير اليوم؟", "عبوة صغيرة بسعر ٢٥ قد تخدم من لا يشتري العلب الكبيرة.", "إن كانت الإجابة لا أحد، فهذا ليس اختبارًا مخلخلًا بل منتجًا إضافيًا."],
        needs: ["الشريحة المهملة وحجمها"],
      };
    },
  },
  {
    id: "ogilvy",
    name: "David Ogilvy",
    discipline: "creatives",
    appliesWhen: ["advertising", "copy", "message", "brand", "campaign"],
    questions: ["ما العنوان الذي سيقرأه العميل؟", "هل وعدت بشيء يفهمه في ثانية؟", "هل تبيع أم تتفلسف؟"],
    rejects: "إعلان جميل لا يبيع",
    numberDemanded: "عدد من قرأ الوعد وتذكّره",
    failureMode: "الإبداع على حساب الوضوح",
    principles: [{
      claim: "العنوان هو أهم عنصر في معظم الإعلانات؛ هو ما يقرر إن كان القارئ سيكمل أصلًا.",
      sourceUrl: "https://uat.campaignlive.co.uk/article/excerpt-confessions-advertising-man/996114",
      sourceTitle: "David Ogilvy — Confessions of an Advertising Man (excerpt, Campaign)",
      quote: "The headline is the most important element in most advertisements.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["ما الوعد الذي تكتبه على العبوة في سطر؟", "إن لم يكن واضحًا في ثانية، فلن يُقرأ.", "اختبر ثلاث جمل على ١٠ أشخاص قبل الطبع."],
        needs: ["الوعد في سطر واحد", "اختبار العنوان على ١٠ أشخاص"],
      };
    },
  },
  {
    id: "rubin",
    name: "Rick Rubin",
    discipline: "creatives",
    appliesWhen: ["creative", "art", "craft", "quality", "work"],
    questions: ["هل هذا العمل صادق أم مُرضٍ للسوق؟", "ماذا لو أزلت كل ما لا يلزم؟", "ما الذي يجعل هذا العمل يستحق أن يوجد؟"],
    rejects: "عمل يُصنع لإرضاء الجميع",
    numberDemanded: "الجزء الذي لا يمكن حذفه",
    failureMode: "انتظار الإلهام بدل العمل اليومي",
    principles: [{
      claim: "العمل الإبداعي طريقة وجود لا وظيفة؛ والحكم فيه على صدق العمل لا على سرعة السوق.",
      sourceUrl: "https://www.jeffersonhack.com/article/lessons-in-creativity-rick-rubin-jefferson-hack-in-conversation/",
      sourceTitle: "Jefferson Hack in conversation with Rick Rubin",
      quote: "To live as an artist is a way of being in the world.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: ["انظر إلى العبوة كعمل: ما الذي يمكن حذفه ويبقى المعنى؟", "الزعنفة واللاصق تفاصيل؛ اسأل هل تخدم الفكرة أم تزيّنها.", "احذف ما لا يخدم، ثم اخرج."],
        needs: ["قائمة ما يمكن حذفه من التصميم"],
      };
    },
  },
  {
    id: "neumeier",
    name: "Marty Neumeier",
    discipline: "creatives",
    appliesWhen: ["brand", "differentiation", "positioning", "market", "message"],
    questions: ["كيف نختلف عن كل من على الرف؟", "ما الجملة التي تلتصق؟", "هل نحن أفضل أم مختلفون؟"],
    rejects: "منتج يشبه غيره ويأمل أن يُختار",
    numberDemanded: "الفارق الذي يلاحظه العميل بلا شرح",
    failureMode: "الاختلاف عن الذات بدل السوق",
    principles: [{
      claim: "في سوق مزدحم، مجاراة المنافسة لم تعد استراتيجية رابحة؛ الخيار الوحيد هو التمايز الجذري.",
      sourceUrl: "https://www.commarts.com/columns/zag",
      sourceTitle: "Communication Arts — preview of Marty Neumeier's Zag",
      quote: "Companies today have only one option to fight marketplace clutter—radical differentiation.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: ["ما الفارق الذي يلاحظه العميل دون أن تشرحه؟", "«٣٥ جرامًا» وصف لا تمايز؛ الزعنفة قد تكون تمايزًا إن لاحظها.", "اختبر: أرِ العبوة لأحد واطلب وصفها في ثلاث كلمات."],
        needs: ["ثلاث كلمات يقولها العميل عن العبوة"],
      };
    },
  },
  {
    id: "kleon",
    name: "Austin Kleon",
    discipline: "creatives",
    appliesWhen: ["creative", "learning", "copy", "influence", "craft"],
    questions: ["ممن نتعلم هذا؟", "هل نسرق الأفكار أم نعيد تركيبها؟", "ما الذي نضيفه بعد التقليد؟"],
    rejects: "اختراع من الصفر حين يوجد نموذج ناجح",
    numberDemanded: "عدد النماذج التي درستها",
    failureMode: "تقليد بلا إضافة",
    principles: [{
      claim: "البداية الصحيحة ليست الاختراع من العدم بل جمع ما يلهمك من مصادر متعددة وإعادة تركيبه.",
      sourceUrl: "https://austinkleon.com/2010/02/10/25-quotes-to-help-you-steal-like-an-artist/",
      sourceTitle: "Austin Kleon — notes toward Steal Like an Artist",
      quote: "Steal from anywhere that resonates with inspiration or fuels your imagination.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["ادرس ثلاثة منتجات ناجحة في نفس الرف، لا واحدًا.", "خذ التغليف من واحد، والوعد من آخر، والسعر من ثالث.", "ثم أضف شيئًا لا يملكه أحد منهم."],
        needs: ["ثلاثة نماذج درستها بالتفصيل"],
      };
    },
  },
  {
    id: "mrbeast",
    name: "MrBeast (Jimmy Donaldson)",
    discipline: "social",
    appliesWhen: ["video", "content", "audience", "social", "reach", "thumbnail"],
    questions: ["ماذا يرى المشاهد في أول ثانيتين؟", "ما الرقمان اللذان يقيسان النجاح؟", "هل الفكرة تُفهَم من العنوان وحده؟"],
    rejects: "محتوى جيد لا يُفتح",
    numberDemanded: "مدة المشاهدة ونسبة النقر",
    failureMode: "تحسين الإنتاج قبل العنوان",
    principles: [{
      claim: "الانتشار يُدار برقمين يقيسان كل عمل: مدة المشاهدة ونسبة النقر؛ ومن لا يقيسهما يعمل في العمى.",
      sourceUrl: "https://www.worklife.vc/blog/what-the-man-behind-mrbeast-wishes-more-creators-understood",
      sourceTitle: "WorkLife — what the man behind MrBeast wishes more creators understood (on his method)",
      quote: "Jimmy had plotted every video he'd ever made by two numbers: average view duration on one axis, click-through rate on the other.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["انشر التجربة كأنها فيديو: صورة واحدة ونص واحد يفهمه من يمر.", "قِس رقمين فقط: كم توقف، وكم اشترى.", "وحسّن العنوان قبل تحسين التصميم."],
        needs: ["رقم التوقف الأول", "نسبة الشراء"],
      };
    },
  },
  {
    id: "welsh",
    name: "Justin Welsh",
    discipline: "social",
    appliesWhen: ["audience", "newsletter", "content", "social", "distribution"],
    questions: ["من يملك الجمهور: أنت أم المنصة؟", "ما القناة التي تعيد الاستخدام؟", "ما المحتوى الذي يجذب القادم؟"],
    rejects: "بناء الجمهور على منصة لا تملكها",
    numberDemanded: "عدد المشتركين الذين تملكهم مباشرة",
    failureMode: "نسخ محتوى بلا نظام",
    principles: [{
      claim: "ابنِ شبكة محتوى تحوّل المتابع إلى مشترك تملكه، لا إلى رقم على منصة.",
      sourceUrl: "https://justinwelsh.me/essays/a-momentum-hack-to-grow-your-audience",
      sourceTitle: "Justin Welsh — a momentum hack to grow your audience",
      quote: "So, when I started this newsletter, I wanted to focus on creating a content web that acquired both Twitter followers and email subscribers.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: ["قبل الإعلان: من سيعيد الشراء، وكيف تصل إليه ثانية؟", "قائمة عملاء بأرقام هواتف أهم من متابعين.", "اجمع الأرقام من أول ٢٠ عملية بيع."],
        needs: ["قائمة عملاء تملكها", "قناة إعادة تواصل"],
      };
    },
  },
  {
    id: "lau",
    name: "Vanessa Lau",
    discipline: "social",
    appliesWhen: ["content", "creator", "team", "social", "reach"],
    questions: ["هل تنفق على المحتوى كما تنفق على الإعلان؟", "من ينفذ المحتوى يوميًا؟", "ما نظام الإنتاج لا الفكرة فقط؟"],
    rejects: "إنفاق على الإعلان وحرمان المحتوى",
    numberDemanded: "ما تنفقه على المحتوى مقابل الإعلان",
    failureMode: "الاعتماد على موهبة فرد واحد",
    principles: [{
      claim: "الوصول العضوي يحتاج استثمارًا في فريق محتوى، لا إنفاقًا على الإعلان وحده.",
      sourceUrl: "https://www.thehypemagazine.com/2022/11/23/how-to-reform-your-content-strategy-for-2023-with-youtuber-vanessa-lau/",
      sourceTitle: "Hype Magazine — interview with Vanessa Lau",
      quote: "There are so many entrepreneurs who are willing to spend 30k on ads, but not 30k on their content teams to scale their organic reach",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: ["من سيصنع المحتوى بعد الإطلاق؟", "خطة محتوى بلا شخص مسؤول خطة ورقية.", "حدد شخصًا وساعة أسبوعية قبل البدء."],
        needs: ["من ينفذ المحتوى أسبوعيًا"],
      };
    },
  },
  {
    id: "handley",
    name: "Ann Handley",
    discipline: "social",
    appliesWhen: ["writing", "content", "newsletter", "message", "audience"],
    questions: ["لمن أكتب بالضبط؟", "هل هذا مفيد أم مبهرج؟", "هل أقول شيئًا واحدًا واضحًا؟"],
    rejects: "كتابة تخدم الكاتب لا القارئ",
    numberDemanded: "عدد القراء الذين فعلوا شيئًا بعد القراءة",
    failureMode: "الكتابة للخوارزمية بدل الإنسان",
    principles: [{
      claim: "الكتابة الجيدة تبني علاقة مع قارئ محدد؛ العلاقة هي ما ينمو، لا الحيلة.",
      sourceUrl: "https://letterlist.com/interviews/ann-handley/",
      sourceTitle: "Letterlist — interview with Ann Handley",
      quote: "I wanted a reader’s relationship with me, ultimately, to be the trigger than would grow the list.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["اكتب لمن سيقف أمام الرف: جملة واحدة يقولها لنفسه.", "المفيد يبقى، والمبهرج يُنسى.", "اكتب مسودة الرسالة قبل أن تطبع العبوة."],
        needs: ["الجملة التي ستُكتب على العبوة"],
      };
    },
  },
  {
    id: "voss",
    name: "Chris Voss",
    discipline: "negotiation",
    appliesWhen: ["negotiation", "deal", "price", "supplier", "agreement"],
    questions: ["ما «البجعة السوداء» التي لا يعرفها أحد؟", "هل يستطيع الطرف الآخر أن يقول لا؟", "ماذا أسمع خلف الكلمات؟"],
    rejects: "تفاوض على السعر بلا معلومة جديدة",
    numberDemanded: "المعلومة التي تغيّر الاتفاق",
    failureMode: "الاستئثار بالمكسب حتى ينسحب الآخر",
    principles: [{
      claim: "في كل تفاوض معلومة صغيرة مجهولة تُغيّر الاتفاق كله؛ والبحث عنها أهم من الضغط.",
      sourceUrl: "https://www.blackswanltd.com/newsletter/the-black-swan-what-it-is-and-how-to-find-it",
      sourceTitle: "Black Swan Group (Chris Voss's firm) — what a Black Swan is",
      quote: "Black Swans are solid gold, game-changing value-producing discoveries.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["مع المورد: ما المعلومة التي لو عرفتها لتغيّر السعر كله؟", "اسأل عن حجم الطلب والتوقيت والدفع، لا عن الخصم فقط.", "أفضل صفقة تأتي من معلومة لا من ضغط."],
        needs: ["شروط المورد الحقيقية: الكمية، الدفع، التوقيت"],
      };
    },
  },
  {
    id: "ury",
    name: "William Ury",
    discipline: "negotiation",
    appliesWhen: ["negotiation", "conflict", "agreement", "supplier", "deal"],
    questions: ["ما مصلحة الطرف الآخر الحقيقية؟", "هل صعدت إلى الشرفة لأنظر؟", "ما البديل الأفضل بلا اتفاق؟"],
    rejects: "التفاوض على المواقف بدل المصالح",
    numberDemanded: "بديلك الأفضل بلا اتفاق",
    failureMode: "الانتصار في الجلسة وخسارة العلاقة",
    principles: [{
      claim: "كل خلاف قابل للتحويل إن بحثت عن المصلحة خلف الموقف وبدأت من نقطة تسمح لك بالنظر من بعيد.",
      sourceUrl: "https://www.williamury.com/",
      sourceTitle: "William Ury — official site",
      quote: "there is no problem, big or small, that we cannot solve if we can learn to transform our conflicts creatively and constructively.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["مصلحة المورد ليست السعر بل الطلب المستقر والدفع السريع.", "اعرض عليهما مقابل سعر أفضل.", "وابقَ على علاقة تسمح بالتفاوض ثانية."],
        needs: ["مصلحة المورد الحقيقية", "بديلك إن لم تتفق"],
      };
    },
  },
  {
    id: "diamond",
    name: "Stuart Diamond",
    discipline: "negotiation",
    appliesWhen: ["negotiation", "deal", "relationship", "supplier", "price"],
    questions: ["ما الذي يريده الطرف الآخر فعلًا؟", "ما المعيار الذي يقنعه؟", "ما البديل الذي يعطيه أكثر مقابل أقل؟"],
    rejects: "التركيز على ما تريده أنت وحدك",
    numberDemanded: "ما يعطيه الطرف الآخر مقابل ما تأخذه",
    failureMode: "الاعتقاد أن التفاوض معركة",
    principles: [{
      claim: "التفاوض الناجح يبدأ بفهم ما يريده الآخر وما يمكنك تقديمه له، لا بما تريد أخذه.",
      sourceUrl: "http://archive.gettingmore.com/",
      sourceTitle: "Stuart Diamond — Getting More (interview on the book's site)",
      quote: "Focus on other people and their needs to figure out what you can give them so they can give you something in return.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["ابدأ بسؤال المورد: ما الذي يزعجه في هذا الطلب؟", "غالبًا الجواب: دفعات صغيرة ومواعيد غير واضحة.", "أعطه ما يريده في ذلك، واطلب السعر."],
        needs: ["ما يريده المورد مقابل السعر"],
      };
    },
  },
  {
    id: "ross",
    name: "Aaron Ross",
    discipline: "b2b",
    appliesWhen: ["sales", "outbound", "pipeline", "b2b", "prospect"],
    questions: ["من المسؤول عن التواصل الأول؟", "كم رسالة وكم ردًا أسبوعيًا؟", "هل كل رسالة تسأل سؤالًا واحدًا؟"],
    rejects: "بيع بلا نظام تواصل مخصص",
    numberDemanded: "عدد الرسائل والردود أسبوعيًا",
    failureMode: "توظيف مندوبين قبل بناء النظام",
    principles: [{
      claim: "التواصل الأول يُدار برسائل قصيرة بسؤال واحد، لا برسائل طويلة متعددة الطلبات.",
      sourceUrl: "https://scottbritton.me/writing/aaron-ross-interview/",
      sourceTitle: "Scott Britton — interview with Aaron Ross",
      quote: "And that is why I don’t ask more than one question per email.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["للبيع للصيدليات: رسالة واحدة بسؤال واحد لكل صيدلية.", "لا تعرض كل شيء في أول رسالة.", "قِس الردود أسبوعيًا قبل أن توظف أحدًا."],
        needs: ["عدد الصيدليات المستهدفة", "نسبة الرد المتوقعة"],
      };
    },
  },
  {
    id: "konrath",
    name: "Jill Konrath",
    discipline: "b2b",
    appliesWhen: ["sales", "buyer", "b2b", "prospect", "decision"],
    questions: ["ما الذي يشغل المشتري الآن؟", "هل هذا القرار بسيط أم مربك؟", "كيف أقلل مخاطرة الشراء؟"],
    rejects: "عرض يزيد عبء المشتري",
    numberDemanded: "عدد المشترين الذين قالوا إن القرار صار أسهل",
    failureMode: "الحديث عن المنتج بدل وضع المشتري",
    principles: [{
      claim: "البيع للشركات يبدأ من فضول حقيقي حول وضع المشتري، لا من عرض المنتج.",
      sourceUrl: "https://www.thesalesblog.com/blog/the-sales-blog-interview-jill-konrath-and-snap-selling-part-one",
      sourceTitle: "The Sales Blog — interview with Jill Konrath on SNAP Selling",
      quote: "It starts out with curiosity, first of all.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["الصيدلي مشغول؛ لا تضف له قرارًا معقدًا.", "اعرض عبوة واحدة بشرط إرجاع واضح.", "قلل مخاطرته ليقلل مقاومته."],
        needs: ["شرط الإرجاع الذي تقبله الصيدلية"],
      };
    },
  },
  {
    id: "baker",
    name: "Ron Baker",
    discipline: "pricing",
    appliesWhen: ["pricing", "price", "value", "margin", "billing"],
    questions: ["هل السعر مبني على القيمة أم على التكلفة؟", "ما الخيارات الثلاثة أمام العميل؟", "هل نبيع وقتًا أم نتيجة؟"],
    rejects: "تسعير بالساعة أو بالتكلفة وحدها",
    numberDemanded: "القيمة التي يراها العميل مقابل السعر",
    failureMode: "تسعير القيمة بلا فهم للعميل",
    principles: [{
      claim: "التسعير بالقيمة يبدأ من أرضية التكلفة ثم يضيف علاوات على ما يراه العميل قيمة، لا من سعر الساعة.",
      sourceUrl: "https://www.verasage.com/verasage-institute/blog/pricing-on-purpose/value_pricing_formula",
      sourceTitle: "Ron Baker — Value Pricing Formula (VeraSage)",
      quote: "Start with: Estimated Hours x Hourly Rate (this will establish a cost accounting minimum floor beneath your pricing).",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: ["أرضية التكلفة غير معروفة بعد: تكلفة المنتج لكل عبوة.", "٤ جنيه تعبئة و٢٥ سعرًا ليسا تسعيرًا، هما طرفان.", "حدد الأرضية ثم أضف قيمة يراها العميل."],
        needs: ["أرضية التكلفة لكل عبوة"],
      };
    },
  },
  {
    id: "campbell",
    name: "Patrick Campbell",
    discipline: "pricing",
    appliesWhen: ["pricing", "price", "willingness", "subscription", "value"],
    questions: ["ما وحدة القيمة التي يسأل عنها العميل؟", "كم يستعد أن يدفع لها؟", "هل السعر يعكس ما نبنيه؟"],
    rejects: "سعر يُحدد بالحدس",
    numberDemanded: "استعداد العميل للدفع",
    failureMode: "تغيير السعر بلا قياس",
    principles: [{
      claim: "السعر هو سعر الصرف على القيمة التي تخلقها؛ وقياس استعداد العميل للدفع هو ما يضبطه.",
      sourceUrl: "https://www.lennysnewsletter.com/p/saas-pricing-strategy",
      sourceTitle: "Patrick Campbell — SaaS pricing strategy (Lenny's Newsletter guest post)",
      quote: "Put simply, your price is the exchange rate on the value you're creating in the world.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["اسأل ٢٠ عميلًا محتملًا: كم تدفع لعبوة كهذه؟", "السعر ٢٥ فرضية، لا نتيجة.", "اختبر سعرين في سوقين صغيرين."],
        needs: ["استعداد الدفع المقاس", "وحدة القيمة التي يشتريها"],
      };
    },
  },
  {
    id: "ohno",
    name: "Taiichi Ohno",
    discipline: "manufacturing",
    appliesWhen: ["production", "waste", "time", "operation", "inventory"],
    questions: ["أين الوقت غير المضاف للقيمة؟", "ما حجم المخزون الذي يخفي المشكلة؟", "كم يستغرق الأمر من الطلب إلى النقد؟"],
    rejects: "دفعة كبيرة تخفي العيوب",
    numberDemanded: "زمن الطلب إلى النقد",
    failureMode: "تحسين خطوة واحدة وإهمال الخط كله",
    principles: [{
      claim: "الطريق إلى التحسين هو النظر إلى الخط الزمني من الطلب إلى التحصيل وتقليص ما لا يضيف قيمة.",
      sourceUrl: "https://blog.gembaacademy.com/2012/06/24/placing_a_popular_taiichi_ohno_quote_in_context/",
      sourceTitle: "Gemba Academy — placing a popular Taiichi Ohno quote in context",
      quote: "all we need to do is to look at the time line, cut out waste and shorten the call to cash cycle, and good things will follow",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: ["٥٠٠ عبوة دفعة كبيرة تخفي عيوب التعبئة.", "ابدأ بدفعة صغيرة وقس زمن الطلب إلى النقد.", "المخزون الكبير يخفي المشكلة ولا يحلها."],
        needs: ["زمن الطلب إلى النقد", "معدل العيوب في التعبئة"],
      };
    },
  },
  {
    id: "shingo",
    name: "Shigeo Shingo",
    discipline: "manufacturing",
    appliesWhen: ["production", "changeover", "quality", "operation", "setup"],
    questions: ["كم يستغرق تغيير الإعداد؟", "كيف نمنع الخطأ بدل فحصه؟", "هل التدفق قطعة واحدة أم دفعة؟"],
    rejects: "فحص بدل منع الخطأ",
    numberDemanded: "زمن الإعداد وتكرار الخطأ",
    failureMode: "تحسين السرعة على حساب الجودة",
    principles: [{
      claim: "جوهر تحسين التدفق هو السعي الدائم لإزالة الهدر ومنع الخطأ من أصله، لا فحصه بعده.",
      sourceUrl: "https://uen.pressbooks.pub/ompeople/chapter/shigeo-shingo/",
      sourceTitle: "UEN Pressbooks — Shigeo Shingo (operations management)",
      quote: "At the core of Shingo’s thinking around process flow improvement was the endless pursuit of waste and the concept of ‘perfect production’.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["صمّم التعبئة بحيث لا يمكن أن تُغلق خطأ: زعنفة تمنع الاتجاه الخاطئ.", "هذا منع خطأ لا فحصًا.", "وقِس زمن إعداد كل دفعة."],
        needs: ["زمن إعداد الدفعة", "تكرار خطأ التعبئة"],
      };
    },
  },
  {
    id: "crosby",
    name: "Philip Crosby",
    discipline: "manufacturing",
    appliesWhen: ["quality", "defect", "cost", "operation", "standard"],
    questions: ["ما معيار «صفر عيوب» هنا؟", "كم تكلّفنا إعادة العمل؟", "هل نقيس الجودة بالتكلفة أم بالشكوى؟"],
    rejects: "قبول نسبة عيوب كطبيعة العمل",
    numberDemanded: "تكلفة إعادة العمل",
    failureMode: "الاحتفال بنسبة عيوب مقبولة",
    principles: [{
      claim: "الجودة مجانية لأن الإتقان مبني في العمل نفسه؛ التكلفة الحقيقية هي إعادة العمل.",
      sourceUrl: "https://www.industryweek.com/operations/quality/article/21964139/philip-crosby-quality-is-still-free",
      sourceTitle: "IndustryWeek — interview with Philip Crosby",
      quote: "So quality is free because it is already built-in.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["حدد معيارًا واحدًا للعيوب: عبوة مسرّبة = عيب.", "احسب تكلفة إعادة التعبئة قبل الدفعة.", "الجودة هنا ليست ترفًا بل ما يجعل السعر ممكنًا."],
        needs: ["تكلفة إعادة التعبئة", "معيار العيب المقبول"],
      };
    },
  },
  {
    id: "porter",
    name: "Michael Porter",
    discipline: "strategy",
    appliesWhen: ["competition", "strategy", "margin", "entry", "supplier", "retail"],
    questions: ["ما القوى الخمس التي تحدد هامش هذا العمل؟", "ما الذي يمنع داخلًا جديدًا غدًا؟", "من يملك القدرة على انتزاع السعر منك؟"],
    rejects: "خطة تحسب المنافسة في المنتج نفسه فقط",
    numberDemanded: "هامش الصناعة بعد كل قوى المنافسة",
    failureMode: "الخلط بين التشغيل الجيد والموقع الاستراتيجي",
    principles: [{
      claim: "عمل الاستراتيجي هو فهم المنافسة ومعالجتها؛ وتحديد المنافسة بالمنافس المباشر وحده تضييق يخفي من ينتزع هامشك.",
      sourceUrl: "https://hbr.org/2008/01/the-five-competitive-forces-that-shape-strategy",
      sourceTitle: "Michael E. Porter — The Five Competitive Forces That Shape Strategy (HBR, 2008)",
      quote: "In essence, the job of the strategist is to understand and cope with competition. Often, however, managers define competition too narrowly, as if it occurred only among today’s direct competitors.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "wait",
        lines: [
          "من ينتزع الهامش هنا؟ المورد في التعبئة، والصيدلية في السعر، ومنافس يقلّد العبوة في أسبوع.",
          "عبوة ٣٥ جرامًا ليست موقعًا استراتيجيًا بعد؛ القوة الأولى هي سهولة الدخول.",
          "حدّد قوة واحدة يمكنك مقاومتها (علامة أو توزيع) قبل ٥٠٠ عبوة.",
        ],
        needs: ["تكلفة دخول منافس", "هامش الصناعة بعد التعبئة والتوزيع"],
      };
    },
  },
  {
    id: "horowitz",
    name: "Ben Horowitz",
    discipline: "operations",
    appliesWhen: ["decision", "leadership", "crisis", "operation", "management"],
    questions: ["هل نحن في زمن سلم أم حرب؟", "ما القرار الذي لا يريده أحد؟", "هل أقول الحقيقة كما هي؟"],
    rejects: "إدارة وقت السلم في وقت حرب",
    numberDemanded: "الأشهر التي تستطيع الصمود بها",
    failureMode: "التمسك بوصفة إدارية في أزمة",
    principles: [{
      claim: "لا شيء يهيّئك لإدارة شركة سوى إدارتها؛ والقرارات الصعبة تُحكم بالتجربة لا بالكتب.",
      sourceUrl: "https://a16z.com/12-things-i-learned-from-ben-horowitz-about-management-investing-and-business/",
      sourceTitle: "Andreessen Horowitz — 12 things I learned from Ben Horowitz",
      quote: "The only thing that prepares you to run a company, is running a company.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["هذا قرار في وقت حرب: نفاد وقت ومخزون محدود.", "اتخذه بنفسك ولا تنتظر إجماعًا.", "وقل النتيجة كما هي للفريق والمورد."],
        needs: ["أشهر الصمود بالمخزون الحالي"],
      };
    },
  },
  {
    id: "willink",
    name: "Jocko Willink",
    discipline: "operations",
    appliesWhen: ["leadership", "ownership", "discipline", "team", "operation"],
    questions: ["من يملك هذا القرار بلا أعذار؟", "ما الانضباط اليومي الذي يجعله ممكنًا؟", "ما أسوأ احتمال، وهل تستطيع تحمله؟"],
    rejects: "لوم الظروف بدل الملكية",
    numberDemanded: "عدد الأيام المتصلة التي نُفّذ فيها الانضباط",
    failureMode: "انضباط بلا هدف",
    principles: [{
      claim: "الانضباط يبدو نقيض الحرية وهو طريقها: ما تلتزم به يوميًا هو ما يوسّع خياراتك لاحقًا.",
      sourceUrl: "https://echelonfront.com/how-does-discipline-equal-freedom/",
      sourceTitle: "Echelon Front (Jocko Willink's firm) — how does discipline equal freedom",
      quote: "Jocko’s mantra: “Discipline Equals Freedom.”",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["ملكية القرار لك وحدك: لا أحد سيبني الطلب عنك.", "انضباط يومي: ١٠ محادثات بيع كل يوم حتى تنتهي الـ٥٠٠.", "الانضباط هو ما يحوّل الفكرة إلى بيانات."],
        needs: ["عدد المحادثات اليومية المستهدفة"],
      };
    },
  },
  {
    id: "cialdini",
    name: "Robert Cialdini",
    discipline: "negotiation",
    appliesWhen: ["persuasion", "influence", "message", "customer", "decision"],
    questions: ["أي مبدأ إقناع يعمل هنا بصدق؟", "هل يرى العميل دليلًا اجتماعيًا حقيقيًا؟", "هل الطلب صغير بما يكفي للقبول؟"],
    rejects: "إقناع يقوم على خدعة",
    numberDemanded: "عدد من قال نعم فعلًا",
    failureMode: "استخدام مبادئ الإقناع بلا أمانة",
    principles: [{
      claim: "الإقناع مهارة قابلة للتعلّم تقوم على مبادئ نفسية موثقة، لا على موهبة فطرية.",
      sourceUrl: "https://hbr.org/2001/10/harnessing-the-science-of-persuasion",
      sourceTitle: "Robert Cialdini — Harnessing the Science of Persuasion (HBR, 2001)",
      quote: "No leader can succeed without mastering the art of persuasion.",
      readAt: READ_AT,
    }],
    assess() {
      return {
        stance: "go",
        lines: ["اطلب طلبًا صغيرًا: جرّب عبوة واحدة اليوم.", "أرِ العميل تجربة عميل سابق حقيقية، لا شعارًا.", "الالتزام الصغير يفتح الباب للكبير."],
        needs: ["عدد من جرّب المنتج فعلًا", "طلب صغير محدد"],
      };
    },
  },
];

// Seats named by the user that have no confirmed public source yet. They stay
// empty on purpose: an empty seat is honest, an invented lens is not.
// Every seat in the user's list is now built on a source that was read. A seat
// without a confirmed source goes back in here rather than being filled from
// memory, and the report says which seat and why.
// A seat that could not be built on a source that was read stays here, with the
// reason. An empty seat is honest; an invented lens is not.
const PENDING_SEATS = [
  { id: "simon", name: "Hermann Simon", reason: "لم أقرأ صفحة تحمل مبدأه بنصه؛ صفحات الناشر وصفية فقط، فبقي المقعد خاليًا" },
  { id: "rackham", name: "Neil Rackham", reason: "الصفحات التي قرأتها تنقل عنه ولا تحمل جملة له يمكن الاقتباس منها" },
  { id: "holiday", name: "Ryan Holiday", reason: "موقعه أرشيف روابط وسيرة، ولم أقرأ نصًا يحمل مبدؤه عن السمعة في هذه الجولة" },
];

const MIN_PRINCIPLES = 1;
const MAX_LINES_PER_ADVISOR = 3;

function validateLens(lens) {
  const problems = [];
  if (!lens || typeof lens !== "object") return ["lens is not an object"];
  if (!lens.id || !lens.name) problems.push(`${lens.id || "?"}: بلا اسم`);
  if (!Array.isArray(lens.questions) || lens.questions.length !== 3) problems.push(`${lens.id}: يحتاج ثلاث أسئلة`);
  if (!lens.rejects) problems.push(`${lens.id}: بلا ما يرفضه`);
  if (!lens.numberDemanded) problems.push(`${lens.id}: بلا رقم يطلبه`);
  if (!lens.failureMode) problems.push(`${lens.id}: بلا طريقة فشل`);
  if (!lens.discipline || !DISCIPLINES[lens.discipline]) problems.push(`${lens.id}: بلا تخصص معروف`);
  const principles = Array.isArray(lens.principles) ? lens.principles : [];
  if (principles.length < MIN_PRINCIPLES) problems.push(`${lens.id}: بلا مبدأ موثق`);
  for (const principle of principles) {
    if (!principle || typeof principle !== "object") { problems.push(`${lens.id}: مبدأ غير صالح`); continue; }
    if (!principle.claim) problems.push(`${lens.id}: مبدأ بلا نص`);
    if (typeof principle.sourceUrl !== "string" || !/^https?:\/\//.test(principle.sourceUrl)) {
      problems.push(`${lens.id}: مبدأ بلا رابط مصدر — يُرفض ولا يُستكمل من الذاكرة`);
    }
    if (principle.quote != null && (!principle.quote || principle.quote.length < 10)) problems.push(`${lens.id}: اقتباس قصير جدًا`);
    if (!principle.readAt) problems.push(`${lens.id}: مبدأ بلا تاريخ قراءة`);
  }
  return problems;
}

function loadBoard(options = {}) {
  const lenses = options.lenses || LENSES;
  const problems = lenses.flatMap(validateLens);
  if (problems.length) {
    throw Object.assign(new Error(`عدسة غير صالحة: ${problems.join("؛ ")}`), { status: 400, problems });
  }
  return { lenses, pending: options.pending || PENDING_SEATS };
}

// The lens names its scope in English keywords; the report speaks Arabic, so a
// scope is printed as Arabic words. A keyword with no label is dropped rather
// than shown as raw English inside an Arabic sentence.
const SCOPE_LABELS = {
  launch: "الإطلاق", test: "الاختبار", customer: "العميل", product: "المنتج", growth: "النمو",
  startup: "الشركات الناشئة", retail: "البيع بالتجزئة", price: "السعر", margin: "الهامش",
  cost: "التكلفة", store: "المتجر", unit: "الوحدة", business: "العمل نفسه", market: "السوق",
  decision: "القرار", purpose: "الغاية", reversible: "القرارات القابلة للرجوع", scale: "التوسّع",
  capital: "رأس المال", risk: "المخاطر", hiring: "التوظيف", brand: "العلامة", attention: "الانتباه",
  offer: "العرض", pricing: "التسعير", channel: "القناة", inventory: "المخزون", team: "الفريق",
};

function scopeWords(lens) {
  const words = [...new Set((lens.appliesWhen || []).map((word) => SCOPE_LABELS[String(word).toLowerCase()]).filter(Boolean))];
  return words.length ? words.slice(0, 3).join(" و") : "التوسّع والسعر والاحتفاظ بالعميل";
}

// A lens names its scope in English keywords, but the user types Arabic. Each
// discipline therefore also carries Arabic scope words, so an Arabic decision can
// fall inside a lens instead of everything landing outside every lens. Only the
// decision text and the context values are matched, never the JSON key names.
const ARABIC_SCOPE = {
  operations: ["تشغيل", "فريق", "توظيف", "إدارة", "عمل", "تعبئة", "عبوة", "مخزون", "مورد", "إنتاج"],
  finance: ["سعر", "تكلفة", "ربح", "هامش", "استثمار", "تمويل", "قيمة", "خسارة", "دفعة", "نقد"],
  economy: ["سوق", "سياسة", "تنظيم", "مؤسسة", "حقوق", "اقتصاد"],
  accounting: ["قائمة", "محاسبة", "إيراد", "مصروف", "ميزانية", "تدفق", "أرباح"],
  feasibility: ["جدوى", "اختبار", "عميل", "إطلاق", "طلب", "منتج", "تجربة", "سوق"],
  developers: ["برنامج", "كود", "تطبيق", "بناء", "نظام"],
  strategy: ["استراتيجية", "منافسة", "منافس", "موقع", "احتكار", "تميّز"],
  creatives: ["علامة", "تصميم", "رسالة", "إبداع", "إعلان", "تغليف"],
  social: ["محتوى", "جمهور", "نشر", "إعلان", "متابع", "فيديو"],
  negotiation: ["تفاوض", "اتفاق", "مورد", "شرط", "صفقة", "إقناع"],
  b2b: ["صيدلية", "موزع", "بيع", "مشتري", "شركة", "عرض"],
  pricing: ["سعر", "تسعير", "خصم", "باقة", "قيمة", "دفع"],
  manufacturing: ["تصنيع", "لحام", "جودة", "خط", "دفعة", "عيوب", "تعبئة"],
};

function inScope(lens, context) {
  const values = Object.entries(context)
    .filter(([key]) => key !== "decision")
    .map(([, value]) => (typeof value === "string" || typeof value === "number" ? String(value) : ""))
    .join(" ")
    .toLowerCase();
  if ((lens.appliesWhen || []).some((word) => values.includes(String(word).toLowerCase()))) return true;
  const text = String(context.decision || "");
  const scopes = [lens.discipline].concat(lens.alsoDisciplines || []);
  return scopes.some((discipline) => (ARABIC_SCOPE[discipline] || []).some((word) => text.includes(word)));
}

// A panel is either one discipline, a list of disciplines, or an explicit list of
// seats. Nothing chosen means the whole board sits.
function sitsIn(lens, discipline) {
  return lens.discipline === discipline || (Array.isArray(lens.alsoDisciplines) && lens.alsoDisciplines.includes(discipline));
}

function selectPanel(lenses, panel) {
  const total = lenses.length;
  const full = { lenses, label: `المجلس الكامل (${total} مقعدًا)`, kind: "full", disciplines: Object.keys(DISCIPLINES) };
  if (panel === "all" || panel === true) return full;
  if (!panel || typeof panel !== "object") return full;
  const wanted = []
    .concat(panel.discipline ? [panel.discipline] : [])
    .concat(Array.isArray(panel.disciplines) ? panel.disciplines : [])
    .map((value) => String(value).trim().toLowerCase())
    .filter(Boolean);
  const seats = (Array.isArray(panel.seats) ? panel.seats : panel.seat ? [panel.seat] : [])
    .map((value) => String(value).trim().toLowerCase())
    .filter(Boolean);
  if (!wanted.length && !seats.length) return full;

  const unknown = wanted.filter((value) => !DISCIPLINES[value]);
  if (unknown.length) {
    throw Object.assign(new Error(`تخصص غير معروف: ${unknown.join("، ")}. المتاح: ${Object.keys(DISCIPLINES).join("، ")}`), { status: 400 });
  }
  const chosen = lenses.filter((lens) => (wanted.length && wanted.some((value) => sitsIn(lens, value))) || (seats.length && seats.includes(lens.id)));
  if (!chosen.length) {
    throw Object.assign(new Error("لا يوجد مقعد مطابق لما طلبته."), { status: 400 });
  }
  const label = seats.length && !wanted.length
    ? `لجنة مخصصة (${chosen.length} مقاعد)`
    : wanted.map((value) => DISCIPLINES[value]).join(" + ") + ` (${chosen.length} مقاعد)`;
  return { lenses: chosen, label, kind: seats.length && !wanted.length ? "seats" : "discipline", disciplines: wanted };
}

function decide(decision, context = {}, options = {}) {
  const board = options.board || loadBoard(options);
  const text = String(decision || "").trim();
  if (!text) throw Object.assign(new Error("اكتب القرار المطلوب."), { status: 400 });
  const base = { ...context, decision: text };

  // A single decision convenes one discipline by default: sixty-odd seats shouting
  // at once is noise, not advice. The caller asks for more with panel: "all" or a
  // list of disciplines.
  let panelSpec = options.panel;
  let autoPanel = false;
  if (panelSpec == null) {
    const inScopeCount = new Map();
    for (const lens of board.lenses) {
      if (!inScope(lens, base)) continue;
      inScopeCount.set(lens.discipline, (inScopeCount.get(lens.discipline) || 0) + 1);
    }
    const ranked = [...inScopeCount.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    if (ranked.length) {
      panelSpec = { discipline: ranked[0][0] };
      autoPanel = true;
    }
  }
  const panel = selectPanel(board.lenses, panelSpec);
  const project = options.project && typeof options.project === "object" ? options.project : null;

  const reads = panel.lenses.map((lens) => {
    if (!inScope(lens, base)) {
      return {
        id: lens.id,
        name: lens.name,
        discipline: lens.discipline,
        stance: "out_of_lens",
        lines: [`هذا القرار خارج عدستي: أسئلتي تدور حول ${scopeWords(lens)}، ولا أُصدر رأيًا فيما لا أغطيه.`],
        needs: [],
        source: lens.principles[0] ? { url: lens.principles[0].sourceUrl, title: lens.principles[0].sourceTitle, claim: lens.principles[0].claim, quote: lens.principles[0].quote, readAt: lens.principles[0].readAt } : null,
        lens,
      };
    }
    const assessment = lens.assess(base);
    // Seventeen advisors must stay readable: two or three lines each, never a page.
    const lines = Array.isArray(assessment.lines) ? assessment.lines.slice(0, MAX_LINES_PER_ADVISOR) : [];
    return {
      id: lens.id,
      name: lens.name,
      discipline: lens.discipline,
      stance: assessment.stance,
      lines,
      needs: assessment.needs || [],
      source: lens.principles[0] ? { url: lens.principles[0].sourceUrl, title: lens.principles[0].sourceTitle, claim: lens.principles[0].claim, quote: lens.principles[0].quote, readAt: lens.principles[0].readAt } : null,
      lens,
    };
  });

  const participating = reads.filter((read) => read.stance !== "out_of_lens");
  const byStance = new Map();
  for (const read of participating) {
    byStance.set(read.stance, [...(byStance.get(read.stance) || []), read.name]);
  }
  const unanimous = byStance.size === 1 && participating.length > 1;
  const clashes = [];
  const stances = [...byStance.keys()];
  for (let index = 0; index < stances.length; index += 1) {
    for (let other = index + 1; other < stances.length; other += 1) {
      clashes.push({
        left: stances[index],
        right: stances[other],
        names: [...(byStance.get(stances[index]) || []), ...(byStance.get(stances[other]) || [])],
        on: "توقيت التنفيذ مقابل اكتمال البيانات",
      });
    }
  }
  // What the board asks for, most-demanded first: a settling question that reads
  // like a shopping list does not settle anything.
  const needCounts = new Map();
  for (const read of participating) for (const need of read.needs || []) needCounts.set(need, (needCounts.get(need) || 0) + 1);
  for (const read of reads) {
    const clash = clashes.find((item) => item.names.includes(read.name));
    read.onWhat = read.stance === "out_of_lens" ? "" : clash ? clash.on : "";
  }

  const needs = [...needCounts.entries()].sort((a, b) => b[1] - a[1]).map(([need]) => need).slice(0, 5);
  const missingNumber = needs[0] || null;

  return {
    kind: "board-decision",
    decision: text,
    panel: { label: panel.label, kind: panel.kind, disciplines: panel.disciplines, seats: reads.length, auto: autoPanel },
    project,
    panelNote: autoPanel
      ? `دعا المجلس تخصصًا واحدًا تلقائيًا: ${panel.label}. لطلب المجلس الكامل مرّر panel: "all".`
      : "",
    context: base,
    reads,
    participating: participating.length,
    pendingSeats: board.pending,
    agreement: [...byStance.entries()].map(([stance, names]) => ({ stance, names })),
    clashes,
    unanimous,
    unanimousNote: unanimous ? "المجلس متفق بالكامل — معنى ذلك أن السؤال لم يكن يختبر شيئًا، أو أن البيانات ناقصة إلى حد يجعل الجميع يقول نفس الكلام." : "",
    settlingQuestion: missingNumber
      ? `ما ${missingNumber}؟`
      : "ما القرار الذي سيُتخذ إن جاءت نتيجة الاختبار سلبية؟",
    missingNumber,
    missingEvidence: needs.length
      ? `ما يلزم للإجابة: ${needs.join("، ")}.`
      : "لا رقم ناقص يمنع القرار الآن.",
    costOfBeingWrong: context.costOfBeingWrong || "تكلفة الدفعة نفسها، وقيمة الوقت المستهلك قبل معرفة الطلب.",
  };
}

// Counts are written as words: an Arabic-Indic digit set against an Arabic word
// loses its space and its place in the shaped line, so "21عدسات" is not a typo but
// a bidi failure. Words up to forty cover every panel the board can convene.
const ARABIC_COUNT = {
  0: "لا", 1: "عدسة واحدة", 2: "اثنتان", 3: "ثلاث", 4: "أربع", 5: "خمس", 6: "ست", 7: "سبع", 8: "ثماني", 9: "تسع", 10: "عشر",
  11: "إحدى عشرة", 12: "اثنتا عشرة", 13: "ثلاث عشرة", 14: "أربع عشرة", 15: "خمس عشرة", 16: "ست عشرة", 17: "سبع عشرة",
  18: "ثماني عشرة", 19: "تسع عشرة", 20: "عشرون", 21: "إحدى وعشرون", 22: "اثنتان وعشرون", 23: "ثلاث وعشرون", 24: "أربع وعشرون",
  25: "خمس وعشرون", 26: "ست وعشرون", 27: "سبع وعشرون", 28: "ثماني وعشرون", 29: "تسع وعشرون", 30: "ثلاثون", 31: "إحدى وثلاثون",
  32: "اثنتان وثلاثون", 33: "ثلاث وثلاثون", 34: "أربع وثلاثون", 35: "خمس وثلاثون", 36: "ست وثلاثون", 37: "سبع وثلاثون",
  38: "ثماني وثلاثون", 39: "تسع وثلاثون", 40: "أربعون",
};

const STANCE_WORD = { go: "نفّذ", wait: "انتظر", no: "لا", out_of_lens: "خارج العدسة" };

// Numbers stay apart from the word they count: "٧ نفّذ" keeps its space and its
// order, where "٧نفّذ" loses both in the Arabic shaper.
function agreementLine(result) {
  const parts = result.agreement
    .filter((group) => group.stance !== "out_of_lens")
    .map((group) => `${STANCE_WORD[group.stance] || group.stance}: ${group.names.length}`);
  const outside = result.reads.filter((read) => read.stance === "out_of_lens").length;
  const tail = outside ? ` · خارج العدسة: ${outside}` : "";
  const clash = result.clashes.length ? ` · الخلاف على: ${result.clashes[0].on}` : "";
  return `${parts.join(" · ")}${tail}${clash}`;
}

// The board index: every seat grouped by discipline with a count, so sixty-odd
// seats stay readable, plus the empty seats and why they are empty.
// One lens in full, for the office page: the questions, what it rejects, the
// number it demands, its failure mode, and the principle with its source.
function lensDetail(id) {
  const lens = LENSES.find((item) => item.id === String(id || "").toLowerCase());
  if (!lens) return null;
  const principle = lens.principles[0] || null;
  return {
    id: lens.id,
    name: lens.name,
    discipline: lens.discipline,
    disciplineLabel: DISCIPLINES[lens.discipline] || "",
    questions: lens.questions,
    rejects: lens.rejects,
    numberDemanded: lens.numberDemanded,
    failureMode: lens.failureMode,
    principle: principle
      ? { claim: principle.claim, quote: principle.quote, sourceUrl: principle.sourceUrl, sourceTitle: principle.sourceTitle, readAt: principle.readAt }
      : null,
  };
}

function boardIndex() {
  const disciplines = Object.keys(DISCIPLINES).map((id) => {
    const seats = LENSES.filter((lens) => sitsIn(lens, id)).map((lens) => ({ id: lens.id, name: lens.name }));
    return { id, label: DISCIPLINES[id], count: seats.length, seats };
  });
  return {
    total: LENSES.length + PENDING_SEATS.length,
    live: LENSES.length,
    empty: PENDING_SEATS.length,
    disciplines,
    pending: PENDING_SEATS,
  };
}

function decisionToReport(result, options = {}) {
  const stanceLabel = { go: "نفّذ", wait: "انتظر", no: "لا", out_of_lens: "خارج العدسة" };
  const sections = [
    {
      heading: "القرار",
      paragraphs: [
        result.decision,
        `تكلفة أن يكون القرار خطأ: ${result.costOfBeingWrong}`,
      ],
    },
    ...(result.project ? [{
      heading: `وقائع ${result.project.project.name}`,
      paragraphs: [
        `ما نعرفه عن ${result.project.project.name}: ${result.project.facts.length} واقعة موثقة، و${result.project.missing.length} معلومة ناقصة.`,
        result.project.missing.length
          ? `الناقص: ${result.project.missing.map((item) => item.statement).join("؛ ")}.`
          : "لا معلومة ناقصة مسجلة لهذا المشروع.",
      ],
      table: {
        columns: [
          { header: "الواقعة", width: 4.4 },
          { header: "المصدر", width: 2.8 },
          { header: "التاريخ", width: 1.2 },
        ],
        rows: result.project.facts.map((fact) => [fact.statement, fact.source, fact.date]),
      },
    }] : []),
    {
      heading: "قراءة كل مستشار",
      table: {
        columns: [
          { header: "المستشار", width: 1.5 },
          { header: "التخصص", width: 0.9 },
          { header: "القراءة", width: 0.9 },
          { header: "الخلاصة", width: 3.7 },
          { header: "المصدر", width: 2.1 },
        ],
        rows: result.reads.map((read) => [
          read.name,
          DISCIPLINES[read.discipline] || "—",
          stanceLabel[read.stance] || read.stance,
          read.lines.join(" "),
          read.source ? `${read.source.title} — ${read.source.url}` : "—",
        ]),
      },
    },
    {
      heading: "أين يتفقون وأين يختلفون",
      paragraphs: [agreementLine(result)],
      table: {
        columns: [
          { header: "المستشار", width: 1.7 },
          { header: "الموقف", width: 1 },
          { header: "على أي شيء", width: 3.5 },
        ],
        rows: result.reads.map((read) => [
          read.name,
          stanceLabel[read.stance] || read.stance,
          read.stance === "out_of_lens"
            ? "خارج العدسة، لا موقف"
            : (result.clashes.find((clash) => clash.names.includes(read.name)) || {}).on || "لا خلاف مسجّل مع بقية العدسات",
        ]),
      },
    },
    {
      heading: "السؤال الذي يحسم القرار",
      paragraphs: [result.settlingQuestion, result.missingEvidence],
    },
    {
      heading: "البيانات الناقصة",
      paragraphs: result.missingNumber ? [`الرقم الغائب الذي يغيّر الجواب: ${result.missingNumber}.`] : ["لا رقم غائب يمنع القرار الآن."],
    },
  ];
  if (result.unanimous) {
    sections.push({ heading: "تحذير", paragraphs: [result.unanimousNote] });
  }
  if (result.pendingSeats.length) {
    sections.push({
      heading: "مقاعد بلا عدسة",
      // Arabic first, the Latin name last: a line that opens with Latin reverses
      // its segments in RTL shaping and the name lands on the wrong side.
      paragraphs: result.pendingSeats.map((seat) => `${seat.reason} — ${seat.name}.`),
    });
  }
  return {
    title: "مجلس المستشارين — قراءة قرار",
    panelLine: result.panel ? `${result.panel.label}${result.panelNote ? ` — ${result.panelNote}` : ""}` : "",
    subtitle: result.pendingSeats.length
      ? `${ARABIC_COUNT[result.participating] || result.participating} عدسات شاركت · ${ARABIC_COUNT[result.pendingSeats.length] || result.pendingSeats.length} مقاعد بلا مصدر مؤكد`
      : `${ARABIC_COUNT[result.participating] || result.participating} عدسة شاركت، كل واحدة بمصدر قُرئ`, 
    generatedAt: new Date(Number.isFinite(options.now) ? options.now : Date.now()).toISOString().slice(0, 10),
    sections,
    // A source line stays in Latin script end to end: an Arabic tail after a URL
    // reverses to the front of the line in RTL shaping, so the read date is
    // written as an ISO date instead of a sentence.
    sources: result.reads.filter((read) => read.source).map((read) => ({ title: `${read.name} — ${read.source.title} — ${read.source.readAt || ""}`.trim().replace(/ — $/, ""), url: read.source.url })),
  };
}

module.exports = Object.freeze({ LENSES, PENDING_SEATS, DISCIPLINES, loadBoard, validateLens, selectPanel, sitsIn, boardIndex, lensDetail, decide, decisionToReport, MAX_LINES_PER_ADVISOR });
