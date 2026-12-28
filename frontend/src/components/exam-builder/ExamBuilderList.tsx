"use client";

import * as React from "react";
import { Archive, ArchiveRestore, BarChart3, Copy, Download, Eye, FilePlus2, FileUp, Globe, Pencil, Plus, Radio, Search, Trash2, X, Zap } from "lucide-react";
import { LIFECYCLE_BADGE, inLifecycleTab, lifecycleActions, lifecycleOf, type LifecycleTab } from "./lifecycle";
import { downloadJsonText, exportFileName } from "./import-json";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Link, useRouter } from "@/i18n/navigation";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/feedback";
import { PageHeader } from "@/components/app/page-header";
import { SharedTabPill } from "@/components/motion";
import { PreviewDialog } from "@/components/exam-builder/PreviewDialog";
import { ConfirmDialog } from "@/components/exam-builder/ConfirmDialog";
import { JsonImportDialog } from "@/components/exam-builder/JsonImportDialog";
import { ExamQuestionsEditorDialog } from "@/components/exam-builder/ExamQuestionsEditorDialog";
import { Sparkles } from "lucide-react";
import {
  useCloneMockExam,
  useExamLifecycle,
  useExportExam,
  useDeleteMockExam,
  useMockExams,
  useUpdateMockExamAny,
} from "@/hooks/use-mock";
import { useMe } from "@/hooks/use-me";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import type { GeStoredExam } from "@/lib/general-english-checker";
import { BulkQuestionImporterModal } from "./BulkQuestionImporterModal";
import type { ParsedQuestionItem } from "./bulk-question-parser";
import type { MockExamListItem, MockExamType } from "@/lib/types";
import { cn, formatMoney } from "@/lib/utils";
import { EXAM_TYPE_LABEL, EXAM_TYPES, tx } from "./types";

type StatusTab = LifecycleTab;
type BuilderTypeFilter = "all" | MockExamType | "general_english";

function err(e: unknown, fallback: string): string {
  return e instanceof ApiError ? `${e.message} (${e.code})` : fallback;
}

/** Exams needing content — derived from real list counts, never guessed readiness. */
function needsContent(e: MockExamListItem): boolean {
  return e.skills.length === 0 || e.questionCount === 0;
}

/**
 * Single admin exam-management surface: dense table over the real
 * GET /mock/exams payload plus imported General English exams
 * (GET /general-english/exams), filtered locally.
 */
