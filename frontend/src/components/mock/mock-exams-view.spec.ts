// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import type { GeStoredExam } from "@/lib/general-english-checker";
import type { MockExamListItem } from "@/lib/types";

const navMocks = vi.hoisted(() => ({
  push: vi.fn(),
  searchTrack: null as string | null,
}));

const apiMocks = vi.hoisted(() => ({
  get: vi.fn(),
}));

const mockHookState = vi.hoisted(() => ({
  role: "student" as "student" | "teacher" | "admin" | "super_admin",
  program: "IELTS" as "IELTS" | "MULTILEVEL" | "SAT" | undefined,
  needsProgramSelection: false,
  exams: [] as MockExamListItem[],
  attempts: [] as unknown[],
  startMutate: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (key: string) => (key === "track" ? navMocks.searchTrack : null),
  }),
}));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children, ...rest }: React.ComponentProps<"a"> & { href: string }) =>
    React.createElement("a", { href, ...rest }, children),
  useRouter: () => ({ push: navMocks.push }),
}));

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: Record<string, unknown>) => {
    const node = ns.split(".").reduce<any>((tree, part) => tree?.[part], en);
    const resolved = key.split(".").reduce<any>((tree, part) => tree?.[part], node);
    const template = typeof resolved === "string" ? resolved : key;
    return template.replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? ""));
  },
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock("@/lib/api-client", () => ({
  api: apiMocks,
  ApiError: class ApiError extends Error {},
}));

vi.mock("@/hooks/use-me", () => ({
  useMe: () => ({
    data: { user: { id: "stu-1", role: mockHookState.role, name: "Student Ali" } },
  }),
}));

vi.mock("@/hooks/use-groups", () => ({
  useGroups: () => ({ data: [], isPending: false }),
}));

vi.mock("@/hooks/use-exam-programs", () => ({
  useStudentProgramScope: () => ({
    student: mockHookState.role === "student",
    program: mockHookState.program,
    owner: "stu-1",
    ready: true,
    needsProgramSelection: mockHookState.needsProgramSelection,
    accessPolicy: "STAFF_ASSIGNED",
  }),
}));

