"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Flame,
  Gamepad2,
  RefreshCw,
  Trophy,
  Users,
  X,
} from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/feedback";

export interface VocabularyGroupReportProps {
  setId: string;
  onClose?: () => void;
}

export interface StudentAttemptRow {
  attemptId: string;
  studentId: string;
  studentName: string;
  phone: string;
  score: number;
  totalWords: number;
  percentage: number;
  pointsAwarded: number;
  mode: string;
  wrongCount: number;
  completedAt: string;
}

export interface RunnerStudentRow {
  studentId: string;
  studentName: string;
  phone?: string;
  bestScore: number;
  accuracyPercent: number;
  bestStreak: number;
  runsCount: number;
  xpEarned: number;
  missedCount: number;
  completed: boolean;
  lastPlayedAt: string;
}

export interface RunnerSummaryData {
  totalRuns: number;
  uniquePlayers: number;
  averageScore: number;
  averageAccuracy: number;
  bestScore: number;
}

export interface HardestWordItem {
  wordId?: string;
  english?: string;
  word?: string;
  uzbek?: string;
  mistakeCount?: number;
  mistakes?: number;
  errors?: number;
}

export interface SetReportData {
  setId: string;
  title: string;
  level: string;
  examTrack?: string;
  totalWords: number;
  totalAttempts: number;
  averagePercentage: number;
  roster: StudentAttemptRow[];
  hardestWords: HardestWordItem[];
  runnerSummary?: RunnerSummaryData;
  runnerRoster?: RunnerStudentRow[];
}

function formatQuizMode(mode: string): string {
  const normalized = (mode ?? "").trim().toUpperCase();
  if (normalized === "ENG_UZB") return "ENG → UZB";
  if (normalized === "UZB_ENG") return "UZB → ENG";
  return normalized ? normalized.replace(/_/g, " → ") : "—";
}

