/** Vocabulary Exam 3.0 question types (mirrors backend `vocabulary_questions.py`). */

export type QuizQuestionType =
  | "eng_uzb" | "uzb_eng" | "spelling"
  | "listen_choose" | "listen_type" | "fill_blank" | "context_meaning" | "synonym";

/** Questions answered by typing (the rest choose an option). */
export const TYPED_TYPES: ReadonlySet<QuizQuestionType> = new Set(["spelling", "listen_type", "fill_blank"]);
export const LISTENING_TYPES: ReadonlySet<QuizQuestionType> = new Set(["listen_choose", "listen_type"]);

/** Types whose answer IS the English word — auto-pronunciation MUST NEVER play before the learner answers. */
export const NO_SPOILER_TTS_TYPES: ReadonlySet<QuizQuestionType> = new Set(["uzb_eng", "spelling", "fill_blank"]);

/**
 * True only when auto-playing English pronunciation cannot spoil the answer.
 * Strictly false for `uzb_eng`, `spelling`, and `fill_blank`.
 */
export function isSpoilerFreeAutoPlay(type: QuizQuestionType): boolean {
  return !NO_SPOILER_TTS_TYPES.has(type);
}

/**
 * The English text that may be spoken for a question without giving the answer away:
 * the heard word for listening types, the prompt word where the prompt is English.
 * uzb_eng / spelling / fill_blank ask for the English word, so nothing is spoken.
 */
export function speakableText(q: { type: QuizQuestionType; prompt: string; speak?: string | null }): string | null {
  if (NO_SPOILER_TTS_TYPES.has(q.type)) return null;
  if (LISTENING_TYPES.has(q.type)) return q.speak ?? null;
  if (q.type === "eng_uzb" || q.type === "context_meaning" || q.type === "synonym") return q.prompt || null;
  return null;
}

/** Normalize typed spelling answers (trim, collapse whitespace, case-insensitive). */
export function normalizeTypedAnswer(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Build a non-spoiling masked spelling hint showing only the first letter and blank slots. */
export function buildMaskedHintFromWord(word: string): string {
  const cleaned = word.trim().replace(/\s+/g, " ");
  if (!cleaned) return "";
  let firstSeen = false;
  const parts: string[] = [];
  for (const ch of cleaned) {
    if (ch === " ") {
      parts.push("  ");
    } else if (!firstSeen && /[A-Za-z0-9]/.test(ch)) {
      parts.push(ch.toUpperCase());
      firstSeen = true;
    } else if (/[A-Za-z0-9]/.test(ch)) {
      parts.push("_");
    } else {
      parts.push(ch);
    }
  }
  return parts.join(" ");
}

/**
 * Visually separate primary Uzbek translation from a secondary English definition/gloss
 * when combined in a single vocabulary meaning string, e.g.:
 * - "barqaror — able to be maintained at a certain rate"
 * - "barqaror (able to be maintained at a certain rate)"
 * - "barqaror | able to be maintained"
 */
export function splitTranslationAndDefinition(raw: string): { primary: string; secondary: string | null } {
  const text = (raw ?? "").trim();
  if (!text) return { primary: "", secondary: null };

  // Explicit delimiter separation: " — ", " – ", " | ", or " - " (with surrounding spaces)
  const delimMatch = text.match(/^(.+?)\s+(?:—|–|\||-)\s+(.+)$/);
  if (delimMatch) {
    const left = delimMatch[1].trim();
    const right = delimMatch[2].trim();
    if (left && right) {
      return { primary: left, secondary: right };
    }
  }

  // Trailing parenthetical definition/gloss (at least 2 words or >= 12 chars so tiny tags like "(n)" stay inline)
  const parenMatch = text.match(/^(.+?)\s+\(([^()]+)\)$/);
  if (parenMatch) {
    const left = parenMatch[1].trim();
    const inner = parenMatch[2].trim();
    const wordCount = inner.split(/\s+/).filter(Boolean).length;
    if (left && (wordCount >= 2 || inner.length >= 12)) {
      return { primary: left, secondary: inner };
    }
  }

  return { primary: text, secondary: null };
}
