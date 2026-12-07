"use client";

import * as React from "react";
import { Flag } from "lucide-react";
import { useTranslations } from "next-intl";
import { GappedContent } from "@/components/mock/gapped-content";
import { CbtAnnotatedText } from "@/components/mock/cbt-annotated-text";
import { ObjectiveQuestionInput, splitAtBlank } from "@/components/mock/objective-question-input";
import { RevealAnswer } from "@/components/mock/practice-tools";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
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
  /** Group instructions intentionally omitted for letter_select maps when word limits don't apply cleanly; pass raw instructions otherwise. */
  showMatchingBank?: boolean;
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

export function PracticeGroupAnswers({
  group,
  skill,
  attemptId,
  practice,
}: {
  group: NormalizedIeltsGroup;
  skill: MockSkill;
  attemptId: string;
  practice?: { script?: string | null; revealed: Set<string> } | null;
}) {
  const tg = useTranslations("mock.runnerUx");
  if (!practice || (skill !== "listening" && skill !== "reading")) return null;
  return (
    <details className="mb-3 text-sm">
      <summary className="cursor-pointer text-xs font-medium text-fg-muted">
        {tg("practiceShowAnswers")}
      </summary>
      <ul className="mt-2 space-y-1">
        {group.questions.map((q) => (
          <li key={q.id} className="flex flex-wrap items-baseline gap-2">
            <span className="font-semibold tabular-nums text-fg">
              {q.displayNumber ?? q.number}
            </span>
            <RevealAnswer
              attemptId={attemptId}
              questionId={q.id}
              initiallyRevealed={practice.revealed.has(q.id)}
            />
          </li>
        ))}
      </ul>
    </details>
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
  className,
}: {
  group: NormalizedIeltsGroup;
  skill: MockSkill;
  attemptId: string;
  answers: Record<string, string>;
  onAnswer: (qid: string, val: string) => void;
  className?: string;
}) {
  const tg = useTranslations("mock.runnerUx");
  const tt = useTranslations("mock.textTools");
  if (!group.hasGappedHtml || !group.contentHtml) return null;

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
      renderGap={({ number, question }) =>
        question ? (
          <span
            id={`q-${question.id}`}
            className="mx-1 inline-flex max-w-full items-center gap-1 align-middle"
          >
            <span className="grid size-6 shrink-0 place-items-center rounded-full bg-brand-subtle text-xs font-semibold text-brand-subtle-fg tabular-nums">
              {(question as { displayNumber?: number }).displayNumber ?? number}
            </span>
            <Input
              value={answers[question.id] ?? ""}
              onChange={(event) => onAnswer(question.id, event.target.value)}
              aria-label={tg("answerFor", {
                number: (question as { displayNumber?: number }).displayNumber ?? number,
              })}
              autoComplete="off"
              spellCheck={false}
              className="inline-flex h-8 min-w-24 w-32 sm:w-40"
            />
          </span>
        ) : (
          <span
            className="mx-1 inline-flex rounded bg-danger-bg px-2 py-1 text-xs text-danger"
            role="alert"
          >
            Q{number}
          </span>
        )
      }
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
  suppressAnswerRuleHint?: boolean;
}) {
  const canAnnotate = skill === "listening" || skill === "reading";
  const numberLabel = (q as { displayNumber?: number }).displayNumber ?? q.number;
  const questionLoc = `${groupTitle ? `${groupTitle} · ` : ""}Q${numberLabel}`;
  const effectiveQuestion = suppressAnswerRuleHint
    ? { ...q, wordLimit: null, answerRule: null }
    : q;

  return (
    <div
      id={`q-${q.id}`}
      data-q-row
      className="scroll-mt-[var(--bw-sticky-offset,7rem)] [&:has([data-compact-question])]:-my-1.5 [&:has([data-compact-question])]:border-b [&:has([data-compact-question])]:border-border/60"
    >
      <div className="space-y-2">
        <ObjectiveQuestionInput
          question={effectiveQuestion}
          value={value}
          onChange={onChange}
          unavailableOptions={unavailableOptions}
          sharedBank={sharedBank}
          headerAction={<QuestionFlagButton isFlagged={isFlagged} onToggle={onToggleFlag} />}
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
