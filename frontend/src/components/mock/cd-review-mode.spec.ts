// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import type { MockAttemptDetail } from "@/lib/types";
import {
  checkLocalRetryAnswer,
  findAnswerMatchInText,
  parseTranscriptLines,
} from "@/lib/cd-review";

vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => (key: string, params?: Record<string, string | number>) => {
    const node = namespace.split(".").reduce((n: any, part) => n?.[part], en as any) ?? {};
    let value: string = node[key] ?? key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        value = value.replace(`{${k}}`, String(v));
      }
    }
    return value;
  },
}));

import { CdReviewScreen } from "./CdReviewScreen";

let host: HTMLDivElement;
let root: Root;

const sampleAttempt: MockAttemptDetail = {
  id: "att-rev-1",
  examId: "ex-1",
  studentId: "stu-1",
  examTitle: "Cambridge 18 Academic Test 1",
  examType: "ielts_academic",
  gradingSystem: "ielts",
  status: "completed",
  mode: "practice",
  flowMode: "practice",
  currentSkill: "listening",
  deadlineAt: null,
  sectionDeadlines: null,
  overallDeadlineAt: null,
  startedAt: "2026-12-07T09:00:00.000Z",
  submittedAt: "2026-12-07T09:30:00.000Z",
  finishedAt: "2026-12-07T09:30:00.000Z",
  rawScores: { listening: { score: 1, max: 3 }, reading: { score: 1, max: 2 } },
  sectionBands: { listening: 6.5, reading: 7.0 },
  overallBand: 6.5,
  cefrLevel: null,
  antiCheatCount: 0,
  annotations: [],
  answerDisclosure: { disclosed: true, reason: "practice", discloseAt: null },
  sections: [
    {
      id: "sec-l",
      skill: "listening",
      title: "Listening",
      durationMinutes: 30,
      instructions: null,
      score: 1,
      max: 3,
      band: 6.5,
      groups: [
        {
          id: "grp-l1",
          partNumber: 1,
          title: "Part 1 Notes",
          instructions: "Write ONE WORD ONLY for each answer.",
          passageText: null,
          hasAudio: true,
          reviewAudioUrl: "/api/backend/mock/attempts/att-rev-1/review/audio/grp-l1",
          audioScript:
            "NARRATOR: You will hear a talk about classical music.\nLECTURER: The young composer discovered the true meaning of frogs in nature.",
          questions: [
            {
              id: "q-l1",
              number: 1,
              displayNumber: 1,
              type: "short_answer",
              prompt: "Job title: ___",
              options: null,
              points: 1,
              wordLimit: 1,
              response: "pianist",
              userAnswer: "pianist",
              status: "wrong",
              isCorrect: false,
              isGraded: true,
              score: 0,
              feedback: null,
              hasAudio: false,
              audioUrl: null,
              canonicalAnswer: "composer",
              correctAnswers: ["composer", "a composer"],
            },
            {
              id: "q-l2",
              number: 2,
              displayNumber: 2,
              type: "short_answer",
              prompt: "Key theme: ___",
              options: null,
              points: 1,
              wordLimit: 1,
              response: "meaning",
              userAnswer: "meaning",
              status: "correct",
              isCorrect: true,
              isGraded: true,
              score: 1,
              feedback: null,
              hasAudio: false,
              audioUrl: null,
              canonicalAnswer: "meaning",
              correctAnswers: ["meaning"],
            },
            {
              id: "q-l3",
              number: 3,
              displayNumber: 3,
              type: "short_answer",
              prompt: "Animals studied: ___",
              options: null,
              points: 1,
              wordLimit: 1,
              response: "",
              userAnswer: "",
              status: "unanswered",
              isCorrect: false,
              isGraded: true,
              score: 0,
              feedback: null,
              hasAudio: false,
              audioUrl: null,
              canonicalAnswer: "frogs",
              correctAnswers: ["frogs"],
            },
          ],
        },
      ],
    },
    {
      id: "sec-r",
      skill: "reading",
      title: "Reading",
      durationMinutes: 60,
      instructions: null,
      score: 1,
      max: 2,
      band: 7.0,
      groups: [
        {
          id: "grp-r1",
          partNumber: 1,
          title: "Passage 1",
          instructions: "Do the following statements agree with the passage?",
          passageText:
            "Urban forestry has expanded dramatically since 2010, lowering street temperatures by up to three degrees.",
          reviewText:
            "Urban forestry has expanded dramatically since 2010, lowering street temperatures by up to three degrees.",
          hasAudio: false,
          questions: [
            {
              id: "q-r1",
              number: 1,
              displayNumber: 1,
              type: "true_false_notgiven",
              prompt: "Urban forestry expanded after 2010.",
              options: ["TRUE", "FALSE", "NOT GIVEN"],
              points: 1,
              wordLimit: null,
              response: "TRUE",
              userAnswer: "TRUE",
              status: "correct",
              isCorrect: true,
              isGraded: true,
              score: 1,
              feedback: null,
              hasAudio: false,
              audioUrl: null,
              canonicalAnswer: "TRUE",
              correctAnswers: ["TRUE"],
            },
            {
              id: "q-r2",
              number: 2,
              displayNumber: 2,
              type: "short_answer",
              prompt: "Street temperatures dropped by ___ degrees.",
              options: null,
              points: 1,
              wordLimit: 1,
              response: "five",
              userAnswer: "five",
              status: "wrong",
              isCorrect: false,
              isGraded: true,
              score: 0,
              feedback: null,
              hasAudio: false,
              audioUrl: null,
              canonicalAnswer: "three",
              correctAnswers: ["three", "3"],
            },
          ],
        },
      ],
    },
  ],
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("Milestone 4: pure cd-review helpers", () => {
  it("matches local retry answers cleanly and parses speaker transcripts + locate offsets", () => {
    expect(checkLocalRetryAnswer("Composer ", ["composer", "a composer"])).toBe(true);
    expect(checkLocalRetryAnswer("pianist", ["composer"])).toBe(false);
    expect(checkLocalRetryAnswer("a", ["A. Symphony"])).toBe(true);

    const lines = parseTranscriptLines("NARRATOR: Hello world.\nLECTURER: The composer spoke.");
    expect(lines).toHaveLength(2);
    expect(lines[0].speaker).toBe("NARRATOR");
    expect(lines[1].speaker).toBe("LECTURER");

    const match = findAnswerMatchInText("The famous composer wrote symphonies.", ["composer"]);
    expect(match).not.toBeNull();
    expect(match!.matched).toBe("composer");
  });
});

describe("Milestone 4: Interactive CD-IELTS Review Mode UI", () => {
  it("shows inline green checkmarks and red X + green correct-answer pills, unlocked audio controls, speaker transcript, and locate highlight", async () => {
    const onExit = vi.fn();
    await act(async () => {
      root.render(React.createElement(CdReviewScreen, { attempt: sampleAttempt, onExitToResults: onExit }));
    });

    // Inline badges: Q1 wrong -> [X composer], Q2 correct -> green check, Q3 unanswered -> [X frogs]
    expect(host.querySelector('[data-testid="review-pill-correction-q-l1"]')?.textContent).toContain("composer");
    expect(host.querySelector('[data-testid="review-badge-correct-q-l2"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="review-pill-correction-q-l3"]')?.textContent).toContain("frogs");

    // Unlocked Listening audio bar with -10s, Play, +10s, speed 0.75x–1.5x
    expect(host.querySelector('[data-testid="review-audio-bar"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="review-audio-rewind"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="review-audio-forward"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="review-speed-0.75"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="review-speed-1.5"]')).not.toBeNull();

    // Side-by-side Transcript with speaker labels and "2 / 3 answers marked" counter
    expect(host.querySelector('[data-testid="review-transcript-pane"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="review-answers-marked-counter"]')?.textContent).toContain("2 / 3");
    const speakers = [...host.querySelectorAll('[data-testid="transcript-speaker-label"]')].map((el) => el.textContent);
    expect(speakers).toEqual(["NARRATOR", "LECTURER"]);

    // Click Locate on Q1 -> highlights "composer" inside the Transcript!
    const locateBtn = host.querySelector<HTMLButtonElement>('[data-testid="review-locate-q-l1"]')!;
    await act(async () => locateBtn.click());
    const highlightMark = host.querySelector<HTMLElement>("[data-review-locate-match]");
    expect(highlightMark).not.toBeNull();
    expect(highlightMark?.textContent?.toLowerCase()).toBe("composer");

    // Switch to Reading tab and locate Q2 ("three") in the Reading Passage
    const readingTab = host.querySelector<HTMLButtonElement>('[data-testid="review-skill-tab-reading"]')!;
    await act(async () => readingTab.click());
    expect(host.querySelector('[data-testid="review-reading-passage-pane"]')).not.toBeNull();
    const locateReading = host.querySelector<HTMLButtonElement>('[data-testid="review-locate-q-r2"]')!;
    await act(async () => locateReading.click());
    expect(host.querySelector("[data-review-locate-match]")?.textContent?.toLowerCase()).toBe("three");

    // Click ← Results button in bottom-right corner
    const backBtn = host.querySelector<HTMLButtonElement>('[data-testid="review-back-to-results-btn"]')!;
    await act(async () => backBtn.click());
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it("supports non-destructive Retry wrong answers: unlocks only mistakes, hides answer pills, checks locally, and tracks Fixed X of Y", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await act(async () => {
      root.render(React.createElement(CdReviewScreen, { attempt: sampleAttempt, onExitToResults: vi.fn() }));
    });

    // Enable "Retry wrong answers"
    const retryToggle = host.querySelector<HTMLButtonElement>('[data-testid="review-retry-toggle"]')!;
    await act(async () => retryToggle.click());

    // Green correct-answer pills hide temporarily while retrying
    expect(host.querySelector('[data-testid="review-pill-correction-q-l1"]')).toBeNull();
    expect(host.querySelector('[data-testid="review-retry-counter"]')?.textContent).toContain("Fixed 0 of 2 mistakes");

    // Inputs: Q1 (wrong) is editable, Q2 (correct) stays readOnly
    const q1Input = host.querySelector<HTMLInputElement>('#q-q-l1 input')!;
    const q2Input = host.querySelector<HTMLInputElement>('#q-q-l2 input')!;
    expect(q1Input.readOnly).toBe(false);
    expect(q2Input.readOnly).toBe(true);

    // Type correct fix "composer" into Q1 via React input value setter
    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      nativeSetter.call(q1Input, "composer");
      q1Input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(host.querySelector('[data-testid="review-badge-correct-q-l1"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="review-retry-counter"]')?.textContent).toContain("Fixed 1 of 2 mistakes");

    // Zero network mutations fired (strictly client-side!)
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("renders color-coded bottom navigator with per-part score counts and Wrong only filter", async () => {
    await act(async () => {
      root.render(React.createElement(CdReviewScreen, { attempt: sampleAttempt, onExitToResults: vi.fn() }));
    });

    expect(host.querySelector('[data-testid="review-part-score-1"]')?.textContent).toContain("Part 1 · 1 of 3");
    expect(host.querySelector('[data-testid="review-q-btn-1"]')?.getAttribute("data-review-status")).toBe("wrong");
    expect(host.querySelector('[data-testid="review-q-btn-2"]')?.getAttribute("data-review-status")).toBe("correct");
    expect(host.querySelector('[data-testid="review-q-btn-3"]')?.getAttribute("data-review-status")).toBe("wrong");

    // Click "Wrong only" filter -> hides Q2 (correct), keeps Q1 & Q3
    const wrongFilter = host.querySelector<HTMLButtonElement>('[data-testid="review-filter-wrong"]')!;
    await act(async () => wrongFilter.click());
    expect(host.querySelector('[data-testid="review-q-btn-1"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="review-q-btn-2"]')).toBeNull();
    expect(host.querySelector('[data-testid="review-q-btn-3"]')).not.toBeNull();
  });
});
