"use client";

import * as React from "react";
import { AlertTriangle, CheckCircle2, Lock, ShieldAlert, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import type { IntegrityStatus } from "@/lib/strict-proctoring";

export interface IntegrityBadgeProps {
  status?: IntegrityStatus | string | null;
  strikeCount?: number;
  riskScore?: number;
  onClick?: () => void;
  className?: string;
}

const STYLE_MAP: Record<
  string,
  { label: string; badgeClass: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  CLEAN: {
    label: "Clean",
    badgeClass: "border-success-border bg-success-bg text-success",
    Icon: CheckCircle2,
  },
  REVIEW: {
    label: "Review",
    badgeClass: "border-warning-border bg-warning-bg text-warning",
    Icon: AlertTriangle,
  },
  FLAGGED: {
    label: "Flagged",
    badgeClass: "border-danger-border bg-danger-bg text-danger",
    Icon: ShieldAlert,
  },
  LOCKED: {
    label: "Locked",
    badgeClass: "border-danger-border bg-danger text-white",
    Icon: Lock,
  },
  INVALIDATED: {
    label: "Invalidated",
    badgeClass: "border-danger-border bg-danger-bg text-danger line-through",
    Icon: XCircle,
  },
};

export function IntegrityBadge({
  status = "CLEAN",
  strikeCount,
  riskScore,
  onClick,
  className,
}: IntegrityBadgeProps) {
  const key = (status || "CLEAN").toUpperCase();
  const cfg = STYLE_MAP[key] ?? STYLE_MAP.CLEAN;
  const Icon = cfg.Icon;

  const content = (
    <>
      <Icon className="size-3.5 shrink-0" />
      <span>{cfg.label}</span>
      {typeof strikeCount === "number" && strikeCount > 0 && (
        <span className="opacity-85 tabular-nums">· {strikeCount}</span>
      )}
      {typeof riskScore === "number" && riskScore > 0 && (
        <span className="hidden opacity-75 tabular-nums sm:inline">({riskScore})</span>
      )}
    </>
  );

  const shared = cn(
    "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap transition-opacity",
    cfg.badgeClass,
    onClick && "cursor-pointer hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
    className,
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        data-testid={`integrity-badge-${key.toLowerCase()}`}
        className={shared}
        title="Open Forensic Integrity Timeline"
      >
        {content}
      </button>
    );
  }

  return (
    <span data-testid={`integrity-badge-${key.toLowerCase()}`} className={shared}>
      {content}
    </span>
  );
}
