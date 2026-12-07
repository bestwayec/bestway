// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  comboMultiplierForStreak,
  createTrackGeometry,
  gateRectForLane,
  gateVisualStyle,
  gateYFromZ,
  laneFromClickX,
  laneWidthAtY,
  nextDifficultySpeed,
  outerRailBoundsAtY,
  resolveGateCollision,
  type LaneIndex,
  type RunnerQuestionItem,
} from "./runner-engine";

const apiClientMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
  apiClient: apiClientMock,
}));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href, ...props }: React.ComponentProps<"a"> & { href: string }) =>
    React.createElement("a", { href, ...props }, children),
}));

import { VocabRunnerGame } from "./VocabRunnerGame";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("Milestone 5: Subway Vocab Runner engine invariants", () => {
  it("NEVER reveals the correct gate before collision (identical neutral style for all 3 lanes)", () => {
    const correctLaneApproaching = gateVisualStyle("approaching", false, true);
    const wrongLaneApproaching = gateVisualStyle("approaching", false, false);
    const chosenApproaching = gateVisualStyle("approaching", true, true);

    expect(correctLaneApproaching).toEqual(wrongLaneApproaching);
    expect(chosenApproaching).toEqual(wrongLaneApproaching);
    expect(correctLaneApproaching.state).toBe("neutral");

    // On collision impact, green / red flash appears
    const hitCorrect = gateVisualStyle("impact_correct", true, true);
    expect(hitCorrect.state).toBe("correct");

    const hitWrong = gateVisualStyle("impact_wrong", true, false);
    const revealCorrect = gateVisualStyle("impact_wrong", false, true);
    expect(hitWrong.state).toBe("wrong");
    expect(revealCorrect.state).toBe("correct");
  });

  it("keeps all 3 gates strictly inside perspective lane dividers and outer track rails at every depth z", () => {
    const geom = createTrackGeometry(960, 540);
    const depths = [0.04, 0.1, 0.25, 0.5, 0.75, 0.9, 0.98];

    for (const z of depths) {
      const y = gateYFromZ(z, geom);
      const rails = outerRailBoundsAtY(y, geom);
      const lw = laneWidthAtY(y, geom);

      const leftGate = gateRectForLane(-1, z, geom);
      const centerGate = gateRectForLane(0, z, geom);
      const rightGate = gateRectForLane(1, z, geom);

      // Strictly inside outer neon track rails (never overflowing into black void)
      expect(leftGate.x).toBeGreaterThan(rails.left);
      expect(rightGate.x + rightGate.width).toBeLessThan(rails.right);

      // Strictly inside each individual lane (no overlap across dividers)
      const leftDivider = geom.vanishingX - 0.5 * lw;
      const rightDivider = geom.vanishingX + 0.5 * lw;
      expect(leftGate.x + leftGate.width).toBeLessThan(leftDivider);
      expect(centerGate.x).toBeGreaterThan(leftDivider);
      expect(centerGate.x + centerGate.width).toBeLessThan(rightDivider);
      expect(rightGate.x).toBeGreaterThan(rightDivider);
    }
  });

  it("tracks score, combo multipliers (x1 -> x2 -> x3), lives, missed words, and game over", () => {
    const q: RunnerQuestionItem = {
      id: "q1",
      category: "Irregular Verbs",
      prompt: "Past Participle: FLY",
      correct: "Flown",
      options: ["Flew", "Flown", "Flied"],
    };

    expect(comboMultiplierForStreak(1)).toBe(1);
    expect(comboMultiplierForStreak(3)).toBe(2);
    expect(comboMultiplierForStreak(6)).toBe(3);

    // 6 consecutive correct hits ramp multiplier from x1 -> x2 -> x3
    let state = { score: 0, lives: 3, streak: 0, bestStreak: 0, correctCount: 0, mistakes: [] as Array<{ prompt: string; chosen: string; correct: string }> };
    for (let i = 0; i < 6; i++) {
      const next = resolveGateCollision(q, 0 as LaneIndex, state);
      expect(next.isCorrect).toBe(true);
      state = next;
    }
    expect(state.streak).toBe(6);
    expect(state.bestStreak).toBe(6);
    expect(state.correctCount).toBe(6);
    // +10, +10, +20, +20, +20, +30 = 110
    expect(state.score).toBe(110);

    // Wrong gate resets streak, decrements life, records missed word
    const miss1 = resolveGateCollision(q, -1 as LaneIndex, state);
    expect(miss1.isCorrect).toBe(false);
    expect(miss1.lives).toBe(2);
    expect(miss1.streak).toBe(0);
    expect(miss1.bestStreak).toBe(6);
    expect(miss1.mistakes).toHaveLength(1);
    expect(miss1.mistakes[0]).toMatchObject({ prompt: "Past Participle: FLY", chosen: "Flew", correct: "Flown" });
    expect(miss1.gameOver).toBe(false);

    // 2 more misses end the run
    const miss2 = resolveGateCollision(q, 1 as LaneIndex, miss1);
    expect(miss2.gameOver).toBe(false);
    const miss3 = resolveGateCollision(q, 1 as LaneIndex, miss2);
    expect(miss3.lives).toBe(0);
    expect(miss3.gameOver).toBe(true);
    expect(miss3.mistakes).toHaveLength(3);
  });

  it("maps click positions directly to lanes and scales speed by difficulty", () => {
    expect(laneFromClickX(50, 900)).toBe(-1);
    expect(laneFromClickX(450, 900)).toBe(0);
    expect(laneFromClickX(850, 900)).toBe(1);

    expect(nextDifficultySpeed(0, "relaxed")).toBeLessThan(nextDifficultySpeed(0, "standard"));
    expect(nextDifficultySpeed(0, "standard")).toBeLessThan(nextDifficultySpeed(0, "turbo"));
    expect(nextDifficultySpeed(10, "standard")).toBeGreaterThan(nextDifficultySpeed(0, "standard"));
  });
});