export function ExamBuilderList() {
  const t = useTranslations("examBuilder");
  const tc = useTranslations("common");
  const router = useRouter();
  const queryClient = useQueryClient();
  const [tab, setTab] = React.useState<StatusTab>("all");
  const [typeFilter, setTypeFilter] = React.useState<BuilderTypeFilter>("all");
  const [levelFilter, setLevelFilter] = React.useState<string>("all");
  const [search, setSearch] = React.useState("");
  const [previewId, setPreviewId] = React.useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<MockExamListItem | null>(null);
  const [deleteGeTarget, setDeleteGeTarget] = React.useState<GeStoredExam | null>(null);
  const [geBusyId, setGeBusyId] = React.useState<string | null>(null);
  const [importOpen, setImportOpen] = React.useState(false);
  const [quickEditTarget, setQuickEditTarget] = React.useState<MockExamListItem | null>(null);
  const [bulkImportTarget, setBulkImportTarget] = React.useState<MockExamListItem | null>(null);

  const handleDirectBulkImport = async (
    questions: ParsedQuestionItem[],
    targetSkill: "reading" | "listening",
  ) => {
    if (!bulkImportTarget) return;
    try {
      const payload: Record<string, any> = {
        [targetSkill]: questions.map((q) => ({
          prompt: q.prompt.trim(),
          options: q.options,
          correctAnswer: q.correctAnswer,
          points: 1,
        })),
      };
      await api.post(`/mock/exams/${bulkImportTarget.id}/quick-content`, payload);
      toast.success(
        `${questions.length} ta savol “${bulkImportTarget.title}” (${targetSkill}) ga muvaffaqiyatli saqlandi!`,
      );
      setBulkImportTarget(null);
      examsQ.refetch();
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : "Savollarni saqlashda xatolik yuz berdi";
      toast.error(msg);
    }
  };
  const examsQ = useMockExams();
  const geExamsQ = useQuery({
    queryKey: ["general-english", "exams"],
    queryFn: async () => {
      const res = await api.get<{ exams: GeStoredExam[] }>("/general-english/exams");
      return Array.isArray(res?.exams) ? res.exams : [];
    },
    staleTime: 30_000,
  });
  const clone = useCloneMockExam();
  const exportExam = useExportExam();
  const archiveExam = useExamLifecycle("archive");
  const restoreExam = useExamLifecycle("restore");
  const [archiveTarget, setArchiveTarget] = React.useState<MockExamListItem | null>(null);
  const del = useDeleteMockExam();
  const updateExam = useUpdateMockExamAny();

  async function handleToggleGePublish(ge: GeStoredExam) {
    const nextState = !ge.isPublished;
    setGeBusyId(ge.id);
    try {
      await api.patch(`/general-english/exams/${encodeURIComponent(ge.id)}`, { isPublished: nextState });
      toast.success(
        nextState
          ? tx(t, "gePublishedToast", "General English exam published — now visible to students.")
          : tx(t, "geUnpublishedToast", "General English exam unpublished — moved to Drafts."),
      );
      void queryClient.invalidateQueries({ queryKey: ["general-english", "exams"] });
    } catch (e) {
      toast.error(err(e, tc("unknownError")));
    } finally {
      setGeBusyId(null);
    }
  }

  async function handleDeleteGeExam(ge: GeStoredExam) {
    setGeBusyId(ge.id);
    try {
      await api.delete(`/general-english/exams/${encodeURIComponent(ge.id)}`);
      toast.success(tx(t, "deleted", "Exam deleted"));
      setDeleteGeTarget(null);
      void queryClient.invalidateQueries({ queryKey: ["general-english", "exams"] });
    } catch (e) {
      toast.error(err(e, tc("unknownError")));
    } finally {
      setGeBusyId(null);
    }
  }

  function handleExportGe(ge: GeStoredExam) {
    downloadJsonText(exportFileName(ge.title), `${JSON.stringify(ge.examSpec, null, 2)}\n`);
    toast.success(tx(t, "exportDone", "Exported as JSON."));
  }

  async function handleUpdateEntryPassingScore(ge: GeStoredExam, nextPercent: number) {
    if (!Number.isFinite(nextPercent) || nextPercent < 1 || nextPercent > 100) return;
    setGeBusyId(ge.id);
    try {
      await api.patch(`/general-english/exams/${encodeURIComponent(ge.id)}`, { passingScorePercent: nextPercent });
      toast.success(tx(t, "entryPassingScoreSaved", "Passing score updated."));
      void queryClient.invalidateQueries({ queryKey: ["general-english", "exams"] });
    } catch (e) {
      toast.error(err(e, tc("unknownError")));
    } finally {
      setGeBusyId(null);
    }
  }

  function handleTogglePublish(e: MockExamListItem) {
    const nextState = !e.isPublished;
    updateExam.mutate(
      { id: e.id, input: { isPublished: nextState } },
      {
        onSuccess: () => {
          toast.success(
            nextState
              ? "Exam published — now visible on Dashboard and Exams"
              : "Exam unpublished — moved to Drafts",
          );
        },
        onError: (err) => {
          toast.error(
            err instanceof ApiError ? err.message : "Failed to update publish status",
          );
        },
      },
    );
  }
  const { data: me } = useMe();
  const canDelete =
    me?.user.role === "teacher" ||
    me?.user.role === "admin" ||
    me?.user.role === "super_admin";
  const canDeleteMock = me?.user.role === "super_admin";

  const all = React.useMemo(() => examsQ.data ?? [], [examsQ.data]);
  const allGe = React.useMemo(() => geExamsQ.data ?? [], [geExamsQ.data]);

  const levels = React.useMemo(() => {
    const set = new Set<string>();
    for (const e of all) {
      const lv = e.level?.trim();
      if (lv) set.add(lv);
    }
    for (const g of allGe) {
      const lv = g.targetLevel?.trim();
      if (lv) set.add(lv);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [all, allGe]);

  const items = React.useMemo(() => {
    if (typeFilter === "general_english") return [];
    const byTab = all.filter((e) => inLifecycleTab(lifecycleOf(e), tab));
    const byType = typeFilter === "all" ? byTab : byTab.filter((e) => e.type === typeFilter);
    const byLevel =
      levelFilter === "all"
        ? byType
        : byType.filter((e) => (e.level?.trim() ?? "") === levelFilter);
    const s = search.trim().toLowerCase();
    if (!s) return byLevel;
    return byLevel.filter((e) =>
      [e.title, e.level ?? "", e.type].join(" ").toLowerCase().includes(s),
    );
  }, [all, tab, typeFilter, levelFilter, search]);

  const geItems = React.useMemo(() => {
    if (typeFilter !== "all" && typeFilter !== "general_english") return [];
    if (tab === "archived" || tab === "validated") return [];
    const byTab = allGe.filter((g) => {
      if (tab === "drafts") return !g.isPublished;
      if (tab === "published") return g.isPublished;
      return true;
    });
    const byLevel =
      levelFilter === "all"
        ? byTab
        : byTab.filter((g) => (g.targetLevel?.trim() ?? "") === levelFilter);
    const s = search.trim().toLowerCase();
    if (!s) return byLevel;
    return byLevel.filter((g) =>
      [g.title, g.targetLevel ?? "", "general english"].join(" ").toLowerCase().includes(s),
    );
  }, [allGe, tab, typeFilter, levelFilter, search]);

  const counts = React.useMemo(() => {
    const count = (status: LifecycleTab) => all.filter((e) => inLifecycleTab(lifecycleOf(e), status)).length;
    const gePublished = allGe.filter((g) => g.isPublished).length;
    const geDrafts = allGe.length - gePublished;
    return {
      all: count("all") + allGe.length,
      drafts: count("drafts") + geDrafts,
      validated: count("validated"),
      published: count("published") + gePublished,
      archived: count("archived"),
    };
  }, [all, allGe]);

  function clearFilters() {
    setTab("all");
    setTypeFilter("all");
    setLevelFilter("all");
    setSearch("");
  }

  function handleExport(e: MockExamListItem) {
    if (exportExam.isPending) return;
    exportExam.mutate(
      { examId: e.id },
      {
        onSuccess: (pkg) => {
          downloadJsonText(exportFileName(e.title), `${JSON.stringify(pkg, null, 2)}\n`);
          toast.success(tx(t, "exportDone", "Exported as JSON — media files are listed in the package but not embedded."));
        },
        onError: (error) => toast.error(err(error, tc("unknownError"))),
      },
    );
  }

  function LifecycleBadge({ state }: { state: ReturnType<typeof lifecycleOf> }) {
    const badge = LIFECYCLE_BADGE[state];
    return <Badge variant={badge.variant} data-testid="exam-lifecycle">{tx(t, badge.key, badge.fallback)}</Badge>;
  }

  function ArchiveToggle({ exam, compact }: { exam: MockExamListItem; compact: boolean }) {
    const state = lifecycleOf(exam);
    const restoring = restoreExam.isPending && restoreExam.variables === exam.id;
    if (lifecycleActions(state).canRestore) {
      return (
        <Button
          size="sm"
          variant="ghost"
          loading={restoring}
          title={`${tx(t, "restore", "Restore")} — ${exam.title}`}
          aria-label={`${tx(t, "restore", "Restore")} — ${exam.title}`}
          className={compact ? undefined : "min-h-9 w-full justify-center"}
          onClick={() =>
            restoreExam.mutate(exam.id, {
              onSuccess: () => toast.success(tx(t, "restored", "Exam restored as a draft.")),
              onError: (error) => toast.error(err(error, tc("unknownError"))),
            })
          }
        >
          <ArchiveRestore className="size-4 shrink-0" aria-hidden />
          {!compact && <span className="truncate">{tx(t, "restore", "Restore")}</span>}
        </Button>
      );
    }
    return (
      <Button
        size="sm"
        variant="ghost"
        title={`${tx(t, "archive", "Archive")} — ${exam.title}`}
        aria-label={`${tx(t, "archive", "Archive")} — ${exam.title}`}
        className={compact ? undefined : "min-h-9 w-full justify-center"}
        onClick={() => setArchiveTarget(exam)}
      >
        <Archive className="size-4 shrink-0" aria-hidden />
        {!compact && <span className="truncate">{tx(t, "archive", "Archive")}</span>}
      </Button>
    );
  }

  function handleDuplicate(id: string) {
    if (clone.isPending) return;
    clone.mutate(id, {
      onSuccess: (res) => {
        toast.success(tx(t, "duplicatedDraft", "Duplicated as a draft — audio and images are not copied."));
        router.push(`/exam-builder/${res.id}`);
      },
      onError: (e) => toast.error(err(e, tc("unknownError"))),
    });
  }

  return (
    <div className="min-w-0 w-full">
      <PageHeader
        title={tx(t, "examsTitle", "Exams")}
        description={tx(
          t,
          "examsSubtitle",
          "Drafts and published exams in one place — create, edit, preview, duplicate.",
        )}
        actions={
          <span className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (items.length > 0) {
                  setBulkImportTarget(items[0]);
                } else if (all.length > 0) {
                  setBulkImportTarget(all[0]);
                } else {
                  toast.info(tx(t, "emptyHint", "Iltimos, avval imtihon yarating"));
                }
              }}
              className="border-brand/40 text-brand hover:bg-brand-hover/10 font-medium"
            >
              <Zap className="size-3.5 mr-1 text-brand" aria-hidden />
              {tx(t, "bulkImportTitle", "⚡️ Tezkor Kiritish (Bulk Paste)")}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
              <FileUp aria-hidden />
              {tx(t, "jsonImportTitle", "Import JSON")}
            </Button>
            <Link href="/exam-builder/new">
              <Button
                size="sm"
                className="bg-brand hover:bg-brand-hover text-brand-fg font-semibold shadow-sm"
              >
                <Plus aria-hidden />
                {tx(t, "createExam", "Create Exam")}
              </Button>
            </Link>
          </span>
        }
      />

      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <div
          role="tablist"
          aria-label={tx(t, "lifecycleFilter", "Exam status")}
          className="grid w-full grid-cols-3 gap-1 rounded-control border border-border bg-bg-subtle p-1 sm:inline-flex sm:w-auto"
        >
          {(
            [
              { id: "all", label: `${tx(t, "tabAll", "All")} (${counts.all})` },
              { id: "drafts", label: `${tx(t, "tabDrafts", "Drafts")} (${counts.drafts})` },
              { id: "published", label: `${tx(t, "tabPublished", "Published")} (${counts.published})` },
              { id: "validated", label: `${tx(t, "lifecycleValidated", "Validated")} (${counts.validated})` },
              { id: "archived", label: `${tx(t, "lifecycleArchived", "Archived")} (${counts.archived})` },
            ] as const
          ).map((st) => {
            const active = tab === st.id;
            return (
              <button
                key={st.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(st.id)}
                className={cn(
                  "relative min-h-9 truncate rounded-field px-3 text-xs font-semibold tabular-nums transition-colors sm:text-sm",
                  active ? "text-fg" : "text-fg-muted hover:text-fg",
                )}
              >
                {active ? (
                  <SharedTabPill
                    layoutId="exam-builder-status-pill"
                    className="rounded-field border border-brand/25 bg-surface shadow-e1"
                  />
                ) : null}
                <span className="relative z-10">{st.label}</span>
              </button>
            );
          })}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
          <Select value={typeFilter} onValueChange={(v) => setTypeFilter(v as BuilderTypeFilter)}>
            <SelectTrigger className="h-10 w-full min-w-0 sm:w-44" aria-label={tx(t, "filterType", "Filter by type")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{tx(t, "allTypes", "All types")}</SelectItem>
              {EXAM_TYPES.map((ty) => (
                <SelectItem key={ty} value={ty}>
                  {EXAM_TYPE_LABEL[ty]}
                </SelectItem>
              ))}
              <SelectItem value="general_english">General English</SelectItem>
            </SelectContent>
          </Select>
          <Select value={levelFilter} onValueChange={setLevelFilter}>
            <SelectTrigger className="h-10 w-full min-w-0 sm:w-40" aria-label={tx(t, "filterLevel", "Filter by level")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{tx(t, "allLevels", "All levels")}</SelectItem>
              {levels.map((lv) => (
                <SelectItem key={lv} value={lv}>
                  {lv}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="relative mb-4">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" aria-hidden />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={tx(t, "searchExams", "Search by title…")}
          aria-label={tx(t, "searchExams", "Search by title…")}
          className="pl-9 pr-9"
        />
        {search && (
          <button
            onClick={() => setSearch("")}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-fg-muted hover:bg-surface-hover"
            aria-label={tx(t, "clearSearch", "Clear search")}
          >
            <X className="size-4" aria-hidden />
          </button>
        )}
      </div>

      {examsQ.isError ? (
        <ErrorState
          title={tx(t, "examsLoadFailed", "Couldn't load exams.")}
          action={
            <Button variant="outline" size="sm" onClick={() => examsQ.refetch()}>
              {tc("retry")}
            </Button>
          }
        />
      ) : examsQ.isLoading ? (
        <div role="status" aria-label={tx(t, "loading", "Loading")} data-testid="exam-builder-skeleton">
          <div className="space-y-3 md:hidden">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="space-y-3 rounded-card border border-border bg-surface p-3.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <Skeleton className="h-4 w-3/4" />
                    <Skeleton className="h-3 w-1/2" />
                  </div>
                  <Skeleton className="h-5 w-16 rounded-full" />
                </div>
                <Skeleton className="h-3 w-2/3" />
                <div className="grid grid-cols-2 gap-1.5">
                  <Skeleton className="h-9 w-full rounded-field" />
                  <Skeleton className="h-9 w-full rounded-field" />
                </div>
              </div>
            ))}
          </div>
          <div className="hidden overflow-hidden rounded-card border border-border bg-surface md:block">
            <div className="divide-y divide-border">
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <div key={n} className="flex items-center justify-between gap-4 px-4 py-3.5">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <Skeleton className="h-4 w-56" />
                    <Skeleton className="h-3 w-36" />
                  </div>
                  <Skeleton className="h-5 w-20 rounded-full" />
                  <Skeleton className="h-4 w-24" />
                  <div className="flex items-center gap-1.5">
                    <Skeleton className="h-8 w-16 rounded-field" />
                    <Skeleton className="h-8 w-8 rounded-field" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : all.length === 0 && allGe.length === 0 ? (
        <EmptyState
          icon={FilePlus2}
          title={tx(t, "createFirst", "Create your first exam.")}
          description={tx(t, "emptyHint", "Create your first exam — it starts as a draft, publish when ready.")}
          action={
            <Link href="/exam-builder/new">
              <Button size="sm">
                <Plus aria-hidden />
                {tx(t, "createExam", "Create Exam")}
              </Button>
            </Link>
          }
        />
      ) : items.length === 0 && geItems.length === 0 ? (
        <EmptyState
          icon={Search}
          title={tx(t, "noFilterMatch", "No exams match your filters.")}
          action={
            <Button size="sm" variant="outline" onClick={clearFilters}>
              {tx(t, "clearFilters", "Clear filters")}
            </Button>
          }
        />
      ) : (
        <>
        <div className="space-y-3 md:hidden">
          {geItems.map((ge) => {
            const isEntry = ge.examSubtype === "ielts_entry_exam";
            return (
              <article key={`ge-${ge.id}`} className="min-w-0 rounded-card border border-border bg-surface p-3" data-testid={`ge-builder-card-${ge.id}`}>
                <div className="flex min-w-0 items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 font-medium text-fg" title={ge.title}>
                      {ge.title}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-fg-muted">
                      {isEntry ? tx(t, "entryExamBadge", "IELTS Entry Exam") : "General English"} · {ge.targetLevel || "A1–C1"}
                    </p>
                  </div>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <Badge variant={ge.isPublished ? "success" : "warning"}>
                      {ge.isPublished ? tx(t, "published", "Published") : tx(t, "draft", "Draft")}
                    </Badge>
                    {!ge.isPublished && (
                      <Badge
                        variant="neutral"
                        className="text-[10px]"
                        title={tx(t, "pinOnlyDraftHint", "Hidden from /mock — students can only open it via Live Room PIN.")}
                      >
                        {tx(t, "pinOnlyDraftBadge", "PIN-only (Draft)")}
                      </Badge>
                    )}
                    <Badge variant="brand">{isEntry ? tx(t, "entryExamBadge", "IELTS Entry Exam") : "General English"}</Badge>
                  </span>
                </div>
                <p className="mt-2 text-xs text-fg-muted tabular-nums">
                  {isEntry ? 4 : 3} {tx(t, "sections", "sections")} · {ge.counts.total} {tx(t, "questions", "questions")} · {ge.durationMinutes} min
                </p>
                <div className="mt-2.5 grid grid-cols-2 gap-1.5">
                  <Button
                    size="sm"
                    variant={ge.isPublished ? "outline" : "primary"}
                    className={ge.isPublished ? "min-h-9 w-full justify-center text-xs" : "min-h-9 w-full justify-center text-xs bg-brand hover:bg-brand-hover text-brand-fg"}
                    loading={geBusyId === ge.id}
                    onClick={() => void handleToggleGePublish(ge)}
                  >
                    <Globe className="size-3.5 shrink-0" aria-hidden />
                    <span className="truncate">{ge.isPublished ? tx(t, "unpublish", "Unpublish") : tx(t, "publish", "Publish")}</span>
                  </Button>
                  <Link
                    href={`/exam-builder/${encodeURIComponent(ge.id)}/entry-results`}
                    className={cn(buttonVariants({ variant: "outline", size: "sm" }), "min-h-9 w-full justify-center text-xs")}
                  >
                    <BarChart3 className="size-3.5 shrink-0" aria-hidden />
                    <span className="truncate">{tx(t, "entryResultsBtn", "Results")}</span>
                  </Link>
                  <Link
                    href={`/mock?tab=live&examId=${encodeURIComponent(ge.id)}`}
                    className={cn(buttonVariants({ variant: "outline", size: "sm" }), "min-h-9 w-full justify-center text-xs")}
                  >
                    <Radio className="size-3.5 shrink-0" aria-hidden />
                    <span className="truncate">{tx(t, "liveRoomPin", "Live Room (PIN)")}</span>
                  </Link>
                  <Link
                    href={`/mock/general-english/${encodeURIComponent(ge.id)}?preview=1`}
                    className={cn(buttonVariants({ variant: "outline", size: "sm" }), "min-h-9 w-full justify-center text-xs")}
                  >
                    <Eye className="size-3.5 shrink-0" aria-hidden />
                    <span className="truncate">{tx(t, "preview", "Preview")}</span>
                  </Link>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="min-h-9 w-full justify-center"
                    onClick={() => handleExportGe(ge)}
                  >
                    <Download className="size-4 shrink-0" aria-hidden />
                    <span className="truncate">{tx(t, "downloadJson", "Download JSON")}</span>
                  </Button>
                  {canDelete && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="min-h-9 w-full justify-center"
                      loading={geBusyId === ge.id}
                      onClick={() => setDeleteGeTarget(ge)}
                    >
                      <Trash2 className="size-4 shrink-0 text-danger" aria-hidden />
                      <span className="truncate">{tc("delete")}</span>
                    </Button>
                  )}
                </div>
              </article>
            );
          })}
          {items.map((e) => (
            <article key={e.id} className="min-w-0 rounded-card border border-border bg-surface p-3">
              <div className="flex min-w-0 items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-fg" title={e.title}>
                    {e.title}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-fg-muted">
                    {EXAM_TYPE_LABEL[e.type]} · {e.level?.trim() || "—"}
                  </p>
                </div>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  <LifecycleBadge state={lifecycleOf(e)} />
                  {e.imported && (
                    <Badge variant="info" title={`${e.imported.packageId} · r${e.imported.revision}`}>
                      {tx(t, "aiImported", "AI imported")}
                    </Badge>
                  )}
                  {needsContent(e) && (
                    <Badge variant="warning">{tx(t, "needsContent", "Needs content")}</Badge>
                  )}
                </span>
              </div>
              <p className="mt-2 text-xs text-fg-muted tabular-nums">
                {e.skills.length} {tx(t, "sections", "sections")} · {e.questionCount}{" "}
                {e.questionCount === 1 ? tx(t, "questionOne", "question") : tx(t, "questions", "questions")}
                {e.durationMinutes != null && <span> · {e.durationMinutes} min</span>}
                <span> · {e.price > 0 ? formatMoney(e.price) : tx(t, "free", "Free")}</span>
              </p>
              <div className="mt-2.5 grid grid-cols-2 gap-1.5">
                {lifecycleActions(lifecycleOf(e)).canTogglePublish && <Button
                  size="sm"
                  variant={e.isPublished ? "outline" : "primary"}
                  className={e.isPublished ? "min-h-9 w-full justify-center text-xs" : "min-h-9 w-full justify-center text-xs bg-brand hover:bg-brand-hover text-brand-fg"}
                  loading={updateExam.isPending && updateExam.variables?.id === e.id}
                  onClick={() => handleTogglePublish(e)}
                  title={e.isPublished ? tx(t, "unpublish", "Unpublish") : tx(t, "publish", "Publish")}
                >
                  <Globe className="size-3.5 shrink-0" aria-hidden />
                  <span className="truncate">{e.isPublished ? tx(t, "unpublish", "Unpublish") : tx(t, "publish", "Publish")}</span>
                </Button>}
                <Button
                  size="sm"
                  variant="subtle"
                  className="min-h-9 w-full justify-center text-xs border border-brand/40 bg-brand-subtle/30 text-brand hover:bg-brand-subtle/50"
                  onClick={() => setQuickEditTarget(e)}
                  title={tx(t, "questionsTitle", "Questions")}
                >
                  <Sparkles className="size-3.5 shrink-0 text-brand" aria-hidden />
                  <span className="truncate">{tx(t, "questionsTitle", "Questions")}</span>
                </Button>
                <Button
                  size="sm"
                  variant="subtle"
                  className="min-h-9 w-full justify-center text-xs border border-brand/30 bg-brand-subtle/20 text-brand hover:bg-brand-subtle/40"
                  onClick={() => setBulkImportTarget(e)}
                  title={tx(t, "bulkImportTitle", "⚡️ Tezkor Kiritish (Bulk Paste)")}
                >
                  <Zap className="size-3.5 shrink-0 text-brand" aria-hidden />
                  <span className="truncate">Bulk Paste</span>
                </Button>
                <Link href={`/exam-builder/${e.id}`} className="min-w-0">
                  <Button
                    size="sm"
                    aria-label={`${tx(t, "edit", "Edit")} — ${e.title}`}
                    className="min-h-9 w-full justify-center bg-brand/10 text-brand-subtle-fg border border-brand/30 hover:bg-brand-hover/20"
                  >
                    <Pencil className="size-3.5 shrink-0" aria-hidden />
                    <span className="truncate">{tx(t, "edit", "Edit")}</span>
                  </Button>
                </Link>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setPreviewId(e.id)}
                  aria-label={`${tx(t, "preview", "Preview")} — ${e.title}`}
                  className="min-h-9 w-full justify-center"
                >
                  <Eye className="size-3.5 shrink-0" aria-hidden />
                  <span className="truncate">{tx(t, "preview", "Preview")}</span>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  title={`${tx(t, "duplicate", "Duplicate")} — ${e.title}`}
                  aria-label={`${tx(t, "duplicate", "Duplicate")} — ${e.title}`}
                  loading={clone.isPending && clone.variables === e.id}
                  onClick={() => handleDuplicate(e.id)}
                  className="min-h-9 w-full justify-center"
                >
                  <Copy className="size-4 shrink-0" aria-hidden />
                  <span className="truncate">{tx(t, "duplicate", "Duplicate")}</span>
                </Button>
                {e.canEdit && (
                  <Button
                    size="sm"
                    variant="ghost"
                    title={`${tx(t, "exportJson", "Export JSON")} — ${e.title}`}
                    aria-label={`${tx(t, "exportJson", "Export JSON")} — ${e.title}`}
                    loading={exportExam.isPending && exportExam.variables?.examId === e.id}
                    onClick={() => handleExport(e)}
                    className="min-h-9 w-full justify-center"
                  >
                    <Download className="size-4 shrink-0" aria-hidden />
                    <span className="truncate">{tx(t, "exportJson", "Export JSON")}</span>
                  </Button>
                )}
                {e.canEdit && <ArchiveToggle exam={e} compact={false} />}
                {canDeleteMock && (
                  <Button
                    size="sm"
                    variant="ghost"
                    title={`${tc("delete")} — ${e.title}`}
                    aria-label={`${tc("delete")} — ${e.title}`}
                    loading={del.isPending && del.variables === e.id}
                    onClick={() => setDeleteTarget(e)}
                    className="min-h-9 w-full justify-center"
                  >
                    <Trash2 className="size-4 shrink-0 text-danger" aria-hidden />
                    <span className="truncate">{tc("delete")}</span>
                  </Button>
                )}
              </div>
            </article>
          ))}
        </div>
        <div
          tabIndex={0}
          role="region"
          aria-label={tx(t, "examsTitle", "Exams")}
          data-testid="exam-builder-table-wrapper"
          className="hidden w-full max-w-full overflow-x-auto overscroll-x-contain rounded-card border border-border bg-surface md:block"
        >
          <table className="w-full min-w-[740px] border-separate border-spacing-0 bg-surface text-left text-sm">
            <thead className="sticky top-0 z-20 bg-surface">
              <tr className="text-xs uppercase tracking-wide text-fg-subtle">
                <th
                  scope="col"
                  className="sticky left-0 z-30 min-w-[200px] max-w-[280px] border-b border-border bg-surface py-3 pl-5 pr-3 font-semibold"
                >
                  {tx(t, "colTitle", "Exam title")}
                </th>
                <th scope="col" className="border-b border-border bg-surface px-3 py-3 font-semibold">
                  {tx(t, "colType", "Type")}
                </th>
                <th scope="col" className="border-b border-border bg-surface px-3 py-3 font-semibold">
                  {tx(t, "colLevel", "Level")}
                </th>
                <th scope="col" className="border-b border-border bg-surface px-3 py-3 font-semibold">
                  {tx(t, "colStatus", "Status")}
                </th>
                <th scope="col" className="border-b border-border bg-surface px-3 py-3 font-semibold">
                  {tx(t, "colSummary", "Summary")}
                </th>
                <th scope="col" className="border-b border-border bg-surface py-3 pl-3 pr-4 font-semibold">
                  <span className="sr-only">{tx(t, "colActions", "Actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {geItems.map((ge) => {
                const isEntry = ge.examSubtype === "ielts_entry_exam";
                return (
                  <tr
                    key={`ge-${ge.id}`}
                    data-testid={`ge-builder-row-${ge.id}`}
                    className="group transition-colors hover:bg-surface-hover"
                  >
                    <td className="sticky left-0 z-10 min-w-[200px] max-w-[280px] border-b border-border/60 bg-surface py-3 pl-5 pr-3 transition-colors group-hover:bg-surface-hover group-last:border-b-0">
                      <span className="line-clamp-2 font-medium text-fg" title={ge.title}>
                        {ge.title}
                      </span>
                      <span className="mt-0.5 block truncate text-[11px] font-mono text-fg-subtle">
                        ID: {ge.id}
                      </span>
                    </td>
                    <td className="whitespace-nowrap border-b border-border/60 px-3 py-3 group-last:border-b-0">
                      <Badge variant="brand">
                        {isEntry ? tx(t, "entryExamBadge", "IELTS Entry Exam") : "General English"}
                      </Badge>
                    </td>
                    <td className="max-w-[130px] border-b border-border/60 px-3 py-3 text-fg-muted group-last:border-b-0">
                      {ge.targetLevel || "A1–C1"}
                    </td>
                    <td className="border-b border-border/60 px-3 py-3 group-last:border-b-0">
                      <div className="flex flex-col items-start gap-1">
                        <Badge variant={ge.isPublished ? "success" : "warning"} data-testid="exam-lifecycle">
                          {ge.isPublished ? tx(t, "published", "Published") : tx(t, "draft", "Draft")}
                        </Badge>
                        {!ge.isPublished && (
                          <span
                            className="text-[11px] font-medium text-fg-muted whitespace-nowrap"
                            title={tx(t, "pinOnlyDraftHint", "Hidden from /mock — students can only open it via Live Room PIN.")}
                          >
                            {tx(t, "pinOnlyDraftBadge", "PIN-only (Draft)")}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="max-w-[240px] border-b border-border/60 px-3 py-3 text-xs text-fg-muted tabular-nums group-last:border-b-0">
                      {isEntry ? (
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span>
                            A: {ge.counts.partA ?? 15} · B: {ge.counts.partB ?? 15} · C: {ge.counts.partC ?? 38} · D: {ge.counts.partD ?? 5} (/{ge.counts.maxScore ?? 105}) · {ge.durationMinutes} min
                          </span>
                          <label className="inline-flex items-center gap-1 rounded-field border border-border bg-bg-subtle px-1.5 py-0.5 text-[11px]">
                            <span>{tx(t, "entryPassShort", "Pass")}:</span>
                            <input
                              type="number"
                              min={1}
                              max={100}
                              defaultValue={ge.passingScorePercent ?? 70}
                              aria-label={tx(t, "entryPassingScoreLabel", "Passing score (%)")}
                              onBlur={(e) => {
                                const v = Number(e.target.value);
                                if (Number.isFinite(v) && v !== (ge.passingScorePercent ?? 70)) {
                                  void handleUpdateEntryPassingScore(ge, v);
                                }
                              }}
                              className="w-11 bg-transparent text-right font-semibold tabular-nums text-fg outline-none"
                            />
                            <span>%</span>
                          </label>
                        </span>
                      ) : (
                        <>
                          G: {ge.counts.grammar} · R: {ge.counts.reading} · W: {ge.counts.writing} ({ge.counts.total}{" "}
                          {tx(t, "questions", "questions")}) · {ge.durationMinutes} min
                        </>
                      )}
                    </td>
                    <td className="border-b border-border/60 py-3 pl-3 pr-4 group-last:border-b-0">
                      <div className="ml-auto flex max-w-[21rem] flex-col items-end gap-1.5 xl:max-w-[24rem]">
                        <span className="flex flex-wrap items-center justify-end gap-1.5">
                          <Button
                            size="sm"
                            variant={ge.isPublished ? "outline" : "primary"}
                            className={ge.isPublished ? "text-xs" : "text-xs bg-brand hover:bg-brand-hover text-brand-fg"}
                            loading={geBusyId === ge.id}
                            onClick={() => void handleToggleGePublish(ge)}
                            title={ge.isPublished ? tx(t, "unpublish", "Unpublish") : tx(t, "publish", "Publish")}
                            data-testid={`ge-publish-btn-${ge.id}`}
                          >
                            <Globe className="size-3.5 shrink-0" aria-hidden />
                            <span>{ge.isPublished ? tx(t, "unpublish", "Unpublish") : tx(t, "publish", "Publish")}</span>
                          </Button>
                          <Link href={`/exam-builder/${encodeURIComponent(ge.id)}/entry-results`}>
                            <Button size="sm" variant="outline" className="text-xs" data-testid={`entry-results-link-${ge.id}`}>
                              <BarChart3 className="size-3.5 shrink-0" aria-hidden />
                              <span>{tx(t, "entryResultsBtn", "Results")}</span>
                            </Button>
                          </Link>
                          <Link href={`/mock?tab=live&examId=${encodeURIComponent(ge.id)}`}>
                            <Button size="sm" variant="outline" className="text-xs" data-testid={`ge-live-room-link-${ge.id}`}>
                              <Radio className="size-3.5 shrink-0 text-brand" aria-hidden />
                              <span>{tx(t, "liveRoomPin", "Live Room (PIN)")}</span>
                            </Button>
                          </Link>
                          <Link href={`/mock/general-english/${encodeURIComponent(ge.id)}?preview=1`}>
                            <Button size="sm" variant="outline" className="text-xs" data-testid={`ge-preview-link-${ge.id}`}>
                              <Eye className="size-3.5 shrink-0" aria-hidden />
                              <span>{tx(t, "preview", "Preview")}</span>
                            </Button>
                          </Link>
                        </span>
                        <span className="inline-flex flex-nowrap items-center justify-end gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            title={`${tx(t, "downloadJson", "Download JSON")} — ${ge.title}`}
                            aria-label={`${tx(t, "downloadJson", "Download JSON")} — ${ge.title}`}
                            data-testid={`ge-export-btn-${ge.id}`}
                            onClick={() => handleExportGe(ge)}
                          >
                            <Download className="size-4" aria-hidden />
                          </Button>
                          {canDelete && (
                            <Button
                              size="sm"
                              variant="ghost"
                              title={`${tc("delete")} — ${ge.title}`}
                              aria-label={`${tc("delete")} — ${ge.title}`}
                              data-testid={`ge-delete-btn-${ge.id}`}
                              loading={geBusyId === ge.id}
                              onClick={() => setDeleteGeTarget(ge)}
                            >
                              <Trash2 className="size-4 text-danger" aria-hidden />
                            </Button>
                          )}
                        </span>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {items.map((e) => (
                <tr
                  key={e.id}
                  data-testid={`mock-builder-row-${e.id}`}
                  className="group transition-colors hover:bg-surface-hover"
                >
                  <td className="sticky left-0 z-10 min-w-[200px] max-w-[280px] border-b border-border/60 bg-surface py-3 pl-5 pr-3 transition-colors group-hover:bg-surface-hover group-last:border-b-0">
                    <span className="line-clamp-2 font-medium text-fg" title={e.title}>
                      {e.title}
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] font-mono text-fg-subtle">
                      ID: {e.id}
                    </span>
                    {e.isDemo && (
                      <span className="mt-0.5 inline-block text-[11px] text-fg-subtle">
                        {tx(t, "demoBadge", "Demo")}
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap border-b border-border/60 px-3 py-3 text-fg-muted group-last:border-b-0">
                    {EXAM_TYPE_LABEL[e.type]}
                  </td>
                  <td className="max-w-[130px] border-b border-border/60 px-3 py-3 text-fg-muted group-last:border-b-0">
                    {e.level?.trim() || "—"}
                  </td>
                  <td className="border-b border-border/60 px-3 py-3 group-last:border-b-0">
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      <LifecycleBadge state={lifecycleOf(e)} />
                      {e.imported && (
                        <Badge variant="info" title={`${e.imported.packageId} · r${e.imported.revision}`}>
                          {tx(t, "aiImported", "AI imported")}
                        </Badge>
                      )}
                      {needsContent(e) && (
                        <Badge variant="warning">
                          {tx(t, "needsContent", "Needs content")}
                        </Badge>
                      )}
                    </span>
                  </td>
                  <td className="max-w-[240px] border-b border-border/60 px-3 py-3 text-xs text-fg-muted tabular-nums group-last:border-b-0">
                    {e.skills.length} {tx(t, "sections", "sections")} · {e.questionCount}{" "}
                    {e.questionCount === 1 ? tx(t, "questionOne", "question") : tx(t, "questions", "questions")}
                    {e.durationMinutes != null && <span> · {e.durationMinutes} min</span>}
                    <span> · {e.price > 0 ? formatMoney(e.price) : tx(t, "free", "Free")}</span>
                  </td>
                  <td className="border-b border-border/60 py-3 pl-3 pr-4 group-last:border-b-0">
                    {/* Grouped into primary action row + non-wrapping icon utility row so Delete never orphans below. */}
                    <div className="ml-auto flex max-w-[21rem] flex-col items-end gap-1.5 xl:max-w-[24rem]">
                      <span className="flex flex-wrap items-center justify-end gap-1.5">
                        {lifecycleActions(lifecycleOf(e)).canTogglePublish && <Button
                          size="sm"
                          variant={e.isPublished ? "outline" : "primary"}
                          className={e.isPublished ? "text-xs" : "text-xs bg-brand hover:bg-brand-hover text-brand-fg"}
                          loading={updateExam.isPending && updateExam.variables?.id === e.id}
                          onClick={() => handleTogglePublish(e)}
                          title={e.isPublished ? tx(t, "unpublish", "Unpublish") : tx(t, "publish", "Publish")}
                        >
                          <Globe className="size-3.5 shrink-0" aria-hidden />
                          <span>{e.isPublished ? tx(t, "unpublish", "Unpublish") : tx(t, "publish", "Publish")}</span>
                        </Button>}
                        <Button
                          size="sm"
                          variant="subtle"
                          className="text-xs border border-brand/40 bg-brand-subtle/30 text-brand hover:bg-brand-subtle/50"
                          onClick={() => setQuickEditTarget(e)}
                          title={tx(t, "questionsTitle", "Questions")}
                        >
                          <Sparkles className="size-3.5 shrink-0 text-brand" aria-hidden />
                          <span>{tx(t, "questionsTitle", "Questions")}</span>
                        </Button>
                        <Button
                          size="sm"
                          variant="subtle"
                          className="text-xs border border-brand/30 bg-brand-subtle/20 text-brand hover:bg-brand-subtle/40"
                          onClick={() => setBulkImportTarget(e)}
                          title={tx(t, "bulkImportTitle", "⚡️ Tezkor Kiritish (Bulk Paste)")}
                        >
                          <Zap className="size-3.5 shrink-0 text-brand" aria-hidden />
                          <span>Bulk</span>
                        </Button>
                        <Link href={`/exam-builder/${e.id}`}>
                          <Button
                            size="sm"
                            aria-label={`${tx(t, "edit", "Edit")} — ${e.title}`}
                            className="bg-brand/10 text-brand-subtle-fg border border-brand/30 hover:bg-brand-hover/20"
                          >
                            <Pencil className="size-3.5" aria-hidden />
                            {tx(t, "edit", "Edit")}
                          </Button>
                        </Link>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setPreviewId(e.id)}
                          aria-label={`${tx(t, "preview", "Preview")} — ${e.title}`}
                        >
                          <Eye className="size-3.5" aria-hidden />
                          {tx(t, "preview", "Preview")}
                        </Button>
                      </span>
                      <span className="inline-flex flex-nowrap items-center justify-end gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          title={`${tx(t, "duplicate", "Duplicate")} — ${e.title}`}
                          aria-label={`${tx(t, "duplicate", "Duplicate")} — ${e.title}`}
                          loading={clone.isPending && clone.variables === e.id}
                          onClick={() => handleDuplicate(e.id)}
                        >
                          <Copy className="size-4" aria-hidden />
                        </Button>
                        {e.canEdit && (
                          <Button
                            size="sm"
                            variant="ghost"
                            title={`${tx(t, "downloadJson", "Download JSON")} — ${e.title}`}
                            aria-label={`${tx(t, "downloadJson", "Download JSON")} — ${e.title}`}
                            loading={exportExam.isPending && exportExam.variables?.examId === e.id}
                            onClick={() => handleExport(e)}
                          >
                            <Download className="size-4" aria-hidden />
                          </Button>
                        )}
                        {e.canEdit && <ArchiveToggle exam={e} compact />}
                        {canDeleteMock && (
                          <Button
                            size="sm"
                            variant="ghost"
                            title={`${tc("delete")} — ${e.title}`}
                            aria-label={`${tc("delete")} — ${e.title}`}
                            data-testid={`mock-delete-btn-${e.id}`}
                            loading={del.isPending && del.variables === e.id}
                            onClick={() => setDeleteTarget(e)}
                          >
                            <Trash2 className="size-4 text-danger" aria-hidden />
                          </Button>
                        )}
                      </span>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}

      {previewId && <PreviewDialog examId={previewId} onClose={() => setPreviewId(null)} />}

      <JsonImportDialog open={importOpen} onClose={() => setImportOpen(false)} />

      {quickEditTarget && (
        <ExamQuestionsEditorDialog
          open={!!quickEditTarget}
          onClose={() => setQuickEditTarget(null)}
          exam={quickEditTarget}
          onSuccess={() => examsQ.refetch()}
        />
      )}

      {bulkImportTarget && (
        <BulkQuestionImporterModal
          open={!!bulkImportTarget}
          onClose={() => setBulkImportTarget(null)}
          examId={bulkImportTarget.id}
          examTitle={bulkImportTarget.title}
          onQuestionsImported={handleDirectBulkImport}
        />
      )}

      <ConfirmDialog
        open={archiveTarget != null}
        title={`${tx(t, "archive", "Archive")} — “${archiveTarget?.title ?? ""}”?`}
        description={tx(
          t,
          "archiveConfirm",
          "Students can no longer find or start this exam. Attempts, answers and results are kept, and you can restore it later as a draft.",
        )}
        confirmLabel={tx(t, "archive", "Archive")}
        loading={archiveExam.isPending}
        onCancel={() => setArchiveTarget(null)}
        onConfirm={() => {
          const target = archiveTarget;
          if (!target) return;
          archiveExam.mutate(target.id, {
            onSuccess: () => {
              toast.success(tx(t, "archived", "Exam archived — results are kept."));
              setArchiveTarget(null);
            },
            onError: (error) => toast.error(err(error, tc("unknownError"))),
          });
        }}
      />

      <ConfirmDialog
        open={deleteTarget != null && canDelete}
        title={`${tc("delete")} — “${deleteTarget?.title ?? ""}”?`}
        description={tx(
          t,
          "deleteExamConfirm",
          "Permanently deletes this exam, its content, and its audio and images. This is not archiving and cannot be undone.",
        )}
        confirmLabel={tc("delete")}
        loading={del.isPending}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          const target = deleteTarget;
          if (!target || !canDelete) return;
          del.mutate(target.id, {
            onSuccess: () => {
              toast.success(tx(t, "deleted", "Exam deleted"));
              setDeleteTarget(null);
            },
            onError: (er) => toast.error(err(er, tc("unknownError"))),
          });
        }}
      />

      <ConfirmDialog
        open={deleteGeTarget != null && canDelete}
        title={`${tc("delete")} — “${deleteGeTarget?.title ?? ""}”?`}
        description={tx(
          t,
          "deleteExamConfirm",
          "Permanently deletes this exam, its content, and its audio and images. This is not archiving and cannot be undone.",
        )}
        confirmLabel={tc("delete")}
        loading={geBusyId === deleteGeTarget?.id}
        onCancel={() => setDeleteGeTarget(null)}
        onConfirm={() => {
          if (!deleteGeTarget || !canDelete) return;
          void handleDeleteGeExam(deleteGeTarget);
        }}
      />
    </div>
  );
}
