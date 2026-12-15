import type { MockExamDetail, MockExamType, MockGroup, MockQuestion, MockSection, MockSkill } from "@/lib/types";
import {
  IELTS_STANDARD_MINUTES,
  listeningRequiredSeconds,
  MULTILEVEL_SPEC_MINUTES,
  SAT_MODULE_MINUTES,
  validateListeningScheduleFit,
} from "@/lib/mock-timing";
import { gapNumbersIn } from "./reading-preview-model";
import { remapGapNumbersInHtml } from "./reorder";

export type AutoFixKind = "renumber" | "sync_gaps" | "clean_options" | "default_timing";

export interface AutoFixAction {
  id: string;
  kind: AutoFixKind;
  sectionId: string;
  groupId?: string;
  skill: MockSkill;
  /** Human-readable English fallback summary (also paired with i18n key + values). */
  summary: string;
  summaryKey: string;
  summaryValues: Record<string, string | number>;
  affectedCount: number;
}

export interface AutoFixPlan {
  actions: AutoFixAction[];
  patchedSections: MockSection[];
  updatedSectionIds: string[];
  updatedGroupIds: string[];
  hasChanges: boolean;
  counts: Record<AutoFixKind, number>;
}

const OPTION_TYPES: ReadonlySet<string> = new Set([
  "multiple_choice",
  "multi_select",
  "matching",
  "matching_headings",
]);

const GAPPED_TYPES: ReadonlySet<string> = new Set([
  "sentence_completion",
  "note_completion",
  "summary_completion",
  "table_completion",
  "short_answer",
  "form_completion",
  "flowchart_completion",
]);

const GAP_TAG_RE = /<span\s+data-gap="(\d{1,3})"\s*>\s*<\/span>/g;

/** Deterministic default section duration (in minutes) when timing is missing. */
export function defaultDurationForSection(
  examType: MockExamType | string | undefined,
  skill: MockSkill,
): number | null {
  if (examType === "sat" || skill in SAT_MODULE_MINUTES) {
    return SAT_MODULE_MINUTES[skill] ?? 32;
  }
  if (examType === "multilevel") {
    return MULTILEVEL_SPEC_MINUTES[skill] ?? 60;
  }
  // IELTS: Reading = 60, Writing = 60. Listening may stay audio-derived (null), Speaking has no overall timer.
  if (skill === "reading" || skill === "writing") {
    return IELTS_STANDARD_MINUTES[skill] ?? 60;
  }
  return null;
}

function skillDisplayLabel(skill: MockSkill): string {
  const labels: Record<MockSkill, string> = {
    listening: "Listening",
    reading: "Reading",
    writing: "Writing",
    speaking: "Speaking",
    rw_module_1: "Reading & Writing M1",
    rw_module_2: "Reading & Writing M2",
    math_module_1: "Math M1",
    math_module_2: "Math M2",
  };
  return labels[skill] ?? skill;
}

function canonicalGroups(section: MockSection): MockGroup[] {
  const groups = [...section.groups];
  if (section.skill === "listening") {
    groups.sort((a, b) => (a.partNumber ?? a.sortOrder + 1) - (b.partNumber ?? b.sortOrder + 1) || a.sortOrder - b.sortOrder);
  } else {
    groups.sort((a, b) => a.sortOrder - b.sortOrder);
  }
  return groups;
}

function cloneSections(sections: MockSection[]): MockSection[] {
  return sections.map((s) => ({
    ...s,
    groups: s.groups.map((g) => ({
      ...g,
      questions: g.questions.map((q) => ({
        ...q,
        options: q.options ? [...q.options] : q.options,
        correctAnswers: q.correctAnswers ? [...q.correctAnswers] : q.correctAnswers,
        acceptedVariants: q.acceptedVariants ? [...q.acceptedVariants] : q.acceptedVariants,
      })),
    })),
  }));
}

/**
 * Sync `<span data-gap="N"></span>` placeholders inside `contentHtml` against `questions`.
 * - Deduplicates repeated gap tokens (remapping extras to unplaced gapped questions or removing them).
 * - Remaps orphan gap tokens (not matching any question number) to unplaced gapped questions, or removes excess orphans.
 * - Appends clean placeholders for any remaining unplaced gapped questions so inline gaps match question count 1:1.
 */
