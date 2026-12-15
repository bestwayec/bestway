import { describe, expect, it } from "vitest";
import type { MockGroup } from "@/lib/types";
import {
  deriveListeningPartMeta,
  parseMmSsStrict,
  validateTimestampDrafts,
  type TimestampRowDraft,
} from "./SmartBulkImportModal";

function makeGroup(id: string, partNumber: number, sortOrder: number, title: string, qNumbers: number[]): MockGroup {
  return {
    id,
    sortOrder,
    title,
    instructions: null,
    passageText: null,
    contentHtml: null,
    contentLayout: null,
    hasAudio: false,
    audioUrl: null,
    imageUrl: null,
    partNumber,
    audioDurationSec: null,
    audioPlayLimit: 1,
    questions: qNumbers.map((n, idx) => ({
      id: `${id}-q${n}`,
      number: n,
      sortOrder: idx,
      type: "short_answer",
      prompt: `Question ${n}`,
      options: null,
      points: 1,
      wordLimit: 2,
    })),
  };
}

describe("SmartBulkImportModal Single Audio & Timestamps helpers", () => {
  it("groups multi-group IELTS Listening parts by partNumber rather than flat question groups", () => {
    const groups: MockGroup[] = [
      makeGroup("g1a", 1, 0, "Questions 1-4", [1, 2, 3, 4]),
      makeGroup("g1b", 1, 1, "Questions 5-7", [5, 6, 7]),
      makeGroup("g1c", 1, 2, "Questions 8-10", [8, 9, 10]),
      makeGroup("g2", 2, 3, "Part 2: Museum Tour", [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]),
      makeGroup("g3", 3, 4, "Part 3: Research Seminar", [21, 22, 23, 24, 25, 26, 27, 28, 29, 30]),
      makeGroup("g4", 4, 5, "Part 4: Lecture", [31, 32, 33, 34, 35, 36, 37, 38, 39, 40]),
    ];

    const parts = deriveListeningPartMeta(groups, "ielts_academic");
    expect(parts).toHaveLength(4);
    expect(parts[0]).toMatchObject({
      partNumber: 1,
      groupId: "g1a",
      defaultLabel: "Part 1",
      questionRange: "Q1–10",
      questionCount: 10,
    });
    expect(parts[1]).toMatchObject({
      partNumber: 2,
      groupId: "g2",
      defaultLabel: "Part 2: Museum Tour",
      questionRange: "Q11–20",
      questionCount: 10,
    });
    expect(parts[2].questionRange).toBe("Q21–30");
    expect(parts[3].questionRange).toBe("Q31–40");
  });

  it("derives 6 Listening parts for Multilevel exams", () => {
    const groups: MockGroup[] = [1, 2, 3, 4, 5, 6].map((p, idx) =>
      makeGroup(`ml-${p}`, p, idx, `Part ${p}`, [idx * 5 + 1, idx * 5 + 2]),
    );
    const parts = deriveListeningPartMeta(groups, "multilevel");
    expect(parts).toHaveLength(6);
    expect(parts.map((p) => p.partNumber)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(parts[5].groupId).toBe("ml-6");
  });

  it("validates MM:SS format, bounds, duration, and overlaps across parts", () => {
    expect(parseMmSsStrict("07:30")).toBe(450);
    expect(parseMmSsStrict("01:02:03")).toBe(3723);
    expect(parseMmSsStrict("05:99")).toBeNull();
    expect(parseMmSsStrict("bad")).toBeNull();

    const valid: TimestampRowDraft[] = [
      { partNumber: 1, label: "Part 1", questionRange: "Q1–10", questionCount: 10, startMmSs: "00:00", endMmSs: "06:00" },
      { partNumber: 2, label: "Part 2", questionRange: "Q11–20", questionCount: 10, startMmSs: "06:00", endMmSs: "12:00" },
      { partNumber: 3, label: "Part 3", questionRange: "Q21–30", questionCount: 10, startMmSs: "12:00", endMmSs: "18:00" },
      { partNumber: 4, label: "Part 4", questionRange: "Q31–40", questionCount: 10, startMmSs: "18:00", endMmSs: "24:00" },
    ];
    expect(validateTimestampDrafts(valid, 1500)).toEqual([]);

    const overlapping: TimestampRowDraft[] = [
      { ...valid[0], endMmSs: "07:00" },
      { ...valid[1], startMmSs: "06:30", endMmSs: "12:00" },
    ];
    expect(validateTimestampDrafts(overlapping, 1500)).toEqual([
      { partNumber: 2, code: "overlap", prevPart: 1 },
    ]);

    const reversed: TimestampRowDraft[] = [
      { ...valid[0], startMmSs: "08:00", endMmSs: "07:00" },
    ];
    expect(validateTimestampDrafts(reversed, 1500)).toEqual([
      { partNumber: 1, code: "start_after_end" },
    ]);

    const exceedsDuration: TimestampRowDraft[] = [
      { ...valid[0], startMmSs: "00:00", endMmSs: "30:00" },
    ];
    expect(validateTimestampDrafts(exceedsDuration, 1200)).toEqual([
      { partNumber: 1, code: "exceeds_duration" },
    ]);
  });
});
