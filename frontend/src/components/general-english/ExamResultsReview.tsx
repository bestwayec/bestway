"use client";

import * as React from "react";
import { Check, CheckCircle2, Sparkles, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export type ResultsFilterMode = "all" | "incorrect" | "correct";

export interface ReviewErrorHighlight {
  original: string;
  corrected: string;
  reason?: string;
}

export interface ReviewItemViewModel {
  id: string;
  number: number;
  partKey: string;
  partLabel: string;
  badgeText?: string;
  prompt: string;
  userAnswer: string;
  modelAnswer: string;
  status: "correct" | "partial" | "incorrect" | "pending";
  scoreText?: string;
  explanation?: string;
  isTranslation?: boolean;
  errorHighlights?: ReviewErrorHighlight[];
}

export interface ReviewPartSummary {
  key: string;
  label: string;
}

export interface ExamResultsReviewProps {
  items: ReviewItemViewModel[];
  parts: ReviewPartSummary[];
  testIdPrefix?: string;
}

/**
 * Filterable All / Incorrect / Correct Results Review covering Grammar, Reading,
 * and Translation AI Review with model answers, explanations, and error highlights.
 */
export function ExamResultsReview({
  items,
  parts,
  testIdPrefix = "ge",
}: ExamResultsReviewProps) {
  const t = useTranslations("generalEnglish");
  const [filter, setFilter] = React.useState<ResultsFilterMode>("all");
  const [selectedPart, setSelectedPart] = React.useState<string>("all");

  const partFiltered = React.useMemo(
    () => (selectedPart === "all" ? items : items.filter((item) => item.partKey === selectedPart)),
    [items, selectedPart],
  );

  const counts = React.useMemo(() => {
    let correct = 0;
    let incorrect = 0;
    for (const item of partFiltered) {
      if (item.status === "correct") correct += 1;
      else if (item.status === "incorrect" || item.status === "partial") incorrect += 1;
    }
    return { all: partFiltered.length, correct, incorrect };
  }, [partFiltered]);

  const visibleItems = React.useMemo(() => {
    if (filter === "all") return partFiltered;
    if (filter === "correct") return partFiltered.filter((i) => i.status === "correct");
    return partFiltered.filter((i) => i.status === "incorrect" || i.status === "partial");
  }, [partFiltered, filter]);

  const groupedVisible = React.useMemo(() => {
    const order: string[] = [];
    const map = new Map<string, { key: string; label: string; items: ReviewItemViewModel[] }>();
    for (const item of visibleItems) {
      if (!map.has(item.partKey)) {
        order.push(item.partKey);
        map.set(item.partKey, { key: item.partKey, label: item.partLabel, items: [] });
      }
      map.get(item.partKey)!.items.push(item);
    }
    return order.map((k) => map.get(k)!);
  }, [visibleItems]);

  if (items.length === 0) return null;

  return (
    <Card className="space-y-4 p-5" data-testid={`${testIdPrefix}-results-review`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-bold text-fg sm:text-base">{t("resultsReviewHeading")}</h3>

        {/* All / Incorrect / Correct Filter Tabs */}
        <div
          role="tablist"
          aria-label={t("resultsReviewHeading")}
          className="inline-flex flex-wrap items-center gap-1 rounded-field border border-border bg-bg-subtle p-1"
        >
          {(
            [
              { id: "all", label: t("filterAll", { count: counts.all }) },
              { id: "incorrect", label: t("filterIncorrect", { count: counts.incorrect }) },
              { id: "correct", label: t("filterCorrect", { count: counts.correct }) },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`${testIdPrefix}-results-filter-${tab.id}`}
                onClick={() => setFilter(tab.id)}
                className={cn(
                  "min-h-8 rounded-field px-3 text-xs font-semibold tabular-nums transition-colors",
                  active
                    ? "bg-brand text-brand-fg shadow-xs"
                    : "text-fg-muted hover:bg-surface-hover hover:text-fg",
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Part selector pills */}
      {parts.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid={`${testIdPrefix}-results-part-all`}
            onClick={() => setSelectedPart("all")}
            className={cn(
              "min-h-8 rounded-chip border px-2.5 text-xs font-semibold transition-colors",
              selectedPart === "all"
                ? "border-brand bg-brand-subtle text-brand-subtle-fg"
                : "border-border bg-surface text-fg-muted hover:text-fg",
            )}
          >
            {t("allPartsFilter")}
          </button>
          {parts.map((part) => {
            const active = selectedPart === part.key;
            return (
              <button
                key={part.key}
                type="button"
                data-testid={`${testIdPrefix}-results-part-${part.key}`}
                onClick={() => setSelectedPart(part.key)}
                className={cn(
                  "min-h-8 rounded-chip border px-2.5 text-xs font-semibold transition-colors",
                  active
                    ? "border-brand bg-brand-subtle text-brand-subtle-fg"
                    : "border-border bg-surface text-fg-muted hover:text-fg",
                )}
              >
                {part.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Filtered items */}
      {groupedVisible.length === 0 ? (
        <div
          data-testid={`${testIdPrefix}-results-empty-filter`}
          className="flex items-center gap-2 rounded-field border border-border bg-bg-subtle p-4 text-sm text-fg-muted"
        >
          {filter === "incorrect" ? (
            <>
              <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden />
              <span className="font-medium text-fg">{t("allAnswersCorrect")}</span>
            </>
          ) : (
            <span>{t("noItemsForFilter")}</span>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {groupedVisible.map((group) => (
            <section
              key={group.key}
              data-testid={`${testIdPrefix}-results-section-${group.key}`}
              className="space-y-2.5"
            >
              <div className="flex items-center justify-between border-b border-border pb-1.5">
                <h4 className="text-xs font-bold uppercase tracking-wide text-fg-muted">{group.label}</h4>
                <Badge variant="outline" size="sm" className="tabular-nums">
                  {group.items.length}
                </Badge>
              </div>
              <div className="space-y-2.5">
                {group.items.map((item) => (
                  <div
                    key={item.id}
                    data-testid={`${testIdPrefix}-review-item-${item.id}`}
                    className={cn(
                      "rounded-field border p-3.5 text-sm",
                      item.status === "correct"
                        ? "border-success-border bg-success-bg/35"
                        : item.status === "partial"
                          ? "border-warning-border bg-warning-bg/35"
                          : item.status === "pending"
                            ? "border-border bg-bg-subtle"
                            : "border-danger-border bg-danger-bg/30",
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-bold tabular-nums text-fg-muted">#{item.number}</span>
                        {item.badgeText && (
                          <Badge variant="outline" className="text-[11px]">
                            {item.badgeText}
                          </Badge>
                        )}
                      </div>
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 text-xs font-bold tabular-nums",
                          item.status === "correct"
                            ? "text-success"
                            : item.status === "partial"
                              ? "text-warning"
                              : item.status === "pending"
                                ? "text-fg-muted"
                                : "text-danger",
                        )}
                      >
                        {item.status === "correct" ? (
                          <Check className="size-3.5" aria-hidden />
                        ) : item.status === "partial" ? (
                          <Sparkles className="size-3.5" aria-hidden />
                        ) : item.status === "incorrect" ? (
                          <X className="size-3.5" aria-hidden />
                        ) : null}
                        <span>
                          {item.scoreText
                            ? item.scoreText
                            : item.status === "correct"
                              ? t("correct")
                              : item.status === "partial"
                                ? t("partialCredit")
                                : item.status === "pending"
                                  ? t("entryPendingShort")
                                  : t("incorrect")}
                        </span>
                      </span>
                    </div>

                    <p className="mt-1.5 font-medium text-fg">{item.prompt}</p>

                    <p className="mt-1.5 text-xs text-fg-muted">
                      {item.isTranslation ? t("yourTranslation") : t("yourAnswer")}:{" "}
                      <span className="font-semibold text-fg">{item.userAnswer || t("noAnswer")}</span>
                    </p>

                    {(item.status !== "correct" || item.isTranslation) && item.modelAnswer && (
                      <p className="mt-0.5 text-xs font-semibold text-success">
                        {item.isTranslation ? t("modelTranslation") : t("modelAnswer")}: {item.modelAnswer}
                      </p>
                    )}

                    {item.explanation && (
                      <p className="mt-1.5 text-xs leading-relaxed text-fg-muted">{item.explanation}</p>
                    )}

                    {item.errorHighlights && item.errorHighlights.length > 0 && (
                      <ul className="mt-2 space-y-1">
                        {item.errorHighlights.map((h, i) => (
                          <li key={i} className="flex flex-wrap items-center gap-1.5 text-xs">
                            <span className="rounded-chip border border-danger-border bg-danger-bg px-1.5 py-0.5 text-danger line-through">
                              {h.original}
                            </span>
                            <span className="text-fg-subtle">→</span>
                            <span className="rounded-chip border border-success-border bg-success-bg px-1.5 py-0.5 font-semibold text-success">
                              {h.corrected}
                            </span>
                            {h.reason && <span className="text-fg-muted">({h.reason})</span>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </Card>
  );
}