export function VocabularyGroupReport({ setId, onClose }: VocabularyGroupReportProps) {
  const t = useTranslations("vocabularyReport");
  const [report, setReport] = React.useState<SetReportData | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [isExporting, setIsExporting] = React.useState(false);
  const [activeTab, setActiveTab] = React.useState<"runner" | "quiz">("runner");

  const fetchReport = React.useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const data = await api.get<SetReportData>(`/v1/vocabulary/sets/${setId}/report`);
      setReport(data);
      const runnerCount = data?.runnerRoster?.length ?? 0;
      const quizCount = data?.roster?.length ?? 0;
      if (runnerCount === 0 && quizCount > 0) {
        setActiveTab("quiz");
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error && err.message ? err.message : t("loadError"));
    } finally {
      setIsLoading(false);
    }
  }, [setId, t]);

  React.useEffect(() => {
    void fetchReport();
  }, [fetchReport]);

  const handleDownloadExcel = () => {
    setIsExporting(true);
    try {
      const url = `/api/backend/v1/vocabulary/sets/${setId}/export/excel`;
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `vocab_report_${setId.slice(0, 8)}.xlsx`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
    } catch (err) {
      console.error("Excel export error", err);
    } finally {
      setIsExporting(false);
    }
  };

  const runnerRoster = report?.runnerRoster ?? [];
  const runnerSummary = report?.runnerSummary;
  const quizRoster = report?.roster ?? [];
  const hardestItems = (report?.hardestWords ?? []).filter(
    (item) => (item.mistakeCount ?? item.errors ?? item.mistakes ?? 0) > 0,
  );

  return (
    <div className="max-w-full min-w-0 rounded-2xl border border-border bg-surface p-4 sm:p-6 shadow-xl space-y-6" data-testid="vocabulary-group-report">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 sm:gap-4 border-b border-border pb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-bold text-fg">
              {report?.title || t("defaultTitle")}
            </h2>
            {report && (
              <Badge className="bg-brand/10 text-brand-subtle-fg border border-brand/20">
                {report.level}
              </Badge>
            )}
            {report?.examTrack && report.examTrack !== "general" && (
              <Badge variant="neutral" className="uppercase text-[11px]">
                {report.examTrack}
              </Badge>
            )}
          </div>
          <p className="text-sm text-fg-muted mt-0.5">{t("subtitle")}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => void fetchReport()}
            disabled={isLoading}
            className="border-border text-fg"
          >
            <RefreshCw className={`mr-2 h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
            {t("refresh")}
          </Button>

          <Button
            type="button"
            onClick={handleDownloadExcel}
            disabled={isExporting || isLoading}
            className="bg-brand hover:bg-brand-hover text-brand-fg font-medium shadow-md"
          >
            <FileSpreadsheet className="mr-2 h-4 w-4" />
            {isExporting ? t("exporting") : t("exportExcel")}
          </Button>

          {onClose && (
            <Button type="button" variant="ghost" onClick={onClose} aria-label="Close">
              <X className="h-5 w-5" />
            </Button>
          )}
        </div>
      </div>

      {isLoading && (
        <div className="space-y-5" role="status" aria-label={t("loading")}>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <div key={n} className="space-y-2 rounded-xl border border-border bg-bg-subtle/40 p-3.5">
                <Skeleton className="h-3 w-16" />
                <Skeleton className="h-6 w-12" />
              </div>
            ))}
          </div>
          <div className="space-y-2 rounded-xl border border-border p-3">
            {[1, 2, 3, 4].map((n) => (
              <Skeleton key={n} className="h-10 w-full" />
            ))}
          </div>
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="rounded-xl bg-danger/10 p-4 text-sm text-danger border border-danger/20">
          {errorMsg}
        </div>
      )}

      {!isLoading && report && (
        <>
          {/* Summary KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="rounded-xl border border-border bg-bg-subtle/40 p-3.5">
              <span className="text-[11px] uppercase tracking-wider text-fg-muted font-semibold">
                {t("totalWords")}
              </span>
              <p className="text-xl font-bold text-fg mt-1 tabular-nums">
                {t("wordsUnit", { count: Number(report.totalWords ?? 0) })}
              </p>
            </div>

            <div className="rounded-xl border border-border bg-bg-subtle/40 p-3.5">
              <span className="text-[11px] uppercase tracking-wider text-fg-muted font-semibold">
                {t("runnerPlayers")}
              </span>
              <p className="text-xl font-bold text-fg mt-1 tabular-nums" data-testid="report-runner-players">
                {runnerSummary?.uniquePlayers ?? runnerRoster.length}
              </p>
            </div>

            <div className="rounded-xl border border-border bg-bg-subtle/40 p-3.5">
              <span className="text-[11px] uppercase tracking-wider text-fg-muted font-semibold">
                {t("runnerBestScore")}
              </span>
              <p className="text-xl font-bold text-brand mt-1 tabular-nums">
                {runnerSummary?.bestScore ?? 0}
              </p>
            </div>

            <div className="rounded-xl border border-border bg-bg-subtle/40 p-3.5">
              <span className="text-[11px] uppercase tracking-wider text-fg-muted font-semibold">
                {t("runnerAvgAccuracy")}
              </span>
              <p className="text-xl font-bold text-success mt-1 tabular-nums">
                {runnerSummary?.averageAccuracy ?? 0}%
              </p>
            </div>

            <div className="rounded-xl border border-border bg-bg-subtle/40 p-3.5">
              <span className="text-[11px] uppercase tracking-wider text-fg-muted font-semibold">
                {t("submitted")}
              </span>
              <p className="text-xl font-bold text-fg mt-1 tabular-nums">
                {Number(report.totalAttempts ?? quizRoster.length)}
              </p>
            </div>

            <div className="rounded-xl border border-border bg-bg-subtle/40 p-3.5">
              <span className="text-[11px] uppercase tracking-wider text-fg-muted font-semibold">
                {t("averageScore")}
              </span>
              <p className="text-xl font-bold text-brand mt-1 tabular-nums">
                {Number(report.averagePercentage ?? 0)}%
              </p>
            </div>
          </div>

          {/* Hardest / Most-Missed Words Across Group (Quiz + Runner) */}
          {hardestItems.length > 0 && (
            <div className="rounded-xl border border-warning/20 bg-warning/5 p-4 space-y-3" data-testid="report-most-missed">
              <div className="flex items-center gap-2 text-warning font-semibold text-sm">
                <AlertTriangle className="h-4 w-4" />
                <span>{t("hardestWordsTitle")}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {hardestItems.map((item, idx) => {
                  const english = item.english || item.word || "—";
                  const uzbek = item.uzbek || "";
                  const count = item.mistakeCount ?? item.errors ?? item.mistakes ?? 1;
                  return (
                    <div
                      key={idx}
                      className="flex items-center gap-2 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs shadow-sm"
                    >
                      <span className="font-semibold text-fg">{english}</span>
                      {uzbek && <span className="text-fg-muted">({uzbek})</span>}
                      <Badge variant="danger" className="h-5 px-1.5 text-[10px]">
                        {t("mistakesBadge", { count })}
                      </Badge>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Switch between Subway Vocab Runner & Vocabulary Quiz Results */}
          <div className="max-w-full overflow-x-auto">
            <div className="inline-flex rounded-xl border border-border bg-bg-subtle p-1" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "runner"}
              data-testid="report-tab-runner"
              onClick={() => setActiveTab("runner")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                activeTab === "runner" ? "bg-surface text-fg shadow-xs" : "text-fg-muted hover:text-fg"
              }`}
            >
              <Gamepad2 className="h-3.5 w-3.5 text-brand" />
              {t("tabRunner", { count: runnerRoster.length })}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "quiz"}
              data-testid="report-tab-quiz"
              onClick={() => setActiveTab("quiz")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                activeTab === "quiz" ? "bg-surface text-fg shadow-xs" : "text-fg-muted hover:text-fg"
              }`}
            >
              <Users className="h-3.5 w-3.5 text-brand" />
              {t("tabQuiz", { count: quizRoster.length })}
            </button>
            </div>
          </div>

          {/* Runner Roster Table */}
          {activeTab === "runner" && (
            <div className="space-y-3" data-testid="report-runner-table">
              <h3 className="text-sm font-semibold text-fg flex items-center gap-2">
                <Trophy className="h-4 w-4 text-warning" />
                <span>{t("runnerRosterTitle")}</span>
                <Badge variant="neutral" className="text-xs">
                  {t("resultsCount", { count: runnerRoster.length })}
                </Badge>
              </h3>

              {runnerRoster.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-fg-muted">
                  {t("runnerEmpty")}
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-border">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-bg-subtle text-fg-muted text-xs uppercase tracking-wider">
                      <tr>
                        <th className="py-2.5 px-4 font-semibold">#</th>
                        <th className="py-2.5 px-4 font-semibold">{t("colStudent")}</th>
                        <th className="py-2.5 px-4 font-semibold">{t("colStatus")}</th>
                        <th className="py-2.5 px-4 font-semibold">{t("colBestScore")}</th>
                        <th className="py-2.5 px-4 font-semibold">{t("colAccuracy")}</th>
                        <th className="py-2.5 px-4 font-semibold">{t("colStreak")}</th>
                        <th className="py-2.5 px-4 font-semibold">{t("colRuns")}</th>
                        <th className="py-2.5 px-4 font-semibold text-right">{t("colMissed")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {runnerRoster.map((row, idx) => (
                        <tr key={row.studentId} className="hover:bg-bg-subtle/50 transition-colors">
                          <td className="py-2.5 px-4 text-fg-muted font-mono text-xs">{idx + 1}</td>
                          <td className="py-2.5 px-4 font-medium text-fg">
                            <div>{row.studentName}</div>
                            {row.phone && row.phone !== "-" && (
                              <div className="text-[11px] text-fg-muted font-mono">{row.phone}</div>
                            )}
                          </td>
                          <td className="py-2.5 px-4">
                            <Badge variant="success" className="inline-flex items-center gap-1 text-xs">
                              <CheckCircle2 className="h-3 w-3" />
                              {t("statusCompleted")}
                            </Badge>
                          </td>
                          <td className="py-2.5 px-4 font-mono font-bold text-brand tabular-nums">
                            {row.bestScore}
                          </td>
                          <td className="py-2.5 px-4 font-mono font-semibold text-fg tabular-nums">
                            {row.accuracyPercent}%
                          </td>
                          <td className="py-2.5 px-4 font-mono text-warning font-bold tabular-nums">
                            <span className="inline-flex items-center gap-1">
                              <Flame className="h-3.5 w-3.5" />
                              {row.bestStreak}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 font-mono text-xs text-fg-muted tabular-nums">
                            {row.runsCount}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono text-xs text-fg-muted tabular-nums">
                            {row.missedCount}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Quiz Student Roster Table */}
          {activeTab === "quiz" && (
            <div className="space-y-3" data-testid="report-quiz-table">
              <h3 className="text-sm font-semibold text-fg flex items-center gap-2">
                <Users className="h-4 w-4 text-brand" />
                <span>{t("quizRosterTitle")}</span>
                <Badge variant="neutral" className="text-xs">
                  {t("resultsCount", { count: quizRoster.length })}
                </Badge>
              </h3>

              {quizRoster.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-fg-muted">
                  {t("quizEmpty")}
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-border">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-bg-subtle text-fg-muted text-xs uppercase tracking-wider">
                      <tr>
                        <th className="py-2.5 px-4 font-semibold">#</th>
                        <th className="py-2.5 px-4 font-semibold">{t("colStudent")}</th>
                        <th className="py-2.5 px-4 font-semibold">{t("colCorrectTotal")}</th>
                        <th className="py-2.5 px-4 font-semibold">{t("colResultPercent")}</th>
                        <th className="py-2.5 px-4 font-semibold">{t("colRewardPoints")}</th>
                        <th className="py-2.5 px-4 font-semibold">{t("colMode")}</th>
                        <th className="py-2.5 px-4 font-semibold text-right">{t("colSubmittedAt")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {quizRoster.map((row, idx) => {
                        const isPerfect = row.percentage === 100;
                        const isGood = row.percentage >= 80 && row.percentage < 100;
                        return (
                          <tr key={row.attemptId} className="hover:bg-bg-subtle/50 transition-colors">
                            <td className="py-2.5 px-4 text-fg-muted font-mono text-xs">{idx + 1}</td>
                            <td className="py-2.5 px-4 font-medium text-fg">
                              <div>{row.studentName}</div>
                              {row.phone && row.phone !== "-" && (
                                <div className="text-[11px] text-fg-muted font-mono">{row.phone}</div>
                              )}
                            </td>
                            <td className="py-2.5 px-4 font-mono text-xs">
                              {row.score} / {row.totalWords}
                            </td>
                            <td className="py-2.5 px-4">
                              <span
                                className={`font-semibold ${
                                  isPerfect
                                    ? "text-brand font-bold"
                                    : isGood
                                      ? "text-brand"
                                      : "text-fg-muted"
                                }`}
                              >
                                {row.percentage}%
                              </span>
                            </td>
                            <td className="py-2.5 px-4">
                              {row.pointsAwarded > 0 ? (
                                <Badge
                                  className={
                                    row.pointsAwarded === 5
                                      ? "bg-warning/10 text-warning border border-warning/30 font-bold"
                                      : "bg-brand/10 text-brand-subtle-fg border border-brand/30"
                                  }
                                >
                                  {t("pointsBadge", { points: row.pointsAwarded })}
                                </Badge>
                              ) : (
                                <span className="text-xs text-fg-muted">{t("zeroPoints")}</span>
                              )}
                            </td>
                            <td className="py-2.5 px-4 text-xs whitespace-nowrap">
                              <Badge variant="neutral" className="text-[11px] font-mono whitespace-nowrap">
                                {formatQuizMode(row.mode)}
                              </Badge>
                            </td>
                            <td className="py-2.5 px-4 text-xs text-fg-muted text-right font-mono">
                              {new Date(row.completedAt).toLocaleDateString()}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
