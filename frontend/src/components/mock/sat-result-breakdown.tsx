"use client";

import * as React from "react";
import { BookOpenText, Calculator, CheckCircle2, Trophy } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { extractSatScores, SAT_MODULE_TITLE, SAT_SKILLS, satScorePercent } from "@/lib/sat";
import type { MockAttemptDetail, SatDomainScore } from "@/lib/types";

function DomainScoreCard({
  title,
  icon: Icon,
  score,
  rawLabel,
  estimatedLabel,
  scaleRangeLabel,
  testId,
}: {
  title: string;
  icon: typeof BookOpenText;
  score: SatDomainScore | null;
  rawLabel: string;
  estimatedLabel: string;
  scaleRangeLabel: string;
  testId: string;
}) {
  if (!score) return null;
  const pct = satScorePercent(score.scaledScore, 200, 800);
  return (
    <Card className="p-4" data-testid={testId}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-brand-subtle text-brand-subtle-fg">
            <Icon className="size-4" aria-hidden />
          </span>
          <div>
            <p className="text-sm font-semibold text-fg">{title}</p>
            <p className="text-xs text-fg-muted">{scaleRangeLabel}</p>
          </div>
        </div>
        {score.estimated && (
          <Badge variant="outline" className="text-[11px]">
            {estimatedLabel}
          </Badge>
        )}
      </div>

      <div className="mt-3 flex items-baseline justify-between gap-2">
        <p className="text-3xl font-bold tracking-tight text-fg tabular-nums">
          {score.scaledScore}
          <span className="ml-1 text-sm font-normal text-fg-muted">/ 800</span>
        </p>
        <p className="text-xs font-medium text-fg-muted tabular-nums">
          {rawLabel}: {score.rawScore}/{score.rawMax}
          {score.accuracy != null ? ` (${score.accuracy}%)` : ""}
        </p>
      </div>

      <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-bg-subtle" aria-hidden>
        <div
          className="h-full rounded-full bg-brand transition-all duration-300"
          style={{ width: `${pct}%` }}
        />
      </div>
    </Card>
  );
}

export function SatResultBreakdown({ attempt }: { attempt: MockAttemptDetail }) {
  const t = useTranslations("mock.satResult");
  const ts = useTranslations("mock.skills");
  const sat = extractSatScores(attempt);
  if (!sat) return null;

  const presentModules = SAT_SKILLS.filter((skill) => Boolean(sat.modules[skill]));
  const totalPct = sat.totalScore != null ? satScorePercent(sat.totalScore, 400, 1600) : null;

  return (
    <div className="mt-4 space-y-4 border-t border-border pt-4" data-testid="sat-result-breakdown">
      {/* Total SAT Score Hero (400-1600) */}
      {sat.isFullSat && sat.totalScore != null ? (
        <div
          className="rounded-xl border border-brand/30 bg-surface p-5 shadow-xs"
          data-testid="sat-total-score-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-brand-subtle-fg">
                <Trophy className="size-3.5" aria-hidden />
                {t("totalScoreLabel")}
              </p>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-4xl font-extrabold tracking-tight text-fg tabular-nums sm:text-5xl">
                  {sat.totalScore}
                </span>
                <span className="text-base font-medium text-fg-muted">/ 1600</span>
              </div>
              <p className="mt-1 text-xs text-fg-muted">{t("scaleNote")}</p>
            </div>
            <Badge variant="brand" className="text-xs">
              {t("fullMockBadge")}
            </Badge>
          </div>
          {totalPct != null && (
            <div className="mt-3">
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-bg-subtle" aria-hidden>
                <div
                  className="h-full rounded-full bg-brand transition-all duration-300"
                  style={{ width: `${totalPct}%` }}
                />
              </div>
              <div className="mt-1 flex justify-between text-[11px] text-fg-subtle tabular-nums">
                <span>400</span>
                <span>1000</span>
                <span>1600</span>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div
          className="rounded-xl border border-border bg-surface p-4"
          data-testid="sat-practice-estimate-banner"
        >
          <p className="text-sm font-semibold text-fg">{t("practiceModeTitle")}</p>
          <p className="mt-0.5 text-xs text-fg-muted">{t("practiceModeHint")}</p>
        </div>
      )}

      {/* Domain Score Cards: Reading & Writing (200-800) + Math (200-800) */}
      <div className="grid gap-3 sm:grid-cols-2">
        <DomainScoreCard
          title={t("readingWriting")}
          icon={BookOpenText}
          score={sat.readingWriting}
          rawLabel={t("rawCorrect")}
          estimatedLabel={t("estimatedBadge")}
          scaleRangeLabel={t("sectionRange")}
          testId="sat-rw-score-card"
        />
        <DomainScoreCard
          title={t("math")}
          icon={Calculator}
          score={sat.math}
          rawLabel={t("rawCorrect")}
          estimatedLabel={t("estimatedBadge")}
          scaleRangeLabel={t("sectionRange")}
          testId="sat-math-score-card"
        />
      </div>

      {/* Per-Module Raw Breakdown */}
      {presentModules.length > 0 && (
        <div className="space-y-2" data-testid="sat-modules-breakdown">
          <p className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
            {t("moduleBreakdownTitle")}
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            {presentModules.map((skill) => {
              const mod = sat.modules[skill];
              const label = (() => {
                try {
                  return ts(skill);
                } catch {
                  return SAT_MODULE_TITLE[skill];
                }
              })();
              return (
                <div
                  key={skill}
                  data-testid={`sat-module-row-${skill}`}
                  className="flex items-center justify-between gap-2 rounded-control border border-border bg-surface px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-fg">{label}</p>
                    <p className="text-xs text-fg-muted tabular-nums">
                      {t("accuracyLabel", { percent: mod.accuracy })}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 text-sm font-bold text-fg tabular-nums">
                    <CheckCircle2 className="size-3.5 text-brand" aria-hidden />
                    <span>
                      {mod.rawScore}/{mod.rawMax}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
