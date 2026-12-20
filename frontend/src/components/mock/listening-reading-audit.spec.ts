// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import type { AudioTimestampItem, MockAttemptDetail, MockExamDetail, MockGroup, MockQuestion } from "@/lib/types";

const hooks = vi.hoisted(() => ({
  save: vi.fn(async () => ({ saved: 1, receipts: {} as Record<string, unknown> })),
  submit: vi.fn(async () => ({ status: "completed" })),
  other: vi.fn(async () => ({})),
  get: vi.fn(async () => ({})),
  post: vi.fn(async (_url?: string): Promise<Record<string, unknown>> => ({})),
  put: vi.fn(async () => ({ saved: true })),
  exam: undefined as MockExamDetail | undefined,
  audioTimestamps: null as { audioUrl?: string | null; timestamps?: AudioTimestampItem[] } | null,
}));

vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) => {
        const messages = en as unknown as Record<string, unknown>;
        const template =
          (namespace
            .split(".")
            .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], messages) as
            | Record<string, string>
            | undefined)?.[key] ?? key;
        return template.replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? ""));
      },
      { has: () => false },
    ),
}));

vi.mock("@/hooks/use-mock", () => ({
  useMockExam: () => ({ data: hooks.exam, isLoading: false, isError: false }),
  useAudioTimestamps: () => ({ data: hooks.audioTimestamps }),
  useBulkMockAnswers: () => ({ isPending: false, mutate: vi.fn(), mutateAsync: hooks.save }),
  useSubmitMock: () => ({ isPending: false, mutateAsync: hooks.submit }),
  useAdvanceMockSection: () => ({ isPending: false, mutateAsync: hooks.other }),
  useFlagMockCheat: () => ({ mutate: hooks.other }),
  useReportLiveRoomProgress: () => ({ isPending: false, mutate: hooks.other }),
  useUploadMockSpeaking: () => ({ isPending: false, mutate: hooks.other }),
}));

vi.mock("@/lib/durable-recordings", () => ({
  hasPendingRecordings: async () => false,
  hasActiveRecording: () => false,
}));

