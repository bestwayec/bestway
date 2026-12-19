// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import type { MockExamDetail } from "@/lib/types";

const hooks = vi.hoisted(() => ({ exam: undefined as MockExamDetail | undefined }));
vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) => {
    const messages = en as unknown as Record<string, any>;
    const template: string = namespace.split(".").reduce((node, part) => node?.[part], messages)?.[key] ?? key;
    return template
      .replace(/\{count, plural, one \{# ([^}]+)\} other \{# ([^}]+)\}\}/g, (_, one: string, other: string) => {
        const count = Number(values?.count ?? 0);
        return `${count} ${count === 1 ? one : other}`;
      })
      .replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? ""));
  },
}));
vi.mock("@/hooks/use-mock", () => ({
  useMockExam: () => ({ data: hooks.exam, isPending: false }),
}));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? React.createElement("div", { "data-dialog": "true" }, children) : null),
  DialogContent: ({ className, children }: { className?: string; children: React.ReactNode }) => React.createElement("div", { "data-dialog-content": "true", className }, children),
  DialogHeader: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
  DialogTitle: ({ children }: { children: React.ReactNode }) => React.createElement("h2", null, children),
  DialogDescription: ({ children }: { children: React.ReactNode }) => React.createElement("p", null, children),
  DialogBody: ({ className, children }: { className?: string; children: React.ReactNode }) => React.createElement("div", { className }, children),
  DialogFooter: ({ className, children }: { className?: string; children: React.ReactNode }) => React.createElement("div", { "data-dialog-footer": "true", className }, children),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => React.createElement("button", props, children),
}));
import { SectionStartDialog } from "./section-start-dialog";
import { MatchingSharedOptionsGroup } from "./groups/MatchingSharedOptionsGroup";
import { normalizeIeltsGroup } from "./groups/group-adapter";

let host: HTMLDivElement;
let root: Root;

