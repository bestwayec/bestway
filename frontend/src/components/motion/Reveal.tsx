"use client";

import * as React from "react";
import { m, useReducedMotion } from "motion/react";
import { MOTION_DURATION, MOTION_EASE, MOTION_VIEWPORT } from "./motion-tokens";

type RevealTag = "div" | "section" | "article" | "header" | "li";

export interface RevealProps {
  children: React.ReactNode;
  className?: string;
  as?: RevealTag;
  delay?: number;
  duration?: number;
  y?: number;
  /** Animate on mount instead of waiting for viewport intersection. */
  immediate?: boolean;
}

const MOTION_TAGS = {
  div: m.div,
  section: m.section,
  article: m.article,
  header: m.header,
  li: m.li,
} as const;

/**
 * GPU-composited fade + subtle upward reveal. Always settles at opacity 1 and honors reduced motion.
 */
export function Reveal({
  children,
  className,
  as = "div",
  delay = 0,
  duration = MOTION_DURATION.expressive,
  y = 14,
  immediate = false,
}: RevealProps) {
  const prefersReduced = useReducedMotion();
  const Component = MOTION_TAGS[as];

  if (prefersReduced) {
    const StaticTag = as;
    return <StaticTag className={className}>{children}</StaticTag>;
  }

  const target = { opacity: 1, y: 0 };
  const transition = {
    duration,
    delay,
    ease: MOTION_EASE.out,
  };

  if (immediate) {
    return (
      <Component
        initial={{ opacity: 0, y }}
        animate={target}
        transition={transition}
        className={className}
      >
        {children}
      </Component>
    );
  }

  return (
    <Component
      initial={{ opacity: 0, y }}
      whileInView={target}
      viewport={MOTION_VIEWPORT}
      transition={transition}
      className={className}
    >
      {children}
    </Component>
  );
}
