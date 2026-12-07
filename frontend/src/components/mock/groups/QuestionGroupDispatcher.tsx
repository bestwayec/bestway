"use client";

import * as React from "react";
import { MatchingOptionBank } from "@/components/mock/objective-question-input";
import { usedMatchingOptions } from "@/lib/objective-question";
import type { GroupReviewContext } from "@/lib/cd-review";
import type { MockGroup, MockSkill } from "@/lib/types";
import { ObjectiveQuestionRow } from "./CompletionShared";
import { FormTableCompletionGroup } from "./FormTableCompletionGroup";
import { MapDiagramLabelGroup } from "./MapDiagramLabelGroup";
import { MatchingHeadingsGroup } from "./MatchingHeadingsGroup";
import { MatchingSharedOptionsGroup } from "./MatchingSharedOptionsGroup";
import { McqGroup } from "./McqGroup";
import { NoteSummaryCompletionGroup } from "./NoteSummaryCompletionGroup";
import { TfngGroup } from "./TfngGroup";
import { partitionMixedGroup, type NormalizedIeltsGroup } from "./group-adapter";

function renderNormalizedGroup({
  normalized,
  originalGroup,
  skill,
  attemptId,
  answers,
  onAnswer,
  audioSet,
  audioDurations,
  timed,
  flaggedQuestions,
  onToggleFlag,
  practice,
  review,
}: {
  normalized: NormalizedIeltsGroup;
  originalGroup: MockGroup;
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
  review?: GroupReviewContext | null;
}) {
  const sharedProps = {
    group: normalized,
    skill,
    attemptId,
    answers,
    onAnswer,
    audioSet,
    audioDurations,
    timed,
    flaggedQuestions,
    onToggleFlag,
    practice,
    review,
  };

  if (normalized.rendererType === "map_diagram_label") {
    return <MapDiagramLabelGroup key={normalized.id} {...sharedProps} />;
  }

  if (normalized.rendererType === "form_table_completion") {
    return <FormTableCompletionGroup key={normalized.id} {...sharedProps} />;
  }

  if (normalized.rendererType === "note_summary_completion") {
    return <NoteSummaryCompletionGroup key={normalized.id} {...sharedProps} />;
  }

  if (normalized.rendererType === "matching_headings") {
    return <MatchingHeadingsGroup key={normalized.id} {...sharedProps} />;
  }

  if (normalized.rendererType === "matching_shared_options") {
    return <MatchingSharedOptionsGroup key={normalized.id} {...sharedProps} />;
  }

  if (normalized.rendererType === "tfng_group") {
    return <TfngGroup key={normalized.id} {...sharedProps} />;
  }

  if (normalized.rendererType === "mcq_group") {
    return <McqGroup key={normalized.id} {...sharedProps} />;
  }

  return (
    <div key={normalized.id} className="space-y-3">
      <MatchingOptionBank options={normalized.sharedOptionBank} />
      {normalized.questions.map((q) => (
        <ObjectiveQuestionRow
          key={q.id}
          question={q}
          groupTitle={originalGroup.title}
          groupInstructions={originalGroup.instructions}
          attemptId={attemptId}
          value={answers[q.id] ?? ""}
          onChange={(v) => onAnswer(q.id, v)}
          skill={skill}
          sharedBank={normalized.sharedOptionBank.length > 0}
          unavailableOptions={
            originalGroup.optionsReusable === false
              ? usedMatchingOptions(normalized.questions, answers, q.id)
              : []
          }
          isFlagged={flaggedQuestions?.has(q.id)}
          onToggleFlag={onToggleFlag ? () => onToggleFlag(q.id) : undefined}
          practice={practice}
          review={review}
        />
      ))}
    </div>
  );
}

export function QuestionGroupDispatcher({
  group,
  skill,
  attemptId,
  answers,
  onAnswer,
  audioSet,
  audioDurations,
  timed,
  flaggedQuestions,
  onToggleFlag,
  practice,
  review,
}: {
  group: MockGroup;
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
  review?: GroupReviewContext | null;
}) {
  const partitioned = React.useMemo(
    () => partitionMixedGroup(group, skill),
    [group, skill],
  );

  if (partitioned.length === 1) {
    return renderNormalizedGroup({
      normalized: partitioned[0],
      originalGroup: group,
      skill,
      attemptId,
      answers,
      onAnswer,
      audioSet,
      audioDurations,
      timed,
      flaggedQuestions,
      onToggleFlag,
      practice,
      review,
    });
  }

  return (
    <div data-testid="mixed-group-partition" className="space-y-5">
      {partitioned.map((normalized) =>
        renderNormalizedGroup({
          normalized,
          originalGroup: group,
          skill,
          attemptId,
          answers,
          onAnswer,
          audioSet,
          audioDurations,
          timed,
          flaggedQuestions,
          onToggleFlag,
          practice,
          review,
        }),
      )}
    </div>
  );
}
