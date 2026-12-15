"use client";

import type { useTranslations } from "next-intl";
import { ApiError } from "@/lib/api-client";
import type { MockExamType, MockQuestionType, MockSkill } from "@/lib/types";

/** All UI strings go through this: English fallback, no messages-file churn. */
export function tx(
  t: ReturnType<typeof useTranslations>,
  key: string,
  fallback: string,
  values?: Record<string, string | number>,
): string {
  try {
    const translate = t as unknown as (k: string, v?: Record<string, string | number>) => unknown;
    const v = translate(key, values);
    if (typeof v === "string" && v !== key && !v.endsWith(`.${key}`)) return v;
    return fill(fallback, values);
  } catch {
    return fill(fallback, values);
  }
}

/** Manual `{name}` interpolation for the English fallback (key missing in locale). */
function fill(template: string, values?: Record<string, string | number>): string {
  if (!values) return template;
  return Object.entries(values).reduce(
    (s, [k, val]) => s.split(`{${k}}`).join(String(val)),
    template,
  );
}

export function questionCountLabel(
  t: ReturnType<typeof useTranslations>,
  count: number,
): string {
  return `${count} ${count === 1 ? tx(t, "questionOne", "question") : tx(t, "questions", "questions")}`;
}

export function formatMediaUploadError(
  error: unknown,
  t: ReturnType<typeof useTranslations>,
  tc: ReturnType<typeof useTranslations>,
): { message: string; detail: string | null } {
  if (error instanceof ApiError) {
    const raw = error.message?.trim() || "";
    const mappedByCode: Record<string, [string, string]> = {
      NO_FILE: ["uploadNoFile", "No audio or image file was received."],
      INVALID_FILE_TYPE: ["uploadInvalidType", "Unsupported or corrupted media file format."],
      FILE_TOO_LARGE: ["uploadFileTooLarge", "File exceeds the maximum allowed upload size."],
      UPLOAD_ERROR: ["uploadError", "Upload failed — check the file and try again."],
    };
    const mapped = mappedByCode[error.code];
    if (mapped) {
      const localized = tx(t, mapped[0], mapped[1]);
      const normalizedRaw = raw.replace(/\.$/, "").toLowerCase();
      const normalizedLoc = localized.replace(/\.$/, "").toLowerCase();
      const showDetail =
        raw.length > 0 &&
        normalizedRaw !== normalizedLoc &&
        !raw.includes("Fayl yuklanmadi");
      return {
        message: showDetail ? `${localized} (${raw})` : localized,
        detail: raw || error.code,
      };
    }
    if (raw) {
      return { message: raw, detail: raw };
    }
    const fallback = tx(t, "uploadFailed", "Media upload failed — text changes were saved.");
    return { message: fallback, detail: error.code || null };
  }
  const fallback = error instanceof Error && error.message ? error.message : tc("unknownError");
  return { message: fallback, detail: fallback };
}

export type Selection =
  | { kind: "overview" }
  | { kind: "section"; sectionId: string; focusField?: "duration" }
  | { kind: "group"; groupId: string }
  | { kind: "review" }
  | { kind: "publish" };

export interface SaveDraftOptions {
  /** Silent background auto-save: suppress toast noise and keep local undo history intact. */
  silent?: boolean;
}

export type RegisterSaveFn = (
  fn: ((opts?: SaveDraftOptions) => Promise<boolean>) | null,
) => void;

export interface LivePreviewDraft {
  groupId: string;
  skill: MockSkill;
  group: import("./StudentPreview").PreviewGroup;
  audioSrc?: string | null;
  imageSrc?: string | null;
  /** Monotonic revision token for debounced auto-save activity tracking. */
  revision?: number;
}

export function selectionKey(sel: Selection): string {
  switch (sel.kind) {
    case "overview":
      return "overview";
    case "section":
      return `section:${sel.sectionId}`;
    case "group":
      return `group:${sel.groupId}`;
    case "review":
      return "review";
    case "publish":
      return "publish";
  }
}

export const SKILL_ORDER: MockSkill[] = ["listening", "reading", "writing", "speaking"];
export const SAT_SKILL_ORDER: MockSkill[] = ["rw_module_1", "rw_module_2", "math_module_1", "math_module_2"];

export function skillOrderForExam(examType?: MockExamType | string | null): MockSkill[] {
  return examType === "sat" ? SAT_SKILL_ORDER : SKILL_ORDER;
}

/** Content-first labels: parts / passages / tasks / modules — never "groups". */
export const SKILL_META: Record<
  MockSkill,
  { unit: string; units: string; addUnit: string; hint: string; label?: string }
