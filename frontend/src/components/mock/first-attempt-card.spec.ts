// @vitest-environment jsdom
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: Record<string, unknown>) => {
    const node = ns.split(".").reduce<any>((tree, part) => tree?.[part], en);
    const resolved = key.split(".").reduce<any>((tree, part) => tree?.[part], node);
    const template = typeof resolved === "string" ? resolved : key;
    return template.replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? ""));
  },
}));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children, ...rest }: any) => React.createElement("a", { href, ...rest }, children),
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/hooks/use-mock", () => ({
  useConfirmMockPurchase: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteMockExam: () => ({ mutateAsync: vi.fn() }),
  useMockAttempts: () => ({ data: [] }),
  useMockExams: () => ({ data: [] }),
  useMyMockAttempts: () => ({ data: [] }),
  useMockPurchases: () => ({ data: [] }),
  usePurchaseMock: () => ({ mutate: vi.fn(), isPending: false }),
  useStartMock: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/use-me", () => ({ useMe: () => ({ data: null }) }));
vi.mock("@/hooks/use-exam-programs", () => ({
  useStudentProgramScope: () => ({ program: "IELTS", ready: true, needsProgramSelection: false }),
}));

import { MockExamCard } from "./mock-exams-view";
import { formatFirstAttemptScore, resolveFirstAttempt } from "@/lib/exam-progress";
import type { MockAttemptSummary, MockExamListItem } from "@/lib/types";

function makeExam(over: Partial<MockExamListItem> = {}): MockExamListItem {
  return {
    id: "exam-ielts-1",
    type: "ielts_academic",
    profile: "full_mock",
    title: "IELTS Academic Practice Test 1",
    description: null,
    level: null,
    isDemo: false,
    isPublished: true,
    ready: true,
    canEdit: false,
    skills: ["listening", "reading", "writing", "speaking"],
    questionCount: 83,
    durationMinutes: 165,
    price: 0,
    access: "granted",
    imported: null,
    ...over,
  };
}

describe("First-Attempt Result visibility on exam cards", () => {
  it("displays the student's first IELTS Band score from the catalog API on MockExamCard", () => {
    const exam = makeExam({
      id: "ielts-1",
      firstAttemptResult: {
        attemptId: "att-first-ielts",
        examType: "ielts_academic",
        gradingSystem: "ielts",
        flowMode: "full_test",
        overallBand: 6.5,
        overallScore: null,
        cefrLevel: null,
        submittedAt: "2026-12-01T10:00:00Z",
      },
    });

    const html = renderToStaticMarkup(
      React.createElement(MockExamCard, {
        exam,
        isStaff: false,
        isStudent: true,
        attempts: [],
        progress: "completed",
        buying: false,
        onBuy: vi.fn(),
      }),
    );

    expect(html).toContain('data-testid="first-attempt-badge-ielts-1"');
    expect(html).toContain("First attempt: Band 6.5");
    expect(html).toContain("/mock/attempt/att-first-ielts");
  });

  it("picks the earliest completed attempt (not the latest) when falling back to client attempts for Multilevel", () => {
    const exam = makeExam({
      id: "ml-1",
      type: "multilevel",
      title: "Multi-Level CEFR Mock 1",
      level: "B2",
    });

    const attempts = [
      {
        id: "att-second",
        examId: "ml-1",
        examType: "multilevel",
        gradingSystem: "multilevel",
        status: "completed",
        flowMode: "full_test",
        overallBand: null,
        overallScore: 68,
        cefrLevel: "C1",
        startedAt: "2026-12-10T10:00:00Z",
        submittedAt: "2026-12-10T12:00:00Z",
      },
      {
        id: "att-first",
        examId: "ml-1",
        examType: "multilevel",
        gradingSystem: "multilevel",
        status: "completed",
        flowMode: "full_test",
        overallBand: null,
        overallScore: 54,
        cefrLevel: "B2",
        startedAt: "2026-12-01T10:00:00Z",
        submittedAt: "2026-12-01T12:00:00Z",
      },
    ] as MockAttemptSummary[];

    const html = renderToStaticMarkup(
      React.createElement(MockExamCard, {
        exam,
        isStaff: false,
        isStudent: true,
        attempts,
        progress: "completed",
        buying: false,
        onBuy: vi.fn(),
      }),
    );

    expect(html).toContain('data-testid="first-attempt-badge-ml-1"');
    expect(html).toContain("First attempt: B2 · 54/75");
    expect(html).toContain("/mock/attempt/att-first");
    expect(html).not.toContain("68/75");
  });

  it("formats Digital SAT 400-1600 score cleanly on MockExamCard", () => {
    const exam = makeExam({
      id: "sat-1",
      type: "sat",
      title: "Digital SAT Practice Test 1",
      skills: ["rw_module_1", "rw_module_2", "math_module_1", "math_module_2"],
      firstAttemptResult: {
        attemptId: "att-sat-1",
        examType: "sat",
        gradingSystem: "sat",
        flowMode: "full_test",
        overallBand: null,
        overallScore: 1380,
        cefrLevel: null,
        submittedAt: "2026-12-02T10:00:00Z",
      },
    });

    const first = resolveFirstAttempt(exam, []);
    expect(first?.attemptId).toBe("att-sat-1");
    expect(
      formatFirstAttemptScore(first!, {
        bandLabel: (b) => `Band ${b}`,
        belowB1Label: "Below B1",
      }),
    ).toBe("1380/1600");

    const html = renderToStaticMarkup(
      React.createElement(MockExamCard, {
        exam,
        isStaff: false,
        isStudent: true,
        attempts: [],
        progress: "completed",
        buying: false,
        onBuy: vi.fn(),
      }),
    );
    expect(html).toContain("First attempt: 1380/1600");
  });
});
