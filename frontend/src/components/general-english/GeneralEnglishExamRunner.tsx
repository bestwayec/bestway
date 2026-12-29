"use client";

import * as React from "react";
import {
  AlertTriangle,
  Award,
  BookOpenText,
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
} from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { ExamLocker } from "@/components/mock/exam-locker";
import { ExamProgressBar } from "@/components/mock/exam-response-progress";
import { ExamSyncPill } from "@/components/mock/exam-sync-pill";
import { IsolatedCountdownTimer } from "@/components/mock/isolated-exam-timer";
import { clearExamDraft, loadExamDraft, saveExamDraftAnswers, useExamDraftSync } from "@/lib/exam-draft-sync";
import { api } from "@/lib/api-client";
import {
  DEFAULT_GENERAL_ENGLISH_EXAM,
  evaluateGeneralEnglishExamLocal,
  type GeExamEvaluationResult,
  type GeneralEnglishExamSpec,
  type GeStoredExam,
} from "@/lib/general-english-checker";
import { isEntryExamSpec, type EntryExamSpec } from "@/lib/entry-exam";
import { EntryExamRunner } from "./EntryExamRunner";
import { ExamQuestionNavigator, type NavigatorSection } from "./ExamQuestionNavigator";
import { ExamResultsReview, type ReviewItemViewModel } from "./ExamResultsReview";
import { AnimatedNumber, AnimatedProgressBar, CircularProgressRing } from "@/components/motion";
import { cn } from "@/lib/utils";

type GeExamPart = "grammar" | "reading" | "writing";

export const DEFAULT_MAX_VIOLATIONS = 5;

export interface GeneralEnglishExamRunnerProps {
  /** Optional custom or imported exam spec (defaults to built-in 3-part A1–C1 exam). */
  examSpec?: GeneralEnglishExamSpec | EntryExamSpec;
  examId?: string | null;
  /** Authenticated user ID used to isolate localStorage autosave drafts per user + exam. */
  userId?: string | null;
  /** Available imported General English exams fetched from backend. */
  availableExams?: GeStoredExam[];
  /** Disable network evaluation (useful for deterministic unit tests). */
  disableRemoteEval?: boolean;
  /** Start directly in active exam mode (useful for tests or direct exam launches). */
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

function isGeExamPart(val: unknown): val is GeExamPart {
  return val === "grammar" || val === "reading" || val === "writing";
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

/**
 * 3-Part Proctored General English Exam Runner (A1–C1 + IELTS Readiness)
 * and 4-Part IELTS Entry Exam dispatcher with strict fullscreen lockdown,
 * zero hints, Question Navigator palette, and full filterable Results review.
 */
export function GeneralEnglishExamRunner({
  examSpec: initialSpec,
  examId: initialExamId = null,
  userId = null,
  availableExams = [],
  disableRemoteEval = false,
  autoStart = false,
  maxViolations = DEFAULT_MAX_VIOLATIONS,
  previewMode = false,
  liveRoomId = null,
  liveRoomPin = null,
  onExamActiveChange,
}: GeneralEnglishExamRunnerProps) {
  const t = useTranslations("generalEnglish");
  const tLocker = useTranslations("mock.locker");
  const [pickedExamId, setPickedExamId] = React.useState<string | null | undefined>(undefined);
  const selectedExamId = pickedExamId === undefined ? initialExamId : pickedExamId;
  const setSelectedExamId = React.useCallback((next: string | null) => {
    setPickedExamId(next);
  }, []);
  const selectedStored = availableExams.find((e) => e.id === selectedExamId) ?? null;
  const rawSpec = selectedStored?.examSpec ?? initialSpec ?? DEFAULT_GENERAL_ENGLISH_EXAM;
  const isEntry = isEntryExamSpec(rawSpec);
  const spec = isEntry ? DEFAULT_GENERAL_ENGLISH_EXAM : rawSpec;

  const legacyDraftKey = `ge:${selectedExamId || "default"}`;
  const draftKey = userId ? `${legacyDraftKey}:${userId}` : legacyDraftKey;
  const [initialDraft] = React.useState(() => loadExamDraft(draftKey) ?? loadExamDraft(legacyDraftKey));
  const hasRestoredAnswers = Boolean(
    initialDraft && Object.values(initialDraft.answers).some((v) => v.trim().length > 0),
  );
  const [draftRestored, setDraftRestored] = React.useState<boolean>(hasRestoredAnswers);
  const [submitError, setSubmitError] = React.useState<string | null>(null);

  const [started, setStarted] = React.useState(autoStart);
  const [activePart, setActivePart] = React.useState<GeExamPart>(() =>
    isGeExamPart(initialDraft?.position?.partId) ? initialDraft.position.partId : "grammar",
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
  const [result, setResult] = React.useState<GeExamEvaluationResult | null>(null);
  const defaultSeconds = (spec.durationMinutes || 45) * 60;
  const [timerInitialSeconds, setTimerInitialSeconds] = React.useState<number>(() =>
    typeof initialDraft?.secondsLeft === "number" && initialDraft.secondsLeft > 0
      ? initialDraft.secondsLeft
      : defaultSeconds,
  );
  const [timerKey, setTimerKey] = React.useState(0);
  const [sessionId, setSessionId] = React.useState(() => `ge-exam-${Date.now()}`);
  const [navOpen, setNavOpen] = React.useState(true);
  const [focusedQuestionId, setFocusedQuestionId] = React.useState<string | null>(null);

  const isExamActive = started && !result;

  // Hydrate or migrate draft when userId resolves asynchronously after mount.
  const migratedDraftKeyRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!userId || !isExamActive || isEntry) return;
    if (migratedDraftKeyRef.current === draftKey) return;
    migratedDraftKeyRef.current = draftKey;
    const scoped = loadExamDraft(draftKey);
    if (scoped && Object.values(scoped.answers).some((v) => v.trim().length > 0)) {
      if (Object.values(answersRef.current).every((v) => v.trim().length === 0)) {
        setAnswers(scoped.answers);
        answersRef.current = scoped.answers;
        setDraftRestored(true);
      }
    } else if (Object.values(answersRef.current).some((v) => v.trim().length > 0)) {
      saveExamDraftAnswers(draftKey, answersRef.current, { pendingSync: false });
    }
  }, [userId, draftKey, isExamActive, isEntry]);