vi.mock("@/lib/api-client", async (original) => ({
  ...(await original<typeof import("@/lib/api-client")>()),
  api: {
    get: hooks.get,
    post: hooks.post,
    put: hooks.put,
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

import { MockRunner } from "./mock-runner";
import { ListeningAudio, clearMediaBlobCache } from "./listening-engine";
import { FormTableCompletionGroup } from "./groups/FormTableCompletionGroup";
import { NoteSummaryCompletionGroup } from "./groups/NoteSummaryCompletionGroup";
import { MatchingHeadingsGroup } from "./groups/MatchingHeadingsGroup";
import { normalizeIeltsGroup } from "./groups/group-adapter";

function makeQuestion(overrides: Partial<MockQuestion> = {}): MockQuestion {
  return {
    id: "q1",
    number: 1,
    sortOrder: 0,
    type: "short_answer",
    prompt: "Sample question",
    options: [],
    points: 1,
    wordLimit: null,
    answerRule: null,
    ...overrides,
  };
}

function makeGroup(overrides: Partial<MockGroup> = {}): MockGroup {
  return {
    id: "grp-1",
    sortOrder: 0,
    title: "Questions 1–4",
    instructions: "Write ONE WORD AND/OR A NUMBER for each answer.",
    passageText: null,
    contentHtml: null,
    contentLayout: null,
    hasAudio: false,
    audioUrl: null,
    imageUrl: null,
    partNumber: 1,
    audioDurationSec: null,
    audioPlayLimit: 0,
    questions: [makeQuestion()],
    ...overrides,
  };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

let host: HTMLDivElement;
let root: Root;

const tick = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-13T10:04:01Z"));
  localStorage.clear();
  sessionStorage.clear();
  clearMediaBlobCache();
  hooks.save.mockClear();
  hooks.submit.mockClear();
  hooks.post.mockReset();
  hooks.post.mockResolvedValue({});
  hooks.exam = undefined;
  hooks.audioTimestamps = null;
  Element.prototype.scrollIntoView = () => {};
  HTMLMediaElement.prototype.play = vi.fn(async () => undefined);
  HTMLMediaElement.prototype.pause = vi.fn();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  clearMediaBlobCache();
  vi.useRealTimers();
});

describe("1. Listening Practice Show answer placement (no stacked duplicates)", () => {
  it("attaches exactly one Show answer button inside each FormTableCompletionGroup row and none stacked below Q4", async () => {
    const rawGroup = makeGroup({
      id: "t2-p1-form",
      title: "Questions 1–4",
      contentLayout: "form",
      questions: [
        makeQuestion({ id: "q1", number: 1, type: "table_completion", prompt: "Name: ____" }),
        makeQuestion({ id: "q2", number: 2, type: "table_completion", prompt: "Postcode: ____" }),
        makeQuestion({ id: "q3", number: 3, type: "table_completion", prompt: "Preferred day" }),
        makeQuestion({ id: "q4", number: 4, type: "table_completion", prompt: "Fee: £____" }),
      ],
    });
    const group = normalizeIeltsGroup(rawGroup, "listening");

    await act(async () => {
      root.render(
        React.createElement(FormTableCompletionGroup, {
          group,
          skill: "listening",
          attemptId: "att-p1",
          answers: {},
          onAnswer: vi.fn(),
          audioSet: new Set<string>(),
          timed: false,
          practice: { revealed: new Set<string>() },
        }),
      );
    });

    const rows = Array.from(host.querySelectorAll("tr[data-q-row]"));
    expect(rows).toHaveLength(4);

    // Every question row owns exactly ONE Show answer button for its own questionId.
    for (const qId of ["q1", "q2", "q3", "q4"]) {
      const row = host.querySelector(`tr#q-${qId}[data-q-row]`)!;
      expect(row).not.toBeNull();
      const rowReveals = row.querySelectorAll("button[data-reveal-question]");
      expect(rowReveals).toHaveLength(1);
      expect(rowReveals[0].getAttribute("data-reveal-question")).toBe(qId);
      expect(rowReveals[0].textContent).toContain("Show answer");
    }

    // Zero orphaned or stacked Show answer buttons exist outside the table rows.
    const allReveals = host.querySelectorAll("button[data-reveal-question]");
    expect(allReveals).toHaveLength(4);
    for (const btn of Array.from(allReveals)) {
      expect(btn.closest("tr[data-q-row]")).not.toBeNull();
    }
  });

  it("binds gapped Summary Completion questions by displayNumber and attaches one inline Show answer per gap", async () => {
    const rawGroup = makeGroup({
      id: "r-summary",
      title: "Questions 31–32",
      contentLayout: "summary",
      contentHtml:
        '<p>Researchers observed <span data-gap="31"></span> near the coast and measured <span data-gap="32"></span> levels.</p>',
      questions: [
        makeQuestion({ id: "rq31", number: 71, displayNumber: 31, type: "summary_completion", prompt: "" }),
        makeQuestion({ id: "rq32", number: 72, displayNumber: 32, type: "summary_completion", prompt: "" }),
      ],
    });
    const group = normalizeIeltsGroup(rawGroup, "reading");

    await act(async () => {
      root.render(
        React.createElement(NoteSummaryCompletionGroup, {
          group,
          skill: "reading",
          attemptId: "att-r1",
          answers: { rq31: "algae" },
          onAnswer: vi.fn(),
          audioSet: new Set<string>(),
          timed: false,
          practice: { revealed: new Set<string>() },
        }),
      );
    });

    // No broken Q31/Q32 alert spans and no duplicate unplaced list items.
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);
    expect(host.querySelectorAll("li[data-q-row]")).toHaveLength(0);
    expect(host.querySelectorAll("span[data-q-row]")).toHaveLength(2);
    expect(host.querySelectorAll("button[data-reveal-question]")).toHaveLength(2);
    expect(host.querySelector("#q-rq31")?.getAttribute("data-answered")).toBe("true");
  });
});

describe("2. Listening Practice audio duration & part-jump sync (no 17:12/00:00 bug)", () => {
  const TIMESTAMPS: AudioTimestampItem[] = [
    { partNumber: 1, startSec: 0, endSec: 360, label: "Part 1" },
    { partNumber: 2, startSec: 360, endSec: 690, label: "Part 2" },
    { partNumber: 3, startSec: 690, endSec: 1032, label: "Part 3" },
    { partNumber: 4, startSec: 1032, endSec: 1800, label: "Part 4" },
  ];

  it("preserves duration and scrubber progress when jumping to P4 and across remounts", async () => {
    const onSelectPart = vi.fn();
    await act(async () => {
      root.render(
        React.createElement(ListeningAudio, {
          src: "blob:test-listening-full",
          strict: false,
          startSec: 0,
          endSec: 360,
          activePartNumber: 1,
          timestamps: TIMESTAMPS,
          onSelectPart,
        }),
      );
    });

    const audio = host.querySelector("audio") as HTMLAudioElement;
    Object.defineProperty(audio, "duration", { configurable: true, value: 1800 });
    Object.defineProperty(audio, "readyState", { configurable: true, value: 2 });
    await act(async () => {
      audio.dispatchEvent(new Event("loadedmetadata"));
    });

    const timeReadout = () => host.querySelector('[data-testid="practice-audio-time"]')!.textContent;
    const scrubber = () => host.querySelector<HTMLInputElement>('input[type="range"][aria-label="Seek audio"]')!;

    expect(timeReadout()).toBe("00:00/30:00");
    expect(Number(scrubber().max)).toBe(1800);

    // Click P4 (1032s = 17:12)
    const p4Btn = host.querySelector<HTMLButtonElement>('[data-testid="listening-part-jump-4"]')!;
    await act(async () => {
      p4Btn.click();
    });

    expect(onSelectPart).toHaveBeenCalledWith(4);
    expect(timeReadout()).toBe("17:12/30:00");
    expect(timeReadout()).not.toContain("/00:00");
    expect(Number(scrubber().max)).toBe(1800);
    expect(Number(scrubber().value)).toBe(1032);
    expect(p4Btn.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector('[data-testid="listening-part-jump-1"]')?.getAttribute("aria-pressed")).toBe("false");

    // Simulate remounting the player on Part 4 before the fresh <audio> fires loadedmetadata:
    // duration MUST remain preserved from mediaDurationCache instead of resetting to 00:00.
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => {
      root.render(
        React.createElement(ListeningAudio, {
          src: "blob:test-listening-full",
          strict: false,
          startSec: 1032,
          endSec: 1800,
          activePartNumber: 4,
          timestamps: TIMESTAMPS,
        }),
      );
    });

    expect(timeReadout()).toBe("17:12/30:00");
    expect(Number(scrubber().max)).toBe(1800);
    expect(Number(scrubber().value)).toBe(1032);
    expect(host.querySelector('[data-testid="listening-part-jump-4"]')?.getAttribute("aria-pressed")).toBe("true");
  });

  it("clamps out-of-range currentTime safely within [0, duration]", async () => {
    await act(async () => {
      root.render(
        React.createElement(ListeningAudio, {
          src: "blob:short-clip",
          strict: false,
          startSec: 0,
          knownDurationSec: 600,
          timestamps: [
            { partNumber: 1, startSec: 0 },
            { partNumber: 4, startSec: 1032 },
          ],
        }),
      );
    });

    const p4Btn = host.querySelector<HTMLButtonElement>('[data-testid="listening-part-jump-4"]')!;
    await act(async () => {
      p4Btn.click();
    });

    const scrubber = host.querySelector<HTMLInputElement>('input[type="range"][aria-label="Seek audio"]')!;
    const timeText = host.querySelector('[data-testid="practice-audio-time"]')!.textContent;
    expect(timeText).toBe("10:00/10:00");
    expect(Number(scrubber.value)).toBe(600);
  });
});

describe("3. Listening Exam Rules timer vs Start Listening Exam state machine", () => {
  it("keeps the countdown paused at full 30:00 while IDLE and starts ticking only after clicking Start Listening Exam", async () => {
    const startedAt = new Date("2026-11-13T10:00:00Z"); // 4m 01s before current fake time (10:04:01)
    const initialDeadline = new Date(startedAt.getTime() + 30 * 60_000).toISOString();

    hooks.exam = {
      id: "exam-l-strict",
      title: "IELTS Test 2",
      type: "ielts_academic",
      questionCount: 4,
      sections: [
        {
          id: "sec-listening",
          skill: "listening",
          title: "Listening",
          durationMinutes: 30,
          groups: [
            makeGroup({
              id: "g-p1",
              partNumber: 1,
              title: "Part 1",
              hasAudio: true,
              audioDurationSec: 1800,
              questions: [makeQuestion({ id: "lq1", number: 1, type: "short_answer", prompt: "Name: ____" })],
            }),
            makeGroup({
              id: "g-p2",
              partNumber: 2,
              title: "Part 2",
              hasAudio: true,
              questions: [makeQuestion({ id: "lq2", number: 2, type: "short_answer", prompt: "City: ____" })],
            }),
          ],
        },
      ],
    } as unknown as MockExamDetail;

    const attempt = {
      id: "att-l-exam",
      examId: "exam-l-strict",
      status: "in_progress",
      mode: "timed",
      flowMode: "single_skill",
      currentSkill: "listening",
      singleSection: "listening",
      isSingleSection: true,
      startedAt: startedAt.toISOString(),
      deadlineAt: initialDeadline,
      overallDeadlineAt: initialDeadline,
      sectionDeadlines: { listening: initialDeadline },
      serverTime: new Date("2026-11-13T10:04:01Z").toISOString(),
      specificationVersion: null,
      listeningSchedule: {},
      sections: hooks.exam.sections,
    } as unknown as MockAttemptDetail;

    hooks.post.mockImplementation(async (url?: string) => {
      if (url?.includes("/listening/")) {
        const now = new Date();
        const shifted = new Date(now.getTime() + 30 * 60_000).toISOString();
        return {
          startedAt: now.toISOString(),
          readingEndsAt: now.toISOString(),
          readingSeconds: 0,
          durationSec: 1800,
          serverTime: now.toISOString(),
          sectionDeadlines: { listening: shifted },
          overallDeadlineAt: shifted,
        };
      }
      return {};
    });

    await act(async () => {
      root.render(React.createElement(MockRunner, { attempt }));
    });
    await tick(100);

    const timer = () => host.querySelector('[role="timer"]')!;
    const startBtn = () => host.querySelector<HTMLButtonElement>('[data-testid="start-listening-exam"]');

    // Before clicking Start Listening Exam: prompt is shown and timer MUST stay paused at full 30:00 (not 25:59).
    expect(startBtn()).not.toBeNull();
    expect(host.textContent).toContain("Timer starts when you begin");
    expect(timer().textContent).toBe("30:00");
    expect(timer().getAttribute("data-timer-locked")).toBe("true");

    // Advance 60 seconds while still IDLE: timer MUST remain frozen at 30:00.
    await tick(60_000);
    expect(timer().textContent).toBe("30:00");
    expect(timer().getAttribute("data-timer-locked")).toBe("true");

    // Click Start Listening Exam -> hides pre-start prompt and begins counting down cleanly from 30:00.
    await act(async () => {
      startBtn()!.click();
    });
    await tick(0);

    expect(startBtn()).toBeNull();
    expect(host.textContent).not.toContain("Timer starts when you begin");
    expect(timer().getAttribute("data-timer-locked")).toBeNull();
    expect(hooks.post).toHaveBeenCalledWith("/mock/attempts/att-l-exam/listening/g-p1/start");
    expect(timer().textContent).toBe("30:00");

    await tick(5_000);
    expect(timer().textContent).toBe("29:55");
  });

  it("syncs P4 audio jump with Part 4 tab and preserves total duration in MockRunner Listening Practice", async () => {
    const timestamps: AudioTimestampItem[] = [
      { partNumber: 1, startSec: 0, endSec: 360, label: "Part 1" },
      { partNumber: 2, startSec: 360, endSec: 690, label: "Part 2" },
      { partNumber: 3, startSec: 690, endSec: 1032, label: "Part 3" },
      { partNumber: 4, startSec: 1032, endSec: 1800, label: "Part 4" },
    ];
    hooks.audioTimestamps = { audioUrl: "blob:shared-listening-test2", timestamps };
    hooks.exam = {
      id: "exam-l-practice-sync",
      title: "IELTS Test 2 Listening",
      type: "ielts_academic",
      questionCount: 4,
      listeningAudioUrl: "blob:shared-listening-test2",
      listeningTimestamps: timestamps,
      sections: [
        {
          id: "sec-l",
          skill: "listening",
          title: "Listening",
          durationMinutes: 30,
          groups: [1, 2, 3, 4].map((partNumber) =>
            makeGroup({
              id: `lp-${partNumber}`,
              partNumber,
              title: `Part ${partNumber}`,
              hasAudio: false,
              audioDurationSec: 1800,
              questions: [
                makeQuestion({
                  id: `lpq-${partNumber}`,
                  number: partNumber,
                  type: "table_completion",
                  prompt: `Part ${partNumber} blank ____`,
                }),
              ],
            }),
          ),
        },
      ],
    } as unknown as MockExamDetail;

    const attempt = {
      id: "att-l-practice-sync",
      examId: "exam-l-practice-sync",
      status: "in_progress",
      mode: "practice",
      flowMode: "single_skill",
      currentSkill: "listening",
      singleSection: "listening",
      isSingleSection: true,
      practiceScope: { skills: ["listening"], questionIds: ["lpq-1", "lpq-2", "lpq-3", "lpq-4"] },
      deadlineAt: null,
      serverTime: new Date().toISOString(),
      specificationVersion: null,
      sections: hooks.exam.sections,
    } as unknown as MockAttemptDetail;

    await act(async () => {
      root.render(React.createElement(MockRunner, { attempt }));
    });
    await tick(50);

    const p4Jump = host.querySelector<HTMLButtonElement>('[data-testid="listening-part-jump-4"]')!;
    expect(p4Jump).not.toBeNull();
    await act(async () => p4Jump.click());
    await tick(50);

    // Part 4 tab is now selected, Part 4 question is shown, and duration is preserved (17:12/30:00, never /00:00).
    const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs[3]?.getAttribute("aria-selected")).toBe("true");
    expect(host.querySelector("#q-lpq-4")).not.toBeNull();
    expect(host.querySelector('[data-testid="practice-audio-time"]')?.textContent).toBe("17:12/30:00");
    const scrubber = host.querySelector<HTMLInputElement>('input[type="range"][aria-label="Seek audio"]')!;
    expect(Number(scrubber.value)).toBe(1032);
    expect(Number(scrubber.max)).toBe(1800);
  });
});

