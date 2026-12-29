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
  ApiError: class ApiError extends Error {},
}));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href, ...props }: React.ComponentProps<"a"> & { href: string }) =>
    React.createElement("a", { href, ...props }, children),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: Record<string, string | number>) => {
    const source = ((en as Record<string, unknown>)[ns] ?? {}) as Record<string, unknown>;
    const val = source[key];
    const template = typeof val === "string" ? val : key;
    return template.replace(/\{(\w+)\}/g, (_, k: string) => String(values?.[k] ?? ""));
  },
}));

import { EntryExamResultsView, buildAttemptExportUrl, buildEntryExportUrl } from "./EntryExamResultsView";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function makeGeResults() {
  return {
    exam: {
      id: "ge-exam-1",
      title: "GE Diagnostic A1–C1",
      passingScorePercent: 68,
      examSubtype: "general_english",
      maxScores: { grammar: 10, reading: 5, writing: 10, partA: 10, partB: 0, partC: 10, partD: 5, total: 25 },
    },
    filters: { groupId: null, groupName: "All Groups", status: "all", attemptScope: "first" },
    groups: [{ id: "g-1", name: "Group Alpha" }],
    summary: {
      total: 2,
      passed: 1,
      failed: 1,
      passRate: 50,
      avgScore: 18,
      avgPercent: 72,
      maxScore: 25,
      passingScorePercent: 68,
      pendingAppeals: 1,
      fallbackGraded: 1,
      finalizedCount: 1,
    },
    rows: [
      {
        index: 1,
        attemptId: "att-1",
        studentId: "s-1",
        studentName: "Aziza Karimova",
        groupId: "g-1",
        groupName: "Group Alpha",
        partAScore: 7,
        partAMax: 10,
        partBScore: 0,
        partBMax: 0,
        partCScore: 9,
        partCMax: 10,
        partDScore: 4,
        partDMax: 5,
        grammarScore: 9,
        readingScore: 4,
        writingScore: 7,
        totalScore: 20,
        maxScore: 25,
        percent: 80,
        passed: true,
        statusUz: "O'tgan",
        gradingStatus: "COMPLETED",
        reviewStatus: "appeal_pending" as const,
        pendingAppealsCount: 1,
        fallbackItemCount: 1,
        violations: 0,
        submittedAt: "2026-12-28 10:00",
      },
      {
        index: 2,
        attemptId: "att-2",
        studentId: "s-2",
        studentName: "Bobur Valiyev",
        groupId: "g-1",
        groupName: "Group Alpha",
        partAScore: 5,
        partAMax: 10,
        partBScore: 0,
        partBMax: 0,
        partCScore: 7,
        partCMax: 10,
        partDScore: 4,
        partDMax: 5,
        grammarScore: 7,
        readingScore: 4,
        writingScore: 5,
        totalScore: 16,
        maxScore: 25,
        percent: 64,
        passed: false,
        statusUz: "O'tmagan",
        gradingStatus: "COMPLETED",
        reviewStatus: "finalized" as const,
        pendingAppealsCount: 0,
        fallbackItemCount: 0,
        violations: 1,
        submittedAt: "2026-12-28 10:15",
      },
    ],
    exportedAt: "2026-12-28 11:00",
  };
}

