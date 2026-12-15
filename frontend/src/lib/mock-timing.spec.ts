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

  it("deduplicates 4-part Listening with 9 groups sharing a 21:21 (1281s) audio to 26 min / 1521s (never 54 min)", () => {
    // 9 question groups across Parts 1-4, each carrying a distinct per-group audioUrl proxy
    // plus shared timestamp slices totaling 1281s (21:21).
    const groupsWithPerGroupUrls = [
      { partNumber: 1, audioUrl: "/v1/mock/groups/g1/audio", audioDurationSec: 320, audioStartSeconds: 0, audioEndSeconds: 320 },
      { partNumber: 1, audioUrl: "/v1/mock/groups/g2/audio", audioDurationSec: 320, audioStartSeconds: 0, audioEndSeconds: 320 },
      { partNumber: 2, audioUrl: "/v1/mock/groups/g3/audio", audioDurationSec: 320, audioStartSeconds: 320, audioEndSeconds: 640 },
      { partNumber: 2, audioUrl: "/v1/mock/groups/g4/audio", audioDurationSec: 320, audioStartSeconds: 320, audioEndSeconds: 640 },
      { partNumber: 3, audioUrl: "/v1/mock/groups/g5/audio", audioDurationSec: 320, audioStartSeconds: 640, audioEndSeconds: 960 },
      { partNumber: 3, audioUrl: "/v1/mock/groups/g6/audio", audioDurationSec: 320, audioStartSeconds: 640, audioEndSeconds: 960 },
      { partNumber: 3, audioUrl: "/v1/mock/groups/g7/audio", audioDurationSec: 320, audioStartSeconds: 640, audioEndSeconds: 960 },
      { partNumber: 4, audioUrl: "/v1/mock/groups/g8/audio", audioDurationSec: 321, audioStartSeconds: 960, audioEndSeconds: 1281 },
      { partNumber: 4, audioUrl: "/v1/mock/groups/g9/audio", audioDurationSec: 321, audioStartSeconds: 960, audioEndSeconds: 1281 },
    ];
    // 1281s audio + 4*30s preview (120s) + 120s review = 1521s -> ceil(1521/60) = 26 min
    expect(listeningRequiredSeconds(groupsWithPerGroupUrls, "ielts_academic")).toBe(1521);
    expect(
      validateListeningScheduleFit(
        { skill: "listening", durationMinutes: 30, groups: groupsWithPerGroupUrls },
        "ielts_academic",
      ),
    ).toBeNull();
    const tightErr = validateListeningScheduleFit(
      { skill: "listening", durationMinutes: 20, groups: groupsWithPerGroupUrls },
      "ielts_academic",
    );
    expect(tightErr).toContain("26 min");
    expect(tightErr).toContain("1521s");

    // Also handles shared single-audio payloads where every group carries the full 1281s container duration
    // and Part 4 omits audioEndSeconds (plays to end of file).
    const groupsWithFullContainerDur = [
      { partNumber: 1, audioUrl: "/media/full.mp3", audioDurationSec: 1281, audioStartSeconds: 0, audioEndSeconds: 320 },
      { partNumber: 1, audioUrl: "/media/full.mp3", audioDurationSec: 1281, audioStartSeconds: 0, audioEndSeconds: 320 },
      { partNumber: 2, audioUrl: "/media/full.mp3", audioDurationSec: 1281, audioStartSeconds: 320, audioEndSeconds: 640 },
      { partNumber: 2, audioUrl: "/media/full.mp3", audioDurationSec: 1281, audioStartSeconds: 320, audioEndSeconds: 640 },
      { partNumber: 3, audioUrl: "/media/full.mp3", audioDurationSec: 1281, audioStartSeconds: 640, audioEndSeconds: 960 },
      { partNumber: 3, audioUrl: "/media/full.mp3", audioDurationSec: 1281, audioStartSeconds: 640, audioEndSeconds: 960 },
      { partNumber: 4, audioUrl: "/media/full.mp3", audioDurationSec: 1281, audioStartSeconds: 960, audioEndSeconds: null },
      { partNumber: 4, audioUrl: "/media/full.mp3", audioDurationSec: 1281, audioStartSeconds: 960, audioEndSeconds: null },
    ];
    expect(listeningRequiredSeconds(groupsWithFullContainerDur, "ielts_academic")).toBe(1521);
    expect(
      sectionDisplayMinutes(
        { skill: "listening", durationMinutes: null, groups: groupsWithFullContainerDur },
        "ielts_academic",
      ),
    ).toBe(24); // ceil((1281 + 120) / 60) = 24 min audio-derived
  });
});
