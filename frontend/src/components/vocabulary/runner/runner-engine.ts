/**
 * Pure geometry, gate styling, and gameplay rules for Subway Vocab Runner.
 * Kept framework-free so lane bounds, neutral pre-collision visuals, and scoring rules are unit-testable.
 */

export type LaneIndex = -1 | 0 | 1;
export type RunnerDifficulty = "relaxed" | "standard" | "turbo";
export type GatePhase = "approaching" | "impact_correct" | "impact_wrong";

export type RunnerQuestionType = "translation" | "synonym" | "fill_blank" | "audio";

export interface RunnerQuestionItem {
  id: string;
  wordId?: string;
  category: string;
  questionType?: RunnerQuestionType;
  prompt: string;
  correct: string;
  options: string[];
  explanation?: string;
  speak?: string | null;
  audioUrl?: string | null;
  pronunciation?: string | null;
}

export interface RunnerMistakeItem {
  questionId?: string;
  wordId?: string;
  prompt: string;
  chosen: string;
  correct: string;
  explanation?: string;
}

export interface TrackGeometry {
  width: number;
  height: number;
  vanishingX: number;
  horizonY: number;
  playerY: number;
  trackWidthHorizon: number;
  laneWidthBottom: number;
}

export interface GateRect {
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
  laneWidth: number;
}

export interface GateVisualStyle {
  stroke: string;
  fill: string;
  labelColor: string;
  glow: string;
  state: "neutral" | "correct" | "wrong";
}

export const RUNNER_MAX_LIVES = 3;

export const DIFFICULTY_CONFIG: Record<
  RunnerDifficulty,
  { label: string; baseSpeed: number; maxSpeed: number; rampPerCorrect: number }
> = {
  relaxed: { label: "Relaxed", baseSpeed: 0.22, maxSpeed: 0.46, rampPerCorrect: 0.01 },
  standard: { label: "Standard", baseSpeed: 0.29, maxSpeed: 0.58, rampPerCorrect: 0.014 },
  turbo: { label: "Turbo", baseSpeed: 0.37, maxSpeed: 0.68, rampPerCorrect: 0.018 },
};

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/** Build consistent perspective track geometry for any canvas size. */
export function createTrackGeometry(width: number, height: number): TrackGeometry {
  return {
    width,
    height,
    vanishingX: width * 0.5,
    horizonY: height * 0.34,
    playerY: height * 0.78,
    // Single-lane width at horizon vs bottom edge of canvas
    trackWidthHorizon: width * 0.055,
    laneWidthBottom: width * 0.265,
  };
}

/** Exact perspective single-lane width at screen Y between horizonY and height. */
export function laneWidthAtY(y: number, geom: TrackGeometry): number {
  const span = Math.max(1, geom.height - geom.horizonY);
  const tY = clamp((y - geom.horizonY) / span, 0, 1);
  return geom.trackWidthHorizon + tY * (geom.laneWidthBottom - geom.trackWidthHorizon);
}

/** Exact outer rail [leftRailX, rightRailX] at screen Y. */
export function outerRailBoundsAtY(y: number, geom: TrackGeometry): { left: number; right: number } {
  const lw = laneWidthAtY(y, geom);
  return {
    left: geom.vanishingX - 1.5 * lw,
    right: geom.vanishingX + 1.5 * lw,
  };
}

/** Exact horizontal center of lane (-1, 0, 1) at screen Y. */
export function laneCenterX(lane: number, y: number, geom: TrackGeometry): number {
  return geom.vanishingX + lane * laneWidthAtY(y, geom);
}

/** Convert normalized depth z (1.0 at horizon -> 0.0 at player) to screen Y. */
export function gateYFromZ(z: number, geom: TrackGeometry): number {
  const p = Math.pow(clamp(1 - z, 0, 1), 2.1);
  return geom.horizonY + p * (geom.playerY - geom.horizonY);
}

/**
 * Compute gate bounding box strictly inside its perspective lane so no gate ever
 * overflows outside the outer neon track rails at any depth z in [0, 1].
 */
export function gateRectForLane(lane: LaneIndex, z: number, geom: TrackGeometry): GateRect {
  const y = gateYFromZ(z, geom);
  const lw = laneWidthAtY(y, geom);
  const centerX = laneCenterX(lane, y, geom);
  // 84% of current lane width -> leaves 8% margin inside each lane divider and outer rail
  const width = lw * 0.84;
  const height = clamp(lw * 0.62, 22, 132);
  return {
    x: centerX - width / 2,
    y: y - height,
    width,
    height,
    centerX,
    laneWidth: lw,
  };
}

/**
 * Gate visual styling.
 * CRITICAL ANTI-SPOILER INVARIANT: While phase === "approaching", ALL 3 lanes receive
 * the exact same neutral visual style regardless of which lane holds the correct answer!
 * Correct (green) and wrong (red) colors appear ONLY on collision impact.
 */
