"use client";

import * as React from "react";
import { Check, Flag, MapPin, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { GappedContent } from "@/components/mock/gapped-content";
import { CbtAnnotatedText } from "@/components/mock/cbt-annotated-text";
import { ObjectiveQuestionInput, splitAtBlank } from "@/components/mock/objective-question-input";
import { RevealAnswer } from "@/components/mock/practice-tools";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { isSatSkill } from "@/lib/sat";
import type { GroupReviewContext, QuestionReviewState } from "@/lib/cd-review";
import type { MockQuestion, MockSkill } from "@/lib/types";
import {
  instructionsIncludeWordLimit,
  type GroupWordLimitSpec,
  type NormalizedIeltsGroup,
  type NormalizedIeltsQuestion,
} from "./group-adapter";

export interface GroupRendererProps {
  group: NormalizedIeltsGroup;
  skill: MockSkill;
  attemptId: string;
  answers: Record<string, string>;
  onAnswer: (qid: string, val: string) => void;
  audioSet: Set<string>;
  audioDurations?: Record<string, number>;
  timed: boolean;
  flaggedQuestions?: Set<string>;
  onToggleFlag?: (qid: string) => void;
  practice?: { script?: string | null; revealed: Set<string> } | null;
  /** Interactive post-practice / post-exam CD-IELTS Review Mode context. */
  review?: GroupReviewContext | null;
  /** Group instructions intentionally omitted for letter_select maps when word limits don't apply cleanly; pass raw instructions otherwise. */
  showMatchingBank?: boolean;
}

export function reviewInputClasses(state: QuestionReviewState | null | undefined): string {
  if (!state) return "";
  if (state.showCorrectCheck) {
    return "border-2 border-success bg-success-bg/30 text-fg";
  }
  if (state.retryEditable && state.retryCheck === "idle") {
    return "border-2 border-warning bg-surface text-fg focus-visible:ring-brand";
  }
  return "border-2 border-danger bg-danger-bg/20 text-fg";
}

export function reviewNumberBadgeClasses(
  state: QuestionReviewState | null | undefined,
  answered: boolean,
): string {
  if (!state) {
    return answered ? "bg-brand text-brand-fg" : "border border-border-strong bg-bg-subtle text-fg";
  }
  if (state.showCorrectCheck) {
    return "bg-success text-white";
  }
  return "bg-danger text-white";
}

export function ReviewInlinePill({
  questionId,
  state,
  onLocate,
}: {
  questionId: string;
  state: QuestionReviewState | null | undefined;
  onLocate?: (questionId: string) => void;
}) {
  if (!state) return null;

  return (
    <span className="ml-1.5 inline-flex flex-wrap items-center gap-1 align-middle">
      {state.showCorrectCheck ? (
        <>
          <span
            data-testid={`review-badge-correct-${questionId}`}
            className="inline-flex items-center gap-0.5 rounded-full border border-success-border bg-success-bg px-2 py-0.5 text-xs font-bold text-success"
            aria-label="Correct"
          >
            <Check className="size-3.5 stroke-[2.75]" aria-hidden />
          </span>
          {state.fixedFromFirstAttempt && (
            <span
              data-testid={`review-badge-fixed-${questionId}`}
              className="inline-flex items-center gap-0.5 rounded-full border border-success-border bg-success-bg px-2 py-0.5 text-[11px] font-bold text-success"
            >
              {state.fixedLabel ?? "Fixed"}
            </span>
          )}
        </>
      ) : state.showCorrectionPill ? (
        <span
          data-testid={`review-pill-correction-${questionId}`}
          className="inline-flex items-center gap-1 rounded-full border border-danger-border/70 bg-surface px-2 py-0.5 text-xs font-semibold shadow-2xs"
        >
          <X className="size-3.5 shrink-0 stroke-[2.75] text-danger" aria-hidden />
          <span className="font-bold text-success">{state.canonicalAnswer || "—"}</span>
        </span>
      ) : state.retryCheck === "wrong" ? (
        <span
          data-testid={`review-retry-wrong-${questionId}`}
          className="inline-flex items-center gap-0.5 rounded-full border border-danger-border bg-danger-bg px-2 py-0.5 text-xs font-bold text-danger"
          aria-label="Try again"
        >
          <X className="size-3.5 stroke-[2.75]" aria-hidden />
        </span>
      ) : null}

      {onLocate && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onLocate(questionId);
          }}
          data-testid={`review-locate-${questionId}`}
          title="Locate in transcript / passage"
          aria-label="Locate in transcript or passage"
          className="inline-flex size-6 items-center justify-center rounded-full border border-border bg-bg-subtle text-fg-muted transition-colors hover:border-brand hover:bg-brand-subtle hover:text-brand"
        >
          <MapPin className="size-3" aria-hidden />
        </button>
      )}
    </span>
  );
}

