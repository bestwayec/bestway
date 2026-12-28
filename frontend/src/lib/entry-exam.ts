/**
 * Fundamental -> IELTS Entry Exam (4-Part Schema, Template & Deterministic Part C/D Checker).
 * Mirrors backend `apps/core/entry_exam.py`:
 * - Part A: Writing Task 1 Translation (15 UZ -> EN sentences, 2 marks each = 30 marks)
 * - Part B: Writing Task 2 Translation (15 UZ -> EN essay sentences, 2 marks each = 30 marks)
 * - Part C: Grammar (40 marks across 8 grouped sub-sections, including multi-gap items)
 * - Part D: Reading Comprehension (Passage + TRUE / FALSE / NOT GIVEN, 5 marks)
 */

export type EntryExamGrammarSubsection =
  | "tenses"
  | "articles"
  | "comparatives_superlatives"
  | "passive"
  | "conditionals"
  | "relative_clauses"
  | "subject_verb_agreement"
  | "linking_words"
  | string;

export interface EntryExamTranslationItem {
  id: string;
  part: "partA" | "partB";
  direction: "uz_to_en" | "en_to_uz";
  maxScore: number;
  sourceText: string;
  referenceAnswers?: string[];
  hint?: string;
}

export interface EntryExamGrammarGap {
  id: string;
  label?: string;
  correctAnswers?: string[];
}

export interface EntryExamGrammarItem {
  id: string;
  subsection: EntryExamGrammarSubsection;
  subsectionLabel?: string;
  kind: "mcq" | "gap_fill" | "multi_gap" | "error_correction";
  prompt: string;
  options?: string[] | null;
  gaps?: EntryExamGrammarGap[];
  correctAnswers?: string[];
  points?: number;
  explanation?: string;
}

export interface EntryExamReadingQuestion {
  id: string;
  kind: "tfng" | "mcq" | "short_answer";
  prompt: string;
  options?: string[] | null;
  correctAnswers?: string[];
  explanation?: string;
}

export interface EntryExamSpec {
  schemaVersion: "entry-exam-1.0";
  examSubtype: "ielts_entry_exam";
  title: string;
  description: string;
  targetLevel: string;
  durationMinutes: number;
  passingScorePercent: number;
  strictProctoring: boolean;
  publish?: boolean;
  parts: {
    partA: EntryExamTranslationItem[];
    partB: EntryExamTranslationItem[];
    partC: EntryExamGrammarItem[];
    partD: {
      title: string;
      level?: string;
      passage: string;
      questions: EntryExamReadingQuestion[];
    };
  };
}

export interface EntryExamTranslationErrorHighlight {
  original: string;
  corrected: string;
  reason: string;
}

export interface EntryExamReviewMetadataFields {
  gradedBy?: "ai" | "fallback" | "auto" | "teacher" | string;
  scorePercent?: number;
  appealStatus?: "none" | "pending" | "accepted" | "rejected";
  appealNote?: string;
  teacherComment?: string;
  originalScore?: number;
  originalStatus?: string;
  numericMismatch?: string | null;
}

export interface EntryExamTranslationResultItem extends EntryExamReviewMetadataFields {
  id: string;
  part: "partA" | "partB";
  sourceText: string;
  userAnswer: string;
  score: number;
  maxScore: number;
  verdict: "correct" | "partial" | "incorrect" | "unanswered" | "pending";
  modelTranslation: string;
  feedback: string;
  errorHighlights: EntryExamTranslationErrorHighlight[];
  overriddenBy?: string | null;
  overriddenAt?: string | null;
}

export interface EntryExamAttemptResult {
  attemptId?: string;
  examId?: string;
  examTitle: string;
  status: "in_progress" | "grading" | "completed";
  gradingStatus: "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED";
  reviewStatus?: "auto_graded" | "appeal_pending" | "finalized" | string;
  finalizedAt?: string | null;
  finalizedBy?: string | null;
  pendingAppealsCount?: number;
  resolvedAppealsCount?: number;
  fallbackItemCount?: number;
  usedFallback?: boolean;
  originalTotalScore?: number;
  scoreDelta?: number;
  passingScorePercent: number;
  partAScore: number;
  partAMax: number;
  partBScore: number;
  partBMax: number;
  partCScore: number;
  partCMax: number;
  partDScore: number;
  partDMax: number;
  totalScore: number;
  maxScore: number;
  percent: number;
  passed: boolean;
  violationsCount: number;
  aiModel?: string;
  parts: {
    partA: { score: number; maxScore: number; items: EntryExamTranslationResultItem[] };
    partB: { score: number; maxScore: number; items: EntryExamTranslationResultItem[] };
    partC: {
      score: number;
      maxScore: number;
      items: Array<
        {
          id: string;
          subsection: string;
          subsectionLabel: string;
          kind: string;
          prompt: string;
          score: number;
          maxScore: number;
          isCorrect: boolean;
          userAnswer: string | string[];
          correctAnswer: string | string[];
          acceptedAnswers?: string[];
          explanation: string;
        } & EntryExamReviewMetadataFields
      >;
    };
    partD: {
      score: number;
      maxScore: number;
      items: Array<
        {
          id: string;
          kind: string;
          prompt: string;
          score: number;
          maxScore: number;
          isCorrect: boolean;
          userAnswer: string;
          correctAnswer: string;
          acceptedAnswers?: string[];
          explanation: string;
        } & EntryExamReviewMetadataFields
      >;
    };
  };
}

