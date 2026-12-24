/**
 * Pure client-side helpers for Interactive CD-IELTS Post-Practice / Post-Exam Review Mode:
 * - Deriving per-question status & canonical answers
 * - Non-destructive local Retry Mistakes checking
 * - Speaker-labeled transcript parsing
 * - Matching & highlighting answer text inside Transcripts and Reading Passages
 */
import type { MockAttemptGroup, MockAttemptQuestion, MockGroup, MockQuestion } from "./types";

export type ReviewQuestionStatus = "correct" | "wrong" | "unanswered";

export interface QuestionReviewState {
  status: ReviewQuestionStatus;
  userAnswer: string;
  canonicalAnswer: string;
  acceptedAnswers: string[];
  /** True when Retry Mistakes mode is active and this question was originally wrong/unanswered */
  retryEditable: boolean;
  /** Local retry feedback while Retry Mistakes mode is active */
  retryCheck: "idle" | "correct" | "wrong";
  /** True when the inline red X + green correct answer pill should be shown */
  showCorrectionPill: boolean;
  /** True when green checkmark badge should be shown (originally correct OR fixed in retry) */
  showCorrectCheck: boolean;
  /** True when this question was wrong/unanswered on Attempt #1 and fixed on Attempt #2+ (or fixed in local retry) */
  fixedFromFirstAttempt?: boolean;
  /** Localized label for the per-question fixed badge */
  fixedLabel?: string;
}

export interface GroupReviewContext {
  getQuestionState: (questionId: string) => QuestionReviewState | null;
  onLocate?: (questionId: string) => void;
  activeQuestionId?: string | null;
  retryMode: boolean;
}

export interface TranscriptLine {
  speaker: string | null;
  text: string;
  startOffset: number;
  endOffset: number;
}

export interface TextMatchRange {
  start: number;
  end: number;
  matched: string;
}

function normalizeAnswerToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .replace(/^[.,;:!?]+|[.,;:!?]+$/g, "");
}

function extractLeadingCode(raw: string): string | null {
  const m = raw.trim().match(/^([A-Za-z]|[ivxlcdm]+)\s*[\.\):\-]\s+/i);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Derive authoritative review metadata for one completed attempt question.
 */
export function deriveReviewQuestionInfo(q: MockAttemptQuestion): {
  status: ReviewQuestionStatus;
  userAnswer: string;
  canonicalAnswer: string;
  acceptedAnswers: string[];
} {
  const userAnswer = (q.userAnswer ?? q.response ?? "").trim();
  const acceptedAnswers = Array.isArray(q.correctAnswers)
    ? q.correctAnswers.map((a) => String(a ?? "").trim()).filter(Boolean)
    : [];
  const canonicalAnswer = (q.canonicalAnswer ?? acceptedAnswers[0] ?? "").trim();

  let status: ReviewQuestionStatus;
  if (q.status === "correct" || q.status === "wrong" || q.status === "unanswered") {
    status = q.status;
  } else if (q.isCorrect === true) {
    status = "correct";
  } else if (!userAnswer) {
    status = "unanswered";
  } else {
    status = "wrong";
  }

  return { status, userAnswer, canonicalAnswer, acceptedAnswers };
}

/**
 * Strictly client-side answer check for non-destructive "Retry wrong answers" mode.
 */
export function checkLocalRetryAnswer(
  input: string,
  acceptedAnswers: string[],
  questionType?: string,
): boolean {
  const normInput = normalizeAnswerToken(input);
  if (!normInput || acceptedAnswers.length === 0) return false;

  // Multi-select: compare sorted token sets (e.g. "A, C" vs "C, A")
  if (questionType === "multi_select") {
    const splitTokens = (val: string) =>
      val
        .split(/[,;\n]+/)
        .map((s) => {
          const code = extractLeadingCode(s);
          return code ?? normalizeAnswerToken(s);
        })
        .filter(Boolean)
        .sort()
        .join("|");
    const userSet = splitTokens(input);
    return acceptedAnswers.some((ans) => splitTokens(ans) === userSet);
  }

  const inputCode = extractLeadingCode(input);

  for (const ans of acceptedAnswers) {
    const normAns = normalizeAnswerToken(ans);
    if (!normAns) continue;
    if (normInput === normAns) return true;

    const ansCode = extractLeadingCode(ans);
    // Match "A" against "A. Composer" or vice versa
    if (inputCode && (inputCode === normAns || inputCode === ansCode)) return true;
    if (ansCode && normInput === ansCode) return true;

    // Match T/F/NG and Y/N/NG shorthand cleanly
    const tfMap: Record<string, string> = {
      t: "true",
      f: "false",
      ng: "not given",
      y: "yes",
      n: "no",
    };
    const expandedInput = tfMap[normInput] ?? normInput;
    const expandedAns = tfMap[normAns] ?? normAns;
    if (expandedInput === expandedAns) return true;
  }

  return false;
}

