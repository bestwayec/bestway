import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import type { MockAttemptDetail } from "@/lib/types";

vi.mock("next-intl", () => ({ useTranslations: (namespace: string) => (key: string, values?: Record<string, string | number>) => {
  const source = namespace === "mock" ? en.mock : en.common;
  const found = key.split(".").reduce<unknown>((value, field) => value && typeof value === "object" ? (value as Record<string, unknown>)[field] : undefined, source) ?? key;
  return typeof found === "string" && values ? found.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? `{${name}}`)) : found;
} }));
vi.mock("@/i18n/navigation", () => ({ Link: ({ children, ...props }: React.ComponentProps<"a">) => React.createElement("a", props, children) }));
const viewer = vi.hoisted(() => ({ role: "teacher" }));
vi.mock("@/hooks/use-me", () => ({ useMe: () => ({ data: { user: { role: viewer.role } } }) }));
vi.mock("@/hooks/use-mock", () => {
  const useMutation = () => ({ isPending: false, mutate: vi.fn() });
  return Object.fromEntries(["useGradeMock", "useDeleteMockAttempt", "useExtendMockDeadline", "useForceSubmitMock", "useReopenMock"].map((name) => [name, useMutation]));
});
vi.mock("./assessment-panel", () => ({
  AssessmentPanel: () =>
    React.createElement("section", { "data-testid": "assessment-panel-stub" }, "Writing & Speaking feedback"),
}));
vi.mock("./type-accuracy-card", () => ({ TypeAccuracyCard: () => null, familyRows: () => [] }));
vi.mock("./result-overview", async (importOriginal) => ({ ...(await importOriginal<typeof import("./result-overview")>()), NextSteps: () => null, BandTrend: () => null }));
import { MockResultView, MultilevelResultBreakdown } from "./mock-result-view";

const attempt = (partial = true) => ({
  id: "attempt-1", examTitle: "Selected work", examType: "multilevel", status: "completed",
  flowMode: partial ? "partial_practice" : "full_test", specificationVersion: "UZBMB_MULTILEVEL_EN_2026_V2",
  overallScore: partial ? null : 50, cefrLevel: partial ? null : "B2", scoreMethod: partial ? "PRACTICE_PARTIAL" : "ESTIMATED",
  sections: [{ id: "speaking", skill: "speaking", score: 4, max: 5, standardScore: null, band: null, groups: [{ id: "part-1", title: "Personal questions", questions: [3, 4, 5].map((score, index) => ({
    id: `q-${index}`, number: index + 1, type: "speaking_task", prompt: "Describe your day", points: 9,
    guidance: { taskKey: "1.1", displayLabel: "Part 1.1", rawMax: 5 }, isGraded: true, score,
    response: "Sample answer", feedback: null, rubricScores: null, audioUrl: null, hasAudio: false,
  })) }] }],
} as MockAttemptDetail);

