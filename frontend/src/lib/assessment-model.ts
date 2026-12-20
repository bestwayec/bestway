import type { AssessmentJobView, AssessmentReviewInput, AssessmentStatus, AttemptAssessments } from "./assessment-types";
import { IELTS_SPEAKING_KEYS, MULTILEVEL_SPEAKING_CRITERIA } from "./speaking-grading";

export const ASSESSMENT_POLL_INTERVAL_MS = 15_000;
export const ASSESSMENT_POLL_LIMIT = 20;
export const ASSESSMENT_POLL_WINDOW_MS = 5 * 60_000;

const ACTIVE: ReadonlySet<AssessmentStatus> = new Set(["PENDING", "PROCESSING", "RETRY"]);
export const hasActiveAssessments = (data?: AttemptAssessments) =>
  data?.assessments.some((job) => ACTIVE.has(job.status)) ?? false;

export function assessmentPollingInterval(data: AttemptAssessments | undefined, requests: number, elapsedMs: number, hasError: boolean): number | false {
  return !hasError && requests < ASSESSMENT_POLL_LIMIT && elapsedMs < ASSESSMENT_POLL_WINDOW_MS && hasActiveAssessments(data)
    ? ASSESSMENT_POLL_INTERVAL_MS : false;
}

export function assessmentStatusKey(job: AssessmentJobView): string {
  if (job.status === "SUCCEEDED" && job.finalScoreSource === "TEACHER") return "reviewed";
  return { PENDING: "queued", PROCESSING: "processing", RETRY: "retrying", SUCCEEDED: "aiGraded", FAILED: "failed", NEEDS_REVIEW: "needsReview" }[job.status];
}

export function canAcceptAssessment(job: AssessmentJobView): boolean {
  const result = job.evaluation?.result;
  return !ACTIVE.has(job.status) && job.status !== "FAILED" && job.aiScore != null && !!result &&
    job.parts.length > 0 && job.parts.every((part) => {
      const score = result.parts.find((candidate) => candidate.id === part.id);
      if (!score || score.rawScore == null) return false;
      return job.program === "MULTILEVEL" || criterionKeys(job).every((key) => score.criteria[key] != null);
    });
}

export const MULTILEVEL_WRITING_KEYS = ["content", "organization", "vocabulary", "grammar"] as const;
export const IELTS_WRITING_KEYS = ["ta", "cc", "lr", "gra"] as const;

export function isMultilevelWriting(job: Pick<AssessmentJobView, "program" | "skill">): boolean {
  return job.program === "MULTILEVEL" && job.skill === "writing";
}

export function criterionKeys(job: AssessmentJobView): string[] {
  if (job.skill === "writing") {
    return job.program === "MULTILEVEL" ? [...MULTILEVEL_WRITING_KEYS] : [...IELTS_WRITING_KEYS];
  }
  return job.program === "MULTILEVEL" ? [...MULTILEVEL_SPEAKING_CRITERIA] : [...IELTS_SPEAKING_KEYS];
}

function assertScore(raw: string, max: number): number {
  const score = raw.trim() ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(score) || score < 0 || score > max || !Number.isInteger(score * 2)) {
    throw new Error("INVALID_ASSESSMENT_SCORE");
  }
  return score;
}

