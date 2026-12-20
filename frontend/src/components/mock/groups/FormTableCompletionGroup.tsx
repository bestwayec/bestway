"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { RevealAnswer } from "@/components/mock/practice-tools";
import { splitAtBlank } from "@/components/mock/objective-question-input";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  AnnotatableQuestionText,
  CompletionGappedDocument,
  GroupWordLimitBanner,
  PromptWithInlineGap,
  QuestionFlagButton,
  ReviewInlinePill,
  reviewInputClasses,
  reviewNumberBadgeClasses,
  type GroupRendererProps,
} from "./CompletionShared";

export function FormTableCompletionGroup({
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
  const canPracticeReveal = Boolean(practice && (skill === "listening" || skill === "reading"));

  return (
    <div
      data-testid="form-table-completion-group"
      className="overflow-x-auto rounded-field border border-border bg-surface p-3 sm:p-4"
    >
      <GroupWordLimitBanner group={group} testId="form-table-word-limit" />

      {group.hasGappedHtml && (
        <CompletionGappedDocument
          group={group}
          skill={skill}
          attemptId={attemptId}
          answers={answers}
          onAnswer={onAnswer}
          practice={practice}
          review={review}
          className="text-fg [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-border [&_td]:px-3 [&_td]:py-2 [&_td]:align-middle [&_th]:border [&_th]:border-border [&_th]:bg-bg-subtle [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_th]:font-semibold"
        />
      )}

      {unplacedQuestions.length > 0 && (
        <div className={cn("overflow-x-auto", group.hasGappedHtml && "mt-4 border-t border-border/60 pt-3")}>
          <table className="w-full border-collapse text-sm sm:text-base">
            <tbody>
              {unplacedQuestions.map((q) => {
                const numberLabel = q.displayNumber ?? q.number;
                const value = answers[q.id] ?? "";
                const answered = Boolean(value.trim());
                const prompt = (q.prompt ?? "").trim();
                const parts = splitAtBlank(prompt);
                const loc = `${group.title ? `${group.title} · ` : ""}Q${numberLabel}`;
                const rState = review?.getQuestionState(q.id);
                const isReadOnly = Boolean(review && (!rState || !rState.retryEditable));
                const inputField = (
                  <span className="inline-flex max-w-full items-center gap-1 align-middle">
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
                        "inline-flex h-8 min-h-8 w-32 min-w-[6.5rem] max-w-full px-2 py-0 text-sm sm:w-40 sm:text-base",
                        !rState && answered && "border-brand/60",
                        reviewInputClasses(rState),
                      )}
                    />
                    <ReviewInlinePill questionId={q.id} state={rState} onLocate={review?.onLocate} />
                  </span>
                );
                const revealControl = canPracticeReveal && practice ? (
                  <RevealAnswer
                    attemptId={attemptId}
                    questionId={q.id}
                    initiallyRevealed={practice.revealed.has(q.id)}
                  />
                ) : null;

                return (
                  <tr
                    key={q.id}
                    id={`q-${q.id}`}
                    data-q-row
                    data-answered={answered || undefined}
                    onClick={() => review?.onLocate?.(q.id)}
                    className="scroll-mt-[var(--bw-sticky-offset,7rem)] border-b border-border/70 last:border-b-0"
                  >
                    <td className="w-12 py-2.5 pr-2 align-top">
                      <span
                        className={cn(
                          "mt-0.5 grid h-7 min-w-7 place-items-center rounded-field px-1 text-xs font-bold tabular-nums sm:text-sm",
                          reviewNumberBadgeClasses(rState, answered),
                        )}
                      >
                        {numberLabel}
                      </span>
                    </td>
                    {parts ? (
                      <td colSpan={2} className="min-w-0 break-words py-2.5 pr-2 align-middle leading-relaxed text-fg">
                        <div className={cn(prompt.includes("\n") && "whitespace-pre-line")}>
                          <PromptWithInlineGap
                            prompt={prompt}
                            skill={skill}
                            attemptId={attemptId}
                            questionId={q.id}
                            locationLabel={loc}
                            inputField={<span className="mx-1 inline-block align-middle">{inputField}</span>}
                          />
                        </div>
                        {revealControl}
                      </td>
                    ) : (
                      <>
                        <td className="min-w-0 break-words py-2.5 pr-3 align-middle font-medium text-fg">
                          {prompt ? (
                            <AnnotatableQuestionText
                              inline
                              text={prompt}
                              skill={skill}
                              attemptId={attemptId}
                              questionId={q.id}
                              storageSuffix="prompt"
                              locationLabel={loc}
                            />
                          ) : null}
                        </td>
                        <td className="py-2.5 pr-2 align-middle">
                          <div>{inputField}</div>
                          {revealControl}
                        </td>
                      </>
                    )}
                    <td className="w-10 py-2.5 text-right align-top">
                      <QuestionFlagButton
                        isFlagged={flaggedQuestions?.has(q.id)}
                        onToggle={onToggleFlag ? () => onToggleFlag(q.id) : undefined}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
