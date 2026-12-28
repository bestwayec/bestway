"use client";

import * as React from "react";
import { m, useReducedMotion } from "motion/react";
import { MOTION_DURATION, MOTION_EASE } from "./motion-tokens";

export interface PageTransitionProps {
  children: React.ReactNode;
  className?: string;
  transitionKey?: string;
}

/**
 * Lightweight route content entrance using opacity only so fixed modals/sheets are never trapped
 * inside a transform containing block and pointer events are never delayed.
 */
export function PageTransition({ children, className, transitionKey }: PageTransitionProps) {
  const prefersReduced = useReducedMotion();

  if (prefersReduced) {
    return <div className={className}>{children}</div>;
  }

  return (
    <m.div
      key={transitionKey}
      initial={{ opacity: 0.01 }}
      animate={{ opacity: 1 }}
      transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE.out }}
      className={className}
    >
      {children}
    </m.div>
  );
}
