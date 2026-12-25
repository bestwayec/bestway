"use client";

import * as React from "react";
import {
  Award,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FileQuestion,
  Headphones,
  Lock,
  Mic,
  PenLine,
  Play,
  Plus,
  RefreshCw,
  ShoppingCart,
  Trash2,
  BookOpenText,
  Calculator,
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
import type { ExamSimulatorMode, MockAttemptMode, MockPracticeSkill } from "@/lib/types";
import { ExamLauncherModal } from "./exam-launcher-modal";
import { ExamResumeModal } from "./exam-resume-modal";
import { LiveExamRoomPanel } from "@/components/teacher/live-exam-room-panel";
import { useMe } from "@/hooks/use-me";
import { useStudentProgramScope } from "@/hooks/use-exam-programs";
import { ExamTrackSwitch } from "@/components/exam-track/exam-track-switch";
import { SectionStartDialog, type PracticeChoice } from "./section-start-dialog";
import { primeMicrophonePermission } from "@/lib/microphone";
import { ExamTrackRequired } from "@/components/exam-track/exam-track-required";
import type { MockAttemptSummary, MockExamListItem, MockSkill } from "@/lib/types";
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

type Tab = "exams" | "live" | "grading" | "purchases";

const PROGRESS_FILTERS: Array<{ id: ProgressFilter; key: "statusAll" | "statusNotStarted" | "statusInProgress" | "statusDone" }> = [
  { id: "all", key: "statusAll" },
  { id: "not_started", key: "statusNotStarted" },
  { id: "in_progress", key: "statusInProgress" },
  { id: "done", key: "statusDone" },
];

export function MockExamsView() {
  const t = useTranslations("mock");
  const tCat = useTranslations("mock.catalog");
  const tGe = useTranslations("generalEnglish");
  const tc = useTranslations("common");
  const { data: me } = useMe();
  const role = me?.user.role;
  const isStaff = role === "teacher" || role === "admin" || role === "super_admin";
  const isOffice = role === "admin" || role === "super_admin";
  const isStudent = role === "student";
  const scope = useStudentProgramScope();

  const [levelFilter, setLevelFilter] = React.useState<LevelFilter>("all");
  const [progressFilter, setProgressFilter] = React.useState<ProgressFilter>("all");
  const [tab, setTab] = React.useState<Tab>("exams");

  const examsQ = useMockExams(
    undefined,
    scope.program === "MULTILEVEL" && levelFilter !== "all" ? (levelFilter as any) : undefined
  );
  const geExamsQ = useQuery({
    queryKey: ["general-english", "exams"],
    queryFn: async () => {
      const res = await api.get<{ exams: GeStoredExam[] }>("/general-english/exams");
      return Array.isArray(res?.exams) ? res.exams.filter((e) => e.isPublished) : [];
    },
    staleTime: 60_000,
  });
  const attemptsQ = useMyMockAttempts();
  const purchase = usePurchaseMock();
  const deleteExam = useDeleteMockExam();

  const start = useStartMock();
  const router = useRouter();

  function onStart(
    examId: string,
    mode: MockAttemptMode,
    skills?: MockPracticeSkill[],
    simulatorMode?: ExamSimulatorMode,
    practice?: PracticeChoice,
  ) {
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
            `/mock/attempt/${res.attemptId}${simulatorMode ? `?simulator=${simulatorMode}` : ""}`
          ),
        onError: (e) => toast.error(e instanceof Error ? e.message : tc("unknownError")),
      }
    );
  }

  function onBuy(id: string) {
    purchase.mutate(id, {
      onSuccess: () => toast.success(t("requestSent")),
      onError: () => toast.error(tc("unknownError")),
    });
  }

  // Filter exams by selected level
  const levelExams = React.useMemo(() => {
    const list = examsQ.data ?? [];
    if (levelFilter === "all") return list;
    return list.filter((e) => {
      const targetLvl = levelFilter.toUpperCase();
      const examLvl = (e.level || e.practiceLevel || "").toUpperCase();
      if (examLvl.includes(targetLvl)) return true;
      if (e.title.toUpperCase().includes(targetLvl)) return true;
      return false;
    });
  }, [examsQ.data, levelFilter]);

  // The student's own progress per exam, from their attempts only (no attempts data -> no chips, no filter).
  const myAttempts = attemptsQ.data;
  const progressById = React.useMemo(() => {
    const map = new Map<string, ExamProgress>();
    if (!isStudent || !myAttempts) return map;
    for (const e of levelExams) map.set(e.id, examProgress(myAttempts, e.id));
    return map;
  }, [isStudent, myAttempts, levelExams]);
  const showProgress = isStudent && !!myAttempts && myAttempts.length > 0;
  const progressCounts = React.useMemo(() => {
    const counts: Record<ProgressFilter, number> = { all: 0, not_started: 0, in_progress: 0, done: 0 };
    for (const p of progressById.values()) {
      counts.all += 1;
      for (const f of ["not_started", "in_progress", "done"] as const) if (matchesProgressFilter(p, f)) counts[f] += 1;
    }
    return counts;
  }, [progressById]);
  const displayedExams = React.useMemo(() => {
    if (!showProgress || progressFilter === "all") return levelExams;
    return levelExams.filter((e) => matchesProgressFilter(progressById.get(e.id) ?? "not_started", progressFilter));
  }, [levelExams, progressById, progressFilter, showProgress]);
  // Levels only mean something when exams carry one (Multilevel); IELTS lists hide the row.
  const showLevels = levelFilter !== "all" || (examsQ.data ?? []).some((e) => e.level || e.practiceLevel);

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

      {/* One row: the track and the student's own progress filter (wraps on phones, never scrolls sideways). */}
      <div className="flex flex-wrap items-center justify-between gap-3">
      {isStudent && <ExamTrackSwitch />}

      {/* Daraja filtri (A1–C1) */}
      {showLevels && (
      <div role="group" aria-label={tCat("levelFilter")} className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-fg mr-1">{tCat("level")}</span>
        {LEVELS.map((lvl) => (
          <button
            key={lvl}
            type="button"
            aria-pressed={levelFilter === lvl}
            onClick={() => setLevelFilter(lvl)}
            className={cn(
              "min-h-[44px] px-4 rounded-field border text-sm font-medium transition-colors",
              levelFilter === lvl
                ? "border-brand bg-brand text-brand-fg"
                : "border-border bg-surface text-fg hover:border-brand/40"
            )}
          >
            {lvl === "all" ? tc("all") : lvl}
          </button>
        ))}
      </div>
      )}

      {/* Talabaning o'z natijasi bo'yicha filtr: faqat serverdagi urinishlardan */}
      {showProgress && tab === "exams" && !scope.needsProgramSelection && (
        <div role="group" aria-label={tCat("statusFilter")} className="flex flex-wrap gap-1.5">
          {PROGRESS_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={progressFilter === f.id}
              onClick={() => setProgressFilter(f.id)}
              className={cn(
                "min-h-10 shrink-0 rounded-full border px-3.5 text-sm font-medium tabular-nums transition-colors duration-fast max-sm:min-h-11",
                progressFilter === f.id
                  ? "border-fg bg-fg text-bg"
                  : "border-border bg-surface text-fg-muted hover:border-border-strong hover:text-fg"
              )}
            >
              {tCat(f.key, { count: progressCounts[f.id] })}
            </button>
          ))}
        </div>
      )}
      </div>

      {isStaff && (
        <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="mb-4">
          <TabsList>
            <TabsTrigger panel={false} value="exams">{t("title")}</TabsTrigger>
            <TabsTrigger panel={false} value="live">{tCat("liveTab")}</TabsTrigger>
            <TabsTrigger panel={false} value="grading">{t("grading")}</TabsTrigger>
            {isOffice && <TabsTrigger panel={false} value="purchases">{t("purchases")}</TabsTrigger>}
          </TabsList>
        </Tabs>
      )}

      {tab === "live" && isStaff ? (
        <LiveExamRoomPanel />
      ) : tab === "grading" && isStaff ? (
        <GradingPanel />
      ) : tab === "purchases" && isOffice ? (
        <PurchasesPanel />
      ) : isStudent && scope.needsProgramSelection ? (
        <ExamTrackRequired />
      ) : examsQ.isError ? (
        <ErrorState
          title={tc("error")}
          action={
            <Button variant="outline" size="sm" onClick={() => examsQ.refetch()}>
              {tc("retry")}
            </Button>
          }
        />
      ) : examsQ.isPending ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-52 rounded-card" />
          ))}
        </div>
      ) : displayedExams.length === 0 && (geExamsQ.data?.length ?? 0) === 0 ? (
        <EmptyState icon={ClipboardCheck} title={levelFilter !== "all" || (showProgress && progressFilter !== "all") ? tCat("noMatch") : t("noExams")} />
      ) : (
        <div className="space-y-6">
          {displayedExams.length > 0 && (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {displayedExams.map((e) => (
                <MockExamCard
                  key={e.id}
                  exam={e}
                  isStaff={isStaff}
                  isStudent={isStudent}
                  attempts={attemptsQ.data ?? []}
                  progress={progressById.get(e.id)}
                  buying={purchase.isPending && purchase.variables === e.id}
                  onBuy={() => onBuy(e.id)}
                  onStart={(mode, skills, simulatorMode, practice) => onStart(e.id, mode, skills, simulatorMode, practice)}
                  onDelete={async () => {
                    await deleteExam.mutateAsync(e.id);
                  }}
                />
              ))}
            </div>
          )}

          {(geExamsQ.data?.length ?? 0) > 0 && (
            <section className="space-y-3" data-testid="mock-ge-exams-section">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-fg">{tGe("examBadge")}</h2>
                <Badge variant="brand" size="sm">{geExamsQ.data!.length}</Badge>
              </div>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {geExamsQ.data!.map((ge) => (
                  <Card
                    key={ge.id}
                    data-testid={`mock-ge-card-${ge.id}`}
                    className="flex h-full flex-col justify-between rounded-card border border-border bg-surface p-4"
                  >
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="brand">{tGe("examBadge")}</Badge>
                        <Badge variant="outline">{ge.targetLevel || "A1–C1"}</Badge>
                      </div>
                      <h3 className="text-base font-bold text-fg">{ge.title}</h3>
                      {ge.description && (
                        <p className="line-clamp-2 text-xs text-fg-muted">{ge.description}</p>
                      )}
                      <div className="flex flex-wrap items-center gap-3 text-xs text-fg-muted tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="size-3.5" aria-hidden />
                          {tGe("examDuration", { minutes: ge.durationMinutes || 45 })}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <FileQuestion className="size-3.5" aria-hidden />
                          {tGe("partQuestionsCount", { count: ge.counts.total })}
                        </span>
                      </div>
                    </div>
                    <div className="mt-4">
                      <Button asChild size="sm" className="w-full">
                        <Link href={`/tests?tab=ge_exam&examId=${encodeURIComponent(ge.id)}`}>
                          <Play className="size-3.5" aria-hidden />
                          {tGe("startProctoredExam")}
                        </Link>
                      </Button>
                    </div>
                  </Card>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

export function MockExamCard({
  exam,
  isStaff,
  isStudent,
  attempts,
  progress,
  buying,
  onBuy,
  onStart,
  onDelete,
}: {
  exam: MockExamListItem;
  isStaff: boolean;
  isStudent: boolean;
  attempts: MockAttemptSummary[];
  /** Student's own progress (from their attempts); undefined -> no chip. */
  progress?: ExamProgress;
  buying: boolean;
  onBuy: () => void;
  onStart?: (mode: MockAttemptMode, skills?: MockPracticeSkill[], simulatorMode?: ExamSimulatorMode, practice?: PracticeChoice) => void;
  onDelete?: () => Promise<unknown> | void;
}) {
  const t = useTranslations("mock");
  const tCat = useTranslations("mock.catalog");
  const tc = useTranslations("common");
  const [launcherOpen, setLauncherOpen] = React.useState(false);
  const [resumeOpen, setResumeOpen] = React.useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const multilevel = exam.type === "multilevel";
  const examAttempts = attempts.filter((attempt) => attempt.examId === exam.id);
  const inProgress = examAttempts.find((attempt) => attempt.status === "in_progress");
  // The latest finished attempt of this exam: the card offers its result next to a new start.
  const lastDone = examAttempts
    .filter((attempt) => attempt.status === "completed" || attempt.status === "grading")
    .sort((x, y) => (y.submittedAt ?? y.startedAt).localeCompare(x.submittedAt ?? x.startedAt))[0];
  const firstAttempt = !isStaff ? resolveFirstAttempt(exam, attempts) : null;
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
      await onDelete();
      toast.success(tCat("deleted"));
      setConfirmDeleteOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tc("unknownError"));
    } finally {
      setDeleting(false);
    }
  }

  const levelTag = exam.level || (exam.profile === "practice" ? exam.practiceLevel : null);
  // Per-section start (same as the launcher's "Single section": a timed section on its own).
  const practiceSkills = availablePracticeSkills(exam);
  const sectionStart = !isStaff && !inProgress && exam.access === "granted" && Boolean(onStart) && practiceSkills.length > 0;
  const [startingSkill, setStartingSkill] = React.useState<MockSkill | null>(null);
  // A section button opens the start choice: the exam (official rules) or practice (a part, a timer).
  const [setupSkill, setSetupSkill] = React.useState<MockPracticeSkill | null>(null);
  async function startSection(mode: MockAttemptMode, skills: MockPracticeSkill[], practice?: PracticeChoice) {
    if (!onStart) return;
    setStartingSkill(skills[0]);
    // Ask for the microphone before the exam goes full screen (Android shows no prompt over it).
    if (skills.includes("speaking") && (await primeMicrophonePermission()) === "denied") toast.warning(t("launcher.micDenied"));
    try {
      sessionStorage.setItem("bw_simulator_mode", "cdi");
    } catch {
      // storage unavailable: the runner uses its default
    }
    onStart(mode, skills, undefined, practice);
  }

  return (
    <Card
      className="flex h-full flex-col justify-between rounded-card border border-border bg-surface p-4"
      data-testid={`mock-card-${exam.id}`}
    >
      <div className="space-y-3">
        {/* At most two badges: what it is (level, or the exam family when staff see both) and its state. */}
        <div className="flex flex-wrap items-center gap-2">
          {(levelTag || isStaff) && (
            <Badge variant={levelTag ? "brand" : "outline"} className="text-sm">
              {levelTag ?? (multilevel ? "Multi-Level" : "IELTS")}
            </Badge>
          )}
          {isStaff ? (
            <Badge variant={exam.isPublished ? "success" : "warning"}>
              {exam.isPublished ? t("published") : t("draft")}
            </Badge>
          ) : progress === "in_progress" ? (
            <Badge variant="info">{tCat("chipInProgress")}</Badge>
          ) : progress === "checking" ? (
            <Badge variant="warning">{tCat("chipChecking")}</Badge>
          ) : progress === "completed" ? (
            <Badge variant="success">{tCat("chipCompleted")}</Badge>
          ) : exam.isDemo ? (
            <Badge variant="neutral">{t("demo")}</Badge>
          ) : multilevel && exam.ready === false ? (
            <MultilevelReadiness ready={exam.ready} practiceReady={exam.practiceReady} />
          ) : null}
        </div>

        {/* 1. Nomi */}
        <h3 className="text-lg font-semibold tracking-tight text-fg line-clamp-2">
          {exam.title}
        </h3>

        {/* 2. Davomiyligi va savollar soni */}
        <div className="flex flex-wrap items-center gap-3 text-sm text-fg-muted">
          {exam.durationMinutes != null && (
            <span className="flex items-center gap-1.5">
              <Clock className="size-4 shrink-0" />
              {exam.durationMinutes} {t("minutes")}
            </span>
          )}
          <span className="flex items-center gap-1.5">
            <FileQuestion className="size-4 shrink-0" />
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
            className="inline-flex max-w-full items-center gap-1.5 rounded-chip border border-brand/30 bg-brand-subtle px-2.5 py-1 text-xs font-semibold text-brand-subtle-fg transition-colors hover:border-brand/60 tabular-nums"
          >
            <Award className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{tCat("firstAttemptResult", { score: firstAttemptScore })}</span>
          </Link>
        )}

        {/* 3. Sections: each one starts on its own when the exam can be started; otherwise they are labels. */}
        <div className="border-t border-border pt-3">
          {sectionStart ? (
            <>
            <p className="mb-2 text-sm font-medium text-fg-muted" id={`sections-${exam.id}`}>{tCat("oneSectionLabel")}</p>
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
                    className="inline-flex min-h-11 min-w-0 items-center gap-2 rounded-control border border-border bg-surface px-3 text-left text-sm font-medium text-fg transition-colors duration-fast hover:border-brand hover:bg-brand-subtle/40 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-border disabled:hover:bg-surface md:min-h-10"
                  >
                    {startingSkill === s ? <RefreshCw className="size-3.5 shrink-0 animate-spin" aria-hidden /> : <Icon className="size-3.5 shrink-0" aria-hidden />}
                    <span className="truncate">{t(`skills.${s}`)}</span>
                  </button>
                );
              })}
              {setupSkill && (
                <SectionStartDialog
                  open
                  onOpenChange={(value) => { if (!value) setSetupSkill(null); }}
                  examId={exam.id}
                  skill={setupSkill}
                  onStart={(mode, skills, practice) => void startSection(mode, skills, practice)}
                />
              )}
            </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {exam.skills.map((s) => {
                const Icon = SKILL_ICON[s];
                return (
                  <span
                    key={s}
                    className="inline-flex items-center gap-1 rounded-chip border border-border bg-bg-subtle px-2 py-1 text-sm text-fg-muted"
                  >
                    <Icon className="size-3.5" />
                    {t(`skills.${s}`)}
                  </span>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 4. Bitta asosiy tugma */}
      <div className="mt-4">
        {isStaff ? (
          <div className="flex items-center gap-2">
            <Link
              href={`/mock/${exam.id}`}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-field border border-border bg-surface px-4 text-sm font-medium text-fg transition-colors hover:bg-surface-elevated"
            >
              <ClipboardCheck className="size-4" />
              {t("manage")}
            </Link>
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label={tCat("deleteLabel")}
              title={tCat("deleteLabel")}
              onClick={() => setConfirmDeleteOpen(true)}
              className="min-h-[44px] min-w-[44px] border-danger/30 text-danger hover:bg-danger/10"
            >
              <Trash2 className="size-4" />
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
          </div>
        ) : multilevel && exam.ready === false && availablePracticeSkills(exam).length === 0 && !inProgress ? (
          <Button className="w-full min-h-[44px]" disabled>
            <Play className="fill-current mr-1.5 size-4" />
            {tCat("preparing")}
          </Button>
        ) : inProgress ? (
          <>
            {availableSkills.length > 1 ? (
              <Button className="w-full" onClick={() => setResumeOpen(true)}>
                <RefreshCw className="mr-2 size-4" />
                {t("resume")}
              </Button>
            ) : (
              <Link
                href={`/mock/attempt/${inProgress.id}`}
                className={cn(buttonVariants({ variant: "primary" }), "w-full")}
              >
                <RefreshCw className="size-4" />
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
                <Button className="w-full" onClick={() => setLauncherOpen(true)}>
                  <Play className="fill-current" aria-hidden />
                  {tCat("startFullExam")}
                </Button>
                {lastDone && (
                  <Link href={`/mock/attempt/${lastDone.id}`} className={cn(buttonVariants({ variant: "ghost" }), "w-full")}>
                    {tCat("viewLastResult")}
                  </Link>
                )}
              </div>
              <ExamLauncherModal
                open={launcherOpen}
                onOpenChange={setLauncherOpen}
                exam={exam}
                onStart={onStart}
              />
            </>
          ) : (
            <Link
              href={`/mock/${exam.id}`}
              className={cn(buttonVariants({ variant: "primary" }), "w-full")}
            >
              <Play className="size-4 fill-current mr-2" />
              {t("start")}
            </Link>
          )
        ) : exam.access === "pending" ? (
          <Badge variant="warning" className="w-full justify-center min-h-[44px] text-sm">
            <Clock className="mr-1.5 size-4" /> {t("pending")}
          </Badge>
        ) : isStudent ? (
          <Button
            variant="outline"
            className="w-full min-h-[44px] text-base"
            loading={buying}
            onClick={onBuy}
          >
            <ShoppingCart className="mr-2 size-4" />
            {t("buy")}
          </Button>
        ) : (
          <Badge variant="neutral" className="w-full justify-center min-h-[44px] text-sm">
            <Lock className="mr-1.5 size-4" /> {t("locked")}
          </Badge>
        )}
      </div>
    </Card>
  );
}

function GradingPanel() {
  const t = useTranslations("mock");
  const tCat = useTranslations("mock.catalog");
  const ta = useTranslations("assessment");
  const [program, setProgram] = React.useState<"all" | "IELTS" | "MULTILEVEL">("all");
  const [status, setStatus] = React.useState<"grading" | "completed">("grading");
  const { data, isLoading, isError } = useMockAttempts(
    status,
    program === "all" ? undefined : program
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
          <Card className="flex items-center justify-between gap-3 p-4 rounded-card border border-border bg-surface transition-colors hover:bg-surface-elevated">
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
      }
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
        <Card key={p.id} className="flex items-center justify-between gap-3 p-4 rounded-card border border-border bg-surface">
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
              className="min-h-[44px]"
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
