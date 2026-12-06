// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";

vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) => {
    type Tree = { [key: string]: Tree | string | undefined };
    const node = namespace
      .split(".")
      .reduce<Tree | undefined>((tree, part) => tree?.[part] as Tree | undefined, en as unknown as Tree);
    const template = typeof node?.[key] === "string" ? (node[key] as string) : key;
    return template.replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? ""));
  },
}));

import {
  createInitialListeningState,
  FINAL_REVIEW_SECONDS,
  isListeningTimerRunning,
  listeningAllowedControls,
  loadListeningExamState,
  recoverListeningExamState,
  saveListeningExamState,
  transitionListeningState,
  type ListeningPartSpec,
} from "./listening-exam-machine";
import { ListeningAudio, UnifiedListeningExamBar } from "@/components/mock/listening-engine";

const PARTS: ListeningPartSpec[] = [
  { groupId: "g1", partNumber: 1, readingSeconds: 15, durationSec: 60 },
  { groupId: "g2", partNumber: 2, readingSeconds: 15, durationSec: 60 },
  { groupId: "g3", partNumber: 3, readingSeconds: 15, durationSec: 60 },
  { groupId: "g4", partNumber: 4, readingSeconds: 15, durationSec: 60 },
];

describe("listening-exam-machine", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("keeps the overall Listening timer locked in IDLE and unlocks on START_EXAM", () => {
    const t0 = Date.parse("2026-12-06T10:00:00Z");
    let state = createInitialListeningState("att-idle", 4);
    expect(state.stage).toBe("IDLE");
    expect(isListeningTimerRunning(state)).toBe(false);

    // Ticking while IDLE must not start the timer or advance stage
    state = transitionListeningState(state, { type: "TICK", nowMs: t0 + 30_000 }, PARTS);
    expect(state.stage).toBe("IDLE");
    expect(isListeningTimerRunning(state)).toBe(false);

    // Starting the exam unlocks the timer and enters PART_1 reading countdown
    state = transitionListeningState(state, { type: "START_EXAM", nowMs: t0 + 30_000 }, PARTS);
    expect(state.stage).toBe("PART_1");
    expect(state.partIndex).toBe(0);
    expect(state.subphase).toBe("reading");
    expect(state.readingLeftSec).toBe(15);
    expect(isListeningTimerRunning(state)).toBe(true);
  });

  it("auto-advances sequentially Part 1 -> Part 2 -> Part 3 -> Part 4 -> FINAL_REVIEW (2:00) -> READY_TO_SUBMIT", () => {
    let now = Date.parse("2026-12-06T10:00:00Z");
    let state = createInitialListeningState("att-seq", 4);
    state = transitionListeningState(state, { type: "START_EXAM", nowMs: now }, PARTS);
    expect(state.stage).toBe("PART_1");

    // Finish Part 1 reading -> playing
    now += 15_000;
    state = transitionListeningState(state, { type: "TICK", nowMs: now }, PARTS);
    expect(state.subphase).toBe("playing");

    // Part 1 -> Part 2 -> Part 3 -> Part 4
    for (const [expectedStage, idx] of [
      ["PART_2", 1],
      ["PART_3", 2],
      ["PART_4", 3],
    ] as const) {
      now += 60_000;
      state = transitionListeningState(state, { type: "PART_AUDIO_ENDED", nowMs: now }, PARTS);
      expect(state.stage).toBe(expectedStage);
      expect(state.partIndex).toBe(idx);
      expect(state.subphase).toBe("reading");
      now += 15_000;
      state = transitionListeningState(state, { type: "TICK", nowMs: now }, PARTS);
      expect(state.subphase).toBe("playing");
    }

    // End of Part 4 -> FINAL_REVIEW (2:00)
    now += 60_000;
    state = transitionListeningState(state, { type: "PART_AUDIO_ENDED", nowMs: now }, PARTS);
    expect(state.stage).toBe("FINAL_REVIEW");
    expect(state.reviewSecondsLeft).toBe(FINAL_REVIEW_SECONDS);
    expect(isListeningTimerRunning(state)).toBe(true);

    // 119s later: still in FINAL_REVIEW with 1s left
    state = transitionListeningState(state, { type: "TICK", nowMs: now + 119_000 }, PARTS);
    expect(state.stage).toBe("FINAL_REVIEW");
    expect(state.reviewSecondsLeft).toBe(1);

    // 120s later: transitions to READY_TO_SUBMIT
    state = transitionListeningState(state, { type: "TICK", nowMs: now + 120_000 }, PARTS);
    expect(state.stage).toBe("READY_TO_SUBMIT");
    expect(state.reviewSecondsLeft).toBe(0);
    expect(isListeningTimerRunning(state)).toBe(false);
  });

  it("enforces volume-only (no pause/seek/rewind/speed) in exam mode vs full controls in practice", () => {
    const started = transitionListeningState(
      createInitialListeningState("att-ctrl", 4),
      { type: "START_EXAM", nowMs: 1000 },
      PARTS,
    );
    expect(listeningAllowedControls("exam", started)).toEqual({
      canStartExam: false,
      canPause: false,
      canSeek: false,
      canRewind: false,
      canFastForward: false,
      canChangeSpeed: false,
      canAdjustVolume: true,
      hasNativeControls: false,
    });
    expect(listeningAllowedControls("practice", started)).toMatchObject({
      canPause: true,
      canSeek: true,
      canRewind: true,
      canFastForward: true,
      canChangeSpeed: true,
      canAdjustVolume: true,
    });
  });

  it("recovers exact part, audio offset, and server schedule state across page reloads", () => {
    const t0 = Date.parse("2026-12-06T10:00:00Z");
    const started = transitionListeningState(
      createInitialListeningState("att-reload", 4),
      { type: "START_EXAM", nowMs: t0 },
      PARTS,
    );
    saveListeningExamState(started);
    const loaded = loadListeningExamState("att-reload");
    expect(loaded?.stage).toBe("PART_1");

    // Reload 100s later: Part 1 (15s read + 60s audio = 75s) finished, now 10s into Part 2 audio (15s read + 10s play)
    const recovered = recoverListeningExamState("att-reload", PARTS, t0 + 100_000, loaded);
    expect(recovered.stage).toBe("PART_2");
    expect(recovered.partIndex).toBe(1);
    expect(recovered.subphase).toBe("playing");
    expect(recovered.audioOffsetSec).toBe(10);

    // Server schedule recovery when localStorage was cleared
    localStorage.clear();
    const serverRecovered = recoverListeningExamState("att-srv", PARTS, t0 + 40_000, null, {
      g2: {
        startedAt: new Date(t0).toISOString(),
        readingEndsAt: new Date(t0 + 15_000).toISOString(),
        readingSeconds: 15,
        durationSec: 60,
      },
    });
    expect(serverRecovered.stage).toBe("PART_2");
    expect(serverRecovered.partIndex).toBe(1);
    expect(serverRecovered.subphase).toBe("playing");
    expect(serverRecovered.audioOffsetSec).toBe(25);
  });
});

