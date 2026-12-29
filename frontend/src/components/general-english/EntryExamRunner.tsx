"use client";

import * as React from "react";
import {
  AlertTriangle,
  Award,
  BookOpenText,
  Check,
  CheckCircle2,
  Clock,
  Grid2X2,
  Languages,
  Loader2,
  PenLine,
  Play,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { ExamLocker } from "@/components/mock/exam-locker";
import { ExamProgressBar } from "@/components/mock/exam-response-progress";
import { ExamSyncPill } from "@/components/mock/exam-sync-pill";
import { IsolatedCountdownTimer } from "@/components/mock/isolated-exam-timer";
import { loadExamDraft, useExamDraftSync } from "@/lib/exam-draft-sync";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api-client";
import {
  computeEntryExamMaxScores,
  ENTRY_EXAM_GRAMMAR_SUBSECTION_LABELS,
  type EntryExamAttemptResult,
  type EntryExamGrammarItem,
  type EntryExamSpec,
} from "@/lib/entry-exam";
import { ExamQuestionNavigator, type NavigatorSection } from "./ExamQuestionNavigator";
import { ExamResultsReview, type ReviewItemViewModel } from "./ExamResultsReview";
import { AnimatedNumber, AnimatedProgressBar, CircularProgressRing } from "@/components/motion";
import { cn } from "@/lib/utils";

type EntryPartKey = "partA" | "partB" | "partC" | "partD";

export interface EntryExamRunnerProps {
  spec: EntryExamSpec;
  examId?: string | null;
  disableRemoteEval?: boolean;
  autoStart?: boolean;
  /** Max anti-cheat violations before automatic exam submission (default 5). */
  maxViolations?: number;
  /** Non-proctored staff preview: disables ExamLocker, fullscreen, and violation alerts. */
  previewMode?: boolean;
  /** Optional Live Exam Room ID when launched via 6-digit PIN. */
  liveRoomId?: string | null;
  /** Optional Live Exam Room 6-digit PIN. */
  liveRoomPin?: string | null;
  /** Reports whether the exam is currently active (started and not yet submitted). */
  onExamActiveChange?: (isActive: boolean) => void;
}

function isEntryPartKey(val: unknown): val is EntryPartKey {
  return val === "partA" || val === "partB" || val === "partC" || val === "partD";
}

function requestDocumentFullscreenSafe(): void {
  if (typeof document === "undefined") return;
  const el = document.documentElement as HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
  };
  try {
    if (document.fullscreenElement) return;
    if (typeof el.requestFullscreen === "function") {
      void Promise.resolve(el.requestFullscreen()).catch(() => {});
    } else if (typeof el.webkitRequestFullscreen === "function") {
      void Promise.resolve(el.webkitRequestFullscreen()).catch(() => {});
    }
  } catch {
    // Browser requires direct gesture or fullscreen unavailable
  }
}

function groupGrammarBySubsection(
  items: EntryExamGrammarItem[],
): Array<{ key: string; label: string; items: EntryExamGrammarItem[] }> {
  const order: string[] = [];
  const map = new Map<string, { key: string; label: string; items: EntryExamGrammarItem[] }>();
  for (const item of items) {
    const key = item.subsection || "tenses";
    const label = item.subsectionLabel || ENTRY_EXAM_GRAMMAR_SUBSECTION_LABELS[key] || key;
    if (!map.has(key)) {
      order.push(key);
      map.set(key, { key, label, items: [] });
    }
    map.get(key)!.items.push(item);
  }
  return order.map((k) => map.get(k)!);
}

function formatAnswerValue(val: string | string[]): string {
  if (Array.isArray(val)) {
    return val.filter((v) => v.trim().length > 0).join(" / ");
  }
  return val || "";
}

/**
 * 4-Part Proctored IELTS Entry Exam Runner (Fundamental -> IELTS):
 * - Part A: Writing Task 1 Translation (15 UZ -> EN sentences, 30 marks)
 * - Part B: Writing Task 2 Translation (15 UZ -> EN essay sentences, 30 marks)
 * - Part C: Grammar (40 marks across 8 grouped sub-sections, including multi-gap items)
 * - Part D: Reading Comprehension (Passage + TRUE / FALSE / NOT GIVEN, 5 marks)
 * - Zero hints during active exam, strict fullscreen lockdown anti-cheat,
 *   Question Navigator palette, and full filterable Results review.
 */
