"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { AlertCircle, ArrowRight, CheckCircle2, Lightbulb, PenLine, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { ieltsOverallWritingBand, ieltsTaskBand, multilevelTaskMax, multilevelTaskScore, multilevelWritingOverall } from "@/lib/writing-grading";
import type { AssessmentResult, WritingCriterionRow, WritingReport, WritingTaskReport } from "@/lib/assessment-types";

type Translate = ReturnType<typeof useTranslations>;

function formatBand(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? value.toFixed(1) : "—";
}

function formatScore(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return Number.isInteger(value) ? value.toFixed(1) : String(value);
}

function criteriaRows(task: WritingTaskReport, t: Translate, multilevel: boolean): WritingCriterionRow[] {
  if (task.criteria_rows?.length) return task.criteria_rows;
  return Object.entries(task.criteria ?? {}).map(([key, detail]) => ({
    key,
    criterion: t.has(`criteria.${key}`) ? t(`criteria.${key}`) : key,
    score: detail.score,
    maxScore: task.maxScore ?? (multilevel ? multilevelTaskMax(task.partId, task.max) : 9),
    justification: detail.justification ?? "",
  }));
}

export function deriveWritingReportFromAssessment(
  job: { program: "IELTS_ACADEMIC" | "IELTS_GENERAL" | "MULTILEVEL"; practiceMode?: "PARTIAL" },
  result: AssessmentResult | null | undefined,
): WritingReport | null {
  if (!result?.parts?.length) return null;
  const multilevel = job.program === "MULTILEVEL";
  const corrections = (result.grammarCorrections ?? [])
    .filter((item) => item.original && item.corrected)
    .map((item) => ({ original: item.original, corrected: item.corrected, reason: item.reason ?? item.explanation ?? "" }));
  const tasks: WritingTaskReport[] = result.parts.map((part) => {
    const maximum = multilevel ? multilevelTaskMax(part.id) : 9;
    const criteria = Object.fromEntries(
      Object.entries(part.criteria ?? {}).map(([key, value]) => [
        key,
        { score: value, justification: part.evidence?.[key] ?? "" },
      ]),
    );
    const taskScore = multilevel
      ? multilevelTaskScore(part.criteria, maximum) ?? part.rawScore
      : part.rawScore ?? ieltsTaskBand(part.criteria);
    const feedback = part.feedback;
    return {
      partId: part.id,
      part: part.id,
      title: part.id,
      taskScore,
      band: taskScore,
      maxScore: maximum,
      criteria,
      strengths: feedback?.strengths ?? [],
      improvements: feedback?.issues ?? [],
      corrections,
      summary: feedback?.taskCoverage ?? "",
    };
  });
  const first = tasks.find((task) => /task1|informal_email|formal_email/i.test(task.partId));
  const second = tasks.find((task) => /task2|publication/i.test(task.partId));
  let overallBand: number | null = null;
  let overallScore: number | null = null;
  let rawTotal: number | null = null;
  let rawMax: number | null = null;
  let cefrLevel: string | null = null;
  if (multilevel) {
    const overall = multilevelWritingOverall(
      tasks.map((task) => ({
        id: task.partId,
        maxScore: task.maxScore ?? multilevelTaskMax(task.partId),
        criteria: Object.fromEntries(Object.entries(task.criteria).map(([key, item]) => [key, item.score])),
        taskScore: task.taskScore,
      })),
      { partial: job.practiceMode === "PARTIAL" },
    );
    rawTotal = overall.rawTotal;
    rawMax = overall.rawMax;
    overallScore = overall.standardScore;
    cefrLevel = overall.cefrLevel;
  } else {
    const t1 = first?.taskScore ?? (tasks.length === 1 ? tasks[0].taskScore : null);
    const t2 = second?.taskScore ?? (tasks.length === 1 ? null : tasks[1]?.taskScore ?? null);
    overallBand = t1 == null && t2 == null ? null : ieltsOverallWritingBand(t1, t2);
  }
  return {
    program: multilevel ? "MULTILEVEL" : "IELTS",
    overallBand,
    overallScore,
    rawTotal,
    rawMax,
    cefrLevel,
    tasks,
    strengths: result.overallStrengths ?? [],
    improvements: result.priorityImprovements ?? [],
    corrections,
    summary: result.summary ?? "",
  };
}

