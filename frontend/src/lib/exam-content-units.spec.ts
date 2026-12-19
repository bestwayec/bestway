import { describe, expect, it } from "vitest";
import { examContentUnits } from "./exam-content-units";

describe("canonical exam content units", () => {
  it("finds an explicit source after a continuation and keeps identical passages distinct", () => {
    const gaps = { id: "gaps", stimulusRef: "first" };
    const other = { id: "other", stimulusRef: "second", passageText: "Same text" };
    const source = { id: "source", stimulusRef: "first", passageText: "Same text" };
    const units = examContentUnits([gaps, other, source], "reading");
    expect(units.map((unit) => [unit.source.id, unit.groups.map((g) => g.id)]))
      .toEqual([["source", ["gaps", "source"]], ["other", ["other"]]]);
  });

  it("clusters only consecutive non-empty legacy text and leaves unresolved groups separate", () => {
    const groups = ["Source one", " Source  one ", "", "Source one"].map((passageText) => ({ passageText }));
    expect(examContentUnits(groups, "reading").map((unit) => unit.groups.length)).toEqual([2, 1, 1]);
  });

  it("keeps numbered legacy passages distinct even if their text is identical", () => {
    const groups = ["Passage 1", "Questions 5–8", "Passage 2", "Passage 3"]
      .map((title) => ({ title, passageText: "Same text" }));
    expect(examContentUnits(groups, "reading").map((unit) => unit.groups.length)).toEqual([2, 1, 1]);
  });

  it("keeps IELTS task order while selecting the audio owner and preserves legacy Multilevel groups", () => {
    const groups = [{ id: "second", partNumber: 2 }, { id: "task", partNumber: 1 },
      { id: "audio", partNumber: 1, hasAudio: true }];
    const units = examContentUnits(groups, "listening");
    expect(units.map((unit) => unit.source.id)).toEqual(["audio", "second"]);
    expect(units[0].groups.map((group) => group.id)).toEqual(["task", "audio"]);
    expect(examContentUnits(groups, "listening", false)).toHaveLength(3);
  });

  it("groups multi-group listening parts by partNumber into exactly four parts", () => {
    const ranges = [[1, 1, 4], [1, 5, 7], [1, 8, 10], [2, 11, 16], [2, 17, 20], [3, 21, 30], [4, 31, 40]];
    const groups = ranges.map(([partNumber, from, to], index) => ({
      id: `g${index}`,
      partNumber,
      hasAudio: index === 0 || from === 11 || from === 21 || from === 31,
      questions: Array.from({ length: to - from + 1 }, (_, i) => ({ id: `q${from + i}` })),
    }));
    const units = examContentUnits(groups as never, "listening");
    expect(units.map((unit) => unit.number)).toEqual([1, 2, 3, 4]);
    expect(units.map((unit) => unit.groups.length)).toEqual([3, 2, 1, 1]);
    expect(units.map((unit) => unit.groups.reduce((sum, group) => sum + ((group as { questions?: unknown[] }).questions?.length ?? 0), 0))).toEqual([10, 10, 10, 10]);
  });

  it("keeps legacy listening continuation groups without partNumber in their parent part", () => {
    const groups = [
      { id: "p1a", title: "Part 1", audioStartSeconds: 0, audioEndSeconds: 300 },
      { id: "p1b", title: "Questions 5-10", audioStartSeconds: 0, audioEndSeconds: 300 },
      { id: "p2", title: "Part 2", audioStartSeconds: 300, audioEndSeconds: 600 },
    ];
    const units = examContentUnits(groups as never, "listening");
    expect(units.map((unit) => unit.groups.map((group) => group.id))).toEqual([["p1a", "p1b"], ["p2"]]);
  });
});
