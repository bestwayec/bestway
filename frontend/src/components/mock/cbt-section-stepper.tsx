"use client";

import * as React from "react";
import { Flag, ArrowLeft, ArrowRight, CheckCircle2, LayoutGrid, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";
import { useRunnerShortcuts } from "./runner-shortcuts";
import type { ExamSimulatorMode, MockQuestion, MockSection, MockSkill } from "@/lib/types";
import { multilevelQuestionAnswered } from "@/lib/multilevel-completeness";

import { objectiveNumberLabel, objectivePositionCount, selectedObjectiveOptions } from "@/lib/objective-question";
import { examContentUnits } from "@/lib/exam-content-units";
import { scrollElementIntoViewSmart, waitForElementById } from "@/lib/smart-scroll";

export interface CbtSectionStepperProps {
  attemptId?: string;
  canonicalListening?: boolean;
  skill: MockSkill;
  groups: MockSection["groups"];
  answers: Record<string, string>;
  audioSet: Set<string>;
  audioDurations?: Record<string, number>;
  simulatorMode?: ExamSimulatorMode;
  flaggedQuestions?: Set<string>;
  /** Answered locally but not yet confirmed by the server (queued or saving). */
  unconfirmedQuestions?: Set<string>;
  onToggleFlag?: (qid: string) => void;
  onActiveQuestionChange?: (questionNumber: number) => void;
  activePartIndex?: number;
  onActivePartIndexChange?: (index: number) => void;
  renderGroupBlock: (
    group: MockSection["groups"][number],
    onReviewComplete?: () => void,
    partIndex?: number,
    taskGroups?: MockSection["groups"],
    partNumber?: number,
    unitKey?: string,
  ) => React.ReactNode;
  onReviewComplete?: () => void;
  onNextSection?: () => void;
  onSubmitSection?: () => void;
  isLastSection?: boolean;
  isFullTest?: boolean;
  /** Focus mode: the bar keeps only the question controls. */
  focus?: boolean;
}

function filledPositions(question: MockQuestion, answers: Record<string, string>, recordings: ReadonlySet<string>) {
  const count = objectivePositionCount(question);
  if (count > 1) {
    const selected = selectedObjectiveOptions(answers[question.id] ?? "", question.options ?? []);
    return Math.min(count, new Set(selected).size);
  }
  return multilevelQuestionAnswered(question, answers, recordings) ? 1 : 0;
}

/** Another part of the exam window (e.g. the submission review) asks the navigator to open a question. */
export const EXAM_JUMP_EVENT = "bw-exam-jump-question";
export function requestQuestionJump(questionId: string) {
  window.dispatchEvent(new CustomEvent(EXAM_JUMP_EVENT, { detail: { questionId } }));
}

export type NavigatorFilter = "all" | "unanswered" | "answered" | "flagged" | "pending";
export const NAVIGATOR_FILTERS: NavigatorFilter[] = ["all", "unanswered", "answered", "flagged", "pending"];
/** Answer, save and flag states are independent: an answered question can also be flagged or pending. */
export function matchesNavigatorFilter(filter: NavigatorFilter, state: { answered: boolean; flagged: boolean; pending: boolean }): boolean {
  switch (filter) {
    case "unanswered": return !state.answered;
    case "answered": return state.answered;
    case "flagged": return state.flagged;
    case "pending": return state.pending;
    default: return true;
  }
}

export function CbtSectionStepper({
  skill,
  groups,
  attemptId,
  canonicalListening = true,
  answers,
  audioSet,
  simulatorMode = "cdi",
  flaggedQuestions: externalFlags,
  unconfirmedQuestions,
  onToggleFlag: externalToggleFlag,
  onActiveQuestionChange,
  activePartIndex: externalPartIndex,
  onActivePartIndexChange,
  renderGroupBlock,
  onReviewComplete,
  onNextSection,
  onSubmitSection,
  isLastSection = false,
  isFullTest = false,
  focus = false,
}: CbtSectionStepperProps) {
  const t = useTranslations("mock.stepper");
  const units = React.useMemo(() => examContentUnits(groups || [], skill, canonicalListening), [groups, skill, canonicalListening]);
  const positionKey = attemptId ? `bw_exam_position_${attemptId}_${skill}` : null;
  const [initialQuestion] = React.useState(() => {
    try { return positionKey ? sessionStorage.getItem(positionKey) : null; }
    catch { return null; }
  });
  const [internalPartIndex, setInternalPartIndex] = React.useState(() =>
    Math.max(0, units.findIndex((unit) => unit.groups.some((group) => group.questions?.some((q) => q.id === initialQuestion)))));
  const activePartIndex = externalPartIndex ?? internalPartIndex;
  const setActivePartIndex = React.useCallback(
    (next: number) => {
      if (onActivePartIndexChange) onActivePartIndexChange(next);
      else setInternalPartIndex(next);
    },
    [onActivePartIndexChange],
  );
  const [internalFlags, setInternalFlags] = React.useState<Set<string>>(new Set());
  const [activeQuestionId, setActiveQuestionId] = React.useState<string | null>(initialQuestion);

  const flaggedQuestions = externalFlags ?? internalFlags;

  const unitLabelKey = skill === "reading" ? "passageN" : skill === "writing" ? "taskN" : "partN";

  // Flatten questions. `label` is the authored question number the student
  // sees next to the question (e.g. 9 when a part is absent); the sequential
  // position is only a fallback for items without a number.
  const flattenedQuestions = React.useMemo(() => {
    let globalNum = 1;
    return units.flatMap((unit, groupIdx) =>
      unit.groups.flatMap((group) => (group.questions || []).map((q) => ({
        ...q,
        label: typeof q.displayNumber === "number" && q.displayNumber > 0 ? q.displayNumber : typeof q.number === "number" && q.number > 0 ? q.number : globalNum,
        displayLabel: objectiveNumberLabel(q),
        globalIndex: globalNum++,
        groupIndex: groupIdx,
        groupTitle:
          group.title ||
          t(unitLabelKey, { n: unit.number }),
      })))
    );
  }, [units, t, unitLabelKey]);

  // A shorter section (or a resumed one) never keeps a part number it does not have.
  React.useEffect(() => {
    if (activePartIndex > 0 && activePartIndex >= units.length) setActivePartIndex(0);
  }, [activePartIndex, units.length]);

  // Set initial active question
  React.useEffect(() => {
    if (!activeQuestionId && flattenedQuestions.length > 0) {
      setActiveQuestionId(flattenedQuestions[0].id);
    }
  }, [flattenedQuestions, activeQuestionId]);

  // Sync active question to the first question of active group if current active is outside
  React.useEffect(() => {
    const currentGroupQuestions = flattenedQuestions.filter(
      (q) => q.groupIndex === activePartIndex
    );
    if (currentGroupQuestions.length > 0) {
      const isCurrentInGroup = currentGroupQuestions.some(
        (q) => q.id === activeQuestionId
      );
      if (!isCurrentInGroup) {
        setActiveQuestionId(currentGroupQuestions[0].id);
      }
    }
  }, [activePartIndex, flattenedQuestions, activeQuestionId]);

  React.useEffect(() => {
    if (!activeQuestionId) return;
    const found = flattenedQuestions.find((q) => q.id === activeQuestionId);
    if (found) {
      onActiveQuestionChange?.(found.label);
      try { if (positionKey) sessionStorage.setItem(positionKey, found.id); } catch {}
    }
  }, [activeQuestionId, flattenedQuestions, onActiveQuestionChange, positionKey]);

  const toggleFlag = (qid: string) => {
    if (externalToggleFlag) {
      externalToggleFlag(qid);
      return;
    }
    setInternalFlags((prev) => {
      const next = new Set(prev);
      if (next.has(qid)) {
        next.delete(qid);
      } else {
        next.add(qid);
      }
      return next;
    });
  };

  const cancelJumpRef = React.useRef<(() => void) | null>(null);
  const unitHostRef = React.useRef<HTMLDivElement | null>(null);
  const partPaletteRef = React.useRef<HTMLDivElement | null>(null);
  const focusLockUntilRef = React.useRef(0);
  React.useEffect(() => () => { cancelJumpRef.current?.(); }, []);

  const jumpToQuestion = (q: (typeof flattenedQuestions)[number]) => {
    cancelJumpRef.current?.();
    focusLockUntilRef.current = Date.now() + 450;
    setActivePartIndex(q.groupIndex);
    setActiveQuestionId(q.id);
    cancelJumpRef.current = waitForElementById(`q-${q.id}`, (element) => {
      const focusQuestion = () => {
        scrollElementIntoViewSmart(element, { block: "center" });
        const target = element.querySelector<HTMLElement>(
          "input:not([type=hidden]):not([disabled]), textarea:not([disabled]), select, [role=radio], button:not([disabled])",
        );
        if (target) target.focus({ preventScroll: true });
        else {
          element.tabIndex = -1;
          element.focus({ preventScroll: true });
        }
      };
      const visible = element.dispatchEvent(new Event("bw-exam-show-question", { bubbles: true, cancelable: true }));
      if (visible) focusQuestion();
      else requestAnimationFrame(focusQuestion);
    });
  };

  const activeUnit = units[activePartIndex] ?? units[0];

  // Part stats for tabs
  const partStats = React.useMemo(() => {
    return units.map(({ source: group, groups: members, number }, idx) => {
      const qs = members.flatMap((item) => item.questions || []);
      const totalCount = qs.reduce((total, q) => total + objectivePositionCount(q), 0);
      const answeredCount = qs.reduce((total, q) => total + filledPositions(q, answers, audioSet), 0);
      const isComplete = totalCount > 0 && answeredCount === totalCount;
      const partNo = number;
      const label =
        group?.title ||
        t(unitLabelKey, { n: partNo || idx + 1 });
      return {
        label,
        shortLabel: t(unitLabelKey, { n: partNo }),
        answeredCount,
        totalCount,
        isComplete,
      };
    });
  }, [units, unitLabelKey, answers, audioSet, t]);

  const currentFlagged = activeQuestionId
    ? flaggedQuestions.has(activeQuestionId)
    : false;
  const isDtm = simulatorMode === "dtm";

  // Roving tab stop: each palette is one Tab stop; arrows, Home and End move inside it.
  const currentIndex = Math.max(0, flattenedQuestions.findIndex((q) => q.id === activeQuestionId));
  const activeQuestion = flattenedQuestions[currentIndex];
  const [rovingId, setRovingId] = React.useState<string | null>(null);
  const onPaletteKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const list = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-qid]")];
    const at = Math.max(0, list.indexOf(document.activeElement as HTMLButtonElement));
    const last = list.length - 1;
    const next = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: last }[event.key];
    if (next === undefined || last < 0) return;
    event.preventDefault();
    const target = list[Math.max(0, Math.min(last, next))];
    setRovingId(target.dataset.qid ?? null);
    target.focus();
  };
  const tabStopIn = (ids: string[]) => (rovingId && ids.includes(rovingId) ? rovingId : activeQuestionId && ids.includes(activeQuestionId) ? activeQuestionId : ids[0]);

  // Every question of the section: a sheet on demand (phones always use it; the bar shows the open part's questions).
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const sheetClose = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    if (!sheetOpen) return;
    sheetClose.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setSheetOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sheetOpen]);

  const [filter, setFilter] = React.useState<NavigatorFilter>("all");
  const questionState = (q: (typeof flattenedQuestions)[number]) => {
    const answered = filledPositions(q, answers, audioSet) === objectivePositionCount(q);
    return { answered, flagged: flaggedQuestions.has(q.id), pending: answered && !!unconfirmedQuestions?.has(q.id) };
  };
  const filterCounts = Object.fromEntries(NAVIGATOR_FILTERS.map((name) => [name, flattenedQuestions.filter((q) => matchesNavigatorFilter(name, questionState(q))).length])) as Record<NavigatorFilter, number>;
  const shownInSheet = (q: (typeof flattenedQuestions)[number]) => matchesNavigatorFilter(filter, questionState(q));

  // The submission review (and other panels) can open a question of this section.
  const jumpRef = React.useRef<(id: string) => void>(() => undefined);
  React.useEffect(() => {
    const onJump = (event: Event) => jumpRef.current((event as CustomEvent<{ questionId: string }>).detail?.questionId);
    window.addEventListener(EXAM_JUMP_EVENT, onJump);
    return () => window.removeEventListener(EXAM_JUMP_EVENT, onJump);
  }, []);

  const answeredTotal = partStats.reduce((total, part) => total + part.answeredCount, 0);
  const totalPositions = partStats.reduce((total, part) => total + part.totalCount, 0);
  const goTo = (index: number) => {
    const q = flattenedQuestions[index];
    if (q) jumpToQuestion(q);
  };

  const paletteButton = (q: (typeof flattenedQuestions)[number], tabStop: string | undefined, onOpen?: () => void) => {
    const isAns = filledPositions(q, answers, audioSet) === objectivePositionCount(q);
    const isFlag = flaggedQuestions.has(q.id);
    const isPending = isAns && !!unconfirmedQuestions?.has(q.id);
    const isCurrent = q.id === activeQuestionId;
    const isCurrentPart = q.groupIndex === activePartIndex;
    return (
      <button
        key={q.id}
        type="button"
        data-qid={q.id}
        onClick={() => { jumpToQuestion(q); onOpen?.(); }}
        onFocus={() => setRovingId(q.id)}
        tabIndex={q.id === tabStop ? 0 : -1}
        aria-current={isCurrent ? "true" : undefined}
        aria-label={`${t("questionLabel", { label: q.displayLabel, part: q.groupTitle })}, ${
          isAns ? t("stateAnswered") : t("stateNotAnswered")
        }${isPending ? `, ${t("stateSaving")}` : ""}${isFlag ? `, ${t("stateFlagged")}` : ""}`}
        title={`${t("questionLabel", { label: q.displayLabel, part: q.groupTitle })}${
          isAns ? ` - ${t("stateAnswered")}` : ""
        }${isFlag ? ` - ${t("stateFlagged")}` : ""}`}
        className={cn(
          "relative flex h-11 min-w-11 shrink-0 items-center justify-center overflow-hidden rounded-field px-1 text-sm font-bold tabular-nums transition-colors duration-fast touch-manipulation md:h-8 md:min-w-[30px] md:px-1 md:text-xs",
          isCurrent && "ring-2 ring-fg ring-offset-1 ring-offset-surface",
          isDtm
            ? isFlag
              ? "bg-warning text-warning-fg border border-warning shadow-xs"
              : isAns
              ? "bg-brand text-brand-fg border border-brand shadow-xs"
              : "bg-surface-hover text-fg-muted border border-border-strong"
            : isAns
            ? "bg-brand text-brand-fg"
            : isCurrentPart
            ? "border border-border-strong bg-surface text-fg hover:bg-surface-hover"
            : "border border-border bg-bg-subtle text-fg-muted hover:text-fg",
          // Flagged keeps its answered / unanswered fill and adds a warning outline and corner mark.
          isFlag && !isDtm && "outline outline-2 -outline-offset-2 outline-warning",
          // Not yet confirmed by the server: dashed edge and a dot (not colour alone).
          isPending && "border-2 border-dashed border-brand-fg/80",
        )}
        data-answered={isAns || undefined}
        data-flagged={isFlag || undefined}
        data-pending={isPending || undefined}
        data-active={isCurrent ? "true" : undefined}
      >
        {q.displayLabel}
        {isAns && !isPending && <span className="absolute bottom-0.5 left-1/2 h-0.5 w-3 -translate-x-1/2 rounded-full bg-current opacity-80" aria-hidden />}
        {isPending && <span className="absolute bottom-0.5 left-1/2 size-1.5 -translate-x-1/2 rounded-full bg-current" aria-hidden />}
        {isFlag && <span className="absolute right-0 top-0 size-0 border-l-[9px] border-t-[9px] border-l-transparent border-t-warning" aria-hidden />}
      </button>
    );
  };

  const partQuestions = React.useMemo(
    () => flattenedQuestions.filter((q) => q.groupIndex === activePartIndex),
    [flattenedQuestions, activePartIndex],
  );
  const partQuestionIdsKey = partQuestions.map((q) => q.id).join(",");

  // Keep the bottom navigator active badge synced with whichever question is scrolled into view.
  React.useEffect(() => {
    const host = unitHostRef.current;
    if (!host || typeof IntersectionObserver === "undefined" || !partQuestionIdsKey) return;
    const partQuestionIdSet = new Set(partQuestionIdsKey.split(","));
    const questionElements = [...host.querySelectorAll<HTMLElement>('[id^="q-"]')].filter((el) =>
      partQuestionIdSet.has(el.id.slice(2)),
    );
    if (questionElements.length === 0) return;

    const candidateRoot = questionElements[0].closest<HTMLElement>("[data-scroll-panel]");
    const scrollRoot =
      candidateRoot && candidateRoot.scrollHeight > candidateRoot.clientHeight ? candidateRoot : null;
    const visible = new Map<string, { ratio: number; top: number }>();

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const qid = entry.target.id.slice(2);
          if (entry.isIntersecting && entry.intersectionRatio > 0) {
            visible.set(qid, { ratio: entry.intersectionRatio, top: entry.boundingClientRect.top });
          } else {
            visible.delete(qid);
          }
        }
        if (Date.now() < focusLockUntilRef.current || visible.size === 0) return;
        let bestId: string | null = null;
        let bestScore = Infinity;
        for (const [qid, info] of visible.entries()) {
          // Prefer the topmost visible question; reward higher intersection ratio on ties.
          const score = Math.abs(info.top) - info.ratio * 40;
          if (score < bestScore) {
            bestScore = score;
            bestId = qid;
          }
        }
        if (bestId) setActiveQuestionId((prev) => (prev === bestId ? prev : bestId));
      },
      { root: scrollRoot, rootMargin: "-8% 0px -50% 0px", threshold: [0, 0.25, 0.5, 1] },
    );

    for (const el of questionElements) observer.observe(el);
    return () => observer.disconnect();
  }, [activePartIndex, partQuestionIdsKey]);

  React.useEffect(() => {
    const activeBadge = partPaletteRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    activeBadge?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeQuestionId]);

  const partTabStop = tabStopIn(partQuestions.map((q) => q.id));
  const sheetTabStop = tabStopIn(flattenedQuestions.map((q) => q.id));
  const onLastQuestion = currentIndex >= flattenedQuestions.length - 1;
  // Keyboard: N / P move like the arrows below, F flags the open question (never while typing).
  React.useEffect(() => {
    jumpRef.current = (id: string) => {
      const q = flattenedQuestions.find((item) => item.id === id);
      if (q) { setSheetOpen(false); jumpToQuestion(q); }
    };
  });
  useRunnerShortcuts({
    overview: () => setSheetOpen(true),
    next: () => { if (!onLastQuestion) goTo(currentIndex + 1); },
    previous: () => { if (currentIndex > 0) goTo(currentIndex - 1); },
    flag: () => { if (activeQuestionId) toggleFlag(activeQuestionId); },
  });
  const onLastPart = activePartIndex >= units.length - 1;
  const legend = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-fg-muted">
      <span className="flex items-center gap-1.5"><span className="size-3 rounded-[3px] bg-brand" />{t("legendAnswered")}</span>
      <span className="flex items-center gap-1.5"><span className="size-3 rounded-[3px] border border-border-strong bg-surface outline outline-2 -outline-offset-2 outline-warning" />{t("legendFlagged")}</span>
      <span className="flex items-center gap-1.5"><span className="size-3 rounded-[3px] border border-border-strong bg-surface" />{t("legendUnanswered")}</span>
      <span className="flex items-center gap-1.5"><span className="size-3 rounded-[3px] border-2 border-dashed border-brand bg-brand/40" />{t("legendSaving")}</span>
    </div>
  );
  const iconButton = "min-h-11 min-w-11 px-2 touch-manipulation md:min-h-8 md:min-w-8 md:h-8 md:w-8 md:px-0";

  return (
    // Bounded flex column on desktop (no outer scroll); min-h on mobile so the bar sits at the bottom.
    <div className="flex min-h-[calc(100dvh-4rem)] flex-1 flex-col gap-2 lg:h-full lg:min-h-0 lg:gap-0 lg:overflow-hidden">
      {/* The open part */}
      {activeUnit && (
        <div
          ref={unitHostRef}
          className="flex min-h-0 min-w-0 flex-1 flex-col transition-opacity duration-200 lg:overflow-hidden"
          onFocusCapture={(event) => {
            const element = (event.target as HTMLElement).closest<HTMLElement>('[id^="q-"]');
            if (element) {
              focusLockUntilRef.current = Date.now() + 400;
              setActiveQuestionId(element.id.slice(2));
            }
          }}
        >
          {renderGroupBlock(activeUnit.source, onReviewComplete, activePartIndex, activeUnit.groups, activeUnit.number, activeUnit.key)}
        </div>
      )}

      {/* Persistent bottom navigation: single crisp bar at xl+ (1280/1366+), clean 2-row at md..lg, mobile drawer on phones. */}
      <div
        data-runner-bottom
        className={cn(
          "sticky bottom-0 z-30 -mx-4 shrink-0 border-t px-2 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] backdrop-blur-xl sm:mx-0 sm:px-3 lg:static lg:-mx-5 lg:px-5",
          isDtm ? "border-border-strong bg-surface" : "border-border/80 bg-surface/95",
        )}
      >
        <nav className="flex flex-col gap-1.5 xl:flex-row xl:items-center xl:gap-2.5" aria-label={t("navigatorLabel")}>
          {/* Screen readers hear which question is open and its state. */}
          {activeQuestion && (
            <p className="sr-only" aria-live="polite" aria-atomic="true">
              {t("announceQuestion", {
                label: activeQuestion.label,
                total: totalPositions,
                state: filledPositions(activeQuestion, answers, audioSet) === objectivePositionCount(activeQuestion) ? t("stateAnswered") : t("stateNotAnswered"),
              })}
              {flaggedQuestions.has(activeQuestion.id) ? `, ${t("stateFlagged")}` : ""}
            </p>
          )}

          {/* Row 1 on phones/tablets, unboxed into single flex row at xl+ */}
          <div className="flex flex-col gap-1.5 md:flex-row md:items-center md:justify-between md:gap-2 xl:contents">
            {units.length > 1 && !focus && (
              <div className="flex min-w-0 shrink-0 items-center gap-1 overflow-x-auto xl:order-1" role="tablist" aria-label={t("partsLabel")}>
                {partStats.map((part, idx) => {
                  const isActive = idx === activePartIndex;
                  return (
                    <button
                      key={idx}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      aria-label={`${part.label}: ${part.answeredCount}/${part.totalCount}`}
                      title={part.label}
                      onClick={() => setActivePartIndex(idx)}
                      className={cn(
                        "flex min-h-10 shrink-0 items-center gap-1 rounded-control px-2.5 text-sm font-semibold transition-colors duration-fast touch-manipulation md:min-h-8 md:px-2 md:text-xs xl:px-2.5",
                        isActive ? "bg-brand text-brand-fg" : "text-fg-muted hover:bg-surface-hover hover:text-fg",
                      )}
                    >
                      <span className="whitespace-nowrap">{part.shortLabel}</span>
                      <span
                        className={cn(
                          "flex items-center gap-0.5 rounded-full px-1.5 text-[11px] font-bold tabular-nums leading-4",
                          isActive ? "bg-black/20 text-brand-fg dark:bg-fg/25" : "bg-bg-subtle text-fg-muted",
                          // Phones: the count on the open part only, so every part tab fits on one row.
                          !isActive && !part.isComplete && "max-sm:hidden",
                        )}
                      >
                        {part.isComplete ? <CheckCircle2 className="size-3" aria-hidden /> : null}
                        <span className={cn(!isActive && "max-sm:hidden")}>{part.answeredCount}/{part.totalCount}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Right controls cluster (Overview, Flag, Prev, Next; mobile-only section CTA since md+ header already shows Next section / Finish) */}
            <div className="flex shrink-0 items-center gap-1.5 md:gap-1 xl:order-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-haspopup="dialog"
                aria-expanded={sheetOpen}
                onClick={() => setSheetOpen(true)}
                className="min-h-11 flex-1 justify-start gap-1.5 px-2.5 text-sm font-semibold md:h-8 md:min-h-8 md:flex-none md:px-2 md:text-xs"
                title={t("allQuestions")}
              >
                <LayoutGrid className="size-3.5 shrink-0" aria-hidden />
                <span className="md:sr-only">{t("allQuestions")}</span>
                <span className="tabular-nums text-fg-muted">{answeredTotal}/{totalPositions}</span>
              </Button>
              {activeQuestionId && (
                <Button
                  type="button"
                  variant={currentFlagged ? "subtle" : "ghost"}
                  size="sm"
                  aria-pressed={currentFlagged}
                  aria-label={currentFlagged ? t("flagged") : t("flag")}
                  title={currentFlagged ? t("flagged") : t("flag")}
                  onClick={() => toggleFlag(activeQuestionId)}
                  className={cn(iconButton, currentFlagged ? "border border-warning/50 bg-warning/25 text-warning" : "text-fg-muted")}
                >
                  <Flag className={cn("size-4", currentFlagged && "fill-warning text-warning")} aria-hidden />
                </Button>
              )}
              <Button type="button" variant="outline" size="sm" className={iconButton} disabled={currentIndex <= 0} onClick={() => goTo(currentIndex - 1)} aria-label={t("previousQuestion")} title={t("previousQuestion")}>
                <ArrowLeft className="size-4" aria-hidden />
              </Button>
              <Button type="button" variant="outline" size="sm" className={iconButton} disabled={onLastQuestion} onClick={() => goTo(currentIndex + 1)} aria-label={t("nextQuestion")} title={t("nextQuestion")}>
                <ArrowRight className="size-4" aria-hidden />
              </Button>
              {onLastPart && (isFullTest && !isLastSection && onNextSection ? (
                <Button type="button" size="sm" onClick={onNextSection} className="min-h-11 px-3 text-sm font-semibold touch-manipulation md:hidden">
                  {t("nextSection")} →
                </Button>
              ) : onSubmitSection ? (
                <Button type="button" size="sm" onClick={onSubmitSection} className="min-h-11 px-3 text-sm font-semibold touch-manipulation md:hidden">
                  {t("submitSection")}
                </Button>
              ) : null)}
            </div>
          </div>

          {/* Active part's question numbers: wraps cleanly at md..lg so nothing clips; single spacious strip at xl+ */}
          {partQuestions.length > 0 && !focus && (
            <div
              ref={partPaletteRef}
              data-testid="part-palette"
              className="hidden min-w-0 flex-1 flex-wrap items-center gap-1 px-0.5 py-0.5 md:flex xl:order-2 xl:flex-nowrap xl:overflow-x-auto"
              role="toolbar"
              aria-label={t("partQuestions", { part: partStats[activePartIndex]?.label ?? "" })}
              onKeyDown={onPaletteKeyDown}
              onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setRovingId(null); }}
            >
              {partQuestions.map((q) => paletteButton(q, partTabStop))}
            </div>
          )}
        </nav>
      </div>

      {sheetOpen && (
        <div className="anim-fade fixed inset-0 z-[60] flex items-end justify-center bg-black/45 sm:items-center sm:p-4" data-state="open" onClick={() => setSheetOpen(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="question-sheet-title"
            data-state="open"
            className="anim-sheet max-h-[80dvh] w-full overflow-y-auto rounded-t-dialog border border-border bg-surface px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 shadow-e3 sm:anim-pop sm:max-w-2xl sm:rounded-dialog sm:pt-4"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-border-strong sm:hidden" aria-hidden />
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 id="question-sheet-title" className="text-base font-semibold text-fg">
                {t("palette")} ({answeredTotal}/{totalPositions})
              </h2>
              <Button ref={sheetClose} type="button" variant="ghost" size="sm" className={iconButton} onClick={() => setSheetOpen(false)} aria-label={t("closePalette")}>
                <X className="size-4" aria-hidden />
              </Button>
            </div>
            {legend}
            <div className="mt-3 flex flex-wrap gap-1.5" role="radiogroup" aria-label={t("filterLabel")} data-testid="navigator-filters">
              {NAVIGATOR_FILTERS.map((name) => (
                <button
                  key={name}
                  type="button"
                  role="radio"
                  aria-checked={filter === name}
                  data-filter={name}
                  onClick={() => setFilter(name)}
                  className={cn(
                    "inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-sm font-medium touch-manipulation",
                    filter === name ? "border-brand bg-brand-subtle text-brand-subtle-fg" : "border-border bg-surface text-fg-muted hover:text-fg",
                  )}
                >
                  {t(`filter_${name}`)}
                  <span className="tabular-nums text-xs font-bold">{filterCounts[name]}</span>
                </button>
              ))}
            </div>
            <div
              data-testid="question-palette"
              id="question-palette-grid"
              className="mt-3 space-y-3"
              role="toolbar"
              aria-label={t("palette")}
              onKeyDown={onPaletteKeyDown}
              onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setRovingId(null); }}
            >
              {partStats.map((part, idx) => {
                const shown = flattenedQuestions.filter((q) => q.groupIndex === idx && shownInSheet(q));
                if (!shown.length) return null;
                return (
                  <section key={idx} aria-label={part.label}>
                    <p className="mb-2 text-sm font-semibold text-fg-muted">{part.label} · {part.answeredCount}/{part.totalCount}</p>
                    <div className="flex flex-wrap gap-2">
                      {shown.map((q) => paletteButton(q, sheetTabStop, () => setSheetOpen(false)))}
                    </div>
                  </section>
                );
              })}
              {filterCounts[filter] === 0 && <p className="text-sm text-fg-muted" data-testid="navigator-filter-empty">{t(`filterEmpty_${filter}`)}</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

