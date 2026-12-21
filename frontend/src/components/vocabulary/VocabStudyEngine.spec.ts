// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enMessages from "../../../messages/en.json";
import { buildClozePrompt, gradeSpelling, highlightWordInSentence } from "@/lib/vocab-grading";
import type { RichVocabWord } from "./vocab-types";

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

const speechMock = vi.hoisted(() => ({
  speakWord: vi.fn(() => true),
  isSpeechSupported: vi.fn(() => true),
  stopSpeech: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
  api: apiMock,
}));

vi.mock("@/lib/vocab-speech", () => speechMock);

vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href, ...props }: React.ComponentProps<"a"> & { href: string }) =>
    React.createElement("a", { href, ...props }, children),
}));

function lookupKey(ns: string, key: string): string {
  const parts = `${ns}.${key}`.split(".");
  let cur: unknown = enMessages;
  for (const part of parts) {
    if (cur && typeof cur === "object" && part in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return key;
    }
  }
  return typeof cur === "string" ? cur : key;
}

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: Record<string, unknown>) => {
    let msg = lookupKey(ns, key);
    if (values) {
      for (const [k, v] of Object.entries(values)) {
        msg = msg.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
      }
    }
    return msg;
  },
}));

import { VocabStudyEngine } from "./VocabStudyEngine";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SAMPLE_WORDS: RichVocabWord[] = [
  {
    id: "w-1",
    wordId: "w-1",
    setId: "set-ielts",
    word: "resilient",
    translationUz: "chidamli, bardoshli",
    definitionEn: "Able to recover quickly from difficult conditions.",
    phonetic: "/rɪˈzɪl.jənt/",
    partOfSpeech: "adjective",
    exampleSentence: "Local communities proved remarkably resilient after the storm.",
    collocations: ["emotionally resilient", "resilient economy"],
    synonyms: ["tough", "adaptable"],
    track: "ielts",
    level: "C1",
    masteryState: "learning",
    srs: {
      easeFactor: 2.5,
      intervalDays: 0,
      correctStreak: 0,
      lapses: 1,
      mistakeCount: 1,
      reviewCount: 1,
      isMastered: false,
      isDue: true,
      isWeak: true,
      nextReviewAt: null,
      lastReviewed: null,
      intervalPreviews: { again: "10m", hard: "12h", good: "1d", easy: "4d" },
    },
  },
  {
    id: "w-2",
    wordId: "w-2",
    setId: "set-ielts",
    word: "mitigate",
    translationUz: "yumshatmoq, kamaytirmoq",
    definitionEn: "Make something less severe, serious, or painful.",
    phonetic: "/ˈmɪt.ɪ.ɡeɪt/",
    partOfSpeech: "verb",
    exampleSentence: "New policies aim to mitigate the effects of climate change.",
    collocations: ["mitigate risk", "mitigate damage"],
    synonyms: ["alleviate", "reduce"],
    track: "ielts",
    level: "IELTS",
    masteryState: "review",
    srs: {
      easeFactor: 2.5,
      intervalDays: 1,
      correctStreak: 1,
      lapses: 0,
      mistakeCount: 0,
      reviewCount: 1,
      isMastered: false,
      isDue: true,
      isWeak: false,
      nextReviewAt: null,
      lastReviewed: null,
      intervalPreviews: { again: "10m", hard: "2d", good: "6d", easy: "8d" },
    },
  },
];

