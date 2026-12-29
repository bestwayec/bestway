"use client";

import * as React from "react";
import { Check, CheckCircle2, Download, Info, MinusCircle, Sparkles, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { CircularProgressRing, SharedTabPill } from "@/components/motion";
import { cn } from "@/lib/utils";

export type ResultsFilterMode = "all" | "incorrect" | "unanswered" | "correct";

export type ReviewItemStatus = "correct" | "partial" | "incorrect" | "unanswered" | "pending";

export interface ReviewErrorHighlight {
  original: string;
  corrected: string;
  reason?: string;
}

export interface ReviewItemViewModel {
  id: string;
  number: number;
  partKey: string;
  partLabel: string;
  badgeText?: string;
  topicTag?: string;
  prompt: string;
  userAnswer: string;
  modelAnswer: string;
  acceptedAnswers?: string[];
  status: ReviewItemStatus;
  scoreText?: string;
  explanation?: string;
  isTranslation?: boolean;
  errorHighlights?: ReviewErrorHighlight[];
  gradedBy?: "ai" | "fallback" | "auto" | "teacher" | string;
  score?: number;
  scorePercent?: number;
  appealStatus?: "none" | "pending" | "accepted" | "rejected";
  appealNote?: string;
  teacherComment?: string;
  originalScore?: number;
  originalStatus?: string;
}

export interface ReviewPartSummary {
  key: string;
  label: string;
}

export interface ExamResultsReviewProps {
  items: ReviewItemViewModel[];
  parts: ReviewPartSummary[];
  testIdPrefix?: string;
  finalized?: boolean;
  onAppeal?: (itemId: string, note: string, partKey: string) => Promise<void> | void;
  pdfUrl?: string;
}

export interface ParsedPromptPrefixes {
  cleanText: string;
  topicTag?: string;
  taskTag?: string;
}

export interface GrammarTopicBreakdownEntry {
  key: string;
  order: number;
  label: string;
  correct: number;
  total: number;
  percent: number;
}

const TOPIC_PREFIX_RE = /^\[(C\d+\.\s*[^\]]+)\]\s*/i;
const TASK_PREFIX_RE = /^\[Task\s*(\d+)(?:\s*[—–-]\s*\d+)?\]\s*/i;
const GRAMMAR_TOPIC_LABEL_RE = /^C(\d+)\.\s*(.+)$/i;

/**
 * Strips leading `[C1. Tenses]`–`[C8. Linking Words]` (generic `[C\d+\.\s*...]`)
 * and `[Task 1 — N]` / `[Task 2 — N]` bracket prefixes from prompts / source texts
 * and returns them as structured badge labels.
 */
export function parsePromptPrefixes(rawText: string): ParsedPromptPrefixes {
  let cleanText = (rawText ?? "").trim();
  let topicTag: string | undefined;
  let taskTag: string | undefined;

  for (let i = 0; i < 4; i += 1) {
    const topicMatch = cleanText.match(TOPIC_PREFIX_RE);
    if (topicMatch) {
      topicTag = topicMatch[1].replace(/\s+/g, " ").trim();
      cleanText = cleanText.slice(topicMatch[0].length).trimStart();
      continue;
    }
    const taskMatch = cleanText.match(TASK_PREFIX_RE);
    if (taskMatch) {
      taskTag = `Task ${taskMatch[1]}`;
      cleanText = cleanText.slice(taskMatch[0].length).trimStart();
      continue;
    }
    break;
  }

  return { cleanText, topicTag, taskTag };
}

export function resolveEffectiveStatus(item: ReviewItemViewModel): ReviewItemStatus {
  if (item.status === "pending") return "pending";
  if (item.gradedBy === "teacher" && item.status !== "unanswered") return item.status;
  if (item.status === "unanswered") return "unanswered";
  if (!(item.userAnswer ?? "").trim()) return "unanswered";
  return item.status;
}