export function useWordLimitLabel(spec: GroupWordLimitSpec | null): string | null {
  const tg = useTranslations("mock.runnerUx");
  if (!spec) return null;
  if (spec.kind === "answer_rule") {
    return spec.rule === "ONE_WORD" ? tg("wordLimitOneWord") : tg("wordLimitOneWordOrNumber");
  }
  return tg("wordLimitNoMoreThan", { count: spec.count });
}

export function GroupWordLimitBanner({
  group,
  testId,
}: {
  group: NormalizedIeltsGroup;
  testId?: string;
}) {
  const localized = useWordLimitLabel(group.wordLimitSpec);
  if (!localized || !group.groupWordLimitHint) return null;
  if (instructionsIncludeWordLimit(group.instructions, group.groupWordLimitHint)) {
    return null;
  }
  return (
    <p
      data-testid={testId}
      className="mb-3 rounded-control border border-border bg-bg-subtle px-3 py-1.5 text-xs font-bold tracking-wide text-fg uppercase"
    >
      {localized}
    </p>
  );
}

export function QuestionFlagButton({
  isFlagged,
  onToggle,
}: {
  isFlagged?: boolean;
  onToggle?: () => void;
}) {
  const tx = useTranslations("mock.runnerUx");
  if (!onToggle) return null;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={!!isFlagged}
      aria-label={isFlagged ? tx("unflagTitle") : tx("flagActionTitle")}
      title={isFlagged ? tx("unflagTitle") : tx("flagActionTitle")}
      data-question-flag
      className={cn(
        "-my-1.5 -mr-1.5 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-control px-2 text-sm font-medium transition-colors duration-fast md:min-h-9 md:min-w-9",
        isFlagged
          ? "bg-warning-bg text-warning"
          : "text-fg-subtle hover:bg-surface-hover hover:text-fg",
      )}
    >
      <Flag className={cn("size-4", isFlagged && "fill-current")} aria-hidden />
      <span className="hidden lg:inline">
        {isFlagged ? tx("flaggedShort") : tx("flagAction")}
      </span>
    </button>
  );
}

