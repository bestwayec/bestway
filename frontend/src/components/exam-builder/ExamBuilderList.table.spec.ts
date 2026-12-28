// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import type { GeStoredExam } from "@/lib/general-english-checker";
import type { MockExamListItem } from "@/lib/types";

const apiMocks = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
  post: vi.fn(),
}));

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
  ApiError: class ApiError extends Error {
    code = "ERR";
  },
}));

const userState = vi.hoisted(() => ({
  id: "sa-1",
  role: "super_admin" as "super_admin" | "admin" | "teacher" | "student",
}));

vi.mock("@/hooks/use-me", () => ({
  useMe: () => ({
    data: { user: { id: userState.id, role: userState.role, name: "Staff User" } },
  }),
}));

const mockExamsData: MockExamListItem[] = [
  {
    id: "mock-ielts-1",
    type: "ielts_academic",
    profile: "full_mock",
    title: "IELTS Academic Practice Test 1",
    description: null,
    level: "B2",
    isDemo: false,
    isPublished: true,
    ready: true,
    canEdit: true,
    skills: ["listening", "reading", "writing", "speaking"],
    questionCount: 83,
    durationMinutes: 165,
    price: 0,
    access: "granted",
    imported: null,
  },
  {
    id: "mock-sat-1",
    type: "sat",
    profile: "full_mock",
    title: "Digital SAT Full Practice Test 1",
    description: null,
    level: null,
    isDemo: false,
    isPublished: false,
    ready: true,
    canEdit: true,
    skills: ["rw_module_1", "rw_module_2", "math_module_1", "math_module_2"],
    questionCount: 98,
    durationMinutes: 134,
    price: 0,
    access: "granted",
    imported: null,
  },
];

vi.mock("./JsonImportDialog", () => ({
  JsonImportDialog: () => null,
}));

vi.mock("@/hooks/use-mock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-mock")>();
  return {
    ...actual,
    useMockExams: () => ({
      data: mockExamsData,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    }),
    useCloneMockExam: () => ({ mutate: vi.fn(), isPending: false, variables: null }),
    useExportExam: () => ({ mutate: vi.fn(), isPending: false, variables: null }),
    useExamLifecycle: () => ({ mutate: vi.fn(), isPending: false, variables: null }),
    useDeleteMockExam: () => ({ mutate: vi.fn(), isPending: false, variables: null }),
    useUpdateMockExamAny: () => ({ mutate: vi.fn(), isPending: false, variables: null }),
  };
});

import { ExamBuilderList } from "./ExamBuilderList";

const geExamFixture: GeStoredExam = {
  id: "ge-entry-1",
  title: "Entry Exam for IELTS Group (Fundamental → IELTS)",
  description: "Entry exam",
  targetLevel: "Fundamental → IELTS",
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
  examSpec: {} as GeStoredExam["examSpec"],
};

const geDraftFixture: GeStoredExam = {
  ...geExamFixture,
  id: "ge-draft-1",
  title: "General English Diagnostic Draft",
  examSubtype: "general_english",
  isPublished: false,
};

