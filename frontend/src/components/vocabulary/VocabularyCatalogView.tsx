"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  BookA,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  FileSpreadsheet,
  Flame,
  Gamepad2,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Target,
  Zap,
} from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { Link } from "@/i18n/navigation";
import { useQuery } from "@tanstack/react-query";
import type { VocabularyCollection } from "@/lib/group-contract.generated";
import { VocabularyHistory } from "./VocabularyHistory";
import { VocabularyBuilder } from "@/components/teacher/VocabularyBuilder";
import { VocabularyGroupReport } from "@/components/teacher/VocabularyGroupReport";
import { VocabBattleHost } from "@/components/vocabulary/VocabBattleHost";
import { VocabBattlePlayer } from "@/components/vocabulary/VocabBattlePlayer";

export interface VocabularySetSummary {
  id: string;
  title: string;
  description?: string;
  level: string;
  examTrack?: string;
  track?: string;
  groupId?: string | null;
  groupName?: string | null;
  createdById?: string;
  canEdit?: boolean;
  createdByName?: string;
  wordCount: number;
  masteredCount?: number;
  dueCount?: number;
  weakCount?: number;
  masteredPercent?: number;
  createdAt: string;
  userLastScore?: number | null;
  userBestPercentage?: number | null;
}

export interface SrsWordPreview {
  id: string;
  english: string;
  uzbek: string;
  mistakeCount?: number;
  isMastered?: boolean;
  masteryState?: "new" | "learning" | "review" | "mastered";
}

export interface SrsStats {
  totalWeakWords: number;
  totalDueWords?: number;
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
  personalSetId?: string | null;
  canPlayRunner?: boolean;
  weakWords: SrsWordPreview[];
}

export interface AssignedVocabHomeworkItem {
  id: string;
  title: string;
  cohort_name: string;
  vocabulary_set_id?: string | null;
  vocabulary_activity?: string | null;
  deadline: string;
  status: string;
  score_percent: number | null;
  is_submitted: boolean;
}

const ALL_LEVELS = "ALL";
const LEVELS = [ALL_LEVELS, "A1", "A2", "B1", "B2", "C1", "C2", "ACADEMIC"];

export type CatalogTrackTab = "all" | "ielts" | "multilevel" | "sat" | "general_english" | "saved";

const TRACK_TABS: ReadonlyArray<{ id: CatalogTrackTab; labelKey: string }> = [
  { id: "all", labelKey: "trackAll" },
  { id: "ielts", labelKey: "trackIelts" },
  { id: "multilevel", labelKey: "trackMultilevel" },
  { id: "sat", labelKey: "trackSat" },
  { id: "general_english", labelKey: "trackGeneral" },
  { id: "saved", labelKey: "trackSaved" },
];

export function matchesExamTrack(
  setItem: Pick<VocabularySetSummary, "examTrack" | "level" | "track">,
  tab: CatalogTrackTab,
): boolean {
  if (tab === "all" || tab === "saved") return true;
  const track = (setItem.examTrack ?? setItem.track ?? "").toLowerCase();
  const level = (setItem.level ?? "").toLowerCase();
  if (tab === "general_english") {
    const isSpecialExam =
      track === "ielts" ||
      track === "multilevel" ||
      track === "sat" ||
      level === "ielts" ||
      level === "multilevel" ||
      level === "sat";
    return track === "general_english" || track === "general" || !isSpecialExam;
  }
  return track === tab || level === tab;
}

