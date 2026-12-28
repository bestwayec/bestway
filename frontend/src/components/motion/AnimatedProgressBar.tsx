"use client";

import * as React from "react";
import { m, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";
import { MOTION_EASE } from "./motion-tokens";
import type { ProgressTone } from "./CircularProgressRing";

export interface AnimatedProgressBarProps {
  /** Percentage between 0 and 100. */
  value: number;
  tone?: ProgressTone;
  ariaLabel?: string;
  className?: string;
  barClassName?: string;
  /** Use fast micro-transition during live exam progression. */
  instant?: boolean;
}

function resolveFillClass(value: number, tone: ProgressTone) {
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
      return "bg-brand";
    case "success":
      return "bg-success";
    case "warning":
      return "bg-warning";
    case "danger":
      return "bg-danger";
  }
}

/**
 * Pure GPU scaleX progress bar (transform-origin: left) with semantic tones.
 */
export function AnimatedProgressBar({
  value,
  tone = "brand",
  ariaLabel,
  className,
  barClassName,
  instant = false,
}: AnimatedProgressBarProps) {
  const prefersReduced = useReducedMotion();
  const clamped = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
  const scaleX = clamped / 100;

  return (
    <div
      role="progressbar"
      aria-valuenow={Math.round(clamped)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={ariaLabel}
      className={cn("h-2 w-full overflow-hidden rounded-full bg-bg-subtle", className)}
    >
      <m.div
        initial={prefersReduced || instant ? { scaleX } : { scaleX: 0 }}
        animate={{ scaleX }}
        transition={
          prefersReduced
            ? { duration: 0 }
            : instant
              ? { duration: 0.16, ease: MOTION_EASE.out }
              : { duration: 0.5, ease: MOTION_EASE.out }
        }
        style={{ transformOrigin: "left center" }}
        className={cn("h-full w-full rounded-full", resolveFillClass(clamped, tone), barClassName)}
      />
    </div>
  );
}