describe("Milestone 5: VocabRunnerGame UI & Vocabulary Set selector", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    apiClientMock.get.mockReset();
    apiClientMock.post.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    // Stub canvas context for jsdom
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it("loads user/teacher Vocabulary Sets on start screen, starts run with selected setId, and toggles pause", async () => {
    apiClientMock.get.mockImplementation((url: string) => {
      if (url.startsWith("/v1/vocabulary/sets")) {
        return Promise.resolve([
          { id: "vset-env", title: "IELTS Environment", wordCount: 25 },
          { id: "vset-tech", title: "Technology B2", wordCount: 18 },
        ]);
      }
      return Promise.resolve({
        sessionId: "run-sess-1",
        questions: [
          {
            id: "vset-w1",
            category: "IELTS Environment",
            prompt: "sustainable",
            correct: "barqaror",
            options: ["barqaror", "xavfli", "vaqtinchalik"],
          },
        ],
      });
    });

    await act(async () => {
      root.render(React.createElement(VocabRunnerGame));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Vocab set selector appears alongside built-in categories
    expect(container.querySelector('[data-testid="runner-deck-irregular-verbs"]')).not.toBeNull();
    const select = container.querySelector<HTMLSelectElement>('[data-testid="runner-vocab-set-select"]');
    expect(select).not.toBeNull();
    expect(select!.textContent).toContain("IELTS Environment");

    // Pick IELTS Environment vocab set
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(select, "vset-env");
      select!.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const startBtn = container.querySelector<HTMLButtonElement>('[data-testid="runner-start-btn"]')!;
    expect(startBtn.textContent).toContain("IELTS Environment");

    await act(async () => {
      startBtn.click();
      await Promise.resolve();
    });

    expect(apiClientMock.get).toHaveBeenCalledWith(expect.stringContaining("setId=vset-env"));
    expect(container.querySelector('[data-testid="runner-prompt-card"]')?.textContent).toContain("sustainable");

    // Press Space to pause, then Esc to resume
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    });
    expect(container.querySelector('[data-testid="runner-pause-overlay"]')).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelector('[data-testid="runner-pause-overlay"]')).toBeNull();
  });
});