describe("Vocabulary Engine 2x: grading helpers & VocabStudyEngine", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.post.mockReset();
    apiMock.post.mockResolvedValue({ newlyMastered: false, xpEarned: 2 });
    speechMock.speakWord.mockClear();
    speechMock.stopSpeech.mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("grades exact, near-miss (transposition/typo), and wrong spellings cleanly", () => {
    expect(gradeSpelling("Resilient ", "resilient").status).toBe("exact");
    expect(gradeSpelling("resileint", "resilient").status).toBe("near_miss");
    expect(gradeSpelling("resilint", "resilient").status).toBe("near_miss");
    expect(gradeSpelling("completely", "resilient").status).toBe("wrong");

    const cloze = buildClozePrompt("resilient", "She is very resilient under pressure.");
    expect(cloze.hasBlank).toBe(true);
    expect(cloze.before).toBe("She is very ");
    expect(cloze.after).toBe(" under pressure.");

    const segs = highlightWordInSentence("She is very resilient under pressure.", "resilient");
    expect(segs.some((s) => s.highlighted && s.text === "resilient")).toBe(true);
  });

  it("supports Flashcard flip via Space, audio replay via R, and SM-2 rating via 1-4 keyboard shortcuts", async () => {
    await act(async () => {
      root.render(
        React.createElement(VocabStudyEngine, {
          initialMode: "flashcard",
          queueType: "due",
          initialItems: SAMPLE_WORDS,
          initialDistractors: ["ubiquitous", "pragmatic", "coherent"],
          currentStreak: 4,
        }),
      );
    });

    expect(container.querySelector('[data-testid="flashcard-word"]')?.textContent).toBe("resilient");
    expect(container.querySelector('[data-testid="flashcard-ipa"]')?.textContent).toBe("/rɪˈzɪl.jənt/");
    expect(container.querySelector('[data-testid="flashcard-back"]')).toBeNull();

    // Press R -> triggers Web Speech pronunciation
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "r" }));
    });
    expect(speechMock.speakWord).toHaveBeenCalledWith(
      "resilient",
      expect.objectContaining({ accent: "en-GB", slow: false }),
    );

    // Press Space -> flips card and reveals translation, collocations & interval previews
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space" }));
    });
    expect(container.querySelector('[data-testid="flashcard-back"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="flashcard-translation"]')?.textContent).toBe("chidamli, bardoshli");
    expect(container.querySelector('[data-testid="interval-good"]')?.textContent).toBe("1d");
    expect(container.textContent).toContain("emotionally resilient");

    // Press 3 -> rates "good", optimistically advances to card 2 ("mitigate"), and posts SM-2 review
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "3" }));
      await Promise.resolve();
    });
    expect(apiMock.post).toHaveBeenCalledWith(
      "/v1/vocabulary/srs/review",
      expect.objectContaining({ wordId: "w-1", rating: "good" }),
    );
    expect(container.querySelector('[data-testid="flashcard-word"]')?.textContent).toBe("mitigate");
  });

  it("grades Context Cloze options with instant green/red feedback and syncs SM-2", async () => {
    await act(async () => {
      root.render(
        React.createElement(VocabStudyEngine, {
          initialMode: "cloze",
          queueType: "deck",
          initialItems: [SAMPLE_WORDS[0]],
          initialDistractors: ["ubiquitous", "pragmatic", "coherent"],
        }),
      );
    });

    expect(container.querySelector('[data-testid="cloze-sentence"]')?.textContent).toContain("_____");
    const optionButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-testid^="cloze-option-"]'));
    expect(optionButtons.length).toBe(4);
    const correctBtn = optionButtons.find((b) => b.textContent?.trim() === "resilient");
    expect(correctBtn).toBeDefined();

    await act(async () => {
      correctBtn!.click();
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="cloze-feedback-correct"]')).not.toBeNull();
    expect(apiMock.post).toHaveBeenCalledWith(
      "/v1/vocabulary/srs/review",
      expect.objectContaining({ wordId: "w-1", rating: "good" }),
    );
  });

  it("grades Listening & Spelling (exact and near-miss) and supports slow speed toggle", async () => {
    await act(async () => {
      root.render(
        React.createElement(VocabStudyEngine, {
          initialMode: "listening_spelling",
          queueType: "due",
          initialItems: SAMPLE_WORDS,
        }),
      );
    });

    // Toggle slow speed -> replays audio at slow=true
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="listening-slow-toggle"]')!.click();
    });
    expect(speechMock.speakWord).toHaveBeenCalledWith(
      "resilient",
      expect.objectContaining({ slow: true }),
    );

    // Enter a near-miss spelling ("resileint") -> shows near_miss warning & submits "again"
    const input = container.querySelector<HTMLInputElement>('[data-testid="listening-input"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "resileint");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="listening-check-btn"]')!.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="spelling-feedback-near_miss"]')).not.toBeNull();
    expect(apiMock.post).toHaveBeenCalledWith(
      "/v1/vocabulary/srs/review",
      expect.objectContaining({ wordId: "w-1", rating: "again" }),
    );

    // Advance to second card ("mitigate") and spell it exactly right
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="study-next-btn"]')!.click();
    });
    const input2 = container.querySelector<HTMLInputElement>('[data-testid="listening-input"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(input2, "mitigate");
      input2.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="listening-check-btn"]')!.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="spelling-feedback-exact"]')).not.toBeNull();
    expect(apiMock.post).toHaveBeenCalledWith(
      "/v1/vocabulary/srs/review",
      expect.objectContaining({ wordId: "w-2", rating: "good" }),
    );

    // Finish session -> summary card shows 50% accuracy, missed word "resilient", and Retry Missed Words works!
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="study-next-btn"]')!.click();
    });
    expect(container.querySelector('[data-testid="study-session-summary"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="summary-accuracy"]')?.textContent).toBe("50%");
    expect(container.textContent).toContain("resilient");

    // Click Retry Missed Words -> restarts queue with ONLY "resilient" (1 card)
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="retry-missed-words-btn"]')!.click();
    });
    expect(container.querySelector('[data-testid="study-session-summary"]')).toBeNull();
    expect(container.querySelector('[data-testid="study-progress-label"]')?.textContent).toContain("1");
    expect(container.querySelector('[data-testid="study-progress-label"]')?.textContent).toContain("of 1");
  });
});
