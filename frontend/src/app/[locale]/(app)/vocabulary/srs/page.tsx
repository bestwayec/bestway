"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  ArrowLeft,
  CheckCircle2,
  Ear,
  FileText,
  Flame,
  Gamepad2,
  Layers,
  Play,
  RefreshCw,
  Sparkles,
  Target,
} from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Link } from "@/i18n/navigation";
import { VocabularyHistory } from "@/components/vocabulary/VocabularyHistory";
import { VocabularyQuizRunner } from "@/components/vocabulary/VocabularyQuizRunner";
import { VocabStudyEngine } from "@/components/vocabulary/VocabStudyEngine";
import type { SrsQueueType, VocabStudyMode } from "@/components/vocabulary/vocab-types";

export interface SrsWordItem {
  id: string;
  english: string;
  uzbek: string;
  mistakeCount: number;
  correctStreak: number;
  isMastered: boolean;
  masteryState?: "new" | "learning" | "review" | "mastered";
  easeFactor?: number;
  lastReviewed: string;
  nextReviewAt?: string | null;
  intervalDays?: number;
  lapses?: number;
}

export interface SrsStatsResponse {
  totalWeakWords: number;
  totalDueWords: number;
  totalMasteredWords: number;
  dailyReviewedCount?: number;
  dailyGoal?: number;
  dailyGoalProgress?: number;
  currentStreak?: number;
  accuracyPercent?: number;
  masteryBreakdown?: {
    new: number;
    learning: number;
    review: number;
    mastered: number;
    total: number;
    masteredPercent: number;
  };
  weakWords: SrsWordItem[];
}

function parseQueueParam(raw: string | null): SrsQueueType {
  if (raw === "weak" || raw === "deck" || raw === "all" || raw === "due") return raw;
  return "due";
}

function parseModeParam(raw: string | null): VocabStudyMode {
  if (raw === "cloze" || raw === "listening_spelling" || raw === "flashcard") return raw;
  return "flashcard";
}

