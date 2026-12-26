// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: Record<string, unknown>) => {
    const node = ns.split(".").reduce<Record<string, unknown> | undefined>(
      (tree, part) => (tree && typeof tree === "object" ? (tree[part] as Record<string, unknown>) : undefined),
      en as unknown as Record<string, unknown>,
    );
    const resolved = key.split(".").reduce<unknown>(
      (tree, part) => (tree && typeof tree === "object" ? (tree as Record<string, unknown>)[part] : undefined),
      node,
    );
    const template = typeof resolved === "string" ? resolved : key;
    return template.replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? ""));
  },
}));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) =>
    React.createElement("a", { href, ...rest }, children),
}));

import {
  computeRetryBackoffMs,
  loadExamDraft,
  useExamDraftSync,
} from "@/lib/exam-draft-sync";
import { ExamSyncPill } from "./exam-sync-pill";
import { IsolatedCountdownTimer } from "./isolated-exam-timer";
import { SatBluebookRunner } from "./sat-bluebook-runner";
import type { MockGroup, MockQuestion } from "@/lib/types";

let host: HTMLDivElement;
let root: Root;

function setOnlineStatus(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    value: online,
  });
}

function DraftSyncHarness({
  scopeKey,
  onSync,
  debounceMs = 200,
}: {
  scopeKey: string;
  onSync: (answers: Record<string, string>) => Promise<void>;
  debounceMs?: number;
}) {
  const [answers, setAnswers] = React.useState<Record<string, string>>(
    () => loadExamDraft(scopeKey)?.answers ?? {},
  );
  const { status, persistAnswers, flushPending } = useExamDraftSync({
    scopeKey,
    onSync,
    debounceMs,
  });

  return React.createElement(
    "div",
    null,
    React.createElement(ExamSyncPill, { status, onRetry: () => void flushPending() }),
    React.createElement("input", {
      "data-testid": "draft-input",
      value: answers.q1 ?? "",
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
        const next = { ...answers, q1: e.target.value };
        setAnswers(next);
        persistAnswers(next);
      },
    }),
    React.createElement(
      "button",
      {
        type: "button",
        "data-testid": "flush-btn",
        onClick: () => void flushPending(),
      },
      "Flush",
    ),
  );
}

function makeSatQuestions(count = 6): MockGroup[] {
  const questions: MockQuestion[] = Array.from({ length: count }, (_, idx) => ({
    id: `sat-resume-q${idx + 1}`,
    number: idx + 1,
    displayNumber: idx + 1,
    sortOrder: idx,
    type: "multiple_choice",
    prompt: `Resume test prompt #${idx + 1}`,
    options: ["A. One", "B. Two", "C. Three", "D. Four"],
    points: 1,
    wordLimit: null,
  }));
  return [
    {
      id: "sat-resume-g1",
      sortOrder: 0,
      title: "Math Module 1",
      instructions: null,
      passageText: null,
      contentHtml: null,
      contentLayout: "document",
      hasAudio: false,
      audioUrl: null,
      imageUrl: null,
      partNumber: 1,
      audioDurationSec: null,
      audioPlayLimit: 0,
      questions,
    },
  ];
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  setOnlineStatus(true);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  vi.useRealTimers();
  setOnlineStatus(true);
});

