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
  instructionsIncludeWordLimit,
  normalizeIeltsGroup,
  partitionMixedGroup,
} from "./group-adapter";
import { GroupWordLimitBanner } from "./CompletionShared";
import { QuestionGroupDispatcher } from "./QuestionGroupDispatcher";
import { resolveListeningPartMedia } from "../listening-engine";

function makeQuestion(overrides: Partial<MockQuestion> = {}): MockQuestion {
  return {
    id: "q-1",
    number: 1,
    sortOrder: 0,
    type: "note_completion",
    prompt: "Item: ____",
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
    title: "Part 3",
    instructions: "",
    passageText: null,
    contentHtml: null,
    contentLayout: null,
    hasAudio: false,
    audioUrl: null,
    imageUrl: null,
    partNumber: 3,
    audioDurationSec: null,
    audioPlayLimit: 1,
    questions: [],
    ...overrides,
  };
}

describe("Milestone 1: Mixed-group partitioning, word-limit dedupe & canonical listening media", () => {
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

  describe("Mixed-group CD-IELTS partitioning", () => {
    it("partitions Listening Part 3 (Q21-25 matching + Q26-30 multiple_choice) into MatchingSharedOptionsGroup + McqGroup", async () => {
      const bank = ["A  Dr Green", "B  Prof Lee", "C  Dr Patel"];
      const mixedPart3 = makeGroup({
        id: "part-3-mixed",
        title: "Part 3 — Research Project",
        partNumber: 3,
        contentLayout: "speakers",
        questions: [
          makeQuestion({ id: "q21", number: 21, type: "matching", prompt: "Urban wind tunnel", options: bank, wordLimit: null }),
          makeQuestion({ id: "q22", number: 22, type: "matching", prompt: "Coastal tide study", options: bank, wordLimit: null }),
          makeQuestion({ id: "q23", number: 23, type: "matching", prompt: "Solar roof coating", options: bank, wordLimit: null }),
          makeQuestion({ id: "q24", number: 24, type: "matching", prompt: "Vertical gardens", options: bank, wordLimit: null }),
          makeQuestion({ id: "q25", number: 25, type: "matching", prompt: "Micro-hydro grid", options: bank, wordLimit: null }),
          makeQuestion({ id: "q26", number: 26, type: "multiple_choice", prompt: "What surprised both students?", options: ["The sample size", "The funding source", "The timeline"], wordLimit: null }),
          makeQuestion({ id: "q27", number: 27, type: "multiple_choice", prompt: "Which methodology do they choose?", options: ["Interviews", "Surveys", "Field logs"], wordLimit: null }),
        ],
      });

      const subGroups = partitionMixedGroup(mixedPart3, "listening");
      expect(subGroups).toHaveLength(2);
      expect(subGroups[0].rendererType).toBe("matching_shared_options");
      expect(subGroups[0].questions.map((q) => q.number)).toEqual([21, 22, 23, 24, 25]);
      expect(subGroups[1].rendererType).toBe("mcq_group");
      expect(subGroups[1].questions.map((q) => q.number)).toEqual([26, 27]);

      const onAnswer = vi.fn();
      await act(async () => {
        root.render(
          React.createElement(QuestionGroupDispatcher, {
            group: mixedPart3,
            skill: "listening",
            attemptId: "att-m1",
            answers: {},
            onAnswer,
            audioSet: new Set<string>(),
            timed: true,
          }),
        );
      });

      expect(host.querySelector('[data-testid="mixed-group-partition"]')).not.toBeNull();
      expect(host.querySelectorAll('[data-testid="matching-shared-options-group"]')).toHaveLength(1);
      expect(host.querySelectorAll('[data-testid="mcq-group"]')).toHaveLength(1);
    });

    it("partitions Listening Part 2 (map_labelling + multiple_choice + short_answer) and keeps map image only on map sub-group", () => {
      const mixedPart2 = makeGroup({
        id: "part-2-mixed",
        partNumber: 2,
        imageUrl: "/v1/mock/groups/part-2-mixed/image",
        contentLayout: "map",
        questions: [
          makeQuestion({ id: "q11", number: 11, type: "map_labelling", prompt: "Main Entrance", options: ["A", "B", "C", "D"], wordLimit: null }),
          makeQuestion({ id: "q12", number: 12, type: "map_labelling", prompt: "Ticket Office", options: ["A", "B", "C", "D"], wordLimit: null }),
          makeQuestion({ id: "q13", number: 13, type: "multiple_choice", prompt: "Bus leaves every:", options: ["10 mins", "20 mins", "30 mins"], wordLimit: null }),
          makeQuestion({ id: "q14", number: 14, type: "short_answer", prompt: "What should visitors bring?", options: [], wordLimit: 2 }),
        ],
      });

      const subGroups = partitionMixedGroup(mixedPart2, "listening");
      expect(subGroups).toHaveLength(3);
      expect(subGroups[0].rendererType).toBe("map_diagram_label");
      expect(subGroups[0].imageUrl).toBe("/v1/mock/groups/part-2-mixed/image");
      expect(subGroups[0].sourceGroupId).toBe("part-2-mixed");
      expect(subGroups[1].rendererType).toBe("mcq_group");
      expect(subGroups[1].imageUrl).toBeNull();
      expect(subGroups[2].rendererType).toBe("default");
      expect(subGroups[2].imageUrl).toBeNull();
    });
  });

  describe("Contradictory Word-Limit Banner deduplication", () => {
    it("suppresses NO MORE THAN 2 WORDS banner when group.instructions already states ONE WORD AND/OR A NUMBER", async () => {
      expect(
        instructionsIncludeWordLimit("Write ONE WORD AND/OR A NUMBER for each answer.", "NO MORE THAN 2 WORDS"),
      ).toBe(true);
      expect(
        instructionsIncludeWordLimit("Write NO MORE THAN TWO WORDS for each answer.", "NO MORE THAN 2 WORDS"),
      ).toBe(true);
      expect(
        instructionsIncludeWordLimit("Write THREE WORDS ONLY.", "NO MORE THAN 2 WORDS"),
      ).toBe(true);
      expect(
        instructionsIncludeWordLimit("Complete the notes below.", "NO MORE THAN 2 WORDS"),
      ).toBe(false);

      const groupWithExplicitLimit = normalizeIeltsGroup(
        makeGroup({
          contentLayout: "notes",
          instructions: "Write ONE WORD AND/OR A NUMBER for each answer.",
          questions: [makeQuestion({ id: "q1", number: 1, type: "note_completion", wordLimit: 2 })],
        }),
        "listening",
      );

      await act(async () => {
        root.render(
          React.createElement(GroupWordLimitBanner, {
            group: groupWithExplicitLimit,
            testId: "word-limit-banner",
          }),
        );
      });
      expect(host.querySelector('[data-testid="word-limit-banner"]')).toBeNull();

      const groupWithoutLimit = normalizeIeltsGroup(
        makeGroup({
          contentLayout: "notes",
          instructions: "Complete the notes below.",
          questions: [makeQuestion({ id: "q2", number: 2, type: "note_completion", wordLimit: 2 })],
        }),
        "listening",
      );

      await act(async () => {
        root.render(
          React.createElement(GroupWordLimitBanner, {
            group: groupWithoutLimit,
            testId: "word-limit-banner",
          }),
        );
      });
      expect(host.querySelector('[data-testid="word-limit-banner"]')?.textContent).toContain("NO MORE THAN 2 WORDS");
    });
  });

  describe("Canonical Exam vs Practice Listening media resolution", () => {
    it("resolves identical canonical audio owner, timestamps, and script across Exam and Practice modes", () => {
      const unitGroups = [
        { id: "g-a", hasAudio: true, partNumber: 1, audioScript: "Part 1 transcript text." },
        { id: "g-b", hasAudio: false, partNumber: 1, audioScript: null },
      ];
      const practiceScripts = new Map<string, string | undefined>([
        ["g-a", "Part 1 transcript text."],
        ["g-b", undefined],
      ]);
      const timestamps = [{ partNumber: 1, groupId: "g-a", startSec: 15, endSec: 210 }];

      const examResolved = resolveListeningPartMedia({
        unitGroups,
        fallbackGroup: unitGroups[1],
        partNumber: 1,
        attemptId: "att-1",
        strict: true,
        audioTimestamps: timestamps,
        practiceScripts,
      });
      const practiceResolved = resolveListeningPartMedia({
        unitGroups,
        fallbackGroup: unitGroups[1],
        partNumber: 1,
        attemptId: "att-1",
        strict: false,
        audioTimestamps: timestamps,
        practiceScripts,
      });

      expect(examResolved.audioGroup.id).toBe("g-a");
      expect(practiceResolved.audioGroup.id).toBe("g-a");
      expect(examResolved.src).toBe("/api/backend/mock/groups/g-a/audio?attemptId=att-1");
      expect(practiceResolved.src).toBe("/api/backend/mock/groups/g-a/audio");
      expect(examResolved.startSec).toBe(15);
      expect(practiceResolved.startSec).toBe(15);
      expect(examResolved.endSec).toBe(210);
      expect(practiceResolved.endSec).toBe(210);
      expect(practiceResolved.script).toBe("Part 1 transcript text.");
    });
  });
});
