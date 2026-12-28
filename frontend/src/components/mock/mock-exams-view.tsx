"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import {
  Award,
  BarChart3,
  BookOpenCheck,
  BookOpenText,
  Calculator,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Eye,
  FileQuestion,
  GraduationCap,
  Headphones,
  Layers,
  Lock,
  Mic,
  PenLine,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ShoppingCart,
  Trash2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Link, useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button-variants";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/feedback";
import { PageHeader } from "@/components/app/page-header";
import { AnimatePresence, m } from "motion/react";
import { MOTION_DURATION, MOTION_EASE, SharedTabPill, StaggerGroup, StaggerItem } from "@/components/motion";
import {
  useConfirmMockPurchase,
  useDeleteMockExam,
  useMockAttempts,
  useMockExams,
  useMyMockAttempts,
  useMockPurchases,
  usePurchaseMock,
  useStartMock,
} from "@/hooks/use-mock";
import type {
  ExamSimulatorMode,
  MockAttemptMode,
  MockAttemptSummary,
  MockExamListItem,
  MockPracticeSkill,
  MockSkill,
} from "@/lib/types";
import { ExamLauncherModal } from "./exam-launcher-modal";
import { ExamResumeModal } from "./exam-resume-modal";
import { LiveExamRoomPanel } from "@/components/teacher/live-exam-room-panel";
import { useMe } from "@/hooks/use-me";
import { useStudentProgramScope, type ExamProgram } from "@/hooks/use-exam-programs";
import { SectionStartDialog, type PracticeChoice } from "./section-start-dialog";
import { primeMicrophonePermission } from "@/lib/microphone";
import { cn, formatMoney, formatPhone } from "@/lib/utils";
import { MultilevelReadiness } from "./multilevel-student-ui";
import { availablePracticeSkills } from "@/lib/mock-practice";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import type { GeStoredExam } from "@/lib/general-english-checker";
import {
  examProgress,
  formatFirstAttemptScore,
  matchesProgressFilter,
  resolveFirstAttempt,
  type ExamProgress,
  type ProgressFilter,
} from "@/lib/exam-progress";

export type MockTrack = "ielts" | "multilevel" | "sat" | "general_english";

const TRACKS: ReadonlyArray<{
  id: MockTrack;
  icon: typeof GraduationCap;
  labelKey: "ieltsName" | "multilevelName" | "satName" | "generalEnglishName";
  supportsLevelFilter: boolean;
}> = [
  { id: "ielts", icon: GraduationCap, labelKey: "ieltsName", supportsLevelFilter: false },
  { id: "multilevel", icon: Layers, labelKey: "multilevelName", supportsLevelFilter: true },
  { id: "sat", icon: Calculator, labelKey: "satName", supportsLevelFilter: false },
  { id: "general_english", icon: BookOpenCheck, labelKey: "generalEnglishName", supportsLevelFilter: true },
];

const SKILL_ICON: Record<MockSkill, typeof Headphones> = {
  listening: Headphones,
  reading: BookOpenText,
  writing: PenLine,
  speaking: Mic,
  rw_module_1: BookOpenText,
  rw_module_2: BookOpenText,
  math_module_1: Calculator,
  math_module_2: Calculator,
};

const LEVELS = ["all", "A1", "A2", "B1", "B2", "C1"] as const;
type LevelFilter = (typeof LEVELS)[number];
const CEFR_RANK: Record<Exclude<LevelFilter, "all">, number> = {
  A1: 1,
  A2: 2,
  B1: 3,
  B2: 4,
  C1: 5,
};

type StaffTab = "exams" | "live" | "grading" | "purchases";

const PROGRESS_FILTERS: ReadonlyArray<{
  id: ProgressFilter;
  key: "statusAll" | "statusNotStarted" | "statusInProgress" | "statusDone";
}> = [
  { id: "all", key: "statusAll" },
  { id: "not_started", key: "statusNotStarted" },
  { id: "in_progress", key: "statusInProgress" },
  { id: "done", key: "statusDone" },
];

const EMPTY_ATTEMPTS: MockAttemptSummary[] = [];

export function parseTrackParam(raw: string | null | undefined): MockTrack | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "ielts") return "ielts";
  if (normalized === "multilevel" || normalized === "cefr") return "multilevel";
  if (normalized === "sat" || normalized === "digital_sat") return "sat";
  if (normalized === "general_english" || normalized === "general-english" || normalized === "ge") {
    return "general_english";
  }
  return null;
}

function trackFromProgram(program: ExamProgram | undefined): MockTrack {
  if (program === "MULTILEVEL") return "multilevel";
  if (program === "SAT") return "sat";
  return "ielts";
}

export function matchesCefrLevel(
  levelText: string | null | undefined,
  title: string,
  target: Exclude<LevelFilter, "all">,
): boolean {
  const targetRank = CEFR_RANK[target];
  const combined = `${levelText ?? ""} ${title}`.toUpperCase();
  const rangeMatch = combined.match(/\b(A1|A2|B1|B2|C1)\s*[-–—]\s*(A1|A2|B1|B2|C1)\b/);
  if (rangeMatch) {
    const lo = CEFR_RANK[rangeMatch[1] as Exclude<LevelFilter, "all">];
    const hi = CEFR_RANK[rangeMatch[2] as Exclude<LevelFilter, "all">];
    if (lo <= hi && targetRank >= lo && targetRank <= hi) return true;
  }
  return new RegExp(`\\b${target}\\b`).test(combined);
}

function syncTrackQueryParam(track: MockTrack) {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get("track") === track) return;
    url.searchParams.set("track", track);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // Ignore history errors in restricted test or sandboxed environments.
  }
}

