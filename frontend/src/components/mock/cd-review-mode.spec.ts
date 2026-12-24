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

import { CdReviewScreen, resolveReviewAudioUrl } from "./CdReviewScreen";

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

  it("normalizes absolute/relative backend URLs and single-file group audio URLs into authenticated review proxy URLs", () => {
    expect(
      resolveReviewAudioUrl("http://localhost:3001/v1/mock/attempts/att-2/review/audio/grp-1", "att-2"),
    ).toBe("/api/backend/mock/attempts/att-2/review/audio/grp-1");

    expect(
      resolveReviewAudioUrl("https://bestwayec.uz/v1/mock/attempts/att-2/review/audio/grp-1", "att-2"),
    ).toBe("/api/backend/mock/attempts/att-2/review/audio/grp-1");

    // Single-file full-mock listeningAudioUrl pointing at /mock/groups/<gid>/audio must rewrite to review audio
    expect(
      resolveReviewAudioUrl("http://localhost:3001/v1/mock/groups/grp-1/audio", "att-2"),
    ).toBe("/api/backend/mock/attempts/att-2/review/audio/grp-1");

    expect(resolveReviewAudioUrl("/v1/mock/groups/grp-1/audio", "att-2")).toBe(
      "/api/backend/mock/attempts/att-2/review/audio/grp-1",
    );

    expect(resolveReviewAudioUrl(null, "att-2", "grp-fallback")).toBe(
      "/api/backend/mock/attempts/att-2/review/audio/grp-fallback",
    );
  });

  it("resolves valid proxied audio src, loads duration > 0, plays/seeks on Play, +/-10s, speed change, part switch, and pin click", async () => {
    const singleFileAttempt: MockAttemptDetail = {
      ...sampleAttempt,
      id: "att-test2",
      examTitle: "IELTS Academic Full Mock — Test 2",
      listeningAudioUrl: "http://localhost:3001/v1/mock/groups/grp-p1/audio",
      listeningAudioDurationSec: 1800,
      listeningTimestamps: [
        { partNumber: 1, groupId: "grp-p1", startSec: 0, endSec: 360 },
        { partNumber: 2, groupId: "grp-p2", startSec: 360, endSec: 780 },
      ],
      sections: [
        {
          ...sampleAttempt.sections[0],
          groups: [
            {
              ...sampleAttempt.sections[0].groups[0],
              id: "grp-p1",
              partNumber: 1,
              reviewAudioUrl: "http://localhost:3001/v1/mock/attempts/att-test2/review/audio/grp-p1",
              questions: [
                {
                  ...sampleAttempt.sections[0].groups[0].questions[0],
                  id: "q-p1-1",
                  number: 1,
                  displayNumber: 1,
                  audioStartSec: 125,
                },
              ],
            },
            {
              ...sampleAttempt.sections[0].groups[0],
              id: "grp-p2",
              partNumber: 2,
              title: "Part 2 Talk",
              hasAudio: false,
              reviewAudioUrl: undefined,
              audioScript: "GUIDE: Welcome to the botanical gardens.",
              questions: [
                {
                  ...sampleAttempt.sections[0].groups[0].questions[1],
                  id: "q-p2-1",
                  number: 11,
                  displayNumber: 11,
                  audioStartSec: 410,
                },
              ],
            },
          ],
        },
      ],
    };

    const loadSpy = vi.fn();
    const playSpy = vi.fn().mockImplementation(function (this: HTMLAudioElement) {
      Object.defineProperty(this, "paused", { configurable: true, value: false });
      return Promise.resolve();
    });
    const pauseSpy = vi.fn().mockImplementation(function (this: HTMLAudioElement) {
      Object.defineProperty(this, "paused", { configurable: true, value: true });
    });

    const origLoad = HTMLMediaElement.prototype.load;
    const origPlay = HTMLMediaElement.prototype.play;
    const origPause = HTMLMediaElement.prototype.pause;
    HTMLMediaElement.prototype.load = loadSpy;
    HTMLMediaElement.prototype.play = playSpy;
    HTMLMediaElement.prototype.pause = pauseSpy;

    try {
      await act(async () => {
        root.render(
          React.createElement(CdReviewScreen, {
            attempt: singleFileAttempt,
            onExitToResults: vi.fn(),
          }),
        );
      });

      const audio = host.querySelector<HTMLAudioElement>('[data-testid="review-audio-bar"] audio')!;
      expect(audio).not.toBeNull();
      // Proxied authenticated review stream (never raw http://localhost:3001 or /mock/groups/.../audio)
      expect(audio.getAttribute("src")).toBe("/api/backend/mock/attempts/att-test2/review/audio/grp-p1");

      // Simulate browser loading metadata / duration (30:00 = 1800s)
      Object.defineProperty(audio, "duration", { configurable: true, value: 1800 });
      Object.defineProperty(audio, "readyState", { configurable: true, value: 4 });
      Object.defineProperty(audio, "paused", { configurable: true, value: true });
      await act(async () => {
        audio.dispatchEvent(new Event("loadedmetadata"));
        audio.dispatchEvent(new Event("durationchange"));
      });
      expect(host.querySelector('[data-testid="review-audio-duration"]')?.textContent).toBe("30:00");

      // Play button triggers audio.play()
      const playBtn = host.querySelector<HTMLButtonElement>('[data-testid="review-audio-play"]')!;
      await act(async () => {
        playBtn.click();
      });
      expect(playSpy).toHaveBeenCalledTimes(1);

      // +10s and -10s seek cleanly
      const forwardBtn = host.querySelector<HTMLButtonElement>('[data-testid="review-audio-forward"]')!;
      await act(async () => {
        forwardBtn.click();
      });
      expect(audio.currentTime).toBe(10);
      expect(host.querySelector('[data-testid="review-audio-current"]')?.textContent).toBe("00:10");

      const rewindBtn = host.querySelector<HTMLButtonElement>('[data-testid="review-audio-rewind"]')!;
      await act(async () => {
        rewindBtn.click();
      });
      expect(audio.currentTime).toBe(0);

      // Changing playback speed updates playbackRate WITHOUT resetting duration to 00:00
      const speed125 = host.querySelector<HTMLButtonElement>('[data-testid="review-speed-1.25"]')!;
      await act(async () => {
        speed125.click();
      });
      expect(audio.playbackRate).toBe(1.25);
      expect(host.querySelector('[data-testid="review-audio-duration"]')?.textContent).toBe("30:00");

      // Clicking question timestamp pin seeks to audioStartSec (125s = 02:05) and plays
      const locateQ1 = host.querySelector<HTMLButtonElement>('[data-testid="review-locate-q-p1-1"]')!;
      await act(async () => {
        locateQ1.click();
      });
      expect(audio.currentTime).toBe(125);
      expect(host.querySelector('[data-testid="review-audio-current"]')?.textContent).toBe("02:05");
      expect(playSpy).toHaveBeenCalledTimes(2);

      // Re-clicking the same question pin triggers seek & play again (sequenced request)
      audio.currentTime = 140;
      await act(async () => {
        locateQ1.click();
      });
      expect(audio.currentTime).toBe(125);
      expect(playSpy).toHaveBeenCalledTimes(3);

      // Switching to Part 2 on single-file audio keeps proxied URL and seeks to Part 2 startSec (360s = 06:00)
      const part2Tab = host.querySelector<HTMLButtonElement>('[data-testid="review-transcript-part-2"]')!;
      await act(async () => {
        part2Tab.click();
      });
      expect(audio.getAttribute("src")).toBe("/api/backend/mock/attempts/att-test2/review/audio/grp-p1");
      expect(audio.currentTime).toBe(360);
      expect(host.querySelector('[data-testid="review-audio-current"]')?.textContent).toBe("06:00");

      // Media error shows clear error alert with Retry button; Retry clears alert and reloads/plays
      await act(async () => {
        audio.dispatchEvent(new Event("error"));
      });
      expect(host.querySelector('[data-testid="review-audio-error"]')).not.toBeNull();
      const retryBtn = host.querySelector<HTMLButtonElement>('[data-testid="review-audio-retry"]')!;
      await act(async () => {
        retryBtn.click();
      });
      expect(host.querySelector('[data-testid="review-audio-error"]')).toBeNull();
      expect(playSpy.mock.calls.length).toBeGreaterThanOrEqual(4);
    } finally {
      HTMLMediaElement.prototype.load = origLoad;
      HTMLMediaElement.prototype.play = origPlay;
      HTMLMediaElement.prototype.pause = origPause;
    }
  });

  it("shows Fixed (+X) badge, Fixed filter pill, and per-question green Fixed badge on Attempt #2+", async () => {
    const attempt2: MockAttemptDetail = {
      ...sampleAttempt,
      improvementSummary: {
        firstAttemptId: "att-first",
        firstAttemptScore: 0,
        currentScore: 1,
        delta: 1,
        fixedQuestionIds: ["q-l2"],
        fixedCount: 1,
        stillWrongCount: 2,
      },
    };

    await act(async () => {
      root.render(
        React.createElement(CdReviewScreen, {
          attempt: attempt2,
          initialSkill: "listening",
          onExitToResults: vi.fn(),
        }),
      );
    });

    // Header badge shows Fixed: +1
    expect(host.querySelector('[data-testid="review-fixed-badge"]')?.textContent).toContain("Fixed: +1");
    // Per-question green Fixed badge on q-l2 (correct & fixed), absent on q-l1 (wrong)
    expect(host.querySelector('[data-testid="review-badge-fixed-q-l2"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="review-badge-fixed-q-l1"]')).toBeNull();

    // Fixed filter pill filters to only fixed question q-l2 (displayNumber 2)
    const fixedPill = host.querySelector<HTMLButtonElement>('[data-testid="review-filter-fixed"]')!;
    expect(fixedPill).not.toBeNull();
    await act(async () => fixedPill.click());
    expect(host.querySelector('[data-testid="review-q-btn-2"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="review-q-btn-1"]')).toBeNull();
  });
});
