"use client";

import * as React from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronUp,
  Flag,
  RotateCcw,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  extractSatRwPassageAndStem,
  formatMathText,
  isSatMathSkill,
  parseSatSprPreview,
} from "@/lib/sat";
import { objectiveOptions } from "@/lib/objective-question";
import { loadExamDraft, saveExamDraftPosition } from "@/lib/exam-draft-sync";
import type { MockGroup, MockQuestion, MockSection, MockSkill } from "@/lib/types";
import { CbtAnnotatedText } from "./cbt-annotated-text";
import { EXAM_JUMP_EVENT } from "./cbt-section-stepper";
import { DesmosCalculatorDrawer } from "./desmos-calculator-drawer";
import { ExamProgressBar } from "./exam-response-progress";
import { GroupImage } from "./group-image";
import { parseMcqOptionBadge } from "./groups/group-adapter";
import { ReadingSplitDivider, useDesmosSplit, useReadingSplit } from "./reading-split-divider";
import { useRunnerShortcuts } from "./runner-shortcuts";
import { VOCAB_TEXT_ATTRIBUTE } from "./vocab-lookup";

export interface SatBluebookRunnerProps {
  attemptId: string;
  skill: MockSkill;
  sectionTitle?: string;
  groups: MockSection["groups"];
  answers: Record<string, string>;
  onAnswer: (qid: string, val: string) => void;
  flaggedQuestions?: Set<string>;
  unconfirmedQuestions?: Set<string>;
  onToggleFlag?: (qid: string) => void;
  onActiveQuestionChange?: (questionNumber: number) => void;
  onNextSection?: () => void;
  onSubmitSection?: () => void;
  isLastSection?: boolean;
  isFullTest?: boolean;
  disabled?: boolean;
  /** Optional externally controlled calculator drawer state (e.g., toggled from MockRunner header). */
  calculatorOpen?: boolean;
  onCalculatorOpenChange?: (open: boolean) => void;
  /** Hide built-in top progress bar when the parent MockRunner already renders one under the header. */
  hideTopProgressBar?: boolean;
}

interface SatQuestionItem {
  question: MockQuestion;
  group: MockGroup;
  index: number;
  displayNumber: number;
}

function loadEliminatedMap(storageKey: string): Record<string, string[]> {
  if (typeof window === "undefined") return {};
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as Record<string, string[]>;
  } catch {
    return {};
  }
}

function saveEliminatedMap(storageKey: string, map: Record<string, string[]>) {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(map));
  } catch {
    // Ignore private-mode storage errors
  }
}

function isChoiceSelected(
  value: string,
  opt: { letter: string; label: string; raw: string },
  allOptions: Array<{ letter: string; label: string; raw: string }>,
): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed === opt.raw || trimmed === opt.raw.trim()) return true;
  if (trimmed.toUpperCase() === opt.letter.toUpperCase()) {
    // Only match by letter when no other option literally equals the trimmed string
    const exactOther = allOptions.some(
      (candidate) => candidate.raw !== opt.raw && candidate.raw.trim() === trimmed,
    );
    if (!exactOther) return true;
  }
  return false;
}

/**
 * Digital SAT Bluebook / Magoosh 1-question-at-a-time runner.
 * - Reading & Writing: Split-pane (passage left, question + choices right, responsive stacked on mobile/tablet).
 * - Math: Clean centered or split layout supporting MCQ + SPR grid-in inputs + Desmos Graphing Calculator.
 * - Option Eliminator (X strikethrough) persisted per question for the attempt.
 * - Immediate solid active MCQ selection + live answered counter (e.g. 1/22), Previous/Next,
 *   clickable 1..N question numbers, and "Question X of N" Review Section popover.
 */
