"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Bell,
  BellOff,
  CheckCircle2,
  Clock,
  Eye,
  Lock,
  LockOpen,
  MessageSquareWarning,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Send,
  ShieldAlert,
  Volume2,
  VolumeX,
  XCircle,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/feedback";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import type { IntegrityStatus, ProctorSeverity } from "@/lib/strict-proctoring";
import { ForensicTimelineDrawer, formatMsShort } from "./ForensicTimelineDrawer";
import { IntegrityBadge } from "./IntegrityBadge";

export type LiveCandidateStatus =
  | "ONLINE_CLEAN"
  | "AWAY_NOW"
  | "WARNING"
  | "LOCKED"
  | "SUBMITTED"
  | "INVALIDATED";

export interface LiveProctorCandidate {
  attemptId: string;
  studentId: string;
  studentName: string;
  groupId: string | null;
  groupName: string;
  examId: string;
  examTitle: string;
  attemptStatus: string;
  mode: string;
  liveStatus: LiveCandidateStatus;
  currentSkill: string;
  currentQuestionRef: string;
  answeredCount: number;
  totalQuestions: number;
  strikeCount: number;
  maxStrikes: number;
  awayTotalMs: number;
  riskScore: number;
  integrityStatus: IntegrityStatus;
  isLocked: boolean;
  lockReason: string;
  pendingWarning: string;
  lastHeartbeatAt: string | null;
  startedAt: string;
}

export interface LiveProctorAlert {
  id: string;
  attemptId: string;
  studentName: string;
  groupName: string;
  examTitle: string;
  eventType: string;
  severity: ProctorSeverity;
  skill: string;
  questionRef: string;
  awayDurationMs: number;
  strikeCount: number;
  maxStrikes: number;
  isLocked: boolean;
  integrityStatus: IntegrityStatus;
  createdAt: string;
}

export interface LiveProctorResponse {
  candidates: LiveProctorCandidate[];
  alerts: LiveProctorAlert[];
  summary: {
    totalActive: number;
    lockedCount: number;
    awayCount: number;
    warningCount: number;
    cleanCount: number;
    criticalAlertsCount: number;
  };
  serverTime: string;
}

/** Play a brief gentle two-tone chime via Web Audio API without requiring external audio files. */
export function playProctorChime(): void {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.setValueAtTime(880, now + 0.12);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.36);
    window.setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 500);
  } catch {
    // Ignore autoplay / AudioContext errors
  }
}

const LIVE_PILL_META: Record<
  LiveCandidateStatus,
  { key: string; className: string }
> = {
  ONLINE_CLEAN: {
    key: "statusOnlineClean",
    className: "border-success-border bg-success-bg text-success",
  },
  AWAY_NOW: {
    key: "statusAwayNow",
    className: "border-warning-border bg-warning-bg text-warning animate-pulse",
  },
  WARNING: {
    key: "statusWarning",
    className: "border-warning-border bg-warning-bg text-warning",
  },
  LOCKED: {
    key: "statusLocked",
    className: "border-danger-border bg-danger text-white",
  },
  SUBMITTED: {
    key: "statusSubmitted",
    className: "border-border bg-bg-subtle text-fg-muted",
  },
  INVALIDATED: {
    key: "statusInvalidated",
    className: "border-danger-border bg-danger-bg text-danger line-through",
  },
};

const WARNING_PRESET_KEYS = [
  "presetReturnFullscreen",
  "presetEyesOnScreen",
  "presetNoExternalHelp",
] as const;

export interface LiveProctorDashboardProps {
  initialGroupId?: string;
  initialAttemptId?: string | null;
}

