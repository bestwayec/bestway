"use client";

import * as React from "react";
import { m, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";
import { MOTION_SPRING } from "./motion-tokens";

export interface SharedTabPillProps {
  /** Unique layoutId shared by tabs within the same segmented control or nav group. */
  layoutId: string;
  className?: string;
}

/**
 * Fluid layoutId sliding pill background for segmented controls, filter bars, and active nav items.
 * Place inside a `relative` active tab button; keep button label at `relative z-10`.
 */
export function SharedTabPill({ layoutId, className }: SharedTabPillProps) {
  const prefersReduced = useReducedMotion();

  if (prefersReduced) {
    return (
      <span
        aria-hidden
        className={cn("pointer-events-none absolute inset-0 rounded-control bg-brand", className)}
      />
    );
  }

  return (
    <m.span
      aria-hidden
      layoutId={layoutId}
      transition={MOTION_SPRING.tab}
      className={cn("pointer-events-none absolute inset-0 rounded-control bg-brand", className)}
    />
  );
}
