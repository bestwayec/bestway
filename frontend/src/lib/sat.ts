import type { MockAttemptSummary, MockExamType, MockSkill, SatScoreBreakdown, SatSkill } from "./types";

export const SAT_RW_SKILLS: readonly SatSkill[] = ["rw_module_1", "rw_module_2"];
export const SAT_MATH_SKILLS: readonly SatSkill[] = ["math_module_1", "math_module_2"];
export const SAT_SKILLS: readonly SatSkill[] = [
  "rw_module_1",
  "rw_module_2",
  "math_module_1",
  "math_module_2",
];

export const SAT_MODULE_DEFAULT_MINUTES: Record<SatSkill, number> = {
  rw_module_1: 32,
  rw_module_2: 32,
  math_module_1: 35,
  math_module_2: 35,
};

export const SAT_MODULE_TITLE: Record<SatSkill, string> = {
  rw_module_1: "Reading & Writing — Module 1",
  rw_module_2: "Reading & Writing — Module 2",
  math_module_1: "Math — Module 1",
  math_module_2: "Math — Module 2",
};

export const SAT_MODULE_SHORT: Record<SatSkill, string> = {
  rw_module_1: "R&W M1",
  rw_module_2: "R&W M2",
  math_module_1: "Math M1",
  math_module_2: "Math M2",
};

export function isSatSkill(skill?: MockSkill | string | null): skill is SatSkill {
  return skill === "rw_module_1" || skill === "rw_module_2" || skill === "math_module_1" || skill === "math_module_2";
}

export function isSatExamType(examType?: MockExamType | string | null): boolean {
  return examType === "sat";
}

export function isSatMathSkill(skill?: MockSkill | string | null): boolean {
  return skill === "math_module_1" || skill === "math_module_2";
}

export interface SatSprPreview {
  empty: boolean;
  valid: boolean;
  decimalValue: number | null;
  formattedDecimal: string | null;
  error: "division_by_zero" | "invalid_number" | null;
}

const MIXED_RE = /^([+-]?\d+)\s+(\d+)\s*\/\s*(\d+)$/;
const FRACTION_RE = /^([+-]?\d+(?:\.\d+)?)\s*\/\s*([+-]?\d+(?:\.\d+)?)$/;
const DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const THOUSANDS_RE = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;

/**
 * Pure client-side preview & format check for Digital SAT Math SPR (grid-in) input.
 * Mirrors backend `apps/core/sat_scoring.py` numeric rules (fractions, decimals, negatives, mixed numbers).
 */
export function parseSatSprPreview(raw: string): SatSprPreview {
  const cleaned = raw
    .normalize("NFKC")
    .replace(/[\u2212\u2013\u2014\u2015\uff0d]/g, "-")
    .replace(/[\u2044\u2215\uff0f]/g, "/")
    .replace(/\uff0b/g, "+")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) {
    return { empty: true, valid: true, decimalValue: null, formattedDecimal: null, error: null };
  }

  const withoutThousands = THOUSANDS_RE.test(cleaned) ? cleaned.replace(/,/g, "") : cleaned;

  const mixed = MIXED_RE.exec(withoutThousands);
  if (mixed) {
    const whole = Number(mixed[1]);
    const num = Number(mixed[2]);
    const den = Number(mixed[3]);
    if (den === 0) {
      return { empty: false, valid: false, decimalValue: null, formattedDecimal: null, error: "division_by_zero" };
    }
    const sign = mixed[1].startsWith("-") ? -1 : 1;
    const value = whole + sign * (num / den);
    return {
      empty: false,
      valid: Number.isFinite(value),
      decimalValue: value,
      formattedDecimal: formatPreviewNumber(value),
      error: null,
    };
  }

  const compact = withoutThousands.replace(/\s*\/\s*/g, "/").replace(/^([+-])\s+/, "$1");

  const frac = FRACTION_RE.exec(compact);
  if (frac) {
    const num = Number(frac[1]);
    const den = Number(frac[2]);
    if (den === 0) {
      return { empty: false, valid: false, decimalValue: null, formattedDecimal: null, error: "division_by_zero" };
    }
    const value = num / den;
    if (!Number.isFinite(value)) {
      return { empty: false, valid: false, decimalValue: null, formattedDecimal: null, error: "invalid_number" };
    }
    return {
      empty: false,
      valid: true,
      decimalValue: value,
      formattedDecimal: formatPreviewNumber(value),
      error: null,
    };
  }

  if (DECIMAL_RE.test(compact)) {
    const value = Number(compact);
    if (!Number.isFinite(value)) {
      return { empty: false, valid: false, decimalValue: null, formattedDecimal: null, error: "invalid_number" };
    }
    return {
      empty: false,
      valid: true,
      decimalValue: value,
      formattedDecimal: formatPreviewNumber(value),
      error: null,
    };
  }

  return { empty: false, valid: false, decimalValue: null, formattedDecimal: null, error: "invalid_number" };
}

