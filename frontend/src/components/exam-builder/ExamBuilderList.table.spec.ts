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

vi.mock("@/hooks/use-me", () => ({
  useMe: () => ({
    data: { user: { id: "admin-1", role: "admin", name: "Admin" } },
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
  title: "IELTS Entry Exam (Fundamental → IELTS)",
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

describe("ExamBuilderList — Responsive Table Left-Edge Protection (1366x768)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    apiMocks.get.mockResolvedValue({ exams: [geExamFixture] });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("renders a keyboard-scrollable table region with sticky left-padded Exam Title column and wrapping summary cells", async () => {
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
    expect(firstCells.length).toBe(2);
    for (const cell of firstCells) {
      expect(cell.className).toContain("sticky");
      expect(cell.className).toContain("left-0");
      expect(cell.className).toContain("pl-5");
      expect(cell.className).toContain("bg-surface");
      expect(cell.className).toContain("group-hover:bg-surface-hover");
    }

    // Summary cells allow wrapping instead of forcing horizontal overflow via whitespace-nowrap
    const summaryCells = Array.from(wrapper?.querySelectorAll("tbody tr td:nth-child(5)") ?? []);
    expect(summaryCells.length).toBe(2);
    for (const cell of summaryCells) {
      expect(cell.className).not.toContain("whitespace-nowrap");
    }
  });
});
