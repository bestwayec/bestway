"use client";

import * as React from "react";

import { Input } from "@/components/ui/input";
import { Check, CheckCircle2, RotateCcw, Strikethrough } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { answerRuleHint, isObjectiveChoice, MATCHING_TYPES, objectiveNumberLabel, objectiveOptions, selectedObjectiveOptions, toggleObjectiveOption, type ObjectiveQuestion } from "@/lib/objective-question";
import { formatMathText, parseSatSprPreview } from "@/lib/sat";

/** Shared objective controls for active attempts and author student previews. */
/** The first run of 3+ underscores or an ellipsis gap in a prompt: where the answer field belongs. */
const BLANK = /_{3,}|…{1,}|\.{4,}/;

export function splitAtBlank(prompt: string): [string, string] | null {
  const match = BLANK.exec(prompt);
  if (!match) return null;
  return [prompt.slice(0, match.index), prompt.slice(match.index + match[0].length)];
}

/**
 * Compact CBT row for a typed answer (completion / short answer): the number, the original
 * prompt with the field inline at its blank, and Flag on one line. Many questions stay visible.
 */
function CompactTextEntry({ q, value, onChange, disabled, readOnly = false, inputClassName, renderPrompt, headerAction, numberLabel, hint: rawHint, groupInstructions }: {
  q: ObjectiveQuestion; value: string; onChange: (value: string) => void; disabled: boolean; readOnly?: boolean; inputClassName?: string;
  renderPrompt?: (text: string, part?: string) => React.ReactNode; headerAction?: React.ReactNode; numberLabel: string; hint: string | null;
  groupInstructions?: string | null;
}) {
  const t = useTranslations("mock.runnerUx");
  // The word limit is already stated in the group instruction: repeating it on every row is noise.
  const hint = rawHint && groupInstructions?.toLowerCase().includes(rawHint.toLowerCase()) ? null : rawHint;
  const answered = !!value.trim();
  const prompt = (q.prompt ?? "").trim();
  const parts = splitAtBlank(prompt);
  const text = (chunk: string, part: string) => (renderPrompt ? renderPrompt(chunk, part) : chunk);
  const field = (
    <Input value={value} onChange={(event) => { if (!readOnly) onChange(event.target.value); }} disabled={disabled} readOnly={readOnly}
      aria-label={t("answerFor", { number: numberLabel })} aria-describedby={hint ? `hint-${q.id}` : undefined}
      autoComplete="off" spellCheck={false} data-compact-answer
      className={cn("mx-1 inline-flex h-8 min-h-8 w-40 max-w-full px-2 py-0 align-baseline text-base sm:w-48", !inputClassName && answered && "border-brand/60", inputClassName)} />
  );
  return (
    <div className="flex items-start gap-2.5 py-2" data-compact-question data-answered={answered || undefined}>
      <span className={cn("mt-0.5 grid h-7 min-w-7 shrink-0 place-items-center rounded-field px-1 text-sm font-bold tabular-nums",
        answered ? "bg-brand text-brand-fg" : "border border-border-strong bg-bg-subtle text-fg")}>
        {numberLabel}<span className="sr-only">{answered ? ` — ${t("answerEntered")}` : ""}</span>
      </span>
      <div className="min-w-0 flex-1 whitespace-pre-line text-base leading-8 text-fg sm:leading-9">
        {parts ? <>{text(parts[0], "a")}{field}{text(parts[1], "b")}</> : <>{prompt && <>{text(prompt, "a")} </>}{field}</>}
        {hint && <span id={`hint-${q.id}`} className="ml-2 whitespace-nowrap align-baseline text-xs leading-none text-fg-muted">{hint}</span>}
      </div>
      {headerAction}
    </div>
  );
}

