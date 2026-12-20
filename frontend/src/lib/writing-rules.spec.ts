// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { clipboardDecision, countParagraphs, countWords, distinctWritingTaskContent, resetInternalClipboard, suggestedWritingMinutes, WRITING_AREA_ATTRIBUTE } from "./writing-rules";

describe("countWords", () => {
  it.each([
    ["", 0],
    ["   ", 0],
    ["The chart shows two trends.", 5],
    ["A well-known, long-term plan.", 4],
    ["They don't agree; it's clear.", 5],
    ["In 2019 there were 3,500 visitors", 6],
    ["First - second ... third", 3],
    ["Line one\nline two\ttab", 5],
    ["Ўзбек тилида ҳам ишлайди", 4],
  ])("%j -> %i", (text, words) => {
    expect(countWords(text)).toBe(words);
  });
});

describe("countParagraphs", () => {
  it.each([
    ["", 0],
    ["\n\n", 0],
    ["One paragraph only.", 1],
    ["Intro.\nBody one.\nBody two.\nConclusion.", 4],
    ["Intro.\n\n\nBody.\r\n\r\nEnd.", 3],
    ["Text.\n - \n...\nMore text.", 2],
  ])("%j -> %i", (text, paragraphs) => {
    expect(countParagraphs(text)).toBe(paragraphs);
  });
});

describe("suggestedWritingMinutes", () => {
  it("IELTS Task 1 and Task 2 only; no invented advice for other tasks", () => {
    expect(suggestedWritingMinutes("essay_task1")).toBe(20);
    expect(suggestedWritingMinutes("essay_task2")).toBe(40);
    expect(suggestedWritingMinutes("essay")).toBeNull();
    expect(suggestedWritingMinutes(undefined)).toBeNull();
  });
});

describe("clipboard in the timed exam", () => {
  let answer: HTMLTextAreaElement;
  let passage: HTMLParagraphElement;
  const data = (text: string) => ({ getData: () => text }) as unknown as DataTransfer;
  beforeEach(() => {
    resetInternalClipboard();
    document.body.innerHTML = `<div ${WRITING_AREA_ATTRIBUTE}><textarea>My own essay text here.</textarea></div><p>Reading passage</p>`;
    answer = document.querySelector("textarea")!;
    passage = document.querySelector("p")!;
  });

  it("text pasted from outside the exam is blocked", () => {
    expect(clipboardDecision("paste", { target: answer, clipboardData: data("a model essay from the internet") })).toBe("block");
  });

  it("copying exam content (outside the answer) is blocked", () => {
    expect(clipboardDecision("copy", { target: passage })).toBe("block");
    expect(clipboardDecision("paste", { target: passage, clipboardData: data("x") })).toBe("block");
  });

  it("the student may move their own text inside the answer", () => {
    answer.setSelectionRange(3, 12);   // "own essay"
    expect(clipboardDecision("cut", { target: answer })).toBe("allow");
    expect(clipboardDecision("paste", { target: answer, clipboardData: data("own essay") })).toBe("allow");
    expect(clipboardDecision("paste", { target: answer, clipboardData: data("something else") })).toBe("block");
  });
});

describe("distinctWritingTaskContent", () => {
  it("drops verbatim duplicate prompt when instructions already contain it", () => {
    const instr = "You should spend about 20 minutes on this task.\n\nThe chart shows energy use. Summarise the information and make comparisons.\nWrite at least 150 words.";
    const prompt = "The chart shows energy use. Summarise the information and make comparisons.";
    expect(distinctWritingTaskContent(instr, prompt)).toEqual({ instructions: instr, prompt: null });
  });

  it("keeps both instructions and prompt when they carry distinct information", () => {
    const instr = "You should spend about 20 minutes on this task.";
    const prompt = "The bar chart below shows renewable energy generation across five countries.";
    expect(distinctWritingTaskContent(instr, prompt)).toEqual({ instructions: instr, prompt });
  });

  it("drops a prompt repeated inside instructions even with numbering, curly quotes or different paragraph spacing", () => {
    const question = "Some people believe governments should fund public transit. Discuss both views and give the government's own opinion.";
    const instr = `You should spend about 40 minutes on this task.\n\nTask 2\n\nWrite about the following topic:\n\n${question.replace("government's", "government’s")}\n\nWrite at least 250 words.`;
    const prompt = `2. ${question}`;
    expect(distinctWritingTaskContent(instr, prompt).prompt).toBeNull();
  });

  it("collapses a prompt that repeats the same essay question twice back-to-back", () => {
    const question = "Some people think online learning is better. Discuss both views and give your opinion.";
    const prompt = `${question}\n\n${question}`;
    expect(distinctWritingTaskContent(null, prompt)).toEqual({ instructions: null, prompt: question });
  });
});
