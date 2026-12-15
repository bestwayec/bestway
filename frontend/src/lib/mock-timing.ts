import type { MockExamType, MockSkill } from "./types";

/**
 * Frontend mirror of backend `apps/core/exam_timing.py` (BESTWAY CBT 3.2).
 *
 * Standard IELTS CBT timing profile:
 * - Listening: 30 minutes total (covering Parts 1-4; or audio-derived when durationMinutes is null)
 * - Reading: 60 minutes total (shared across Passages 1-3)
 * - Writing: 60 minutes total (shared across Task 1 & Task 2; 20m / 40m are recommendations only)
 * - Speaking: no mandatory overall section timer (null; task-level recording limits & classroom close caps still apply)
 * - Timed subtotal (L + R + W): 150 minutes (unspecified Speaking is never added).
 *
 * Multilevel keeps its fixed specification durations (45 / 60 / 60 / 30 min).
 */
export const LISTENING_REVIEW_SEC = 120;
export const IELTS_LISTENING_PREVIEW_SEC = 30;
export const FALLBACK_LISTENING_SEC = 30 * 60;
export const DEFAULT_SECTION_MIN = 60;

export const SAT_MODULE_MINUTES: Record<string, number> = {
  rw_module_1: 32,
  rw_module_2: 32,
  math_module_1: 35,
  math_module_2: 35,
};

export const IELTS_STANDARD_MINUTES: Partial<Record<MockSkill, number | null>> = {
  listening: 30,
  reading: 60,
  writing: 60,
  speaking: null,
};

export const MULTILEVEL_SPEC_MINUTES: Partial<Record<MockSkill, number>> = {
  listening: 45,
  reading: 60,
  writing: 60,
  speaking: 30,
};

export interface TimingGroupInput {
  partNumber?: number | null;
  unitIndex?: number | null;
  audioKey?: string | null;
  audioUrl?: string | null;
  audioDurationSec?: number | null;
  audioStartSeconds?: number | null;
  audioEndSeconds?: number | null;
  startSec?: number | null;
  endSec?: number | null;
}

export interface TimingSectionInput {
  skill: MockSkill;
  durationMinutes?: number | null;
  groups?: TimingGroupInput[];
}

export function isIeltsType(examType?: MockExamType | string | null): boolean {
  return examType === "ielts_academic" || examType === "ielts_general";
}

