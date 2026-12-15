// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

const toastMock = vi.hoisted(() => ({
  warning: vi.fn(),
  success: vi.fn(),
}));

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: Record<string, unknown>) => {
    const node = ns.split(".").reduce<any>((acc, part) => acc?.[part], en as any) ?? {};
    const template = key.split(".").reduce<any>((acc, part) => acc?.[part], node) ?? key;
    return typeof template === "string"
      ? template.replace(/\{(\w+)\}/g, (_: string, n: string) => String(values?.[n] ?? ""))
      : key;
  },
}));

vi.mock("sonner", () => ({
  toast: toastMock,
}));

vi.mock("@/lib/api-client", () => ({
  api: apiMock,
}));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children, ...props }: { href: string; children: React.ReactNode; [k: string]: unknown }) =>
    React.createElement("a", { href, ...props }, children),
}));

import { GuardAlertsBell, TeacherGuardAlertsProvider } from "./teacher-guard-alerts";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  toastMock.warning.mockReset();
  toastMock.success.mockReset();
  apiMock.get.mockReset();
  apiMock.post.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("TeacherGuardAlertsProvider & GuardAlertsBell", () => {
  it("shows a newly polled open incident and allows acknowledge review", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    apiMock.get.mockResolvedValueOnce({ incidents: [], seq: 0, unreadCount: 0 }).mockResolvedValue({
      incidents: [
        {
          id: "inc-1",
          attemptId: "att-1",
          examId: "exam-1",
          examTitle: "IELTS Mock 1",
          studentId: "stu-1",
          studentName: "Aziza",
          groupId: "grp-1",
          groupName: "IELTS Advanced",
          eventType: "WINDOW_FOCUS_LOST",
          skill: "reading",
          questionRef: "Q12",
          integrityMode: "supervised_mock",
          occurrenceCount: 1,
          status: "open",
          offlineSynced: false,
          observedAt: "2026-11-27T10:00:00Z",
          reviewNote: "",
        },
      ],
      unreadCount: 1,
      seq: 1,
      serverTime: "2026-11-27T10:00:00Z",
    });
    apiMock.post.mockResolvedValue({
      id: "inc-1",
      status: "acknowledged",
      reviewedAt: "2026-11-27T10:00:05Z",
      reviewNote: "",
    });

    await act(async () => {
      root.render(
        React.createElement(
          TeacherGuardAlertsProvider,
          { role: "teacher" },
          React.createElement(GuardAlertsBell),
        ),
      );
    });

    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(toastMock.warning).toHaveBeenCalledWith(
      "Aziza · The exam window lost focus",
      expect.objectContaining({ description: "IELTS Advanced · reading" }),
    );
    const bell = host.querySelector('[data-testid="guard-alerts-bell"]') as HTMLButtonElement;
    expect(bell).toBeTruthy();
    expect(bell.textContent).toContain("1");

    await act(async () => bell.click());
    expect(host.textContent).toContain("Aziza");
    expect(host.textContent).toContain("IELTS Advanced");

    const ackBtn = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Acknowledge"),
    ) as HTMLButtonElement;
    expect(ackBtn).toBeTruthy();
    await act(async () => ackBtn.click());

    expect(apiMock.post).toHaveBeenCalledWith("/teacher/guard-alerts/inc-1/review", {
      status: "acknowledged",
      note: "",
    });
    expect(toastMock.success).toHaveBeenCalled();
  });

  it("hides guard bell for student role", async () => {
    await act(async () => {
      root.render(
        React.createElement(
          TeacherGuardAlertsProvider,
          { role: "student" },
          React.createElement(GuardAlertsBell),
        ),
      );
    });
    expect(host.querySelector('[data-testid="guard-alerts-bell"]')).toBeNull();
    expect(apiMock.get).not.toHaveBeenCalled();
  });

  it("uses lightweight incremental ?since polling after initial hydration and merges new alerts", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    apiMock.get
      .mockResolvedValueOnce({
        incidents: [],
        seq: 0,
        unreadCount: 0,
        serverTime: "2026-12-15T10:00:00.000Z",
      })
      .mockResolvedValueOnce({
        incidents: [
          {
            id: "inc-inc-1",
            attemptId: "att-2",
            examId: "exam-1",
            examTitle: "IELTS Mock 2",
            studentId: "stu-2",
            studentName: "Sardor",
            groupId: "grp-1",
            groupName: "IELTS Advanced",
            eventType: "PAGE_HIDDEN",
            skill: "listening",
            questionRef: "Q4",
            integrityMode: "supervised_mock",
            occurrenceCount: 1,
            status: "open",
            offlineSynced: false,
            observedAt: "2026-12-15T10:00:01.000Z",
            reviewNote: "",
          },
        ],
        unreadCount: 1,
        seq: 1,
        serverTime: "2026-12-15T10:00:01.500Z",
        incremental: true,
      });

    await act(async () => {
      root.render(
        React.createElement(
          TeacherGuardAlertsProvider,
          { role: "teacher" },
          React.createElement(GuardAlertsBell),
        ),
      );
    });

    expect(apiMock.get.mock.calls[0][0]).toBe("/teacher/guard-alerts?limit=25");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });

    expect(apiMock.get.mock.calls[1][0]).toBe(
      "/teacher/guard-alerts?limit=25&since=2026-12-15T10%3A00%3A00.000Z",
    );
    expect(toastMock.warning).toHaveBeenCalledWith(
      expect.stringContaining("Sardor"),
      expect.any(Object),
    );
  });
});
