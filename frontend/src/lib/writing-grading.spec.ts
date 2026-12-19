import { describe, expect, it } from "vitest";
import {
  ieltsOverallWritingBand,
  ieltsTaskBand,
  multilevelCefr,
  multilevelTaskScore,
  multilevelWritingOverall,
  roundHalf,
} from "./writing-grading";

describe("IELTS writing live calculation", () => {
  it("rounds the mean of four criteria to the nearest half band", () => {
    expect(roundHalf(6.25)).toBe(6.5);
    expect(ieltsTaskBand({ ta: 6.0, cc: 6.5, lr: 6.0, gra: 6.5 })).toBe(6.5);
    expect(ieltsTaskBand({ taskResponse: 7, coherenceCohesion: 6.5, lexicalResource: 7, grammaticalRange: 6.5 })).toBe(7.0);
    expect(ieltsTaskBand({ ta: 7 })).toBeNull();
  });

  it("weights Task 2 twice and rounds to nearest half band", () => {
    expect(ieltsOverallWritingBand(6.0, 7.0)).toBe(6.5);
    expect(ieltsOverallWritingBand(6.5, 7.5)).toBe(7.0);
  });

  it("uses the single task band when only one task exists", () => {
    expect(ieltsOverallWritingBand(6.5, null)).toBe(6.5);
    expect(ieltsOverallWritingBand(null, 7.0)).toBe(7.0);
    expect(ieltsOverallWritingBand(null, null)).toBeNull();
  });
});

describe("Multilevel writing live calculation", () => {
  it("averages the four Multilevel criteria on the task scale", () => {
    expect(multilevelTaskScore({ content: 4.0, organization: 3.5, vocabulary: 4.0, grammar: 3.5 }, 5)).toBe(4.0);
    expect(multilevelTaskScore({ content: 6, organization: 5, vocabulary: 5, grammar: 6 }, 6)).toBe(5.5);
    expect(multilevelTaskScore({ content: 4 }, 5)).toBeNull();
  });

  it("computes the /16 raw total, /75 standard score and CEFR level", () => {
    const overall = multilevelWritingOverall([
      { id: "informal_email", maxScore: 5, criteria: { content: 4.5, organization: 4.5, vocabulary: 4.5, grammar: 4.5 } },
      { id: "formal_email", maxScore: 5, criteria: { content: 4.5, organization: 4.5, vocabulary: 4.5, grammar: 4.5 } },
      { id: "publication", maxScore: 6, criteria: { content: 5.5, organization: 5.5, vocabulary: 5.5, grammar: 5.5 } },
    ]);
    expect(overall.rawTotal).toBe(14.5);
    expect(overall.rawMax).toBe(16);
    expect(overall.standardScore).toBe(67);
    expect(overall.cefrLevel).toBe("C1");
    expect(overall.parts.map((part) => part.taskScore)).toEqual([4.5, 4.5, 5.5]);
  });

  it("keeps partial practice as raw score and maps low bands to A2", () => {
    const partial = multilevelWritingOverall(
      [{ id: "informal_email", maxScore: 5, criteria: { content: 3, organization: 3, vocabulary: 3, grammar: 3 } }],
      { partial: true },
    );
    expect(partial.rawTotal).toBe(3);
    expect(partial.standardScore).toBeNull();
    expect(partial.cefrLevel).toBeNull();
    expect(multilevelCefr(20)).toBe("A2");
    expect(multilevelCefr(38)).toBe("B1");
    expect(multilevelCefr(51)).toBe("B2");
    expect(multilevelCefr(65)).toBe("C1");
  });
});