export function LiveProctorDashboard({
  initialGroupId = "",
  initialAttemptId = null,
}: LiveProctorDashboardProps) {
  const t = useTranslations("proctor");
  const qc = useQueryClient();

  const [paused, setPaused] = React.useState(false);
  const [pageVisible, setPageVisible] = React.useState(true);
  const [soundEnabled, setSoundEnabled] = React.useState(true);
  const [browserNotifEnabled, setBrowserNotifEnabled] = React.useState(false);
  const [timelineAttemptId, setTimelineAttemptId] = React.useState<string | null>(initialAttemptId);
  const [warnTarget, setWarnTarget] = React.useState<{ attemptId: string; studentName: string } | null>(null);
  const [customWarnText, setCustomWarnText] = React.useState("");
  const [busyKey, setBusyKey] = React.useState<string | null>(null);

  const seenAlertIdsRef = React.useRef<Set<string>>(new Set());
  const initializedAlertsRef = React.useRef(false);

  React.useEffect(() => {
    if (typeof document === "undefined") return;
    const onVis = () => setPageVisible(document.visibilityState !== "hidden");
    onVis();
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  const queryPath = initialGroupId
    ? `/teacher/proctor/live?groupId=${encodeURIComponent(initialGroupId)}`
    : "/teacher/proctor/live";

  const q = useQuery({
    queryKey: ["proctor", "live", initialGroupId],
    queryFn: () => api.get<LiveProctorResponse>(queryPath),
    refetchInterval: paused || !pageVisible ? false : 2000,
    staleTime: 1000,
  });

  // Trigger audio chime + toast + Browser Notification when NEW HIGH/CRITICAL alerts arrive
  React.useEffect(() => {
    const alerts = q.data?.alerts ?? [];
    if (!initializedAlertsRef.current) {
      if (q.data) {
        for (const a of alerts) seenAlertIdsRef.current.add(a.id);
        initializedAlertsRef.current = true;
      }
      return;
    }

    const freshHigh = alerts.filter(
      (a) => !seenAlertIdsRef.current.has(a.id) && (a.severity === "HIGH" || a.severity === "CRITICAL"),
    );
    for (const a of alerts) seenAlertIdsRef.current.add(a.id);

    if (freshHigh.length > 0) {
      const latest = freshHigh[0];
      if (typeof toast.warning === "function") {
        toast.warning(`${latest.studentName} · ${latest.eventType}`, {
          description: `${latest.strikeCount}/${latest.maxStrikes} — ${latest.questionRef || latest.skill || latest.examTitle}`,
        });
      }
      if (soundEnabled) {
        playProctorChime();
      }
      if (
        browserNotifEnabled &&
        typeof window !== "undefined" &&
        "Notification" in window &&
        Notification.permission === "granted"
      ) {
        try {
          new Notification(`Proctor Alert: ${latest.studentName}`, {
            body: `${latest.eventType} (${latest.strikeCount}/${latest.maxStrikes}) — ${latest.questionRef || latest.skill || latest.examTitle}`,
          });
        } catch {
          // ignore notification error
        }
      }
    }
  }, [q.data, soundEnabled, browserNotifEnabled]);

  async function toggleBrowserNotifications() {
    if (browserNotifEnabled) {
      setBrowserNotifEnabled(false);
      return;
    }
    if (typeof window === "undefined" || !("Notification" in window)) {
      toast.error(t("browserNotifUnsupported"));
      return;
    }
    if (Notification.permission === "granted") {
      setBrowserNotifEnabled(true);
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm === "granted") {
      setBrowserNotifEnabled(true);
      toast.success(t("browserNotifEnabled"));
    } else {
      toast.error(t("browserNotifDenied"));
    }
  }

  async function runAction(
    attemptId: string,
    kind: "unlock" | "warn" | "force-submit" | "invalidate",
    body: Record<string, unknown>,
    successMsg: string,
  ) {
    const key = `${attemptId}:${kind}`;
    setBusyKey(key);
    try {
      await api.post(`/mock/attempts/${encodeURIComponent(attemptId)}/proctor/${kind}`, body);
      toast.success(successMsg);
      setWarnTarget(null);
      setCustomWarnText("");
      await q.refetch();
      void qc.invalidateQueries({ queryKey: ["teacher", "exam-gradebook"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("actionFailed"));
    } finally {
      setBusyKey(null);
    }
  }

  const data = q.data;
  const candidates = data?.candidates ?? [];
  const alerts = data?.alerts ?? [];
  const summary = data?.summary;

  return (
    <div className="space-y-4" data-testid="live-proctor-dashboard">
      {/* Top Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-border bg-surface p-3.5">
        <div className="flex items-center gap-2.5">
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold",
              paused ? "bg-bg-subtle text-fg-muted" : "bg-success-bg text-success",
            )}
          >
            <Radio className={cn("size-3.5", !paused && "animate-pulse")} />
            {paused ? t("pollingPaused") : t("pollingLive")}
          </span>
          <span className="text-xs text-fg-muted">{t("pollIntervalHint")}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setPaused((p) => !p)}
            data-testid="proctor-pause-toggle"
          >
            {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
            {paused ? t("resumePolling") : t("pausePolling")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={soundEnabled ? "outline" : "ghost"}
            onClick={() => setSoundEnabled((s) => !s)}
            data-testid="proctor-sound-toggle"
            aria-pressed={soundEnabled}
          >
            {soundEnabled ? <Volume2 className="size-3.5 text-brand" /> : <VolumeX className="size-3.5" />}
            {t("soundAlert")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={browserNotifEnabled ? "outline" : "ghost"}
            onClick={() => void toggleBrowserNotifications()}
            data-testid="proctor-notif-toggle"
            aria-pressed={browserNotifEnabled}
          >
            {browserNotifEnabled ? <Bell className="size-3.5 text-brand" /> : <BellOff className="size-3.5" />}
            {t("desktopNotifications")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => q.refetch()}
            aria-label={t("refresh")}
          >
            <RefreshCw className={cn("size-4", q.isFetching && "animate-spin")} />
          </Button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Card className="p-3">
          <p className="text-xs text-fg-muted">{t("kpiActive")}</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-fg" data-testid="proctor-kpi-active">
            {summary?.totalActive ?? "—"}
          </p>
        </Card>
        <Card className="p-3">
          <p className="text-xs text-fg-muted">{t("kpiLocked")}</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-danger" data-testid="proctor-kpi-locked">
            {summary?.lockedCount ?? "—"}
          </p>
        </Card>
        <Card className="p-3">
          <p className="text-xs text-fg-muted">{t("kpiAway")}</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-warning">{summary?.awayCount ?? "—"}</p>
        </Card>
        <Card className="p-3">
          <p className="text-xs text-fg-muted">{t("kpiWarning")}</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-warning">{summary?.warningCount ?? "—"}</p>
        </Card>
        <Card className="p-3">
          <p className="text-xs text-fg-muted">{t("kpiClean")}</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-success">{summary?.cleanCount ?? "—"}</p>
        </Card>
      </div>

      {q.isError ? (
        <ErrorState
          title={t("liveLoadError")}
          action={
            <Button size="sm" variant="outline" onClick={() => q.refetch()}>
              {t("retry")}
            </Button>
          }
        />
      ) : q.isLoading ? (
        <Skeleton className="h-72" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          {/* Active Candidates (2/3 width) */}
          <div className="space-y-3 lg:col-span-2">
            <h3 className="text-sm font-semibold text-fg">{t("candidatesHeading")}</h3>
            {candidates.length === 0 ? (
              <EmptyState icon={CheckCircle2} title={t("noActiveCandidates")} description={t("noActiveCandidatesHint")} />
            ) : (
              <div className="overflow-x-auto rounded-card border border-border bg-surface">
                <table className="w-full min-w-[740px] text-sm" data-testid="proctor-candidates-table">
                  <thead className="bg-bg-subtle text-left text-xs font-semibold uppercase tracking-wide text-fg-muted">
                    <tr>
                      <th className="px-3 py-2.5">{t("colCandidate")}</th>
                      <th className="px-3 py-2.5">{t("colStatus")}</th>
                      <th className="px-3 py-2.5">{t("colLocation")}</th>
                      <th className="px-3 py-2.5 text-center">{t("colStrikes")}</th>
                      <th className="px-3 py-2.5 text-center">{t("colRisk")}</th>
                      <th className="px-3 py-2.5 text-right">{t("colActions")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {candidates.map((c) => {
                      const pill = LIVE_PILL_META[c.liveStatus] ?? LIVE_PILL_META.ONLINE_CLEAN;
                      return (
                        <tr key={c.attemptId} data-testid="proctor-candidate-row" className="hover:bg-surface-hover/50">
                          <td className="px-3 py-2.5">
                            <div className="font-semibold text-fg">{c.studentName}</div>
                            <div className="text-xs text-fg-muted">
                              {c.groupName} · {c.examTitle}
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex flex-col items-start gap-1">
                              <span
                                className={cn(
                                  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap",
                                  pill.className,
                                )}
                              >
                                {c.liveStatus === "LOCKED" && <Lock className="size-3" />}
                                {t(pill.key)}
                              </span>
                              <IntegrityBadge
                                status={c.integrityStatus}
                                strikeCount={c.strikeCount}
                                riskScore={c.riskScore}
                                onClick={() => setTimelineAttemptId(c.attemptId)}
                              />
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-xs">
                            <div className="font-medium text-fg">
                              {c.currentQuestionRef || (c.currentSkill ? c.currentSkill.toUpperCase() : "—")}
                            </div>
                            <div className="text-fg-muted tabular-nums">
                              {c.answeredCount}/{c.totalQuestions} · {t("awayShort")}: {formatMsShort(c.awayTotalMs)}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-center font-bold tabular-nums">
                            <span className={cn(c.strikeCount >= 2 ? "text-danger" : c.strikeCount === 1 ? "text-warning" : "text-fg")}>
                              {c.strikeCount}/{c.maxStrikes}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-center tabular-nums">
                            <span
                              className={cn(
                                "inline-block rounded-md px-2 py-0.5 text-xs font-bold",
                                c.riskScore >= 60
                                  ? "bg-danger-bg text-danger"
                                  : c.riskScore >= 20
                                    ? "bg-warning-bg text-warning"
                                    : "bg-success-bg text-success",
                              )}
                            >
                              {c.riskScore}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <div className="flex flex-wrap justify-end gap-1">
                              {c.isLocked && c.integrityStatus !== "INVALIDATED" && (
                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={busyKey !== null}
                                  data-testid={`proctor-unlock-${c.attemptId}`}
                                  onClick={() =>
                                    void runAction(
                                      c.attemptId,
                                      "unlock",
                                      { reason: "Unlocked from Live Proctor Dashboard" },
                                      t("unlockedToast"),
                                    )
                                  }
                                >
                                  <LockOpen className="size-3.5" />
                                  {t("actionUnlock")}
                                </Button>
                              )}
                              {c.attemptStatus === "in_progress" && c.integrityStatus !== "INVALIDATED" && (
                                <>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={busyKey !== null}
                                    data-testid={`proctor-warn-${c.attemptId}`}
                                    onClick={() => setWarnTarget({ attemptId: c.attemptId, studentName: c.studentName })}
                                  >
                                    <MessageSquareWarning className="size-3.5" />
                                    {t("actionWarn")}
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={busyKey !== null}
                                    data-testid={`proctor-force-submit-${c.attemptId}`}
                                    onClick={() =>
                                      void runAction(
                                        c.attemptId,
                                        "force-submit",
                                        { reason: "Force submitted from Live Proctor Dashboard" },
                                        t("forceSubmittedToast"),
                                      )
                                    }
                                  >
                                    <Send className="size-3.5" />
                                    {t("actionForceSubmit")}
                                  </Button>
                                </>
                              )}
                              {c.integrityStatus !== "INVALIDATED" && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="danger"
                                  disabled={busyKey !== null}
                                  data-testid={`proctor-invalidate-${c.attemptId}`}
                                  onClick={() =>
                                    void runAction(
                                      c.attemptId,
                                      "invalidate",
                                      { reason: "Invalidated from Live Proctor Dashboard" },
                                      t("invalidatedToast"),
                                    )
                                  }
                                >
                                  <XCircle className="size-3.5" />
                                  {t("actionInvalidate")}
                                </Button>
                              )}
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => setTimelineAttemptId(c.attemptId)}
                                aria-label={t("openTimeline")}
                              >
                                <Eye className="size-3.5" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Live Alerts Feed (1/3 width) */}
          <div className="space-y-3">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-fg">
              <ShieldAlert className="size-4 text-danger" />
              {t("alertsFeedHeading")}
              {alerts.length > 0 && <Badge variant="danger" size="sm">{alerts.length}</Badge>}
            </h3>
            <Card className="max-h-[540px] divide-y divide-border overflow-y-auto p-0" data-testid="proctor-alerts-feed">
              {alerts.length === 0 ? (
                <p className="p-6 text-center text-xs text-fg-muted">{t("noAlertsYet")}</p>
              ) : (
                alerts.map((al) => (
                  <div key={al.id} data-testid="proctor-alert-item" className="space-y-2 p-3 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-semibold text-fg">{al.studentName}</p>
                        <p className="text-[11px] text-fg-muted">
                          {al.groupName} · {al.questionRef || al.skill || al.examTitle}
                        </p>
                      </div>
                      <Badge variant={al.severity === "CRITICAL" || al.severity === "HIGH" ? "danger" : "warning"} size="sm">
                        {al.eventType}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-fg-muted">
                      <span className="inline-flex items-center gap-1">
                        <AlertTriangle className="size-3 text-warning" />
                        Strike {al.strikeCount}/{al.maxStrikes}
                        {al.awayDurationMs > 0 && ` · ${formatMsShort(al.awayDurationMs)}`}
                      </span>
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Clock className="size-3" />
                        {new Date(al.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {al.isLocked && al.integrityStatus !== "INVALIDATED" && (
                        <Button
                          type="button"
                          size="sm"
                          className="h-7 px-2 text-[11px]"
                          disabled={busyKey !== null}
                          onClick={() =>
                            void runAction(
                              al.attemptId,
                              "unlock",
                              { reason: "Unlocked from alert feed" },
                              t("unlockedToast"),
                            )
                          }
                        >
                          <LockOpen className="size-3" />
                          {t("actionUnlock")}
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-[11px]"
                        onClick={() => setWarnTarget({ attemptId: al.attemptId, studentName: al.studentName })}
                      >
                        {t("actionWarn")}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-[11px]"
                        onClick={() => setTimelineAttemptId(al.attemptId)}
                      >
                        {t("openTimeline")}
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </Card>
          </div>
        </div>
      )}

      {/* Send Warning Modal (presets + custom message) */}
      {warnTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          data-testid="proctor-warn-modal"
        >
          <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-5 shadow-2xl space-y-4">
            <h3 className="text-base font-bold text-fg">
              {t("warnModalTitle", { name: warnTarget.studentName })}
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {WARNING_PRESET_KEYS.map((key) => {
                const presetText = t(key);
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setCustomWarnText(presetText)}
                    className="rounded-full border border-border bg-bg-subtle px-2.5 py-1 text-xs text-fg hover:bg-surface-hover"
                  >
                    {presetText}
                  </button>
                );
              })}
            </div>
            <textarea
              value={customWarnText}
              onChange={(e) => setCustomWarnText(e.target.value)}
              rows={3}
              placeholder={t("customWarningPlaceholder")}
              data-testid="proctor-warn-input"
              className="w-full rounded-field border border-input-border bg-surface p-2.5 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-brand"
            />
            <div className="flex justify-end gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setWarnTarget(null)}>
                {t("cancel")}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!customWarnText.trim() || busyKey !== null}
                data-testid="proctor-warn-send-btn"
                onClick={() =>
                  void runAction(
                    warnTarget.attemptId,
                    "warn",
                    { message: customWarnText.trim() },
                    t("warningSentToast"),
                  )
                }
              >
                <MessageSquareWarning className="size-3.5" />
                {t("sendWarningBtn")}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Forensic Integrity Timeline Drawer */}
      <ForensicTimelineDrawer
        attemptId={timelineAttemptId}
        onClose={() => setTimelineAttemptId(null)}
        onActionCompleted={() => {
          void q.refetch();
        }}
      />
    </div>
  );
}