describe("partial teacher result presentation", () => {
  beforeEach(() => { viewer.role = "teacher"; });
  it("shows learner response marks as pending with their true rubric maximum until graded", () => {
    viewer.role = "student";
    const value = attempt(); value.status = "grading"; value.sections[0].score = 0;
    value.sections[0].groups[0].questions.forEach((question) => { question.isGraded = false; question.score = 0; });
    const pending = renderToStaticMarkup(React.createElement(MockResultView, { attempt: value }));
    expect(pending).toMatch(/Score: <span[^>]*>—<\/span> \/ 5/);
    expect(pending).not.toMatch(/Score: <span[^>]*>0<\/span>/);
    value.sections[0].groups[0].questions.forEach((question) => { question.isGraded = true; });
    const graded = renderToStaticMarkup(React.createElement(MockResultView, { attempt: value }));
    expect(graded).toMatch(/Score: <span[^>]*>0<\/span> \/ 5/);
  });
  it.each(["writing", "speaking"] as const)("shows pending %s as awaiting/blank rather than the aggregate zero", (skill) => {
    const value = attempt();
    value.status = "grading";
    const section = value.sections[0]; section.skill = skill; section.score = 0; section.standardScore = 0;
    section.groups[0].questions.forEach((question) => {
      question.type = skill === "writing" ? "essay_task1" : "speaking_task";
      question.isGraded = false; question.score = 0;
    });
    const html = renderToStaticMarkup(React.createElement(MockResultView, { attempt: value }));
    const breakdown = renderToStaticMarkup(React.createElement(MultilevelResultBreakdown, { attempt: value }));
    expect(html).toContain(en.mock.awaitingGrade);
    expect(html).not.toContain(">0/5<");
    expect(html).not.toContain("Standardized 0");
    expect(breakdown).toContain("— / 5");
    expect(breakdown).not.toContain("0 / 5");
  });

  it("preserves a genuine zero after the selected responses have been graded", () => {
    const value = attempt(); value.sections[0].score = 0;
    value.sections[0].groups[0].questions.forEach((question) => { question.isGraded = true; question.score = 0; });
    const html = renderToStaticMarkup(React.createElement(MockResultView, { attempt: value }));
    expect(html).toContain(">0/5<");
    expect(html).toContain("0 / 5");
    expect(html).not.toContain(en.mock.awaitingGrade);
  });

  it("keeps graded skill and task scores visible while another response awaits review", () => {
    const value = attempt(); value.status = "grading";
    const writing = structuredClone(value.sections[0]); writing.id = "writing"; writing.skill = "writing";
    writing.score = 3; writing.max = 10;
    writing.groups = writing.groups.slice(0, 1);
    writing.groups[0].questions = writing.groups[0].questions.slice(0, 2);
    writing.groups[0].questions.forEach((question, index) => { question.type = "essay_task1"; question.isGraded = index === 0; question.score = index === 0 ? 3 : 0; });
    writing.groups = writing.groups[0].questions.map((question, index) => ({ ...writing.groups[0], id: `writing-task-${index}`, questions: [{ ...question, id: `writing-q-${index}` }] }));
    value.sections.push(writing);
    const html = renderToStaticMarkup(React.createElement(MockResultView, { attempt: value }));
    const breakdown = renderToStaticMarkup(React.createElement(MultilevelResultBreakdown, { attempt: value }));
    expect(html).toContain(">4/5<");
    expect(html).toContain(en.mock.awaitingGrade);
    expect(html).not.toContain(">3/10<");
    expect(breakdown).toContain("3 / 5");
    expect(breakdown).toContain("— / 5");
    expect(breakdown).toContain("— / 10");
    expect(breakdown).not.toContain("3 / 10");
  });
  it("shows observed raw results with skill practice report certificate link", () => {
    const html = renderToStaticMarkup(React.createElement(MockResultView, { attempt: attempt() }));
    expect(html).toContain("Selected task practice result");
    expect(html).not.toContain("no overall Multilevel score");
    expect(html).toContain("4/5");
    expect(html).not.toContain(" /75");
    expect(html).toContain("/certificate");
    expect(html).toContain('max="5"');
    expect(html).not.toContain('max="9"');
  });
  it("shows one mean Speaking part score rather than the first response or summed responses", () => {
    const html = renderToStaticMarkup(React.createElement(MultilevelResultBreakdown, { attempt: attempt() }));
    expect(html).toContain("4 / 5");
    expect(html).not.toContain("3 / 5");
    expect(html).not.toContain("12 / 5");
    expect(html).not.toContain("Standardized");
  });
  it("presents a single-section objective practice as a section result, not a level", () => {
    const value = attempt(false);
    value.flowMode = "single_skill";
    value.scoreMethod = "PRACTICE_PARTIAL";
    value.overallScore = null;
    value.cefrLevel = null;
    value.sections = [{ ...value.sections[0], id: "listening", skill: "listening", score: 0, max: 27, groups: [] }];
    const html = renderToStaticMarkup(React.createElement(MockResultView, { attempt: value }));
    expect(html).not.toContain("Below B1");
    expect(html).not.toContain("Estimated Multilevel Result");
    expect(html).not.toContain("AI estimate");
    expect(html).not.toContain("Sertifikatni");
    expect(html).toContain("Practice report (PDF)");
  });
  it("preserves the full-result certificate flow", () => {
    const html = renderToStaticMarkup(React.createElement(MockResultView, { attempt: attempt(false) }));
    expect(html).toContain("/mock/attempts/attempt-1/certificate");
    expect(html).toContain("Estimated Multilevel Result");
  });
  it("shows a partial teacher result as the raw marks, never an internal grade", () => {
    const value = attempt();
    value.rawScores = { speaking: { score: 4, max: 5 } };
    const html = renderToStaticMarkup(React.createElement(MockResultView, { attempt: value }));
    expect(html).toContain("4/5");
    expect(html).not.toContain("47 /75");
    expect(html).not.toContain("35–50");
    expect(html).toContain(en.mock.resultView.practiceReport);   // a section practice gets a practice report, not a certificate
  });
  it("shows a full Multilevel attempt with Writing/Speaking its real overall, level and the internal certificate", () => {
    const value = attempt(false);
    value.flowMode = "full_test";
    value.overallScore = 66;
    value.cefrLevel = "C1";
    const html = renderToStaticMarkup(React.createElement(MockResultView, { attempt: value }));
    expect(html).toContain("Estimated Multilevel Result");
    expect(html).toContain("66");
    expect(html).toContain("C1");
    expect(html).toContain(en.mock.resultView.internalCertificate);
    expect(html).toContain("/certificate");
    expect(html).not.toContain("internal practice");
  });
});

