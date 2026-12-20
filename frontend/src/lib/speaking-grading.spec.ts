import { describe, expect, it } from "vitest";
import {
  convertMultilevelSpeaking,
  ieltsSpeakingBand,
  liveSpeakingSummary,
  multilevelSpeakingPartScore,
  multilevelSpeakingOverall,
} from "./speaking-grading";

describe("IELTS Speaking rubric", () => {
  it("averages the four criteria and rounds to the nearest 0.5 band", () => {
    expect(ieltsSpeakingBand({ fluencyCoherence: 6.5, lexicalResource: 6.0, grammaticalRange: 6.5, pronunciation: 6.0 })).toBe(6.5);
    expect(ieltsSpeakingBand({ fluency: 7, lexical: 7, grammar: 7, pronunciation: 7 })).toBe(7.0);
    expect(ieltsSpeakingBand({ fluency: 7, lexical: 7, grammar: 7 })).toBeNull();
  });

  it("recalculates the live IELTS speaking summary from edited criteria", () => {
    const before = liveSpeakingSummary("IELTS", [
      { id: "speaking", max: 9, criteria: { fluency: "6", lexical: "6", grammar: "6", pronunciation: "6" } },
    ]);
    const after = liveSpeakingSummary("IELTS", [
      { id: "speaking", max: 9, criteria: { fluency: "7.5", lexical: "7", grammar: "7", pronunciation: "7.5" } },
    ]);
    expect(before.overallBand).toBe(6);
    expect(after.overallBand).toBe(7.5);
  });
});

describe("Multilevel Speaking rubric", () => {
  it("scores 5 criteria on the native part scale and caps Part 3 top /6 without both sides", () => {
    const criteria = { taskCoverage: 4, grammar: 4, vocabulary: 4, cohesion: 4, ideaDevelopment: 4 };
    expect(multilevelSpeakingPartScore(criteria, 5, { partId: "1.1" })).toBe(4);
    const top = { taskCoverage: 6, grammar: 6, vocabulary: 6, cohesion: 6, ideaDevelopment: 6 };
    expect(multilevelSpeakingPartScore(top, 6, { partId: "3", forCovered: true, againstCovered: false })).toBe(5.5);
    expect(multilevelSpeakingPartScore(top, 6, { partId: "3", forCovered: true, againstCovered: true })).toBe(6);
  });

  it("converts the /21 raw total to the /75 score and CEFR level", () => {
    expect(convertMultilevelSpeaking(17)).toBe(61);
    const overall = multilevelSpeakingOverall([
      { id: "1.1", maxScore: 5, criteria: { taskCoverage: 4, grammar: 4, vocabulary: 4, cohesion: 4, ideaDevelopment: 4 } },
      { id: "1.2", maxScore: 5, criteria: { taskCoverage: 4, grammar: 4, vocabulary: 4, cohesion: 4, ideaDevelopment: 4 } },
      { id: "2", maxScore: 5, criteria: { taskCoverage: 4, grammar: 4, vocabulary: 4, cohesion: 4, ideaDevelopment: 4 } },
      { id: "3", maxScore: 6, criteria: { taskCoverage: 5, grammar: 5, vocabulary: 5, cohesion: 5, ideaDevelopment: 5 }, forCovered: true, againstCovered: true },
    ]);
    expect(overall.rawTotal).toBe(17);
    expect(overall.rawMax).toBe(21);
    expect(overall.standardScore).toBe(61);
    expect(overall.cefrLevel).toBe("B2");
  });

  it("recalculates Multilevel part and overall scores live as criteria change", () => {
    const summary = liveSpeakingSummary(
      "MULTILEVEL",
      [
        { id: "1.1", max: 5, criteria: { taskCoverage: "4", grammar: "4", vocabulary: "4", cohesion: "4", ideaDevelopment: "4" } },
        { id: "1.2", max: 5, criteria: { taskCoverage: "4", grammar: "4", vocabulary: "4", cohesion: "4", ideaDevelopment: "4" } },
        { id: "2", max: 5, criteria: { taskCoverage: "4", grammar: "4", vocabulary: "4", cohesion: "4", ideaDevelopment: "4" } },
        { id: "3", max: 6, criteria: { taskCoverage: "5", grammar: "5", vocabulary: "5", cohesion: "5", ideaDevelopment: "5" }, forCovered: true, againstCovered: true },
      ],
    );
    expect(summary.parts.map((part) => part.taskScore)).toEqual([4, 4, 4, 5]);
    expect(summary.overallScore).toBe(61);
    expect(summary.cefrLevel).toBe("B2");
  });
});
