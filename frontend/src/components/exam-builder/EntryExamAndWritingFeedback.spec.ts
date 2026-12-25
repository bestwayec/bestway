// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

const apiMocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
  api: apiMocks,
  ApiError: class ApiError extends Error {
    status: number;
    code: string;
    constructor(message: string, status = 400, code = "ERROR") {
      super(message);
      this.status = status;
      this.code = code;
    }
  },
}));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href, ...props }: React.ComponentProps<"a"> & { href: string }) =>
    React.createElement("a", { href, ...props }, children),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/hooks/use-mock", () => ({
  useValidateExamImport: () => ({ mutate: vi.fn(), isPending: false }),
  useStageImportMedia: () => ({ mutate: vi.fn(), isPending: false }),
  useCommitExamImport: () => ({ mutate: vi.fn(), isPending: false }),
  useImportStatus: () => ({ data: null }),
  useMockExams: () => ({ data: [], isLoading: false }),
}));

function lookupNested(obj: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, part) => {
    if (acc && typeof acc === "object" && part in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[part];
    }
    return undefined;
  }, obj);
}

vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => {
    const source = ((en as Record<string, unknown>)[namespace] ?? {}) as Record<string, unknown>;
    const fn = (key: string, values?: Record<string, string | number>) => {
      const val = lookupNested(source, key) ?? key;
      return typeof val === "string" && values
        ? val.replace(/\{(\w+)\}/g, (_, k: string) => String(values[k] ?? `{${k}}`))
        : String(val);
    };
    fn.has = (key: string) => lookupNested(source, key) !== undefined;
    return fn;
  },
}));

