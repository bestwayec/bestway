/**
 * Client-side General English Grammar, Reading, Gap-Fill & Sentence Correctness engine.
 * Mirrors backend `apps/core/general_english_checker.py` for instant rule-based feedback,
 * while open-ended sentence checks can also call `/general-english/check-sentence` for
 * OpenRouter free AI fallback enrichment.
 */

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
