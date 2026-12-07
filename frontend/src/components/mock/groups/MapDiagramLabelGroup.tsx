"use client";

import * as React from "react";
import { AlertTriangle } from "lucide-react";
import { useTranslations } from "next-intl";
import { GroupImage } from "@/components/mock/group-image";
import { RevealAnswer } from "@/components/mock/practice-tools";
import { Input } from "@/components/ui/input";
import { usedMatchingOptions } from "@/lib/objective-question";
import { cn } from "@/lib/utils";
import {
  AnnotatableQuestionText,
  CompletionGappedDocument,
  GroupWordLimitBanner,
  PracticeGroupAnswers,
  PromptWithInlineGap,
  QuestionFlagButton,
  ReviewInlinePill,
  reviewInputClasses,
  reviewNumberBadgeClasses,
  type GroupRendererProps,
} from "./CompletionShared";

export function MapDiagramLabelGroup({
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
  const mode = group.mapInputMode ?? "word_input";
  const isLetterSelect = mode === "letter_select";
  const unplacedQuestions = group.hasGappedHtml
    ? group.questions.filter((q) => !group.gapNumberSet.has(q.number))
    : group.questions;

  return (
    <div
      data-testid="map-diagram-label-group"
      data-map-input-mode={mode}
      className="lg:grid lg:grid-cols-2 lg:items-start lg:gap-6"
    >
      {/* Left sticky map/diagram pane: object-contain & uncropped so bottom labels like G stay visible */}
      <div
        data-testid="map-diagram-media-pane"
        className="mb-3 flex flex-col items-stretch rounded-xl border border-border bg-bg-subtle/50 p-3 shadow-inner lg:sticky lg:top-0 lg:mb-0 lg:max-h-[calc(100dvh-11rem)] lg:overflow-y-auto scrollbar-thin"
      >
        <p className="mb-2 text-center text-xs font-semibold uppercase tracking-wider text-fg-muted">
          {group.title || tg("map")}
        </p>
        {group.imageUrl ? (
          <GroupImage
            groupId={group.sourceGroupId ?? group.id}
            uncropped
            alt={group.title ? tg("mapFor", { title: group.title }) : tg("mapForPart")}
          />
        ) : (
          <div
            role="alert"
            data-testid="map-image-missing"
            className="flex flex-col items-center justify-center gap-2 rounded-field border border-dashed border-warning bg-warning-bg px-4 py-6 text-center text-sm font-medium text-warning"
          >
            <AlertTriangle className="size-5 shrink-0" aria-hidden />
            <span>{tg("mapImageMissing")}</span>
          </div>
        )}
      </div>

      {/* Right questions pane */}
      <div data-testid="map-diagram-questions-pane" className="min-w-0 space-y-3 lg:pl-1">
        {!isLetterSelect && (
          <GroupWordLimitBanner group={group} testId="map-word-limit" />
        )}

        <PracticeGroupAnswers
          group={group}
          skill={skill}
          attemptId={attemptId}
          practice={practice}
        />

        {!isLetterSelect && group.hasGappedHtml && (
          <div className="overflow-x-auto rounded-field border border-border bg-surface p-3 sm:p-4">
            <CompletionGappedDocument
              group={group}
              skill={skill}
              attemptId={attemptId}
              answers={answers}
              onAnswer={onAnswer}
              review={review}
            />
          </div>
        )}

        {unplacedQuestions.length > 0 && (
          <div className="divide-y divide-border/60 rounded-field border border-border bg-surface px-3 py-1 sm:px-4">
            {unplacedQuestions.map((q) => {
              const numberLabel = q.displayNumber ?? q.number;
              const value = answers[q.id] ?? "";
              const answered = Boolean(value.trim());
              const prompt = (q.prompt ?? "").trim();
              const loc = `${group.title ? `${group.title} · ` : ""}Q${numberLabel}`;
              const qOptions = q.options ?? [];
              const options = qOptions.length > 0 ? qOptions : group.sharedOptionBank;
              const compactLetterPills =
                isLetterSelect &&
                options.length > 0 &&
                options.every((opt) => opt.trim().length <= 4);
              const unavailable =
                group.optionsReusable === false
                  ? usedMatchingOptions(group.questions, answers, q.id)
                  : [];
              const rState = review?.getQuestionState(q.id);
              const isReadOnly = Boolean(review && (!rState || !rState.retryEditable));

              if (isLetterSelect) {
                return (
                  <div
                    key={q.id}
                    id={`q-${q.id}`}
                    data-q-row
                    data-map-question-mode="letter_select"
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
                      <div className="min-w-0 flex-1 space-y-2">
                        {prompt && (
                          <div className="text-sm font-medium leading-snug text-fg sm:text-base">
                            <AnnotatableQuestionText
                              inline
                              text={prompt}
                              skill={skill}
                              attemptId={attemptId}
                              questionId={q.id}
                              storageSuffix="prompt"
                              locationLabel={loc}
                            />
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-1.5">
                          {compactLetterPills ? (
                            <div
                              className="flex flex-wrap gap-1.5"
                              role="radiogroup"
                              aria-label={tg("questionOptions", { number: numberLabel })}
                            >
                              {options.map((opt) => {
                                const checked = value.trim().toUpperCase() === opt.trim().toUpperCase();
                                const isUnavailable = unavailable.includes(opt) && !checked;
                                return (
                                  <button
                                    key={opt}
                                    type="button"
                                    disabled={isReadOnly || isUnavailable}
                                    aria-pressed={checked}
                                    onClick={() => {
                                      if (isReadOnly) return;
                                      onAnswer(q.id, checked ? "" : opt);
                                    }}
                                    className={cn(
                                      "flex size-9 items-center justify-center rounded-lg border text-sm font-bold transition-colors touch-manipulation max-md:size-10 disabled:cursor-default",
                                      checked
                                        ? rState
                                          ? rState.showCorrectCheck
                                            ? "border-success bg-success text-white shadow-xs"
                                            : "border-danger bg-danger text-white shadow-xs"
                                          : "border-brand bg-brand text-brand-fg shadow-xs"
                                        : isUnavailable
                                          ? "cursor-not-allowed border-border/40 bg-bg-subtle/50 text-fg-muted/40 opacity-50"
                                          : "border-border bg-surface text-fg hover:border-brand/60 hover:bg-surface-hover",
                                    )}
                                  >
                                    {opt}
                                  </button>
                                );
                              })}
                            </div>
                          ) : (
                            <select
                              aria-label={tg("questionOptions", { number: numberLabel })}
                              value={value}
                              disabled={isReadOnly}
                              onChange={(event) => {
                                if (isReadOnly) return;
                                onAnswer(q.id, event.target.value);
                              }}
                              className={cn(
                                "h-9 w-full max-w-xs rounded-field border border-border bg-surface px-2.5 text-sm text-fg",
                                reviewInputClasses(rState),
                              )}
                            >
                              <option value="">{tg("mapSelectLetter")}</option>
                              {options.map((opt) => (
                                <option
                                  key={opt}
                                  value={opt}
                                  disabled={opt !== value && unavailable.includes(opt)}
                                >
                                  {opt}
                                </option>
                              ))}
                            </select>
                          )}
                          <ReviewInlinePill questionId={q.id} state={rState} onLocate={review?.onLocate} />
                        </div>
                      </div>
                      {!review && (
                        <QuestionFlagButton
                          isFlagged={flaggedQuestions?.has(q.id)}
                          onToggle={onToggleFlag ? () => onToggleFlag(q.id) : undefined}
                        />
                      )}
                    </div>
                    {practice && (skill === "listening" || skill === "reading") && (
                      <RevealAnswer
                        attemptId={attemptId}
                        questionId={q.id}
                        initiallyRevealed={practice.revealed.has(q.id)}
                      />
                    )}
                  </div>
                );
              }

              const inputField = (
                <span className="inline-flex flex-wrap items-center align-baseline">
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
                      "mx-1 inline-flex h-8 min-h-8 w-36 max-w-full px-2 py-0 align-baseline text-sm sm:w-44 sm:text-base",
                      !rState && answered && "border-brand/60",
                      reviewInputClasses(rState),
                    )}
                  />
                  <ReviewInlinePill questionId={q.id} state={rState} onLocate={review?.onLocate} />
                </span>
              );

              return (
                <div
                  key={q.id}
                  id={`q-${q.id}`}
                  data-q-row
                  data-map-question-mode="word_input"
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
                    <RevealAnswer
                      attemptId={attemptId}
                      questionId={q.id}
                      initiallyRevealed={practice.revealed.has(q.id)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
