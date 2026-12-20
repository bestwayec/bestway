"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { objectiveOptions } from "@/lib/objective-question";
import { cn } from "@/lib/utils";
import {
  AnnotatableQuestionText,
  PracticeInlineReveal,
  QuestionFlagButton,
  ReviewInlinePill,
  reviewNumberBadgeClasses,
  type GroupRendererProps,
} from "./CompletionShared";

export function TfngGroup({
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
  const isYesNo = group.questions.some((q) => q.type === "yes_no_notgiven");

  return (
    <div
      data-testid="tfng-group"
      data-tfng-variant={isYesNo ? "ynng" : "tfng"}
      className="divide-y divide-border/60 rounded-field border border-border bg-surface px-3"
    >
      {group.questions.map((q) => {
        const numberLabel = q.displayNumber ?? q.number;
        const value = answers[q.id] ?? "";
        const answered = Boolean(value.trim());
        const options = objectiveOptions(q);
        const loc = `${group.title ? `${group.title} · ` : ""}Q${numberLabel}`;
        const rState = review?.getQuestionState(q.id);
        const isReadOnly = Boolean(review && (!rState || !rState.retryEditable));

        return (
          <div
            key={q.id}
            id={`q-${q.id}`}
            data-q-row
            data-question-type={q.type}
            onClick={() => review?.onLocate?.(q.id)}
            className="scroll-mt-[var(--bw-sticky-offset,7rem)] py-2"
          >
            <div className="flex flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <span
                  className={cn(
                    "mt-0.5 grid h-7 min-w-7 shrink-0 place-items-center rounded-field px-1 text-xs font-bold tabular-nums sm:text-sm",
                    reviewNumberBadgeClasses(rState, answered),
                  )}
                >
                  {numberLabel}
                </span>
                <div className="min-w-0 flex-1 break-words pt-0.5 text-sm leading-snug text-fg sm:text-[15px]">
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

              <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                <div
                  role="radiogroup"
                  aria-label={tg("questionOptions", { number: numberLabel })}
                  data-testid={`tfng-options-${q.id}`}
                  className={cn(
                    "inline-flex shrink-0 rounded-control border p-0.5",
                    rState
                      ? rState.showCorrectCheck
                        ? "border-success bg-success-bg/20"
                        : "border-danger bg-danger-bg/15"
                      : "border-border bg-bg-subtle",
                  )}
                >
                  {options.map((option) => {
                    const checked = value.trim().toLowerCase() === option.trim().toLowerCase();
                    return (
                      <button
                        key={option}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        disabled={isReadOnly}
                        onClick={() => {
                          if (isReadOnly) return;
                          onAnswer(q.id, checked ? "" : option);
                        }}
                        className={cn(
                          "whitespace-nowrap rounded-[calc(var(--radius-control)-2px)] px-2.5 py-1 text-xs font-semibold transition-colors touch-manipulation max-md:py-1.5 disabled:cursor-default",
                          checked
                            ? rState
                              ? rState.showCorrectCheck
                                ? "bg-success text-white shadow-xs"
                                : "bg-danger text-white shadow-xs"
                              : "bg-brand text-brand-fg shadow-xs"
                            : "text-fg-muted hover:bg-surface-hover hover:text-fg",
                        )}
                      >
                        {option}
                      </button>
                    );
                  })}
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
  );
}