function formatPreviewNumber(value: number): string {
  if (Object.is(value, -0)) return "0";
  if (Number.isInteger(value)) return String(value);
  return Number(value.toFixed(4)).toString();
}

const SUPERSCRIPTS: Record<string, string> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  "+": "⁺",
  "-": "⁻",
  "(": "⁽",
  ")": "⁾",
  n: "ⁿ",
  x: "ˣ",
};

function toSuperscript(exp: string): string {
  const chars = [...exp];
  if (chars.every((c) => c in SUPERSCRIPTS)) {
    return chars.map((c) => SUPERSCRIPTS[c]).join("");
  }
  return `^(${exp})`;
}

/**
 * Lightweight, zero-dependency formatter for common inline LaTeX / math expressions
 * (e.g., `$2x^2 - 9 = 0$`, `\frac{1}{2}`, `\sqrt{x}`, `\pi`, `\le`, `\ge`, `\times`).
 */
export function formatMathText(text: string): string {
  if (!text) return text;
  let out = text;
  // Unwrap $...$ inline delimiters when not currency like "$50"
  out = out.replace(/\$([^$\n]+?)\$/g, (match, inner: string) => {
    if (/^\d+(?:,\d{3})*(?:\.\d{1,2})?$/.test(inner.trim())) return match;
    return inner;
  });
  // Common LaTeX commands
  out = out.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1)/($2)");
  out = out.replace(/\\sqrt\{([^{}]+)\}/g, "√($1)");
  out = out.replace(/\\(leq|le)\b/g, "≤");
  out = out.replace(/\\(geq|ge)\b/g, "≥");
  out = out.replace(/\\(neq|ne)\b/g, "≠");
  out = out.replace(/\\times\b/g, "×");
  out = out.replace(/\\cdot\b/g, "·");
  out = out.replace(/\\div\b/g, "÷");
  out = out.replace(/\\pm\b/g, "±");
  out = out.replace(/\\pi\b/g, "π");
  out = out.replace(/\\theta\b/g, "θ");
  out = out.replace(/\\infty\b/g, "∞");
  out = out.replace(/(\^\\circ|\\degree\b)/g, "°");
  // Exponents: x^{2} or x^2 or 10^-3
  out = out.replace(/\^\{([^{}]+)\}/g, (_, exp: string) => toSuperscript(exp));
  out = out.replace(/\^(-?\d+|[nx])\b/g, (_, exp: string) => toSuperscript(exp));
  return out;
}

/**
 * Safely extract a normalized SAT score breakdown from an attempt summary or detail.
 */
export function extractSatScores(
  attempt: Pick<MockAttemptSummary, "examType" | "gradingSystem" | "satScores" | "standardScores" | "overallScore" | "rawScores">,
): SatScoreBreakdown | null {
  if (attempt.gradingSystem !== "sat" && attempt.examType !== "sat") {
    return null;
  }
  const source = (attempt.satScores ?? attempt.standardScores) as Partial<SatScoreBreakdown> | null | undefined;
  if (source && typeof source === "object" && ("readingWriting" in source || "math" in source || "modules" in source)) {
    return {
      totalScore: typeof source.totalScore === "number" ? source.totalScore : (typeof attempt.overallScore === "number" ? attempt.overallScore : null),
      readingWriting: source.readingWriting ?? null,
      math: source.math ?? null,
      modules: source.modules ?? {},
      isFullSat: Boolean(source.isFullSat ?? (source.readingWriting && source.math)),
      scoreVersion: source.scoreVersion,
      scaleMin: source.scaleMin ?? 400,
      scaleMax: source.scaleMax ?? 1600,
    };
  }
  return null;
}

export function satScorePercent(score: number, min: number, max: number): number {
  if (max <= min) return 0;
  return Math.max(0, Math.min(100, Math.round(((score - min) / (max - min)) * 100)));
}

const SAT_RW_STEM_START_RE =
  /^(?:Which choice|Which of the following|Which quotation|Which finding|Based on the text|According to the text|As used in the text|What is the main|What is the primary|What is the function|What is the overall|What does the|How does the|Why does the|It can most reasonably|The student wants to|Select the|Choose the)/i;

