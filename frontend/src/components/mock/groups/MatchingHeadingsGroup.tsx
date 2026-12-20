"use client";

import * as React from "react";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { usedMatchingOptions } from "@/lib/objective-question";
import { cn } from "@/lib/utils";
import {
  AnnotatableQuestionText,
  PracticeInlineReveal,
  QuestionFlagButton,
  ReviewInlinePill,
  reviewInputClasses,
  reviewNumberBadgeClasses,
  type GroupRendererProps,
} from "./CompletionShared";
import { parseMatchingHeadingOption } from "./group-adapter";

export function MatchingHeadingsGroup({
  group,
  skill,
  attemptId,
  answers,
  onAnswer,
  flaggedQuestions,
  onToggleFlag,
  practice,
  review,
}: GroupRendererProps) {
  const tg = useTranslations("mock.runnerUx");
  const [selectedHeading, setSelectedHeading] = React.useState<string | null>(null);
  const [activeSlotId, setActiveSlotId] = React.useState<string | null>(null);

  const bank = React.useMemo(() => {
    const base =
      group.sharedOptionBank.length > 0
        ? group.sharedOptionBank
        : Array.from(new Set(group.questions.flatMap((q) => q.options ?? [])));
    return base.map((opt, idx) => parseMatchingHeadingOption(opt, idx));
  }, [group.sharedOptionBank, group.questions]);

  const bankByRaw = React.useMemo(
    () => new Map(bank.map((entry) => [entry.raw, entry])),
    [bank],
  );
  const bankByNumeral = React.useMemo(
    () => new Map(bank.map((entry) => [entry.numeral.toLowerCase(), entry])),
    [bank],
  );
  const resolveHeadingEntry = React.useCallback(
    (rawValue: string) => {
      const trimmed = rawValue.trim();
      if (!trimmed) return undefined;
      return bankByRaw.get(rawValue) ?? bankByRaw.get(trimmed) ?? bankByNumeral.get(trimmed.toLowerCase());
    },
    [bankByNumeral, bankByRaw],
  );

  const reusable = group.optionsReusable === true;
  const usedValues = React.useMemo(() => {
    const set = new Set<string>();
    for (const q of group.questions) {
      const val = (answers[q.id] ?? "").trim();
      if (!val) continue;
      set.add(val);
      const matched = resolveHeadingEntry(val);
      if (matched) set.add(matched.raw);
    }
    return set;
  }, [answers, group.questions, resolveHeadingEntry]);

  const canEditQuestion = (qid: string) => {
    if (!review) return true;
    return Boolean(review.getQuestionState(qid)?.retryEditable);
  };

  const isUnavailableForQuestion = (questionId: string, raw: string) => {
    if (reusable) return false;
    const entry = resolveHeadingEntry(raw);
    const current = (answers[questionId] ?? "").trim();
    const currentEntry = current ? resolveHeadingEntry(current) : undefined;
    if (current === raw || (entry && currentEntry?.raw === entry.raw)) return false;
    return usedValues.has(raw) || Boolean(entry && usedValues.has(entry.raw));
  };

  const handleHeadingClick = (raw: string) => {
    if (review && !review.retryMode) return;
    if (activeSlotId && canEditQuestion(activeSlotId)) {
      if (isUnavailableForQuestion(activeSlotId, raw)) return;
      onAnswer(activeSlotId, raw);
      setActiveSlotId(null);
      setSelectedHeading(null);
      return;
    }
    if (!reusable && usedValues.has(raw)) {
      if (selectedHeading === raw) setSelectedHeading(null);
      return;
    }
    setSelectedHeading((cur) => (cur === raw ? null : raw));
  };

  const handleSlotClick = (questionId: string) => {
    if (!canEditQuestion(questionId)) return;
    if (selectedHeading) {
      if (isUnavailableForQuestion(questionId, selectedHeading)) return;
      onAnswer(questionId, selectedHeading);
      setSelectedHeading(null);
      setActiveSlotId(null);
      return;
    }
    setActiveSlotId((cur) => (cur === questionId ? null : questionId));
  };

  return (
    <div data-testid="matching-headings-group" className="space-y-3">
      {bank.length > 0 && (
        <section
          data-testid="headings-list-panel"
          aria-label={tg("headingsListTitle")}
          className="rounded-field border border-border bg-bg-subtle p-3"
        >
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <h4 className="text-xs font-bold uppercase tracking-wide text-fg">
              {tg("headingsListTitle")}
            </h4>
            <span className="text-xs text-fg-muted">
              {tg("headingsInstructionHint")}
            </span>
          </div>

          <div className="space-y-1.5">
            {bank.map((entry, idx) => {
              const isUsed = !reusable && usedValues.has(entry.raw);
              const isSelected = selectedHeading === entry.raw;
              return (
                <button
                  key={`${entry.numeral}-${idx}`}
                  type="button"
                  draggable={(!review || review.retryMode) && !isUsed}
                  disabled={Boolean(review && !review.retryMode)}
                  data-testid={`heading-pill-${idx}`}
                  data-used={isUsed || undefined}
                  aria-pressed={isSelected}
                  onDragStart={(event) => {
                    if (isUsed) {
                      event.preventDefault();
                      return;
                    }
                    event.dataTransfer.setData("text/plain", entry.raw);
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  onClick={() => handleHeadingClick(entry.raw)}
                  className={cn(
                    "flex w-full items-start gap-2 rounded-field border px-2.5 py-1.5 text-left text-sm transition-colors touch-manipulation disabled:cursor-default",
                    isSelected
                      ? "border-brand bg-brand text-brand-fg shadow-xs"
                      : isUsed
                        ? "border-border/50 bg-surface/60 text-fg-muted opacity-50 hover:opacity-80"
                        : "border-border bg-surface text-fg hover:border-brand/60 hover:bg-surface-hover",
                  )}
                >
                  <span
                    className={cn(
                      "mt-0.5 inline-flex min-w-6 shrink-0 items-center justify-center rounded border px-1 text-xs font-bold",
                      isSelected
                        ? "border-brand-fg/30 bg-brand-fg/15 text-brand-fg"
                        : "border-border-strong bg-bg-subtle text-fg",
                    )}
                  >
                    {entry.numeral}
                  </span>
                  <span className={cn("min-w-0 flex-1 break-words leading-snug", isUsed && "line-through")}>
                    {entry.label || entry.raw}
                  </span>
                  {isUsed && (
                    <span className="shrink-0 text-[11px] font-medium uppercase tracking-wide">
                      {tg("optionUsed")}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      )}

      <div className="divide-y divide-border/60 rounded-field border border-border bg-surface px-3">
        {group.questions.map((q) => {
          const numberLabel = q.displayNumber ?? q.number;
          const value = answers[q.id] ?? "";
          const assigned = value ? resolveHeadingEntry(value) : undefined;
          const answered = Boolean(value.trim());
          const isTarget = activeSlotId === q.id;
          const loc = `${group.title ? `${group.title} · ` : ""}Q${numberLabel}`;
          const unavailable = reusable
            ? []
            : usedMatchingOptions(group.questions, answers, q.id);
          const rState = review?.getQuestionState(q.id);
          const isReadOnly = Boolean(review && (!rState || !rState.retryEditable));

          return (
            <div
              key={q.id}
              id={`q-${q.id}`}
              data-q-row
              onClick={() => review?.onLocate?.(q.id)}
              className="scroll-mt-[var(--bw-sticky-offset,7rem)] py-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span
                    className={cn(
                      "grid h-7 min-w-7 shrink-0 place-items-center rounded-field px-1 text-xs font-bold tabular-nums sm:text-sm",
                      reviewNumberBadgeClasses(rState, answered),
                    )}
                  >
                    {numberLabel}
                  </span>
                  <div className="min-w-0 flex-1 break-words text-sm font-medium leading-snug text-fg sm:text-[15px]">
                    {q.prompt?.trim() ? (
                      <AnnotatableQuestionText
                        inline
                        text={q.prompt}
                        skill={skill}
                        attemptId={attemptId}
                        questionId={q.id}
                        storageSuffix="prompt"
                        locationLabel={loc}
                      />
                    ) : null}
                  </div>
                </div>

                <div className="flex min-w-0 max-w-full shrink-0 flex-wrap items-center gap-1.5">
                  <div className="flex min-w-0 max-w-full items-center gap-1">
                    <button
                      type="button"
                      disabled={isReadOnly}
                      data-testid={`heading-slot-${q.id}`}
                      aria-pressed={isTarget}
                      onClick={() => handleSlotClick(q.id)}
                      onDragOver={(event) => {
                        if (isReadOnly) return;
                        event.preventDefault();
                        event.dataTransfer.dropEffect = "move";
                      }}
                      onDrop={(event) => {
                        if (isReadOnly) return;
                        event.preventDefault();
                        const dropped = event.dataTransfer.getData("text/plain");
                        if (!dropped) return;
                        if (unavailable.includes(dropped) || isUnavailableForQuestion(q.id, dropped)) return;
                        onAnswer(q.id, dropped);
                        setSelectedHeading(null);
                        setActiveSlotId(null);
                      }}
                      className={cn(
                        "inline-flex min-h-8 min-w-0 max-w-full sm:max-w-64 items-center gap-1.5 rounded-field border px-2.5 py-1 text-left text-xs transition-colors sm:text-sm disabled:cursor-default",
                        rState
                          ? reviewInputClasses(rState)
                          : answered
                            ? "border-brand bg-brand-subtle font-medium text-brand-subtle-fg"
                            : isTarget || selectedHeading
                              ? "border-brand border-dashed bg-brand-subtle/40 text-fg ring-2 ring-brand/25"
                              : "border-border-strong border-dashed bg-bg-subtle text-fg-muted hover:border-brand/60 hover:text-fg",
                      )}
                    >
                      {assigned ? (
                        <>
                          <span className="inline-flex min-w-5 shrink-0 items-center justify-center rounded border border-brand/40 bg-surface px-1 font-bold text-fg">
                            {assigned.numeral}
                          </span>
                          <span className="truncate">
                            {assigned.label || assigned.raw}
                          </span>
                        </>
                      ) : value ? (
                        <span className="truncate">{value}</span>
                      ) : (
                        <span>{tg("headingsDropPlaceholder")}</span>
                      )}
                    </button>

                    {answered && !isReadOnly && (
                      <button
                        type="button"
                        data-testid={`heading-slot-clear-${q.id}`}
                        onClick={() => onAnswer(q.id, "")}
                        aria-label={tg("clearHeadingSlot")}
                        title={tg("clearHeadingSlot")}
                        className="inline-flex size-7 shrink-0 items-center justify-center rounded-field border border-border bg-surface text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                      >
                        <X className="size-3.5" aria-hidden />
                      </button>
                    )}
                  </div>

                  {review ? (
                    <ReviewInlinePill questionId={q.id} state={rState} onLocate={review.onLocate} />
                  ) : (
                    <QuestionFlagButton
                      isFlagged={flaggedQuestions?.has(q.id)}
                      onToggle={onToggleFlag ? () => onToggleFlag(q.id) : undefined}
                    />
                  )}
                </div>
              </div>

              <PracticeInlineReveal
                attemptId={attemptId}
                questionId={q.id}
                skill={skill}
                practice={practice}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
