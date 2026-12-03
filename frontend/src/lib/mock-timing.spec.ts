import { describe, expect, it } from "vitest";
import {
  displayTotalMinutes,
  isStandardIeltsTiming,
  listeningRequiredSeconds,
  sectionDisplayMinutes,
  validateListeningScheduleFit,
} from "./mock-timing";

describe("BESTWAY CBT 3.2 mock-timing", () => {
  it("computes 150-minute standard IELTS subtotal (30 + 60 + 60) without unspecified Speaking", () => {
    const sections = [
      { skill: "listening" as const, durationMinutes: 30, groups: [{ partNumber: 1, audioDurationSec: 360 }] },
      { skill: "reading" as const, durationMinutes: 60 },
      { skill: "writing" as const, durationMinutes: 60 },
      { skill: "speaking" as const, durationMinutes: null },
    ];
    expect(isStandardIeltsTiming(sections, "ielts_academic")).toBe(true);
    expect(sectionDisplayMinutes(sections[0], "ielts_academic")).toBe(30);
    expect(sectionDisplayMinutes(sections[3], "ielts_academic")).toBeNull();
    expect(displayTotalMinutes(sections, "ielts_academic")).toBe(150);
  });

  it("supports audio-derived Listening when durationMinutes is null", () => {
    const sec = {
      skill: "listening" as const,
      durationMinutes: null,
      groups: [
        { partNumber: 1, audioUrl: "/a1", audioDurationSec: 400 },
        { partNumber: 1, audioUrl: "/a1", audioDurationSec: 400 }, // continuation group
        { partNumber: 2, audioUrl: "/a2", audioDurationSec: 400 },
      ],
    };
    // 800s audio + 120s review = 920s -> ceil(920/60) = 16 min
    expect(sectionDisplayMinutes(sec, "ielts_academic")).toBe(16);
    expect(validateListeningScheduleFit(sec, "ielts_academic")).toBeNull();
  });

  it("flags IELTS Listening audio schedules that exceed configured durationMinutes", () => {
    const sec = {
      skill: "listening" as const,
      durationMinutes: 30,
      groups: [
        { partNumber: 1, audioUrl: "/p1", audioDurationSec: 450 },
        { partNumber: 2, audioUrl: "/p2", audioDurationSec: 450 },
        { partNumber: 3, audioUrl: "/p3", audioDurationSec: 450 },
        { partNumber: 4, audioUrl: "/p4", audioDurationSec: 450 },
      ],
    };
    // 1800s audio + 120s preview + 120s review = 2040s (34 min) > 30 min
    expect(listeningRequiredSeconds(sec.groups, "ielts_academic")).toBe(2040);
    const err = validateListeningScheduleFit(sec, "ielts_academic");
    expect(err).not.toBeNull();
    expect(err).toContain("34 min");
    expect(err).toContain("30 min");
  });

  it("preserves Multilevel 45/60/60/30 = 195-minute timing", () => {
    const sections = [
      { skill: "listening" as const, durationMinutes: 30 },
      { skill: "reading" as const, durationMinutes: 60 },
      { skill: "writing" as const, durationMinutes: 60 },
      { skill: "speaking" as const, durationMinutes: null },
    ];
    expect(displayTotalMinutes(sections, "multilevel")).toBe(195);
    expect(isStandardIeltsTiming(sections, "multilevel")).toBe(false);
  });
});
