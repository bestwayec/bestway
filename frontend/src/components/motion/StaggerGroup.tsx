"use client";

import * as React from "react";
import { m, useReducedMotion, type Variants } from "motion/react";
import { MOTION_DURATION, MOTION_EASE, MOTION_VIEWPORT } from "./motion-tokens";

export interface StaggerGroupProps {
  children: React.ReactNode;
  className?: string;
  stagger?: number;
  delay?: number;
  immediate?: boolean;
}

export interface StaggerItemProps {
  children: React.ReactNode;
  className?: string;
  y?: number;
}

/**
 * Choreographs child card grids with crisp, GPU-composited stagger timing.
 */
export function StaggerGroup({
  children,
  className,
  stagger = 0.045,
  delay = 0,
  immediate = false,
}: StaggerGroupProps) {
  const prefersReduced = useReducedMotion();

  if (prefersReduced) {
    return <div className={className}>{children}</div>;
  }

  const variants: Variants = {
    hidden: {},
    visible: {
      transition: {
        staggerChildren: stagger,
        delayChildren: delay,
      },
    },
  };

  if (immediate) {
    return (
      <m.div
        variants={variants}
        initial="hidden"
        animate="visible"
        className={className}
      >
        {children}
      </m.div>
    );
  }

  return (
    <m.div
      variants={variants}
      initial="hidden"
      whileInView="visible"
      viewport={MOTION_VIEWPORT}
      className={className}
    >
      {children}
    </m.div>
  );
}

export function StaggerItem({ children, className, y = 10 }: StaggerItemProps) {
  const prefersReduced = useReducedMotion();

  if (prefersReduced) {
    return <div className={className}>{children}</div>;
  }

  const variants: Variants = {
    hidden: { opacity: 0, y },
    visible: {
      opacity: 1,
      y: 0,
      transition: {
        duration: MOTION_DURATION.base,
        ease: MOTION_EASE.out,
      },
    },
  };

  return (
    <m.div variants={variants} className={className}>
      {children}
    </m.div>
  );
}
