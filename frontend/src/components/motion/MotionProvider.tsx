"use client";

import * as React from "react";
import { domAnimation, LazyMotion, MotionConfig } from "motion/react";

/**
 * Root motion provider enforcing OS reduced-motion preferences and lightweight domAnimation features.
 */
export function MotionProvider({ children }: { children: React.ReactNode }) {
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={domAnimation}>{children}</LazyMotion>
    </MotionConfig>
  );
}
