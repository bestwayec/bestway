"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Lightbulb,
  PenLine,
  Sparkles,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import {
  ieltsOverallWritingBand,
  ieltsTaskBand,
  multilevelTaskMax,
  multilevelTaskScore,
  multilevelWritingOverall,
} from "@/lib/writing-grading";
import type {
  AssessmentResult,
  WritingCorrection,
  WritingCorrectionCategory,
  WritingCriterionRow,
  WritingReport,
  WritingTaskReport,
  WritingVocabularyUpgrade,
} from "@/lib/assessment-types";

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
  const source = task.criteriaFeedback ?? task.criteria ?? {};
  return Object.entries(source).map(([key, detail]) => ({
    key,
    criterion: t.has(`criteria.${key}`) ? t(`criteria.${key}`) : key,
    score: detail.score,
    maxScore: task.maxScore ?? (multilevel ? multilevelTaskMax(task.partId, task.max) : 9),
    justification: detail.justification ?? "",
  }));
}

function categoryBadgeVariant(category: WritingCorrectionCategory | undefined): "danger" | "info" | "warning" | "brand" {
  switch (category) {
    case "lexical":
      return "info";
    case "coherence":
      return "warning";
    case "task":
      return "brand";
    default:
      return "danger";
  }
}

export function deriveWritingReportFromAssessment(
  job: { program: "IELTS_ACADEMIC" | "IELTS_GENERAL" | "MULTILEVEL"; practiceMode?: "PARTIAL" },
  result: AssessmentResult | null | undefined,
): WritingReport | null {
  if (!result?.parts?.length) return null;
  const multilevel = job.program === "MULTILEVEL";
  const corrections: WritingCorrection[] = (result.grammarCorrections ?? [])
    .filter((item) => item.original && item.corrected)
    .map((item) => ({
      original: item.original,
      corrected: item.corrected,
      reason: item.reason ?? item.explanation ?? "",
    }));
  const upgradedVocabulary: WritingVocabularyUpgrade[] = (result.vocabularyUpgrades ?? [])
    .filter((item) => item.original && item.alternative)
    .map((item) => ({
      original: item.original,
      upgraded: item.alternative,
      alternative: item.alternative,
      reason: item.explanation ?? "",
      explanation: item.explanation ?? "",
    }));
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
      criteriaFeedback: criteria,
      strengths: feedback?.strengths ?? [],
      improvements: feedback?.issues ?? [],
      corrections,
      sentenceCorrections: corrections,
      upgradedVocabulary,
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
    sentenceCorrections: corrections,
    upgradedVocabulary,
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

  const sentenceCorrections: WritingCorrection[] = React.useMemo(() => {
    const direct = report.sentenceCorrections?.length
      ? report.sentenceCorrections
      : report.corrections?.length
        ? report.corrections
        : report.tasks.flatMap((task) => task.sentenceCorrections ?? task.corrections ?? []);
    return direct.filter((item) => item?.original && item?.corrected);
  }, [report]);

  const upgradedVocabulary: WritingVocabularyUpgrade[] = React.useMemo(() => {
    const raw = report.upgradedVocabulary?.length
      ? report.upgradedVocabulary
      : report.tasks.flatMap((task) => task.upgradedVocabulary ?? []);
    const seen = new Set<string>();
    const unique: WritingVocabularyUpgrade[] = [];
    for (const item of raw) {
      const upgraded = item.upgraded ?? item.alternative ?? "";
      if (!item.original || !upgraded) continue;
      const key = `${item.original.toLowerCase()}::${upgraded.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(item);
    }
    return unique;
  }, [report]);

  const strengths = report.strengths?.length ? report.strengths : report.tasks.flatMap((task) => task.strengths ?? []);
  const improvements = report.improvements?.length
    ? report.improvements
    : report.tasks.flatMap((task) => task.improvements ?? []);
  const summary = report.summary || report.tasks.find((task) => task.summary)?.summary || "";
  const partial = multilevel && overallScore == null && report.rawTotal != null;
  const [correctionsExpanded, setCorrectionsExpanded] = React.useState(true);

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
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-sm font-semibold text-fg">{task.part || task.title || task.partId}</h4>
                    {typeof task.wordCount === "number" && task.wordCount > 0 && (
                      <Badge variant="outline" size="sm" className="tabular-nums">
                        {t("writingReport.wordCountBadge", {
                          count: task.wordCount,
                          min: task.minWordCount ?? (task.partId.includes("task1") ? 150 : 250),
                        })}
                      </Badge>
                    )}
                  </div>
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
                          <div key={row.key} className="rounded-field border border-border bg-bg-subtle p-3" data-testid={`writing-criterion-${row.key}`}>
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
                        {taskImprovements.slice(0, 4).map((item, itemIndex) => <li key={itemIndex}>{item}</li>)}
                      </ul>
                    </div>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Expandable Sentence-by-Sentence Original -> Corrected Table */}
      <div className="space-y-2" data-testid="writing-sentence-corrections-section">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-fg-subtle">
            <AlertCircle className="size-3.5 text-danger" aria-hidden />
            {t("writingReport.corrections")}
            {sentenceCorrections.length > 0 && (
              <Badge variant="neutral" size="sm" className="tabular-nums">
                {sentenceCorrections.length}
              </Badge>
            )}
          </h4>
          {sentenceCorrections.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid="toggle-corrections-table"
              aria-expanded={correctionsExpanded}
              onClick={() => setCorrectionsExpanded((prev) => !prev)}
              className="h-7 gap-1 px-2 text-xs text-fg-muted"
            >
              {correctionsExpanded ? (
                <>
                  <ChevronUp className="size-3.5" aria-hidden />
                  {t("writingReport.collapseCorrections")}
                </>
              ) : (
                <>
                  <ChevronDown className="size-3.5" aria-hidden />
                  {t("writingReport.expandCorrections")}
                </>
              )}
            </Button>
          )}
        </div>
        {sentenceCorrections.length === 0 ? (
          <p className="rounded-field border border-border bg-bg-subtle p-3 text-xs text-fg-muted">{t("writingReport.noCorrections")}</p>
        ) : correctionsExpanded ? (
          <div className="overflow-x-auto rounded-field border border-border">
            <table className="w-full min-w-[540px] border-collapse bg-surface text-left text-xs" data-testid="writing-corrections-table">
              <thead>
                <tr className="border-b border-border bg-bg-subtle text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
                  <th scope="col" className="px-3 py-2">{t("writingReport.colOriginal")}</th>
                  <th scope="col" className="px-3 py-2">{t("writingReport.colCorrected")}</th>
                  <th scope="col" className="px-3 py-2">{t("writingReport.colCategory")}</th>
                  <th scope="col" className="px-3 py-2">{t("writingReport.reason")}</th>
                </tr>
              </thead>
              <tbody>
                {sentenceCorrections.map((item, index) => (
                  <tr
                    key={index}
                    data-testid="writing-correction-card"
                    className="border-b border-border/60 align-top last:border-0"
                  >
                    <td className="px-3 py-2.5">
                      <span className="inline-block rounded-chip border border-danger-border bg-danger-bg px-2 py-0.5 font-mono text-danger line-through">
                        {item.original}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="inline-flex items-center gap-1.5">
                        <ArrowRight className="size-3 shrink-0 text-fg-subtle" aria-hidden />
                        <span className="rounded-chip border border-success-border bg-success-bg px-2 py-0.5 font-mono font-semibold text-success">
                          {item.corrected}
                        </span>
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      {item.category ? (
                        <Badge variant={categoryBadgeVariant(item.category)} size="sm">
                          {t.has(`writingReport.category.${item.category}`)
                            ? t(`writingReport.category.${item.category}`)
                            : item.category}
                        </Badge>
                      ) : (
                        <span className="text-fg-subtle">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 leading-relaxed text-fg-muted">{item.reason || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>

      {/* Band 7-8+ Upgraded Vocabulary Suggestions */}
      {upgradedVocabulary.length > 0 && (
        <div className="space-y-2 border-t border-border pt-3" data-testid="writing-upgraded-vocabulary">
          <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-fg-subtle">
            <BookOpen className="size-3.5 text-brand" aria-hidden />
            {t("writingReport.upgradedVocabulary")}
          </h4>
          <div className="grid gap-2 sm:grid-cols-2">
            {upgradedVocabulary.map((item, index) => {
              const upgraded = item.upgraded ?? item.alternative ?? "";
              const note = item.reason ?? item.explanation ?? "";
              return (
                <div
                  key={index}
                  data-testid="writing-vocab-upgrade-card"
                  className="rounded-field border border-border bg-bg-subtle p-2.5 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-chip border border-border bg-surface px-2 py-0.5 text-fg-muted">
                      {item.original}
                    </span>
                    <ArrowRight className="size-3 text-fg-subtle" aria-hidden />
                    <span className="rounded-chip border border-brand/30 bg-brand-subtle px-2 py-0.5 font-semibold text-brand">
                      {upgraded}
                    </span>
                  </div>
                  {note && <p className="mt-1 leading-relaxed text-fg-muted">{note}</p>}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {(strengths.length > 0 || improvements.length > 0) && (
        <div className="grid gap-3 border-t border-border pt-3 sm:grid-cols-2">
          {strengths.length > 0 && (
            <div>
              <p className="flex items-center gap-1.5 text-xs font-semibold text-success">
                <Sparkles className="size-3.5" aria-hidden /> {t("writingReport.strengths")}
              </p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-fg-muted">
                {strengths.slice(0, 3).map((item, index) => <li key={index}>{item}</li>)}
              </ul>
            </div>
          )}
          {improvements.length > 0 && (
            <div>
              <p className="flex items-center gap-1.5 text-xs font-semibold text-warning">
                <Lightbulb className="size-3.5" aria-hidden /> {t("writingReport.improvements")}
              </p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-fg-muted">
                {improvements.slice(0, 4).map((item, index) => <li key={index}>{item}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
