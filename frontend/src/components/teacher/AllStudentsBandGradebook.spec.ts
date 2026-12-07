import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import type { MockAttemptDetail } from "@/lib/types";
import {
  buildGradebookCsv,
  formatManualSkillCell,
  formatObjectiveSkillCell,
  formatOverallCell,
  type GradebookResponse,
  type GradebookRow,
} from "./gradebook-helpers";

const mockGradebookData: GradebookResponse = {
  rows: [
    {
      attemptId: "att-graded-1",
      studentId: "stu-1",
      studentName: "Dilshod Karimov",
      groupId: "grp-1",
      groupName: "IELTS Intensive A",
      examId: "exam-1",
      examTitle: "Cambridge 18 Test 1",
      examType: "ielts_academic",
      gradingSystem: "ielts",
      mode: "timed",
      flowMode: "full_test",
      modeLabel: "Full Exam",
      date: "2026-12-01T10:00:00Z",
      status: "completed",
      gradingStatus: "graded",
      listening: { band: 7.5, raw: 33, max: 40, standardScore: null, level: null },
      reading: { band: 7.0, raw: 30, max: 40, standardScore: null, level: null },
      writing: { band: 6.5, raw: null, max: null, standardScore: null, level: null },
      speaking: { band: 7.0, raw: null, max: null, standardScore: null, level: null },
      overallBand: 7.0,
      overallScore: null,
      cefrLevel: "C1",
      canGrade: true,
    },
    {
      attemptId: "att-pending-2",
      studentId: "stu-2",
      studentName: "Malika Umarova",
      groupId: "grp-1",
      groupName: "IELTS Intensive A",
      examId: "exam-1",
      examTitle: "Cambridge 18 Test 1",
      examType: "ielts_academic",
      gradingSystem: "ielts",
      mode: "timed",
      flowMode: "full_test",
      modeLabel: "Full Exam",
      date: "2026-12-02T10:00:00Z",
      status: "grading",
      gradingStatus: "needs_grading",
      listening: { band: 6.0, raw: 24, max: 40, standardScore: null, level: null },
      reading: { band: 6.5, raw: 27, max: 40, standardScore: null, level: null },
      writing: { band: null, raw: null, max: null, standardScore: null, level: null },
      speaking: { band: null, raw: null, max: null, standardScore: null, level: null },
      overallBand: null,
      overallScore: null,
      cefrLevel: null,
      canGrade: true,
    },
  ],
  summary: { total: 2, needsGrading: 1, graded: 1, inProgress: 0, averageBand: 7.0 },
  filters: {
    groups: [{ id: "grp-1", name: "IELTS Intensive A" }],
    exams: [{ id: "exam-1", title: "Cambridge 18 Test 1", examType: "ielts_academic" }],
  },
  meta: { page: 1, limit: 200, total: 2 },
};

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: mockGradebookData,
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));

vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, string | number>) => {
    const source = namespace === "mock" ? en.mock : en.common;
    const found =
      key.split(".").reduce<unknown>(
        (value, field) => (value && typeof value === "object" ? (value as Record<string, unknown>)[field] : undefined),
        source,
      ) ?? key;
    return typeof found === "string" && values
      ? found.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? `{${name}}`))
      : found;
  },
}));
vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href, ...props }: React.ComponentProps<"a"> & { href: string }) =>
    React.createElement("a", { href, ...props }, children),
}));
vi.mock("@/hooks/use-me", () => ({ useMe: () => ({ data: { user: { role: "teacher" } } }) }));
vi.mock("@/hooks/use-mock", () => {
  const useMutation = () => ({ isPending: false, mutate: vi.fn() });
  return Object.fromEntries(
    ["useGradeMock", "useDeleteMockAttempt", "useExtendMockDeadline", "useForceSubmitMock", "useReopenMock"].map(
      (name) => [name, useMutation],
    ),
  );
});
vi.mock("../mock/assessment-panel", () => ({ AssessmentPanel: () => null }));
vi.mock("../mock/type-accuracy-card", () => ({ TypeAccuracyCard: () => null, familyRows: () => [] }));
vi.mock("../mock/result-overview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mock/result-overview")>()),
  NextSteps: () => null,
  BandTrend: () => null,
}));

import { AllStudentsBandGradebook } from "./AllStudentsBandGradebook";
import { MockResultView } from "../mock/mock-result-view";