import { JsonImportDialog } from "./JsonImportDialog";
import { EntryExamResultsView } from "../teacher/EntryExamResultsView";
import { WritingFeedbackReport } from "../mock/writing-feedback-report";
import type { WritingReport } from "@/lib/assessment-types";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("Entry Exam template, Teacher Excel/PDF Export & IELTS Writing Feedback UI", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    apiMocks.get.mockReset();
    apiMocks.post.mockReset();
    apiMocks.patch.mockReset();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
  });

  it("loads the 4-part IELTS Entry Exam template in /exam-builder, edits passingScorePercent, and imports", async () => {
    apiMocks.post.mockImplementation(async (url: string) => {
      if (url === "/general-english/validate") {
        return {
          checksum: "entry-chk-1",
          issues: [],
          counts: { sections: 4, skills: 4, groups: 4, questions: 73, media: 0 },
          canImport: true,
          canPublish: true,
          sanitizerNotes: [],
          truncated: false,
          totalIssues: 0,
        };
      }
      if (url === "/general-english/import") {
        return {
          id: "entry-exam-1",
          title: "IELTS Entry Exam (Fundamental → IELTS)",
          isPublished: true,
          counts: { grammar: 38, reading: 5, writing: 30, total: 73 },
        };
      }
      return {};
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(JsonImportDialog, { open: true, onClose: vi.fn() }),
        ),
      );
    });

    // Switch to General English tab
    const geTab = document.querySelector<HTMLButtonElement>('[data-testid="import-family-general_english"]')!;
    await act(async () => geTab.click());

    // Click ready-made IELTS Entry Exam (Fundamental -> IELTS) template button
    const entryBtn = document.querySelector<HTMLButtonElement>('[data-testid="select-entry-exam-template"]')!;
    expect(entryBtn).not.toBeNull();
    expect(entryBtn.textContent).toContain("IELTS Entry Exam (Fundamental → IELTS)");
    await act(async () => entryBtn.click());

    const textarea = document.querySelector<HTMLTextAreaElement>("#json-input")!;
    expect(textarea.value).toContain('"schemaVersion": "entry-exam-1.0"');
    expect(textarea.value).toContain('"passingScorePercent": 70');

    // Validate -> shows configurable passingScorePercent input
    const checkBtn = document.querySelector<HTMLButtonElement>('[data-testid="json-check-import-btn"]')!;
    await act(async () => checkBtn.click());

    const passInput = document.querySelector<HTMLInputElement>('[data-testid="entry-passing-score-input"]')!;
    expect(passInput).not.toBeNull();
    expect(passInput.value).toBe("70");

    // Import & publish -> calls POST /general-english/import with entry-exam-1.0 & strictProctoring
    const commitBtn = document.querySelector<HTMLButtonElement>('[data-testid="json-commit-import-btn"]')!;
    await act(async () => commitBtn.click());
    expect(apiMocks.post).toHaveBeenCalledWith(
      "/general-english/import",
      expect.objectContaining({
        schemaVersion: "entry-exam-1.0",
        passingScorePercent: 70,
        strictProctoring: true,
        publish: true,
      }),
    );
  });

  it("renders Teacher Entry Exam Results table with Passed/Failed badges, violations, and Excel/PDF export links", async () => {
    apiMocks.get.mockResolvedValue({
      exam: {
        id: "entry-1",
        title: "IELTS Entry Exam (Fundamental → IELTS)",
        passingScorePercent: 70,
        maxScores: { partA: 30, partB: 30, partC: 40, partD: 5, total: 105 },
      },
      filters: { groupId: null, groupName: "All Groups", status: "all", attemptScope: "first" },
      groups: [{ id: "grp-1", name: "Group A" }],
      summary: {
        total: 2,
        passed: 1,
        failed: 1,
        passRate: 50,
        avgScore: 73.5,
        avgPercent: 70,
        maxScore: 105,
        passingScorePercent: 70,
      },
      rows: [
        {
          index: 1,
          attemptId: "att-pass",
          studentId: "s-1",
          studentName: "Aziza Karimova",
          groupId: "grp-1",
          groupName: "Group A",
          partAScore: 26,
          partAMax: 30,
          partBScore: 25,
          partBMax: 30,
          partCScore: 36,
          partCMax: 40,
          partDScore: 5,
          partDMax: 5,
          totalScore: 92,
          maxScore: 105,
          percent: 87.6,
          passed: true,
          statusUz: "O'tgan",
          gradingStatus: "COMPLETED",
          violations: 0,
          submittedAt: "2026-12-25 10:30",
        },
        {
          index: 2,
          attemptId: "att-fail",
          studentId: "s-2",
          studentName: "Bobur Toshmatov",
          groupId: "grp-1",
          groupName: "Group A",
          partAScore: 12,
          partAMax: 30,
          partBScore: 14,
          partBMax: 30,
          partCScore: 26,
          partCMax: 40,
          partDScore: 3,
          partDMax: 5,
          totalScore: 55,
          maxScore: 105,
          percent: 52.4,
          passed: false,
          statusUz: "O'tmagan",
          gradingStatus: "COMPLETED",
          violations: 3,
          submittedAt: "2026-12-25 10:45",
        },
      ],
      exportedAt: "2026-12-25 11:00",
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(EntryExamResultsView, { examId: "entry-1" }),
        ),
      );
    });
    // Flush query microtasks
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(host.textContent).toContain("Aziza Karimova");
    expect(host.textContent).toContain("Bobur Toshmatov");
    expect(host.querySelector('[data-testid="entry-status-badge-att-pass"]')?.textContent).toContain("Passed");
    expect(host.querySelector('[data-testid="entry-status-badge-att-fail"]')?.textContent).toContain("Failed");

    const xlsxLink = host.querySelector<HTMLAnchorElement>('[data-testid="export-entry-xlsx-btn"]');
    const pdfLink = host.querySelector<HTMLAnchorElement>('[data-testid="export-entry-pdf-btn"]');
    expect(xlsxLink?.getAttribute("href")).toContain("/api/backend/exams/entry-1/results/export?format=xlsx");
    expect(pdfLink?.getAttribute("href")).toContain("/api/backend/exams/entry-1/results/export?format=pdf");
  });

  it("renders examiner-grade IELTS Writing feedback with 4 criteria, Original -> Corrected table, toggle, and Upgraded Vocabulary", async () => {
    const report: WritingReport = {
      program: "IELTS",
      overallBand: 7.0,
      cefrLevel: "C1",
      summary: "Well-argued IELTS Task 2 response with strong cohesion.",
      strengths: ["Clear thesis statement", "Concrete examples in both paragraphs"],
      improvements: [
        "Upgrade repetitive adjectives to Band 7.5+ lexis",
        "Add a nuanced counter-argument",
        "Vary clause connectors",
        "Proofread plural verb agreement",
      ],
      corrections: [],
      sentenceCorrections: [
        {
          original: "Many peoples thinks technology is bad.",
          corrected: "Many people argue that technology has drawbacks.",
          reason: "'People' is plural and 'argue that' elevates academic tone.",
          category: "grammar",
        },
        {
          original: "This is a very big issue.",
          corrected: "This represents a pressing societal challenge.",
          reason: "Stronger Band 7.5+ collocation.",
          category: "lexical",
        },
      ],
      upgradedVocabulary: [
        { original: "very important", upgraded: "paramount", reason: "Higher academic register" },
      ],
      tasks: [
        {
          partId: "task2:q2",
          part: "Task 2",
          taskScore: 7.0,
          maxScore: 9,
          wordCount: 278,
          minWordCount: 250,
          criteria: {
            ta: { score: 7.0, justification: "Addresses all prompt aspects clearly." },
            cc: { score: 7.0, justification: "Logical progression across four paragraphs." },
            lr: { score: 6.5, justification: "Good topic range with minor repetition." },
            gra: { score: 7.0, justification: "Strong control of complex structures." },
          },
          strengths: ["Clear thesis statement", "Concrete examples in both paragraphs"],
          improvements: ["Upgrade repetitive adjectives to Band 7.5+ lexis"],
          corrections: [],
          summary: "Solid Task 2 performance.",
        },
      ],
    };

    await act(async () => {
      root.render(React.createElement(WritingFeedbackReport, { report }));
    });

    expect(host.querySelector('[data-testid="writing-overall-band"]')?.textContent).toContain("7.0");
    expect(host.querySelectorAll('[data-testid^="writing-criterion-"]')).toHaveLength(4);
    expect(host.querySelector('[data-testid="writing-corrections-table"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-testid="writing-correction-card"]')).toHaveLength(2);
    expect(host.textContent).toContain("Many peoples thinks technology is bad.");
    expect(host.textContent).toContain("Many people argue that technology has drawbacks.");
    expect(host.querySelector('[data-testid="writing-upgraded-vocabulary"]')?.textContent).toContain("paramount");

    // Toggle collapse / expand works cleanly
    const toggleBtn = host.querySelector<HTMLButtonElement>('[data-testid="toggle-corrections-table"]')!;
    await act(async () => toggleBtn.click());
    expect(host.querySelector('[data-testid="writing-corrections-table"]')).toBeNull();
    await act(async () => toggleBtn.click());
    expect(host.querySelector('[data-testid="writing-corrections-table"]')).not.toBeNull();
  });
});
