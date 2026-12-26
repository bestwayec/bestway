"use client";

import * as React from "react";
import { ArrowRight, CheckCircle2, Grid2X2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface NavigatorItem {
  id: string;
  globalNumber: number;
  answered: boolean;
}

export interface NavigatorSection {
  id: string;
  label: string;
  items: NavigatorItem[];
}

export interface ExamQuestionNavigatorProps {
  sections: NavigatorSection[];
  activePartId: string;
  activeQuestionId: string | null;
  onJumpToQuestion: (partId: string, questionId: string) => void;
  open: boolean;
  onClose?: () => void;
  testIdPrefix?: string;
}

/**
 * Compact collapsible Question Navigator palette (1..N) with answered/unanswered indicators
 * and instant jump to any question across exam parts.
 */
export function ExamQuestionNavigator({
  sections,
  activePartId,
  activeQuestionId,
  onJumpToQuestion,
  open,
  onClose,
  testIdPrefix = "exam",
}: ExamQuestionNavigatorProps) {
  const t = useTranslations("generalEnglish");

  const stats = React.useMemo(() => {
    let total = 0;
    let answered = 0;
    let firstUnanswered: { partId: string; questionId: string } | null = null;
    for (const sec of sections) {
      for (const item of sec.items) {
        total += 1;
        if (item.answered) {
          answered += 1;
        } else if (!firstUnanswered) {
          firstUnanswered = { partId: sec.id, questionId: item.id };
        }
      }
    }
    return { total, answered, unanswered: Math.max(0, total - answered), firstUnanswered };
  }, [sections]);

  if (!open) return null;

  return (
    <aside
      aria-label={t("questionNavigator")}
      data-testid={`${testIdPrefix}-question-navigator`}
      className="flex w-full shrink-0 flex-col border-b border-border bg-bg-subtle/60 lg:w-64 lg:border-b-0 lg:border-l"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5">
        <div className="flex items-center gap-1.5 text-xs font-bold text-fg">
          <Grid2X2 className="size-3.5 text-brand" aria-hidden />
          <span>{t("questionNavigator")}</span>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label={t("hideNavigator")}
            data-testid={`${testIdPrefix}-nav-close`}
            className="inline-flex size-7 items-center justify-center rounded-field text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        )}
      </div>

      {/* Answered / Unanswered summary + quick jump */}
      <div className="space-y-2 border-b border-border px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium text-fg-muted">
          <span className="inline-flex items-center gap-1.5 tabular-nums">
            <span className="size-2.5 rounded-full bg-brand" aria-hidden />
            {t("answeredLegend")}: <strong className="text-fg">{stats.answered}/{stats.total}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 tabular-nums">
            <span className="size-2.5 rounded-full border border-border-strong bg-surface" aria-hidden />
            {t("unansweredLegend")}: <strong className="text-fg">{stats.unanswered}</strong>
          </span>
        </div>
        {stats.firstUnanswered && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid={`${testIdPrefix}-next-unanswered-btn`}
            className="h-8 w-full justify-between text-xs"
            onClick={() => onJumpToQuestion(stats.firstUnanswered!.partId, stats.firstUnanswered!.questionId)}
          >
            <span>{t("nextUnanswered")}</span>
            <ArrowRight className="size-3.5" aria-hidden />
          </Button>
        )}
      </div>

      {/* Sectioned 1..N question chips */}
      <div className="max-h-56 space-y-3 overflow-y-auto p-3 lg:max-h-none lg:flex-1 scrollbar-thin">
        {sections.map((section) => {
          const secAnswered = section.items.filter((i) => i.answered).length;
          const isCurrentSection = section.id === activePartId;
          return (
            <div key={section.id} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className={cn("truncate font-semibold", isCurrentSection ? "text-fg" : "text-fg-muted")}>
                  {section.label}
                </span>
                <span className="shrink-0 tabular-nums text-fg-subtle">
                  {secAnswered}/{section.items.length}
                </span>
              </div>
              <div className="grid grid-cols-7 gap-1.5 sm:grid-cols-10 lg:grid-cols-5">
                {section.items.map((item) => {
                  const isFocused = activeQuestionId === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`${testIdPrefix}-nav-q-${item.globalNumber}`}
                      data-answered={item.answered ? "true" : "false"}
                      aria-label={t("jumpToQuestion", { number: item.globalNumber })}
                      aria-current={isFocused ? "step" : undefined}
                      onClick={() => onJumpToQuestion(section.id, item.id)}
                      className={cn(
                        "relative flex h-8 items-center justify-center rounded-field border text-xs font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                        item.answered
                          ? "border-brand bg-brand text-brand-fg hover:bg-brand-hover"
                          : "border-border bg-surface text-fg-muted hover:border-brand/60 hover:text-fg",
                        isFocused && "ring-2 ring-brand ring-offset-1 ring-offset-surface",
                      )}
                    >
                      <span>{item.globalNumber}</span>
                      {item.answered && (
                        <CheckCircle2
                          className="sr-only"
                          aria-hidden
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
