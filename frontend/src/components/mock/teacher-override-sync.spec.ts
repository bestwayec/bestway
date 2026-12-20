// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import type { AttemptAssessments } from "@/lib/assessment-types";

const mutateSpy = vi.fn();

vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => {
    const root = namespace
      ? namespace.split(".").reduce<unknown>(
          (value, key) => (value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined),
          en as unknown,
        )
      : en;
    const lookup = (path: string) =>
      path.split(".").reduce<unknown>(
        (value, key) => (value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined),
        root,
      );
    return Object.assign(
      (key: string) => {
        const value = lookup(key);
        return typeof value === "string" ? value : key;
      },
      { has: (key: string) => typeof lookup(key) === "string" },
    );
  },
}));

vi.mock("@/hooks/use-assessment", () => ({
  useAttemptAssessments: () => ({ data: undefined, isLoading: false, isError: false, isFetching: false, pollingStopped: false, refresh: vi.fn() }),
  useReviewAssessment: () => ({ isPending: false, mutate: vi.fn() }),
  useAiGradeWriting: () => ({ isPending: false, mutate: vi.fn() }),
  useAiGradeSpeaking: () => ({ isPending: false, mutate: vi.fn() }),
  useTeacherGradeAttempt: () => ({ isPending: false, mutate: mutateSpy }),
}));

import { TeacherAttemptOverrideCard } from "./assessment-panel";

function makeAssessments(writingScore: number | null, speakingScore: number | null, comment = ""): AttemptAssessments {
  const baseJob = {
    program: "IELTS_ACADEMIC" as const,
    status: "SUCCEEDED" as const,
    policyMode: "FULL_MOCK_AI_WITH_REVIEW" as const,
    version: 1,
    teacherScore: null,
    finalScoreSource: "AI" as const,
    confidence: 0.9,
    rubricVersion: "IELTS_V1",
    promptVersion: "PROMPT_V1",
    evaluation: null,
    approvedFeedback: null,
    parts: [],
    submissions: [],
  };
  return {
    attemptId: "attempt-99",
    teacherComment: comment,
    isTeacherReviewed: false,
    assessments: [
      { ...baseJob, id: "w-1", skill: "writing", aiScore: writingScore, finalScore: writingScore },
      { ...baseJob, id: "s-1", skill: "speaking", aiScore: speakingScore, finalScore: speakingScore },
    ],
  };
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
  }
  container?.remove();
  root = null;
  container = null;
  mutateSpy.mockReset();
});

describe("TeacherAttemptOverrideCard score sync", () => {
  it("syncs writing and speaking input values when AI Grade / Re-grade updates final scores", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root!.render(React.createElement(TeacherAttemptOverrideCard, { attemptId: "attempt-99", data: makeAssessments(null, null) }));
    });

    // Simulate AI grading finishing and returning scores 6.5 (writing) and 7 (speaking)
    act(() => {
      root!.render(React.createElement(TeacherAttemptOverrideCard, { attemptId: "attempt-99", data: makeAssessments(6.5, 7, "AI draft ready") }));
    });

    // Open the override panel
    const toggleBtn = container.querySelector("button");
    expect(toggleBtn).not.toBeNull();
    act(() => {
      toggleBtn!.click();
    });

    const numberInputs = Array.from(container.querySelectorAll('input[type="number"]')) as HTMLInputElement[];
    expect(numberInputs.length).toBe(3);
    expect(numberInputs[0].value).toBe("6.5");
    expect(numberInputs[1].value).toBe("7");

    const form = container.querySelector("form");
    expect(form).not.toBeNull();
    act(() => {
      form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(mutateSpy).toHaveBeenCalledTimes(1);
    expect(mutateSpy.mock.calls[0][0]).toEqual({
      writing_score: 6.5,
      speaking_score: 7,
      final_score: undefined,
      teacher_comment: "AI draft ready",
    });
  });
});
