// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", async () => {
  const uz = (await import("../../../messages/uz.json")).default as Record<string, unknown>;
  const lookup = (path: string) => path.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), uz);
  const t = (ns: string) => (key: string, values?: Record<string, unknown>) => {
    const found = lookup(`${ns}.${key}`);
    return typeof found === "string" ? found.replace(/\{(\w+)\}/g, (_, n: string) => String(values?.[n] ?? "")) : key;
  };
  return { useTranslations: t };
});
const apiPost = vi.fn();
const apiGet = vi.fn();
const apiDownloadBlob = vi.fn();
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return {
    ...actual,
    api: {
      post: (...a: unknown[]) => apiPost(...a),
      get: (...a: unknown[]) => apiGet(...a),
      downloadBlob: (...a: unknown[]) => apiDownloadBlob(...a),
    },
  };
});

import { VocabBattlePlayer } from "./VocabBattlePlayer";
import { VocabBattleHost } from "./VocabBattleHost";

describe("VocabBattlePlayer component", () => {
  it("renders the PIN entry form from messages, without an example PIN", () => {
    const html = renderToStaticMarkup(React.createElement(VocabBattlePlayer, { initialPin: "" }));
    expect(html).toContain("Vocab Battle o&#x27;yiniga kirish");
    expect(html).toContain("6 xonali PIN-kodni kiriting");
    expect(html).not.toMatch(/\d{6}/);
  });

  it("renders the initial PIN when provided", () => {
    const html = renderToStaticMarkup(React.createElement(VocabBattlePlayer, { initialPin: "123456" }));
    expect(html).toContain("123456");
  });
});

const BOARD = [{ id: "a", name: "Ali", score: 420, streak: 3 }, { id: "b", name: "Vali", score: 180, streak: 0 }, { id: "z", name: "Nol", score: 0, streak: 0 }];
const finished = (extra: Record<string, unknown>) => ({
  sessionId: "s", pin: "123456", setTitle: "Set", level: "B1", status: "FINISHED", currentQuestionIndex: 4, totalQuestions: 5,
  currentQuestion: null, answeredCount: 0, totalParticipants: 3, leaderboard: BOARD, ...extra,
});

