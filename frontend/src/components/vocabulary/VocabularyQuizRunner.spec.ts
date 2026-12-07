// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import {
  buildMaskedHintFromWord,
  isSpoilerFreeAutoPlay,
  normalizeTypedAnswer,
  speakableText,
  splitTranslationAndDefinition,
} from "./question-types";

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

const playSpy = vi.hoisted(() => vi.fn().mockResolvedValue({ status: "played" }));

vi.mock("@/lib/api-client", () => ({
  api: apiMock,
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
  PronounceButton: ({ text, autoPlay }: { text: string; autoPlay?: boolean }) =>
    React.createElement(
      "button",
      {
        type: "button",
        "data-testid": "pronounce-button",
        "data-text": text,
        "data-autoplay": String(Boolean(autoPlay)),
        onClick: () => playSpy(text),
      },
      "Play",
    ),
  PronunciationSettingsBar: () =>
    React.createElement("div", { "data-testid": "pronunciation-settings-bar" }, "Audio settings controls"),
}));

import { VocabularyQuizRunner } from "./VocabularyQuizRunner";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("Milestone 4: Vocabulary Practice pure helpers", () => {
  it("never enables spoiler TTS for UZB->ENG, SPELLING, or FILL_BLANK", () => {
    expect(isSpoilerFreeAutoPlay("eng_uzb")).toBe(true);
    expect(isSpoilerFreeAutoPlay("listen_choose")).toBe(true);
    expect(isSpoilerFreeAutoPlay("listen_type")).toBe(true);
    expect(isSpoilerFreeAutoPlay("uzb_eng")).toBe(false);
    expect(isSpoilerFreeAutoPlay("spelling")).toBe(false);
    expect(isSpoilerFreeAutoPlay("fill_blank")).toBe(false);

    expect(speakableText({ type: "uzb_eng", prompt: "barqaror", speak: "sustainable" })).toBeNull();
    expect(speakableText({ type: "spelling", prompt: "barqaror", speak: "sustainable" })).toBeNull();
    expect(speakableText({ type: "eng_uzb", prompt: "sustainable" })).toBe("sustainable");
  });

  it("splits Uzbek translation and English definition cleanly", () => {
    expect(splitTranslationAndDefinition("barqaror — able to be maintained at a certain rate")).toEqual({
      primary: "barqaror",
      secondary: "able to be maintained at a certain rate",
    });
    expect(splitTranslationAndDefinition("barqaror (able to be maintained over time)")).toEqual({
      primary: "barqaror",
      secondary: "able to be maintained over time",
    });
    expect(splitTranslationAndDefinition("kitob (n)")).toEqual({
      primary: "kitob (n)",
      secondary: null,
    });
  });

  it("normalizes typed spelling and builds non-spoiling masked hints", () => {
    expect(normalizeTypedAnswer("  Ice   Cream  ")).toBe("ice cream");
    expect(buildMaskedHintFromWord("sustainable")).toBe("S _ _ _ _ _ _ _ _ _ _");
    expect(buildMaskedHintFromWord("ice cream")).toBe("I _ _    _ _ _ _ _");
  });
});

