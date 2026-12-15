import { describe, expect, it } from "vitest";
import type { MockExamDetail, MockGroup, MockQuestion, MockSection } from "@/lib/types";
import { buildAutoFixPlan, defaultDurationForSection, syncGroupContentGaps } from "./auto-fix";
import { examClientChecks } from "./checks";

function makeQuestion(id: string, number: number, over: Partial<MockQuestion> = {}): MockQuestion {
  return {
    id,
    number,
    sortOrder: 0,
    type: "multiple_choice",
    prompt: `Question ${number}`,
    options: ["Alpha", "Beta"],
    correctAnswers: ["Alpha"],
    acceptedVariants: [],
    points: 1,
    wordLimit: null,
    ...over,
  };
}

function makeGroup(id: string, questions: MockQuestion[], over: Partial<MockGroup> = {}): MockGroup {
  return {
    id,
    sortOrder: 0,
    title: id,
    instructions: "Choose the correct answer.",
    passageText: "Passage text.",
    contentHtml: null,
    contentLayout: null,
    optionsReusable: null,
    partNumber: null,
    audioDurationSec: null,
    audioUrl: null,
    hasAudio: true,
    audioPlayLimit: 1,
    imageUrl: null,
    questions,
    ...over,
  };
}

function makeSection(id: string, skill: MockSection["skill"], groups: MockGroup[], durationMinutes: number | null = 60): MockSection {
  return {
    id,
    skill,
    title: skill,
    sortOrder: 0,
    durationMinutes,
    instructions: null,
    groups,
  };
}

