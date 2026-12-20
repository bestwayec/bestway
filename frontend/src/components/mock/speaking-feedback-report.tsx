"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { AlertCircle, ArrowRight, CheckCircle2, Lightbulb, Mic, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import {
  ieltsSpeakingBand,
  multilevelSpeakingOverall,
  multilevelSpeakingPartMax,
  multilevelSpeakingPartScore,
} from "@/lib/speaking-grading";
import type {
  AssessmentJobView,
  AssessmentResult,
  SpeakingPartReport,
  SpeakingReport,
  WritingCriterionDetail,
  WritingCriterionRow,
} from "@/lib/assessment-types";

type Translate = ReturnType<typeof useTranslations>;

function formatBand(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? value.toFixed(1) : "—";
}

function formatScore(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return Number.isInteger(value) ? String(value) : String(value);
}

const IELTS_LABEL_KEYS: Record<string, string> = {
  fluency: "fluency",
  fluencyCoherence: "fluencyCoherence",
  fluency_coherence: "fluencyCoherence",
  lexical: "lexical",
  lexicalResource: "lexicalResource",
  lexical_resource: "lexicalResource",
  grammar: "grammar",
  grammaticalRange: "grammaticalRange",
  grammatical_range: "grammaticalRange",
  pronunciation: "pronunciation",
};

function criteriaRows(part: SpeakingPartReport, t: Translate, multilevel: boolean): WritingCriterionRow[] {
  if (part.criteria_rows?.length) return part.criteria_rows;
  return Object.entries(part.criteria ?? {}).map(([key, detail]) => ({
    key,
    criterion: t.has(`criteria.${key}`) ? t(`criteria.${key}`) : key,
    score: detail.score,
    maxScore: part.maxScore ?? part.max ?? (multilevel ? multilevelSpeakingPartMax(part.partId) : 9),
    justification: detail.justification ?? "",
  }));
}

function correctionsFrom(result: AssessmentResult) {
  return (result.grammarCorrections ?? [])
    .filter((item) => item.original && item.corrected)
    .map((item) => ({
      original: item.original,
      corrected: item.corrected,
      reason: item.reason ?? item.explanation ?? "",
    }));
}

export function deriveSpeakingReportFromAssessment(
  job: Pick<AssessmentJobView, "program" | "practiceMode">,
  result: AssessmentResult | null | undefined,
): SpeakingReport | null {
  if (!result?.parts?.length) return null;
  const multilevel = job.program === "MULTILEVEL";
  const corrections = correctionsFrom(result);
  const parts: SpeakingPartReport[] = result.parts.map((part) => {
    const maximum = multilevel ? multilevelSpeakingPartMax(part.id) : 9;
    const criteria: Record<string, WritingCriterionDetail> = Object.fromEntries(
      Object.entries(part.criteria ?? {}).map(([key, value]) => [
        key,
        { score: value, justification: part.evidence?.[key] ?? "" },
      ]),
    );
    const scores = Object.fromEntries(
      Object.entries(part.criteria ?? {}).map(([key, value]) => [key, value]),
    );
    const feedback = part.feedback;
    const taskScore = multilevel
      ? multilevelSpeakingPartScore(scores, maximum, {
          partId: part.id,
          forCovered: feedback?.forCovered,
          againstCovered: feedback?.againstCovered,
        }) ?? part.rawScore
      : ieltsSpeakingBand(scores) ?? part.rawScore;
    return {
      partId: part.id,
      part: part.id,
      title: part.id,
      taskScore,
      band: taskScore,
      score: taskScore,
      rawScore: taskScore,
      max: maximum,
      maxScore: maximum,
      criteria,
      strengths: feedback?.strengths ?? [],
      improvements: feedback?.issues ?? [],
      corrections,
      summary: feedback?.taskCoverage ?? "",
      forCovered: feedback?.forCovered ?? null,
      againstCovered: feedback?.againstCovered ?? null,
    };
  });
  if (multilevel) {
    const overall = multilevelSpeakingOverall(
      parts.map((part) => ({
        id: part.partId,
        maxScore: part.maxScore ?? multilevelSpeakingPartMax(part.partId),
        criteria: Object.fromEntries(Object.entries(part.criteria).map(([key, item]) => [key, item.score])),
        taskScore: part.taskScore,
        forCovered: part.forCovered,
        againstCovered: part.againstCovered,
      })),
      { partial: job.practiceMode === "PARTIAL" },
    );
    return {
      program: "MULTILEVEL",
      track: "multilevel",
      overallBand: null,
      overallScore: overall.standardScore,
      rawTotal: overall.rawTotal,
      rawMax: overall.rawMax,
      cefrLevel: overall.cefrLevel,
      criteria: {},
      parts,
      tasks: parts,
      transcript: "",
      transcripts: [],
      strengths: result.overallStrengths ?? [],
      improvements: result.priorityImprovements ?? [],
      corrections,
      summary: result.summary ?? "",
    };
  }
  const first = parts[0];
  return {
    program: "IELTS",
    track: "ielts",
    overallBand: first?.taskScore ?? null,
    overallScore: null,
    rawTotal: null,
    rawMax: null,
    cefrLevel: null,
    criteria: first?.criteria ?? {},
    criteria_rows: first?.criteria_rows,
    parts,
    tasks: parts,
    transcript: "",
    transcripts: [],
    strengths: result.overallStrengths ?? [],
    improvements: result.priorityImprovements ?? [],
    corrections,
    summary: result.summary ?? "",
  };
}

