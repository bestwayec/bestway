/** Deterministic IELTS and Multilevel Writing rubric arithmetic shared by teacher and student views. */
export type WritingProgram = "IELTS" | "MULTILEVEL";

export const IELTS_CRITERIA_KEYS = ["ta", "cc", "lr", "gra"] as const;
export const MULTILEVEL_WRITING_CRITERIA = ["content", "organization", "vocabulary", "grammar"] as const;
export const MULTILEVEL_WRITING_TASK_KEYS = ["informal_email", "formal_email", "publication"] as const;
export const MULTILEVEL_WRITING_MAX: Record<string, number> = {
  informal_email: 5,
  formal_email: 5,
  publication: 6,
};

/** Agency conversion table: Multilevel Writing raw /16 -> standard score /75 (0.5 raw steps). */
const MULTILEVEL_WRITING_TABLE = [
  0, 10, 14, 17, 21, 25, 28, 31, 33, 35, 37, 38, 40, 41, 43, 45, 47,
  48, 50, 51, 53, 55, 57, 59, 61, 62, 63, 64, 65, 67, 69, 72, 75,
];

export type CriteriaValues = Record<string, number | string | null | undefined>;

export function roundHalf(value: number): number {
  return Math.floor(value * 2 + 0.5) / 2;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function finiteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function pick(criteria: CriteriaValues | null | undefined, ...keys: string[]): number | null {
  if (!criteria) return null;
  for (const key of keys) {
    const value = finiteNumber(criteria[key]);
    if (value !== null) return value;
  }
  return null;
}

export function ieltsCriteriaValues(criteria: CriteriaValues | null | undefined): [number, number, number, number] | null {
  const ta = pick(criteria, "ta", "taskAchievement", "taskResponse", "task_achievement", "task_response");
  const cc = pick(criteria, "cc", "coherenceCohesion", "coherence_cohesion", "coherenceCohesion");
  const lr = pick(criteria, "lr", "lexicalResource", "lexical_resource");
  const gra = pick(criteria, "gra", "grammaticalRange", "grammatical_range", "grammar");
  if ([ta, cc, lr, gra].some((value) => value === null)) return null;
  return [ta as number, cc as number, lr as number, gra as number];
}

export function ieltsTaskBand(criteria: CriteriaValues | null | undefined): number | null {
  const values = ieltsCriteriaValues(criteria);
  if (!values) return null;
  if (values.some((value) => value < 0 || value > 9)) return null;
  return clamp(roundHalf(values.reduce((sum, value) => sum + value, 0) / 4), 0, 9);
}

export function ieltsOverallWritingBand(task1: number | null | undefined, task2: number | null | undefined): number | null {
  const first = finiteNumber(task1);
  const second = finiteNumber(task2);
  if (first === null && second === null) return null;
  if (first === null) return clamp(roundHalf(second as number), 0, 9);
  if (second === null) return clamp(roundHalf(first), 0, 9);
  return clamp(roundHalf((first + 2 * second) / 3), 0, 9);
}

export function multilevelTaskMax(id?: string | null, fallback?: number | null): number {
  const explicit = finiteNumber(fallback);
  if (explicit !== null && explicit > 0) return explicit;
  return MULTILEVEL_WRITING_MAX[String(id ?? "")] ?? 6;
}

export function multilevelTaskScore(criteria: CriteriaValues | null | undefined, maxScore = 6): number | null {
  const content = pick(criteria, "content", "taskCoverage", "task_coverage");
  const organization = pick(criteria, "organization", "organisation", "cohesion", "ideaDevelopment", "idea_development");
  const vocabulary = pick(criteria, "vocabulary", "lexicalResource", "lexical");
  const grammar = pick(criteria, "grammar", "grammaticalRange", "gra");
  if ([content, organization, vocabulary, grammar].some((value) => value === null)) return null;
  const values = [content as number, organization as number, vocabulary as number, grammar as number];
  if (values.some((value) => value < 0 || value > maxScore)) return null;
  return clamp(roundHalf(values.reduce((sum, value) => sum + value, 0) / 4), 0, maxScore);
}

export function convertMultilevelWriting(rawTotal: number | null | undefined): number | null {
  const raw = finiteNumber(rawTotal);
  if (raw === null || raw < 0 || raw > 16) return null;
  const index = Math.round(raw * 2);
  if (Math.abs(raw * 2 - index) > 1e-9) return null;
  return MULTILEVEL_WRITING_TABLE[index] ?? null;
}

export function multilevelCefr(standardScore: number | null | undefined): "A2" | "B1" | "B2" | "C1" | null {
  const score = finiteNumber(standardScore);
  if (score === null) return null;
  if (score >= 65) return "C1";
  if (score >= 51) return "B2";
  if (score >= 38) return "B1";
  return "A2";
}

export interface MultilevelWritingTaskInput {
  id?: string | null;
  maxScore?: number | null;
  max?: number | null;
  criteria?: CriteriaValues | null;
  taskScore?: number | string | null;
  rawScore?: number | string | null;
  score?: number | string | null;
}

export interface MultilevelWritingOverall {
  rawTotal: number | null;
  rawMax: number | null;
  standardScore: number | null;
  cefrLevel: "A2" | "B1" | "B2" | "C1" | null;
  parts: Array<{ id: string | null; taskScore: number | null; maxScore: number }>;
}

export function multilevelWritingOverall(
  tasks: MultilevelWritingTaskInput[],
  options: { partial?: boolean } = {},
): MultilevelWritingOverall {
  const parts = tasks.map((task) => {
    const maxScore = multilevelTaskMax(task.id, task.maxScore ?? task.max);
    let taskScore = multilevelTaskScore(task.criteria, maxScore);
    if (taskScore === null) {
      const raw = finiteNumber(task.taskScore ?? task.rawScore ?? task.score);
      taskScore = raw === null ? null : clamp(roundHalf(raw), 0, maxScore);
    }
    return { id: task.id ?? null, taskScore, maxScore };
  });
  const rawMax = parts.reduce((sum, part) => sum + part.maxScore, 0);
  if (parts.some((part) => part.taskScore === null)) {
    return { rawTotal: null, rawMax, standardScore: null, cefrLevel: null, parts };
  }
  const rawTotal = roundHalf(parts.reduce((sum, part) => sum + (part.taskScore as number), 0));
  if (options.partial) {
    return { rawTotal, rawMax, standardScore: null, cefrLevel: null, parts };
  }
  const standardScore = convertMultilevelWriting(rawTotal);
  return { rawTotal, rawMax, standardScore, cefrLevel: multilevelCefr(standardScore), parts };
}

export interface WritingDraftPart {
  id: string;
  max?: number | null;
  criteria?: CriteriaValues | null;
  rawScore?: number | string | null;
  taskScore?: number | string | null;
  taskType?: string | null;
}

export interface LiveWritingSummary {
  program: WritingProgram;
  parts: Array<{ id: string; taskScore: number | null; maxScore: number; taskType: "task1" | "task2" | null }>;
  overallBand: number | null;
  overallScore: number | null;
  rawTotal: number | null;
  rawMax: number | null;
  cefrLevel: "A2" | "B1" | "B2" | "C1" | null;
}

function ieltsTaskType(part: WritingDraftPart, index: number, total: number): "task1" | "task2" {
  const hint = `${part.taskType ?? ""} ${part.id}`.toLowerCase();
  if (hint.includes("task2") || hint.includes("essay_task2")) return "task2";
  if (hint.includes("task1") || hint.includes("essay_task1")) return "task1";
  return total >= 2 && index === 1 ? "task2" : "task1";
}

/** Live teacher calculation while a score form is being edited (never invents scores for missing criteria). */
export function liveWritingSummary(
  program: WritingProgram,
  draftParts: WritingDraftPart[],
  options: { partial?: boolean } = {},
): LiveWritingSummary {
  if (program === "MULTILEVEL") {
    const tasks = draftParts.map((part) => {
      const maxScore = multilevelTaskMax(part.id, part.max);
      const explicit = finiteNumber(part.taskScore ?? part.rawScore);
      const computed = multilevelTaskScore(part.criteria, maxScore);
      const taskScore = explicit ?? computed;
      return {
        id: part.id,
        maxScore,
        max: maxScore,
        taskScore,
      };
    });
    const overall = multilevelWritingOverall(tasks, { partial: options.partial });
    return {
      program,
      parts: tasks.map((task, index) => ({
        id: task.id,
        taskScore: overall.parts[index]?.taskScore ?? task.taskScore,
        maxScore: overall.parts[index]?.maxScore ?? task.maxScore,
        taskType: null,
      })),
      overallBand: null,
      overallScore: overall.standardScore,
      rawTotal: overall.rawTotal,
      rawMax: overall.rawMax,
      cefrLevel: overall.cefrLevel,
    };
  }
  const parts = draftParts.map((part, index) => {
    const maxScore = finiteNumber(part.max) ?? 9;
    const explicit = finiteNumber(part.taskScore ?? part.rawScore);
    let taskScore = explicit === null ? null : clamp(roundHalf(explicit), 0, 9);
    if (taskScore === null) taskScore = ieltsTaskBand(part.criteria);
    return {
      id: part.id,
      taskScore,
      maxScore,
      taskType: ieltsTaskType(part, index, draftParts.length),
    };
  });
  const task1 = parts.find((part) => part.taskType === "task1")?.taskScore ?? null;
  const task2 = parts.find((part) => part.taskType === "task2")?.taskScore ?? null;
  const overallBand = ieltsOverallWritingBand(task1, task2);
  return {
    program,
    parts,
    overallBand,
    overallScore: null,
    rawTotal: null,
    rawMax: null,
    cefrLevel: null,
  };
}

export const calculateWritingAverage = liveWritingSummary;