> = {
  listening: {
    unit: "Part",
    units: "Parts",
    addUnit: "Add Part",
    hint: "4 parts · one audio per part · Questions 1–40",
    label: "Listening",
  },
  reading: {
    unit: "Passage",
    units: "Passages",
    addUnit: "Add Passage",
    hint: "3 passages · each passage holds its text + question sets",
    label: "Reading",
  },
  writing: {
    unit: "Task",
    units: "Tasks",
    addUnit: "Add Task",
    hint: "Task 1 (150+ words) · Task 2 (250+ words) · Teacher graded",
    label: "Writing",
  },
  speaking: {
    unit: "Task",
    units: "Tasks",
    addUnit: "Add Task",
    hint: "Speaking prompts · students record audio answers",
    label: "Speaking",
  },
  rw_module_1: {
    unit: "Set",
    units: "Sets",
    addUnit: "Add Question Set",
    hint: "Reading & Writing Module 1 · 32 min · Multiple Choice (A–D)",
    label: "Reading & Writing · Module 1",
  },
  rw_module_2: {
    unit: "Set",
    units: "Sets",
    addUnit: "Add Question Set",
    hint: "Reading & Writing Module 2 · 32 min · Multiple Choice (A–D)",
    label: "Reading & Writing · Module 2",
  },
  math_module_1: {
    unit: "Set",
    units: "Sets",
    addUnit: "Add Question Set",
    hint: "Math Module 1 · 35 min · Multiple Choice & Numeric SPR",
    label: "Math · Module 1",
  },
  math_module_2: {
    unit: "Set",
    units: "Sets",
    addUnit: "Add Question Set",
    hint: "Math Module 2 · 35 min · Multiple Choice & Numeric SPR",
    label: "Math · Module 2",
  },
};

export const EXAM_TYPES: MockExamType[] = ["ielts_academic", "ielts_general", "multilevel", "sat"];

export const EXAM_TYPE_LABEL: Record<MockExamType, string> = {
  ielts_academic: "IELTS Academic",
  ielts_general: "IELTS General",
  multilevel: "Multilevel",
  sat: "Digital SAT",
};

/** Allowed question types per skill — the editor only ever shows these. */
export const TYPES_BY_SKILL: Record<MockSkill, MockQuestionType[]> = {
  listening: [
    "multiple_choice",
    "multi_select",
    "true_false_notgiven",
    "yes_no_notgiven",
    "matching",
    "matching_headings",
    "sentence_completion",
    "note_completion",
    "summary_completion",
    "table_completion",
    "short_answer",
    "map_labelling",
  ],
  reading: [
    "multiple_choice",
    "multi_select",
    "true_false_notgiven",
    "yes_no_notgiven",
    "matching",
    "matching_headings",
    "sentence_completion",
    "note_completion",
    "summary_completion",
    "table_completion",
    "short_answer",
    "map_labelling",
  ],
  writing: ["essay_task1", "essay_task2"],
  speaking: ["speaking_task"],
  rw_module_1: ["multiple_choice"],
  rw_module_2: ["multiple_choice"],
  math_module_1: ["multiple_choice", "math_spr"],
  math_module_2: ["multiple_choice", "math_spr"],
};

export function defaultUnitTitle(skill: MockSkill, index: number): string {
  const meta = SKILL_META[skill];
  return `${meta.unit} ${index + 1}`;
}

/** Next free global question number across the whole exam (IELTS 1–40). */
/**
 * Next free question number. Numbers run within one section (IELTS papers and Multilevel both
 * restart at 1 in every section), so pass the section's `skill` or `id` as `scope`.
 */
export function nextQuestionNumber(
  sections: Array<{ id?: string; skill?: string; groups: Array<{ questions: Array<{ number: number }> }> }>,
  scope?: { skill?: string; id?: string },
): number {
  let max = 0;
  for (const s of sections) {
    if (scope && s.skill !== scope.skill && s.id !== scope.id) continue;
    for (const g of s.groups) for (const q of g.questions) max = Math.max(max, q.number);
  }
  return max + 1;
}

/** Question numbers already used in one section (import duplicate check). */
export function sectionNumbers(
  sections: Array<{ id?: string; skill?: string; groups: Array<{ questions: Array<{ number: number }> }> }>,
  scope: { skill?: string; id?: string },
): number[] {
  return sections.filter((s) => s.skill === scope.skill || s.id === scope.id).flatMap((s) => s.groups.flatMap((g) => g.questions.map((q) => q.number)));
}