export function SpeakingFeedbackReport({
  report,
  className,
}: {
  report: SpeakingReport;
  className?: string;
}) {
  const t = useTranslations("assessment");
  const multilevel = report.program === "MULTILEVEL";
  const parts = report.parts?.length ? report.parts : report.tasks ?? [];
  const overallBand = report.overallBand ?? report.overall_band ?? null;
  const overallScore = report.overallScore ?? report.overall_score ?? null;
  const cefrLevel = report.cefrLevel ?? report.cefr_level ?? null;
  const corrections = report.corrections?.length
    ? report.corrections
    : parts.flatMap((part) => part.corrections ?? []);
  const strengths = report.strengths?.length ? report.strengths : parts.flatMap((part) => part.strengths ?? []);
  const improvements = report.improvements?.length ? report.improvements : parts.flatMap((part) => part.improvements ?? []);
  const summary = report.summary || parts.find((part) => part.summary)?.summary || "";
  const partial = multilevel && overallScore == null && report.rawTotal != null;
  const partLabel = (part: SpeakingPartReport) => {
    if (!multilevel) return t("speakingReport.ieltsSpeaking");
    const raw = String(part.part || part.partId || "");
    const code = raw.replace(/^part[-\s]*/i, "") || String(part.partId ?? "");
    return t("speakingReport.partLabel", { part: code });
  };

  return (
    <section
      aria-label={t("speakingReport.title")}
      data-testid="speaking-feedback-report"
      className={cn("space-y-4 rounded-card border border-border bg-surface p-4", className)}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="grid size-8 place-items-center rounded-field bg-brand-subtle text-brand">
            <Mic className="size-4" aria-hidden />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-fg">{t("speakingReport.title")}</h3>
            {summary && <p className="mt-0.5 max-w-2xl whitespace-pre-wrap text-xs leading-relaxed text-fg-muted">{summary}</p>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!multilevel && overallBand != null && (
            <div className="rounded-field border border-brand/30 bg-brand-subtle px-3 py-1.5 text-right" data-testid="speaking-overall-band">
              <span className="block text-[11px] font-medium text-fg-muted">{t("speakingReport.overallBand")}</span>
              <span className="font-mono text-lg font-bold text-brand">{formatBand(overallBand)}</span>
            </div>
          )}
          {multilevel && overallScore != null && (
            <div className="rounded-field border border-brand/30 bg-brand-subtle px-3 py-1.5 text-right" data-testid="speaking-overall-score">
              <span className="block text-[11px] font-medium text-fg-muted">{t("speakingReport.overallScore")}</span>
              <span className="font-mono text-lg font-bold text-brand">{formatScore(overallScore)} / 75</span>
            </div>
          )}
          {cefrLevel && (
            <Badge variant="info" data-testid="speaking-cefr-badge">{t("speakingReport.cefrLevel", { level: cefrLevel })}</Badge>
          )}
          {partial && <Badge variant="neutral">{t("speakingReport.partial")}</Badge>}
        </div>
      </div>

      {multilevel && report.rawTotal != null && report.rawMax != null && (
        <p className="text-xs font-medium text-fg-muted">
          {t("speakingReport.rawTotal", { raw: formatScore(report.rawTotal), max: report.rawMax })}
          {overallScore != null && ` · ${t("speakingReport.standardScore", { score: formatScore(overallScore) })}`}
        </p>
      )}

      {parts.length > 0 && (
        <div className="space-y-3">
          {parts.map((part, index) => {
            const rows = criteriaRows(part, t, multilevel);
            const partScore = part.taskScore ?? part.band ?? part.score ?? null;
            const maximum = part.maxScore ?? part.max ?? (multilevel ? multilevelSpeakingPartMax(part.partId) : 9);
            const partStrengths = part.strengths?.length ? part.strengths : strengths;
            const partImprovements = part.improvements?.length ? part.improvements : improvements;
            return (
              <Card key={`${part.partId}-${index}`} className="space-y-3 p-4" data-testid="speaking-part-card">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-semibold text-fg">{partLabel(part)}</h4>
                  {partScore != null && (
                    <Badge variant="brand">
                      {multilevel
                        ? `${formatScore(partScore)} / ${maximum}`
                        : t("speakingReport.taskBand", { score: formatBand(partScore) })}
                    </Badge>
                  )}
                </div>

                {rows.length > 0 && (
                  <div className="space-y-2.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">{t("speakingReport.criteria")}</p>
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      {rows.map((row) => {
                        const max = row.maxScore ?? maximum;
                        const pct = row.score != null && max > 0 ? Math.min(100, Math.max(0, (row.score / max) * 100)) : 0;
                        const labelKey = IELTS_LABEL_KEYS[row.key] ?? row.key;
                        const label = t.has(`criteria.${labelKey}`) ? t(`criteria.${labelKey}`) : row.criterion;
                        return (
                          <div key={row.key} className="rounded-field border border-border bg-bg-subtle p-3">
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="font-semibold text-fg">{label}</span>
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

                {part.summary && parts.length > 1 && (
                  <p className="whitespace-pre-wrap rounded-field bg-bg-subtle p-2.5 text-xs leading-relaxed text-fg-muted">{part.summary}</p>
                )}

                <div className="grid gap-3 sm:grid-cols-2">
                  {partStrengths.length > 0 && (
                    <div className="rounded-field border border-success-border bg-success-bg p-3">
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-success">
                        <CheckCircle2 className="size-3.5" aria-hidden /> {t("speakingReport.strengths")}
                      </p>
                      <ul className="mt-1.5 list-disc space-y-1 pl-5 text-xs leading-relaxed text-fg">
                        {partStrengths.slice(0, 3).map((item, itemIndex) => <li key={itemIndex}>{item}</li>)}
                      </ul>
                    </div>
                  )}
                  {partImprovements.length > 0 && (
                    <div className="rounded-field border border-warning-border bg-warning-bg p-3">
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-warning">
                        <Lightbulb className="size-3.5" aria-hidden /> {t("speakingReport.improvements")}
                      </p>
                      <ul className="mt-1.5 list-disc space-y-1 pl-5 text-xs leading-relaxed text-fg">
                        {partImprovements.slice(0, 3).map((item, itemIndex) => <li key={itemIndex}>{item}</li>)}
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
          <AlertCircle className="size-3.5 text-danger" aria-hidden /> {t("speakingReport.corrections")}
        </h4>
        {corrections.length === 0 ? (
          <p className="rounded-field border border-border bg-bg-subtle p-3 text-xs text-fg-muted">{t("speakingReport.noCorrections")}</p>
        ) : (
          <ul className="space-y-2">
            {corrections.map((item, index) => (
              <li key={index} className="space-y-1.5 rounded-field border border-border bg-bg-subtle p-3 text-xs" data-testid="speaking-correction-card">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-chip border border-danger-border bg-danger-bg px-2 py-0.5 font-mono text-danger line-through">{item.original}</span>
                  <ArrowRight className="size-3.5 text-fg-subtle" aria-hidden />
                  <span className="rounded-chip border border-success-border bg-success-bg px-2 py-0.5 font-mono font-semibold text-success">{item.corrected}</span>
                </div>
                {item.reason && (
                  <p className="leading-relaxed text-fg-muted">
                    <span className="font-semibold text-fg">{t("speakingReport.reason")}: </span>{item.reason}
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
              <p className="flex items-center gap-1.5 text-xs font-semibold text-success"><Sparkles className="size-3.5" aria-hidden /> {t("speakingReport.strengths")}</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-fg-muted">
                {strengths.slice(0, 3).map((item, index) => <li key={index}>{item}</li>)}
              </ul>
            </div>
          )}
          {improvements.length > 0 && (
            <div>
              <p className="flex items-center gap-1.5 text-xs font-semibold text-warning"><Lightbulb className="size-3.5" aria-hidden /> {t("speakingReport.improvements")}</p>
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