export function EntryExamRunner({
  spec,
  examId = null,
  disableRemoteEval = false,
  autoStart = false,
  maxViolations = 5,
  previewMode = false,
  liveRoomId = null,
  liveRoomPin = null,
  onExamActiveChange,
}: EntryExamRunnerProps) {
  const t = useTranslations("generalEnglish");
  const tSync = useTranslations("examSync");
  const tLocker = useTranslations("mock.locker");
  const maxScores = React.useMemo(() => computeEntryExamMaxScores(spec), [spec]);
  const grammarGroups = React.useMemo(() => groupGrammarBySubsection(spec.parts.partC), [spec.parts.partC]);

  const draftKey = `entry:${examId || "preview"}`;
  const [initialDraft] = React.useState(() => loadExamDraft(draftKey));

  const [started, setStarted] = React.useState(autoStart);
  const [activePart, setActivePart] = React.useState<EntryPartKey>(() =>
    isEntryPartKey(initialDraft?.position?.partId) ? initialDraft.position.partId : "partA",
  );
  const [answers, setAnswers] = React.useState<Record<string, string>>(() => initialDraft?.answers ?? {});
  const answersRef = React.useRef(answers);
  React.useEffect(() => {
    answersRef.current = answers;
  }, [answers]);
  const [violations, setViolations] = React.useState<Array<{ event: string; at: string }>>([]);
  const violationsRef = React.useRef<Array<{ event: string; at: string }>>([]);
  const [autoSubmittedByViolations, setAutoSubmittedByViolations] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [result, setResult] = React.useState<EntryExamAttemptResult | null>(null);
  const defaultSeconds = (spec.durationMinutes || 60) * 60;
  const [timerInitialSeconds, setTimerInitialSeconds] = React.useState<number>(() =>
    typeof initialDraft?.secondsLeft === "number" && initialDraft.secondsLeft > 0
      ? initialDraft.secondsLeft
      : defaultSeconds,
  );
  const [timerKey, setTimerKey] = React.useState(0);
  const [sessionId, setSessionId] = React.useState(() => `entry-exam-${Date.now()}`);
  const [navOpen, setNavOpen] = React.useState(true);
  const [focusedQuestionId, setFocusedQuestionId] = React.useState<string | null>(null);

  const isExamActive = started && !result;

  React.useEffect(() => {
    onExamActiveChange?.(isExamActive);
  }, [isExamActive, onExamActiveChange]);

  const draftSync = useExamDraftSync({
    scopeKey: draftKey,
    enabled: isExamActive,
  });

  const updateAnswer = React.useCallback(
    (qid: string, value: string) => {
      setAnswers((prev) => {
        const next = { ...prev, [qid]: value };
        answersRef.current = next;
        draftSync.persistAnswers(next);
        return next;
      });
    },
    [draftSync],
  );

  const selectPart = React.useCallback(
    (part: EntryPartKey) => {
      setActivePart(part);
      draftSync.persistPosition({ partId: part });
    },
    [draftSync],
  );

  const totalItems =
    spec.parts.partA.length +
    spec.parts.partB.length +
    spec.parts.partC.length +
    spec.parts.partD.questions.length;

  const isGrammarAnswered = React.useCallback(
    (q: EntryExamGrammarItem) => {
      if (q.kind === "multi_gap" && q.gaps?.length) {
        return q.gaps.every((g) => (answers[g.id] ?? "").trim().length > 0);
      }
      return (answers[q.id] ?? "").trim().length > 0;
    },
    [answers],
  );

  const answeredCount = React.useMemo(() => {
    let count = 0;
    for (const q of spec.parts.partA) {
      if ((answers[q.id] ?? "").trim()) count += 1;
    }
    for (const q of spec.parts.partB) {
      if ((answers[q.id] ?? "").trim()) count += 1;
    }
    for (const q of spec.parts.partC) {
      if (isGrammarAnswered(q)) count += 1;
    }
    for (const q of spec.parts.partD.questions) {
      if ((answers[q.id] ?? "").trim()) count += 1;
    }
    return count;
  }, [spec, answers, isGrammarAnswered]);

  // Global 1..N numbering map for consistent card numbers & Question Navigator
  const { navigatorSections, globalNumberById } = React.useMemo(() => {
    let num = 1;
    const map = new Map<string, number>();
    const partAItems = spec.parts.partA.map((q) => {
      const n = num++;
      map.set(q.id, n);
      return { id: q.id, globalNumber: n, answered: (answers[q.id] ?? "").trim().length > 0 };
    });
    const partBItems = spec.parts.partB.map((q) => {
      const n = num++;
      map.set(q.id, n);
      return { id: q.id, globalNumber: n, answered: (answers[q.id] ?? "").trim().length > 0 };
    });
    const partCItems: NavigatorSection["items"] = [];
    for (const group of grammarGroups) {
      for (const q of group.items) {
        const n = num++;
        map.set(q.id, n);
        partCItems.push({ id: q.id, globalNumber: n, answered: isGrammarAnswered(q) });
      }
    }
    const partDItems = spec.parts.partD.questions.map((q) => {
      const n = num++;
      map.set(q.id, n);
      return { id: q.id, globalNumber: n, answered: (answers[q.id] ?? "").trim().length > 0 };
    });
    const sections: NavigatorSection[] = [
      { id: "partA", label: t("entryPartA"), items: partAItems },
      { id: "partB", label: t("entryPartB"), items: partBItems },
      { id: "partC", label: t("entryPartC"), items: partCItems },
      { id: "partD", label: t("entryPartD"), items: partDItems },
    ];
    return { navigatorSections: sections, globalNumberById: map };
  }, [spec, grammarGroups, answers, isGrammarAnswered, t]);

  const handleJumpToQuestion = React.useCallback(
    (partId: string, questionId: string) => {
      if (isEntryPartKey(partId)) {
        selectPart(partId);
      }
      setFocusedQuestionId(questionId);
      window.setTimeout(() => {
        const el = document.getElementById(`entry-q-${questionId}`);
        if (el && typeof el.scrollIntoView === "function") {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }, 0);
    },
    [selectPart],
  );

  // Poll every 4s while background AI grading runs, then gently every 12s (+ focus) until teacher finalizes
  React.useEffect(() => {
    const targetExamId = result?.examId || examId;
    const targetAttemptId = result?.attemptId;
    if (disableRemoteEval || !targetAttemptId || !targetExamId) return;
    const isPendingAi = result?.gradingStatus === "PENDING" || result?.gradingStatus === "PROCESSING";
    if (!isPendingAi && result?.reviewStatus === "finalized") return;

    const syncAttempt = () => {
      if (!isPendingAi && typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void api
        .get<EntryExamAttemptResult>(
          `/exams/${encodeURIComponent(targetExamId)}/attempts/${encodeURIComponent(targetAttemptId)}`,
        )
        .then((fresh) => {
          if (fresh && fresh.attemptId) setResult(fresh);
        })
        .catch(() => {});
    };

    const id = window.setInterval(syncAttempt, isPendingAi ? 4000 : 12_000);
    window.addEventListener("focus", syncAttempt);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("focus", syncAttempt);
    };
  }, [disableRemoteEval, examId, result?.attemptId, result?.examId, result?.gradingStatus, result?.reviewStatus]);

  const submittingRef = React.useRef(false);
  const handleSubmit = React.useCallback(
    async (forceAutoSubmit = false) => {
      if (submittingRef.current) return;
      if (
        !forceAutoSubmit &&
        !disableRemoteEval &&
        examId &&
        typeof navigator !== "undefined" &&
        navigator.onLine === false
      ) {
        if (typeof toast.warning === "function") {
          toast.warning(tSync("offlineSubmitQueued"));
        }
        return;
      }
      submittingRef.current = true;
      setSubmitting(true);
      try {
        await draftSync.flushPending();
        const latestAnswers = answersRef.current;
        const latestViolations = violationsRef.current;
        if (!disableRemoteEval && examId) {
          const submitted = await api.post<EntryExamAttemptResult>(
            `/exams/${encodeURIComponent(examId)}/entry-submit`,
            {
              answers: latestAnswers,
              violations: latestViolations.map((v) => v.event),
              ...(liveRoomId ? { roomId: liveRoomId } : {}),
              ...(liveRoomPin ? { roomPin: liveRoomPin } : {}),
            },
          );
          if (submitted) {
            draftSync.clearDraft();
            setResult(submitted);
            return;
          }
        }
        // Local preview fallback when examId is not persisted
        draftSync.clearDraft();
        setResult({
          examTitle: spec.title,
          status: "completed",
          gradingStatus: "COMPLETED",
          passingScorePercent: spec.passingScorePercent || 70,
          partAScore: 0,
          partAMax: maxScores.partA,
          partBScore: 0,
          partBMax: maxScores.partB,
          partCScore: 0,
          partCMax: maxScores.partC,
          partDScore: 0,
          partDMax: maxScores.partD,
          totalScore: 0,
          maxScore: maxScores.total,
          percent: 0,
          passed: false,
          violationsCount: latestViolations.length,
          parts: {
            partA: { score: 0, maxScore: maxScores.partA, items: [] },
            partB: { score: 0, maxScore: maxScores.partB, items: [] },
            partC: { score: 0, maxScore: maxScores.partC, items: [] },
            partD: { score: 0, maxScore: maxScores.partD, items: [] },
          },
        });
      } catch (e) {
        // Never wipe the student's local draft or fabricate a fake 0/maxScore result on network failure.
        // Keep the draft intact so the student can immediately retry submission once connectivity resumes.
        toast.error(e instanceof ApiError ? e.message : t("examLoadFailed"));
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
    },
    [disableRemoteEval, draftSync, examId, liveRoomId, liveRoomPin, maxScores, spec.passingScorePercent, spec.title, t, tSync],
  );

  React.useEffect(() => {
    if (previewMode || disableRemoteEval || !isExamActive || !liveRoomId) return;
    void api
      .post(`/mock/live-rooms/${encodeURIComponent(liveRoomId)}/progress`, {
        currentSkill: activePart,
        answeredCount,
        status: "in_progress",
      })
      .catch(() => {});
  }, [previewMode, disableRemoteEval, isExamActive, liveRoomId, activePart, answeredCount]);

  const handleViolation = React.useCallback(
    (event: string) => {
      if (previewMode) return;
      const nextEntry = { event, at: new Date().toISOString() };
      const nextList = [...violationsRef.current, nextEntry];
      violationsRef.current = nextList;
      const nextCount = nextList.length;
      setViolations(nextList);

      const exceeded = maxViolations > 0 && nextCount >= maxViolations;
      if (exceeded) {
        if (typeof window !== "undefined") {
          window.getSelection?.()?.removeAllRanges?.();
        }
        setAutoSubmittedByViolations(true);
      }

      if (typeof toast.warning === "function") {
        toast.warning(t("violationToast", { count: nextCount, max: maxViolations }));
      } else if (typeof toast.info === "function") {
        toast.info(t("violationToast", { count: nextCount, max: maxViolations }));
      }

      if (!disableRemoteEval) {
        void api
          .post(
            "/general-english/violation",
            {
              examId: examId || undefined,
              examTitle: spec.title,
              event,
              count: nextCount,
              maxViolations,
              autoSubmitted: exceeded,
              ...(liveRoomId ? { roomId: liveRoomId } : {}),
              ...(liveRoomPin ? { roomPin: liveRoomPin } : {}),
            },
            { keepalive: true },
          )
          .catch(() => {});
      }

      if (exceeded) {
        void handleSubmit(true);
      }
    },
    [previewMode, disableRemoteEval, examId, spec.title, maxViolations, liveRoomId, liveRoomPin, handleSubmit, t],
  );

  const handleNavigationBlocked = React.useCallback(() => {
    if (typeof toast.warning === "function") {
      toast.warning(tLocker("navigationBlockedNotice"));
    } else if (typeof toast.info === "function") {
      toast.info(tLocker("navigationBlockedNotice"));
    }
  }, [tLocker]);

  const handleSubmitAppeal = React.useCallback(
    async (itemId: string, note: string, partKey: string) => {
      const targetExamId = result?.examId || examId;
      const targetAttemptId = result?.attemptId;
      if (!targetExamId || !targetAttemptId) {
        throw new Error("Missing exam attempt identifier");
      }
      const updated = await api.post<EntryExamAttemptResult>(
        `/exams/${encodeURIComponent(targetExamId)}/attempts/${encodeURIComponent(targetAttemptId)}/appeals`,
        { itemId, note, part: partKey },
      );
      if (updated && updated.attemptId) {
        setResult(updated);
      } else {
        setResult((prev) =>
          prev ? { ...prev, reviewStatus: "appeal_pending" } : prev,
        );
      }
    },
    [examId, result?.attemptId, result?.examId],
  );

  const handleStart = () => {
    if (!previewMode) requestDocumentFullscreenSafe();
    draftSync.clearDraft();
    setSessionId(`entry-exam-${Date.now()}`);
    violationsRef.current = [];
    setAnswers({});
    answersRef.current = {};
    setViolations([]);
    setAutoSubmittedByViolations(false);
    setResult(null);
    setActivePart("partA");
    setFocusedQuestionId(null);
    setTimerInitialSeconds((spec.durationMinutes || 60) * 60);
    setTimerKey((k) => k + 1);
    setStarted(true);
  };

  const partOrder: EntryPartKey[] = ["partA", "partB", "partC", "partD"];
  const partIdx = partOrder.indexOf(activePart);

  if (!started) {
    return (
      <Card className="space-y-4 p-5" data-testid="entry-exam-intro">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="brand">{t("entryExamBadge")}</Badge>
              <Badge variant="outline">{spec.targetLevel}</Badge>
              <Badge variant="info">
                {t("entryPassingThreshold", { percent: spec.passingScorePercent || 70 })}
              </Badge>
            </div>
            <h2 className="mt-2 text-lg font-bold text-fg">{spec.title}</h2>
            {spec.description && <p className="mt-1 text-sm text-fg-muted">{spec.description}</p>}
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-bg-subtle px-3 py-1 text-xs font-semibold tabular-nums text-fg-muted">
            <Clock className="size-3.5" aria-hidden />
            {t("examDuration", { minutes: spec.durationMinutes || 60 })}
          </span>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-field border border-border bg-bg-subtle p-3">
            <p className="text-xs font-semibold text-fg-muted">{t("entryPartA")}</p>
            <p className="mt-1 text-sm font-bold tabular-nums text-fg">
              {spec.parts.partA.length} · /{maxScores.partA}
            </p>
          </div>
          <div className="rounded-field border border-border bg-bg-subtle p-3">
            <p className="text-xs font-semibold text-fg-muted">{t("entryPartB")}</p>
            <p className="mt-1 text-sm font-bold tabular-nums text-fg">
              {spec.parts.partB.length} · /{maxScores.partB}
            </p>
          </div>
          <div className="rounded-field border border-border bg-bg-subtle p-3">
            <p className="text-xs font-semibold text-fg-muted">{t("entryPartC")}</p>
            <p className="mt-1 text-sm font-bold tabular-nums text-fg">
              {spec.parts.partC.length} · /{maxScores.partC}
            </p>
          </div>
          <div className="rounded-field border border-border bg-bg-subtle p-3">
            <p className="text-xs font-semibold text-fg-muted">{t("entryPartD")}</p>
            <p className="mt-1 text-sm font-bold tabular-nums text-fg">
              {spec.parts.partD.questions.length} · /{maxScores.partD}
            </p>
          </div>
        </div>

        <div className="flex items-start gap-2.5 rounded-field border border-warning-border bg-warning-bg p-3 text-xs text-warning">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>{t("examProctorStrictNotice", { max: maxViolations })}</p>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" onClick={handleStart} data-testid="entry-start-exam-btn">
            <Play className="size-4" aria-hidden />
            {t("startProctoredExam")}
          </Button>
        </div>
      </Card>
    );
  }

  if (result) {
    const isPendingAi = result.gradingStatus === "PENDING" || result.gradingStatus === "PROCESSING";
    const isFinalized = result.reviewStatus === "finalized";
    const resolvedExamId = result.examId || examId;
    const resolvedAttemptId = result.attemptId;
    const pdfUrl =
      resolvedExamId && resolvedAttemptId
        ? `/api/backend/exams/${encodeURIComponent(resolvedExamId)}/attempts/${encodeURIComponent(resolvedAttemptId)}/export?format=pdf`
        : undefined;
    const canSubmitAppeal = Boolean(!disableRemoteEval && !isFinalized && resolvedExamId && resolvedAttemptId);

    let reviewNum = 1;
    const reviewItems: ReviewItemViewModel[] = [
      ...(result.parts.partA?.items ?? []).map((item) => ({
        id: item.id,
        number: reviewNum++,
        partKey: "partA",
        partLabel: t("entryPartA"),
        badgeText: "UZ → EN",
        prompt: item.sourceText,
        userAnswer: item.userAnswer,
        modelAnswer: item.modelTranslation,
        status:
          item.verdict === "pending"
            ? ("pending" as const)
            : item.verdict === "unanswered" || !(item.userAnswer ?? "").trim()
              ? ("unanswered" as const)
              : item.verdict,
        scoreText: item.verdict === "pending" ? t("entryPendingShort") : `${item.score}/${item.maxScore}`,
        explanation: item.feedback,
        isTranslation: true,
        errorHighlights: item.errorHighlights,
        gradedBy: item.gradedBy,
        score: item.maxScore > 0 ? item.score / item.maxScore : item.score,
        scorePercent: item.scorePercent,
        appealStatus: item.appealStatus,
        appealNote: item.appealNote,
        teacherComment: item.teacherComment,
        originalScore:
          typeof item.originalScore === "number" && item.maxScore > 0
            ? item.originalScore / item.maxScore
            : item.originalScore,
        originalStatus: item.originalStatus,
      })),
      ...(result.parts.partB?.items ?? []).map((item) => ({
        id: item.id,
        number: reviewNum++,
        partKey: "partB",
        partLabel: t("entryPartB"),
        badgeText: "UZ → EN",
        prompt: item.sourceText,
        userAnswer: item.userAnswer,
        modelAnswer: item.modelTranslation,
        status:
          item.verdict === "pending"
            ? ("pending" as const)
            : item.verdict === "unanswered" || !(item.userAnswer ?? "").trim()
              ? ("unanswered" as const)
              : item.verdict,
        scoreText: item.verdict === "pending" ? t("entryPendingShort") : `${item.score}/${item.maxScore}`,
        explanation: item.feedback,
        isTranslation: true,
        errorHighlights: item.errorHighlights,
        gradedBy: item.gradedBy,
        score: item.maxScore > 0 ? item.score / item.maxScore : item.score,
        scorePercent: item.scorePercent,
        appealStatus: item.appealStatus,
        appealNote: item.appealNote,
        teacherComment: item.teacherComment,
        originalScore:
          typeof item.originalScore === "number" && item.maxScore > 0
            ? item.originalScore / item.maxScore
            : item.originalScore,
        originalStatus: item.originalStatus,
      })),
      ...(result.parts.partC?.items ?? []).map((item) => {
        const formattedUser = formatAnswerValue(item.userAnswer);
        return {
          id: item.id,
          number: reviewNum++,
          partKey: "partC",
          partLabel: t("entryPartC"),
          badgeText: item.kind.replace("_", " ").toUpperCase(),
          topicTag: item.subsectionLabel,
          prompt: item.prompt,
          userAnswer: formattedUser,
          modelAnswer: formatAnswerValue(item.correctAnswer),
          acceptedAnswers: item.acceptedAnswers,
          status: item.isCorrect
            ? ("correct" as const)
            : !formattedUser.trim()
              ? ("unanswered" as const)
              : item.score > 0
                ? ("partial" as const)
                : ("incorrect" as const),
          scoreText: `${item.score}/${item.maxScore}`,
          explanation: item.explanation,
          gradedBy: item.gradedBy,
          score: item.maxScore > 0 ? item.score / item.maxScore : item.score,
          scorePercent: item.scorePercent,
          appealStatus: item.appealStatus,
          appealNote: item.appealNote,
          teacherComment: item.teacherComment,
          originalScore:
            typeof item.originalScore === "number" && item.maxScore > 0
              ? item.originalScore / item.maxScore
              : item.originalScore,
          originalStatus: item.originalStatus,
        };
      }),
      ...(result.parts.partD?.items ?? []).map((item) => ({
        id: item.id,
        number: reviewNum++,
        partKey: "partD",
        partLabel: t("entryPartD"),
        badgeText: item.kind.toUpperCase(),
        prompt: item.prompt,
        userAnswer: item.userAnswer,
        modelAnswer: item.correctAnswer,
        acceptedAnswers: item.acceptedAnswers,
        status: item.isCorrect
          ? ("correct" as const)
          : !(item.userAnswer ?? "").trim()
            ? ("unanswered" as const)
            : ("incorrect" as const),
        scoreText: `${item.score}/${item.maxScore}`,
        explanation: item.explanation,
        gradedBy: item.gradedBy,
        score: item.maxScore > 0 ? item.score / item.maxScore : item.score,
        scorePercent: item.scorePercent,
        appealStatus: item.appealStatus,
        appealNote: item.appealNote,
        teacherComment: item.teacherComment,
        originalScore:
          typeof item.originalScore === "number" && item.maxScore > 0
            ? item.originalScore / item.maxScore
            : item.originalScore,
        originalStatus: item.originalStatus,
      })),
    ];

    const reviewParts = [
      { key: "partA", label: t("entryPartA") },
      { key: "partB", label: t("entryPartB") },
      { key: "partC", label: t("entryPartC") },
      { key: "partD", label: t("entryPartD") },
    ];

    return (
      <div className="space-y-4" data-testid="entry-exam-results">
        {autoSubmittedByViolations && (
          <div
            role="alert"
            data-testid="entry-auto-submitted-banner"
            className="flex select-none items-start gap-2.5 rounded-card border border-danger-border bg-danger-bg p-4 text-sm font-medium text-danger selection:bg-danger/15 selection:text-danger"
          >
            <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span className="bg-transparent text-danger">
              {t("autoSubmittedByViolations", { count: Math.max(result.violationsCount, maxViolations), max: maxViolations })}
            </span>
          </div>
        )}

        <Card className={cn("space-y-4 p-5", result.passed ? "border-brand/45 bg-surface" : "border-border bg-surface")}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-4">
              <CircularProgressRing
                value={result.percent}
                size={68}
                strokeWidth={5.5}
                tone={isPendingAi ? "brand" : result.passed ? "success" : "danger"}
                ariaLabel={result.examTitle}
                label={<span className="text-sm font-extrabold">{Math.round(result.percent)}%</span>}
              />
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{result.examTitle}</p>
                <div className="mt-2 flex flex-wrap items-center gap-2.5">
                  {isPendingAi ? (
                    <Badge variant="info" className="gap-1.5 text-xs font-bold">
                      <Loader2 className="size-3.5 animate-spin" aria-hidden />
                      {t("entryAiGradingInProgress")}
                    </Badge>
                  ) : (
                    <Badge
                      variant={result.passed ? "success" : "danger"}
                      data-testid="entry-pass-fail-badge"
                      className="gap-1 text-xs font-bold"
                    >
                      <Award className="size-3.5" aria-hidden />
                      {result.passed ? t("entryPassed") : t("entryFailed")}
                    </Badge>
                  )}
                  <Badge variant="outline" className="font-mono tabular-nums">
                    <AnimatedNumber value={result.totalScore} />/{result.maxScore} ({result.percent}%)
                  </Badge>
                  <span className="text-xs text-fg-muted">
                    {t("entryPassingThreshold", { percent: result.passingScorePercent })}
                  </span>
                </div>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setStarted(false);
                setResult(null);
                setAutoSubmittedByViolations(false);
              }}
              className="active:scale-[0.98]"
            >
              <RotateCcw className="size-3.5" aria-hidden />
              {t("retakeExam")}
            </Button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {(
              [
                { key: "partA", label: t("entryPartA"), score: result.partAScore, max: result.partAMax },
                { key: "partB", label: t("entryPartB"), score: result.partBScore, max: result.partBMax },
                { key: "partC", label: t("entryPartC"), score: result.partCScore, max: result.partCMax },
                { key: "partD", label: t("entryPartD"), score: result.partDScore, max: result.partDMax },
              ] as const
            ).map(({ key, label, score, max }) => {
              const pct = max > 0 ? Math.min(100, Math.round((score / max) * 100)) : 0;
              return (
                <div key={key} className="rounded-field border border-border bg-bg-subtle p-3">
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold text-fg-muted">
                    <span>{label}</span>
                    <span className="font-mono tabular-nums text-fg">
                      <AnimatedNumber value={pct} suffix="%" />
                    </span>
                  </div>
                  <p className="mt-1 font-mono text-base font-bold tabular-nums text-fg">
                    {score}/{max}
                  </p>
                  <AnimatedProgressBar value={pct} tone="auto" className="mt-2 h-1.5 bg-border" />
                </div>
              );
            })}
          </div>

          <div className="flex items-center gap-2 text-xs text-fg-muted" data-testid="entry-result-integrity">
            {result.violationsCount === 0 ? (
              <ShieldCheck className="size-4 text-success" aria-hidden />
            ) : (
              <AlertTriangle className="size-4 text-warning" aria-hidden />
            )}
            <span>{t("violationsLogged", { count: result.violationsCount })}</span>
          </div>
        </Card>

        {/* Full Filterable Review: All / Incorrect / Correct across Part A, Part B, Part C Grammar, Part D Reading */}
        <ExamResultsReview
          items={reviewItems}
          parts={reviewParts}
          testIdPrefix="entry"
          finalized={isFinalized}
          pdfUrl={pdfUrl}
          onAppeal={canSubmitAppeal ? handleSubmitAppeal : undefined}
        />
      </div>
    );
  }

  const highViolationRisk = violations.length >= Math.max(1, maxViolations - 1);

  return (
    <ExamLocker
      active={isExamActive && !previewMode}
      clientLockdown={!previewMode}
      maxViolations={maxViolations}
      violationCount={violations.length}
      onMaxViolations={() => {
        if (previewMode) return;
        if (typeof window !== "undefined") {
          window.getSelection?.()?.removeAllRanges?.();
        }
        setAutoSubmittedByViolations(true);
        void handleSubmit(true);
      }}
      onNavigationBlocked={handleNavigationBlocked}
      attemptId={sessionId}
      currentSkill={activePart}
      onAnomaly={handleViolation}
    >
      <div
        data-testid="entry-proctored-exam"
        className="flex min-h-[calc(100dvh-4rem)] flex-col rounded-card border border-border bg-surface"
      >
        {/* Sticky Proctored Header + Progress + Part Stepper */}
        <div className="sticky top-0 z-30 rounded-t-card bg-surface/95 shadow-xs backdrop-blur-sm">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <Badge variant={previewMode ? "info" : "brand"} size="sm">
                {previewMode ? t("staffPreviewBadge") : t("entryExamBadge")}
              </Badge>
              <h2 className="truncate text-sm font-bold text-fg">{spec.title}</h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!previewMode && (
                <>
                  <ExamSyncPill
                    status={draftSync.status}
                    onRetry={() => void draftSync.flushPending()}
                  />
                  <span
                    data-testid="entry-violation-count"
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold tabular-nums",
                      highViolationRisk
                        ? "border-danger-border bg-danger-bg text-danger"
                        : violations.length > 0
                          ? "border-warning-border bg-warning-bg text-warning"
                          : "border-border bg-bg-subtle text-fg-muted",
                    )}
                  >
                    <ShieldAlert className="size-3.5" aria-hidden />
                    {t("violationsFraction", { count: violations.length, max: maxViolations })}
                  </span>
                </>
              )}
              <IsolatedCountdownTimer
                key={timerKey}
                active={isExamActive && !previewMode}
                initialSeconds={timerInitialSeconds}
                testId="entry-exam-timer"
                onExpire={() => {
                  if (!previewMode) void handleSubmit(true);
                }}
                onSnapshot={draftSync.persistTimerSnapshot}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setNavOpen((prev) => !prev)}
                aria-expanded={navOpen}
                data-testid="entry-nav-toggle"
              >
                <Grid2X2 className="size-3.5" aria-hidden />
                <span className="hidden sm:inline">{t("toggleNavigator")}</span>
              </Button>
              <Button type="button" size="sm" loading={submitting} onClick={() => void handleSubmit()} data-testid="entry-submit-exam-btn">
                {submitting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Send className="size-3.5" aria-hidden />}
                {t("submitExam")}
              </Button>
            </div>
          </header>

          <ExamProgressBar answered={answeredCount} total={totalItems} className="lg:mx-0" />

          <div role="tablist" aria-label={spec.title} className="flex flex-wrap gap-1.5 border-b border-border bg-bg-subtle px-4 py-2">
            {(
              [
                { id: "partA", label: t("entryPartA"), icon: Languages, count: spec.parts.partA.length },
                { id: "partB", label: t("entryPartB"), icon: Languages, count: spec.parts.partB.length },
                { id: "partC", label: t("entryPartC"), icon: PenLine, count: spec.parts.partC.length },
                { id: "partD", label: t("entryPartD"), icon: BookOpenText, count: spec.parts.partD.questions.length },
              ] as const
            ).map(({ id, label, icon: Icon, count }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={activePart === id}
                data-testid={`entry-tab-${id}`}
                onClick={() => selectPart(id)}
                className={cn(
                  "inline-flex min-h-9 items-center gap-1.5 rounded-field px-3 text-xs font-semibold transition-colors sm:text-sm",
                  activePart === id ? "bg-brand text-brand-fg shadow-xs" : "bg-surface text-fg-muted hover:text-fg",
                )}
              >
                <Icon className="size-3.5 shrink-0" aria-hidden />
                <span>{label}</span>
                <span className="rounded-full bg-bg-subtle/30 px-1.5 text-[11px] tabular-nums">{count}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Body + Collapsible Question Navigator Palette */}
        <div className="flex min-h-0 flex-1 flex-col-reverse lg:flex-row">
          <div className="min-h-0 flex-1 overflow-y-auto p-4 pb-10 sm:p-5 scroll-pt-36 scrollbar-thin">
            {(activePart === "partA" || activePart === "partB") && (
              <div className="space-y-4" data-testid={`entry-section-${activePart}`}>
                {spec.parts[activePart].map((q, idx) => {
                  const globalNum = globalNumberById.get(q.id) ?? idx + 1;
                  const isFocused = focusedQuestionId === q.id;
                  return (
                    <div
                      key={q.id}
                      id={`entry-q-${q.id}`}
                      className={cn(
                        "scroll-mt-36 space-y-2 rounded-field border bg-bg-subtle/40 p-4 transition-shadow",
                        isFocused ? "border-brand ring-2 ring-brand/30" : "border-border",
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold uppercase tracking-wide text-fg-muted">
                          #{globalNum} · {t("translateUzToEn")}
                        </span>
                        <Badge variant="outline" size="sm">{q.maxScore}m</Badge>
                      </div>
                      <p className="text-base font-semibold text-fg">{q.sourceText}</p>
                      <Textarea
                        value={answers[q.id] ?? ""}
                        onChange={(e) => updateAnswer(q.id, e.target.value)}
                        placeholder={t("translationEnPlaceholder")}
                        data-testid={`entry-tr-input-${q.id}`}
                        rows={2}
                        className="bg-surface text-sm"
                      />
                    </div>
                  );
                })}
              </div>
            )}

            {activePart === "partC" && (
              <div className="space-y-6" data-testid="entry-section-partC">
                {grammarGroups.map((group) => (
                  <section key={group.key} className="space-y-3">
                    <div className="flex items-center justify-between border-b border-border pb-1.5">
                      <h3 className="text-sm font-bold text-fg">{group.label}</h3>
                      <Badge variant="neutral" size="sm">{group.items.length}</Badge>
                    </div>
                    {group.items.map((q, idx) => {
                      const val = answers[q.id] ?? "";
                      const globalNum = globalNumberById.get(q.id) ?? idx + 1;
                      const isFocused = focusedQuestionId === q.id;
                      return (
                        <div
                          key={q.id}
                          id={`entry-q-${q.id}`}
                          className={cn(
                            "scroll-mt-36 space-y-2.5 rounded-field border bg-bg-subtle/40 p-4 transition-shadow",
                            isFocused ? "border-brand ring-2 ring-brand/30" : "border-border",
                          )}
                        >
                          <p className="text-sm font-medium text-fg">
                            <span className="mr-1.5 font-bold tabular-nums text-fg-muted">{globalNum}.</span>
                            {q.prompt}
                          </p>
                          {q.kind === "multi_gap" && q.gaps?.length ? (
                            <div className="grid gap-2 sm:grid-cols-2">
                              {q.gaps.map((g, gIdx) => (
                                <label key={g.id} className="grid gap-1 text-xs font-medium text-fg-muted">
                                  <span>{g.label || `Gap ${gIdx + 1}`}</span>
                                  <Input
                                    value={answers[g.id] ?? ""}
                                    onChange={(e) => updateAnswer(g.id, e.target.value)}
                                    placeholder={t("gapPlaceholder")}
                                    className="bg-surface text-sm"
                                  />
                                </label>
                              ))}
                            </div>
                          ) : q.kind === "mcq" && q.options ? (
                            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={q.prompt}>
                              {q.options.map((opt, optIdx) => {
                                const selected = val === opt;
                                const letter = String.fromCharCode(65 + optIdx);
                                return (
                                  <button
                                    key={opt}
                                    type="button"
                                    role="radio"
                                    aria-checked={selected}
                                    onClick={() => updateAnswer(q.id, opt)}
                                    className={cn(
                                      "flex min-h-10 items-center gap-2 rounded-field border px-3 py-2 text-left text-sm font-medium transition-colors",
                                      selected ? "border-brand bg-brand text-brand-fg" : "border-border bg-surface text-fg hover:border-brand/60",
                                    )}
                                  >
                                    <span className="font-bold">{letter}.</span>
                                    <span>{opt}</span>
                                  </button>
                                );
                              })}
                            </div>
                          ) : (
                            <Input
                              value={val}
                              onChange={(e) => updateAnswer(q.id, e.target.value)}
                              placeholder={t("gapPlaceholder")}
                              className="max-w-xl bg-surface text-sm"
                            />
                          )}
                        </div>
                      );
                    })}
                  </section>
                ))}
              </div>
            )}

            {activePart === "partD" && (
              <div className="grid gap-4 lg:grid-cols-2" data-testid="entry-section-partD">
                <div className="space-y-3 rounded-field border border-border bg-bg-subtle/40 p-4">
                  <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
                    <h3 className="text-base font-bold text-fg">{spec.parts.partD.title}</h3>
                    {spec.parts.partD.level && <Badge variant="brand">{spec.parts.partD.level}</Badge>}
                  </div>
                  <p className="whitespace-pre-line text-sm leading-relaxed text-fg sm:text-[15px]">
                    {spec.parts.partD.passage}
                  </p>
                </div>
                <div className="space-y-3">
                  {spec.parts.partD.questions.map((q, idx) => {
                    const val = answers[q.id] ?? "";
                    const opts = q.options ?? (q.kind === "tfng" ? ["TRUE", "FALSE", "NOT GIVEN"] : null);
                    const globalNum = globalNumberById.get(q.id) ?? idx + 1;
                    const isFocused = focusedQuestionId === q.id;
                    return (
                      <div
                        key={q.id}
                        id={`entry-q-${q.id}`}
                        className={cn(
                          "scroll-mt-36 space-y-2.5 rounded-field border bg-bg-subtle/40 p-4 transition-shadow",
                          isFocused ? "border-brand ring-2 ring-brand/30" : "border-border",
                        )}
                      >
                        <p className="text-sm font-medium text-fg">
                          <span className="mr-1.5 font-bold tabular-nums text-fg-muted">{globalNum}.</span>
                          {q.prompt}
                        </p>
                        {opts ? (
                          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={q.prompt}>
                            {opts.map((opt) => {
                              const selected = val === opt;
                              return (
                                <button
                                  key={opt}
                                  type="button"
                                  role="radio"
                                  aria-checked={selected}
                                  onClick={() => updateAnswer(q.id, opt)}
                                  className={cn(
                                    "inline-flex min-h-9 items-center gap-1.5 rounded-field border px-3 py-1.5 text-xs font-bold transition-colors",
                                    selected ? "border-brand bg-brand text-brand-fg" : "border-border bg-surface text-fg hover:border-brand/60",
                                  )}
                                >
                                  {selected ? <Check className="size-3.5" aria-hidden /> : <X className="hidden" aria-hidden />}
                                  <span>{opt}</span>
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <Input
                            value={val}
                            onChange={(e) => updateAnswer(q.id, e.target.value)}
                            placeholder={t("gapPlaceholder")}
                            className="max-w-xs bg-surface text-sm"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Collapsible Question Navigator Palette (1..75) */}
          <ExamQuestionNavigator
            sections={navigatorSections}
            activePartId={activePart}
            activeQuestionId={focusedQuestionId}
            onJumpToQuestion={handleJumpToQuestion}
            open={navOpen}
            onClose={() => setNavOpen(false)}
            testIdPrefix="entry"
          />
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-4 py-2.5">
          <div>
            {partIdx > 0 && (
              <Button type="button" size="sm" variant="outline" onClick={() => selectPart(partOrder[partIdx - 1])}>
                {t("prevPart")}
              </Button>
            )}
          </div>
          <div>
            {partIdx < partOrder.length - 1 ? (
              <Button type="button" size="sm" onClick={() => selectPart(partOrder[partIdx + 1])}>
                {t("nextPart")}
              </Button>
            ) : (
              <Button type="button" size="sm" loading={submitting} onClick={() => void handleSubmit()}>
                <CheckCircle2 className="size-4" aria-hidden />
                {t("submitExam")}
              </Button>
            )}
          </div>
        </footer>
      </div>
    </ExamLocker>
  );
}
