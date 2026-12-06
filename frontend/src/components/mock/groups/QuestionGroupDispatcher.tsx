"use client";

import * as React from "react";
import { MatchingOptionBank } from "@/components/mock/objective-question-input";
import { usedMatchingOptions } from "@/lib/objective-question";
import type { MockGroup, MockSkill } from "@/lib/types";
import { ObjectiveQuestionRow } from "./CompletionShared";
import { FormTableCompletionGroup } from "./FormTableCompletionGroup";
import { MapDiagramLabelGroup } from "./MapDiagramLabelGroup";
import { NoteSummaryCompletionGroup } from "./NoteSummaryCompletionGroup";
import { normalizeIeltsGroup } from "./group-adapter";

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
}) {
  const normalized = React.useMemo(
    () => normalizeIeltsGroup(group, skill),
    [group, skill],
  );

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
  };

  if (normalized.rendererType === "map_diagram_label") {
    return <MapDiagramLabelGroup {...sharedProps} />;
  }

  if (normalized.rendererType === "form_table_completion") {
    return <FormTableCompletionGroup {...sharedProps} />;
  }

  if (normalized.rendererType === "note_summary_completion") {
    return <NoteSummaryCompletionGroup {...sharedProps} />;
  }

  return (
    <div className="space-y-3">
      <MatchingOptionBank options={normalized.sharedOptionBank} />
      {normalized.questions.map((q) => (
        <ObjectiveQuestionRow
          key={q.id}
          question={q}
          groupTitle={group.title}
          groupInstructions={group.instructions}
          attemptId={attemptId}
          value={answers[q.id] ?? ""}
          onChange={(v) => onAnswer(q.id, v)}
          skill={skill}
          sharedBank={normalized.sharedOptionBank.length > 0}
          unavailableOptions={
            group.optionsReusable === false
              ? usedMatchingOptions(group.questions, answers, q.id)
              : []
          }
          isFlagged={flaggedQuestions?.has(q.id)}
          onToggleFlag={onToggleFlag ? () => onToggleFlag(q.id) : undefined}
          practice={practice}
        />
      ))}
    </div>
  );
}
