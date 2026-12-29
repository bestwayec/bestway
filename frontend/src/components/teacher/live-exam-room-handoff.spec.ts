// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

const closeMutateAsync = vi.fn();
const apiPostMock = vi.fn();
const apiGetMock = vi.fn();

vi.mock("@/lib/api-client", () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
    downloadBlob: vi.fn(),
  },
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

vi.mock("@/hooks/use-groups", () => ({
  useGroups: () => ({ data: [], isLoading: false }),
}));

const activeGeRoom = {
  id: "room-ge-99",
  pin: "482910",
  examId: "exam-ge-55",
  examTitle: "GE Diagnostic A1-C1",
  examType: "general_english",
  examKind: "general_english",
  simulatorMode: "proctored" as const,
  title: "Friday GE Session",
  durationMinutes: 45,
  status: "active",
  examState: "in_progress",
};

vi.mock("@/hooks/use-mock", () => ({
  useLiveExamRooms: () => ({ data: [activeGeRoom], isLoading: false }),
  useMockExams: () => ({ data: [], isLoading: false }),
  useLiveExamRoomMonitor: () => ({
    data: {
      session: activeGeRoom,
      participants: [],
      summary: { totalParticipants: 0, inProgressCount: 0, completedCount: 0, totalAntiCheatAlerts: 0 },
    },
    isLoading: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useCreateLiveExamRoom: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCloseLiveExamRoom: () => ({ mutateAsync: closeMutateAsync, isPending: false }),
  useLiveExamRoomAction: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import { LiveExamRoomPanel } from "./live-exam-room-panel";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("LiveExamRoomPanel — Close Room -> Review Grades & Export Results Handoff", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    closeMutateAsync.mockReset().mockResolvedValue({ ...activeGeRoom, status: "completed" });
    apiPostMock.mockReset();
    apiGetMock.mockReset().mockResolvedValue({ exams: [] });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("closing a GE Live Room does not auto-finalize grades and displays Review Grades & Export Results handoff link", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        React.createElement(QueryClientProvider, { client: qc }, React.createElement(LiveExamRoomPanel, {})),
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });

    // Before closing, handoff banner is not shown yet
    expect(host.querySelector('[data-testid="live-room-review-handoff"]')).toBeNull();

    // Teacher clicks Close Room
    const closeBtn = host.querySelector<HTMLButtonElement>('[data-testid="live-room-close-btn"]');
    expect(closeBtn).not.toBeNull();
    await act(async () => {
      closeBtn!.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });

    // Must close room only — NEVER silently call any finalize endpoint
    expect(closeMutateAsync).toHaveBeenCalledWith("room-ge-99");
    expect(apiPostMock).not.toHaveBeenCalled();

    // Review Grades & Export Results handoff appears with room-scoped link
    const handoff = host.querySelector('[data-testid="live-room-review-handoff"]');
    expect(handoff).not.toBeNull();
    const link = host.querySelector<HTMLAnchorElement>('[data-testid="live-room-review-handoff-link"]');
    expect(link).not.toBeNull();
    expect(link!.textContent).toContain("Review Grades & Export Results");
    expect(link!.getAttribute("href")).toBe("/exam-builder/exam-ge-55/entry-results?room=room-ge-99");
  });
});
