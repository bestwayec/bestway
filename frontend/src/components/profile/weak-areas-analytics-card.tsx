"use client";

import * as React from "react";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { ArrowRight, Play, RotateCcw, Target } from "lucide-react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/feedback";
import { AnimatedNumber, AnimatedProgressBar, CircularProgressRing } from "@/components/motion";
import { apiClient } from "@/lib/api-client";
import { cn } from "@/lib/utils";

export interface WeakAreaItem {
  key: string;
  label: string;
  skill: string;
  totalAnswered: number;
  correctCount: number;
  incorrectCount: number;
  accuracy: number;
  latestAttemptId: string;
  latestExamId: string;
  latestExamTitle: string;
  reviewUrl: string;
  retryUrl: string;
}

export interface StudentExamAnalytics {
  totalAnswered: number;
  correctCount: number;
  overallAccuracy: number;
  analyzedAttempts: number;
  weakestAreas: WeakAreaItem[];
  allAreas: WeakAreaItem[];
}

const KNOWN_SKILLS = new Set([
  "reading",
  "listening",
  "writing",
  "speaking",
  "math",
  "grammar",
  "general",
]);

export function useStudentExamAnalytics(enabled = true) {
  return useQuery<StudentExamAnalytics>({
    queryKey: ["student", "exam-analytics"],
    queryFn: () => apiClient.get<StudentExamAnalytics>("/student/exam-analytics"),
    enabled,
    staleTime: 60_000,
  });
}

function accuracyTextClass(accuracy: number): string {
  if (accuracy < 50) return "text-danger";
  if (accuracy < 75) return "text-warning";
  return "text-success";
}

export interface WeakAreasAnalyticsCardProps {
  compact?: boolean;
  /** Optional preloaded payload (used in tests or SSR hydration). */
  data?: StudentExamAnalytics | null;
  loading?: boolean;
}

export function WeakAreasAnalyticsCard({
  compact = false,
  data: injectedData,
  loading: injectedLoading,
}: WeakAreasAnalyticsCardProps) {
  const queryClient = React.useContext(QueryClientContext);
  if (injectedData === undefined && injectedLoading === undefined && queryClient) {
    return <RemoteWeakAreasAnalyticsCard compact={compact} />;
  }
  return (
    <WeakAreasAnalyticsCardBody
      compact={compact}
      analytics={injectedData ?? null}
      isLoading={Boolean(injectedLoading)}
      isError={false}
    />
  );
}

function RemoteWeakAreasAnalyticsCard({ compact }: { compact: boolean }) {
  const query = useStudentExamAnalytics(true);
  return (
    <WeakAreasAnalyticsCardBody
      compact={compact}
      analytics={query.data ?? null}
      isLoading={query.isLoading}
      isError={query.isError}
      onRetry={() => void query.refetch()}
    />
  );
}

