"use client";

import * as React from "react";
import { Clock, FastForward, FileText, Pause, Play, Rewind, Volume2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { EXAM_VOLUME_EVENT, broadcastVolume, loadExamSettings } from "@/lib/exam-settings";
import type { AudioTimestampItem } from "@/lib/types";
import { SPEEDS } from "./practice-tools";
import { listeningPosition, reviewSecondsLeft, type ListeningPosition, type ListeningSchedule } from "@/lib/listening-schedule";
import {
  listeningAllowedControls,
  type ListeningExamState,
  type ListeningPartSpec,
} from "@/lib/listening-exam-machine";
import { cn } from "@/lib/utils";

const REVIEW_SEC = 120;

function fmt(totalSec: number): string {
  const s = Math.max(0, Math.ceil(totalSec));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Global in-memory Blob cache (url -> objectUrl).
 * Once an audio URL is fetched as a Blob, cache the resulting object URL so subsequent
 * renders or part switches reuse the cached Blob URL with 0ms network latency!
 */
export const mediaBlobCache = new Map<string, string>();
/**
 * Global in-memory audio duration cache (url / timelineKey -> duration in seconds).
 * Preserves valid total duration across Listening part switches and component remounts so
 * jumping to P4 never displays `17:12/00:00` or resets the scrubber thumb to the far left.
 */
export const mediaDurationCache = new Map<string, number>();

export async function fetchAudioBlobUrl(url: string, signal?: AbortSignal): Promise<string> {
  const cached = mediaBlobCache.get(url);
  if (cached) return cached;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  mediaBlobCache.set(url, objectUrl);
  return objectUrl;
}

export function clearMediaBlobCache(): void {
  for (const objectUrl of mediaBlobCache.values()) {
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {
      /* ignore */
    }
  }
  mediaBlobCache.clear();
  mediaDurationCache.clear();
}

function timelineCacheKey(timestamps?: AudioTimestampItem[] | null): string | null {
  if (!timestamps || timestamps.length === 0) return null;
  const sig = [...timestamps]
    .sort((a, b) => a.partNumber - b.partNumber)
    .map((ts) => `${ts.partNumber}:${Math.round(ts.startSec)}:${ts.endSec != null ? Math.round(ts.endSec) : ""}`)
    .join("|");
  return `tl:${sig}`;
}

export function inferDurationFromTimestamps(
  timestamps?: AudioTimestampItem[] | null,
  endSec?: number | null,
): number {
  let best = 0;
  if (endSec != null && Number.isFinite(endSec) && endSec > best) best = endSec;
  for (const ts of timestamps ?? []) {
    const candidate = ts.endSec ?? ts.audioEndSeconds ?? 0;
    if (Number.isFinite(candidate) && candidate > best) best = candidate;
  }
  return best;
}

export function clampPlaybackTime(sec: number, duration: number): number {
  const safe = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  if (Number.isFinite(duration) && duration > 0) {
    return Math.min(safe, duration);
  }
  return safe;
}

export function resolveActiveTimestampPart(
  timestamps: AudioTimestampItem[] | null | undefined,
  currentTime: number,
  fallbackPart?: number | null,
): number | null {
  if (!timestamps || timestamps.length === 0) return fallbackPart ?? null;
  const sorted = [...timestamps].sort((a, b) => a.startSec - b.startSec);
  const safeTime = Number.isFinite(currentTime) ? Math.max(0, currentTime) : 0;
  let matched: number | null = null;
  for (const ts of sorted) {
    if (safeTime + 0.5 >= ts.startSec) {
      matched = ts.partNumber;
    }
  }
  return matched ?? fallbackPart ?? sorted[0]?.partNumber ?? null;
}

export interface UnifiedListeningPart extends ListeningPartSpec {
  src: string;
  label: string;
}

export interface ListeningPartGroupLike {
  id: string;
  hasAudio?: boolean;
  audioUrl?: string | null;
  audioDurationSec?: number | null;
  partNumber?: number | null;
  startSec?: number | null;
  endSec?: number | null;
  audioStartSeconds?: number | null;
  audioEndSeconds?: number | null;
  stimulusRef?: unknown;
  audioScript?: string | null;
}

export interface ResolvedListeningPartMedia<T extends ListeningPartGroupLike = ListeningPartGroupLike> {
  audioGroup: T;
  src: string;
  hasAudio: boolean;
  startSec: number | null;
  endSec: number | null;
  durationSec: number | null;
  script: string | null;
}

function normalizeAudioPath(url: string): string {
  if (url.startsWith("/api/") || url.startsWith("http://") || url.startsWith("https://") || url.startsWith("blob:") || url.startsWith("data:")) {
    return url;
  }
  return `/api/backend${url.startsWith("/") ? url : `/${url}`}`;
}

/**
 * Single canonical audio & transcript resolver for Listening parts.
 * Both Exam mode (UnifiedListeningExamBar) and Practice mode (ExamGroupBlock / PlainListeningAudio)
 * call this helper so they always resolve the exact same recording, slice timestamps, and transcript.
 */
export function resolveListeningPartMedia<T extends ListeningPartGroupLike>({
  unitGroups,
  fallbackGroup,
  partNumber,
  attemptId,
  strict,
  audioTimestamps = [],
  sharedSingleAudioUrl = null,
  listeningSchedule = null,
  practiceScripts = null,
}: {
  unitGroups?: T[];
  fallbackGroup: T;
  partNumber: number;
  attemptId: string;
  strict: boolean;
  audioTimestamps?: AudioTimestampItem[] | null;
  sharedSingleAudioUrl?: string | null;
  listeningSchedule?: Record<string, ListeningSchedule> | null;
  practiceScripts?: Map<string, string | undefined> | null;
}): ResolvedListeningPartMedia<T> {
  const members = unitGroups && unitGroups.length > 0 ? unitGroups : [fallbackGroup];
  const timestamps = audioTimestamps ?? [];
  const partTs = timestamps.find((ts) => ts.partNumber === partNumber);

  const audioGroup =
    members.find((g) => Boolean(listeningSchedule?.[g.id])) ??
    members.find((g) => Boolean(g.hasAudio) && partTs?.groupId != null && g.id === partTs.groupId) ??
    members.find((g) => Boolean(g.hasAudio)) ??
    fallbackGroup;

  const matchedTs =
    timestamps.find((ts) => ts.groupId === audioGroup.id) ??
    partTs;

  const stimTs =
    audioGroup.stimulusRef && typeof audioGroup.stimulusRef === "object"
      ? (audioGroup.stimulusRef as { startSec?: number | null; endSec?: number | null })
      : null;

  const startSec =
    audioGroup.startSec ??
    audioGroup.audioStartSeconds ??
    stimTs?.startSec ??
    matchedTs?.startSec ??
    matchedTs?.audioStartSeconds ??
    null;
  const endSec =
    audioGroup.endSec ??
    audioGroup.audioEndSeconds ??
    stimTs?.endSec ??
    matchedTs?.endSec ??
    matchedTs?.audioEndSeconds ??
    null;

  const tsMaxEnd = inferDurationFromTimestamps(timestamps, endSec);
  const groupDur = audioGroup.audioDurationSec != null && audioGroup.audioDurationSec > 0 ? audioGroup.audioDurationSec : 0;
  const durationSec = Math.max(groupDur, tsMaxEnd) > 0 ? Math.max(groupDur, tsMaxEnd) : null;

  const src = audioGroup.hasAudio
    ? `/api/backend/mock/groups/${audioGroup.id}/audio${strict ? `?attemptId=${attemptId}` : ""}`
    : sharedSingleAudioUrl
      ? normalizeAudioPath(sharedSingleAudioUrl)
      : "";

  const orderedForScript = [audioGroup, ...members.filter((m) => m.id !== audioGroup.id)];
  let script: string | null = null;
  for (const m of orderedForScript) {
    const candidate = practiceScripts?.get(m.id) ?? m.audioScript ?? null;
    if (typeof candidate === "string" && candidate.trim()) {
      script = candidate;
      break;
    }
  }

  return {
    audioGroup,
    src,
    hasAudio: Boolean(src),
    startSec,
    endSec,
    durationSec,
    script,
  };
}

/**
 * Unified CD-IELTS Listening Exam Header Bar:
 * Single continuous flow `IDLE -> PART_1..PART_4 -> FINAL_REVIEW -> READY_TO_SUBMIT`.
 * Volume is always accessible; pause/seek/rewind/speed controls are strictly absent.
 */
export function UnifiedListeningExamBar({
  state,
  parts,
  onStartExam,
  onPartAudioEnded,
}: {
  state: ListeningExamState;
  parts: UnifiedListeningPart[];
  onStartExam: () => void;
  onPartAudioEnded: () => void;
}) {
  const t = useTranslations("mock.examTools");
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  const [volume, setVolume] = React.useState(() => (typeof window === "undefined" ? 1 : loadExamSettings().volume));
  const [objectUrl, setObjectUrl] = React.useState<string | null>(null);
  const [loadedSrc, setLoadedSrc] = React.useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = React.useState(0);
  const [needsGesture, setNeedsGesture] = React.useState(false);
  const [buffering, setBuffering] = React.useState(false);
  const [mediaError, setMediaError] = React.useState(false);
  const endedPartRef = React.useRef<number | null>(null);
  const policy = listeningAllowedControls("exam", state);

  const activePart = parts[state.partIndex] ?? parts[0];
  const src = activePart?.src ?? "";
  const baseSec = activePart?.startSec != null && activePart.startSec > 0 ? activePart.startSec : 0;
  const endSec = activePart?.endSec ?? null;

  React.useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume]);

  React.useEffect(() => {
    const onVolume = (event: Event) => {
      const next = Number((event as CustomEvent<number>).detail);
      if (Number.isFinite(next)) setVolume(next);
    };
    window.addEventListener(EXAM_VOLUME_EVENT, onVolume);
    return () => window.removeEventListener(EXAM_VOLUME_EVENT, onVolume);
  }, []);

  // Reset ended guard when switching parts
  React.useEffect(() => {
    endedPartRef.current = null;
    setMediaError(false);
    setBuffering(false);
  }, [state.partIndex]);

  // Fetch audio blob ONLY after exam starts and when active part has a recording
  React.useEffect(() => {
    if (state.stage === "IDLE" || state.stage === "FINAL_REVIEW" || state.stage === "READY_TO_SUBMIT" || !src) {
      return;
    }
    if (src.startsWith("blob:") || src.startsWith("data:")) {
      setObjectUrl(src);
      setLoadedSrc(src);
      return;
    }
    const cached = mediaBlobCache.get(src);
    if (cached) {
      setObjectUrl(cached);
      setLoadedSrc(src);
      return;
    }
    let alive = true;
    const ctrl = new AbortController();
    fetchAudioBlobUrl(src, ctrl.signal)
      .then((blobUrl) => {
        if (alive) {
          setObjectUrl(blobUrl);
          setLoadedSrc(src);
        }
      })
      .catch(() => {
        if (alive) {
          setObjectUrl(src);
          setLoadedSrc(src);
        }
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [src, state.stage, reloadNonce]);

  const tryPlay = React.useCallback(
    async (offsetSec: number) => {
      const el = audioRef.current;
      if (!el || !objectUrl || loadedSrc !== src) return;
      try {
        const target = baseSec + Math.max(0, offsetSec);
        if (
          Math.abs(el.currentTime - target) > 0.75 ||
          el.currentTime < baseSec ||
          (endSec != null && endSec > 0 && el.currentTime >= endSec)
        ) {
          el.currentTime = target;
        }
        await el.play();
        setNeedsGesture(false);
      } catch {
        setNeedsGesture(true);
      }
    },
    [baseSec, endSec, loadedSrc, objectUrl, src],
  );

  React.useEffect(() => {
    if (
      state.stage === "IDLE" ||
      state.stage === "FINAL_REVIEW" ||
      state.stage === "READY_TO_SUBMIT" ||
      state.subphase !== "playing" ||
      !objectUrl ||
      loadedSrc !== src ||
      needsGesture
    ) {
      return;
    }
    const el = audioRef.current;
    if (el && el.paused) {
      void tryPlay(state.audioOffsetSec);
    }
  }, [loadedSrc, needsGesture, objectUrl, src, state.audioOffsetSec, state.stage, state.subphase, tryPlay]);

  const fireEndedOnce = React.useCallback(() => {
    if (endedPartRef.current === state.partIndex) return;
    endedPartRef.current = state.partIndex;
    audioRef.current?.pause();
    onPartAudioEnded();
  }, [onPartAudioEnded, state.partIndex]);

  const handleTimeUpdate = () => {
    const el = audioRef.current;
    if (!el || endSec == null || endSec <= 0) return;
    if (el.currentTime >= endSec) {
      fireEndedOnce();
    }
  };

  const reloadMedia = () => {
    if (src) mediaBlobCache.delete(src);
    setMediaError(false);
    setBuffering(false);
    setLoadedSrc(null);
    setObjectUrl(null);
    setReloadNonce((n) => n + 1);
  };

  const isPartStage =
    state.stage === "PART_1" ||
    state.stage === "PART_2" ||
    state.stage === "PART_3" ||
    state.stage === "PART_4" ||
    state.stage === "PART_5" ||
    state.stage === "PART_6";

  const statusText =
    state.stage === "IDLE"
      ? t("listeningTimerLocked")
      : state.stage === "FINAL_REVIEW"
      ? t("listeningReview", { time: fmt(state.reviewSecondsLeft) })
      : state.stage === "READY_TO_SUBMIT"
      ? t("listeningReadyToSubmit")
      : state.subphase === "reading"
      ? t("listeningReading", { time: fmt(state.readingLeftSec) })
      : mediaError
      ? ""
      : needsGesture
      ? t("listeningInterrupted")
      : buffering
      ? t("listeningBuffering")
      : loadedSrc !== src
      ? t("listeningLoadingMedia")
      : t("listeningPlaying");

  const nextPartSrc = parts[state.partIndex + 1]?.src ?? "";
  const shouldPreloadNext = Boolean(
    isPartStage && nextPartSrc && nextPartSrc !== src && !nextPartSrc.startsWith("blob:"),
  );

  return (
    <div
      data-testid="unified-listening-bar"
      data-listening-stage={state.stage}
      className="mb-1.5 shrink-0 rounded-field border border-border bg-surface px-3 py-2"
    >
      {shouldPreloadNext && (
        <audio
          key={`preload-${nextPartSrc}`}
          src={nextPartSrc}
          preload="metadata"
          aria-hidden="true"
          className="hidden"
          data-testid="listening-next-part-preload"
        />
      )}
      {isPartStage && objectUrl && (
        <audio
          ref={audioRef}
          src={objectUrl}
          preload="auto"
          controlsList="nodownload noplaybackrate"
          onContextMenu={(e) => e.preventDefault()}
          onWaiting={() => setBuffering(true)}
          onStalled={() => setBuffering(true)}
          onPlaying={() => {
            setBuffering(false);
            setMediaError(false);
          }}
          onTimeUpdate={handleTimeUpdate}
          onEnded={fireEndedOnce}
          onError={() => setMediaError(true)}
        >
          <track kind="captions" />
        </audio>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {policy.canStartExam && state.stage === "IDLE" ? (
          <Button size="sm" data-testid="start-listening-exam" onClick={onStartExam}>
            <Play className="size-3.5" aria-hidden />
            {t("startListeningExam")}
          </Button>
        ) : isPartStage && needsGesture && state.subphase === "playing" ? (
          <Button size="sm" onClick={() => void tryPlay(state.audioOffsetSec)}>
            <Play className="size-3.5" aria-hidden />
            {t("listeningResume")}
          </Button>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-chip border border-brand/30 bg-brand-subtle px-2.5 py-1 text-xs font-semibold text-brand-subtle-fg tabular-nums">
            <Clock className="size-3.5" aria-hidden />
            {isPartStage
              ? t("listeningPartOf", { current: state.partIndex + 1, total: state.totalParts })
              : state.stage === "FINAL_REVIEW"
              ? t("listeningReview", { time: fmt(state.reviewSecondsLeft) })
              : t("listeningReadyToSubmit")}
          </span>
        )}

        {policy.canAdjustVolume && (
          <label className="flex items-center gap-2 text-xs text-fg-muted">
            <Volume2 className="size-4 shrink-0" aria-hidden />
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={volume}
              aria-label={t("volume")}
              className="h-1.5 w-24 accent-brand sm:w-28"
              onChange={(e) => broadcastVolume(Number(e.target.value))}
            />
          </label>
        )}

        {statusText && (
          <span
            role="status"
            aria-live="polite"
            data-testid={state.stage === "FINAL_REVIEW" ? "listening-final-review" : "listening-stage-status"}
            className={cn(
              "ml-auto text-xs font-semibold tabular-nums sm:text-sm",
              state.stage === "FINAL_REVIEW" ? "text-warning" : "text-fg-muted",
            )}
          >
            {statusText}
          </span>
        )}

        {isPartStage && mediaError && (
          <div role="alert" className="flex min-w-0 basis-full items-center gap-2 text-xs font-medium text-danger">
            <span className="min-w-0 flex-1">{t("listeningMediaFailed")}</span>
            <Button size="sm" variant="outline" onClick={reloadMedia}>
              {t("listeningRetry")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Listening audio engine — spec §2.1 + Single Audio Part Timestamps (v0.8.0).
 * strict (exam full_test): play ONCE, no pause/rewind/ff, volume only.
 * After audio ends → 2:00 review countdown → onReviewComplete (auto-advance).
 * practice: compact single-row sticky audio bar with ±10s, speed, scrubber, volume, and Audioscript toggle.
 */
type ListeningAudioProps = {
  src: string;
  strict: boolean;
  startSec?: number | null;
  endSec?: number | null;
  /** Optional known total duration (seconds) from audio metadata or timestamps before `<audio>` metadata fires. */
  knownDurationSec?: number | null;
  partLabel?: string;
  activePartNumber?: number | null;
  timestamps?: AudioTimestampItem[] | null;
  onSelectPart?: (partNumber: number) => void;
  onEnded?: () => void;
  onReviewComplete?: () => void;
  /** Only the last part of the Listening section ends with the 2-minute check. */
  reviewAtEnd?: boolean;
  /** Timed IELTS exam: the server schedule recorded for this part (after a reload). */
  schedule?: ListeningSchedule | null;
  /** Timed IELTS exam: records the part's start on the server (reading time, then the recording). */
  startSchedule?: () => Promise<ListeningSchedule>;
  /** Server clock minus device clock, in ms. */
  serverOffsetMs?: number;
  /** Practice only: non-overlapping Audioscript toggle integrated into the compact bar. */
  hasScript?: boolean;
  scriptOpen?: boolean;
  onToggleScript?: () => void;
};

export function ListeningAudio(props: ListeningAudioProps) {
  return props.strict && props.startSchedule ? <ScheduledListeningAudio {...props} startSchedule={props.startSchedule} /> : <PlainListeningAudio {...props} />;
}

/**
 * Timed IELTS Listening on the server clock: Play records the start once; the questions can be
 * read for the reading time, then the recording plays once. A reload or a lost connection
 * resumes it at the point the server clock has reached; nothing is replayed or skipped back.
 */
function ScheduledListeningAudio({
  src,
  startSec,
  endSec,
  partLabel,
  onEnded,
  onReviewComplete,
  reviewAtEnd = true,
  schedule: initialSchedule = null,
  startSchedule,
  serverOffsetMs = 0,
}: ListeningAudioProps & { startSchedule: () => Promise<ListeningSchedule> }) {
  const t = useTranslations("mock.examTools");
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  const [volume, setVolume] = React.useState(() => (typeof window === "undefined" ? 1 : loadExamSettings().volume));
  React.useEffect(() => { if (audioRef.current) audioRef.current.volume = volume; }, [volume]);
  React.useEffect(() => {
    const onVolume = (event: Event) => { const next = Number((event as CustomEvent<number>).detail); if (Number.isFinite(next)) setVolume(next); };
    window.addEventListener(EXAM_VOLUME_EVENT, onVolume);
    return () => window.removeEventListener(EXAM_VOLUME_EVENT, onVolume);
  }, []);
  const [schedule, setSchedule] = React.useState<ListeningSchedule | null>(initialSchedule);
  const offsetRef = React.useRef(serverOffsetMs);
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const [needsGesture, setNeedsGesture] = React.useState(false);
  // Technical states of the media itself; none of them moves or resets the server schedule.
  const [buffering, setBuffering] = React.useState(false);
  const [mediaError, setMediaError] = React.useState(false);
  const [position, setPosition] = React.useState<ListeningPosition | null>(null);
  const [reviewLeft, setReviewLeft] = React.useState<number | null>(null);
  const [objectUrl, setObjectUrl] = React.useState<string | null>(null);
  const endedRef = React.useRef(false);
  const doneRef = React.useRef(false);
  const base = startSec != null && startSec > 0 ? startSec : 0;
  const partLength = endSec != null && endSec > base ? endSec - base : null;

  // The recording is fetched only after the start is recorded (the server opens it for this window).
  React.useEffect(() => {
    if (!schedule || objectUrl) return;
    let alive = true;
    const ctrl = new AbortController();
    fetchAudioBlobUrl(src, ctrl.signal).then((url) => { if (alive) setObjectUrl(url); }).catch(() => { if (alive) setObjectUrl(src); });
    // objectUrl is reset to null by "Retry" after a media error; this effect then loads it again.
    return () => { alive = false; ctrl.abort(); };
  }, [schedule, objectUrl, src]);

  const playFrom = React.useCallback(async (offsetSec: number) => {
    const el = audioRef.current;
    if (!el || !el.paused) return;
    try {
      el.currentTime = base + offsetSec;
      await el.play();
      setNeedsGesture(false);
    } catch {
      setNeedsGesture(true); // after a reload the browser waits for a click before sound
    }
  }, [base]);

  React.useEffect(() => {
    if (!schedule) return;
    const tick = () => {
      const el = audioRef.current;
      const known = partLength ?? (el && Number.isFinite(el.duration) && el.duration > 0 ? el.duration - base : null);
      const next = listeningPosition(schedule, Date.now() + offsetRef.current, known);
      setPosition(next);
      if (next.phase === "playing" && objectUrl && el && el.paused && !needsGesture) void playFrom(next.offsetSec);
      if (next.phase === "ended" && !endedRef.current) {
        endedRef.current = true;
        el?.pause();
        onEnded?.();
        if (reviewAtEnd) setReviewLeft(reviewSecondsLeft(next, REVIEW_SEC));
      }
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [schedule, objectUrl, needsGesture, playFrom, partLength, base, onEnded, reviewAtEnd]);

  React.useEffect(() => {
    if (reviewLeft == null) return;
    if (reviewLeft <= 0) { if (!doneRef.current) { doneRef.current = true; onReviewComplete?.(); } return; }
    const id = setTimeout(() => setReviewLeft((v) => (v == null ? v : v - 1)), 1000);
    return () => clearTimeout(id);
  }, [reviewLeft, onReviewComplete]);

  /** Loads the recording again after a failure; playback rejoins the server clock, never earlier. */
  function reloadMedia() {
    setMediaError(false);
    setBuffering(false);
    if (objectUrl && objectUrl.startsWith("blob:")) URL.revokeObjectURL(objectUrl);
    setObjectUrl(null);
  }

  function resume() {
    if (!schedule) return;
    const now = listeningPosition(schedule, Date.now() + offsetRef.current, partLength);
    if (now.phase === "playing") { setNeedsGesture(false); void playFrom(now.offsetSec); }
  }

  async function begin() {
    setBusy(true); setFailed(false);
    try {
      const next = await startSchedule();
      if (next.serverTime) offsetRef.current = Date.parse(next.serverTime) - Date.now();
      setSchedule(next);
    } catch {
      setFailed(true);
    } finally { setBusy(false); }
  }

  const status = !schedule ? null
    : position?.phase === "reading" ? t("listeningReading", { time: fmt(position.readingLeft) })
    : position?.phase === "playing" ? (mediaError ? null : needsGesture ? t("listeningInterrupted") : buffering ? t("listeningBuffering") : !objectUrl ? t("listeningLoadingMedia") : t("listeningPlaying"))
    : position?.phase === "ended" ? (reviewAtEnd ? null : t("listeningNextPart"))
    : null;

  return (
    <div className="rounded-field border border-border bg-bg-subtle px-2.5 py-1.5" data-testid="listening-scheduled">
      {objectUrl && (
        <audio
          ref={audioRef}
          src={objectUrl}
          preload="auto"
          controlsList="nodownload noplaybackrate"
          onContextMenu={(e) => e.preventDefault()}
          onWaiting={() => setBuffering(true)}
          onStalled={() => setBuffering(true)}
          onPlaying={() => { setBuffering(false); setMediaError(false); }}
          onTimeUpdate={() => {
            const el = audioRef.current;
            if (!el || endSec == null || endSec <= 0 || endedRef.current) return;
            if (el.currentTime >= endSec) {
              endedRef.current = true;
              el.pause();
              onEnded?.();
              if (reviewAtEnd) setReviewLeft(REVIEW_SEC);
            }
          }}
          onError={() => setMediaError(true)}
        >
          <track kind="captions" />
        </audio>
      )}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {!schedule ? (
          <Button size="sm" onClick={begin} disabled={busy}>
            <Play />
            {t("listeningPlayOnce")}
          </Button>
        ) : needsGesture && position?.phase === "playing" ? (
          <Button size="sm" onClick={resume}>
            <Play />
            {t("listeningResume")}
          </Button>
        ) : (
          <Button size="sm" disabled>
            <Play />
            {position?.phase === "ended" ? t("listeningPlayed") : position?.phase === "reading" ? t("listeningReadingButton") : t("listeningPlaying")}
          </Button>
        )}
        {startSec != null && startSec >= 0 && (
          <span className="inline-flex items-center gap-1 rounded-md bg-brand/10 px-2 py-0.5 text-xs font-semibold text-brand-subtle-fg tabular-nums">
            <Clock className="size-3" />
            {partLabel ? `${partLabel} · ` : ""}
            {fmt(startSec)}
            {endSec != null ? ` – ${fmt(endSec)}` : ""}
          </span>
        )}
        <label className="flex items-center gap-2 text-sm text-fg-muted">
          <Volume2 className="size-4" />
          <input type="range" min={0} max={1} step={0.05} value={volume} aria-label={t("volume")} className="h-1 w-28 accent-current"
            onChange={(e) => broadcastVolume(Number(e.target.value))} />
        </label>
        {status && <span className="ml-auto text-sm font-medium tabular-nums" role="status" aria-live="polite">{status}</span>}
        {reviewLeft != null && reviewLeft > 0 && (
          <span className="ml-auto text-sm font-semibold tabular-nums" aria-live="polite">{t("listeningReview", { time: fmt(reviewLeft) })}</span>
        )}
        {reviewLeft === 0 && <span className="ml-auto text-sm font-semibold text-warning">{t("listeningReviewOver")}</span>}
        {schedule && mediaError && position?.phase !== "ended" && (
          <div role="alert" className="flex min-w-0 basis-full flex-wrap items-center gap-2 text-xs font-medium text-danger" data-listening-error>
            <span className="min-w-0 flex-1">{t("listeningMediaFailed")}</span>
            <Button size="sm" variant="outline" onClick={reloadMedia}>{t("listeningRetry")}</Button>
          </div>
        )}
        {!schedule && (failed
          ? <p role="alert" className="min-w-0 basis-full text-xs font-medium text-danger">{t("listeningStartFailed")}</p>
          : <p className="min-w-0 flex-1 basis-72 text-xs leading-snug text-fg-muted">{t("listeningRulesScheduled")}</p>)}
      </div>
    </div>
  );
}

function PlainListeningAudio({
  src,
  strict,
  startSec,
  endSec,
  knownDurationSec,
  partLabel,
  activePartNumber,
  timestamps,
  onSelectPart,
  onEnded,
  onReviewComplete,
  reviewAtEnd = true,
  hasScript = false,
  scriptOpen = false,
  onToggleScript,
}: ListeningAudioProps) {
  const t = useTranslations("mock.examTools");
  const tp = useTranslations("mock.practiceTools");
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  // Volume is shared with Settings and every player of the exam window.
  const [volume, setVolume] = React.useState(() => (typeof window === "undefined" ? 1 : loadExamSettings().volume));
  React.useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume]);
  React.useEffect(() => {
    const onVolume = (event: Event) => {
      const next = Number((event as CustomEvent<number>).detail);
      if (Number.isFinite(next)) setVolume(next);
    };
    window.addEventListener(EXAM_VOLUME_EVENT, onVolume);
    return () => window.removeEventListener(EXAM_VOLUME_EVENT, onVolume);
  }, []);

  const [activeSrc, setActiveSrc] = React.useState<string>(() => {
    if (!src || src.startsWith("blob:") || src.startsWith("data:")) return src;
    return mediaBlobCache.get(src) ?? src;
  });

  const tlKey = React.useMemo(() => timelineCacheKey(timestamps), [timestamps]);
  const resolveSeedDuration = React.useCallback(
    (url: string, resolvedUrl: string) => {
      const cached =
        (url ? mediaDurationCache.get(url) : undefined) ??
        (resolvedUrl ? mediaDurationCache.get(resolvedUrl) : undefined) ??
        (tlKey ? mediaDurationCache.get(tlKey) : undefined);
      if (cached != null && Number.isFinite(cached) && cached > 0) return cached;
      const fromProp = knownDurationSec != null && Number.isFinite(knownDurationSec) && knownDurationSec > 0 ? knownDurationSec : 0;
      const fromTs = inferDurationFromTimestamps(timestamps, endSec);
      return Math.max(fromProp, fromTs);
    },
    [endSec, knownDurationSec, timestamps, tlKey],
  );

  const [started, setStarted] = React.useState(false);
  const [ended, setEnded] = React.useState(false);
  const [playing, setPlaying] = React.useState(false);
  const [duration, setDuration] = React.useState<number>(() => resolveSeedDuration(src, activeSrc));
  const [currentTime, setCurrentTime] = React.useState<number>(() =>
    clampPlaybackTime(startSec != null && startSec > 0 ? startSec : 0, resolveSeedDuration(src, activeSrc)),
  );
  const [speed, setSpeed] = React.useState(1);
  const [reviewLeft, setReviewLeft] = React.useState<number | null>(null);
  const durationRef = React.useRef(duration);
  durationRef.current = duration;
  const prevSrcRef = React.useRef(src);
  const doneRef = React.useRef(false);
  const endedByBoundRef = React.useRef(false);
  const freeSeekRef = React.useRef(false);
  const lastSeekSecRef = React.useRef<number | null>(null);
  const pendingSeekSecRef = React.useRef<number | null>(null);

  const recordValidDuration = React.useCallback(
    (candidate: number) => {
      if (!Number.isFinite(candidate) || candidate <= 0) return durationRef.current;
      if (src) mediaDurationCache.set(src, candidate);
      if (activeSrc) mediaDurationCache.set(activeSrc, candidate);
      if (tlKey) mediaDurationCache.set(tlKey, candidate);
      durationRef.current = candidate;
      setDuration((prev) => (prev === candidate ? prev : candidate));
      return candidate;
    },
    [activeSrc, src, tlKey],
  );

  const syncDurationFromElement = React.useCallback(
    (el: HTMLAudioElement | null) => {
      if (el && Number.isFinite(el.duration) && el.duration > 0) {
        return recordValidDuration(el.duration);
      }
      const seeded = resolveSeedDuration(src, activeSrc);
      if (seeded > 0 && durationRef.current <= 0) {
        durationRef.current = seeded;
        setDuration(seeded);
      }
      return Math.max(durationRef.current, seeded);
    },
    [activeSrc, recordValidDuration, resolveSeedDuration, src],
  );

  // Resolve blob URL only when `src` actually changes; never wipe a known valid `duration`.
  React.useEffect(() => {
    const srcChanged = prevSrcRef.current !== src;
    prevSrcRef.current = src;
    if (srcChanged) {
      const seeded = resolveSeedDuration(src, mediaBlobCache.get(src) ?? src);
      if (seeded > 0) {
        durationRef.current = seeded;
        setDuration(seeded);
      }
      setPlaying(false);
    }
    if (!src || src.startsWith("blob:") || src.startsWith("data:")) {
      setActiveSrc(src);
      return;
    }
    const cached = mediaBlobCache.get(src);
    if (cached) {
      setActiveSrc(cached);
      return;
    }
    let alive = true;
    const ctrl = new AbortController();
    fetchAudioBlobUrl(src, ctrl.signal)
      .then((blobUrl) => {
        if (!alive) return;
        const el = audioRef.current;
        if (el && !el.paused && el.currentTime > 0) {
          // Do not interrupt active playback; cached blob URL will be used on next reload/part switch.
          return;
        }
        setActiveSrc(blobUrl);
      })
      .catch(() => {
        if (alive) setActiveSrc(src);
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [src, resolveSeedDuration]);

  // Seed duration if metadata prop or timestamps arrive after mount without resetting a real duration.
  React.useEffect(() => {
    const seeded = resolveSeedDuration(src, activeSrc);
    if (seeded > 0 && durationRef.current <= 0) {
      durationRef.current = seeded;
      setDuration(seeded);
    }
  }, [activeSrc, resolveSeedDuration, src]);

  // Seek to startSec when switching Listening parts or when metadata loads.
  const applyStartSeek = React.useCallback(
    (targetSec: number | null | undefined) => {
      if (targetSec == null || targetSec < 0 || !Number.isFinite(targetSec)) return;
      const el = audioRef.current;
      const known = syncDurationFromElement(el);
      const clamped = clampPlaybackTime(targetSec, known);
      setCurrentTime(clamped);
      if (!el) {
        pendingSeekSecRef.current = clamped;
        return;
      }
      try {
        if (el.readyState >= 1) {
          el.currentTime = clamped;
          lastSeekSecRef.current = clamped;
          pendingSeekSecRef.current = null;
        } else {
          pendingSeekSecRef.current = clamped;
        }
      } catch {
        pendingSeekSecRef.current = clamped;
      }
    },
    [syncDurationFromElement],
  );

  React.useEffect(() => {
    lastSeekSecRef.current = null;
    endedByBoundRef.current = false;
    freeSeekRef.current = false;
    const known = syncDurationFromElement(audioRef.current);
    const target = clampPlaybackTime(startSec != null && startSec > 0 ? startSec : 0, known);
    setCurrentTime(target);
    if (startSec != null && startSec >= 0) {
      applyStartSeek(startSec);
    }
  }, [src, startSec, endSec, applyStartSeek, syncDurationFromElement]);

  // Review countdown (exactly 2 minutes, spec §2.1)
  React.useEffect(() => {
    if (reviewLeft == null) return;
    if (reviewLeft <= 0) {
      if (!doneRef.current) {
        doneRef.current = true;
        onReviewComplete?.();
      }
      return;
    }
    const id = setTimeout(() => setReviewLeft((v) => (v == null ? v : v - 1)), 1000);
    return () => clearTimeout(id);
  }, [reviewLeft, onReviewComplete]);

  function handleEnded() {
    setPlaying(false);
    setEnded(true);
    onEnded?.();
    if (strict && reviewAtEnd) setReviewLeft(REVIEW_SEC);
  }

  function handleMediaReady() {
    const el = audioRef.current;
    const known = syncDurationFromElement(el);
    const target =
      pendingSeekSecRef.current != null
        ? pendingSeekSecRef.current
        : startSec != null && startSec > 0 && lastSeekSecRef.current !== startSec
          ? startSec
          : null;
    if (target != null && el) {
      const clamped = clampPlaybackTime(target, known);
      try {
        el.currentTime = clamped;
        lastSeekSecRef.current = clamped;
        pendingSeekSecRef.current = null;
      } catch {
        // retry on next ready event
      }
      setCurrentTime(clamped);
    } else if (known > 0) {
      setCurrentTime((prev) => clampPlaybackTime(prev, known));
    }
  }

  function handleTimeUpdate() {
    const el = audioRef.current;
    if (!el) return;
    const known = syncDurationFromElement(el);
    if (endSec != null && endSec > 0 && el.currentTime >= endSec && (strict || !freeSeekRef.current)) {
      el.pause();
      const bound = clampPlaybackTime(endSec, known);
      try {
        el.currentTime = bound;
      } catch {
        // ignore seek clamp error
      }
      setCurrentTime(bound);
      setPlaying(false);
      if (strict && !endedByBoundRef.current) {
        endedByBoundRef.current = true;
        handleEnded();
      }
      return;
    }
    setCurrentTime(clampPlaybackTime(el.currentTime || 0, known));
  }

  if (!strict) {
    // Practice mode: compact single-row sticky audio bar (~48-52px) leaving >=75% viewport for questions.
    const effectiveDuration = duration > 0 ? duration : resolveSeedDuration(src, activeSrc);
    const clampedCurrentTime = clampPlaybackTime(currentTime, effectiveDuration);
    const activeTsPart = resolveActiveTimestampPart(timestamps, clampedCurrentTime, activePartNumber);

    const skip = (delta: number) => {
      const el = audioRef.current;
      if (!el) return;
      const known = syncDurationFromElement(el);
      const minTime = !freeSeekRef.current && startSec != null && startSec > 0 ? startSec : 0;
      const mediaMax = known > 0 ? known : Number.POSITIVE_INFINITY;
      const maxTime = !freeSeekRef.current && endSec != null && endSec > minTime ? Math.min(mediaMax, endSec) : mediaMax;
      const base = Number.isFinite(el.currentTime) && (el.currentTime > 0 || clampedCurrentTime === 0) ? el.currentTime : clampedCurrentTime;
      const next = clampPlaybackTime(Math.min(maxTime, Math.max(minTime, base + delta)), known);
      try {
        el.currentTime = next;
      } catch {
        pendingSeekSecRef.current = next;
      }
      setCurrentTime(next);
    };
    const togglePlay = () => {
      const el = audioRef.current;
      if (!el) return;
      const known = syncDurationFromElement(el);
      if (el.paused) {
        const minTime = !freeSeekRef.current && startSec != null && startSec > 0 ? startSec : 0;
        if (
          (!freeSeekRef.current && endSec != null && endSec > 0 && el.currentTime >= endSec - 0.15) ||
          el.currentTime < minTime
        ) {
          const target = clampPlaybackTime(minTime, known);
          try {
            el.currentTime = target;
          } catch {
            pendingSeekSecRef.current = target;
          }
          setCurrentTime(target);
        }
        void el.play().catch(() => {});
      } else {
        el.pause();
      }
    };
    const jumpToPartTimestamp = (ts: AudioTimestampItem) => {
      const el = audioRef.current;
      const known = syncDurationFromElement(el);
      const target = clampPlaybackTime(ts.startSec, known);
      freeSeekRef.current = (endSec != null && target >= endSec) || (startSec != null && target < startSec);
      lastSeekSecRef.current = target;
      setCurrentTime(target);
      if (el) {
        try {
          el.currentTime = target;
          if (el.readyState < 1) {
            pendingSeekSecRef.current = target;
          } else {
            pendingSeekSecRef.current = null;
          }
        } catch {
          pendingSeekSecRef.current = target;
        }
        void el.play().catch(() => {});
      } else {
        pendingSeekSecRef.current = target;
      }
      onSelectPart?.(ts.partNumber);
    };
    return (
      <div
        data-testid="practice-compact-audio-bar"
        className="flex min-h-11 items-center gap-1.5 overflow-x-auto py-0.5 text-xs whitespace-nowrap"
      >
        <audio
          ref={audioRef}
          src={activeSrc}
          preload="metadata"
          onLoadedMetadata={handleMediaReady}
          onDurationChange={() => {
            syncDurationFromElement(audioRef.current);
          }}
          onLoadedData={handleMediaReady}
          onCanPlay={handleMediaReady}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={handleTimeUpdate}
          onEnded={handleEnded}
        >
          <track kind="captions" />
        </audio>
        <Button
          type="button"
          size="sm"
          variant="subtle"
          onClick={togglePlay}
          aria-label={t(playing ? "listeningPause" : "listeningPlay")}
          className="h-8 shrink-0 gap-1 px-2.5 text-xs font-semibold"
        >
          {playing ? <Pause className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
          <span className="hidden sm:inline">{t(playing ? "listeningPause" : "listeningPlay")}</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => skip(-10)}
          className="h-8 shrink-0 px-2 text-xs"
        >
          <Rewind className="mr-1 size-3" aria-hidden />
          {tp("back10")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => skip(10)}
          className="h-8 shrink-0 px-2 text-xs"
        >
          <FastForward className="mr-1 size-3" aria-hidden />
          {tp("forward10")}
        </Button>
        <input
          type="range"
          min={0}
          max={effectiveDuration > 0 ? effectiveDuration : 100}
          step={0.5}
          value={effectiveDuration > 0 ? clampedCurrentTime : 0}
          aria-label={t("listeningSeek")}
          onChange={(e) => {
            const known = syncDurationFromElement(audioRef.current);
            const next = clampPlaybackTime(Number(e.target.value), known);
            freeSeekRef.current = (endSec != null && next >= endSec) || (startSec != null && next < startSec);
            if (audioRef.current) {
              try {
                audioRef.current.currentTime = next;
              } catch {
                pendingSeekSecRef.current = next;
              }
            }
            setCurrentTime(next);
          }}
          className="h-1.5 min-w-20 flex-1 accent-brand"
        />
        <span
          data-testid="practice-audio-time"
          className="shrink-0 font-mono text-[11px] text-fg-muted tabular-nums"
        >
          {fmt(clampedCurrentTime)}/{fmt(effectiveDuration)}
        </span>
        <select
          aria-label={tp("speed")}
          value={speed}
          onChange={(event) => {
            const value = Number(event.target.value);
            setSpeed(value);
            if (audioRef.current) audioRef.current.playbackRate = value;
          }}
          className="h-8 shrink-0 rounded-md border border-border bg-surface px-1.5 text-xs font-medium text-fg"
        >
          {SPEEDS.map((value) => (
            <option key={value} value={value}>
              {value}×
            </option>
          ))}
        </select>
        <label className="hidden shrink-0 items-center gap-1.5 text-fg-muted md:flex">
          <Volume2 className="size-3.5" aria-hidden />
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={volume}
            aria-label={t("volume")}
            className="h-1 w-16 accent-brand"
            onChange={(e) => broadcastVolume(Number(e.target.value))}
          />
        </label>
        {timestamps && timestamps.length > 0 && (
          <div className="flex shrink-0 items-center gap-1" role="group" aria-label={t("listeningPart", { number: activeTsPart ?? 1 })}>
            {timestamps.map((ts) => {
              const isActive = activeTsPart === ts.partNumber;
              return (
                <button
                  key={ts.partNumber}
                  type="button"
                  data-testid={`listening-part-jump-${ts.partNumber}`}
                  data-active={isActive ? "true" : undefined}
                  aria-pressed={isActive}
                  onClick={() => jumpToPartTimestamp(ts)}
                  className={cn(
                    "h-7 rounded border px-1.5 text-[11px] font-semibold transition-colors",
                    isActive
                      ? "border-brand bg-brand text-brand-fg shadow-xs"
                      : "border-border bg-surface text-fg hover:border-brand hover:text-brand",
                  )}
                  title={ts.label || t("listeningPart", { number: ts.partNumber })}
                >
                  P{ts.partNumber}
                </button>
              );
            })}
          </div>
        )}
        {hasScript && onToggleScript && (
          <Button
            type="button"
            size="sm"
            variant={scriptOpen ? "subtle" : "outline"}
            aria-pressed={scriptOpen}
            onClick={onToggleScript}
            data-testid="practice-audioscript-toggle"
            className="h-8 shrink-0 gap-1 px-2.5 text-xs font-semibold"
          >
            <FileText className="size-3.5" aria-hidden />
            <span>{tp(scriptOpen ? "hideScript" : "showScript")}</span>
          </Button>
        )}
      </div>
    );
  }

  async function playOnce() {
    const el = audioRef.current;
    if (!el || started) return;
    if (startSec != null && startSec > 0) {
      applyStartSeek(startSec);
    }
    setStarted(true);
    try {
      await el.play();
    } catch {
      setStarted(false);
    }
  }

  return (
    <div className="space-y-1 rounded-field border border-border bg-bg-subtle px-2.5 py-1.5">
      {/* Hidden audio: no native controls → no pause/seek UI. Volume via control below. */}
      <audio
        ref={audioRef}
        src={activeSrc}
        preload="auto"
        controlsList="nodownload noplaybackrate"
        onLoadedMetadata={() => {
          if (startSec != null && startSec > 0) {
            applyStartSeek(startSec);
          }
        }}
        onTimeUpdate={handleTimeUpdate}
        onEnded={handleEnded}
        onContextMenu={(e) => e.preventDefault()}
      >
        <track kind="captions" />
      </audio>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <Button size="sm" onClick={playOnce} disabled={started}>
          <Play />
          {started ? (ended ? t("listeningPlayed") : t("listeningPlaying")) : t("listeningPlayOnce")}
        </Button>
        {startSec != null && startSec >= 0 && (
          <span className="inline-flex items-center gap-1 rounded-md bg-brand/10 px-2 py-0.5 text-xs font-semibold text-brand-subtle-fg tabular-nums">
            <Clock className="size-3" />
            {partLabel ? `${partLabel} · ` : ""}
            {fmt(startSec)}
            {endSec != null ? ` – ${fmt(endSec)}` : ""}
          </span>
        )}
        <label className="flex items-center gap-2 text-sm text-fg-muted">
          <Volume2 className="size-4" />
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={volume}
            aria-label={t("volume")}
            className="h-1 w-28 accent-current"
            onChange={(e) => broadcastVolume(Number(e.target.value))}
          />
        </label>
        {reviewLeft != null && reviewLeft > 0 && (
          <span className="ml-auto text-sm font-semibold tabular-nums" aria-live="polite">
            {t("listeningReview", { time: fmt(reviewLeft) })}
          </span>
        )}
        {ended && strict && !reviewAtEnd && (
          <span className="ml-auto text-sm font-medium text-fg-muted" role="status">
            {t("listeningNextPart")}
          </span>
        )}
        {reviewLeft === 0 && (
          <span className="ml-auto text-sm font-semibold text-warning">
            {t("listeningReviewOver")}
          </span>
        )}
      </div>
      {!started && (
        <p className="text-xs text-fg-muted">
          {t("listeningRules")}
        </p>
      )}
    </div>
  );
}