/**
 * Parse a Listening transcript into paragraphs with distinct speaker labels
 * (e.g. `NARRATOR:`, `LECTURER:`, `MAN:`, `WOMAN:`, `Dr. Smith:`).
 */
export function parseTranscriptLines(script: string): TranscriptLine[] {
  if (!script) return [];
  const rawLines = script.split(/\r?\n/);
  const result: TranscriptLine[] = [];
  let cursor = 0;

  for (const line of rawLines) {
    const lineLen = line.length;
    const trimmed = line.trim();
    if (trimmed) {
      const speakerMatch = line.match(
        /^(\s*)([A-Z][A-Z0-9 .'\-]{1,28}|[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})\s*:\s*(.+)$/,
      );
      if (speakerMatch) {
        const speaker = speakerMatch[2].trim();
        const body = speakerMatch[3];
        const bodyOffset = line.indexOf(body, speakerMatch[1].length + speaker.length);
        result.push({
          speaker,
          text: body,
          startOffset: cursor + (bodyOffset >= 0 ? bodyOffset : 0),
          endOffset: cursor + lineLen,
        });
      } else {
        result.push({
          speaker: null,
          text: line,
          startOffset: cursor,
          endOffset: cursor + lineLen,
        });
      }
    }
    cursor += lineLen + 1; // +1 for newline
  }

  return result;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Locate the answer (or server-provided evidence quote) inside a Transcript or Reading Passage.
 */
export function findAnswerMatchInText(
  text: string,
  candidates: string[],
  evidenceText?: string | null,
): TextMatchRange | null {
  if (!text) return null;
  const lower = text.toLowerCase();

  // 1. Prefer exact evidence quote when available and present in the source text
  if (evidenceText && evidenceText.trim().length >= 3) {
    const needle = evidenceText.trim();
    const idx = lower.indexOf(needle.toLowerCase());
    if (idx >= 0) {
      return { start: idx, end: idx + needle.length, matched: text.slice(idx, idx + needle.length) };
    }
  }

  // 2. Search candidate answer strings (skip single-letter codes like "A" which match random words)
  const meaningful = candidates
    .map((c) => {
      const stripped = c.replace(/^([A-Za-z]|[ivxlcdm]+)\s*[\.\):\-]\s+/i, "").trim();
      return stripped.length >= 2 ? stripped : c.trim();
    })
    .filter((c) => c.length >= 2 && !/^(true|false|not given|yes|no|[a-z])$/i.test(c));

  // Word-boundary exact match first
  for (const term of meaningful) {
    try {
      const re = new RegExp(`\\b${escapeRegExp(term)}\\b`, "i");
      const m = re.exec(text);
      if (m && m.index >= 0) {
        return { start: m.index, end: m.index + m[0].length, matched: m[0] };
      }
    } catch {
      // fallback to indexOf
    }
  }

  // Substring fallback
  for (const term of meaningful) {
    const idx = lower.indexOf(term.toLowerCase());
    if (idx >= 0) {
      return { start: idx, end: idx + term.length, matched: text.slice(idx, idx + term.length) };
    }
  }

  return null;
}

/**
 * Convert a `MockAttemptGroup` (from `/mock/attempts/:id`) to the `MockGroup` shape expected by `QuestionGroupDispatcher`.
 */
export function toDispatcherGroup(group: MockAttemptGroup, groupIdx = 0): MockGroup {
  return {
    id: group.id,
    sortOrder: groupIdx,
    title: group.title,
    instructions: group.instructions,
    passageText: group.passageText,
    contentHtml: group.contentHtml ?? null,
    contentLayout: group.contentLayout ?? null,
    optionsReusable: group.optionsReusable ?? null,
    inputMode: group.inputMode ?? null,
    hasAudio: group.hasAudio,
    audioUrl: group.reviewAudioUrl ?? null,
    audioDurationSec: null,
    audioPlayLimit: 99,
    imageUrl: group.imageUrl ?? null,
    partNumber: group.partNumber ?? null,
    stimulusRef: group.stimulusRef ?? null,
    questions: group.questions.map(
      (q, qIdx): MockQuestion => ({
        id: q.id,
        number: q.number,
        displayNumber: q.displayNumber,
        sortOrder: qIdx,
        type: q.type,
        prompt: q.prompt,
        options: q.options,
        points: q.points,
        wordLimit: q.wordLimit,
        answerRule: q.answerRule ?? null,
        guidance: q.guidance,
      }),
    ),
  };
}
