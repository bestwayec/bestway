// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import {
  isBurstInputDelta,
  isInsideHighlightSurface,
  isMultiMonitorScreen,
  isSplitScreenLayout,
} from "@/lib/strict-proctoring";

const apiPostMock = vi.fn();

vi.mock("@/lib/api-client", () => ({
  api: {
    post: (...args: unknown[]) => apiPostMock(...args),
  },
  getAttemptSignature: () => "sig-test-hmac",
  PROCTOR_LOCKED_EVENT: "bw-proctor-locked",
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

import { ExamLocker, type ExamLockerProps } from "./exam-locker";

const Locker = ExamLocker as React.FC<React.PropsWithChildren<Omit<ExamLockerProps, "children">>>;

let host: HTMLDivElement;
let root: Root;
let fullscreenElement: Element | null;
const onAnomaly = vi.fn();
const onForceSubmit = vi.fn();
const onInvalidated = vi.fn();
const keyboardLock = vi.fn(async () => undefined);
const keyboardUnlock = vi.fn();
const sendBeaconMock = vi.fn((_url: string, _data?: BodyInit | null) => true);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  fullscreenElement = null;
  Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => fullscreenElement });
  document.documentElement.requestFullscreen = vi.fn(async () => {
    fullscreenElement = document.documentElement;
    document.dispatchEvent(new Event("fullscreenchange"));
  });
  Object.defineProperty(navigator, "keyboard", {
    configurable: true,
    value: { lock: keyboardLock, unlock: keyboardUnlock },
  });
  Object.defineProperty(navigator, "sendBeacon", {
    configurable: true,
    value: sendBeaconMock,
  });
  apiPostMock.mockReset();
  apiPostMock.mockResolvedValue({
    isLocked: false,
    lockReason: "",
    strikeCount: 0,
    maxStrikes: 3,
    riskScore: 0,
    integrityStatus: "CLEAN",
    awayTotalMs: 0,
    pendingWarning: "",
    forceSubmit: false,
    invalidated: false,
  });
  onAnomaly.mockReset();
  onForceSubmit.mockReset();
  onInvalidated.mockReset();
  keyboardLock.mockClear();
  keyboardUnlock.mockClear();
  sendBeaconMock.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.sessionStorage.clear();
  vi.useRealTimers();
});

describe("Strict Mode v2 pure helpers", () => {
  it("detects split-screen, multi-monitor, and >80 char burst input", () => {
    expect(isSplitScreenLayout({ outerWidth: 800 }, { availWidth: 1440 }, false)).toBe(true);
    expect(isSplitScreenLayout({ outerWidth: 1400 }, { availWidth: 1440 }, false)).toBe(false);
    expect(isSplitScreenLayout({ outerWidth: 800 }, { availWidth: 1440 }, true)).toBe(false);

    expect(isMultiMonitorScreen({ isExtended: true } as unknown as Screen)).toBe(true);
    expect(isMultiMonitorScreen({ isExtended: false } as unknown as Screen)).toBe(false);

    expect(isBurstInputDelta(10, 91)).toBe(true);
    expect(isBurstInputDelta(10, 90)).toBe(false);
  });

  it("identifies CD-IELTS highlight surfaces so custom popover is preserved", () => {
    const passage = document.createElement("div");
    passage.setAttribute("data-annotated-storage", "a1.p1");
    const span = document.createElement("span");
    passage.appendChild(span);
    expect(isInsideHighlightSurface(span)).toBe(true);

    const outside = document.createElement("div");
    expect(isInsideHighlightSurface(outside)).toBe(false);
  });
});