describe("buildAutoFixPlan deterministic repairs", () => {
  it("renumbers duplicate and gapped questions 1..N across groups and remaps contentHtml gaps", () => {
    const g1 = makeGroup("g1", [
      makeQuestion("q1", 2, { sortOrder: 0, type: "note_completion", options: [], correctAnswers: ["bus"] }),
      makeQuestion("q2", 2, { sortOrder: 1, type: "note_completion", options: [], correctAnswers: ["train"] }),
    ], {
      sortOrder: 0,
      contentHtml: '<p>Take the <span data-gap="2"></span> or <span data-gap="5"></span>.</p>',
    });
    const g2 = makeGroup("g2", [
      makeQuestion("q3", 7, { sortOrder: 0 }),
    ], { sortOrder: 1 });

    const detail: Pick<MockExamDetail, "type" | "sections"> = {
      type: "ielts_academic",
      sections: [makeSection("sec-r", "reading", [g1, g2], 60)],
    };

    const plan = buildAutoFixPlan(detail);
    expect(plan.hasChanges).toBe(true);
    // Input [2, 2, 7] -> [1, 2, 3]: Q1 (2->1) and Q3 (7->3) changed, Q2 stayed 2.
    expect(plan.counts.renumber).toBe(2);

    const fixedGroups = plan.patchedSections[0].groups;
    expect(fixedGroups[0].questions.map((q) => q.number)).toEqual([1, 2]);
    expect(fixedGroups[1].questions.map((q) => q.number)).toEqual([3]);
    // Also synced g1's gaps cleanly to match Q1 and Q2
    expect(fixedGroups[0].contentHtml).toContain('<span data-gap="1"></span>');
    expect(fixedGroups[0].contentHtml).toContain('<span data-gap="2"></span>');
    expect(fixedGroups[0].contentHtml).not.toContain('data-gap="5"');

    // Original input stays untouched (immutability)
    expect(detail.sections[0].groups[0].questions.map((q) => q.number)).toEqual([2, 2]);
  });

  it("syncs duplicate, orphan, and missing contentHtml gap placeholders deterministically", () => {
    const questions = [
      makeQuestion("q1", 1, { type: "sentence_completion", options: [], correctAnswers: ["red"] }),
      makeQuestion("q2", 2, { type: "sentence_completion", options: [], correctAnswers: ["blue"] }),
      makeQuestion("q3", 3, { type: "sentence_completion", options: [], correctAnswers: ["green"] }),
    ];
    // Gap 1 duplicated, gap 99 orphan, gap 2 and 3 missing
    const html = '<p>A <span data-gap="1"></span> B <span data-gap="1"></span> C <span data-gap="99"></span></p>';
    const synced = syncGroupContentGaps(html, questions);
    expect(synced.changed).toBe(true);
    expect(synced.contentHtml).toBe('<p>A <span data-gap="1"></span> B <span data-gap="2"></span> C <span data-gap="3"></span></p>');

    // Excess orphan gap when no unplaced questions remain is stripped cleanly
    const excessHtml = '<p>Only <span data-gap="1"></span> extra <span data-gap="42"></span></p>';
    const stripped = syncGroupContentGaps(excessHtml, [questions[0]]);
    expect(stripped.changed).toBe(true);
    expect(stripped.contentHtml).toContain('<span data-gap="1"></span>');
    expect(stripped.contentHtml).not.toContain('data-gap="42"');

    // Missing placeholder for unplaced gapped question is appended cleanly
    const shortHtml = '<p>First <span data-gap="1"></span></p>';
    const appended = syncGroupContentGaps(shortHtml, [questions[0], questions[1]]);
    expect(appended.changed).toBe(true);
    expect(appended.contentHtml).toContain('<span data-gap="2"></span>');
  });

  it("removes empty/whitespace-only option labels and trims padded values", () => {
    const g1 = makeGroup("g1", [
      makeQuestion("q1", 1, {
        type: "multiple_choice",
        options: ["  Paris  ", "", "   ", "London"],
        correctAnswers: ["  Paris ", "   "],
        acceptedVariants: ["", "  paris  "],
      }),
    ]);
    const detail: Pick<MockExamDetail, "type" | "sections"> = {
      type: "ielts_academic",
      sections: [makeSection("sec-r", "reading", [g1], 60)],
    };

    // Before Auto-Fix, checks.ts warns about empty option label
    expect(examClientChecks(detail.sections, "practice", detail.type).some((c) => c.label.includes("empty option label"))).toBe(true);

    const plan = buildAutoFixPlan(detail, new Set(["clean_options"]));
    expect(plan.hasChanges).toBe(true);
    expect(plan.counts.clean_options).toBeGreaterThan(0);

    const fixedQ = plan.patchedSections[0].groups[0].questions[0];
    expect(fixedQ.options).toEqual(["Paris", "London"]);
    expect(fixedQ.correctAnswers).toEqual(["Paris"]);
    expect(fixedQ.acceptedVariants).toEqual(["paris"]);
    expect(examClientChecks(plan.patchedSections, "practice", detail.type).some((c) => c.label.includes("empty option label"))).toBe(false);
  });

  it("fills missing default timing values for IELTS, Multilevel, and Digital SAT", () => {
    expect(defaultDurationForSection("ielts_academic", "reading")).toBe(60);
    expect(defaultDurationForSection("ielts_academic", "writing")).toBe(60);
    expect(defaultDurationForSection("ielts_academic", "speaking")).toBeNull();
    expect(defaultDurationForSection("multilevel", "listening")).toBe(45);
    expect(defaultDurationForSection("multilevel", "speaking")).toBe(30);
    expect(defaultDurationForSection("sat", "rw_module_1")).toBe(32);
    expect(defaultDurationForSection("sat", "math_module_2")).toBe(35);

    const satDetail: Pick<MockExamDetail, "type" | "sections"> = {
      type: "sat",
      sections: [
        makeSection("rw1", "rw_module_1", [makeGroup("g1", [makeQuestion("q1", 1)])], null),
        makeSection("m1", "math_module_1", [makeGroup("g2", [makeQuestion("q2", 1)])], null),
      ],
    };
    const plan = buildAutoFixPlan(satDetail, new Set(["default_timing"]));
    expect(plan.counts.default_timing).toBe(2);
    expect(plan.updatedSectionIds).toEqual(["rw1", "m1"]);
    expect(plan.patchedSections[0].durationMinutes).toBe(32);
    expect(plan.patchedSections[1].durationMinutes).toBe(35);
  });

  it("reports no changes on a clean exam", () => {
    const clean: Pick<MockExamDetail, "type" | "sections"> = {
      type: "ielts_academic",
      sections: [
        makeSection("sec-r", "reading", [
          makeGroup("g1", [makeQuestion("q1", 1, { sortOrder: 0 }), makeQuestion("q2", 2, { sortOrder: 1 })]),
        ], 60),
      ],
    };
    const plan = buildAutoFixPlan(clean);
    expect(plan.hasChanges).toBe(false);
    expect(plan.actions).toEqual([]);
  });

  it("auto-fixes under-configured Listening duration to the required minimum and points check Fix target to duration field", () => {
    const listeningSection = makeSection(
      "sec-l",
      "listening",
      [
        makeGroup("g1", [makeQuestion("q1", 1)], { partNumber: 1, audioUrl: "/v1/mock/groups/g1/audio", audioDurationSec: 320, audioStartSeconds: 0, audioEndSeconds: 320 }),
        makeGroup("g2", [makeQuestion("q2", 2)], { partNumber: 1, audioUrl: "/v1/mock/groups/g2/audio", audioDurationSec: 320, audioStartSeconds: 0, audioEndSeconds: 320 }),
        makeGroup("g3", [makeQuestion("q3", 3)], { partNumber: 2, audioUrl: "/v1/mock/groups/g3/audio", audioDurationSec: 320, audioStartSeconds: 320, audioEndSeconds: 640 }),
        makeGroup("g4", [makeQuestion("q4", 4)], { partNumber: 3, audioUrl: "/v1/mock/groups/g4/audio", audioDurationSec: 320, audioStartSeconds: 640, audioEndSeconds: 960 }),
        makeGroup("g5", [makeQuestion("q5", 5)], { partNumber: 4, audioUrl: "/v1/mock/groups/g5/audio", audioDurationSec: 321, audioStartSeconds: 960, audioEndSeconds: 1281 }),
      ],
      20,
    );
    const checks = examClientChecks([listeningSection], "practice", "ielts_academic");
    const fitCheck = checks.find((c) => c.label === "Listening audio exceeds configured duration");
    expect(fitCheck).toBeDefined();
    expect(fitCheck?.detail).toContain("26 min");
    expect(fitCheck?.target).toEqual({ kind: "section", sectionId: "sec-l", focusField: "duration" });

    const plan = buildAutoFixPlan({ type: "ielts_academic", sections: [listeningSection] }, new Set(["default_timing"]));
    expect(plan.hasChanges).toBe(true);
    expect(plan.counts.default_timing).toBe(1);
    expect(plan.patchedSections[0].durationMinutes).toBe(26);
    expect(
      examClientChecks(plan.patchedSections, "practice", "ielts_academic").some(
        (c) => c.label === "Listening audio exceeds configured duration",
      ),
    ).toBe(false);
  });
});
