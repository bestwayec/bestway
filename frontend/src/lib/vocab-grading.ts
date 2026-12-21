/**
 * Pure grading, context-cloze, and sentence highlighting utilities for the Vocabulary Engine.
 */

export type SpellingGradeStatus = "exact" | "near_miss" | "wrong";

export interface SpellingGradeResult {
  status: SpellingGradeStatus;
  distance: number;
  normalizedInput: string;
  normalizedTarget: string;
  target: string;
}

export interface ClozePromptParts {
  hasBlank: boolean;
  before: string;
  after: string;
  fullSentence: string;
}

export interface HighlightSegment {
  text: string;
  highlighted: boolean;
}

const APOSTROPHES = /[‘’‛ʻʼʹ`´′]/g;
const DASHES = /[‐‑‒–—−]/g;
const OUTER_PUNCT = /[.,!?;:"()[\]{}«»“”„‟]/g;

export function normalizeVocabText(value: string): string {
  return (value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(APOSTROPHES, "'")
    .replace(DASHES, "-")
    .replace(OUTER_PUNCT, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[-'\s]+|[-'\s]+$/g, "");
}

/**
 * Optimal String Alignment (Damerau-Levenshtein) distance so single adjacent
 * letter transpositions (e.g. "recieve" vs "receive") count as distance 1.
 */
export function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
    }
  }
  return dp[m][n];
}

export function gradeSpelling(input: string, target: string): SpellingGradeResult {
  const normInput = normalizeVocabText(input);
  const normTarget = normalizeVocabText(target);

  if (!normInput || !normTarget) {
    return {
      status: "wrong",
      distance: normTarget.length,
      normalizedInput: normInput,
      normalizedTarget: normTarget,
      target,
    };
  }

  if (normInput === normTarget) {
    return {
      status: "exact",
      distance: 0,
      normalizedInput: normInput,
      normalizedTarget: normTarget,
      target,
    };
  }

  const dist = levenshteinDistance(normInput, normTarget);
  const maxNearMiss = normTarget.length >= 7 ? 2 : 1;
  return {
    status: dist <= maxNearMiss ? "near_miss" : "wrong",
    distance: dist,
    normalizedInput: normInput,
    normalizedTarget: normTarget,
    target,
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildWholeWordRegex(word: string): RegExp | null {
  const clean = word.trim();
  if (!clean) return null;
  return new RegExp(`(?<![\\w'])${escapeRegExp(clean)}(?![\\w'])`, "i");
}

export function buildClozePrompt(word: string, exampleSentence?: string | null): ClozePromptParts {
  const sentence = (exampleSentence || "").trim();
  const pattern = buildWholeWordRegex(word);
  if (!sentence || !pattern) {
    return { hasBlank: false, before: "", after: "", fullSentence: sentence };
  }
  const match = pattern.exec(sentence);
  if (!match || match.index === undefined) {
    return { hasBlank: false, before: "", after: "", fullSentence: sentence };
  }
  return {
    hasBlank: true,
    before: sentence.slice(0, match.index),
    after: sentence.slice(match.index + match[0].length),
    fullSentence: sentence,
  };
}

export function highlightWordInSentence(sentence: string, word: string): HighlightSegment[] {
  const cleanSentence = (sentence || "").trim();
  const pattern = buildWholeWordRegex(word);
  if (!cleanSentence || !pattern) {
    return cleanSentence ? [{ text: cleanSentence, highlighted: false }] : [];
  }
  const match = pattern.exec(cleanSentence);
  if (!match || match.index === undefined) {
    return [{ text: cleanSentence, highlighted: false }];
  }
  const segments: HighlightSegment[] = [];
  if (match.index > 0) {
    segments.push({ text: cleanSentence.slice(0, match.index), highlighted: false });
  }
  segments.push({ text: match[0], highlighted: true });
  const end = match.index + match[0].length;
  if (end < cleanSentence.length) {
    segments.push({ text: cleanSentence.slice(end), highlighted: false });
  }
  return segments;
}

const FALLBACK_ENGLISH_DISTRACTORS = [
  "resilient",
  "meticulous",
  "sustainable",
  "ubiquitous",
  "pragmatic",
  "coherent",
  "ambiguous",
  "mitigate",
  "advocate",
  "scrutinize",
];

/**
 * Deterministic-order-stable option builder so a card's options don't jump on re-render.
 */
export function buildClozeOptions(
  targetWord: string,
  distractorPool: string[],
  seedKey: string,
  count = 4,
): string[] {
  const normTarget = normalizeVocabText(targetWord);
  const seen = new Set<string>([normTarget]);
  const distractors: string[] = [];

  for (const candidate of [...distractorPool, ...FALLBACK_ENGLISH_DISTRACTORS]) {
    const clean = (candidate || "").trim();
    const norm = normalizeVocabText(clean);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    distractors.push(clean);
    if (distractors.length >= count - 1) break;
  }

  const options = [targetWord.trim(), ...distractors];
  // Simple deterministic hash shuffle keyed by seedKey
  let hash = 2166136261;
  for (let i = 0; i < seedKey.length; i += 1) {
    hash ^= seedKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  for (let i = options.length - 1; i > 0; i -= 1) {
    hash = Math.imul(hash ^ (i + 17), 16777619) >>> 0;
    const j = hash % (i + 1);
    const tmp = options[i];
    options[i] = options[j];
    options[j] = tmp;
  }
  return options;
}