describe("Offline-safe autosave, exact-position resume, and timer isolation", () => {
  it("saves locally at 0ms when offline, shows Offline pill, and flushes to API when back online", async () => {
    const syncSpy = vi.fn(async () => {});
    setOnlineStatus(false);

    await act(async () => {
      root.render(
        React.createElement(DraftSyncHarness, {
          scopeKey: "attempt-offline-1",
          onSync: syncSpy,
          debounceMs: 200,
        }),
      );
    });

    const pill = host.querySelector('[data-testid="exam-sync-pill"]')!;
    expect(pill.getAttribute("data-sync-status")).toBe("offline");
    expect(pill.textContent).toContain("Offline — saved locally");

    // Edit answer while offline: persists to localStorage at 0ms without calling backend
    const input = host.querySelector<HTMLInputElement>('[data-testid="draft-input"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "solar energy");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(loadExamDraft("attempt-offline-1")?.answers).toEqual({ q1: "solar energy" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(syncSpy).not.toHaveBeenCalled();

    // Reconnect: online event immediately flushes pending answers and shows Synced
    setOnlineStatus(true);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await Promise.resolve();
    });

    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(syncSpy).toHaveBeenCalledWith({ q1: "solar energy" });
    const syncedPill = host.querySelector('[data-testid="exam-sync-pill"]')!;
    expect(syncedPill.getAttribute("data-sync-status")).toBe("synced");
    expect(syncedPill.textContent).toContain("Synced");
  });

  it("retries failed backend sync with exponential backoff and succeeds once recovered", async () => {
    expect(computeRetryBackoffMs(1)).toBe(1500);
    expect(computeRetryBackoffMs(2)).toBe(3000);
    expect(computeRetryBackoffMs(3)).toBe(6000);

    const syncSpy = vi
      .fn<(answers: Record<string, string>) => Promise<void>>()
      .mockRejectedValueOnce(new Error("Temporary 502"))
      .mockResolvedValueOnce(undefined);

    await act(async () => {
      root.render(
        React.createElement(DraftSyncHarness, {
          scopeKey: "attempt-retry-1",
          onSync: syncSpy,
          debounceMs: 100,
        }),
      );
    });

    const input = host.querySelector<HTMLInputElement>('[data-testid="draft-input"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "retry-me");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // First debounced attempt fails -> enters error state with Retry CTA and schedules 1500ms backoff retry
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="exam-sync-pill"]')?.getAttribute("data-sync-status")).toBe("error");

    // After 1500ms backoff -> second attempt succeeds -> Synced
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(syncSpy).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-testid="exam-sync-pill"]')?.getAttribute("data-sync-status")).toBe("synced");
  });

  it("restores exact SAT question index from localStorage after page reload", async () => {
    const groups = makeSatQuestions(6);
    const props = {
      attemptId: "sat-att-resume-1",
      examTitle: "SAT Resume Test",
      skill: "math_module_1" as const,
      groups,
      answers: {} as Record<string, string>,
      onAnswer: vi.fn(),
      onFinishModule: vi.fn(),
    };

    await act(async () => {
      root.render(React.createElement(SatBluebookRunner, props));
    });

    // Navigate forward 3 times: Q1 -> Q2 -> Q3 -> Q4
    for (let i = 0; i < 3; i++) {
      const nextBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Next"))!;
      await act(async () => {
        nextBtn.click();
      });
    }
    expect(host.textContent).toContain("Resume test prompt #4");

    // Simulate reload: unmount & remount with same attemptId + skill
    await act(async () => {
      root.unmount();
    });
    root = createRoot(host);
    await act(async () => {
      root.render(React.createElement(SatBluebookRunner, props));
    });

    expect(host.textContent).toContain("Resume test prompt #4");
  });

  it("isolates per-second timer ticks from sibling question list, warns at 5m/1m, and flushes before auto-submit", async () => {
    let questionListRenders = 0;
    const MemoQuestionList = React.memo(function MemoQuestionList() {
      questionListRenders += 1;
      return React.createElement("div", { "data-testid": "question-list" }, "Question 1");
    });

    const events: string[] = [];
    const flushAndSubmit = vi.fn(async () => {
      events.push("flush");
      events.push("submit");
    });

    function TimerIsolationHarness() {
      return React.createElement(
        "div",
        null,
        React.createElement(IsolatedCountdownTimer, {
          active: true,
          initialSeconds: 302, // 5m 02s
          onExpire: () => {
            void flushAndSubmit();
          },
        }),
        React.createElement(MemoQuestionList),
      );
    }

    await act(async () => {
      root.render(React.createElement(TimerIsolationHarness));
    });
    expect(questionListRenders).toBe(1);

    // Tick down 3 seconds -> hits 299s (within 5-minute warning window), sibling question list does NOT re-render
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(questionListRenders).toBe(1);
    expect(host.querySelector("[data-timer-notice]")?.textContent).toContain("5 minutes remaining");

    // Advance to 58s remaining -> hits 1-minute warning window, still 1 render of question list
    await act(async () => {
      await vi.advanceTimersByTimeAsync(241_000);
    });
    expect(questionListRenders).toBe(1);
    expect(host.querySelector("[data-timer-notice]")?.textContent).toContain("1 minute remaining");

    // Expire timer -> calls flushAndSubmit exactly once
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(flushAndSubmit).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["flush", "submit"]);
    expect(questionListRenders).toBe(1);
  });
});
