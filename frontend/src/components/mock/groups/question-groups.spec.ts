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
      if (key === "wordLimitNoMoreThan" && typeof values.count === "number") {
        return values.count === 1
          ? "NO MORE THAN 1 WORD"
          : `NO MORE THAN ${values.count} WORDS`;
      }
      return Object.entries(values).reduce(
        (acc, [k, v]) => acc.replace(`{${k}}`, String(v)),
        template,
      );
    },
}));

import {
  groupQuestionsForIelts,
  normalizeIeltsGroup,
  resolveGroupRendererType,
} from "./group-adapter";
import { FormTableCompletionGroup } from "./FormTableCompletionGroup";
import { NoteSummaryCompletionGroup } from "./NoteSummaryCompletionGroup";
import { MapDiagramLabelGroup } from "./MapDiagramLabelGroup";
import { QuestionGroupDispatcher } from "./QuestionGroupDispatcher";

function makeQuestion(overrides: Partial<MockQuestion> = {}): MockQuestion {
  return {
    id: "q-1",
    number: 1,
    sortOrder: 0,
    type: "note_completion",
    prompt: "Visitor name: ____",
    options: [],
    points: 1,
    wordLimit: 2,
    answerRule: null,
    ...overrides,
  };
}

function makeGroup(overrides: Partial<MockGroup> = {}): MockGroup {
  return {
    id: "grp-1",
    sortOrder: 0,
    title: "Part 1",
    instructions: "Complete the notes below.",
    passageText: null,
    contentHtml: null,
    contentLayout: "notes",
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

describe("IELTS polymorphic question groups (Phase 3)", () => {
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

  describe("groupQuestionsForIelts & resolveGroupRendererType", () => {
    it("normalizes rich MockGroup records and preserves legacy items arrays", () => {
      const legacyGroup = makeGroup({
        contentLayout: "table",
        questions: [],
        items: [
          makeQuestion({ id: "q-11", number: 11, type: "table_completion" }),
          makeQuestion({ id: "q-12", number: 12, type: "table_completion" }),
        ],
      });

      const [normalized] = groupQuestionsForIelts([legacyGroup], "listening");
      expect(normalized.rendererType).toBe("form_table_completion");
      expect(normalized.questions).toHaveLength(2);
      expect(normalized.questions[0].displayNumber).toBe(11);
      expect(normalized.groupWordLimitHint).toBe("NO MORE THAN 2 WORDS");
    });

    it("synthesizes groups cleanly from flat legacy MockQuestion arrays", () => {
      const flat: MockQuestion[] = [
        makeQuestion({ id: "f1", number: 1, type: "table_completion", wordLimit: 1 }),
        makeQuestion({ id: "f2", number: 2, type: "table_completion", wordLimit: 1 }),
        makeQuestion({
          id: "m1",
          number: 3,
          type: "map_labelling",
          options: ["A", "B", "C"],
          wordLimit: null,
        }),
      ];

      const groups = groupQuestionsForIelts(flat, "listening");
      expect(groups).toHaveLength(2);
      expect(groups[0].rendererType).toBe("form_table_completion");
      expect(groups[0].questions).toHaveLength(2);
      expect(groups[1].rendererType).toBe("map_diagram_label");
      expect(groups[1].mapInputMode).toBe("letter_select");
      expect(groups[1].groupWordLimitHint).toBeNull();
    });

    it("routes Phase 4 Reading matching_headings while keeping writing/short_answer on default", () => {
      const readingGroup = makeGroup({
        contentLayout: "headings",
        questions: [
          makeQuestion({
            id: "r1",
            number: 1,
            type: "matching_headings",
            options: ["i", "ii", "iii"],
            wordLimit: null,
          }),
        ],
      });
      expect(resolveGroupRendererType(readingGroup, "reading")).toBe("matching_headings");

      const shortAnswerGroup = makeGroup({
        contentLayout: null,
        questions: [
          makeQuestion({
            id: "s1",
            number: 2,
            type: "short_answer",
            wordLimit: 2,
          }),
        ],
      });
      expect(resolveGroupRendererType(shortAnswerGroup, "listening")).toBe("default");
      expect(resolveGroupRendererType(readingGroup, "writing")).toBe("default");
    });
  });

  describe("FormTableCompletionGroup", () => {
    it("renders gapped tables cleanly and displays word limit only ONCE at group header", async () => {
      const group = normalizeIeltsGroup(
        makeGroup({
          contentLayout: "table",
          instructions: "Complete the table below.",
          contentHtml:
            '<table><thead><tr><th>Item</th><th>Detail</th></tr></thead><tbody><tr><td>Fee</td><td><span data-gap="1"></span> per day</td></tr><tr><td>Deposit</td><td><span data-gap="2"></span></td></tr></tbody></table>',
          questions: [
            makeQuestion({ id: "q1", number: 1, type: "table_completion", wordLimit: 2 }),
            makeQuestion({ id: "q2", number: 2, type: "table_completion", wordLimit: 2 }),
          ],
        }),
        "listening",
      );

      const onAnswer = vi.fn();
      await act(async () => {
        root.render(
          React.createElement(FormTableCompletionGroup, {
            group,
            skill: "listening",
            attemptId: "att-1",
            answers: { q1: "15" },
            onAnswer,
            audioSet: new Set<string>(),
            timed: true,
          }),
        );
      });

      expect(host.querySelector('[data-testid="form-table-completion-group"]')).not.toBeNull();
      const banners = host.querySelectorAll('[data-testid="form-table-word-limit"]');
      expect(banners).toHaveLength(1);
      expect(banners[0].textContent).toBe("NO MORE THAN 2 WORDS");
      expect(host.textContent?.match(/NO MORE THAN 2 WORDS/g)).toHaveLength(1);
      expect(host.querySelectorAll("table")).toHaveLength(1);
      expect(host.querySelectorAll("input")).toHaveLength(2);
    });

    it("omits duplicate word-limit banner when group instructions already state it", async () => {
      const group = normalizeIeltsGroup(
        makeGroup({
          contentLayout: "form",
          instructions: "Complete the form. Write ONE WORD ONLY for each answer.",
          questions: [
            makeQuestion({
              id: "q1",
              number: 1,
              type: "short_answer",
              prompt: "City: ____",
              answerRule: "ONE_WORD",
              wordLimit: 1,
            }),
            makeQuestion({
              id: "q2",
              number: 2,
              type: "short_answer",
              prompt: "Country: ____",
              answerRule: "ONE_WORD",
              wordLimit: 1,
            }),
          ],
        }),
        "listening",
      );

      await act(async () => {
        root.render(
          React.createElement(FormTableCompletionGroup, {
            group,
            skill: "listening",
            attemptId: "att-1",
            answers: {},
            onAnswer: vi.fn(),
            audioSet: new Set<string>(),
            timed: true,
          }),
        );
      });

      expect(host.querySelector('[data-testid="form-table-word-limit"]')).toBeNull();
      expect(host.querySelectorAll("tr")).toHaveLength(2);
      expect(host.querySelectorAll("input")).toHaveLength(2);
    });
  });

  describe("NoteSummaryCompletionGroup", () => {
    it("renders compact bullet rows with inline inputs and single group word-limit banner", async () => {
      const group = normalizeIeltsGroup(
        makeGroup({
          contentLayout: "notes",
          instructions: "Complete the notes below.",
          questions: [
            makeQuestion({
              id: "n1",
              number: 5,
              type: "note_completion",
              prompt: "Meet near the ____ before noon.",
              answerRule: "ONE_WORD_AND_OR_NUMBER",
            }),
            makeQuestion({
              id: "n2",
              number: 6,
              type: "note_completion",
              prompt: "Bring a waterproof ____.",
              answerRule: "ONE_WORD_AND_OR_NUMBER",
            }),
          ],
        }),
        "listening",
      );

      await act(async () => {
        root.render(
          React.createElement(NoteSummaryCompletionGroup, {
            group,
            skill: "listening",
            attemptId: "att-2",
            answers: {},
            onAnswer: vi.fn(),
            audioSet: new Set<string>(),
            timed: true,
          }),
        );
      });

      const banners = host.querySelectorAll('[data-testid="note-summary-word-limit"]');
      expect(banners).toHaveLength(1);
      expect(banners[0].textContent).toBe("ONE WORD AND/OR A NUMBER");
      expect(host.textContent?.match(/ONE WORD AND\/OR A NUMBER/g)).toHaveLength(1);
      expect(host.querySelectorAll('[data-q-row]')).toHaveLength(2);
      expect(host.querySelectorAll("input")).toHaveLength(2);
    });
  });

  describe("MapDiagramLabelGroup", () => {
    it("renders uncropped object-contain sticky image, Enlarge trigger, and suppresses word limits in letter_select mode", async () => {
      const group = normalizeIeltsGroup(
        makeGroup({
          id: "map-1",
          title: "Harbour Plan",
          contentLayout: "map",
          imageUrl: "/mock/groups/map-1/image",
          questions: [
            makeQuestion({
              id: "mq1",
              number: 11,
              type: "map_labelling",
              prompt: "Boathouse",
              options: ["A", "B", "C", "D", "E", "F", "G"],
              // Even if legacy data had a dirty wordLimit, letter_select must never show it.
              wordLimit: 2,
            }),
          ],
        }),
        "listening",
      );

      const onAnswer = vi.fn();
      await act(async () => {
        root.render(
          React.createElement(MapDiagramLabelGroup, {
            group,
            skill: "listening",
            attemptId: "att-3",
            answers: {},
            onAnswer,
            audioSet: new Set<string>(),
            timed: true,
          }),
        );
      });

      const rootEl = host.querySelector('[data-testid="map-diagram-label-group"]');
      expect(rootEl?.getAttribute("data-map-input-mode")).toBe("letter_select");

      // Media pane uses uncropped object-contain + Enlarge button (prevents bottom label clipping)
      const img = host.querySelector('[data-testid="exam-group-image"]');
      expect(img?.className).toContain("object-contain");
      expect(img?.className).toContain("max-h-none");
      expect(host.querySelector('[data-testid="exam-image-enlarge"]')).not.toBeNull();

      // Strictly NO word limit banner or hint in letter_select
      expect(host.querySelector('[data-testid="map-word-limit"]')).toBeNull();
      expect(host.textContent).not.toMatch(/NO MORE THAN/i);
      expect(host.textContent).not.toMatch(/ONE WORD/i);

      // Selecting letter G pill updates answer
      const letterButtons = Array.from(host.querySelectorAll('[data-map-question-mode="letter_select"] button'));
      const gButton = letterButtons.find((btn) => btn.textContent?.trim() === "G") as HTMLButtonElement;
      expect(gButton).toBeDefined();
      await act(async () => {
        gButton.click();
      });
      expect(onAnswer).toHaveBeenCalledWith("mq1", "G");
    });

    it("renders single word-limit header and text inputs in word_input mode, with graceful missing-image alert", async () => {
      const group = normalizeIeltsGroup(
        makeGroup({
          id: "diag-2",
          title: "Turbine Diagram",
          contentLayout: "diagram",
          inputMode: "word_input",
          imageUrl: null,
          questions: [
            makeQuestion({
              id: "dq1",
              number: 14,
              type: "map_labelling",
              prompt: "Outer casing made of ____",
              options: [],
              wordLimit: 2,
            }),
            makeQuestion({
              id: "dq2",
              number: 15,
              type: "map_labelling",
              prompt: "Rotor blade",
              options: [],
              wordLimit: 2,
            }),
          ],
        }),
        "listening",
      );

      await act(async () => {
        root.render(
          React.createElement(MapDiagramLabelGroup, {
            group,
            skill: "listening",
            attemptId: "att-4",
            answers: {},
            onAnswer: vi.fn(),
            audioSet: new Set<string>(),
            timed: true,
          }),
        );
      });

      expect(host.querySelector('[data-testid="map-image-missing"]')?.getAttribute("role")).toBe("alert");
      const banners = host.querySelectorAll('[data-testid="map-word-limit"]');
      expect(banners).toHaveLength(1);
      expect(banners[0].textContent).toBe("NO MORE THAN 2 WORDS");
      expect(host.textContent?.match(/NO MORE THAN 2 WORDS/g)).toHaveLength(1);
      expect(host.querySelectorAll('[data-map-question-mode="word_input"] input')).toHaveLength(2);
    });
  });

  describe("QuestionGroupDispatcher", () => {
    it("routes listening completion & map groups to specialized components while preserving MCQ defaults", async () => {
      const tableGroup = makeGroup({
        id: "disp-table",
        contentLayout: "table",
        questions: [makeQuestion({ id: "t1", number: 1, type: "table_completion", prompt: "Name: ____" })],
      });

      await act(async () => {
        root.render(
          React.createElement(QuestionGroupDispatcher, {
            group: tableGroup,
            skill: "listening",
            attemptId: "att-5",
            answers: {},
            onAnswer: vi.fn(),
            audioSet: new Set<string>(),
            timed: true,
          }),
        );
      });
      expect(host.querySelector('[data-testid="form-table-completion-group"]')).not.toBeNull();

      const mcqGroup = makeGroup({
        id: "disp-mcq",
        contentLayout: null,
        questions: [
          makeQuestion({
            id: "c1",
            number: 1,
            type: "multiple_choice",
            prompt: "Choose the best title.",
            options: ["A", "B", "C", "D"],
            wordLimit: null,
          }),
        ],
      });

      await act(async () => {
        root.render(
          React.createElement(QuestionGroupDispatcher, {
            group: mcqGroup,
            skill: "reading",
            attemptId: "att-5",
            answers: {},
            onAnswer: vi.fn(),
            audioSet: new Set<string>(),
            timed: true,
          }),
        );
      });
      expect(host.querySelector('[data-testid="form-table-completion-group"]')).toBeNull();
      expect(host.querySelector('[data-question-type="multiple_choice"]')).not.toBeNull();
    });
  });
});