describe("Milestone 3: All-Students Band Gradebook & Teacher Writing/Speaking Grading", () => {
  it("renders all students side by side with L/R/W/S/Overall bands and Grade/View actions", () => {
    const html = renderToStaticMarkup(React.createElement(AllStudentsBandGradebook));
    expect(html).toContain("Dilshod Karimov");
    expect(html).toContain("Malika Umarova");
    expect(html).toContain("IELTS Intensive A");
    expect(html).toContain("7.5");
    expect(html).toContain("(33/40)");
    expect(html).toContain("Band 7.0");
    expect(html).toContain("Pending Grade");
    expect(html).toContain("Graded");
    expect(html).toContain("/mock/attempt/att-pending-2");
    expect(html).toContain(">Grade<");
    expect(html).toContain("View Report");
  });

  it("formats IELTS and Multilevel cells and exports clean escaped CSV", () => {
    const mlRow: GradebookRow = {
      ...mockGradebookData.rows[0],
      attemptId: "att-ml-3",
      studentName: 'Ali, "The Best"',
      examType: "multilevel",
      gradingSystem: "multilevel",
      listening: { band: null, raw: 28, max: 35, standardScore: 65, level: "C1" },
      reading: { band: null, raw: 25, max: 35, standardScore: 60, level: "B2" },
      writing: { band: null, raw: null, max: null, standardScore: 58, level: "B2" },
      speaking: { band: null, raw: null, max: null, standardScore: 62, level: "B2" },
      overallBand: null,
      overallScore: 61.3,
      cefrLevel: "B2",
    };

    expect(formatObjectiveSkillCell(mlRow.listening, "multilevel")).toEqual({
      primary: "65/75",
      secondary: "28/35",
    });
    expect(formatManualSkillCell(mlRow.writing, "multilevel", false)).toBe("58/75");
    expect(formatOverallCell(mlRow)).toEqual({ primary: "61.3/75", secondary: "B2" });

    const csv = buildGradebookCsv([...mockGradebookData.rows, mlRow]);
    const lines = csv.split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe("Student,Group,Exam,Mode,Date,Status,Listening,Reading,Writing,Speaking,Overall");
    expect(lines[1]).toContain("Dilshod Karimov,IELTS Intensive A,Cambridge 18 Test 1,Full Exam,2026-12-01,Graded,7.5 (33/40),7.0 (30/40),6.5,7.0,Band 7.0 (C1)");
    expect(lines[3]).toContain('"Ali, ""The Best"""');
    expect(lines[3]).toContain("61.3/75 (B2)");
  });

  it("displays Writing essay word counts and Task Achievement vs Task Response criteria in teacher review", () => {
    const ieltsAttempt = {
      id: "att-ielts-w",
      examTitle: "IELTS Academic 1",
      examType: "ielts_academic",
      status: "grading",
      flowMode: "full_test",
      overallBand: null,
      sections: [
        {
          id: "sec-w",
          skill: "writing",
          score: 0,
          max: 18,
          band: null,
          groups: [
            {
              id: "g-w1",
              title: "Task 1",
              questions: [
                {
                  id: "q-w1",
                  number: 1,
                  type: "essay_task1",
                  prompt: "Describe the graph.",
                  points: 9,
                  isGraded: false,
                  score: null,
                  response: "The bar chart illustrates global energy consumption over two decades.",
                  feedback: null,
                  rubricScores: null,
                  audioUrl: null,
                  hasAudio: false,
                },
              ],
            },
            {
              id: "g-w2",
              title: "Task 2",
              questions: [
                {
                  id: "q-w2",
                  number: 2,
                  type: "essay_task2",
                  prompt: "Discuss both views.",
                  points: 9,
                  isGraded: false,
                  score: null,
                  response: "Many people argue that remote work improves productivity while others disagree.",
                  feedback: null,
                  rubricScores: null,
                  audioUrl: null,
                  hasAudio: false,
                },
              ],
            },
          ],
        },
      ],
    } as unknown as MockAttemptDetail;

    const html = renderToStaticMarkup(React.createElement(MockResultView, { attempt: ieltsAttempt }));
    expect(html).toContain("10 words (min 150)");
    expect(html).toContain("11 words (min 250)");
    expect(html).toContain("Task Achievement");
    expect(html).toContain("Task Response");
    expect(html).toContain("Grammatical Range &amp; Accuracy");
  });
});