const readingGroups = [
  { id: "p1a", title: "Questions 1-5", stimulusRef: "p1", contentLayout: "paragraphs", questions: Array.from({ length: 5 }, (_, i) => ({ id: `q${i + 1}`, number: i + 1, type: "matching", prompt: `Q${i + 1}` })) },
  { id: "p1b", title: "Questions 6-13", stimulusRef: "p1", contentLayout: "paragraphs", questions: Array.from({ length: 8 }, (_, i) => ({ id: `q${i + 6}`, number: i + 6, type: "short_answer", prompt: `Q${i + 6}` })) },
  { id: "p2", title: "Passage 2", stimulusRef: "p2", contentLayout: "document", questions: Array.from({ length: 13 }, (_, i) => ({ id: `q${i + 14}`, number: i + 14, type: "short_answer", prompt: `Q${i + 14}` })) },
  { id: "p3", title: "Passage 3", stimulusRef: "p3", contentLayout: "document", questions: Array.from({ length: 14 }, (_, i) => ({ id: `q${i + 27}`, number: i + 27, type: "short_answer", prompt: `Q${i + 27}` })) },
];

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  hooks.exam = {
    id: "exam",
    title: "Reading mock",
    type: "ielts_academic",
    questionCount: 40,
    sections: [{ id: "reading", skill: "reading", title: "Reading", durationMinutes: 60, groups: readingGroups }],
  } as unknown as MockExamDetail;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("SectionStartDialog", () => {
  it("groups Reading by passage, counts all 40 questions and hides listening-only help", async () => {
    const onStart = vi.fn();
    await act(async () => root.render(React.createElement(SectionStartDialog, {
      open: true, onOpenChange: vi.fn(), examId: "exam", skill: "reading", onStart,
    })));
    const text = host.textContent ?? "";
    expect(text).toContain("All parts");
    expect(text).toContain("40 questions");
    expect(text).toContain("Passage 1");
    expect(text).toContain("Passage 2");
    expect(text).toContain("Passage 3");
    expect(text).toContain("13 questions");
    expect(text).not.toContain("Questions 1-5");
    expect(text).not.toContain("audioscript");
    expect(text).not.toContain("audio speed");
    expect(text).not.toContain("recording");
    expect(host.querySelector("[data-dialog-content]")!.className).toContain("max-h-[90vh]");
    expect(host.querySelector("[data-dialog-content]")!.className).toContain("overflow-hidden");
    expect(host.querySelector("[data-dialog-footer]")!.className).toContain("sticky");

    const passage1 = [...host.querySelectorAll("label")].find((label) => label.textContent?.includes("Passage 1"))!;
    const input = passage1.querySelector<HTMLInputElement>("input")!;
    await act(async () => input.click());
    const startButton = [...host.querySelectorAll("button")].find((button) => button.textContent === "Start practice")!;
    await act(async () => startButton.click());
    expect(onStart).toHaveBeenCalledWith("practice", ["reading"], { groupIds: ["p1a", "p1b"], timer: "none" });
  });

  it("groups multi-group Listening by Part 1 to Part 4 and sends every group of the chosen part", async () => {
    const listening = [
      { id: "l1a", partNumber: 1, title: "Questions 1-4", questions: [1, 2, 3, 4].map((n) => ({ id: `q${n}`, number: n })) },
      { id: "l1b", partNumber: 1, title: "Questions 5-10", questions: [5, 6, 7, 8, 9, 10].map((n) => ({ id: `q${n}`, number: n })) },
      { id: "l2", partNumber: 2, title: "Part 2", questions: Array.from({ length: 10 }, (_, i) => ({ id: `q${i + 11}`, number: i + 11 })) },
      { id: "l3", partNumber: 3, title: "Part 3", questions: Array.from({ length: 10 }, (_, i) => ({ id: `q${i + 21}`, number: i + 21 })) },
      { id: "l4", partNumber: 4, title: "Part 4", questions: Array.from({ length: 10 }, (_, i) => ({ id: `q${i + 31}`, number: i + 31 })) },
    ];
    hooks.exam = {
      id: "exam-l", title: "Listening mock", type: "ielts_academic", questionCount: 40,
      sections: [{ id: "listening", skill: "listening", title: "Listening", durationMinutes: 30, groups: listening }],
    } as unknown as MockExamDetail;
    const onStart = vi.fn();
    await act(async () => root.render(React.createElement(SectionStartDialog, {
      open: true, onOpenChange: vi.fn(), examId: "exam-l", skill: "listening", onStart,
    })));
    const text = host.textContent ?? "";
    expect(text).toContain("Part 1");
    expect(text).toContain("Part 2");
    expect(text).toContain("Part 3");
    expect(text).toContain("Part 4");
    expect(text).toContain("audioscript");
    for (const id of ["l1a", "l1b", "l2", "l3", "l4"]) {
      expect(host.querySelector(`input[type="radio"][value="${id}"]`)).toBeNull();
    }
    const part1 = [...host.querySelectorAll("label")].find((label) => label.textContent?.includes("Part 1"))!;
    await act(async () => part1.querySelector<HTMLInputElement>("input")!.click());
    const startButton = [...host.querySelectorAll("button")].find((button) => button.textContent === "Start practice")!;
    await act(async () => startButton.click());
    expect(onStart).toHaveBeenCalledWith("practice", ["listening"], { groupIds: ["l1a", "l1b"], timer: "none" });
  });
});

describe("Reading matching layout", () => {
  it("keeps the prompt full-width on top and wraps ten option pills below it", async () => {
    const bank = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"].map((code) => `${code}  Option ${code}`);
    const group = normalizeIeltsGroup({
      id: "matching",
      title: "Questions 1-5",
      contentLayout: "paragraphs",
      optionsReusable: true,
      questions: [{ id: "m1", number: 1, type: "matching", prompt: "Which paragraph mentions urban transport?", options: bank }],
    } as never, "reading");
    const onAnswer = vi.fn();
    await act(async () => root.render(React.createElement(MatchingSharedOptionsGroup, {
      group,
      skill: "reading",
      attemptId: "att",
      answers: {},
      onAnswer,
      audioSet: new Set<string>(),
      timed: true,
    })));
    const row = host.querySelector("[data-matching-row]")!;
    expect(row.innerHTML).toContain("w-full min-w-0 flex-1 break-words");
    expect(row.innerHTML).toContain("mt-3 flex w-full min-w-0 flex-wrap items-center gap-2");
    const prompt = [...row.querySelectorAll("span, div")].find((node) => node.textContent?.includes("Which paragraph mentions urban transport?"));
    expect(prompt?.className).toContain("min-w-0");
    const optionButtons = [...row.querySelectorAll('button[type="button"]')].filter((button) => /^[A-J]$/.test(button.textContent?.trim() ?? ""));
    expect(optionButtons).toHaveLength(10);
    await act(async () => (optionButtons[9] as HTMLButtonElement).click());
    expect(onAnswer).toHaveBeenCalledWith("m1", "J  Option J");
  });
});
