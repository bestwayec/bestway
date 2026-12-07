import { hasGappedDocument, sanitizeGappedContent } from "@/components/mock/gapped-content";
import { gapNumbersIn } from "@/components/exam-builder/reading-preview-model";
import { sharedMatchingOptions } from "@/lib/objective-question";
import type { MockGroup, MockQuestion, MockSkill, ObjectiveAnswerRule } from "@/lib/types";

export type IeltsGroupRendererType =
  | "map_diagram_label"
  | "form_table_completion"
  | "note_summary_completion"
  | "matching_shared_options"
  | "matching_headings"
  | "mcq_group"
  | "tfng_group"
  | "default";

export type MapInputMode = "letter_select" | "word_input";

export type GroupWordLimitSpec =
  | { kind: "answer_rule"; rule: ObjectiveAnswerRule }
  | { kind: "max_words"; count: number };

export interface NormalizedIeltsQuestion extends MockQuestion {
  displayNumber: number;
  options: string[];
}

export interface NormalizedIeltsGroup extends Omit<MockGroup, "questions"> {
  /** Real database group ID (differs from synthetic `id` when a mixed group is partitioned). */
  sourceGroupId?: string;
  questions: NormalizedIeltsQuestion[];
  rendererType: IeltsGroupRendererType;
  /** Explicit or inferred input mode when rendererType === "map_diagram_label". */
  mapInputMode: MapInputMode | null;
  /** Shared option letters/choices for letter_select maps or matching groups. */
  sharedOptionBank: string[];
  /** Structured word-limit spec derived ONCE per group (always null for letter_select maps). */
  wordLimitSpec: GroupWordLimitSpec | null;
  /** Canonical English word-limit label for dedup checks & non-React consumers (null for letter_select maps). */
  groupWordLimitHint: string | null;
  /** True when contentHtml contains valid inline gap tokens. */
  hasGappedHtml: boolean;
  /** Set of question numbers already placed inside contentHtml gap tokens. */
  gapNumberSet: Set<number>;
}

const TABLE_FORM_TYPES = new Set<string>(["table_completion", "form_completion"]);
const NOTE_SUMMARY_TYPES = new Set<string>([
  "note_completion",
  "summary_completion",
  "sentence_completion",
  "flowchart_completion",
]);
const CHOICE_BLOCK_TYPES = new Set<string>([
  "multiple_choice",
  "multi_select",
  "true_false_notgiven",
  "yes_no_notgiven",
  "matching",
  "matching_headings",
  "matching_features",
  "matching_information",
]);
const MATCHING_SHARED_TYPES = new Set<string>([
  "matching",
  "matching_features",
  "matching_information",
]);
const ROMAN_NUMERALS = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii", "xiii", "xiv", "xv"];

function normalizeTitleText(value: string): string {
  return value.toLowerCase().replace(/[—–\-:|]+/g, " ").replace(/\s+/g, " ").trim();
}

function stripPassagePrefix(value: string): string {
  return value.replace(/^(?:reading\s+)?passage\s+\d+\s*(?:[:—–-]\s*)?/i, "").trim();
}

/**
 * Removes redundant passage titles repeated inside Reading question group headings
 * when the passage title is already rendered at the top of the split-pane passage.
 */
export function stripRedundantPassageTitle(
  groupTitle: string | null | undefined,
  passageTitle: string | null | undefined,
  partNumber?: number | null,
): string | null {
  const rawGroup = (groupTitle ?? "").trim();
  if (!rawGroup) return null;

  const rawPassage = (passageTitle ?? "").trim();
  const normGroup = normalizeTitleText(rawGroup);
  const groupCore = normalizeTitleText(stripPassagePrefix(rawGroup));
  const passageCore = normalizeTitleText(stripPassagePrefix(rawPassage));

  if (!rawPassage) {
    if (partNumber && new RegExp(`^(?:reading\\s+)?passage\\s+${partNumber}$`, "i").test(normGroup)) {
      return null;
    }
    return rawGroup;
  }

  if (normGroup === normalizeTitleText(rawPassage)) return null;
  if (passageCore && (groupCore === passageCore || normGroup === passageCore)) return null;

  const sepPattern = new RegExp(
    `^${rawPassage.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[:—–-]+\\s*(.+)$`,
    "i",
  );
  const suffixMatch = rawGroup.match(sepPattern);
  if (suffixMatch?.[1]?.trim()) {
    return suffixMatch[1].trim();
  }

  return rawGroup;
}