export const ENTRY_EXAM_GRAMMAR_SUBSECTION_LABELS: Record<string, string> = {
  tenses: "Tenses",
  articles: "Articles",
  comparatives_superlatives: "Comparatives & Superlatives",
  passive: "Passive Voice",
  conditionals: "Conditionals",
  relative_clauses: "Relative Clauses",
  subject_verb_agreement: "Subject–Verb Agreement",
  linking_words: "Linking Words",
};

export function isEntryExamSpec(raw: unknown): raw is EntryExamSpec {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.schemaVersion === "string" && obj.schemaVersion.toLowerCase().startsWith("entry-exam")) {
    return true;
  }
  if (obj.examSubtype === "ielts_entry_exam") return true;
  const parts = obj.parts as Record<string, unknown> | undefined;
  if (parts && typeof parts === "object" && !Array.isArray(parts)) {
    return "partA" in parts || "partB" in parts || "partC" in parts || "partD" in parts;
  }
  return false;
}

export function entryExamGrammarItemMaxScore(item: EntryExamGrammarItem): number {
  if (item.kind === "multi_gap" && Array.isArray(item.gaps) && item.gaps.length > 0) {
    return item.gaps.length;
  }
  return Math.max(1, Number(item.points ?? 1) || 1);
}

export function computeEntryExamMaxScores(spec: EntryExamSpec): {
  partA: number;
  partB: number;
  partC: number;
  partD: number;
  total: number;
} {
  const partA = spec.parts.partA.reduce((s, q) => s + (Number(q.maxScore) || 2), 0);
  const partB = spec.parts.partB.reduce((s, q) => s + (Number(q.maxScore) || 2), 0);
  const partC = spec.parts.partC.reduce((s, q) => s + entryExamGrammarItemMaxScore(q), 0);
  const partD = spec.parts.partD.questions.length;
  return { partA, partB, partC, partD, total: partA + partB + partC + partD };
}

export function validateEntryExamImportPayload(
  raw: unknown,
):
  | {
      valid: true;
      counts: {
        partA: number;
        partB: number;
        partC: number;
        partD: number;
        grammar: number;
        reading: number;
        writing: number;
        total: number;
        maxScore: number;
      };
    }
  | { valid: false; errors: string[] } {
  const errors: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, errors: ["Payload must be a JSON object."] };
  }
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === "string" ? obj.title.trim() : "";
  if (title.length < 3 || title.length > 200) {
    errors.push("title must be between 3 and 200 characters.");
  }
  const dur = Number(obj.durationMinutes ?? 60);
  if (!Number.isInteger(dur) || dur < 10 || dur > 240) {
    errors.push("durationMinutes must be an integer between 10 and 240.");
  }
  const passPct = Number(obj.passingScorePercent ?? 70);
  if (!Number.isFinite(passPct) || passPct < 1 || passPct > 100) {
    errors.push("passingScorePercent must be between 1 and 100.");
  }
  const parts = obj.parts as Record<string, unknown> | undefined;
  if (!parts || typeof parts !== "object" || Array.isArray(parts)) {
    errors.push("parts object with partA, partB, partC, and partD is required.");
    return { valid: false, errors };
  }

  const partA = Array.isArray(parts.partA) ? parts.partA : [];
  if (partA.length === 0) errors.push("parts.partA must contain at least 1 translation item.");
  partA.forEach((item, idx) => {
    const q = item as Record<string, unknown>;
    if (!String(q?.sourceText ?? q?.prompt ?? "").trim()) {
      errors.push(`parts.partA[${idx}].sourceText is required.`);
    }
    const refs = q?.referenceAnswers ?? q?.correctAnswers ?? q?.correctAnswer;
    const hasRefs = Array.isArray(refs) ? refs.length > 0 : Boolean(String(refs ?? "").trim());
    if (!hasRefs) errors.push(`parts.partA[${idx}].referenceAnswers is required.`);
  });

  const partB = Array.isArray(parts.partB) ? parts.partB : [];
  if (partB.length === 0) errors.push("parts.partB must contain at least 1 translation item.");
  partB.forEach((item, idx) => {
    const q = item as Record<string, unknown>;
    if (!String(q?.sourceText ?? q?.prompt ?? "").trim()) {
      errors.push(`parts.partB[${idx}].sourceText is required.`);
    }
    const refs = q?.referenceAnswers ?? q?.correctAnswers ?? q?.correctAnswer;
    const hasRefs = Array.isArray(refs) ? refs.length > 0 : Boolean(String(refs ?? "").trim());
    if (!hasRefs) errors.push(`parts.partB[${idx}].referenceAnswers is required.`);
  });

  const partC = Array.isArray(parts.partC) ? parts.partC : [];
  if (partC.length === 0) errors.push("parts.partC must contain at least 1 grammar item.");
  let partCMax = 0;
  partC.forEach((item, idx) => {
    const q = item as Record<string, unknown>;
    const kind = String(q?.kind ?? "gap_fill").toLowerCase();
    if (!["mcq", "gap_fill", "multi_gap", "error_correction"].includes(kind)) {
      errors.push(`parts.partC[${idx}].kind must be mcq, gap_fill, multi_gap, or error_correction.`);
    }
    if (!String(q?.prompt ?? "").trim()) {
      errors.push(`parts.partC[${idx}].prompt is required.`);
    }
    if (kind === "multi_gap") {
      const gaps = Array.isArray(q?.gaps) ? q.gaps : [];
      if (gaps.length < 2) errors.push(`parts.partC[${idx}].gaps must have at least 2 gaps.`);
      partCMax += gaps.length;
    } else {
      const ans = q?.correctAnswers ?? q?.correctAnswer;
      const hasAns = Array.isArray(ans) ? ans.length > 0 : Boolean(String(ans ?? "").trim());
      if (!hasAns) errors.push(`parts.partC[${idx}].correctAnswers is required.`);
      partCMax += Math.max(1, Number(q?.points ?? 1) || 1);
    }
  });

  const partD = parts.partD as Record<string, unknown> | undefined;
  const partDQs = partD && Array.isArray(partD.questions) ? partD.questions : [];
  if (!partD || typeof partD !== "object") {
    errors.push("parts.partD object is required.");
  } else {
    if (String(partD.passage ?? "").trim().length < 20) {
      errors.push("parts.partD.passage must be at least 20 characters.");
    }
    if (partDQs.length === 0) {
      errors.push("parts.partD.questions must contain at least 1 question.");
    }
  }

  if (errors.length > 0) return { valid: false, errors };

  const partAMax = partA.reduce((s, item) => s + (Number((item as Record<string, unknown>)?.maxScore ?? 2) || 2), 0);
  const partBMax = partB.reduce((s, item) => s + (Number((item as Record<string, unknown>)?.maxScore ?? 2) || 2), 0);
  return {
    valid: true,
    counts: {
      partA: partA.length,
      partB: partB.length,
      partC: partC.length,
      partD: partDQs.length,
      grammar: partC.length,
      reading: partDQs.length,
      writing: partA.length + partB.length,
      total: partA.length + partB.length + partC.length + partDQs.length,
      maxScore: partAMax + partBMax + partCMax + partDQs.length,
    },
  };
}

