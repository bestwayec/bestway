// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enMessages from "../../../messages/en.json";
import uzMessages from "../../../messages/uz.json";
import { StudentDashboard } from "./student-dashboard";

let activeLocale: "en" | "uz" = "en";

vi.mock("next-intl", () => {
  const catalogs: Record<"en" | "uz", Record<string, unknown>> = {
    en: enMessages as unknown as Record<string, unknown>,
    uz: uzMessages as unknown as Record<string, unknown>,
  };
  const lookup = (ns: string, key: string) =>
    `${ns}.${key}`
      .split(".")
      .reduce<unknown>(
        (acc, part) =>
          acc && typeof acc === "object" ? (acc as Record<string, unknown>)[part] : undefined,
        catalogs[activeLocale],
      );
  return {
    useTranslations: (ns: string) => {
      const fn = (key: string, values?: Record<string, unknown>) => {
        const found = lookup(ns, key);
        if (typeof found !== "string") return `${ns}.${key}`;
        return found.replace(/\{(\w+)[^}]*\}/g, (_, n: string) => String(values?.[n] ?? ""));
      };
      fn.has = (key: string) => typeof lookup(ns, key) === "string";
      return fn;
    },
    useFormatter: () => ({ dateTime: (value: Date) => value.toISOString().slice(0, 16) }),
    useLocale: () => activeLocale,
  };
});

vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
    React.createElement("a", { href, ...rest }, children),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@/hooks/use-me", () => ({
  useMe: () => ({
    data: {
      user: { id: "stu-1", name: "Madina Karimova", role: "student" },
      profile: {
        isApproved: true,
        linkCode: "BW1234",
        groupName: null,
        currentPoints: 120,
      },
    },
    isLoading: false,
    refetch: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-groups", () => ({
  useGroups: () => ({ data: [] }),
}));

vi.mock("@/hooks/use-mock", () => ({
  useMockExams: () => ({ data: [], isPending: false, isError: false, refetch: vi.fn() }),
  useMyMockAttempts: () => ({ data: [], isError: false }),
  useStudentScorePrediction: () => ({ data: null }),
}));

vi.mock("@/components/dashboard/name-prompt-card", () => ({
  NamePromptCard: () => null,
}));

vi.mock("@/components/dashboard/today-card", () => ({
  TodayCard: () => React.createElement("div", { "data-testid": "today-card" }),
}));

vi.mock("@/components/dashboard/StudentAssignmentsWidget", () => ({
  StudentAssignmentsWidget: () => React.createElement("div", { "data-testid": "assignments-widget" }),
}));

vi.mock("@/components/mock/live-exam-pin-card", () => ({
  LiveExamPinCard: () => null,
}));

vi.mock("@/lib/api-client", () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  activeLocale = "en";
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

async function renderDashboardAndOpenJoinModal(locale: "en" | "uz") {
  activeLocale = locale;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(StudentDashboard),
      ),
    );
  });

  const expectedTrigger = locale === "en" ? enMessages.student.joinGroup : uzMessages.student.joinGroup;
  const joinTrigger = Array.from(host.querySelectorAll("button")).find((btn) =>
    (btn.textContent ?? "").includes(expectedTrigger),
  );
  expect(joinTrigger).toBeDefined();

  await act(async () => {
    joinTrigger!.click();
  });
}

describe("StudentDashboard Join Group modal i18n", () => {
  it("renders real English translated copy and never raw uiText.assignments.* keys", async () => {
    await renderDashboardAndOpenJoinModal("en");

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const text = dialog!.textContent ?? "";
    expect(text).toContain(enMessages.uiText.assignments.joinGroup);
    expect(text).toContain(enMessages.uiText.assignments.joinHint);
    expect(text).toContain(enMessages.uiText.assignments.joinButton);
    expect(text).not.toContain("uiText.assignments.");

    const input = dialog!.querySelector<HTMLInputElement>("#dashboard-join-code");
    expect(input).not.toBeNull();
    expect(input!.placeholder).toBe(enMessages.uiText.assignments.codePlaceholder);
    expect(input!.placeholder).not.toContain("uiText.assignments.");
  });

  it("renders real Uzbek translated copy and never raw uiText.assignments.* keys", async () => {
    await renderDashboardAndOpenJoinModal("uz");

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const text = dialog!.textContent ?? "";
    expect(text).toContain(uzMessages.uiText.assignments.joinGroup);
    expect(text).toContain(uzMessages.uiText.assignments.joinHint);
    expect(text).toContain(uzMessages.uiText.assignments.joinButton);
    expect(text).not.toContain("uiText.assignments.");

    const input = dialog!.querySelector<HTMLInputElement>("#dashboard-join-code");
    expect(input).not.toBeNull();
    expect(input!.placeholder).toBe(uzMessages.uiText.assignments.codePlaceholder);
    expect(input!.placeholder).not.toContain("uiText.assignments.");
  });
});
