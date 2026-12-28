// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import { DEFAULT_GENERAL_ENGLISH_EXAM, type GeStoredExam } from "@/lib/general-english-checker";
import { DEFAULT_ENTRY_EXAM_TEMPLATE } from "@/lib/entry-exam";

const { apiMocks, MockApiError } = vi.hoisted(() => {
  class HoistedApiError extends Error {
    constructor(
      public readonly code: string,
      message: string,
      public readonly status: number,
    ) {
      super(message);
      this.name = "ApiError";
    }
  }
  return {
    apiMocks: {
      get: vi.fn(),
      post: vi.fn(),
    },
    MockApiError: HoistedApiError,
  };
});

vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children, ...rest }: React.ComponentProps<"a"> & { href: string }) =>
    React.createElement("a", { href, ...rest }, children),
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: Record<string, unknown>) => {
    const walk = (tree: unknown, part: string) =>
      tree && typeof tree === "object" ? (tree as Record<string, unknown>)[part] : undefined;
    const node = ns.split(".").reduce<unknown>(walk, en);
    const resolved = key.split(".").reduce<unknown>(walk, node);
    const template = typeof resolved === "string" ? resolved : key;
    return template.replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? ""));
  },
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/lib/api-client", () => ({
  api: apiMocks,
  ApiError: MockApiError,
  getAttemptSignature: () => "sig",
  PROCTOR_LOCKED_EVENT: "bw-proctor-locked",
}));

import { GeneralEnglishExamPageView } from "./GeneralEnglishExamPageView";

const STORED_GE_EXAM: GeStoredExam = {
  id: "ge-proctored-uuid-1",
  title: "General English B2 Proctored Exam",
  description: "Full 3-part General English placement exam.",
  targetLevel: "B2",
  durationMinutes: 45,
  isPublished: true,
  examSubtype: "general_english",
  counts: { grammar: 3, reading: 2, writing: 2, total: 7 },
  examSpec: {
    ...DEFAULT_GENERAL_ENGLISH_EXAM,
    title: "General English B2 Proctored Exam",
    durationMinutes: 45,
  },
};

const STORED_ENTRY_EXAM: GeStoredExam = {
  id: "entry-exam-uuid-2",
  title: DEFAULT_ENTRY_EXAM_TEMPLATE.title,
  description: DEFAULT_ENTRY_EXAM_TEMPLATE.description,
  targetLevel: DEFAULT_ENTRY_EXAM_TEMPLATE.targetLevel,
  durationMinutes: 60,
  isPublished: true,
  examSubtype: "ielts_entry_exam",
  passingScorePercent: 70,
  strictProctoring: true,
  maxScores: { partA: 30, partB: 30, partC: 40, partD: 5, total: 105 },
  counts: {
    grammar: 38,
    reading: 5,
    writing: 30,
    total: 73,
    partA: 15,
    partB: 15,
    partC: 38,
    partD: 5,
    maxScore: 105,
  },
  examSpec: {
    ...DEFAULT_ENTRY_EXAM_TEMPLATE,
    strictProctoring: false,
  },
};

const DRAFT_ENTRY_EXAM: GeStoredExam = {
  ...STORED_ENTRY_EXAM,
  id: "draft-entry-uuid-3",
  title: "Closed In-Class Draft Entry Exam",
  isPublished: false,
};

