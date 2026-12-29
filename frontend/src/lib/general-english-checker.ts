/**
 * Client-side General English Grammar, Reading, Gap-Fill & Sentence Correctness engine.
 * Mirrors backend `apps/core/general_english_checker.py` for instant rule-based feedback,
 * while open-ended sentence checks can also call `/general-english/check-sentence` for
 * OpenRouter free AI fallback enrichment.
 */

import { isEntryExamSpec, validateEntryExamImportPayload } from "./entry-exam";

export interface GapFillItemInput {
  id: string;
  prompt: string;
  userAnswer: string;
  correctAnswers: string[];
  explanation?: string;
}

export interface GapFillCheckResult {
  id: string;
  prompt: string;
  userAnswer: string;
  correctAnswer: string;
  acceptedAnswers: string[];
  isCorrect: boolean;
  status: "correct" | "incorrect";
  filledSentence: string;
  correctedSentence: string;
  explanation: string;
}

export interface GapFillBatchResult {
  results: GapFillCheckResult[];
  correctCount: number;
  totalCount: number;
  accuracy: number;
}

export interface SentenceIssue {
  original: string;
  corrected: string;
  category: string;
  explanation: string;
}

export interface SentenceCheckResult {
  isCorrect: boolean;
  status: "correct" | "incorrect";
  original: string;
  corrected: string;
  explanation: string;
  issues: SentenceIssue[];
  source: "answer_key" | "rule_based" | "openrouter_ai";
}

export interface GeneralEnglishReadingQuestion {
  id: string;
  type: "multiple_choice" | "gap_fill";
  prompt: string;
  options?: string[];
  correctAnswers: string[];
  explanation: string;
}

export interface GeneralEnglishReadingSet {
  id: string;
  title: string;
  level: string;
  passage: string;
  questions: GeneralEnglishReadingQuestion[];
}

export interface SentenceCorrectionDrill {
  id: string;
  prompt: string;
  brokenSentence: string;
  expected: string[];
  hint: string;
}

