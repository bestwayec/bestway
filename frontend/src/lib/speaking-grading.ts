/** Deterministic IELTS and Multilevel Speaking rubric arithmetic shared by teacher and student views. */
export type SpeakingProgram = "IELTS" | "MULTILEVEL";

export const IELTS_SPEAKING_CRITERIA = [
  "fluencyCoherence",
  "lexicalResource",
  "grammaticalRange",
  "pronunciation",
] as const;
export const IELTS_SPEAKING_KEYS = ["fluency", "lexical", "grammar", "pronunciation"] as const;
export const MULTILEVEL_SPEAKING_CRITERIA = [
  "taskCoverage",
  "grammar",
  "vocabulary",
  "cohesion",
  "ideaDevelopment",
] as const;
export const MULTILEVEL_SPEAKING_PART_IDS = ["1.1", "1.2", "2", "3"] as const;
export const MULTILEVEL_SPEAKING_PART_MAX: Record<string, number> = {
  "1.1": 5,
  "1.2": 5,
  "2": 5,
  "3": 6,
};

/** Official Multilevel Speaking /21 raw -> /75 standard score table (0.5 raw steps). */
const MULTILEVEL_SPEAKING_TABLE = [
  0, 10, 11, 13, 15, 17, 19, 21, 23, 24, 26, 27, 29, 30, 32, 33, 35, 37, 38, 39,
  40, 42, 43, 45, 46, 47, 49, 50, 51, 52, 54, 56, 57, 59, 61, 63, 64, 65, 67, 69,
  71, 73, 75,
];

export type SpeakingCriteriaValues = Record<string, number | string | null | undefined>;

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

function pick(criteria: SpeakingCriteriaValues | null | undefined, ...keys: string[]): number | null {
  if (!criteria) return null;
  for (const key of keys) {
    const value = finiteNumber(criteria[key]);
    if (value !== null) return value;
  }
  return null;
}

function ieltsValues(criteria: SpeakingCriteriaValues | null | undefined): [number, number, number, number] | null {
  const fluency = pick(criteria, "fluency", "fluencyCoherence", "fluency_coherence", "fc");
  const lexical = pick(criteria, "lexical", "lexicalResource", "lexical_resource", "lr");
  const grammar = pick(criteria, "grammar", "grammaticalRange", "grammatical_range", "gra");
  const pronunciation = pick(criteria, "pronunciation", "p");
  if ([fluency, lexical, grammar, pronunciation].some((value) => value === null)) return null;
  return [fluency as number, lexical as number, grammar as number, pronunciation as number];
}

/** Overall IELTS Speaking Band = mean of the 4 criteria rounded to the nearest 0.5. */
export function ieltsSpeakingBand(criteria: SpeakingCriteriaValues | null | undefined): number | null {
  const values = ieltsValues(criteria);
  if (!values) return null;
  if (values.some((value) => value < 0 || value > 9)) return null;
  return clamp(roundHalf(values.reduce((sum, value) => sum + value, 0) / 4), 0, 9);
}

export const ieltsSpeakingAverage = ieltsSpeakingBand;

export function multilevelSpeakingPartMax(id?: string | null, fallback?: number | null): number {
  const explicit = finiteNumber(fallback);
  if (explicit !== null && explicit > 0) return explicit;
  return MULTILEVEL_SPEAKING_PART_MAX[String(id ?? "")] ?? 5;
}

export function multilevelSpeakingCriteriaValues(
  criteria: SpeakingCriteriaValues | null | undefined,
): [number, number, number, number, number] | null {
  const taskCoverage = pick(criteria, "taskCoverage", "task_coverage", "content", "taskFulfilment");
  const grammar = pick(criteria, "grammar", "grammaticalRange", "grammatical_range");
  const vocabulary = pick(criteria, "vocabulary", "lexicalResource", "lexical_resource", "lexical");
  const cohesion = pick(criteria, "cohesion", "coherence", "organization", "organisation", "fluencyCohesion");
  const ideaDevelopment = pick(criteria, "ideaDevelopment", "idea_development", "development");
  if ([taskCoverage, grammar, vocabulary, cohesion, ideaDevelopment].some((value) => value === null)) return null;
  return [
    taskCoverage as number,
    grammar as number,
    vocabulary as number,
    cohesion as number,
    ideaDevelopment as number,
  ];
}

export function multilevelSpeakingPartScore(
  criteria: SpeakingCriteriaValues | null | undefined,
  maxScore = 5,
  options: { partId?: string | null; forCovered?: boolean | null; againstCovered?: boolean | null } = {},
): number | null {
  const values = multilevelSpeakingCriteriaValues(criteria);
  if (!values) return null;
  if (values.some((value) => value < 0 || value > maxScore)) return null;
  let score = clamp(roundHalf(values.reduce((sum, value) => sum + value, 0) / 5), 0, maxScore);
  if (String(options.partId ?? "") === "3" && score >= 6 && !(options.forCovered === true && options.againstCovered === true)) {
    score = Math.min(score, 5.5);
  }
  return score;
}

export function convertMultilevelSpeaking(rawTotal: number | null | undefined): number | null {
  const raw = finiteNumber(rawTotal);
  if (raw === null || raw < 0 || raw > 21) return null;
  const index = Math.round(raw * 2);
  if (Math.abs(raw * 2 - index) > 1e-9) return null;
  return MULTILEVEL_SPEAKING_TABLE[index] ?? null;
}

