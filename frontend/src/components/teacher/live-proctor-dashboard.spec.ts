// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();

vi.mock("@/lib/api-client", () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
  },
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => (key: string, params?: Record<string, string | number>) => {
    const node = namespace.split(".").reduce((n: any, part) => n?.[part], en as any) ?? {};
    let value: string = node[key] ?? key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        value = value.replace(`{${k}}`, String(v));
      }
    }
    return value;
  },
}));

import { LiveProctorDashboard } from "./LiveProctorDashboard";

let host: HTMLDivElement;
let root: Root;

const mockLivePayload = {
  candidates: [
    {
      attemptId: "att-locked-1",
      studentId: "stu-1",
      studentName: "Sardorbek Karimov",
      groupId: "grp-1",
      groupName: "IELTS Intensive A",
      examId: "ex-1",
      examTitle: "Cambridge 18 Test 2",
      attemptStatus: "in_progress",
      mode: "timed",
      liveStatus: "LOCKED",
      currentSkill: "reading",
      currentQuestionRef: "Reading Q17",
      answeredCount: 16,
      totalQuestions: 40,
      strikeCount: 3,
      maxStrikes: 3,
      awayTotalMs: 18000,
      riskScore: 85,
      integrityStatus: "LOCKED",
      isLocked: true,
      lockReason: "Strike limit reached (3/3)",
      pendingWarning: "",
      lastHeartbeatAt: "2026-12-07T10:00:00.000Z",
      startedAt: "2026-12-07T09:40:00.000Z",
    },
  ],
  alerts: [
    {
      id: "ev-1",
      attemptId: "att-locked-1",
      studentName: "Sardorbek Karimov",
      groupName: "IELTS Intensive A",
      examTitle: "Cambridge 18 Test 2",
      eventType: "FULLSCREEN_EXIT",
      severity: "CRITICAL",
      skill: "reading",
      questionRef: "Reading Q17",
      awayDurationMs: 14000,
      strikeCount: 3,
      maxStrikes: 3,
      isLocked: true,
      integrityStatus: "LOCKED",
      createdAt: "2026-12-07T10:00:00.000Z",
    },
  ],
  summary: {
    totalActive: 1,
    lockedCount: 1,
    awayCount: 0,
    warningCount: 0,
    cleanCount: 0,
    criticalAlertsCount: 1,
  },
  serverTime: "2026-12-07T10:00:02.000Z",
};

const mockTimelinePayload = {
  attemptId: "att-locked-1",
  studentId: "stu-1",
  studentName: "Sardorbek Karimov",
  examId: "ex-1",
  examTitle: "Cambridge 18 Test 2",
  groupId: "grp-1",
  groupName: "IELTS Intensive A",
  attemptStatus: "in_progress",
  mode: "timed",
  startedAt: "2026-12-07T09:40:00.000Z",
  submittedAt: null,
  state: {
    isStrict: true,
    isLocked: true,
    lockReason: "Strike limit reached (3/3)",
    strikeCount: 3,
    maxStrikes: 3,
    awayTotalMs: 18000,
    riskScore: 85,
    integrityStatus: "LOCKED",
    pendingWarning: "",
    forceSubmit: false,
    invalidated: false,
  },
  events: [
    {
      id: "ev-1",
      attemptId: "att-locked-1",
      eventType: "FULLSCREEN_EXIT",
      severity: "CRITICAL",
      skill: "reading",
      questionRef: "Reading Q17",
      awayDurationMs: 14000,
      strikeDelta: 1,
      riskDelta: 25,
      coalescedIntoId: null,
      metadata: {},
      createdAt: "2026-12-07T10:00:00.000Z",
    },
  ],
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  apiGetMock.mockReset();
  apiPostMock.mockReset();
  apiGetMock.mockImplementation(async (url: string) => {
    if (url.includes("/proctor/timeline")) return mockTimelinePayload;
    return mockLivePayload;
  });
  apiPostMock.mockResolvedValue({ ok: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function renderDashboard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      React.createElement(
        QueryClientProvider,
        { client: qc },
        React.createElement(LiveProctorDashboard, {}),
      ),
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}

describe("Milestone 3: LiveProctorDashboard & ForensicTimelineDrawer", () => {
  it("renders locked candidate, live alerts feed, pause/sound controls, and executes inline unlock + warning", async () => {
    await renderDashboard();

    expect(host.textContent).toContain("Sardorbek Karimov");
    expect(host.textContent).toContain("Reading Q17");
    expect(host.textContent).toContain("LOCKED");
    expect(host.textContent).toContain("FULLSCREEN_EXIT");

    // Pause toggle switches to Resume
    const pauseBtn = host.querySelector<HTMLButtonElement>('[data-testid="proctor-pause-toggle"]')!;
    await act(async () => pauseBtn.click());
    expect(pauseBtn.textContent).toContain("Resume");

    // Click inline Unlock
    const unlockBtn = host.querySelector<HTMLButtonElement>('[data-testid="proctor-unlock-att-locked-1"]')!;
    await act(async () => unlockBtn.click());
    expect(apiPostMock).toHaveBeenCalledWith(
      "/mock/attempts/att-locked-1/proctor/unlock",
      expect.objectContaining({ reason: expect.any(String) }),
    );

    // Open Warn modal, enter message, send
    const warnBtn = host.querySelector<HTMLButtonElement>('[data-testid="proctor-warn-att-locked-1"]')!;
    await act(async () => warnBtn.click());
    const input = document.body.querySelector<HTMLTextAreaElement>('[data-testid="proctor-warn-input"]')!;
    expect(input).not.toBeNull();
    // Click first preset button to fill warning text
    const presetBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="proctor-warn-modal"] button')!;
    await act(async () => presetBtn.click());
    const sendBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="proctor-warn-send-btn"]')!;
    await act(async () => sendBtn.click());
    expect(apiPostMock).toHaveBeenCalledWith(
      "/mock/attempts/att-locked-1/proctor/warn",
      expect.objectContaining({ message: expect.stringContaining("fullscreen") }),
    );
  });

  it("opens ForensicTimelineDrawer when clicking an integrity badge", async () => {
    await renderDashboard();

    const badge = host.querySelector<HTMLButtonElement>('[data-testid="integrity-badge-locked"]')!;
    await act(async () => badge.click());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const drawer = document.body.querySelector('[data-testid="forensic-timeline-drawer"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.textContent).toContain("Forensic Integrity Timeline");
    expect(drawer?.textContent).toContain("FULLSCREEN_EXIT");
    expect(drawer?.textContent).toContain("14s");
  });
});