describe("GeneralEnglishExamPageView — Direct Launch for General English & IELTS Entry Exams", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    sessionStorage.clear();
    apiMocks.get.mockReset();
    apiMocks.post.mockReset();
    apiMocks.get.mockImplementation(async (url: string) => {
      if (url === `/general-english/exams/${STORED_GE_EXAM.id}`) {
        return { exam: STORED_GE_EXAM };
      }
      if (url === `/general-english/exams/${STORED_ENTRY_EXAM.id}`) {
        return { exam: STORED_ENTRY_EXAM };
      }
      if (url.startsWith(`/general-english/exams/${DRAFT_ENTRY_EXAM.id}?room=`)) {
        return { exam: DRAFT_ENTRY_EXAM };
      }
      if (url.startsWith("/general-english/exams/")) {
        throw new MockApiError("TEST_NOT_FOUND", "General English exam not found.", 404);
      }
      return {};
    });

    window.history.replaceState(null, "", "/en/mock/general-english/ge-proctored-uuid-1");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  async function renderPage(
    examId: string,
    extraProps?: { liveRoomId?: string | null; liveRoomPin?: string | null },
  ) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(GeneralEnglishExamPageView, {
            examId,
            autoStart: true,
            ...extraProps,
          }),
        ),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("launches GeneralEnglishExamRunner directly with ExamLocker, timer, progress bar, and clean submission", async () => {
    apiMocks.post.mockResolvedValueOnce({
      examTitle: STORED_GE_EXAM.title,
      totalScore: 7,
      maxScore: 7,
      percentage: 100,
      cefrLevel: "C1",
      violationsCount: 0,
      ieltsReadiness: {
        ready: true,
        verdictCode: "ready_for_ielts",
        label: "Ready for IELTS",
        weakestPart: "writing",
        summary: "Strong C1 foundation.",
      },
      parts: {
        grammar: { score: 3, maxScore: 3, accuracy: 100, items: [] },
        reading: { score: 2, maxScore: 2, accuracy: 100, items: [] },
        writing: { score: 2, maxScore: 2, accuracy: 100, items: [] },
      },
    });

    await renderPage(STORED_GE_EXAM.id);

    // Launches directly in active proctored exam mode (does not redirect back to /mock)
    expect(window.location.pathname).toBe("/en/mock/general-english/ge-proctored-uuid-1");
    expect(host.querySelector('[data-testid="ge-proctored-exam"]')).not.toBeNull();
    // Back to Exams MUST be hidden while the exam is active
    expect(host.querySelector('[data-testid="ge-back-to-exams"]')).toBeNull();
    expect(host.querySelector('[data-testid="ge-exam-timer"]')?.textContent).toContain("45:00");
    expect(host.querySelector('[data-testid="exam-progress-bar"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="ge-exam-part-grammar"]')).not.toBeNull();
    expect(host.textContent).toContain("General English B2 Proctored Exam");

    // Verify Reading and Writing parts switch cleanly
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="ge-exam-tab-reading"]')!.click());
    expect(host.querySelector('[data-testid="ge-exam-part-reading"]')).not.toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="ge-exam-tab-writing"]')!.click());
    expect(host.querySelector('[data-testid="ge-exam-part-writing"]')).not.toBeNull();

    // Submit calls /general-english/evaluate-exam with selected examId and renders results
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="ge-submit-exam-btn"]')!.click());
    expect(apiMocks.post).toHaveBeenCalledWith(
      "/general-english/evaluate-exam",
      expect.objectContaining({ examId: STORED_GE_EXAM.id }),
    );
    expect(host.querySelector('[data-testid="ge-exam-results"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="ge-result-cefr"]')?.textContent).toContain("C1");
    // Back to Exams reappears cleanly after submission
    expect(host.querySelector('[data-testid="ge-back-to-exams"]')).not.toBeNull();
  });

  it("launches EntryExamRunner directly for ielts_entry_exam with all 4 parts and submits to /exams/[id]/entry-submit", async () => {
    window.history.replaceState(null, "", `/en/mock/general-english/${STORED_ENTRY_EXAM.id}`);
    apiMocks.post.mockResolvedValueOnce({
      attemptId: "entry-att-1",
      examId: STORED_ENTRY_EXAM.id,
      examTitle: STORED_ENTRY_EXAM.title,
      status: "completed",
      gradingStatus: "COMPLETED",
      passingScorePercent: 70,
      partAScore: 24,
      partAMax: 30,
      partBScore: 24,
      partBMax: 30,
      partCScore: 34,
      partCMax: 40,
      partDScore: 4,
      partDMax: 5,
      totalScore: 86,
      maxScore: 105,
      percent: 82,
      passed: true,
      violationsCount: 0,
      parts: {
        partA: { score: 24, maxScore: 30, items: [] },
        partB: { score: 24, maxScore: 30, items: [] },
        partC: { score: 34, maxScore: 40, items: [] },
        partD: { score: 4, maxScore: 5, items: [] },
      },
    });

    await renderPage(STORED_ENTRY_EXAM.id);

    expect(window.location.pathname).toBe(`/en/mock/general-english/${STORED_ENTRY_EXAM.id}`);
    expect(host.querySelector('[data-testid="entry-proctored-exam"]')).not.toBeNull();
    // Back to Exams MUST be hidden while the Entry Exam is active
    expect(host.querySelector('[data-testid="ge-back-to-exams"]')).toBeNull();
    expect(host.querySelector('[data-testid="exam-progress-bar"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="entry-section-partA"]')).not.toBeNull();

    // Switch through Parts B, C, D
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="entry-tab-partB"]')!.click());
    expect(host.querySelector('[data-testid="entry-section-partB"]')).not.toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="entry-tab-partC"]')!.click());
    expect(host.querySelector('[data-testid="entry-section-partC"]')).not.toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="entry-tab-partD"]')!.click());
    expect(host.querySelector('[data-testid="entry-section-partD"]')).not.toBeNull();

    // Submit posts to /exams/<examId>/entry-submit and displays pass badge
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="entry-submit-exam-btn"]')!.click());
    expect(apiMocks.post).toHaveBeenCalledWith(
      `/exams/${STORED_ENTRY_EXAM.id}/entry-submit`,
      expect.objectContaining({ answers: expect.any(Object), violations: [] }),
    );
    expect(host.querySelector('[data-testid="entry-exam-results"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="entry-pass-fail-badge"]')?.textContent).toContain("Passed");
    // Back to Exams reappears cleanly after submission
    expect(host.querySelector('[data-testid="ge-back-to-exams"]')).not.toBeNull();
  });

  it("shows not-found state with back link when examId does not exist", async () => {
    await renderPage("non-existent-id");

    expect(host.querySelector('[data-testid="ge-proctored-exam"]')).toBeNull();
    expect(host.querySelector('[data-testid="entry-proctored-exam"]')).toBeNull();
    expect(host.textContent).toContain("Exam not found or no longer published.");
    const back = host.querySelector<HTMLAnchorElement>('[data-testid="ge-back-to-exams"]');
    expect(back?.getAttribute("href")).toBe("/mock?track=general_english");
  });

  it("forwards room query param when loading a Draft exam from a Live Exam Room and forwards roomId on submit", async () => {
    const roomId = "77c80eea-1807-4167-b813-a0d7fa268ad";
    const pin = "624963";
    window.history.replaceState(
      null,
      "",
      `/en/mock/general-english/${DRAFT_ENTRY_EXAM.id}?room=${roomId}&pin=${pin}`,
    );
    apiMocks.post.mockResolvedValueOnce({
      attemptId: "entry-live-att-1",
      examId: DRAFT_ENTRY_EXAM.id,
      examTitle: DRAFT_ENTRY_EXAM.title,
      status: "completed",
      gradingStatus: "COMPLETED",
      passingScorePercent: 70,
      partAScore: 24,
      partAMax: 30,
      partBScore: 24,
      partBMax: 30,
      partCScore: 34,
      partCMax: 40,
      partDScore: 4,
      partDMax: 5,
      totalScore: 86,
      maxScore: 105,
      percent: 82,
      passed: true,
      violationsCount: 0,
      parts: {
        partA: { score: 24, maxScore: 30, items: [] },
        partB: { score: 24, maxScore: 30, items: [] },
        partC: { score: 34, maxScore: 40, items: [] },
        partD: { score: 4, maxScore: 5, items: [] },
      },
    });

    await renderPage(DRAFT_ENTRY_EXAM.id, { liveRoomId: roomId, liveRoomPin: pin });

    expect(apiMocks.get).toHaveBeenCalledWith(
      `/general-english/exams/${DRAFT_ENTRY_EXAM.id}?room=${encodeURIComponent(roomId)}`,
    );
    expect(host.querySelector('[data-testid="entry-proctored-exam"]')).not.toBeNull();

    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-testid="entry-submit-exam-btn"]')!.click(),
    );
    expect(apiMocks.post).toHaveBeenCalledWith(
      `/exams/${DRAFT_ENTRY_EXAM.id}/entry-submit`,
      expect.objectContaining({ roomId, roomPin: pin }),
    );
  });

  it("shows a specific closed-room message when the Live Exam Room was closed", async () => {
    const roomId = "closed-room-99";
    apiMocks.get.mockRejectedValueOnce(
      new MockApiError("LIVE_ROOM_CLOSED", "This live exam room has been closed.", 404),
    );
    window.history.replaceState(
      null,
      "",
      `/en/mock/general-english/${DRAFT_ENTRY_EXAM.id}?room=${roomId}&pin=112233`,
    );

    await renderPage(DRAFT_ENTRY_EXAM.id, { liveRoomId: roomId, liveRoomPin: "112233" });

    expect(host.querySelector('[data-testid="entry-proctored-exam"]')).toBeNull();
    expect(host.textContent).toContain("This live exam room has been closed by the teacher.");
    expect(host.textContent).not.toContain("Exam not found or no longer published.");
  });
});