vi.mock("@/hooks/use-mock", () => ({
  useMockExams: () => ({
    data: mockHookState.exams,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useMyMockAttempts: () => ({
    data: mockHookState.attempts,
  }),
  useMockAttempts: () => ({ data: [], isLoading: false, isError: false }),
  useMockPurchases: () => ({ data: [], isLoading: false }),
  useConfirmMockPurchase: () => ({ mutate: vi.fn(), isPending: false }),
  usePurchaseMock: () => ({ mutate: vi.fn(), isPending: false, variables: null }),
  useDeleteMockExam: () => ({ mutateAsync: vi.fn() }),
  useStartMock: () => ({ mutate: mockHookState.startMutate, isPending: false }),
  useLiveExamRooms: () => ({ data: [], isPending: false, isLoading: false, refetch: vi.fn() }),
  useCreateLiveExamRoom: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useCloseLiveExamRoom: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useLiveExamRoomAction: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useLiveExamRoomMonitor: () => ({ data: null, isPending: false, refetch: vi.fn() }),
}));

import { MockExamsView, matchesCefrLevel, parseTrackParam } from "./mock-exams-view";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeMockExam(over: Partial<MockExamListItem>): MockExamListItem {
  return {
    id: "exam-1",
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

function makeGeExam(over: Partial<GeStoredExam>): GeStoredExam {
  return {
    id: "ge-entry-1",
    title: "IELTS Entry Exam (Fundamental → IELTS)",
    description: "4-part proctored transition exam assessing translation, grammar, and reading.",
    targetLevel: "B1-B2",
    durationMinutes: 90,
    isPublished: true,
    examSubtype: "ielts_entry_exam",
    passingScorePercent: 70,
    strictProctoring: true,
    maxScores: { partA: 30, partB: 30, partC: 40, partD: 5, total: 105 },
    counts: {
      grammar: 40,
      reading: 5,
      writing: 30,
      total: 75,
      partA: 15,
      partB: 15,
      partC: 40,
      partD: 5,
      maxScore: 105,
    },
    examSpec: {} as GeStoredExam["examSpec"],
    ...over,
  };
}

describe("MockExamsView — 4-Tab Hub, Open Access & Contextual Filters", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    navMocks.push.mockReset();
    navMocks.searchTrack = null;
    apiMocks.get.mockReset();
    mockHookState.role = "student";
    mockHookState.program = "IELTS";
    mockHookState.needsProgramSelection = false;
    mockHookState.attempts = [];
    mockHookState.startMutate.mockReset();

    mockHookState.exams = [
      makeMockExam({ id: "ielts-1", type: "ielts_academic", title: "IELTS Academic Mock 1" }),
      makeMockExam({
        id: "ml-b2",
        type: "multilevel",
        title: "Multi-Level CEFR B2 Mock",
        level: "B2",
        practiceLevel: "B2",
      }),
      makeMockExam({
        id: "ml-c1",
        type: "multilevel",
        title: "Multi-Level CEFR C1 Mock",
        level: "C1",
        practiceLevel: "C1",
      }),
      makeMockExam({
        id: "sat-1",
        type: "sat",
        title: "Digital SAT Full Practice 1",
        skills: ["rw_module_1", "rw_module_2", "math_module_1", "math_module_2"],
        questionCount: 98,
        durationMinutes: 134,
      }),
    ];

    apiMocks.get.mockImplementation(async (url: string) => {
      if (url === "/general-english/exams") {
        return {
          exams: [
            makeGeExam({ id: "ge-entry-1" }),
            makeGeExam({
              id: "ge-draft-dummy",
              title: "General English Diagnostic Exam (A1–C1)",
              examSubtype: "general_english",
              isPublished: false,
              targetLevel: "A1-C1",
              counts: { grammar: 3, reading: 2, writing: 2, total: 7 },
            }),
          ],
        };
      }
      return [];
    });

    window.history.replaceState(null, "", "/en/mock");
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

  async function renderView() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(MockExamsView),
        ),
      );
    });
    // Flush async /general-english/exams TanStack Query resolution
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("renders all 4 tabs with live counts and never dumps General English cards underneath IELTS", async () => {
    await renderView();

    const ieltsTab = document.querySelector<HTMLButtonElement>('[data-testid="mock-track-tab-ielts"]');
    const mlTab = document.querySelector<HTMLButtonElement>('[data-testid="mock-track-tab-multilevel"]');
    const satTab = document.querySelector<HTMLButtonElement>('[data-testid="mock-track-tab-sat"]');
    const geTab = document.querySelector<HTMLButtonElement>('[data-testid="mock-track-tab-general_english"]');

    expect(ieltsTab).not.toBeNull();
    expect(mlTab).not.toBeNull();
    expect(satTab).not.toBeNull();
    expect(geTab).not.toBeNull();

    // Live counts (unpublished dummy diagnostic exam is filtered out for students)
    expect(document.querySelector('[data-testid="mock-track-count-ielts"]')?.textContent).toBe("1");
    expect(document.querySelector('[data-testid="mock-track-count-multilevel"]')?.textContent).toBe("2");
    expect(document.querySelector('[data-testid="mock-track-count-sat"]')?.textContent).toBe("1");
    expect(document.querySelector('[data-testid="mock-track-count-general_english"]')?.textContent).toBe("1");

    // IELTS tab shows IELTS card ONLY — no stray General English section or cards underneath
    expect(document.querySelector('[data-testid="mock-card-ielts-1"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="mock-ge-exams-section"]')).toBeNull();
    expect(document.querySelector('[data-testid="mock-ge-card-ge-entry-1"]')).toBeNull();

    // A1–C1 level filter is hidden on IELTS
    expect(document.querySelector('[data-testid="mock-level-filter"]')).toBeNull();
  });

  it("switches cleanly to General English, displays IELTS Entry Exam with direct start link, and hides draft dummy exam", async () => {
    // Even if student has needsProgramSelection=true (unassigned / Fundamental), all 4 tabs remain open!
    mockHookState.needsProgramSelection = true;
    mockHookState.program = undefined;

    await renderView();

    const geTab = document.querySelector<HTMLButtonElement>('[data-testid="mock-track-tab-general_english"]')!;
    await act(async () => geTab.click());

    expect(geTab.getAttribute("aria-selected")).toBe("true");
    expect(window.location.search).toContain("track=general_english");

    // Prominent IELTS Entry Exam card is shown; unpublished 7-question dummy is hidden
    const entryCard = document.querySelector('[data-testid="mock-ge-card-ge-entry-1"]');
    expect(entryCard).not.toBeNull();
    expect(entryCard?.textContent).toContain("IELTS Entry Exam (Fundamental → IELTS)");
    expect(entryCard?.textContent).toContain("105 marks");
    expect(entryCard?.textContent).toContain("Pass: 70%+");
    expect(document.querySelector('[data-testid="mock-ge-card-ge-draft-dummy"]')).toBeNull();

    const startLink = document.querySelector<HTMLAnchorElement>('[data-testid="mock-ge-start-ge-entry-1"]');
    expect(startLink?.getAttribute("href")).toBe("/mock/general-english/ge-entry-1");

    // Level filter IS shown on General English
    expect(document.querySelector('[data-testid="mock-level-filter"]')).not.toBeNull();
  });

  it("links published standard General English exams directly to /mock/general-english/[id]", async () => {
    apiMocks.get.mockImplementation(async (url: string) => {
      if (url === "/general-english/exams") {
        return {
          exams: [
            makeGeExam({ id: "ge-entry-1" }),
            makeGeExam({
              id: "ge-proctored-1",
              title: "General English B1 Placement Exam",
              examSubtype: "general_english",
              isPublished: true,
              targetLevel: "B1",
              counts: { grammar: 10, reading: 5, writing: 5, total: 20 },
            }),
          ],
        };
      }
      return [];
    });

    navMocks.searchTrack = "general_english";
    await renderView();

    const entryStart = document.querySelector<HTMLAnchorElement>('[data-testid="mock-ge-start-ge-entry-1"]');
    const geStart = document.querySelector<HTMLAnchorElement>('[data-testid="mock-ge-start-ge-proctored-1"]');
    expect(entryStart?.getAttribute("href")).toBe("/mock/general-english/ge-entry-1");
    expect(geStart?.getAttribute("href")).toBe("/mock/general-english/ge-proctored-1");
  });

  it("shows A1–C1 level filter on Multi-Level (CEFR), hides it on Digital SAT, and remembers filter per tab", async () => {
    await renderView();

    // Switch to Multi-Level (CEFR)
    const mlTab = document.querySelector<HTMLButtonElement>('[data-testid="mock-track-tab-multilevel"]')!;
    await act(async () => mlTab.click());
    expect(window.location.search).toContain("track=multilevel");
    expect(document.querySelector('[data-testid="mock-level-filter"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="mock-card-ml-b2"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="mock-card-ml-c1"]')).not.toBeNull();

    // Filter Multi-Level to B2
    const b2Pill = document.querySelector<HTMLButtonElement>('[data-testid="mock-level-pill-B2"]')!;
    await act(async () => b2Pill.click());
    expect(document.querySelector('[data-testid="mock-card-ml-b2"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="mock-card-ml-c1"]')).toBeNull();

    // Switch to Digital SAT -> level filter disappears, SAT card shows cleanly
    const satTab = document.querySelector<HTMLButtonElement>('[data-testid="mock-track-tab-sat"]')!;
    await act(async () => satTab.click());
    expect(window.location.search).toContain("track=sat");
    expect(document.querySelector('[data-testid="mock-level-filter"]')).toBeNull();
    expect(document.querySelector('[data-testid="mock-card-sat-1"]')).not.toBeNull();

    // Switch back to Multi-Level -> B2 filter is cleanly remembered
    await act(async () => mlTab.click());
    expect(document.querySelector('[data-testid="mock-card-ml-b2"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="mock-card-ml-c1"]')).toBeNull();
  });

  it("initializes directly to ?track=general_english from URL query param", async () => {
    navMocks.searchTrack = "general_english";
    await renderView();

    const geTab = document.querySelector<HTMLButtonElement>('[data-testid="mock-track-tab-general_english"]');
    expect(geTab?.getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector('[data-testid="mock-ge-card-ge-entry-1"]')).not.toBeNull();
  });

  it("parses track aliases and matches CEFR level ranges accurately", () => {
    expect(parseTrackParam("ielts")).toBe("ielts");
    expect(parseTrackParam("cefr")).toBe("multilevel");
    expect(parseTrackParam("SAT")).toBe("sat");
    expect(parseTrackParam("general_english")).toBe("general_english");
    expect(parseTrackParam("unknown")).toBeNull();

    expect(matchesCefrLevel("B1-B2", "IELTS Entry Exam", "B1")).toBe(true);
    expect(matchesCefrLevel("B1-B2", "IELTS Entry Exam", "B2")).toBe(true);
    expect(matchesCefrLevel("B1-B2", "IELTS Entry Exam", "C1")).toBe(false);
    expect(matchesCefrLevel("A1–C1", "Diagnostic", "A2")).toBe(true);
    expect(matchesCefrLevel("B2", "CEFR Mock", "B2")).toBe(true);
    expect(matchesCefrLevel("B2", "CEFR Mock", "B1")).toBe(false);
  });

  it("replaces Start Proctored/Entry Exam CTA with Create Live Room (PIN), Results, and Preview for teacher/admin/super_admin, shows Draft badge and clean Part 3: Writing chip", async () => {
    for (const staffRole of ["teacher", "admin", "super_admin"] as const) {
      await act(async () => {
        root.unmount();
      });
      root = createRoot(host);
      mockHookState.role = staffRole;
      navMocks.searchTrack = "general_english";
      window.history.replaceState(null, "", "/en/mock?track=general_english");
      await renderView();

      const entryCard = document.querySelector('[data-testid="mock-ge-card-ge-entry-1"]');
      const draftCard = document.querySelector('[data-testid="mock-ge-card-ge-draft-dummy"]');
      expect(entryCard).not.toBeNull();
      expect(draftCard).not.toBeNull();

      // Staff NEVER sees student proctoring start CTAs on either card
      expect(document.querySelector('[data-testid="mock-ge-start-ge-entry-1"]')).toBeNull();
      expect(document.querySelector('[data-testid="mock-ge-start-ge-draft-dummy"]')).toBeNull();
      expect(entryCard?.textContent).not.toContain("Start Proctored Exam");
      expect(entryCard?.textContent).not.toContain("Start Entry Exam");
      expect(draftCard?.textContent).not.toContain("Start Proctored Exam");

      // Staff sees Create Live Room (PIN), Results, and Preview (non-proctored ?preview=1)
      const liveBtn = document.querySelector<HTMLButtonElement>('[data-testid="mock-ge-live-room-ge-entry-1"]');
      const resultsLink = document.querySelector<HTMLAnchorElement>('[data-testid="mock-ge-results-ge-entry-1"]');
      const previewLink = document.querySelector<HTMLAnchorElement>('[data-testid="mock-ge-preview-ge-entry-1"]');
      expect(liveBtn?.textContent).toContain("Create Live Room (PIN)");
      expect(resultsLink?.getAttribute("href")).toBe("/exam-builder/ge-entry-1/entry-results");
      expect(previewLink?.getAttribute("href")).toBe("/mock/general-english/ge-entry-1?preview=1");

      // Draft GE card displays singular Draft badge and clean "Part 3: Writing" chip (no truncated "(UZ...")
      expect(draftCard?.textContent).toContain("Draft");
      expect(draftCard?.textContent).not.toContain("Drafts");
      expect(draftCard?.textContent).toContain("Part 3: Writing");
      expect(draftCard?.textContent).not.toContain("(UZ");

      // Clicking Create Live Room (PIN) opens the Live Exam Room tab with exam pre-selected
      await act(async () => liveBtn!.click());
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const examSelect = document.querySelector<HTMLSelectElement>('select');
      expect(examSelect).not.toBeNull();
      expect(examSelect?.value).toBe("ge-entry-1");
    }
  });
});
