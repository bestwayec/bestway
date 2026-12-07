// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import { DEFAULT_EXAM_SETTINGS, saveExamSettings } from "@/lib/exam-settings";
import type { MockAttemptDetail, MockAttemptQuestion } from "@/lib/types";

vi.mock("next-intl", () => ({
  useTranslations:
    (namespace: string) =>
    (key: string, values?: Record<string, string | number>) => {
      const source = namespace === "mock" ? en.mock : en.common;
      const found =
        key.split(".").reduce<unknown>(
          (value, field) =>
            value && typeof value === "object"
              ? (value as Record<string, unknown>)[field]
              : undefined,
          source,
        ) ?? key;
      return typeof found === "string" && values
        ? found.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? `{${name}}`))
        : found;
    },
}));
vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, ...props }: React.ComponentProps<"a">) => React.createElement("a", props, children),
}));
vi.mock("@/hooks/use-me", () => ({ useMe: () => ({ data: { user: { role: "student" } } }) }));
vi.mock("@/hooks/use-mock", () => {
  const useMutation = () => ({ isPending: false, mutate: vi.fn() });
  return Object.fromEntries(
    [
      "useGradeMock",
      "useDeleteMockAttempt",
      "useExtendMockDeadline",
      "useForceSubmitMock",
      "useReopenMock",
    ].map((name) => [name, useMutation]),
  );
});
vi.mock("./assessment-panel", () => ({ AssessmentPanel: () => null }));
vi.mock("./type-accuracy-card", () => ({ TypeAccuracyCard: () => null, familyRows: () => [] }));
vi.mock("./result-overview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./result-overview")>()),
  NextSteps: () => null,
  BandTrend: () => null,
}));

import { MockResultView } from "./mock-result-view";

function makeReadingQuestions(correctCount: number, totalCount = 40): MockAttemptQuestion[] {
  return Array.from({ length: totalCount }, (_, i) => ({
    id: `q-${i + 1}`,
    number: i + 1,
    displayNumber: i + 1,
    type: "short_answer",
    prompt: `Question ${i + 1}`,
    options: null,
    points: 1,
    wordLimit: 2,
    response: i < correctCount ? "ans" : "wrong",
    hasAudio: false,
    audioUrl: null,
    score: i < correctCount ? 1 : 0,
    isCorrect: i < correctCount,
    isGraded: true,
    feedback: null,
  }));
}

function makeIeltsSectionPractice(correct = 10): MockAttemptDetail {
  return {
    id: "att-ielts-sec",
    examId: "ex-1",
    studentId: "stu-1",
    examTitle: "IELTS Academic Reading Practice",
    examType: "ielts_academic",
    gradingSystem: "ielts",
    status: "completed",
    mode: "timed",
    flowMode: "partial_practice",
    currentSkill: "reading",
    sectionDeadlines: null,
    overallDeadlineAt: null,
    deadlineAt: null,
    rawScores: { reading: { score: correct, max: 40 } },
    sectionBands: { reading: 4.0 },
    overallBand: null,
    cefrLevel: null,
    antiCheatCount: 0,
    startedAt: "2026-12-07T09:00:00Z",
    submittedAt: "2026-12-07T09:40:00Z",
    finishedAt: "2026-12-07T09:40:00Z",
    annotations: [],
    sections: [
      {
        id: "sec-reading",
        skill: "reading",
        title: "Reading",
        durationMinutes: 60,
        instructions: null,
        score: correct,
        max: 40,
        correct,
        total: 40,
        band: 4.0,
        bandScore: 4.0,
        bandBelowRange: false,
        groups: [
          {
            id: "g1",
            title: "Passage 1",
            instructions: null,
            passageText: "Passage",
            hasAudio: false,
            questions: makeReadingQuestions(correct, 40),
          },
        ],
      },
    ],
  };
}

describe("Phase 5 IELTS Band vs Multilevel CEFR separation and Result theme persistence", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
  });

  it("shows IELTS Band 4.0 + raw 10/40 on IELTS section practice with zero CEFR labels", () => {
    const html = renderToStaticMarkup(
      React.createElement(MockResultView, { attempt: makeIeltsSectionPractice(10) }),
    );
    expect(html).toContain("Band 4.0");
    expect(html).toContain("10/40 correct");
    expect(html).toContain(en.mock.resultView.partialNoteIelts);
    expect(html).not.toContain("CEFR");
    expect(html).not.toContain("CEFR level");
  });

  it("shows Overall Band on full IELTS mocks without CEFR badges while Multilevel displays CEFR", () => {
    const ieltsFull: MockAttemptDetail = {
      ...makeIeltsSectionPractice(30),
      flowMode: "full_test",
      overallBand: 7.0,
      cefrLevel: "C1",
      sections: [
        {
          ...makeIeltsSectionPractice(30).sections[0],
          band: 7.0,
          bandScore: 7.0,
          score: 30,
          correct: 30,
        },
      ],
    };
    const ieltsHtml = renderToStaticMarkup(React.createElement(MockResultView, { attempt: ieltsFull }));
    expect(ieltsHtml).toContain("7.0");
    expect(ieltsHtml).not.toContain("CEFR");

    const multilevelFull: MockAttemptDetail = {
      id: "att-ml",
      examId: "ex-ml",
      studentId: "stu-1",
      examTitle: "Multilevel Full Mock",
      examType: "multilevel",
      gradingSystem: "multilevel",
      status: "completed",
      mode: "timed",
      flowMode: "full_test",
      currentSkill: "listening",
      sectionDeadlines: null,
      overallDeadlineAt: null,
      deadlineAt: null,
      specificationVersion: "UZBMB_MULTILEVEL_EN_2026_V2",
      scoreMethod: "ESTIMATED",
      scoreVersion: "v1",
      rawScores: { listening: { score: 25, max: 35 } },
      sectionBands: null,
      overallBand: null,
      overallScore: 58,
      cefrLevel: "B2",
      antiCheatCount: 0,
      startedAt: "2026-12-07T09:00:00Z",
      submittedAt: "2026-12-07T10:00:00Z",
      finishedAt: "2026-12-07T10:00:00Z",
      annotations: [],
      sections: [
        {
          id: "sec-ml-l",
          skill: "listening",
          title: "Listening",
          durationMinutes: 35,
          instructions: null,
          score: 25,
          max: 35,
          band: null,
          standardScore: 58,
          groups: [],
        },
      ],
    };
    const mlHtml = renderToStaticMarkup(React.createElement(MockResultView, { attempt: multilevelFull }));
    expect(mlHtml).toContain("58");
    expect(mlHtml).toContain("CEFR B2");
  });

  it("persists High Contrast yellow-on-black theme and live updates from bw_exam_settings on the result screen", async () => {
    saveExamSettings({ ...DEFAULT_EXAM_SETTINGS, colours: "yellow_on_black", textSize: "large" });

    await act(async () => {
      root.render(React.createElement(MockResultView, { attempt: makeIeltsSectionPractice(10) }));
    });

    const resultRoot = host.querySelector('[data-testid="mock-result-root"]') as HTMLElement;
    expect(resultRoot).not.toBeNull();
    expect(resultRoot.className).toContain("exam-theme-yellow-on-black");
    expect(resultRoot.style.fontSize).toBe("1.15rem");

    await act(async () => {
      saveExamSettings({ ...DEFAULT_EXAM_SETTINGS, colours: "black_on_cream" });
    });
    expect(resultRoot.className).toContain("exam-theme-black-on-cream");
    expect(resultRoot.className).not.toContain("exam-theme-yellow-on-black");
  });
});
