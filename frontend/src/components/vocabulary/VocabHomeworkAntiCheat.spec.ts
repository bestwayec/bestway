// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
  api: apiMock,
  getAttemptSignature: () => "",
  PROCTOR_LOCKED_EVENT: "bw:proctor-locked",
}));

const translators = new Map<string, (key: string, values?: Record<string, string | number>) => string>();
vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => {
    let fn = translators.get(namespace);
    if (!fn) {
      const source =
        namespace === "vocabQuiz"
          ? en.vocabQuiz
          : namespace === "pronunciation"
            ? en.pronunciation
            : namespace === "generalEnglish"
              ? en.generalEnglish
              : namespace === "mock.locker"
                ? en.mock.locker
                : en.common;
      fn = (key: string, values?: Record<string, string | number>) => {
        const found =
          key.split(".").reduce<unknown>(
            (value, field) => (value && typeof value === "object" ? (value as Record<string, unknown>)[field] : undefined),
            source,
          ) ?? key;
        return typeof found === "string" && values
          ? found.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? `{${name}}`))
          : String(found);
      };
      translators.set(namespace, fn);
    }
    return fn;
  },
}));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href, ...props }: React.ComponentProps<"a"> & { href: string }) =>
    React.createElement("a", { href, ...props }, children),
}));

vi.mock("@/lib/pronunciation/react", () => ({
  PronounceButton: () => React.createElement("button", { type: "button" }, "Play"),
  PronunciationSettingsBar: () => React.createElement("div", null, "Audio"),
}));

import { VocabularyQuizRunner } from "./VocabularyQuizRunner";
import { GeneralEnglishExamRunner } from "../general-english/GeneralEnglishExamRunner";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("Assigned Vocabulary Homework Anti-Cheat & General English Live Alerts", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    apiMock.get.mockReset();
    apiMock.post.mockReset();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    vi.useRealTimers();
  });

  it("enforces anti-cheat on assigned vocabulary homework (blocks copy/paste, logs tab-switch, attaches violations on submit)", async () => {
    apiMock.post.mockImplementation(async (url: string) => {
      if (url === "/student/assignments/hw-vocab-1/vocabulary") {
        return {
          sessionId: "v-sess-1",
          mode: "eng_uzb",
          result: null,
          questions: [
            {
              id: "q-1",
              wordId: "w-1",
              type: "eng_uzb",
              prompt: "resilient",
              options: ["chidamli", "zaif", "tez", "katta"],
            },
          ],
        };
      }
      if (url === "/student/assignments/hw-vocab-1/vocabulary/violation") {
        return { recorded: true, violationCount: 1, teacherNotified: true };
      }
      if (url === "/student/assignments/hw-vocab-1/vocabulary/submit") {
        return {
          attemptId: "att-v-1",
          score: 1,
          totalWords: 1,
          percentage: 100,
          pointsAwarded: 0,
          mode: "eng_uzb",
          wrongAnswers: [],
          violationCount: 2,
        };
      }
      return {};
    });

    await act(async () => {
      root.render(React.createElement(VocabularyQuizRunner, { assignmentId: "hw-vocab-1", mode: "eng_uzb" }));
    });

    const quizEl = host.querySelector<HTMLElement>('[data-testid="vocab-quiz"]')!;
    expect(quizEl).not.toBeNull();
    expect(quizEl.getAttribute("data-anticheat-active")).toBe("true");
    expect(host.querySelector('[data-testid="vocab-anticheat-banner"]')).not.toBeNull();

    // 1. Copy attempt is blocked and reported with keepalive: true
    const copyEv = new Event("copy", { bubbles: true, cancelable: true });
    await act(async () => {
      quizEl.dispatchEvent(copyEv);
    });
    expect(copyEv.defaultPrevented).toBe(true);
    expect(host.querySelector('[data-testid="vocab-violation-count"]')?.textContent).toContain("1");
    expect(apiMock.post).toHaveBeenCalledWith(
      "/student/assignments/hw-vocab-1/vocabulary/violation",
      expect.objectContaining({ sessionId: "v-sess-1", event: "copy_blocked", questionIndex: 0 }),
      { keepalive: true },
    );

    // 2. Tab switch triggers violation immediately & deduplicates simultaneous blur within 500ms
    await act(async () => {
      vi.advanceTimersByTime(600);
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("blur"));
    });
    expect(host.querySelector('[data-testid="vocab-violation-count"]')?.textContent).toContain("2");
    const violationCalls = apiMock.post.mock.calls.filter(([url]) =>
      String(url).includes("/student/assignments/hw-vocab-1/vocabulary/violation"),
    );
    expect(violationCalls).toHaveLength(2);
    expect((violationCalls[1][1] as { event: string }).event).toBe("tab_switch");

    // 3. Answering the only question submits with violations attached
    const optBtn = host.querySelector<HTMLButtonElement>('[data-testid="vocab-option-0"]')!;
    await act(async () => {
      optBtn.click();
      vi.advanceTimersByTime(600);
    });
    expect(apiMock.post).toHaveBeenCalledWith(
      "/student/assignments/hw-vocab-1/vocabulary/submit",
      expect.objectContaining({
        sessionId: "v-sess-1",
        violations: expect.arrayContaining([
          expect.objectContaining({ event: "copy_blocked" }),
          expect.objectContaining({ event: "tab_switch" }),
        ]),
      }),
    );
    expect(host.querySelector('[data-testid="vocab-result-integrity"]')?.textContent).toContain("2");
  });

  it("reports General English exam violations live to POST /general-english/violation", async () => {
    apiMock.post.mockResolvedValue({ recorded: true, teacherNotified: true });

    await act(async () => {
      root.render(
        React.createElement(GeneralEnglishExamRunner, {
          examId: "ge-live-1",
          autoStart: true,
          disableRemoteEval: false,
        }),
      );
    });

    const shell = host.querySelector<HTMLElement>('[data-testid="ge-proctored-exam"]')!;
    const pasteEv = new Event("paste", { bubbles: true, cancelable: true });
    await act(async () => {
      shell.dispatchEvent(pasteEv);
    });
    expect(pasteEv.defaultPrevented).toBe(true);
    expect(apiMock.post).toHaveBeenCalledWith(
      "/general-english/violation",
      expect.objectContaining({
        examId: "ge-live-1",
        event: "paste_blocked",
        count: 1,
      }),
      { keepalive: true },
    );
  });
});
