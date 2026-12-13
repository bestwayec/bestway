// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enMessages from "../../../messages/en.json";

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
  api: apiMock,
  apiClient: apiMock,
  ApiError: class ApiError extends Error {
    status = 400;
  },
}));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href, ...props }: React.ComponentProps<"a"> & { href: string }) =>
    React.createElement("a", { href, ...props }, children),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

function lookupKey(ns: string, key: string): string {
  const parts = `${ns}.${key}`.split(".");
  let cur: unknown = enMessages;
  for (const part of parts) {
    if (cur && typeof cur === "object" && part in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return key;
    }
  }
  return typeof cur === "string" ? cur : key;
}

const translatorCache = new Map<string, (key: string, values?: Record<string, unknown>) => string>();

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => {
    let fn = translatorCache.get(ns);
    if (!fn) {
      fn = (key: string, values?: Record<string, unknown>) => {
        let msg = lookupKey(ns, key);
        if (values) {
          for (const [k, v] of Object.entries(values)) {
            msg = msg.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
          }
        }
        return msg;
      };
      translatorCache.set(ns, fn);
    }
    return fn;
  },
}));

vi.mock("@/hooks/use-me", () => ({
  useMe: () => ({ data: { user: { id: "stu-1", role: "student" } } }),
}));

import { VocabularyCatalogView, matchesExamTrack } from "./VocabularyCatalogView";
import { VocabularyGroupReport } from "@/components/teacher/VocabularyGroupReport";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("Phase 4: Vocabulary Catalog exam tracks, Runner launch links & Group Report", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.post.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("matchesExamTrack filters IELTS, Multilevel, and SAT sets cleanly", () => {
    expect(matchesExamTrack({ examTrack: "ielts", level: "B2" }, "ielts")).toBe(true);
    expect(matchesExamTrack({ examTrack: "general", level: "IELTS" }, "ielts")).toBe(true);
    expect(matchesExamTrack({ examTrack: "sat", level: "SAT" }, "sat")).toBe(true);
    expect(matchesExamTrack({ examTrack: "ielts", level: "B2" }, "sat")).toBe(false);
    expect(matchesExamTrack({ examTrack: "multilevel", level: "B1" }, "multilevel")).toBe(true);
    expect(matchesExamTrack({ examTrack: "general", level: "B1" }, "all")).toBe(true);
  });

  it("renders exam track tabs, assigned vocab homework cards with Play Runner, and My Saved Words tab", async () => {
    apiMock.get.mockImplementation((url: string) => {
      if (url === "/v1/vocabulary/sets") {
        return Promise.resolve([
          {
            id: "set-ielts-1",
            title: "IELTS Academic Core",
            level: "IELTS",
            examTrack: "ielts",
            wordCount: 24,
            createdAt: "2026-12-10T10:00:00Z",
          },
          {
            id: "set-sat-1",
            title: "Digital SAT Reading Words",
            level: "SAT",
            examTrack: "sat",
            wordCount: 30,
            createdAt: "2026-12-11T10:00:00Z",
          },
        ]);
      }
      if (url === "/v1/vocabulary/srs/stats") {
        return Promise.resolve({
          totalWeakWords: 2,
          totalMasteredWords: 1,
          weakWords: [
            { id: "w1", english: "ephemeral", uzbek: "vaqtinchalik", isMastered: false },
            { id: "w2", english: "scrutinize", uzbek: "sinchiklab tekshirmoq", isMastered: false },
          ],
        });
      }
      if (url === "/student/my-assignments") {
        return Promise.resolve([
          {
            id: "hw-runner-1",
            title: "Unit 5 Runner Challenge",
            cohort_name: "IELTS Morning",
            vocabulary_set_id: "set-ielts-1",
            vocabulary_activity: "runner",
            deadline: "2026-12-20T20:00:00Z",
            status: "pending",
            score_percent: null,
            is_submitted: false,
          },
        ]);
      }
      if (url.includes("/history")) {
        return Promise.resolve({ entries: [], page: 1, hasNext: false });
      }
      return Promise.resolve([]);
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(VocabularyCatalogView, { userRole: "student" }),
        ),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    // Assigned vocabulary homework card shows direct Play Runner link
    expect(container.querySelector('[data-testid="vocab-assigned-section"]')).not.toBeNull();
    const assignedRunnerBtn = container.querySelector('[data-testid="assigned-play-runner-hw-runner-1"]');
    expect(assignedRunnerBtn?.closest("a")?.getAttribute("href")).toBe("/vocabulary/runner?assignmentId=hw-runner-1");

    // Set cards have Play Runner links
    const ieltsRunnerBtn = container.querySelector('[data-testid="set-play-runner-set-ielts-1"]');
    expect(ieltsRunnerBtn?.closest("a")?.getAttribute("href")).toBe("/vocabulary/runner?setId=set-ielts-1");

    // Filter to SAT tab -> hides IELTS set, keeps SAT set
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="vocab-track-tab-sat"]')!.click();
    });
    expect(container.textContent).toContain("Digital SAT Reading Words");
    expect(container.querySelector('[data-testid="set-play-runner-set-ielts-1"]')).toBeNull();

    // Switch to My Saved Words tab -> shows saved words and Play in Runner CTA
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="vocab-track-tab-saved"]')!.click();
    });
    expect(container.querySelector('[data-testid="vocab-saved-words-panel"]')).not.toBeNull();
    expect(container.textContent).toContain("ephemeral");
    const savedRunnerBtn = container.querySelector('[data-testid="saved-play-runner-btn"]');
    expect(savedRunnerBtn?.closest("a")?.getAttribute("href")).toBe("/vocabulary/runner?mode=missed");
  });

  it("VocabularyGroupReport renders per-student Runner completion, best score, accuracy, and most-missed words", async () => {
    apiMock.get.mockResolvedValue({
      setId: "set-ielts-1",
      title: "IELTS Academic Core",
      level: "IELTS",
      examTrack: "ielts",
      totalWords: 24,
      totalAttempts: 1,
      averagePercentage: 88,
      roster: [],
      hardestWords: [
        { wordId: "w1", english: "mitigate", uzbek: "yumshatmoq", mistakeCount: 4 },
      ],
      runnerSummary: {
        totalRuns: 3,
        uniquePlayers: 2,
        averageScore: 1450,
        averageAccuracy: 86.5,
        bestScore: 1800,
      },
      runnerRoster: [
        {
          studentId: "stu-1",
          studentName: "Aziza Karimova",
          phone: "+998901234567",
          bestScore: 1800,
          accuracyPercent: 92.0,
          bestStreak: 7,
          runsCount: 2,
          xpEarned: 110,
          missedCount: 1,
          completed: true,
          lastPlayedAt: "2026-12-13T10:00:00Z",
        },
      ],
    });

    await act(async () => {
      root.render(React.createElement(VocabularyGroupReport, { setId: "set-ielts-1" }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="report-runner-players"]')?.textContent).toBe("2");
    expect(container.querySelector('[data-testid="report-most-missed"]')?.textContent).toContain("mitigate");
    expect(container.querySelector('[data-testid="report-runner-table"]')?.textContent).toContain("Aziza Karimova");
    expect(container.querySelector('[data-testid="report-runner-table"]')?.textContent).toContain("1800");
    expect(container.querySelector('[data-testid="report-runner-table"]')?.textContent).toContain("92%");
  });
});