/** Validate teacher inputs only; scoring/conversion happens exclusively on the backend. */
export function overrideParts(job: AssessmentJobView, values: Record<string, Record<string, string>>, partial = false): NonNullable<AssessmentReviewInput["parts"]> {
  return job.parts.map((part) => {
    if (isMultilevelWriting(job)) {
      const partValues = values[part.id] ?? {};
      const criteria: Record<string, number> = {};
      for (const key of MULTILEVEL_WRITING_KEYS) {
        const raw = partValues[key]?.trim();
        if (!raw) {
          if (partial) continue;
          if (!partValues.rawScore?.trim()) throw new Error("INVALID_ASSESSMENT_SCORE");
          continue;
        }
        criteria[key] = assertScore(raw, part.max);
      }
      const rawTaskScore = partValues.rawScore?.trim();
      const result: NonNullable<AssessmentReviewInput["parts"]>[number] = { id: part.id };
      if (Object.keys(criteria).length) result.criteria = criteria;
      if (rawTaskScore) result.rawScore = assertScore(rawTaskScore, part.max);
      if (!result.criteria && result.rawScore === undefined) throw new Error("INVALID_ASSESSMENT_SCORE");
      return result;
    }
    if (job.skill === "speaking" && job.program === "MULTILEVEL") {
      const partValues = values[part.id] ?? {};
      const criteria: Record<string, number> = {};
      for (const key of MULTILEVEL_SPEAKING_CRITERIA) {
        const raw = partValues[key]?.trim();
        if (!raw) {
          if (partial) continue;
          continue;
        }
        criteria[key] = assertScore(raw, part.max);
      }
      const rawTaskScore = partValues.rawScore?.trim();
      const result: NonNullable<AssessmentReviewInput["parts"]>[number] = { id: part.id };
      if (Object.keys(criteria).length) result.criteria = criteria;
      if (rawTaskScore) result.rawScore = assertScore(rawTaskScore, part.max);
      if (!result.criteria && result.rawScore === undefined) {
        if (partial) return result;
        // A holistic Multilevel part raw score remains valid for legacy manual grading.
        if (partValues.rawScore !== undefined) throw new Error("INVALID_ASSESSMENT_SCORE");
      }
      if (!result.criteria && result.rawScore === undefined) throw new Error("INVALID_ASSESSMENT_SCORE");
      return result;
    }
    if (job.skill === "writing") {
      const partValues = values[part.id] ?? {};
      const criteria = Object.fromEntries(criterionKeys(job).flatMap((key) => {
        const raw = partValues[key]?.trim();
        if (!raw && partial) return [];
        return [[key, assertScore(raw ?? "", 9)]];
      }));
      const rawTaskScore = partValues.rawScore?.trim();
      const result: NonNullable<AssessmentReviewInput["parts"]>[number] = { id: part.id };
      if (Object.keys(criteria).length) result.criteria = criteria;
      if (rawTaskScore) result.rawScore = assertScore(rawTaskScore, 9);
      if (!result.criteria && result.rawScore === undefined) throw new Error("INVALID_ASSESSMENT_SCORE");
      return result;
    }
    if (job.skill === "speaking") {
      const partValues = values[part.id] ?? {};
      const criteria = Object.fromEntries(criterionKeys(job).flatMap((key) => {
        const raw = partValues[key]?.trim();
        if (!raw && partial) return [];
        return [[key, assertScore(raw ?? "", 9)]];
      }));
      const rawScore = partValues.rawScore?.trim();
      const result: NonNullable<AssessmentReviewInput["parts"]>[number] = { id: part.id };
      if (Object.keys(criteria).length) result.criteria = criteria;
      if (rawScore) result.rawScore = assertScore(rawScore, 9);
      if (!result.criteria && result.rawScore === undefined) throw new Error("INVALID_ASSESSMENT_SCORE");
      return result;
    }
    const fields = job.program === "MULTILEVEL" ? ["rawScore"] : criterionKeys(job);
    const scores = Object.fromEntries(fields.flatMap((key) => {
      const raw = values[part.id]?.[key]?.trim();
      if (!raw && partial) return [];
      const max = job.program === "MULTILEVEL" ? part.max : 9;
      return [[key, assertScore(raw ?? "", max)]];
    }));
    return job.program === "MULTILEVEL" ? { id: part.id, rawScore: scores.rawScore } : { id: part.id, criteria: scores };
  });
}

/** Always use the authorized same-origin media proxy, never an arbitrary provider URL. */
export function assessmentAudioPath(jobId: string, questionId: string): string {
  return `/api/backend/assessment/jobs/${encodeURIComponent(jobId)}/audio/${encodeURIComponent(questionId)}`;
}

export function splitFeedbackLines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}
