"use client";

import * as React from "react";
import { useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";

export interface AnimatedNumberProps {
  value: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  /** Duration in milliseconds (default 520ms). */
  duration?: number;
  format?: (value: number) => string;
  className?: string;
}

/**
 * Smooth tabular numeric count-up for scores, bands, percentages, and KPIs.
 * SSR-safe (initial markup renders the final formatted value) and instant under reduced motion.
 */
export function AnimatedNumber({
  value,
  decimals = 0,
  prefix = "",
  suffix = "",
  duration = 520,
  format,
  className,
}: AnimatedNumberProps) {
  const prefersReduced = useReducedMotion();
  const safeTarget = Number.isFinite(value) ? value : 0;
  const [display, setDisplay] = React.useState<number>(safeTarget);
  const previousRef = React.useRef<number>(0);

  React.useEffect(() => {
    if (prefersReduced || duration <= 0 || typeof window === "undefined") {
      setDisplay(safeTarget);
      previousRef.current = safeTarget;
      return;
    }

    const from = previousRef.current;
    const delta = safeTarget - from;
    if (Math.abs(delta) < 1e-6) {
      setDisplay(safeTarget);
      return;
    }

    let rafId = 0;
    const start = performance.now();

    const step = (now: number) => {
      const elapsed = now - start;
      const t = Math.min(1, elapsed / duration);
      // Cubic ease-out for calm editorial landing
      const eased = 1 - Math.pow(1 - t, 3);
      const next = from + delta * eased;
      setDisplay(next);
      if (t < 1) {
        rafId = requestAnimationFrame(step);
      } else {
        setDisplay(safeTarget);
        previousRef.current = safeTarget;
      }
    };

    rafId = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(rafId);
      previousRef.current = safeTarget;
    };
  }, [safeTarget, duration, prefersReduced]);

  const formatted = format ? format(display) : display.toFixed(decimals);

  return (
    <span className={cn("tabular-nums", className)}>
      {prefix}
      {formatted}
      {suffix}
    </span>
  );
}