export function CompletionGappedDocument({
  group,
  skill,
  attemptId,
  answers,
  onAnswer,
  practice,
  review,
  className,
}: {
  group: NormalizedIeltsGroup;
  skill: MockSkill;
  attemptId: string;
  answers: Record<string, string>;
  onAnswer: (qid: string, val: string) => void;
  practice?: { script?: string | null; revealed: Set<string> } | null;
  review?: GroupReviewContext | null;
  className?: string;
}) {
  const tg = useTranslations("mock.runnerUx");
  const tt = useTranslations("mock.textTools");
  if (!group.hasGappedHtml || !group.contentHtml) return null;
  const canPracticeReveal = Boolean(practice && (skill === "listening" || skill === "reading"));

  return (
    <GappedContent
      contentHtml={group.contentHtml}
      questions={group.questions}
      className={className}
      highlightStorageKey={
        skill === "listening" || skill === "reading"
          ? `${attemptId}.${group.id}.content`
          : undefined
      }
      highlightLabels={{
        highlight: tt("highlight"),
        clear: tt("clearShort"),
        toolbar: tt("toolbar"),
      }}
      renderGap={({ number, question }) => {
        if (!question) {
          return (
            <span
              className="mx-1 inline-flex rounded bg-danger-bg px-2 py-1 text-xs text-danger"
              role="alert"
            >
              Q{number}
            </span>
          );
        }
        const value = answers[question.id] ?? "";
        const answered = Boolean(value.trim());
        const rState = review?.getQuestionState(question.id);
        const isReadOnly = Boolean(review && (!rState || !rState.retryEditable));
        return (
          <span
            id={`q-${question.id}`}
            data-q-row
            data-answered={answered || undefined}
            onClick={() => review?.onLocate?.(question.id)}
            className="mx-1 inline-flex max-w-full flex-wrap items-center gap-1 align-middle"
          >
            <span className="inline-flex max-w-full shrink-0 items-center gap-1">
              <span
                className={cn(
                  "grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold tabular-nums",
                  reviewNumberBadgeClasses(rState, answered),
                )}
              >
                {(question as { displayNumber?: number }).displayNumber ?? number}
              </span>
              <Input
                value={value}
                readOnly={isReadOnly}
                onChange={(event) => {
                  if (isReadOnly) return;
                  onAnswer(question.id, event.target.value);
                }}
                aria-label={tg("answerFor", {
                  number: (question as { displayNumber?: number }).displayNumber ?? number,
                })}
                autoComplete="off"
                spellCheck={false}
                className={cn(
                  "inline-flex h-8 min-w-[6.5rem] w-28 max-w-full shrink-0 px-2 py-0 sm:w-36",
                  !rState && answered && "border-brand/60",
                  reviewInputClasses(rState),
                )}
              />
            </span>
            <ReviewInlinePill questionId={question.id} state={rState} onLocate={review?.onLocate} />
            {canPracticeReveal && practice && (
              <RevealAnswer
                inline
                attemptId={attemptId}
                questionId={question.id}
                initiallyRevealed={practice.revealed.has(question.id)}
              />
            )}
          </span>
        );
      }}
    />
  );
}

export function AnnotatableQuestionText({
  text,
  skill,
  attemptId,
  questionId,
  storageSuffix,
  locationLabel,
  inline = false,
}: {
  text: string;
  skill: MockSkill;
  attemptId: string;
  questionId: string;
  storageSuffix: string;
  locationLabel: string;
  inline?: boolean;
}) {
  if (skill !== "listening" && skill !== "reading") {
    return <>{text}</>;
  }
  return (
    <CbtAnnotatedText
      inline={inline}
      text={text}
      storageKey={`${attemptId}.${questionId}.${storageSuffix}`}
      skill={skill}
      locationLabel={locationLabel}
      questionId={questionId}
    />
  );
}

/** Shared prompt-with-inline-gap renderer across completion and word-input map rows. */
export function PromptWithInlineGap({
  prompt,
  skill,
  attemptId,
  questionId,
  locationLabel,
  inputField,
}: {
  prompt: string;
  skill: MockSkill;
  attemptId: string;
  questionId: string;
  locationLabel: string;
  inputField: React.ReactNode;
}) {
  const parts = splitAtBlank(prompt);
  if (parts) {
    return (
      <>
        <AnnotatableQuestionText
          inline
          text={parts[0]}
          skill={skill}
          attemptId={attemptId}
          questionId={questionId}
          storageSuffix="prompt"
          locationLabel={locationLabel}
        />
        {inputField}
        <AnnotatableQuestionText
          inline
          text={parts[1]}
          skill={skill}
          attemptId={attemptId}
          questionId={questionId}
          storageSuffix="prompt.b"
          locationLabel={locationLabel}
        />
      </>
    );
  }
  return (
    <>
      {prompt ? (
        <>
          <AnnotatableQuestionText
            inline
            text={prompt}
            skill={skill}
            attemptId={attemptId}
            questionId={questionId}
            storageSuffix="prompt"
            locationLabel={locationLabel}
          />{" "}
        </>
      ) : null}
      {inputField}
    </>
  );
}