export function formatTargetAnswer(item: ReviewItemViewModel): string {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const add = (raw?: string) => {
    const cleaned = (raw ?? "").trim();
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    ordered.push(cleaned);
  };
  if (Array.isArray(item.acceptedAnswers) && item.acceptedAnswers.length > 0) {
    for (const candidate of item.acceptedAnswers) add(candidate);
  }
  add(item.modelAnswer);
  return ordered.join(" / ");
}

function normalizeForComparison(text: string): string {
  return text
    .toLowerCase()
    .replace(/['"`“”‘’.,!?;:()\[\]]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Removes redundant blank-answer boilerplate and duplicated `Model answer:` /
 * `Model translation:` tails from feedback so explanations add genuine value
 * without repeating the dedicated answer line.
 */
export function sanitizeReviewExplanation(
  explanation: string | undefined,
  targetAnswer: string,
  isUnanswered: boolean,
): string {
  let cleaned = (explanation ?? "").trim();
  if (!cleaned) return "";

  if (isUnanswered) {
    if (
      /^no\s+(?:translation|answer)\s+(?:entered|provided)\b/i.test(cleaned) ||
      /^(?:answer|translation)\s+was\s+left\s+blank\b/i.test(cleaned)
    ) {
      return "";
    }
  }

  // Strip trailing "Model answer: '...'" or "Model translation: ..." blocks (defensive for legacy rows)
  cleaned = cleaned
    .replace(/\s*(?:model\s+(?:answer|translation)|correct\s+answer)\s*:\s*['"“”‘’]?[\s\S]*$/i, "")
    .trim();

  // Fix accidental double period or quote-period artifacts (e.g. ".'." or "..")
  cleaned = cleaned.replace(/(['"”’])\.+$/g, "$1").replace(/(?<!\.)\.\.$/g, ".").trim();

  if (!cleaned) return "";
  if (/^no\s+(?:translation|answer)\s+(?:entered|provided)\.?$/i.test(cleaned)) return "";

  const normCleaned = normalizeForComparison(cleaned);
  const normTarget = normalizeForComparison(targetAnswer);
  if (normTarget && normCleaned === normTarget) return "";

  return cleaned;
}

export function computeGrammarTopicBreakdown(items: ReviewItemViewModel[]): GrammarTopicBreakdownEntry[] {
  const byKey = new Map<string, GrammarTopicBreakdownEntry>();

  for (const item of items) {
    const parsed = parsePromptPrefixes(item.prompt);
    const rawTopic = parsed.topicTag ?? item.topicTag?.trim();
    if (!rawTopic) continue;
    const match = rawTopic.match(GRAMMAR_TOPIC_LABEL_RE);
    if (!match) continue;

    const order = Number(match[1]);
    const canonicalLabel = `C${order}. ${match[2].trim()}`;
    const key = `c${order}`;
    const effective = resolveEffectiveStatus(item);
    const entry = byKey.get(key) ?? {
      key,
      order,
      label: canonicalLabel,
      correct: 0,
      total: 0,
      percent: 0,
    };
    entry.total += 1;
    if (effective === "correct") entry.correct += 1;
    entry.percent = entry.total > 0 ? Math.round((entry.correct / entry.total) * 100) : 0;
    byKey.set(key, entry);
  }

  return Array.from(byKey.values()).sort((a, b) => a.order - b.order);
}

function getInitialFilter(items: ReviewItemViewModel[]): ResultsFilterMode {
  let hasIncorrect = false;
  let hasUnanswered = false;
  for (const item of items) {
    const status = resolveEffectiveStatus(item);
    if (status === "incorrect" || status === "partial") {
      hasIncorrect = true;
      break;
    }
    if (status === "unanswered") {
      hasUnanswered = true;
    }
  }
  if (hasIncorrect) return "incorrect";
  if (hasUnanswered) return "unanswered";
  return "all";
}

type TranslateFn = (key: string, values?: Record<string, string | number>) => string;

function pillLabel(item: ReviewItemViewModel, status: ReviewItemStatus, t: TranslateFn): string {
  if (status === "unanswered") {
    return item.scoreText ? `${t("unanswered")} · ${item.scoreText}` : t("unanswered");
  }
  if (item.scoreText) return item.scoreText;
  const base =
    status === "correct"
      ? t("correct")
      : status === "partial"
        ? t("partialCredit")
        : status === "pending"
          ? t("entryPendingShort")
          : t("incorrect");
  if (typeof item.scorePercent === "number" && (status === "partial" || status === "incorrect")) {
    return `${base} · ${Math.round(item.scorePercent)}%`;
  }
  return base;
}

function ReviewItemExtras({
  item,
  effectiveStatus,
  finalized,
  onAppeal,
  testIdPrefix,
}: {
  item: ReviewItemViewModel;
  effectiveStatus: ReviewItemStatus;
  finalized: boolean;
  onAppeal?: (itemId: string, note: string, partKey: string) => Promise<void> | void;
  testIdPrefix: string;
}) {
  const t = useTranslations("generalEnglish");
  const [open, setOpen] = React.useState(false);
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(false);
  const [localPending, setLocalPending] = React.useState(false);

  const baseAppeal = item.appealStatus ?? "none";
  const appealStatus = localPending && baseAppeal === "none" ? "pending" : baseAppeal;
  const canAppeal =
    Boolean(onAppeal) &&
    !finalized &&
    appealStatus === "none" &&
    (effectiveStatus === "incorrect" || effectiveStatus === "partial");
  const reviewedByTeacher = item.gradedBy === "teacher";

  const submit = async () => {
    if (!onAppeal) return;
    setBusy(true);
    setError(false);
    try {
      await onAppeal(item.id, note.trim().slice(0, 500), item.partKey);
      setLocalPending(true);
      setOpen(false);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {item.gradedBy === "fallback" && (
          <Badge
            variant="warning"
            size="sm"
            data-testid={`${testIdPrefix}-review-gradedby-${item.id}`}
            className="text-[11px]"
          >
            {t("gradedByFallback")}
          </Badge>
        )}
        {item.gradedBy === "ai" && (
          <Badge
            variant="neutral"
            size="sm"
            data-testid={`${testIdPrefix}-review-gradedby-${item.id}`}
            className="text-[11px]"
          >
            {t("gradedByAi")}
          </Badge>
        )}
        {reviewedByTeacher && (
          <Badge
            variant="success"
            size="sm"
            data-testid={`${testIdPrefix}-review-gradedby-${item.id}`}
            className="text-[11px]"
          >
            {t("reviewedByTeacher")}
          </Badge>
        )}
        {appealStatus === "pending" && (
          <Badge variant="warning" size="sm" data-testid={`${testIdPrefix}-appeal-status-${item.id}`} className="text-[11px]">
            {t("appealPending")}
          </Badge>
        )}
        {appealStatus === "accepted" && (
          <Badge variant="success" size="sm" data-testid={`${testIdPrefix}-appeal-status-${item.id}`} className="text-[11px]">
            {t("appealAccepted")}
          </Badge>
        )}
        {appealStatus === "rejected" && (
          <Badge variant="neutral" size="sm" data-testid={`${testIdPrefix}-appeal-status-${item.id}`} className="text-[11px]">
            {t("appealRejected")}
          </Badge>
        )}
        {canAppeal && !open && (
          <button
            type="button"
            data-testid={`${testIdPrefix}-appeal-open-${item.id}`}
            onClick={() => setOpen(true)}
            className="min-h-7 rounded-chip border border-border bg-surface px-2.5 text-[11px] font-semibold text-fg-muted transition-colors hover:border-brand/60 hover:text-fg"
          >
            {t("appealButton")}
          </button>
        )}
      </div>

      {reviewedByTeacher && (
        <div
          data-testid={`${testIdPrefix}-teacher-review-${item.id}`}
          className="rounded-field border border-success-border bg-success-bg/30 px-3 py-2 text-xs text-fg"
        >
          {typeof item.originalScore === "number" && typeof item.score === "number" && (
            <p className="font-semibold tabular-nums">
              {t("teacherScoreChange", {
                from: Math.round(item.originalScore * 100),
                to: Math.round(item.score * 100),
              })}
            </p>
          )}
          {item.teacherComment && <p className="mt-1 text-fg-muted">{item.teacherComment}</p>}
        </div>
      )}

      {open && canAppeal && (
        <div className="space-y-2 rounded-field border border-border bg-bg-subtle/60 p-3">
          <label className="block text-[11px] font-semibold text-fg-muted" htmlFor={`${testIdPrefix}-appeal-note-${item.id}`}>
            {t("appealNoteLabel")}
          </label>
          <textarea
            id={`${testIdPrefix}-appeal-note-${item.id}`}
            data-testid={`${testIdPrefix}-appeal-note-${item.id}`}
            value={note}
            maxLength={500}
            rows={2}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t("appealNotePlaceholder")}
            className="w-full rounded-field border border-border bg-surface px-2.5 py-1.5 text-xs text-fg"
          />
          {error && (
            <p role="alert" className="text-[11px] text-danger">
              {t("appealError")}
            </p>
          )}
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              data-testid={`${testIdPrefix}-appeal-submit-${item.id}`}
              onClick={submit}
              className="min-h-8 rounded-field bg-brand px-3 text-xs font-semibold text-brand-fg disabled:opacity-60"
            >
              {t("appealSubmit")}
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="min-h-8 rounded-field border border-border px-3 text-xs font-semibold text-fg-muted"
            >
              {t("appealCancel")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Filterable Results Review covering Grammar, Reading, and Translation AI Review:
 * - Clickable C1–C8 Grammar Topic Accuracy Breakdown grid
 * - Smart default filter (Incorrect -> Unanswered -> All)
 * - Clean `Correct answer` (Grammar/Reading) vs `Model translation` (Writing) terminology
 * - Neutral `Unanswered` cards with deduplicated explanations
 */
export function ExamResultsReview({
  items,
  parts,
  testIdPrefix = "ge",
  finalized = false,
  onAppeal,
  pdfUrl,
}: ExamResultsReviewProps) {
  const t = useTranslations("generalEnglish");
  const fallbackCount = React.useMemo(
    () => items.filter((item) => item.gradedBy === "fallback").length,
    [items],
  );
  const [filter, setFilter] = React.useState<ResultsFilterMode>(() => getInitialFilter(items));
  const [selectedPart, setSelectedPart] = React.useState<string>("all");
  const [selectedTopicKey, setSelectedTopicKey] = React.useState<string | null>(null);

  const enrichedItems = React.useMemo(
    () =>
      items.map((item) => {
        const parsed = parsePromptPrefixes(item.prompt);
        const effectiveStatus = resolveEffectiveStatus(item);
        const topicTag = parsed.topicTag ?? item.topicTag?.trim();
        const topicMatch = topicTag?.match(GRAMMAR_TOPIC_LABEL_RE);
        const topicKey = topicMatch ? `c${Number(topicMatch[1])}` : null;
        const targetAnswer = formatTargetAnswer(item);
        const cleanExplanation = sanitizeReviewExplanation(
          item.explanation,
          targetAnswer,
          effectiveStatus === "unanswered",
        );
        return {
          item,
          cleanPrompt: parsed.cleanText || item.prompt,
          topicTag,
          topicKey,
          taskTag: parsed.taskTag,
          effectiveStatus,
          targetAnswer,
          cleanExplanation,
        };
      }),
    [items],
  );

  const topicBreakdown = React.useMemo(() => computeGrammarTopicBreakdown(items), [items]);

  const scopedItems = React.useMemo(() => {
    return enrichedItems.filter((entry) => {
      if (selectedPart !== "all" && entry.item.partKey !== selectedPart) return false;
      if (selectedTopicKey && entry.topicKey !== selectedTopicKey) return false;
      return true;
    });
  }, [enrichedItems, selectedPart, selectedTopicKey]);

  const counts = React.useMemo(() => {
    let correct = 0;
    let incorrect = 0;
    let unanswered = 0;
    for (const entry of scopedItems) {
      if (entry.effectiveStatus === "correct") correct += 1;
      else if (entry.effectiveStatus === "incorrect" || entry.effectiveStatus === "partial") incorrect += 1;
      else if (entry.effectiveStatus === "unanswered") unanswered += 1;
    }
    return { all: scopedItems.length, correct, incorrect, unanswered };
  }, [scopedItems]);

  const visibleItems = React.useMemo(() => {
    if (filter === "all") return scopedItems;
    if (filter === "correct") return scopedItems.filter((e) => e.effectiveStatus === "correct");
    if (filter === "unanswered") return scopedItems.filter((e) => e.effectiveStatus === "unanswered");
    return scopedItems.filter((e) => e.effectiveStatus === "incorrect" || e.effectiveStatus === "partial");
  }, [scopedItems, filter]);

  const groupedVisible = React.useMemo(() => {
    const order: string[] = [];
    const map = new Map<string, { key: string; label: string; entries: typeof visibleItems }>();
    for (const entry of visibleItems) {
      const k = entry.item.partKey;
      if (!map.has(k)) {
        order.push(k);
        map.set(k, { key: k, label: entry.item.partLabel, entries: [] });
      }
      map.get(k)!.entries.push(entry);
    }
    return order.map((k) => map.get(k)!);
  }, [visibleItems]);

  const handleSelectTopic = React.useCallback(
    (topicKey: string) => {
      if (selectedTopicKey === topicKey) {
        setSelectedTopicKey(null);
        return;
      }
      setSelectedTopicKey(topicKey);
      setSelectedPart("all");
      // If current status filter would show zero items for this topic, switch to All so items appear immediately
      const topicEntries = enrichedItems.filter((e) => e.topicKey === topicKey);
      const matchesCurrentFilter =
        filter === "all" ||
        (filter === "correct" && topicEntries.some((e) => e.effectiveStatus === "correct")) ||
        (filter === "unanswered" && topicEntries.some((e) => e.effectiveStatus === "unanswered")) ||
        (filter === "incorrect" &&
          topicEntries.some((e) => e.effectiveStatus === "incorrect" || e.effectiveStatus === "partial"));
      if (!matchesCurrentFilter) {
        setFilter("all");
      }
    },
    [enrichedItems, filter, selectedTopicKey],
  );

  if (items.length === 0) return null;

  const filterTabs: Array<{ id: ResultsFilterMode; label: string }> = [
    { id: "all", label: t("filterAll", { count: counts.all }) },
    { id: "incorrect", label: t("filterIncorrect", { count: counts.incorrect }) },
    ...(counts.unanswered > 0 || filter === "unanswered"
      ? [{ id: "unanswered" as const, label: t("filterUnanswered", { count: counts.unanswered }) }]
      : []),
    { id: "correct", label: t("filterCorrect", { count: counts.correct }) },
  ];

  return (
    <div className="space-y-4">
      {fallbackCount > 0 && (
        <div
          data-testid={`${testIdPrefix}-fallback-banner`}
          className="flex items-start gap-2 rounded-field border border-warning-border bg-warning-bg/40 px-3 py-2 text-xs text-warning"
        >
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>{t("fallbackBanner", { count: fallbackCount })}</span>
        </div>
      )}
      {finalized && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-field border border-success-border bg-success-bg/30 px-3 py-2 text-xs">
          <span data-testid={`${testIdPrefix}-finalized-note`} className="font-semibold text-success">
            {t("reviewFinalized")}
          </span>
          {pdfUrl && (
            <a
              href={pdfUrl}
              download
              data-testid={`${testIdPrefix}-download-pdf`}
              className="inline-flex min-h-8 items-center gap-1 rounded-field border border-border bg-surface px-3 font-semibold text-fg hover:border-brand/60"
            >
              <Download className="size-3.5" aria-hidden />
              {t("downloadPdf")}
            </a>
          )}
        </div>
      )}
      {/* Compact Grammar Topic Accuracy Breakdown (C1–C8) */}
      {topicBreakdown.length > 0 && (
        <Card className="space-y-3 p-4 sm:p-5" data-testid={`${testIdPrefix}-topic-breakdown`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-fg">{t("topicBreakdownHeading")}</h3>
              <p className="text-xs text-fg-muted">{t("topicBreakdownHint")}</p>
            </div>
            {selectedTopicKey && (
              <button
                type="button"
                data-testid={`${testIdPrefix}-topic-clear`}
                onClick={() => setSelectedTopicKey(null)}
                className="min-h-8 rounded-chip border border-border bg-surface px-2.5 text-xs font-semibold text-fg-muted transition-colors hover:border-brand/60 hover:text-fg"
              >
                {t("clearTopicFilter")}
              </button>
            )}
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {topicBreakdown.map((topic) => {
              const active = selectedTopicKey === topic.key;
              const tone =
                topic.percent >= 80
                  ? "success"
                  : topic.percent >= 50
                    ? "warning"
                    : "danger";
              const barColor =
                tone === "success"
                  ? "bg-success"
                  : tone === "warning"
                    ? "bg-warning"
                    : "bg-danger";
              const textColor =
                tone === "success"
                  ? "text-success"
                  : tone === "warning"
                    ? "text-warning"
                    : "text-danger";
              return (
                <button
                  key={topic.key}
                  type="button"
                  aria-pressed={active}
                  data-testid={`${testIdPrefix}-topic-card-${topic.key}`}
                  onClick={() => handleSelectTopic(topic.key)}
                  className={cn(
                    "bw-card-interactive flex items-center gap-3 rounded-field border p-3 text-left transition-colors active:scale-[0.99]",
                    active
                      ? "border-brand bg-brand-subtle/40 ring-1 ring-brand/40"
                      : "border-border bg-bg-subtle/50 hover:border-brand/50 hover:bg-surface-hover",
                  )}
                >
                  <CircularProgressRing
                    value={topic.percent}
                    size={46}
                    strokeWidth={4.5}
                    tone={tone}
                    ariaLabel={topic.label}
                    label={<span className="text-[11px] font-bold">{topic.percent}%</span>}
                  />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold text-fg" title={topic.label}>
                        {topic.label}
                      </span>
                      <span className={cn("shrink-0 font-mono text-[11px] font-bold tabular-nums", textColor)}>
                        {topic.correct}/{topic.total}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-border">
                      <div
                        data-testid={`${testIdPrefix}-topic-bar-${topic.key}`}
                        className={cn("h-full w-full origin-left rounded-full transition-transform duration-300", barColor)}
                        style={{ transform: `scaleX(${Math.max(0, Math.min(1, topic.percent / 100))})` }}
                      />
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </Card>
      )}

      {/* Detailed Answer Review Card */}
      <Card className="space-y-4 p-4 sm:p-5" data-testid={`${testIdPrefix}-results-review`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-bold text-fg sm:text-base">{t("resultsReviewHeading")}</h3>

          {/* All / Incorrect / Unanswered / Correct Filter Tabs */}
          <div
            role="tablist"
            aria-label={t("resultsReviewHeading")}
            className="inline-flex flex-wrap items-center gap-1 rounded-field border border-border bg-bg-subtle p-1"
          >
            {filterTabs.map((tab) => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`${testIdPrefix}-results-filter-${tab.id}`}
                  onClick={() => setFilter(tab.id)}
                  className={cn(
                    "relative min-h-8 rounded-field px-3 text-xs font-semibold tabular-nums transition-colors",
                    active
                      ? "text-brand-fg"
                      : "text-fg-muted hover:text-fg",
                  )}
                >
                  {active ? (
                    <SharedTabPill
                      layoutId={`${testIdPrefix}-results-filter-pill`}
                      className="rounded-field bg-brand shadow-xs"
                    />
                  ) : null}
                  <span className="relative z-10">{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Part selector pills */}
        {parts.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid={`${testIdPrefix}-results-part-all`}
              onClick={() => {
                setSelectedPart("all");
                setSelectedTopicKey(null);
              }}
              className={cn(
                "min-h-8 rounded-chip border px-2.5 text-xs font-semibold transition-colors",
                selectedPart === "all" && !selectedTopicKey
                  ? "border-brand bg-brand-subtle text-brand-subtle-fg"
                  : "border-border bg-surface text-fg-muted hover:text-fg",
              )}
            >
              {t("allPartsFilter")}
            </button>
            {parts.map((part) => {
              const active = selectedPart === part.key;
              return (
                <button
                  key={part.key}
                  type="button"
                  data-testid={`${testIdPrefix}-results-part-${part.key}`}
                  onClick={() => {
                    setSelectedPart(part.key);
                    setSelectedTopicKey(null);
                  }}
                  className={cn(
                    "min-h-8 rounded-chip border px-2.5 text-xs font-semibold transition-colors",
                    active
                      ? "border-brand bg-brand-subtle text-brand-subtle-fg"
                      : "border-border bg-surface text-fg-muted hover:text-fg",
                  )}
                >
                  {part.label}
                </button>
              );
            })}
          </div>
        )}

        {/* Filtered items */}
        {groupedVisible.length === 0 ? (
          <div
            data-testid={`${testIdPrefix}-results-empty-filter`}
            className="flex items-center gap-2 rounded-field border border-border bg-bg-subtle p-4 text-sm text-fg-muted"
          >
            {filter === "incorrect" ? (
              <>
                <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden />
                <span className="font-medium text-fg">{t("allAnswersCorrect")}</span>
              </>
            ) : (
              <span>{t("noItemsForFilter")}</span>
            )}
          </div>
        ) : (
          <div className="space-y-5">
            {groupedVisible.map((group) => (
              <section
                key={group.key}
                data-testid={`${testIdPrefix}-results-section-${group.key}`}
                className="space-y-2.5"
              >
                <div className="flex items-center justify-between border-b border-border pb-1.5">
                  <h4 className="text-xs font-bold uppercase tracking-wide text-fg-muted">{group.label}</h4>
                  <Badge variant="outline" size="sm" className="tabular-nums">
                    {group.entries.length}
                  </Badge>
                </div>
                <div className="space-y-2.5">
                  {group.entries.map(({ item, cleanPrompt, topicTag, taskTag, effectiveStatus, targetAnswer, cleanExplanation }) => {
                    const showTargetAnswer =
                      Boolean(targetAnswer) && (effectiveStatus !== "correct" || Boolean(item.isTranslation));
                    const badgeNormalized = (item.badgeText ?? "").trim().toLowerCase();
                    const showItemBadge =
                      Boolean(item.badgeText) &&
                      badgeNormalized !== (topicTag ?? "").toLowerCase() &&
                      badgeNormalized !== (taskTag ?? "").toLowerCase();

                    return (
                      <div
                        key={item.id}
                        data-testid={`${testIdPrefix}-review-item-${item.id}`}
                        data-status={effectiveStatus}
                        className={cn(
                          "space-y-2.5 rounded-field border p-3.5 text-sm",
                          effectiveStatus === "correct"
                            ? "border-success-border bg-success-bg/25"
                            : effectiveStatus === "partial"
                              ? "border-warning-border bg-warning-bg/25"
                              : effectiveStatus === "incorrect"
                                ? "border-danger-border bg-danger-bg/25"
                                : "border-border bg-bg-subtle/40",
                        )}
                      >
                        {/* Compact header: #number, topic/task/type badges, status pill */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-bold tabular-nums text-fg-muted">#{item.number}</span>
                            {topicTag && (
                              <Badge
                                variant="neutral"
                                size="sm"
                                data-testid={`${testIdPrefix}-review-topic-${item.id}`}
                                className="text-[11px] font-medium"
                              >
                                {topicTag}
                              </Badge>
                            )}
                            {taskTag && (
                              <Badge
                                variant="neutral"
                                size="sm"
                                data-testid={`${testIdPrefix}-review-task-${item.id}`}
                                className="text-[11px] font-medium"
                              >
                                {taskTag}
                              </Badge>
                            )}
                            {showItemBadge && (
                              <Badge variant="outline" size="sm" className="text-[11px]">
                                {item.badgeText}
                              </Badge>
                            )}
                          </div>
                          <span
                            data-testid={`${testIdPrefix}-review-status-${item.id}`}
                            className={cn(
                              "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold tabular-nums",
                              effectiveStatus === "correct"
                                ? "border-success-border bg-success-bg text-success"
                                : effectiveStatus === "partial"
                                  ? "border-warning-border bg-warning-bg text-warning"
                                  : effectiveStatus === "incorrect"
                                    ? "border-danger-border bg-danger-bg text-danger"
                                    : "border-border bg-bg-subtle text-fg-muted",
                            )}
                          >
                            {effectiveStatus === "correct" ? (
                              <Check className="size-3" aria-hidden />
                            ) : effectiveStatus === "partial" ? (
                              <Sparkles className="size-3" aria-hidden />
                            ) : effectiveStatus === "incorrect" ? (
                              <X className="size-3" aria-hidden />
                            ) : effectiveStatus === "unanswered" ? (
                              <MinusCircle className="size-3" aria-hidden />
                            ) : null}
                            <span data-testid={`${testIdPrefix}-review-pill-text-${item.id}`}>
                              {pillLabel(item, effectiveStatus, t)}
                            </span>
                          </span>
                        </div>

                        {/* Clean prompt text without bracket tags */}
                        <p className="font-medium leading-snug text-fg">{cleanPrompt}</p>

                        {/* Side-by-side Your answer -> Correct answer / Model translation pills */}
                        <div className={cn("grid gap-2", showTargetAnswer && "sm:grid-cols-2")}>
                          <div
                            className={cn(
                              "rounded-field border px-3 py-2 text-xs",
                              effectiveStatus === "correct"
                                ? "border-success-border bg-success-bg/50"
                                : effectiveStatus === "partial"
                                  ? "border-warning-border bg-warning-bg/50"
                                  : effectiveStatus === "incorrect"
                                    ? "border-danger-border bg-danger-bg/50"
                                    : "border-border bg-bg-subtle",
                            )}
                          >
                            <span className="block text-[11px] font-semibold text-fg-muted">
                              {item.isTranslation ? t("yourTranslation") : t("yourAnswer")}
                            </span>
                            <span
                              className={cn(
                                "mt-0.5 block font-semibold",
                                effectiveStatus === "correct"
                                  ? "text-success"
                                  : effectiveStatus === "partial"
                                    ? "text-warning"
                                    : effectiveStatus === "incorrect"
                                      ? "text-danger"
                                      : "italic text-fg-muted",
                              )}
                            >
                              {item.userAnswer?.trim() ? item.userAnswer : t("noAnswer")}
                            </span>
                          </div>

                          {showTargetAnswer && (
                            <div
                              data-testid={`${testIdPrefix}-review-target-${item.id}`}
                              className="rounded-field border border-success-border bg-success-bg/50 px-3 py-2 text-xs"
                            >
                              <span className="block text-[11px] font-semibold text-fg-muted">
                                {item.isTranslation ? t("modelTranslation") : t("correctAnswer")}
                              </span>
                              <span className="mt-0.5 block font-semibold text-success">
                                {targetAnswer}
                              </span>
                            </div>
                          )}
                        </div>

                        {/* Subtle muted explanation callout (suppressed when redundant) */}
                        {cleanExplanation && (
                          <p
                            data-testid={`${testIdPrefix}-review-explanation-${item.id}`}
                            className="rounded-field border border-border/80 bg-bg-subtle/60 px-3 py-2 text-xs leading-relaxed text-fg-muted"
                          >
                            {cleanExplanation}
                          </p>
                        )}

                        <ReviewItemExtras
                          item={item}
                          effectiveStatus={effectiveStatus}
                          finalized={finalized}
                          onAppeal={onAppeal}
                          testIdPrefix={testIdPrefix}
                        />

                        {item.errorHighlights && item.errorHighlights.length > 0 && (
                          <ul className="space-y-1">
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
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
