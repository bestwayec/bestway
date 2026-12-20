"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { RevealAnswer } from "@/components/mock/practice-tools";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  CompletionGappedDocument,
  GroupWordLimitBanner,
  PromptWithInlineGap,
  QuestionFlagButton,
  ReviewInlinePill,
  reviewInputClasses,
  reviewNumberBadgeClasses,
  type GroupRendererProps,
} from "./CompletionShared";

export function NoteSummaryCompletionGroup({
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
  const unplacedQuestions = group.hasGappedHtml
    ? group.questions.filter(
        (q) => !group.gapNumberSet.has(q.number) && !group.gapNumberSet.has(q.displayNumber),
      )
    : group.questions;

  return (
    <div
      data-testid="note-summary-completion-group"
      className="rounded-field border border-border bg-surface p-3 sm:p-4"
    >
      <GroupWordLimitBanner group={group} testId="note-summary-word-limit" />

      {group.hasGappedHtml && (
        <CompletionGappedDocument
          group={group}
          skill={skill}
          attemptId={attemptId}
          answers={answers}
          onAnswer={onAnswer}
          practice={practice}
          review={review}
          className="leading-relaxed text-fg [&_ol]:list-decimal [&_ol]:space-y-1.5 [&_ol]:pl-5 [&_p]:my-2 [&_ul]:list-disc [&_ul]:space-y-1.5 [&_ul]:pl-5"
        />
      )}

      {unplacedQuestions.length > 0 && (
        <ul
          className={cn(
            "divide-y divide-border/60",
            group.hasGappedHtml && "mt-4 border-t border-border/60 pt-2",
          )}
        >
          {unplacedQuestions.map((q) => {
            const numberLabel = q.displayNumber ?? q.number;
            const value = answers[q.id] ?? "";
            const answered = Boolean(value.trim());
            const prompt = (q.prompt ?? "").trim();
            const loc = `${group.title ? `${group.title} · ` : ""}Q${numberLabel}`;
            const rState = review?.getQuestionState(q.id);
            const isReadOnly = Boolean(review && (!rState || !rState.retryEditable));
            const inputField = (
              <span className="inline-flex max-w-full items-center gap-1 align-baseline">
                <Input
                  value={value}
                  readOnly={isReadOnly}
                  onChange={(event) => {
                    if (isReadOnly) return;
                    onAnswer(q.id, event.target.value);
                  }}
                  aria-label={tg("answerFor", { number: numberLabel })}
                  autoComplete="off"
                  spellCheck={false}
                  className={cn(
                    "mx-1 inline-flex h-8 min-h-8 w-32 min-w-[6.5rem] max-w-full px-2 py-0 align-baseline text-sm sm:w-40 sm:text-base",
                    !rState && answered && "border-brand/60",
                    reviewInputClasses(rState),
                  )}
                />
                <ReviewInlinePill questionId={q.id} state={rState} onLocate={review?.onLocate} />
              </span>
            );

            return (
              <li
                key={q.id}
                id={`q-${q.id}`}
                data-q-row
                data-answered={answered || undefined}
                onClick={() => review?.onLocate?.(q.id)}
                className="scroll-mt-[var(--bw-sticky-offset,7rem)] py-2.5"
              >
                <div className="flex items-start gap-2.5">
                  <span
                    className={cn(
                      "mt-0.5 grid h-7 min-w-7 shrink-0 place-items-center rounded-field px-1 text-xs font-bold tabular-nums sm:text-sm",
                      reviewNumberBadgeClasses(rState, answered),
                    )}
                  >
                    {numberLabel}
                  </span>
                  <div className="min-w-0 flex-1 whitespace-pre-line text-sm leading-8 text-fg sm:text-base sm:leading-9">
                    <PromptWithInlineGap
                      prompt={prompt}
                      skill={skill}
                      attemptId={attemptId}
                      questionId={q.id}
                      locationLabel={loc}
                      inputField={inputField}
                    />
                  </div>
                  {!review && (
                    <QuestionFlagButton
                      isFlagged={flaggedQuestions?.has(q.id)}
                      onToggle={onToggleFlag ? () => onToggleFlag(q.id) : undefined}
                    />
                  )}
                </div>
                {practice && (skill === "listening" || skill === "reading") && (
                  <div className="sm:pl-9">
                    <RevealAnswer
                      attemptId={attemptId}
                      questionId={q.id}
                      initiallyRevealed={practice.revealed.has(q.id)}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