export function syncGroupContentGaps(
  contentHtml: string,
  questions: readonly Pick<MockQuestion, "number" | "type">[],
): { contentHtml: string; changed: boolean; fixedCount: number } {
  const gaps = gapNumbersIn(contentHtml);
  if (gaps.length === 0) return { contentHtml, changed: false, fixedCount: 0 };

  const allQuestionNums = new Set(questions.map((q) => q.number));
  const gappedQuestionNums = questions
    .filter((q) => GAPPED_TYPES.has(q.type))
    .map((q) => q.number);

  // Track which valid question numbers already appear once in the document.
  const keptOnce = new Set<number>();
  for (const n of gaps) {
    if (allQuestionNums.has(n)) keptOnce.add(n);
  }

  // Queue of gapped question numbers that currently have no gap placeholder in contentHtml.
  const unplacedQueue = gappedQuestionNums.filter((n) => !keptOnce.has(n));

  let fixedCount = 0;
  const seenValid = new Set<number>();

  let nextHtml = contentHtml.replace(GAP_TAG_RE, (full, rawNum: string) => {
    const n = Number(rawNum);
    const isValid = allQuestionNums.has(n);
    if (isValid && !seenValid.has(n)) {
      seenValid.add(n);
      return full;
    }
    // Either a duplicate valid gap or an orphan gap without a question.
    fixedCount += 1;
    const replacement = unplacedQueue.shift();
    if (replacement != null) {
      seenValid.add(replacement);
      return `<span data-gap="${replacement}"></span>`;
    }
    // Excess orphan/duplicate gap with no corresponding question: strip cleanly.
    return "";
  });

  // Clean up any double spaces introduced by stripping excess gap tokens.
  if (fixedCount > 0) {
    nextHtml = nextHtml.replace(/ {2,}/g, " ");
  }

  // Any remaining unplaced gapped questions get appended cleanly at the bottom of the gapped document.
  if (unplacedQueue.length > 0) {
    const appended = unplacedQueue
      .map((num) => `<p><strong>Q${num}.</strong> <span data-gap="${num}"></span></p>`)
      .join("");
    nextHtml = `${nextHtml}${appended}`;
    fixedCount += unplacedQueue.length;
  }

  return {
    contentHtml: nextHtml,
    changed: nextHtml !== contentHtml,
    fixedCount,
  };
}

/**
 * Inspect an exam draft and compute a deterministic, safe Auto-Fix plan without mutating `detail`.
 * Optionally restrict to specific `AutoFixKind`s so callers can run "Auto-Fix All" or one-click individual fixes.
 */
