/**
 * Shared BestWay motion language tokens.
 * All transitions animate strictly GPU-composited properties (transform, opacity, SVG stroke-dashoffset).
 */
export const MOTION_EASE = {
  /** Crisp editorial deceleration — fast initial response, calm settle. */
  out: [0.22, 1, 0.36, 1] as const,
  /** Clean exit acceleration. */
  in: [0.4, 0, 1, 1] as const,
  /** Balanced state morph. */
  inOut: [0.4, 0, 0.2, 1] as const,
};

export const MOTION_DURATION = {
  fast: 0.15,
  base: 0.26,
  expressive: 0.42,
} as const;

export const MOTION_SPRING = {
  /** Damped sliding tab/nav indicator — zero cartoon bounce. */
  tab: { type: "spring" as const, stiffness: 460, damping: 36, mass: 0.8 },
  /** Tactile micro-feedback for buttons and dialogs. */
  snappy: { type: "spring" as const, stiffness: 520, damping: 38, mass: 0.7 },
  /** Calm structural spring for accordions and panels. */
  gentle: { type: "spring" as const, stiffness: 320, damping: 32, mass: 0.9 },
};

export const MOTION_VIEWPORT = {
  once: true,
  amount: 0.15,
} as const;
