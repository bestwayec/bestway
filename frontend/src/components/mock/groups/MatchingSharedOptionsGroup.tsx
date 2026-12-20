"use client";

import * as React from "react";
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
import { parseSharedOptionEntry } from "./group-adapter";

export function MatchingSharedOptionsGroup({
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
  const bank = group.sharedOptionBank;
  const parsedBank = React.useMemo(
    () => bank.map((opt, idx) => parseSharedOptionEntry(opt, idx)),
    [bank],
  );
  const hasDescriptions = parsedBank.some((entry) => Boolean(entry.label));

  return (
    <div data-testid="matching-shared-options-group" className="space-y-3">
      {parsedBank.length > 0 && (
        <section
          data-testid="matching-options-box"
          aria-label={tg("matchingOptionBank")}
          className="rounded-field border border-border bg-bg-subtle p-3 sm:p-3.5"
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-bold uppercase tracking-wide text-fg">
              {tg("matchingOptionBank")}
            </h4>
            <span className="text-xs text-fg-muted">
              {group.optionsReusable === false
                ? tg("optionsOnceHint")
                : tg("optionsReusableHint")}
            </span>
          </div>

          {hasDescriptions ? (
            <ul className="grid gap-1.5 sm:grid-cols-2">
              {parsedBank.map((entry, idx) => (
                <li
                  key={`${entry.code}-${idx}`}
                  className="flex items-start gap-2 rounded-field border border-border/70 bg-surface px-2.5 py-1.5 text-sm text-fg"
                >
                  <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded border border-border-strong bg-bg-subtle text-xs font-bold tabular-nums text-fg">
                    {entry.code}
                  </span>
                  <span className="min-w-0 flex-1 leading-snug">
                    <AnnotatableQuestionText
                      inline
                      text={entry.label}
                      skill={skill}
                      attemptId={attemptId}
                      questionId={`${group.id}.opt.${idx}`}
                      storageSuffix="bank"
                      locationLabel={tg("matchingOptionBank")}
                    />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {parsedBank.map((entry) => (
                <span
                  key={entry.code}
                  className="inline-flex size-7 items-center justify-center rounded border border-border-strong bg-surface text-xs font-bold text-fg"
                >
                  {entry.code}
                </span>
              ))}
            </div>
          )}
        </section>
      )}

      <div className="divide-y divide-border/60 rounded-field border border-border bg-surface px-3">
        {group.questions.map((q) => {
          const numberLabel = q.displayNumber ?? q.number;
          const value = answers[q.id] ?? "";
          const answered = Boolean(value.trim());
          const qOptions = (q.options?.length ? q.options : bank).filter(Boolean);
          const entries = qOptions.map((opt, idx) => parseSharedOptionEntry(opt, idx));
          const unavailable =
            group.optionsReusable === false
              ? usedMatchingOptions(group.questions, answers, q.id)
              : [];
          const useSelect = entries.length > 10;
          const loc = `${group.title ? `${group.title} · ` : ""}Q${numberLabel}`;
          const rState = review?.getQuestionState(q.id);
          const isReadOnly = Boolean(review && (!rState || !rState.retryEditable));

          return (
            <div
              key={q.id}
              id={`q-${q.id}`}
              data-q-row
              data-matching-row
              onClick={() => review?.onLocate?.(q.id)}
              className="scroll-mt-[var(--bw-sticky-offset,7rem)] py-2"
            >
              <div className="w-full min-w-0">
                <div className="flex w-full min-w-0 items-start gap-2.5">
                  <span
                    className={cn(
                      "mt-0.5 grid h-7 min-w-7 shrink-0 place-items-center rounded-field px-1 text-xs font-bold tabular-nums sm:text-sm",
                      reviewNumberBadgeClasses(rState, answered),
                    )}
                  >
                    {numberLabel}
                  </span>
                  <div className="w-full min-w-0 flex-1 break-words pt-0.5 text-sm leading-snug text-fg sm:text-[15px]">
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

                <div className="mt-3 flex w-full min-w-0 flex-wrap items-center gap-2">
                  {useSelect ? (
                    (() => {
                      const selectedEntry = entries.find(
                        (entry) =>
                          value === entry.raw ||
                          value.trim().toUpperCase() === entry.code.toUpperCase(),
                      );
                      const selectValue = selectedEntry?.raw ?? value;
                      return (
                        <select
                          aria-label={tg("questionOptions", { number: numberLabel })}
                          value={selectValue}
                          disabled={isReadOnly}
                          onChange={(event) => {
                            if (isReadOnly) return;
                            onAnswer(q.id, event.target.value);
                          }}
                          className={cn(
                            "h-9 max-w-44 rounded-field border border-border bg-surface px-2 text-sm text-fg",
                            reviewInputClasses(rState),
                          )}
                        >
                          <option value="">{tg("chooseMatchingOption")}</option>
                          {entries.map((entry) => (
                            <option
                              key={entry.raw}
                              value={entry.raw}
                              disabled={entry.raw !== selectValue && unavailable.includes(entry.raw)}
                            >
                              {entry.code}
                            </option>
                          ))}
                        </select>
                      );
                    })()
                  ) : (
                    <div
                      className="flex min-w-0 flex-wrap gap-2"
                      role="radiogroup"
                      aria-label={tg("questionOptions", { number: numberLabel })}
                    >
                      {entries.map((entry) => {
                        const checked =
                          value === entry.raw ||
                          value.trim().toUpperCase() === entry.code.toUpperCase();
                        const isUnavailable = unavailable.includes(entry.raw) && !checked;
                        return (
                          <button
                            key={entry.raw}
                            type="button"
                            disabled={isReadOnly || isUnavailable}
                            aria-pressed={checked}
                            data-testid={`matching-opt-${q.id}-${entry.code}`}
                            title={entry.label ? `${entry.code}: ${entry.label}` : entry.code}
                            onClick={() => {
                              if (isReadOnly) return;
                              onAnswer(q.id, checked ? "" : entry.raw);
                            }}
                            className={cn(
                              "flex size-8 items-center justify-center rounded-md border text-xs font-bold transition-colors touch-manipulation max-md:size-9 disabled:cursor-default",
                              checked
                                ? rState
                                  ? rState.showCorrectCheck
                                    ? "border-success bg-success text-white shadow-xs"
                                    : "border-danger bg-danger text-white shadow-xs"
                                  : "border-brand bg-brand text-brand-fg shadow-xs"
                                : isUnavailable
                                  ? "cursor-not-allowed border-border/40 bg-bg-subtle/50 text-fg-muted/40 opacity-45"
                                  : "border-border bg-surface text-fg hover:border-brand/60 hover:bg-surface-hover",
                            )}
                          >
                            {entry.code}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  <span className="ml-auto shrink-0">
                    {review ? (
                      <ReviewInlinePill questionId={q.id} state={rState} onLocate={review.onLocate} />
                    ) : (
                      <QuestionFlagButton
                        isFlagged={flaggedQuestions?.has(q.id)}
                        onToggle={onToggleFlag ? () => onToggleFlag(q.id) : undefined}
                      />
                    )}
                  </span>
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
