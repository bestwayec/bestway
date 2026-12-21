// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: Record<string, unknown>) => {
    const node = ns.split(".").reduce<any>((tree, part) => tree?.[part], en);
    const resolved = key.split(".").reduce<any>((tree, part) => tree?.[part], node);
    const template = typeof resolved === "string" ? resolved : key;
    return template.replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? ""));
  },
}));

import { SentenceGapChecker } from "./SentenceGapChecker";
import { checkGapFillLocal, checkSentenceLocal } from "@/lib/general-english-checker";

let host: HTMLDivElement;
let root: Root;

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    input instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("General English Gap-Fill & Sentence Correctness Checker", () => {
  it("highlights Correct (green) and Incorrect (red) gaps with exact right answer and grammar explanation", async () => {
    await act(async () => {
      root.render(React.createElement(SentenceGapChecker, { disableRemoteAi: true }));
    });

    const gap1 = host.querySelector<HTMLInputElement>('[data-testid="ge-gap-input-ge-gap-1"]')!;
    const gap2 = host.querySelector<HTMLInputElement>('[data-testid="ge-gap-input-ge-gap-2"]')!;

    await act(async () => {
      setInputValue(gap1, "goes");
      setInputValue(gap2, "since");
    });

    const checkBtn = host.querySelector<HTMLButtonElement>('[data-testid="ge-check-gaps-btn"]')!;
    await act(async () => checkBtn.click());

    // Gap 1 is Correct (green)
    const row1 = host.querySelector('[data-testid="ge-gap-row-ge-gap-1"]')!;
    expect(row1.getAttribute("data-status")).toBe("correct");
    expect(host.querySelector('[data-testid="ge-gap-badge-ge-gap-1"]')?.textContent).toContain("Correct");
    expect(host.querySelector('[data-testid="ge-gap-explanation-ge-gap-1"]')?.textContent).toContain("Present simple");

    // Gap 2 is Incorrect (red), shows exact right answer 'for' + explanation
    const row2 = host.querySelector('[data-testid="ge-gap-row-ge-gap-2"]')!;
    expect(row2.getAttribute("data-status")).toBe("incorrect");
    expect(host.querySelector('[data-testid="ge-gap-badge-ge-gap-2"]')?.textContent).toContain("Incorrect");
    expect(host.querySelector('[data-testid="ge-gap-right-ge-gap-2"]')?.textContent).toContain("for");
    expect(host.querySelector('[data-testid="ge-gap-explanation-ge-gap-2"]')?.textContent).toContain("duration");
  });

  it("grades General English Reading Practice MCQ and gap-fill questions immediately", async () => {
    await act(async () => {
      root.render(React.createElement(SentenceGapChecker, { initialMode: "reading", disableRemoteAi: true }));
    });

    const optA = host.querySelector<HTMLButtonElement>('[data-testid="ge-reading-opt-ge-read-q1-A"]')!;
    const gapInput = host.querySelector<HTMLInputElement>('[data-testid="ge-reading-input-ge-read-q2"]')!;
    const optB = host.querySelector<HTMLButtonElement>('[data-testid="ge-reading-opt-ge-read-q3-B"]')!;

    await act(async () => {
      optA.click();
      setInputValue(gapInput, "lots");
      optB.click();
    });

    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="ge-check-reading-btn"]')!.click());

    expect(host.querySelector('[data-testid="ge-reading-score-badge"]')?.textContent).toContain("3/3 correct (100%)");
    expect(host.querySelector('[data-testid="ge-reading-q-ge-read-q1"]')?.getAttribute("data-status")).toBe("correct");
    expect(host.querySelector('[data-testid="ge-reading-q-ge-read-q2"]')?.getAttribute("data-status")).toBe("correct");
  });

  it("shows Original -> Corrected sentence comparison and error explanations in Sentence Checker mode", async () => {
    await act(async () => {
      root.render(React.createElement(SentenceGapChecker, { initialMode: "sentence", disableRemoteAi: true }));
    });

    const textarea = host.querySelector<HTMLTextAreaElement>('[data-testid="ge-sentence-input"]')!;
    await act(async () => {
      setInputValue(textarea, "She don't have informations about the exam.");
    });

    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="ge-check-sentence-btn"]')!.click());

    const resultBox = host.querySelector('[data-testid="ge-sentence-result"]')!;
    expect(resultBox.getAttribute("data-status")).toBe("incorrect");
    expect(host.querySelector('[data-testid="ge-sentence-verdict"]')?.textContent).toContain("Needs Correction");
    expect(host.querySelector('[data-testid="ge-sentence-original"]')?.textContent).toContain("She don't have informations");
    expect(host.querySelector('[data-testid="ge-sentence-corrected"]')?.textContent).toContain("She doesn't have information");
    expect(host.querySelector('[data-testid="ge-sentence-issues"]')?.textContent).toContain("doesn't");
  });

  it("handles contractions and exact model answers cleanly in pure helper functions", () => {
    const gapRes = checkGapFillLocal([
      { id: "g1", prompt: "He ___ go to school.", userAnswer: "does not", correctAnswers: ["doesn't"] },
    ]);
    expect(gapRes.correctCount).toBe(1);
    expect(gapRes.results[0].isCorrect).toBe(true);

    const okSentence = checkSentenceLocal("She goes to school every day.");
    expect(okSentence.isCorrect).toBe(true);
    expect(okSentence.issues).toHaveLength(0);

    const guidedMismatch = checkSentenceLocal("We didn't went there.", ["We didn't go there."]);
    expect(guidedMismatch.isCorrect).toBe(false);
    expect(guidedMismatch.corrected).toBe("We didn't go there.");
    expect(guidedMismatch.source).toBe("answer_key");
  });
});
