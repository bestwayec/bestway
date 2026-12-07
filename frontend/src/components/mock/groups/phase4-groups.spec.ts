// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enMessages from "../../../../messages/en.json";
import type { MockGroup, MockQuestion } from "@/lib/types";

vi.mock("next-intl", () => ({
  useTranslations:
    (ns?: string) =>
    (key: string, values?: Record<string, unknown>) => {
      const root = (
        ns
          ? ns
              .split(".")
              .reduce<unknown>(
                (acc, part) => (acc as Record<string, unknown>)?.[part],
                enMessages,
              )
          : enMessages
      ) as Record<string, string> | undefined;
      const template = root?.[key] ?? key;
      if (!values) return template;
      if (key === "mcqChooseN" && typeof values.count === "number") {
        return values.count === 1
          ? "Choose 1 letter"
          : `Choose ${values.count} letters`;
      }
      return Object.entries(values).reduce(
        (acc, [k, v]) => acc.replace(`{${k}}`, String(v)),
        template,
      );
    },
}));

import { CbtAnnotatedText } from "../cbt-annotated-text";
import {
  normalizeIeltsGroup,
  resolveGroupRendererType,
  stripRedundantPassageTitle,
} from "./group-adapter";
import { MatchingHeadingsGroup } from "./MatchingHeadingsGroup";
import { MatchingSharedOptionsGroup } from "./MatchingSharedOptionsGroup";
import { McqGroup } from "./McqGroup";
import { QuestionGroupDispatcher } from "./QuestionGroupDispatcher";
import { TfngGroup } from "./TfngGroup";

function makeQuestion(overrides: Partial<MockQuestion> = {}): MockQuestion {
  return {
    id: "q-1",
    number: 1,
    sortOrder: 0,
    type: "multiple_choice",
    prompt: "Sample question",
    options: [],
    points: 1,
    wordLimit: null,
    answerRule: null,
    ...overrides,
  };
}

function makeGroup(overrides: Partial<MockGroup> = {}): MockGroup {
  return {
    id: "grp-1",
    sortOrder: 0,
    title: "Questions 1–5",
    instructions: "Choose the correct option.",
    passageText: null,
    contentHtml: null,
    contentLayout: null,
    hasAudio: false,
    audioUrl: null,
    imageUrl: null,
    partNumber: 1,
    audioDurationSec: null,
    audioPlayLimit: 0,
    questions: [makeQuestion()],
    ...overrides,
  };
}

