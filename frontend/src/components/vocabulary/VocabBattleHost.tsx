"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  ChevronRight,
  Clock,
  Crown,
  Download,
  FileSpreadsheet,
  Flame,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  Trophy,
  Users,
  Volume2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { ApiError, api, isAbortError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { BATTLE_ANSWER_STYLES } from "./battle-answer-styles";
import { getPronunciationEngine } from "@/lib/pronunciation/engine";

export interface VocabBattleHostProps {
  setId: string;
  onClose?: () => void;
}

export interface ParticipantItem {
  id: string;
  name: string;
  score: number;
  streak: number;
  correctCount?: number;
  totalWords?: number;
  accuracy?: number;
  violationCount?: number;
}

export interface BattleViolationAlert {
  id: string;
  studentId: string;
  studentName: string;
  eventType: string;
  questionIndex: number;
  detail?: string;
  timestamp: string;
}

export interface BattleParticipantResult {
  rank: number;
  id: string;
  name: string;
  score: number;
  streak: number;
  correctCount: number;
  totalWords: number;
  scoreDisplay: string;
  accuracy: number;
  violationCount: number;
  violationDetails?: string;
  missedWords?: string[];
}

export interface BattleStateResponse {
  sessionId: string;
  pin: string;
  setTitle: string;
  level: string;
  status: "WAITING" | "QUESTION" | "LEADERBOARD" | "FINISHED";
  currentQuestionIndex: number;
  totalQuestions: number;
  currentQuestion?: {
    questionId: string;
    english: string;
    prompt: string;
    options: string[];
    correctIndex?: number;
    timeLimit: number;
  } | null;
  answeredCount: number;
  totalParticipants: number;
  leaderboard: ParticipantItem[];
  violationAlerts?: BattleViolationAlert[];
  totalViolations?: number;
  participantResults?: BattleParticipantResult[];
  /** Recorded by the server when the battle ends. Absent on an older API. */
  winners?: BattleWinner[];
}

export interface BattleWinner {
  rank: number;
  studentId: string;
  name: string;
  score: number;
  pointsAwarded: number;
}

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

const KNOWN_VIOLATION_TYPES = new Set([
  "fullscreen_exit",
  "tab_switch",
  "window_blur",
  "copy_attempt",
  "context_menu",
  "devtools_shortcut",
]);

function formatAlertTime(iso: string): string {
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return "";
    return dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return "";
  }
}

/**
 * Host screen. Scores shown here are the battle's own game score. Platform points appear on the podium only
 * when the FINISHED state lists them in `winners` with `pointsAwarded` above zero: nothing is claimed that the
 * server did not record.
 */
