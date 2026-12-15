// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: Record<string, string | number>) => {
    const node = ns.split(".").reduce<any>((acc, part) => acc?.[part], en as any) ?? {};
    const template = key.split(".").reduce<any>((acc, part) => acc?.[part], node) ?? key;
    return typeof template === "string"
      ? template.replace(/\{(\w+)\}/g, (_: string, n: string) => String(values?.[n] ?? ""))
      : key;
  },
}));

import { api } from "@/lib/api-client";
import { ExamLocker, type ExamLockerProps } from "./exam-locker";
import { VocabBattlePlayer } from "@/components/vocabulary/VocabBattlePlayer";

const Locker = ExamLocker as React.FC<React.PropsWithChildren<Omit<ExamLockerProps, "children">>>;

describe("Instant anti-cheat dispatch with fetch keepalive: true", () => {
  let host: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes("/vocabulary/battle/join")) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              sessionId: "sess-1",
              pin: "654321",
              setTitle: "Unit 1",
              status: "QUESTION",
              currentQuestionIndex: 0,
              totalQuestions: 5,
              currentQuestion: {
                questionId: "q-1",
                english: "resilient",
                prompt: "Translate resilient",
                options: ["bardoshli", "zaif", "tez", "sekin"],
                timeLimit: 15,
              },
              leaderboard: [],
              myState: { id: "stu-1", name: "Ali", score: 0, streak: 0, violationCount: 0, answers: {} },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ success: true, data: { recorded: true, violationCount: 1 } }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("VocabBattlePlayer dispatches fetch with keepalive: true immediately on visibilitychange and deduplicates simultaneous blur", async () => {
    await act(async () => {
      root.render(React.createElement(VocabBattlePlayer, { initialPin: "654321" }));
    });
    await act(async () => {
      await Promise.resolve();
    });

    fetchMock.mockClear();

    const hiddenDesc = Object.getOwnPropertyDescriptor(Document.prototype, "hidden");
    let hidden = false;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    try {
      await act(async () => {
        hidden = true;
        document.dispatchEvent(new Event("visibilitychange"));
        // Immediate window.blur within 500ms must not double-fire
        hidden = false;
        window.dispatchEvent(new Event("blur"));
      });
    } finally {
      if (hiddenDesc) Object.defineProperty(document, "hidden", hiddenDesc);
      else delete (document as unknown as Record<string, unknown>).hidden;
    }

    const violationCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes("/vocabulary/battle/654321/violation"),
    );
    expect(violationCalls).toHaveLength(1);
    const [, init] = violationCalls[0];
    expect(init).toEqual(
      expect.objectContaining({
        method: "POST",
        keepalive: true,
      }),
    );
  });

  it("ExamLocker dispatches proctoring violation immediately with keepalive: true on visibilitychange and deduplicates blur within 500ms", async () => {
    window.sessionStorage.setItem("bw_fullscreen_notice_att-keepalive", "1");
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => document.documentElement,
    });

    const onAnomaly = vi.fn((event: string) => {
      void api.post("/mock/attempts/att-keepalive/anomaly", { event }, { keepalive: true });
    });

    await act(async () => {
      root.render(
        React.createElement(
          Locker,
          {
            active: true,
            strictV2: true,
            attemptId: "att-keepalive",
            currentSkill: "reading",
            currentQuestionRef: "Q1",
            onAnomaly,
          },
          React.createElement("div", null, "Exam body"),
        ),
      );
    });

    fetchMock.mockClear();
    onAnomaly.mockClear();

    const visDesc = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState");
    let visState: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visState });
    try {
      await act(async () => {
        visState = "hidden";
        document.dispatchEvent(new Event("visibilitychange"));
        // Immediate window.blur within 500ms should be deduplicated
        visState = "visible";
        window.dispatchEvent(new Event("blur"));
      });
    } finally {
      if (visDesc) Object.defineProperty(document, "visibilityState", visDesc);
      else delete (document as unknown as Record<string, unknown>).visibilityState;
    }

    expect(onAnomaly).toHaveBeenCalledTimes(1);
    expect(onAnomaly).toHaveBeenCalledWith("tab_switch");

    const proctorEventCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes("/mock/attempts/att-keepalive/proctor/event"),
    );
    const anomalyCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes("/mock/attempts/att-keepalive/anomaly"),
    );
    expect(proctorEventCalls.length).toBeGreaterThanOrEqual(1);
    expect(proctorEventCalls[0][1]).toEqual(
      expect.objectContaining({ method: "POST", keepalive: true }),
    );
    expect(anomalyCalls).toHaveLength(1);
    expect(anomalyCalls[0][1]).toEqual(
      expect.objectContaining({ method: "POST", keepalive: true }),
    );
  });
});
