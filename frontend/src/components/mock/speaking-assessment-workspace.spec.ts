import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import type { AssessmentJobView, AssessmentPartFeedback, AssessmentResult, SpeakingReport } from "@/lib/assessment-types";

vi.mock("next-intl", () => ({
  useTranslations: () => {
    const lookup = (path: string) => path.split(".").reduce<unknown>((value, key) => value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined, en.assessment);
    return Object.assign((key: string, values?: Record<string, unknown>) => {
      const value = lookup(key);
      if (typeof value !== "string") return key;
      return value
        .replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}/g, (_, name: string, one: string, other: string) =>
          (Number(values?.[name]) === 1 ? one : other).replace("#", String(values?.[name])))
        .replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? name));
    }, { has: (key: string) => typeof lookup(key) === "string" });
  },
}));
vi.mock("@/hooks/use-assessment", () => ({
  useAttemptAssessments: () => ({ data: undefined, isLoading: false, isError: false, isFetching: false, pollingStopped: false, refresh: vi.fn() }),
  useReviewAssessment: () => ({ isPending: false, mutate: vi.fn() }),
  useAiGradeWriting: () => ({ isPending: false, mutate: vi.fn() }),
  useAiGradeSpeaking: () => ({ isPending: false, mutate: vi.fn() }),
  useTeacherGradeAttempt: () => ({ isPending: false, mutate: vi.fn() }),
}));

import { AssessmentCard } from "./assessment-panel";

const feedback: AssessmentPartFeedback = {
  taskCoverage: "Answers are relevant and developed.",
  grammar: "Some verb agreement slips.",
  vocabulary: "Good topic vocabulary.",
  fluencyCohesion: "Speaks with natural linking.",
  ideaDevelopment: "Reasons are supported with examples.",
  register: "",
  spellingPunctuation: "",
  strengths: ["Clear pronunciation"],
  issues: ["Expand Part 3 answers"],
  missedPrompts: [],
  usefulPhrases: [],
  forCovered: true,
  againstCovered: true,
  position: "",
  argumentBalance: "",
};

function ieltsReport(): SpeakingReport {
  const criteria = {
    fluencyCoherence: { score: 7.0, justification: "Speaks fluently with natural linking." },
    lexicalResource: { score: 6.5, justification: "Varied vocabulary with occasional imprecision." },
    grammaticalRange: { score: 7.0, justification: "Accurate complex sentences." },
    pronunciation: { score: 7.5, justification: "Clear pronunciation from the recording." },
  };
  return {
    program: "IELTS",
    track: "ielts",
    overallBand: 7.0,
    overallScore: null,
    cefrLevel: null,
    criteria,
    criteria_rows: [
      { key: "fluencyCoherence", criterion: "Fluency and Coherence", score: 7.0, maxScore: 9, justification: criteria.fluencyCoherence.justification },
      { key: "lexicalResource", criterion: "Lexical Resource", score: 6.5, maxScore: 9, justification: criteria.lexicalResource.justification },
      { key: "grammaticalRange", criterion: "Grammatical Range and Accuracy", score: 7.0, maxScore: 9, justification: criteria.grammaticalRange.justification },
      { key: "pronunciation", criterion: "Pronunciation", score: 7.5, maxScore: 9, justification: criteria.pronunciation.justification },
    ],
    parts: [{
      partId: "speaking",
      part: "Speaking",
      title: "IELTS Speaking",
      taskScore: 7.0,
      band: 7.0,
      max: 9,
      maxScore: 9,
      criteria,
      criteria_rows: [],
      strengths: ["Clear pronunciation"],
      improvements: ["Expand Part 3 answers"],
      corrections: [{ original: "I am agree", corrected: "I agree", reason: "Agree is a verb." }],
      summary: "Band 7 response with clear pronunciation.",
      transcripts: [{ partId: "speaking", questionId: "q1", prompt: "Where do you live?", transcript: "I live in Tashkent and I like reading books." }],
    }],
    tasks: [],
    transcript: "Part 1: I live in Tashkent and I like reading books.",
    transcripts: [{ partId: "speaking", questionId: "q1", prompt: "Where do you live?", transcript: "I live in Tashkent and I like reading books." }],
    strengths: ["Clear pronunciation", "Good topic vocabulary"],
    improvements: ["Expand Part 3 answers", "Reduce hesitation"],
    corrections: [{ original: "I am agree", corrected: "I agree", reason: "Agree is a verb." }],
    summary: "Band 7 response with clear pronunciation.",
  };
}