describe("VocabBattle podium", () => {
  let host: HTMLDivElement;
  let root: Root;
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  async function mount(element: React.ReactElement) {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(element));
    await act(async () => { await Promise.resolve(); });
    return host.textContent ?? "";
  }
  async function hostText(state: Record<string, unknown>) {
    apiPost.mockResolvedValue({ pin: "123456" });
    apiGet.mockResolvedValue(state);
    return mount(React.createElement(VocabBattleHost, { setId: "set-1" }));
  }

  it("older API without winners: game scores only, no platform points claimed", async () => {
    const text = await hostText(finished({}));
    expect(text).toContain("G'oliblar podiumi");
    expect(text).toContain("Ali");
    expect(text).toContain("420 ochko");
    expect(text).toContain("Vali");
    expect(text).not.toMatch(/\+10|\+7|\+5|ball/);
  });

  it("shows the points the server recorded for each winner, and only those", async () => {
    const text = await hostText(finished({ winners: [
      { rank: 1, studentId: "a", name: "Ali", score: 420, pointsAwarded: 10 },
      { rank: 2, studentId: "b", name: "Vali", score: 180, pointsAwarded: 0 },
    ] }));
    expect(text).toContain("+10 ball qo'shildi");
    expect(text.match(/ball qo'shildi/g)).toHaveLength(1);
    expect(text).not.toContain("+7");
    // A player without a game score is not on the podium.
    expect(text).not.toContain("Nol");
  });

  it("an empty winners list shows no podium and no points", async () => {
    const text = await hostText(finished({ winners: [] }));
    expect(text).toContain("hech kim ochko to'plamadi");
    expect(text).not.toContain("Ali");
    expect(text).not.toMatch(/ball qo'shildi/);
  });

  async function playerText(winners: unknown) {
    apiPost.mockResolvedValue(finished({ myState: { id: "b", name: "Vali", score: 180, streak: 0 }, ...(winners === undefined ? {} : { winners }) }));
    return mount(React.createElement(VocabBattlePlayer, { initialPin: "123456" }));
  }

  it("player sees the place and points the server recorded for them", async () => {
    const text = await playerText([{ rank: 1, studentId: "a", name: "Ali", score: 420, pointsAwarded: 10 }, { rank: 2, studentId: "b", name: "Vali", score: 180, pointsAwarded: 7 }]);
    expect(text).toContain("O'rningiz: 2-o'rin");
    expect(text).toContain("+7 ball qo'shildi");
    expect(text).not.toContain("+10");
  });

  it("player off the podium, with no award, or on an older API sees no points message", async () => {
    for (const winners of [[{ rank: 1, studentId: "a", name: "Ali", score: 420, pointsAwarded: 10 }], [{ rank: 1, studentId: "b", name: "Vali", score: 180, pointsAwarded: 0 }], undefined]) {
      const text = await playerText(winners);
      expect(text).toContain("180 ochko");
      expect(text).not.toMatch(/ball qo'shildi/);
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it("unlocks answer buttons and shows an error alert if submitting a battle answer fails", async () => {
    apiPost.mockReset();
    apiPost
      .mockResolvedValueOnce({
        sessionId: "s",
        pin: "123456",
        setTitle: "Set",
        status: "QUESTION",
        currentQuestionIndex: 0,
        totalQuestions: 5,
        currentQuestion: {
          questionId: "q-1",
          english: "abundant",
          prompt: "Translate abundant",
          options: ["mo'l-ko'l", "kam", "eski", "yangi"],
          timeLimit: 20,
        },
        leaderboard: [],
        myState: { id: "b", name: "Vali", score: 0, streak: 0, answers: {} },
      })
      .mockRejectedValueOnce(new Error("Network error"));

    await mount(React.createElement(VocabBattlePlayer, { initialPin: "123456" }));
    const optionButtons = Array.from(host.querySelectorAll("button")).filter((btn) =>
      btn.textContent?.includes("mo'l-ko'l"),
    );
    expect(optionButtons).toHaveLength(1);

    await act(async () => {
      optionButtons[0].click();
      await Promise.resolve();
    });

    // Error is shown and option buttons remain clickable for retry
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Javob yuborilmadi");
    const retryButtons = Array.from(host.querySelectorAll("button")).filter((btn) =>
      btn.textContent?.includes("mo'l-ko'l"),
    );
    expect(retryButtons).toHaveLength(1);
  });

  it("player anti-cheat guard locks scroll, blocks copy/devtools, and reports fullscreen exit & tab switch", async () => {
    apiPost.mockReset();
    apiPost.mockImplementation((path: string) => {
      if (path === "/v1/vocabulary/battle/join") {
        return Promise.resolve({
          sessionId: "s",
          pin: "123456",
          setTitle: "Set",
          status: "QUESTION",
          currentQuestionIndex: 1,
          totalQuestions: 5,
          currentQuestion: {
            questionId: "q-2",
            english: "resilient",
            prompt: "Translate resilient",
            options: ["bardoshli", "zaif", "tez", "sekin"],
            timeLimit: 15,
          },
          leaderboard: [],
          myState: { id: "b", name: "Vali", score: 0, streak: 0, answers: {}, violationCount: 0 },
        });
      }
      return Promise.resolve({ recorded: true, violationCount: 1 });
    });

    await mount(React.createElement(VocabBattlePlayer, { initialPin: "123456" }));
    expect(document.body.style.overflow).toBe("hidden");
    expect(host.querySelector('[data-testid="vocab-battle-player-shell"]')?.className).toContain("select-none");

    // Simulate fullscreen exit (Esc)
    await act(async () => {
      document.dispatchEvent(new Event("fullscreenchange"));
      await Promise.resolve();
    });
    expect(apiPost).toHaveBeenCalledWith(
      "/v1/vocabulary/battle/123456/violation",
      {
        event_type: "fullscreen_exit",
        question_index: 1,
        detail: "Esc",
      },
      { keepalive: true },
    );
    expect(host.querySelector('[data-testid="player-anticheat-warning"]')?.textContent).toContain("To'liq ekrandan chiqdi");

    // Simulate tab switch
    const hiddenDescriptor = Object.getOwnPropertyDescriptor(Document.prototype, "hidden");
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    try {
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await Promise.resolve();
      });
    } finally {
      if (hiddenDescriptor) Object.defineProperty(document, "hidden", hiddenDescriptor);
      else delete (document as unknown as Record<string, unknown>).hidden;
    }
    expect(apiPost).toHaveBeenCalledWith(
      "/v1/vocabulary/battle/123456/violation",
      {
        event_type: "tab_switch",
        question_index: 1,
        detail: "",
      },
      { keepalive: true },
    );

    // Simulate F12 shortcut & contextmenu
    await act(async () => {
      const f12 = new KeyboardEvent("keydown", { key: "F12", cancelable: true });
      window.dispatchEvent(f12);
      expect(f12.defaultPrevented).toBe(true);
      const ctx = new MouseEvent("contextmenu", { cancelable: true });
      document.dispatchEvent(ctx);
      expect(ctx.defaultPrevented).toBe(true);
      await Promise.resolve();
    });
    expect(apiPost).toHaveBeenCalledWith(
      "/v1/vocabulary/battle/123456/violation",
      {
        event_type: "devtools_shortcut",
        question_index: 1,
        detail: "F12",
      },
      { keepalive: true },
    );
    expect(apiPost).toHaveBeenCalledWith(
      "/v1/vocabulary/battle/123456/violation",
      {
        event_type: "context_menu",
        question_index: 1,
        detail: "",
      },
      { keepalive: true },
    );
  });

  it("host displays live anti-cheat alert toasts and roster violation badges", async () => {
    const text = await hostText({
      sessionId: "s",
      pin: "123456",
      setTitle: "Unit 4",
      level: "B2",
      status: "QUESTION",
      currentQuestionIndex: 1,
      totalQuestions: 10,
      currentQuestion: {
        questionId: "q_2",
        english: "mitigate",
        prompt: "Translate mitigate",
        options: ["yumshatmoq", "buzmoq", "yopmoq", "ochmoq"],
        timeLimit: 15,
      },
      answeredCount: 1,
      totalParticipants: 2,
      leaderboard: [
        { id: "a", name: "Ali", score: 420, streak: 2, violationCount: 2 },
        { id: "b", name: "Vali", score: 300, streak: 1, violationCount: 0 },
      ],
      totalViolations: 2,
      violationAlerts: [
        {
          id: "v-1",
          studentId: "a",
          studentName: "Ali",
          eventType: "fullscreen_exit",
          questionIndex: 1,
          timestamp: "2026-12-14T17:30:00Z",
        },
      ],
    });
    expect(text).toContain("Ali");
    expect(text).toContain("To'liq ekrandan chiqdi (Esc)");
    expect(host.querySelector('[data-testid="host-anticheat-toast"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="roster-violation-badge-a"]')?.textContent).toContain("2");
  });

  it("host polls every 1.2s while visible and highlights newly arrived violation alerts", async () => {
    vi.useFakeTimers();
    const visSpy = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    try {
      apiPost.mockReset();
      apiGet.mockReset();
      apiPost.mockResolvedValue({ pin: "123456" });
      const baseState = {
        sessionId: "s",
        pin: "123456",
        setTitle: "Unit 4",
        level: "B2",
        status: "QUESTION",
        currentQuestionIndex: 0,
        totalQuestions: 5,
        currentQuestion: {
          questionId: "q_1",
          english: "mitigate",
          prompt: "Translate mitigate",
          options: ["yumshatmoq", "buzmoq", "yopmoq", "ochmoq"],
          timeLimit: 15,
        },
        answeredCount: 0,
        totalParticipants: 1,
        leaderboard: [{ id: "a", name: "Ali", score: 0, streak: 0, violationCount: 0 }],
        totalViolations: 0,
        violationAlerts: [],
      };
      apiGet.mockResolvedValueOnce(baseState).mockResolvedValue({
        ...baseState,
        leaderboard: [{ id: "a", name: "Ali", score: 0, streak: 0, violationCount: 1 }],
        totalViolations: 1,
        violationAlerts: [
          {
            id: "v-live-1",
            studentId: "a",
            studentName: "Ali",
            eventType: "tab_switch",
            questionIndex: 0,
            timestamp: "2026-12-15T10:00:01Z",
          },
        ],
      });

      await mount(React.createElement(VocabBattleHost, { setId: "set-1" }));
      expect(host.querySelector('[data-testid="host-anticheat-toast"]')).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1200);
      });
      const toastEl = host.querySelector('[data-testid="host-anticheat-toast"]');
      expect(toastEl).not.toBeNull();
      expect(toastEl?.getAttribute("data-fresh")).toBe("true");
    } finally {
      visSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("host finished screen displays Correct / Total, accuracy %, violations, and downloads Excel (.xlsx)", async () => {
    apiDownloadBlob.mockReset();
    apiDownloadBlob.mockResolvedValue({
      blob: new Blob(["xlsx-binary"], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
      filename: "vocab-battle-123456-results.xlsx",
    });
    const origCreateObjectUrl = URL.createObjectURL;
    const origRevokeObjectUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:vocab-battle-test");
    URL.revokeObjectURL = vi.fn();
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    try {
      const text = await hostText(
        finished({
          winners: [{ rank: 1, studentId: "a", name: "Ali", score: 850, pointsAwarded: 10 }],
          participantResults: [
            {
              rank: 1,
              id: "a",
              name: "Ali",
              score: 850,
              streak: 4,
              correctCount: 8,
              totalWords: 10,
              scoreDisplay: "8 / 10",
              accuracy: 80.0,
              violationCount: 1,
            },
            {
              rank: 2,
              id: "b",
              name: "Vali",
              score: 620,
              streak: 2,
              correctCount: 6,
              totalWords: 10,
              scoreDisplay: "6 / 10",
              accuracy: 60.0,
              violationCount: 0,
            },
          ],
        }),
      );

      expect(text).toContain("8 / 10");
      expect(text).toContain("80%");
      expect(text).toContain("6 / 10");
      expect(text).toContain("60%");

      const exportBtn = host.querySelector<HTMLButtonElement>('[data-testid="battle-export-xlsx-btn"]');
      expect(exportBtn).not.toBeNull();
      await act(async () => {
        exportBtn?.click();
        await Promise.resolve();
      });
      expect(apiDownloadBlob).toHaveBeenCalledWith("/v1/vocabulary/battle/123456/export-xlsx");
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    } finally {
      anchorClickSpy.mockRestore();
      URL.createObjectURL = origCreateObjectUrl;
      URL.revokeObjectURL = origRevokeObjectUrl;
    }
  });
});
