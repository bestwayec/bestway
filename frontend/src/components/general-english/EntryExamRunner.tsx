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
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api-client";
import {
  computeEntryExamMaxScores,
  ENTRY_EXAM_GRAMMAR_SUBSECTION_LABELS,
  type EntryExamAttemptResult,
  type EntryExamGrammarItem,
  type EntryExamSpec,
} from "@/lib/entry-exam";
import { cn } from "@/lib/utils";

type EntryPartKey = "partA" | "partB" | "partC" | "partD";

export interface EntryExamRunnerProps {
  spec: EntryExamSpec;
  examId?: string | null;
  disableRemoteEval?: boolean;
  autoStart?: boolean;
}

function isEntryPartKey(val: unknown): val is EntryPartKey {
  return val === "partA" || val === "partB" || val === "partC" || val === "partD";
}

function groupGrammarBySubsection(items: EntryExamGrammarItem[]): Array<{ key: string; label: string; items: EntryExamGrammarItem[] }> {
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

/**
 * 4-Part Proctored IELTS Entry Exam Runner (Fundamental -> IELTS):
 * - Part A: Writing Task 1 Translation (15 UZ -> EN sentences, 30 marks)
 * - Part B: Writing Task 2 Translation (15 UZ -> EN essay sentences, 30 marks)
 * - Part C: Grammar (40 marks across 8 grouped sub-sections, including multi-gap items)
 * - Part D: Reading Comprehension (Passage + TRUE / FALSE / NOT GIVEN, 5 marks)
 * - Strict ExamLocker anti-cheat enabled by default.
 */
export function EntryExamRunner({
  spec,
  examId = null,
  disableRemoteEval = false,
  autoStart = false,
}: EntryExamRunnerProps) {
  const t = useTranslations("generalEnglish");
  const tSync = useTranslations("examSync");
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

  const draftSync = useExamDraftSync({
    scopeKey: draftKey,
    enabled: started && !result,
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

  const answeredCount = React.useMemo(() => {
    let count = 0;
    for (const q of spec.parts.partA) {
      if ((answers[q.id] ?? "").trim()) count += 1;
    }
    for (const q of spec.parts.partB) {
      if ((answers[q.id] ?? "").trim()) count += 1;
    }
    for (const q of spec.parts.partC) {
      if (q.kind === "multi_gap" && q.gaps?.length) {
        if (q.gaps.every((g) => (answers[g.id] ?? "").trim())) count += 1;
      } else if ((answers[q.id] ?? "").trim()) {
        count += 1;
      }
    }
    for (const q of spec.parts.partD.questions) {
      if ((answers[q.id] ?? "").trim()) count += 1;
    }
    return count;
  }, [spec, answers]);

  // Poll while background AI translation grading is PENDING / PROCESSING
  React.useEffect(() => {
    if (disableRemoteEval || !result?.attemptId || !examId) return;
    if (result.gradingStatus === "COMPLETED" || result.gradingStatus === "FAILED") return;
    const id = window.setInterval(() => {
      void api
        .get<EntryExamAttemptResult>(
          `/exams/${encodeURIComponent(examId)}/attempts/${encodeURIComponent(result.attemptId!)}`,
        )
        .then((fresh) => {
          if (fresh && fresh.attemptId) setResult(fresh);
        })
        .catch(() => {});
    }, 4000);
    return () => window.clearInterval(id);
  }, [disableRemoteEval, examId, result?.attemptId, result?.gradingStatus]);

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
              examId: examId || undefined,
              examTitle: spec.title,
              event,
              count: nextCount,
            },
            { keepalive: true },
          )
          .catch(() => {});
      }
    },
    [disableRemoteEval, examId, spec.title],
  );

  const blockClipboard = React.useCallback(
    (e: React.ClipboardEvent | React.MouseEvent) => {
      if (!started || result) return;
      e.preventDefault();
      handleViolation(`clipboard_${e.type}`);
    },
    [started, result, handleViolation],
  );

  const handleStart = () => {
    draftSync.clearDraft();
    setSessionId(`entry-exam-${Date.now()}`);
    violationCountRef.current = 0;
    setAnswers({});
    answersRef.current = {};
    setViolations([]);
    setResult(null);
    setActivePart("partA");
    setTimerInitialSeconds((spec.durationMinutes || 60) * 60);
    setTimerKey((k) => k + 1);
    setStarted(true);
  };

  const submittingRef = React.useRef(false);
  const handleSubmit = React.useCallback(async () => {
    if (submittingRef.current) return;
    if (!disableRemoteEval && examId && typeof navigator !== "undefined" && navigator.onLine === false) {
      toast.warning(tSync("offlineSubmitQueued"));
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await draftSync.flushPending();
      const latestAnswers = answersRef.current;
      if (!disableRemoteEval && examId) {
        const submitted = await api.post<EntryExamAttemptResult>(
          `/exams/${encodeURIComponent(examId)}/entry-submit`,
          {
            answers: latestAnswers,
            violations: violations.map((v) => v.event),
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
        violationsCount: violations.length,
        parts: {
          partA: { score: 0, maxScore: maxScores.partA, items: [] },
          partB: { score: 0, maxScore: maxScores.partB, items: [] },
          partC: { score: 0, maxScore: maxScores.partC, items: [] },
          partD: { score: 0, maxScore: maxScores.partD, items: [] },
        },
      });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("examLoadFailed"));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [disableRemoteEval, draftSync, examId, maxScores, spec.passingScorePercent, spec.title, t, tSync, violations]);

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
          <p>{t("examProctorNotice")}</p>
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
    return (
      <div className="space-y-4" data-testid="entry-exam-results">
        <Card className="space-y-4 border-brand/30 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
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
                <Badge variant="outline" className="tabular-nums">
                  {result.totalScore}/{result.maxScore} ({result.percent}%)
                </Badge>
                <span className="text-xs text-fg-muted">
                  {t("entryPassingThreshold", { percent: result.passingScorePercent })}
                </span>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setStarted(false);
                setResult(null);
              }}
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
                    <span className="tabular-nums text-fg">{pct}%</span>
                  </div>
                  <p className="mt-1 text-base font-bold tabular-nums text-fg">
                    {score}/{max}
                  </p>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-border">
                    <div className="h-full rounded-full bg-brand" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex items-center gap-2 text-xs text-fg-muted">
            {result.violationsCount === 0 ? (
              <ShieldCheck className="size-4 text-success" aria-hidden />
            ) : (
              <AlertTriangle className="size-4 text-warning" aria-hidden />
            )}
            <span>{t("violationsLogged", { count: result.violationsCount })}</span>
          </div>
        </Card>

        {(["partA", "partB"] as const).map((pk) => {
          const items = result.parts[pk]?.items ?? [];
          if (!items.length) return null;
          return (
            <Card key={pk} className="space-y-3 p-5">
              <h3 className="text-sm font-bold text-fg">{pk === "partA" ? t("entryPartA") : t("entryPartB")}</h3>
              <div className="space-y-2.5">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className={cn(
                      "rounded-field border p-3 text-sm",
                      item.verdict === "correct"
                        ? "border-success-border bg-success-bg/35"
                        : item.verdict === "partial"
                          ? "border-warning-border bg-warning-bg/35"
                          : item.verdict === "pending"
                            ? "border-border bg-bg-subtle"
                            : "border-danger-border bg-danger-bg/30",
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-fg">{item.sourceText}</span>
                      <Badge
                        variant={
                          item.verdict === "correct"
                            ? "success"
                            : item.verdict === "partial"
                              ? "warning"
                              : item.verdict === "pending"
                                ? "neutral"
                                : "danger"
                        }
                      >
                        {item.verdict === "pending" ? t("entryPendingShort") : `${item.score}/${item.maxScore}`}
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-fg-muted">
                      {t("yourTranslation")}: <span className="font-semibold text-fg">{item.userAnswer || t("noAnswer")}</span>
                    </p>
                    {item.modelTranslation && (
                      <p className="mt-0.5 text-xs font-semibold text-success">
                        {t("modelTranslation")}: {item.modelTranslation}
                      </p>
                    )}
                    {item.feedback && <p className="mt-1 text-xs text-fg-muted">{item.feedback}</p>}
                    {item.errorHighlights?.length > 0 && (
                      <ul className="mt-1.5 space-y-1">
                        {item.errorHighlights.map((h, i) => (
                          <li key={i} className="flex flex-wrap items-center gap-1.5 text-xs">
                            <span className="rounded-chip border border-danger-border bg-danger-bg px-1.5 py-0.5 text-danger line-through">
                              {h.original}
                            </span>
                            <span className="text-fg-subtle">→</span>
                            <span className="rounded-chip border border-success-border bg-success-bg px-1.5 py-0.5 font-semibold text-success">
                              {h.corrected}
                            </span>
                            {h.reason && <span className="text-fg-muted">({h.reason})</span>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </Card>
          );
        })}
      </div>
    );
  }

  return (
    <ExamLocker
      active={started && !result}
      strictV2={spec.strictProctoring !== false}
      attemptId={sessionId}
      currentSkill={activePart}
      onAnomaly={handleViolation}
    >
      <div
        data-testid="entry-proctored-exam"
        className="flex min-h-[calc(100dvh-10rem)] flex-col overflow-hidden rounded-card border border-border bg-surface"
        onCopy={blockClipboard}
        onCut={blockClipboard}
        onPaste={blockClipboard}
        onContextMenu={blockClipboard}
      >
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Badge variant="brand" size="sm">{t("entryExamBadge")}</Badge>
            <h2 className="truncate text-sm font-bold text-fg">{spec.title}</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ExamSyncPill
              status={draftSync.status}
              onRetry={() => void draftSync.flushPending()}
            />
            <span className="inline-flex items-center gap-1 rounded-full border border-border bg-bg-subtle px-2.5 py-0.5 text-xs font-semibold tabular-nums text-fg-muted">
              <ShieldAlert className="size-3.5" aria-hidden />
              {t("violationsShort", { count: violations.length })}
            </span>
            <IsolatedCountdownTimer
              key={timerKey}
              active={started && !result}
              initialSeconds={timerInitialSeconds}
              testId="entry-exam-timer"
              onExpire={() => void handleSubmit()}
              onSnapshot={draftSync.persistTimerSnapshot}
            />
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

        <div className="min-h-0 flex-1 overflow-y-auto p-4 pb-10 sm:p-5 scrollbar-thin">
          {(activePart === "partA" || activePart === "partB") && (
            <div className="space-y-4" data-testid={`entry-section-${activePart}`}>
              {spec.parts[activePart].map((q, idx) => (
                <div key={q.id} className="space-y-2 rounded-field border border-border bg-bg-subtle/40 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wide text-fg-muted">
                      #{idx + 1} · {t("translateUzToEn")}
                    </span>
                    <Badge variant="outline" size="sm">{q.maxScore}m</Badge>
                  </div>
                  <p className="text-base font-semibold text-fg">{q.sourceText}</p>
                  {q.hint && <p className="text-xs text-fg-muted">{q.hint}</p>}
                  <Textarea
                    value={answers[q.id] ?? ""}
                    onChange={(e) => updateAnswer(q.id, e.target.value)}
                    placeholder={t("translationEnPlaceholder")}
                    rows={2}
                    className="bg-surface text-sm"
                  />
                </div>
              ))}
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
                    return (
                      <div key={q.id} className="space-y-2.5 rounded-field border border-border bg-bg-subtle/40 p-4">
                        <p className="text-sm font-medium text-fg">
                          <span className="mr-1.5 font-bold tabular-nums text-fg-muted">{idx + 1}.</span>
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
                  return (
                    <div key={q.id} className="space-y-2.5 rounded-field border border-border bg-bg-subtle/40 p-4">
                      <p className="text-sm font-medium text-fg">
                        <span className="mr-1.5 font-bold tabular-nums text-fg-muted">{idx + 1}.</span>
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