function multilevelReport(): SpeakingReport {
  const criteriaFor = (score: number) => ({
    taskCoverage: { score, justification: `${score} task coverage.` },
    grammar: { score, justification: `${score} grammar.` },
    vocabulary: { score, justification: `${score} vocabulary.` },
    cohesion: { score, justification: `${score} cohesion.` },
    ideaDevelopment: { score, justification: `${score} development.` },
  });
  const parts = [
    { id: "1.1", score: 4.0 },
    { id: "1.2", score: 4.0 },
    { id: "2", score: 4.0 },
    { id: "3", score: 5.0 },
  ].map(({ id, score }) => ({
    partId: id,
    part: `Part ${id}`,
    title: `Part ${id}`,
    taskScore: score,
    band: score,
    max: id === "3" ? 6 : 5,
    maxScore: id === "3" ? 6 : 5,
    criteria: criteriaFor(score),
    strengths: ["Relevant personal answers"],
    improvements: ["Develop arguments further"],
    corrections: [{ original: "peoples is", corrected: "people are", reason: "Plural agreement." }],
    summary: `Part ${id} summary.`,
    transcripts: [{ partId: id, questionId: `q-${id}`, transcript: `Spoken answer for ${id}.` }],
  }));
  return {
    program: "MULTILEVEL",
    track: "multilevel",
    overallBand: null,
    overallScore: 61,
    rawTotal: 17,
    rawMax: 21,
    cefrLevel: "B2",
    criteria: {},
    parts,
    tasks: parts,
    transcript: "Spoken answers.",
    transcripts: parts.flatMap((part) => part.transcripts),
    strengths: ["Natural personal answers"],
    improvements: ["Develop Part 3 arguments"],
    corrections: [{ original: "peoples is", corrected: "people are", reason: "Plural agreement." }],
    summary: "Good B2 performance.",
  };
}

function ieltsJob(overrides: Partial<AssessmentJobView> = {}): AssessmentJobView {
  const report = ieltsReport();
  const result: AssessmentResult = {
    parts: [{
      id: "speaking",
      rawScore: 7.0,
      criteria: { fluency: 7.0, lexical: 6.5, grammar: 7.0, pronunciation: 7.5 },
      evidence: { fluency: "Speaks fluently with natural linking.", lexical: "Varied vocabulary.", grammar: "Accurate complex sentences.", pronunciation: "Clear pronunciation from the recording." },
      feedback,
    }],
    overallStrengths: report.strengths,
    priorityImprovements: report.improvements,
    grammarCorrections: [{ original: "I am agree", corrected: "I agree", explanation: "Agree is a verb." }],
    vocabularyUpgrades: [],
    improvedExamples: [],
    recommendedPractice: ["Record Part 3 answers"],
    confidence: 0.9,
    pronunciationEvidence: "ACOUSTIC",
  };
  return {
    id: "speaking-ielts",
    skill: "speaking",
    program: "IELTS_ACADEMIC",
    status: "NEEDS_REVIEW",
    policyMode: "FULL_MOCK_AI_WITH_REVIEW",
    version: 1,
    aiScore: 7.0,
    teacherScore: null,
    finalScore: null,
    finalScoreSource: null,
    confidence: 0.9,
    rubricVersion: "IELTS_SPEAKING_RUBRIC_V1",
    promptVersion: "PROMPT_V1",
    evaluation: { result, provider: "openrouter", model: "audio/free:free" },
    approvedFeedback: null,
    speakingReport: report,
    parts: [{ id: "speaking", max: 9, task: "IELTS Speaking Parts 1-3", context: "" }],
    submissions: [{
      questionId: "q1",
      partId: "speaking",
      prompt: "Where do you live?",
      context: "",
      originalResponse: "",
      wordCount: 0,
      audioUrl: "/api/v1/assessment/jobs/speaking-ielts/audio/q1",
      transcript: null,
    }],
    ...overrides,
  };
}

function multilevelJob(overrides: Partial<AssessmentJobView> = {}): AssessmentJobView {
  const report = multilevelReport();
  const result: AssessmentResult = {
    parts: report.parts.map((part) => ({
      id: part.partId,
      rawScore: part.taskScore,
      criteria: Object.fromEntries(Object.entries(part.criteria).map(([key, item]) => [key, item.score])),
      evidence: Object.fromEntries(Object.entries(part.criteria).map(([key, item]) => [key, item.justification])),
      feedback,
    })),
    overallStrengths: report.strengths,
    priorityImprovements: report.improvements,
    grammarCorrections: [{ original: "peoples is", corrected: "people are", explanation: "Plural agreement." }],
    vocabularyUpgrades: [],
    improvedExamples: [],
    recommendedPractice: [],
    confidence: 0.9,
    pronunciationEvidence: "ACOUSTIC",
  };
  return {
    id: "speaking-ml",
    skill: "speaking",
    program: "MULTILEVEL",
    status: "NEEDS_REVIEW",
    policyMode: "FULL_MOCK_AI_WITH_REVIEW",
    version: 1,
    aiScore: 61,
    teacherScore: null,
    finalScore: null,
    finalScoreSource: null,
    confidence: 0.9,
    rubricVersion: "MULTILEVEL_SPEAKING_RUBRIC_V2",
    promptVersion: "PROMPT_V1",
    evaluation: { result, provider: "openrouter", model: "audio/free:free" },
    approvedFeedback: null,
    speakingReport: report,
    parts: report.parts.map((part) => ({ id: part.partId, max: part.maxScore ?? 5, task: part.part ?? part.partId, context: "" })),
    submissions: report.parts.flatMap((part) => (part.transcripts ?? []).map((entry, index) => ({
      questionId: entry.questionId ?? `q-${part.partId}-${index}`,
      partId: part.partId,
      prompt: `Prompt ${part.partId}`,
      context: "",
      originalResponse: "",
      wordCount: 0,
      audioUrl: `/api/v1/assessment/jobs/speaking-ml/audio/${entry.questionId}`,
      transcript: null,
    }))),
    ...overrides,
  };
}