  React.useEffect(() => {
    if (isEntry) return;
    onExamActiveChange?.(isExamActive);
  }, [isEntry, isExamActive, onExamActiveChange]);

  const draftSync = useExamDraftSync({
    scopeKey: draftKey,
    enabled: isExamActive && !isEntry,
  });

  const draftClearedRef = React.useRef(false);
  const handleTimerSnapshot = React.useCallback(
    (secondsLeft: number) => {
      if (draftClearedRef.current) return;
      draftSync.persistTimerSnapshot(secondsLeft);
    },
    [draftSync],
  );
  const clearAllDrafts = React.useCallback(() => {
    draftClearedRef.current = true;
    draftSync.clearDraft();
    if (draftKey !== legacyDraftKey) clearExamDraft(legacyDraftKey);
  }, [draftKey, draftSync, legacyDraftKey]);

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
    (part: GeExamPart) => {
      setActivePart(part);
      draftSync.persistPosition({ partId: part });
    },
    [draftSync],
  );

  const totalQuestions =
    spec.parts.grammar.length + spec.parts.reading.questions.length + spec.parts.writing.length;
  const answeredCount = React.useMemo(() => {
    const ids = [
      ...spec.parts.grammar.map((q) => q.id),
      ...spec.parts.reading.questions.map((q) => q.id),
      ...spec.parts.writing.map((q) => q.id),
    ];
    return ids.filter((id) => (answers[id] ?? "").trim().length > 0).length;
  }, [spec, answers]);

  const navigatorSections = React.useMemo<NavigatorSection[]>(() => {
    let num = 1;
    const grammarItems = spec.parts.grammar.map((q) => ({
      id: q.id,
      globalNumber: num++,
      answered: (answers[q.id] ?? "").trim().length > 0,
    }));
    const readingItems = spec.parts.reading.questions.map((q) => ({
      id: q.id,
      globalNumber: num++,
      answered: (answers[q.id] ?? "").trim().length > 0,
    }));
    const writingItems = spec.parts.writing.map((q) => ({
      id: q.id,
      globalNumber: num++,
      answered: (answers[q.id] ?? "").trim().length > 0,
    }));
    return [
      { id: "grammar", label: t("partGrammar"), items: grammarItems },
      { id: "reading", label: t("partReading"), items: readingItems },
      { id: "writing", label: t("partWriting"), items: writingItems },
    ];
  }, [spec, answers, t]);

  const handleJumpToQuestion = React.useCallback(
    (partId: string, questionId: string) => {
      if (isGeExamPart(partId)) {
        selectPart(partId);
      }
      setFocusedQuestionId(questionId);
      window.setTimeout(() => {
        const el = document.getElementById(`ge-q-${questionId}`);
        if (el && typeof el.scrollIntoView === "function") {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }, 0);
    },
    [selectPart],
  );

  const submittingRef = React.useRef(false);
  const handleSubmitExam = React.useCallback(async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    // Guarantee the latest answers are persisted to localStorage before network submission.
    saveExamDraftAnswers(draftKey, answersRef.current, { pendingSync: true });
    try {
      await draftSync.flushPending();
      const latestAnswers = answersRef.current;
      const latestViolations = violationsRef.current;
      if (!disableRemoteEval) {
        const remote = await api.post<GeExamEvaluationResult>("/general-english/evaluate-exam", {
          examId: selectedExamId || undefined,
          examSpec: selectedExamId ? undefined : spec,
          answers: latestAnswers,
          violations: latestViolations.map((v) => v.event),
          useAiFallback: true,
          ...(liveRoomId ? { roomId: liveRoomId } : {}),
          ...(liveRoomPin ? { roomPin: liveRoomPin } : {}),
        });
        if (remote && remote.cefrLevel) {
          clearAllDrafts();
          setDraftRestored(false);
          setSubmitError(null);
          setResult(remote);
          return;
        }
        if (selectedExamId) {
          const msg = t("submitFailedGeneric");
          setSubmitError(msg);
          toast.error(msg);
          return;
        }
      }
      clearAllDrafts();
      setResult(evaluateGeneralEnglishExamLocal(spec, latestAnswers, latestViolations.length));
    } catch (err) {
      const hasLocalAnswerKeys =
        spec.parts.grammar.some((g) => Array.isArray(g.correctAnswers) && g.correctAnswers.length > 0) ||
        spec.parts.reading.questions.some((r) => Array.isArray(r.correctAnswers) && r.correctAnswers.length > 0);
      if (disableRemoteEval || !selectedExamId || hasLocalAnswerKeys) {
        clearAllDrafts();
        setResult(evaluateGeneralEnglishExamLocal(spec, answersRef.current, violationsRef.current.length));
      } else {
        // Student spec has answer keys stripped — keep the localStorage draft intact
        // so the student can immediately retry submission without losing any answers.
        const errText = err instanceof Error && err.message ? err.message : "";
        const bannerMsg = errText ? t("submitFailedBanner", { error: errText }) : t("submitFailedGeneric");
        setSubmitError(bannerMsg);
        toast.error(bannerMsg);
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [clearAllDrafts, disableRemoteEval, draftKey, draftSync, liveRoomId, liveRoomPin, selectedExamId, spec, t]);

  React.useEffect(() => {
    if (previewMode || disableRemoteEval || !isExamActive || isEntry || !liveRoomId) return;
    void api
      .post(`/mock/live-rooms/${encodeURIComponent(liveRoomId)}/progress`, {
        currentSkill: activePart,
        answeredCount,
        status: "in_progress",
      })
      .catch(() => {});
  }, [previewMode, disableRemoteEval, isExamActive, isEntry, liveRoomId, activePart, answeredCount]);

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
              examId: selectedExamId || undefined,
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
        void handleSubmitExam();
      }
    },
    [previewMode, disableRemoteEval, selectedExamId, spec.title, maxViolations, liveRoomId, liveRoomPin, handleSubmitExam, t],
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
      const targetExamId = result?.examId || selectedExamId;
      const targetAttemptId = result?.attemptId;
      if (!targetExamId || !targetAttemptId) {
        throw new Error("Missing exam attempt identifier");
      }
      const updated = await api.post<Partial<GeExamEvaluationResult>>(
        `/exams/${encodeURIComponent(targetExamId)}/attempts/${encodeURIComponent(targetAttemptId)}/appeals`,
        { itemId, note, part: partKey },
      );
      setResult((prev) => {
        if (!prev || !updated) return prev;
        return {
          ...prev,
          reviewStatus: updated.reviewStatus ?? "appeal_pending",
          pendingAppealsCount: updated.pendingAppealsCount ?? (prev.pendingAppealsCount ?? 0) + 1,
          parts: updated.parts ?? prev.parts,
        };
      });
    },
    [result?.attemptId, result?.examId, selectedExamId],
  );

  // Sync student final view automatically once a teacher overrides scores or clicks Finish & Finalize.
  React.useEffect(() => {
    const targetExamId = result?.examId || selectedExamId;
    const targetAttemptId = result?.attemptId;
    if (disableRemoteEval || !targetExamId || !targetAttemptId) return;
    if (result?.reviewStatus === "finalized") return;

    const syncAttempt = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void api
        .get<Partial<GeExamEvaluationResult>>(
          `/exams/${encodeURIComponent(targetExamId)}/attempts/${encodeURIComponent(targetAttemptId)}`,
        )
        .then((fresh) => {
          if (!fresh || !fresh.attemptId) return;
          setResult((prev) => {
            if (!prev || prev.attemptId !== fresh.attemptId) return prev;
            return {
              ...prev,
              ...fresh,
              ieltsReadiness: fresh.ieltsReadiness ?? prev.ieltsReadiness,
              parts: fresh.parts ?? prev.parts,
            };
          });
        })
        .catch(() => {});
    };

    const intervalId = window.setInterval(syncAttempt, 12_000);
    window.addEventListener("focus", syncAttempt);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", syncAttempt);
    };
  }, [disableRemoteEval, result?.attemptId, result?.examId, result?.reviewStatus, selectedExamId]);

  const handleStartExam = () => {
    if (!previewMode) requestDocumentFullscreenSafe();
    draftClearedRef.current = false;
    draftSync.clearDraft();
    setSessionId(`ge-exam-${Date.now()}`);
    violationsRef.current = [];
    setAnswers({});
    answersRef.current = {};
    setViolations([]);
    setAutoSubmittedByViolations(false);
    setResult(null);
    setActivePart("grammar");
    setFocusedQuestionId(null);
    setTimerInitialSeconds((spec.durationMinutes || 45) * 60);
    setTimerKey((k) => k + 1);
    setStarted(true);
  };

  if (isEntry) {
    return (
      <div className="space-y-3">
        {availableExams.length > 0 && !started && (
          <div className="space-y-1.5">
            <label htmlFor="ge-exam-select" className="block text-xs font-semibold text-fg-muted">
              {t("selectExamLabel")}
            </label>
            <select
              id="ge-exam-select"
              data-testid="ge-exam-select"
              value={selectedExamId ?? ""}
              onChange={(e) => setSelectedExamId(e.target.value || null)}
              className="min-h-10 w-full rounded-field border border-border bg-surface px-3 text-sm text-fg"
            >
              <option value="">{DEFAULT_GENERAL_ENGLISH_EXAM.title}</option>
              {availableExams.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  {ex.title} ({ex.counts.total})
                </option>
              ))}
            </select>
          </div>
        )}
        <EntryExamRunner
          spec={rawSpec as EntryExamSpec}
          examId={selectedExamId}
          disableRemoteEval={disableRemoteEval}
          autoStart={autoStart}
          maxViolations={maxViolations}
          previewMode={previewMode}
          liveRoomId={liveRoomId}
          liveRoomPin={liveRoomPin}
          onExamActiveChange={onExamActiveChange}
        />
      </div>
    );
  }

  // Pre-exam briefing & exam picker
  if (!started) {
    return (
      <Card className="space-y-4 p-5" data-testid="ge-exam-intro">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="brand">{t("examBadge")}</Badge>
              <Badge variant="outline">{spec.targetLevel || "A1–C1"}</Badge>
            </div>
            <h2 className="mt-2 text-lg font-bold text-fg">{spec.title}</h2>
            {spec.description && <p className="mt-1 text-sm text-fg-muted">{spec.description}</p>}
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-bg-subtle px-3 py-1 text-xs font-semibold tabular-nums text-fg-muted">
            <Clock className="size-3.5" aria-hidden />
            {t("examDuration", { minutes: spec.durationMinutes || 45 })}
          </span>
        </div>

        {availableExams.length > 0 && (
          <div className="space-y-1.5">
            <label htmlFor="ge-exam-select" className="block text-xs font-semibold text-fg-muted">
              {t("selectExamLabel")}
            </label>
            <select
              id="ge-exam-select"
              data-testid="ge-exam-select"
              value={selectedExamId ?? ""}
              onChange={(e) => setSelectedExamId(e.target.value || null)}
              className="min-h-10 w-full rounded-field border border-border bg-surface px-3 text-sm text-fg"
            >
              <option value="">{DEFAULT_GENERAL_ENGLISH_EXAM.title}</option>
              {availableExams.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  {ex.title} ({ex.counts.total})
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-field border border-border bg-bg-subtle p-3">
            <p className="text-xs font-semibold text-fg-muted">{t("partGrammar")}</p>
            <p className="mt-1 text-sm font-bold text-fg tabular-nums">
              {t("partQuestionsCount", { count: spec.parts.grammar.length })}
            </p>
          </div>
          <div className="rounded-field border border-border bg-bg-subtle p-3">
            <p className="text-xs font-semibold text-fg-muted">{t("partReading")}</p>
            <p className="mt-1 text-sm font-bold text-fg tabular-nums">
              {t("partQuestionsCount", { count: spec.parts.reading.questions.length })}
            </p>
          </div>
          <div className="rounded-field border border-border bg-bg-subtle p-3">
            <p className="text-xs font-semibold text-fg-muted">{t("partWriting")}</p>
            <p className="mt-1 text-sm font-bold text-fg tabular-nums">
              {t("partQuestionsCount", { count: spec.parts.writing.length })}
            </p>
          </div>
        </div>

        <div className="flex items-start gap-2.5 rounded-field border border-warning-border bg-warning-bg p-3 text-xs text-warning">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>{t("examProctorStrictNotice", { max: maxViolations })}</p>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" onClick={handleStartExam} data-testid="ge-start-exam-btn">
            <Play className="size-4" aria-hidden />
            {t("startProctoredExam")}
          </Button>
        </div>
      </Card>
    );
  }

  // Results Screen: CEFR Level (A1-C1) + IELTS Readiness Verdict + Full Filterable Review (Grammar + Reading + Translation)
  if (result) {
    const isReady = result.ieltsReadiness.ready;
    const isFinalized = result.reviewStatus === "finalized";
    const resolvedExamId = result.examId || selectedExamId;
    const resolvedAttemptId = result.attemptId;
    const pdfUrl =
      resolvedExamId && resolvedAttemptId
        ? `/api/backend/exams/${encodeURIComponent(resolvedExamId)}/attempts/${encodeURIComponent(resolvedAttemptId)}/export?format=pdf`
        : undefined;
    const canSubmitAppeal = Boolean(!disableRemoteEval && !isFinalized && resolvedExamId && resolvedAttemptId);

    let reviewNum = 1;
    const reviewItems: ReviewItemViewModel[] = [
      ...result.parts.grammar.items.map((item) => ({
        id: item.id,
        number: reviewNum++,
        partKey: "grammar",
        partLabel: t("reviewPartGrammar"),
        badgeText: item.kind.replace("_", " ").toUpperCase(),
        prompt: item.prompt,
        userAnswer: item.userAnswer,
        modelAnswer: item.correctAnswer,
        acceptedAnswers: item.acceptedAnswers,
        status: item.isCorrect
          ? ("correct" as const)
          : item.status === "partial"
            ? ("partial" as const)
            : !(item.userAnswer ?? "").trim()
              ? ("unanswered" as const)
              : ("incorrect" as const),
        explanation: item.explanation,
        gradedBy: item.gradedBy,
        score: item.score,
        scorePercent: item.scorePercent,
        appealStatus: item.appealStatus,
        appealNote: item.appealNote,
        teacherComment: item.teacherComment,
        originalScore: item.originalScore,
        originalStatus: item.originalStatus,
      })),
      ...result.parts.reading.items.map((item) => ({
        id: item.id,
        number: reviewNum++,
        partKey: "reading",
        partLabel: t("reviewPartReading"),
        badgeText: item.kind.replace("_", " ").toUpperCase(),
        prompt: item.prompt,
        userAnswer: item.userAnswer,
        modelAnswer: item.correctAnswer,
        acceptedAnswers: item.acceptedAnswers,
        status: item.isCorrect
          ? ("correct" as const)
          : item.status === "partial"
            ? ("partial" as const)
            : !(item.userAnswer ?? "").trim()
              ? ("unanswered" as const)
              : ("incorrect" as const),
        explanation: item.explanation,
        gradedBy: item.gradedBy,
        score: item.score,
        scorePercent: item.scorePercent,
        appealStatus: item.appealStatus,
        appealNote: item.appealNote,
        teacherComment: item.teacherComment,
        originalScore: item.originalScore,
        originalStatus: item.originalStatus,
      })),
      ...result.parts.writing.items.map((item) => ({
        id: item.id,
        number: reviewNum++,
        partKey: "writing",
        partLabel: t("reviewPartWriting"),
        badgeText: item.direction === "uz_to_en" ? "UZ → EN" : "EN → UZ",
        prompt: item.sourceText,
        userAnswer: item.userAnswer,
        modelAnswer: item.correctAnswer,
        acceptedAnswers: item.acceptedAnswers,
        status: item.isCorrect
          ? ("correct" as const)
          : item.status === "partial"
            ? ("partial" as const)
            : item.status === "unanswered" || !(item.userAnswer ?? "").trim()
              ? ("unanswered" as const)
              : ("incorrect" as const),
        explanation: item.explanation,
        isTranslation: true,
        gradedBy: item.gradedBy,
        score: item.score,
        scorePercent: item.scorePercent,
        appealStatus: item.appealStatus,
        appealNote: item.appealNote,
        teacherComment: item.teacherComment,
        originalScore: item.originalScore,
        originalStatus: item.originalStatus,
      })),
    ];

    const reviewParts = [
      { key: "grammar", label: t("reviewPartGrammar") },
      { key: "reading", label: t("reviewPartReading") },
      { key: "writing", label: t("reviewPartWriting") },
    ];

    return (
      <div className="space-y-4" data-testid="ge-exam-results">
        {autoSubmittedByViolations && (
          <div
            role="alert"
            data-testid="ge-auto-submitted-banner"
            className="flex select-none items-start gap-2.5 rounded-card border border-danger-border bg-danger-bg p-4 text-sm font-medium text-danger selection:bg-danger/15 selection:text-danger"
          >
            <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span className="bg-transparent text-danger">
              {t("autoSubmittedByViolations", { count: Math.max(result.violationsCount, maxViolations), max: maxViolations })}
            </span>
          </div>
        )}

        <Card className={cn("space-y-4 p-5", isReady ? "border-brand/40 bg-surface" : "border-border bg-surface")}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-4">
              <CircularProgressRing
                value={result.percentage}
                size={68}
                strokeWidth={5.5}
                tone="auto"
                ariaLabel={result.examTitle}
                label={<span className="text-sm font-extrabold">{Math.round(result.percentage)}%</span>}
              />
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{result.examTitle}</p>
                <div className="mt-2 flex flex-wrap items-center gap-2.5">
                  <span
                    data-testid="ge-result-cefr"
                    className="inline-flex items-center gap-1.5 rounded-full bg-brand px-3.5 py-1 text-base font-extrabold text-brand-fg tabular-nums"
                  >
                    <Award className="size-4" aria-hidden />
                    CEFR {result.cefrLevel}
                  </span>
                  <Badge
                    variant={isReady ? "success" : "warning"}
                    data-testid="ge-result-verdict"
                    className="text-xs font-bold"
                  >
                    {isReady ? t("verdictReadyForIelts") : t("verdictBuildFoundation")}
                  </Badge>
                  <Badge variant="outline" className="font-mono tabular-nums">
                    <AnimatedNumber value={result.totalScore} />/{result.maxScore} ({result.percentage}%)
                  </Badge>
                </div>
                <p className="mt-2 text-sm text-fg-muted">{result.ieltsReadiness.summary}</p>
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
              data-testid="ge-retake-btn"
              className="active:scale-[0.98]"
            >
              <RotateCcw className="size-3.5" aria-hidden />
              {t("retakeExam")}
            </Button>
          </div>

          {/* Per-part accuracy summary */}
          <div className="grid gap-3 sm:grid-cols-3">
            {(
              [
                { key: "grammar", label: t("partGrammar"), data: result.parts.grammar },
                { key: "reading", label: t("partReading"), data: result.parts.reading },
                { key: "writing", label: t("partWriting"), data: result.parts.writing },
              ] as const
            ).map(({ key, label, data }) => (
              <div key={key} className="rounded-field border border-border bg-bg-subtle p-3">
                <div className="flex items-center justify-between gap-2 text-xs font-semibold text-fg-muted">
                  <span>{label}</span>
                  <span className="font-mono tabular-nums text-fg">
                    <AnimatedNumber value={data.accuracy} suffix="%" />
                  </span>
                </div>
                <p className="mt-1 font-mono text-base font-bold text-fg tabular-nums">
                  {data.score}/{data.maxScore}
                </p>
                <AnimatedProgressBar value={data.accuracy} tone="auto" className="mt-2 h-1.5 bg-border" />
              </div>
            ))}
          </div>

          <div
            data-testid="ge-result-integrity"
            className="flex items-center gap-2 text-xs text-fg-muted"
          >
            {result.violationsCount === 0 ? (
              <ShieldCheck className="size-4 text-success" aria-hidden />
            ) : (
              <AlertTriangle className="size-4 text-warning" aria-hidden />
            )}
            <span>{t("violationsLogged", { count: result.violationsCount })}</span>
          </div>
        </Card>

        {/* Full Filterable Review: All / Incorrect / Correct across Part 1 Grammar, Part 2 Reading, Part 3 Translation AI Review */}
        <ExamResultsReview
          items={reviewItems}
          parts={reviewParts}
          testIdPrefix="ge"
          finalized={isFinalized}
          pdfUrl={pdfUrl}
          onAppeal={canSubmitAppeal ? handleSubmitAppeal : undefined}
        />
      </div>
    );
  }

  const grammarOffset = 0;
  const readingOffset = spec.parts.grammar.length;
  const writingOffset = readingOffset + spec.parts.reading.questions.length;
  const highViolationRisk = violations.length >= Math.max(1, maxViolations - 1);

  // Active Proctored Exam Workspace wrapped in Strict Lockdown ExamLocker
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
        void handleSubmitExam();
      }}
      onNavigationBlocked={handleNavigationBlocked}
      attemptId={sessionId}
      currentSkill={activePart}
      onAnomaly={handleViolation}
    >
      <div
        data-testid="ge-proctored-exam"
        className="flex min-h-[calc(100dvh-4rem)] flex-col rounded-card border border-border bg-surface"
      >
        {/* Sticky Proctored Header + Progress + Part Stepper */}
        <div className="sticky top-0 z-30 rounded-t-card bg-surface/95 shadow-xs backdrop-blur-sm">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <Badge variant={previewMode ? "info" : "brand"} size="sm">
                {previewMode ? t("staffPreviewBadge") : t("proctoredBadge")}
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
                    data-testid="ge-violation-count"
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
                testId="ge-exam-timer"
                onExpire={() => {
                  if (!previewMode) void handleSubmitExam();
                }}
                onSnapshot={handleTimerSnapshot}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setNavOpen((prev) => !prev)}
                aria-expanded={navOpen}
                data-testid="ge-nav-toggle"
              >
                <Grid2X2 className="size-3.5" aria-hidden />
                <span className="hidden sm:inline">{t("toggleNavigator")}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                loading={submitting}
                disabled={submitting}
                onClick={() => void handleSubmitExam()}
                data-testid="ge-submit-exam-btn"
              >
                {submitting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Send className="size-3.5" aria-hidden />}
                {t("submitExam")}
              </Button>
            </div>
          </header>

          {draftRestored && !submitError && (
            <div
              data-testid="ge-draft-restored-banner"
              className="flex items-center gap-2 border-b border-info-border bg-info-bg px-4 py-1.5 text-xs font-medium text-info"
            >
              <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />
              <span>{t("draftRestoredNotice")}</span>
            </div>
          )}

          {submitError && (
            <div
              role="alert"
              data-testid="ge-submit-error-banner"
              className="flex flex-wrap items-center justify-between gap-2 border-b border-danger-border bg-danger-bg px-4 py-2 text-xs font-medium text-danger"
            >
              <div className="flex min-w-0 items-center gap-2">
                <AlertTriangle className="size-4 shrink-0" aria-hidden />
                <span>{submitError}</span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={submitting}
                disabled={submitting}
                onClick={() => void handleSubmitExam()}
                data-testid="ge-retry-submit-btn"
              >
                <RotateCcw className="size-3.5" aria-hidden />
                {t("retrySubmit")}
              </Button>
            </div>
          )}

          {/* Live Slim Progress Bar */}
          <ExamProgressBar answered={answeredCount} total={totalQuestions} className="lg:mx-0" />

          {/* 3-Part Stepper Tabs */}
          <div
            role="tablist"
            aria-label={spec.title}
            className="flex flex-wrap gap-1.5 border-b border-border bg-bg-subtle px-4 py-2"
          >
            {(
              [
                { id: "grammar", label: t("partGrammar"), icon: PenLine, count: spec.parts.grammar.length },
                { id: "reading", label: t("partReading"), icon: BookOpenText, count: spec.parts.reading.questions.length },
                { id: "writing", label: t("partWriting"), icon: Languages, count: spec.parts.writing.length },
              ] as const
            ).map(({ id, label, icon: Icon, count }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={activePart === id}
                data-testid={`ge-exam-tab-${id}`}
                onClick={() => selectPart(id)}
                className={cn(
                  "inline-flex min-h-9 items-center gap-1.5 rounded-field px-3 text-xs font-semibold transition-colors sm:text-sm",
                  activePart === id
                    ? "bg-brand text-brand-fg shadow-xs"
                    : "bg-surface text-fg-muted hover:text-fg",
                )}
              >
                <Icon className="size-3.5 shrink-0" aria-hidden />
                <span>{label}</span>
                <span className="rounded-full bg-bg-subtle/30 px-1.5 text-[11px] tabular-nums">{count}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Workspace Body + Collapsible Question Navigator Palette */}
        <div className="flex min-h-0 flex-1 flex-col-reverse lg:flex-row">
          {/* Active Part Content */}
          <div className="min-h-0 flex-1 overflow-y-auto p-4 pb-10 sm:p-5 scroll-pt-36 scrollbar-thin">
            {activePart === "grammar" && (
              <div className="space-y-4" data-testid="ge-exam-part-grammar">
                {spec.parts.grammar.map((q, idx) => {
                  const val = answers[q.id] ?? "";
                  const globalNum = grammarOffset + idx + 1;
                  const isFocused = focusedQuestionId === q.id;
                  return (
                    <div
                      key={q.id}
                      id={`ge-q-${q.id}`}
                      className={cn(
                        "scroll-mt-36 space-y-2.5 rounded-field border bg-bg-subtle/40 p-4 transition-shadow",
                        isFocused ? "border-brand ring-2 ring-brand/30" : "border-border",
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-medium text-fg">
                          <span className="mr-1.5 font-bold tabular-nums text-fg-muted">{globalNum}.</span>
                          {q.prompt}
                        </p>
                        <Badge variant="outline" className="shrink-0 text-[10px] uppercase">
                          {q.kind.replace("_", " ")}
                        </Badge>
                      </div>
                      {q.kind === "mcq" && q.options ? (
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
                                data-testid={`ge-gr-opt-${q.id}-${letter}`}
                                onClick={() => updateAnswer(q.id, opt)}
                                className={cn(
                                  "flex min-h-10 items-center gap-2 rounded-field border px-3 py-2 text-left text-sm font-medium transition-colors",
                                  selected
                                    ? "border-brand bg-brand text-brand-fg"
                                    : "border-border bg-surface text-fg hover:border-brand/60",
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
                          placeholder={q.kind === "error_correction" ? t("errorCorrectionPlaceholder") : t("gapPlaceholder")}
                          data-testid={`ge-gr-input-${q.id}`}
                          className="max-w-xl bg-surface text-sm"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {activePart === "reading" && (
              <div className="grid gap-4 lg:grid-cols-2" data-testid="ge-exam-part-reading">
                <div className="space-y-3 rounded-field border border-border bg-bg-subtle/40 p-4">
                  <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
                    <h3 className="text-base font-bold text-fg">{spec.parts.reading.title}</h3>
                    {spec.parts.reading.level && <Badge variant="brand">{spec.parts.reading.level}</Badge>}
                  </div>
                  <p className="whitespace-pre-line text-sm leading-relaxed text-fg sm:text-[15px]">
                    {spec.parts.reading.passage}
                  </p>
                </div>
                <div className="space-y-3">
                  {spec.parts.reading.questions.map((q, idx) => {
                    const val = answers[q.id] ?? "";
                    const globalNum = readingOffset + idx + 1;
                    const isFocused = focusedQuestionId === q.id;
                    return (
                      <div
                        key={q.id}
                        id={`ge-q-${q.id}`}
                        className={cn(
                          "scroll-mt-36 space-y-2.5 rounded-field border bg-bg-subtle/40 p-4 transition-shadow",
                          isFocused ? "border-brand ring-2 ring-brand/30" : "border-border",
                        )}
                      >
                        <p className="text-sm font-medium text-fg">
                          <span className="mr-1.5 font-bold tabular-nums text-fg-muted">{globalNum}.</span>
                          {q.prompt}
                        </p>
                        {q.kind === "mcq" && q.options ? (
                          <div className="space-y-1.5" role="radiogroup" aria-label={q.prompt}>
                            {q.options.map((opt, optIdx) => {
                              const selected = val === opt;
                              const letter = String.fromCharCode(65 + optIdx);
                              return (
                                <button
                                  key={opt}
                                  type="button"
                                  role="radio"
                                  aria-checked={selected}
                                  data-testid={`ge-rd-opt-${q.id}-${letter}`}
                                  onClick={() => updateAnswer(q.id, opt)}
                                  className={cn(
                                    "flex w-full items-center gap-2 rounded-field border px-3 py-2 text-left text-sm font-medium transition-colors",
                                    selected
                                      ? "border-brand bg-brand text-brand-fg"
                                      : "border-border bg-surface text-fg hover:border-brand/60",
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
                            data-testid={`ge-rd-input-${q.id}`}
                            className="max-w-xs bg-surface text-sm"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {activePart === "writing" && (
              <div className="space-y-4" data-testid="ge-exam-part-writing">
                {spec.parts.writing.map((q, idx) => {
                  const val = answers[q.id] ?? "";
                  const isUzToEn = q.direction === "uz_to_en";
                  const globalNum = writingOffset + idx + 1;
                  const isFocused = focusedQuestionId === q.id;
                  return (
                    <div
                      key={q.id}
                      id={`ge-q-${q.id}`}
                      className={cn(
                        "scroll-mt-36 space-y-2.5 rounded-field border bg-bg-subtle/40 p-4 transition-shadow",
                        isFocused ? "border-brand ring-2 ring-brand/30" : "border-border",
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold uppercase tracking-wide text-fg-muted">
                          #{globalNum} · {isUzToEn ? t("translateUzToEn") : t("translateEnToUz")}
                        </span>
                        <Badge variant="brand" size="sm">
                          {isUzToEn ? "UZ → EN" : "EN → UZ"}
                        </Badge>
                      </div>
                      <p className="text-base font-semibold text-fg">{q.sourceText}</p>
                      <Textarea
                        value={val}
                        onChange={(e) => updateAnswer(q.id, e.target.value)}
                        placeholder={isUzToEn ? t("translationEnPlaceholder") : t("translationUzPlaceholder")}
                        data-testid={`ge-wr-input-${q.id}`}
                        rows={2}
                        className="bg-surface text-sm"
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Collapsible Question Navigator Side Panel */}
          <ExamQuestionNavigator
            sections={navigatorSections}
            activePartId={activePart}
            activeQuestionId={focusedQuestionId}
            onJumpToQuestion={handleJumpToQuestion}
            open={navOpen}
            onClose={() => setNavOpen(false)}
            testIdPrefix="ge"
          />
        </div>

        {/* Bottom Part Navigation Bar */}
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-4 py-2.5">
          <div className="flex items-center gap-2">
            {activePart !== "grammar" && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => selectPart(activePart === "writing" ? "reading" : "grammar")}
              >
                {t("prevPart")}
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {activePart !== "writing" ? (
              <Button
                type="button"
                size="sm"
                onClick={() => selectPart(activePart === "grammar" ? "reading" : "writing")}
                data-testid="ge-next-part-btn"
              >
                {t("nextPart")}
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                loading={submitting}
                disabled={submitting}
                onClick={() => void handleSubmitExam()}
                data-testid="ge-finish-exam-btn"
              >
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