export function VocabBattleHost({ setId, onClose }: VocabBattleHostProps) {
  const t = useTranslations("vocabBattle");
  const [battleState, setBattleState] = React.useState<BattleStateResponse | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [isAdvancing, setIsAdvancing] = React.useState(false);
  const [timeLeft, setTimeLeft] = React.useState<number | null>(null);
  const [errorKey, setErrorKey] = React.useState<"createFailed" | "emptySetError" | "nextFailed" | null>(null);
  const [dismissedAlertIds, setDismissedAlertIds] = React.useState<string[]>([]);
  const [freshAlertIds, setFreshAlertIds] = React.useState<string[]>([]);
  const [isExportingExcel, setIsExportingExcel] = React.useState(false);
  const [excelError, setExcelError] = React.useState(false);
  const [autoExportExcel, setAutoExportExcel] = React.useState(false);
  const errorMsg = errorKey ? t(errorKey) : null;
  const stateGenRef = React.useRef(0);
  const pollAbortRef = React.useRef<AbortController | null>(null);
  const autoExportedPinRef = React.useRef<string | null>(null);
  const seenAlertIdsRef = React.useRef<Set<string>>(new Set());
  const alertsHydratedRef = React.useRef(false);

  React.useEffect(() => {
    const controller = new AbortController();
    async function initBattle() {
      await Promise.resolve();
      if (controller.signal.aborted) return;
      setIsLoading(true);
      setErrorKey(null);
      try {
        const createRes = await api.post<{ pin: string }>(
          "/v1/vocabulary/battle/create",
          { setId },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        const stateRes = await api.get<BattleStateResponse>(
          `/v1/vocabulary/battle/${createRes.pin}/state`,
          undefined,
          { signal: controller.signal },
        );
        if (!controller.signal.aborted) {
          stateGenRef.current += 1;
          setBattleState(stateRes);
        }
      } catch (err) {
        if (!isAbortError(err) && !controller.signal.aborted) {
          if (err instanceof ApiError && (err.code === "EMPTY_VOCABULARY_SET" || err.code === "NOT_ENOUGH_WORDS")) {
            setErrorKey("emptySetError");
          } else {
            setErrorKey("createFailed");
          }
        }
      } finally {
        if (!controller.signal.aborted) setIsLoading(false);
      }
    }
    void initBattle();
    return () => {
      controller.abort();
    };
  }, [setId]);

  React.useEffect(() => {
    const pin = battleState?.pin;
    if (!pin || battleState.status === "FINISHED") return;
    let active = true;

    const pollOnce = async () => {
      if (!active || pollAbortRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      const controller = new AbortController();
      pollAbortRef.current = controller;
      const genAtStart = stateGenRef.current;
      try {
        const nextState = await api.get<BattleStateResponse>(
          `/v1/vocabulary/battle/${pin}/state`,
          undefined,
          { signal: controller.signal },
        );
        if (active && !controller.signal.aborted && genAtStart === stateGenRef.current) {
          setBattleState(nextState);
        }
      } catch (e) {
        if (!isAbortError(e)) console.error("Polling error", e);
      } finally {
        if (pollAbortRef.current === controller) pollAbortRef.current = null;
      }
    };

    const interval = setInterval(() => {
      void pollOnce();
    }, 1200);

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void pollOnce();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }

    return () => {
      active = false;
      pollAbortRef.current?.abort();
      pollAbortRef.current = null;
      clearInterval(interval);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [battleState?.pin, battleState?.status]);

  // Trigger an immediate visual highlight + toast whenever new anti-cheat alerts arrive.
  React.useEffect(() => {
    const alerts = battleState?.violationAlerts ?? [];
    if (!alertsHydratedRef.current) {
      if (battleState) {
        for (const a of alerts) seenAlertIdsRef.current.add(a.id);
        alertsHydratedRef.current = true;
      }
      return;
    }
    const fresh = alerts.filter((a) => !seenAlertIdsRef.current.has(a.id));
    for (const a of alerts) seenAlertIdsRef.current.add(a.id);
    if (fresh.length === 0) return;

    const freshIds = fresh.map((a) => a.id);
    setFreshAlertIds((prev) => [...new Set([...prev, ...freshIds])]);
    const latest = fresh[0];
    const eventLabel = KNOWN_VIOLATION_TYPES.has(latest.eventType)
      ? t(`violations.${latest.eventType as "fullscreen_exit"}`)
      : latest.eventType;
    if (typeof toast.warning === "function") {
      toast.warning(`${latest.studentName} · ${eventLabel}`, {
        description: t("host.alertQuestion", { num: latest.questionIndex + 1 }),
      });
    }
    const clearTimer = window.setTimeout(() => {
      setFreshAlertIds((prev) => prev.filter((id) => !freshIds.includes(id)));
    }, 4000);
    return () => window.clearTimeout(clearTimer);
  }, [battleState, t]);

  // Countdown from the question's own time limit (sent by the server), shown only while a question is open.
  const limit = battleState?.currentQuestion?.timeLimit;
  React.useEffect(() => {
    if (battleState?.status !== "QUESTION" || !limit) {
      setTimeLeft(null);
      return;
    }
    setTimeLeft(limit);
    const timer = setInterval(() => setTimeLeft((prev) => (prev != null && prev > 0 ? prev - 1 : 0)), 1000);
    return () => clearInterval(timer);
  }, [battleState?.status, battleState?.currentQuestionIndex, limit]);

  const handleNextStep = async () => {
    if (!battleState?.pin || isAdvancing) return;
    pollAbortRef.current?.abort();
    pollAbortRef.current = null;
    stateGenRef.current += 1;
    setIsAdvancing(true);
    setErrorKey(null);
    try {
      const next = await api.post<BattleStateResponse>(`/v1/vocabulary/battle/${battleState.pin}/next`, {});
      stateGenRef.current += 1;
      setBattleState(next);
    } catch {
      setErrorKey("nextFailed");
    } finally {
      setIsAdvancing(false);
    }
  };

  // Shared engine: the same word twice, never overlapping a previous round's audio.
  const handlePlayAudio = (word: string) => {
    void getPronunciationEngine().play({ text: word, repeat: 2, owner: "vocab-battle-host" });
  };
  React.useEffect(() => () => getPronunciationEngine().stop("vocab-battle-host"), []);

  const handleDownloadExcel = React.useCallback(
    async (pinOverride?: string) => {
      const targetPin = pinOverride || battleState?.pin;
      if (!targetPin || isExportingExcel) return;
      setIsExportingExcel(true);
      setExcelError(false);
      try {
        const { blob, filename } = await api.downloadBlob(
          `/v1/vocabulary/battle/${targetPin}/export-xlsx`,
        );
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename || `vocab-battle-${targetPin}-results.xlsx`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch {
        setExcelError(true);
      } finally {
        setIsExportingExcel(false);
      }
    },
    [battleState?.pin, isExportingExcel],
  );

  // Optional auto-download of Excel workbook as soon as the battle finishes.
  React.useEffect(() => {
    if (
      battleState?.status === "FINISHED" &&
      autoExportExcel &&
      battleState.pin &&
      autoExportedPinRef.current !== battleState.pin
    ) {
      autoExportedPinRef.current = battleState.pin;
      void handleDownloadExcel(battleState.pin);
    }
  }, [battleState?.status, battleState?.pin, autoExportExcel, handleDownloadExcel]);

  const formatViolationType = (eventType: string) =>
    KNOWN_VIOLATION_TYPES.has(eventType)
      ? t(`violations.${eventType as "fullscreen_exit"}`)
      : eventType;

  const dismissAlert = (id: string) => {
    setDismissedAlertIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  };

  if (isLoading) {
    return (
      <div className="rounded-3xl border border-border bg-surface p-12 text-center text-fg flex flex-col items-center gap-4">
        <RefreshCw className="h-10 w-10 animate-spin text-brand" />
        <h2 className="text-xl font-bold">{t("host.loadingTitle")}</h2>
        <p className="text-sm text-fg-muted">{t("host.loadingBody")}</p>
      </div>
    );
  }

  if (errorMsg && !battleState) {
    return (
      <div className="rounded-3xl border border-danger-border bg-danger-bg p-8 text-danger flex flex-col items-center gap-4">
        <p className="font-semibold">{errorMsg}</p>
        <Button variant="outline" onClick={onClose}>{t("close")}</Button>
      </div>
    );
  }

  if (!battleState) return null;
  const board = battleState.leaderboard;
  const violationAlerts = battleState.violationAlerts ?? [];
  const totalViolations = battleState.totalViolations ?? violationAlerts.length;
  const visibleToasts = violationAlerts
    .filter((a) => !dismissedAlertIds.includes(a.id))
    .slice(0, 3);
  const participantResults = battleState.participantResults ?? [];
  const flaggedPlayers = board.filter((p) => (p.violationCount ?? 0) > 0);
  // Podium: the server's recorded winners; on an older API the top of the board, without any points claim.
  const podium: BattleWinner[] = battleState.winners
    ?? board.slice(0, 3).map((p, index) => ({ rank: index + 1, studentId: p.id, name: p.name, score: p.score, pointsAwarded: 0 }));
  const isLastQuestion = battleState.currentQuestionIndex + 1 >= battleState.totalQuestions;

  return (
    <div className="relative rounded-3xl border border-border bg-surface text-fg p-4 md:p-6 shadow-2xl max-h-[calc(100dvh-2rem)] overflow-y-auto flex flex-col justify-between">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div className="flex min-w-0 items-center gap-3">
          <Badge variant="brand" className="text-xs px-2.5 py-1">{t("badge")}</Badge>
          <span className="truncate text-sm font-semibold text-fg-muted">{battleState.setTitle}</span>
        </div>
        <div className="flex items-center gap-2 sm:gap-3">
          {totalViolations > 0 && (
            <div
              data-testid="host-violations-counter"
              className="flex items-center gap-1.5 text-xs sm:text-sm font-bold text-danger bg-danger-bg px-2.5 py-1.5 rounded-xl border border-danger-border"
            >
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{t("host.alertsCount", { count: totalViolations })}</span>
            </div>
          )}
          <div className="flex items-center gap-1.5 text-sm text-fg-muted bg-bg-subtle px-3 py-1.5 rounded-xl border border-border">
            <Users className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
            <span>{t("host.players", { count: battleState.totalParticipants })}</span>
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label={t("close")}
              className="p-1.5 rounded-xl bg-bg-subtle hover:bg-surface-hover text-fg-muted hover:text-fg transition-colors"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>
      </div>

      {errorMsg && <p role="alert" className="mt-3 rounded-xl border border-danger-border bg-danger-bg p-2.5 text-sm text-danger">{errorMsg}</p>}
      {excelError && <p role="alert" className="mt-3 rounded-xl border border-danger-border bg-danger-bg p-2.5 text-sm text-danger">{t("host.excelFailed")}</p>}

      {battleState.status !== "FINISHED" && visibleToasts.length > 0 && (
        <div className="mt-3 space-y-2" data-testid="host-anticheat-feed" aria-live="polite">
          <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-danger">
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t("host.alertsTitle")}</span>
          </div>
          <ul className="space-y-1.5">
            {visibleToasts.map((alert) => {
              const timeStr = formatAlertTime(alert.timestamp);
              return (
                <li
                  key={alert.id}
                  role="alert"
                  data-testid="host-anticheat-toast"
                  data-fresh={freshAlertIds.includes(alert.id) ? "true" : undefined}
                  className={cn(
                    "flex items-center justify-between gap-2 rounded-xl border border-danger-border bg-danger-bg px-3 py-2 text-xs sm:text-sm text-danger transition-shadow",
                    freshAlertIds.includes(alert.id) && "ring-2 ring-danger/50",
                  )}
                >
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                    <span className="font-bold truncate">{alert.studentName}</span>
                    <span>·</span>
                    <span className="font-medium">{formatViolationType(alert.eventType)}</span>
                    <span className="text-xs opacity-80">
                      ({t("host.alertQuestion", { num: alert.questionIndex + 1 })}
                      {timeStr ? ` · ${timeStr}` : ""})
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => dismissAlert(alert.id)}
                    aria-label={t("host.dismissAlert")}
                    className="p-1 rounded-lg hover:bg-surface/60 text-danger shrink-0"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {battleState.status === "WAITING" && (
        <div className="py-8 flex flex-col items-center justify-center text-center space-y-6">
          <div className="space-y-2">
            <span className="text-sm uppercase tracking-widest text-brand font-semibold">{t("host.pinLabel")}</span>
            <div className="text-6xl md:text-8xl font-black tracking-widest text-fg tabular-nums select-all">{battleState.pin}</div>
            <p className="text-sm text-fg-muted">{t("host.joinHint", { site: "bestwayec.uz/vocabulary" })}</p>
          </div>

          <div className="w-full max-w-2xl bg-bg-subtle border border-border rounded-2xl p-6 min-h-[140px] flex flex-col items-center justify-center">
            {board.length === 0 ? (
              <div className="flex items-center gap-2 text-fg-muted text-sm">
                <RefreshCw className="h-4 w-4 animate-spin text-brand" aria-hidden="true" />
                <span>{t("host.waitingJoin")}</span>
              </div>
            ) : (
              <div className="flex flex-wrap justify-center gap-2.5">
                {board.map((p) => (
                  <Badge key={p.id} variant="brand" className="text-sm px-3.5 py-1.5 rounded-xl inline-flex items-center gap-1.5">
                    <span>{p.name}</span>
                    {(p.violationCount ?? 0) > 0 && (
                      <span
                        data-testid={`roster-violation-badge-${p.id}`}
                        className="inline-flex items-center gap-0.5 rounded-md bg-danger-bg border border-danger-border px-1.5 py-0.5 text-xs font-bold text-danger"
                      >
                        <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                        {p.violationCount}
                      </span>
                    )}
                  </Badge>
                ))}
              </div>
            )}
          </div>

          <label className="inline-flex items-center gap-2 text-xs sm:text-sm text-fg-muted cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoExportExcel}
              onChange={(e) => setAutoExportExcel(e.target.checked)}
              className="h-4 w-4 rounded border-border accent-brand"
            />
            <span>{t("host.autoExportToggle")}</span>
          </label>

          <Button
            type="button"
            size="lg"
            onClick={handleNextStep}
            disabled={isAdvancing || battleState.totalParticipants === 0}
            className="font-bold text-base px-8"
          >
            <Play className="mr-2 h-5 w-5 fill-current" />
            {battleState.totalParticipants === 0 ? t("host.waitStudents") : t("host.start")}
          </Button>
        </div>
      )}

      {battleState.status === "QUESTION" && battleState.currentQuestion && (
        <div className="py-3 space-y-4 flex-1 flex flex-col justify-between">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Badge variant="neutral" className="text-sm">
              {t("question", { current: battleState.currentQuestionIndex + 1, total: battleState.totalQuestions })}
            </Badge>
            {timeLeft != null && (
              <div className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-warning" aria-hidden="true" />
                <span className={cn("font-mono text-xl font-bold tabular-nums", timeLeft <= 5 ? "text-danger" : "text-warning")}>
                  {t("host.seconds", { count: timeLeft })}
                </span>
              </div>
            )}
            <div className="text-sm text-fg-muted">
              {t("host.answered", { answered: battleState.answeredCount, total: battleState.totalParticipants })}
            </div>
          </div>

          <div className="text-center py-2 space-y-1">
            <div className="inline-flex items-center gap-3">
              <h2 className="text-3xl md:text-4xl font-black text-fg leading-tight">{battleState.currentQuestion.english}</h2>
              <button
                type="button"
                onClick={() => handlePlayAudio(battleState.currentQuestion?.english || "")}
                className="p-2 rounded-xl bg-bg-subtle hover:bg-brand-subtle text-brand transition-colors"
                aria-label={t("listen")}
                title={t("listen")}
              >
                <Volume2 className="h-5 w-5" />
              </button>
            </div>
            <p className="text-xs sm:text-sm text-fg-muted">{t("prompt", { word: battleState.currentQuestion.english })}</p>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:gap-3">
            {battleState.currentQuestion.options.map((opt, idx) => {
              const col = BATTLE_ANSWER_STYLES[idx % BATTLE_ANSWER_STYLES.length];
              const label = conciseBattleOption(opt);
              return (
                <div key={idx} title={opt} className={cn(col.bg, col.text, "min-w-0 px-3 py-2.5 sm:px-4 sm:py-3.5 rounded-2xl flex items-center gap-2 sm:gap-3 shadow-lg")}>
                  <span className="shrink-0 text-lg sm:text-xl" aria-hidden="true">{col.shape}</span>
                  <span className="min-w-0 flex-1 text-xs sm:text-base md:text-lg font-bold leading-snug line-clamp-2 break-words">{label}</span>
                </div>
              );
            })}
          </div>

          {flaggedPlayers.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-1" data-testid="question-flagged-roster">
              {flaggedPlayers.map((p) => (
                <span
                  key={p.id}
                  data-testid={`roster-violation-badge-${p.id}`}
                  className="inline-flex items-center gap-1 rounded-xl border border-danger-border bg-danger-bg px-2.5 py-1 text-xs font-bold text-danger"
                >
                  <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{p.name}</span>
                  <span>({p.violationCount})</span>
                </span>
              ))}
            </div>
          )}

          <div className="flex justify-end pt-2">
            <Button type="button" onClick={handleNextStep} disabled={isAdvancing} className="font-bold">
              {t("host.showLeaderboard")}
              <ChevronRight className="ml-2 h-4 w-4" />
            </Button>
          </div>
        </div>
      )}

      {battleState.status === "LEADERBOARD" && (
        <div className="py-6 space-y-6 flex-1 flex flex-col justify-between">
          <div className="text-center space-y-1">
            <div className="inline-flex items-center gap-2 text-warning font-bold text-sm uppercase tracking-wider">
              <Trophy className="h-4 w-4" aria-hidden="true" />
              <span>{t("host.leaderboardBadge")}</span>
            </div>
            <h3 className="text-2xl font-black text-fg">{t("host.leaderboardTitle")}</h3>
          </div>

          <ol className="space-y-2.5 max-w-xl mx-auto w-full">
            {board.slice(0, 5).map((p, idx) => {
              const isFirst = idx === 0;
              return (
                <li
                  key={p.id}
                  className={cn(
                    "flex items-center justify-between gap-3 p-3.5 rounded-2xl border",
                    isFirst ? "bg-warning-bg border-warning-border" : "bg-bg-subtle border-border",
                  )}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span
                      className={cn(
                        "w-7 h-7 shrink-0 rounded-xl flex items-center justify-center font-bold text-sm",
                        isFirst ? "border border-warning-border bg-warning-bg text-warning" : "bg-surface-hover text-fg",
                      )}
                    >
                      {idx + 1}
                    </span>
                    <span className="truncate font-semibold text-base text-fg">{p.name}</span>
                    {(p.violationCount ?? 0) > 0 && (
                      <span
                        data-testid={`roster-violation-badge-${p.id}`}
                        className="inline-flex shrink-0 items-center gap-1 text-xs font-bold text-danger bg-danger-bg border border-danger-border px-2 py-0.5 rounded-lg"
                      >
                        <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                        {t("host.violationsBadge", { count: p.violationCount ?? 0 })}
                      </span>
                    )}
                    {p.streak > 1 && (
                      <span className="inline-flex shrink-0 items-center gap-1 text-sm text-orange bg-orange-subtle px-2 py-0.5 rounded-lg">
                        <Flame className="h-3 w-3 fill-current" aria-hidden="true" />
                        {t("streak", { count: p.streak })}
                      </span>
                    )}
                  </div>
                  <span className="shrink-0 font-mono font-bold text-lg tabular-nums text-fg">{t("gameScore", { score: p.score })}</span>
                </li>
              );
            })}
          </ol>

          <div className="flex justify-end pt-4">
            <Button type="button" onClick={handleNextStep} disabled={isAdvancing} className="font-bold">
              {isLastQuestion ? t("host.announce") : t("host.nextQuestion")}
              <ChevronRight className="ml-2 h-4 w-4" />
            </Button>
          </div>
        </div>
      )}

      {battleState.status === "FINISHED" && (
        <div className="py-6 text-center space-y-6 flex-1 flex flex-col justify-center items-center">
          <div className="space-y-2">
            <div className="inline-flex p-3 rounded-2xl bg-warning-bg border border-warning-border text-warning">
              <Crown className="h-8 w-8" aria-hidden="true" />
            </div>
            <h2 className="text-3xl md:text-4xl font-black text-fg">{t("host.podiumTitle")}</h2>
            <p className="text-sm text-fg-muted">{t("host.podiumNote")}</p>
          </div>

          {podium.length === 0 ? (
            <p className="text-sm text-fg-muted max-w-sm">{t("host.noPodium")}</p>
          ) : (
            <ol data-testid="battle-podium" className="flex items-end justify-center gap-4 max-w-lg w-full pt-6">
              {[2, 1, 3].map((rank) => {
                const p = podium.find((w) => w.rank === rank);
                if (!p) return null;
                const tone = rank === 1
                  ? { box: "h-36 bg-warning-bg border-warning-border", num: "text-3xl text-warning" }
                  : rank === 2
                  ? { box: "h-28 bg-surface-hover border-border-strong", num: "text-2xl text-fg-muted" }
                  : { box: "h-20 bg-orange-subtle border-border", num: "text-xl text-orange" };
                return (
                  <li key={p.studentId} className={cn("flex-1 min-w-0 flex flex-col items-center", rank === 1 && "-mt-6")}>
                    {rank === 1 && <Crown className="h-6 w-6 text-warning mb-1" aria-hidden="true" />}
                    <span className="text-sm font-bold text-fg truncate max-w-full">{p.name}</span>
                    <span className="text-sm text-fg-muted font-mono tabular-nums">{t("gameScore", { score: p.score })}</span>
                    {p.pointsAwarded > 0 && (
                      <span className="text-xs font-semibold text-success">{t("pointsAwarded", { points: p.pointsAwarded })}</span>
                    )}
                    <div className={cn("w-full border rounded-t-2xl flex items-center justify-center mt-2", tone.box)}>
                      <span className={cn("font-black", tone.num)}>{t("host.place", { rank })}</span>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}

          {participantResults.length > 0 && (
            <div className="w-full text-left space-y-2.5 pt-2" data-testid="battle-results-table">
              <h3 className="text-sm font-bold text-fg flex items-center gap-2">
                <FileSpreadsheet className="h-4 w-4 text-brand" aria-hidden="true" />
                <span>{t("host.resultsTableTitle")}</span>
              </h3>
              <div className="overflow-x-auto rounded-2xl border border-border bg-bg-subtle">
                <table className="w-full text-left text-xs sm:text-sm">
                  <thead>
                    <tr className="border-b border-border text-fg-muted">
                      <th className="px-3 py-2 font-semibold">{t("host.colRank")}</th>
                      <th className="px-3 py-2 font-semibold">{t("host.colStudent")}</th>
                      <th className="px-3 py-2 font-semibold text-center">{t("host.colCorrectTotal")}</th>
                      <th className="px-3 py-2 font-semibold text-center">{t("host.colAccuracy")}</th>
                      <th className="px-3 py-2 font-semibold text-right">{t("host.colScore")}</th>
                      <th className="px-3 py-2 font-semibold text-center">{t("host.colViolations")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {participantResults.map((row) => (
                      <tr key={row.id} className="hover:bg-surface-hover/50">
                        <td className="px-3 py-2 font-mono font-bold text-fg-muted">{row.rank}</td>
                        <td className="px-3 py-2 font-semibold text-fg">{row.name}</td>
                        <td className="px-3 py-2 text-center font-mono font-bold text-fg tabular-nums">
                          {row.scoreDisplay}
                        </td>
                        <td className="px-3 py-2 text-center font-mono tabular-nums text-fg">
                          {`${Math.round(row.accuracy * 10) / 10}%`}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold tabular-nums text-brand">
                          {t("gameScore", { score: row.score })}
                        </td>
                        <td className="px-3 py-2 text-center">
                          {row.violationCount > 0 ? (
                            <span className="inline-flex items-center gap-1 rounded-lg border border-danger-border bg-danger-bg px-2 py-0.5 text-xs font-bold text-danger">
                              <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                              {row.violationCount}
                            </span>
                          ) : (
                            <span className="text-xs text-fg-muted">{t("host.noViolations")}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <Button
              type="button"
              size="lg"
              data-testid="battle-export-xlsx-btn"
              onClick={() => void handleDownloadExcel()}
              disabled={isExportingExcel}
              className="font-bold px-6"
            >
              {isExportingExcel ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="mr-2 h-4 w-4" aria-hidden="true" />
              )}
              {isExportingExcel ? t("host.downloadingExcel") : t("host.downloadExcel")}
            </Button>
            <Button type="button" size="lg" variant="outline" onClick={onClose} className="font-bold px-8">
              {t("host.finishClose")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