export function gateVisualStyle(
  phase: GatePhase,
  isChosenLane: boolean,
  isCorrectLane: boolean,
): GateVisualStyle {
  if (phase === "approaching") {
    return {
      stroke: "rgba(56, 189, 248, 0.92)", // Crisp neutral cyan/sky neon for ALL 3 gates
      fill: "rgba(15, 23, 42, 0.82)",
      labelColor: "#F8FAFC",
      glow: "rgba(56, 189, 248, 0.35)",
      state: "neutral",
    };
  }

  if (phase === "impact_correct") {
    if (isChosenLane && isCorrectLane) {
      return {
        stroke: "rgba(16, 185, 129, 1)",
        fill: "rgba(16, 185, 129, 0.34)",
        labelColor: "#ECFDF5",
        glow: "rgba(16, 185, 129, 0.7)",
        state: "correct",
      };
    }
    return {
      stroke: "rgba(100, 116, 139, 0.45)",
      fill: "rgba(15, 23, 42, 0.55)",
      labelColor: "rgba(248, 250, 252, 0.55)",
      glow: "transparent",
      state: "neutral",
    };
  }

  // phase === "impact_wrong"
  if (isChosenLane && !isCorrectLane) {
    return {
      stroke: "rgba(239, 68, 68, 1)",
      fill: "rgba(239, 68, 68, 0.36)",
      labelColor: "#FEF2F2",
      glow: "rgba(239, 68, 68, 0.75)",
      state: "wrong",
    };
  }
  if (isCorrectLane) {
    return {
      stroke: "rgba(16, 185, 129, 0.95)",
      fill: "rgba(16, 185, 129, 0.28)",
      labelColor: "#ECFDF5",
      glow: "rgba(16, 185, 129, 0.6)",
      state: "correct",
    };
  }
  return {
    stroke: "rgba(100, 116, 139, 0.4)",
    fill: "rgba(15, 23, 42, 0.5)",
    labelColor: "rgba(248, 250, 252, 0.5)",
    glow: "transparent",
    state: "neutral",
  };
}

/** Streak-driven combo multiplier: x1 (<3), x2 (3-5), x3 (6+). */
export function comboMultiplierForStreak(streak: number): 1 | 2 | 3 {
  if (streak >= 6) return 3;
  if (streak >= 3) return 2;
  return 1;
}

/** Compute next gate approach speed based on difficulty & correct gates cleared. */
export function nextDifficultySpeed(correctCount: number, difficulty: RunnerDifficulty): number {
  const cfg = DIFFICULTY_CONFIG[difficulty];
  return Math.min(cfg.maxSpeed, cfg.baseSpeed + correctCount * cfg.rampPerCorrect);
}

/** Map a click/tap X coordinate inside the canvas viewport directly to lane -1, 0, or +1. */
export function laneFromClickX(clickX: number, containerWidth: number): LaneIndex {
  if (containerWidth <= 0) return 0;
  const ratio = clickX / containerWidth;
  if (ratio < 1 / 3) return -1;
  if (ratio > 2 / 3) return 1;
  return 0;
}

export interface CollisionState {
  score: number;
  lives: number;
  streak: number;
  bestStreak: number;
  correctCount: number;
  mistakes: RunnerMistakeItem[];
}

export interface CollisionOutcome extends CollisionState {
  isCorrect: boolean;
  chosenOption: string;
  pointsDelta: number;
  multiplier: 1 | 2 | 3;
  gameOver: boolean;
}

/** Deterministic gate collision resolver for testing & runtime parity. */
export function resolveGateCollision(
  question: RunnerQuestionItem,
  playerLane: LaneIndex,
  state: CollisionState,
): CollisionOutcome {
  const chosenOption = question.options[playerLane + 1] ?? "";
  const isCorrect =
    chosenOption.trim().length > 0 &&
    chosenOption.trim().toLowerCase() === question.correct.trim().toLowerCase();

  if (isCorrect) {
    const nextStreak = state.streak + 1;
    const multiplier = comboMultiplierForStreak(nextStreak);
    const pointsDelta = 10 * multiplier;
    return {
      score: state.score + pointsDelta,
      lives: state.lives,
      streak: nextStreak,
      bestStreak: Math.max(state.bestStreak, nextStreak),
      correctCount: state.correctCount + 1,
      mistakes: state.mistakes,
      isCorrect: true,
      chosenOption,
      pointsDelta,
      multiplier,
      gameOver: false,
    };
  }

  const nextLives = Math.max(0, state.lives - 1);
  const nextMistakes: RunnerMistakeItem[] = [
    ...state.mistakes,
    {
      questionId: question.id,
      wordId: question.wordId,
      prompt: question.prompt,
      chosen: chosenOption || "—",
      correct: question.correct,
      explanation: question.explanation,
    },
  ];
  return {
    score: state.score,
    lives: nextLives,
    streak: 0,
    bestStreak: state.bestStreak,
    correctCount: state.correctCount,
    mistakes: nextMistakes,
    isCorrect: false,
    chosenOption,
    pointsDelta: 0,
    multiplier: 1,
    gameOver: nextLives <= 0,
  };
}