/** Shared objective question card/row used by default groups and fallback rows. */
export function ObjectiveQuestionRow({
  question: q,
  groupTitle,
  groupInstructions,
  attemptId,
  value,
  onChange,
  skill,
  sharedBank,
  unavailableOptions,
  isFlagged,
  onToggleFlag,
  practice,
  review,
  suppressAnswerRuleHint = false,
}: {
  question: MockQuestion | NormalizedIeltsQuestion;
  groupTitle?: string | null;
  groupInstructions?: string | null;
  attemptId: string;
  value: string;
  onChange: (val: string) => void;
  skill: MockSkill;
  sharedBank?: boolean;
  unavailableOptions?: string[];
  isFlagged?: boolean;
  onToggleFlag?: () => void;
  practice?: { script?: string | null; revealed: Set<string> } | null;
  review?: GroupReviewContext | null;
  suppressAnswerRuleHint?: boolean;
}) {
  const canAnnotate = skill === "listening" || skill === "reading";
  const numberLabel = (q as { displayNumber?: number }).displayNumber ?? q.number;
  const questionLoc = `${groupTitle ? `${groupTitle} · ` : ""}Q${numberLabel}`;
  const effectiveQuestion = suppressAnswerRuleHint
    ? { ...q, wordLimit: null, answerRule: null }
    : q;
  const rState = review?.getQuestionState(q.id);
  const isReadOnly = Boolean(review && (!rState || !rState.retryEditable));

  return (
    <div
      id={`q-${q.id}`}
      data-q-row
      onClick={() => review?.onLocate?.(q.id)}
      className={cn(
        "scroll-mt-[var(--bw-sticky-offset,7rem)] [&:has([data-compact-question])]:-my-1.5 [&:has([data-compact-question])]:border-b [&:has([data-compact-question])]:border-border/60",
        rState && (rState.showCorrectCheck ? "rounded-field border border-success/60 bg-success-bg/15 px-2.5 py-1.5" : "rounded-field border border-danger/60 bg-danger-bg/15 px-2.5 py-1.5"),
      )}
    >
      <div className="space-y-2">
        <ObjectiveQuestionInput
          question={effectiveQuestion}
          value={value}
          readOnly={isReadOnly}
          inputClassName={reviewInputClasses(rState)}
          onChange={(next) => {
            if (isReadOnly) return;
            onChange(next);
          }}
          unavailableOptions={unavailableOptions}
          sharedBank={sharedBank}
          showEliminator={isSatSkill(skill)}
          headerAction={
            review ? (
              <ReviewInlinePill questionId={q.id} state={rState} onLocate={review.onLocate} />
            ) : (
              <QuestionFlagButton isFlagged={isFlagged} onToggle={onToggleFlag} />
            )
          }
          renderPrompt={
            canAnnotate
              ? (text, part) => (
                  <CbtAnnotatedText
                    inline={part !== undefined}
                    text={text}
                    storageKey={`${attemptId}.${q.id}.prompt${part && part !== "a" ? `.${part}` : ""}`}
                    skill={skill}
                    locationLabel={questionLoc}
                    questionId={q.id}
                  />
                )
              : undefined
          }
          renderOption={
            canAnnotate
              ? (optionText, optIdx) => (
                  <CbtAnnotatedText
                    inline
                    text={optionText}
                    storageKey={`${attemptId}.${q.id}.opt${optIdx}`}
                    skill={skill}
                    locationLabel={questionLoc}
                    questionId={q.id}
                  />
                )
              : undefined
          }
          compact={canAnnotate}
          groupInstructions={groupInstructions}
        />
      </div>
      {practice && canAnnotate && (
        <RevealAnswer
          attemptId={attemptId}
          questionId={q.id}
          initiallyRevealed={practice.revealed.has(q.id)}
        />
      )}
    </div>
  );
}

/** Compact inline answer reveal used by Phase 4 question rows in practice mode only. */
export function PracticeInlineReveal({
  attemptId,
  questionId,
  skill,
  practice,
}: {
  attemptId: string;
  questionId: string;
  skill: MockSkill;
  practice?: { script?: string | null; revealed: Set<string> } | null;
}) {
  if (!practice || (skill !== "listening" && skill !== "reading")) return null;
  return (
    <div className="mt-1">
      <RevealAnswer
        attemptId={attemptId}
        questionId={questionId}
        initiallyRevealed={practice.revealed.has(questionId)}
      />
    </div>
  );
}