export function WritingFeedbackReport({
  report,
  className,
}: {
  report: WritingReport;
  className?: string;
}) {
  const t = useTranslations("assessment");
  const multilevel = report.program === "MULTILEVEL";
  const overallBand = report.overallBand ?? report.overall_band ?? null;
  const overallScore = report.overallScore ?? report.overall_score ?? null;
  const cefrLevel = report.cefrLevel ?? report.cefr_level ?? null;
  const corrections = report.corrections?.length
    ? report.corrections
    : report.tasks.flatMap((task) => task.corrections ?? []);
  const strengths = report.strengths?.length ? report.strengths : report.tasks.flatMap((task) => task.strengths ?? []);
  const improvements = report.improvements?.length ? report.improvements : report.tasks.flatMap((task) => task.improvements ?? []);
  const summary = report.summary || report.tasks.find((task) => task.summary)?.summary || "";
  const partial = multilevel && overallScore == null && report.rawTotal != null;

  return (
    <section
      aria-label={t("writingReport.title")}
      data-testid="writing-feedback-report"
      className={cn("space-y-4 rounded-card border border-border bg-surface p-4", className)}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="grid size-8 place-items-center rounded-field bg-brand-subtle text-brand">
            <PenLine className="size-4" aria-hidden />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-fg">{t("writingReport.title")}</h3>
            {summary && <p className="mt-0.5 max-w-2xl whitespace-pre-wrap text-xs leading-relaxed text-fg-muted">{summary}</p>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!multilevel && overallBand != null && (
            <div className="rounded-field border border-brand/30 bg-brand-subtle px-3 py-1.5 text-right" data-testid="writing-overall-band">
              <span className="block text-[11px] font-medium text-fg-muted">{t("writingReport.overallBand")}</span>
              <span className="font-mono text-lg font-bold text-brand">{formatBand(overallBand)}</span>
            </div>
          )}
          {multilevel && overallScore != null && (
            <div className="rounded-field border border-brand/30 bg-brand-subtle px-3 py-1.5 text-right" data-testid="writing-overall-score">
              <span className="block text-[11px] font-medium text-fg-muted">{t("writingReport.overallScore")}</span>
              <span className="font-mono text-lg font-bold text-brand">{formatScore(overallScore)} / 75</span>
            </div>
          )}
          {cefrLevel && (
            <Badge variant="info" data-testid="writing-cefr-badge">{t("writingReport.cefrLevel", { level: cefrLevel })}</Badge>
          )}
          {partial && <Badge variant="neutral">{t("writingReport.partial")}</Badge>}
        </div>
      </div>

      {multilevel && report.rawTotal != null && report.rawMax != null && (
        <p className="text-xs font-medium text-fg-muted">
          {t("writingReport.rawTotal", { raw: formatScore(report.rawTotal), max: report.rawMax })}
          {overallScore != null && ` · ${t("writingReport.standardScore", { score: formatScore(overallScore) })}`}
        </p>
      )}

      {report.tasks.length > 0 && (
        <div className="space-y-3">
          {report.tasks.map((task, index) => {
            const rows = criteriaRows(task, t, multilevel);
            const taskScore = task.taskScore ?? task.band ?? null;
            const maximum = task.maxScore ?? task.max ?? (multilevel ? multilevelTaskMax(task.partId, null) : 9);
            const taskStrengths = task.strengths?.length ? task.strengths : strengths;
            const taskImprovements = task.improvements?.length ? task.improvements : improvements;
            return (
              <Card key={`${task.partId}-${index}`} className="space-y-3 p-4" data-testid="writing-task-card">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-semibold text-fg">{task.part || task.title || task.partId}</h4>
                  {taskScore != null && (
                    <Badge variant="brand">
                      {multilevel
                        ? `${formatScore(taskScore)} / ${maximum}`
                        : t("writingReport.taskBand", { score: formatBand(taskScore) })}
                    </Badge>
                  )}
                </div>

                {rows.length > 0 && (
                  <div className="space-y-2.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">{t("writingReport.criteria")}</p>
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      {rows.map((row) => {
                        const max = row.maxScore ?? maximum;
                        const pct = row.score != null && max > 0 ? Math.min(100, Math.max(0, (row.score / max) * 100)) : 0;
                        return (
                          <div key={row.key} className="rounded-field border border-border bg-bg-subtle p-3">
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="font-semibold text-fg">{t.has(`criteria.${row.key}`) ? t(`criteria.${row.key}`) : row.criterion}</span>
                              <span className="font-mono font-bold text-brand">{row.score == null ? "—" : `${formatScore(row.score)} / ${max}`}</span>
                            </div>
                            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-border">
                              <div className="h-full rounded-full bg-brand transition-all duration-300" style={{ width: `${pct}%` }} />
                            </div>
                            {row.justification && <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-fg-muted">{row.justification}</p>}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {task.summary && report.tasks.length > 1 && (
                  <p className="whitespace-pre-wrap rounded-field bg-bg-subtle p-2.5 text-xs leading-relaxed text-fg-muted">{task.summary}</p>
                )}

                <div className="grid gap-3 sm:grid-cols-2">
                  {taskStrengths.length > 0 && (
                    <div className="rounded-field border border-success-border bg-success-bg p-3">
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-success">
                        <CheckCircle2 className="size-3.5" aria-hidden /> {t("writingReport.strengths")}
                      </p>
                      <ul className="mt-1.5 list-disc space-y-1 pl-5 text-xs leading-relaxed text-fg">
                        {taskStrengths.slice(0, 3).map((item, itemIndex) => <li key={itemIndex}>{item}</li>)}
                      </ul>
                    </div>
                  )}
                  {taskImprovements.length > 0 && (
                    <div className="rounded-field border border-warning-border bg-warning-bg p-3">
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-warning">
                        <Lightbulb className="size-3.5" aria-hidden /> {t("writingReport.improvements")}
                      </p>
                      <ul className="mt-1.5 list-disc space-y-1 pl-5 text-xs leading-relaxed text-fg">
                        {taskImprovements.slice(0, 3).map((item, itemIndex) => <li key={itemIndex}>{item}</li>)}
                      </ul>
                    </div>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <div className="space-y-2">
        <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-fg-subtle">
          <AlertCircle className="size-3.5 text-danger" aria-hidden /> {t("writingReport.corrections")}
        </h4>
        {corrections.length === 0 ? (
          <p className="rounded-field border border-border bg-bg-subtle p-3 text-xs text-fg-muted">{t("writingReport.noCorrections")}</p>
        ) : (
          <ul className="space-y-2">
            {corrections.map((item, index) => (
              <li key={index} className="space-y-1.5 rounded-field border border-border bg-bg-subtle p-3 text-xs" data-testid="writing-correction-card">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-chip border border-danger-border bg-danger-bg px-2 py-0.5 font-mono text-danger line-through">{item.original}</span>
                  <ArrowRight className="size-3.5 text-fg-subtle" aria-hidden />
                  <span className="rounded-chip border border-success-border bg-success-bg px-2 py-0.5 font-mono font-semibold text-success">{item.corrected}</span>
                </div>
                {item.reason && (
                  <p className="leading-relaxed text-fg-muted">
                    <span className="font-semibold text-fg">{t("writingReport.reason")}: </span>{item.reason}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {(strengths.length > 0 || improvements.length > 0) && (
        <div className="grid gap-3 border-t border-border pt-3 sm:grid-cols-2">
          {strengths.length > 0 && (
            <div>
              <p className="flex items-center gap-1.5 text-xs font-semibold text-success"><Sparkles className="size-3.5" aria-hidden /> {t("writingReport.strengths")}</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-fg-muted">
                {strengths.slice(0, 3).map((item, index) => <li key={index}>{item}</li>)}
              </ul>
            </div>
          )}
          {improvements.length > 0 && (
            <div>
              <p className="flex items-center gap-1.5 text-xs font-semibold text-warning"><Lightbulb className="size-3.5" aria-hidden /> {t("writingReport.improvements")}</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-fg-muted">
                {improvements.slice(0, 3).map((item, index) => <li key={index}>{item}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
