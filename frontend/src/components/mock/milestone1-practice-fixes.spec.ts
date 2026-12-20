// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import type { MockGroup } from "@/lib/types";
import { normalizeIeltsGroup, type NormalizedIeltsGroup } from "./groups/group-adapter";

vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => Object.assign((key: string, values?: Record<string, unknown>) => {
    const messages = en as unknown as Record<string, any>;
    const template: string = namespace.split(".").reduce((node, part) => node?.[part], messages)?.[key] ?? key;
    return template.replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? ""));
  }, { has: () => false }),
}));
vi.mock("@/lib/api-client", () => ({
  api: { get: vi.fn(async () => ({})), post: vi.fn(async () => ({})), put: vi.fn(async () => ({})), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("@/hooks/use-mock", () => ({
  useUploadMockWritingOcr: () => ({ mutateAsync: vi.fn() }),
}));

import { ExamGroupBlock } from "./exam-group-block";
import { NoteSummaryCompletionGroup } from "./groups/NoteSummaryCompletionGroup";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  sessionStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("Writing Task 2 prompt deduplication", () => {
  it("renders the essay question and instructions once in the left task pane", async () => {
    const question = "Some people believe governments should fund public transit. Discuss both views and give your own opinion.";
    const instructions = `You should spend about 40 minutes on this task.\n\nWrite about the following topic:\n\n${question}\n\nGive reasons for your answer and include any relevant examples.\nWrite at least 250 words.`;
    const group: MockGroup = {
      id: "writing-task-2",
      sortOrder: 1,
      title: "Writing Task 2",
      instructions,
      passageText: null,
      contentHtml: null,
      contentLayout: null,
      hasAudio: false,
      audioUrl: null,
      imageUrl: null,
      partNumber: 2,
      audioDurationSec: null,
      audioPlayLimit: 0,
      questions: [{
        id: "q-task-2",
        number: 2,
        type: "essay_task2",
        prompt: question,
        options: [],
        points: 9,
        wordLimit: 250,
        guidance: { wordMin: 250 },
      }],
    } as unknown as MockGroup;
    await act(async () => root.render(React.createElement(ExamGroupBlock, {
      group,
      skill: "writing",
      strict: false,
      timed: false,
      attemptId: "att-writing",
      answers: {},
      audioSet: new Set<string>(),
      onAnswer: vi.fn(),
    })));
    const taskPanel = host.querySelector('[data-testid="writing-task-panel"]')!;
    expect(taskPanel).not.toBeNull();
    const promptOccurrences = taskPanel.textContent!.split(question).length - 1;
    expect(promptOccurrences).toBe(1);
    expect(taskPanel.textContent).toContain("You should spend about 40 minutes on this task.");
    const answerPanel = host.querySelector('[data-testid="writing-answer-panel"]');
    expect(answerPanel?.textContent ?? "").not.toContain(question);
  });

  it("collapses the same prompt repeated back-to-back inside the question", async () => {
    const question = "Some people think online learning is better. Discuss both views and give your opinion.";
    const group: MockGroup = {
      id: "writing-task-2-dup",
      sortOrder: 1,
      title: "Writing Task 2",
      instructions: "You should spend about 40 minutes on this task.\nWrite at least 250 words.",
      passageText: null,
      contentHtml: null,
      contentLayout: null,
      hasAudio: false,
      audioUrl: null,
      imageUrl: null,
      partNumber: 2,
      audioDurationSec: null,
      audioPlayLimit: 0,
      questions: [{
        id: "q-task-2-dup",
        number: 2,
        type: "essay_task2",
        prompt: `${question}\n\n${question}`,
        options: [],
        points: 9,
        wordLimit: 250,
      }],
    } as unknown as MockGroup;
    await act(async () => root.render(React.createElement(ExamGroupBlock, {
      group,
      skill: "writing",
      strict: false,
      timed: false,
      attemptId: "att-writing-dup",
      answers: {},
      audioSet: new Set<string>(),
      onAnswer: vi.fn(),
    })));
    const taskPanel = host.querySelector('[data-testid="writing-task-panel"]')!;
    expect(taskPanel.textContent!.split(question).length - 1).toBe(1);
  });
});

describe("Practice answer reveal controls", () => {
  it("renders one per-question Show answer toggle and no duplicate group-level toggle", async () => {
    const rawGroup: MockGroup = {
      id: "notes-1",
      sortOrder: 0,
      title: "Questions 1-2",
      instructions: "Complete the notes.",
      passageText: null,
      contentHtml: null,
      contentLayout: "notes",
      hasAudio: false,
      audioUrl: null,
      imageUrl: null,
      partNumber: 1,
      audioDurationSec: null,
      audioPlayLimit: 0,
      questions: [
        { id: "q1", number: 1, type: "note_completion", prompt: "First ____", options: [], points: 1, wordLimit: 1 },
        { id: "q2", number: 2, type: "note_completion", prompt: "Second ____", options: [], points: 1, wordLimit: 1 },
      ],
    } as unknown as MockGroup;
    const group: NormalizedIeltsGroup = normalizeIeltsGroup(rawGroup, "listening");
    await act(async () => root.render(React.createElement(NoteSummaryCompletionGroup, {
      group,
      skill: "listening",
      attemptId: "att-practice",
      answers: {},
      onAnswer: vi.fn(),
      audioSet: new Set<string>(),
      timed: false,
      practice: { revealed: new Set<string>() },
    })));
    expect(host.textContent).not.toContain("Show answers (practice)");
    expect(host.querySelectorAll("details")).toHaveLength(0);
    const showButtons = [...host.querySelectorAll("button")].filter((button) => /Show answer/.test(button.textContent ?? ""));
    expect(showButtons).toHaveLength(2);
  });
});