describe("4 & 5. Reading & Listening MCQ/Input/Matching counters, state & Exam Rules audit", () => {
  it("updates Reading part & total counters immediately across Matching A-J, TFNG, YNNG, Summary Completion, and MCQ", async () => {
    const letterBank = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"];
    const headings = ["i  Early canals", "ii  Modern bridges", "iii  Coastal ports"];

    hooks.exam = {
      id: "exam-reading-audit",
      title: "IELTS Reading Test 2",
      type: "ielts_academic",
      questionCount: 6,
      sections: [
        {
          id: "sec-reading",
          skill: "reading",
          title: "Reading",
          durationMinutes: 60,
          groups: [
            makeGroup({
              id: "rg-1",
              partNumber: 1,
              title: "Passage 1 — Bridges",
              passageText: "A Early stone arches spanned rivers.\n\nB Suspension cables followed later.",
              contentLayout: "matching",
              optionsReusable: true,
              questions: [
                makeQuestion({
                  id: "r1",
                  number: 1,
                  type: "matching",
                  prompt: "Reference to river arches",
                  options: letterBank,
                }),
              ],
            }),
            makeGroup({
              id: "rg-2",
              partNumber: 1,
              title: "Passage 1 — Bridges",
              passageText: "A Early stone arches spanned rivers.\n\nB Suspension cables followed later.",
              contentLayout: "headings",
              optionsReusable: false,
              questions: [
                makeQuestion({
                  id: "r2",
                  number: 2,
                  type: "matching_headings",
                  prompt: "Paragraph A",
                  options: headings,
                }),
              ],
            }),
            makeGroup({
              id: "rg-3",
              partNumber: 1,
              title: "Passage 1 — Bridges",
              passageText: "A Early stone arches spanned rivers.\n\nB Suspension cables followed later.",
              questions: [
                makeQuestion({
                  id: "r3",
                  number: 3,
                  type: "true_false_notgiven",
                  prompt: "Stone arches came before suspension cables.",
                  options: ["TRUE", "FALSE", "NOT GIVEN"],
                }),
                makeQuestion({
                  id: "r4",
                  number: 4,
                  type: "yes_no_notgiven",
                  prompt: "The writer prefers suspension bridges.",
                  options: ["YES", "NO", "NOT GIVEN"],
                }),
              ],
            }),
            makeGroup({
              id: "rg-4",
              partNumber: 1,
              title: "Passage 1 — Bridges",
              passageText: "A Early stone arches spanned rivers.\n\nB Suspension cables followed later.",
              contentLayout: "summary",
              contentHtml: '<p>Engineers used <span data-gap="5"></span> to hold the roadway.</p>',
              questions: [
                makeQuestion({
                  id: "r5",
                  number: 5,
                  type: "summary_completion",
                  prompt: "",
                }),
              ],
            }),
            makeGroup({
              id: "rg-5",
              partNumber: 1,
              title: "Passage 1 — Bridges",
              passageText: "A Early stone arches spanned rivers.\n\nB Suspension cables followed later.",
              questions: [
                makeQuestion({
                  id: "r6",
                  number: 6,
                  type: "multiple_choice",
                  prompt: "What is the main topic?",
                  options: ["A. Bridges", "B. Trains", "C. Ships"],
                }),
              ],
            }),
          ],
        },
      ],
    } as unknown as MockExamDetail;

    const attempt = {
      id: "att-reading-practice",
      examId: "exam-reading-audit",
      status: "in_progress",
      mode: "practice",
      flowMode: "single_skill",
      currentSkill: "reading",
      singleSection: "reading",
      isSingleSection: true,
      practiceScope: { skills: ["reading"], questionIds: ["r1", "r2", "r3", "r4", "r5", "r6"] },
      deadlineAt: null,
      serverTime: new Date().toISOString(),
      specificationVersion: null,
      sections: hooks.exam.sections,
    } as unknown as MockAttemptDetail;

    await act(async () => {
      root.render(React.createElement(MockRunner, { attempt }));
    });
    await tick(50);

    // Every single question (6/6) gets exactly one Show answer button inside its own row (zero duplicates).
    expect(host.querySelectorAll("button[data-reveal-question]")).toHaveLength(6);

    // 1. Matching Information A-J: click "J"
    const matchJ = host.querySelector<HTMLButtonElement>('[data-testid="matching-opt-r1-J"]')!;
    expect(matchJ).not.toBeNull();
    await act(async () => matchJ.click());
    expect(matchJ.getAttribute("aria-pressed")).toBe("true");
    expect(matchJ.className).toContain("bg-brand");
    expect(host.textContent).toContain("1/6");

    // 2. Matching Headings: click heading ii -> click slot r2
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="heading-pill-1"]')!.click();
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="heading-slot-r2"]')!.click();
    });
    expect(host.textContent).toContain("2/6");

    // 3. TFNG: click TRUE
    const tfngTrue = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-testid="tfng-options-r3"] button')).find(
      (b) => b.textContent?.trim() === "TRUE",
    )!;
    await act(async () => tfngTrue.click());
    expect(tfngTrue.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain("3/6");

    // 4. YNNG: click NOT GIVEN
    const ynngNg = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-testid="tfng-options-r4"] button')).find(
      (b) => b.textContent?.trim() === "NOT GIVEN",
    )!;
    await act(async () => ynngNg.click());
    expect(ynngNg.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain("4/6");

    // 5. Summary Completion gap input
    const gapInput = host.querySelector<HTMLInputElement>("#q-r5 input")!;
    await act(async () => setInputValue(gapInput, "cables"));
    expect(host.textContent).toContain("5/6");

    // 6. MCQ option A
    const mcqA = host.querySelector<HTMLButtonElement>('[data-testid="mcq-opt-r6-A"]')!;
    await act(async () => mcqA.click());
    expect(mcqA.getAttribute("aria-checked")).toBe("true");
    expect(mcqA.className).toContain("bg-brand");
    expect(host.textContent).toContain("6/6");

    // Flush autosave and verify all 6 answers are queued & sent cleanly
    await tick(1600);
    expect(hooks.save).toHaveBeenCalled();
    const sent = (hooks.save.mock.calls[0] as unknown as [Array<{ questionId: string; response: string }>])[0];
    expect(sent.map((item) => item.questionId).sort()).toEqual(["r1", "r2", "r3", "r4", "r5", "r6"]);
  });

  it("allows draggable Matching Headings pills in Reading Exam Rules (strict mode) and resolves numeral-only reloaded answers", async () => {
    const headings = ["i  Early canals", "ii  Modern bridges", "iii  Coastal ports"];
    const group = normalizeIeltsGroup(
      makeGroup({
        id: "mh-reload",
        contentLayout: "headings",
        optionsReusable: false,
        questions: [
          makeQuestion({ id: "h1", number: 14, type: "matching_headings", prompt: "Paragraph A", options: headings }),
          makeQuestion({ id: "h2", number: 15, type: "matching_headings", prompt: "Paragraph B", options: headings }),
        ],
      }),
      "reading",
    );

    const onAnswer = vi.fn();
    await act(async () => {
      root.render(
        React.createElement(MatchingHeadingsGroup, {
          group,
          skill: "reading",
          attemptId: "att-mh",
          answers: { h1: "ii" }, // numeral-only saved value from reload
          onAnswer,
          audioSet: new Set<string>(),
          timed: true,
        }),
      );
    });

    // Reloaded "ii" resolves to the full heading entry and marks pill-1 as used
    expect(host.querySelector('[data-testid="heading-slot-h1"]')?.textContent).toContain("Modern bridges");
    expect(host.querySelector('[data-testid="heading-pill-1"]')?.getAttribute("data-used")).toBe("true");

    // Clicking already-used pill-1 cannot assign it to h2 when optionsReusable === false
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="heading-slot-h2"]')!.click();
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="heading-pill-1"]')!.click();
    });
    expect(onAnswer).not.toHaveBeenCalled();
  });
});
