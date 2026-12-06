import { hasGappedDocument, sanitizeGappedContent } from "@/components/mock/gapped-content";
import { gapNumbersIn } from "@/components/exam-builder/reading-preview-model";
import { sharedMatchingOptions } from "@/lib/objective-question";
import type { MockGroup, MockQuestion, MockSkill, ObjectiveAnswerRule } from "@/lib/types";

export type IeltsGroupRendererType =
  | "map_diagram_label"
  | "form_table_completion"
  | "note_summary_completion"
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
]);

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

/** Check whether instructions already state the same word-limit constraint. */
export function instructionsIncludeWordLimit(
  instructions: string | null | undefined,
  hint: string | null,
): boolean {
  if (!instructions || !hint) return false;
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
 * Strictly scopes Phase 3 to Listening & Visual completion/labelling groups while leaving
 * Phase 4 Reading Matching/MCQ/TFNG/YNNG groups on `"default"`.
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

  const hasChoiceQuestion = questions.some((q) => CHOICE_BLOCK_TYPES.has(q.type));
  if (
    layout === "headings" ||
    layout === "speakers" ||
    layout === "short_texts" ||
    layout === "paragraphs" ||
    layout === "multi_extract" ||
    (skill === "reading" && hasChoiceQuestion)
  ) {
    return "default";
  }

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
    rendererType === "map_diagram_label" && mapInputMode === "letter_select"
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
      return (input as MockGroup[]).map((group) => normalizeIeltsGroup(group, skill));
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
    return runs.map((run, idx) =>
      normalizeIeltsGroup(synthesizeGroupFromQuestions(run, idx), skill),
    );
  }

  if ("questions" in input && !("groups" in input) && ("id" in input || "sortOrder" in input)) {
    return [normalizeIeltsGroup(input as MockGroup, skill)];
  }

  const wrapper = input as { groups?: MockGroup[] | null; questions?: MockQuestion[] | null };
  if (wrapper.groups && wrapper.groups.length > 0) {
    return wrapper.groups.map((group) => normalizeIeltsGroup(group, skill));
  }
  if (wrapper.questions && wrapper.questions.length > 0) {
    return groupQuestionsForIelts(wrapper.questions, skill);
  }
  return [];
}