/** Extracts an `A/B/C/D` letter badge and clean label while keeping the raw submitted option value intact. */
export function parseMcqOptionBadge(
  option: string,
  index: number,
): { letter: string; label: string; raw: string } {
  const trimmed = option.trim();
  const prefixed = trimmed.match(/^([A-Z])(?:[.)]\s*|\s{2,}|\s+[-–—]\s+|\s+(?=\S))(.*)$/);
  if (prefixed) {
    return {
      letter: prefixed[1],
      label: prefixed[2].trim(),
      raw: option,
    };
  }
  const letterOnly = trimmed.match(/^([A-Z])$/);
  if (letterOnly) {
    return { letter: letterOnly[1], label: "", raw: option };
  }
  return {
    letter: String.fromCharCode(65 + index),
    label: trimmed,
    raw: option,
  };
}

/** Extracts a Roman numeral (`i–xv`) badge and heading label while keeping `raw` intact. */
export function parseMatchingHeadingOption(
  option: string,
  index: number,
): { numeral: string; label: string; raw: string } {
  const trimmed = option.trim();
  const numeralOnly = trimmed.match(/^([ivxlcdm]+)$/i);
  if (numeralOnly) {
    return { numeral: numeralOnly[1].toLowerCase(), label: "", raw: option };
  }
  const prefixed = trimmed.match(/^([ivxlcdm]+)(?:[.)]\s*|\s{2,}|\s+[-–—]\s+|\s+)(.+)$/i);
  if (prefixed) {
    return {
      numeral: prefixed[1].toLowerCase(),
      label: prefixed[2].trim(),
      raw: option,
    };
  }
  return {
    numeral: ROMAN_NUMERALS[index] ?? String(index + 1),
    label: trimmed,
    raw: option,
  };
}

/** Extracts option code (`A–Z`) and description for shared-options matching boxes, preserving `raw`. */
export function parseSharedOptionEntry(
  option: string,
  index: number,
): { code: string; label: string; raw: string } {
  const trimmed = option.trim();
  if (/^[A-Z]$/i.test(trimmed)) {
    return { code: trimmed.toUpperCase(), label: "", raw: option };
  }
  const prefixed = trimmed.match(/^([A-Z])(?:[.)]\s*|\s{2,}|\s+[-–—]\s+|\s+)(.+)$/i);
  if (prefixed) {
    return { code: prefixed[1].toUpperCase(), label: prefixed[2].trim(), raw: option };
  }
  return {
    code: String.fromCharCode(65 + index),
    label: trimmed,
    raw: option,
  };
}

const WORD_COUNT_KEYWORDS: Array<[RegExp, number]> = [
  [/\b(?:choose|select)\s+(?:any\s+)?two\b|\btwo\s+letters\b|\bchoose\s+2\b/i, 2],
  [/\b(?:choose|select)\s+(?:any\s+)?three\b|\bthree\s+letters\b|\bchoose\s+3\b/i, 3],
  [/\b(?:choose|select)\s+(?:any\s+)?four\b|\bfour\s+letters\b|\bchoose\s+4\b/i, 4],
  [/\b(?:choose|select)\s+(?:any\s+)?five\b|\bfive\s+letters\b|\bchoose\s+5\b/i, 5],
];

