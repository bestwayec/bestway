"use client";

import * as React from "react";
import {
  AlertTriangle,
  Award,
  BookOpenText,
  Check,
  CheckCircle2,
  Clock,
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
import { cn } from "@/lib/utils";

type GeExamPart = "grammar" | "reading" | "writing";

export interface GeneralEnglishExamRunnerProps {
  /** Optional custom or imported exam spec (defaults to built-in 3-part A1–C1 exam). */
  examSpec?: GeneralEnglishExamSpec | EntryExamSpec;
  examId?: string | null;
  /** Available imported General English exams fetched from backend. */
  availableExams?: GeStoredExam[];
  /** Disable network evaluation (useful for deterministic unit tests). */
  disableRemoteEval?: boolean;
  /** Start directly in active exam mode (useful for tests or direct exam launches). */
  autoStart?: boolean;
}

function isGeExamPart(val: unknown): val is GeExamPart {
  return val === "grammar" || val === "reading" || val === "writing";
}

/**
 * 3-Part Proctored General English Exam Runner (A1–C1 + IELTS Readiness)
 * and 4-Part IELTS Entry Exam dispatcher.
 */
export function GeneralEnglishExamRunner({
  examSpec: initialSpec,
  examId: initialExamId = null,
  availableExams = [],
  disableRemoteEval = false,
  autoStart = false,
}: GeneralEnglishExamRunnerProps) {
  const t = useTranslations("generalEnglish");
  const [pickedExamId, setPickedExamId] = React.useState<string | null | undefined>(undefined);
  const selectedExamId = pickedExamId === undefined ? initialExamId : pickedExamId;
  const setSelectedExamId = React.useCallback((next: string | null) => {
    setPickedExamId(next);
  }, []);
  const selectedStored = availableExams.find((e) => e.id === selectedExamId) ?? null;
  const rawSpec = selectedStored?.examSpec ?? initialSpec ?? DEFAULT_GENERAL_ENGLISH_EXAM;
  const isEntry = isEntryExamSpec(rawSpec);
  const spec = isEntry ? DEFAULT_GENERAL_ENGLISH_EXAM : rawSpec;

  const draftKey = `ge:${selectedExamId || "default"}`;
  const [initialDraft] = React.useState(() => loadExamDraft(draftKey));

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

  const draftSync = useExamDraftSync({
    scopeKey: draftKey,
    enabled: started && !result && !isEntry,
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

  const violationCountRef = React.useRef(0);

  const handleViolation = React.useCallback(
    (event: string) => {
      const nextCount = violationCountRef.current + 1;
      violationCountRef.current = nextCount;
      setViolations((prev) => [...prev, { event, at: new Date().toISOString() }]);
      if (!disableRemoteEval) {
        void api
          .post(
            "/general-english/violation",
            {
              examId: selectedExamId || undefined,
              examTitle: spec.title,
              event,
              count: nextCount,
            },
            { keepalive: true },
          )
          .catch(() => {});
      }
    },
    [disableRemoteEval, selectedExamId, spec.title],
  );

  const blockClipboard = React.useCallback(
    (e: React.ClipboardEvent | React.MouseEvent) => {
      if (!started || result) return;
      e.preventDefault();
      handleViolation(`clipboard_${e.type}`);
    },
    [started, result, handleViolation],
  );

  const handleStartExam = () => {
    draftSync.clearDraft();
    setSessionId(`ge-exam-${Date.now()}`);
    violationCountRef.current = 0;
    setAnswers({});
    answersRef.current = {};
    setViolations([]);
    setResult(null);
    setActivePart("grammar");
    setTimerInitialSeconds((spec.durationMinutes || 45) * 60);
    setTimerKey((k) => k + 1);
    setStarted(true);
  };

  const submittingRef = React.useRef(false);
  const handleSubmitExam = React.useCallback(async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await draftSync.flushPending();
      const latestAnswers = answersRef.current;
      if (!disableRemoteEval) {
        const remote = await api.post<GeExamEvaluationResult>("/general-english/evaluate-exam", {
          examId: selectedExamId || undefined,
          examSpec: selectedExamId ? undefined : spec,
          answers: latestAnswers,
          violations: violations.map((v) => v.event),
          useAiFallback: true,
        });
        if (remote && remote.cefrLevel) {
          draftSync.clearDraft();
          setResult(remote);
          return;
        }
      }
      draftSync.clearDraft();
      setResult(evaluateGeneralEnglishExamLocal(spec, latestAnswers, violations.length));
    } catch {
      // Never crash offline — deterministic fallback produces exact CEFR & IELTS readiness
      draftSync.clearDraft();
      setResult(evaluateGeneralEnglishExamLocal(spec, answersRef.current, violations.length));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [disableRemoteEval, draftSync, selectedExamId, spec, violations]);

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
          <p>{t("examProctorNotice")}</p>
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

  // Results Screen: CEFR Level (A1-C1) + IELTS Readiness Verdict + Detailed Breakdown
  if (result) {
    const isReady = result.ieltsReadiness.ready;
    return (
      <div className="space-y-4" data-testid="ge-exam-results">
        <Card className="space-y-4 border-brand/30 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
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
                <Badge variant="outline" className="tabular-nums">
                  {result.totalScore}/{result.maxScore} ({result.percentage}%)
                </Badge>
              </div>
              <p className="mt-2 text-sm text-fg-muted">{result.ieltsReadiness.summary}</p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setStarted(false);
                setResult(null);
              }}
              data-testid="ge-retake-btn"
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
                  <span className="tabular-nums text-fg">{data.accuracy}%</span>
                </div>
                <p className="mt-1 text-base font-bold text-fg tabular-nums">
                  {data.score}/{data.maxScore}
                </p>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-border">
                  <div className="h-full rounded-full bg-brand" style={{ width: `${data.accuracy}%` }} />
                </div>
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

        {/* Detailed Translation & Section Feedback */}
        <Card className="space-y-3 p-5">
          <h3 className="text-sm font-bold text-fg">{t("writingReviewHeading")}</h3>
          <div className="space-y-2.5">
            {result.parts.writing.items.map((item) => (
              <div
                key={item.id}
                data-testid={`ge-result-writing-${item.id}`}
                className={cn(
                  "rounded-field border p-3 text-sm",
                  item.isCorrect
                    ? "border-success-border bg-success-bg/35"
                    : "border-danger-border bg-danger-bg/30",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge variant="outline" className="text-[11px]">
                    {item.direction === "uz_to_en" ? "UZ → EN" : "EN → UZ"}
                  </Badge>
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 text-xs font-bold",
                      item.isCorrect ? "text-success" : "text-danger",
                    )}
                  >
                    {item.isCorrect ? <Check className="size-3.5" /> : <X className="size-3.5" />}
                    {item.isCorrect ? t("correct") : t("incorrect")}
                  </span>
                </div>
                <p className="mt-1.5 font-medium text-fg">{item.sourceText}</p>
                <p className="mt-1 text-xs text-fg-muted">
                  {t("yourTranslation")}: <span className="font-semibold text-fg">{item.userAnswer || t("noAnswer")}</span>
                </p>
                {!item.isCorrect && item.correctAnswer && (
                  <p className="mt-0.5 text-xs font-semibold text-success">
                    {t("modelTranslation")}: {item.correctAnswer}
                  </p>
                )}
                {item.explanation && <p className="mt-1 text-xs text-fg-muted">{item.explanation}</p>}
              </div>
            ))}
          </div>
        </Card>
      </div>
    );
  }

  // Active Proctored Exam Workspace wrapped in ExamLocker
  return (
    <ExamLocker
      active={started && !result}
      strictV2={false}
      attemptId={sessionId}
      currentSkill={activePart}
      onAnomaly={handleViolation}
    >
      <div
        data-testid="ge-proctored-exam"
        className="flex min-h-[calc(100dvh-10rem)] flex-col overflow-hidden rounded-card border border-border bg-surface"
        onCopy={blockClipboard}
        onCut={blockClipboard}
        onPaste={blockClipboard}
        onContextMenu={blockClipboard}
      >
        {/* Proctored Header */}
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Badge variant="brand" size="sm">{t("proctoredBadge")}</Badge>
            <h2 className="truncate text-sm font-bold text-fg">{spec.title}</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ExamSyncPill
              status={draftSync.status}
              onRetry={() => void draftSync.flushPending()}
            />
            <span
              data-testid="ge-violation-count"
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold tabular-nums",
                violations.length > 0
                  ? "border-warning-border bg-warning-bg text-warning"
                  : "border-border bg-bg-subtle text-fg-muted",
              )}
            >
              <ShieldAlert className="size-3.5" aria-hidden />
              {t("violationsShort", { count: violations.length })}
            </span>
            <IsolatedCountdownTimer
              key={timerKey}
              active={started && !result}
              initialSeconds={timerInitialSeconds}
              testId="ge-exam-timer"
              onExpire={() => void handleSubmitExam()}
              onSnapshot={draftSync.persistTimerSnapshot}
            />
            <Button
              type="button"
              size="sm"
              loading={submitting}
              onClick={() => void handleSubmitExam()}
              data-testid="ge-submit-exam-btn"
            >
              {submitting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Send className="size-3.5" aria-hidden />}
              {t("submitExam")}
            </Button>
          </div>
        </header>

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

        {/* Active Part Content */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 pb-10 sm:p-5 scrollbar-thin">
          {activePart === "grammar" && (
            <div className="space-y-4" data-testid="ge-exam-part-grammar">
              {spec.parts.grammar.map((q, idx) => {
                const val = answers[q.id] ?? "";
                return (
                  <div key={q.id} className="space-y-2.5 rounded-field border border-border bg-bg-subtle/40 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm font-medium text-fg">
                        <span className="mr-1.5 font-bold tabular-nums text-fg-muted">{idx + 1}.</span>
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
                  return (
                    <div key={q.id} className="space-y-2.5 rounded-field border border-border bg-bg-subtle/40 p-4">
                      <p className="text-sm font-medium text-fg">
                        <span className="mr-1.5 font-bold tabular-nums text-fg-muted">{idx + 1}.</span>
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
                return (
                  <div key={q.id} className="space-y-2.5 rounded-field border border-border bg-bg-subtle/40 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-wide text-fg-muted">
                        #{idx + 1} · {isUzToEn ? t("translateUzToEn") : t("translateEnToUz")}
                      </span>
                      <Badge variant="brand" size="sm">
                        {isUzToEn ? "UZ → EN" : "EN → UZ"}
                      </Badge>
                    </div>
                    <p className="text-base font-semibold text-fg">{q.sourceText}</p>
                    {q.hint && <p className="text-xs text-fg-muted">{q.hint}</p>}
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