const BLANK_RE = /\[__\d+__\]|_{2,}|…+|\.{4,}/;
const PUNCT_EDGE_RE = /^[\s.,!?;:"'()]+|[\s.,!?;:"'()]+$/g;

const CONTRACTION_MAP: Record<string, string> = {
  "don't": "do not",
  "doesn't": "does not",
  "didn't": "did not",
  "isn't": "is not",
  "aren't": "are not",
  "wasn't": "was not",
  "weren't": "were not",
  "haven't": "have not",
  "hasn't": "has not",
  "hadn't": "had not",
  "won't": "will not",
  "wouldn't": "would not",
  "can't": "cannot",
  "couldn't": "could not",
  "shouldn't": "should not",
  "i'm": "i am",
  "you're": "you are",
  "he's": "he is",
  "she's": "she is",
  "it's": "it is",
  "we're": "we are",
  "they're": "they are",
};

interface SentenceRule {
  pattern: RegExp;
  replace: (match: RegExpExecArray) => string;
  category: string;
  explanation: string;
}

const AUX_BASE_MAP: Record<string, string> = {
  goes: "go",
  has: "have",
  plays: "play",
  works: "work",
  studies: "study",
  likes: "like",
  wants: "want",
  went: "go",
  ate: "eat",
  saw: "see",
  took: "take",
  came: "come",
  bought: "buy",
  wrote: "write",
  made: "make",
  had: "have",
  was: "be",
  were: "be",
};

const SENTENCE_RULES: SentenceRule[] = [
  {
    pattern: /\bI\s+am\s+agree\b/i,
    replace: () => "I agree",
    category: "verb_form",
    explanation: "'Agree' is a main verb, not an adjective; use 'I agree' instead of 'I am agree'.",
  },
  {
    pattern: /\b(he|she|it)\s+go\b/i,
    replace: (m) => `${m[1]} goes`,
    category: "subject_verb_agreement",
    explanation: "Third-person singular subjects (he/she/it) require '-es' in the present simple: 'goes'.",
  },
  {
    pattern: /\b(he|she|it)\s+have\b/i,
    replace: (m) => `${m[1]} has`,
    category: "subject_verb_agreement",
    explanation: "Use 'has' (not 'have') with third-person singular subjects (he/she/it).",
  },
  {
    pattern: /\b(he|she|it)\s+don't\b/i,
    replace: (m) => `${m[1]} doesn't`,
    category: "subject_verb_agreement",
    explanation: "Third-person singular negative uses 'doesn't' instead of 'don't'.",
  },
  {
    pattern: /\b(doesn't|does\s+not)\s+(goes|has|plays|works|studies|likes|wants)\b/i,
    replace: (m) => `${m[1]} ${AUX_BASE_MAP[m[2].toLowerCase()] ?? m[2]}`,
    category: "auxiliary_base_verb",
    explanation: "After 'doesn't' / 'does not', always use the base verb without '-s'.",
  },
  {
    pattern: /\b(didn't|did\s+not)\s+(went|ate|saw|took|came|bought|wrote|made|had|was|were)\b/i,
    replace: (m) => `${m[1]} ${AUX_BASE_MAP[m[2].toLowerCase()] ?? m[2]}`,
    category: "past_auxiliary",
    explanation: "After 'didn't' / 'did not', use the base form of the verb (e.g., 'didn't go').",
  },
  {
    pattern: /\b(can|could|should|must|will|would|may|might)\s+to\s+([a-z]+)\b/i,
    replace: (m) => `${m[1]} ${m[2]}`,
    category: "modal_verb",
    explanation: "Modal verbs are followed directly by the bare infinitive without 'to'.",
  },
  {
    pattern: /\b(informations|advices|furnitures|equipments|homeworks)\b/i,
    replace: (m) => m[1].slice(0, -1),
    category: "uncountable_noun",
    explanation: "Uncountable nouns like 'information', 'advice', and 'homework' do not take a plural '-s'.",
  },
  {
    pattern: /\b(peoples?\s+thinks)\b/i,
    replace: () => "people think",
    category: "subject_verb_agreement",
    explanation: "'People' is a plural noun and takes the plural verb 'think'.",
  },
  {
    pattern: /\bdiscuss\s+about\b/i,
    replace: () => "discuss",
    category: "preposition",
    explanation: "'Discuss' is transitive and does not take 'about'.",
  },
  {
    pattern: /\bdepend\s+of\b/i,
    replace: () => "depend on",
    category: "preposition",
    explanation: "The verb 'depend' collocates with 'on', not 'of'.",
  },
  {
    pattern: /\binterested\s+for\b/i,
    replace: () => "interested in",
    category: "preposition",
    explanation: "Use 'interested in', not 'interested for'.",
  },
  {
    pattern: /\bdespite\s+of\b/i,
    replace: () => "despite",
    category: "preposition",
    explanation: "'Despite' is used without 'of' (use either 'despite' or 'in spite of').",
  },
  {
    pattern: /\blisten\s+music\b/i,
    replace: () => "listen to music",
    category: "preposition",
    explanation: "'Listen' requires the preposition 'to' before an object.",
  },
  {
    pattern: /\bmore\s+better\b/i,
    replace: () => "better",
    category: "comparative",
    explanation: "'Better' is already comparative; avoid double comparatives.",
  },
  {
    pattern: /\ba\s+(apple|orange|umbrella|hour|honest|idea|exam|email|interesting)\b/i,
    replace: (m) => `an ${m[1]}`,
    category: "article",
    explanation: "Use 'an' before words starting with a vowel sound.",
  },
  {
    pattern: /\ban\s+(university|useful|european|book|car|house|student)\b/i,
    replace: (m) => `a ${m[1]}`,
    category: "article",
    explanation: "Use 'a' before words starting with a consonant sound.",
  },
  {
    pattern: /\b(we|they|you)\s+was\b/i,
    replace: (m) => `${m[1]} were`,
    category: "subject_verb_agreement",
    explanation: "Use 'were' with 'you', 'we', and 'they'.",
  },
  {
    pattern: /\b(we|they|you)\s+is\b/i,
    replace: (m) => `${m[1]} are`,
    category: "subject_verb_agreement",
    explanation: "Use 'are' with 'you', 'we', and 'they'.",
  },
];

function normalizeToken(value: string): string {
  return (value ?? "")
    .replace(/[’‘`]/g, "'")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function expandContractions(value: string): string {
  return normalizeToken(value)
    .split(" ")
    .map((tok) => CONTRACTION_MAP[tok] ?? tok)
    .join(" ");
}

function normalizeSentenceForKey(value: string): string {
  return expandContractions(value).replace(PUNCT_EDGE_RE, "");
}

export function splitAcceptedAnswers(raw: string | string[] | null | undefined): string[] {
  if (Array.isArray(raw)) {
    const out: string[] = [];
    for (const entry of raw) {
      for (const part of String(entry ?? "").split("|")) {
        const cleaned = part.trim();
        if (cleaned && !out.includes(cleaned)) out.push(cleaned);
      }
    }
    return out;
  }
  if (typeof raw === "string") {
    return raw
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

export function fillBlankInPrompt(prompt: string, replacement: string): string {
  if (!prompt) return replacement;
  if (BLANK_RE.test(prompt)) {
    return prompt.replace(BLANK_RE, replacement);
  }
  return `${prompt.trimEnd()} ${replacement}`.trim();
}

export function inferGapExplanation(userAnswer: string, correctAnswer: string, isCorrect: boolean): string {
  if (isCorrect) {
    return `Correct! '${correctAnswer}' fits the grammar and meaning of this sentence.`;
  }
  const lowUser = userAnswer.trim().toLowerCase();
  const lowCorr = correctAnswer.trim().toLowerCase();
  if (!lowUser) {
    return `No answer entered. The exact right answer is '${correctAnswer}'.`;
  }
  if (["a", "an", "the"].includes(lowCorr) || ["a", "an", "the"].includes(lowUser)) {
    return `Article usage: use '${correctAnswer}' here instead of '${userAnswer}'.`;
  }
  if (["in", "on", "at", "to", "for", "of", "with", "from", "by", "about"].includes(lowCorr)) {
    return `Preposition usage: this phrase takes '${correctAnswer}', not '${userAnswer}'.`;
  }
  if (["is", "are", "was", "were", "has", "have", "do", "does", "did"].includes(lowCorr)) {
    return `Subject-verb / tense agreement: use '${correctAnswer}' to match the subject and tense.`;
  }
  return `Expected '${correctAnswer}' instead of '${userAnswer}' for grammatical accuracy.`;
}

/** Check a batch of gap-fill / grammar items deterministically. */
export function checkGapFillLocal(items: GapFillItemInput[]): GapFillBatchResult {
  const results: GapFillCheckResult[] = [];
  let correctCount = 0;

  for (const item of items) {
    const accepted = splitAcceptedAnswers(item.correctAnswers);
    const canonical = accepted[0] ?? "";
    const userTrimmed = item.userAnswer.trim();
    const normUser = normalizeToken(userTrimmed);
    const expandedUser = expandContractions(userTrimmed);

    const isCorrect =
      Boolean(normUser) &&
      accepted.some((key) => normUser === normalizeToken(key) || expandedUser === expandContractions(key));

    if (isCorrect) correctCount += 1;

    results.push({
      id: item.id,
      prompt: item.prompt,
      userAnswer: userTrimmed,
      correctAnswer: canonical,
      acceptedAnswers: accepted,
      isCorrect,
      status: isCorrect ? "correct" : "incorrect",
      filledSentence: fillBlankInPrompt(item.prompt, userTrimmed || "___"),
      correctedSentence: fillBlankInPrompt(item.prompt, canonical || userTrimmed),
      explanation: item.explanation?.trim() || inferGapExplanation(userTrimmed, canonical, isCorrect),
    });
  }

  const totalCount = results.length;
  return {
    results,
    correctCount,
    totalCount,
    accuracy: totalCount > 0 ? Math.round((correctCount / totalCount) * 100) : 0,
  };
}

/** Deterministic client-side sentence checker (answer-key first, then ESL grammar rules). */
export function checkSentenceLocal(sentence: string, expected?: string | string[] | null): SentenceCheckResult {
  const original = sentence.trim().replace(/\s+/g, " ");
  const accepted = splitAcceptedAnswers(expected);

  if (accepted.length > 0) {
    const normIn = normalizeSentenceForKey(original);
    const matched = accepted.some((key) => normIn === normalizeSentenceForKey(key));
    if (matched) {
      return {
        isCorrect: true,
        status: "correct",
        original,
        corrected: accepted[0],
        explanation: "Great job! Your sentence matches the target grammar and meaning.",
        issues: [],
        source: "answer_key",
      };
    }
    const ruleCheck = runRuleEngine(original);
    const explanation =
      ruleCheck.issues[0]?.explanation ??
      `Compare your sentence carefully with the model answer: '${accepted[0]}'.`;
    return {
      isCorrect: false,
      status: "incorrect",
      original,
      corrected: accepted[0],
      explanation,
      issues:
        ruleCheck.issues.length > 0
          ? ruleCheck.issues
          : [
              {
                original,
                corrected: accepted[0],
                category: "sentence_structure",
                explanation,
              },
            ],
      source: "answer_key",
    };
  }

  const { corrected, issues } = runRuleEngine(original);
  const isCorrect = issues.length === 0;
  return {
    isCorrect,
    status: isCorrect ? "correct" : "incorrect",
    original,
    corrected,
    explanation: isCorrect ? "Your sentence looks grammatically correct!" : issues[0].explanation,
    issues,
    source: "rule_based",
  };
}

function runRuleEngine(sentence: string): { corrected: string; issues: SentenceIssue[] } {
  let working = sentence.trim().replace(/\s+/g, " ");
  const issues: SentenceIssue[] = [];

  for (const rule of SENTENCE_RULES) {
    const match = rule.pattern.exec(working);
    if (!match) continue;
    const matched = match[0];
    let replacement = rule.replace(match);
    if (matched[0] && matched[0] === matched[0].toUpperCase() && replacement[0] && replacement[0] !== replacement[0].toUpperCase()) {
      replacement = replacement[0].toUpperCase() + replacement.slice(1);
    }
    working = working.slice(0, match.index) + replacement + working.slice(match.index + matched.length);
    issues.push({
      original: matched,
      corrected: replacement,
      category: rule.category,
      explanation: rule.explanation,
    });
  }

  if (/\bi\b/.test(working)) {
    working = working.replace(/\bi\b/g, "I");
    issues.push({
      original: "i",
      corrected: "I",
      category: "capitalization",
      explanation: "The pronoun 'I' is always capitalized in English.",
    });
  }

  if (working && /^[a-z]/.test(working)) {
    const firstWord = working.split(" ")[0];
    const capWord = firstWord[0].toUpperCase() + firstWord.slice(1);
    working = working[0].toUpperCase() + working.slice(1);
    issues.push({
      original: firstWord,
      corrected: capWord,
      category: "capitalization",
      explanation: "Begin every sentence with a capital letter.",
    });
  }

  if (working && !/[.!?]$/.test(working)) {
    working = `${working}.`;
    issues.push({
      original: sentence.trim(),
      corrected: working,
      category: "punctuation",
      explanation: "End a complete sentence with '.', '?', or '!'.",
    });
  }

  return { corrected: working, issues };
}

/** Curated General English Grammar Gap-Fill Practice Set. */
export const DEFAULT_GRAMMAR_GAP_ITEMS: Array<Omit<GapFillItemInput, "userAnswer">> = [
  {
    id: "ge-gap-1",
    prompt: "She ___ to the library every morning before class.",
    correctAnswers: ["goes"],
    explanation: "Present simple with a third-person singular subject ('She') requires '-es': 'goes'.",
  },
  {
    id: "ge-gap-2",
    prompt: "We have been waiting for the train ___ almost forty minutes.",
    correctAnswers: ["for"],
    explanation: "Use 'for' with a duration of time ('forty minutes'); use 'since' with a starting point.",
  },
  {
    id: "ge-gap-3",
    prompt: "If it rains tomorrow, we ___ stay at home and study.",
    correctAnswers: ["will", "'ll"],
    explanation: "First conditional structure: If + present simple, subject + 'will' + base verb.",
  },
  {
    id: "ge-gap-4",
    prompt: "He is very interested ___ learning digital photography.",
    correctAnswers: ["in"],
    explanation: "The adjective 'interested' always takes the preposition 'in' before a noun or '-ing' verb.",
  },
  {
    id: "ge-gap-5",
    prompt: "They didn't ___ the museum yesterday because it was closed.",
    correctAnswers: ["visit"],
    explanation: "After 'didn't', always use the base form of the verb ('visit', not 'visited').",
  },
];

/** Curated General English Reading Practice Set. */
export const DEFAULT_READING_SET: GeneralEnglishReadingSet = {
  id: "ge-reading-1",
  title: "Community Gardens in Modern Cities",
  level: "B1–B2",
  passage:
    "Over the past decade, community gardens have transformed unused urban lots into lively shared spaces. Local residents work together to grow vegetables, herbs, and flowers while learning practical gardening skills from neighbors.\n\nResearch shows that neighborhood gardens do more than supply fresh produce. They also reduce summer street temperatures, absorb heavy rainwater, and create welcoming meeting points where people of different generations can connect.",
  questions: [
    {
      id: "ge-read-q1",
      type: "multiple_choice",
      prompt: "What is one environmental benefit of community gardens mentioned in the passage?",
      options: [
        "They lower summer street temperatures",
        "They replace public transportation routes",
        "They eliminate the need for grocery stores",
        "They prevent winter snowfall",
      ],
      correctAnswers: ["They lower summer street temperatures"],
      explanation: "Paragraph 2 states that neighborhood gardens 'reduce summer street temperatures' and absorb heavy rainwater.",
    },
    {
      id: "ge-read-q2",
      type: "gap_fill",
      prompt: "Residents transform unused urban ___ into lively shared green spaces.",
      correctAnswers: ["lots"],
      explanation: "The opening sentence explicitly mentions transforming 'unused urban lots' into shared spaces.",
    },
    {
      id: "ge-read-q3",
      type: "multiple_choice",
      prompt: "According to the text, who connects at community gardens?",
      options: [
        "Only professional farmers",
        "People of different generations",
        "City engineers exclusively",
        "Tourists visiting for a day",
      ],
      correctAnswers: ["People of different generations"],
      explanation: "The final sentence notes that gardens create meeting points 'where people of different generations can connect'.",
    },
  ],
};

/** Curated Guided Sentence-Correction Drills. */
export const DEFAULT_SENTENCE_DRILLS: SentenceCorrectionDrill[] = [
  {
    id: "ge-sent-1",
    prompt: "Fix the subject-verb agreement and uncountable noun error:",
    brokenSentence: "She don't have many informations about the trip.",
    expected: ["She doesn't have much information about the trip.", "She does not have much information about the trip."],
    hint: "Check 'don't' with 'She' and whether 'information' can be plural.",
  },
  {
    id: "ge-sent-2",
    prompt: "Fix the past auxiliary and preposition error:",
    brokenSentence: "We didn't went to discuss about the project.",
    expected: ["We didn't go to discuss the project.", "We did not go to discuss the project."],
    hint: "Use base verb after 'didn't' and omit 'about' after 'discuss'.",
  },
];

// ---------------------------------------------------------------------------
// Phase 3: 3-Part General English Proctored Exam (A1–C1 + IELTS Readiness)
// ---------------------------------------------------------------------------

export type GeGrammarKind = "mcq" | "gap_fill" | "error_correction";
export type GeTranslationDirection = "uz_to_en" | "en_to_uz";
export type GeCefrLevel = "A1" | "A2" | "B1" | "B2" | "C1";

export interface GeGrammarItem {
  id: string;
  kind: GeGrammarKind;
  prompt: string;
  options?: string[] | null;
  correctAnswers?: string[];
  explanation?: string;
}

export interface GeReadingQuestionItem {
  id: string;
  kind: "mcq" | "short_answer";
  prompt: string;
  options?: string[] | null;
  correctAnswers?: string[];
  explanation?: string;
}

export interface GeTranslationItem {
  id: string;
  direction: GeTranslationDirection;
  sourceText: string;
  referenceAnswers?: string[];
  hint?: string;
  explanation?: string;
}

export interface GeneralEnglishExamSpec {
  schemaVersion?: string;
  title: string;
  description?: string;
  targetLevel?: string;
  durationMinutes: number;
  publish?: boolean;
  parts: {
    grammar: GeGrammarItem[];
    reading: {
      title: string;
      level?: string;
      passage: string;
      questions: GeReadingQuestionItem[];
    };
    writing: GeTranslationItem[];
  };
}

export interface GeStoredExam {
  id: string;
  title: string;
  description: string;
  targetLevel: string;
  durationMinutes: number;
  isPublished: boolean;
  examSubtype?: "general_english" | "ielts_entry_exam";
  passingScorePercent?: number | null;
  strictProctoring?: boolean;
  maxScores?: {
    partA: number;
    partB: number;
    partC: number;
    partD: number;
    total: number;
  } | null;
  counts: {
    grammar: number;
    reading: number;
    writing: number;
    total: number;
    partA?: number;
    partB?: number;
    partC?: number;
    partD?: number;
    maxScore?: number;
  };
  examSpec: GeneralEnglishExamSpec | import("./entry-exam").EntryExamSpec;
}

export interface GeTranslationResult {
  isCorrect: boolean;
  score: number;
  status: "correct" | "partial" | "incorrect" | "unanswered";
  direction: GeTranslationDirection;
  sourceText: string;
  userAnswer: string;
  corrected: string;
  referenceAnswers: string[];
  explanation: string;
  source: "reference_match" | "openrouter_ai" | "deterministic";
}

export interface GeReviewMetadataFields {
  gradedBy?: "ai" | "fallback" | "auto" | "teacher" | string;
  scorePercent?: number;
  appealStatus?: "none" | "pending" | "accepted" | "rejected";
  appealNote?: string;
  teacherComment?: string;
  originalScore?: number;
  originalStatus?: string;
  numericMismatch?: string | null;
}

export interface GeExamEvaluationResult {
  attemptId?: string;
  examId?: string;
  reviewStatus?: "auto_graded" | "appeal_pending" | "finalized" | string;
  finalizedAt?: string | null;
  finalizedBy?: string | null;
  pendingAppealsCount?: number;
  resolvedAppealsCount?: number;
  fallbackItemCount?: number;
  usedFallback?: boolean;
  originalTotalScore?: number;
  scoreDelta?: number;
  roomPin?: string;
  topicAccuracy?: Array<{ key: string; label: string; correct: number; total: number; percent: number }>;
  examTitle: string;
  totalScore: number;
  maxScore: number;
  percentage: number;
  cefrLevel: GeCefrLevel;
  ieltsReadiness: {
    ready: boolean;
    verdictCode: "ready_for_ielts" | "build_foundation";
    label: string;
    weakestPart: "grammar" | "reading" | "writing";
    summary: string;
  };
  violationsCount: number;
  parts: {
    grammar: {
      score: number;
      maxScore: number;
      accuracy: number;
      items: Array<
        {
          id: string;
          kind: string;
          prompt: string;
          userAnswer: string;
          correctAnswer: string;
          acceptedAnswers?: string[];
          isCorrect: boolean;
          status?: "correct" | "partial" | "incorrect" | "unanswered";
          score: number;
          maxScore: number;
          explanation: string;
        } & GeReviewMetadataFields
      >;
    };
    reading: {
      score: number;
      maxScore: number;
      accuracy: number;
      items: Array<
        {
          id: string;
          kind: string;
          prompt: string;
          userAnswer: string;
          correctAnswer: string;
          acceptedAnswers?: string[];
          isCorrect: boolean;
          status?: "correct" | "partial" | "incorrect" | "unanswered";
          score: number;
          maxScore: number;
          explanation: string;
        } & GeReviewMetadataFields
      >;
    };
    writing: {
      score: number;
      maxScore: number;
      accuracy: number;
      items: Array<
        {
          id: string;
          direction: GeTranslationDirection;
          sourceText: string;
          userAnswer: string;
          correctAnswer: string;
          acceptedAnswers?: string[];
          isCorrect: boolean;
          status: "correct" | "partial" | "incorrect" | "unanswered";
          score: number;
          maxScore: number;
          explanation: string;
          source: string;
        } & GeReviewMetadataFields
      >;
    };
  };
}

function normalizeTranslationText(text: string, direction: GeTranslationDirection): string {
  let cleaned = (text || "")
    .replace(/[‘’`´ʻʼ']/g, "'")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
  if (direction === "uz_to_en") {
    cleaned = cleaned
      .split(" ")
      .map((tok) => CONTRACTION_MAP[tok] ?? tok)
      .join(" ");
  } else {
    cleaned = cleaned.replace(/o '/g, "o'").replace(/g '/g, "g'");
  }
  return cleaned.replace(PUNCT_EDGE_RE, "").trim();
}

function tokenSimilarity(a: string, b: string): number {
  const toksA = a.match(/[a-z0-9']+/g) ?? [];
  const toksB = b.match(/[a-z0-9']+/g) ?? [];
  if (toksA.length === 0 || toksB.length === 0) return 0;
  const setA = new Set(toksA);
  const setB = new Set(toksB);
  let overlap = 0;
  for (const t of setA) {
    if (setB.has(t)) overlap++;
  }
  if (overlap === 0) return 0;
  const p = overlap / setA.size;
  const r = overlap / setB.size;
  return (2 * p * r) / (p + r);
}

export function checkTranslationLocal(
  studentAnswer: string,
  referenceAnswers: string[],
  direction: GeTranslationDirection = "uz_to_en",
  sourceText = "",
): GeTranslationResult {
  const trimmed = (studentAnswer || "").trim().replace(/\s+/g, " ");
  const refs = referenceAnswers.map((r) => r.trim()).filter(Boolean);
  const canonical = refs[0] ?? "";

  if (!trimmed) {
    return {
      isCorrect: false,
      score: 0,
      status: "unanswered",
      direction,
      sourceText,
      userAnswer: "",
      corrected: canonical,
      referenceAnswers: refs,
      explanation: "No translation entered.",
      source: "deterministic",
    };
  }

  const normStudent = normalizeTranslationText(trimmed, direction);
  let bestSim = 0;
  for (const ref of refs) {
    const normRef = normalizeTranslationText(ref, direction);
    if (normRef && normStudent === normRef) {
      return {
        isCorrect: true,
        score: 1,
        status: "correct",
        direction,
        sourceText,
        userAnswer: trimmed,
        corrected: ref,
        referenceAnswers: refs,
        explanation: "Accurate translation matching the reference sentence.",
        source: "reference_match",
      };
    }
    bestSim = Math.max(bestSim, tokenSimilarity(normStudent, normRef));
  }

  if (bestSim >= 0.85) {
    return {
      isCorrect: true,
      score: 1,
      status: "correct",
      direction,
      sourceText,
      userAnswer: trimmed,
      corrected: canonical,
      referenceAnswers: refs,
      explanation: "Accurate translation with equivalent meaning.",
      source: "reference_match",
    };
  }

  const partialScore = bestSim >= 0.5 ? Math.round(bestSim * 100) / 100 : 0;
  return {
    isCorrect: false,
    score: partialScore,
    status: partialScore >= 0.5 ? "partial" : "incorrect",
    direction,
    sourceText,
    userAnswer: trimmed,
    corrected: canonical,
    referenceAnswers: refs,
    explanation:
      partialScore >= 0.5
        ? "Close meaning — review grammar and wording carefully."
        : "",
    source: "deterministic",
  };
}

export function computeCefrAndReadinessLocal(
  grammarPct: number,
  readingPct: number,
  writingPct: number,
  overallPct: number,
): { cefrLevel: GeCefrLevel; ieltsReadiness: GeExamEvaluationResult["ieltsReadiness"] } {
  const cefrLevel: GeCefrLevel =
    overallPct >= 85 ? "C1" : overallPct >= 70 ? "B2" : overallPct >= 55 ? "B1" : overallPct >= 38 ? "A2" : "A1";
  const entries: Array<["grammar" | "reading" | "writing", number]> = [
    ["grammar", grammarPct],
    ["reading", readingPct],
    ["writing", writingPct],
  ];
  entries.sort((a, b) => a[1] - b[1]);
  const weakestPart = entries[0][0];
  const ready = overallPct >= 68 && entries[0][1] >= 50;

  return {
    cefrLevel,
    ieltsReadiness: {
      ready,
      verdictCode: ready ? "ready_for_ielts" : "build_foundation",
      label: ready ? "Ready for IELTS" : "Build General English Foundation",
      weakestPart,
      summary: ready
        ? `Strong ${cefrLevel} General English foundation (${overallPct}%). You are ready to start IELTS exam preparation.`
        : `Current level is ${cefrLevel} (${overallPct}%). Strengthen your ${weakestPart} foundation before moving to full IELTS prep.`,
    },
  };
}

export function evaluateGeneralEnglishExamLocal(
  spec: GeneralEnglishExamSpec,
  answers: Record<string, string>,
  violationsCount = 0,
): GeExamEvaluationResult {
  const grammarItems = spec.parts.grammar.map((q) => {
    const userAnswer = (answers[q.id] ?? "").trim();
    const refs = q.correctAnswers ?? [];
    const canonical = refs[0] ?? "";
    let isCorrect = false;
    let explanation = q.explanation ?? "";
    if (q.kind === "error_correction") {
      const res = checkSentenceLocal(userAnswer, refs);
      isCorrect = res.isCorrect;
      explanation = explanation || res.explanation;
    } else {
      const batch = checkGapFillLocal([
        { id: q.id, prompt: q.prompt, userAnswer, correctAnswers: refs, explanation: q.explanation },
      ]);
      const first = batch.results[0];
      isCorrect = Boolean(first?.isCorrect);
      explanation = first?.explanation ?? explanation;
    }
    return {
      id: q.id,
      kind: q.kind,
      prompt: q.prompt,
      userAnswer,
      correctAnswer: canonical,
      acceptedAnswers: splitAcceptedAnswers(refs),
      isCorrect,
      score: isCorrect ? 1 : 0,
      maxScore: 1,
      explanation,
    };
  });
  const grammarScore = grammarItems.filter((i) => i.isCorrect).length;
  const grammarMax = grammarItems.length;
  const grammarPct = grammarMax ? Math.round((grammarScore / grammarMax) * 100) : 0;

  const readingItems = spec.parts.reading.questions.map((q) => {
    const userAnswer = (answers[q.id] ?? "").trim();
    const refs = q.correctAnswers ?? [];
    const batch = checkGapFillLocal([
      { id: q.id, prompt: q.prompt, userAnswer, correctAnswers: refs, explanation: q.explanation },
    ]);
    const first = batch.results[0];
    const isCorrect = Boolean(first?.isCorrect);
    return {
      id: q.id,
      kind: q.kind,
      prompt: q.prompt,
      userAnswer,
      correctAnswer: refs[0] ?? "",
      acceptedAnswers: splitAcceptedAnswers(refs),
      isCorrect,
      score: isCorrect ? 1 : 0,
      maxScore: 1,
      explanation: first?.explanation ?? q.explanation ?? "",
    };
  });
  const readingScore = readingItems.filter((i) => i.isCorrect).length;
  const readingMax = readingItems.length;
  const readingPct = readingMax ? Math.round((readingScore / readingMax) * 100) : 0;

  const writingItems = spec.parts.writing.map((q) => {
    const tr = checkTranslationLocal(answers[q.id] ?? "", q.referenceAnswers ?? [], q.direction, q.sourceText);
    return {
      id: q.id,
      direction: tr.direction,
      sourceText: q.sourceText,
      userAnswer: tr.userAnswer,
      correctAnswer: tr.corrected,
      isCorrect: tr.isCorrect,
      status: tr.status,
      score: tr.score,
      maxScore: 1,
      explanation: tr.explanation,
      source: tr.source,
    };
  });
  const writingScore = Math.round(writingItems.reduce((s, i) => s + i.score, 0) * 100) / 100;
  const writingMax = writingItems.length;
  const writingPct = writingMax ? Math.round((writingScore / writingMax) * 100) : 0;

  const totalScore = Math.round((grammarScore + readingScore + writingScore) * 100) / 100;
  const maxScore = grammarMax + readingMax + writingMax;
  const percentage = maxScore ? Math.round((totalScore / maxScore) * 100) : 0;
  const { cefrLevel, ieltsReadiness } = computeCefrAndReadinessLocal(grammarPct, readingPct, writingPct, percentage);

  return {
    examTitle: spec.title,
    totalScore,
    maxScore,
    percentage,
    cefrLevel,
    ieltsReadiness,
    violationsCount,
    parts: {
      grammar: { score: grammarScore, maxScore: grammarMax, accuracy: grammarPct, items: grammarItems },
      reading: { score: readingScore, maxScore: readingMax, accuracy: readingPct, items: readingItems },
      writing: { score: writingScore, maxScore: writingMax, accuracy: writingPct, items: writingItems },
    },
  };
}

export function validateGeneralEnglishImportPayload(
  raw: unknown,
): { valid: true; counts: { grammar: number; reading: number; writing: number; total: number } } | { valid: false; errors: string[] } {
  if (isEntryExamSpec(raw)) {
    return validateEntryExamImportPayload(raw);
  }
  const errors: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, errors: ["Payload must be a JSON object."] };
  }
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === "string" ? obj.title.trim() : "";
  if (title.length < 3 || title.length > 200) {
    errors.push("title must be between 3 and 200 characters.");
  }
  const dur = Number(obj.durationMinutes ?? 45);
  if (!Number.isInteger(dur) || dur < 5 || dur > 180) {
    errors.push("durationMinutes must be an integer between 5 and 180.");
  }
  const parts = obj.parts as Record<string, unknown> | undefined;
  if (!parts || typeof parts !== "object" || Array.isArray(parts)) {
    errors.push("parts object with grammar, reading, and writing is required.");
    return { valid: false, errors };
  }
  const grammar = Array.isArray(parts.grammar) ? parts.grammar : [];
  if (grammar.length === 0) errors.push("parts.grammar must contain at least 1 question.");
  grammar.forEach((item, idx) => {
    const q = item as Record<string, unknown>;
    const kind = String(q?.kind ?? "gap_fill").toLowerCase();
    if (!["mcq", "gap_fill", "error_correction"].includes(kind)) {
      errors.push(`parts.grammar[${idx}].kind must be mcq, gap_fill, or error_correction.`);
    }
    if (!String(q?.prompt ?? "").trim()) {
      errors.push(`parts.grammar[${idx}].prompt is required.`);
    }
    const ans = q?.correctAnswers ?? q?.correctAnswer;
    const hasAns = Array.isArray(ans) ? ans.length > 0 : Boolean(String(ans ?? "").trim());
    if (!hasAns) errors.push(`parts.grammar[${idx}].correctAnswers is required.`);
    if (kind === "mcq" && (!Array.isArray(q?.options) || q.options.length < 2)) {
      errors.push(`parts.grammar[${idx}].options must have at least 2 choices.`);
    }
  });

  const reading = parts.reading as Record<string, unknown> | undefined;
  const readingQuestions = reading && Array.isArray(reading.questions) ? reading.questions : [];
  if (!reading || typeof reading !== "object") {
    errors.push("parts.reading object is required.");
  } else {
    if (String(reading.passage ?? "").trim().length < 20) {
      errors.push("parts.reading.passage must be at least 20 characters.");
    }
    if (readingQuestions.length === 0) {
      errors.push("parts.reading.questions must contain at least 1 question.");
    }
  }

  const writing = Array.isArray(parts.writing) ? parts.writing : [];
  if (writing.length === 0) errors.push("parts.writing must contain at least 1 translation item.");
  writing.forEach((item, idx) => {
    const w = item as Record<string, unknown>;
    const dir = String(w?.direction ?? "").toLowerCase();
    if (!["uz_to_en", "en_to_uz"].includes(dir)) {
      errors.push(`parts.writing[${idx}].direction must be uz_to_en or en_to_uz.`);
    }
    if (!String(w?.sourceText ?? w?.prompt ?? "").trim()) {
      errors.push(`parts.writing[${idx}].sourceText is required.`);
    }
    const refs = w?.referenceAnswers ?? w?.correctAnswers ?? w?.correctAnswer;
    const hasRefs = Array.isArray(refs) ? refs.length > 0 : Boolean(String(refs ?? "").trim());
    if (!hasRefs) errors.push(`parts.writing[${idx}].referenceAnswers is required.`);
  });

  if (errors.length > 0) return { valid: false, errors };
  return {
    valid: true,
    counts: {
      grammar: grammar.length,
      reading: readingQuestions.length,
      writing: writing.length,
      total: grammar.length + readingQuestions.length + writing.length,
    },
  };
}

export const DEFAULT_GENERAL_ENGLISH_EXAM: GeneralEnglishExamSpec = {
  schemaVersion: "general-english-1.0",
  title: "General English Diagnostic Exam (A1–C1)",
  description:
    "3-part proctored General English assessment covering Grammar, Reading, and EN↔UZ Translation to determine CEFR level and IELTS readiness.",
  targetLevel: "A1-C1",
  durationMinutes: 45,
  publish: false,
  parts: {
    grammar: [
      {
        id: "gr-1",
        kind: "mcq",
        prompt: "She _____ in Tashkent since 2021.",
        options: ["lives", "has lived", "is living", "lived"],
        correctAnswers: ["has lived"],
        explanation: "Use the present perfect ('has lived') with 'since' for actions continuing up to the present.",
      },
      {
        id: "gr-2",
        kind: "gap_fill",
        prompt: "If I _____ enough time tomorrow, I will review the reading passage again.",
        correctAnswers: ["have"],
        explanation: "First conditional uses present simple ('have') in the if-clause.",
      },
      {
        id: "gr-3",
        kind: "error_correction",
        prompt: "Correct the sentence: He don't goes to school on Sunday.",
        correctAnswers: ["He doesn't go to school on Sunday.", "He does not go to school on Sunday."],
        explanation: "Third-person singular negative uses 'doesn't' followed by the base verb 'go'.",
      },
    ],
    reading: {
      title: "How Daily Reading Builds Fluency",
      level: "B1–B2",
      passage:
        "Language learners who read for twenty minutes every day build vocabulary faster than those who only memorize isolated word lists. Seeing words in authentic stories and articles shows how grammar, collocations, and tone work together in real communication.\n\nTeachers recommend choosing texts where about 90 percent of the words are already familiar. This balance keeps motivation high while allowing readers to infer new meanings from context.",
      questions: [
        {
          id: "rd-1",
          kind: "mcq",
          prompt: "Why is daily reading more effective than memorizing isolated word lists?",
          options: [
            "It eliminates the need for any grammar study.",
            "It shows how vocabulary, grammar, and tone work in real context.",
            "It takes less than five minutes a week.",
            "It only works for native speakers.",
          ],
          correctAnswers: ["It shows how vocabulary, grammar, and tone work in real context."],
          explanation: "Paragraph 1 explains that authentic texts show how grammar, collocations, and tone work together.",
        },
        {
          id: "rd-2",
          kind: "short_answer",
          prompt: "Approximately what percentage of words in a text should already be familiar? (Write a number)",
          correctAnswers: ["90", "90%", "ninety"],
          explanation: "Paragraph 2 recommends texts where about 90 percent of the words are already familiar.",
        },
      ],
    },
    writing: [
      {
        id: "wr-1",
        direction: "uz_to_en",
        sourceText: "Men har kuni ingliz tilini o‘rganaman.",
        referenceAnswers: ["I study English every day.", "I learn English every day."],
        hint: "Use Present Simple for daily habits.",
      },
      {
        id: "wr-2",
        direction: "en_to_uz",
        sourceText: "She has already finished her homework.",
        referenceAnswers: [
          "U uy vazifasini allaqachon tugatgan.",
          "U uyga vazifasini allaqachon tugatdi.",
          "U allaqachon uy vazifasini tugatdi.",
        ],
        hint: "Translate 'already finished' naturally into Uzbek.",
      },
    ],
  },
};