/** Determines the maximum allowed selections for `multi_select` questions ("Choose TWO/THREE letters"). */
export function resolveMultiSelectCount(
  question: Pick<MockQuestion, "number" | "displayNumber" | "displayNumberEnd" | "points" | "prompt">,
  optionsLength: number,
  groupInstructions?: string | null,
): number {
  const start = question.displayNumber ?? question.number;
  const end = question.displayNumberEnd;
  if (typeof end === "number" && end > start) {
    return Math.min(Math.max(1, end - start + 1), Math.max(1, optionsLength));
  }
  const combined = `${groupInstructions ?? ""}\n${question.prompt ?? ""}`;
  for (const [pattern, count] of WORD_COUNT_KEYWORDS) {
    if (pattern.test(combined)) {
      return Math.min(count, Math.max(1, optionsLength));
    }
  }
  if (typeof question.points === "number" && question.points > 1 && question.points <= 5) {
    return Math.min(question.points, Math.max(1, optionsLength));
  }
  return Math.min(2, Math.max(1, optionsLength));
}

function normalizeQuestionsList(group: Pick<MockGroup, "questions" | "items">): NormalizedIeltsQuestion[] {
  const source = group.questions?.length ? group.questions : group.items ?? [];
  return source.map((q, idx) => ({
    ...q,
    displayNumber: (q as { displayNumber?: number }).displayNumber ?? q.number ?? idx + 1,
    options: Array.isArray(q.options) ? q.options.filter((o) => o != null) : [],
  }));
}

function cleanOptions(options: string[] | null | undefined): string[] {
  return (options ?? []).map((o) => o.trim()).filter(Boolean);
}

/** Format a structured word-limit spec in canonical CD-IELTS phrasing. */
export function formatWordLimitSpec(spec: GroupWordLimitSpec | null): string | null {
  if (!spec) return null;
  if (spec.kind === "answer_rule") {
    return spec.rule === "ONE_WORD" ? "ONE WORD ONLY" : "ONE WORD AND/OR A NUMBER";
  }
  return spec.count === 1 ? "ONE WORD ONLY" : `NO MORE THAN ${spec.count} WORDS`;
}

/** Resolve structured word-limit spec across a group's completion questions (once per group). */
export function resolveGroupWordLimit(
  questions: Pick<MockQuestion, "answerRule" | "wordLimit">[],
): GroupWordLimitSpec | null {
  for (const q of questions) {
    if (q.answerRule === "ONE_WORD" || q.answerRule === "ONE_WORD_AND_OR_NUMBER") {
      return { kind: "answer_rule", rule: q.answerRule };
    }
    if (typeof q.wordLimit === "number" && q.wordLimit > 0) {
      return { kind: "max_words", count: q.wordLimit };
    }
  }
  return null;
}

const EXPLICIT_WORD_LIMIT_RE =
  /\b(?:one\s+word|two\s+words|three\s+words|and\/or\s+a?\s*number|no\s+more\s+than(?:\s+(?:\d+|one|two|three|four|five)\s+words?)?)\b/i;

/** Check whether instructions already state an explicit IELTS word-limit constraint. */
export function instructionsIncludeWordLimit(
  instructions: string | null | undefined,
  hint: string | null,
): boolean {
  if (!instructions) return false;
  if (EXPLICIT_WORD_LIMIT_RE.test(instructions)) return true;
  if (!hint) return false;
  return instructions.toLowerCase().includes(hint.toLowerCase());
}

/** Infer or validate map/diagram input mode without breaking legacy records. */
export function resolveMapInputMode(
  group: Pick<MockGroup, "inputMode">,
  questions: Pick<MockQuestion, "options" | "wordLimit" | "answerRule" | "type">[],
): MapInputMode {
  if (group.inputMode === "letter_select" || group.inputMode === "word_input") {
    return group.inputMode;
  }
  if (questions.some((q) => cleanOptions(q.options).length > 0)) {
    return "letter_select";
  }
  if (questions.some((q) => q.wordLimit != null || q.answerRule != null)) {
    return "word_input";
  }
  return "word_input";
}