describe("EntryExamResultsView — Review Filters, GE Columns, Override, Finalize & Exports", () => {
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

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("builds exam-wide and per-attempt Excel/PDF proxy URLs cleanly", () => {
    expect(
      buildEntryExportUrl("ge-exam-1", "xlsx", {
        groupId: "g-1",
        status: "passed",
        attemptScope: "best",
        reviewFilter: "appeal_pending",
      }),
    ).toBe(
      "/api/backend/exams/ge-exam-1/results/export?format=xlsx&group_id=g-1&status=passed&attempt_scope=best&review_filter=appeal_pending",
    );
    expect(buildAttemptExportUrl("ge-exam-1", "att-1", "pdf")).toBe(
      "/api/backend/exams/ge-exam-1/attempts/att-1/export?format=pdf",
    );
  });

  it("renders review filter tabs with counts, GE score columns, expandable override panel, finalize/bulk finalize, and per-row export URLs", async () => {
    apiMocks.get.mockImplementation(async (url: string) => {
      if (url === "/exams/ge-exam-1/results") return makeGeResults();
      if (url === "/exams/ge-exam-1/attempts/att-1") {
        return {
          id: "att-1",
          totalScore: 20,
          maxScore: 25,
          percent: 80,
          passed: true,
          reviewStatus: "appeal_pending",
          parts: {
            grammar: { items: [] },
            reading: { items: [] },
            writing: {
              items: [
                {
                  id: "wr-1",
                  sourceText: "Men har kuni ingliz tilini o'rganaman.",
                  userAnswer: "I learn English every day.",
                  correctAnswer: "I study English every day.",
                  status: "partial",
                  score: 0.5,
                  maxScore: 1,
                  scorePercent: 50,
                  gradedBy: "fallback",
                  appealStatus: "pending",
                  appealNote: "Learn and study are synonyms.",
                },
              ],
            },
          },
        };
      }
      return {};
    });
    apiMocks.patch.mockResolvedValue({});
    apiMocks.post.mockResolvedValue({});

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(EntryExamResultsView, { examId: "ge-exam-1" }),
        ),
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });

    // Review filter tabs with summary counts
    expect(host.querySelector('[data-testid="entry-review-filter-all"]')?.textContent).toBe("All (2)");
    expect(host.querySelector('[data-testid="entry-review-filter-appeal_pending"]')?.textContent).toBe("Pending Appeals (1)");
    expect(host.querySelector('[data-testid="entry-review-filter-fallback"]')?.textContent).toBe("Fallback (1)");
    expect(host.querySelector('[data-testid="entry-review-filter-finalized"]')?.textContent).toBe("Finalized (1)");

    // GE score columns
    expect(host.querySelector('[data-testid="entry-ge-grammar-att-1"]')?.textContent).toBe("9");
    expect(host.querySelector('[data-testid="entry-ge-reading-att-1"]')?.textContent).toBe("4");
    expect(host.querySelector('[data-testid="entry-ge-writing-att-1"]')?.textContent).toBe("7");

    // Per-row export links
    expect(host.querySelector('[data-testid="entry-attempt-xlsx-att-1"]')?.getAttribute("href")).toBe(
      "/api/backend/exams/ge-exam-1/attempts/att-1/export?format=xlsx",
    );
    expect(host.querySelector('[data-testid="entry-attempt-pdf-att-1"]')?.getAttribute("href")).toBe(
      "/api/backend/exams/ge-exam-1/attempts/att-1/export?format=pdf",
    );

    // Filter tab click sends review_filter
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="entry-review-filter-appeal_pending"]')!.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(apiMocks.get).toHaveBeenCalledWith(
      "/exams/ge-exam-1/results",
      expect.objectContaining({ review_filter: "appeal_pending" }),
    );

    // Open expandable review panel
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="entry-review-btn-att-1"]')!.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(host.querySelector('[data-testid="entry-override-panel"]')).not.toBeNull();
    expect(host.textContent).toContain("Learn and study are synonyms.");

    // Edit % + comment + appeal resolution and save override
    const pctInput = host.querySelector<HTMLInputElement>('[data-testid="entry-override-percent-wr-1"]')!;
    const commentInput = host.querySelector<HTMLInputElement>('[data-testid="entry-override-comment-wr-1"]')!;
    const resSelect = host.querySelector<HTMLSelectElement>('[data-testid="entry-override-resolution-wr-1"]')!;
    await act(async () => {
      setInputValue(pctInput, "100");
      setInputValue(commentInput, "Valid synonym.");
      resSelect.value = "accepted";
      resSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="entry-save-override-wr-1"]')!.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(apiMocks.patch).toHaveBeenCalledWith(
      "/exams/ge-exam-1/attempts/att-1/override",
      expect.objectContaining({
        itemId: "wr-1",
        part: "writing",
        scorePercent: 100,
        teacherComment: "Valid synonym.",
        appealResolution: "accepted",
      }),
    );

    // Per-row Finish & Finalize and Reopen
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="entry-finalize-btn-att-1"]')!.click();
    });
    expect(apiMocks.post).toHaveBeenCalledWith("/exams/ge-exam-1/attempts/att-1/finalize", {});

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="entry-finalize-btn-att-2"]')!.click();
    });
    expect(apiMocks.post).toHaveBeenCalledWith("/exams/ge-exam-1/attempts/att-2/finalize", { reopen: true });

    // Bulk Finish & Finalize
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="bulk-finalize-btn"]')!.click();
    });
    expect(apiMocks.post).toHaveBeenCalledWith("/exams/ge-exam-1/results/finalize", {});
  });

  it("auto-saves unsaved dirty override edits before Finish & Finalize and opens Results Ready modal with score delta & export links", async () => {
    apiMocks.get.mockImplementation(async (url: string) => {
      if (url === "/exams/ge-exam-1/results") return makeGeResults();
      if (url === "/exams/ge-exam-1/attempts/att-1") {
        return {
          id: "att-1",
          totalScore: 20,
          originalTotalScore: 20,
          maxScore: 25,
          percent: 80,
          passed: true,
          reviewStatus: "appeal_pending",
          parts: {
            writing: {
              items: [
                {
                  id: "wr-1",
                  sourceText: "Men har kuni ingliz tilini o'rganaman.",
                  userAnswer: "I learn English every day.",
                  correctAnswer: "I study English every day.",
                  status: "partial",
                  score: 0.5,
                  maxScore: 1,
                  scorePercent: 50,
                  gradedBy: "fallback",
                  appealStatus: "pending",
                  appealNote: "Synonym check",
                },
              ],
            },
          },
        };
      }
      return {};
    });

    const callOrder: string[] = [];
    apiMocks.patch.mockImplementation(async (url: string) => {
      callOrder.push(`PATCH:${url}`);
      return { totalScore: 22, maxScore: 25, percent: 88 };
    });
    apiMocks.post.mockImplementation(async (url: string) => {
      callOrder.push(`POST:${url}`);
      return {
        attemptId: "att-1",
        studentName: "Aziza Karimova",
        totalScore: 22,
        originalTotalScore: 20,
        maxScore: 25,
        percent: 88,
        reviewStatus: "finalized",
        finalizedAt: "2026-12-28T12:30:00Z",
      };
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(EntryExamResultsView, { examId: "ge-exam-1" }),
        ),
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });

    // Open review panel and edit without clicking Save Override
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="entry-review-btn-att-1"]')!.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });

    const pctInput = host.querySelector<HTMLInputElement>('[data-testid="entry-override-percent-wr-1"]')!;
    const commentInput = host.querySelector<HTMLInputElement>('[data-testid="entry-override-comment-wr-1"]')!;
    await act(async () => {
      setInputValue(pctInput, "100");
      setInputValue(commentInput, "Accepted on review.");
    });

    expect(host.querySelector('[data-testid="entry-unsaved-edits-badge"]')).not.toBeNull();

    // Click Finish & Finalize directly -> must PATCH override first, then POST finalize, then open Results Ready modal
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="entry-panel-finalize-btn"]')!.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });

    expect(callOrder).toEqual([
      "PATCH:/exams/ge-exam-1/attempts/att-1/override",
      "POST:/exams/ge-exam-1/attempts/att-1/finalize",
    ]);
    expect(apiMocks.patch).toHaveBeenCalledWith(
      "/exams/ge-exam-1/attempts/att-1/override",
      expect.objectContaining({ itemId: "wr-1", part: "writing", scorePercent: 100, teacherComment: "Accepted on review." }),
    );

    // Results Ready modal appears with delta and authenticated download links
    const modal = host.querySelector('[data-testid="results-ready-modal"]');
    expect(modal).not.toBeNull();
    expect(host.querySelector('[data-testid="results-ready-delta"]')?.textContent).toContain("80% → 88%");
    expect(host.querySelector('[data-testid="results-ready-download-xlsx"]')?.getAttribute("href")).toBe(
      "/api/backend/exams/ge-exam-1/attempts/att-1/export?format=xlsx",
    );
    expect(host.querySelector('[data-testid="results-ready-download-pdf"]')?.getAttribute("href")).toBe(
      "/api/backend/exams/ge-exam-1/attempts/att-1/export?format=pdf",
    );
  });

  it("aborts Finish & Finalize and displays an inline alert if saving dirty overrides fails", async () => {
    apiMocks.get.mockImplementation(async (url: string) => {
      if (url === "/exams/ge-exam-1/results") return makeGeResults();
      if (url === "/exams/ge-exam-1/attempts/att-1") {
        return {
          id: "att-1",
          totalScore: 20,
          maxScore: 25,
          percent: 80,
          passed: true,
          reviewStatus: "appeal_pending",
          parts: {
            writing: {
              items: [
                {
                  id: "wr-1",
                  sourceText: "Prompt",
                  userAnswer: "Answer",
                  correctAnswer: "Model",
                  status: "partial",
                  score: 0.5,
                  maxScore: 1,
                  scorePercent: 50,
                  gradedBy: "fallback",
                },
              ],
            },
          },
        };
      }
      return {};
    });
    apiMocks.patch.mockRejectedValueOnce(new Error("Network error"));
    apiMocks.post.mockResolvedValue({});

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(EntryExamResultsView, { examId: "ge-exam-1" }),
        ),
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="entry-review-btn-att-1"]')!.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });

    const pctInput = host.querySelector<HTMLInputElement>('[data-testid="entry-override-percent-wr-1"]')!;
    await act(async () => {
      setInputValue(pctInput, "90");
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="entry-panel-finalize-btn"]')!.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });

    // Finalize MUST be aborted, inline alert shown, modal NOT opened, draft preserved
    expect(apiMocks.post).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="entry-finalize-error"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="results-ready-modal"]')).toBeNull();
    expect(host.querySelector('[data-testid="entry-unsaved-edits-badge"]')).not.toBeNull();
  });

  it("supports room-scoped ?room=<roomId> filtering and opens Results Ready modal on bulk Finish & Finalize", async () => {
    const roomData = makeGeResults();
    roomData.filters = {
      ...roomData.filters,
      roomId: "room-42",
      roomPin: "654321",
      roomTitle: "Friday Live",
    } as typeof roomData.filters;
    apiMocks.get.mockResolvedValue(roomData);
    apiMocks.post.mockResolvedValue({
      examId: "ge-exam-1",
      roomId: "room-42",
      finalizedCount: 2,
      finalizedAt: "2026-12-28T13:00:00Z",
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(EntryExamResultsView, { examId: "ge-exam-1", initialRoomId: "room-42" }),
        ),
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });

    expect(apiMocks.get).toHaveBeenCalledWith(
      "/exams/ge-exam-1/results",
      expect.objectContaining({ room: "room-42" }),
    );
    expect(host.querySelector('[data-testid="entry-room-filter-banner"]')?.textContent).toContain("654321");

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="bulk-finalize-btn"]')!.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });

    expect(apiMocks.post).toHaveBeenCalledWith("/exams/ge-exam-1/results/finalize", { roomId: "room-42" });
    expect(host.querySelector('[data-testid="results-ready-modal"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="results-ready-download-xlsx"]')?.getAttribute("href")).toBe(
      "/api/backend/exams/ge-exam-1/results/export?format=xlsx&room=room-42&attempt_scope=first",
    );
    expect(host.querySelector('[data-testid="results-ready-download-pdf"]')?.getAttribute("href")).toBe(
      "/api/backend/exams/ge-exam-1/results/export?format=pdf&room=room-42&attempt_scope=first",
    );
  });
});
