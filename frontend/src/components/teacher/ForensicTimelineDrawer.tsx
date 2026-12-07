"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Clock,
  Flag,
  LockOpen,
  MessageSquareWarning,
  RefreshCw,
  Send,
  ShieldAlert,
  X,
  XCircle,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton, ErrorState } from "@/components/ui/feedback";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import type { IntegrityStatus, ProctorSeverity } from "@/lib/strict-proctoring";
import { IntegrityBadge } from "./IntegrityBadge";

export interface ProctorTimelineEvent {
  id: string;
  attemptId: string;
  eventType: string;
  severity: ProctorSeverity;
  skill: string;
  questionRef: string;
  awayDurationMs: number;
  strikeDelta: number;
  riskDelta: number;
  coalescedIntoId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ProctorTimelineResponse {
  attemptId: string;
  studentId: string;
  studentName: string;
  examId: string;
  examTitle: string;
  groupId: string | null;
  groupName: string | null;
  attemptStatus: string;
  mode: string;
  startedAt: string | null;
  submittedAt: string | null;
  state: {
    isStrict: boolean;
    isLocked: boolean;
    lockReason: string;
    strikeCount: number;
    maxStrikes: number;
    awayTotalMs: number;
    riskScore: number;
    integrityStatus: IntegrityStatus;
    pendingWarning: string;
    forceSubmit: boolean;
    invalidated: boolean;
  };
  events: ProctorTimelineEvent[];
}

export function formatMsShort(ms: number): string {
  if (!ms || ms <= 0) return "0s";
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem ? `${min}m ${rem}s` : `${min}m`;
}

function formatClockTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

const SEVERITY_STYLE: Record<ProctorSeverity, "neutral" | "warning" | "danger" | "info"> = {
  LOW: "neutral",
  MEDIUM: "warning",
  HIGH: "danger",
  CRITICAL: "danger",
};

export interface ForensicTimelineDrawerProps {
  attemptId: string | null;
  onClose: () => void;
  onActionCompleted?: () => void;
}

export function ForensicTimelineDrawer({
  attemptId,
  onClose,
  onActionCompleted,
}: ForensicTimelineDrawerProps) {
  const t = useTranslations("proctor");
  const qc = useQueryClient();
  const [warnInput, setWarnInput] = React.useState("");
  const [busyAction, setBusyAction] = React.useState<string | null>(null);

  const q = useQuery({
    queryKey: ["proctor", "timeline", attemptId],
    queryFn: () =>
      api.get<ProctorTimelineResponse>(`/mock/attempts/${encodeURIComponent(attemptId!)}/proctor/timeline`),
    enabled: Boolean(attemptId),
  });

  React.useEffect(() => {
    if (!attemptId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [attemptId, onClose]);

  if (!attemptId) return null;

  async function runTeacherAction(
    kind: "unlock" | "warn" | "force-submit" | "invalidate",
    body: Record<string, unknown>,
    successMsg: string,
  ) {
    if (!attemptId) return;
    setBusyAction(kind);
    try {
      await api.post(`/mock/attempts/${encodeURIComponent(attemptId)}/proctor/${kind}`, body);
      toast.success(successMsg);
      setWarnInput("");
      await q.refetch();
      void qc.invalidateQueries({ queryKey: ["proctor", "live"] });
      void qc.invalidateQueries({ queryKey: ["teacher", "exam-gradebook"] });
      onActionCompleted?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("actionFailed"));
    } finally {
      setBusyAction(null);
    }
  }

  const data = q.data;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={t("timelineTitle")}
      data-testid="forensic-timeline-drawer"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-xl flex-col border-l border-border bg-surface shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-bold text-fg">
              <ShieldAlert className="size-4 text-brand" />
              {t("timelineTitle")}
            </h2>
            {data && (
              <p className="mt-0.5 truncate text-xs text-fg-muted">
                {data.studentName} · {data.groupName || "—"} · {data.examTitle}
              </p>
            )}
          </div>
          <div className="flex items-center gap-1">
            <Button type="button" size="sm" variant="ghost" onClick={() => q.refetch()} aria-label={t("refresh")}>
              <RefreshCw className={cn("size-4", q.isFetching && "animate-spin")} />
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={onClose} aria-label={t("close")}>
              <X className="size-4" />
            </Button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {q.isLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-24" />
              <Skeleton className="h-48" />
            </div>
          ) : q.isError || !data ? (
            <ErrorState
              title={t("timelineLoadError")}
              action={
                <Button size="sm" variant="outline" onClick={() => q.refetch()}>
                  {t("retry")}
                </Button>
              }
            />
          ) : (
            <>
              {/* Summary Metrics */}
              <div className="rounded-xl border border-border bg-bg-subtle p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <IntegrityBadge
                    status={data.state.integrityStatus}
                    strikeCount={data.state.strikeCount}
                    riskScore={data.state.riskScore}
                  />
                  <span className="text-xs text-fg-muted">
                    {t("riskScoreLabel")}:{" "}
                    <strong className="text-fg tabular-nums">{data.state.riskScore}/100</strong>
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 text-center text-xs">
                  <div className="rounded-lg border border-border bg-surface p-2">
                    <div className="text-fg-muted">{t("strikesLabel")}</div>
                    <div className="mt-0.5 text-sm font-bold text-fg tabular-nums">
                      {data.state.strikeCount} / {data.state.maxStrikes}
                    </div>
                  </div>
                  <div className="rounded-lg border border-border bg-surface p-2">
                    <div className="text-fg-muted">{t("awayTotalLabel")}</div>
                    <div className="mt-0.5 text-sm font-bold text-fg tabular-nums">
                      {formatMsShort(data.state.awayTotalMs)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-border bg-surface p-2">
                    <div className="text-fg-muted">{t("eventsCountLabel")}</div>
                    <div className="mt-0.5 text-sm font-bold text-fg tabular-nums">{data.events.length}</div>
                  </div>
                </div>
                {data.state.lockReason && (
                  <p className="rounded-lg border border-danger-border/60 bg-danger-bg px-2.5 py-1.5 text-xs font-medium text-danger">
                    {data.state.lockReason}
                  </p>
                )}
              </div>

              {/* Teacher Action Bar */}
              <div className="rounded-xl border border-border bg-surface p-3.5 space-y-2.5">
                <div className="flex flex-wrap gap-2">
                  {data.state.isLocked && !data.state.invalidated && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busyAction !== null}
                      onClick={() => runTeacherAction("unlock", { reason: "Teacher unlocked via timeline" }, t("unlockedToast"))}
                      data-testid="drawer-unlock-btn"
                    >
                      <LockOpen className="size-3.5" />
                      {t("actionUnlock")}
                    </Button>
                  )}
                  {data.attemptStatus === "in_progress" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busyAction !== null}
                      onClick={() => runTeacherAction("force-submit", { reason: "Force submitted by teacher" }, t("forceSubmittedToast"))}
                      data-testid="drawer-force-submit-btn"
                    >
                      <Send className="size-3.5" />
                      {t("actionForceSubmit")}
                    </Button>
                  )}
                  {!data.state.invalidated && (
                    <Button
                      type="button"
                      size="sm"
                      variant="danger"
                      disabled={busyAction !== null}
                      onClick={() => runTeacherAction("invalidate", { reason: "Invalidated after forensic review" }, t("invalidatedToast"))}
                      data-testid="drawer-invalidate-btn"
                    >
                      <XCircle className="size-3.5" />
                      {t("actionInvalidate")}
                    </Button>
                  )}
                </div>
                {data.attemptStatus === "in_progress" && !data.state.invalidated && (
                  <form
                    className="flex gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!warnInput.trim()) return;
                      void runTeacherAction("warn", { message: warnInput.trim() }, t("warningSentToast"));
                    }}
                  >
                    <input
                      type="text"
                      value={warnInput}
                      onChange={(e) => setWarnInput(e.target.value)}
                      placeholder={t("customWarningPlaceholder")}
                      className="h-8 flex-1 rounded-field border border-input-border bg-surface px-2.5 text-xs text-fg focus:outline-none focus:ring-2 focus:ring-brand"
                    />
                    <Button type="submit" size="sm" variant="outline" disabled={busyAction !== null || !warnInput.trim()}>
                      <MessageSquareWarning className="size-3.5" />
                      {t("actionWarn")}
                    </Button>
                  </form>
                )}
              </div>

              {/* Chronological Events List */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                  {t("chronologicalEvents")}
                </h3>
                {data.events.length === 0 ? (
                  <p className="rounded-xl border border-border bg-bg-subtle p-4 text-center text-xs text-fg-muted">
                    {t("noForensicEvents")}
                  </p>
                ) : (
                  <ol className="space-y-2" data-testid="forensic-events-list">
                    {data.events.map((ev) => {
                      const isTeacher = ev.eventType.startsWith("TEACHER_");
                      return (
                        <li
                          key={ev.id}
                          data-testid="forensic-event-item"
                          className={cn(
                            "rounded-xl border p-3 text-xs",
                            isTeacher
                              ? "border-brand/30 bg-brand-subtle/30"
                              : ev.severity === "CRITICAL"
                                ? "border-danger-border bg-danger-bg/40"
                                : "border-border bg-bg-subtle/60",
                          )}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <div className="flex items-center gap-1.5 font-semibold text-fg">
                              <Flag className="size-3.5 shrink-0 text-fg-muted" />
                              <span>{ev.eventType}</span>
                              <Badge variant={SEVERITY_STYLE[ev.severity]} size="sm">
                                {ev.severity}
                              </Badge>
                              {ev.coalescedIntoId && (
                                <Badge variant="neutral" size="sm">
                                  {t("coalescedBadge")}
                                </Badge>
                              )}
                            </div>
                            <span className="inline-flex items-center gap-1 text-[11px] text-fg-muted tabular-nums">
                              <Clock className="size-3" />
                              {formatClockTime(ev.createdAt)}
                            </span>
                          </div>

                          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-fg-muted">
                            {(ev.questionRef || ev.skill) && (
                              <span>
                                {t("locationLabel")}:{" "}
                                <strong className="text-fg">{ev.questionRef || ev.skill}</strong>
                              </span>
                            )}
                            {ev.awayDurationMs > 0 && (
                              <span>
                                {t("awayDurationLabel")}:{" "}
                                <strong className="text-fg tabular-nums">{formatMsShort(ev.awayDurationMs)}</strong>
                              </span>
                            )}
                            {ev.strikeDelta > 0 && (
                              <span className="font-semibold text-danger">+{ev.strikeDelta} strike</span>
                            )}
                            {ev.riskDelta > 0 && (
                              <span className="font-semibold text-warning">+{ev.riskDelta} risk</span>
                            )}
                          </div>

                          {typeof ev.metadata?.message === "string" && ev.metadata.message && (
                            <p className="mt-1.5 rounded bg-surface px-2 py-1 text-xs text-fg">
                              “{ev.metadata.message}”
                            </p>
                          )}
                          {typeof ev.metadata?.reason === "string" && ev.metadata.reason && (
                            <p className="mt-1 text-[11px] text-fg-muted">{ev.metadata.reason}</p>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
