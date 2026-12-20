import type { ListeningSchedule } from "./listening-schedule";

export const FINAL_REVIEW_SECONDS = 120;
export const DEFAULT_PART_READING_SECONDS = 0;

export type ListeningExamStage =
  | "IDLE"
  | "PART_1"
  | "PART_2"
  | "PART_3"
  | "PART_4"
  | "PART_5"
  | "PART_6"
  | "FINAL_REVIEW"
  | "READY_TO_SUBMIT";

export type ListeningPartSubphase = "reading" | "playing" | "ended";

export interface ListeningPartSpec {
  groupId: string;
  partNumber: number;
  readingSeconds?: number;
  durationSec?: number | null;
  startSec?: number | null;
  endSec?: number | null;
}

export interface ListeningExamState {
  attemptId: string;
  stage: ListeningExamStage;
  partIndex: number;
  subphase: ListeningPartSubphase;
  startedAtMs: number | null;
  partStartedAtMs: number | null;
  reviewStartedAtMs: number | null;
  readingLeftSec: number;
  audioOffsetSec: number;
  reviewSecondsLeft: number;
  totalParts: number;
}

export type ListeningExamEvent =
  | { type: "START_EXAM"; nowMs: number }
  | { type: "TICK"; nowMs: number }
  | { type: "PART_AUDIO_ENDED"; nowMs: number }
  | { type: "COMPLETE_REVIEW" };

export interface ListeningControlPolicy {
  canStartExam: boolean;
  canPause: boolean;
  canSeek: boolean;
  canRewind: boolean;
  canFastForward: boolean;
  canChangeSpeed: boolean;
  canAdjustVolume: boolean;
  hasNativeControls: boolean;
}

export function partStageForIndex(
  index: number,
): "PART_1" | "PART_2" | "PART_3" | "PART_4" | "PART_5" | "PART_6" {
  switch (index) {
    case 0:
      return "PART_1";
    case 1:
      return "PART_2";
    case 2:
      return "PART_3";
    case 3:
      return "PART_4";
    case 4:
      return "PART_5";
    default:
      return "PART_6";
  }
}

export function effectivePartDuration(part: ListeningPartSpec | undefined): number | null {
  if (!part) return null;
  if (part.endSec != null && part.startSec != null && part.endSec > part.startSec) {
    return part.endSec - part.startSec;
  }
  if (part.durationSec != null && part.durationSec > 0) {
    return part.durationSec;
  }
  return null;
}

export function createInitialListeningState(attemptId: string, totalParts = 4): ListeningExamState {
  return {
    attemptId,
    stage: "IDLE",
    partIndex: 0,
    subphase: "reading",
    startedAtMs: null,
    partStartedAtMs: null,
    reviewStartedAtMs: null,
    readingLeftSec: 0,
    audioOffsetSec: 0,
    reviewSecondsLeft: FINAL_REVIEW_SECONDS,
    totalParts: Math.max(1, totalParts),
  };
}

/**
 * Overall Listening section timer MUST stay paused while in `IDLE` and only tick
 * once the candidate starts the exam (through `PART_1..PART_4` and `FINAL_REVIEW`).
 */
export function isListeningTimerRunning(state: ListeningExamState): boolean {
  return state.stage !== "IDLE" && state.stage !== "READY_TO_SUBMIT";
}

/**
 * Time before "Start Listening Exam" (instructions, device check) that the server gives back to the
 * countdown when the first part starts. Mirrors `PRE_START_ALLOWANCE_SECONDS` in
 * `backend-django/apps/core/ielts_listening.py`.
 */
export const LISTENING_PRE_START_ALLOWANCE_MS = 15 * 60_000;

/** How much of the pre-start time the server gives back when the candidate presses Start now. */
export function listeningPreStartShiftMs(attemptStartedAtMs: number | null | undefined, nowMs: number): number {
  if (attemptStartedAtMs == null || !Number.isFinite(attemptStartedAtMs)) return 0;
  return Math.max(0, Math.min(LISTENING_PRE_START_ALLOWANCE_MS, nowMs - attemptStartedAtMs));
}

/**
 * The countdown shown while the Listening exam is still `IDLE` (paused): the time the candidate will
 * have once they press Start — the full section duration, never more than the deadline allows after
 * the pre-start time is given back. It does not depend on the wall clock while the allowance lasts,
 * so it stays frozen instead of silently ticking down before the exam begins.
 */
export function listeningPausedRemainingMs({
  deadlineMs,
  nowMs,
  attemptStartedAtMs,
  sectionDurationMs,
}: {
  deadlineMs: number;
  nowMs: number;
  attemptStartedAtMs?: number | null;
  sectionDurationMs?: number | null;
}): number {
  const granted = deadlineMs - nowMs + listeningPreStartShiftMs(attemptStartedAtMs, nowMs);
  const full = sectionDurationMs != null && sectionDurationMs > 0 ? sectionDurationMs : Number.POSITIVE_INFINITY;
  return Math.max(0, Math.min(full, granted));
}

