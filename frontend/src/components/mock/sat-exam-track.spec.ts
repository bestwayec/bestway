// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: Record<string, unknown>) => {
    const node = ns.split(".").reduce<any>((tree, part) => tree?.[part], en);
    const resolved = key.split(".").reduce<any>((tree, part) => tree?.[part], node);
    const template = typeof resolved === "string" ? resolved : key;
    return template.replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? ""));
  },
}));

import { extractSatScores, formatMathText, parseSatSprPreview, satScorePercent } from "@/lib/sat";
import { ObjectiveQuestionInput } from "./objective-question-input";
import { SatResultBreakdown } from "./sat-result-breakdown";
import { AttemptScoreSummary } from "./attempt-score-summary";
import { createExamImportTemplate } from "@/components/exam-builder/import-templates";
import type { ObjectiveQuestion } from "@/lib/objective-question";
import type { MockAttemptDetail, MockAttemptSummary } from "@/lib/types";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("Digital SAT SPR numeric parser & math formatter", () => {
  it("parses equivalent integers, decimals, negatives, fractions, and mixed numbers", () => {
    expect(parseSatSprPreview("0.5")).toMatchObject({ valid: true, decimalValue: 0.5, formattedDecimal: "0.5" });
    expect(parseSatSprPreview(".5")).toMatchObject({ valid: true, decimalValue: 0.5, formattedDecimal: "0.5" });
    expect(parseSatSprPreview("1/2")).toMatchObject({ valid: true, decimalValue: 0.5, formattedDecimal: "0.5" });
    expect(parseSatSprPreview(" -3 / 4 ")).toMatchObject({ valid: true, decimalValue: -0.75, formattedDecimal: "-0.75" });
    expect(parseSatSprPreview("1 1/2")).toMatchObject({ valid: true, decimalValue: 1.5, formattedDecimal: "1.5" });
    expect(parseSatSprPreview("1,250")).toMatchObject({ valid: true, decimalValue: 1250, formattedDecimal: "1250" });
  });

  it("flags division by zero and non-numeric SPR inputs", () => {
    expect(parseSatSprPreview("3/0")).toMatchObject({ valid: false, error: "division_by_zero" });
    expect(parseSatSprPreview("abc")).toMatchObject({ valid: false, error: "invalid_number" });
    expect(parseSatSprPreview("")).toMatchObject({ empty: true, valid: true });
  });

  it("formats basic inline math expressions cleanly without external dependencies", () => {
    expect(formatMathText("Solve $2x^2 - 9 = 0$")).toBe("Solve 2x² - 9 = 0");
    expect(formatMathText("\\frac{1}{2} + \\sqrt{9} \\le \\pi")).toBe("(1)/(2) + √(9) ≤ π");
  });
});

