import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import type { AssessmentJobView, AssessmentPartFeedback, AssessmentResult } from "@/lib/assessment-types";

const hookState = vi.hoisted(() => ({ data: undefined as unknown, error: false, loading: false, pollingStopped: false }));
vi.mock("next-intl", () => ({
  useTranslations: () => {
    const lookup = (path: string) => path.split(".").reduce<unknown>((value, key) => value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined, en.assessment);
    return Object.assign((key: string, values?: Record<string, unknown>) => {
      const value = lookup(key);
      if (typeof value !== "string") return key;
      // Enough ICU for these messages: {n, plural, one {# x} other {# xs}}, then {name}.
      return value
        .replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_, name: string, one: string, other: string) =>
          (Number(values?.[name]) === 1 ? one : other).replace("#", String(values?.[name])))
        .replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? name));
    }, { has: (key: string) => typeof lookup(key) === "string" });
  },
}));
vi.mock("@/hooks/use-assessment", () => ({
  useAttemptAssessments: () => ({ data: hookState.data, isLoading: hookState.loading, isError: hookState.error, isFetching: false, pollingStopped: hookState.pollingStopped, refresh: vi.fn() }),
  useReviewAssessment: () => ({ isPending: false, mutate: vi.fn() }),
}));

import { AssessmentCard, AssessmentPanel } from "./assessment-panel";

const feedback: AssessmentPartFeedback = {
  taskCoverage: "Discussed familiar everyday topics.", grammar: "Improve verb agreement.", vocabulary: "Add precise descriptions.", fluencyCohesion: "Develop connected responses.", ideaDevelopment: "Use reasons and examples.", register: "", spellingPunctuation: "", strengths: ["Clear position"], issues: ["Short explanations"], missedPrompts: ["Compare the second image"], usefulPhrases: ["On the other hand"], forCovered: true, againstCovered: false, position: "Supports public transport", argumentBalance: "The opposing side needs development",
};
const result: AssessmentResult = {
  parts: [{ id: "1.1", rawScore: 4, criteria: { grammar: 4, pronunciation: null }, evidence: { grammar: "Verb agreement in the introduction" }, feedback }],
  overallStrengths: ["Communicates a position"], priorityImprovements: ["Address both sides"], grammarCorrections: [{ original: "She go", corrected: "She goes", explanation: "Third-person singular" }], vocabularyUpgrades: [{ original: "good", alternative: "effective", explanation: "More precise" }], improvedExamples: [{ partId: "1.1", text: "Improved example only <script>unsafe()</script>" }], recommendedPractice: ["Record a comparison with two reasons"], confidence: 0.84, pronunciationEvidence: "UNAVAILABLE",
};
const speakingJob: AssessmentJobView = {
  id: "assessment-1", skill: "speaking", program: "MULTILEVEL", status: "NEEDS_REVIEW", policyMode: "FULL_MOCK_AI_WITH_REVIEW", version: 3,
  aiScore: 61, teacherScore: null, finalScore: null, finalScoreSource: null, confidence: 0.84, rubricVersion: "ML_V1", promptVersion: "PROMPT_V1", evaluation: { result }, approvedFeedback: null,
  parts: [{ id: "1.1", max: 5, task: "Part 1.1 personal questions", context: "Describe your everyday life" }],
  submissions: [1, 2, 3].map((index) => ({ questionId: `q-${index}`, partId: "1.1", prompt: `Personal question ${index}`, context: "", originalResponse: "", wordCount: 0, audioUrl: "https://untrusted.invalid/recording", transcript: { text: `Transcript ${index} <img src=x onerror=unsafe()>`, confidence: 0.9, segments: [{ start: 0, end: 1.5, text: "A short answer", confidence: 0.9 }], pronunciationEvidence: "UNAVAILABLE" } })),
};

const render = (job: AssessmentJobView, isStaff = false) => renderToStaticMarkup(React.createElement(AssessmentCard, { job, attemptId: "attempt-1", isStaff }));