function WeakAreasAnalyticsCardBody({
  compact,
  analytics,
  isLoading,
  isError,
  onRetry,
}: {
  compact: boolean;
  analytics: StudentExamAnalytics | null;
  isLoading: boolean;
  isError: boolean;
  onRetry?: () => void;
}) {
  const t = useTranslations("examAnalytics");
  const tc = useTranslations("common");

  const skillLabel = React.useCallback(
    (skill: string) => {
      const normalized = skill.toLowerCase();
      if (KNOWN_SKILLS.has(normalized)) {
        return t(`skills.${normalized}`);
      }
      return t("skills.general");
    },
    [t],
  );

  if (isLoading) {
    return (
      <Card
        className="rounded-card border border-border bg-surface p-5"
        data-testid="weak-areas-analytics-loading"
      >
        <div className="space-y-3">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-3.5 w-72 max-w-full" />
          <div className="space-y-2.5 pt-2">
            {[1, 2, 3].map((n) => (
              <Skeleton key={n} className="h-16 w-full rounded-field" />
            ))}
          </div>
        </div>
      </Card>
    );
  }

  if (isError) {
    return (
      <Card
        className="rounded-card border border-border bg-surface p-5"
        data-testid="weak-areas-analytics-error"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-fg-muted">{t("loadError")}</p>
          <Button variant="outline" size="sm" onClick={() => onRetry?.()}>
            {tc("retry")}
          </Button>
        </div>
      </Card>
    );
  }

  const areas = analytics?.weakestAreas ?? [];

  if (!analytics || areas.length === 0) {
    if (compact) return null;
    return (
      <Card
        className="rounded-card border border-border bg-surface p-5 sm:p-6"
        data-testid="weak-areas-analytics-empty"
      >
        <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
          <div className="space-y-1">
            <h3 className="flex items-center gap-2 text-base font-bold text-fg">
              <Target className="size-4 text-brand" aria-hidden />
              {t("title")}
            </h3>
            <p className="text-sm font-medium text-fg">{t("emptyTitle")}</p>
            <p className="max-w-lg text-xs text-fg-muted">{t("emptyHint")}</p>
          </div>
          <Button asChild size="sm" className="shrink-0 bg-brand text-brand-fg hover:bg-brand-hover">
            <Link href="/mock">
              <Play className="mr-1.5 size-3.5 fill-current" aria-hidden />
              {t("emptyCta")}
            </Link>
          </Button>
        </div>
      </Card>
    );
  }

  return (
    <Card
      className={cn(
        "rounded-card border border-border bg-surface",
        compact ? "p-4 sm:p-5" : "p-5 sm:p-6",
      )}
      data-testid="weak-areas-analytics-card"
    >
      <div className="flex flex-col gap-3 border-b border-border pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <CircularProgressRing
            value={analytics.overallAccuracy}
            size={48}
            strokeWidth={4.5}
            tone="auto"
            decorative
            label={<span className="text-[11px] font-bold">{Math.round(analytics.overallAccuracy)}%</span>}
          />
          <div className="min-w-0">
            <h3 className="flex items-center gap-2 text-base font-bold text-fg sm:text-lg">
              <Target className="size-4 shrink-0 text-brand" aria-hidden />
              <span>{t("title")}</span>
            </h3>
            <p className="mt-0.5 text-xs text-fg-muted">{t("subtitle")}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="border-border bg-bg-subtle px-2.5 py-1 text-xs font-semibold text-fg tabular-nums">
            {t("overallAccuracy")}: <AnimatedNumber value={analytics.overallAccuracy} suffix="%" className="ml-1 font-mono" />
          </Badge>
          {compact ? (
            <Button asChild size="sm" variant="outline" className="h-8 text-xs">
              <Link href="/results">
                {t("viewAllResults")}
                <ArrowRight className="ml-1 size-3.5" aria-hidden />
              </Link>
            </Button>
          ) : (
            <span className="text-xs text-fg-muted tabular-nums">
              {t("attemptsAnalyzed", { count: analytics.analyzedAttempts })}
            </span>
          )}
        </div>
      </div>

      <ul className="mt-4 space-y-3" data-testid="weak-areas-list">
        {areas.map((area) => {
          const clampedAccuracy = Math.max(0, Math.min(100, Math.round(area.accuracy)));
          const tone = clampedAccuracy < 50 ? "danger" : clampedAccuracy < 75 ? "warning" : "success";
          return (
            <li
              key={area.key}
              className="bw-card-interactive rounded-field border border-border bg-bg-subtle/60 p-3.5"
              data-testid={`weak-area-item-${area.key}`}
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-fg">{area.label}</span>
                    <Badge variant="neutral" className="text-[11px]">
                      {skillLabel(area.skill)}
                    </Badge>
                    <span
                      className={cn("ml-auto font-mono text-sm font-bold tabular-nums sm:ml-1", accuracyTextClass(clampedAccuracy))}
                      data-testid={`weak-area-accuracy-${area.key}`}
                    >
                      <AnimatedNumber value={clampedAccuracy} suffix="%" />
                    </span>
                  </div>

                  <AnimatedProgressBar
                    value={clampedAccuracy}
                    tone={tone}
                    ariaLabel={area.label}
                    className="h-2 bg-border/60"
                  />

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
                    <span className="tabular-nums">
                      {t("answeredSummary", {
                        correct: area.correctCount,
                        total: area.totalAnswered,
                      })}
                    </span>
                    {area.incorrectCount > 0 && (
                      <span className="font-medium text-danger tabular-nums">
                        {t("mistakesCount", { count: area.incorrectCount })}
                      </span>
                    )}
                    {area.latestExamTitle && (
                      <span className="truncate">
                        {t("fromExam", { title: area.latestExamTitle })}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    asChild
                    size="sm"
                    variant="outline"
                    className="h-9 text-xs font-semibold"
                  >
                    <Link
                      href={area.reviewUrl}
                      data-testid={`weak-area-review-${area.key}`}
                    >
                      <RotateCcw className="mr-1.5 size-3.5" aria-hidden />
                      {t("reviewMistakes")}
                    </Link>
                  </Button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