export function MockExamsView() {
  const t = useTranslations("mock");
  const tCat = useTranslations("mock.catalog");
  const tTrack = useTranslations("examTrack");
  const tGe = useTranslations("generalEnglish");
  const tc = useTranslations("common");
  const searchParams = useSearchParams();
  const urlTrack = parseTrackParam(searchParams?.get("track"));
  const urlTab = searchParams?.get("tab");
  const urlLiveExamId = searchParams?.get("examId");

  const { data: me } = useMe();
  const role = me?.user.role;
  const isStaff = role === "teacher" || role === "admin" || role === "super_admin";
  const isOffice = role === "admin" || role === "super_admin";
  const isStudent = role === "student";
  const scope = useStudentProgramScope();

  const [activeTrack, setActiveTrack] = React.useState<MockTrack>(() => urlTrack ?? "ielts");
  const userPickedTrackRef = React.useRef<boolean>(urlTrack !== null);

  // Sync if URL query param changes externally (e.g. navbar link or browser navigation).
  React.useEffect(() => {
    if (urlTrack && urlTrack !== activeTrack) {
      userPickedTrackRef.current = true;
      setActiveTrack(urlTrack);
    }
  }, [urlTrack, activeTrack]);

  // Default to the student's active program on initial load only when no ?track= param is set.
  React.useEffect(() => {
    if (userPickedTrackRef.current || urlTrack || !isStudent || !scope.program) return;
    const preferred = trackFromProgram(scope.program);
    setActiveTrack(preferred);
  }, [isStudent, scope.program, urlTrack]);

  // Remember filter state cleanly per track.
  const [levelByTrack, setLevelByTrack] = React.useState<Record<MockTrack, LevelFilter>>({
    ielts: "all",
    multilevel: "all",
    sat: "all",
    general_english: "all",
  });
  const [progressByTrack, setProgressByTrack] = React.useState<Record<MockTrack, ProgressFilter>>({
    ielts: "all",
    multilevel: "all",
    sat: "all",
    general_english: "all",
  });
  const [staffTab, setStaffTab] = React.useState<StaffTab>(() =>
    urlTab === "live" || urlTab === "grading" || urlTab === "purchases" ? urlTab : "exams",
  );
  const [livePreselectExamId, setLivePreselectExamId] = React.useState<string | null>(() =>
    urlLiveExamId ? urlLiveExamId.trim() || null : null,
  );
  const [liveOpenSignal, setLiveOpenSignal] = React.useState<number>(() =>
    urlTab === "live" && urlLiveExamId ? 1 : 0,
  );

  React.useEffect(() => {
    if (!isStaff) return;
    if (urlTab === "live") {
      setStaffTab("live");
      if (urlLiveExamId && urlLiveExamId.trim()) {
        setLivePreselectExamId(urlLiveExamId.trim());
        setLiveOpenSignal((n) => n + 1);
      }
    }
  }, [isStaff, urlTab, urlLiveExamId]);

  const handleCreateLiveRoom = React.useCallback((examId: string) => {
    setLivePreselectExamId(examId);
    setLiveOpenSignal((n) => n + 1);
    setStaffTab("live");
  }, []);

  const handleSelectTrack = React.useCallback((next: MockTrack) => {
    userPickedTrackRef.current = true;
    setActiveTrack(next);
    syncTrackQueryParam(next);
  }, []);

  const levelFilter = levelByTrack[activeTrack];
  const progressFilter = progressByTrack[activeTrack];

  const setLevelFilter = React.useCallback(
    (lvl: LevelFilter) => {
      setLevelByTrack((prev) => (prev[activeTrack] === lvl ? prev : { ...prev, [activeTrack]: lvl }));
    },
    [activeTrack],
  );

  const setProgressFilter = React.useCallback(
    (pf: ProgressFilter) => {
      setProgressByTrack((prev) => (prev[activeTrack] === pf ? prev : { ...prev, [activeTrack]: pf }));
    },
    [activeTrack],
  );

  const resetActiveFilters = React.useCallback(() => {
    setLevelByTrack((prev) => ({ ...prev, [activeTrack]: "all" }));
    setProgressByTrack((prev) => ({ ...prev, [activeTrack]: "all" }));
  }, [activeTrack]);

  // Parallel, non-blocking fetches across all 4 tracks (zero waterfall on tab switches).
  const examsQ = useMockExams(undefined, undefined, { acrossPrograms: true });
  const geExamsQ = useQuery({
    queryKey: ["general-english", "exams", isStaff ? "staff" : "student"],
    queryFn: async () => {
      const res = await api.get<{ exams: GeStoredExam[] }>("/general-english/exams");
      const list = Array.isArray(res?.exams) ? res.exams : [];
      return isStaff ? list : list.filter((e) => e.isPublished);
    },
    staleTime: 60_000,
  });
  const attemptsQ = useMyMockAttempts(undefined, true);
  const purchase = usePurchaseMock();
  const deleteExam = useDeleteMockExam();
  const start = useStartMock();
  const router = useRouter();

  const onStart = React.useCallback(
    (
      examId: string,
      mode: MockAttemptMode,
      skills?: MockPracticeSkill[],
      simulatorMode?: ExamSimulatorMode,
      practice?: PracticeChoice,
    ) => {
      start.mutate(
        {
          examId,
          mode,
          ...(skills && skills.length > 0 ? { skills } : { flow: "full_test" }),
          ...(practice ?? {}),
        },
        {
          onSuccess: (res) =>
            router.push(
              `/mock/attempt/${res.attemptId}${simulatorMode ? `?simulator=${simulatorMode}` : ""}`,
            ),
          onError: (e) => toast.error(e instanceof Error ? e.message : tc("unknownError")),
        },
      );
    },
    [start, router, tc],
  );

  const onBuy = React.useCallback(
    (id: string) => {
      purchase.mutate(id, {
        onSuccess: () => toast.success(t("requestSent")),
        onError: () => toast.error(tc("unknownError")),
      });
    },
    [purchase, t, tc],
  );

  const onDeleteExam = React.useCallback(
    async (id: string) => {
      await deleteExam.mutateAsync(id);
    },
    [deleteExam],
  );

  // Partition mock exams by track once in O(N) when catalog changes.
  const examsByTrack = React.useMemo(() => {
    const ielts: MockExamListItem[] = [];
    const multilevel: MockExamListItem[] = [];
    const sat: MockExamListItem[] = [];
    for (const exam of examsQ.data ?? []) {
      if (exam.type === "multilevel") multilevel.push(exam);
      else if (exam.type === "sat") sat.push(exam);
      else ielts.push(exam);
    }
    return { ielts, multilevel, sat };
  }, [examsQ.data]);

  // Promote IELTS Entry Exam (Fundamental -> IELTS) prominently at the top of General English.
  const geExams = React.useMemo(() => {
    const list = geExamsQ.data ?? [];
    if (list.length <= 1) return list;
    return [...list].sort((a, b) => {
      const aEntry = a.examSubtype === "ielts_entry_exam" ? 0 : 1;
      const bEntry = b.examSubtype === "ielts_entry_exam" ? 0 : 1;
      return aEntry - bEntry;
    });
  }, [geExamsQ.data]);

  const trackCounts = React.useMemo<Record<MockTrack, number | null>>(
    () => ({
      ielts: examsQ.isPending ? null : examsByTrack.ielts.length,
      multilevel: examsQ.isPending ? null : examsByTrack.multilevel.length,
      sat: examsQ.isPending ? null : examsByTrack.sat.length,
      general_english: geExamsQ.isPending ? null : geExams.length,
    }),
    [examsQ.isPending, examsByTrack, geExamsQ.isPending, geExams.length],
  );

  // Pre-group attempts by examId once so cards avoid O(N*M) filtering on render.
  const myAttempts = attemptsQ.data;
  const attemptsByExamId = React.useMemo(() => {
    const map = new Map<string, MockAttemptSummary[]>();
    if (!myAttempts) return map;
    for (const att of myAttempts) {
      const bucket = map.get(att.examId);
      if (bucket) bucket.push(att);
      else map.set(att.examId, [att]);
    }
    return map;
  }, [myAttempts]);

  const activeMockExams = React.useMemo(() => {
    if (activeTrack === "general_english") return [] as MockExamListItem[];
    return examsByTrack[activeTrack];
  }, [activeTrack, examsByTrack]);

  // Apply CEFR level filter only on Multi-Level (CEFR) & General English.
  const levelFilteredMockExams = React.useMemo(() => {
    if (activeTrack !== "multilevel" || levelFilter === "all") return activeMockExams;
    return activeMockExams.filter((e) => matchesCefrLevel(e.level || e.practiceLevel, e.title, levelFilter));
  }, [activeTrack, activeMockExams, levelFilter]);

  const displayedGeExams = React.useMemo(() => {
    if (activeTrack !== "general_english" || levelFilter === "all") return geExams;
    return geExams.filter((ge) => matchesCefrLevel(ge.targetLevel, ge.title, levelFilter));
  }, [activeTrack, geExams, levelFilter]);

  // Student progress chips for the currently selected mock track.
  const progressById = React.useMemo(() => {
    const map = new Map<string, ExamProgress>();
    if (!isStudent || !myAttempts || activeTrack === "general_english") return map;
    for (const e of levelFilteredMockExams) {
      map.set(e.id, examProgress(attemptsByExamId.get(e.id) ?? EMPTY_ATTEMPTS, e.id));
    }
    return map;
  }, [isStudent, myAttempts, activeTrack, levelFilteredMockExams, attemptsByExamId]);

  const showProgress =
    isStudent &&
    activeTrack !== "general_english" &&
    !!myAttempts &&
    myAttempts.length > 0 &&
    levelFilteredMockExams.length > 0;

  const progressCounts = React.useMemo(() => {
    const counts: Record<ProgressFilter, number> = { all: 0, not_started: 0, in_progress: 0, done: 0 };
    for (const p of progressById.values()) {
      counts.all += 1;
      for (const f of ["not_started", "in_progress", "done"] as const) {
        if (matchesProgressFilter(p, f)) counts[f] += 1;
      }
    }
    return counts;
  }, [progressById]);

  const displayedMockExams = React.useMemo(() => {
    if (!showProgress || progressFilter === "all") return levelFilteredMockExams;
    return levelFilteredMockExams.filter((e) =>
      matchesProgressFilter(progressById.get(e.id) ?? "not_started", progressFilter),
    );
  }, [levelFilteredMockExams, progressById, progressFilter, showProgress]);

  const showLevelFilter =
    staffTab === "exams" && (activeTrack === "multilevel" || activeTrack === "general_english");

  const hasActiveFilter =
    (showLevelFilter && levelFilter !== "all") || (showProgress && progressFilter !== "all");

  const isGeneralEnglishTab = activeTrack === "general_english";
  const activeQueryError = isGeneralEnglishTab ? geExamsQ.isError : examsQ.isError;
  const activeQueryPending = isGeneralEnglishTab ? geExamsQ.isPending : examsQ.isPending;

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <PageHeader
        title={t("title")}
        description={t("subtitle")}
        actions={
          isStaff ? (
            <Link href="/exam-builder/new">
              <Button size="sm" className="min-h-[44px]">
                <Plus />
                {t("create")}
              </Button>
            </Link>
          ) : undefined
        }
      />

      {isStaff && (
        <Tabs value={staffTab} onValueChange={(v) => setStaffTab(v as StaffTab)}>
          <TabsList>
            <TabsTrigger panel={false} value="exams">{t("title")}</TabsTrigger>
            <TabsTrigger panel={false} value="live">{tCat("liveTab")}</TabsTrigger>
            <TabsTrigger panel={false} value="grading">{t("grading")}</TabsTrigger>
            {isOffice && <TabsTrigger panel={false} value="purchases">{t("purchases")}</TabsTrigger>}
          </TabsList>
        </Tabs>
      )}

      {staffTab === "exams" && (
        <div className="space-y-3">
          {/* Clean 4-tab track switcher: IELTS | Multi-Level (CEFR) | Digital SAT | General English */}
          <div
            role="tablist"
            aria-label={tCat("examTracksLabel")}
            data-testid="mock-track-switcher"
            className="grid grid-cols-2 gap-1.5 rounded-card border border-border bg-bg-subtle p-1.5 sm:inline-flex sm:flex-wrap sm:items-center sm:gap-1"
          >
            {TRACKS.map((track) => {
              const Icon = track.icon;
              const active = activeTrack === track.id;
              const count = trackCounts[track.id];
              return (
                <button
                  key={track.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`mock-track-tab-${track.id}`}
                  onClick={() => handleSelectTrack(track.id)}
                  className={cn(
                    "relative inline-flex min-h-11 items-center justify-center gap-2 rounded-field px-3.5 py-2 text-sm font-semibold transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-2 focus-visible:ring-offset-bg sm:min-h-10 sm:justify-start",
                    active ? "text-fg" : "text-fg-muted hover:text-fg",
                  )}
                >
                  {active ? (
                    <SharedTabPill
                      layoutId="mock-track-switcher-pill"
                      className="rounded-field border border-brand/25 bg-surface shadow-e1"
                    />
                  ) : null}
                  <Icon
                    className={cn("relative z-10 size-4 shrink-0", active ? "text-brand" : "text-fg-subtle")}
                    aria-hidden
                  />
                  <span className="relative z-10 truncate">{tTrack(track.labelKey)}</span>
                  <span
                    data-testid={`mock-track-count-${track.id}`}
                    className={cn(
                      "relative z-10 inline-flex min-w-6 items-center justify-center rounded-full px-1.5 py-0.5 text-xs font-semibold tabular-nums transition-colors duration-fast",
                      active
                        ? "bg-brand-subtle text-brand-subtle-fg"
                        : "bg-surface/80 text-fg-muted",
                    )}
                  >
                    {count === null ? "–" : count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Contextual secondary filter row: A1–C1 level pills (CEFR & General English only) + student progress pills */}
          {(showLevelFilter || showProgress) && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              {showLevelFilter && (
                <div
                  role="group"
                  aria-label={tCat("levelFilter")}
                  data-testid="mock-level-filter"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  <span className="mr-1 text-sm font-medium text-fg-muted">{tCat("level")}</span>
                  {LEVELS.map((lvl) => {
                    const selected = levelFilter === lvl;
                    return (
                      <button
                        key={lvl}
                        type="button"
                        aria-pressed={selected}
                        data-testid={`mock-level-pill-${lvl}`}
                        onClick={() => setLevelFilter(lvl)}
                        className={cn(
                          "min-h-10 rounded-full border px-3.5 text-sm font-medium transition-colors duration-fast active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-2 focus-visible:ring-offset-bg max-sm:min-h-11",
                          selected
                            ? "border-brand bg-brand text-brand-fg shadow-e1"
                            : "border-border bg-surface text-fg-muted hover:border-brand/40 hover:text-fg",
                        )}
                      >
                        {lvl === "all" ? tc("all") : lvl}
                      </button>
                    );
                  })}
                </div>
              )}

              {showProgress && (
                <div
                  role="group"
                  aria-label={tCat("statusFilter")}
                  data-testid="mock-progress-filter"
                  className="flex flex-wrap gap-1.5"
                >
                  {PROGRESS_FILTERS.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      aria-pressed={progressFilter === f.id}
                      onClick={() => setProgressFilter(f.id)}
                      className={cn(
                        "min-h-10 shrink-0 rounded-full border px-3.5 text-sm font-medium tabular-nums transition-colors duration-fast active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-2 focus-visible:ring-offset-bg max-sm:min-h-11",
                        progressFilter === f.id
                          ? "border-fg bg-fg text-bg"
                          : "border-border bg-surface text-fg-muted hover:border-border-strong hover:text-fg",
                      )}
                    >
                      {tCat(f.key, { count: progressCounts[f.id] })}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {staffTab === "live" && isStaff ? (
        <LiveExamRoomPanel
          preselectExamId={livePreselectExamId}
          openCreateSignal={liveOpenSignal}
        />
      ) : staffTab === "grading" && isStaff ? (
        <GradingPanel />
      ) : staffTab === "purchases" && isOffice ? (
        <PurchasesPanel />
      ) : activeQueryError ? (
        <ErrorState
          title={tc("error")}
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => (isGeneralEnglishTab ? geExamsQ.refetch() : examsQ.refetch())}
            >
              {tc("retry")}
            </Button>
          }
        />
      ) : activeQueryPending ? (
        <div
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
          aria-busy="true"
          data-testid="mock-loading-grid"
        >
          {Array.from({ length: 3 }).map((_, i) => (
            <ExamCardSkeleton key={i} />
          ))}
        </div>
      ) : (
        <AnimatePresence mode="wait" initial={false}>
          <m.div
            key={`${activeTrack}-${levelFilter}-${progressFilter}`}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE.out }}
          >
            {isGeneralEnglishTab ? (
              displayedGeExams.length === 0 ? (
                <EmptyState
                  icon={BookOpenCheck}
                  title={hasActiveFilter ? tCat("noMatch") : tCat("noGeneralEnglish")}
                  action={
                    hasActiveFilter ? (
                      <Button variant="outline" size="sm" onClick={resetActiveFilters}>
                        <RotateCcw className="size-3.5" aria-hidden />
                        {tCat("resetFilters")}
                      </Button>
                    ) : undefined
                  }
                />
              ) : (
                <div role="tabpanel" data-testid="mock-ge-exams-grid">
                  <StaggerGroup
                    immediate
                    stagger={0.035}
                    className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
                  >
                    {displayedGeExams.map((ge) => (
                      <StaggerItem key={ge.id} className="h-full">
                        <GeneralEnglishExamCard
                          exam={ge}
                          isStaff={isStaff}
                          onCreateLiveRoom={handleCreateLiveRoom}
                        />
                      </StaggerItem>
                    ))}
                  </StaggerGroup>
                </div>
              )
            ) : displayedMockExams.length === 0 ? (
              <EmptyState
                icon={ClipboardCheck}
                title={hasActiveFilter ? tCat("noMatch") : t("noExams")}
                action={
                  hasActiveFilter ? (
                    <Button variant="outline" size="sm" onClick={resetActiveFilters}>
                      <RotateCcw className="size-3.5" aria-hidden />
                      {tCat("resetFilters")}
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <div role="tabpanel" data-testid={`mock-exams-grid-${activeTrack}`}>
                <StaggerGroup
                  immediate
                  stagger={0.035}
                  className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
                >
                  {displayedMockExams.map((e) => (
                    <StaggerItem key={e.id} className="h-full">
                      <MockExamCard
                        exam={e}
                        isStaff={isStaff}
                        canDelete={role === "super_admin"}
                        isStudent={isStudent}
                        attempts={attemptsByExamId.get(e.id) ?? EMPTY_ATTEMPTS}
                        progress={progressById.get(e.id)}
                        buying={purchase.isPending && purchase.variables === e.id}
                        starting={start.isPending}
                        onBuy={onBuy}
                        onStart={onStart}
                        onDelete={onDeleteExam}
                      />
                    </StaggerItem>
                  ))}
                </StaggerGroup>
              </div>
            )}
          </m.div>
        </AnimatePresence>
      )}
    </div>
  );
}

function ExamCardSkeleton() {
  return (
    <Card className="flex h-[296px] flex-col justify-between rounded-card border border-border bg-surface p-5">
      <div className="space-y-3.5">
        <div className="flex items-center gap-2">
          <div className="bw-shimmer h-6 w-20 rounded-full" />
          <div className="bw-shimmer h-6 w-24 rounded-full" />
        </div>
        <div className="space-y-2">
          <div className="bw-shimmer h-5 w-4/5 rounded-chip" />
          <div className="bw-shimmer h-4 w-3/5 rounded-chip" />
        </div>
        <div className="flex items-center gap-4">
          <div className="bw-shimmer h-4 w-20 rounded-chip" />
          <div className="bw-shimmer h-4 w-24 rounded-chip" />
        </div>
        <div className="grid grid-cols-2 gap-2 border-t border-border pt-3.5">
          <div className="bw-shimmer h-9 rounded-control" />
          <div className="bw-shimmer h-9 rounded-control" />
        </div>
      </div>
      <div className="bw-shimmer mt-4 h-11 w-full rounded-control" />
    </Card>
  );
}

const GeneralEnglishExamCard = React.memo(function GeneralEnglishExamCard({
  exam,
  isStaff,
  onCreateLiveRoom,
}: {
  exam: GeStoredExam;
  isStaff: boolean;
  onCreateLiveRoom?: (examId: string) => void;
}) {
  const t = useTranslations("mock");
  const tCat = useTranslations("mock.catalog");
  const tGe = useTranslations("generalEnglish");
  const isEntry = exam.examSubtype === "ielts_entry_exam";
  const maxScore = exam.maxScores?.total ?? exam.counts.maxScore ?? null;
  const passingPercent = exam.passingScorePercent ?? 70;

  const partLabels = React.useMemo(() => {
    if (isEntry) {
      return [
        tGe("entryPartA"),
        tGe("entryPartB"),
        tGe("entryPartC"),
        tGe("entryPartD"),
      ];
    }
    return [tGe("partGrammar"), tGe("partReading"), tGe("partWritingShort")];
  }, [isEntry, tGe]);

  return (
    <Card
      interactive
      data-testid={`mock-ge-card-${exam.id}`}
      className={cn(
        "bw-card-interactive flex h-full flex-col justify-between rounded-card border bg-surface p-5",
        isEntry ? "border-brand/35" : "border-border",
      )}
    >
      <div className="space-y-3">
        {/* Badge header row aligned cleanly with MockExamCard */}
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="brand" size="sm">
            {isEntry ? tGe("entryExamBadge") : tGe("examBadge")}
          </Badge>
          {isEntry && (
            <Badge variant="info" size="sm">
              {tGe("entryPassingThreshold", { percent: passingPercent })}
            </Badge>
          )}
          <Badge variant="outline" size="sm">
            {exam.targetLevel || "A1–C1"}
          </Badge>
          {isStaff && (
            <Badge variant={exam.isPublished ? "success" : "warning"} size="sm">
              {exam.isPublished ? t("published") : t("draft")}
            </Badge>
          )}
        </div>

        {/* Title + concise description */}
        <div className="space-y-1.5">
          <h3 className="line-clamp-2 text-lg font-semibold tracking-tight text-fg" title={exam.title}>
            {exam.title}
          </h3>
          {exam.description && (
            <p className="line-clamp-2 text-sm leading-relaxed text-fg-muted">
              {exam.description}
            </p>
          )}
        </div>

        {/* Metadata strip */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-fg-muted tabular-nums">
          <span className="inline-flex items-center gap-1.5">
            <Clock className="size-4 shrink-0 text-fg-subtle" aria-hidden />
            {tGe("examDuration", { minutes: exam.durationMinutes || 45 })}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <FileQuestion className="size-4 shrink-0 text-fg-subtle" aria-hidden />
            {tGe("partQuestionsCount", { count: exam.counts.total })}
          </span>
          {isEntry && maxScore != null && (
            <span className="inline-flex items-center gap-1.5 font-medium text-fg">
              <Award className="size-4 shrink-0 text-brand" aria-hidden />
              {tCat("entryMaxScore", { score: maxScore })}
            </span>
          )}
          {exam.strictProctoring && (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-fg-muted">
              <ShieldCheck className="size-3.5 shrink-0 text-brand" aria-hidden />
              {tCat("strictProctoring")}
            </span>
          )}
        </div>

        {/* Exam structure chips (matches section grid visual weight) */}
        <div className="border-t border-border/80 pt-3">
          <div className={cn("grid gap-1.5", isEntry ? "grid-cols-2" : "grid-cols-1 sm:grid-cols-2")}>
            {partLabels.map((label) => (
              <span
                key={label}
                title={label}
                className="inline-flex min-w-0 items-center gap-1.5 rounded-chip border border-border bg-bg-subtle px-2.5 py-1.5 text-xs font-medium text-fg-muted"
              >
                <span className="truncate">{label}</span>
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Role-aware bottom CTA: staff host/control Live Rooms & inspect Results/Preview; students take exams */}
      <div className="mt-5">
        {isStaff ? (
          <div className="space-y-2">
            <Button
              type="button"
              variant="primary"
              data-testid={`mock-ge-live-room-${exam.id}`}
              onClick={() => onCreateLiveRoom?.(exam.id)}
              className="min-h-11 w-full justify-center gap-2"
            >
              <Radio className="size-4" aria-hidden />
              {tCat("createLiveRoom")}
            </Button>
            <div className="grid grid-cols-2 gap-2">
              <Link
                href={`/exam-builder/${encodeURIComponent(exam.id)}/entry-results`}
                data-testid={`mock-ge-results-${exam.id}`}
                className={cn(
                  buttonVariants({ variant: "outline", size: "sm" }),
                  "min-h-10 justify-center gap-1.5 text-xs",
                )}
              >
                <BarChart3 className="size-3.5 shrink-0" aria-hidden />
                {tCat("results")}
              </Link>
              <Link
                href={`/mock/general-english/${encodeURIComponent(exam.id)}?preview=1`}
                data-testid={`mock-ge-preview-${exam.id}`}
                className={cn(
                  buttonVariants({ variant: "outline", size: "sm" }),
                  "min-h-10 justify-center gap-1.5 text-xs",
                )}
              >
                <Eye className="size-3.5 shrink-0" aria-hidden />
                {tCat("preview")}
              </Link>
            </div>
          </div>
        ) : (
          <Link
            href={`/mock/general-english/${encodeURIComponent(exam.id)}`}
            data-testid={`mock-ge-start-${exam.id}`}
            className={cn(
              buttonVariants({ variant: "primary" }),
              "min-h-11 w-full justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-2 focus-visible:ring-offset-bg",
            )}
          >
            <Play className="size-4 fill-current" aria-hidden />
            {isEntry ? tCat("startEntryExam") : tGe("startProctoredExam")}
          </Link>
        )}
      </div>
    </Card>
  );
});

export interface MockExamCardProps {
  exam: MockExamListItem;
  isStaff: boolean;
  canDelete?: boolean;
  isStudent: boolean;
  attempts: MockAttemptSummary[];
  /** Student's own progress (from their attempts); undefined -> no chip. */
  progress?: ExamProgress;
  buying: boolean;
  starting?: boolean;
  onBuy: ((examId: string) => void) | (() => void);
  onStart?: (
    examId: string,
    mode: MockAttemptMode,
    skills?: MockPracticeSkill[],
    simulatorMode?: ExamSimulatorMode,
    practice?: PracticeChoice,
  ) => void;
  onDelete?: (examId: string) => Promise<unknown> | void;
}

export const MockExamCard = React.memo(function MockExamCard({
  exam,
  isStaff,
  canDelete = false,
  isStudent,
  attempts,
  progress,
  buying,
  starting = false,
  onBuy,
  onStart,
  onDelete,
}: MockExamCardProps) {
  const t = useTranslations("mock");
  const tCat = useTranslations("mock.catalog");
  const tc = useTranslations("common");
  const [launcherOpen, setLauncherOpen] = React.useState(false);
  const [resumeOpen, setResumeOpen] = React.useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const multilevel = exam.type === "multilevel";
  const isSat = exam.type === "sat";

  const examAttempts = React.useMemo(
    () => attempts.filter((attempt) => attempt.examId === exam.id),
    [attempts, exam.id],
  );
  const inProgress = React.useMemo(
    () => examAttempts.find((attempt) => attempt.status === "in_progress"),
    [examAttempts],
  );
  // The latest finished attempt of this exam: the card offers its result next to a new start.
  const lastDone = React.useMemo(
    () =>
      examAttempts
        .filter((attempt) => attempt.status === "completed" || attempt.status === "grading")
        .sort((x, y) => (y.submittedAt ?? y.startedAt).localeCompare(x.submittedAt ?? x.startedAt))[0],
    [examAttempts],
  );
  const firstAttempt = React.useMemo(
    () => (!isStaff ? resolveFirstAttempt(exam, attempts) : null),
    [isStaff, exam, attempts],
  );
  const firstAttemptScore = firstAttempt
    ? formatFirstAttemptScore(firstAttempt, {
        bandLabel: (band) => tCat("firstAttemptBand", { band }),
        belowB1Label: t("levelBelowB1"),
      })
    : null;

  const availableSkills: MockSkill[] = React.useMemo(() => {
    if (inProgress?.practiceScope?.skills && inProgress.practiceScope.skills.length > 0) {
      return inProgress.practiceScope.skills as MockSkill[];
    }
    if (exam.skills && exam.skills.length > 0) {
      return exam.skills;
    }
    return ["writing", "speaking"];
  }, [inProgress, exam.skills]);

  async function handleConfirmDelete() {
    if (!onDelete) return;
    setDeleting(true);
    try {
      await onDelete(exam.id);
      toast.success(tCat("deleted"));
      setConfirmDeleteOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tc("unknownError"));
    } finally {
      setDeleting(false);
    }
  }

  const levelTag = exam.level || (exam.profile === "practice" ? exam.practiceLevel : null);
  const familyLabel = isSat ? tCat("satFamily") : multilevel ? "Multi-Level" : "IELTS";
  // Per-section start (same as the launcher's "Single section": a timed section on its own).
  const practiceSkills = React.useMemo(() => availablePracticeSkills(exam), [exam]);
  const sectionStart =
    !isStaff && !inProgress && exam.access === "granted" && Boolean(onStart) && practiceSkills.length > 0;
  const [startingSkill, setStartingSkill] = React.useState<MockSkill | null>(null);
  const wasStartingRef = React.useRef(false);
  React.useEffect(() => {
    if (wasStartingRef.current && !starting) {
      setStartingSkill(null);
    }
    wasStartingRef.current = starting;
  }, [starting]);
  // A section button opens the start choice: the exam (official rules) or practice (a part, a timer).
  const [setupSkill, setSetupSkill] = React.useState<MockPracticeSkill | null>(null);

  const handleLauncherStart = React.useCallback(
    (
      mode: MockAttemptMode,
      skills?: MockPracticeSkill[],
      simulatorMode?: ExamSimulatorMode,
      practice?: PracticeChoice,
    ) => {
      onStart?.(exam.id, mode, skills, simulatorMode, practice);
    },
    [onStart, exam.id],
  );

  async function startSection(mode: MockAttemptMode, skills: MockPracticeSkill[], practice?: PracticeChoice) {
    if (!onStart) return;
    setStartingSkill(skills[0]);
    // Ask for the microphone before the exam goes full screen (Android shows no prompt over it).
    if (!isSat && skills.includes("speaking") && (await primeMicrophonePermission()) === "denied") {
      toast.warning(t("launcher.micDenied"));
    }
    try {
      sessionStorage.setItem("bw_simulator_mode", multilevel ? "dtm" : "cdi");
    } catch {
      // storage unavailable: the runner uses its default
    }
    onStart(exam.id, mode, skills, undefined, practice);
  }

  return (
    <Card
      interactive
      className="bw-card-interactive flex h-full flex-col justify-between rounded-card border border-border bg-surface p-5"
      data-testid={`mock-card-${exam.id}`}
    >
      <div className="space-y-3">
        {/* Badge header row: track/level + status */}
        <div className="flex flex-wrap items-center gap-2">
          {(levelTag || isStaff || isSat) && (
            <Badge variant={levelTag ? "brand" : "outline"} size="sm">
              {levelTag ?? familyLabel}
            </Badge>
          )}
          {isStaff ? (
            <Badge variant={exam.isPublished ? "success" : "warning"} size="sm">
              {exam.isPublished ? t("published") : t("draft")}
            </Badge>
          ) : progress === "in_progress" ? (
            <Badge variant="info" size="sm">{tCat("chipInProgress")}</Badge>
          ) : progress === "checking" ? (
            <Badge variant="warning" size="sm">{tCat("chipChecking")}</Badge>
          ) : progress === "completed" ? (
            <Badge variant="success" size="sm">{tCat("chipCompleted")}</Badge>
          ) : exam.isDemo ? (
            <Badge variant="neutral" size="sm">{t("demo")}</Badge>
          ) : multilevel && exam.ready === false ? (
            <MultilevelReadiness ready={exam.ready} practiceReady={exam.practiceReady} />
          ) : null}
        </div>

        {/* 1. Title */}
        <h3 className="line-clamp-2 text-lg font-semibold tracking-tight text-fg">
          {exam.title}
        </h3>

        {/* 2. Duration, questions, price */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-fg-muted tabular-nums">
          {exam.durationMinutes != null && (
            <span className="inline-flex items-center gap-1.5">
              <Clock className="size-4 shrink-0 text-fg-subtle" aria-hidden />
              {exam.durationMinutes} {t("minutes")}
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <FileQuestion className="size-4 shrink-0 text-fg-subtle" aria-hidden />
            {exam.questionCount} {t("questions")}
          </span>
          {!exam.isDemo && exam.price > 0 && (
            <span className="font-semibold text-fg tabular-nums">
              {formatMoney(exam.price)} {tc("sum")}
            </span>
          )}
        </div>

        {/* Baseline First Attempt Result badge */}
        {!isStaff && firstAttempt && firstAttemptScore && (
          <Link
            href={`/mock/attempt/${firstAttempt.attemptId}`}
            data-testid={`first-attempt-badge-${exam.id}`}
            className="inline-flex max-w-full items-center gap-1.5 rounded-chip border border-brand/30 bg-brand-subtle px-2.5 py-1 text-xs font-semibold text-brand-subtle-fg transition-colors hover:border-brand/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 tabular-nums"
          >
            <Award className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{tCat("firstAttemptResult", { score: firstAttemptScore })}</span>
          </Link>
        )}

        {/* 3. Sections: interactive single-section buttons or labels */}
        <div className="border-t border-border/80 pt-3">
          {sectionStart ? (
            <>
              <p className="mb-2 text-xs font-medium text-fg-muted" id={`sections-${exam.id}`}>
                {tCat("oneSectionLabel")}
              </p>
              <div role="group" aria-labelledby={`sections-${exam.id}`} className="grid grid-cols-2 gap-1.5">
                {exam.skills.map((s) => {
                  const Icon = SKILL_ICON[s];
                  const startable = practiceSkills.includes(s as MockPracticeSkill);
                  return (
                    <button
                      key={s}
                      type="button"
                      disabled={!startable || startingSkill !== null}
                      onClick={() => setSetupSkill(s as MockPracticeSkill)}
                      aria-label={tCat("startSection", { skill: t(`skills.${s}`) })}
                      title={startable ? tCat("startSection", { skill: t(`skills.${s}`) }) : tCat("sectionNotReady")}
                      className="inline-flex min-h-11 min-w-0 items-center gap-2 rounded-control border border-border bg-surface px-3 text-left text-sm font-medium text-fg transition-colors duration-fast hover:border-brand hover:bg-brand-subtle/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-border disabled:hover:bg-surface md:min-h-10"
                    >
                      {startingSkill === s ? (
                        <RefreshCw className="size-3.5 shrink-0 animate-spin" aria-hidden />
                      ) : (
                        <Icon className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                      )}
                      <span className="truncate">{t(`skills.${s}`)}</span>
                    </button>
                  );
                })}
                {setupSkill && (
                  <SectionStartDialog
                    open
                    onOpenChange={(value) => {
                      if (!value) setSetupSkill(null);
                    }}
                    examId={exam.id}
                    skill={setupSkill}
                    onStart={(mode, skills, practice) => void startSection(mode, skills, practice)}
                  />
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              {exam.skills.map((s) => {
                const Icon = SKILL_ICON[s];
                return (
                  <span
                    key={s}
                    className="inline-flex items-center gap-1.5 rounded-chip border border-border bg-bg-subtle px-2.5 py-1 text-xs font-medium text-fg-muted"
                  >
                    <Icon className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                    {t(`skills.${s}`)}
                  </span>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 4. Primary CTA */}
      <div className="mt-5">
        {isStaff ? (
          <div className="flex items-center gap-2">
            <Link
              href={`/mock/${exam.id}`}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-field border border-border bg-surface px-4 text-sm font-medium text-fg transition-colors hover:bg-surface-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            >
              <ClipboardCheck className="size-4" aria-hidden />
              {t("manage")}
            </Link>
            {canDelete && onDelete && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label={tCat("deleteLabel")}
                  title={tCat("deleteLabel")}
                  onClick={() => setConfirmDeleteOpen(true)}
                  className="min-h-11 min-w-11 border-danger/30 text-danger hover:bg-danger/10"
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
                <Dialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>{tCat("deleteTitle")}</DialogTitle>
                      <DialogDescription>
                        {tCat("deleteBody", { title: exam.title })}
                      </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                      <Button
                        variant="outline"
                        onClick={() => setConfirmDeleteOpen(false)}
                        disabled={deleting}
                      >
                        {tc("cancel")}
                      </Button>
                      <Button
                        variant="danger"
                        loading={deleting}
                        onClick={() => void handleConfirmDelete()}
                      >
                        {tc("delete")}
                      </Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
              </>
            )}
          </div>
        ) : multilevel && exam.ready === false && practiceSkills.length === 0 && !inProgress ? (
          <Button className="min-h-11 w-full" disabled>
            <Play className="mr-1.5 size-4 fill-current" aria-hidden />
            {tCat("preparing")}
          </Button>
        ) : inProgress ? (
          <>
            {availableSkills.length > 1 ? (
              <Button className="min-h-11 w-full" onClick={() => setResumeOpen(true)}>
                <RefreshCw className="mr-2 size-4" aria-hidden />
                {t("resume")}
              </Button>
            ) : (
              <Link
                href={`/mock/attempt/${inProgress.id}`}
                className={cn(buttonVariants({ variant: "primary" }), "min-h-11 w-full")}
              >
                <RefreshCw className="size-4" aria-hidden />
                {t("resume")}
              </Link>
            )}
            <ExamResumeModal
              open={resumeOpen}
              onOpenChange={setResumeOpen}
              attemptId={inProgress.id}
              skills={availableSkills}
              examTitle={exam.title}
            />
          </>
        ) : exam.access === "granted" ? (
          onStart ? (
            <>
              <div className="flex flex-col gap-2">
                <Button className="min-h-11 w-full" onClick={() => setLauncherOpen(true)}>
                  <Play className="fill-current" aria-hidden />
                  {tCat("startFullExam")}
                </Button>
                {lastDone && (
                  <Link
                    href={`/mock/attempt/${lastDone.id}`}
                    className={cn(buttonVariants({ variant: "ghost" }), "min-h-10 w-full")}
                  >
                    {tCat("viewLastResult")}
                  </Link>
                )}
              </div>
              <ExamLauncherModal
                open={launcherOpen}
                onOpenChange={setLauncherOpen}
                exam={exam}
                onStart={handleLauncherStart}
              />
            </>
          ) : (
            <Link
              href={`/mock/${exam.id}`}
              className={cn(buttonVariants({ variant: "primary" }), "min-h-11 w-full")}
            >
              <Play className="mr-2 size-4 fill-current" aria-hidden />
              {t("start")}
            </Link>
          )
        ) : exam.access === "pending" ? (
          <Badge variant="warning" className="min-h-11 w-full justify-center text-sm">
            <Clock className="mr-1.5 size-4" aria-hidden /> {t("pending")}
          </Badge>
        ) : isStudent ? (
          <Button
            variant="outline"
            className="min-h-11 w-full text-base"
            loading={buying}
            onClick={() => onBuy(exam.id)}
          >
            <ShoppingCart className="mr-2 size-4" aria-hidden />
            {t("buy")}
          </Button>
        ) : (
          <Badge variant="neutral" className="min-h-11 w-full justify-center text-sm">
            <Lock className="mr-1.5 size-4" aria-hidden /> {t("locked")}
          </Badge>
        )}
      </div>
    </Card>
  );
});

function GradingPanel() {
  const t = useTranslations("mock");
  const tCat = useTranslations("mock.catalog");
  const ta = useTranslations("assessment");
  const [program, setProgram] = React.useState<"all" | "IELTS" | "MULTILEVEL">("all");
  const [status, setStatus] = React.useState<"grading" | "completed">("grading");
  const { data, isLoading, isError } = useMockAttempts(
    status,
    program === "all" ? undefined : program,
  );
  const attempts = data ?? [];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-sm font-medium">
          {tCat("gradingProgram")}
          <select
            aria-label={tCat("gradingProgramLabel")}
            value={program}
            onChange={(e) => setProgram(e.target.value as typeof program)}
            className="ml-2 rounded-field border border-border bg-surface p-2 text-sm"
          >
            <option value="all">{tCat("gradingProgramAll")}</option>
            <option value="IELTS">IELTS</option>
            <option value="MULTILEVEL">Multilevel</option>
          </select>
        </label>
        <label className="text-sm font-medium">
          {ta("queueFilter")}:
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value as typeof status)}
            className="ml-2 rounded-field border border-border bg-surface p-2 text-sm"
          >
            <option value="grading">{ta("pendingReview")}</option>
            <option value="completed">{ta("completedReview")}</option>
          </select>
        </label>
      </div>

      {isLoading && <Skeleton className="h-16 rounded-card" />}
      {isError && <p role="alert" className="text-sm text-danger">{tCat("gradingLoadFailed")}</p>}
      {!isLoading && !isError && attempts.length === 0 && (
        <EmptyState icon={CheckCircle2} title={t("noAttempts")} />
      )}
      {attempts.map((a) => (
        <Link key={a.id} href={`/mock/attempt/${a.id}#assessment-feedback`}>
          <Card className="flex items-center justify-between gap-3 rounded-card border border-border bg-surface p-4 transition-colors hover:bg-surface-elevated">
            <div className="min-w-0">
              <p className="truncate font-semibold text-fg">{a.studentName ?? "—"}</p>
              <p className="truncate text-sm text-fg-muted">{a.examTitle}</p>
            </div>
            <Badge variant="warning">{t(`status.${a.status}`)}</Badge>
          </Card>
        </Link>
      ))}
    </div>
  );
}

function PurchasesPanel() {
  const t = useTranslations("mock");
  const tc = useTranslations("common");
  const { data, isLoading } = useMockPurchases("pending_confirmation");
  const confirm = useConfirmMockPurchase();
  const purchases = data ?? [];

  function onConfirm(examId: string, userId: string) {
    confirm.mutate(
      { examId, userId },
      {
        onSuccess: () => toast.success(t("confirmed")),
        onError: () => toast.error(tc("unknownError")),
      },
    );
  }

  if (isLoading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-16 rounded-card" />
        ))}
      </div>
    );
  }
  if (purchases.length === 0) {
    return <EmptyState icon={CheckCircle2} title={t("noPurchases")} />;
  }
  return (
    <div className="space-y-3">
      {purchases.map((p) => (
        <Card key={p.id} className="flex items-center justify-between gap-3 rounded-card border border-border bg-surface p-4">
          <div className="min-w-0">
            <p className="truncate font-semibold text-fg">{p.userName}</p>
            <p className="truncate text-sm text-fg-muted">
              {formatPhone(p.userPhone)} · {p.examTitle}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <span className="text-sm font-semibold text-fg tabular-nums">{formatMoney(p.amount)}</span>
            <Button
              size="sm"
              className="min-h-11"
              loading={confirm.isPending}
              onClick={() => onConfirm(p.examId, p.userId)}
            >
              {t("confirm")}
            </Button>
          </div>
        </Card>
      ))}
    </div>
  );
}