describe("ExamBuilderList — Responsive Table Left-Edge Protection (1366x768) & Row Parity", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    userState.id = "sa-1";
    userState.role = "super_admin";
    apiMocks.get.mockResolvedValue({ exams: [geExamFixture, geDraftFixture] });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  async function renderList() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(ExamBuilderList),
        ),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("renders a keyboard-scrollable table region with sticky left-padded Exam Title column and wrapping summary cells", async () => {
    await renderList();

    const wrapper = host.querySelector<HTMLDivElement>('[data-testid="exam-builder-table-wrapper"]');
    expect(wrapper).not.toBeNull();
    expect(wrapper?.getAttribute("role")).toBe("region");
    expect(wrapper?.getAttribute("tabindex")).toBe("0");
    expect(wrapper?.className).toContain("overflow-x-auto");
    expect(wrapper?.className).toContain("max-w-full");

    const table = wrapper?.querySelector("table");
    expect(table?.className).toContain("border-separate");
    expect(table?.className).toContain("border-spacing-0");

    // Header first column is sticky on the left with generous left padding (pl-5) and theme-safe surface bg
    const titleHeader = wrapper?.querySelector("thead th");
    expect(titleHeader?.className).toContain("sticky");
    expect(titleHeader?.className).toContain("left-0");
    expect(titleHeader?.className).toContain("pl-5");
    expect(titleHeader?.className).toContain("bg-surface");

    // Both General English and standard Mock rows keep the first column sticky & unclipped with semantic hover bg
    const firstCells = Array.from(wrapper?.querySelectorAll("tbody tr td:first-child") ?? []);
    expect(firstCells.length).toBe(4);
    for (const cell of firstCells) {
      expect(cell.className).toContain("sticky");
      expect(cell.className).toContain("left-0");
      expect(cell.className).toContain("pl-5");
      expect(cell.className).toContain("bg-surface");
      expect(cell.className).toContain("group-hover:bg-surface-hover");
    }

    // Summary cells allow wrapping instead of forcing horizontal overflow via whitespace-nowrap
    const summaryCells = Array.from(wrapper?.querySelectorAll("tbody tr td:nth-child(5)") ?? []);
    expect(summaryCells.length).toBe(4);
    for (const cell of summaryCells) {
      expect(cell.className).not.toContain("whitespace-nowrap");
    }
  });

  it("renders singular Draft badges, zero duplicate delete buttons on mock rows, full General English row action parity, and long-title tooltip", async () => {
    await renderList();

    const wrapper = host.querySelector<HTMLDivElement>('[data-testid="exam-builder-table-wrapper"]')!;

    // Draft GE & Draft Digital SAT rows display singular "Draft" (NEVER plural "Drafts")
    const draftGeRow = wrapper.querySelector<HTMLTableRowElement>('[data-testid="ge-builder-row-ge-draft-1"]')!;
    const draftSatRow = wrapper.querySelector<HTMLTableRowElement>('[data-testid="mock-builder-row-mock-sat-1"]')!;
    expect(draftGeRow.querySelector('[data-testid="exam-lifecycle"]')?.textContent).toBe("Draft");
    expect(draftSatRow.querySelector('[data-testid="exam-lifecycle"]')?.textContent).toBe("Draft");
    expect(draftGeRow.textContent).not.toContain("Drafts");
    expect(draftSatRow.textContent).not.toContain("Drafts");

    // Digital SAT and IELTS rows each render strictly ONE delete button (no stray duplicate trash icon)
    expect(draftSatRow.querySelectorAll('[data-testid^="mock-delete-btn-"]').length).toBe(1);
    const ieltsRow = wrapper.querySelector<HTMLTableRowElement>('[data-testid="mock-builder-row-mock-ielts-1"]')!;
    expect(ieltsRow.querySelectorAll('[data-testid^="mock-delete-btn-"]').length).toBe(1);

    // General English / Entry Exam row renders full parity actions + title tooltip
    const entryRow = wrapper.querySelector<HTMLTableRowElement>('[data-testid="ge-builder-row-ge-entry-1"]')!;
    const titleEl = entryRow.querySelector<HTMLElement>('[title="Entry Exam for IELTS Group (Fundamental → IELTS)"]');
    expect(titleEl).not.toBeNull();
    expect(entryRow.querySelector('[data-testid="ge-publish-btn-ge-entry-1"]')).not.toBeNull();
    const resultsBtn = entryRow.querySelector('[data-testid="entry-results-link-ge-entry-1"]');
    expect(resultsBtn?.closest("a")?.getAttribute("href")).toBe("/exam-builder/ge-entry-1/entry-results");
    const liveRoomBtn = entryRow.querySelector('[data-testid="ge-live-room-link-ge-entry-1"]');
    expect(liveRoomBtn?.closest("a")?.getAttribute("href")).toBe("/mock?tab=live&examId=ge-entry-1");
    const previewBtn = entryRow.querySelector('[data-testid="ge-preview-link-ge-entry-1"]');
    expect(previewBtn?.closest("a")?.getAttribute("href")).toBe("/mock/general-english/ge-entry-1?preview=1");
    expect(entryRow.querySelector('[data-testid="ge-export-btn-ge-entry-1"]')).not.toBeNull();
    expect(entryRow.querySelectorAll('[data-testid="ge-delete-btn-ge-entry-1"]').length).toBe(1);

    // RBAC check: teacher cannot delete mock rows; student cannot delete GE rows
    userState.id = "teacher-2";
    userState.role = "teacher";
    await renderList();
    const teacherSatRow = host.querySelector<HTMLTableRowElement>('[data-testid="mock-builder-row-mock-sat-1"]')!;
    expect(teacherSatRow.querySelector('[data-testid^="mock-delete-btn-"]')).toBeNull();

    userState.id = "student-1";
    userState.role = "student";
    await renderList();
    const studentGeRow = host.querySelector<HTMLTableRowElement>('[data-testid="ge-builder-row-ge-draft-1"]')!;
    expect(studentGeRow.querySelector('[data-testid="ge-delete-btn-ge-draft-1"]')).toBeNull();
  });
});
