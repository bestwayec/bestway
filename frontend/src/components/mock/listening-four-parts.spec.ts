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
  return RANGES.map(([partNumber, from, to], index) => ({
    id: `part-${partNumber}-group-${index}`,
    title: `Questions ${from}-${to}`,
    partNumber,
    contentLayout: "notes",
    questions: Array.from({ length: to - from + 1 }, (_, offset) => {
      const n = from + offset;
      return { id: `q${n}`, number: n, type: "short_answer", prompt: `Question ${n}`, options: [], points: 1 };
    }),
  }));
}

let host: HTMLDivElement;
let root: Root;
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

async function mountListening(mode: "practice" | "timed") {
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
    id: `att-${mode}`,
    examId: "exam-listening",
    mode,
    flowMode: "single_skill",
    currentSkill: "listening",
    singleSection: "listening",
    isSingleSection: true,
    practiceScope: { skills: ["listening"], questionIds },
    deadlineAt: mode === "timed" ? new Date(Date.now() + 30 * 60_000).toISOString() : null,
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

describe("IELTS Listening multi-group four-part rendering", () => {
  it("keeps every authored question across all four parts in practice scope", async () => {
    await mountListening("practice");
    const tabs = [...host.querySelectorAll('[role="tab"]')];
    expect(tabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "Questions 1-4: 0/10",
      "Questions 11-16: 0/10",
      "Questions 21-30: 0/10",
      "Questions 31-40: 0/10",
    ]);
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "Part 10/10",
      "Part 20/10",
      "Part 30/10",
      "Part 40/10",
    ]);
    expect(host.textContent).toContain("0/40");
    expect(host.querySelector('[id="q-q1"]')).not.toBeNull();
    expect(host.querySelector('[id="q-q10"]')).not.toBeNull();
    await act(async () => (tabs[2] as HTMLButtonElement).click());
    expect(host.querySelector('[id="q-q21"]')).not.toBeNull();
    expect(host.querySelector('[id="q-q30"]')).not.toBeNull();
  });

  it("shows all four part tabs in the timed listening exam", async () => {
    await mountListening("timed");
    const tabs = [...host.querySelectorAll('[role="tab"]')];
    expect(tabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "Questions 1-4: 0/10",
      "Questions 11-16: 0/10",
      "Questions 21-30: 0/10",
      "Questions 31-40: 0/10",
    ]);
    expect(tabs).toHaveLength(4);
  });
});