/** Determine the shared letter/option bank for a map_diagram_label group in letter_select mode. */
export function resolveMapOptionBank(
  questions: Pick<MockQuestion, "options" | "type">[],
): string[] {
  const objectiveRows = questions.map((q, idx) => ({
    id: `opt-check-${idx}`,
    number: idx + 1,
    prompt: "",
    wordLimit: null,
    type: q.type,
    options: cleanOptions(q.options),
  }));
  const shared = sharedMatchingOptions(objectiveRows);
  if (shared.length > 0) return shared;
  const firstWithOptions = objectiveRows.find((q) => q.options.length > 0);
  if (firstWithOptions) return firstWithOptions.options;
  return [];
}

/**
 * Determine which polymorphic group renderer handles a question group.
 * Handles Listening & Visual completion/labelling (Phase 3) and Reading/Listening
 * Matching, Headings, MCQ Single/Multi, and TFNG/YNNG (Phase 4).
 */
export function resolveGroupRendererType(
  group: Pick<MockGroup, "contentLayout" | "contentHtml" | "imageUrl" | "questions" | "items">,
  skill?: MockSkill,
): IeltsGroupRendererType {
  if (skill === "writing" || skill === "speaking") return "default";
  const questions = normalizeQuestionsList(group);
  const layout = (group.contentLayout ?? "").trim().toLowerCase();

  if (
    layout === "map" ||
    layout === "diagram" ||
    questions.some((q) => q.type === "map_labelling") ||
    (skill === "listening" && Boolean(group.imageUrl))
  ) {
    return "map_diagram_label";
  }

  if (
    layout === "headings" ||
    (questions.length > 0 && questions.every((q) => q.type === "matching_headings"))
  ) {
    return "matching_headings";
  }

  if (
    layout === "speakers" ||
    layout === "short_texts" ||
    layout === "paragraphs" ||
    layout === "matching" ||
    (questions.length > 0 && questions.every((q) => MATCHING_SHARED_TYPES.has(q.type)))
  ) {
    return "matching_shared_options";
  }

  if (
    questions.length > 0 &&
    questions.every((q) => q.type === "true_false_notgiven" || q.type === "yes_no_notgiven")
  ) {
    return "tfng_group";
  }

  if (
    layout === "multi_extract" ||
    (questions.length > 0 && questions.every((q) => q.type === "multiple_choice" || q.type === "multi_select"))
  ) {
    return "mcq_group";
  }

  const hasChoiceQuestion = questions.some((q) => CHOICE_BLOCK_TYPES.has(q.type));
  const hasGappedHtml = hasGappedDocument(group.contentHtml);
  if (
    layout === "table" ||
    layout === "form" ||
    (questions.length > 0 && questions.every((q) => TABLE_FORM_TYPES.has(q.type))) ||
    (hasGappedHtml && /<table\b/i.test(group.contentHtml ?? "") && !hasChoiceQuestion)
  ) {
    return "form_table_completion";
  }

  if (
    layout === "notes" ||
    layout === "summary" ||
    layout === "sentences" ||
    layout === "flowchart" ||
    (questions.length > 0 && questions.every((q) => NOTE_SUMMARY_TYPES.has(q.type))) ||
    (hasGappedHtml && !hasChoiceQuestion)
  ) {
    return "note_summary_completion";
  }

  return "default";
}