describe("teacher speaking grading workspace", () => {
  it("renders audio, AI transcript, IELTS rubric inputs, live band and AI re-grade", () => {
    const html = renderToStaticMarkup(React.createElement(AssessmentCard, { job: ieltsJob(), attemptId: "attempt-1", isStaff: true }));
    expect(html).toContain("ai-speaking-grade-button");
    expect(html).toContain("AI re-grade");
    expect((html.match(/<audio /g) ?? []).length).toBe(1);
    expect(html).toContain("I live in Tashkent and I like reading books.");
    expect(html).toContain("IELTS Speaking rubric (0–9, 0.5 step)");
    expect(html).toContain("Fluency &amp; Coherence");
    expect(html).toContain("Lexical Resource");
    expect(html).toContain("Grammatical Range &amp; Accuracy");
    expect(html).toContain("Pronunciation");
    expect(html).toContain("live-speaking-summary");
    expect(html).toContain("Overall Speaking Band");
    expect(html).toContain("7.0");
    expect(html).toContain('step="0.5"');
    expect(html).toContain('value="7.5"');
    expect(html).toContain("Feedback and corrections");
    expect(html).toContain("Speaks fluently with natural linking.");
    expect(html).toContain("I am agree");
    expect(html).not.toContain("Listen to the original audio before assigning pronunciation");
  });

  it("renders the Multilevel 5-criterion rubric and live /75 CEFR summary", () => {
    const html = renderToStaticMarkup(React.createElement(AssessmentCard, { job: multilevelJob(), attemptId: "attempt-1", isStaff: true }));
    expect(html).toContain("Multilevel Speaking rubric (CEFR)");
    for (const label of ["Task coverage &amp; content", "Grammatical Range &amp; Accuracy", "Vocabulary &amp; lexical resource", "Coherence &amp; organization", "Idea development"]) {
      expect(html).toContain(label);
    }
    expect(html).toContain("live-speaking-summary");
    expect(html).toContain("Overall Speaking Score");
    expect(html).toContain("61 / 75");
    expect(html).toContain("B2");
    expect(html).toContain("Raw total 17 / 21");
    expect((html.match(/<audio /g) ?? []).length).toBe(4);
    expect(html).toContain("Spoken answer for 1.1.");
    expect(html).toContain("Spoken answer for 3.");
  });
});

describe("student speaking result view", () => {
  it("renders IELTS Band, 4-criterion breakdown, corrections, strengths and tips without teacher controls", () => {
    const report = ieltsReport();
    const job = ieltsJob({
      status: "SUCCEEDED",
      finalScore: 7.0,
      finalScoreSource: "TEACHER",
      approvedFeedback: {
        ...ieltsJob().evaluation!.result,
        speakingReport: report,
      },
      speakingReport: report,
    });
    const html = renderToStaticMarkup(React.createElement(AssessmentCard, { job, attemptId: "attempt-1", isStaff: false }));
    expect(html).toContain("Speaking feedback report");
    expect(html).toContain("Overall Speaking Band");
    expect(html).toContain("7.0");
    expect(html).toContain("Fluency &amp; Coherence");
    expect(html).toContain("Speaks fluently with natural linking.");
    expect(html).toContain("Clear pronunciation from the recording.");
    expect(html).toContain("I am agree");
    expect(html).toContain("I agree");
    expect(html).toContain("Agree is a verb.");
    expect(html).toContain("Clear pronunciation");
    expect(html).toContain("Expand Part 3 answers");
    expect(html).not.toContain("AI re-grade");
    expect(html).not.toContain("Teacher assessment review");
  });

  it("renders Multilevel CEFR badge, /75 score, part criteria and corrections", () => {
    const report = multilevelReport();
    const job = multilevelJob({
      status: "SUCCEEDED",
      finalScore: 61,
      finalScoreSource: "TEACHER",
      approvedFeedback: {
        ...multilevelJob().evaluation!.result,
        speakingReport: report,
      },
      speakingReport: report,
    });
    const html = renderToStaticMarkup(React.createElement(AssessmentCard, { job, attemptId: "attempt-1", isStaff: false }));
    expect(html).toContain("Speaking feedback report");
    expect(html).toContain("Overall Speaking Score");
    expect(html).toContain("61 / 75");
    expect(html).toContain("CEFR B2");
    expect(html).toContain("Part 1.1");
    expect(html).toContain("Part 3");
    expect(html).toContain("5 task coverage.");
    expect(html).toContain("peoples is");
    expect(html).toContain("people are");
    expect(html).toContain("Plural agreement.");
    expect(html).not.toContain("AI re-grade");
  });
});