describe("ObjectiveQuestionInput Digital SAT controls", () => {
  it("renders Math SPR numeric input with live parsed value preview and error feedback", async () => {
    const onChange = vi.fn();
    const sprQ: ObjectiveQuestion = {
      id: "sat-math-q2",
      number: 2,
      type: "math_spr",
      prompt: "If $4t = 2$, what is the value of $t$?",
      options: [],
      wordLimit: null,
    };

    await act(async () =>
      root.render(React.createElement(ObjectiveQuestionInput, { question: sprQ, value: "1/2", onChange })),
    );
    expect(host.querySelector('[data-testid="sat-spr-input-sat-math-q2"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="sat-spr-preview-sat-math-q2"]')?.textContent).toContain("0.5");
    expect(host.textContent).toContain("If 4t = 2, what is the value of t?");

    await act(async () =>
      root.render(React.createElement(ObjectiveQuestionInput, { question: sprQ, value: "1/0", onChange })),
    );
    expect(host.querySelector('[data-testid="sat-spr-error-sat-math-q2"]')?.textContent).toContain("Division by zero");
  });

  it("supports MCQ option eliminator strikethrough toggle without altering selection", async () => {
    const onChange = vi.fn();
    const mcqQ: ObjectiveQuestion = {
      id: "sat-rw-q1",
      number: 1,
      type: "multiple_choice",
      prompt: "Which choice best states the main idea?",
      options: ["Alpha choice", "Beta choice", "Gamma choice", "Delta choice"],
      wordLimit: null,
    };

    await act(async () =>
      root.render(React.createElement(ObjectiveQuestionInput, { question: mcqQ, value: "", onChange, showEliminator: true })),
    );
    const eliminateB = host.querySelector<HTMLButtonElement>('button[aria-label="Eliminate option B"]');
    expect(eliminateB).not.toBeNull();
    expect(eliminateB!.getAttribute("aria-pressed")).toBe("false");

    await act(async () => eliminateB!.click());
    expect(eliminateB!.getAttribute("aria-pressed")).toBe("true");
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("SatResultBreakdown & AttemptScoreSummary", () => {
  const baseAttempt: MockAttemptDetail = {
    id: "sat-att-1",
    examId: "sat-exam-1",
    examTitle: "Digital SAT Practice Test 1",
    examType: "sat",
    gradingSystem: "sat",
    studentId: "student-1",
    status: "completed",
    mode: "timed",
    deadlineAt: null,
    flowMode: "full_test",
    currentSkill: null,
    sectionDeadlines: null,
    overallDeadlineAt: null,
    rawScores: {
      rw_module_1: { score: 24, max: 27, answered: 27 },
      rw_module_2: { score: 21, max: 27, answered: 27 },
      math_module_1: { score: 20, max: 22, answered: 22 },
      math_module_2: { score: 18, max: 22, answered: 22 },
    },
    sectionBands: null,
    overallBand: null,
    cefrLevel: null,
    overallScore: 1420,
    satScores: {
      totalScore: 1420,
      readingWriting: {
        scaledScore: 700,
        rawScore: 45,
        rawMax: 54,
        accuracy: 83.3,
        modules: ["rw_module_1", "rw_module_2"],
        estimated: false,
      },
      math: {
        scaledScore: 720,
        rawScore: 38,
        rawMax: 44,
        accuracy: 86.4,
        modules: ["math_module_1", "math_module_2"],
        estimated: false,
      },
      modules: {
        rw_module_1: { domain: "reading_writing", rawScore: 24, rawMax: 27, answered: 27, accuracy: 88.9 },
        rw_module_2: { domain: "reading_writing", rawScore: 21, rawMax: 27, answered: 27, accuracy: 77.8 },
        math_module_1: { domain: "math", rawScore: 20, rawMax: 22, answered: 22, accuracy: 90.9 },
        math_module_2: { domain: "math", rawScore: 18, rawMax: 22, answered: 22, accuracy: 81.8 },
      },
      isFullSat: true,
    },
    antiCheatCount: 0,
    startedAt: "2026-12-13T10:00:00Z",
    submittedAt: "2026-12-13T12:14:00Z",
    finishedAt: "2026-12-13T12:14:00Z",
    sections: [],
    annotations: [],
  };

  it("renders full 400-1600 score, R&W 200-800, Math 200-800, and per-module breakdown", () => {
    const html = renderToStaticMarkup(React.createElement(SatResultBreakdown, { attempt: baseAttempt }));
    expect(html).toContain("1420");
    expect(html).toContain("/ 1600");
    expect(html).toContain("700");
    expect(html).toContain("720");
    expect(html).toContain("45/54");
    expect(html).toContain("38/44");
    expect(html).toContain("24/27");
    expect(html).toContain("18/22");
    expect(satScorePercent(400, 400, 1600)).toBe(0);
    expect(satScorePercent(1000, 400, 1600)).toBe(50);
    expect(satScorePercent(1600, 400, 1600)).toBe(100);
  });

  it("renders single-module practice estimate cleanly without total composite score", () => {
    const practiceAttempt: MockAttemptDetail = {
      ...baseAttempt,
      flowMode: "single_skill",
      overallScore: null,
      satScores: {
        totalScore: null,
        readingWriting: null,
        math: {
          scaledScore: 680,
          rawScore: 8,
          rawMax: 10,
          accuracy: 80,
          modules: ["math_module_1"],
          estimated: true,
        },
        modules: {
          math_module_1: { domain: "math", rawScore: 8, rawMax: 10, answered: 10, accuracy: 80 },
        },
        isFullSat: false,
      },
    };
    const html = renderToStaticMarkup(React.createElement(SatResultBreakdown, { attempt: practiceAttempt }));
    expect(html).toContain("sat-practice-estimate-banner");
    expect(html).not.toContain("sat-total-score-card");
    expect(html).toContain("680");
    expect(html).toContain("8/10");
    expect(extractSatScores(practiceAttempt)?.isFullSat).toBe(false);
  });

  it("displays 1420/1600 in AttemptScoreSummary for full SAT attempts", () => {
    const html = renderToStaticMarkup(
      React.createElement(AttemptScoreSummary, { attempt: baseAttempt as MockAttemptSummary }),
    );
    expect(html).toContain("1420/1600");
  });

  it("generates schema-1.0 Digital SAT JSON templates with 32/35 min timings and math_spr", () => {
    const fullPkg = createExamImportTemplate("sat-full") as any;
    expect(fullPkg.schemaVersion).toBe("1.0");
    expect(fullPkg.exam.type).toBe("sat");
    expect(fullPkg.exam.sections.map((s: any) => s.skill)).toEqual([
      "rw_module_1",
      "rw_module_2",
      "math_module_1",
      "math_module_2",
    ]);
    expect(fullPkg.exam.sections.map((s: any) => s.durationMinutes)).toEqual([32, 32, 35, 35]);

    const mathPkg = createExamImportTemplate("sat-math-module-1") as any;
    expect(mathPkg.profile).toBe("practice");
    expect(mathPkg.exam.sections).toHaveLength(1);
    expect(mathPkg.exam.sections[0].groups[0].questions.some((q: any) => q.type === "math_spr")).toBe(true);
  });
});