/** Normalize a single MockGroup into a renderer-ready NormalizedIeltsGroup. */
export function normalizeIeltsGroup(
  group: MockGroup,
  skill?: MockSkill,
): NormalizedIeltsGroup {
  const questions = normalizeQuestionsList(group);
  const rendererType = resolveGroupRendererType({ ...group, questions }, skill);
  const hasGappedHtml = hasGappedDocument(group.contentHtml);
  const gapNumberSet = new Set(
    hasGappedHtml ? gapNumbersIn(sanitizeGappedContent(group.contentHtml ?? "")) : [],
  );

  const mapInputMode =
    rendererType === "map_diagram_label" ? resolveMapInputMode(group, questions) : null;

  // Letter-select maps NEVER expose word-limit constraints (wordLimitSpec stays null).
  const wordLimitSpec =
    mapInputMode === "letter_select"
      ? null
      : rendererType === "map_diagram_label" ||
          rendererType === "form_table_completion" ||
          rendererType === "note_summary_completion"
        ? resolveGroupWordLimit(questions)
        : null;

  const sharedOptionBank =
    (rendererType === "map_diagram_label" && mapInputMode === "letter_select") ||
    rendererType === "matching_shared_options" ||
    rendererType === "matching_headings"
      ? resolveMapOptionBank(questions)
      : sharedMatchingOptions(questions);

  return {
    ...group,
    questions,
    rendererType,
    mapInputMode,
    sharedOptionBank,
    wordLimitSpec,
    groupWordLimitHint: formatWordLimitSpec(wordLimitSpec),
    hasGappedHtml,
    gapNumberSet,
  };
}

function questionRendererBucket(q: Pick<MockQuestion, "type">): IeltsGroupRendererType {
  if (q.type === "map_labelling") return "map_diagram_label";
  if (q.type === "matching_headings") return "matching_headings";
  if (MATCHING_SHARED_TYPES.has(q.type)) return "matching_shared_options";
  if (q.type === "true_false_notgiven" || q.type === "yes_no_notgiven") return "tfng_group";
  if (q.type === "multiple_choice" || q.type === "multi_select") return "mcq_group";
  if (TABLE_FORM_TYPES.has(q.type)) return "form_table_completion";
  if (NOTE_SUMMARY_TYPES.has(q.type)) return "note_summary_completion";
  return "default";
}

function subGroupLayoutForBucket(
  bucket: IeltsGroupRendererType,
  parentLayout: string | null | undefined,
  questions: NormalizedIeltsQuestion[],
): string | null {
  const layout = (parentLayout ?? "").trim().toLowerCase();
  switch (bucket) {
    case "map_diagram_label":
      return layout === "diagram" ? "diagram" : "map";
    case "matching_headings":
      return "headings";
    case "matching_shared_options":
      return ["speakers", "short_texts", "paragraphs", "matching"].includes(layout)
        ? layout
        : "matching";
    case "mcq_group":
      return layout === "multi_extract" ? "multi_extract" : null;
    case "tfng_group":
      return null;
    case "form_table_completion":
      if (layout === "table" || layout === "form") return layout;
      return questions.some((q) => q.type === "table_completion") ? "table" : "form";
    case "note_summary_completion":
      if (["notes", "summary", "sentences", "flowchart"].includes(layout)) return layout;
      return questions.some((q) => q.type === "summary_completion") ? "summary" : "notes";
    default:
      return null;
  }
}

/**
 * Automatically partitions a single MockGroup that mixes consecutive question types
 * (e.g., Listening Part 3 Q21–25 `matching` + Q26–30 `multiple_choice`, or Part 2
 * `map_labelling` + `multiple_choice` + `short_answer`) into consecutive homogeneous
 * NormalizedIeltsGroup sub-groups so each run gets its dedicated CD-IELTS renderer.
 */
