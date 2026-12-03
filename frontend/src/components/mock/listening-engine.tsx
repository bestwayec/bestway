"use client";

import * as React from "react";
import { Clock, Play, Volume2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { EXAM_VOLUME_EVENT, broadcastVolume, loadExamSettings } from "@/lib/exam-settings";
import type { AudioTimestampItem } from "@/lib/types";
import { PracticeAudioControls } from "./practice-tools";
import { listeningPosition, reviewSecondsLeft, type ListeningPosition, type ListeningSchedule } from "@/lib/listening-schedule";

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
}

/**
 * Listening audio engine — spec §2.1 + Single Audio Part Timestamps (v0.8.0).
 * strict (exam full_test): play ONCE, no pause/rewind/ff, volume only.
 * After audio ends → 2:00 review countdown → onReviewComplete (auto-advance).
 * practice: native controls, unlimited replay.
 * When `startSec` is provided (from Single Audio Timestamps or part switching),
 * automatically seeks `audioRef.current.currentTime = startSec`.
 */
type ListeningAudioProps = {
  src: string;
  strict: boolean;
  startSec?: number | null;
  endSec?: number | null;
  partLabel?: string;
  timestamps?: AudioTimestampItem[] | null;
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
  partLabel,
  timestamps,
  onEnded,
  onReviewComplete,
  reviewAtEnd = true,
}: ListeningAudioProps) {
  const t = useTranslations("mock.examTools");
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
  const [started, setStarted] = React.useState(false);
  const [ended, setEnded] = React.useState(false);
  const [reviewLeft, setReviewLeft] = React.useState<number | null>(null);
  const doneRef = React.useRef(false);
  const lastSeekSecRef = React.useRef<number | null>(null);

  const [activeSrc, setActiveSrc] = React.useState<string>(() => {
    if (!src || src.startsWith("blob:") || src.startsWith("data:")) return src;
    return mediaBlobCache.get(src) ?? src;
  });

  React.useEffect(() => {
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
        if (alive) setActiveSrc(blobUrl);
      })
      .catch(() => {
        if (alive) setActiveSrc(src);
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [src]);

  // Seek to startSec when switching Listening parts or when metadata loads
  const applyStartSeek = React.useCallback((targetSec: number | null | undefined) => {
    if (targetSec == null || targetSec < 0 || !Number.isFinite(targetSec)) return;
    const el = audioRef.current;
    if (!el) return;
    try {
      if (el.readyState >= 1) {
        el.currentTime = targetSec;
        lastSeekSecRef.current = targetSec;
      }
    } catch {
      // ignore if media not ready yet; onLoadedMetadata will apply it
    }
  }, []);

  React.useEffect(() => {
    if (startSec != null && startSec >= 0 && lastSeekSecRef.current !== startSec) {
      applyStartSeek(startSec);
    }
  }, [startSec, applyStartSeek]);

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
    setEnded(true);
    onEnded?.();
    if (strict && reviewAtEnd) setReviewLeft(REVIEW_SEC);
  }

  function handleTimeUpdate() {
    if (endSec != null && endSec > 0 && audioRef.current) {
      if (audioRef.current.currentTime >= endSec && !ended) {
        if (!strict) {
          // In practice mode, let the user continue or pause cleanly
          return;
        }
      }
    }
  }

  if (!strict) {
    // Practice (never a timed exam): free playback with speed and ±10 s.
    return (
      <div className="mt-3 space-y-2">
        <audio
          ref={audioRef}
          controls
          src={activeSrc}
          className="w-full"
          preload="metadata"
          onLoadedMetadata={() => {
            if (startSec != null && startSec > 0) {
              applyStartSeek(startSec);
            }
          }}
          onTimeUpdate={handleTimeUpdate}
          onEnded={handleEnded}
        >
          <track kind="captions" />
        </audio>
        <PracticeAudioControls audio={audioRef} />
        {(startSec != null || (timestamps && timestamps.length > 0)) && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
            {startSec != null && (
              <span className="inline-flex items-center gap-1 rounded-md bg-brand/10 px-2 py-0.5 font-medium text-brand-subtle-fg">
                <Clock className="size-3" />
                {partLabel ? `${partLabel}: ` : ""}
                {fmt(startSec)}
                {endSec != null ? ` – ${fmt(endSec)}` : ""}
              </span>
            )}
            {timestamps &&
              timestamps.map((ts) => (
                <button
                  key={ts.partNumber}
                  type="button"
                  onClick={() => {
                    if (audioRef.current) {
                      audioRef.current.currentTime = ts.startSec;
                      void audioRef.current.play().catch(() => {});
                    }
                  }}
                  className="rounded-md border border-border bg-surface px-2 py-0.5 text-[11px] font-medium text-fg hover:border-brand hover:text-brand transition-colors"
                >
                  {ts.label || t("listeningPart", { number: ts.partNumber })} ({fmt(ts.startSec)})
                </button>
              ))}
          </div>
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