describe("Listening UI integrations (UnifiedListeningExamBar & compact practice bar)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("renders single Start Listening Exam control in IDLE and exposes no pause/seek/rewind in exam mode", async () => {
    const startMock = vi.fn();
    const idleState = createInitialListeningState("att-ui", 4);
    const uiParts = PARTS.map((p) => ({ ...p, src: "/a.mp3", label: `Part ${p.partNumber}` }));

    await act(async () => {
      root.render(
        React.createElement(UnifiedListeningExamBar, {
          state: idleState,
          parts: uiParts,
          onStartExam: startMock,
          onPartAudioEnded: vi.fn(),
        }),
      );
    });

    const startBtn = host.querySelector<HTMLButtonElement>('[data-testid="start-listening-exam"]')!;
    expect(startBtn).not.toBeNull();
    expect(host.querySelector("audio")).toBeNull();
    expect(host.querySelector('input[type="range"]')).not.toBeNull(); // volume accessible
    expect(host.textContent).not.toContain("−10 s");
    await act(async () => startBtn.click());
    expect(startMock).toHaveBeenCalledTimes(1);
  });

  it("renders a single-row compact Practice audio bar with -10s, +10s, Speed, and Audioscript toggle", async () => {
    const onToggleScript = vi.fn();
    await act(async () => {
      root.render(
        React.createElement(ListeningAudio, {
          src: "blob:practice",
          strict: false,
          hasScript: true,
          scriptOpen: false,
          onToggleScript,
        }),
      );
    });

    const bar = host.querySelector('[data-testid="practice-compact-audio-bar"]')!;
    expect(bar).not.toBeNull();
    expect(bar.querySelector("audio")?.hasAttribute("controls")).toBe(false);
    expect(bar.textContent).toContain("−10 s");
    expect(bar.textContent).toContain("+10 s");
    expect(bar.querySelector("select")).not.toBeNull();
    const scriptBtn = bar.querySelector<HTMLButtonElement>('[data-testid="practice-audioscript-toggle"]')!;
    await act(async () => scriptBtn.click());
    expect(onToggleScript).toHaveBeenCalledTimes(1);
  });
});