export function VocabularyCatalogView({ userRole = "student" }: { userRole?: string }) {
  const t = useTranslations("vocabulary");
  const tc = useTranslations("vocabulary.catalog");
  const [sets, setSets] = React.useState<VocabularySetSummary[]>([]);
  const [srsStats, setSrsStats] = React.useState<SrsStats | null>(null);
  const [assignedVocab, setAssignedVocab] = React.useState<AssignedVocabHomeworkItem[]>([]);
  const [selectedTrack, setSelectedTrack] = React.useState<CatalogTrackTab>("all");
  const [selectedLevel, setSelectedLevel] = React.useState(ALL_LEVELS);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [isLoading, setIsLoading] = React.useState(true);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  // Modal states
  const te = useTranslations("vocabularyEditor");
  const [isBuilderOpen, setIsBuilderOpen] = React.useState(false);
  const [editSetId, setEditSetId] = React.useState("");
  const editable = useQuery({
    queryKey: ["vocabulary-edit", editSetId],
    queryFn: () => api.get<VocabularyCollection>(`/v1/vocabulary/sets/${encodeURIComponent(editSetId)}`),
    enabled: Boolean(editSetId),
    staleTime: 0,
  });
  const [reportSetId, setReportSetId] = React.useState<string | null>(null);
  const [battleSetId, setBattleSetId] = React.useState<string | null>(null);
  const [isPlayerBattleOpen, setIsPlayerBattleOpen] = React.useState(false);

  const isTeacherOrAdmin = ["teacher", "admin", "super_admin"].includes(userRole);

  const fetchData = React.useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const requests: [
        Promise<VocabularySetSummary[]>,
        Promise<SrsStats>,
        Promise<AssignedVocabHomeworkItem[]>,
      ] = [
        api.get<VocabularySetSummary[]>("/v1/vocabulary/sets"),
        api.get<SrsStats>("/v1/vocabulary/srs/stats"),
        userRole === "student"
          ? api.get<AssignedVocabHomeworkItem[]>("/student/my-assignments")
          : Promise.resolve([]),
      ];
      const [setsRes, statsRes, assignRes] = await Promise.allSettled(requests);

      if (setsRes.status === "fulfilled") {
        setSets(setsRes.value || []);
      } else {
        // Without this the page said "no vocabulary sets found" when the request failed.
        setErrorMsg(tc("loadFailed"));
      }
      if (statsRes.status === "fulfilled") {
        setSrsStats(statsRes.value || null);
      }
      if (assignRes.status === "fulfilled" && Array.isArray(assignRes.value)) {
        setAssignedVocab(assignRes.value.filter((item) => Boolean(item && item.vocabulary_set_id)));
      }
    } catch {
      setErrorMsg(tc("loadFailed"));
    } finally {
      setIsLoading(false);
    }
  }, [tc, userRole]);

  React.useEffect(() => {
    fetchData();
  }, [fetchData]);

  const filteredSets = React.useMemo(() => {
    return sets.filter((s) => {
      const matchesTrack = matchesExamTrack(s, selectedTrack);
      const matchesLevel = selectedLevel === ALL_LEVELS || s.level === selectedLevel;
      const matchesSearch =
        !searchQuery.trim() ||
        s.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (s.description && s.description.toLowerCase().includes(searchQuery.toLowerCase()));
      return matchesTrack && matchesLevel && matchesSearch;
    });
  }, [sets, selectedTrack, selectedLevel, searchQuery]);

  return (
    <div className="space-y-8 max-w-7xl mx-auto pb-12 sm:pb-6">
      {/* Top Banner / Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-border pb-6">
        <div>
          <div className="flex items-center gap-3">
            <div className="rounded-card border border-border bg-surface p-2.5 text-brand">
              <BookA className="h-7 w-7" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-fg">
                {tc("title")}
              </h1>
              <p className="text-sm text-fg-muted mt-0.5">
                {tc("subtitle")}
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            onClick={() => setIsPlayerBattleOpen(true)}
          >
            <Gamepad2 className="mr-2 h-4 w-4" />
            {tc("joinWithPin")}
          </Button>

          {isTeacherOrAdmin && sets.length > 0 && (
            <Button
              type="button"
              onClick={() => setBattleSetId(sets[0].id)}
              variant="outline"
            >
              <Zap className="mr-2 h-4 w-4" />
              {tc("liveBattle")}
            </Button>
          )}

          <Button
            type="button"
            variant="outline"
            onClick={fetchData}
            disabled={isLoading}
            className="border-border text-fg"
          >
            <RefreshCw className={`mr-2 h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
            {t("refresh")}
          </Button>

          {isTeacherOrAdmin && (
            <Button
              type="button"
              onClick={() => setIsBuilderOpen(true)}
              className="bg-brand hover:bg-brand-hover text-brand-fg font-medium"
            >
              <Plus className="mr-2 h-4 w-4" />
              {tc("createSet")}
            </Button>
          )}
        </div>
      </div>

      {/* Unified Vocab Dashboard KPI Summary Strip */}
      {srsStats && (
        <section
          aria-label={tc("srsTitle")}
          data-testid="vocab-dashboard-summary"
          className="space-y-4 rounded-card border border-border bg-surface p-5"
        >
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-card border border-brand/35 bg-brand-subtle p-4">
              <dt className="flex items-center justify-between text-xs font-semibold text-brand-subtle-fg">
                <span>{tc("kpiDueToday")}</span>
                <Sparkles className="h-4 w-4" aria-hidden />
              </dt>
              <dd className="mt-1.5 text-2xl font-bold tabular-nums text-fg" data-testid="kpi-due-today">
                {srsStats.totalDueWords ?? srsStats.totalWeakWords}
              </dd>
            </div>

            <div className="rounded-card border border-border bg-bg-subtle p-4">
              <dt className="flex items-center justify-between text-xs font-semibold text-fg-muted">
                <span>{tc("kpiWeakWords")}</span>
                <Target className="h-4 w-4 text-warning" aria-hidden />
              </dt>
              <dd className="mt-1.5 text-2xl font-bold tabular-nums text-fg" data-testid="kpi-weak-words">
                {srsStats.totalWeakWords}
              </dd>
            </div>

            <div className="rounded-card border border-border bg-bg-subtle p-4">
              <dt className="flex items-center justify-between text-xs font-semibold text-fg-muted">
                <span>{tc("kpiMastered")}</span>
                <CheckCircle2 className="h-4 w-4 text-success" aria-hidden />
              </dt>
              <dd className="mt-1.5 text-2xl font-bold tabular-nums text-fg" data-testid="kpi-mastered-pct">
                {srsStats.masteryBreakdown?.masteredPercent ??
                  (srsStats.totalWeakWords + srsStats.totalMasteredWords > 0
                    ? Math.round(
                        (srsStats.totalMasteredWords /
                          (srsStats.totalWeakWords + srsStats.totalMasteredWords)) *
                          100,
                      )
                    : 0)}
                %
              </dd>
            </div>

            <div className="rounded-card border border-border bg-bg-subtle p-4">
              <dt className="flex items-center justify-between text-xs font-semibold text-fg-muted">
                <span>{tc("kpiDailyStreak")}</span>
                <Flame className="h-4 w-4 text-warning" aria-hidden />
              </dt>
              <dd className="mt-1.5 text-2xl font-bold tabular-nums text-fg" data-testid="kpi-daily-streak">
                {tc("streakDays", { count: srsStats.currentStreak ?? 0 })}
              </dd>
            </div>
          </dl>

          <div className="flex flex-col justify-between gap-4 border-t border-border pt-4 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-fg-muted">
                <span>
                  {tc("dailyGoalLabel", {
                    done: srsStats.dailyReviewedCount ?? 0,
                    goal: srsStats.dailyGoal ?? 20,
                  })}
                </span>
                <span className="font-mono font-semibold text-fg">
                  {srsStats.dailyGoalProgress ?? 0}%
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-bg-subtle">
                <div
                  className="h-full rounded-full bg-brand transition-all duration-base"
                  style={{ width: `${Math.min(100, srsStats.dailyGoalProgress ?? 0)}%` }}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Link href="/vocabulary/srs?queue=due&start=1" data-testid="dashboard-study-due-link">
                <Button
                  className="min-h-10 bg-brand font-semibold text-brand-fg hover:bg-brand-hover"
                  disabled={(srsStats.totalDueWords ?? srsStats.totalWeakWords) === 0}
                >
                  <Sparkles className="mr-1.5 h-4 w-4" />
                  {tc("studyDueCta")}
                </Button>
              </Link>
              <Link href="/vocabulary/srs?queue=weak&start=1" data-testid="dashboard-drill-weak-link">
                <Button
                  variant="outline"
                  className="min-h-10"
                  disabled={srsStats.totalWeakWords === 0}
                >
                  <Target className="mr-1.5 h-4 w-4 text-warning" />
                  {tc("drillWeakCta")}
                </Button>
              </Link>
            </div>
          </div>
        </section>
      )}

      {/* The word game: one calm row, secondary to the word sets. */}
      <section aria-label={tc("runnerTitle")} className="flex flex-col justify-between gap-4 rounded-card border border-border bg-bg-subtle p-4 sm:flex-row sm:items-center sm:p-5">
        <div className="min-w-0">
          <p className="text-sm text-fg-muted">{tc("runnerBadge")}</p>
          <h2 className="text-lg font-semibold text-fg">{tc("runnerTitle")}</h2>
          <p className="mt-1 max-w-2xl text-sm text-fg-muted">{tc("runnerBody")}</p>
        </div>
        <Link href="/vocabulary/runner" className="shrink-0">
          <Button variant="outline" className="w-full sm:w-auto">
            <Gamepad2 className="mr-2 h-4 w-4" />
            <span>{tc("playNow")}</span>
            <ChevronRight className="ml-1 h-4 w-4" />
          </Button>
        </Link>
      </section>

      {/* Assigned Vocabulary Homework Cards (for Students) */}
      {userRole === "student" && assignedVocab.length > 0 && (
        <section aria-label={tc("assignedTitle")} className="space-y-3" data-testid="vocab-assigned-section">
          <h2 className="flex items-center gap-2 text-base font-bold text-fg">
            <ClipboardCheck className="h-4 w-4 text-brand" />
            <span>{tc("assignedTitle")}</span>
            <Badge variant="neutral" className="text-xs tabular-nums">{assignedVocab.length}</Badge>
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {assignedVocab.slice(0, 6).map((a) => (
              <div
                key={a.id}
                className="flex flex-col justify-between gap-3 rounded-card border border-brand/25 bg-surface p-4"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant="neutral" className="text-[11px]">{a.cohort_name}</Badge>
                    {a.vocabulary_activity === "runner" && (
                      <Badge className="bg-brand/15 text-brand border border-brand/30 text-[10px]">
                        {tc("assignedRunnerBadge")}
                      </Badge>
                    )}
                    {a.vocabulary_activity === "quiz" && (
                      <Badge variant="neutral" className="text-[10px]">{tc("assignedQuizBadge")}</Badge>
                    )}
                    {a.vocabulary_activity === "srs" && (
                      <Badge variant="neutral" className="text-[10px]">{tc("assignedSrsBadge")}</Badge>
                    )}
                  </div>
                  <h3 className="text-sm font-bold text-fg line-clamp-1">{a.title}</h3>
                  <p className="text-xs text-fg-muted">
                    {tc("assignedDue", { date: new Date(a.deadline).toLocaleDateString() })}
                    {a.score_percent != null ? ` · ${a.score_percent}%` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/vocabulary/runner?assignmentId=${encodeURIComponent(a.id)}`} className="flex-1">
                    <Button
                      size="sm"
                      variant={a.vocabulary_activity === "runner" ? "primary" : "outline"}
                      className="w-full"
                      data-testid={`assigned-play-runner-${a.id}`}
                    >
                      <Gamepad2 className="mr-1.5 h-3.5 w-3.5" />
                      {tc("playRunner")}
                    </Button>
                  </Link>
                  <Link href={`/vocabulary/assignment/${encodeURIComponent(a.id)}`}>
                    <Button size="sm" variant={a.vocabulary_activity === "runner" ? "outline" : "primary"}>
                      {tc("assignedOpen")}
                    </Button>
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Exam Track Tabs: All / IELTS / Multilevel / SAT / My Saved Words */}
      <div className="space-y-4">
        <div role="tablist" aria-label={tc("trackFilterLabel")} className="flex flex-wrap items-center gap-2 border-b border-border pb-3">
          {TRACK_TABS.map((tab) => {
            const active = selectedTrack === tab.id;
            const savedCount = tab.id === "saved" ? (srsStats?.totalWeakWords ?? 0) : 0;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`vocab-track-tab-${tab.id}`}
                onClick={() => setSelectedTrack(tab.id)}
                className={`inline-flex min-h-10 items-center gap-1.5 rounded-control px-4 text-sm font-semibold transition-colors ${
                  active
                    ? "bg-brand text-brand-fg shadow-xs"
                    : "bg-bg-subtle text-fg-muted hover:text-fg"
                }`}
              >
                <span>{tc(tab.labelKey)}</span>
                {tab.id === "saved" && savedCount > 0 && (
                  <span className="rounded-full bg-surface/25 px-1.5 py-0.2 text-xs tabular-nums">
                    {savedCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Filters and Search Bar (hidden when viewing My Saved Words tab) */}
        {selectedTrack !== "saved" && (
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
            {/* Level Pills */}
            <div role="group" aria-label={tc("levelFilter")} className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              {LEVELS.map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  aria-pressed={selectedLevel === lvl}
                  onClick={() => setSelectedLevel(lvl)}
                  className={`min-h-11 rounded-control px-3.5 text-sm font-semibold whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-brand ${
                    selectedLevel === lvl
                      ? "bg-brand text-brand-fg"
                      : "bg-bg-subtle text-fg-muted hover:bg-bg-subtle/80 hover:text-fg"
                  }`}
                >
                  {lvl === ALL_LEVELS ? tc("levelAll") : lvl}
                </button>
              ))}
            </div>

            {/* Search */}
            <div className="relative w-full min-w-[220px] sm:w-64 sm:shrink-0">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-fg-muted" aria-hidden />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={tc("searchPlaceholder")}
                aria-label={tc("searchLabel")}
                type="search"
                className="min-h-11 pl-9 text-sm bg-surface"
              />
            </div>
          </div>
        )}
      </div>

      {/* Loading & Error States */}
      {isLoading && (
        <div
          className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6"
          role="status"
          aria-label={tc("loading")}
          data-testid="vocab-catalog-skeleton"
        >
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <div
              key={n}
              className="flex flex-col justify-between space-y-5 rounded-card border border-border bg-surface p-5 sm:p-6"
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <Skeleton className="h-5 w-16 rounded-full" />
                  <Skeleton className="h-4 w-14" />
                </div>
                <div className="space-y-2">
                  <Skeleton className="h-5 w-3/4" />
                  <Skeleton className="h-3.5 w-full" />
                  <Skeleton className="h-3.5 w-2/3" />
                </div>
              </div>
              <div className="flex items-center gap-2 pt-2 border-t border-border/60">
                <Skeleton className="h-9 flex-1 rounded-field" />
                <Skeleton className="h-9 w-24 rounded-field" />
              </div>
            </div>
          ))}
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl bg-danger/10 p-4 text-sm text-danger border border-danger/20">
          {errorMsg}
        </div>
      )}

      {/* My Saved Words Panel */}
      {!isLoading && !errorMsg && selectedTrack === "saved" && (
        <section className="rounded-card border border-border bg-surface p-6 space-y-5" data-testid="vocab-saved-words-panel">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-4">
            <div>
              <h2 className="text-lg font-bold text-fg">{tc("savedWordsTitle")}</h2>
              <p className="text-sm text-fg-muted mt-0.5">{tc("savedWordsDesc")}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Link href="/vocabulary/runner?mode=missed">
                <Button disabled={!srsStats || (srsStats.weakWords?.length ?? 0) === 0} data-testid="saved-play-runner-btn">
                  <Gamepad2 className="mr-2 h-4 w-4" />
                  {tc("playMissedRunner")}
                </Button>
              </Link>
              <Link href="/vocabulary/srs">
                <Button variant="outline">
                  <Sparkles className="mr-2 h-4 w-4" />
                  {tc("practiceInSrs")}
                </Button>
              </Link>
            </div>
          </div>

          {!srsStats || srsStats.weakWords.length === 0 ? (
            <p className="py-8 text-center text-sm text-fg-muted">{tc("savedWordsEmpty")}</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {srsStats.weakWords.slice(0, 30).map((w) => (
                <div key={w.id} className="flex items-center justify-between gap-2 rounded-xl border border-border bg-bg-subtle/40 px-3.5 py-2.5 text-sm">
                  <div className="min-w-0">
                    <p className="font-semibold text-fg truncate">{w.english}</p>
                    <p className="text-xs text-fg-muted truncate">{w.uzbek}</p>
                  </div>
                  {w.isMastered ? (
                    <Badge variant="success" className="shrink-0 text-[10px]">{t("srs.mastered")}</Badge>
                  ) : (
                    <Badge variant="warning" className="shrink-0 text-[10px]">{t("srs.learning")}</Badge>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Sets Grid */}
      {!isLoading && !errorMsg && selectedTrack !== "saved" && (
        <>
          {filteredSets.length === 0 ? (
            <div className="space-y-3 rounded-card border border-dashed border-border p-12 text-center text-fg-muted">
              <BookOpen className="h-10 w-10 text-fg-muted/60 mx-auto" />
              <h3 className="text-base font-semibold text-fg">{tc("emptyTitle")}</h3>
              <p className="text-xs text-fg-muted max-w-sm mx-auto">
                {sets.length === 0 ? tc("emptyNone") : tc("emptyBody")}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {filteredSets.map((s) => {
                const hasScore = s.userBestPercentage !== null && s.userBestPercentage !== undefined;
                const trackKey = (s.examTrack ?? s.track ?? "").toLowerCase();
                const trackBadge =
                  trackKey === "ielts"
                    ? tc("examTrackBadgeIelts")
                    : trackKey === "multilevel"
                      ? tc("examTrackBadgeMultilevel")
                      : trackKey === "sat"
                        ? tc("examTrackBadgeSat")
                        : trackKey === "general" || trackKey === "general_english"
                          ? tc("examTrackBadgeGeneral")
                          : null;
                const masteredCount = s.masteredCount ?? 0;
                const masteredPct =
                  s.masteredPercent ??
                  (s.wordCount > 0 ? Math.round((masteredCount / s.wordCount) * 100) : 0);
                const dueCount = s.dueCount ?? 0;
                const weakCount = s.weakCount ?? 0;
                return (
                  <div
                    key={s.id}
                    className="group flex flex-col justify-between space-y-5 rounded-card border border-border bg-surface p-5 transition-colors duration-base hover:border-brand/40 sm:p-6"
                  >
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge className="bg-brand/10 text-brand-subtle-fg border border-brand/20 font-mono text-xs">
                            {s.level}
                          </Badge>
                          {trackBadge && (
                            <Badge variant="neutral" className="text-[11px] font-semibold">
                              {trackBadge}
                            </Badge>
                          )}
                        </div>
                        <span className="text-xs text-fg-muted font-mono">
                          {t("words", { count: s.wordCount })}
                        </span>
                      </div>

                      <div>
                        <h3 className="text-lg font-semibold text-fg line-clamp-1">
                          {s.title}
                        </h3>
                        {s.description && (
                          <p className="text-xs text-fg-muted mt-1 line-clamp-2 leading-relaxed">
                            {s.description}
                          </p>
                        )}
                      </div>

                      {/* Deck Mastery Progress Bar */}
                      <div className="space-y-1.5" data-testid={`set-mastery-${s.id}`}>
                        <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-fg-muted">
                          <span>
                            {tc("deckMastery", {
                              percent: Math.round(masteredPct),
                              mastered: masteredCount,
                              total: s.wordCount,
                            })}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {dueCount > 0 && (
                              <span className="rounded-full bg-brand-subtle px-1.5 py-0.5 text-[10px] font-semibold text-brand-subtle-fg tabular-nums">
                                {tc("deckDueBadge", { count: dueCount })}
                              </span>
                            )}
                            {weakCount > 0 && (
                              <span className="rounded-full bg-warning-bg px-1.5 py-0.5 text-[10px] font-semibold text-warning tabular-nums">
                                {tc("deckWeakBadge", { count: weakCount })}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-bg-subtle">
                          <div
                            className="h-full rounded-full bg-brand transition-all duration-base"
                            style={{ width: `${Math.min(100, Math.max(0, masteredPct))}%` }}
                          />
                        </div>
                      </div>

                      {s.groupName && (
                        <div className="inline-flex items-center gap-1.5 text-[11px] text-fg-muted bg-bg-subtle/50 px-2.5 py-1 rounded-md">
                          <Layers className="h-3 w-3" />
                          <span>{tc("group", { name: s.groupName })}</span>
                        </div>
                      )}
                    </div>

                    <div className="space-y-3 border-t border-border pt-4">
                      {hasScore ? (
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-fg-muted">{tc("bestScore")}</span>
                          <span className="font-bold text-brand">
                            {s.userBestPercentage}%
                          </span>
                        </div>
                      ) : (
                        <div className="text-xs text-fg-muted">
                          {userRole === "student" ? tc("notTakenPoints") : tc("notTaken")}
                        </div>
                      )}

                      <div className="flex flex-col gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link href={`/vocabulary/${s.id}`} className="min-w-fit flex-1">
                            <Button className="min-h-10 w-full bg-brand text-brand-fg font-medium whitespace-nowrap hover:bg-brand-hover">
                              <Play className="mr-1.5 h-4 w-4 shrink-0" />
                              <span>{tc("startPractice")}</span>
                            </Button>
                          </Link>

                          <Link
                            href={`/vocabulary/srs?setId=${encodeURIComponent(s.id)}&queue=deck&start=1`}
                            className="shrink-0"
                          >
                            <Button
                              type="button"
                              variant="outline"
                              className="min-h-10 border-border text-fg whitespace-nowrap hover:border-brand/40"
                              data-testid={`set-flashcards-${s.id}`}
                            >
                              <Sparkles className="mr-1.5 h-4 w-4 shrink-0 text-brand" />
                              <span>{tc("deckFlashcards")}</span>
                            </Button>
                          </Link>

                          <Link href={`/vocabulary/runner?setId=${encodeURIComponent(s.id)}`} className="shrink-0">
                            <Button
                              type="button"
                              variant="outline"
                              className="min-h-10 border-border text-fg whitespace-nowrap hover:border-brand/40"
                              data-testid={`set-play-runner-${s.id}`}
                            >
                              <Gamepad2 className="mr-1.5 h-4 w-4 shrink-0 text-brand" />
                              <span>{tc("playRunner")}</span>
                            </Button>
                          </Link>
                        </div>

                        {isTeacherOrAdmin && (
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            {s.canEdit && (
                              <Button type="button" variant="outline" size="sm" onClick={() => setEditSetId(s.id)}>
                                {te("edit")}
                              </Button>
                            )}
                            <Button
                              type="button"
                              variant="outline"
                              size="icon"
                              onClick={() => setBattleSetId(s.id)}
                              title={tc("battleForSet")}
                              aria-label={tc("battleForSet")}
                            >
                              <Zap className="h-4 w-4" />
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="icon"
                              onClick={() => setReportSetId(s.id)}
                              className="border-border text-fg hover:bg-bg-subtle"
                              title={tc("groupReport")}
                              aria-label={tc("groupReport")}
                            >
                              <FileSpreadsheet className="h-4 w-4 text-brand" />
                            </Button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {userRole === "student" && <VocabularyHistory />}

      {/* Teacher Vocabulary Builder Modal */}
      {isBuilderOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
          <div className="w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden rounded-2xl">
            <VocabularyBuilder
              onSuccess={() => {
                setIsBuilderOpen(false);
                fetchData();
              }}
              onCancel={() => setIsBuilderOpen(false)}
            />
          </div>
        </div>
      )}

      {editSetId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
          <div className="w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden rounded-2xl bg-surface">
            {editable.isPending && <p className="p-4" role="status">{te("loading")}</p>}
            {editable.isError && <p className="p-4" role="alert">{te("failed")} <Button onClick={() => setEditSetId("")}>{te("cancel")}</Button></p>}
            {editable.data && !editable.isError && <VocabularyBuilder key={editSetId} collection={editable.data}
              onSuccess={() => { setEditSetId(""); void fetchData(); }} onCancel={() => setEditSetId("")} />}
          </div>
        </div>
      )}

      {/* Live Vocab Battle Host Modal */}
      {battleSetId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-3 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-4xl my-auto">
            <VocabBattleHost
              setId={battleSetId}
              onClose={() => setBattleSetId(null)}
            />
          </div>
        </div>
      )}

      {/* Live Vocab Battle Player Modal */}
      {isPlayerBattleOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-3 sm:p-4 overflow-hidden">
          <div className="w-full max-w-3xl my-auto">
            <VocabBattlePlayer
              onClose={() => setIsPlayerBattleOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Teacher Group Report Modal */}
      {reportSetId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 overflow-y-auto">
          <div className="w-full max-w-4xl my-8">
            <VocabularyGroupReport
              setId={reportSetId}
              onClose={() => setReportSetId(null)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