export function ObjectiveQuestionInput({ question: q, value, onChange, unavailableOptions = [], disabled = false, readOnly = false, inputClassName, renderPrompt, renderOption, headerAction, sharedBank = false, compact = false, groupInstructions, showEliminator = false }: {
  question: ObjectiveQuestion;
  value: string;
  onChange: (value: string) => void;
  unavailableOptions?: string[];
  disabled?: boolean;
  readOnly?: boolean;
  inputClassName?: string;
  /** Lets the exam window make question text highlightable (Reading & Listening). */
  renderPrompt?: (text: string, part?: string) => React.ReactNode;
  /** Lets the exam window make option labels highlightable without accidentally toggling answers. */
  renderOption?: (option: string, optionIndex: number) => React.ReactNode;
  /** Beside the question number, at the end of the first row (the exam window's Flag). */
  headerAction?: React.ReactNode;
  sharedBank?: boolean;
  /** Exam window: typed answers render as compact inline rows instead of cards. */
  compact?: boolean;
  groupInstructions?: string | null;
  /** Show Digital SAT style option strikethrough/eliminator buttons on MCQ options. */
  showEliminator?: boolean;
}) {
  const t = useTranslations("mock.runnerUx");
  const numberLabel = objectiveNumberLabel(q);
  const multiple = q.type === "multi_select";
  const isMathSpr = q.type === "math_spr";
  const isMcq = q.type === "multiple_choice";
  const options = objectiveOptions(q);
  const selected = multiple || sharedBank ? selectedObjectiveOptions(value, options) : [value];
  const hint = answerRuleHint(q);
  const hasResponse = multiple ? selected.length > 0 : !!value.trim();
  const isShortOptions = !showEliminator && options.length >= 4 && options.every((o) => o.trim().length <= 3);
  const isDecisionType = !multiple && (q.type === "true_false_notgiven" || q.type === "yes_no_notgiven");
  const [eliminated, setEliminated] = React.useState<Set<string>>(() => new Set());
  const sprPreview = React.useMemo(() => (isMathSpr ? parseSatSprPreview(value) : null), [isMathSpr, value]);
  const formattedPrompt = React.useMemo(
    () => (q.prompt && (isMathSpr || /\\(frac|sqrt|pi|le|ge|ne|times|cdot|pm|theta)|\$[^$]+\$|\^/.test(q.prompt)) ? formatMathText(q.prompt) : q.prompt),
    [q.prompt, isMathSpr],
  );
  function toggleEliminate(option: string) {
    setEliminated((prev) => {
      const next = new Set(prev);
      if (next.has(option)) next.delete(option);
      else next.add(option);
      return next;
    });
  }
  if (compact && !sharedBank && !isMathSpr && !isObjectiveChoice(q)) {
    return <CompactTextEntry q={q} value={value} onChange={onChange} disabled={disabled} readOnly={readOnly} inputClassName={inputClassName} renderPrompt={renderPrompt}
      headerAction={headerAction} numberLabel={numberLabel} hint={hint} groupInstructions={groupInstructions} />;
  }

  // Selecting text inside an option label (or clicking an existing highlight mark) must never toggle the radio/checkbox,
  // while a lingering selection elsewhere on the page (e.g. the Reading passage) must still allow selecting options.
  const guardOptionLabelClick = (event: React.MouseEvent<HTMLLabelElement>) => {
    const target = event.target as HTMLElement | null;
    if (target?.tagName === "INPUT") return;
    if (target?.closest("[data-annotation-mark], [data-note-badge]")) {
      event.preventDefault();
      return;
    }
    const sel = typeof window !== "undefined" ? window.getSelection() : null;
    if (
      sel &&
      !sel.isCollapsed &&
      sel.toString().trim().length >= 2 &&
      sel.anchorNode &&
      sel.focusNode &&
      event.currentTarget.contains(sel.anchorNode) &&
      event.currentTarget.contains(sel.focusNode)
    ) {
      event.preventDefault();
    }
  };

  return (
    <div
      data-question-type={q.type}
      className={cn(
        "rounded-card border transition-colors duration-fast",
        compact ? "space-y-1.5 px-3 py-2" : "space-y-2 p-3 sm:p-4",
        hasResponse ? "border-brand/35 bg-brand-subtle/30" : "border-border bg-surface",
      )}
    >
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden
          className={cn(
            "grid shrink-0 place-items-center rounded-field font-bold tabular-nums",
            compact ? "mt-0.5 size-6 text-xs" : "size-7 text-sm",
            hasResponse ? "bg-brand text-brand-fg" : "border border-border-strong bg-bg-subtle text-fg",
          )}
        >
          {numberLabel}
        </span>
        {formattedPrompt && formattedPrompt.trim() ? (
          renderPrompt ? <div className={cn("min-w-0 flex-1 whitespace-pre-line font-normal text-fg", compact ? "text-[15px] leading-snug" : "pt-0.5 text-base leading-relaxed")}>{renderPrompt(formattedPrompt)}</div>
            : <p className={cn("min-w-0 flex-1 whitespace-pre-line font-normal text-fg", compact ? "text-[15px] leading-snug" : "pt-0.5 text-base leading-relaxed")}>{formattedPrompt}</p>
        ) : <span className="flex-1" />}
        {headerAction}
      </div>
      <div className={cn(q.prompt && q.prompt.trim() ? (compact ? "sm:pl-8" : "sm:pl-10") : "pt-1")}>
        {sharedBank ? (
          <select aria-label={t("questionOptions", { number: numberLabel })}
            className="h-9 w-full max-w-md rounded-field border border-border bg-surface px-2 text-sm text-fg"
            value={selected[0] ?? ""} onChange={(event) => onChange(event.target.value)} disabled={disabled}>
            <option value="">{t("chooseMatchingOption")}</option>
            {options.map((option) => <option key={option} value={option}
              disabled={option !== selected[0] && unavailableOptions.includes(option)}>{option}</option>)}
          </select>
        ) : isObjectiveChoice(q) ? (
          <fieldset>
            <legend className="sr-only">{t("questionNumber", { number: numberLabel })}</legend>
            {isShortOptions ? (
              <div
                className="flex flex-wrap gap-1.5 pt-0.5"
                role={multiple ? "group" : "radiogroup"}
                aria-label={t("questionOptions", { number: numberLabel })}
              >
                {options.map((option) => {
                  const checked = selected.includes(option);
                  const unavailable = MATCHING_TYPES.has(q.type) && unavailableOptions.includes(option) && !checked;
                  return (
                    <button
                      key={option}
                      type="button"
                      disabled={disabled || unavailable}
                      onClick={() =>
                        onChange(
                          multiple
                            ? toggleObjectiveOption(value, option, options)
                            : checked
                            ? ""
                            : option,
                        )
                      }
                      className={cn(
                        "flex size-9 items-center justify-center rounded-lg border text-sm font-bold transition-all touch-manipulation max-md:size-10",
                        checked
                          ? "border-brand bg-brand text-brand-fg shadow-xs"
                          : unavailable
                          ? "cursor-not-allowed border-border/40 bg-bg-subtle/50 text-fg-muted/40 opacity-50"
                          : "border-border bg-surface text-fg hover:border-brand/60 hover:bg-surface-hover"
                      )}
                      aria-pressed={checked}
                    >
                      {option}
                    </button>
                  );
                })}
              </div>
            ) : compact && isDecisionType ? (
              <div
                className="flex flex-wrap items-center gap-1.5 pt-0.5"
                data-compact-decision
              >
                {options.map((option) => {
                  const checked = selected.includes(option);
                  return (
                    <label
                      key={option}
                      className={cn(
                        "inline-flex min-h-10 items-center gap-1.5 rounded-field border px-3 py-1 text-xs font-medium transition-colors touch-manipulation focus-within:ring-2 focus-within:ring-brand/40 md:min-h-8 md:px-2.5 sm:text-[13px]",
                        checked
                          ? "border-brand bg-brand font-semibold text-brand-fg shadow-xs"
                          : "border-border bg-surface text-fg",
                        disabled ? "opacity-50" : "cursor-pointer hover:border-brand/50 hover:bg-bg-subtle",
                      )}
                    >
                      <input
                        type="radio"
                        name={`objective-answer-${q.id}`}
                        value={option}
                        checked={checked}
                        disabled={disabled}
                        onChange={() => onChange(option)}
                        className="size-3.5 shrink-0 accent-brand"
                      />
                      <span className="whitespace-nowrap">{option}</span>
                      {checked && <Check aria-hidden className="size-3.5 shrink-0" />}
                    </label>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-1">
                {options.map((option, optIdx) => {
                  const checked = selected.includes(option);
                  const unavailable = MATCHING_TYPES.has(q.type) && unavailableOptions.includes(option) && !checked;
                  const isStruck = isMcq && eliminated.has(option) && !checked;
                  const displayOption = /\\(frac|sqrt|pi|le|ge|ne|times|cdot|pm|theta)|\$[^$]+\$|\^/.test(option)
                    ? formatMathText(option)
                    : option;
                  return (
                    <div key={option} className="flex items-center gap-1.5">
                      <label
                        onClick={guardOptionLabelClick}
                        className={cn(
                          "flex min-h-10 flex-1 items-center gap-2.5 rounded-field border px-2.5 py-1.5 text-sm leading-snug transition-colors focus-within:ring-2 focus-within:ring-brand/30",
                          compact && "md:min-h-8 md:py-1",
                          checked
                            ? "border-brand bg-brand-subtle font-medium text-brand-subtle-fg ring-1 ring-brand/40"
                            : isStruck
                              ? "border-border/60 bg-bg-subtle/60 text-fg-subtle line-through opacity-60"
                              : "border-border bg-surface text-fg",
                          unavailable || disabled ? "opacity-50" : "cursor-pointer hover:border-brand/50 hover:bg-bg-subtle",
                        )}
                      >
                        <input
                          type={multiple ? "checkbox" : "radio"}
                          name={`objective-answer-${q.id}`}
                          value={option}
                          checked={checked}
                          disabled={disabled || unavailable}
                          onChange={() => {
                            if (eliminated.has(option)) toggleEliminate(option);
                            onChange(multiple ? toggleObjectiveOption(value, option, options) : option);
                          }}
                          className="size-4 shrink-0 accent-brand"
                        />
                        <span className="min-w-0 flex-1 select-text break-words">
                          {renderOption ? renderOption(displayOption, optIdx) : displayOption}
                        </span>
                        {checked && <Check aria-hidden className="size-4 shrink-0" />}
                        {unavailable && <span className="text-xs text-fg-subtle">Already used</span>}
                      </label>
                      {showEliminator && isMcq && !disabled && !readOnly && (
                        <button
                          type="button"
                          onClick={() => toggleEliminate(option)}
                          aria-pressed={isStruck}
                          aria-label={t("eliminateOption", { option: String.fromCharCode(65 + optIdx) })}
                          title={t("eliminateOption", { option: String.fromCharCode(65 + optIdx) })}
                          className={cn(
                            "grid size-8 shrink-0 place-items-center rounded-field border transition-colors",
                            isStruck
                              ? "border-danger/40 bg-danger/10 text-danger"
                              : "border-transparent text-fg-subtle hover:border-border hover:bg-surface-hover hover:text-fg",
                          )}
                        >
                          <Strikethrough className="size-3.5" aria-hidden />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </fieldset>
        ) : isMathSpr ? (
          <div className="space-y-1.5" data-testid={`sat-spr-container-${q.id}`}>
            <Input
              value={value}
              onChange={(event) => { if (!readOnly) onChange(event.target.value); }}
              disabled={disabled}
              readOnly={readOnly}
              inputMode="decimal"
              placeholder={t("satSprPlaceholder")}
              aria-label={t("answerFor", { number: numberLabel })}
              autoComplete="off"
              spellCheck={false}
              data-testid={`sat-spr-input-${q.id}`}
              className={cn(
                "min-h-10 max-w-xs font-mono text-base tabular-nums",
                sprPreview && !sprPreview.empty && !sprPreview.valid && "border-danger focus-visible:ring-danger/40",
                inputClassName,
              )}
            />
            {sprPreview && !sprPreview.empty && (
              sprPreview.valid ? (
                <p className="text-xs text-fg-muted tabular-nums" data-testid={`sat-spr-preview-${q.id}`}>
                  {t("satSprPreview", { value: sprPreview.formattedDecimal ?? value.trim() })}
                </p>
              ) : (
                <p role="alert" className="text-xs text-danger" data-testid={`sat-spr-error-${q.id}`}>
                  {sprPreview.error === "division_by_zero" ? t("satSprDivZero") : t("satSprInvalid")}
                </p>
              )
            )}
            <p className="text-[11px] text-fg-subtle">{t("satSprHint")}</p>
          </div>
        ) : (
          <Input value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled} aria-label={t("answerFor", { number: numberLabel })} autoComplete="off" spellCheck={false} className="min-h-10" />
        )}
        {hint && <p className="mt-1 text-xs text-fg-muted">{hint}</p>}
        {hasResponse && (!compact || !disabled) && <div className={cn("flex flex-wrap items-center gap-2 text-xs", compact ? "mt-1 justify-end" : "mt-2 justify-between")}>
          {!compact && <span className="inline-flex items-center gap-1.5 text-brand-subtle-fg"><CheckCircle2 aria-hidden className="size-3.5" />{multiple ? t("choicesSelected", { count: selected.length }) : t(isObjectiveChoice(q) ? "answerSelected" : "answerEntered")}</span>}
          {!disabled && <button type="button" onClick={() => onChange("")} className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-fg-muted outline-offset-2 hover:bg-surface-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-brand"><RotateCcw aria-hidden className="size-3" />{t("clearAnswer")}</button>}
        </div>}
      </div>
    </div>
  );
}

export function MatchingOptionBank({ options }: { options: string[] }) {
  const t = useTranslations("mock.runnerUx");
  if (!options.length) return null;
  return <section aria-label={t("matchingOptionBank")} className="rounded-field border border-border bg-bg-subtle p-3">
    <p className="text-sm font-semibold">{t("matchingOptionBank")}</p>
    <ul className="mt-1 list-inside list-disc space-y-1 text-sm">
      {options.map((option) => <li key={option}>{option}</li>)}
    </ul>
  </section>;
}