describe("Milestone 4: VocabularyQuizRunner UX", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    apiMock.get.mockReset();
    apiMock.post.mockReset();
    playSpy.mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
  });

  it("declutters audio controls into top-right popover, renders left A-D badges, splits definitions, and handles keyboard shortcuts", async () => {
    apiMock.get.mockResolvedValueOnce({
      sessionId: "sess-1",
      setTitle: "IELTS Environment",
      questions: [
        {
          id: "q-1",
          wordId: "w-1",
          type: "eng_uzb",
          prompt: "sustainable",
          options: [
            "barqaror — able to be maintained at a certain rate",
            "vaqtinchalik — lasting only for a short time",
            "xavfli (causing harm or danger)",
            "qimmat",
          ],
        },
        {
          id: "q-2",
          wordId: "w-2",
          type: "uzb_eng",
          prompt: "atrof-muhit",
          speak: "environment",
          options: ["environment", "pollution", "climate", "habitat"],
        },
      ],
    });
    apiMock.post.mockResolvedValueOnce({
      score: 1,
      totalWords: 2,
      percentage: 50,
      pointsAwarded: 0,
      mode: "mixed",
      wrongAnswers: [
        { wordId: "w-2", english: "environment", uzbek: "atrof-muhit", userAnswer: "pollution" },
      ],
    });

    await act(async () => {
      root.render(React.createElement(VocabularyQuizRunner, { setId: "set-1", mode: "mixed" }));
      await Promise.resolve();
    });

    // Audio settings bar must NOT clutter the card until popover toggled
    expect(container.querySelector('[data-testid="pronunciation-settings-bar"]')).toBeNull();
    const audioToggle = container.querySelector<HTMLButtonElement>('[data-testid="audio-settings-toggle"]');
    expect(audioToggle).not.toBeNull();

    await act(async () => {
      audioToggle!.click();
    });
    expect(container.querySelector('[data-testid="audio-settings-popover"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="pronunciation-settings-bar"]')).not.toBeNull();

    // Left A/B/C/D badges and split Uzbek/English definitions
    const firstOpt = container.querySelector('[data-testid="vocab-option-0"]')!;
    expect(firstOpt.firstElementChild?.getAttribute("data-testid")).toBe("option-badge-A");
    expect(firstOpt.querySelector('[data-testid="option-primary"]')?.textContent).toBe("barqaror");
    expect(firstOpt.querySelector('[data-testid="option-definition"]')?.textContent).toBe(
      "able to be maintained at a certain rate",
    );

    // Stop practice has whitespace-nowrap so it never wraps awkwardly
    const stopBtn = container.querySelector('[data-testid="stop-practice-btn"]');
    expect(stopBtn?.className).toContain("whitespace-nowrap");

    // Keyboard shortcut R replays audio on eng_uzb
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true }));
    });
    expect(playSpy).toHaveBeenCalledWith("sustainable");

    // Keyboard shortcut '1' answers option A, then Enter advances to Q2 (uzb_eng)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true }));
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    // Q2 is uzb_eng: NO pronounce button (anti-spoiler TTS!)
    expect(container.querySelector('[data-testid="vocab-quiz"]')?.getAttribute("data-question-type")).toBe("uzb_eng");
    expect(container.querySelector('[data-testid="pronounce-button"]')).toBeNull();

    // Keyboard shortcut 'b' picks option B ("pollution"), then advance triggers submit
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", bubbles: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(600);
      await Promise.resolve();
    });

    // Summary screen shows Retry missed words button
    const retryBtn = container.querySelector<HTMLButtonElement>('[data-testid="retry-missed-btn"]');
    expect(retryBtn).not.toBeNull();
    expect(retryBtn?.textContent).toContain("1");

    // Clicking Retry Missed Words launches SPELLING drill with progressive hints & instant feedback
    await act(async () => {
      retryBtn!.click();
    });
    expect(container.querySelector('[data-testid="vocab-quiz"]')?.getAttribute("data-question-type")).toBe("spelling");
    expect(container.querySelector('[data-testid="pronounce-button"]')).toBeNull();

    // Progressive hints: click once -> First letter; click again -> Masked letters (never full word)
    const hintBtn1 = container.querySelector<HTMLButtonElement>('[data-testid="spelling-hint-btn"]')!;
    await act(async () => {
      hintBtn1.click();
    });
    expect(container.querySelector('[data-testid="spelling-hint-first-letter"]')?.textContent).toContain("E…");

    const hintBtn2 = container.querySelector<HTMLButtonElement>('[data-testid="spelling-hint-btn"]')!;
    await act(async () => {
      hintBtn2.click();
    });
    const maskedText = container.querySelector('[data-testid="spelling-hint-masked"]')?.textContent ?? "";
    expect(maskedText).toContain("E _ _ _ _ _ _ _ _ _ _");
    expect(maskedText.toLowerCase()).not.toContain("environment");

    // Smart case/whitespace normalization: "  ENVIRONMENT  " is accepted as correct!
    const input = container.querySelector<HTMLInputElement>('[data-testid="spelling-input"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, "  ENVIRONMENT  ");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const submitBtn = container.querySelector<HTMLButtonElement>('[data-testid="spelling-submit-btn"]')!;
    await act(async () => {
      submitBtn.click();
    });
    expect(container.querySelector('[data-testid="spelling-feedback"]')?.textContent).toContain("Correct!");

    await act(async () => {
      vi.advanceTimersByTime(700);
    });
    expect(container.querySelector('[data-testid="vocab-quiz-summary"]')?.textContent).toContain("100%");
    expect(container.querySelector('[data-testid="vocab-quiz-summary"]')?.textContent).toContain("All missed words reviewed!");
  });
});