describe("assessment feedback presentation", () => {
  it("keeps scores and teacher review usable without exposing calculation-policy banners", () => {
    const job = { ...speakingJob, practiceMode: "PARTIAL" as const, aiScore: 3 };
    const student = render(job);
    expect(student).not.toContain("3 /5 raw");
    expect(student).not.toContain("AI raw task/part estimate");
    expect(student).not.toContain("Transcript 1");
    expect(student).toContain("Teacher review required");
    expect(student).not.toContain("35–50");
    expect(student).not.toContain("Original rubric scores are retained");
    expect(student).not.toContain("official CEFR");
    expect(student).not.toContain(en.assessment.policies.FULL_MOCK_AI_WITH_REVIEW);
    expect(student).not.toContain(en.assessment.holisticPart);
    const teacher = render(job, true);
    expect(teacher).toContain("3 /5 raw");
    expect(teacher).toContain("Finalize grade");
    expect(teacher).toContain("Override score");
    expect(teacher).toContain(en.assessment.holisticPart);
    expect(teacher).not.toContain("35–50");
  });
  it("keeps three original recordings with one formal holistic /5 part score", () => {
    const html = render(speakingJob, true);
    expect((html.match(/<audio /g) ?? []).length).toBe(3);
    expect((html.match(/AI raw task\/part estimate/g) ?? []).length).toBe(1);
    expect(html).toContain("One holistic part score covers all these recordings");
    expect(html).toContain("Estimated Multilevel Speaking Score");
    expect(html).toContain("61 /75");
    expect(html).toContain("Teacher review required");
    expect(html).toContain("The final result remains pending");
  });
  it("escapes transcripts and examples and restricts audio to the authorized proxy", () => {
    const html = render(speakingJob, true);
    expect(html).toContain("&lt;img src=x onerror=unsafe()&gt;");
    expect(html).toContain("&lt;script&gt;unsafe()&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("untrusted.invalid");
    expect(html).toContain("/api/backend/assessment/jobs/assessment-1/audio/q-1");
  });
  it("displays pronunciation limitations and separates original, transcript, feedback and example", () => {
    const html = render(speakingJob, true);
    expect(html).toContain("A transcript cannot establish a pronunciation band");
    expect(html).toContain("Original submitted audio");
    expect(html).toContain("Transcript timing");
    expect(html).toContain("Improved example");
    expect(html).toContain("from your unchanged original submission");
    expect(html).toContain("Supporting side");
    expect(html).toContain("Opposing side");
    expect(html).toContain("Missing");
  });
  it("preserves writing content and word count independently from the learning example", () => {
    const writing = { ...speakingJob, skill: "writing" as const, submissions: [{ questionId: "writing-1", partId: "1.1", prompt: "Informal email", context: "Reply to your friend", originalResponse: "My original essay <b>keep it</b>", wordCount: 52, audioUrl: null, transcript: null }] };
    const before = JSON.stringify(writing);
    const html = render(writing, true);
    expect(html).toContain("My original essay &lt;b&gt;keep it&lt;/b&gt;");
    expect(html).toContain("52 words");
    expect(html).toContain("Improved example only");
    expect(html).not.toContain("<audio");
    expect(JSON.stringify(writing)).toBe(before);
  });
  it("surfaces topic relevance badge and reason to staff and to students only once released", () => {
    const flaggedResult: AssessmentResult = {
      ...result,
      topic_relevance: "off_topic",
      off_topic_reason: "Essay discusses sports instead of the urban transport prompt.",
      off_topic: true,
      needs_review: true,
      parts: [{ ...result.parts[0], topic_relevance: "off_topic", off_topic_reason: "Unrelated topic." }],
    };
    const pendingFlagged: AssessmentJobView = {
      ...speakingJob,
      status: "NEEDS_REVIEW",
      finalScoreSource: null,
      topicRelevance: "off_topic",
      offTopic: true,
      offTopicReason: "Essay discusses sports instead of the urban transport prompt.",
      evaluation: { result: flaggedResult },
      approvedFeedback: null,
    };
    const studentBefore = render(pendingFlagged, false);
    expect(studentBefore).not.toContain("Off-topic");
    expect(studentBefore).not.toContain("Essay discusses sports");

    const teacherHtml = render(pendingFlagged, true);
    expect(teacherHtml).toContain("Off-topic");
    expect(teacherHtml).toContain("Score capped due to topic relevance");
    expect(teacherHtml).toContain("Essay discusses sports instead of the urban transport prompt.");

    const releasedFlagged: AssessmentJobView = {
      ...pendingFlagged,
      status: "SUCCEEDED",
      finalScoreSource: "TEACHER",
      approvedFeedback: flaggedResult,
    };
    const studentAfter = render(releasedFlagged, false);
    expect(studentAfter).toContain("Off-topic");
    expect(studentAfter).toContain("Essay discusses sports instead of the urban transport prompt.");
  });
  it("does not render teacher actions to students", () => {
    const html = render(speakingJob);
    expect(html).not.toContain("Teacher assessment review");
    expect(html).not.toContain("Accept AI result");
    expect(html).not.toContain("Override score");
    expect(html).not.toContain("Request re-grade");
  });
  it("offers teacher review actions with a reason and raw holistic override fields", () => {
    const html = render(speakingJob, true);
    for (const action of ["Accept AI result", "Override score", "Save draft", "Edit / approve student feedback", "Request re-grade", "Mark needs review"]) expect(html).toContain(action);
    expect(html).toContain("Review reason");
    expect(html).toContain("original AI evaluation");
  });
  it("retains original AI feedback alongside teacher-approved feedback", () => {
    const approved = { ...result, priorityImprovements: ["Teacher-approved advice"] };
    const html = render({ ...speakingJob, approvedFeedback: approved, status: "SUCCEEDED", teacherScore: 65, finalScore: 65, finalScoreSource: "TEACHER" }, true);
    expect(html).toContain("Teacher-approved advice");
    expect(html).toContain("Original AI feedback (retained)");
    expect(html).toContain("Address both sides");
    expect(html).toContain("Teacher reviewed");
    expect(html).toContain("Teacher raw task/part score");
    expect(html).not.toContain("AI raw task/part estimate");
  });
  it("shows a real teacher-only partial score with its raw maximum and prefilled edits", () => {
    const manual = { ...result, parts: [{ ...result.parts[0], rawScore: 4.5, criteria: {}, evidence: {} }] };
    const html = render({ ...speakingJob, status: "SUCCEEDED", policyMode: "MANUAL_ONLY", practiceMode: "PARTIAL", rawMax: 5, aiScore: null, evaluation: null, finalResult: manual, approvedFeedback: null, teacherScore: 4.5, finalScore: 4.5, finalScoreSource: "TEACHER" }, true);
    expect(html).toContain("Speaking practice score");
    expect(html).toContain("4.5 /5 raw");
    expect(html).toContain('value="4.5"');
    expect(html).not.toContain("internal practice grades may also be shown");
    expect(html).not.toContain("not an official overall Multilevel score");
    expect(html).not.toMatch(/<dd[^>]*>[^<]*\/75/);
    expect(html).not.toContain("AI raw task/part estimate");
    expect(html).not.toContain("AI rubric estimates");
    expect((html.match(/<audio /g) ?? []).length).toBe(3);
  });
  it("keeps IELTS pronunciation pending and prevents incomplete accept", () => {
    const html = render({ ...speakingJob, program: "IELTS_ACADEMIC", aiScore: null, evaluation: { result: { ...result, parts: [{ ...result.parts[0], rawScore: null, criteria: { fluency: 7, lexical: 7, grammar: 6.5, pronunciation: null } }] } } }, true);
    expect(html).toContain("Estimated IELTS Speaking Band");
    expect(html).not.toContain(" /75");
    expect(html).toContain("Listen to the original audio before assigning pronunciation");
    expect(html).toContain('max="9"');
    expect(html).toContain('value="OVERRIDE"');
  });
  it("shows the saved AI and teacher scores as the real marks they are, with no internal grade", () => {
    const html = render({ ...speakingJob, status: "SUCCEEDED", practiceMode: "PARTIAL", rawMax: 5, aiScore: 3, teacherScore: 4, finalScore: 4, finalScoreSource: "TEACHER" }, true);
    expect(html).toContain("3 /5 raw");
    expect((html.match(/4 \/5 raw/g) ?? []).length).toBe(2);
    expect(html).not.toContain("35–50");
    expect(html).not.toContain("75 /75");
  });
  it("keeps the scores of a job that is still being assessed pending", () => {
    const html = render({ ...speakingJob, status: "PROCESSING", aiScore: 75 });
    expect(html).not.toContain("35–50");
    expect(html).not.toContain("75 /75");
    expect(html).toContain("Pending");
  });
});

describe("assessment status resilience", () => {
  it("shows a failure fallback without hiding original recordings", () => {
    const html = render({ ...speakingJob, status: "FAILED", evaluation: null, aiScore: null, submissions: speakingJob.submissions.map((submission) => ({ ...submission, transcript: null })) }, true);
    expect(html).toContain("Failed — manual review pending");
    expect(html).toContain("Teacher review can complete this assessment");
    expect(html).toContain("No transcript");
    expect(html).toContain("/audio/q-1");
  });
  it("shows a saved-submission fallback when status loading fails", () => {
    hookState.error = true; hookState.data = undefined;
    const html = renderToStaticMarkup(React.createElement(AssessmentPanel, { attemptId: "attempt-1", isStaff: false }));
    expect(html).toContain("Your submission is saved");
    expect(html).toContain("Refresh assessment");
    hookState.error = false;
  });
  it("shows a manual refresh state after bounded polling pauses", () => {
    hookState.pollingStopped = true;
    hookState.data = { attemptId: "attempt-1", assessments: [{ ...speakingJob, status: "PROCESSING" }] };
    const html = renderToStaticMarkup(React.createElement(AssessmentPanel, { attemptId: "attempt-1", isStaff: false }));
    expect(html).toContain("Automatic updates have paused");
    expect(html).toContain("Refresh assessment");
    hookState.pollingStopped = false; hookState.data = undefined;
  });
});

describe("speaking scoring unavailable", () => {
  it("says scoring is not configured instead of 'no response' when STT is missing", () => {
    const job = { ...speakingJob, status: "NEEDS_REVIEW" as const, failureCode: "STT_NOT_CONFIGURED",
      submissions: speakingJob.submissions.map((s) => ({ ...s, audioUrl: null, transcript: null })) } as unknown as AssessmentJobView;
    const html = render(job, true);
    expect(html).toContain("Automatic scoring is not configured");
    expect(html).not.toContain("No response was submitted");
    expect(html).not.toContain("No transcript is available yet");
  });
});