export function listeningAllowedControls(
  mode: "exam" | "practice",
  state?: ListeningExamState,
): ListeningControlPolicy {
  if (mode === "practice") {
    return {
      canStartExam: true,
      canPause: true,
      canSeek: true,
      canRewind: true,
      canFastForward: true,
      canChangeSpeed: true,
      canAdjustVolume: true,
      hasNativeControls: false,
    };
  }
  return {
    canStartExam: state ? state.stage === "IDLE" : true,
    canPause: false,
    canSeek: false,
    canRewind: false,
    canFastForward: false,
    canChangeSpeed: false,
    canAdjustVolume: true,
    hasNativeControls: false,
  };
}

function enterPart(
  state: ListeningExamState,
  partIndex: number,
  parts: ListeningPartSpec[],
  nowMs: number,
): ListeningExamState {
  const part = parts[partIndex];
  const readingSec = Math.max(0, part?.readingSeconds ?? DEFAULT_PART_READING_SECONDS);
  return {
    ...state,
    stage: partStageForIndex(partIndex),
    partIndex,
    subphase: readingSec > 0 ? "reading" : "playing",
    partStartedAtMs: nowMs,
    readingLeftSec: readingSec,
    audioOffsetSec: 0,
    totalParts: Math.max(1, parts.length),
  };
}

function advanceAfterPart(
  state: ListeningExamState,
  parts: ListeningPartSpec[],
  nowMs: number,
): ListeningExamState {
  if (state.partIndex + 1 < parts.length) {
    return enterPart(state, state.partIndex + 1, parts, nowMs);
  }
  return {
    ...state,
    stage: "FINAL_REVIEW",
    subphase: "ended",
    reviewStartedAtMs: nowMs,
    reviewSecondsLeft: FINAL_REVIEW_SECONDS,
    readingLeftSec: 0,
    audioOffsetSec: 0,
  };
}

export function transitionListeningState(
  state: ListeningExamState,
  event: ListeningExamEvent,
  parts: ListeningPartSpec[],
): ListeningExamState {
  const safeParts = parts.length > 0 ? parts : [{ groupId: "p1", partNumber: 1 }];

  switch (event.type) {
    case "START_EXAM": {
      if (state.stage !== "IDLE") return state;
      const started: ListeningExamState = {
        ...state,
        startedAtMs: event.nowMs,
      };
      return enterPart(started, 0, safeParts, event.nowMs);
    }

    case "PART_AUDIO_ENDED": {
      if (
        state.stage === "IDLE" ||
        state.stage === "FINAL_REVIEW" ||
        state.stage === "READY_TO_SUBMIT"
      ) {
        return state;
      }
      return advanceAfterPart(state, safeParts, event.nowMs);
    }

    case "COMPLETE_REVIEW": {
      if (state.stage !== "FINAL_REVIEW") return state;
      return {
        ...state,
        stage: "READY_TO_SUBMIT",
        subphase: "ended",
        reviewSecondsLeft: 0,
      };
    }

    case "TICK": {
      if (state.stage === "IDLE" || state.stage === "READY_TO_SUBMIT") {
        return state;
      }
      if (state.stage === "FINAL_REVIEW") {
        const reviewStart = state.reviewStartedAtMs ?? event.nowMs;
        const elapsedSec = Math.max(0, (event.nowMs - reviewStart) / 1000);
        const left = Math.max(0, Math.ceil(FINAL_REVIEW_SECONDS - elapsedSec));
        if (left <= 0) {
          return {
            ...state,
            stage: "READY_TO_SUBMIT",
            subphase: "ended",
            reviewSecondsLeft: 0,
          };
        }
        if (left === state.reviewSecondsLeft) return state;
        return { ...state, reviewSecondsLeft: left };
      }

      // Active part (PART_1..PART_4)
      let current = state;
      // Guard loop in case multiple parts finished while backgrounded/reloading.
      for (let hops = 0; hops < safeParts.length + 1; hops++) {
        if (current.stage === "FINAL_REVIEW" || current.stage === "READY_TO_SUBMIT") {
          return transitionListeningState(current, event, safeParts);
        }
        const part = safeParts[current.partIndex];
        const readingSec = Math.max(0, part?.readingSeconds ?? DEFAULT_PART_READING_SECONDS);
        const partStart = current.partStartedAtMs ?? event.nowMs;
        const elapsedSec = Math.max(0, (event.nowMs - partStart) / 1000);

        if (elapsedSec < readingSec) {
          const readingLeftSec = Math.ceil(readingSec - elapsedSec);
          if (
            current.subphase === "reading" &&
            current.readingLeftSec === readingLeftSec &&
            current.audioOffsetSec === 0
          ) {
            return current;
          }
          return {
            ...current,
            subphase: "reading",
            readingLeftSec,
            audioOffsetSec: 0,
          };
        }

        const playElapsed = elapsedSec - readingSec;
        const duration = effectivePartDuration(part);
        if (duration != null && playElapsed >= duration) {
          const finishedAtMs = partStart + (readingSec + duration) * 1000;
          current = advanceAfterPart(current, safeParts, finishedAtMs);
          continue;
        }

        return {
          ...current,
          subphase: "playing",
          readingLeftSec: 0,
          audioOffsetSec: playElapsed,
        };
      }
      return current;
    }
  }
}