describe("attempt with no answers", () => {
  const emptied = (status: MockAttemptDetail["status"] = "completed") => {
    const value = attempt(false);
    value.status = status;
    value.sections[0].groups[0].questions.forEach((question) => { question.response = ""; question.hasAudio = false; question.isGraded = true; question.score = 0; });
    return value;
  };
  const html = (value: MockAttemptDetail) => renderToStaticMarkup(React.createElement(MockResultView, { attempt: value }));

  it("says nothing was submitted and shows no score, level, AI badge or certificate", () => {
    viewer.role = "student";
    const out = html(emptied());
    expect(out).toContain('data-testid="empty-attempt"');
    expect(out).toContain(en.mock.emptyAttempt.title);
    for (const banned of ["AI estimate", "Checking results", "/certificate", "Estimated Multilevel Result", ">B2<", "/75", "raw", en.mock.awaitingGrade]) {
      expect(out).not.toContain(banned);
    }
  });

  it("never hangs on a checking state, even if the stored status still says grading", () => {
    viewer.role = "student";
    const out = html(emptied("grading"));
    expect(out).toContain(en.mock.emptyAttempt.title);
    expect(out).not.toContain("Checking results");
  });

  it("any recording or answer makes it a normal result again", () => {
    viewer.role = "student";
    const value = emptied();
    value.sections[0].groups[0].questions[1].hasAudio = true;
    expect(html(value)).not.toContain('data-testid="empty-attempt"');
  });

  it("does not claim emptiness for a running attempt", () => {
    expect(html(emptied("in_progress"))).not.toContain('data-testid="empty-attempt"');
  });

  it("a real grading attempt shows one honest notice, not scripted steps", () => {
    viewer.role = "student";
    const value = attempt(false);
    value.status = "grading";
    const out = html(value);
    expect(out).toContain("Checking results");
    expect(out).not.toContain("Deepgram");
    expect(out).not.toContain("Ultra-tezkor");
  });
  it("shows a short objective practice as raw correct and percent, never a band (owner decision)", () => {
    const value = attempt(false);
    value.examType = "ielts_academic";
    value.flowMode = "single_skill";
    value.scoreMethod = "PRACTICE_PARTIAL";
    value.overallScore = null;
    value.cefrLevel = null;
    value.overallBand = null;
    value.sections = [{ ...value.sections[0], id: "reading", skill: "reading", score: 5, max: 6, standardScore: null, band: null, groups: [] }];
    const html = renderToStaticMarkup(React.createElement(MockResultView, { attempt: value }));
    expect(html).toContain("5/6 correct · 83%");
    expect(html).not.toMatch(/Band \d/);
  });

  it("a full-length practice section is raw too: practice never shows a band (S4)", () => {
    const value = attempt(false);
    value.examType = "ielts_academic";
    value.flowMode = "single_skill";
    value.mode = "practice";
    value.overallBand = null;
    const questions = Array.from({ length: 40 }, (_, i) => ({ id: `q${i}`, number: i + 1, type: "short_answer", prompt: "p", options: null, points: 1, wordLimit: null,
      response: "x", hasAudio: false, audioUrl: null, score: 1, isCorrect: true, isGraded: true, feedback: null }));
    value.sections = [{ ...value.sections[0], id: "reading", skill: "reading", score: 32, max: 40, standardScore: null, band: 7, groups: [{ id: "g", title: null, instructions: null, passageText: null, hasAudio: false, questions }] }] as typeof value.sections;
    const html = renderToStaticMarkup(React.createElement(MockResultView, { attempt: value }));
    expect(html).toContain("32/40 correct · 80%");
    expect(html).not.toMatch(/Band \d/);
  });

  it("shows zero correct answers for an attempted short objective section", () => {
    const value = attempt(false);
    value.examType = "ielts_academic";
    value.flowMode = "single_skill";
    value.overallBand = null;
    value.sections = [{ ...value.sections[0], id: "reading", skill: "reading", score: 0, max: 5, band: null, standardScore: null,
      groups: [{ id: "g", title: null, instructions: null, passageText: null, hasAudio: false, questions: [
        { id: "q", number: 1, type: "short_answer", prompt: "Question", options: null, points: 1, wordLimit: null,
          response: "incorrect", hasAudio: false, audioUrl: null, score: 0, isCorrect: false, isGraded: true, feedback: null },
      ] }],
    }];
    const html = renderToStaticMarkup(React.createElement(MockResultView, { attempt: value }));
    expect(html).toContain("0/5 correct · 0%");
    expect(html).not.toContain(">Skipped<");
  });

  it("marks an AI-scored Writing/Speaking section as provisional until a teacher confirms it", () => {
    viewer.role = "student";
    const value = attempt(false);
    value.provisionalSkills = ["speaking"];
    const html = renderToStaticMarkup(React.createElement(MockResultView, { attempt: value }));
    expect(html).toContain(">Provisional<");
    expect(html).toContain(en.mock.resultView.aiPending);
    value.provisionalSkills = [];
    const confirmed = renderToStaticMarkup(React.createElement(MockResultView, { attempt: value }));
    expect(confirmed).not.toContain(">Provisional<");
    expect(confirmed).toContain(en.mock.resultView.teacherReviewed);
  });

  describe("IELTS band below the published range and CEFR text", () => {
    const ielts = (band: number | null, below: boolean, cefr: string, overall: number) => {
      const value = attempt(false);
      value.examType = "ielts_academic";
      value.specificationVersion = undefined as unknown as string;
      value.scoreMethod = "ESTIMATED";
      value.overallScore = null;
      value.overallBand = overall;
      value.cefrLevel = cefr;
      const questions = Array.from({ length: 40 }, (_, i) => ({ id: `q${i}`, number: i + 1, type: "short_answer", prompt: "p", options: null, points: 1, wordLimit: null,
        response: "x", hasAudio: false, audioUrl: null, score: 0, isCorrect: false, isGraded: true, feedback: null }));
      value.sections = [{ ...value.sections[0], id: "listening", skill: "listening", score: 5, max: 40, standardScore: null, band, bandBelowRange: below,
        groups: [{ id: "g", title: null, instructions: null, passageText: null, hasAudio: false, questions }] }] as typeof value.sections;
      return renderToStaticMarkup(React.createElement(MockResultView, { attempt: value }));
    };

    it("shows 'below 4.0' for the 3.5 placeholder, never the 3.5 itself", () => {
      const html = ielts(3.5, true, "BELOW_B1", 3.5);
      expect(html).toContain("Band below 4.0");
      expect(html).not.toContain("Band 3.5");
    });

    it("still shows a real band, and a genuine 3.5 above the floor is not relabelled", () => {
      expect(ielts(4, false, "B1", 4)).toContain("Band 4.0");
      expect(ielts(3.5, false, "BELOW_B1", 3.5)).toContain("Band 3.5");
    });

    it("writes BELOW_B1 out through the translation and knows C2 on Multilevel while keeping IELTS CEFR-free", () => {
      const multilevelResult = (cefr: string, overallScore: number) => {
        const value = attempt(false);
        value.examType = "multilevel";
        value.overallScore = overallScore;
        value.cefrLevel = cefr;
        value.sections = [{ ...value.sections[0], id: "listening", skill: "listening", score: 5, max: 35, standardScore: overallScore, band: null, groups: [] }] as typeof value.sections;
        return renderToStaticMarkup(React.createElement(MockResultView, { attempt: value }));
      };
      const below = multilevelResult("BELOW_B1", 30);
      expect(below).toContain(en.mock.levelBelowB1);
      expect(below).not.toContain("BELOW_B1");
      const top = multilevelResult("C2", 74);
      expect(top).toContain("C2");
      expect(top).toContain("Mastery");
      const ieltsOut = ielts(8.5, false, "C2", 8.5);
      expect(ieltsOut).toContain("8.5");
      expect(ieltsOut).not.toContain("CEFR");
    });
  });

  describe("SAT results cleanup & Attempt #2+ Fixed badge", () => {
    it("hides Writing & Speaking feedback on Digital SAT and objective-only attempts, while keeping it for Writing/Speaking", () => {
      const satAttempt = attempt(false);
      satAttempt.examType = "sat";
      satAttempt.gradingSystem = "sat";
      satAttempt.sections = [
        {
          id: "rw1",
          skill: "rw_module_1",
          title: "Reading & Writing — Module 1",
          durationMinutes: 32,
          instructions: null,
          score: 24,
          max: 27,
          band: null,
          standardScore: null,
          groups: [
            {
              id: "g-sat",
              title: null,
              instructions: null,
              passageText: "Passage",
              hasAudio: false,
              questions: [
                {
                  id: "q-sat-1",
                  number: 1,
                  type: "multiple_choice",
                  prompt: "Prompt",
                  options: ["A", "B"],
                  points: 1,
                  wordLimit: null,
                  response: "A",
                  hasAudio: false,
                  audioUrl: null,
                  score: 1,
                  isCorrect: true,
                  isGraded: true,
                  feedback: null,
                },
              ],
            },
          ],
        },
      ];
      const satHtml = renderToStaticMarkup(React.createElement(MockResultView, { attempt: satAttempt }));
      expect(satHtml).not.toContain("assessment-panel-stub");
      expect(satHtml).not.toContain("Writing &amp; Speaking feedback");

      // Objective-only IELTS Reading attempt also hides Writing & Speaking feedback
      const readingOnly = attempt(false);
      readingOnly.examType = "ielts_academic";
      readingOnly.sections = [
        {
          ...satAttempt.sections[0],
          id: "rd1",
          skill: "reading",
        },
      ];
      const readingHtml = renderToStaticMarkup(React.createElement(MockResultView, { attempt: readingOnly }));
      expect(readingHtml).not.toContain("assessment-panel-stub");

      // Speaking attempt keeps Writing & Speaking feedback visible
      const speakingHtml = renderToStaticMarkup(React.createElement(MockResultView, { attempt: attempt(false) }));
      expect(speakingHtml).toContain("assessment-panel-stub");
    });

    it("renders Fixed: +X badge on Attempt #2+ results when fixedCount > 0", () => {
      const retake = attempt(false);
      retake.examType = "ielts_academic";
      retake.improvementSummary = {
        firstAttemptId: "att-0",
        firstAttemptScore: 2,
        currentScore: 5,
        delta: 3,
        fixedQuestionIds: ["q-0", "q-1", "q-2"],
        fixedCount: 3,
        stillWrongCount: 0,
      };
      const html = renderToStaticMarkup(React.createElement(MockResultView, { attempt: retake }));
      expect(html).toContain('data-testid="fixed-answers-badge"');
      expect(html).toContain("Fixed: +3");
    });
  });
});