export const SatBluebookRunner = React.memo(function SatBluebookRunner({
  attemptId,
  skill,
  sectionTitle,
  groups,
  answers,
  onAnswer,
  flaggedQuestions: externalFlags,
  unconfirmedQuestions,
  onToggleFlag: externalToggleFlag,
  onActiveQuestionChange,
  onNextSection,
  onSubmitSection,
  isLastSection = false,
  isFullTest = false,
  disabled = false,
  calculatorOpen: externalCalcOpen,
  onCalculatorOpenChange,
  hideTopProgressBar = false,
}: SatBluebookRunnerProps) {
  const t = useTranslations("mock.satRunner");
  const tr = useTranslations("mock.runnerUx");
  const ts = useTranslations("mock.stepper");

  const isMath = isSatMathSkill(skill);
  const items = React.useMemo<SatQuestionItem[]>(() => {
    const out: SatQuestionItem[] = [];
    for (const group of groups || []) {
      const qs = group.questions || (group as MockGroup & { items?: MockQuestion[] }).items || [];
      for (const question of qs) {
        const index = out.length;
        const displayNumber =
          typeof question.displayNumber === "number" && question.displayNumber > 0
            ? question.displayNumber
            : typeof question.number === "number" && question.number > 0
              ? question.number
              : index + 1;
        out.push({ question, group, index, displayNumber });
      }
    }
    return out;
  }, [groups]);

  const posKey = `bw_sat_pos_${attemptId}_${skill}`;
  const draftPosScope = `sat:${attemptId}:${skill}`;
  const elimKey = `bw_sat_eliminated_${attemptId}`;

  const [activeIndex, setActiveIndex] = React.useState<number>(() => {
    if (typeof window === "undefined") return 0;
    try {
      const draft = loadExamDraft(draftPosScope);
      if (draft?.position?.questionId) {
        const byId = items.findIndex((item) => item.question.id === draft.position.questionId);
        if (byId >= 0) return byId;
      }
      if (typeof draft?.position?.questionIndex === "number" && draft.position.questionIndex >= 0 && draft.position.questionIndex < items.length) {
        return draft.position.questionIndex;
      }
      const savedQid = sessionStorage.getItem(posKey);
      if (savedQid) {
        const idx = items.findIndex((item) => item.question.id === savedQid);
        if (idx >= 0) return idx;
      }
    } catch {}
    return 0;
  });

  const [internalFlags, setInternalFlags] = React.useState<Set<string>>(() => new Set());
  const flaggedQuestions = externalFlags ?? internalFlags;
  const toggleFlag = React.useCallback(
    (qid: string) => {
      if (externalToggleFlag) {
        externalToggleFlag(qid);
        return;
      }
      setInternalFlags((prev) => {
        const next = new Set(prev);
        if (next.has(qid)) next.delete(qid);
        else next.add(qid);
        return next;
      });
    },
    [externalToggleFlag],
  );

  const [eliminatedMap, setEliminatedMap] = React.useState<Record<string, string[]>>(() =>
    loadEliminatedMap(elimKey),
  );
  const [reviewOpen, setReviewOpen] = React.useState(false);
  const [internalCalcOpen, setInternalCalcOpen] = React.useState(false);
  const calculatorOpen = externalCalcOpen ?? internalCalcOpen;
  const setCalculatorOpen = React.useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === "function" ? next(calculatorOpen) : next;
      if (onCalculatorOpenChange) onCalculatorOpenChange(resolved);
      else setInternalCalcOpen(resolved);
    },
    [calculatorOpen, onCalculatorOpenChange],
  );

  const [splitRatio, setSplitRatio] = useReadingSplit();
  const [desmosSplitRatio, setDesmosSplitRatio] = useDesmosSplit();
  const splitContainerRef = React.useRef<HTMLDivElement>(null);
  const desmosSplitContainerRef = React.useRef<HTMLDivElement>(null);
  const stripRef = React.useRef<HTMLDivElement>(null);

  // Clamp activeIndex if items change
  const safeIndex = items.length > 0 ? Math.min(Math.max(0, activeIndex), items.length - 1) : 0;
  const current = items[safeIndex];

  React.useEffect(() => {
    if (!current) return;
    onActiveQuestionChange?.(current.displayNumber);
    saveExamDraftPosition(draftPosScope, {
      sectionSkill: skill,
      questionId: current.question.id,
      questionIndex: safeIndex,
      questionNumber: current.displayNumber,
    });
    try {
      sessionStorage.setItem(posKey, current.question.id);
    } catch {}
  }, [current, draftPosScope, onActiveQuestionChange, posKey, safeIndex, skill]);

  // Keep active pill scrolled into view in the bottom number strip
  React.useEffect(() => {
    const activeBtn = stripRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    activeBtn?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [safeIndex]);

  // Support global question jump events (e.g., from Submit Confirm modal or Notes panel)
  React.useEffect(() => {
    const onJump = (event: Event) => {
      const qid = (event as CustomEvent<{ questionId: string }>).detail?.questionId;
      if (!qid) return;
      const idx = items.findIndex((item) => item.question.id === qid);
      if (idx >= 0) {
        setActiveIndex(idx);
        setReviewOpen(false);
      }
    };
    window.addEventListener(EXAM_JUMP_EVENT, onJump);
    return () => window.removeEventListener(EXAM_JUMP_EVENT, onJump);
  }, [items]);

  // Close review popover on Escape
  React.useEffect(() => {
    if (!reviewOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setReviewOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reviewOpen]);

  // Keyboard shortcuts (N / P / F / overview)
  useRunnerShortcuts({
    next: () => {
      if (safeIndex < items.length - 1) setActiveIndex(safeIndex + 1);
    },
    previous: () => {
      if (safeIndex > 0) setActiveIndex(safeIndex - 1);
    },
    flag: () => {
      if (current) toggleFlag(current.question.id);
    },
    overview: () => setReviewOpen((open) => !open),
  });

  const toggleEliminate = React.useCallback(
    (qid: string, optionRaw: string, currentlySelected: boolean) => {
      setEliminatedMap((prev) => {
        const list = prev[qid] ?? [];
        const exists = list.includes(optionRaw);
        const nextList = exists ? list.filter((item) => item !== optionRaw) : [...list, optionRaw];
        const next = { ...prev, [qid]: nextList };
        saveEliminatedMap(elimKey, next);
        return next;
      });
      if (currentlySelected) {
        onAnswer(qid, "");
      }
    },
    [elimKey, onAnswer],
  );

  const clearEliminationForOption = React.useCallback(
    (qid: string, optionRaw: string) => {
      setEliminatedMap((prev) => {
        const list = prev[qid];
        if (!list || !list.includes(optionRaw)) return prev;
        const next = { ...prev, [qid]: list.filter((item) => item !== optionRaw) };
        saveEliminatedMap(elimKey, next);
        return next;
      });
    },
    [elimKey],
  );

  const totalCount = items.length;
  const answeredCount = React.useMemo(
    () => items.filter((item) => (answers[item.question.id] ?? "").trim().length > 0).length,
    [items, answers],
  );

  if (!current) return null;

  const q = current.question;
  const group = current.group;
  const rawValue = answers[q.id] ?? "";
  const isAnswered = rawValue.trim().length > 0;
  const isFlagged = flaggedQuestions.has(q.id);
  const isMathSpr = q.type === "math_spr";
  const options = objectiveOptions(q);
  const parsedOptions = options.map((opt, idx) => parseMcqOptionBadge(opt, idx));
  const eliminatedForCurrent = new Set(eliminatedMap[q.id] ?? []);
  const sprPreview = isMathSpr ? parseSatSprPreview(rawValue) : null;

  const rwSplit = !isMath ? extractSatRwPassageAndStem(q, group) : null;
  const resolvedPassage = isMath ? (group.passageText?.trim() ?? "") : (rwSplit?.passage ?? "");
  const resolvedStem = isMath ? (q.prompt ?? q.text ?? "") : (rwSplit?.stem ?? "");
  const hasExplicitPassage = Boolean(resolvedPassage || group.imageUrl);
  // Every SAT Reading & Writing question uses the Bluebook 50/50 split-pane layout.
  const useSplitPane = !isMath || hasExplicitPassage;
  const showMathDesmosSplit = isMath && calculatorOpen;

  const formattedPrompt = resolvedStem ? formatMathText(resolvedStem) : "";
  const questionLoc = `${sectionTitle ? `${sectionTitle} · ` : ""}Q${current.displayNumber}`;

  const renderQuestionNumberButton = (item: SatQuestionItem, inPopover = false) => {
    const itemAns = (answers[item.question.id] ?? "").trim().length > 0;
    const itemFlag = flaggedQuestions.has(item.question.id);
    const itemPending = itemAns && Boolean(unconfirmedQuestions?.has(item.question.id));
    const itemActive = item.index === safeIndex;

    return (
      <button
        key={item.question.id}
        type="button"
        data-testid={inPopover ? `sat-review-q-${item.displayNumber}` : `sat-nav-q-${item.displayNumber}`}
        data-qid={item.question.id}
        data-active={itemActive ? "true" : undefined}
        data-answered={itemAns ? "true" : undefined}
        data-flagged={itemFlag ? "true" : undefined}
        aria-current={itemActive ? "true" : undefined}
        aria-label={`${ts("questionLabel", { label: String(item.displayNumber), part: sectionTitle ?? "" })}, ${
          itemAns ? ts("stateAnswered") : ts("stateNotAnswered")
        }${itemFlag ? `, ${ts("stateFlagged")}` : ""}`}
        onClick={() => {
          setActiveIndex(item.index);
          if (inPopover) setReviewOpen(false);
        }}
        className={cn(
          "relative flex shrink-0 items-center justify-center rounded-field font-bold tabular-nums transition-colors duration-fast touch-manipulation",
          inPopover ? "h-10 w-10 text-sm" : "h-8 min-w-[30px] px-1 text-xs",
          itemActive && "ring-2 ring-fg ring-offset-1 ring-offset-surface",
          itemAns
            ? "bg-brand text-brand-fg"
            : "border border-border-strong bg-surface text-fg hover:bg-surface-hover",
          itemFlag && "outline outline-2 -outline-offset-2 outline-warning",
          itemPending && "border-2 border-dashed border-brand-fg/80",
        )}
      >
        {item.displayNumber}
        {itemFlag && (
          <span
            className="absolute right-0 top-0 size-0 border-l-[8px] border-t-[8px] border-l-transparent border-t-warning"
            aria-hidden
          />
        )}
      </button>
    );
  };

  const questionCard = (
    <div
      id={`q-${q.id}`}
      data-testid="sat-question-card"
      data-question-id={q.id}
      data-question-type={q.type}
      className="flex flex-col gap-4"
    >
      {/* Question Header: number badge + Mark for Review + clear */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
        <div className="flex items-center gap-2.5">
          <span
            data-testid="sat-question-number-badge"
            className={cn(
              "grid h-8 min-w-8 place-items-center rounded-field px-2 text-sm font-bold tabular-nums",
              isAnswered ? "bg-brand text-brand-fg" : "border border-border-strong bg-bg-subtle text-fg",
            )}
          >
            {current.displayNumber}
          </span>
          <button
            type="button"
            data-testid="sat-flag-btn"
            aria-pressed={isFlagged}
            onClick={() => toggleFlag(q.id)}
            className={cn(
              "inline-flex min-h-8 items-center gap-1.5 rounded-field border px-2.5 py-1 text-xs font-semibold transition-colors touch-manipulation",
              isFlagged
                ? "border-warning-border bg-warning-bg text-warning"
                : "border-border bg-surface text-fg-muted hover:bg-surface-hover hover:text-fg",
            )}
          >
            <Flag className={cn("size-3.5", isFlagged && "fill-warning text-warning")} aria-hidden />
            <span>{isFlagged ? t("markedForReview") : t("markForReview")}</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          {isAnswered && !disabled && (
            <button
              type="button"
              data-testid="sat-clear-choice"
              onClick={() => onAnswer(q.id, "")}
              className="inline-flex h-8 items-center gap-1 rounded-field px-2 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <RotateCcw className="size-3" aria-hidden />
              <span className="hidden sm:inline">{t("clearChoice")}</span>
            </button>
          )}
        </div>
      </div>

      {/* Group instructions (when present and not in separate passage pane) */}
      {!useSplitPane && group.instructions?.trim() && (
        <p className="text-xs font-medium text-fg-muted sm:text-sm">{group.instructions}</p>
      )}

      {/* Question Prompt */}
      {formattedPrompt.trim() && (
        <div
          className="whitespace-pre-line text-base font-medium leading-relaxed text-fg sm:text-[17px]"
          {...{ [VOCAB_TEXT_ATTRIBUTE]: "" }}
        >
          {!isMath ? (
            <CbtAnnotatedText
              text={formattedPrompt}
              storageKey={`${attemptId}.${q.id}.prompt`}
              skill={skill}
              locationLabel={questionLoc}
              questionId={q.id}
            />
          ) : (
            formattedPrompt
          )}
        </div>
      )}

      {/* Answer Controls: MCQ vs Math SPR Grid-In */}
      {isMathSpr ? (
        <div className="space-y-3" data-testid={`sat-spr-container-${q.id}`}>
          <div className="rounded-field border border-border bg-bg-subtle p-3 text-xs text-fg-muted">
            <p className="font-semibold text-fg">{t("sprInstructionsTitle")}</p>
            <p className="mt-1 leading-relaxed">{t("sprInstructionsBody")}</p>
          </div>
          <div className="space-y-1.5">
            <Input
              value={rawValue}
              onChange={(event) => onAnswer(q.id, event.target.value)}
              disabled={disabled}
              inputMode="decimal"
              placeholder={tr("satSprPlaceholder")}
              aria-label={tr("answerFor", { number: String(current.displayNumber) })}
              autoComplete="off"
              spellCheck={false}
              data-testid={`sat-spr-input-${q.id}`}
              className={cn(
                "min-h-11 max-w-xs font-mono text-base tabular-nums",
                sprPreview && !sprPreview.empty && !sprPreview.valid && "border-danger focus-visible:ring-danger/40",
              )}
            />
            {sprPreview && !sprPreview.empty && (
              sprPreview.valid ? (
                <p className="text-xs font-medium text-fg-muted tabular-nums" data-testid={`sat-spr-preview-${q.id}`}>
                  {tr("satSprPreview", { value: sprPreview.formattedDecimal ?? rawValue.trim() })}
                </p>
              ) : (
                <p role="alert" className="text-xs font-medium text-danger" data-testid={`sat-spr-error-${q.id}`}>
                  {sprPreview.error === "division_by_zero" ? tr("satSprDivZero") : tr("satSprInvalid")}
                </p>
              )
            )}
          </div>
        </div>
      ) : parsedOptions.length > 0 ? (
        <div
          role="radiogroup"
          aria-label={tr("questionOptions", { number: String(current.displayNumber) })}
          className="space-y-2.5"
        >
          {parsedOptions.map((opt, optIdx) => {
            const checked = isChoiceSelected(rawValue, opt, parsedOptions);
            const isEliminated = eliminatedForCurrent.has(opt.raw) && !checked;
            const displayLabel = opt.label ? formatMathText(opt.label) : opt.letter;

            return (
              <div key={`${q.id}-${opt.letter}-${optIdx}`} className="flex items-stretch gap-2">
                <button
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  disabled={disabled}
                  data-testid={`sat-choice-${q.id}-${opt.letter}`}
                  data-selected={checked ? "true" : "false"}
                  data-eliminated={isEliminated ? "true" : "false"}
                  onClick={() => {
                    if (disabled) return;
                    clearEliminationForOption(q.id, opt.raw);
                    onAnswer(q.id, opt.raw);
                  }}
                  className={cn(
                    "flex min-h-12 flex-1 items-center gap-3 rounded-field border px-3.5 py-2.5 text-left text-sm leading-snug transition-colors duration-fast touch-manipulation sm:text-[15px]",
                    checked
                      ? "border-brand bg-brand font-semibold text-brand-fg shadow-xs"
                      : isEliminated
                        ? "border-border/60 bg-bg-subtle/60 text-fg-subtle line-through opacity-55 hover:opacity-80"
                        : "border-border bg-surface text-fg hover:border-brand/60 hover:bg-bg-subtle",
                  )}
                >
                  <span
                    className={cn(
                      "grid size-7 shrink-0 place-items-center rounded-full border text-xs font-bold transition-colors",
                      checked
                        ? "border-brand-fg/40 bg-brand-fg/20 text-brand-fg"
                        : isEliminated
                          ? "border-border bg-bg-subtle text-fg-subtle"
                          : "border-border-strong bg-bg-subtle text-fg",
                    )}
                  >
                    {opt.letter}
                  </span>
                  <span className={cn("min-w-0 flex-1 break-words", isEliminated && "line-through")}>
                    {opt.label ? displayLabel : opt.letter}
                  </span>
                  {checked && <Check className="size-4 shrink-0" aria-hidden />}
                </button>

                {!disabled && (
                  <button
                    type="button"
                    data-testid={`sat-eliminate-${q.id}-${opt.letter}`}
                    aria-pressed={isEliminated}
                    aria-label={
                      isEliminated
                        ? t("restoreOption", { option: opt.letter })
                        : t("eliminateOption", { option: opt.letter })
                    }
                    title={
                      isEliminated
                        ? t("restoreOption", { option: opt.letter })
                        : t("eliminateOption", { option: opt.letter })
                    }
                    onClick={() => toggleEliminate(q.id, opt.raw, checked)}
                    className={cn(
                      "grid w-10 shrink-0 place-items-center rounded-field border text-xs font-bold transition-colors touch-manipulation",
                      isEliminated
                        ? "border-danger-border bg-danger-bg text-danger"
                        : "border-border bg-surface text-fg-muted hover:border-border-strong hover:bg-surface-hover hover:text-fg",
                    )}
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <Input
          value={rawValue}
          onChange={(event) => onAnswer(q.id, event.target.value)}
          disabled={disabled}
          aria-label={tr("answerFor", { number: String(current.displayNumber) })}
          autoComplete="off"
          spellCheck={false}
          className="min-h-11 max-w-md"
        />
      )}
    </div>
  );

  return (
    <div
      data-testid="sat-bluebook-runner"
      data-sat-domain={isMath ? "math" : "rw"}
      className="flex min-h-[calc(100dvh-4rem)] flex-1 flex-col lg:h-full lg:min-h-0 lg:overflow-hidden"
    >
      {!hideTopProgressBar && (
        <ExamProgressBar answered={answeredCount} total={totalCount} className="lg:mx-0" />
      )}

      {/* Main 1-Question-at-a-Time Workspace */}
      <div className="flex min-h-0 flex-1 flex-col py-2 lg:overflow-hidden">
        {showMathDesmosSplit ? (
          /* SAT Math + Desmos Side-by-Side Resizable Split on Desktop; Drawer on Mobile */
          <div
            ref={desmosSplitContainerRef}
            data-testid="sat-math-desmos-split"
            className="flex min-h-0 flex-1 flex-col gap-3 lg:grid lg:h-full lg:grid-rows-[minmax(0,1fr)] lg:grid-cols-[minmax(320px,var(--math-question))_auto_minmax(340px,var(--math-desmos))] lg:items-stretch lg:gap-2 lg:overflow-hidden"
            style={
              {
                "--math-question": `${desmosSplitRatio}fr`,
                "--math-desmos": `${100 - desmosSplitRatio}fr`,
              } as React.CSSProperties
            }
          >
            {/* Left Pane: Math Question + Choices (never covered by Desmos on desktop) */}
            <div
              data-testid="sat-math-question-pane"
              role="region"
              aria-label={t("questionLabel")}
              className="min-h-0 flex-1 space-y-4 rounded-card border border-border bg-surface p-4 pb-8 sm:p-5 sm:pb-10 lg:h-full lg:overflow-y-auto lg:overscroll-contain scrollbar-thin"
            >
              {group.imageUrl && (
                <GroupImage
                  groupId={group.id}
                  alt={group.title ?? t("passageLabel")}
                />
              )}
              {resolvedPassage && (
                <div className="whitespace-pre-line text-sm leading-relaxed text-fg sm:text-[15.5px]">
                  {formatMathText(resolvedPassage)}
                </div>
              )}
              {questionCard}
            </div>

            {/* Resizable Divider on Desktop */}
            <ReadingSplitDivider
              value={desmosSplitRatio}
              onChange={setDesmosSplitRatio}
              containerRef={desmosSplitContainerRef}
              variant="desmos"
            />

            {/* Right Pane: Desmos Graphing Calculator (inline split on desktop, drawer on mobile) */}
            <div
              data-testid="sat-math-desmos-pane"
              className="min-h-0 lg:h-full lg:overflow-hidden"
            >
              <DesmosCalculatorDrawer
                open={calculatorOpen}
                onClose={() => setCalculatorOpen(false)}
                layout="split"
              />
            </div>
          </div>
        ) : useSplitPane ? (
          <div
            ref={splitContainerRef}
            data-testid="sat-split-pane"
            className="flex min-h-0 flex-1 flex-col gap-3 rounded-card border border-border bg-surface p-3 sm:p-4 lg:grid lg:h-full lg:grid-rows-[minmax(0,1fr)] lg:grid-cols-[minmax(280px,var(--reading-passage))_auto_minmax(320px,var(--reading-questions))] lg:items-stretch lg:gap-2 lg:overflow-hidden lg:p-5"
            style={
              {
                "--reading-passage": `${splitRatio}fr`,
                "--reading-questions": `${100 - splitRatio}fr`,
              } as React.CSSProperties
            }
          >
            {/* Left Pane: Passage / Stimulus */}
            <div
              data-testid="sat-passage-pane"
              role="region"
              aria-label={t("passageLabel")}
              className="min-h-0 space-y-3 border-b border-border pb-4 lg:h-full lg:overflow-y-auto lg:overscroll-contain lg:border-b-0 lg:pb-10 lg:pr-4 scrollbar-thin"
              {...{ [VOCAB_TEXT_ATTRIBUTE]: "" }}
            >
              {group.instructions?.trim() && (
                <p className="text-xs font-medium text-fg-muted sm:text-sm">{group.instructions}</p>
              )}
              {group.imageUrl && (
                <GroupImage
                  groupId={group.id}
                  alt={group.title ?? t("passageLabel")}
                />
              )}
              {resolvedPassage ? (
                <div className="max-w-[66ch] whitespace-pre-line text-base leading-[1.75] text-fg sm:text-[16.5px]">
                  <CbtAnnotatedText
                    text={formatMathText(resolvedPassage)}
                    storageKey={`${attemptId}.${q.id}.passage`}
                    skill={skill}
                    locationLabel={questionLoc}
                  />
                </div>
              ) : !group.imageUrl && !group.instructions?.trim() ? (
                <p className="text-sm text-fg-muted">{t("passageEmptyHint")}</p>
              ) : null}
            </div>

            {/* Resizable Divider on Desktop */}
            <ReadingSplitDivider
              value={splitRatio}
              onChange={setSplitRatio}
              containerRef={splitContainerRef}
            />

            {/* Right Pane: Question + Choices */}
            <div
              data-testid="sat-question-pane"
              role="region"
              aria-label={t("questionLabel")}
              className="min-h-0 pt-1 pb-6 lg:h-full lg:overflow-y-auto lg:overscroll-contain lg:pl-3 lg:pr-1 lg:pb-10 scrollbar-thin"
            >
              {questionCard}
            </div>
          </div>
        ) : (
          /* Centered Layout (Math without separate passage and calculator closed) */
          <div
            data-testid="sat-centered-pane"
            className="flex min-h-0 flex-1 flex-col pb-4 lg:overflow-y-auto lg:overscroll-contain lg:pb-8 scrollbar-thin"
          >
            <div className="mx-auto my-auto w-full max-w-3xl rounded-card border border-border bg-surface p-4 pb-6 sm:p-6 sm:pb-8">
              {questionCard}
            </div>
          </div>
        )}
      </div>

      {/* Persistent Bluebook Bottom Navigation Bar */}
      <div
        data-runner-bottom
        data-testid="sat-bottom-nav"
        className="sticky bottom-0 z-30 -mx-4 shrink-0 border-t border-border bg-surface/95 px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur-xl sm:mx-0 sm:px-4 lg:static lg:-mx-5 lg:px-5"
      >
        <div className="flex flex-col gap-2">
          {/* Primary Row: Counter + Review Section Trigger + Prev/Next */}
          <div className="flex items-center justify-between gap-2">
            {/* Left: Live Answered Counter */}
            <div className="flex items-center gap-2">
              <span
                data-testid="sat-answer-counter"
                className="inline-flex h-8 items-center rounded-full border border-border bg-bg-subtle px-2.5 text-xs font-bold tabular-nums text-fg sm:text-sm"
              >
                {t("answeredCount", { answered: answeredCount, total: totalCount })}
              </span>
            </div>

            {/* Center: Bluebook "Question X of N" Review Section Trigger */}
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="sat-review-trigger"
              aria-haspopup="dialog"
              aria-expanded={reviewOpen}
              onClick={() => setReviewOpen((open) => !open)}
              className="h-9 gap-1.5 px-3 text-xs font-bold tabular-nums sm:px-4 sm:text-sm"
            >
              <span>{t("questionOf", { current: safeIndex + 1, total: totalCount })}</span>
              <ChevronUp className={cn("size-4 transition-transform", reviewOpen && "rotate-180")} aria-hidden />
            </Button>

            {/* Right: Previous / Next (+ mobile section CTA on last question) */}
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="sat-prev-btn"
                disabled={safeIndex <= 0}
                onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
                className="h-9 gap-1 px-2.5 text-xs font-semibold sm:px-3.5 sm:text-sm"
              >
                <ArrowLeft className="size-4 shrink-0" aria-hidden />
                <span className="hidden sm:inline">{t("previous")}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                data-testid="sat-next-btn"
                disabled={safeIndex >= totalCount - 1}
                onClick={() => setActiveIndex((i) => Math.min(totalCount - 1, i + 1))}
                className="h-9 gap-1 px-2.5 text-xs font-semibold sm:px-3.5 sm:text-sm"
              >
                <span className="hidden sm:inline">{t("next")}</span>
                <ArrowRight className="size-4 shrink-0" aria-hidden />
              </Button>
              {safeIndex >= totalCount - 1 && (
                isFullTest && !isLastSection && onNextSection ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={onNextSection}
                    className="h-9 px-3 text-xs font-semibold md:hidden"
                  >
                    {ts("nextSection")} →
                  </Button>
                ) : onSubmitSection ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={onSubmitSection}
                    className="h-9 px-3 text-xs font-semibold md:hidden"
                  >
                    {ts("submitSection")}
                  </Button>
                ) : null
              )}
            </div>
          </div>

          {/* Clickable Question Numbers Strip (1..22 / 1..27) */}
          <div
            ref={stripRef}
            data-testid="sat-question-strip"
            role="toolbar"
            aria-label={t("reviewSection")}
            className="flex items-center gap-1 overflow-x-auto pb-0.5 scrollbar-thin"
          >
            {items.map((item) => renderQuestionNumberButton(item, false))}
          </div>
        </div>
      </div>

      {/* Review Section Question-Grid Popover */}
      {reviewOpen && (
        <div
          className="anim-fade fixed inset-0 z-[60] flex items-end justify-center bg-black/45 p-0 sm:items-center sm:p-4"
          onClick={() => setReviewOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="sat-review-title"
            data-testid="sat-review-popover"
            onClick={(event) => event.stopPropagation()}
            className="anim-sheet max-h-[82dvh] w-full overflow-y-auto rounded-t-dialog border border-border bg-surface p-4 shadow-e3 sm:anim-pop sm:max-w-lg sm:rounded-dialog sm:p-5"
          >
            <div className="flex items-start justify-between gap-2 border-b border-border pb-3">
              <div>
                <h2 id="sat-review-title" className="text-base font-bold text-fg">
                  {sectionTitle || t("reviewSectionTitle")}
                </h2>
                <p className="mt-0.5 text-xs text-fg-muted tabular-nums">
                  {t("reviewSubtitle", { answered: answeredCount, total: totalCount })}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 w-8 px-0"
                onClick={() => setReviewOpen(false)}
                aria-label={t("closeReview")}
                data-testid="sat-review-close"
              >
                <X className="size-4" aria-hidden />
              </Button>
            </div>

            {/* Legend */}
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-fg-muted">
              <span className="flex items-center gap-1.5">
                <span className="size-3 rounded-xs border border-border-strong bg-surface ring-2 ring-fg" />
                {t("currentLegend")}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="size-3 rounded-xs bg-brand" />
                {t("answeredLegend")}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="size-3 rounded-xs border border-border-strong bg-surface" />
                {t("unansweredLegend")}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="size-3 rounded-xs border border-border-strong bg-surface outline outline-2 -outline-offset-2 outline-warning" />
                {t("flaggedLegend")}
              </span>
            </div>

            {/* Full Clickable Grid */}
            <div
              data-testid="sat-review-grid"
              className="mt-4 grid grid-cols-6 gap-2 sm:grid-cols-8"
            >
              {items.map((item) => renderQuestionNumberButton(item, true))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
