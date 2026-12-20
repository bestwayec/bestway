"use client";

import * as React from "react";
import { Camera, CheckCircle2, Flag, Keyboard, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/input";
import { api } from "@/lib/api-client";
import type { ListeningSchedule } from "@/lib/listening-schedule";
import { recordingFileName } from "@/lib/microphone";
import { readPanelScroll, savePanelScroll } from "@/lib/smart-scroll";
import type {
  AudioTimestampItem,
  ExamSimulatorMode,
  MockQuestion,
  MockQuestionType,
  MockSection,
  MockSkill,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import {
  countWords,
  distinctWritingTaskContent,
  suggestedWritingMinutes,
  WRITING_AREA_ATTRIBUTE,
} from "@/lib/writing-rules";
import { CbtAnnotatedText } from "./cbt-annotated-text";
import { WritingResponseGuide } from "./exam-response-progress";
import { hasGappedDocument } from "./gapped-content";
import { GroupImage } from "./group-image";
import { ObjectiveQuestionRow } from "./groups/CompletionShared";
import { partitionMixedGroup, resolveGroupRendererType } from "./groups/group-adapter";
import { QuestionGroupDispatcher } from "./groups/QuestionGroupDispatcher";
import { ListeningAudio, resolveListeningPartMedia } from "./listening-engine";
import {
  MultilevelListening,
  MultilevelRecorder,
  type MediaPhase,
} from "./multilevel-media";
import { MultilevelTaskMeta, multilevelTaskName } from "./multilevel-student-ui";
import {
  ReadingSplitDivider,
  useReadingSplit,
  useWritingSplit,
} from "./reading-split-divider";
import { SpeakingRecorder } from "./speaking-recorder";
import { VOCAB_TEXT_ATTRIBUTE } from "./vocab-lookup";
import { WritingImageOcr } from "./writing-image-ocr";

const ESSAY = new Set<MockQuestionType>(["essay_task1", "essay_task2"]);

export interface AudioscriptBlock {
  speaker: string | null;
  text: string;
}

const SPEAKER_TURN_RE = /^([A-Z][A-Za-z0-9 .'-]{1,28}):\s+(.+)$/;

/** Splits a Listening audioscript into readable paragraphs and speaker turns. */
export function formatAudioscriptBlocks(script: string): AudioscriptBlock[] {
  const normalized = script.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];

  const blocks: AudioscriptBlock[] = [];
  for (const rawParagraph of normalized.split(/\n{2,}/)) {
    const lines = rawParagraph
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    let current: AudioscriptBlock | null = null;
    for (const line of lines) {
      const match = SPEAKER_TURN_RE.exec(line);
      if (match) {
        if (current) blocks.push(current);
        current = { speaker: match[1].trim(), text: match[2].trim() };
      } else if (current) {
        current = {
          speaker: current.speaker,
          text: `${current.text} ${line}`,
        };
      } else {
        current = { speaker: null, text: line };
      }
    }
    if (current) blocks.push(current);
  }
  return blocks;
}

export function ExamGroupBlock({
  group,
  taskOnly = false,
  taskContent,
  taskCount,
  partNumber,
  skill,
  strict,
  timed,
  attemptId,
  contentVersion,
  answers,
  audioSet,
  audioDurations,
  onAnswer,
  onReviewComplete,
  sharedWritingStimulus,
  flaggedQuestions,
  onToggleFlag,
  partIndex = 0,
  reviewAtEnd = true,
  audioTimestamps = [],
  sharedSingleAudioUrl,
  listeningSchedule = null,
  mediaAlreadyStarted = false,
  startListening,
  serverOffsetMs = 0,
  practice = null,
  hideListeningPlayer = false,
  onSelectListeningPart,
}: {
  group: MockSection["groups"][number];
  taskOnly?: boolean;
  taskContent?: React.ReactNode;
  taskCount?: number;
  partNumber?: number;
  skill: MockSkill;
  strict: boolean;
  timed: boolean;
  attemptId: string;
  contentVersion?: number | null;
  answers: Record<string, string>;
  audioSet: Set<string>;
  audioDurations?: Record<string, number>;
  onAnswer: (qid: string, val: string) => void;
  onReviewComplete?: () => void;
  sharedWritingStimulus?: string;
  simulatorMode?: ExamSimulatorMode;
  flaggedQuestions?: Set<string>;
  onToggleFlag?: (qid: string) => void;
  partIndex?: number;
  reviewAtEnd?: boolean;
  audioTimestamps?: AudioTimestampItem[];
  sharedSingleAudioUrl?: string | null;
  listeningSchedule?: ListeningSchedule | null;
  mediaAlreadyStarted?: boolean;
  startListening?: () => Promise<ListeningSchedule>;
  serverOffsetMs?: number;
  /** Practice only: the audioscript of this Listening part and the revealed answers. */
  practice?: { script?: string | null; revealed: Set<string> } | null;
  hideListeningPlayer?: boolean;
  onSelectListeningPart?: (partNumber: number) => void;
}) {
  const tg = useTranslations("mock.runnerUx");
  const tp = useTranslations("mock.practiceTools");
  const [scriptOpen, setScriptOpen] = React.useState(false);
  const readingPositionKey = `bw_exam_reading_${attemptId}_v${contentVersion ?? 0}_${group.id}`;
  const [readingMobileTab, setReadingMobileTab] = React.useState<"passage" | "questions">(() => {
    try {
      return sessionStorage.getItem(`${readingPositionKey}_tab`) === "questions"
        ? "questions"
        : "passage";
    } catch {
      return "passage";
    }
  });
  const passageRef = React.useRef<HTMLDivElement>(null);
  const questionsRef = React.useRef<HTMLDivElement>(null);
  const writingTaskRef = React.useRef<HTMLDivElement>(null);
  const bodyScrollRef = React.useRef<HTMLDivElement>(null);
  const hasPassage =
    !taskOnly &&
    !!(group.passageText || (skill === "reading" && group.imageUrl)) &&
    !(skill === "writing" && sharedWritingStimulus);
  const hasGappedContent = hasGappedDocument(group.contentHtml);

  // Resolve canonical audio source & timestamp boundaries for this Listening part
  const resolvedMedia = resolveListeningPartMedia({
    fallbackGroup: group,
    partNumber: partNumber ?? partIndex + 1,
    attemptId,
    strict,
    audioTimestamps,
    sharedSingleAudioUrl,
  });
  const startSec = resolvedMedia.startSec ?? undefined;
  const endSec = resolvedMedia.endSec;

  const hasListeningAudio = !taskOnly && (skill === "listening" ? resolvedMedia.hasAudio : Boolean(group.hasAudio));
  const audioSrc = resolvedMedia.src;

  // Wide screens: passage | divider | questions, each column scrolling on its own.
  // Writing: the task (picture, instructions, text, prompt) beside the answer.
  const isWritingSplit = skill === "writing" && !hasGappedContent;
  const isPassageSplit = hasPassage && !isWritingSplit;
  const tabbed = isPassageSplit && skill === "reading";
  const [readingSplit, setReadingSplit] = useReadingSplit();
  const [writingSplit, setWritingSplit] = useWritingSplit();
  const splitRef = React.useRef<HTMLDivElement>(null);
  const isDispatchableObjectiveGroup =
    skill !== "writing" &&
    skill !== "speaking" &&
    !group.questions.some((q) => q.type === "speaking_task" || ESSAY.has(q.type));
  const rendererType = React.useMemo(
    () => (isDispatchableObjectiveGroup ? resolveGroupRendererType(group, skill) : "default"),
    [isDispatchableObjectiveGroup, group, skill],
  );
  const hasPartitionedMapRenderer = React.useMemo(
    () =>
      isDispatchableObjectiveGroup &&
      partitionMixedGroup(group, skill).some((sub) => sub.rendererType === "map_diagram_label"),
    [isDispatchableObjectiveGroup, group, skill],
  );

  React.useEffect(() => {
    if (!tabbed) return;
    try {
      sessionStorage.setItem(`${readingPositionKey}_tab`, readingMobileTab);
    } catch {}
  }, [readingMobileTab, readingPositionKey, tabbed]);

  React.useEffect(() => {
    if (taskOnly) return;
    const attach = (panelKey: string, panel: HTMLDivElement | null) => {
      if (!panel || !panel.getClientRects().length) return undefined;
      const saved = readPanelScroll(attemptId, contentVersion, panelKey);
      let lastTop = saved ?? 0;
      if (saved != null && saved > 0) {
        panel.scrollTop = saved;
      }
      let rafId = 0;
      const onScroll = () => {
        lastTop = panel.scrollTop;
        if (rafId) return;
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          savePanelScroll(attemptId, contentVersion, panelKey, lastTop);
        });
      };
      panel.addEventListener("scroll", onScroll, { passive: true });
      return () => {
        if (rafId) cancelAnimationFrame(rafId);
        savePanelScroll(attemptId, contentVersion, panelKey, lastTop);
        panel.removeEventListener("scroll", onScroll);
      };
    };
    const cleanups = [
      tabbed ? attach(`passage:${group.id}`, passageRef.current) : undefined,
      tabbed ? attach(`questions:${group.id}`, questionsRef.current) : undefined,
      isWritingSplit ? attach(`writing-task:${group.id}`, writingTaskRef.current) : undefined,
      !isPassageSplit && !isWritingSplit ? attach(`body:${group.id}`, bodyScrollRef.current) : undefined,
    ];
    return () => {
      for (const fn of cleanups) fn?.();
    };
  }, [
    attemptId,
    contentVersion,
    group.id,
    readingMobileTab,
    tabbed,
    isWritingSplit,
    isPassageSplit,
    scriptOpen,
    taskOnly,
  ]);

  React.useEffect(() => {
    const element = splitRef.current;
    if (!tabbed || !element) return;
    const show = (event: Event) => {
      if (readingMobileTab === "passage" && window.matchMedia?.("(max-width: 1023px)")?.matches) {
        event.preventDefault();
        setReadingMobileTab("questions");
      }
    };
    element.addEventListener("bw-exam-show-question", show);
    return () => element.removeEventListener("bw-exam-show-question", show);
  }, [tabbed, readingMobileTab]);

  // Jump targets must clear the real sticky stack (exam header + this part's audio panel).
  const stickyHost = React.useRef<HTMLDivElement>(null);
  const stickyAudio = React.useRef<HTMLDivElement>(null);
  const [stickyOffset, setStickyOffset] = React.useState(112);
  React.useEffect(() => {
    const panel = stickyAudio.current;
    if (!panel || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const sticky = getComputedStyle(panel).position === "sticky";
      const header = document.querySelector<HTMLElement>("[data-runner-header]")?.offsetHeight ?? 56;
      setStickyOffset(Math.ceil(header + (sticky ? panel.offsetHeight : 0) + 12));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const isBoundedSplit = !taskOnly && (isPassageSplit || isWritingSplit);

  return (
    <Card
      className={cn(
        taskOnly
          ? "p-3 sm:p-4"
          : "flex min-h-0 flex-1 flex-col p-3 sm:p-4 lg:my-2 lg:overflow-hidden",
      )}
      ref={stickyHost}
      style={{ "--bw-sticky-offset": `${stickyOffset}px` } as React.CSSProperties}
    >
      {group.title && !taskContent && (
        <h3 className={cn("shrink-0 font-semibold text-fg", taskOnly && "text-sm")}>
          {group.title}
        </h3>
      )}

      {!hideListeningPlayer && hasListeningAudio && skill === "listening" ? (
        <div
          data-layout-content
          data-testid="listening-sticky-audio"
          ref={stickyAudio}
          className={cn(
            "z-10 -mx-3 mb-2 shrink-0 border-b border-border bg-surface/95 px-3 py-1 backdrop-blur-xl sm:-mx-4 sm:px-4 max-lg:[@media(min-height:720px)_and_(min-width:640px)]:sticky max-lg:[@media(min-height:720px)_and_(min-width:640px)]:top-14",
            group.title ? "mt-1.5" : "-mt-3 rounded-t-card sm:-mt-4",
          )}
        >
          {group.questions[0]?.guidance && strict ? (
            <MultilevelListening
              prepare={() => api.post<MediaPhase>(`/mock/attempts/${attemptId}/listening/${group.id}/prepare`)}
              play={() => api.post<MediaPhase>(`/mock/attempts/${attemptId}/listening/${group.id}/play`)}
              load={async () => {
                const res = await fetch(audioSrc);
                if (!res.ok) throw new Error("Audio loading failed");
                return res.blob();
              }}
              alreadyStarted={mediaAlreadyStarted}
            />
          ) : (
            <ListeningAudio
              src={audioSrc}
              strict={strict}
              onReviewComplete={strict ? onReviewComplete : undefined}
              reviewAtEnd={reviewAtEnd}
              startSec={startSec}
              endSec={endSec}
              knownDurationSec={resolvedMedia.durationSec}
              partLabel={group.title || tg("partN", { n: partIndex + 1 })}
              activePartNumber={partNumber ?? partIndex + 1}
              timestamps={audioTimestamps}
              onSelectPart={onSelectListeningPart}
              schedule={listeningSchedule}
              startSchedule={group.hasAudio ? startListening : undefined}
              serverOffsetMs={serverOffsetMs}
              hasScript={Boolean(practice && skill === "listening" && practice.script?.trim())}
              scriptOpen={scriptOpen}
              onToggleScript={() => setScriptOpen((v) => !v)}
            />
          )}
        </div>
      ) : (
        !hideListeningPlayer &&
        !taskOnly &&
        group.hasAudio && (
          <audio controls src={audioSrc} className="mt-2 w-full shrink-0" preload="none">
            <track kind="captions" />
          </audio>
        )
      )}

      {!hideListeningPlayer && skill === "listening" && !taskOnly && !hasListeningAudio && (
        <p role="status" className="shrink-0 text-sm text-fg-muted">
          {tg("partAudioUnavailable")}
        </p>
      )}

      {tabbed && (
        <div
          className="mt-2 flex shrink-0 rounded-control border border-border bg-bg-subtle p-1 lg:hidden"
          role="group"
          aria-label={tg("passageOrQuestions")}
        >
          <button
            type="button"
            aria-pressed={readingMobileTab === "passage"}
            onClick={() => setReadingMobileTab("passage")}
            className={cn(
              "min-h-10 flex-1 rounded-field text-sm font-semibold transition-colors duration-fast touch-manipulation",
              readingMobileTab === "passage"
                ? "bg-surface text-fg shadow-e1"
                : "text-fg-muted hover:text-fg",
            )}
          >
            {tg("passageTab")}
          </button>
          <button
            type="button"
            aria-pressed={readingMobileTab === "questions"}
            onClick={() => setReadingMobileTab("questions")}
            className={cn(
              "min-h-10 flex-1 rounded-field text-sm font-semibold transition-colors duration-fast touch-manipulation",
              readingMobileTab === "questions"
                ? "bg-surface text-fg shadow-e1"
                : "text-fg-muted hover:text-fg",
            )}
          >
            {tg("questionsTab", { count: taskCount ?? group.questions.length })}
          </button>
        </div>
      )}

      {(() => {
        const showPracticeScript = Boolean(
          practice && skill === "listening" && scriptOpen && practice.script?.trim(),
        );
        const mainBody = (
          <div
            ref={!taskOnly && !isBoundedSplit ? bodyScrollRef : undefined}
            data-scroll-panel={!taskOnly && !isBoundedSplit ? "" : undefined}
            data-testid={!taskOnly && !isBoundedSplit ? "listening-questions-pane" : undefined}
            className={cn(
              !taskOnly &&
                !isBoundedSplit &&
                "min-h-0 flex-1 lg:h-full lg:overflow-y-auto lg:overscroll-contain lg:pr-1 lg:pb-12 scrollbar-thin",
              isBoundedSplit && "flex min-h-0 flex-1 flex-col lg:h-full lg:overflow-hidden",
            )}
          >
            {group.imageUrl &&
              !(skill === "reading" && taskContent) &&
              !(isDispatchableObjectiveGroup && (rendererType === "map_diagram_label" || hasPartitionedMapRenderer)) &&
              !isWritingSplit && (
                <div className="mt-2">
                  <GroupImage
                    groupId={group.id}
                    compact={skill === "speaking"}
                    alt={group.title ? tg("pictureFor", { title: group.title }) : tg("pictureForPart")}
                  />
                </div>
              )}

            {group.instructions && !isWritingSplit && (
              <div
                data-testid="group-instructions"
                className="mt-2 scroll-mt-[var(--bw-sticky-offset,7rem)] text-sm font-medium text-fg-muted"
              >
                <CbtAnnotatedText
                  text={group.instructions}
                  storageKey={`${attemptId}.${group.id}.instructions`}
                  skill={skill}
                  locationLabel={group.title ?? `${skill} ${partNumber ?? partIndex + 1}`}
                />
              </div>
            )}

            {skill === "speaking" && group.questions[0]?.guidance && (
              <section className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-control border border-brand/20 bg-brand-subtle p-3">
                <div>
                  {multilevelTaskName(group.questions[0].guidance, tg("speakingPart")) !== group.title && (
                    <p className="font-semibold text-fg">
                      {multilevelTaskName(group.questions[0].guidance, tg("speakingPart"))}
                    </p>
                  )}
                  <p className="text-sm text-fg-muted">
                    {tg("responsesCount", { count: group.questions.length })}
                  </p>
                  {group.questions.length > 1 && (
                    <p className="mt-1 text-sm text-fg-muted">
                      {tg("responseTiming")}:{" "}
                      {group.questions
                        .map((question) =>
                          question.guidance?.responseSeconds
                            ? `${question.guidance.responseSeconds}s`
                            : null,
                        )
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  )}
                </div>
                <MultilevelTaskMeta question={group.questions[0]} />
              </section>
            )}

            {skill === "writing" && sharedWritingStimulus && (
              <section
                className="mt-2 shrink-0 rounded-control border border-brand/20 bg-brand-subtle p-3"
                aria-label={tg("sharedSituation")}
              >
                <p className="text-sm font-semibold text-brand-subtle-fg">
                  {tg("sharedSituation")}
                </p>
                <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-fg">
                  {sharedWritingStimulus}
                </p>
              </section>
            )}

            <div
              ref={splitRef}
              className={cn(
                isBoundedSplit ? "mt-2 min-h-0 flex-1" : "mt-2",
                isPassageSplit || isWritingSplit
                  ? "lg:grid lg:h-full lg:grid-rows-[minmax(0,1fr)] lg:grid-cols-[minmax(280px,var(--reading-passage))_auto_minmax(320px,var(--reading-questions))] lg:items-stretch lg:gap-2 lg:overflow-hidden"
                  : undefined,
              )}
              style={
                isPassageSplit
                  ? ({
                      "--reading-passage": `${readingSplit}fr`,
                      "--reading-questions": `${100 - readingSplit}fr`,
                    } as React.CSSProperties)
                  : isWritingSplit
                    ? ({
                        "--reading-passage": `${writingSplit}fr`,
                        "--reading-questions": `${100 - writingSplit}fr`,
                      } as React.CSSProperties)
                    : undefined
              }
            >
              {isWritingSplit &&
                (() => {
                  const singleQuestion =
                    (group?.questions || []).length === 1 ? group.questions[0] : null;
                  const deduped = singleQuestion
                    ? distinctWritingTaskContent(group.instructions, singleQuestion.prompt)
                    : { instructions: group.instructions ?? null, prompt: null };
                  const taskLoc = group.title ?? `Task ${partNumber ?? partIndex + 1}`;
                  return (
                    <div
                      ref={writingTaskRef}
                      data-scroll-panel
                      data-testid="writing-task-panel"
                      className={cn(
                        "mb-4 space-y-3 rounded-card border border-border bg-surface p-4 sm:p-5 lg:mb-0 lg:h-full lg:min-h-0 lg:min-w-0 lg:overflow-y-auto lg:overscroll-contain lg:rounded-none lg:border-0 lg:bg-transparent lg:py-1 lg:pl-1 lg:pr-3 lg:pb-8 scrollbar-thin",
                        !(
                          group.imageUrl ||
                          group.instructions ||
                          hasPassage ||
                          (group?.questions || []).some((q) => q.prompt?.trim())
                        ) && "hidden lg:block",
                      )}
                      tabIndex={0}
                      role="region"
                      aria-label={tg("writingTaskRegion")}
                    >
                      {group.imageUrl && (
                        <GroupImage
                          groupId={group.id}
                          uncropped
                          alt={
                            group.title
                              ? tg("pictureFor", { title: group.title })
                              : tg("pictureForPart")
                          }
                        />
                      )}
                      {deduped.instructions && (
                        <div className="text-sm font-medium leading-relaxed text-fg-muted">
                          <CbtAnnotatedText
                            text={deduped.instructions}
                            storageKey={`${attemptId}.${group.id}.instructions`}
                            skill={skill}
                            locationLabel={taskLoc}
                          />
                        </div>
                      )}
                      {hasPassage && (
                        <div
                          className="whitespace-pre-line text-base leading-relaxed text-fg sm:text-[16px] sm:leading-[1.7]"
                          {...{ [VOCAB_TEXT_ATTRIBUTE]: "" }}
                        >
                          <CbtAnnotatedText
                            text={group.passageText ?? ""}
                            storageKey={`${attemptId}.${group.id}.passage`}
                            skill={skill}
                            locationLabel={taskLoc}
                          />
                        </div>
                      )}
                      <div className="hidden space-y-3 lg:block">
                        {singleQuestion ? (
                          deduped.prompt ? (
                            <div
                              key={singleQuestion.id}
                              className="whitespace-pre-line text-base leading-relaxed text-fg sm:text-[16px] sm:leading-[1.7]"
                              {...{ [VOCAB_TEXT_ATTRIBUTE]: "" }}
                            >
                              <CbtAnnotatedText
                                text={deduped.prompt}
                                storageKey={`${attemptId}.${singleQuestion.id}.prompt`}
                                skill={skill}
                                locationLabel={taskLoc}
                                questionId={singleQuestion.id}
                              />
                            </div>
                          ) : null
                        ) : (
                          (() => {
                            let seen = group.instructions ?? "";
                            return (group?.questions || []).map((q) => {
                              const prompt = distinctWritingTaskContent(seen, q.prompt).prompt;
                              if (prompt) seen = `${seen}\n\n${prompt}`;
                              return prompt ? (
                                <div
                                  key={q.id}
                                  className="whitespace-pre-line text-base leading-relaxed text-fg sm:text-[16px] sm:leading-[1.7]"
                                  {...{ [VOCAB_TEXT_ATTRIBUTE]: "" }}
                                >
                                  <CbtAnnotatedText
                                    text={prompt}
                                    storageKey={`${attemptId}.${q.id}.prompt`}
                                    skill={skill}
                                    locationLabel={taskLoc}
                                    questionId={q.id}
                                  />
                                </div>
                              ) : null;
                            });
                          })()
                        )}
                      </div>
                    </div>
                  );
                })()}

              {isWritingSplit && (
                <ReadingSplitDivider
                  variant="writing"
                  value={writingSplit}
                  onChange={setWritingSplit}
                  containerRef={splitRef}
                />
              )}

              {isPassageSplit && (
                <div
                  ref={passageRef}
                  data-scroll-panel
                  data-testid="reading-passage-pane"
                  className={cn(
                    "whitespace-pre-line rounded-card border border-border bg-surface p-4 font-normal text-base leading-relaxed text-fg max-w-[70ch] sm:text-[16px] sm:leading-[1.72] lg:max-w-none lg:rounded-none lg:border-0 lg:bg-transparent lg:py-1 lg:pl-1 lg:pr-4 lg:pb-8 scrollbar-thin",
                    "lg:block lg:h-full lg:min-h-0 lg:min-w-0 lg:overflow-y-auto lg:overscroll-contain",
                    readingMobileTab === "passage" ? "mb-4 block" : "hidden",
                  )}
                  tabIndex={0}
                  {...{ [VOCAB_TEXT_ATTRIBUTE]: "" }}
                  role="region"
                  aria-label={tg("passageRegion")}
                >
                  {group.title && (
                    <h2 className="mb-3 border-b border-border/60 pb-2 text-lg font-semibold tracking-tight text-fg sm:text-xl">
                      {group.title}
                    </h2>
                  )}
                  {taskContent && group.imageUrl && (
                    <GroupImage
                      groupId={group.id}
                      alt={group.title ?? tg("pictureForPart")}
                    />
                  )}
                  <div className="max-w-[68ch] font-normal leading-[1.72] text-fg/95">
                    <CbtAnnotatedText
                      text={group.passageText ?? ""}
                      storageKey={`${attemptId}.${group.id}.passage`}
                      skill={skill}
                      locationLabel={group.title ?? `Passage ${partNumber ?? partIndex + 1}`}
                      highlightParagraphMarkers={skill === "reading"}
                    />
                  </div>
                  <div className="mt-4 border-t border-border/60 pt-3 text-center lg:hidden">
                    <Button
                      type="button"
                      size="sm"
                      className="w-full bg-brand font-semibold text-brand-fg touch-manipulation"
                      aria-pressed={readingMobileTab === "questions"}
                      onClick={() => setReadingMobileTab("questions")}
                    >
                      {tg("goToQuestions")} →
                    </Button>
                  </div>
                </div>
              )}

              {isPassageSplit && (
                <ReadingSplitDivider
                  value={readingSplit}
                  onChange={setReadingSplit}
                  containerRef={splitRef}
                />
              )}

              {taskContent ? (
                <div
                  ref={questionsRef}
                  data-scroll-panel={isBoundedSplit ? "" : undefined}
                  data-testid={skill === "reading" ? "reading-task-groups" : "listening-task-groups"}
                  className={cn(
                    "min-h-0 min-w-0 space-y-3",
                    isBoundedSplit
                      ? "lg:block lg:h-full lg:overflow-y-auto lg:overscroll-contain lg:pr-1 lg:pb-12 scrollbar-thin"
                      : "pb-4",
                    tabbed && readingMobileTab === "passage" && "hidden",
                  )}
                >
                  {taskContent}
                </div>
              ) : (
                <div
                  className={cn(
                    "min-h-0 min-w-0",
                    isWritingSplit
                      ? "flex flex-col lg:h-full lg:overflow-y-auto lg:overscroll-contain lg:pl-2 lg:pr-1 scrollbar-thin"
                      : isPassageSplit
                        ? "lg:h-full lg:overflow-hidden"
                        : "space-y-4",
                  )}
                >
                  <div
                    ref={isPassageSplit ? questionsRef : undefined}
                    data-scroll-panel={isPassageSplit ? "" : undefined}
                    data-testid={isPassageSplit ? "reading-questions-pane" : undefined}
                    className={cn(
                      isWritingSplit ? "flex min-h-0 flex-1 flex-col" : "space-y-3",
                      "lg:block",
                      isWritingSplit && "lg:flex lg:h-full lg:min-h-0 lg:flex-col",
                      isPassageSplit &&
                        "lg:h-full lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:pr-1 lg:pb-12 scrollbar-thin",
                      tabbed ? (readingMobileTab === "questions" ? "block" : "hidden") : "block",
                    )}
                  >
                    {tabbed && (
                      <div className="mb-2 flex items-center justify-between border-b border-border/60 pb-2 lg:hidden">
                        <span className="text-xs font-medium text-fg-muted">
                          {tg("questionCount", { count: (group?.questions || []).length })}
                        </span>
                        <button
                          type="button"
                          aria-pressed={readingMobileTab === "passage"}
                          onClick={() => setReadingMobileTab("passage")}
                          className="text-xs font-semibold text-brand underline underline-offset-4 touch-manipulation"
                        >
                          ← {tg("backToPassage")}
                        </button>
                      </div>
                    )}
                    {isDispatchableObjectiveGroup ? (
                      <QuestionGroupDispatcher
                        group={group}
                        skill={skill}
                        attemptId={attemptId}
                        answers={answers}
                        onAnswer={onAnswer}
                        audioSet={audioSet}
                        audioDurations={audioDurations}
                        timed={timed}
                        flaggedQuestions={flaggedQuestions}
                        onToggleFlag={onToggleFlag}
                        practice={practice}
                      />
                    ) : (
                      group.questions.map((q) => (
                        <div
                          key={q.id}
                          id={`q-${q.id}`}
                          data-q-row
                          className={cn(
                            "scroll-mt-[var(--bw-sticky-offset,7rem)]",
                            isWritingSplit && "flex min-h-0 flex-1 flex-col",
                          )}
                          {...(isWritingSplit ? { "data-testid": "writing-answer-panel" } : {})}
                        >
                          <QuestionInput
                            key={q.id}
                            question={q}
                            partNumber={partNumber ?? group.partNumber ?? partIndex + 1}
                            groupTitle={group.title ?? undefined}
                            groupInstructions={group.instructions}
                            attemptId={attemptId}
                            value={answers[q.id] ?? ""}
                            hasAudio={audioSet.has(q.id)}
                            audioDurationMs={audioDurations?.[q.id]}
                            timed={timed}
                            onChange={(v) => onAnswer(q.id, v)}
                            multilevelSkill={skill}
                            isFlagged={flaggedQuestions?.has(q.id)}
                            onToggleFlag={onToggleFlag ? () => onToggleFlag(q.id) : undefined}
                            promptInTaskPanel={isWritingSplit}
                          />
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        );

        if (!showPracticeScript) return mainBody;
        const scriptBlocks = formatAudioscriptBlocks(practice?.script ?? "");
        return (
          <div
            data-testid="practice-audioscript-split"
            className="flex min-h-0 flex-1 flex-col gap-3 lg:grid lg:h-full lg:grid-rows-[minmax(0,1fr)] lg:grid-cols-[minmax(260px,34%)_minmax(0,1fr)] xl:grid-cols-[minmax(300px,36%)_minmax(0,1fr)] lg:gap-4 lg:overflow-hidden"
          >
            <aside
              data-testid="practice-audioscript-pane"
              role="region"
              aria-label={tp("scriptTitle")}
              className="flex max-h-60 shrink-0 flex-col overflow-hidden rounded-field border border-border bg-bg-subtle text-sm text-fg lg:h-full lg:max-h-none lg:min-h-0"
            >
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-bg-subtle/95 px-3 py-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                  {tp("scriptTitle")}
                </span>
                <button
                  type="button"
                  onClick={() => setScriptOpen(false)}
                  aria-label={tp("hideScript")}
                  className="inline-flex size-6 items-center justify-center rounded text-fg-muted hover:bg-surface-hover hover:text-fg"
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              </div>
              <div
                data-testid="practice-audioscript-scroll"
                className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-3.5 py-3 leading-relaxed scrollbar-thin"
              >
                {scriptBlocks.map((block, index) => (
                  <p key={index} className="break-words text-sm leading-[1.68] text-fg/95">
                    {block.speaker ? (
                      <>
                        <span className="mr-1.5 font-semibold text-fg">{block.speaker}:</span>
                        <span>{block.text}</span>
                      </>
                    ) : (
                      block.text
                    )}
                  </p>
                ))}
              </div>
            </aside>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:h-full lg:overflow-hidden">
              {mainBody}
            </div>
          </div>
        );
      })()}
    </Card>
  );
}

export function EssayQuestionEditor({
  q,
  attemptId,
  value,
  onChange,
  multilevelSkill,
  groupTitle,
  header,
  promptInTaskPanel = false,
}: {
  promptInTaskPanel?: boolean;
  q: MockQuestion;
  attemptId: string;
  value: string;
  onChange: (v: string) => void;
  multilevelSkill?: MockSkill;
  groupTitle?: string;
  header: React.ReactNode;
}) {
  const tx = useTranslations("mock.runnerUx");
  const minWords =
    q.guidance?.wordMin ??
    (q.type === "essay_task1" ? 150 : q.type === "essay_task2" ? 250 : q.wordLimit ?? 0);

  const draftKey = `bw_writing_draft_${attemptId}_${q.id}`;
  const [dismissedDraftKey, setDismissedDraftKey] = React.useState<string | null>(null);
  const subscribeDraft = React.useCallback((notify: () => void) => {
    window.addEventListener("storage", notify);
    return () => window.removeEventListener("storage", notify);
  }, []);
  const browserDraft = React.useSyncExternalStore(
    subscribeDraft,
    () => {
      try {
        return localStorage.getItem(draftKey);
      } catch {
        return null;
      }
    },
    () => null,
  );

  const [writingMode, setWritingMode] = React.useState<"type" | "image">("type");
  const [localDraft, setLocalDraft] = React.useState<string | null>(browserDraft);

  const handleWritingChange = (text: string) => {
    setDismissedDraftKey(draftKey);
    onChange(text);
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem(draftKey, text);
        setLocalDraft(text);
      } catch {
        setLocalDraft(null);
      }
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {browserDraft !== null && browserDraft !== value && dismissedDraftKey !== draftKey && (
        <details className="shrink-0 rounded-xl border border-warning-border bg-warning-bg p-3 text-sm text-fg">
          <summary className="cursor-pointer font-semibold">{tx("writingDraftFound")}</summary>
          <p className="mt-2 text-fg-muted">{tx("writingDraftExplanation")}</p>
          <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-surface p-2 font-sans">
            {browserDraft.trim() ? browserDraft : tx("writingDraftEmpty")}
          </pre>
          <Button
            type="button"
            variant="outline"
            className="mt-2 min-h-[44px]"
            onClick={() => handleWritingChange(browserDraft)}
          >
            {tx("writingDraftRestore")}
          </Button>
        </details>
      )}

      {q.guidance && multilevelSkill === "writing" ? (
        <div className="shrink-0 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {multilevelTaskName(q.guidance, `Task ${q.number}`) === groupTitle ? (
              <span />
            ) : (
              <p className="font-semibold text-fg">
                {multilevelTaskName(q.guidance, `Task ${q.number}`)}
              </p>
            )}
            <MultilevelTaskMeta question={q} />
          </div>
          {!promptInTaskPanel && (
            <p className="whitespace-pre-line text-sm text-fg">
              {q.prompt}
            </p>
          )}
        </div>
      ) : (
        <div className="shrink-0">{header}</div>
      )}

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div
          className="flex items-center gap-1 rounded-control border border-border bg-bg-subtle p-1"
          role="group"
          aria-label={tx("writingModeLabel")}
        >
          <button
            type="button"
            aria-pressed={writingMode === "type"}
            onClick={() => setWritingMode("type")}
            className={cn(
              "flex min-h-8 items-center gap-1.5 rounded-field px-2.5 text-sm font-medium transition-colors duration-fast",
              writingMode === "type" ? "bg-surface text-fg shadow-e1" : "text-fg-muted hover:text-fg",
            )}
          >
            <Keyboard className="size-3.5" aria-hidden /> {tx("writingModeType")}
          </button>
          <button
            type="button"
            aria-pressed={writingMode === "image"}
            onClick={() => setWritingMode("image")}
            className={cn(
              "flex min-h-8 items-center gap-1.5 rounded-field px-2.5 text-sm font-medium transition-colors duration-fast",
              writingMode === "image"
                ? "bg-surface text-fg shadow-e1"
                : "text-fg-muted hover:text-fg",
            )}
          >
            <Camera className="size-3.5" aria-hidden /> {tx("writingModeOcr")}
          </button>
        </div>
        {value.trim() && localDraft === value && (
          <span className="flex items-center gap-1 text-sm font-medium text-brand-subtle-fg">
            <CheckCircle2 className="size-3" aria-hidden /> {tx("writingDraftKept")}
          </span>
        )}
      </div>

      {writingMode === "image" ? (
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
          <WritingImageOcr
            attemptId={attemptId}
            questionId={q.id}
            currentText={value}
            onExtractedText={(ocrText, mode) => {
              const nextText =
                mode === "append" && value.trim() ? `${value.trim()}\n\n${ocrText}` : ocrText;
              handleWritingChange(nextText);
            }}
          />
          {value.trim() && (
            <div className="space-y-1.5 rounded-xl border border-brand/20 bg-brand-subtle/20 p-3">
              <div className="flex items-center justify-between text-xs font-semibold text-brand">
                <span>{tx("ocrEditTitle")}</span>
                <span className="tabular-nums">{tx("wordCount", { count: countWords(value) })}</span>
              </div>
              <Textarea
                value={value}
                onChange={(e) => handleWritingChange(e.target.value)}
                className="min-h-36 resize-y font-sans text-base leading-relaxed"
                placeholder={tx("ocrPlaceholder")}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
                {...{ [WRITING_AREA_ATTRIBUTE]: "" }}
              />
            </div>
          )}
        </div>
      ) : (
        <>
          <Textarea
            value={value}
            onChange={(e) => handleWritingChange(e.target.value)}
            className="min-h-60 flex-1 resize-y font-sans text-base leading-relaxed touch-manipulation focus-visible:border-brand sm:text-[16px] lg:min-h-[12rem] lg:resize-none"
            aria-label={tx("writingResponseLabel", { number: q.displayNumber ?? q.number })}
            placeholder={tx("writingPlaceholder")}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            autoComplete="off"
            {...{ [WRITING_AREA_ATTRIBUTE]: "" }}
          />
          <div className="shrink-0 pt-0.5 text-xs">
            <WritingResponseGuide
              value={value}
              minimum={minWords}
              maximum={q.guidance?.wordMax}
              taskKey={`${attemptId}:${q.id}`}
              suggestedMinutes={suggestedWritingMinutes(q.type)}
            />
          </div>
        </>
      )}
    </div>
  );
}

function QuestionInput({
  question: q,
  partNumber,
  attemptId,
  value,
  hasAudio,
  audioDurationMs,
  timed,
  onChange,
  unavailableOptions,
  sharedBank,
  multilevelSkill,
  groupTitle,
  isFlagged,
  onToggleFlag,
  promptInTaskPanel = false,
  groupInstructions,
}: {
  promptInTaskPanel?: boolean;
  groupInstructions?: string | null;
  partNumber?: number | null;
  question: MockQuestion;
  attemptId: string;
  value: string;
  hasAudio: boolean;
  audioDurationMs?: number;
  timed: boolean;
  onChange: (v: string) => void;
  unavailableOptions?: string[];
  sharedBank?: boolean;
  multilevelSkill?: MockSkill;
  groupTitle?: string;
  isFlagged?: boolean;
  onToggleFlag?: () => void;
}) {
  const tx = useTranslations("mock.runnerUx");
  const ts = useTranslations("mock.stepper");

  const flagButton = onToggleFlag ? (
    <button
      type="button"
      onClick={onToggleFlag}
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
  ) : null;

  const writingTaskHeading = ESSAY.has(q.type)
    ? ts("taskN", { n: q.type === "essay_task2" ? 2 : q.displayNumber ?? q.number })
    : null;

  const header = (
    <div className="flex items-start gap-2.5">
      <span className="grid size-7 shrink-0 place-items-center rounded-field border border-border-strong bg-bg-subtle text-sm font-bold text-fg tabular-nums">
        {q.displayNumber ?? q.number}
      </span>
      {promptInTaskPanel ? (
        <span className="flex min-w-0 flex-1 items-center gap-2 pt-0.5 text-sm font-semibold text-fg">
          <span className="truncate">{writingTaskHeading ?? groupTitle}</span>
        </span>
      ) : (
        <p className="min-w-0 flex-1 whitespace-pre-line pt-0.5 text-base leading-relaxed text-fg">
          {q.prompt}
        </p>
      )}
      {flagButton}
    </div>
  );

  if (q.type === "speaking_task") {
    return (
      <div className="space-y-3" data-testid="speaking-workspace">
        <div
          className="max-h-[38dvh] overflow-y-auto rounded-card border border-border bg-surface p-3.5 sm:p-4 scrollbar-thin"
          data-testid="speaking-cue-card"
        >
          {header}
        </div>
        <div className="shrink-0" data-testid="speaking-controls">
          {q.guidance ? (
            <MultilevelRecorder
              attemptId={attemptId}
              questionId={q.id}
              timed={timed}
              initialHasAudio={hasAudio}
              initialAudioDurationMs={audioDurationMs}
              responseSeconds={q.guidance.responseSeconds}
              prompt={q.prompt}
              startPhase={() =>
                api.post<MediaPhase>(`/mock/attempts/${attemptId}/speaking/${q.id}/start`)
              }
              upload={async (blob) => {
                const form = new FormData();
                form.append("audio", blob, recordingFileName(blob));
                return api.post(`/mock/attempts/${attemptId}/speaking/${q.id}`, form);
              }}
            />
          ) : (
            <SpeakingRecorder
              attemptId={attemptId}
              questionId={q.id}
              initialHasAudio={hasAudio}
              prompt={q.prompt}
              partNumber={partNumber}
              groupTitle={groupTitle}
              fallbackResponse={value}
              onFallbackResponse={onChange}
            />
          )}
        </div>
      </div>
    );
  }

  if (ESSAY.has(q.type)) {
    return (
      <EssayQuestionEditor
        q={q}
        attemptId={attemptId}
        value={value}
        onChange={onChange}
        multilevelSkill={multilevelSkill}
        groupTitle={groupTitle}
        header={header}
        promptInTaskPanel={promptInTaskPanel}
      />
    );
  }

  return (
    <ObjectiveQuestionRow
      question={q}
      groupTitle={groupTitle}
      groupInstructions={groupInstructions}
      attemptId={attemptId}
      value={value}
      onChange={onChange}
      skill={multilevelSkill ?? "reading"}
      sharedBank={sharedBank}
      unavailableOptions={unavailableOptions}
      isFlagged={isFlagged}
      onToggleFlag={onToggleFlag}
    />
  );
}