function finiteNumber(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

function groupStartSeconds(g: TimingGroupInput): number | null {
  const s = finiteNumber(g.audioStartSeconds) ?? finiteNumber(g.startSec);
  return s != null && s >= 0 ? s : null;
}

function groupEndSeconds(g: TimingGroupInput): number | null {
  const e = finiteNumber(g.audioEndSeconds) ?? finiteNumber(g.endSec);
  return e != null && e > 0 ? e : null;
}

interface NormalizedListeningPart {
  dedupeKey: string;
  startSec: number | null;
  endSec: number | null;
  audioDurationSec: number | null;
}

/**
 * Returns per-Part positive audio durations in seconds without double-counting
 * continuation groups in the same Listening Part (even when each group carries
 * a distinct per-group `/mock/groups/:id/audio` proxy URL) or shared single-audio
 * timestamp slices.
 */
export function uniqueListeningAudioParts(groups?: TimingGroupInput[]): number[] {
  const seen = new Set<string>();
  const parts: NormalizedListeningPart[] = [];

  (groups ?? []).forEach((g, idx) => {
    const startSec = groupStartSeconds(g);
    const endSec = groupEndSeconds(g);
    const rawDur = finiteNumber(g.audioDurationSec);
    const hasSlice = startSec != null && endSec != null && endSec > startSec;
    const hasPositiveDur = rawDur != null && rawDur > 0;
    if (!hasSlice && !hasPositiveDur && startSec == null) return;

    const partNo = finiteNumber(g.partNumber) ?? finiteNumber(g.unitIndex);
    const audioId = g.audioKey || g.audioUrl || "";
    let dedupeKey: string;
    if (partNo != null) {
      dedupeKey = `part:${partNo}`;
    } else if (audioId && (startSec != null || endSec != null)) {
      dedupeKey = `seg:${audioId}:${startSec ?? ""}:${endSec ?? ""}`;
    } else {
      dedupeKey = `idx:${idx}:${audioId}`;
    }

    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    parts.push({
      dedupeKey,
      startSec,
      endSec,
      audioDurationSec: hasPositiveDur ? rawDur : null,
    });
  });

  // Detect shared full-file audioDurationSec across timestamped parts (e.g., all 4 parts
  // carry the same 21:21 = 1281s container duration while slicing via startSec/endSec).
  const positiveRawDurs = parts
    .map((p) => p.audioDurationSec)
    .filter((d): d is number => d != null && d > 0);
  const sharedFullDuration =
    parts.length > 1 &&
    parts.every((p) => p.startSec != null) &&
    positiveRawDurs.length > 0 &&
    positiveRawDurs.every((d) => d === positiveRawDurs[0])
      ? positiveRawDurs[0]
      : null;

  const sortedStarts = parts
    .map((p) => p.startSec)
    .filter((s): s is number => s != null)
    .sort((a, b) => a - b);

  const out: number[] = [];
  for (const part of parts) {
    let sec: number | null = null;
    if (part.startSec != null && part.endSec != null && part.endSec > part.startSec) {
      sec = Math.ceil(part.endSec - part.startSec);
    } else if (part.startSec != null && sharedFullDuration != null) {
      const nextStart = sortedStarts.find((s) => s > part.startSec!);
      if (nextStart != null) {
        sec = Math.ceil(nextStart - part.startSec);
      } else if (sharedFullDuration > part.startSec) {
        sec = Math.ceil(sharedFullDuration - part.startSec);
      }
    }
    if (sec == null && part.audioDurationSec != null && part.audioDurationSec > 0) {
      sec = Math.round(part.audioDurationSec);
    }
    if (sec != null && Number.isFinite(sec) && sec > 0) {
      out.push(sec);
    }
  }
  return out;
}

export function listeningRequiredSeconds(
  groups?: TimingGroupInput[],
  examType?: MockExamType | string | null,
): number {
  const parts = uniqueListeningAudioParts(groups);
  if (parts.length === 0) return 0;
  const audioSum = parts.reduce((acc, s) => acc + s, 0);
  const preview = isIeltsType(examType) ? IELTS_LISTENING_PREVIEW_SEC * parts.length : 0;
  return audioSum + preview + LISTENING_REVIEW_SEC;
}

export function validateListeningScheduleFit(
  section: TimingSectionInput | undefined,
  examType?: MockExamType | string | null,
): string | null {
  if (!section || section.skill !== "listening" || !isIeltsType(examType)) return null;
  const mins = section.durationMinutes;
  if (mins == null || !Number.isFinite(mins) || mins <= 0) return null;
  const required = listeningRequiredSeconds(section.groups, examType);
  if (required <= 0) return null;
  const allowed = mins * 60;
  if (required > allowed) {
    const reqMin = Math.ceil(required / 60);
    return `Listening audio schedule requires ${reqMin} min (${required}s including preview and 2 min review), exceeding configured ${mins} min.`;
  }
  return null;
}

export function sectionDisplayMinutes(
  section: TimingSectionInput,
  examType?: MockExamType | string | null,
): number | null {
  if (examType === "sat" || section.skill in SAT_MODULE_MINUTES) {
    const mins = section.durationMinutes;
    return mins != null && Number.isFinite(mins) && mins > 0 ? mins : (SAT_MODULE_MINUTES[section.skill] ?? 32);
  }
  if (examType === "multilevel") {
    return MULTILEVEL_SPEC_MINUTES[section.skill] ?? 60;
  }
  if (section.skill === "speaking") {
    return null;
  }
  if (section.skill === "listening") {
    if (section.durationMinutes != null && section.durationMinutes > 0) {
      return section.durationMinutes;
    }
    const audioSec = uniqueListeningAudioParts(section.groups).reduce((a, b) => a + b, 0);
    return audioSec > 0 ? Math.ceil((audioSec + LISTENING_REVIEW_SEC) / 60) : 30;
  }
  return section.durationMinutes != null && section.durationMinutes > 0
    ? section.durationMinutes
    : DEFAULT_SECTION_MIN;
}

export function displayTotalMinutes(
  sections: TimingSectionInput[],
  examType?: MockExamType | string | null,
): number | null {
  let sum = 0;
  for (const sec of sections) {
    const mins = sectionDisplayMinutes(sec, examType);
    if (mins != null) sum += mins;
  }
  return sum > 0 ? sum : null;
}

export function isStandardIeltsTiming(
  sections: TimingSectionInput[],
  examType?: MockExamType | string | null,
): boolean {
  if (!isIeltsType(examType)) return false;
  return sections.every((sec) => {
    const expected = IELTS_STANDARD_MINUTES[sec.skill];
    const actual = sec.durationMinutes ?? null;
    return actual === expected;
  });
}
