// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import type { AudioTimestampItem, MockAttemptDetail, MockExamDetail, MockGroup } from "@/lib/types";

const mockRouterPush = vi.fn();
const hooks = vi.hoisted(() => ({
  exam: undefined as MockExamDetail | undefined,
  audioTimestamps: null as { audioUrl?: string | null; timestamps?: AudioTimestampItem[] } | null,
}));

vi.mock("next-intl", () => ({
  useTranslations: (ns?: string) => {
    const base = ns
      ? ns.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), en)
      : en;
    const lookup = (path: string) =>
      path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), base);
    const fn = (key: string, values?: Record<string, unknown>) => {
      const value = lookup(key);
      if (typeof value !== "string") return key;
      return value.replace(/\{(\w+)\}/g, (_, k: string) => String(values?.[k] ?? k));
    };
    return Object.assign(fn, { has: (key: string) => typeof lookup(key) === "string" });
  },
}));

vi.mock("@/i18n/navigation", () => ({
  useRouter: () => ({ push: mockRouterPush, replace: vi.fn() }),
  Link: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) =>
    React.createElement("a", { href, ...props }, children),
}));

vi.mock("@/hooks/use-mock", () => ({
  useMockExam: () => ({ data: hooks.exam, isLoading: false, isError: false }),
  useAudioTimestamps: () => ({ data: hooks.audioTimestamps }),
  useBulkMockAnswers: () => ({ isPending: false, mutate: vi.fn(), mutateAsync: vi.fn(async () => ({ saved: 1, receipts: {} })) }),
  useSubmitMock: () => ({ isPending: false, mutateAsync: vi.fn(async () => ({ status: "completed" })) }),
  useAdvanceMockSection: () => ({ isPending: false, mutateAsync: vi.fn(async () => ({})) }),
  useFlagMockCheat: () => ({ mutate: vi.fn() }),
  useReportLiveRoomProgress: () => ({ isPending: false, mutate: vi.fn() }),
  useUploadMockSpeaking: () => ({ isPending: false, mutate: vi.fn() }),
}));

vi.mock("@/lib/durable-recordings", () => ({
  hasPendingRecordings: async () => false,
  hasActiveRecording: () => false,
}));

vi.mock("@/lib/api-client", async (original) => ({
  ...(await original<typeof import("@/lib/api-client")>()),
  api: {
    get: vi.fn(async () => ({})),
    post: vi.fn(async () => ({})),
    put: vi.fn(async () => ({ saved: true })),
    patch: vi.fn(async () => ({})),
    delete: vi.fn(async () => ({})),
  },
}));

import { formatAudioscriptBlocks } from "./exam-group-block";
import { MockRunner } from "./mock-runner";

function makeListeningPracticeAttempt(): { attempt: MockAttemptDetail; exam: MockExamDetail } {
  const part1Groups = [
    {
      id: "l-p1-g1",
      partNumber: 1,
      title: "Questions 1-4",
      instructions: "Complete the table below. Write ONE WORD AND/OR A NUMBER for each answer.",
      sortOrder: 1,
      hasAudio: true,
      audioScript: [
        "RECEPTIONIST: Good morning, Westside Community Centre. How can I help you today?",
        "CALLER: Hi, I would like to sign up for the weekend ceramics workshop.",
        "",
        "RECEPTIONIST: Certainly. Let me take down a few details first.",
        "CALLER: Sure, my surname is Harrison and I prefer the Saturday morning class.",
      ].join("\n"),
      questions: [1, 2, 3, 4].map((n) => ({
        id: `q${n}`,
        number: n,
        displayNumber: n,
        sortOrder: n,
        points: 1,
        wordLimit: null,
        type: "table_completion",
        prompt: `Field ${n}: _______`,
        options: [],
      })),
    },
    {
      id: "l-p1-g2",
      partNumber: 1,
      title: "Questions 5-10",
      instructions: "Complete the notes below. Write ONE WORD ONLY for each answer.",
      sortOrder: 2,
      hasAudio: false,
      questions: [5, 6, 7, 8, 9, 10].map((n) => ({
        id: `q${n}`,
        number: n,
        displayNumber: n,
        sortOrder: n,
        points: 1,
        wordLimit: null,
        type: "summary_completion",
        prompt: `Note item ${n} requires _______ before arrival.`,
        options: [],
      })),
    },
  ] as unknown as MockGroup[];

  const exam = {
    id: "exam-test-2",
    title: "IELTS Listening Test 2",
    type: "ielts_academic",
    contentVersion: 1,
    sections: [
      {
        id: "sec-listening",
        skill: "listening",
        title: "Listening",
        order: 1,
        durationMin: 30,
        groups: part1Groups,
      },
    ],
  } as unknown as MockExamDetail;

  const attempt = {
    id: "att-listening-scroll",
    examId: "exam-test-2",
    studentId: "stu-1",
    status: "in_progress",
    mode: "practice",
    currentSkill: "listening",
    startedAt: "2026-12-20T09:00:00Z",
    answers: [],
    exam,
    sections: exam.sections,
  } as unknown as MockAttemptDetail;

  return { attempt, exam };
}

