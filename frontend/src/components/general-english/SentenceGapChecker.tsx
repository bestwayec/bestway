"use client";

import * as React from "react";
import {
  ArrowRight,
  BookOpenText,
  Check,
  CheckCircle2,
  Lightbulb,
  Loader2,
  PenLine,
  RotateCcw,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { api } from "@/lib/api-client";
import {
  checkGapFillLocal,
  checkSentenceLocal,
  DEFAULT_GRAMMAR_GAP_ITEMS,
  DEFAULT_READING_SET,
  DEFAULT_SENTENCE_DRILLS,
  type GapFillBatchResult,
  type GapFillItemInput,
  type GeneralEnglishReadingSet,
  type SentenceCheckResult,
  type SentenceCorrectionDrill,
} from "@/lib/general-english-checker";
import { cn } from "@/lib/utils";

export type CheckerMode = "gap_fill" | "reading" | "sentence";

export interface SentenceGapCheckerProps {
  initialMode?: CheckerMode;
  gapItems?: Array<Omit<GapFillItemInput, "userAnswer">>;
  readingSet?: GeneralEnglishReadingSet;
  sentenceDrills?: SentenceCorrectionDrill[];
  /** Disable network AI fallback (useful for deterministic unit tests). */
  disableRemoteAi?: boolean;
}

const BLANK_SPLIT_RE = /(\[__\d+__\]|_{2,}|…+|\.{4,})/;

export function SentenceGapChecker({
  initialMode = "gap_fill",
  gapItems = DEFAULT_GRAMMAR_GAP_ITEMS,
  readingSet = DEFAULT_READING_SET,
  sentenceDrills = DEFAULT_SENTENCE_DRILLS,
  disableRemoteAi = false,
}: SentenceGapCheckerProps) {
  const t = useTranslations("generalEnglish");
  const [mode, setMode] = React.useState<CheckerMode>(initialMode);

  // 1. Grammar Gap-Fill state
  const [gapAnswers, setGapAnswers] = React.useState<Record<string, string>>({});
  const [gapBatch, setGapBatch] = React.useState<GapFillBatchResult | null>(null);

  // 2. Reading Practice state
  const [readingAnswers, setReadingAnswers] = React.useState<Record<string, string>>({});
  const [readingBatch, setReadingBatch] = React.useState<GapFillBatchResult | null>(null);

  // 3. Sentence Correctness Checker state
  const [activeDrill, setActiveDrill] = React.useState<SentenceCorrectionDrill | null>(null);
  const [sentenceText, setSentenceText] = React.useState("");
  const [sentenceResult, setSentenceResult] = React.useState<SentenceCheckResult | null>(null);
  const [checkingSentence, setCheckingSentence] = React.useState(false);

  const handleCheckGaps = () => {
    const payload: GapFillItemInput[] = gapItems.map((item) => ({
      ...item,
      userAnswer: gapAnswers[item.id] ?? "",
    }));
    setGapBatch(checkGapFillLocal(payload));
  };

  const handleResetGaps = () => {
    setGapAnswers({});
    setGapBatch(null);
  };

  const handleCheckReading = () => {
    const payload: GapFillItemInput[] = readingSet.questions.map((q) => ({
      id: q.id,
      prompt: q.prompt,
      userAnswer: readingAnswers[q.id] ?? "",
      correctAnswers: q.correctAnswers,
      explanation: q.explanation,
    }));
    setReadingBatch(checkGapFillLocal(payload));
  };

  const handleResetReading = () => {
    setReadingAnswers({});
    setReadingBatch(null);
  };

  const handleCheckSentence = async () => {
    const trimmed = sentenceText.trim();
    if (!trimmed) return;
    // Always run deterministic answer-key / rule-based check first for instant feedback
    const expected = activeDrill?.expected ?? null;
    const local = checkSentenceLocal(trimmed, expected);
    setSentenceResult(local);

    // For open-ended sentences (no fixed answer key), optionally enrich via backend OpenRouter free AI fallback
    if (!expected && !disableRemoteAi) {
      setCheckingSentence(true);
      try {
        const remote = await api.post<SentenceCheckResult>("/general-english/check-sentence", {
          sentence: trimmed,
          useAiFallback: true,
        });
        if (remote && typeof remote.corrected === "string") {
          setSentenceResult(remote);
        }
      } catch {
        // Keep the instant rule-based result if offline or unauthenticated
      } finally {
        setCheckingSentence(false);
      }
    }
  };

  const loadSampleDrill = (drill: SentenceCorrectionDrill) => {
    setActiveDrill(drill);
    setSentenceText(drill.brokenSentence);
    setSentenceResult(null);
  };

  const gapResultMap = React.useMemo(
    () => new Map((gapBatch?.results ?? []).map((r) => [r.id, r])),
    [gapBatch],
  );
  const readingResultMap = React.useMemo(
    () => new Map((readingBatch?.results ?? []).map((r) => [r.id, r])),
    [readingBatch],
  );

  return (
    <div className="space-y-4" data-testid="general-english-checker">
      {/* Header + Mode Switcher */}
      <Card className="p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-lg font-bold tracking-tight text-fg">{t("title")}</h2>
            <p className="mt-0.5 text-sm text-fg-muted">{t("subtitle")}</p>
          </div>
          <div
            role="tablist"
            aria-label={t("title")}
            className="flex flex-wrap gap-1.5 rounded-control border border-border bg-bg-subtle p-1"
          >
            {(
              [
                { id: "gap_fill", label: t("modeGapFill"), icon: PenLine },
                { id: "reading", label: t("modeReading"), icon: BookOpenText },
                { id: "sentence", label: t("modeSentence"), icon: Sparkles },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={mode === id}
                data-testid={`ge-tab-${id}`}
                onClick={() => setMode(id)}
                className={cn(
                  "inline-flex min-h-9 items-center gap-1.5 rounded-field px-3 text-xs font-semibold transition-colors touch-manipulation sm:text-sm",
                  mode === id
                    ? "bg-brand text-brand-fg shadow-xs"
                    : "text-fg-muted hover:bg-surface-hover hover:text-fg",
                )}
              >
                <Icon className="size-3.5 shrink-0" aria-hidden />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>
      </Card>

      {/* Mode 1: Grammar Gap-Fill Checker */}
      {mode === "gap_fill" && (
        <Card className="space-y-4 p-4 sm:p-5" data-testid="ge-gap-fill-panel">
          {gapBatch && (
            <div
              data-testid="ge-gap-score-banner"
              className={cn(
                "flex flex-wrap items-center justify-between gap-2 rounded-field border px-3.5 py-2.5 text-sm font-semibold",
                gapBatch.correctCount === gapBatch.totalCount
                  ? "border-success-border bg-success-bg text-success"
                  : "border-brand/30 bg-brand-subtle text-brand-subtle-fg",
              )}
            >
              <span>
                {t("scoreSummary", {
                  correct: gapBatch.correctCount,
                  total: gapBatch.totalCount,
                  accuracy: gapBatch.accuracy,
                })}
              </span>
            </div>
          )}

          <div className="space-y-3">
            {gapItems.map((item, idx) => {
              const res = gapResultMap.get(item.id);
              const val = gapAnswers[item.id] ?? "";
              const parts = item.prompt.split(BLANK_SPLIT_RE);

              return (
                <div
                  key={item.id}
                  data-testid={`ge-gap-row-${item.id}`}
                  data-status={res ? res.status : "idle"}
                  className={cn(
                    "rounded-field border p-3.5 transition-colors",
                    res
                      ? res.isCorrect
                        ? "border-success-border bg-success-bg/40"
                        : "border-danger-border bg-danger-bg/40"
                      : "border-border bg-surface",
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-sm leading-8 text-fg sm:text-[15px]">
                      <span
                        className={cn(
                          "mr-1 grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold tabular-nums",
                          res
                            ? res.isCorrect
                              ? "bg-success text-brand-fg"
                              : "bg-danger text-danger-fg"
                            : "bg-bg-subtle text-fg-muted",
                        )}
                      >
                        {idx + 1}
                      </span>
                      {parts.length >= 3 ? (
                        <>
                          <span>{parts[0]}</span>
                          <Input
                            value={val}
                            onChange={(e) => {
                              setGapAnswers((prev) => ({ ...prev, [item.id]: e.target.value }));
                              if (gapBatch) setGapBatch(null);
                            }}
                            placeholder={t("gapPlaceholder")}
                            aria-label={`${t("modeGapFill")} ${idx + 1}`}
                            data-testid={`ge-gap-input-${item.id}`}
                            className={cn(
                              "inline-flex h-8 w-36 max-w-full px-2 text-sm font-medium sm:w-44",
                              res &&
                                (res.isCorrect
                                  ? "border-success bg-surface text-success"
                                  : "border-danger bg-surface text-danger"),
                            )}
                          />
                          <span>{parts.slice(2).join("")}</span>
                        </>
                      ) : (
                        <>
                          <span>{item.prompt}</span>
                          <Input
                            value={val}
                            onChange={(e) => {
                              setGapAnswers((prev) => ({ ...prev, [item.id]: e.target.value }));
                              if (gapBatch) setGapBatch(null);
                            }}
                            placeholder={t("gapPlaceholder")}
                            data-testid={`ge-gap-input-${item.id}`}
                            className="inline-flex h-8 w-40 px-2 text-sm"
                          />
                        </>
                      )}
                    </div>

                    {res && (
                      <span
                        data-testid={`ge-gap-badge-${item.id}`}
                        className={cn(
                          "inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold",
                          res.isCorrect ? "bg-success-bg text-success" : "bg-danger-bg text-danger",
                        )}
                      >
                        {res.isCorrect ? <Check className="size-3.5" aria-hidden /> : <X className="size-3.5" aria-hidden />}
                        {res.isCorrect ? t("correct") : t("incorrect")}
                      </span>
                    )}
                  </div>

                  {res && (
                    <div className="mt-2.5 space-y-1.5 border-t border-border/60 pt-2.5 text-xs sm:text-sm">
                      {!res.isCorrect && res.correctAnswer && (
                        <p className="font-semibold text-success" data-testid={`ge-gap-right-${item.id}`}>
                          {t("exactRightAnswer")}: <span className="underline underline-offset-2">{res.correctAnswer}</span>
                        </p>
                      )}
                      <p className="flex items-start gap-1.5 text-fg-muted" data-testid={`ge-gap-explanation-${item.id}`}>
                        <Lightbulb className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
                        <span>{res.explanation}</span>
                      </p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" onClick={handleCheckGaps} data-testid="ge-check-gaps-btn">
              <CheckCircle2 className="mr-1.5 size-4" aria-hidden />
              {t("checkAnswers")}
            </Button>
            <Button type="button" variant="outline" onClick={handleResetGaps} data-testid="ge-reset-gaps-btn">
              <RotateCcw className="mr-1.5 size-4" aria-hidden />
              {t("reset")}
            </Button>
          </div>
        </Card>
      )}

      {/* Mode 2: Reading Practice */}
      {mode === "reading" && (
        <div className="grid gap-4 lg:grid-cols-2" data-testid="ge-reading-panel">
          <Card className="space-y-3 p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{t("passageHeading")}</p>
                <h3 className="mt-0.5 text-base font-bold text-fg">{readingSet.title}</h3>
              </div>
              <Badge variant="brand">{readingSet.level}</Badge>
            </div>
            <div className="space-y-3 whitespace-pre-line text-sm leading-relaxed text-fg sm:text-[15px]">
              {readingSet.passage}
            </div>
          </Card>

          <Card className="space-y-4 p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
              <h3 className="text-base font-bold text-fg">{t("questionsHeading")}</h3>
              {readingBatch && (
                <Badge
                  variant={readingBatch.correctCount === readingBatch.totalCount ? "success" : "info"}
                  data-testid="ge-reading-score-badge"
                >
                  {t("scoreSummary", {
                    correct: readingBatch.correctCount,
                    total: readingBatch.totalCount,
                    accuracy: readingBatch.accuracy,
                  })}
                </Badge>
              )}
            </div>

            <div className="space-y-3">
              {readingSet.questions.map((q, idx) => {
                const res = readingResultMap.get(q.id);
                const val = readingAnswers[q.id] ?? "";
                return (
                  <div
                    key={q.id}
                    data-testid={`ge-reading-q-${q.id}`}
                    data-status={res ? res.status : "idle"}
                    className={cn(
                      "rounded-field border p-3.5 transition-colors",
                      res
                        ? res.isCorrect
                          ? "border-success-border bg-success-bg/40"
                          : "border-danger-border bg-danger-bg/40"
                        : "border-border bg-surface",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm font-medium text-fg">
                        <span className="mr-1.5 font-bold tabular-nums text-fg-muted">{idx + 1}.</span>
                        {q.prompt}
                      </p>
                      {res && (
                        <span
                          className={cn(
                            "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold",
                            res.isCorrect ? "bg-success-bg text-success" : "bg-danger-bg text-danger",
                          )}
                        >
                          {res.isCorrect ? <Check className="size-3" aria-hidden /> : <X className="size-3" aria-hidden />}
                          {res.isCorrect ? t("correct") : t("incorrect")}
                        </span>
                      )}
                    </div>

                    {q.type === "multiple_choice" && q.options ? (
                      <div className="mt-2.5 space-y-1.5" role="radiogroup" aria-label={q.prompt}>
                        {q.options.map((opt, optIdx) => {
                          const selected = val === opt;
                          const letter = String.fromCharCode(65 + optIdx);
                          return (
                            <button
                              key={opt}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              data-testid={`ge-reading-opt-${q.id}-${letter}`}
                              onClick={() => {
                                setReadingAnswers((prev) => ({ ...prev, [q.id]: opt }));
                                if (readingBatch) setReadingBatch(null);
                              }}
                              className={cn(
                                "flex w-full items-center gap-2 rounded-field border px-3 py-2 text-left text-xs font-medium transition-colors sm:text-sm",
                                selected
                                  ? "border-brand bg-brand text-brand-fg"
                                  : "border-border bg-surface text-fg hover:border-brand/50 hover:bg-bg-subtle",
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
                        onChange={(e) => {
                          setReadingAnswers((prev) => ({ ...prev, [q.id]: e.target.value }));
                          if (readingBatch) setReadingBatch(null);
                        }}
                        placeholder={t("gapPlaceholder")}
                        data-testid={`ge-reading-input-${q.id}`}
                        className="mt-2.5 h-9 max-w-xs text-sm"
                      />
                    )}

                    {res && (
                      <div className="mt-2.5 space-y-1 border-t border-border/60 pt-2 text-xs">
                        {!res.isCorrect && res.correctAnswer && (
                          <p className="font-semibold text-success">
                            {t("exactRightAnswer")}: {res.correctAnswer}
                          </p>
                        )}
                        <p className="text-fg-muted">{res.explanation}</p>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" onClick={handleCheckReading} data-testid="ge-check-reading-btn">
                <CheckCircle2 className="mr-1.5 size-4" aria-hidden />
                {t("checkAnswers")}
              </Button>
              <Button type="button" variant="outline" onClick={handleResetReading}>
                <RotateCcw className="mr-1.5 size-4" aria-hidden />
                {t("reset")}
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* Mode 3: Interactive Sentence Correctness Checker (Original -> Corrected) */}
      {mode === "sentence" && (
        <Card className="space-y-4 p-4 sm:p-5" data-testid="ge-sentence-panel">
          {/* Guided sample drills */}
          {sentenceDrills.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-fg-muted">{t("trySampleDrill")}:</span>
              {sentenceDrills.map((drill, i) => (
                <button
                  key={drill.id}
                  type="button"
                  data-testid={`ge-drill-${drill.id}`}
                  onClick={() => loadSampleDrill(drill)}
                  className={cn(
                    "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                    activeDrill?.id === drill.id
                      ? "border-brand bg-brand-subtle text-brand-subtle-fg"
                      : "border-border bg-bg-subtle text-fg-muted hover:text-fg",
                  )}
                >
                  #{i + 1}: {drill.brokenSentence.slice(0, 34)}…
                </button>
              ))}
            </div>
          )}

          {activeDrill && (
            <div className="rounded-field border border-brand/30 bg-brand-subtle/40 p-3 text-xs text-fg">
              <p className="font-semibold">{activeDrill.prompt}</p>
              <p className="mt-1 text-fg-muted">{activeDrill.hint}</p>
            </div>
          )}

          <div className="space-y-2">
            <label htmlFor="ge-sentence-input" className="block text-sm font-semibold text-fg">
              {t("sentenceInputLabel")}
            </label>
            <Textarea
              id="ge-sentence-input"
              data-testid="ge-sentence-input"
              value={sentenceText}
              onChange={(e) => {
                setSentenceText(e.target.value);
                if (sentenceResult) setSentenceResult(null);
              }}
              placeholder={t("sentencePlaceholder")}
              className="min-h-24 text-base"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              onClick={() => void handleCheckSentence()}
              disabled={!sentenceText.trim() || checkingSentence}
              data-testid="ge-check-sentence-btn"
            >
              {checkingSentence ? (
                <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden />
              ) : (
                <Sparkles className="mr-1.5 size-4" aria-hidden />
              )}
              {checkingSentence ? t("checking") : t("checkSentence")}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setActiveDrill(null);
                setSentenceText("");
                setSentenceResult(null);
              }}
            >
              <RotateCcw className="mr-1.5 size-4" aria-hidden />
              {t("clearSentence")}
            </Button>
          </div>

          {/* Original -> Corrected Comparison Result */}
          {sentenceResult && (
            <div
              data-testid="ge-sentence-result"
              data-status={sentenceResult.status}
              className={cn(
                "space-y-3 rounded-card border p-4",
                sentenceResult.isCorrect
                  ? "border-success-border bg-success-bg/40"
                  : "border-danger-border bg-danger-bg/35",
              )}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span
                  data-testid="ge-sentence-verdict"
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold",
                    sentenceResult.isCorrect
                      ? "bg-success-bg text-success"
                      : "bg-danger-bg text-danger",
                  )}
                >
                  {sentenceResult.isCorrect ? (
                    <CheckCircle2 className="size-4" aria-hidden />
                  ) : (
                    <XCircle className="size-4" aria-hidden />
                  )}
                  {sentenceResult.isCorrect ? t("correct") : t("needsCorrection")}
                </span>
                <Badge variant="neutral">
                  {sentenceResult.source === "answer_key"
                    ? t("sourceAnswerKey")
                    : sentenceResult.source === "openrouter_ai"
                      ? t("sourceAi")
                      : t("sourceRuleBased")}
                </Badge>
              </div>

              {/* Original -> Corrected side-by-side / stacked comparison */}
              <div className="grid gap-2.5 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
                <div className="rounded-field border border-border bg-surface p-3" data-testid="ge-sentence-original">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-fg-muted">
                    {t("originalLabel")}
                  </p>
                  <p
                    className={cn(
                      "mt-1 text-sm leading-relaxed",
                      sentenceResult.isCorrect ? "text-fg" : "text-danger line-through",
                    )}
                  >
                    {sentenceResult.original}
                  </p>
                </div>

                <div className="hidden justify-center text-fg-muted sm:flex" aria-hidden>
                  <ArrowRight className="size-4" />
                </div>

                <div
                  className="rounded-field border border-success-border bg-surface p-3"
                  data-testid="ge-sentence-corrected"
                >
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-success">
                    {t("correctedLabel")}
                  </p>
                  <p className="mt-1 text-sm font-semibold leading-relaxed text-success">
                    {sentenceResult.corrected}
                  </p>
                </div>
              </div>

              {/* Summary Explanation & Detailed Issue List */}
              <div className="space-y-2 border-t border-border/60 pt-2.5">
                <p className="flex items-start gap-1.5 text-sm text-fg" data-testid="ge-sentence-explanation">
                  <Lightbulb className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                  <span>{sentenceResult.isCorrect ? t("allCorrectMessage") : sentenceResult.explanation}</span>
                </p>

                {sentenceResult.issues.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                      {t("correctionsListTitle")}
                    </p>
                    <ul className="space-y-1.5" data-testid="ge-sentence-issues">
                      {sentenceResult.issues.map((issue, i) => (
                        <li
                          key={`${issue.original}-${i}`}
                          className="rounded-field border border-border bg-surface px-3 py-2 text-xs text-fg sm:text-sm"
                        >
                          <div className="flex flex-wrap items-center gap-1.5 font-medium">
                            <span className="text-danger line-through">{issue.original}</span>
                            <ArrowRight className="size-3.5 text-fg-muted" aria-hidden />
                            <span className="font-semibold text-success">{issue.corrected}</span>
                          </div>
                          <p className="mt-0.5 text-xs text-fg-muted">{issue.explanation}</p>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
