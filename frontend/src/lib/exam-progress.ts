import type { FirstAttemptResult, MockAttemptSummary, MockExamType } from "@/lib/types";
import { multilevelLevelText } from "@/lib/multilevel-scale";
import { extractSatScores } from "@/lib/sat";

/** The student's own progress on one exam, derived only from their attempts as the server returns them. */
export type ExamProgress = "not_started" | "in_progress" | "checking" | "completed";

/**
 * - in_progress: an attempt is open.
 * - checking: the latest submitted attempt is still being graded.
 * - completed: the latest submitted attempt is graded.
 * An attempt the server closed without a submission (e.g. a duplicate open attempt, see mock_attempts.start)
 * has no submittedAt and does not count as finished.
 */
export function examProgress(attempts: MockAttemptSummary[], examId: string): ExamProgress {
  const own = attempts.filter((a) => a.examId === examId);
  if (own.some((a) => a.status === "in_progress")) return "in_progress";
  const submitted = own
    .filter((a) => a.submittedAt && (a.status === "grading" || a.status === "completed"))
    .sort((a, b) => Date.parse(b.submittedAt as string) - Date.parse(a.submittedAt as string));
  if (submitted.length === 0) return "not_started";
  return submitted[0].status === "grading" ? "checking" : "completed";
}

export type ProgressFilter = "all" | "not_started" | "in_progress" | "done";

export function matchesProgressFilter(progress: ExamProgress, filter: ProgressFilter): boolean {
  if (filter === "all") return true;
  if (filter === "done") return progress === "checking" || progress === "completed";
  return progress === filter;
}

/**
 * Resolve the student's earliest completed attempt for an exam: prefers the server-supplied
 * `firstAttemptResult` on the exam payload, falling back to sorting `attempts` ascending by completion time.
 */
export function resolveFirstAttempt(
  exam: { id: string; type?: MockExamType | string; firstAttemptResult?: FirstAttemptResult | null },
  attempts: MockAttemptSummary[] = [],
): FirstAttemptResult | null {
  if (exam.firstAttemptResult && exam.firstAttemptResult.attemptId) {
    return exam.firstAttemptResult;
  }
  const completed = attempts
    .filter((a) => a.examId === exam.id && a.status === "completed")
    .sort((a, b) => {
      const ta = Date.parse(a.submittedAt ?? a.finishedAt ?? a.startedAt);
      const tb = Date.parse(b.submittedAt ?? b.finishedAt ?? b.startedAt);
      return (Number.isFinite(ta) ? ta : 0) - (Number.isFinite(tb) ? tb : 0);
    });
  const first = completed[0];
  if (!first) return null;
  return {
    attemptId: first.id,
    examType: first.examType ?? exam.type ?? null,
    gradingSystem: first.gradingSystem ?? null,
    flowMode: first.flowMode ?? null,
    overallBand: first.overallBand ?? null,
    overallScore: first.overallScore ?? null,
    cefrLevel: first.cefrLevel ?? null,
    rawScores: first.rawScores ?? null,
    satScores: first.satScores ?? null,
    submittedAt: first.submittedAt ?? first.finishedAt ?? first.startedAt,
  };
}

/** Format a compact human-readable baseline score string for IELTS, Multilevel, Digital SAT, or raw practice. */
export function formatFirstAttemptScore(
  first: FirstAttemptResult,
  opts: { bandLabel: (band: string) => string; belowB1Label: string },
): string | null {
  const etype = first.examType ?? first.gradingSystem;
  if (etype === "sat" || first.gradingSystem === "sat") {
    const sat = extractSatScores({
      examType: "sat",
      gradingSystem: "sat",
      satScores: first.satScores,
      standardScores: (first.satScores ?? undefined) as Record<string, any> | undefined,
      overallScore: first.overallScore,
      rawScores: first.rawScores ?? null,
    });
    const total = sat?.totalScore ?? first.overallScore;
    if (typeof total === "number") return `${total}/1600`;
    const rw = sat?.readingWriting?.scaledScore;
    const math = sat?.math?.scaledScore;
    if (typeof rw === "number") return `${rw}/800`;
    if (typeof math === "number") return `${math}/800`;
  } else if (etype === "multilevel" || first.gradingSystem === "multilevel") {
    const level = first.cefrLevel ? multilevelLevelText(first.cefrLevel, opts.belowB1Label) : null;
    if (level && first.overallScore != null) return `${level} · ${first.overallScore}/75`;
    if (level) return level;
    if (first.overallScore != null) return `${first.overallScore}/75`;
  } else if (first.overallBand != null) {
    return opts.bandLabel(first.overallBand.toFixed(1));
  }

  // Fallback for single-section / raw objective practice attempts
  if (first.rawScores) {
    const entries = Object.values(first.rawScores).filter((r) => r && r.max > 0);
    if (entries.length > 0) {
      const score = entries.reduce((sum, r) => sum + (r.score ?? 0), 0);
      const max = entries.reduce((sum, r) => sum + (r.max ?? 0), 0);
      if (max > 0) return `${score}/${max}`;
    }
  }
  if (first.overallScore != null) return String(first.overallScore);
  return null;
}