function VocabularySrsInner() {
  const t = useTranslations("vocabulary");
  const ts = useTranslations("vocabulary.srs");
  const tc = useTranslations("vocabulary.catalog");
  const tStudy = useTranslations("vocabulary.study");
  const th = useTranslations("vocabularyHistory");

  const searchParams = useSearchParams();
  const urlQueue = parseQueueParam(searchParams.get("queue"));
  const urlMode = parseModeParam(searchParams.get("mode"));
  const urlSetId = searchParams.get("setId") ?? undefined;
  const urlTrack = searchParams.get("track") ?? undefined;
  const autoStart = searchParams.get("start") === "1";

  const [stats, setStats] = React.useState<SrsStatsResponse | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [isQuizActive, setIsQuizActive] = React.useState(false);
  const [studySession, setStudySession] = React.useState<{
    mode: VocabStudyMode;
    queue: SrsQueueType;
    setId?: string;
  } | null>(() => (autoStart ? { mode: urlMode, queue: urlQueue, setId: urlSetId } : null));

  const fetchStats = React.useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const data = await api.get<SrsStatsResponse>("/v1/vocabulary/srs/stats");
      setStats(data);
    } catch {
      setErrorMsg(ts("loadFailed"));
    } finally {
      setIsLoading(false);
    }
  }, [ts]);

  React.useEffect(() => {
    fetchStats();
  }, [fetchStats]);

  if (studySession) {
    return (
      <div className="max-w-3xl mx-auto py-4">
        <VocabStudyEngine
          initialMode={studySession.mode}
          queueType={studySession.queue}
          setId={studySession.setId}
          track={urlTrack}
          currentStreak={stats?.currentStreak ?? 0}
          onComplete={() => {
            void fetchStats();
          }}
          onExit={() => {
            setStudySession(null);
            void fetchStats();
          }}
        />
      </div>
    );
  }

  if (isQuizActive) {
    return (
      <div className="max-w-4xl mx-auto py-4">
        <VocabularyQuizRunner
          isSrs={true}
          onFinish={() => {
            void fetchStats();
          }}
          onExit={() => {
            setIsQuizActive(false);
            void fetchStats();
          }}
        />
      </div>
    );
  }

  const masteredPercent =
    stats?.masteryBreakdown?.masteredPercent ??
    (stats && stats.totalWeakWords + stats.totalMasteredWords > 0
      ? Math.round((stats.totalMasteredWords / (stats.totalWeakWords + stats.totalMasteredWords)) * 100)
      : 0);

  return (
    <div className="max-w-4xl mx-auto space-y-8 py-4">
      {/* Back button */}
      <div>
        <Link href="/vocabulary">
          <Button variant="ghost" size="sm" className="text-fg-muted hover:text-fg">
            <ArrowLeft className="mr-2 h-4 w-4" />
            {t("backToCatalog")}
          </Button>
        </Link>
      </div>

      {/* SRS Hero Header */}
      <div className="space-y-6 rounded-card border border-border bg-surface p-5 sm:p-6 md:p-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="inline-flex items-center gap-2 text-sm text-fg-muted">
              <Sparkles className="h-4 w-4" aria-hidden />
              <span>{ts("badge")}</span>
            </p>
            <h1 className="text-2xl font-bold tracking-tight text-fg">
              {ts("title")}
            </h1>
            <p className="text-sm text-fg-muted max-w-xl">
              {ts("intro")}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="outline"
              onClick={fetchStats}
              disabled={isLoading}
              className="border-border text-fg"
            >
              <RefreshCw className={`mr-2 h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
              {t("refresh")}
            </Button>

            <Button
              type="button"
              disabled={!stats || stats.totalDueWords === 0}
              onClick={() => setStudySession({ mode: "flashcard", queue: "due" })}
              data-testid="srs-start-due-btn"
              className="bg-brand font-semibold text-brand-fg hover:bg-brand-hover"
            >
              <Play className="mr-2 h-4 w-4" />
              {ts("start")}
            </Button>

            <Button
              type="button"
              variant="outline"
              disabled={!stats || stats.totalWeakWords === 0}
              onClick={() => setStudySession({ mode: "flashcard", queue: "weak" })}
              data-testid="srs-start-weak-btn"
            >
              <Target className="mr-2 h-4 w-4 text-warning" />
              {ts("startWeak")}
            </Button>
          </div>
        </div>

        {/* 4 Active-Recall Mode Launch Strip */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 border-t border-border pt-5">
          <Button
            type="button"
            variant="outline"
            disabled={!stats || stats.weakWords.length === 0}
            onClick={() =>
              setStudySession({
                mode: "flashcard",
                queue: stats && stats.totalDueWords > 0 ? "due" : "weak",
              })
            }
            className="min-h-11 justify-start"
          >
            <Layers className="mr-2 h-4 w-4 text-brand shrink-0" />
            <span className="truncate">{tStudy("modeFlashcard")}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!stats || stats.weakWords.length === 0}
            onClick={() =>
              setStudySession({
                mode: "cloze",
                queue: stats && stats.totalDueWords > 0 ? "due" : "weak",
              })
            }
            className="min-h-11 justify-start"
          >
            <FileText className="mr-2 h-4 w-4 text-brand shrink-0" />
            <span className="truncate">{tStudy("modeCloze")}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!stats || stats.weakWords.length === 0}
            onClick={() =>
              setStudySession({
                mode: "listening_spelling",
                queue: stats && stats.totalDueWords > 0 ? "due" : "weak",
              })
            }
            className="min-h-11 justify-start"
          >
            <Ear className="mr-2 h-4 w-4 text-brand shrink-0" />
            <span className="truncate">{tStudy("modeListening")}</span>
          </Button>
          <Link href="/vocabulary/runner?mode=missed">
            <Button
              type="button"
              variant="outline"
              disabled={!stats || stats.weakWords.length === 0}
              className="min-h-11 w-full justify-start border-brand/40 text-fg hover:border-brand"
              data-testid="srs-play-runner-btn"
            >
              <Gamepad2 className="mr-2 h-4 w-4 text-brand shrink-0" />
              <span className="truncate">{ts("playRunner")}</span>
            </Button>
          </Link>
        </div>

        {/* Summary Metrics & Daily Goal */}
        {stats && (
          <div className="space-y-4 border-t border-border pt-6">
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="srs-stats">
              <div className="rounded-card border border-brand/40 bg-brand-subtle p-4">
                <dt className="flex items-center justify-between text-sm font-medium text-brand-subtle-fg">
                  <span>{ts("statDue")}</span>
                  <Sparkles className="h-4 w-4" aria-hidden />
                </dt>
                <dd className="mt-2 text-2xl font-bold tabular-nums text-fg">
                  {t("words", { count: stats.totalDueWords })}
                </dd>
              </div>
              <div className="rounded-card border border-border bg-surface p-4">
                <dt className="flex items-center justify-between text-sm font-medium text-fg-muted">
                  <span>{ts("statLearning")}</span>
                  <Target className="h-4 w-4 text-warning" aria-hidden />
                </dt>
                <dd className="mt-2 text-2xl font-bold tabular-nums text-fg">
                  {t("words", { count: stats.totalWeakWords })}
                </dd>
              </div>
              <div className="rounded-card border border-border bg-surface p-4">
                <dt className="flex items-center justify-between text-sm font-medium text-fg-muted">
                  <span>{ts("statMastered")}</span>
                  <CheckCircle2 className="h-4 w-4 text-success" aria-hidden />
                </dt>
                <dd className="mt-2 text-2xl font-bold tabular-nums text-fg">
                  {masteredPercent}%
                </dd>
              </div>
              <div className="rounded-card border border-border bg-surface p-4">
                <dt className="flex items-center justify-between text-sm font-medium text-fg-muted">
                  <span>{ts("statStreak")}</span>
                  <Flame className="h-4 w-4 text-warning" aria-hidden />
                </dt>
                <dd className="mt-2 text-2xl font-bold tabular-nums text-fg">
                  {tc("streakDays", { count: stats.currentStreak ?? 0 })}
                </dd>
              </div>
            </dl>

            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div className="flex-1 space-y-1">
                <div className="flex items-center justify-between text-xs text-fg-muted">
                  <span>
                    {tc("dailyGoalLabel", {
                      done: stats.dailyReviewedCount ?? 0,
                      goal: stats.dailyGoal ?? 20,
                    })}
                  </span>
                  <span className="font-mono font-semibold text-fg">
                    {stats.dailyGoalProgress ?? 0}%
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-bg-subtle">
                  <div
                    className="h-full rounded-full bg-brand transition-all duration-base"
                    style={{ width: `${Math.min(100, stats.dailyGoalProgress ?? 0)}%` }}
                  />
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={stats.totalDueWords === 0}
                onClick={() => setIsQuizActive(true)}
                className="shrink-0 text-xs text-fg-muted hover:text-fg"
              >
                {ts("classicQuiz")}
              </Button>
            </div>

            {stats.totalDueWords === 0 && (
              <p className="text-sm text-fg-muted" data-testid="srs-none-due">
                {ts("noneDue")}
              </p>
            )}
          </div>
        )}
      </div>

      {isLoading && (
        <div className="py-16 text-center text-fg-muted flex flex-col items-center gap-3">
          <RefreshCw className="h-8 w-8 animate-spin text-brand" />
          <span>{ts("loading")}</span>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-card bg-danger-bg p-4 text-sm text-danger border border-danger-border">
          {errorMsg}
        </div>
      )}

      {!isLoading && stats && (
        <div className="space-y-4 rounded-card border border-border bg-surface p-5 sm:p-6">
          <h2 className="text-base font-bold text-fg flex items-center justify-between">
            <span>{ts("listTitle")}</span>
            <Badge variant="neutral" className="text-xs">
              {stats.weakWords.length < stats.totalWeakWords + stats.totalMasteredWords
                ? ts("shownOfTotal", {
                    shown: stats.weakWords.length,
                    total: stats.totalWeakWords + stats.totalMasteredWords,
                  })
                : t("words", { count: stats.weakWords.length })}
            </Badge>
          </h2>

          {stats.weakWords.length === 0 ? (
            <div className="space-y-3 rounded-card border border-dashed border-border p-12 text-center text-fg-muted">
              <CheckCircle2 className="h-12 w-12 text-brand mx-auto" />
              <h3 className="text-base font-bold text-fg">{ts("emptyTitle")}</h3>
              <p className="text-xs text-fg-muted max-w-sm mx-auto">
                {ts("emptyBody")}
              </p>
              <Link href="/vocabulary">
                <Button variant="outline" className="mt-2 text-xs">
                  {ts("goCatalog")}
                </Button>
              </Link>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-card border border-border">
              <table className="w-full text-left text-sm">
                <thead className="bg-bg-subtle text-sm text-fg-muted">
                  <tr>
                    <th className="py-2.5 px-4 font-semibold">#</th>
                    <th className="py-2.5 px-4 font-semibold">{ts("colEnglish")}</th>
                    <th className="py-2.5 px-4 font-semibold">{ts("colUzbek")}</th>
                    <th className="py-2.5 px-4 font-semibold text-center">{ts("colMistakes")}</th>
                    <th className="py-2.5 px-4 font-semibold text-center">{ts("colStreak")}</th>
                    <th className="py-2.5 px-4 font-semibold text-right">{ts("colStatus")}</th>
                    <th className="py-2.5 px-4 font-semibold">{th("nextDue")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {stats.weakWords.map((w, idx) => (
                    <tr key={w.id} className="hover:bg-bg-subtle/50 transition-colors">
                      <td className="py-2.5 px-4 text-fg-muted font-mono text-xs">{idx + 1}</td>
                      <td className="px-4 py-2.5 font-semibold text-fg">{w.english}</td>
                      <td className="px-4 py-2.5 font-medium text-fg-muted">
                        {w.uzbek}
                      </td>
                      <td className="py-2.5 px-4 text-center">
                        <Badge variant="neutral" className="h-5 px-2 text-xs tabular-nums">
                          {ts("times", { count: w.mistakeCount })}
                        </Badge>
                      </td>
                      <td className="py-2.5 px-4 text-center font-mono text-xs">
                        {w.correctStreak}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        {w.isMastered || w.masteryState === "mastered" ? (
                          <Badge variant="success" className="text-xs">
                            {ts("mastered")}
                          </Badge>
                        ) : w.masteryState === "review" ? (
                          <Badge variant="neutral" className="text-xs">
                            {ts("stateReview")}
                          </Badge>
                        ) : (
                          <Badge variant="warning" className="text-xs">
                            {ts("learning")}
                          </Badge>
                        )}
                      </td>
                      <td className="py-2.5 px-4">
                        {w.nextReviewAt ? new Date(w.nextReviewAt).toLocaleString() : w.isMastered ? "—" : th("due")}
                        {w.intervalDays ? ` · ${th("interval", { days: w.intervalDays })}` : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      <VocabularyHistory review />
    </div>
  );
}

export default function VocabularySrsPage() {
  return (
    <React.Suspense fallback={null}>
      <VocabularySrsInner />
    </React.Suspense>
  );
}