function makeReadingAttempt(): { attempt: MockAttemptDetail; exam: MockExamDetail } {
  const groups = [
    {
      id: "r-p1-g1",
      partNumber: 1,
      title: "Passage 1: Urban Forests",
      passageText: "Paragraph A\nUrban forests cool city streets.\n\nParagraph B\nNative trees support birds.",
      instructions: "Do the following statements agree with the information given in Passage 1?",
      sortOrder: 1,
      questions: [1, 2, 3, 4].map((n) => ({
        id: `rq${n}`,
        number: n,
        displayNumber: n,
        sortOrder: n,
        points: 1,
        wordLimit: null,
        type: "true_false_notgiven",
        prompt: `Statement ${n} about urban forests.`,
        options: ["TRUE", "FALSE", "NOT GIVEN"],
      })),
    },
    {
      id: "r-p2-g1",
      partNumber: 2,
      title: "Passage 2: Deep Sea Vents",
      passageText: "Paragraph A\nHydrothermal vents sustain unique ecosystems.\n\nParagraph B\nMinerals precipitate rapidly.",
      instructions: "Complete the summary below.",
      sortOrder: 2,
      questions: [14, 15, 16, 17, 18, 19, 20].map((n) => ({
        id: `rq${n}`,
        number: n,
        displayNumber: n,
        sortOrder: n,
        points: 1,
        wordLimit: null,
        type: "summary_completion",
        prompt: `Deep sea detail ${n} involves _______ minerals.`,
        options: [],
      })),
    },
  ] as unknown as MockGroup[];

  const exam = {
    id: "exam-reading-2",
    title: "IELTS Reading Test 2",
    type: "ielts_academic",
    contentVersion: 1,
    sections: [
      {
        id: "sec-reading",
        skill: "reading",
        title: "Reading",
        order: 1,
        durationMin: 60,
        groups,
      },
    ],
  } as unknown as MockExamDetail;

  const attempt = {
    id: "att-reading-scroll",
    examId: "exam-reading-2",
    studentId: "stu-1",
    status: "in_progress",
    mode: "practice",
    currentSkill: "reading",
    startedAt: "2026-12-20T09:00:00Z",
    answers: [],
    exam,
    sections: exam.sections,
  } as unknown as MockAttemptDetail;

  return { attempt, exam };
}

let host: HTMLDivElement | null = null;
let root: Root | null = null;
let rafQueue: FrameRequestCallback[] = [];

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  hooks.exam = undefined;
  hooks.audioTimestamps = null;
  rafQueue = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    rafQueue.push(cb);
    return rafQueue.length;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  Element.prototype.scrollIntoView = vi.fn();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
  }
  host?.remove();
  host = null;
  root = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function flushRafs() {
  let guard = 0;
  while (rafQueue.length > 0 && guard < 10) {
    const batch = rafQueue.splice(0, rafQueue.length);
    for (const cb of batch) cb(performance.now());
    guard += 1;
  }
}

