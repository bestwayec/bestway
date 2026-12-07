"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  objectiveNumberLabel,
  objectiveOptions,
  selectedObjectiveOptions,
  toggleObjectiveOption,
} from "@/lib/objective-question";
import { cn } from "@/lib/utils";
import {
  AnnotatableQuestionText,
  PracticeInlineReveal,
  QuestionFlagButton,
  ReviewInlinePill,
  reviewNumberBadgeClasses,
  type GroupRendererProps,
} from "./CompletionShared";
import { parseMcqOptionBadge, resolveMultiSelectCount } from "./group-adapter";

function shouldIgnoreOptionToggle(target: HTMLElement | null): boolean {
  if (target?.closest("[data-annotation-mark], [data-note-badge]")) {
    return true;
  }
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length >= 2);
}

export function McqGroup({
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
  const multiQuestion = group.questions.find((q) => q.type === "multi_select");
  const hasMultiSelect = Boolean(multiQuestion);
  const groupMultiCount = multiQuestion
    ? resolveMultiSelectCount(
        multiQuestion,
        objectiveOptions(multiQuestion).length,
        group.instructions,
      )
    : 0;
  const instructionsAlreadyStateCount = Boolean(
    group.instructions &&
      /\b(?:choose|select)\s+(?:any\s+)?(?:two|three|four|five|2|3|4|5)\b/i.test(
        group.instructions,
      ),
  );

  return (
    <div
      data-testid="mcq-group"
      data-mcq-mode={hasMultiSelect ? "multi" : "single"}
      className="space-y-2.5"
    >
      {hasMultiSelect && groupMultiCount > 1 && !instructionsAlreadyStateCount && (
        <p
          data-testid="mcq-group-count-hint"
          className="rounded-control border border-border bg-bg-subtle px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-fg"
        >
          {tg("mcqChooseN", { count: groupMultiCount })}
        </p>
      )}

      {group.questions.map((q) => {
        const numberLabel = objectiveNumberLabel(q);
        const options = objectiveOptions(q);
        const isMulti = q.type === "multi_select";
        const maxSelect = isMulti
          ? resolveMultiSelectCount(q, options.length, group.instructions)
          : 1;
        const value = answers[q.id] ?? "";
        const selected = isMulti ? selectedObjectiveOptions(value, options) : value ? [value] : [];
        const answered = selected.length > 0;
        const atSelectionLimit = isMulti && selected.length >= maxSelect;
        const loc = `${group.title ? `${group.title} · ` : ""}Q${numberLabel}`;
        const parsedOptions = options.map((opt, idx) => parseMcqOptionBadge(opt, idx));
        const rState = review?.getQuestionState(q.id);
        const isReadOnly = Boolean(review && (!rState || !rState.retryEditable));

        return (
          <div
            key={q.id}
            id={`q-${q.id}`}
            data-q-row
            data-question-type={q.type}
            onClick={() => review?.onLocate?.(q.id)}
            className={cn(
              "scroll-mt-[var(--bw-sticky-offset,7rem)] rounded-field border px-3 py-2.5 transition-colors",
              rState
                ? rState.showCorrectCheck
                  ? "border-success bg-success-bg/15"
                  : "border-danger bg-danger-bg/10"
                : answered
                  ? "border-brand/40 bg-brand-subtle/20"
                  : "border-border bg-surface",
            )}
          >
            <div className="flex flex-wrap items-start gap-2.5">
              <span
                className={cn(
                  "mt-0.5 grid h-7 min-w-7 shrink-0 place-items-center rounded-field px-1.5 text-xs font-bold tabular-nums sm:text-sm",
                  reviewNumberBadgeClasses(rState, answered),
                )}
              >
                {numberLabel}
              </span>
              <div className="min-w-0 flex-1 pt-0.5 text-sm font-medium leading-snug text-fg sm:text-[15px]">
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
              {isMulti && (
                <span
                  data-testid={`mcq-selected-count-${q.id}`}
                  className="mt-0.5 shrink-0 rounded-full border border-border bg-bg-subtle px-2 py-0.5 text-[11px] font-semibold tabular-nums text-fg-muted"
                >
                  {tg("mcqSelectedOf", { count: selected.length, total: maxSelect })}
                </span>
              )}
              {review ? (
                <ReviewInlinePill questionId={q.id} state={rState} onLocate={review.onLocate} />
              ) : (
                <QuestionFlagButton
                  isFlagged={flaggedQuestions?.has(q.id)}
                  onToggle={onToggleFlag ? () => onToggleFlag(q.id) : undefined}
                />
              )}
            </div>

            <div
              className="mt-2 space-y-1 sm:pl-9"
              role={isMulti ? "group" : "radiogroup"}
              aria-label={tg("questionOptions", { number: numberLabel })}
            >
              {parsedOptions.map((opt, optIdx) => {
                const checked =
                  selected.includes(opt.raw) ||
                  selected.some((s) => s.trim().toUpperCase() === opt.letter.toUpperCase());
                const disabledByLimit = isMulti && atSelectionLimit && !checked;
                const isDisabled = isReadOnly || disabledByLimit;

                return (
                  <button
                    key={`${opt.letter}-${optIdx}`}
                    type="button"
                    role={isMulti ? "checkbox" : "radio"}
                    aria-checked={checked}
                    disabled={isDisabled}
                    data-testid={`mcq-opt-${q.id}-${opt.letter}`}
                    onClick={(event) => {
                      if (isReadOnly) return;
                      if (shouldIgnoreOptionToggle(event.target as HTMLElement | null)) {
                        return;
                      }
                      if (isMulti) {
                        if (!checked && selected.length >= maxSelect) return;
                        onAnswer(q.id, toggleObjectiveOption(value, opt.raw, options));
                      } else {
                        onAnswer(q.id, checked ? "" : opt.raw);
                      }
                    }}
                    className={cn(
                      "flex min-h-9 w-full items-center gap-2.5 rounded-field border px-2.5 py-1.5 text-left text-sm leading-snug transition-colors touch-manipulation disabled:cursor-default",
                      checked
                        ? rState
                          ? rState.showCorrectCheck
                            ? "border-success bg-success-bg/30 font-medium text-fg"
                            : "border-danger bg-danger-bg/25 font-medium text-fg"
                          : "border-brand bg-brand-subtle font-medium text-brand-subtle-fg"
                        : disabledByLimit
                          ? "cursor-not-allowed border-border/50 bg-bg-subtle/40 text-fg-muted opacity-50"
                          : "border-border bg-surface text-fg hover:border-brand/50 hover:bg-bg-subtle",
                    )}
                  >
                    <span
                      className={cn(
                        "grid size-6 shrink-0 place-items-center rounded border text-xs font-bold",
                        checked
                          ? rState
                            ? rState.showCorrectCheck
                              ? "border-success bg-success text-white"
                              : "border-danger bg-danger text-white"
                            : "border-brand bg-brand text-brand-fg"
                          : "border-border-strong bg-bg-subtle text-fg",
                      )}
                    >
                      {opt.letter}
                    </span>
                    {opt.label ? (
                      <span className="min-w-0 flex-1 select-text break-words">
                        <AnnotatableQuestionText
                          inline
                          text={opt.label}
                          skill={skill}
                          attemptId={attemptId}
                          questionId={q.id}
                          storageSuffix={`opt${optIdx}`}
                          locationLabel={loc}
                        />
                      </span>
                    ) : null}
                  </button>
                );
              })}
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
