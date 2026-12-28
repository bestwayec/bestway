import * as React from "react";
import { cn } from "@/lib/utils";

export interface RadarPulseDotProps {
  tone?: "brand" | "success" | "warning" | "danger";
  size?: "sm" | "md";
  active?: boolean;
  className?: string;
  ariaLabel?: string;
}

const TONE = {
  brand: "bg-brand",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
} as const;

const SIZE = {
  sm: "size-2",
  md: "size-2.5",
} as const;

/**
 * Minimal animated live-status green pulse dot for Live Exam Room PIN monitoring.
 * Pure CSS GPU transform/opacity animation; stays calm when reduced motion is enabled.
 */
export function RadarPulseDot({
  tone = "brand",
  size = "sm",
  active = true,
  className,
  ariaLabel,
}: RadarPulseDotProps) {
  return (
    <span
      role={ariaLabel ? "status" : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      className={cn("relative inline-flex shrink-0 items-center justify-center", SIZE[size], className)}
    >
      {active ? (
        <span
          aria-hidden
          className={cn("bw-radar-ring absolute inset-0 rounded-full", TONE[tone])}
        />
      ) : null}
      <span className={cn("relative inline-flex rounded-full", SIZE[size], TONE[tone])} />
    </span>
  );
}
