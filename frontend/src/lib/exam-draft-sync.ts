"use client";

import * as React from "react";

export const EXAM_DRAFT_STORAGE_PREFIX = "bw_exam_draft_v1:";

export type ExamSyncStatus = "idle" | "saving" | "synced" | "offline" | "retrying" | "error";

export interface ExamDraftPosition {
  sectionIndex?: number;
  sectionSkill?: string;
  partId?: string;
  questionId?: string;
  questionIndex?: number;
  questionNumber?: number;
  taskIndexBySkill?: Record<string, number>;
  listeningPartIndex?: number;
}

export interface ExamDraftRecord {
  version: 1;
  key: string;
  answers: Record<string, string>;
  position: ExamDraftPosition;
  pendingSync: boolean;
  updatedAt: number;
  secondsLeft?: number;
}

export function draftStorageKey(scopeKey: string): string {
  return `${EXAM_DRAFT_STORAGE_PREFIX}${scopeKey}`;
}

export function computeRetryBackoffMs(
  failureCount: number,
  baseMs = 1500,
  maxMs = 30_000,
): number {
  const safeCount = Math.max(1, Math.floor(failureCount));
  return Math.min(maxMs, baseMs * Math.pow(2, safeCount - 1));
}

export function loadExamDraft(scopeKey: string): ExamDraftRecord | null {
  if (typeof window === "undefined" || !scopeKey) return null;
  try {
    const raw = window.localStorage.getItem(draftStorageKey(scopeKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ExamDraftRecord>;
    if (!parsed || typeof parsed !== "object") return null;
    const answers =
      parsed.answers && typeof parsed.answers === "object" && !Array.isArray(parsed.answers)
        ? Object.fromEntries(
            Object.entries(parsed.answers).filter(
              (entry): entry is [string, string] => typeof entry[0] === "string" && typeof entry[1] === "string",
            ),
          )
        : {};
    const position =
      parsed.position && typeof parsed.position === "object" && !Array.isArray(parsed.position)
        ? (parsed.position as ExamDraftPosition)
        : {};
    return {
      version: 1,
      key: scopeKey,
      answers,
      position,
      pendingSync: Boolean(parsed.pendingSync),
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
      secondsLeft: typeof parsed.secondsLeft === "number" ? parsed.secondsLeft : undefined,
    };
  } catch {
    return null;
  }
}

function writeExamDraft(scopeKey: string, record: ExamDraftRecord): boolean {
  if (typeof window === "undefined" || !scopeKey) return false;
  try {
    window.localStorage.setItem(draftStorageKey(scopeKey), JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

export function saveExamDraftAnswers(
  scopeKey: string,
  answers: Record<string, string>,
  opts?: { pendingSync?: boolean; secondsLeft?: number },
): boolean {
  if (!scopeKey) return false;
  const existing = loadExamDraft(scopeKey);
  const next: ExamDraftRecord = {
    version: 1,
    key: scopeKey,
    answers: { ...answers },
    position: existing?.position ?? {},
    pendingSync: opts?.pendingSync ?? existing?.pendingSync ?? true,
    updatedAt: Date.now(),
    secondsLeft: opts?.secondsLeft !== undefined ? opts.secondsLeft : existing?.secondsLeft,
  };
  return writeExamDraft(scopeKey, next);
}

export function saveExamDraftPosition(
  scopeKey: string,
  patch: Partial<ExamDraftPosition>,
): boolean {
  if (!scopeKey) return false;
  const existing = loadExamDraft(scopeKey);
  const next: ExamDraftRecord = {
    version: 1,
    key: scopeKey,
    answers: existing?.answers ?? {},
    position: {
      ...(existing?.position ?? {}),
      ...patch,
    },
    pendingSync: existing?.pendingSync ?? false,
    updatedAt: Date.now(),
    secondsLeft: existing?.secondsLeft,
  };
  return writeExamDraft(scopeKey, next);
}

export function saveExamDraftTimerSnapshot(scopeKey: string, secondsLeft: number): boolean {
  if (!scopeKey || !Number.isFinite(secondsLeft)) return false;
  const existing = loadExamDraft(scopeKey);
  const next: ExamDraftRecord = {
    version: 1,
    key: scopeKey,
    answers: existing?.answers ?? {},
    position: existing?.position ?? {},
    pendingSync: existing?.pendingSync ?? false,
    updatedAt: Date.now(),
    secondsLeft: Math.max(0, Math.floor(secondsLeft)),
  };
  return writeExamDraft(scopeKey, next);
}

export function markExamDraftSynced(scopeKey: string): boolean {
  const existing = loadExamDraft(scopeKey);
  if (!existing) return false;
  return writeExamDraft(scopeKey, {
    ...existing,
    pendingSync: false,
    updatedAt: Date.now(),
  });
}

export function clearExamDraft(scopeKey: string): void {
  if (typeof window === "undefined" || !scopeKey) return;
  try {
    window.localStorage.removeItem(draftStorageKey(scopeKey));
  } catch {
    // Ignore storage removal errors
  }
}

export interface UseExamDraftSyncOptions {
  /** Unique localStorage scope key (e.g. `attemptId`, `ge:<examId>`, `entry:<examId>`). */
  scopeKey: string;
  /** Whether draft persistence and sync listeners are active. */
  enabled?: boolean;
  /** Optional remote persistence callback; when omitted, syncs locally and transitions to `synced` once online. */
  onSync?: (answers: Record<string, string>) => Promise<void>;
  /** Debounce window before flushing pending edits to `onSync` (default 1200ms). */
  debounceMs?: number;
  /** Initial backoff delay on sync failure (default 1500ms). */
  baseBackoffMs?: number;
  /** Maximum backoff delay (default 30000ms). */
  maxBackoffMs?: number;
}

export interface UseExamDraftSyncReturn {
  status: ExamSyncStatus;
  isOnline: boolean;
  hasPendingSync: boolean;
  /** Save the full answers map to localStorage immediately (0ms) and schedule debounced sync. */
  persistAnswers: (answers: Record<string, string>) => void;
  /** Immediately flush any pending local edits to `onSync` (returns true when flushed/clean). */
  flushPending: () => Promise<boolean>;
  /** Persist exact section/part/question position to localStorage immediately. */
  persistPosition: (patch: Partial<ExamDraftPosition>) => void;
  /** Persist remaining seconds snapshot without triggering React re-renders. */
  persistTimerSnapshot: (secondsLeft: number) => void;
  /** Remove local draft after confirmed submission or reset. */
  clearDraft: () => void;
}

function readNavigatorOnline(): boolean {
  if (typeof navigator === "undefined") return true;
  return navigator.onLine !== false;
}

export function useExamDraftSync({
  scopeKey,
  enabled = true,
  onSync,
  debounceMs = 1200,
  baseBackoffMs = 1500,
  maxBackoffMs = 30_000,
}: UseExamDraftSyncOptions): UseExamDraftSyncReturn {
  const [isOnline, setIsOnline] = React.useState<boolean>(() => readNavigatorOnline());
  const [status, setStatus] = React.useState<ExamSyncStatus>(() =>
    readNavigatorOnline() ? "idle" : "offline",
  );
  const [hasPendingSync, setHasPendingSync] = React.useState<boolean>(() => {
    if (!enabled) return false;
    return Boolean(loadExamDraft(scopeKey)?.pendingSync);
  });

  const onSyncRef = React.useRef(onSync);
  React.useEffect(() => {
    onSyncRef.current = onSync;
  }, [onSync]);

  const latestAnswersRef = React.useRef<Record<string, string>>(loadExamDraft(scopeKey)?.answers ?? {});
  const pendingRef = React.useRef<boolean>(hasPendingSync);
  const inFlightRef = React.useRef<Promise<boolean> | null>(null);
  const debounceTimerRef = React.useRef<number | null>(null);
  const retryTimerRef = React.useRef<number | null>(null);
  const failureCountRef = React.useRef<number>(0);

  const clearTimers = React.useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const flushPendingRef = React.useRef<() => Promise<boolean>>(async () => true);

  const flushPending = React.useCallback(async (): Promise<boolean> => {
    if (!enabled) return true;
    clearTimers();
    if (inFlightRef.current) {
      const priorOk = await inFlightRef.current;
      // If newer local edits arrived while the prior request was in flight, flush them now
      // before resolving so pre-submit callers never submit stale server state.
      if (pendingRef.current) {
        return flushPendingRef.current();
      }
      return priorOk;
    }
    if (!readNavigatorOnline()) {
      setIsOnline(false);
      setStatus("offline");
      return false;
    }
    if (!pendingRef.current) {
      setStatus((prev) => (prev === "offline" || prev === "error" ? "synced" : prev));
      return true;
    }

    const syncFn = onSyncRef.current;
    const snapshot = { ...latestAnswersRef.current };

    if (!syncFn) {
      pendingRef.current = false;
      setHasPendingSync(false);
      markExamDraftSynced(scopeKey);
      failureCountRef.current = 0;
      setStatus("synced");
      return true;
    }

    setStatus(failureCountRef.current > 0 ? "retrying" : "saving");
    const run = (async () => {
      try {
        await syncFn(snapshot);
        failureCountRef.current = 0;
        // If no newer local edits arrived while in flight, mark cleanly synced
        const stillSame =
          Object.keys(snapshot).length === Object.keys(latestAnswersRef.current).length &&
          Object.entries(snapshot).every(([k, v]) => latestAnswersRef.current[k] === v);
        if (stillSame) {
          pendingRef.current = false;
          setHasPendingSync(false);
          markExamDraftSynced(scopeKey);
          setStatus("synced");
          return true;
        }
        // Newer local edits arrived during flight — schedule an immediate follow-up flush
        debounceTimerRef.current = window.setTimeout(() => {
          void flushPendingRef.current();
        }, 150);
        return true;
      } catch {
        if (!readNavigatorOnline()) {
          setIsOnline(false);
          setStatus("offline");
          return false;
        }
        failureCountRef.current += 1;
        setStatus("error");
        const delay = computeRetryBackoffMs(failureCountRef.current, baseBackoffMs, maxBackoffMs);
        retryTimerRef.current = window.setTimeout(() => {
          void flushPendingRef.current();
        }, delay);
        return false;
      } finally {
        inFlightRef.current = null;
      }
    })();

    inFlightRef.current = run;
    return run;
  }, [baseBackoffMs, clearTimers, enabled, maxBackoffMs, scopeKey]);

  React.useEffect(() => {
    flushPendingRef.current = flushPending;
  }, [flushPending]);

  const persistAnswers = React.useCallback(
    (answers: Record<string, string>) => {
      latestAnswersRef.current = { ...answers };
      if (!enabled) return;
      saveExamDraftAnswers(scopeKey, latestAnswersRef.current, { pendingSync: true });
      pendingRef.current = true;
      setHasPendingSync(true);

      if (!readNavigatorOnline()) {
        clearTimers();
        setIsOnline(false);
        setStatus("offline");
        return;
      }

      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      if (!onSyncRef.current) {
        // Pure local-first exam (e.g. GE / Entry Exam before submit): saved immediately and synced while online
        pendingRef.current = false;
        setHasPendingSync(false);
        markExamDraftSynced(scopeKey);
        setStatus("synced");
        return;
      }
      setStatus("saving");
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        void flushPending();
      }, debounceMs);
    },
    [clearTimers, debounceMs, enabled, flushPending, scopeKey],
  );

  const persistPosition = React.useCallback(
    (patch: Partial<ExamDraftPosition>) => {
      if (!enabled) return;
      saveExamDraftPosition(scopeKey, patch);
    },
    [enabled, scopeKey],
  );

  const persistTimerSnapshot = React.useCallback(
    (secondsLeft: number) => {
      if (!enabled) return;
      saveExamDraftTimerSnapshot(scopeKey, secondsLeft);
    },
    [enabled, scopeKey],
  );

  const clearDraft = React.useCallback(() => {
    clearTimers();
    pendingRef.current = false;
    failureCountRef.current = 0;
    setHasPendingSync(false);
    clearExamDraft(scopeKey);
    setStatus(readNavigatorOnline() ? "idle" : "offline");
  }, [clearTimers, scopeKey]);

  React.useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const handleOffline = () => {
      clearTimers();
      setIsOnline(false);
      setStatus("offline");
    };
    const handleOnline = () => {
      setIsOnline(true);
      failureCountRef.current = 0;
      if (pendingRef.current) {
        void flushPending();
      } else {
        setStatus("synced");
      }
    };
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      clearTimers();
    };
  }, [clearTimers, enabled, flushPending]);

  return {
    status,
    isOnline,
    hasPendingSync,
    persistAnswers,
    flushPending,
    persistPosition,
    persistTimerSnapshot,
    clearDraft,
  };
}
