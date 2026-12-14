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

import enMessages from "../../../../messages/en.json";

const apiClientMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

const searchParamsMock = vi.hoisted(() => ({
  current: new URLSearchParams(),
}));

vi.mock("@/lib/api-client", () => ({
  apiClient: apiClientMock,
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => searchParamsMock.current,
}));

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => {
    const dict = (enMessages as unknown as Record<string, Record<string, string>>)[ns] ?? {};
    return (key: string, values?: Record<string, unknown>) => {
      let msg = dict[key] ?? key;
      if (values) {
        for (const [k, v] of Object.entries(values)) {
          msg = msg.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
        }
      }
      return msg;
    };
  },
}));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href, ...props }: React.ComponentProps<"a"> & { href: string }) =>
    React.createElement("a", { href, ...props }, children),
}));

vi.mock("@/lib/pronunciation/engine", () => ({
  getPronunciationEngine: () => ({
    play: vi.fn(),
    stop: vi.fn(),
  }),
}));

import { VocabRunnerGame, conciseRunnerLabel } from "./VocabRunnerGame";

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

  it("trims long dictionary explanations to concise scannable gate labels", () => {
    expect(
      conciseRunnerLabel("buzib ko'rsatmoq: to describe something in a way that is not accurate"),
    ).toBe("buzib ko'rsatmoq");
    const trimmed = conciseRunnerLabel("juda uzun tushuntirish bilan berilgan murakkab tarjima matni", 32);
    expect(trimmed.length).toBeLessThanOrEqual(32);
    expect(trimmed.endsWith("…")).toBe(true);
  });
});

describe("Milestone 5: VocabRunnerGame UI & Vocabulary Set selector", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    apiClientMock.get.mockReset();
    apiClientMock.post.mockReset();
    searchParamsMock.current = new URLSearchParams();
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

  it("supports URL params (?assignmentId=..., ?track=sat, ?mode=missed) and anti-spoiler audio prompts", async () => {
    searchParamsMock.current = new URLSearchParams("assignmentId=assign-runner-1");
    apiClientMock.get.mockImplementation((url: string) => {
      if (url.startsWith("/v1/vocabulary/sets")) return Promise.resolve([]);
      if (url.startsWith("/student/my-assignments")) {
        return Promise.resolve([
          {
            id: "assign-runner-1",
            title: "IELTS Band 8 Sprint",
            cohort_name: "IELTS Morning",
            vocabulary_set_id: "vset-ielts",
            vocabulary_activity: "runner",
            deadline: "2026-12-20T20:00:00Z",
            min_pass_percent: 75,
            status: "pending",
            is_submitted: false,
          },
        ]);
      }
      if (url.startsWith("/v1/vocabulary/srs/stats")) {
        return Promise.resolve({ totalWeakWords: 4, weakWords: [] });
      }
      return Promise.resolve({
        sessionId: "run-assign-sess",
        questions: [
          {
            id: "vset-w-fill",
            wordId: "w-fill",
            category: "IELTS Band 8 Sprint",
            questionType: "fill_blank",
            prompt: "Solar power is a _____ energy source.",
            correct: "sustainable",
            options: ["sustainable", "fragile", "scarce"],
            speak: null,
            audioUrl: null,
          },
        ],
        meta: { assignmentId: "assign-runner-1", assignmentTitle: "IELTS Band 8 Sprint" },
      });
    });

    await act(async () => {
      root.render(React.createElement(VocabRunnerGame));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Assigned Homework tab is active and shows the assignment
    const assignTab = container.querySelector('[data-testid="runner-tab-assigned"]');
    expect(assignTab?.getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector('[data-testid="runner-assignment-assign-runner-1"]')).not.toBeNull();

    // Start run -> passes assignmentId to questions endpoint
    const startBtn = container.querySelector<HTMLButtonElement>('[data-testid="runner-start-btn"]')!;
    await act(async () => {
      startBtn.click();
      await Promise.resolve();
    });

    expect(apiClientMock.get).toHaveBeenCalledWith(expect.stringContaining("assignmentId=assign-runner-1"));
    // Anti-spoiler: fill_blank question must NOT render an audio speak button
    expect(container.querySelector('[data-testid="runner-prompt-audio-btn"]')).toBeNull();
  });

  it("lets learners pick Exam Tracks (SAT) and My Saved/Missed Words tabs", async () => {
    apiClientMock.get.mockImplementation((url: string) => {
      if (url.startsWith("/v1/vocabulary/sets")) return Promise.resolve([]);
      if (url.startsWith("/student/my-assignments")) return Promise.resolve([]);
      if (url.startsWith("/v1/vocabulary/srs/stats")) {
        return Promise.resolve({ totalWeakWords: 5, weakWords: [] });
      }
      return Promise.resolve({
        sessionId: "run-track-1",
        questions: [
          {
            id: "sat-1",
            category: "Digital SAT",
            questionType: "synonym",
            prompt: "Synonym of: PRAGMATIC",
            correct: "Practical",
            options: ["Practical", "Idealistic", "Obscure"],
            speak: "pragmatic",
          },
        ],
      });
    });

    await act(async () => {
      root.render(React.createElement(VocabRunnerGame));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Switch to Exam Tracks tab & select Digital SAT
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="runner-tab-exam_tracks"]')!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="runner-track-sat"]')!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="runner-start-btn"]')!.click();
      await Promise.resolve();
    });

    expect(apiClientMock.get).toHaveBeenCalledWith(expect.stringContaining("track=sat"));
    // Synonym question with speak="pragmatic" shows Listen button
    expect(container.querySelector('[data-testid="runner-prompt-audio-btn"]')).not.toBeNull();
  });
});