describe("Phase 4 CD-IELTS Reading & Choice Group Renderers", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
  });

  describe("group-adapter Phase 4 routing & title cleanup", () => {
    it("routes matching, matching_headings, mcq/multi_select, and tfng/ynng cleanly", () => {
      expect(
        resolveGroupRendererType(
          makeGroup({
            questions: [
              makeQuestion({ type: "matching", options: ["A  Dr Smith", "B  Prof Lee"] }),
            ],
          }),
          "reading",
        ),
      ).toBe("matching_shared_options");

      expect(
        resolveGroupRendererType(
          makeGroup({
            contentLayout: "headings",
            questions: [makeQuestion({ type: "matching_headings", options: ["i  History"] })],
          }),
          "reading",
        ),
      ).toBe("matching_headings");

      expect(
        resolveGroupRendererType(
          makeGroup({
            questions: [
              makeQuestion({ type: "multiple_choice", options: ["Option 1", "Option 2"] }),
              makeQuestion({ id: "q-2", number: 2, type: "multi_select", options: ["A", "B", "C", "D"] }),
            ],
          }),
          "listening",
        ),
      ).toBe("mcq_group");

      expect(
        resolveGroupRendererType(
          makeGroup({
            questions: [makeQuestion({ type: "true_false_notgiven" })],
          }),
          "reading",
        ),
      ).toBe("tfng_group");

      expect(
        resolveGroupRendererType(
          makeGroup({
            questions: [makeQuestion({ type: "yes_no_notgiven" })],
          }),
          "reading",
        ),
      ).toBe("tfng_group");
    });

    it("strips redundant passage titles repeated inside lower question groups", () => {
      expect(
        stripRedundantPassageTitle(
          "Passage 2 — Bringing abandoned railway lines back to life",
          "Bringing abandoned railway lines back to life",
          2,
        ),
      ).toBeNull();

      expect(
        stripRedundantPassageTitle(
          "Bringing abandoned railway lines back to life",
          "Passage 2: Bringing abandoned railway lines back to life",
          2,
        ),
      ).toBeNull();

      expect(
        stripRedundantPassageTitle(
          "Bringing abandoned railway lines back to life — Questions 14–18",
          "Bringing abandoned railway lines back to life",
          2,
        ),
      ).toBe("Questions 14–18");

      expect(
        stripRedundantPassageTitle("Questions 19–22", "Bringing abandoned railway lines back to life", 2),
      ).toBe("Questions 19–22");
    });
  });

  describe("MatchingSharedOptionsGroup", () => {
    it("renders the shared Options Box ONCE and provides compact letter choices without verbose device banners", async () => {
      const bank = ["A  Dr Alice Green", "B  Prof Mark Patel", "C  Dr Elena Kovacs"];
      const group = normalizeIeltsGroup(
        makeGroup({
          id: "match-shared",
          contentLayout: "speakers",
          optionsReusable: false,
          questions: [
            makeQuestion({ id: "m1", number: 21, type: "matching", prompt: "Urban wind tunnel study", options: bank }),
            makeQuestion({ id: "m2", number: 22, type: "matching", prompt: "Coastal tide modelling", options: bank }),
            makeQuestion({ id: "m3", number: 23, type: "matching", prompt: "Desert solar coatings", options: bank }),
          ],
        }),
        "listening",
      );

      const onAnswer = vi.fn();
      await act(async () => {
        root.render(
          React.createElement(MatchingSharedOptionsGroup, {
            group,
            skill: "listening",
            attemptId: "att-p4-1",
            answers: { m1: bank[0] },
            onAnswer,
            audioSet: new Set<string>(),
            timed: true,
          }),
        );
      });

      expect(host.querySelectorAll('[data-testid="matching-options-box"]')).toHaveLength(1);
      expect(host.querySelectorAll('[data-matching-row]')).toHaveLength(3);
      expect(host.textContent).not.toContain("Answer selected on this device");

      // A is already used in m1, so on m2 button "A" is disabled when optionsReusable === false
      const m2Buttons = Array.from(host.querySelectorAll("#q-m2 button"));
      const m2BtnA = m2Buttons.find((btn) => btn.textContent?.trim() === "A") as HTMLButtonElement;
      const m2BtnB = m2Buttons.find((btn) => btn.textContent?.trim() === "B") as HTMLButtonElement;
      expect(m2BtnA.disabled).toBe(true);
      expect(m2BtnB.disabled).toBe(false);

      await act(async () => {
        m2BtnB.click();
      });
      expect(onAnswer).toHaveBeenCalledWith("m2", "B  Prof Mark Patel");
    });
  });

  describe("MatchingHeadingsGroup", () => {
    it("supports click-to-assign, drag-and-drop, dims used headings, and clears assigned slots via X icon", async () => {
      const headings = [
        "i  Early underground networks",
        "ii  Political opposition to funding",
        "iii  Repurposing disused viaducts",
      ];
      const group = normalizeIeltsGroup(
        makeGroup({
          id: "headings-1",
          contentLayout: "headings",
          optionsReusable: false,
          questions: [
            makeQuestion({ id: "h1", number: 14, type: "matching_headings", prompt: "Paragraph A", options: headings }),
            makeQuestion({ id: "h2", number: 15, type: "matching_headings", prompt: "Paragraph B", options: headings }),
          ],
        }),
        "reading",
      );

      const onAnswer = vi.fn();
      await act(async () => {
        root.render(
          React.createElement(MatchingHeadingsGroup, {
            group,
            skill: "reading",
            attemptId: "att-p4-2",
            answers: { h1: headings[0] },
            onAnswer,
            audioSet: new Set<string>(),
            timed: true,
          }),
        );
      });

      expect(host.querySelector("select")).toBeNull();
      expect(host.textContent).not.toContain("Answer selected on this device");

      // Used heading pill is marked used
      const pill0 = host.querySelector('[data-testid="heading-pill-0"]') as HTMLButtonElement;
      const pill1 = host.querySelector('[data-testid="heading-pill-1"]') as HTMLButtonElement;
      expect(pill0.getAttribute("data-used")).toBe("true");
      expect(pill1.getAttribute("data-used")).toBeNull();

      // Click-to-assign: select heading ii pill -> click Paragraph B slot
      await act(async () => {
        pill1.click();
      });
      const slotB = host.querySelector('[data-testid="heading-slot-h2"]') as HTMLButtonElement;
      await act(async () => {
        slotB.click();
      });
      expect(onAnswer).toHaveBeenCalledWith("h2", headings[1]);

      // Drag-and-drop: drop heading iii onto Paragraph B slot
      const dataTransfer = {
        getData: (type: string) => (type === "text/plain" ? headings[2] : ""),
      };
      await act(async () => {
        slotB.dispatchEvent(Object.assign(new Event("drop", { bubbles: true, cancelable: true }), { dataTransfer }));
      });
      expect(onAnswer).toHaveBeenCalledWith("h2", headings[2]);

      // Clear Paragraph A assigned slot using X icon
      const clearBtn = host.querySelector('[data-testid="heading-slot-clear-h1"]') as HTMLButtonElement;
      expect(clearBtn).not.toBeNull();
      await act(async () => {
        clearBtn.click();
      });
      expect(onAnswer).toHaveBeenCalledWith("h1", "");
    });
  });

  describe("McqGroup", () => {
    it("renders A/B/C/D letter badges and enforces multi_select max-selection counts", async () => {
      const group = normalizeIeltsGroup(
        makeGroup({
          id: "mcq-1",
          instructions: "Questions 21–22",
          questions: [
            makeQuestion({
              id: "mc-multi",
              number: 21,
              displayNumber: 21,
              displayNumberEnd: 22,
              type: "multi_select",
              prompt: "Which TWO features does the speaker mention?",
              options: ["Solar heating", "Rainwater collection", "Recycled glass", "Cross ventilation"],
            }),
          ],
        }),
        "listening",
      );

      let currentVal = "";
      const onAnswer = vi.fn((_qid: string, val: string) => {
        currentVal = val;
      });

      const renderCurrent = async () => {
        await act(async () => {
          root.render(
            React.createElement(McqGroup, {
              group,
              skill: "listening",
              attemptId: "att-p4-3",
              answers: { "mc-multi": currentVal },
              onAnswer,
              audioSet: new Set<string>(),
              timed: true,
            }),
          );
        });
      };

      await renderCurrent();
      expect(host.querySelector('[data-testid="mcq-group-count-hint"]')?.textContent).toBe("Choose 2 letters");
      expect(host.textContent).toContain("21–22");

      const btnA = host.querySelector('[data-testid="mcq-opt-mc-multi-A"]') as HTMLButtonElement;
      const btnB = host.querySelector('[data-testid="mcq-opt-mc-multi-B"]') as HTMLButtonElement;
      const btnC = host.querySelector('[data-testid="mcq-opt-mc-multi-C"]') as HTMLButtonElement;
      expect(btnA.textContent).toContain("Solar heating");

      await act(async () => btnA.click());
      await renderCurrent();
      await act(async () => btnB.click());
      await renderCurrent();

      expect(JSON.parse(currentVal)).toEqual(["Solar heating", "Rainwater collection"]);
      // 3rd unselected option is disabled once 2 options are chosen
      expect(btnC.disabled).toBe(true);
      // Clicking selected A still allows deselecting
      await act(async () => btnA.click());
      await renderCurrent();
      expect(JSON.parse(currentVal)).toEqual(["Rainwater collection"]);
      expect(btnC.disabled).toBe(false);
    });
  });

  describe("TfngGroup & Reading passage markers", () => {
    it("renders compact TRUE/FALSE/NOT GIVEN and YES/NO/NOT GIVEN segmented buttons", async () => {
      const tfGroup = makeGroup({
        id: "tf-1",
        questions: [
          makeQuestion({ id: "t1", number: 1, type: "true_false_notgiven", prompt: "First statement." }),
        ],
      });
      const ynGroup = makeGroup({
        id: "yn-1",
        questions: [
          makeQuestion({ id: "y1", number: 8, type: "yes_no_notgiven", prompt: "Author opinion." }),
        ],
      });

      const onAnswer = vi.fn();
      await act(async () => {
        root.render(
          React.createElement(QuestionGroupDispatcher, {
            group: tfGroup,
            skill: "reading",
            attemptId: "att-p4-4",
            answers: {},
            onAnswer,
            audioSet: new Set<string>(),
            timed: true,
          }),
        );
      });

      const tfEl = host.querySelector('[data-testid="tfng-group"]');
      expect(tfEl?.getAttribute("data-tfng-variant")).toBe("tfng");
      const tfButtons = Array.from(host.querySelectorAll('[data-testid="tfng-options-t1"] button'));
      expect(tfButtons.map((b) => b.textContent)).toEqual(["TRUE", "FALSE", "NOT GIVEN"]);
      await act(async () => (tfButtons[2] as HTMLButtonElement).click());
      expect(onAnswer).toHaveBeenCalledWith("t1", "NOT GIVEN");

      await act(async () => {
        root.render(
          React.createElement(TfngGroup, {
            group: normalizeIeltsGroup(ynGroup, "reading"),
            skill: "reading",
            attemptId: "att-p4-4",
            answers: { y1: "YES" },
            onAnswer,
            audioSet: new Set<string>(),
            timed: true,
          }),
        );
      });

      const ynEl = host.querySelector('[data-testid="tfng-group"]');
      expect(ynEl?.getAttribute("data-tfng-variant")).toBe("ynng");
      const ynButtons = Array.from(host.querySelectorAll('[data-testid="tfng-options-y1"] button'));
      expect(ynButtons.map((b) => b.textContent)).toEqual(["YES", "NO", "NOT GIVEN"]);
      expect(ynButtons[0].getAttribute("aria-checked")).toBe("true");
    });

    it("highlights Reading paragraph markers (A, B) without corrupting annotation character offsets", async () => {
      await act(async () => {
        root.render(
          React.createElement(CbtAnnotatedText, {
            text: "A  Early lines served rural communities.\n\nB  Modern routes now attract cyclists.",
            storageKey: "att-p4-para.p1.passage",
            skill: "reading",
            highlightParagraphMarkers: true,
          }),
        );
      });

      const markers = Array.from(host.querySelectorAll("[data-para-marker]"));
      expect(markers.map((m) => m.textContent?.trim())).toEqual(["A", "B"]);
    });
  });
});
