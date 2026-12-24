"use client";

import * as React from "react";
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Eye,
  EyeOff,
  FileText,
  Headphones,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  DEFAULT_EXAM_SETTINGS,
  examSettingsClasses,
  loadExamSettings,
  saveExamSettings,
  type ExamColours,
  type ExamSettings,
} from "@/lib/exam-settings";
import {
  checkLocalRetryAnswer,
  deriveReviewQuestionInfo,
  findAnswerMatchInText,
  parseTranscriptLines,
  toDispatcherGroup,
  type GroupReviewContext,
  type QuestionReviewState,
} from "@/lib/cd-review";
import type {
  AudioTimestampItem,
  MockAttemptDetail,
  MockAttemptGroup,
  MockAttemptQuestion,
  MockAttemptSection,
  MockSkill,
} from "@/lib/types";
import { QuestionGroupDispatcher } from "./groups/QuestionGroupDispatcher";

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5] as const;
const GROUP_AUDIO_PATH_RE = /\/mock\/groups\/([^/?#]+)\/audio\b/;

function formatAudioTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const total = Math.floor(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

/**
 * Resolve any Listening audio URL emitted by the backend into a same-origin authenticated
 * `/api/backend/...` proxy URL suitable for post-exam Review Mode.
 *
 * Why:
 * 1. Backend `review_audio_url` / `media_url` emit absolute URLs (e.g. `http://localhost:3001/v1/mock/...`
 *    or `https://bestwayec.uz/v1/mock/...`). Passing those directly to `<audio>` bypasses `/api/backend`,
 *    so the HttpOnly JWT cookie is never attached as `Authorization: Bearer ...` → 401 or connection refused.
 * 2. Single-file Listening exams store `/mock/groups/<groupId>/audio` in `listeningAudioUrl`, which
 *    `group_audio_view` rejects for students on completed attempts (`404 Active attempt required`).
 *    Rewriting `/mock/groups/<groupId>/audio` to `/api/backend/mock/attempts/<attemptId>/review/audio/<groupId>`
 *    routes through the authorized `review_audio_view` endpoint instead.
 */
export function resolveReviewAudioUrl(
  rawUrl: string | null | undefined,
  attemptId?: string | null,
  fallbackGroupId?: string | null,
): string | null {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) {
    if (attemptId && fallbackGroupId) {
      return `/api/backend/mock/attempts/${encodeURIComponent(attemptId)}/review/audio/${encodeURIComponent(fallbackGroupId)}`;
    }
    return null;
  }

  if (trimmed.startsWith("blob:") || trimmed.startsWith("data:")) {
    return trimmed;
  }

  // On completed/review attempts, convert /mock/groups/<gid>/audio to the authenticated review stream.
  const groupAudioMatch = trimmed.match(GROUP_AUDIO_PATH_RE);
  if (groupAudioMatch && attemptId) {
    return `/api/backend/mock/attempts/${encodeURIComponent(attemptId)}/review/audio/${encodeURIComponent(groupAudioMatch[1])}`;
  }

  // Already proxied through Next.js /api/backend
  if (trimmed.startsWith("/api/backend/")) {
    return trimmed;
  }

  // Any backend mock path (absolute http(s)://.../v1/mock/... or relative /v1/mock/... or /mock/...)
  const mockAt = trimmed.indexOf("/mock/");
  if (mockAt >= 0) {
    return `/api/backend${trimmed.slice(mockAt)}`;
  }

  if (trimmed.startsWith("/api/v1/")) {
    return `/api/backend/${trimmed.slice(8)}`;
  }
  if (trimmed.startsWith("/v1/")) {
    return `/api/backend/${trimmed.slice(4)}`;
  }
  if (trimmed.startsWith("/api/")) {
    return trimmed;
  }
  if (trimmed.startsWith("/")) {
    return `/api/backend${trimmed}`;
  }

  return trimmed;
}

interface ReviewPartUnit {
  key: string;
  label: string;
  partNumber: number;
  groups: MockAttemptGroup[];
  questions: MockAttemptQuestion[];
  passageText: string;
  audioScript: string;
  audioUrl: string | null;
  startSec: number | null;
  endSec: number | null;
  durationSec: number | null;
}

function buildPartUnits(
  section: MockAttemptSection,
  options: {
    attemptId: string;
    fallbackAudioUrl?: string | null;
    listeningTimestamps?: AudioTimestampItem[] | null;
    fallbackDurationSec?: number | null;
  },
): ReviewPartUnit[] {
  const { attemptId, fallbackAudioUrl, listeningTimestamps, fallbackDurationSec } = options;
  const timestamps = Array.isArray(listeningTimestamps) ? listeningTimestamps : [];
  const units: ReviewPartUnit[] = [];
  const byKey = new Map<string, ReviewPartUnit>();

  const sectionFirstAudioGroup =
    section.skill === "listening"
      ? section.groups.find((g) => Boolean(g.reviewAudioUrl || g.hasAudio)) ?? null
      : null;

  section.groups.forEach((group) => {
    const unitKey =
      section.skill === "listening" && group.partNumber != null
        ? `part:${group.partNumber}`
        : section.skill === "reading" && group.stimulusRef
          ? `stim:${group.stimulusRef}`
          : `grp:${group.id}`;

    let unit = byKey.get(unitKey);
    if (!unit) {
      const displayNum = units.length + 1;
      unit = {
        key: unitKey,
        label:
          section.skill === "listening"
            ? `Part ${group.partNumber ?? displayNum}`
            : `Passage ${group.partNumber ?? displayNum}`,
        partNumber: group.partNumber ?? displayNum,
        groups: [],
        questions: [],
        passageText: "",
        audioScript: "",
        audioUrl: null,
        startSec: null,
        endSec: null,
        durationSec: null,
      };
      byKey.set(unitKey, unit);
      units.push(unit);
    }

    unit.groups.push(group);
    unit.questions.push(...group.questions);
    const pText = (group.reviewText || group.passageText || "").trim();
    if (pText && !unit.passageText) {
      unit.passageText = pText;
    }
    const script = (group.audioScript || "").trim();
    if (script && !unit.audioScript) {
      unit.audioScript = script;
    }
    if (section.skill === "listening" && !unit.audioUrl) {
      const resolved = resolveReviewAudioUrl(
        group.reviewAudioUrl,
        attemptId,
        group.hasAudio ? group.id : null,
      );
      if (resolved) {
        unit.audioUrl = resolved;
      }
    }
    if (group.audioDurationSec != null && group.audioDurationSec > 0) {
      unit.durationSec = Math.max(unit.durationSec ?? 0, group.audioDurationSec);
    }
  });

  if (section.skill === "listening") {
    const resolvedFallback = resolveReviewAudioUrl(
      fallbackAudioUrl,
      attemptId,
      sectionFirstAudioGroup?.id ?? null,
    );
    const maxTsEnd = timestamps.reduce((max, item) => {
      const candidate = item.endSec ?? item.audioEndSeconds ?? item.startSec ?? item.audioStartSeconds ?? 0;
      return Number.isFinite(candidate) && candidate > max ? candidate : max;
    }, 0);

    for (const u of units) {
      if (!u.audioUrl && resolvedFallback) {
        u.audioUrl = resolvedFallback;
      }
      const matchedTs =
        timestamps.find((ts) => u.groups.some((g) => ts.groupId != null && ts.groupId === g.id)) ??
        timestamps.find((ts) => ts.partNumber === u.partNumber);
      if (matchedTs) {
        const start = matchedTs.startSec ?? matchedTs.audioStartSeconds ?? null;
        const end = matchedTs.endSec ?? matchedTs.audioEndSeconds ?? null;
        if (start != null && Number.isFinite(start)) u.startSec = Math.max(0, start);
        if (end != null && Number.isFinite(end)) u.endSec = Math.max(0, end);
      }
      const bestDur = Math.max(
        u.durationSec ?? 0,
        fallbackDurationSec != null && fallbackDurationSec > 0 ? fallbackDurationSec : 0,
        maxTsEnd,
      );
      if (bestDur > 0) {
        u.durationSec = bestDur;
      }
    }
  }

  return units;
}

function HighlightedTextBlock({
  text,
  matchStart,
  matchEnd,
}: {
  text: string;
  matchStart: number | null;
  matchEnd: number | null;
}) {
  if (matchStart === null || matchEnd === null || matchEnd <= matchStart || matchStart < 0 || matchEnd > text.length) {
    return <>{text}</>;
  }
  return (
    <>
      {text.slice(0, matchStart)}
      <mark
        data-review-locate-match
        className="rounded bg-warning/40 px-1 py-0.5 font-semibold text-fg ring-2 ring-warning"
      >
        {text.slice(matchStart, matchEnd)}
      </mark>
      {text.slice(matchEnd)}
    </>
  );
}

interface AudioSeekRequest {
  sec: number;
  seq: number;
  autoplay?: boolean;
}

/** Unlocked compact Listening audio player for post-exam Review Mode. */
function ReviewAudioBar({
  src,
  partKey,
  partLabel,
  partStartSec,
  knownDurationSec,
  seekRequest,
}: {
  src: string | null;
  partKey: string;
  partLabel: string;
  partStartSec: number | null;
  knownDurationSec: number | null;
  seekRequest: AudioSeekRequest | null;
}) {
  const t = useTranslations("mock.cdReview");
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  const pendingSeekRef = React.useRef<number | null>(null);
  const pendingPlayRef = React.useRef(false);
  const prevSrcRef = React.useRef<string | null>(null);
  const prevPartKeyRef = React.useRef<string>(partKey);
  const lastHandledSeekSeqRef = React.useRef<number>(0);

  const [playing, setPlaying] = React.useState(false);
  const [currentTime, setCurrentTime] = React.useState(partStartSec ?? 0);
  const [duration, setDuration] = React.useState(
    knownDurationSec != null && knownDurationSec > 0 ? knownDurationSec : 0,
  );
  const [volume, setVolume] = React.useState(1);
  const [muted, setMuted] = React.useState(false);
  const [speed, setSpeed] = React.useState<number>(1);
  const [loadError, setLoadError] = React.useState(false);

  const syncDurationFromElement = React.useCallback(
    (el: HTMLAudioElement | null): number => {
      const raw = el?.duration ?? 0;
      if (Number.isFinite(raw) && raw > 0) {
        setDuration(raw);
        return raw;
      }
      return knownDurationSec != null && knownDurationSec > 0 ? knownDurationSec : 0;
    },
    [knownDurationSec],
  );

  const flushPendingSeekAndPlay = React.useCallback(
    (el: HTMLAudioElement) => {
      syncDurationFromElement(el);
      el.playbackRate = speed;
      el.volume = volume;
      el.muted = muted;
      if (pendingSeekRef.current != null) {
        const target = Math.max(0, pendingSeekRef.current);
        pendingSeekRef.current = null;
        try {
          el.currentTime = target;
          setCurrentTime(target);
        } catch {
          pendingSeekRef.current = target;
        }
      }
      if (pendingPlayRef.current) {
        pendingPlayRef.current = false;
        const playResult = el.play();
        if (playResult && typeof playResult.then === "function") {
          void playResult
            .then(() => {
              setPlaying(true);
              setLoadError(false);
            })
            .catch(() => setPlaying(false));
        } else {
          setPlaying(true);
          setLoadError(false);
        }
      }
    },
    [muted, speed, syncDurationFromElement, volume],
  );

  // Apply playback rate changes without resetting playback state or duration!
  React.useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = speed;
    }
  }, [speed]);

  // Reload media cleanly when `src` changes (e.g. switching between per-part audio files).
  React.useEffect(() => {
    const prevSrc = prevSrcRef.current;
    const srcChanged = prevSrc !== src;
    prevSrcRef.current = src;
    if (!srcChanged) return;

    setPlaying(false);
    setLoadError(false);
    const initialPos = partStartSec != null && partStartSec > 0 ? partStartSec : 0;
    setCurrentTime(initialPos);
    setDuration(knownDurationSec != null && knownDurationSec > 0 ? knownDurationSec : 0);
    pendingSeekRef.current = initialPos > 0 ? initialPos : null;

    const el = audioRef.current;
    if (!el || !src) return;
    el.playbackRate = speed;
    el.volume = volume;
    el.muted = muted;
    if (prevSrc !== null && typeof el.load === "function") {
      try {
        el.load();
      } catch {
        // jsdom does not implement HTMLMediaElement.prototype.load
      }
    }
    if (el.readyState >= 1) {
      flushPendingSeekAndPlay(el);
    }
  }, [src, partStartSec, knownDurationSec, speed, volume, muted, flushPendingSeekAndPlay]);

  // When switching Part 1–4 on a single-file Listening recording (same `src`), seek to the new part's startSec.
  React.useEffect(() => {
    if (prevPartKeyRef.current === partKey) return;
    prevPartKeyRef.current = partKey;

    // If a question pin seek was just queued in the same interaction, let seekRequest win.
    if (seekRequest && seekRequest.seq !== lastHandledSeekSeqRef.current) return;
    if (partStartSec == null || !src) return;

    const target = Math.max(0, partStartSec);
    setCurrentTime(target);
    const el = audioRef.current;
    if (!el) return;
    if (el.readyState >= 1) {
      try {
        el.currentTime = target;
      } catch {
        pendingSeekRef.current = target;
      }
    } else {
      pendingSeekRef.current = target;
    }
  }, [partKey, partStartSec, seekRequest, src]);

  // Sequenced question timestamp pin seek (supports re-clicking the same question pin repeatedly).
  React.useEffect(() => {
    if (!seekRequest || seekRequest.seq === lastHandledSeekSeqRef.current) return;
    lastHandledSeekSeqRef.current = seekRequest.seq;

    const target = Math.max(0, seekRequest.sec);
    const shouldPlay = Boolean(seekRequest.autoplay);
    setLoadError(false);
    setCurrentTime(target);

    const el = audioRef.current;
    if (!el) return;

    if (el.readyState >= 1) {
      try {
        el.currentTime = target;
      } catch {
        pendingSeekRef.current = target;
      }
      if (shouldPlay) {
        el.playbackRate = speed;
        const playResult = el.play();
        if (playResult && typeof playResult.then === "function") {
          void playResult
            .then(() => {
              setPlaying(true);
              setLoadError(false);
            })
            .catch(() => setPlaying(false));
        } else {
          setPlaying(true);
        }
      }
    } else {
      pendingSeekRef.current = target;
      pendingPlayRef.current = shouldPlay;
      if (typeof el.load === "function") {
        el.load();
      }
    }
  }, [seekRequest, speed]);

  if (!src) return null;

  const effectiveDuration =
    duration > 0 ? duration : knownDurationSec != null && knownDurationSec > 0 ? knownDurationSec : 0;

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      setLoadError(false);
      el.playbackRate = speed;
      el.volume = volume;
      el.muted = muted;
      if (el.readyState === 0 && typeof el.load === "function") {
        pendingPlayRef.current = true;
        el.load();
      }
      const playResult = el.play();
      if (playResult && typeof playResult.then === "function") {
        void playResult
          .then(() => {
            pendingPlayRef.current = false;
            setPlaying(true);
            setLoadError(false);
          })
          .catch(() => {
            setPlaying(false);
          });
      } else {
        pendingPlayRef.current = false;
        setPlaying(true);
      }
    } else {
      pendingPlayRef.current = false;
      el.pause();
      setPlaying(false);
    }
  };

  const skip = (delta: number) => {
    const el = audioRef.current;
    if (!el) return;
    const known = syncDurationFromElement(el) || effectiveDuration;
    const baseTime = Number.isFinite(el.currentTime) && el.currentTime > 0 ? el.currentTime : currentTime;
    const rawNext = Math.max(0, baseTime + delta);
    const next = known > 0 ? Math.min(known, rawNext) : rawNext;
    try {
      el.currentTime = next;
    } catch {
      pendingSeekRef.current = next;
    }
    setCurrentTime(next);
  };

  const retryLoad = () => {
    const el = audioRef.current;
    if (!el) return;
    setLoadError(false);
    pendingPlayRef.current = true;
    if (typeof el.load === "function") {
      el.load();
    }
    const playResult = el.play();
    if (playResult && typeof playResult.then === "function") {
      void playResult
        .then(() => {
          pendingPlayRef.current = false;
          setPlaying(true);
          setLoadError(false);
        })
        .catch(() => setPlaying(false));
    }
  };

  const changeSpeed = (rate: number) => {
    setSpeed(rate);
    if (audioRef.current) audioRef.current.playbackRate = rate;
  };

  const handleMediaReady = (e: React.SyntheticEvent<HTMLAudioElement>) => {
    setLoadError(false);
    flushPendingSeekAndPlay(e.currentTarget);
  };

  return (
    <div
      data-testid="review-audio-bar"
      className="flex flex-wrap items-center gap-2 border-b border-border bg-bg-subtle px-3 py-2 text-xs sm:px-4"
    >
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onTimeUpdate={(e) => {
          const el = e.currentTarget;
          setCurrentTime(el.currentTime);
          if (duration <= 0) syncDurationFromElement(el);
        }}
        onLoadedMetadata={handleMediaReady}
        onDurationChange={(e) => {
          syncDurationFromElement(e.currentTarget);
        }}
        onLoadedData={handleMediaReady}
        onCanPlay={handleMediaReady}
        onPlay={() => {
          setPlaying(true);
          setLoadError(false);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => {
          pendingPlayRef.current = false;
          setPlaying(false);
          setLoadError(true);
        }}
      >
        <track kind="captions" />
      </audio>

      <span className="inline-flex items-center gap-1 font-semibold text-brand">
        <Headphones className="size-3.5" aria-hidden />
        {partLabel}
      </span>

      <div className="flex items-center gap-1">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 px-2 text-xs"
          onClick={() => skip(-10)}
          aria-label={t("rewind10s")}
          data-testid="review-audio-rewind"
        >
          <RotateCcw className="size-3" aria-hidden />
          -10s
        </Button>
        <Button
          type="button"
          size="sm"
          className="h-7 px-2.5 text-xs"
          onClick={togglePlay}
          aria-label={playing ? t("pauseAudio") : t("playAudio")}
          data-testid="review-audio-play"
        >
          {playing ? <Pause className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
          {playing ? t("pauseAudio") : t("playAudio")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 px-2 text-xs"
          onClick={() => skip(10)}
          aria-label={t("forward10s")}
          data-testid="review-audio-forward"
        >
          +10s
          <RotateCw className="size-3" aria-hidden />
        </Button>
      </div>

      {/* Scrubber */}
      <div className="flex min-w-[160px] flex-1 items-center gap-2">
        <span data-testid="review-audio-current" className="tabular-nums text-fg-muted">
          {formatAudioTime(currentTime)}
        </span>
        <input
          type="range"
          min={0}
          max={effectiveDuration > 0 ? effectiveDuration : 100}
          step={0.5}
          value={effectiveDuration > 0 ? Math.min(currentTime, effectiveDuration) : 0}
          onChange={(e) => {
            const val = Number(e.target.value);
            if (audioRef.current) {
              try {
                audioRef.current.currentTime = val;
              } catch {
                pendingSeekRef.current = val;
              }
            }
            setCurrentTime(val);
          }}
          aria-label={t("audioScrubber")}
          data-testid="review-audio-scrubber"
          className="h-1.5 flex-1 accent-brand cursor-pointer"
        />
        <span data-testid="review-audio-duration" className="tabular-nums text-fg-muted">
          {formatAudioTime(effectiveDuration)}
        </span>
      </div>

      {/* Volume */}
      <div className="hidden items-center gap-1 sm:flex">
        <button
          type="button"
          onClick={() => {
            const nextMuted = !muted;
            setMuted(nextMuted);
            if (audioRef.current) audioRef.current.muted = nextMuted;
          }}
          aria-label={muted ? t("unmute") : t("mute")}
          className="rounded p-1 text-fg-muted hover:text-fg"
        >
          {muted || volume === 0 ? <VolumeX className="size-3.5" aria-hidden /> : <Volume2 className="size-3.5" aria-hidden />}
        </button>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={muted ? 0 : volume}
          onChange={(e) => {
            const v = Number(e.target.value);
            setVolume(v);
            setMuted(v === 0);
            if (audioRef.current) {
              audioRef.current.volume = v;
              audioRef.current.muted = v === 0;
            }
          }}
          aria-label={t("volume")}
          className="w-16 accent-brand cursor-pointer"
        />
      </div>

      {/* Speed selector 0.75x–1.5x */}
      <div className="inline-flex items-center rounded-control border border-border bg-surface p-0.5" role="group" aria-label={t("playbackSpeed")}>
        {SPEED_OPTIONS.map((rate) => (
          <button
            key={rate}
            type="button"
            data-testid={`review-speed-${rate}`}
            aria-pressed={speed === rate}
            onClick={() => changeSpeed(rate)}
            className={cn(
              "rounded px-1.5 py-0.5 text-[11px] font-semibold tabular-nums transition-colors",
              speed === rate ? "bg-brand text-brand-fg" : "text-fg-muted hover:text-fg",
            )}
          >
            {rate}x
          </button>
        ))}
      </div>

      {loadError && (
        <div
          role="alert"
          data-testid="review-audio-error"
          className="flex w-full items-center justify-between gap-2 rounded-control border border-danger-border bg-danger-bg px-2.5 py-1.5 text-xs text-danger"
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            <AlertCircle className="size-3.5 shrink-0" aria-hidden />
            {t("audioLoadError")}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-6 border-danger-border px-2 text-[11px] text-danger hover:bg-surface"
            onClick={retryLoad}
            data-testid="review-audio-retry"
          >
            {t("audioRetry")}
          </Button>
        </div>
      )}
    </div>
  );
}

export interface CdReviewScreenProps {
  attempt: MockAttemptDetail;
  initialSkill?: MockSkill;
  onExitToResults: () => void;
}

export function CdReviewScreen({
  attempt,
  initialSkill,
  onExitToResults,
}: CdReviewScreenProps) {
  const t = useTranslations("mock.cdReview");
  const tm = useTranslations("mock");

  const reviewSections = React.useMemo(
    () =>
      attempt.sections.filter(
        (s) =>
          (s.skill === "listening" || s.skill === "reading") &&
          s.groups.some((g) => g.questions.length > 0),
      ),
    [attempt.sections],
  );

  const [activeSkill, setActiveSkill] = React.useState<MockSkill>(() => {
    if (initialSkill && reviewSections.some((s) => s.skill === initialSkill)) return initialSkill;
    return reviewSections[0]?.skill ?? "listening";
  });

  const activeSection = React.useMemo(
    () => reviewSections.find((s) => s.skill === activeSkill) ?? reviewSections[0],
    [reviewSections, activeSkill],
  );

  const fallbackListeningUrl = attempt.listeningAudioUrl ?? null;
  const listeningTimestamps = attempt.listeningTimestamps ?? null;
  const fallbackListeningDurationSec = attempt.listeningAudioDurationSec ?? null;

  const partUnits = React.useMemo(
    () =>
      activeSection
        ? buildPartUnits(activeSection, {
            attemptId: attempt.id,
            fallbackAudioUrl: fallbackListeningUrl,
            listeningTimestamps,
            fallbackDurationSec: fallbackListeningDurationSec,
          })
        : [],
    [activeSection, attempt.id, fallbackListeningUrl, listeningTimestamps, fallbackListeningDurationSec],
  );

  const [activePartIdx, setActivePartIdx] = React.useState(0);
  const [navFilter, setNavFilter] = React.useState<"all" | "wrong" | "fixed">("all");
  const [retryMode, setRetryMode] = React.useState(false);
  const [retryAnswers, setRetryAnswers] = React.useState<Record<string, string>>({});
  const [showTranscript, setShowTranscript] = React.useState(true);
  const [locatedQuestionId, setLocatedQuestionId] = React.useState<string | null>(null);
  const [seekRequest, setSeekRequest] = React.useState<AudioSeekRequest | null>(null);
  const seekSeqRef = React.useRef(0);
  const [examSettings, setExamSettings] = React.useState<ExamSettings>(() =>
    typeof window === "undefined" ? DEFAULT_EXAM_SETTINGS : loadExamSettings(),
  );

  const sourcePaneRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    setActivePartIdx(0);
    setLocatedQuestionId(null);
  }, [activeSkill]);

  const activePart = partUnits[activePartIdx] ?? partUnits[0];

  // Build authoritative map of every question in active section
  const allSectionQuestions = React.useMemo(
    () => partUnits.flatMap((u) => u.questions),
    [partUnits],
  );

  const questionInfoMap = React.useMemo(() => {
    const map = new Map<
      string,
      {
        question: MockAttemptQuestion;
        status: "correct" | "wrong" | "unanswered";
        userAnswer: string;
        canonicalAnswer: string;
        acceptedAnswers: string[];
      }
    >();
    for (const q of allSectionQuestions) {
      map.set(q.id, { question: q, ...deriveReviewQuestionInfo(q) });
    }
    return map;
  }, [allSectionQuestions]);

  // Attempt #2+ server-computed fixed question IDs
  const serverFixedIds = React.useMemo(() => {
    const set = new Set<string>(attempt.improvementSummary?.fixedQuestionIds ?? []);
    for (const q of allSectionQuestions) {
      if (q.fixedFromFirstAttempt) set.add(q.id);
    }
    return set;
  }, [attempt.improvementSummary?.fixedQuestionIds, allSectionQuestions]);

  // Compute local Retry Mistakes counter ("Fixed X of Y mistakes")
  const retryStats = React.useMemo(() => {
    let totalMistakes = 0;
    let fixedCount = 0;
    const localFixed = new Set<string>();
    for (const [qid, info] of questionInfoMap.entries()) {
      if (info.status !== "correct") {
        totalMistakes++;
        const typed = retryAnswers[qid] ?? "";
        if (typed.trim() && checkLocalRetryAnswer(typed, info.acceptedAnswers, info.question.type)) {
          fixedCount++;
          localFixed.add(qid);
        }
      }
    }
    return { totalMistakes, fixedCount, localFixed };
  }, [questionInfoMap, retryAnswers]);

  // Combined fixed IDs in the active section (Attempt #2+ baseline fixes + local retry fixes)
  const sectionFixedIds = React.useMemo(() => {
    const set = new Set<string>();
    for (const q of allSectionQuestions) {
      if (serverFixedIds.has(q.id) || retryStats.localFixed.has(q.id)) {
        set.add(q.id);
      }
    }
    return set;
  }, [allSectionQuestions, serverFixedIds, retryStats.localFixed]);

  const totalFixedBadgeCount = attempt.improvementSummary?.fixedCount ?? serverFixedIds.size;

  const markedCount = React.useMemo(
    () => allSectionQuestions.filter((q) => Boolean((q.userAnswer ?? q.response ?? "").trim())).length,
    [allSectionQuestions],
  );

  // Answers map fed to QuestionGroupDispatcher (shows student's submitted answers normally, or local retry edits when Retry mode is ON)
  const displayedAnswers = React.useMemo(() => {
    const out: Record<string, string> = {};
    for (const [qid, info] of questionInfoMap.entries()) {
      if (retryMode && info.status !== "correct") {
        out[qid] = retryAnswers[qid] ?? "";
      } else {
        out[qid] = info.userAnswer;
      }
    }
    return out;
  }, [questionInfoMap, retryMode, retryAnswers]);

  const handleRetryAnswerChange = React.useCallback(
    (qid: string, val: string) => {
      if (!retryMode) return;
      const info = questionInfoMap.get(qid);
      if (!info || info.status === "correct") return;
      setRetryAnswers((prev) => ({ ...prev, [qid]: val }));
    },
    [retryMode, questionInfoMap],
  );

  const handleLocateQuestion = React.useCallback(
    (qid: string) => {
      setLocatedQuestionId(qid);
      const info = questionInfoMap.get(qid);
      if (activeSkill === "listening") {
        setShowTranscript(true);
        if (info?.question.audioStartSec != null) {
          seekSeqRef.current += 1;
          setSeekRequest({
            sec: info.question.audioStartSec,
            seq: seekSeqRef.current,
            autoplay: true,
          });
        }
      }
      // Smoothly scroll highlighted match into view after render
      window.setTimeout(() => {
        const mark = sourcePaneRef.current?.querySelector<HTMLElement>("[data-review-locate-match]");
        mark?.scrollIntoView?.({ behavior: "smooth", block: "center" });
      }, 40);
    },
    [questionInfoMap, activeSkill],
  );

  const reviewContext = React.useMemo<GroupReviewContext>(
    () => ({
      retryMode,
      activeQuestionId: locatedQuestionId,
      onLocate: handleLocateQuestion,
      getQuestionState: (qid: string): QuestionReviewState | null => {
        const info = questionInfoMap.get(qid);
        if (!info) return null;
        const isOrigCorrect = info.status === "correct";
        const retryEditable = retryMode && !isOrigCorrect;
        const retryTyped = retryAnswers[qid] ?? "";
        const retryCheck: "idle" | "correct" | "wrong" = !retryEditable
          ? "idle"
          : !retryTyped.trim()
            ? "idle"
            : checkLocalRetryAnswer(retryTyped, info.acceptedAnswers, info.question.type)
              ? "correct"
              : "wrong";
        const showCorrectCheck = isOrigCorrect || retryCheck === "correct";
        // Hide green correct-answer pill while Retry mode is active on wrong/unanswered questions
        const showCorrectionPill = !isOrigCorrect && !retryMode;
        const fixedFromFirstAttempt = serverFixedIds.has(qid) || retryCheck === "correct";

        return {
          status: info.status,
          userAnswer: info.userAnswer,
          canonicalAnswer: info.canonicalAnswer,
          acceptedAnswers: info.acceptedAnswers,
          retryEditable,
          retryCheck,
          showCorrectionPill,
          showCorrectCheck,
          fixedFromFirstAttempt,
          fixedLabel: t("fixedLabel"),
        };
      },
    }),
    [retryMode, locatedQuestionId, handleLocateQuestion, questionInfoMap, retryAnswers, serverFixedIds, t],
  );

  // Locate match inside active Part's Transcript (Listening) or Passage (Reading)
  const sourceText =
    activeSkill === "listening" ? activePart?.audioScript ?? "" : activePart?.passageText ?? "";

  const activeLocateMatch = React.useMemo(() => {
    if (!locatedQuestionId || !sourceText) return null;
    const info = questionInfoMap.get(locatedQuestionId);
    if (!info) return null;
    return findAnswerMatchInText(
      sourceText,
      info.acceptedAnswers.length ? info.acceptedAnswers : [info.canonicalAnswer].filter(Boolean),
      info.question.evidence?.text,
    );
  }, [locatedQuestionId, sourceText, questionInfoMap]);

  const transcriptLines = React.useMemo(
    () => (activeSkill === "listening" ? parseTranscriptLines(sourceText) : []),
    [activeSkill, sourceText],
  );

  const jumpToQuestion = (partIdx: number, qid: string) => {
    setActivePartIdx(partIdx);
    handleLocateQuestion(qid);
    window.setTimeout(() => {
      document.getElementById(`q-${qid}`)?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    }, 30);
  };

  const cycleContrast = (colours: ExamColours) => {
    const next: ExamSettings = { ...examSettings, colours };
    setExamSettings(next);
    saveExamSettings(next);
  };

  const contrastClasses = examSettingsClasses(examSettings);

  if (!activeSection || !activePart) {
    return (
      <div className="mx-auto max-w-3xl p-6 text-center" data-testid="cd-review-empty">
        <p className="text-sm text-fg-muted">{t("noReviewableQuestions")}</p>
        <Button type="button" variant="outline" className="mt-4" onClick={onExitToResults}>
          <ArrowLeft className="size-4" />
          {t("backToResults")}
        </Button>
      </div>
    );
  }

  return (
    <div
      data-testid="cd-review-screen"
      className={cn(
        "mx-auto flex min-h-[calc(100dvh-5rem)] max-w-[1680px] flex-col rounded-xl border border-border bg-bg text-fg shadow-sm overflow-hidden",
        contrastClasses,
      )}
    >
      {/* Top Review Header Bar */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-2.5 sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="text-sm font-black tracking-wider text-brand">BESTWAY</span>
          <Badge variant="brand" size="sm">{t("reviewModeBadge")}</Badge>
          <span className="truncate text-sm font-semibold text-fg">{attempt.examTitle}</span>
        </div>

        {/* Skill Switcher (Listening / Reading) */}
        {reviewSections.length > 1 && (
          <div className="inline-flex rounded-control border border-border bg-bg-subtle p-0.5" role="tablist" aria-label={t("skillTabs")}>
            {reviewSections.map((s) => (
              <button
                key={s.skill}
                type="button"
                role="tab"
                aria-selected={s.skill === activeSection.skill}
                data-testid={`review-skill-tab-${s.skill}`}
                onClick={() => setActiveSkill(s.skill)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-chip px-3 py-1 text-xs font-semibold transition-colors",
                  s.skill === activeSection.skill ? "bg-surface text-fg shadow-xs" : "text-fg-muted hover:text-fg",
                )}
              >
                {s.skill === "listening" ? <Headphones className="size-3.5" /> : <BookOpen className="size-3.5" />}
                {tm(`skills.${s.skill}`)}
              </button>
            ))}
          </div>
        )}

        {/* Right Controls: Fixed Badge, Retry Mistakes Toggle, Fixed Counter, Contrast, Transcript Toggle */}
        <div className="flex flex-wrap items-center gap-2">
          {totalFixedBadgeCount > 0 && !retryMode && (
            <span
              data-testid="review-fixed-badge"
              className="inline-flex items-center gap-1 rounded-full border border-success-border bg-success-bg px-2.5 py-1 text-xs font-bold text-success tabular-nums"
            >
              <CheckCircle2 className="size-3.5" aria-hidden />
              {t("fixedBadge", { count: totalFixedBadgeCount })}
            </span>
          )}
          <Button
            type="button"
            size="sm"
            variant={retryMode ? "primary" : "outline"}
            onClick={() => {
              setRetryMode((prev) => !prev);
            }}
            data-testid="review-retry-toggle"
            aria-pressed={retryMode}
          >
            <RotateCcw className="size-3.5" />
            {t("retryWrongAnswers")}
          </Button>

          {retryMode && (
            <span
              data-testid="review-retry-counter"
              className="inline-flex items-center gap-1 rounded-full border border-success-border bg-success-bg px-2.5 py-1 text-xs font-bold text-success tabular-nums"
            >
              <CheckCircle2 className="size-3.5" />
              {t("fixedOfMistakes", { fixed: retryStats.fixedCount, total: retryStats.totalMistakes })}
            </span>
          )}

          {activeSkill === "listening" && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setShowTranscript((v) => !v)}
              data-testid="review-transcript-toggle"
            >
              {showTranscript ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              {showTranscript ? t("hideTranscript") : t("showTranscript")}
            </Button>
          )}

          {/* Theme / High Contrast quick toggle */}
          <div className="hidden items-center gap-0.5 rounded-control border border-border bg-bg-subtle p-0.5 md:inline-flex" role="group" aria-label={t("contrastTheme")}>
            {(
              [
                ["standard", "Std"],
                ["black_on_cream", "Cream"],
                ["yellow_on_black", "High"],
              ] as Array<[ExamColours, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => cycleContrast(key)}
                className={cn(
                  "rounded px-1.5 py-0.5 text-[11px] font-semibold",
                  examSettings.colours === key ? "bg-surface text-fg shadow-2xs" : "text-fg-muted hover:text-fg",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>

      {/* Listening Unlocked Audio Bar */}
      {activeSkill === "listening" && (
        <ReviewAudioBar
          src={activePart.audioUrl}
          partKey={activePart.key}
          partLabel={activePart.label}
          partStartSec={activePart.startSec}
          knownDurationSec={activePart.durationSec}
          seekRequest={seekRequest}
        />
      )}

      {/* Main Split-Screen Exam Review Workspace */}
      <div className="grid flex-1 grid-cols-1 divide-y divide-border lg:grid-cols-12 lg:divide-x lg:divide-y-0">
        {/* Reading Left Pane: Passage */}
        {activeSkill === "reading" && (
          <section
            ref={sourcePaneRef}
            data-testid="review-reading-passage-pane"
            className="min-h-0 max-h-[calc(100dvh-13rem)] overflow-y-auto bg-surface p-4 pb-8 sm:p-6 sm:pb-10 lg:col-span-6 scrollbar-thin"
          >
            <div className="mb-3 flex items-center justify-between border-b border-border pb-2">
              <h2 className="flex items-center gap-1.5 text-sm font-bold text-fg">
                <BookOpen className="size-4 text-brand" />
                {activePart.label}
              </h2>
              <span className="text-xs text-fg-muted tabular-nums">
                {t("answersMarkedCount", { marked: markedCount, total: allSectionQuestions.length })}
              </span>
            </div>
            {sourceText ? (
              <div className="space-y-3 whitespace-pre-line text-sm leading-relaxed text-fg sm:text-[15px]">
                <HighlightedTextBlock
                  text={sourceText}
                  matchStart={activeLocateMatch?.start ?? null}
                  matchEnd={activeLocateMatch?.end ?? null}
                />
              </div>
            ) : (
              <p className="text-sm text-fg-muted">{t("noPassageAvailable")}</p>
            )}
          </section>
        )}

        {/* Questions Pane (Left on Listening, Right on Reading) */}
        <section
          data-testid="review-questions-pane"
          className={cn(
            "min-h-0 max-h-[calc(100dvh-13rem)] overflow-y-auto p-4 pb-8 sm:p-5 sm:pb-10 space-y-5 scrollbar-thin",
            activeSkill === "reading"
              ? "lg:col-span-6"
              : showTranscript
                ? "lg:col-span-7"
                : "lg:col-span-12",
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-fg">{activePart.label}</h2>
              {retryMode && (
                <p className="text-xs text-fg-muted">{t("retryModeHint")}</p>
              )}
            </div>
            {retryMode && Object.keys(retryAnswers).length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setRetryAnswers({})}
              >
                {t("resetRetries")}
              </Button>
            )}
          </div>

          {activePart.groups.map((grp) => {
            const filteredQuestions =
              navFilter === "wrong"
                ? grp.questions.filter((q) => questionInfoMap.get(q.id)?.status !== "correct")
                : navFilter === "fixed"
                  ? grp.questions.filter((q) => sectionFixedIds.has(q.id))
                  : grp.questions;

            if (navFilter !== "all" && filteredQuestions.length === 0) {
              return null;
            }

            const dispatcherGroup = toDispatcherGroup(
              navFilter !== "all" ? { ...grp, questions: filteredQuestions } : grp,
            );

            return (
              <div key={grp.id} className="space-y-2.5">
                {(grp.title || grp.instructions) && (
                  <div className="space-y-0.5">
                    {grp.title && <h3 className="text-sm font-bold text-fg">{grp.title}</h3>}
                    {grp.instructions && (
                      <p className="whitespace-pre-line text-xs text-fg-muted sm:text-sm">
                        {grp.instructions}
                      </p>
                    )}
                  </div>
                )}
                <QuestionGroupDispatcher
                  group={dispatcherGroup}
                  skill={activeSection.skill}
                  attemptId={attempt.id}
                  answers={displayedAnswers}
                  onAnswer={handleRetryAnswerChange}
                  audioSet={new Set()}
                  timed={false}
                  review={reviewContext}
                />
              </div>
            );
          })}
        </section>

        {/* Listening Right Pane: Side-by-Side Transcript */}
        {activeSkill === "listening" && showTranscript && (
          <aside
            ref={sourcePaneRef}
            data-testid="review-transcript-pane"
            className="flex max-h-[calc(100dvh-13rem)] flex-col bg-surface lg:col-span-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-bg-subtle/60 px-4 py-2.5">
              <div className="flex items-center gap-1.5">
                <FileText className="size-4 text-brand" />
                <span className="text-xs font-bold uppercase tracking-wide text-fg">
                  {t("transcriptTitle")}
                </span>
              </div>
              <span
                data-testid="review-answers-marked-counter"
                className="rounded-full border border-border bg-surface px-2.5 py-0.5 text-[11px] font-semibold text-fg-muted tabular-nums"
              >
                {t("answersMarkedCount", { marked: markedCount, total: allSectionQuestions.length })}
              </span>
            </div>

            {/* Part 1 | Part 2 | Part 3 | Part 4 Tabs */}
            <div className="flex flex-wrap gap-1 border-b border-border px-3 py-2" role="tablist" aria-label={t("transcriptParts")}>
              {partUnits.map((u, idx) => (
                <button
                  key={u.key}
                  type="button"
                  role="tab"
                  aria-selected={idx === activePartIdx}
                  data-testid={`review-transcript-part-${u.partNumber}`}
                  onClick={() => setActivePartIdx(idx)}
                  className={cn(
                    "rounded-chip px-2.5 py-1 text-xs font-semibold transition-colors",
                    idx === activePartIdx
                      ? "bg-brand text-brand-fg"
                      : "bg-bg-subtle text-fg-muted hover:text-fg",
                  )}
                >
                  {u.label}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3 text-sm leading-relaxed">
              {transcriptLines.length === 0 ? (
                <p className="text-xs text-fg-muted">{t("noTranscriptAvailable")}</p>
              ) : (
                transcriptLines.map((line, i) => {
                  let localStart: number | null = null;
                  let localEnd: number | null = null;
                  if (
                    activeLocateMatch &&
                    activeLocateMatch.start < line.endOffset &&
                    activeLocateMatch.end > line.startOffset
                  ) {
                    localStart = Math.max(0, activeLocateMatch.start - line.startOffset);
                    localEnd = Math.min(line.text.length, activeLocateMatch.end - line.startOffset);
                  }
                  return (
                    <p key={i} className="leading-relaxed text-fg">
                      {line.speaker && (
                        <span
                          data-testid="transcript-speaker-label"
                          className="mr-2 inline-block rounded bg-brand-subtle px-1.5 py-0.5 text-[11px] font-extrabold uppercase tracking-wide text-brand-subtle-fg"
                        >
                          {line.speaker}
                        </span>
                      )}
                      <HighlightedTextBlock
                        text={line.text}
                        matchStart={localStart}
                        matchEnd={localEnd}
                      />
                    </p>
                  );
                })
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Color-Coded Bottom Navigator + Filter + ← Results */}
      <footer
        data-testid="review-bottom-nav"
        className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-surface px-3 py-2.5 sm:px-5"
      >
        <div className="flex flex-wrap items-center gap-2">
          {/* Quick Filter: All / Wrong only / Fixed */}
          <div className="inline-flex rounded-control border border-border bg-bg-subtle p-0.5" role="group" aria-label={t("filterQuestions")}>
            <button
              type="button"
              data-testid="review-filter-all"
              onClick={() => setNavFilter("all")}
              className={cn(
                "rounded-chip px-2.5 py-1 text-xs font-semibold transition-colors",
                navFilter === "all" ? "bg-surface text-fg shadow-2xs" : "text-fg-muted hover:text-fg",
              )}
            >
              {t("filterAll")}
            </button>
            <button
              type="button"
              data-testid="review-filter-wrong"
              onClick={() => setNavFilter("wrong")}
              className={cn(
                "rounded-chip px-2.5 py-1 text-xs font-semibold transition-colors",
                navFilter === "wrong" ? "bg-danger text-white shadow-2xs" : "text-fg-muted hover:text-fg",
              )}
            >
              {t("filterWrongOnly")}
            </button>
            {sectionFixedIds.size > 0 && (
              <button
                type="button"
                data-testid="review-filter-fixed"
                onClick={() => setNavFilter("fixed")}
                className={cn(
                  "rounded-chip px-2.5 py-1 text-xs font-semibold tabular-nums transition-colors",
                  navFilter === "fixed"
                    ? "bg-success text-white shadow-2xs"
                    : "text-success hover:bg-success-bg/60",
                )}
              >
                {t("filterFixed", { count: sectionFixedIds.size })}
              </button>
            )}
          </div>

          {/* Per-Part Score Tabs */}
          <div className="flex flex-wrap items-center gap-1.5">
            {partUnits.map((unit, idx) => {
              const partCorrect = unit.questions.filter(
                (q) => questionInfoMap.get(q.id)?.status === "correct",
              ).length;
              const partTotal = unit.questions.length;
              return (
                <button
                  key={unit.key}
                  type="button"
                  data-testid={`review-part-score-${unit.partNumber}`}
                  onClick={() => setActivePartIdx(idx)}
                  className={cn(
                    "rounded-field border px-2.5 py-1 text-xs font-semibold tabular-nums transition-colors",
                    idx === activePartIdx
                      ? "border-brand bg-brand-subtle text-brand-subtle-fg"
                      : "border-border bg-bg-subtle text-fg-muted hover:text-fg",
                  )}
                >
                  {unit.label} · {partCorrect} of {partTotal}
                </button>
              );
            })}
          </div>
        </div>

        {/* Color-Coded Question Buttons for Active Part */}
        <div className="flex flex-1 flex-wrap items-center gap-1" data-testid="review-question-buttons">
          {activePart.questions
            .filter((q) => {
              if (navFilter === "wrong") return questionInfoMap.get(q.id)?.status !== "correct";
              if (navFilter === "fixed") return sectionFixedIds.has(q.id);
              return true;
            })
            .map((q) => {
              const qState = reviewContext.getQuestionState(q.id);
              const isGreen = Boolean(qState?.showCorrectCheck);
              const isFixed = sectionFixedIds.has(q.id);
              const num = q.displayNumber ?? q.number;
              return (
                <button
                  key={q.id}
                  type="button"
                  data-testid={`review-q-btn-${num}`}
                  data-review-status={isGreen ? "correct" : "wrong"}
                  data-review-fixed={isFixed ? "true" : undefined}
                  onClick={() => jumpToQuestion(activePartIdx, q.id)}
                  className={cn(
                    "grid size-7 place-items-center rounded-md border text-xs font-bold tabular-nums transition-transform hover:scale-105",
                    isGreen
                      ? "border-success bg-success text-white"
                      : "border-danger bg-danger text-white",
                    locatedQuestionId === q.id && "ring-2 ring-brand ring-offset-1",
                  )}
                >
                  {num}
                </button>
              );
            })}
        </div>

        {/* ← Results button in bottom-right corner */}
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={onExitToResults}
          data-testid="review-back-to-results-btn"
          className="ml-auto shrink-0 font-semibold"
        >
          <ArrowLeft className="size-4" />
          {t("backToResults")}
        </Button>
      </footer>
    </div>
  );
}
