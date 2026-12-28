"use client";

import * as React from "react";
import { m, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";
import { MOTION_EASE } from "./motion-tokens";

export type ProgressTone = "auto" | "brand" | "success" | "warning" | "danger";

export interface CircularProgressRingProps {
  /** Percentage between 0 and 100. */
  value: number;
  /** SVG diameter in pixels (default 72). */
  size?: number;
  /** Ring stroke thickness in pixels (default 6). */
  strokeWidth?: number;
  tone?: ProgressTone;
  /** Primary center label (defaults to `${Math.round(clamped)}%`). */
  label?: React.ReactNode;
  /** Optional smaller secondary caption inside the ring. */
  sublabel?: React.ReactNode;
  ariaLabel?: string;
  /** When true, marks the ring aria-hidden so adjacent text serves as the accessible value. */
  decorative?: boolean;
  className?: string;
}

function resolveToneClasses(value: number, tone: ProgressTone) {
  const effective =
    tone !== "auto"
      ? tone
      : value >= 75
        ? "success"
        : value >= 50
          ? "warning"
          : "danger";

  switch (effective) {
    case "brand":
      return { stroke: "stroke-brand", text: "text-brand" };
    case "success":
      return { stroke: "stroke-success", text: "text-success" };
    case "warning":
      return { stroke: "stroke-warning", text: "text-warning" };
    case "danger":
      return { stroke: "stroke-danger", text: "text-danger" };
  }
}

/**
 * Pure SVG circular progress gauge with smooth stroke-dashoffset animation and semantic thresholds.
 */
export function CircularProgressRing({
  value,
  size = 72,
  strokeWidth = 6,
  tone = "auto",
  label,
  sublabel,
  ariaLabel,
  decorative = false,
  className,
}: CircularProgressRingProps) {
  const prefersReduced = useReducedMotion();
  const clamped = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - clamped / 100);
  const colors = resolveToneClasses(clamped, tone);

  return (
    <div
      role={decorative ? undefined : "progressbar"}
      aria-hidden={decorative ? true : undefined}
      aria-valuenow={decorative ? undefined : Math.round(clamped)}
      aria-valuemin={decorative ? undefined : 0}
      aria-valuemax={decorative ? undefined : 100}
      aria-label={decorative ? undefined : ariaLabel}
      style={{ width: size, height: size }}
      className={cn("relative inline-flex shrink-0 items-center justify-center", className)}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="-rotate-90"
        aria-hidden
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          className="stroke-border"
        />
        <m.circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          initial={prefersReduced ? { strokeDashoffset: offset } : { strokeDashoffset: circumference }}
          animate={{ strokeDashoffset: offset }}
          transition={
            prefersReduced
              ? { duration: 0 }
              : { duration: 0.65, ease: MOTION_EASE.out }
          }
          className={colors.stroke}
        />
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center leading-none">
        <span className={cn("font-mono text-sm font-bold tabular-nums", colors.text)}>
          {label ?? `${Math.round(clamped)}%`}
        </span>
        {sublabel ? (
          <span className="mt-0.5 text-[10px] font-medium text-fg-subtle">{sublabel}</span>
        ) : null}
      </div>
    </div>
  );
}
