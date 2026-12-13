import * as React from "react";
import { CheckCircle2, Circle, Clock3, LockKeyhole } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { MockQuestion, MockSkill, TaskGuidance } from "@/lib/types";
import { useTranslations } from "next-intl";

export const MULTILEVEL_SKILLS: MockSkill[] = ["listening", "reading", "writing", "speaking"];

const SKILL_NAMES: Record<MockSkill, string> = {
  listening: "Listening",
  reading: "Reading",
  writing: "Writing",
  speaking: "Speaking",
  rw_module_1: "Reading & Writing — Module 1",
  rw_module_2: "Reading & Writing — Module 2",
  math_module_1: "Math — Module 1",
  math_module_2: "Math — Module 2",
};

const TASK_NAMES: Record<string, string> = {
  informal_email: "Task 1.1 — Informal Letter",
  formal_email: "Task 1.2 — Formal Letter",
  publication: "Task 2 — Publication",
  "1.1": "Part 1.1",
  "1.2": "Part 1.2",
  "2": "Part 2",
  "3": "Part 3",
};

export function multilevelTaskName(guidance: TaskGuidance | undefined, fallback: string): string {
  return guidance?.displayLabel ?? (guidance?.taskKey ? TASK_NAMES[guidance.taskKey] : undefined) ?? fallback;
}

export function scoreMaximum(guidance: TaskGuidance | undefined): number | undefined {
  return guidance?.rawMax;
}

function errorCode(error: unknown): string {
  return typeof error === "object" && error && "code" in error ? String(error.code) : "";
}

function errorMessage(error: unknown): string {
  if (typeof error === "object" && error && "message" in error) return String((error as { message: unknown }).message).trim();
  return "";
}

export function studentStartMessage(error: unknown): string {
  const code = errorCode(error);
  if (code === "MOCK_NOT_READY" || code === "SPECIFICATION_UNSUPPORTED") return "Exam is not ready yet.";
  const msg = errorMessage(error);
  if (msg) return msg;
  return "The exam could not be started. Please try again.";
}

/**
 * Hand-in refusals. For an unfinished exam the server names the sections and
 * how much is missing — counts only, never answer content — so it is shown as
 * is; the review surface then reopens with the same list.
 */
export function studentSubmitMessage(error: unknown): string {
  const code = errorCode(error);
  if (code === "MOCK_ATTEMPT_INCOMPLETE") return errorMessage(error) || "Some required work is still missing. Finish it, then submit.";
  if (code === "MOCK_TIME_UP") return "Time is up for this section — the exam has been submitted.";
  if (code === "PROGRAM_NOT_ENROLLED") return "You are not enrolled in the Multilevel program.";
  return "Your exam could not be submitted. Please try again.";
}

/** True when the server refused an unfinished hand-in and the review panel should reopen. */
export function studentSubmitNeedsReview(error: unknown): boolean {
  return errorCode(error) === "MOCK_ATTEMPT_INCOMPLETE";
}

/** True when the server said why a save failed, so even legacy runners show the reason. */
export function isExplainedSaveError(error: unknown): boolean {
  return ["QUESTION_NOT_IN_EXAM", "ATTEMPT_SIGNATURE_INVALID"].includes(errorCode(error));
}

/** Toast for a failed autosave. QUESTION_NOT_IN_EXAM means the page holds a stale exam definition. */
export function studentSaveErrorMessage(error: unknown): string {
  if (errorCode(error) === "QUESTION_NOT_IN_EXAM") {
    return "Some answers belong to questions that are not part of this exam (the exam was updated). Reload the page — your saved answers are kept.";
  }
  if (errorCode(error) === "ATTEMPT_SIGNATURE_INVALID") return "Your exam session expired. Reload the page to continue.";
  return "Your response could not be saved. Try again.";
}

export function studentSaveMessage(state: "idle" | "saving" | "saved" | "error" | "offline"): string {
  return { idle: "Saved", saving: "Saving…", saved: "Saved", error: "Save failed — Retry", offline: "Offline — changes not yet saved to server" }[state];
}

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** Timing of a speaking task in the page language: preparation (if any) and response seconds. */
export function taskDuration(guidance: TaskGuidance | undefined, t: Translate): string | null {
  if (!guidance) return null;
  const prep = guidance.prepSeconds ?? 0;
  const response = guidance.responseSeconds;
  if (response == null) return null;
  if (!prep) return t("taskTimingNoPrep", { response });
  return t("taskTimingPrep", { prep, response });
}