export const DEFAULT_ENTRY_EXAM_TEMPLATE: EntryExamSpec = {
  schemaVersion: "entry-exam-1.0",
  examSubtype: "ielts_entry_exam",
  title: "IELTS Entry Exam (Fundamental → IELTS)",
  description:
    "4-part proctored IELTS Entry Exam assessing Writing Task 1 Translation (30 marks), Writing Task 2 Translation (30 marks), Core Grammar across 8 sub-sections (40 marks), and Reading TFNG (5 marks). Total: 105 marks.",
  targetLevel: "Fundamental → IELTS",
  durationMinutes: 60,
  passingScorePercent: 70,
  strictProctoring: true,
  publish: true,
  parts: {
    partA: [
      {
        id: "pa-1",
        part: "partA",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Ushbu chiziqli grafik 2010-yildan 2020-yilgacha internet foydalanuvchilari sonidagi o'zgarishlarni ko'rsatadi.",
        referenceAnswers: [
          "The line graph shows changes in the number of internet users from 2010 to 2020.",
          "This line chart illustrates the changes in internet user numbers between 2010 and 2020.",
        ],
        hint: "Use an academic Task 1 opening verb (shows / illustrates / depicts).",
      },
      {
        id: "pa-2",
        part: "partA",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "2015-yilda elektr avtomobillar savdosi keskin oshdi.",
        referenceAnswers: [
          "In 2015, sales of electric cars rose sharply.",
          "Electric car sales increased dramatically in 2015.",
        ],
        hint: "Use past simple + adverb of degree (rose sharply / increased dramatically).",
      },
      {
        id: "pa-3",
        part: "partA",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Umuman olganda, barcha uchta mamlakatda qayta tiklanuvchi energiyadan foydalanish barqaror o'sdi.",
        referenceAnswers: [
          "Overall, renewable energy consumption grew steadily in all three countries.",
          "In general, the use of renewable energy increased steadily across all three nations.",
        ],
        hint: "Start with an overview marker ('Overall, ...').",
      },
      {
        id: "pa-4",
        part: "partA",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Jadval beshta shahardagi o'rtacha oylik ish haqini taqqoslaydi.",
        referenceAnswers: [
          "The table compares average monthly salaries in five cities.",
          "The table compares the average monthly wages across five cities.",
        ],
        hint: "Use 'compares' with present simple.",
      },
      {
        id: "pa-5",
        part: "partA",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "2018-yildan keyin ko'mir iste'moli sezilarli darajada kamaydi.",
        referenceAnswers: [
          "After 2018, coal consumption fell significantly.",
          "Coal usage declined considerably after 2018.",
        ],
        hint: "Express a significant downward trend in past simple.",
      },
      {
        id: "pa-6",
        part: "partA",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "2020-yilda sayyohlar soni 5 millionlik cho'qqiga chiqdi.",
        referenceAnswers: [
          "In 2020, the number of tourists reached a peak of 5 million.",
          "Tourist numbers peaked at 5 million in 2020.",
        ],
        hint: "Use 'peaked at' or 'reached a peak of'.",
      },
      {
        id: "pa-7",
        part: "partA",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Besh yil davomida uy-joy narxlari deyarli o'zgarmasdan qoldi.",
        referenceAnswers: [
          "Housing prices remained almost unchanged over the five-year period.",
          "House prices stayed virtually stable for five years.",
        ],
        hint: "Use 'remained unchanged / stable'.",
      },
      {
        id: "pa-8",
        part: "partA",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Aksincha, jamoat transportidan foydalanuvchilar ulushi ikki baravar oshdi.",
        referenceAnswers: [
          "In contrast, the proportion of public transport users doubled.",
          "By contrast, the percentage of people using public transport doubled.",
        ],
        hint: "Use a contrast linker ('In contrast / By contrast') + 'doubled'.",
      },
      {
        id: "pa-9",
        part: "partA",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Doiraviy diagramma talabalar o'z vaqtlarini qanday taqsimlashini tasvirlaydi.",
        referenceAnswers: [
          "The pie chart illustrates how students allocate their time.",
          "The pie chart shows how students spend their time.",
        ],
        hint: "Translate 'doiraviy diagramma' as 'pie chart'.",
      },
      {
        id: "pa-10",
        part: "partA",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Oziq-ovqat xarajatlari umumiy byudjetning qariyb uchdan bir qismini tashkil etdi.",
        referenceAnswers: [
          "Food expenditure accounted for nearly a third of the total budget.",
          "Spending on food made up almost one-third of the overall budget.",
        ],
        hint: "Use 'accounted for' or 'made up'.",
      },
      {
        id: "pa-11",
        part: "partA",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Birinchi bosqichda xomashyo yig'iladi va zavodga olib kelinadi.",
        referenceAnswers: [
          "In the first stage, raw materials are collected and transported to the factory.",
          "At the first step, raw materials are gathered and delivered to the factory.",
        ],
        hint: "Use Present Simple Passive for process diagrams.",
      },
      {
        id: "pa-12",
        part: "partA",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Shimoliy hududda aholi soni janubiy hududga qaraganda ancha yuqori edi.",
        referenceAnswers: [
          "The population in the northern region was much higher than in the southern region.",
          "The northern area had a significantly larger population compared to the south.",
        ],
        hint: "Use a clear comparative structure.",
      },
      {
        id: "pa-13",
        part: "partA",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "2012 va 2016-yillar oralig'ida ishsizlik darajasi biroz tebranib turdi.",
        referenceAnswers: [
          "Between 2012 and 2016, the unemployment rate fluctuated slightly.",
          "The rate of unemployment experienced minor fluctuations from 2012 to 2016.",
        ],
        hint: "Use 'fluctuated slightly'.",
      },
      {
        id: "pa-14",
        part: "partA",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "2030-yilga borib shahar aholisi 70 foizga yetishi prognoz qilinmoqda.",
        referenceAnswers: [
          "By 2030, the urban population is projected to reach 70 percent.",
          "Urban population is forecast to reach 70% by 2030.",
        ],
        hint: "Use future projection passive ('is projected/forecast to').",
      },
      {
        id: "pa-15",
        part: "partA",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Yangi temir yo'l liniyasi qurilganidan so'ng shahar markazi sezilarli darajada kengaydi.",
        referenceAnswers: [
          "After the new railway line was built, the city centre expanded significantly.",
          "Following the construction of the new railway line, the town center grew considerably.",
        ],
        hint: "Map description sentence with passive + expansion verb.",
      },
    ],
    partB: [
      {
        id: "pb-1",
        part: "partB",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Hukumatlar jamoat transportini yaxshilashga ko'proq mablag' sarflashi kerak.",
        referenceAnswers: [
          "Governments should invest more money in improving public transport.",
          "Governments ought to spend more funds on upgrading public transportation.",
        ],
        hint: "Use a modal verb of recommendation ('should / ought to').",
      },
      {
        id: "pb-2",
        part: "partB",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Onlayn ta'lim ko'plab afzalliklarga ega bo'lsa-da, u an'anaviy darslarni to'liq almashtira olmaydi.",
        referenceAnswers: [
          "Although online education has many advantages, it cannot completely replace traditional classes.",
          "While online learning offers numerous benefits, it cannot fully substitute for face-to-face lessons.",
        ],
        hint: "Use a concession clause ('Although / While ...').",
      },
      {
        id: "pb-3",
        part: "partB",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Mening fikrimcha, xorijiy tillarni bolalikdan o'rganish juda foydalidir.",
        referenceAnswers: [
          "In my opinion, learning foreign languages from childhood is very beneficial.",
          "I believe that studying foreign languages from an early age is highly advantageous.",
        ],
        hint: "Use a gerund subject ('learning foreign languages ...').",
      },
      {
        id: "pb-4",
        part: "partB",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Ijtimoiy tarmoqlardan haddan tashqari foydalanish yoshlarning ruhiy salomatligiga salbiy ta'sir ko'rsatishi mumkin.",
        referenceAnswers: [
          "Excessive use of social media can negatively affect young people's mental health.",
          "Overusing social media may have a harmful impact on the mental well-being of youth.",
        ],
        hint: "Use hedging ('can / may') with an academic collocation.",
      },
      {
        id: "pb-5",
        part: "partB",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Havo ifloslanishini kamaytirish uchun odamlar shaxsiy avtomobillardan kamroq foydalanishlari lozim.",
        referenceAnswers: [
          "To reduce air pollution, people should use private cars less frequently.",
          "In order to decrease air pollution, individuals need to rely less on personal vehicles.",
        ],
        hint: "Start with a purpose infinitive ('To reduce / In order to ...').",
      },
      {
        id: "pb-6",
        part: "partB",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Ko'pchilik oliy ma'lumot muvaffaqiyatli karyeraning kaliti ekanligiga ishonadi.",
        referenceAnswers: [
          "Many people believe that higher education is the key to a successful career.",
          "A large number of people think that a university degree is essential for career success.",
        ],
        hint: "Use 'believe that ...' to introduce a common view.",
      },
      {
        id: "pb-7",
        part: "partB",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Masofadan ishlash xodimlarga ish va shaxsiy hayot o'rtasida yaxshiroq muvozanat saqlash imkonini beradi.",
        referenceAnswers: [
          "Remote work enables employees to maintain a better work-life balance.",
          "Working from home allows staff to achieve a healthier balance between work and personal life.",
        ],
        hint: "Use 'enables / allows ... to ...'.",
      },
      {
        id: "pb-8",
        part: "partB",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Bundan tashqari, muntazam jismoniy mashqlar surunkali kasalliklar xavfini kamaytiradi.",
        referenceAnswers: [
          "Furthermore, regular physical exercise reduces the risk of chronic diseases.",
          "Moreover, exercising regularly lowers the likelihood of chronic illnesses.",
        ],
        hint: "Start with an additive linker ('Furthermore / Moreover').",
      },
      {
        id: "pb-9",
        part: "partB",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Agar maktablar moliyaviy savodxonlikni o'rgatsa, yoshlar pulni oqilona boshqarishni o'rganadilar.",
        referenceAnswers: [
          "If schools teach financial literacy, young people will learn to manage money wisely.",
          "If financial literacy is taught in schools, youth will learn how to manage their finances sensibly.",
        ],
        hint: "Use First Conditional.",
      },
      {
        id: "pb-10",
        part: "partB",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Boshqa tomondan, sun'iy intellekt ba'zi an'anaviy ish o'rinlarining yo'qolishiga olib kelishi mumkin.",
        referenceAnswers: [
          "On the other hand, artificial intelligence could lead to the loss of some traditional jobs.",
          "On the other hand, AI may result in the disappearance of certain conventional jobs.",
        ],
        hint: "Use 'On the other hand, ... lead to / result in'.",
      },
      {
        id: "pb-11",
        part: "partB",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Natijada, yirik shaharlarda tirbandlik jiddiy muammoga aylandi.",
        referenceAnswers: [
          "As a result, traffic congestion has become a serious problem in major cities.",
          "Consequently, traffic jams have turned into a major issue in large cities.",
        ],
        hint: "Use 'As a result / Consequently' + Present Perfect.",
      },
      {
        id: "pb-12",
        part: "partB",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Bolalar ekran oldida o'tkazadigan vaqtni cheklash ota-onalarning mas'uliyatidir.",
        referenceAnswers: [
          "Limiting the amount of time children spend in front of screens is parents' responsibility.",
          "It is the responsibility of parents to restrict children's screen time.",
        ],
        hint: "Use 'It is parents' responsibility to ...' or a gerund subject.",
      },
      {
        id: "pb-13",
        part: "partB",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Turizm mahalliy iqtisodiyotni rivojlantiradi, biroq u atrof-muhitga zarar yetkazishi ham mumkin.",
        referenceAnswers: [
          "Tourism boosts the local economy, yet it can also harm the environment.",
          "Tourism develops the local economy, although it may also damage the environment.",
        ],
        hint: "Connect contrasting ideas cleanly.",
      },
      {
        id: "pb-14",
        part: "partB",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Shuning uchun plastik chiqindilarni qayta ishlash bo'yicha qat'iy qonunlar qabul qilinishi zarur.",
        referenceAnswers: [
          "Therefore, strict laws on recycling plastic waste must be enacted.",
          "Hence, strict regulations regarding plastic waste recycling need to be introduced.",
        ],
        hint: "Use 'Therefore / Hence' + passive modal.",
      },
      {
        id: "pb-15",
        part: "partB",
        direction: "uz_to_en",
        maxScore: 2,
        sourceText: "Xulosa qilib aytganda, texnologiyaning foydalari uning kamchiliklaridan ustun turadi.",
        referenceAnswers: [
          "In conclusion, the benefits of technology outweigh its drawbacks.",
          "To conclude, the advantages of technology far outweigh its disadvantages.",
        ],
        hint: "Use 'In conclusion, ... outweigh ...'.",
      },
    ],
    partC: [
      { id: "pc-1", subsection: "tenses", subsectionLabel: "Tenses", kind: "gap_fill", prompt: "She _____ (live) in Tashkent since 2019.", correctAnswers: ["has lived", "has been living"], points: 1, explanation: "Use Present Perfect with 'since'." },
      { id: "pc-2", subsection: "tenses", subsectionLabel: "Tenses", kind: "gap_fill", prompt: "By the time we reached the airport, the flight _____ already _____ (depart).", correctAnswers: ["had departed"], points: 1, explanation: "Past Perfect for an action finished before another past event." },
      { id: "pc-3", subsection: "tenses", subsectionLabel: "Tenses", kind: "mcq", prompt: "While the students _____ the listening audio, the fire alarm went off.", options: ["played", "were playing", "have played", "play"], correctAnswers: ["were playing"], points: 1, explanation: "Past Continuous for an interrupted action." },
      { id: "pc-4", subsection: "tenses", subsectionLabel: "Tenses", kind: "gap_fill", prompt: "Water _____ (boil) at 100 degrees Celsius at sea level.", correctAnswers: ["boils"], points: 1, explanation: "Present Simple for scientific facts." },
      { id: "pc-5", subsection: "tenses", subsectionLabel: "Tenses", kind: "mcq", prompt: "By next June, Aziz _____ his IELTS preparation course.", options: ["completes", "will have completed", "completed", "is completing"], correctAnswers: ["will have completed"], points: 1, explanation: "Future Perfect with 'by + future time'." },

      { id: "pc-6", subsection: "articles", subsectionLabel: "Articles", kind: "gap_fill", prompt: "She won a scholarship to study at _____ university in London.", correctAnswers: ["a"], points: 1, explanation: "'University' starts with a consonant /j/ sound." },
      { id: "pc-7", subsection: "articles", subsectionLabel: "Articles", kind: "gap_fill", prompt: "We waited for more than _____ hour before the bus arrived.", correctAnswers: ["an"], points: 1, explanation: "'Hour' starts with a vowel sound." },
      { id: "pc-8", subsection: "articles", subsectionLabel: "Articles", kind: "mcq", prompt: "_____ Nile is one of the longest rivers in the world.", options: ["A", "An", "The", "-"], correctAnswers: ["The"], points: 1, explanation: "Rivers take 'The'." },
      { id: "pc-9", subsection: "articles", subsectionLabel: "Articles", kind: "mcq", prompt: "In general, _____ education plays a vital role in reducing poverty.", options: ["a", "an", "the", "-"], correctAnswers: ["-"], points: 1, explanation: "General abstract nouns take zero article." },
      { id: "pc-10", subsection: "articles", subsectionLabel: "Articles", kind: "gap_fill", prompt: "Please close _____ window next to your desk; it is getting cold.", correctAnswers: ["the"], points: 1, explanation: "Specific noun known to both speaker and listener." },

      {
        id: "pc-11",
        subsection: "comparatives_superlatives",
        subsectionLabel: "Comparatives & Superlatives",
        kind: "multi_gap",
        prompt: "The [__1__] (hard) you practice, the [__2__] (confident) you will feel during the exam.",
        gaps: [
          { id: "pc-11-g1", label: "Gap 1 (hard)", correctAnswers: ["harder"] },
          { id: "pc-11-g2", label: "Gap 2 (confident)", correctAnswers: ["more confident"] },
        ],
        points: 2,
        explanation: "Double comparative structure.",
      },
      {
        id: "pc-12",
        subsection: "comparatives_superlatives",
        subsectionLabel: "Comparatives & Superlatives",
        kind: "multi_gap",
        prompt: "This hotel is [__1__] (far) from the station than expected, but it is the [__2__] (comfortable) place we have stayed.",
        gaps: [
          { id: "pc-12-g1", label: "Gap 1 (far)", correctAnswers: ["farther", "further"] },
          { id: "pc-12-g2", label: "Gap 2 (comfortable)", correctAnswers: ["most comfortable"] },
        ],
        points: 2,
        explanation: "Comparative 'farther/further' and superlative 'most comfortable'.",
      },
      { id: "pc-13", subsection: "comparatives_superlatives", subsectionLabel: "Comparatives & Superlatives", kind: "gap_fill", prompt: "Electric buses are significantly _____ (quiet) than older diesel models.", correctAnswers: ["quieter"], points: 1, explanation: "Comparative of 'quiet' is 'quieter'." },

      { id: "pc-14", subsection: "passive", subsectionLabel: "Passive Voice", kind: "gap_fill", prompt: "Thousands of tons of plastic waste _____ (recycle) at this facility every year.", correctAnswers: ["are recycled"], points: 1, explanation: "Present Simple Passive." },
      { id: "pc-15", subsection: "passive", subsectionLabel: "Passive Voice", kind: "gap_fill", prompt: "The new metro station _____ (open) by the mayor last autumn.", correctAnswers: ["was opened"], points: 1, explanation: "Past Simple Passive." },
      { id: "pc-16", subsection: "passive", subsectionLabel: "Passive Voice", kind: "mcq", prompt: "All exam papers _____ before the results are published online.", options: ["must check", "must be checked", "must checked", "must being checked"], correctAnswers: ["must be checked"], points: 1, explanation: "Modal Passive." },
      { id: "pc-17", subsection: "passive", subsectionLabel: "Passive Voice", kind: "gap_fill", prompt: "The report _____ (already / submit) to the academic committee.", correctAnswers: ["has already been submitted"], points: 1, explanation: "Present Perfect Passive." },
      { id: "pc-18", subsection: "passive", subsectionLabel: "Passive Voice", kind: "mcq", prompt: "The old bridge _____ at the moment, so traffic is being diverted.", options: ["repairs", "is repairing", "is being repaired", "has repaired"], correctAnswers: ["is being repaired"], points: 1, explanation: "Present Continuous Passive." },

      { id: "pc-19", subsection: "conditionals", subsectionLabel: "Conditionals", kind: "gap_fill", prompt: "If she _____ (study) consistently every day, she will achieve Band 7.0.", correctAnswers: ["studies"], points: 1, explanation: "First Conditional." },
      { id: "pc-20", subsection: "conditionals", subsectionLabel: "Conditionals", kind: "gap_fill", prompt: "If I _____ (have) more free time, I would learn a third language.", correctAnswers: ["had"], points: 1, explanation: "Second Conditional." },
      { id: "pc-21", subsection: "conditionals", subsectionLabel: "Conditionals", kind: "mcq", prompt: "If they had left earlier, they _____ the morning train.", options: ["would not miss", "would not have missed", "will not miss", "did not miss"], correctAnswers: ["would not have missed"], points: 1, explanation: "Third Conditional." },
      { id: "pc-22", subsection: "conditionals", subsectionLabel: "Conditionals", kind: "gap_fill", prompt: "Plants die if they _____ (not / get) enough sunlight and water.", correctAnswers: ["do not get", "don't get"], points: 1, explanation: "Zero Conditional." },
      { id: "pc-23", subsection: "conditionals", subsectionLabel: "Conditionals", kind: "mcq", prompt: "You will not pass the entry exam _____ you revise all core grammar topics.", options: ["if", "unless", "provided", "in case"], correctAnswers: ["unless"], points: 1, explanation: "'Unless' means 'if ... not'." },

      { id: "pc-24", subsection: "relative_clauses", subsectionLabel: "Relative Clauses", kind: "gap_fill", prompt: "The researcher _____ discovered this vaccine won an international award.", correctAnswers: ["who", "that"], points: 1, explanation: "Defining relative clause for people." },
      { id: "pc-25", subsection: "relative_clauses", subsectionLabel: "Relative Clauses", kind: "gap_fill", prompt: "Samarkand, _____ is famous for Registan Square, attracts millions of visitors.", correctAnswers: ["which"], points: 1, explanation: "Non-defining relative clause uses 'which'." },
      { id: "pc-26", subsection: "relative_clauses", subsectionLabel: "Relative Clauses", kind: "mcq", prompt: "That is the student _____ essay received the highest band score in the class.", options: ["who", "which", "whose", "whom"], correctAnswers: ["whose"], points: 1, explanation: "Possessive relative pronoun 'whose'." },
      { id: "pc-27", subsection: "relative_clauses", subsectionLabel: "Relative Clauses", kind: "gap_fill", prompt: "This is the library _____ I prepared for my university entrance exams.", correctAnswers: ["where"], points: 1, explanation: "Relative adverb 'where' for places." },
      { id: "pc-28", subsection: "relative_clauses", subsectionLabel: "Relative Clauses", kind: "mcq", prompt: "2020 was the year _____ remote learning became widespread worldwide.", options: ["which", "when", "where", "whose"], correctAnswers: ["when"], points: 1, explanation: "Relative adverb 'when' for time." },

      { id: "pc-29", subsection: "subject_verb_agreement", subsectionLabel: "Subject–Verb Agreement", kind: "mcq", prompt: "The number of university applicants _____ risen sharply this year.", options: ["have", "has", "are", "were"], correctAnswers: ["has"], points: 1, explanation: "'The number of' takes a singular verb." },
      { id: "pc-30", subsection: "subject_verb_agreement", subsectionLabel: "Subject–Verb Agreement", kind: "mcq", prompt: "Neither the teacher nor the students _____ happy with the sudden schedule change.", options: ["was", "is", "were", "has been"], correctAnswers: ["were"], points: 1, explanation: "Verb agrees with nearer subject ('the students')." },
      { id: "pc-31", subsection: "subject_verb_agreement", subsectionLabel: "Subject–Verb Agreement", kind: "gap_fill", prompt: "Everyone in our study group _____ (want) to reach Band 7.5.", correctAnswers: ["wants"], points: 1, explanation: "'Everyone' takes a singular verb." },
      { id: "pc-32", subsection: "subject_verb_agreement", subsectionLabel: "Subject–Verb Agreement", kind: "gap_fill", prompt: "A large number of books _____ (be) donated to the school library yesterday.", correctAnswers: ["were"], points: 1, explanation: "'A number of' takes a plural verb." },
      { id: "pc-33", subsection: "subject_verb_agreement", subsectionLabel: "Subject–Verb Agreement", kind: "mcq", prompt: "The information provided in these charts _____ very useful for the report.", options: ["are", "is", "were", "have been"], correctAnswers: ["is"], points: 1, explanation: "'Information' is uncountable." },

      { id: "pc-34", subsection: "linking_words", subsectionLabel: "Linking Words", kind: "mcq", prompt: "_____ the heavy rain, the outdoor science fair went ahead as planned.", options: ["Although", "Despite", "However", "Whereas"], correctAnswers: ["Despite"], points: 1, explanation: "'Despite' + noun phrase." },
      { id: "pc-35", subsection: "linking_words", subsectionLabel: "Linking Words", kind: "mcq", prompt: "Public transport is affordable; _____, many commuters still prefer driving to work.", options: ["therefore", "however", "moreover", "because"], correctAnswers: ["however"], points: 1, explanation: "'However' signals contrast." },
      { id: "pc-36", subsection: "linking_words", subsectionLabel: "Linking Words", kind: "gap_fill", prompt: "He missed the deadline _____ he failed to plan his time properly.", correctAnswers: ["because", "since", "as"], points: 1, explanation: "Reason conjunction." },
      { id: "pc-37", subsection: "linking_words", subsectionLabel: "Linking Words", kind: "mcq", prompt: "Solar panels reduce electricity bills; _____, they help lower carbon emissions.", options: ["nevertheless", "furthermore", "otherwise", "unless"], correctAnswers: ["furthermore"], points: 1, explanation: "'Furthermore' adds a supporting point." },
      { id: "pc-38", subsection: "linking_words", subsectionLabel: "Linking Words", kind: "mcq", prompt: "Northern regions experienced cold winters, _____ southern provinces remained mild.", options: ["whereas", "due to", "in spite of", "so that"], correctAnswers: ["whereas"], points: 1, explanation: "'Whereas' contrasts two clauses." },
    ],
    partD: {
      title: "Urban Green Roofs and City Temperatures",
      level: "B1–B2 (IELTS Entry)",
      passage:
        "As cities expand and concrete surfaces replace natural soil, urban areas often become noticeably hotter than the surrounding countryside—a phenomenon known as the urban heat island effect. To counter rising summer temperatures, several municipalities have begun encouraging building owners to install green roofs covered with hardy, drought-resistant plants.\n\nMeasurements conducted across twelve European cities between 2018 and 2023 showed that buildings with vegetated roofs reduced indoor cooling energy use by an average of 18 percent during peak summer months. In addition to cooling interiors, green roofs absorb rainwater during heavy storms, easing pressure on municipal drainage systems.\n\nCritics point out that installing a green roof costs more upfront than fitting a conventional flat roof, and older structures sometimes require structural reinforcement to support wet soil. Nevertheless, urban planners note that the protective plant layer can double the lifespan of waterproof roofing membranes, helping owners recover much of their initial investment over twenty years.",
      questions: [
        {
          id: "pd-1",
          kind: "tfng",
          prompt: "Concrete surfaces contribute to cities being warmer than nearby rural areas.",
          options: ["TRUE", "FALSE", "NOT GIVEN"],
          correctAnswers: ["TRUE"],
          explanation: "Paragraph 1 states that as concrete replaces natural soil, urban areas become hotter than the surrounding countryside.",
        },
        {
          id: "pd-2",
          kind: "tfng",
          prompt: "The European study found that green roofs increased summer indoor cooling costs.",
          options: ["TRUE", "FALSE", "NOT GIVEN"],
          correctAnswers: ["FALSE"],
          explanation: "Paragraph 2 reports that green roofs reduced indoor cooling energy use by an average of 18 percent.",
        },
        {
          id: "pd-3",
          kind: "tfng",
          prompt: "Green roofs can help lower the strain on city drainage networks during heavy rain.",
          options: ["TRUE", "FALSE", "NOT GIVEN"],
          correctAnswers: ["TRUE"],
          explanation: "Paragraph 2 notes that green roofs absorb rainwater during heavy storms, easing pressure on drainage systems.",
        },
        {
          id: "pd-4",
          kind: "tfng",
          prompt: "Most European governments currently pay 100 percent of green roof installation costs.",
          options: ["TRUE", "FALSE", "NOT GIVEN"],
          correctAnswers: ["NOT GIVEN"],
          explanation: "The passage mentions municipal encouragement, not 100 percent government funding.",
        },
        {
          id: "pd-5",
          kind: "tfng",
          prompt: "Older buildings may need extra structural support before a green roof can be added.",
          options: ["TRUE", "FALSE", "NOT GIVEN"],
          correctAnswers: ["TRUE"],
          explanation: "Paragraph 3 states that older structures sometimes require structural reinforcement to support wet soil.",
        },
      ],
    },
  },
};
