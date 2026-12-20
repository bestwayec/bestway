// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import type { MockAttemptDetail, MockExamDetail } from "@/lib/types";

const hooks = vi.hoisted(() => ({
  save: vi.fn(async () => ({ saved: 0, receipts: {} })),
  submit: vi.fn(async () => ({ status: "completed" })),
  other: vi.fn(async () => ({})),
  get: vi.fn(async () => ({})),
  put: vi.fn(async () => ({ saved: true })),
  exam: undefined as MockExamDetail | undefined,
}));
vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) => {
    const messages = en as unknown as Record<string, any>;
    const template: string = namespace.split(".").reduce((node, part) => node?.[part], messages)?.[key] ?? key;
    return template.replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? ""));
  },
}));
vi.mock("@/hooks/use-mock", () => ({
  useMockExam: () => ({ data: hooks.exam, isLoading: false, isError: false }),
  useAudioTimestamps: () => ({ data: null }),
  useBulkMockAnswers: () => ({ isPending: false, mutate: vi.fn(), mutateAsync: hooks.save }),
  useSubmitMock: () => ({ isPending: false, mutateAsync: hooks.submit }),
  useAdvanceMockSection: () => ({ isPending: false, mutateAsync: hooks.other }),
  useFlagMockCheat: () => ({ mutate: hooks.other }),
  useReportLiveRoomProgress: () => ({ isPending: false, mutate: hooks.other }),
  useUploadMockSpeaking: () => ({ isPending: false, mutate: hooks.other }),
}));
vi.mock("@/lib/durable-recordings", () => ({ hasPendingRecordings: async () => false, hasActiveRecording: () => false }));
vi.mock("@/lib/api-client", async (original) => ({
  ...(await original<typeof import("@/lib/api-client")>()),
  api: { get: hooks.get, post: vi.fn(async () => ({})), put: hooks.put, patch: vi.fn(), delete: vi.fn() },
}));
import { MockRunner } from "./mock-runner";

const RANGES: Array<[number, number, number]> = [
  [1, 1, 4],
  [1, 5, 7],
  [1, 8, 10],
  [2, 11, 16],
  [2, 17, 20],
  [3, 21, 30],
  [4, 31, 40],
];

function listeningGroups() {
  return RANGES.map(([partNumber, from, to], index) => {
    if (partNumber === 2 && from === 11) {
      return {
        id: `part-${partNumber}-group-${index}`,
        title: `Questions ${from}-${to}`,
        partNumber,
        contentLayout: "speakers",
        questions: Array.from({ length: to - from + 1 }, (_, offset) => {
          const n = from + offset;
          return n <= 15
            ? {
                id: `q${n}`, number: n, type: "matching", prompt: `Question ${n}`,
                options: ["A  closed", "B  open", "C  repairs", "D  fee"], points: 1,
              }
            : {
                id: `q${n}`, number: n, type: "multiple_choice", prompt: `Question ${n}`,
                options: ["A. option one", "B. option two", "C. option three"], points: 1,
              };
        }),
      };
    }
    return {
      id: `part-${partNumber}-group-${index}`,
      title: `Questions ${from}-${to}`,
      partNumber,
      contentLayout: "notes",
      questions: Array.from({ length: to - from + 1 }, (_, offset) => {
        const n = from + offset;
        return { id: `q${n}`, number: n, type: "short_answer", prompt: `Question ${n}`, options: [], points: 1 };
      }),
    };
  });
}

let host: HTMLDivElement;
let root: Root;
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

async function mountListening() {
  const groups = listeningGroups();
  hooks.exam = {
    id: "exam-listening",
    title: "IELTS Listening",
    type: "ielts_academic",
    questionCount: 40,
    sections: [{ id: "listening", skill: "listening", title: "Listening", durationMinutes: 30, groups }],
  } as unknown as MockExamDetail;
  const questionIds = groups.flatMap((group) => group.questions.map((q) => q.id));
  const attempt = {
    id: "att-practice",
    examId: "exam-listening",
    mode: "practice",
    flowMode: "single_skill",
    currentSkill: "listening",
    singleSection: "listening",
    isSingleSection: true,
    practiceScope: { skills: ["listening"], questionIds },
    deadlineAt: null,
    serverTime: new Date().toISOString(),
    specificationVersion: null,
    sections: hooks.exam.sections,
  } as unknown as MockAttemptDetail;
  await act(async () => root.render(React.createElement(MockRunner, { attempt })));
  await tick(50);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-13T10:00:00Z"));
  localStorage.clear();
  sessionStorage.clear();
  Element.prototype.scrollIntoView = () => {};
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("Listening practice MCQ", () => {
  it("selects an MCQ option, increments counters, and saves the answer", async () => {
    await mountListening();
    const tabs = [...host.querySelectorAll('[role="tab"]')];
    await act(async () => (tabs[1] as HTMLButtonElement).click());
    const btn = host.querySelector('[data-testid="mcq-opt-q16-A"]') as HTMLButtonElement;
    expect(btn).not.toBeNull();
    await act(async () => btn.click());
    expect(btn.getAttribute("aria-checked")).toBe("true");
    expect(btn.className).toContain("bg-brand ");
    expect(btn.className).toContain("text-brand-fg");
    expect(host.textContent).toContain("1/40");
    expect(tabs[1].getAttribute("aria-label")).toContain("1/10");
    await tick(1600);
    expect(hooks.save).toHaveBeenCalled();
    const payload = (hooks.save.mock.calls[0] as unknown as [Array<{ questionId: string; response: string }>])?.[0];
    expect(payload).toEqual(expect.arrayContaining([expect.objectContaining({ questionId: "q16", response: "A. option one" })]));
  });

  it("still selects an option when a previous text selection is active", async () => {
    await mountListening();
    const tabs = [...host.querySelectorAll('[role="tab"]')];
    await act(async () => (tabs[1] as HTMLButtonElement).click());
    const btn = host.querySelector('[data-testid="mcq-opt-q16-B"]') as HTMLButtonElement;
    expect(btn).not.toBeNull();
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(host.querySelector('[data-testid="group-instructions"]') ?? host);
    selection?.removeAllRanges();
    selection?.addRange(range);
    await act(async () => btn.click());
    expect(btn.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain("1/40");
    expect(tabs[1].getAttribute("aria-label")).toContain("1/10");
  });
});