export function multilevelSpeakingCefr(standardScore: number | null | undefined): "A2" | "B1" | "B2" | "C1" | null {
  const score = finiteNumber(standardScore);
  if (score === null) return null;
  if (score >= 65) return "C1";
  if (score >= 51) return "B2";
  if (score >= 38) return "B1";
  return "A2";
}

export interface MultilevelSpeakingPartInput {
  id?: string | null;
  maxScore?: number | null;
  max?: number | null;
  criteria?: SpeakingCriteriaValues | null;
  taskScore?: number | string | null;
  rawScore?: number | string | null;
  score?: number | string | null;
  forCovered?: boolean | null;
  againstCovered?: boolean | null;
}

export interface MultilevelSpeakingOverall {
  rawTotal: number | null;
  rawMax: number | null;
  standardScore: number | null;
  cefrLevel: "A2" | "B1" | "B2" | "C1" | null;
  parts: Array<{ id: string | null; taskScore: number | null; maxScore: number }>;
}

export function multilevelSpeakingOverall(
  partsInput: MultilevelSpeakingPartInput[],
  options: { partial?: boolean } = {},
): MultilevelSpeakingOverall {
  const parts = partsInput.map((part) => {
    const maxScore = multilevelSpeakingPartMax(part.id, part.maxScore ?? part.max);
    let taskScore = multilevelSpeakingPartScore(part.criteria, maxScore, {
      partId: part.id,
      forCovered: part.forCovered,
      againstCovered: part.againstCovered,
    });
    if (taskScore === null) {
      const raw = finiteNumber(part.taskScore ?? part.rawScore ?? part.score);
      taskScore = raw === null ? null : clamp(roundHalf(raw), 0, maxScore);
    }
    return { id: part.id ?? null, taskScore, maxScore };
  });
  const rawMax = parts.reduce((sum, part) => sum + part.maxScore, 0);
  if (parts.some((part) => part.taskScore === null)) {
    return { rawTotal: null, rawMax, standardScore: null, cefrLevel: null, parts };
  }
  const rawTotal = roundHalf(parts.reduce((sum, part) => sum + (part.taskScore as number), 0));
  if (options.partial) {
    return { rawTotal, rawMax, standardScore: null, cefrLevel: null, parts };
  }
  const standardScore = convertMultilevelSpeaking(rawTotal);
  return { rawTotal, rawMax, standardScore, cefrLevel: multilevelSpeakingCefr(standardScore), parts };
}

export interface SpeakingDraftPart {
  id: string;
  max?: number | null;
  criteria?: SpeakingCriteriaValues | null;
  rawScore?: number | string | null;
  taskScore?: number | string | null;
  forCovered?: boolean | null;
  againstCovered?: boolean | null;
}

export interface LiveSpeakingSummary {
  program: SpeakingProgram;
  parts: Array<{ id: string; taskScore: number | null; maxScore: number }>;
  overallBand: number | null;
  overallScore: number | null;
  rawTotal: number | null;
  rawMax: number | null;
  cefrLevel: "A2" | "B1" | "B2" | "C1" | null;
}

/** Live teacher calculation while speaking criterion scores are being edited. */
export function liveSpeakingSummary(
  program: SpeakingProgram,
  draftParts: SpeakingDraftPart[],
  options: { partial?: boolean } = {},
): LiveSpeakingSummary {
  if (program === "MULTILEVEL") {
    const tasks = draftParts.map((part) => {
      const maxScore = multilevelSpeakingPartMax(part.id, part.max);
      const computed = multilevelSpeakingPartScore(part.criteria, maxScore, {
        partId: part.id,
        forCovered: part.forCovered,
        againstCovered: part.againstCovered,
      });
      const explicit = finiteNumber(part.taskScore ?? part.rawScore);
      return { id: part.id, maxScore, taskScore: computed ?? (explicit === null ? null : clamp(roundHalf(explicit), 0, maxScore)) };
    });
    const overall = multilevelSpeakingOverall(tasks, { partial: options.partial });
    return {
      program,
      parts: tasks.map((task, index) => ({
        id: task.id,
        taskScore: overall.parts[index]?.taskScore ?? task.taskScore,
        maxScore: overall.parts[index]?.maxScore ?? task.maxScore,
      })),
      overallBand: null,
      overallScore: overall.standardScore,
      rawTotal: overall.rawTotal,
      rawMax: overall.rawMax,
      cefrLevel: overall.cefrLevel,
    };
  }
  const parts = draftParts.map((part) => {
    const maxScore = finiteNumber(part.max) ?? 9;
    const computed = ieltsSpeakingBand(part.criteria);
    const explicit = finiteNumber(part.taskScore ?? part.rawScore);
    const taskScore = computed ?? (explicit === null ? null : clamp(roundHalf(explicit), 0, 9));
    return { id: part.id, taskScore, maxScore };
  });
  const first = parts[0] ?? null;
  return {
    program,
    parts,
    overallBand: first?.taskScore ?? null,
    overallScore: null,
    rawTotal: null,
    rawMax: null,
    cefrLevel: null,
  };
}

export const calculateSpeakingAverage = liveSpeakingSummary;

export function ieltsOverallMockBand(bands: Array<number | null | undefined>): number | null {
  const values = bands.map(finiteNumber).filter((value): value is number => value !== null);
  if (!values.length) return null;
  return clamp(roundHalf(values.reduce((sum, value) => sum + value, 0) / values.length), 0, 9);
}

export function multilevelOverallMockScore(scores: Array<number | null | undefined>): number | null {
  const values = scores.map(finiteNumber).filter((value): value is number => value !== null);
  if (!values.length) return null;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10;
}
