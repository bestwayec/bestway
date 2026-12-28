"use client";

import * as React from "react";
import { Clock } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { timerAlert, timerTone } from "@/lib/exam-settings";
import { cn } from "@/lib/utils";

export function formatExamClockMs(ms: number): string {
  const total = Math.floor(Math.max(0, ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${h > 0 ? `${pad(h)}:` : ""}${pad(m)}:${pad(total % 60)}`;
}

export interface IsolatedCountdownTimerProps {
  /** Whether the countdown is actively ticking. */
  active: boolean;
  /** Starting seconds when mounted (or reset via React `key`). */
  initialSeconds: number;
  /** Accessible timer label. */
  label?: string;
  /** Optional testid for the timer badge. */
  testId?: string;
  /** Called once when countdown reaches 0 so the parent can flush drafts and auto-submit. */
  onExpire: () => void;
  /** Periodic snapshot (every 10s + on unmount) so draft storage tracks remaining time without re-rendering parent. */
  onSnapshot?: (secondsLeft: number) => void;
  className?: string;
}

/**
 * Self-contained countdown timer that isolates its 1-second state tick so ticking
 * NEVER re-renders the parent exam runner or question list.
 * Emits non-intrusive 5-minute and 1-minute warnings and safe one-shot `onExpire`.
 */
export const IsolatedCountdownTimer = React.memo(function IsolatedCountdownTimer({
  active,
  initialSeconds,
  label = "Time remaining",
  testId = "exam-countdown-timer",
  onExpire,
  onSnapshot,
  className,
}: IsolatedCountdownTimerProps) {
  const tSync = useTranslations("examSync");
  const [secondsLeft, setSecondsLeft] = React.useState(() => Math.max(0, Math.floor(initialSeconds)));

  const onExpireRef = React.useRef(onExpire);
  const onSnapshotRef = React.useRef(onSnapshot);
  const latestSecondsRef = React.useRef(secondsLeft);
  const expiredFiredRef = React.useRef(false);
  const fiveWarnedRef = React.useRef(initialSeconds <= 300 && initialSeconds > 0);
  const oneWarnedRef = React.useRef(initialSeconds <= 60 && initialSeconds > 0);

  React.useEffect(() => {
    onExpireRef.current = onExpire;
  }, [onExpire]);

  React.useEffect(() => {
    onSnapshotRef.current = onSnapshot;
  }, [onSnapshot]);

  React.useEffect(() => {
    latestSecondsRef.current = secondsLeft;
  }, [secondsLeft]);

  React.useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => {
      const prev = latestSecondsRef.current;
      const next = prev > 0 ? prev - 1 : 0;
      latestSecondsRef.current = next;
      setSecondsLeft(next);
      if (next > 0 && next % 10 === 0) {
        onSnapshotRef.current?.(next);
      }
      if (next === 300 && !fiveWarnedRef.current) {
        fiveWarnedRef.current = true;
        toast.warning(tSync("timeWarningFive"));
      }
      if (next === 60 && !oneWarnedRef.current) {
        oneWarnedRef.current = true;
        toast.warning(tSync("timeWarningOne"));
      }
      if (next === 0 && !expiredFiredRef.current) {
        expiredFiredRef.current = true;
        onSnapshotRef.current?.(0);
        toast.info(tSync("timeUpAutoSubmit"));
        onExpireRef.current();
      }
    }, 1000);
    return () => {
      window.clearInterval(id);
      onSnapshotRef.current?.(latestSecondsRef.current);
    };
  }, [active, tSync]);

  const ms = secondsLeft * 1000;
  const alert = active ? timerAlert(ms, true) : "none";
  const tone = active ? timerTone(ms) : "normal";
  const notice = alert === "five" ? tSync("timeWarningFive") : alert === "one" ? tSync("timeWarningOne") : "";

  return (
    <span className="relative inline-flex shrink-0">
      <span
        role="timer"
        aria-label={`${label}: ${formatExamClockMs(ms)}`}
        data-testid={testId}
        data-timer-alert={alert}
        data-timer-tone={tone}
        className={cn(
          "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-xs font-bold tabular-nums transition-colors",
          tone === "danger"
            ? "border-danger-border bg-danger-bg text-danger ring-1 ring-danger/35"
            : tone === "warning"
              ? "border-warning-border bg-warning-bg text-warning"
              : "border-border bg-bg-subtle text-fg",
          className,
        )}
      >
        <Clock
          className={cn(
            "size-3.5 shrink-0",
            tone === "danger" ? "text-danger" : tone === "warning" ? "text-warning" : "text-brand",
          )}
          aria-hidden
        />
        {formatExamClockMs(ms)}
      </span>
      <span
        aria-live="assertive"
        data-timer-notice
        className={cn(
          "pointer-events-none absolute right-0 top-full z-30 mt-2 whitespace-nowrap rounded-control border px-3 py-1.5 text-xs font-semibold shadow-e2",
          tone === "danger"
            ? "border-danger-border bg-surface text-danger"
            : "border-warning-border bg-surface text-warning",
          notice ? "anim-fade" : "sr-only",
        )}
      >
        {notice}
      </span>
    </span>
  );
});

export interface IsolatedDeadlineTimerProps {
  deadlineMs: number;
  serverOffsetMs: number;
  locked?: boolean;
  pausedRemainingMs?: number | null;
  label: string;
  hint?: string;
  warn?: boolean;
  timeUpLabel: string;
  onExpire: () => void;
  onTimeUpChange?: (timeUp: boolean) => void;
}

/**
 * Self-contained server-deadline timer for `MockRunner`.
 * Isolates the 1-second tick inside this component so `MockRunner` and its question
 * tree do NOT re-render every second while the clock counts down.
 */
export const IsolatedDeadlineTimer = React.memo(function IsolatedDeadlineTimer({
  deadlineMs,
  serverOffsetMs,
  locked = false,
  pausedRemainingMs = null,
  label,
  hint,
  warn = true,
  timeUpLabel,
  onExpire,
  onTimeUpChange,
}: IsolatedDeadlineTimerProps) {
  const t = useTranslations("mock.examTools");
  const [tickMs, setTickMs] = React.useState<number>(() => deadlineMs - Date.now() - serverOffsetMs);
  const onExpireRef = React.useRef(onExpire);
  const onTimeUpChangeRef = React.useRef(onTimeUpChange);
  const lastTimeUpRef = React.useRef(!locked && tickMs <= 0);
  const nextRetryRef = React.useRef(0);

  React.useEffect(() => {
    onExpireRef.current = onExpire;
  }, [onExpire]);

  React.useEffect(() => {
    onTimeUpChangeRef.current = onTimeUpChange;
  }, [onTimeUpChange]);

  React.useEffect(() => {
    if (locked) {
      if (lastTimeUpRef.current) {
        lastTimeUpRef.current = false;
        onTimeUpChangeRef.current?.(false);
      }
      return;
    }
    nextRetryRef.current = 0;
    const tick = () => {
      const remaining = deadlineMs - Date.now() - serverOffsetMs;
      setTickMs(remaining);
      const isUp = remaining <= 0;
      if (lastTimeUpRef.current !== isUp) {
        lastTimeUpRef.current = isUp;
        onTimeUpChangeRef.current?.(isUp);
      }
      if (isUp && Date.now() >= nextRetryRef.current) {
        nextRetryRef.current = Date.now() + 10_000;
        onExpireRef.current();
      }
    };
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [deadlineMs, locked, serverOffsetMs]);

  const ms = locked && pausedRemainingMs != null ? pausedRemainingMs : tickMs;

  const isTimeUp = !locked && ms <= 0;
  if (isTimeUp) {
    return (
      <span
        role="timer"
        aria-label={`${label}: 00:00`}
        data-timer-tone="danger"
        data-timer-alert="none"
        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-control border border-danger-border bg-danger-bg px-2.5 font-mono text-xs font-semibold text-danger"
      >
        <Clock className="size-3.5" aria-hidden />
        {timeUpLabel}
      </span>
    );
  }

  const alert = locked ? "none" : timerAlert(ms, warn);
  const tone = locked ? "normal" : timerTone(ms);
  const notice = alert === "five" ? t("timeWarning", { minutes: 5 }) : alert === "one" ? t("timeWarningOne") : "";

  return (
    <span className="relative inline-flex shrink-0">
      <span
        className={cn(
          "inline-flex h-9 items-center gap-1.5 rounded-control border px-2 font-mono text-sm font-semibold tabular-nums transition-colors duration-base sm:px-2.5 sm:text-base md:h-8",
          tone === "danger"
            ? "border-danger-border bg-danger-bg text-danger ring-1 ring-danger/35"
            : tone === "warning"
              ? "border-warning-border bg-warning-bg text-warning"
              : "border-border bg-surface text-fg",
        )}
        role="timer"
        aria-label={`${label}: ${formatExamClockMs(ms)}`}
        title={locked ? t("listeningTimerLocked") : hint}
        data-timer-alert={alert}
        data-timer-tone={tone}
        data-timer-locked={locked ? "true" : undefined}
      >
        <Clock className="size-3.5 sm:size-4" aria-hidden />
        {formatExamClockMs(ms)}
      </span>
      <span
        aria-live="assertive"
        data-timer-notice
        className={cn(
          "pointer-events-none absolute right-0 top-full z-30 mt-2 whitespace-nowrap rounded-control border px-3 py-1.5 text-sm font-medium shadow-e2",
          tone === "danger"
            ? "border-danger-border bg-surface text-danger"
            : "border-warning-border bg-surface text-warning",
          notice ? "anim-fade" : "sr-only",
        )}
      >
        {notice}
      </span>
    </span>
  );
});