const STORAGE_PREFIX = "bw_listening_machine_";

export function loadListeningExamState(attemptId: string): ListeningExamState | null {
  if (typeof window === "undefined" || !attemptId) return null;
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${attemptId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ListeningExamState>;
    if (!parsed || typeof parsed !== "object" || typeof parsed.stage !== "string") return null;
    return {
      attemptId,
      stage: parsed.stage as ListeningExamStage,
      partIndex: typeof parsed.partIndex === "number" ? Math.max(0, parsed.partIndex) : 0,
      subphase:
        parsed.subphase === "reading" || parsed.subphase === "playing" || parsed.subphase === "ended"
          ? parsed.subphase
          : "reading",
      startedAtMs: typeof parsed.startedAtMs === "number" ? parsed.startedAtMs : null,
      partStartedAtMs: typeof parsed.partStartedAtMs === "number" ? parsed.partStartedAtMs : null,
      reviewStartedAtMs: typeof parsed.reviewStartedAtMs === "number" ? parsed.reviewStartedAtMs : null,
      readingLeftSec: typeof parsed.readingLeftSec === "number" ? parsed.readingLeftSec : 0,
      audioOffsetSec: typeof parsed.audioOffsetSec === "number" ? parsed.audioOffsetSec : 0,
      reviewSecondsLeft:
        typeof parsed.reviewSecondsLeft === "number" ? parsed.reviewSecondsLeft : FINAL_REVIEW_SECONDS,
      totalParts: typeof parsed.totalParts === "number" && parsed.totalParts > 0 ? parsed.totalParts : 4,
    };
  } catch {
    return null;
  }
}

export function saveListeningExamState(state: ListeningExamState): void {
  if (typeof window === "undefined" || !state.attemptId) return;
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${state.attemptId}`, JSON.stringify(state));
  } catch {
    // ignore storage quota failures
  }
}

/**
 * Reconstructs the exact Listening state on reload from persisted client state and/or
 * server-side `attempt.listeningSchedule`, advancing clocks deterministically to `nowMs`.
 */
export function recoverListeningExamState(
  attemptId: string,
  parts: ListeningPartSpec[],
  nowMs: number,
  persisted?: ListeningExamState | null,
  serverScheduleMap?: Record<string, ListeningSchedule> | null,
): ListeningExamState {
  const safeParts = parts.length > 0 ? parts : [{ groupId: "p1", partNumber: 1 }];
  let base = persisted ?? createInitialListeningState(attemptId, safeParts.length);

  // If server schedule exists for any part and local state was still IDLE (or behind), reconcile from server.
  if (serverScheduleMap) {
    let latestServerIdx = -1;
    let latestSchedule: ListeningSchedule | null = null;
    safeParts.forEach((part, idx) => {
      const sched = serverScheduleMap[part.groupId];
      if (sched?.startedAt) {
        latestServerIdx = idx;
        latestSchedule = sched;
      }
    });
    if (latestServerIdx >= 0 && latestSchedule) {
      const sched = latestSchedule as ListeningSchedule;
      const schedStartMs = Date.parse(sched.startedAt);
      const effectiveStartMs = Number.isFinite(schedStartMs) ? schedStartMs : nowMs;
      if (base.stage === "IDLE" || latestServerIdx > base.partIndex) {
        const mergedParts = safeParts.map((p, idx) =>
          idx === latestServerIdx
            ? {
                ...p,
                readingSeconds: sched.readingSeconds ?? p.readingSeconds,
                durationSec: sched.durationSec ?? p.durationSec,
              }
            : p,
        );
        base = {
          ...base,
          startedAtMs: base.startedAtMs ?? effectiveStartMs,
          stage: partStageForIndex(latestServerIdx),
          partIndex: latestServerIdx,
          partStartedAtMs: effectiveStartMs,
          subphase: "reading",
          totalParts: safeParts.length,
        };
        return transitionListeningState(base, { type: "TICK", nowMs }, mergedParts);
      }
    }
  }

  if (base.stage === "IDLE" || base.stage === "READY_TO_SUBMIT") {
    return { ...base, totalParts: safeParts.length };
  }
  return transitionListeningState(
    { ...base, totalParts: safeParts.length },
    { type: "TICK", nowMs },
    safeParts,
  );
}
