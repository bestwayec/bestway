import { describe, expect, it } from "vitest";
import {
  remapGapNumbersInHtml,
  reorderGroupsInSection,
  reorderList,
  reorderQuestionsWithNumbers,
} from "./reorder";

describe("reorderList", () => {
  it("moves items immutably and ignores invalid or no-op indices", () => {
    const src = ["a", "b", "c", "d"];
    expect(reorderList(src, 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(reorderList(src, 3, 1)).toEqual(["a", "d", "b", "c"]);
    expect(src).toEqual(["a", "b", "c", "d"]);
    expect(reorderList(src, 1, 1)).toBe(src);
    expect(reorderList(src, -1, 2)).toBe(src);
    expect(reorderList(src, 0, 99)).toBe(src);
  });
});

describe("remapGapNumbersInHtml", () => {
  it("swaps overlapping gap numbers safely without colliding", () => {
    const html = '<p>First <span data-gap="1"></span> then <span data-gap="2"></span></p>';
    const map = new Map<number, number>([[1, 2], [2, 1]]);
    expect(remapGapNumbersInHtml(html, map)).toBe(
      '<p>First <span data-gap="2"></span> then <span data-gap="1"></span></p>',
    );
  });
});

describe("reorderQuestionsWithNumbers", () => {
  it("reorders questions within a group while preserving section-safe number slots and remapping gaps", () => {
    const qs = [
      { id: "a", number: 14, prompt: "Fourteenth" },
      { id: "b", number: 15, prompt: "Fifteenth" },
      { id: "c", number: 16, prompt: "Sixteenth" },
    ];
    const html = '<p><span data-gap="14"></span> <span data-gap="15"></span> <span data-gap="16"></span></p>';

    // Drag Q16 (index 2) to the top (index 0)
    const res = reorderQuestionsWithNumbers(qs, 2, 0, html);
    expect(res.changed).toBe(true);
    expect(res.questions.map((q) => ({ id: q.id, number: q.number }))).toEqual([
      { id: "c", number: 14 },
      { id: "a", number: 15 },
      { id: "b", number: 16 },
    ]);
    // Gap 16 became 14, 14 became 15, 15 became 16
    expect(res.contentHtml).toBe(
      '<p><span data-gap="15"></span> <span data-gap="16"></span> <span data-gap="14"></span></p>',
    );
  });

  it("cleanly resolves duplicate numbers during reorder", () => {
    const qs = [
      { id: "a", number: 5 },
      { id: "b", number: 5 },
      { id: "c", number: 9 },
    ];
    const res = reorderQuestionsWithNumbers(qs, 2, 0);
    expect(res.changed).toBe(true);
    expect(res.questions.map((q) => ({ id: q.id, number: q.number }))).toEqual([
      { id: "c", number: 5 },
      { id: "a", number: 6 },
      { id: "b", number: 7 },
    ]);
  });
});

describe("reorderGroupsInSection", () => {
  it("reorders groups, updates sortOrder + listening partNumber, and renumbers questions 1..N", () => {
    const groups = [
      {
        id: "p1",
        sortOrder: 0,
        partNumber: 1,
        contentHtml: '<p><span data-gap="1"></span> <span data-gap="2"></span></p>',
        questions: [
          { id: "q1", number: 1, sortOrder: 0 },
          { id: "q2", number: 2, sortOrder: 1 },
        ],
      },
      {
        id: "p2",
        sortOrder: 1,
        partNumber: 2,
        contentHtml: null,
        questions: [
          { id: "q3", number: 3, sortOrder: 0 },
          { id: "q4", number: 4, sortOrder: 1 },
          { id: "q5", number: 5, sortOrder: 2 },
        ],
      },
    ];

    const res = reorderGroupsInSection(groups, 1, 0, "listening");
    expect(res.changed).toBe(true);
    expect(res.groups.map((g) => ({ id: g.id, sortOrder: g.sortOrder, partNumber: g.partNumber }))).toEqual([
      { id: "p2", sortOrder: 0, partNumber: 1 },
      { id: "p1", sortOrder: 1, partNumber: 2 },
    ]);
    expect(res.groups[0].questions.map((q) => q.number)).toEqual([1, 2, 3]);
    expect(res.groups[1].questions.map((q) => q.number)).toEqual([4, 5]);
    expect(res.groups[1].contentHtml).toBe('<p><span data-gap="4"></span> <span data-gap="5"></span></p>');
    expect(res.renumberedGroupIds).toEqual(["p2", "p1"]);
  });

  it("returns unchanged for same-index drop", () => {
    const groups = [
      { id: "g1", sortOrder: 0, questions: [{ id: "q1", number: 1, sortOrder: 0 }] },
    ];
    const res = reorderGroupsInSection(groups, 0, 0, "rw_module_1");
    expect(res.changed).toBe(false);
    expect(res.renumberedGroupIds).toEqual([]);
  });
});