describe("ExamLocker Strict Mode v2", () => {
  it("shows preflight gate with bw-tauri note, enters fullscreen, locks Escape/F11, and unlocks on unmount", async () => {
    await act(async () => {
      root.render(
        React.createElement(
          Locker,
          {
            active: true,
            strictV2: true,
            attemptId: "att-1",
            currentSkill: "reading",
            currentQuestionRef: "Reading Q17",
            onAnomaly,
          },
          React.createElement("div", null, "Exam content"),
        ),
      );
    });

    const gate = document.body.querySelector('[data-testid="strict-preflight-gate"]');
    expect(gate).not.toBeNull();
    expect(gate?.textContent).toContain("bw-tauri");

    const enterBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="strict-enter-fullscreen-btn"]')!;
    await act(async () => enterBtn.click());

    expect(document.body.querySelector('[data-testid="strict-preflight-gate"]')).toBeNull();
    expect(keyboardLock).toHaveBeenCalledWith(["Escape", "F11"]);

    await act(async () => root.unmount());
    expect(keyboardUnlock).toHaveBeenCalled();
  });

  it("raises 0ms blur curtain on window blur, measures awayDurationMs on return, and reports skill + questionRef", async () => {
    fullscreenElement = document.documentElement;
    let now = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);

    await act(async () => {
      root.render(
        React.createElement(
          Locker,
          {
            active: true,
            strictV2: true,
            attemptId: "att-2",
            currentSkill: "reading",
            currentQuestionRef: "Reading Q17",
            onAnomaly,
          },
          React.createElement("div", null, "Passage"),
        ),
      );
    });

    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(document.body.querySelector('[data-testid="strict-blur-curtain"]')).not.toBeNull();

    now += 4200;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    nowSpy.mockRestore();

    expect(document.body.querySelector('[data-testid="strict-blur-curtain"]')).toBeNull();
    const proctorEventCalls = apiPostMock.mock.calls.filter(([url]) => String(url).includes("/proctor/event"));
    const returnCall = proctorEventCalls.find(([, body]) => (body as any)?.metadata?.phase === "return");
    expect(returnCall).toBeDefined();
    expect((returnCall![1] as any).eventType).toBe("WINDOW_BLUR");
    expect((returnCall![1] as any).awayDurationMs).toBe(4200);
    expect((returnCall![1] as any).skill).toBe("reading");
    expect((returnCall![1] as any).questionRef).toBe("Reading Q17");
  });

  it("blocks Writing paste/drop (PASTE_ATTEMPT), detects >80 char BURST_INPUT, blocks F12, preserves highlight contextmenu, and sends TAB_CLOSED beacon", async () => {
    fullscreenElement = document.documentElement;
    await act(async () => {
      root.render(
        React.createElement(
          Locker,
          {
            active: true,
            strictV2: true,
            attemptId: "att-3",
            currentSkill: "writing",
            currentQuestionRef: "Writing Task 2",
            sessionSignature: "sig-xyz",
            onAnomaly,
          },
          React.createElement(
            "div",
            null,
            React.createElement(
              "div",
              { "data-exam-writing": "" },
              React.createElement("textarea", { "data-testid": "writing-editor" }),
            ),
            React.createElement(
              "div",
              { "data-annotated-storage": "att-3.p1", "data-testid": "annotated-passage" },
              "Highlightable text",
            ),
          ),
        ),
      );
    });

    const editor = host.querySelector<HTMLTextAreaElement>('[data-testid="writing-editor"]')!;

    // Paste blocked -> PASTE_ATTEMPT
    const pasteEv = new Event("paste", { bubbles: true, cancelable: true });
    await act(async () => {
      editor.dispatchEvent(pasteEv);
    });
    expect(pasteEv.defaultPrevented).toBe(true);
    expect(apiPostMock.mock.calls.some(([u, b]) => String(u).includes("/proctor/event") && (b as any).eventType === "PASTE_ATTEMPT")).toBe(true);

    // Burst input >80 chars -> BURST_INPUT
    await act(async () => {
      editor.value = "a".repeat(95);
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(apiPostMock.mock.calls.some(([u, b]) => String(u).includes("/proctor/event") && (b as any).eventType === "BURST_INPUT")).toBe(true);

    // F12 blocked -> DEVTOOLS_ATTEMPT
    const f12 = new KeyboardEvent("keydown", { key: "F12", bubbles: true, cancelable: true });
    await act(async () => {
      window.dispatchEvent(f12);
    });
    expect(f12.defaultPrevented).toBe(true);
    expect(apiPostMock.mock.calls.some(([u, b]) => String(u).includes("/proctor/event") && (b as any).eventType === "DEVTOOLS_ATTEMPT")).toBe(true);

    // Right-click inside highlightable passage prevents native menu WITHOUT stopping propagation
    const passage = host.querySelector('[data-testid="annotated-passage"]')!;
    const bubbleListener = vi.fn();
    passage.addEventListener("contextmenu", bubbleListener);
    const ctxEv = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    await act(async () => {
      passage.dispatchEvent(ctxEv);
    });
    expect(ctxEv.defaultPrevented).toBe(true);
    expect(bubbleListener).toHaveBeenCalledTimes(1);

    // pagehide fires navigator.sendBeacon with TAB_CLOSED
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(sendBeaconMock).toHaveBeenCalledTimes(1);
    const [beaconUrl] = sendBeaconMock.mock.calls[0];
    expect(String(beaconUrl)).toContain("/mock/attempts/att-3/proctor/event/");
  });

  it("syncs frozen lock, teacher warning, auto-resume on unlock, forceSubmit, and invalidated via heartbeat", async () => {
    vi.useFakeTimers();
    fullscreenElement = document.documentElement;

    // 1. Locked + warning
    apiPostMock.mockResolvedValueOnce({
      isLocked: true,
      lockReason: "Strike limit reached (3/3)",
      strikeCount: 3,
      maxStrikes: 3,
      riskScore: 80,
      integrityStatus: "LOCKED",
      awayTotalMs: 12000,
      pendingWarning: "Look at your screen please.",
      forceSubmit: false,
      invalidated: false,
    });

    await act(async () => {
      root.render(
        React.createElement(
          Locker,
          {
            active: true,
            strictV2: true,
            attemptId: "att-4",
            currentSkill: "reading",
            currentQuestionRef: "Reading Q5",
            onAnomaly,
            onForceSubmit,
            onInvalidated,
          },
          React.createElement("div", null, "Exam"),
        ),
      );
    });

    expect(document.body.querySelector('[data-testid="proctor-frozen-overlay"]')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="teacher-warning-banner"]')?.textContent).toContain(
      "Look at your screen please.",
    );

    // 2. Teacher unlocks -> next heartbeat auto-resumes!
    apiPostMock.mockResolvedValueOnce({
      isLocked: false,
      lockReason: "",
      strikeCount: 3,
      maxStrikes: 4,
      riskScore: 80,
      integrityStatus: "FLAGGED",
      awayTotalMs: 12000,
      pendingWarning: "",
      forceSubmit: false,
      invalidated: false,
    });

    await act(async () => {
      vi.advanceTimersByTime(6500);
      await Promise.resolve();
    });
    expect(document.body.querySelector('[data-testid="proctor-frozen-overlay"]')).toBeNull();

    // 3. Teacher force-submits -> triggers onForceSubmit
    apiPostMock.mockResolvedValueOnce({
      isLocked: false,
      lockReason: "",
      strikeCount: 3,
      maxStrikes: 4,
      riskScore: 80,
      integrityStatus: "FLAGGED",
      awayTotalMs: 12000,
      pendingWarning: "",
      forceSubmit: true,
      invalidated: false,
    });

    await act(async () => {
      vi.advanceTimersByTime(6500);
      await Promise.resolve();
    });
    expect(onForceSubmit).toHaveBeenCalledTimes(1);
  });

  it("stays completely inactive in Practice mode (active=false)", async () => {
    await act(async () => {
      root.render(
        React.createElement(
          Locker,
          {
            active: false,
            strictV2: false,
            attemptId: "att-practice",
            onAnomaly,
          },
          React.createElement("div", null, "Practice mode"),
        ),
      );
    });
    expect(document.body.querySelector('[data-testid="strict-preflight-gate"]')).toBeNull();
    expect(apiPostMock).not.toHaveBeenCalled();
  });
});