export function MultilevelReadiness({ ready, practiceReady }: { ready: boolean | undefined; practiceReady?: boolean }) {
  const t = useTranslations("mock");
  const available = ready !== false;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant={available ? "success" : "warning"}>{available ? "Ready" : "Not ready"}</Badge>
      {!available && <span className="text-xs text-fg-muted">{practiceReady ? t("completeExamPreparing") : "This exam is still being prepared."}</span>}
      {practiceReady && <Badge variant="info">{t("practiceAvailable")}</Badge>}
    </div>
  );
}

export function MultilevelSectionProgress({ current, complete = [], skills = MULTILEVEL_SKILLS }: { current: MockSkill; complete?: MockSkill[]; skills?: MockSkill[] }) {
  return (
    <nav aria-label="Exam sections" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {skills.map((skill) => {
        const active = skill === current;
        const done = complete.includes(skill);
        return <div key={skill} aria-current={active ? "step" : undefined} className={cn(
          "flex items-center gap-2 rounded-field border px-3 py-2 text-sm",
          active ? "border-brand bg-brand-subtle text-brand-subtle-fg" : "border-border bg-surface text-fg-muted",
        )}>
          {done ? <CheckCircle2 className="size-4 text-success" /> : active ? <Circle className="size-4 fill-current" /> : <LockKeyhole className="size-3.5" />}
          <span className="font-medium">{SKILL_NAMES[skill]}</span>
        </div>;
      })}
    </nav>
  );
}

export function MultilevelTaskProgress({
  skill,
  current,
  total,
  labels,
  onSelect,
  practice = false,
  rawMaximum,
  completed = [],
}: {
  skill: "writing" | "speaking";
  current: number;
  total: number;
  labels: string[];
  onSelect?: (index: number) => void;
  practice?: boolean;
  rawMaximum?: number;
  completed?: number[];
}) {
  const t = useTranslations("mock.runnerUx");
  const sectionName = SKILL_NAMES[skill];
  return <div className="space-y-2 rounded-control border border-border bg-bg-subtle p-3 sm:p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <p className="font-semibold text-fg">{sectionName}</p>
        <p className="text-sm text-fg-muted">{skill === "writing" ? "Task" : "Part"} {current + 1} of {total} · {practice ? `Practice${rawMaximum != null ? ` /${rawMaximum}` : ""}` : skill === "writing" ? "Writing total /16" : "Speaking total /21"}</p>
        <p className="mt-1 text-xs text-fg-subtle">{t("taskResponses", { done: completed.length, total })}</p>
      </div>
      <div className="flex flex-wrap gap-1.5" aria-label={`${sectionName} task progress`}>
        {labels.map((label, index) => {
          const active = current === index;
          const done = completed.includes(index);
          const state = done ? t(skill === "speaking" ? "recordingUploaded" : "responseEntered") : t("notAnswered");
          const control = <span className={cn("inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-full px-3 py-2 text-xs font-semibold transition-colors touch-manipulation", active ? "bg-brand text-brand-fg" : done ? "bg-success/10 text-success" : "bg-surface text-fg-muted")}>{done && <CheckCircle2 aria-hidden className="size-3.5" />}{label}</span>;
          return onSelect ? <button key={`${index}-${label}`} type="button" onClick={() => onSelect(index)} aria-label={t("taskLabel", { label, state })} aria-current={active ? "step" : undefined} className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full outline-offset-2 focus-visible:outline-2 focus-visible:outline-brand touch-manipulation">{control}</button> : <React.Fragment key={`${index}-${label}`}>{control}</React.Fragment>;
        })}
      </div>
    </div>
  </div>;
}

export function MultilevelTaskMeta({ question }: { question: Pick<MockQuestion, "guidance" | "points"> }) {
  const t = useTranslations("mock.runnerUx");
  const max = scoreMaximum(question.guidance) ?? question.points;
  const timing = taskDuration(question.guidance, t);
  const g = question.guidance;
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
    {g?.wordMin != null && <span>{g.wordMin === g.wordMax ? t("taskWordsAbout", { count: g.wordMin }) : t("taskWordsRange", { min: g.wordMin, max: g.wordMax ?? g.wordMin })}</span>}
    {timing && <span className="inline-flex items-center gap-1"><Clock3 className="size-3.5" />{timing}</span>}
    <span>/{max}</span>
  </div>;
}

export function multilevelTaskLabels(questions: Array<Pick<MockQuestion, "guidance">>): string[] {
  return questions.map((question, index) => question.guidance?.taskKey ?? String(index + 1));
}