export function buildAutoFixPlan(
  detail: Pick<MockExamDetail, "type" | "sections">,
  enabledKinds?: ReadonlySet<AutoFixKind>,
): AutoFixPlan {
  const allow = (kind: AutoFixKind) => !enabledKinds || enabledKinds.has(kind);
  const patchedSections = cloneSections(detail.sections);
  const actions: AutoFixAction[] = [];
  const updatedSectionIds = new Set<string>();
  const updatedGroupIds = new Set<string>();
  const counts: Record<AutoFixKind, number> = {
    renumber: 0,
    sync_gaps: 0,
    clean_options: 0,
    default_timing: 0,
  };

  for (const section of patchedSections) {
    const skillName = skillDisplayLabel(section.skill);

    // 1. Missing default timing values & Listening duration schedule-fit bump
    if (allow("default_timing")) {
      if (section.durationMinutes == null) {
        const def = defaultDurationForSection(detail.type, section.skill);
        if (def != null) {
          section.durationMinutes = def;
          updatedSectionIds.add(section.id);
          counts.default_timing += 1;
          actions.push({
            id: `timing:${section.id}`,
            kind: "default_timing",
            sectionId: section.id,
            skill: section.skill,
            summary: `Set ${skillName} duration to ${def} min`,
            summaryKey: "autoFixTimingSummary",
            summaryValues: { skill: skillName, minutes: def },
            affectedCount: 1,
          });
        }
      } else if (section.skill === "listening" && validateListeningScheduleFit(section, detail.type)) {
        const requiredSec = listeningRequiredSeconds(section.groups, detail.type);
        const requiredMin = Math.ceil(requiredSec / 60);
        if (requiredMin > 0 && requiredMin !== section.durationMinutes) {
          section.durationMinutes = requiredMin;
          updatedSectionIds.add(section.id);
          counts.default_timing += 1;
          actions.push({
            id: `timing-fit:${section.id}`,
            kind: "default_timing",
            sectionId: section.id,
            skill: section.skill,
            summary: `Set ${skillName} duration to ${requiredMin} min`,
            summaryKey: "autoFixTimingSummary",
            summaryValues: { skill: skillName, minutes: requiredMin },
            affectedCount: 1,
          });
        }
      }
    }

    // 2. Empty / whitespace-only option labels (and blank answer variants)
    if (allow("clean_options")) {
      for (const group of section.groups) {
        let removedCount = 0;
        let trimmedCount = 0;
        for (const q of group.questions) {
          if (Array.isArray(q.options) && q.options.length > 0 && OPTION_TYPES.has(q.type)) {
            const cleaned = q.options.map((o) => o.trim()).filter((o) => o.length > 0);
            const removed = q.options.length - cleaned.length;
            const changedTrim = cleaned.some((o, idx) => o !== q.options?.[idx]);
            if (removed > 0 || changedTrim) {
              removedCount += removed;
              if (removed === 0 && changedTrim) trimmedCount += 1;
              q.options = cleaned;
            }
          }
          if (Array.isArray(q.correctAnswers)) {
            const cleanedKeys = q.correctAnswers.map((a) => a.trim()).filter((a) => a.length > 0);
            if (cleanedKeys.length !== q.correctAnswers.length || cleanedKeys.some((a, idx) => a !== q.correctAnswers?.[idx])) {
              removedCount += Math.max(0, q.correctAnswers.length - cleanedKeys.length);
              if (cleanedKeys.length === q.correctAnswers.length) trimmedCount += 1;
              q.correctAnswers = cleanedKeys;
            }
          }
          if (Array.isArray(q.acceptedVariants)) {
            const cleanedVars = q.acceptedVariants.map((a) => a.trim()).filter((a) => a.length > 0);
            if (cleanedVars.length !== q.acceptedVariants.length || cleanedVars.some((a, idx) => a !== q.acceptedVariants?.[idx])) {
              removedCount += Math.max(0, q.acceptedVariants.length - cleanedVars.length);
              if (cleanedVars.length === q.acceptedVariants.length) trimmedCount += 1;
              q.acceptedVariants = cleanedVars;
            }
          }
        }
        const total = removedCount + trimmedCount;
        if (total > 0) {
          updatedGroupIds.add(group.id);
          counts.clean_options += total;
          const gLabel = group.title?.trim() || `${skillName} #${group.sortOrder + 1}`;
          actions.push({
            id: `options:${group.id}`,
            kind: "clean_options",
            sectionId: section.id,
            groupId: group.id,
            skill: section.skill,
            summary: `Cleaned ${total} empty or padded option/answer label(s) in ${gLabel}`,
            summaryKey: "autoFixOptionsSummary",
            summaryValues: { count: total, group: gLabel },
            affectedCount: total,
          });
        }
      }
    }

    // 3. Sequential question numbering 1..N within each section (resolves duplicates & skips)
    if (allow("renumber")) {
      const ordered = canonicalGroups(section);
      const totalQuestions = ordered.reduce((sum, g) => sum + g.questions.length, 0);
      if (totalQuestions > 0) {
        let cursor = 1;
        let changedQuestions = 0;
        for (const group of ordered) {
          const orderedQuestions = [...group.questions].sort((a, b) => a.sortOrder - b.sortOrder);
          const numberMap = new Map<number, number>();
          let groupChanged = false;
          for (let qi = 0; qi < orderedQuestions.length; qi += 1) {
            const q = orderedQuestions[qi];
            const expected = cursor++;
            if (q.number !== expected) {
              if (!numberMap.has(q.number)) numberMap.set(q.number, expected);
              q.number = expected;
              changedQuestions += 1;
              groupChanged = true;
            }
            if (q.sortOrder !== qi) {
              q.sortOrder = qi;
              groupChanged = true;
            }
          }
          group.questions = orderedQuestions;
          if (group.contentHtml && numberMap.size > 0) {
            const remapped = remapGapNumbersInHtml(group.contentHtml, numberMap);
            if (remapped !== group.contentHtml) {
              group.contentHtml = remapped;
              groupChanged = true;
            }
          }
          if (groupChanged) {
            updatedGroupIds.add(group.id);
          }
        }
        if (changedQuestions > 0) {
          counts.renumber += changedQuestions;
          actions.push({
            id: `renumber:${section.id}`,
            kind: "renumber",
            sectionId: section.id,
            skill: section.skill,
            summary: `Renumbered ${skillName} sequentially (1–${totalQuestions}, updated ${changedQuestions})`,
            summaryKey: "autoFixRenumberSummary",
            summaryValues: { skill: skillName, total: totalQuestions, count: changedQuestions },
            affectedCount: changedQuestions,
          });
        }
      }
    }

    // 4. Sync contentHtml gap placeholders against group question numbers
    if (allow("sync_gaps")) {
      for (const group of section.groups) {
        if (!group.contentHtml || group.questions.length === 0) continue;
        const synced = syncGroupContentGaps(group.contentHtml, group.questions);
        if (synced.changed) {
          group.contentHtml = synced.contentHtml;
          updatedGroupIds.add(group.id);
          counts.sync_gaps += synced.fixedCount;
          const gLabel = group.title?.trim() || `${skillName} #${group.sortOrder + 1}`;
          actions.push({
            id: `gaps:${group.id}`,
            kind: "sync_gaps",
            sectionId: section.id,
            groupId: group.id,
            skill: section.skill,
            summary: `Synced ${synced.fixedCount} gap placeholder(s) in ${gLabel}`,
            summaryKey: "autoFixGapsSummary",
            summaryValues: { count: synced.fixedCount, group: gLabel },
            affectedCount: synced.fixedCount,
          });
        }
      }
    }
  }

  return {
    actions,
    patchedSections,
    updatedSectionIds: [...updatedSectionIds],
    updatedGroupIds: [...updatedGroupIds],
    hasChanges: actions.length > 0,
    counts,
  };
}
