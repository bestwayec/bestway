"use client";

import * as React from "react";
import { AlertTriangle, CheckCircle2, Loader2, WifiOff } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ExamSyncStatus } from "@/lib/exam-draft-sync";
import { cn } from "@/lib/utils";

export interface ExamSyncPillProps {
  status: ExamSyncStatus;
  onRetry?: () => void;
  className?: string;
}

/**
 * Crisp non-blocking connectivity & autosave indicator for all exam runners.
 * Renders semantic Light/Dark tokens with live status updates.
 */
export const ExamSyncPill = React.memo(function ExamSyncPill({
  status,
  onRetry,
  className,
}: ExamSyncPillProps) {
  const t = useTranslations("examSync");

  if (status === "idle") return null;

  const toneClass =
    status === "offline"
      ? "border-warning-border bg-warning-bg text-warning"
      : status === "error"
        ? "border-danger-border bg-danger-bg text-danger"
        : status === "synced"
          ? "border-success-border bg-success-bg text-success"
          : "border-border bg-bg-subtle text-fg-muted";

  const label =
    status === "offline"
      ? t("offlineSavedLocally")
      : status === "synced"
        ? t("synced")
        : status === "retrying"
          ? t("retrying")
          : status === "error"
            ? t("syncError")
            : t("saving");

  return (
    <span
      role="status"
      aria-live="polite"
      data-testid="exam-sync-pill"
      data-sync-status={status}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-semibold transition-colors",
        toneClass,
        className,
      )}
    >
      {status === "offline" ? (
        <WifiOff className="size-3.5 shrink-0" aria-hidden />
      ) : status === "synced" ? (
        <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />
      ) : status === "error" ? (
        <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
      ) : (
        <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
      )}
      <span className="whitespace-nowrap">{label}</span>
      {status === "error" && onRetry && (
        <button
          type="button"
          onClick={onRetry}
          data-testid="exam-sync-retry-btn"
          className="ml-1 underline underline-offset-2 hover:opacity-80"
        >
          {t("retrySync")}
        </button>
      )}
    </span>
  );
});
