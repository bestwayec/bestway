"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { CheckCircle2, Crown, Flame, Gamepad2, Loader2, Maximize2, ShieldAlert, Trophy, X, XCircle } from "lucide-react";
import { ApiError, api, isAbortError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { BATTLE_ANSWER_STYLES } from "./battle-answer-styles";

export interface VocabBattlePlayerProps {
  initialPin?: string;
  onClose?: () => void;
}

export type BattleViolationEventType =
  | "fullscreen_exit"
  | "tab_switch"
  | "window_blur"
  | "copy_attempt"
  | "context_menu"
  | "devtools_shortcut";

export interface PlayerBattleState {
  sessionId: string;
  pin: string;
  setTitle: string;
  status: "WAITING" | "QUESTION" | "LEADERBOARD" | "FINISHED";
  currentQuestionIndex: number;
  totalQuestions: number;
  currentQuestion?: {
    questionId: string;
    english: string;
    prompt: string;
    options: string[];
    timeLimit: number;
  } | null;
  leaderboard: Array<{
    id: string;
    name: string;
    score: number;
    streak: number;
    violationCount?: number;
  }>;
  myState?: {
    id: string;
    name: string;
    score: number;
    streak: number;
    violationCount?: number;
    correctCount?: number;
    totalWords?: number;
    accuracy?: number;
    answers?: Record<string, { selectedIndex: number; isCorrect: boolean; pointsGained: number }>;
  } | null;
  /** Recorded by the server when the battle ends. Absent on an older API. */
  winners?: Array<{ rank: number; studentId: string; name: string; score: number; pointsAwarded: number }>;
}

interface FullscreenDocument extends Document {
  webkitFullscreenElement?: Element | null;
  mozFullScreenElement?: Element | null;
  msFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface FullscreenElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
  mozRequestFullScreen?: () => Promise<void> | void;
  msRequestFullscreen?: () => Promise<void> | void;
}

function getFullscreenElement(): Element | null {
  if (typeof document === "undefined") return null;
  const doc = document as FullscreenDocument;
  return (
    doc.fullscreenElement ||
    doc.webkitFullscreenElement ||
    doc.mozFullScreenElement ||
    doc.msFullscreenElement ||
    null
  );
}

function isFullscreenApiSupported(): boolean {
  if (typeof document === "undefined") return false;
  const el = document.documentElement as FullscreenElement;
  return Boolean(
    el.requestFullscreen ||
      el.webkitRequestFullscreen ||
      el.mozRequestFullScreen ||
      el.msRequestFullscreen,
  );
}

async function requestBattleFullscreen(): Promise<boolean> {
  if (typeof document === "undefined") return false;
  if (getFullscreenElement()) return true;
  const el = document.documentElement as FullscreenElement;
  try {
    if (el.requestFullscreen) {
      await el.requestFullscreen();
      return true;
    }
    if (el.webkitRequestFullscreen) {
      await el.webkitRequestFullscreen();
      return true;
    }
    if (el.mozRequestFullScreen) {
      await el.mozRequestFullScreen();
      return true;
    }
    if (el.msRequestFullscreen) {
      await el.msRequestFullscreen();
      return true;
    }
  } catch {
    // Browser requires a direct user gesture; fallback prompt button handles re-entry.
  }
  return Boolean(getFullscreenElement());
}

function exitBattleFullscreen(): void {
  if (typeof document === "undefined" || !getFullscreenElement()) return;
  const doc = document as FullscreenDocument;
  try {
    if (doc.exitFullscreen) {
      void Promise.resolve(doc.exitFullscreen()).catch(() => {});
    } else if (doc.webkitExitFullscreen) {
      void Promise.resolve(doc.webkitExitFullscreen()).catch(() => {});
    }
  } catch {
    // Ignore exit errors
  }
}

interface AnswerResult {
  isCorrect: boolean;
  pointsGained: number;
}

const PIN_LENGTH = 6; // the server issues 6-digit PINs (vocab_battle.create_battle)

function conciseBattleOption(text: string): string {
  const clean = (text ?? "").trim().replace(/\s+/g, " ");
  if (!clean) return "";
  const colonIdx = clean.indexOf(":");
  if (colonIdx > 0) {
    const head = clean.slice(0, colonIdx).trim();
    if (head) return head;
  }
  return clean;
}

/** Student screen. "Points" here are this game's score, not platform points. */
export function VocabBattlePlayer({ initialPin = "", onClose }: VocabBattlePlayerProps) {
  const t = useTranslations("vocabBattle");
  const [pin, setPin] = React.useState(initialPin);
  const [hasJoined, setHasJoined] = React.useState(false);
  const [state, setState] = React.useState<PlayerBattleState | null>(null);
  const [isJoining, setIsJoining] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const [selectedAnswerIndex, setSelectedAnswerIndex] = React.useState<number | null>(null);
  const [answerResult, setAnswerResult] = React.useState<AnswerResult | null>(null);
  const [answerError, setAnswerError] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [questionStartTime, setQuestionStartTime] = React.useState<number>(() => Date.now());

  // Anti-cheat guard state
  const [fullscreenSupported] = React.useState(() => isFullscreenApiSupported());
  const [isFullscreen, setIsFullscreen] = React.useState(() => Boolean(getFullscreenElement()));
  const [hasExitedFullscreen, setHasExitedFullscreen] = React.useState(false);
  const [activeWarning, setActiveWarning] = React.useState<BattleViolationEventType | null>(null);
  const [localViolationCount, setLocalViolationCount] = React.useState(0);
  const lastViolationAtRef = React.useRef<Record<string, number>>({});
  const lastHiddenAtRef = React.useRef(0);
  const pinRef = React.useRef(pin);
  const qIndexRef = React.useRef(0);

  React.useEffect(() => {
    pinRef.current = pin;
  }, [pin]);

  React.useEffect(() => {
    qIndexRef.current = state?.currentQuestionIndex ?? 0;
  }, [state?.currentQuestionIndex]);

  const isGuardActive = hasJoined && (state?.status === "QUESTION" || state?.status === "LEADERBOARD");
  const isQuestionActive = hasJoined && state?.status === "QUESTION";

  const reportViolation = React.useCallback((eventType: BattleViolationEventType, detail?: string) => {
    const activePin = pinRef.current;
    if (!activePin) return;
    const now = Date.now();
    // Lightweight 500ms dedup so simultaneous window.blur + visibilitychange do not double-fire,
    // while the first violation dispatches immediately with keepalive: true (zero background throttling).
    const dedupeKey = eventType === "tab_switch" || eventType === "window_blur" ? "focus_leave" : eventType;
    const prev = lastViolationAtRef.current[dedupeKey] ?? 0;
    if (now - prev < 500) return;
    lastViolationAtRef.current[dedupeKey] = now;

    setActiveWarning(eventType);
    setLocalViolationCount((c) => c + 1);

    void api
      .post<{ violationCount?: number }>(
        `/v1/vocabulary/battle/${activePin}/violation`,
        {
          event_type: eventType,
          question_index: qIndexRef.current,
          detail: detail ?? "",
        },
        { keepalive: true },
      )
      .then((res) => {
        if (typeof res?.violationCount === "number") {
          setLocalViolationCount((prevCount) => Math.max(prevCount, res.violationCount as number));
        }
      })
      .catch(() => {
        // Non-blocking telemetry
      });
  }, []);

  const handleEnterFullscreen = React.useCallback(async () => {
    const entered = await requestBattleFullscreen();
    setIsFullscreen(entered);
    if (entered) setHasExitedFullscreen(false);
  }, []);

  // Lock background page scrolling during active QUESTION rounds so players cannot scroll away.
  React.useEffect(() => {
    if (!isQuestionActive || typeof document === "undefined") return;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
    };
  }, [isQuestionActive]);

  // Attempt fullscreen when transitioning into active QUESTION; exit cleanly on FINISHED or unmount.
  React.useEffect(() => {
    if (isQuestionActive && fullscreenSupported && !getFullscreenElement()) {
      void requestBattleFullscreen().then((entered) => setIsFullscreen(entered));
    }
    if (state?.status === "FINISHED") {
      exitBattleFullscreen();
      setIsFullscreen(false);
    }
  }, [isQuestionActive, fullscreenSupported, state?.status]);

  React.useEffect(() => () => exitBattleFullscreen(), []);

  // Anti-cheat listeners: fullscreen exit (Esc), tab switch, window blur, copy/cut, context menu, DevTools shortcuts.
  React.useEffect(() => {
    if (!isGuardActive || typeof window === "undefined" || typeof document === "undefined") return;

    const onFullscreenChange = () => {
      const nowFull = Boolean(getFullscreenElement());
      setIsFullscreen(nowFull);
      if (!nowFull) {
        setHasExitedFullscreen(true);
        reportViolation("fullscreen_exit", "Esc");
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        lastHiddenAtRef.current = Date.now();
        reportViolation("tab_switch");
      }
    };

    const onWindowBlur = () => {
      if (!document.hidden && Date.now() - lastHiddenAtRef.current > 500) {
        reportViolation("window_blur");
      }
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      reportViolation("context_menu");
    };

    const onCopyOrCut = (e: ClipboardEvent) => {
      e.preventDefault();
      reportViolation("copy_attempt", e.type);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === "F12") {
        e.preventDefault();
        reportViolation("devtools_shortcut", "F12");
        return;
      }
      if (mod && e.shiftKey && (key === "i" || key === "j" || key === "c")) {
        e.preventDefault();
        reportViolation("devtools_shortcut", `Ctrl+Shift+${key.toUpperCase()}`);
        return;
      }
      if (mod && key === "u") {
        e.preventDefault();
        reportViolation("devtools_shortcut", "Ctrl+U");
        return;
      }
      if (mod && (key === "c" || key === "x" || key === "a")) {
        e.preventDefault();
        reportViolation("copy_attempt", `Ctrl+${key.toUpperCase()}`);
      }
    };

    document.addEventListener("fullscreenchange", onFullscreenChange);
    document.addEventListener("webkitfullscreenchange", onFullscreenChange as EventListener);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("blur", onWindowBlur);
    document.addEventListener("contextmenu", onContextMenu);
    document.addEventListener("copy", onCopyOrCut);
    document.addEventListener("cut", onCopyOrCut);
    window.addEventListener("keydown", onKeyDown, true);

    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", onFullscreenChange as EventListener);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("blur", onWindowBlur);
      document.removeEventListener("contextmenu", onContextMenu);
      document.removeEventListener("copy", onCopyOrCut);
      document.removeEventListener("cut", onCopyOrCut);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [isGuardActive, reportViolation]);

  const handleJoin = async (pinToUse?: string) => {
    const targetPin = (pinToUse || pin).trim();
    if (!targetPin) {
      setErrorMsg(t("player.enterPin"));
      return;
    }
    setIsJoining(true);
    setErrorMsg(null);
    try {
      const joined = await api.post<PlayerBattleState>("/v1/vocabulary/battle/join", { pin: targetPin });
      setPin(targetPin);
      setState(joined);
      setHasJoined(true);
      if (joined.status === "QUESTION" && fullscreenSupported) {
        void handleEnterFullscreen();
      }
    } catch {
      setErrorMsg(t("player.joinFailed"));
    } finally {
      setIsJoining(false);
    }
  };

  React.useEffect(() => {
    if (initialPin && !hasJoined) void handleJoin(initialPin);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPin]);

  React.useEffect(() => {
    if (!hasJoined || !pin || state?.status === "FINISHED") return;
    let active = true;
    let pollController: AbortController | null = null;
    const interval = setInterval(async () => {
      if (!active || pollController) return;
      const controller = new AbortController();
      pollController = controller;
      try {
        const nextState = await api.get<PlayerBattleState>(
          `/v1/vocabulary/battle/${pin}/state`,
          undefined,
          { signal: controller.signal },
        );
        if (active && !controller.signal.aborted) {
          setState(nextState);
        }
      } catch (err) {
        if (!isAbortError(err)) console.error("Player poll error", err);
      } finally {
        if (pollController === controller) pollController = null;
      }
    }, 1500);
    return () => {
      active = false;
      pollController?.abort();
      pollController = null;
      clearInterval(interval);
    };
  }, [hasJoined, pin, state?.status]);

  React.useEffect(() => {
    if (state?.status !== "QUESTION") return;
    const currQId = state.currentQuestion?.questionId;
    const alreadyAns = currQId ? state.myState?.answers?.[currQId] : undefined;
    setAnswerError(null);
    if (alreadyAns) {
      setSelectedAnswerIndex(alreadyAns.selectedIndex);
      setAnswerResult({ isCorrect: alreadyAns.isCorrect, pointsGained: alreadyAns.pointsGained });
    } else {
      setSelectedAnswerIndex(null);
      setAnswerResult(null);
      setQuestionStartTime(Date.now());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.currentQuestionIndex, state?.status]);

  const handleChooseOption = async (optionIndex: number) => {
    if (selectedAnswerIndex !== null || isSubmitting || !state?.currentQuestion) return;
    setSelectedAnswerIndex(optionIndex);
    setAnswerError(null);
    setIsSubmitting(true);
    const elapsed = Math.max(0.1, (Date.now() - questionStartTime) / 1000);
    try {
      setAnswerResult(
        await api.post<AnswerResult>(`/v1/vocabulary/battle/${pin}/answer`, {
          questionIndex: state.currentQuestionIndex,
          selectedIndex: optionIndex,
          elapsedSec: elapsed,
        }),
      );
    } catch (err) {
      if (!(err instanceof ApiError && err.code === "ALREADY_ANSWERED")) {
        setSelectedAnswerIndex(null);
        setAnswerError(err instanceof ApiError && err.message ? err.message : t("player.answerFailed"));
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const closeButton = onClose && (
    <button type="button" onClick={onClose} aria-label={t("close")} className="p-1 rounded-lg hover:bg-surface-hover text-fg-muted">
      <X className="h-5 w-5" />
    </button>
  );

  if (!hasJoined) {
    return (
      <div className="rounded-3xl border border-border bg-surface p-5 sm:p-8 text-fg shadow-2xl w-full max-w-md mx-auto space-y-6">
        <div className="flex items-center justify-between border-b border-border pb-4">
          <div className="flex items-center gap-2">
            <Gamepad2 className="h-5 w-5 text-brand" aria-hidden="true" />
            <h2 className="text-lg font-bold">{t("player.joinTitle")}</h2>
          </div>
          {closeButton}
        </div>

        <div className="space-y-4 text-center">
          <label htmlFor="battle-pin" className="block text-sm text-fg-muted">{t("player.joinIntro")}</label>
          <Input
            id="battle-pin"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            placeholder={t("player.pinPlaceholder")}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, PIN_LENGTH))}
            maxLength={PIN_LENGTH}
            className="text-center font-mono text-3xl font-black tracking-widest h-16 rounded-2xl"
          />
          {errorMsg && (
            <p role="alert" className="text-sm text-danger bg-danger-bg p-2.5 rounded-xl border border-danger-border font-medium">{errorMsg}</p>
          )}
          <Button
            type="button"
            size="lg"
            onClick={() => handleJoin()}
            disabled={isJoining || pin.length < PIN_LENGTH}
            className="w-full font-bold h-12 text-base"
          >
            {isJoining ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {t("player.joining")}
              </>
            ) : (
              t("player.join")
            )}
          </Button>
        </div>
      </div>
    );
  }

  const score = state?.myState?.score ?? 0;
  const totalWarnings = Math.max(localViolationCount, state?.myState?.violationCount ?? 0);
  // My podium place, only if the server recorded one for this account.
  const myPlace = state?.myState ? state.winners?.find((w) => w.studentId === state.myState?.id) : undefined;

  return (
    <div
      className={cn(
        "rounded-3xl border border-border bg-surface p-4 sm:p-5 text-fg shadow-2xl w-full max-w-3xl mx-auto max-h-[calc(100dvh-2rem)] flex flex-col justify-between",
        isQuestionActive ? "overflow-hidden select-none" : "overflow-y-auto",
        isGuardActive && "select-none",
      )}
      data-testid="vocab-battle-player-shell"
    >
      <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
        <div className="min-w-0">
          <span className="text-sm text-fg-muted">{t("player.player")}</span>
          <p className="truncate text-sm font-bold text-fg">{state?.myState?.name || t("player.you")}</p>
        </div>
        <div className="flex items-center gap-2">
          {totalWarnings > 0 && (
            <Badge
              className="bg-danger-bg text-danger border border-danger-border text-xs font-bold"
              data-testid="player-warning-badge"
            >
              <ShieldAlert className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
              {totalWarnings}
            </Badge>
          )}
          {state?.myState?.streak && state.myState.streak > 1 ? (
            <Badge className="bg-orange-subtle text-orange border-border text-sm">
              <Flame className="h-3 w-3 mr-1 fill-current" aria-hidden="true" />
              {t("streak", { count: state.myState.streak })}
            </Badge>
          ) : null}
          <div className="bg-brand-subtle border border-border px-3 py-1 rounded-xl text-brand-subtle-fg font-mono font-bold text-sm tabular-nums">
            {t("gameScore", { score })}
          </div>
          {closeButton}
        </div>
      </div>

      {isGuardActive && activeWarning && (
        <div
          role="alert"
          data-testid="player-anticheat-warning"
          className="mt-3 rounded-2xl border border-danger-border bg-danger-bg px-3.5 py-2.5 text-danger flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-start gap-2 min-w-0">
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-bold leading-snug">{t("player.antiCheatWarningTitle")}</p>
              <p className="text-xs leading-snug">
                {t(`violations.${activeWarning}`)} · {t("player.antiCheatWarningCount", { count: totalWarnings })}
              </p>
            </div>
          </div>
          {fullscreenSupported && !isFullscreen && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void handleEnterFullscreen()}
              className="shrink-0 border-danger-border text-danger hover:bg-surface"
            >
              <Maximize2 className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" />
              {t("player.reenterFullscreen")}
            </Button>
          )}
        </div>
      )}

      {isQuestionActive && fullscreenSupported && !isFullscreen && !activeWarning && (
        <div
          data-testid="player-fullscreen-prompt"
          className="mt-3 rounded-2xl border border-warning-border bg-warning-bg px-3.5 py-2.5 text-warning flex flex-wrap items-center justify-between gap-2"
        >
          <p className="text-xs sm:text-sm font-medium flex-1 min-w-0">{t("player.fullscreenRequired")}</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void handleEnterFullscreen()}
            className="shrink-0 border-warning-border text-warning hover:bg-surface"
          >
            <Maximize2 className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" />
            {hasExitedFullscreen ? t("player.reenterFullscreen") : t("player.enterFullscreen")}
          </Button>
        </div>
      )}

      {state?.status === "WAITING" && (
        <div className="py-12 text-center space-y-4 my-auto">
          <Loader2 className="h-10 w-10 animate-spin text-brand mx-auto" aria-hidden="true" />
          <h3 className="text-xl font-bold text-fg">{t("player.inGame")}</h3>
          <p className="text-sm text-fg-muted">{t("player.waitTeacher")}</p>
          <div className="inline-block bg-bg-subtle border border-border px-4 py-2 rounded-xl text-sm font-mono text-fg">{t("player.pin", { pin })}</div>
          <p className="text-xs text-fg-muted max-w-md mx-auto">{t("player.scrollLockedHint")}</p>
          {fullscreenSupported && !isFullscreen && (
            <div>
              <Button type="button" size="sm" variant="outline" onClick={() => void handleEnterFullscreen()}>
                <Maximize2 className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" />
                {t("player.enterFullscreen")}
              </Button>
            </div>
          )}
        </div>
      )}

      {state?.status === "QUESTION" && state.currentQuestion && (
        <div className="py-3 space-y-4 flex-1 flex flex-col justify-between">
          <div className="text-center space-y-1">
            <span className="text-xs sm:text-sm font-medium text-fg-muted">
              {t("question", { current: state.currentQuestionIndex + 1, total: state.totalQuestions })}
            </span>
            <h2 className="text-2xl sm:text-3xl font-black text-fg leading-tight">{state.currentQuestion.english}</h2>
            <p className="text-xs sm:text-sm text-fg-muted">{t("prompt", { word: state.currentQuestion.english })}</p>
            {answerError && (
              <p role="alert" className="mx-auto max-w-md rounded-xl border border-danger-border bg-danger-bg px-3 py-1.5 text-xs font-medium text-danger">
                {answerError}
              </p>
            )}
          </div>

          {selectedAnswerIndex !== null ? (
            <div className="p-5 rounded-2xl bg-bg-subtle border border-border text-center space-y-2.5 my-auto" aria-live="polite">
              {answerResult ? (
                answerResult.isCorrect ? (
                  <>
                    <CheckCircle2 className="h-12 w-12 text-success mx-auto" aria-hidden="true" />
                    <h3 className="text-xl sm:text-2xl font-black text-success">{t("player.correct")}</h3>
                    {answerResult.pointsGained > 0 && (
                      <p className="text-sm font-semibold text-fg">{t("player.gained", { points: answerResult.pointsGained })}</p>
                    )}
                  </>
                ) : (
                  <>
                    <XCircle className="h-12 w-12 text-danger mx-auto" aria-hidden="true" />
                    <h3 className="text-xl sm:text-2xl font-black text-danger">{t("player.wrong")}</h3>
                    <p className="text-sm text-fg-muted">{t("player.nextLuck")}</p>
                  </>
                )
              ) : (
                <>
                  <Loader2 className="h-8 w-8 animate-spin text-brand mx-auto" aria-hidden="true" />
                  <p className="text-sm text-fg font-medium">{t("player.received")}</p>
                </>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:gap-3" data-testid="battle-answer-grid">
              {state.currentQuestion.options.map((opt, idx) => {
                const shape = BATTLE_ANSWER_STYLES[idx % BATTLE_ANSWER_STYLES.length];
                const label = conciseBattleOption(opt);
                return (
                  <button
                    key={idx}
                    type="button"
                    title={opt}
                    onClick={() => handleChooseOption(idx)}
                    className={cn(shape.bg, shape.text, "min-h-[60px] min-w-0 px-2.5 py-2.5 sm:px-4 sm:py-3 rounded-2xl flex items-center justify-between gap-1.5 sm:gap-2.5 font-bold text-xs sm:text-base leading-snug shadow-lg hover:brightness-110 active:scale-95 transition-all text-left")}
                  >
                    <span className="min-w-0 flex-1 line-clamp-2 break-words">{label}</span>
                    <span className="shrink-0 text-base sm:text-lg" aria-hidden="true">{shape.shape}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="text-center text-xs sm:text-sm text-fg-muted">{t("player.teacherAdvances")}</div>
        </div>
      )}

      {state?.status === "LEADERBOARD" && (
        <div className="py-6 text-center space-y-5 my-auto">
          <Trophy className="h-10 w-10 text-warning mx-auto" aria-hidden="true" />
          <h3 className="text-xl font-bold text-fg">{t("player.leaderboardTitle")}</h3>
          <div className="bg-bg-subtle border border-border rounded-2xl p-4 max-w-sm mx-auto space-y-2">
            <span className="text-sm text-fg-muted">{t("player.yourScore")}</span>
            <div className="text-3xl font-black text-brand font-mono tabular-nums">{t("gameScore", { score })}</div>
          </div>
          <p className="text-sm text-fg-muted">{t("player.waitNext")}</p>
        </div>
      )}

      {state?.status === "FINISHED" && (
        <div className="py-8 text-center space-y-6 my-auto">
          <Crown className="h-12 w-12 text-warning mx-auto" aria-hidden="true" />
          <h2 className="text-2xl font-black text-fg">{t("player.finishedTitle")}</h2>
          <div className="bg-bg-subtle border border-border rounded-2xl p-6 max-w-sm mx-auto space-y-2">
            <span className="text-sm text-fg-muted">{t("player.finalScore")}</span>
            <div className="text-4xl font-black text-warning font-mono tabular-nums">{t("gameScore", { score })}</div>
            {myPlace && <p className="text-sm font-semibold text-fg">{t("player.yourPlace", { rank: myPlace.rank })}</p>}
            {myPlace && myPlace.pointsAwarded > 0 && (
              <p className="text-sm font-semibold text-success">{t("pointsAwarded", { points: myPlace.pointsAwarded })}</p>
            )}
          </div>
          <Button type="button" onClick={onClose} className="font-bold px-8">{t("player.exit")}</Button>
        </div>
      )}
    </div>
  );
}