describe("Audioscript formatter", () => {
  it("formats speaker turns and paragraphs cleanly without losing content", () => {
    const blocks = formatAudioscriptBlocks(
      "RECEPTIONIST: Welcome to the library.\nPlease take a seat.\n\nCALLER: Thank you very much.\n\nNarrator note at the end.",
    );
    expect(blocks).toEqual([
      { speaker: "RECEPTIONIST", text: "Welcome to the library. Please take a seat." },
      { speaker: "CALLER", text: "Thank you very much." },
      { speaker: null, text: "Narrator note at the end." },
    ]);
  });
});

describe("Listening & Reading bottom-bar scroll sync and Audioscript split-pane", () => {
  it("scrolls Listening multi-group questions to Q9 both without and with Audioscript split-pane open", async () => {
    const { attempt, exam } = makeListeningPracticeAttempt();
    hooks.exam = exam;
    hooks.audioTimestamps = {
      audioUrl: "/api/audio/test2.mp3",
      timestamps: [{ partNumber: 1, label: "Part 1", startSec: 0, endSec: 300 }],
    };
    await act(async () => {
      root!.render(React.createElement(MockRunner, { attempt }));
    });

    const getScrollPane = () => host!.querySelector<HTMLElement>('[data-testid="listening-questions-pane"]')!;
    const paneBefore = getScrollPane();
    expect(paneBefore).not.toBeNull();
    expect(paneBefore.hasAttribute("data-scroll-panel")).toBe(true);
    // Both Part 1 groups (Q1-4 and Q5-10) live inside the unified scrollable questions pane
    expect(paneBefore.querySelector("#q-q1")).not.toBeNull();
    expect(paneBefore.querySelector("#q-q9")).not.toBeNull();

    const scrollToBefore = vi.fn();
    Object.defineProperty(paneBefore, "scrollHeight", { value: 1800, configurable: true });
    Object.defineProperty(paneBefore, "clientHeight", { value: 520, configurable: true });
    paneBefore.scrollTo = scrollToBefore;
    paneBefore.getBoundingClientRect = () => ({ top: 120, bottom: 640, left: 0, right: 900, width: 900, height: 520, x: 0, y: 120, toJSON: () => {} });
    const q9Before = paneBefore.querySelector<HTMLElement>("#q-q9")!;
    q9Before.getBoundingClientRect = () => ({ top: 1020, bottom: 1080, left: 0, right: 900, width: 900, height: 60, x: 0, y: 1020, toJSON: () => {} });

    const btn9 = host!.querySelector<HTMLButtonElement>('button[data-qid="q9"]')!;
    expect(btn9).not.toBeNull();
    await act(async () => {
      btn9.click();
      flushRafs();
    });

    expect(btn9.getAttribute("data-active")).toBe("true");
    expect(scrollToBefore).toHaveBeenCalledTimes(1);
    expect(scrollToBefore.mock.calls[0][0].top).toBeGreaterThan(500);

    // Now open the Audioscript split-pane
    const scriptToggle = host!.querySelector<HTMLButtonElement>('[data-testid="practice-audioscript-toggle"]')!;
    expect(scriptToggle).not.toBeNull();
    await act(async () => {
      scriptToggle.click();
      flushRafs();
    });

    const split = host!.querySelector<HTMLElement>('[data-testid="practice-audioscript-split"]')!;
    const scriptPane = host!.querySelector<HTMLElement>('[data-testid="practice-audioscript-pane"]')!;
    const scriptScroll = host!.querySelector<HTMLElement>('[data-testid="practice-audioscript-scroll"]')!;
    const paneAfter = getScrollPane();

    expect(split).not.toBeNull();
    expect(split.className).toContain("lg:grid-rows-[minmax(0,1fr)]");
    expect(scriptPane).not.toBeNull();
    expect(scriptScroll.textContent).toContain("RECEPTIONIST:");
    expect(scriptScroll.textContent).toContain("CALLER:");
    // Multi-group questions (Q1-4 and Q5-10) sit BESIDE the audioscript, not below an empty header
    expect(split.contains(paneAfter)).toBe(true);
    expect(paneAfter.querySelector("#q-q1")).not.toBeNull();
    expect(paneAfter.querySelector("#q-q9")).not.toBeNull();

    const scrollToAfter = vi.fn();
    Object.defineProperty(paneAfter, "scrollHeight", { value: 2100, configurable: true });
    Object.defineProperty(paneAfter, "clientHeight", { value: 520, configurable: true });
    paneAfter.scrollTo = scrollToAfter;
    paneAfter.getBoundingClientRect = () => ({ top: 120, bottom: 640, left: 360, right: 1200, width: 840, height: 520, x: 360, y: 120, toJSON: () => {} });
    const q9After = paneAfter.querySelector<HTMLElement>("#q-q9")!;
    q9After.getBoundingClientRect = () => ({ top: 1180, bottom: 1240, left: 360, right: 1200, width: 840, height: 60, x: 360, y: 1180, toJSON: () => {} });

    await act(async () => {
      host!.querySelector<HTMLButtonElement>('button[data-qid="q9"]')!.click();
      flushRafs();
    });

    expect(scrollToAfter).toHaveBeenCalledTimes(1);
    expect(scrollToAfter.mock.calls[0][0].top).toBeGreaterThan(600);
  });

  it("switches to Reading Passage 2 and scrolls the right-hand question pane directly to Q20", async () => {
    const { attempt, exam } = makeReadingAttempt();
    hooks.exam = exam;
    await act(async () => {
      root!.render(React.createElement(MockRunner, { attempt }));
    });

    // Switch to Passage 2 via the bottom Passage 2 tab
    const passageTabs = Array.from(host!.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(passageTabs.length).toBe(2);
    await act(async () => {
      passageTabs[1].click();
      flushRafs();
    });

    const readingQuestionsPane = host!.querySelector<HTMLElement>('[data-testid="reading-task-groups"]')!;
    const readingPassagePane = host!.querySelector<HTMLElement>('[data-testid="reading-passage-pane"]')!;
    expect(readingQuestionsPane).not.toBeNull();
    expect(readingQuestionsPane.hasAttribute("data-scroll-panel")).toBe(true);
    expect(readingPassagePane.textContent).toContain("Deep Sea Vents");

    const rightScrollTo = vi.fn();
    const leftScrollTo = vi.fn();
    Object.defineProperty(readingQuestionsPane, "scrollHeight", { value: 1900, configurable: true });
    Object.defineProperty(readingQuestionsPane, "clientHeight", { value: 540, configurable: true });
    readingQuestionsPane.scrollTo = rightScrollTo;
    readingPassagePane.scrollTo = leftScrollTo;
    readingQuestionsPane.getBoundingClientRect = () => ({ top: 100, bottom: 640, left: 600, right: 1200, width: 600, height: 540, x: 600, y: 100, toJSON: () => {} });

    const q20 = readingQuestionsPane.querySelector<HTMLElement>("#q-rq20")!;
    expect(q20).not.toBeNull();
    q20.getBoundingClientRect = () => ({ top: 1120, bottom: 1180, left: 600, right: 1200, width: 600, height: 60, x: 600, y: 1120, toJSON: () => {} });

    const btn20 = host!.querySelector<HTMLButtonElement>('button[data-qid="rq20"]')!;
    expect(btn20).not.toBeNull();
    await act(async () => {
      btn20.click();
      flushRafs();
    });

    expect(btn20.getAttribute("data-active")).toBe("true");
    expect(rightScrollTo).toHaveBeenCalledTimes(1);
    expect(rightScrollTo.mock.calls[0][0].top).toBeGreaterThan(600);
    expect(leftScrollTo).not.toHaveBeenCalled();
  });
});