export function partitionMixedGroup(
  group: MockGroup,
  skill?: MockSkill,
): NormalizedIeltsGroup[] {
  if (skill === "writing" || skill === "speaking") {
    return [normalizeIeltsGroup(group, skill)];
  }
  const questions = normalizeQuestionsList(group);
  if (questions.length <= 1 || hasGappedDocument(group.contentHtml)) {
    return [normalizeIeltsGroup(group, skill)];
  }

  const runs: Array<{ bucket: IeltsGroupRendererType; questions: NormalizedIeltsQuestion[] }> = [];
  for (const q of questions) {
    const bucket = questionRendererBucket(q);
    const prev = runs[runs.length - 1];
    if (!prev || prev.bucket !== bucket) {
      runs.push({ bucket, questions: [q] });
    } else {
      prev.questions.push(q);
    }
  }

  if (runs.length <= 1) {
    return [normalizeIeltsGroup(group, skill)];
  }

  return runs.map((run, idx) => {
    const subGroup: MockGroup = {
      ...group,
      id: `${group.id}__sub_${idx}`,
      contentLayout: subGroupLayoutForBucket(run.bucket, group.contentLayout, run.questions),
      imageUrl: run.bucket === "map_diagram_label" ? group.imageUrl : null,
      questions: run.questions,
      items: undefined,
    };
    return {
      ...normalizeIeltsGroup(subGroup, skill),
      sourceGroupId: group.id,
    };
  });
}

function flatGroupSignature(q: MockQuestion): string {
  if (q.type === "map_labelling") return "map";
  if (TABLE_FORM_TYPES.has(q.type)) return "form_table";
  if (NOTE_SUMMARY_TYPES.has(q.type)) return "note_summary";
  return `other:${q.type}`;
}

function synthesizeGroupFromQuestions(
  questions: MockQuestion[],
  sortOrder: number,
): MockGroup {
  const signature = flatGroupSignature(questions[0]);
  const contentLayout =
    signature === "map"
      ? "map"
      : signature === "form_table"
        ? questions.some((q) => q.type === "table_completion")
          ? "table"
          : "form"
        : signature === "note_summary"
          ? questions.some((q) => q.type === "summary_completion")
            ? "summary"
            : "notes"
          : null;

  return {
    id: `legacy-group-${sortOrder + 1}`,
    sortOrder,
    title: null,
    instructions: null,
    passageText: null,
    contentHtml: null,
    contentLayout,
    hasAudio: false,
    audioUrl: null,
    imageUrl: null,
    partNumber: null,
    audioDurationSec: null,
    audioPlayLimit: 0,
    questions,
  };
}

/**
 * Backward-compatible adapter normalizing rich MockGroup arrays, wrapper objects,
 * or legacy flat MockQuestion lists into Section -> QuestionGroup -> Questions.
 */
export function groupQuestionsForIelts(
  input:
    | MockGroup
    | MockGroup[]
    | MockQuestion[]
    | { groups?: MockGroup[] | null; questions?: MockQuestion[] | null },
  skill?: MockSkill,
): NormalizedIeltsGroup[] {
  if (Array.isArray(input)) {
    if (input.length === 0) return [];
    const first = input[0] as unknown as Record<string, unknown>;
    if ("questions" in first || "items" in first) {
      return (input as MockGroup[]).flatMap((group) => partitionMixedGroup(group, skill));
    }
    const runs: MockQuestion[][] = [];
    for (const q of input as MockQuestion[]) {
      const prevRun = runs[runs.length - 1];
      if (!prevRun || flatGroupSignature(prevRun[0]) !== flatGroupSignature(q)) {
        runs.push([q]);
      } else {
        prevRun.push(q);
      }
    }
    return runs.flatMap((run, idx) =>
      partitionMixedGroup(synthesizeGroupFromQuestions(run, idx), skill),
    );
  }

  if ("questions" in input && !("groups" in input) && ("id" in input || "sortOrder" in input)) {
    return partitionMixedGroup(input as MockGroup, skill);
  }

  const wrapper = input as { groups?: MockGroup[] | null; questions?: MockQuestion[] | null };
  if (wrapper.groups && wrapper.groups.length > 0) {
    return wrapper.groups.flatMap((group) => partitionMixedGroup(group, skill));
  }
  if (wrapper.questions && wrapper.questions.length > 0) {
    return groupQuestionsForIelts(wrapper.questions, skill);
  }
  return [];
}