const SAT_RW_INLINE_SPLIT_RE =
  /([.!?]["”’)\]]*)\s+((?:Which choice|Which of the following|Which quotation|Which finding|Based on the text|According to the text|As used in the text|What is the main|What is the primary|What is the function|What is the overall|What does the|How does the|Why does the|It can most reasonably|The student wants to)[\s\S]+)$/i;

export interface SatRwSplitContent {
  passage: string;
  stem: string;
}

/**
 * Resolve a Digital SAT Reading & Writing question into Left Pane (passage/stimulus)
 * and Right Pane (question stem), even when the passage is embedded inside `question.prompt`
 * or `question.payload.stem` rather than `group.passageText`.
 */
export function extractSatRwPassageAndStem(
  question: {
    prompt?: string | null;
    text?: string | null;
    payload?: Record<string, unknown> | null;
    passageText?: string | null;
    passage?: string | null;
    stem?: string | null;
  },
  group?: { passageText?: string | null } | null,
): SatRwSplitContent {
  const payload = (question.payload && typeof question.payload === "object" ? question.payload : null) as Record<
    string,
    unknown
  > | null;
  const pickStr = (val: unknown): string => (typeof val === "string" ? val.trim() : "");

  const explicitQuestionPassage =
    pickStr(question.passageText) ||
    pickStr(question.passage) ||
    pickStr(payload?.passageText) ||
    pickStr(payload?.passage) ||
    pickStr(payload?.stimulus);
  const explicitGroupPassage = pickStr(group?.passageText);
  const explicitStem = pickStr(question.stem) || pickStr(payload?.stem);
  const rawPrompt = pickStr(question.prompt) || pickStr(question.text);

  // 1. Explicit passage field exists (question-level takes precedence over group-level)
  const explicitPassage = explicitQuestionPassage || explicitGroupPassage;
  if (explicitPassage) {
    return {
      passage: explicitPassage,
      stem: explicitStem || rawPrompt,
    };
  }

  // 2. Explicit stem field alongside a distinct prompt acting as the passage
  if (explicitStem && rawPrompt && rawPrompt !== explicitStem) {
    return { passage: rawPrompt, stem: explicitStem };
  }

  const combined = rawPrompt || explicitStem;
  if (!combined) {
    return { passage: "", stem: "" };
  }

  // 3. Multi-paragraph text separated by blank lines
  const paragraphs = combined
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length >= 2) {
    // Rhetorical Synthesis: keep "The student wants to..." + "Which choice..." together as stem if 3+ paragraphs
    if (
      paragraphs.length >= 3 &&
      /^The student wants to\b/i.test(paragraphs[paragraphs.length - 2]) &&
      (SAT_RW_STEM_START_RE.test(paragraphs[paragraphs.length - 1]) ||
        paragraphs[paragraphs.length - 1].endsWith("?"))
    ) {
      return {
        passage: paragraphs.slice(0, -2).join("\n\n"),
        stem: paragraphs.slice(-2).join("\n\n"),
      };
    }
    return {
      passage: paragraphs.slice(0, -1).join("\n\n"),
      stem: paragraphs[paragraphs.length - 1],
    };
  }

  // 4. Single-newline separated passage + question line
  const lines = combined
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length >= 2) {
    const lastLine = lines[lines.length - 1];
    if (lastLine.endsWith("?") || SAT_RW_STEM_START_RE.test(lastLine)) {
      return {
        passage: lines.slice(0, -1).join("\n"),
        stem: lastLine,
      };
    }
  }

  // 5. Single paragraph with embedded SAT question lead-in after sentence punctuation
  const inlineMatch = SAT_RW_INLINE_SPLIT_RE.exec(combined);
  if (inlineMatch && inlineMatch.index != null) {
    const endOfPassage = inlineMatch.index + inlineMatch[1].length;
    const passagePart = combined.slice(0, endOfPassage).trim();
    const stemPart = inlineMatch[2].trim();
    if (passagePart.length >= 16 && stemPart.length >= 10) {
      return { passage: passagePart, stem: stemPart };
    }
  }

  // 6. Single paragraph with >= 2 sentences where the final sentence is a question
  if (combined.endsWith("?")) {
    const boundaryMatches = [...combined.matchAll(/[.!]["”’)\]]*\s+(?=[A-Z“"'])/g)];
    if (boundaryMatches.length > 0) {
      const lastBoundary = boundaryMatches[boundaryMatches.length - 1];
      const splitAt = (lastBoundary.index ?? 0) + lastBoundary[0].length;
      const passagePart = combined.slice(0, splitAt).trim();
      const stemPart = combined.slice(splitAt).trim();
      if (passagePart.length >= 16 && stemPart.length >= 10) {
        return { passage: passagePart, stem: stemPart };
      }
    }
  }

  // 7. Fallback: blank-completion or statement acts as passage; standalone question stays stem
  if (/_{3,}/.test(combined) || (!combined.endsWith("?") && combined.length >= 40)) {
    return { passage: combined, stem: "" };
  }
  return { passage: "", stem: combined };
}

