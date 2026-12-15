"use client";

import * as React from "react";
import {
  ArrowLeft,
  CheckCircle2,
  ClipboardList,
  Columns2,
  Copy,
  Download,
  Eye,
  FileJson,
  Library,
  Loader2,
  ShieldCheck,
  Rocket,
  Save,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ErrorState, Skeleton } from "@/components/ui/feedback";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PreviewDialog } from "@/components/exam-builder/PreviewDialog";
import { StudentPreview, type PreviewGroup } from "@/components/exam-builder/StudentPreview";
import { ImportProvenanceDialog } from "@/components/exam-builder/ImportProvenanceDialog";
import { SmartBulkImportModal } from "@/components/exam-builder/SmartBulkImportModal";
import { JsonImportDialog } from "@/components/exam-builder/JsonImportDialog";
import { ExportExamDialog } from "@/components/exam-builder/ExportExamDialog";
import { QuestionBankDialog } from "@/components/exam-builder/QuestionBankDialog";
import { LIFECYCLE_BADGE, lifecycleActions, lifecycleOf } from "./lifecycle";
import {
  useCloneMockExam,
  useExamImportProvenance,
  useMockExam,
  useMockReadiness,
  useResolveImportIssue,
  useExamLifecycle,
} from "@/hooks/use-mock";
import { ApiError } from "@/lib/api-client";
import { examContentUnits } from "@/lib/exam-content-units";
import type { MockExamDetail } from "@/lib/types";
import { examClientChecks, groupIssueCount, groupSourceStatuses } from "./checks";
import { GroupEditor } from "./GroupEditor";
import { ListeningPartEditor } from "./ListeningPartEditor";
import { ListeningSectionPanel } from "./ListeningSectionPanel";
import { ReadingPassageEditor } from "./ReadingPassageEditor";
import { ReadingSectionPanel } from "./ReadingSectionPanel";
import { SpeakingSectionPanel } from "./SpeakingSectionPanel";
import { SpeakingTaskEditor } from "./SpeakingTaskEditor";
import { WritingSectionPanel } from "./WritingSectionPanel";
import { WritingTaskEditor } from "./WritingTaskEditor";
import { OverviewPanel } from "./OverviewPanel";
import { reviewBlockerCount } from "./review-blockers";
import { ReviewPanel } from "./ReviewPanel";
import { SectionPanel } from "./SectionPanel";
import { Sidebar } from "./Sidebar";
import { BuilderStepper } from "./BuilderStepper";
import { builderSteps, stepForSelection, type BuilderStep, type StepId } from "./builder-steps";
import {
  SKILL_META,
  questionCountLabel,
  selectionKey,
  tx,
  type LivePreviewDraft,
  type RegisterSaveFn,
  type SaveDraftOptions,
  type Selection,
} from "./types";

const AUTO_SAVE_DEBOUNCE_MS = 2500;

function serverGroupToPreview(group: MockExamDetail["sections"][number]["groups"][number]): PreviewGroup {
  return {
    id: group.id,
    stimulusRef: group.stimulusRef,
    partNumber: group.partNumber,
    title: group.title,
    instructions: group.instructions,
    passageText: group.passageText,
    contentHtml: group.contentHtml,
    contentLayout: group.contentLayout,
    optionsReusable: group.optionsReusable,
    hasAudio: group.hasAudio,
    imageUrl: group.imageUrl,
    questions: group.questions.map((q) => ({
      id: q.id,
      number: q.number,
      displayNumber: q.displayNumber,
      displayNumberEnd: q.displayNumberEnd,
      type: q.type,
      prompt: q.prompt || "(empty question)",
      options: q.options,
      points: q.points,
      wordLimit: q.wordLimit,
      answerRule: q.answerRule ?? null,
    })),
  };
}

type ItemStatus = "ready" | "attention" | "empty";

function groupStatus(issues: number, questionCount: number): ItemStatus {
  if (issues > 0) return "attention";
  if (questionCount === 0) return "empty";
  return "ready";
}

function StatusChip({ status, issueCount }: { status: ItemStatus; issueCount?: number }) {
  if (status === "ready")
    return (
      <Badge variant="success">
        <CheckCircle2 className="size-3" aria-hidden />
        Ready
      </Badge>
    );
  if (status === "attention")
    return (
      <Badge variant="danger">
        <XCircle className="size-3" aria-hidden />
        {issueCount && issueCount > 1 ? `${issueCount} issues` : "Needs attention"}
      </Badge>
    );
  return <Badge variant="warning">Empty</Badge>;
}

/** Slim context bar: WHAT am I editing + secondary question info. Never just "Edit". */
function EditorContextBar({ detail, selection }: { detail: MockExamDetail; selection: Selection }) {
  const t = useTranslations("examBuilder");
  if (selection.kind === "overview") {
    return (
      <ContextShell
        primary={tx(t, "overview", "Overview")}
        secondary={`${tx(t, "examSettings", "Exam settings")} · ${questionCountLabel(t, detail.questionCount)}`}
      />
    );
  }
  if (selection.kind === "review") {
    return (
      <ContextShell
        primary={tx(t, "review", "Review")}
        secondary={tx(t, "reviewHint", "Automatic checks before publishing. Fix every error, then publish.")}
      />
    );
  }
  if (selection.kind === "publish") {
    return (
      <ContextShell
        primary={tx(t, "publish", "Publish")}
        secondary={`${detail.title} · ${questionCountLabel(t, detail.questionCount)}`}
        trailing={
          <Badge variant={LIFECYCLE_BADGE[lifecycleOf(detail)].variant}>
            {tx(t, LIFECYCLE_BADGE[lifecycleOf(detail)].key, LIFECYCLE_BADGE[lifecycleOf(detail)].fallback)}
          </Badge>
        }
      />
    );
  }
  if (selection.kind === "section") {
    const s = detail.sections.find((x) => x.id === selection.sectionId);
    if (!s) return null;
    const meta = SKILL_META[s.skill];
    const units = examContentUnits(s.groups, s.skill, detail.type !== "multilevel");
    const sources = groupSourceStatuses(s.groups, s.skill, detail.type !== "multilevel");
    const qs = s.groups.reduce((a, g) => a + g.questions.length, 0);
    const issues = s.groups.reduce((a, g) => a + groupIssueCount(g, s.skill, sources.get(g.id)), 0);
    const status: ItemStatus = s.groups.length === 0 ? "empty" : groupStatus(issues, qs);
    return (
      <ContextShell
        primary={<span>{meta.label ?? (s.skill.charAt(0).toUpperCase() + s.skill.slice(1))}</span>}
        secondary={`${units.length} ${(units.length === 1 ? meta.unit : meta.units).toLowerCase()} · ${qs} ${tx(t, qs === 1 ? "questionOne" : "questions", qs === 1 ? "question" : "questions")}`}
        trailing={<StatusChip status={status} issueCount={issues} />}
      />
    );
  }
  // group
  for (const s of detail.sections) {
    const gi = s.groups.findIndex((g) => g.id === selection.groupId);
    if (gi < 0) continue;
    const g = s.groups[gi];
    const meta = SKILL_META[s.skill];
    const unit = examContentUnits(s.groups, s.skill, detail.type !== "multilevel")
      .find((item) => item.groups.some((group) => group.id === g.id));
    const label = g.title?.trim() || `${meta.unit} ${unit?.number ?? gi + 1}`;
    const source = groupSourceStatuses(s.groups, s.skill, detail.type !== "multilevel").get(g.id);
    const issues = groupIssueCount(g, s.skill, source);
    const nums = [...new Set(g.questions.flatMap((q) => [
      q.displayNumber ?? q.number, q.displayNumberEnd ?? q.displayNumber ?? q.number,
    ]))].sort((a, b) => a - b);
    const range =
      nums.length > 1
        ? `${tx(t, "questionsTitle", "Questions")} ${nums[0]}–${nums[nums.length - 1]}`
        : nums.length === 1
          ? `${tx(t, "questionsTitle", "Questions")} ${nums[0]}`
          : tx(t, "noQuestionsHint", "No questions yet — add one manually or use Import to paste many at once.");
    return (
      <ContextShell
        primary={
          <>
            <span className="font-normal text-fg-muted">{meta.label ?? s.skill}</span>
            <span aria-hidden className="font-normal text-fg-subtle">
              {" / "}
            </span>
            {label}
          </>
        }
        secondary={`${questionCountLabel(t, g.questions.length)} · ${range}`}
        trailing={<StatusChip status={groupStatus(issues, g.questions.length)} issueCount={issues} />}
      />
    );
  }
  return null;
}

function ContextShell({
  primary,
  secondary,
  trailing,
}: {
  primary: React.ReactNode;
  secondary: string;
  trailing?: React.ReactNode;
}) {
  return (
    <div className="mb-3 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border pb-2.5 sm:gap-x-3">
      <h2 className="min-w-0 max-w-full flex-1 truncate text-[15px] font-bold text-fg sm:flex-none">{primary}</h2>
      <span className="shrink-0">{trailing}</span>
      <p className="w-full min-w-0 break-words text-xs text-fg-muted sm:ml-auto sm:w-auto sm:max-w-[60%] sm:truncate sm:text-right">
        {secondary}
      </p>
    </div>
  );
}

/**
 * Unified desktop builder shell: persistent outline sidebar + main editor +
 * compact sticky top toolbar. Server-backed editing — every Save persists
 * immediately, the exam stays DRAFT (unpublished) until Publish passes validation.
 */
export function ExamBuilder({ examId }: { examId: string }) {
  const t = useTranslations("examBuilder");
  const tc = useTranslations("common");
  const examQ = useMockExam(examId);
  const [selection, setSelection] = React.useState<Selection>({ kind: "overview" });
  const [previewOpen, setPreviewOpen] = React.useState(false);
  const [previewed, setPreviewed] = React.useState(false);
  const [chosenStep, setChosenStep] = React.useState<StepId | null>(null);
  const [provenanceOpen, setProvenanceOpen] = React.useState(false);
  const [smartImportOpen, setSmartImportOpen] = React.useState(false);
  const [jsonImportOpen, setJsonImportOpen] = React.useState(false);
  const [exportOpen, setExportOpen] = React.useState(false);
  const [bankOpen, setBankOpen] = React.useState(false);
  const validateExam = useExamLifecycle("validate");
  const restoreExam = useExamLifecycle("restore");
  const [resolvingId, setResolvingId] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [dirty, setDirty] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = React.useState<Date | null>(null);
  const [pendingSel, setPendingSel] = React.useState<Selection | null>(null);
  const [pendingExit, setPendingExit] = React.useState(false);
  const [splitPreview, setSplitPreview] = React.useState(false);
  const [liveDraft, setLiveDraft] = React.useState<LivePreviewDraft | null>(null);
  const [editSeq, setEditSeq] = React.useState(0);
  const editSeqRef = React.useRef(0);
  const saveRef = React.useRef<((opts?: SaveDraftOptions) => Promise<boolean>) | null>(null);
  const savingRef = React.useRef(false);
  const savePromiseRef = React.useRef<Promise<boolean> | null>(null);
  const lastAutoSaveSeqRef = React.useRef(0);
  const topAnchorRef = React.useRef<HTMLDivElement | null>(null);
  const firstRenderRef = React.useRef(true);

  const detail = examQ.data;
  const router = useRouter();
  const clone = useCloneMockExam();
  const provQ = useExamImportProvenance(examId, true);
  const readinessQ = useMockReadiness(examId);
  const resolveMut = useResolveImportIssue(examId);
  // Same open-issue source the Review panel and the Publish gate use, so the
  // toolbar/sidebar badge and the panel always show one number.
  const openImportIssues = provQ.data
    ? provQ.data.issues.filter((issue) => issue.status !== "resolved").length
    : null;

  function handleResolveIssue(issueId: string) {
    if (resolveMut.isPending) return;
    setResolvingId(issueId);
    resolveMut.mutate(issueId, {
      onSuccess: () => {
        setResolvingId(null);
        toast.success(tx(t, "issueResolvedToast", "Issue resolved."));
      },
      onError: (e) => {
        setResolvingId(null);
        toast.error(e instanceof ApiError ? `${e.message} (${e.code})` : tc("unknownError"));
      },
    });
  }
  const blockers = React.useMemo(
    () =>
      reviewBlockerCount(
        examClientChecks(detail?.sections ?? [], detail?.profile ?? "practice", detail?.type).filter(
          (c) => c.level === "error",
        ).length,
        readinessQ.data?.items ?? [],
        openImportIssues,
        readinessQ.isError,
      ),
    [detail, openImportIssues, readinessQ.data, readinessQ.isError],
  );

  // Clone is the only manage-view action missing here (ported during the
  // legacy-dialog removal so /exam-builder stays the single authoring path).
  function handleClone() {
    if (clone.isPending) return;
    clone.mutate(examId, {
      onSuccess: (res) => {
        toast.success(tx(t, "duplicatedDraft", "Duplicated as a draft; the original exam remains unchanged."));
        router.push(`/exam-builder/${(res as { id: string }).id}`);
      },
      onError: () => toast.error(tc("unknownError")),
    });
  }

  // Selection points at a deleted entity → fall back to overview (render-time, no effect).
  let effective: Selection = selection;
  if (detail) {
    if (selection.kind === "section" && !detail.sections.some((s) => s.id === selection.sectionId)) {
      effective = { kind: "overview" };
    }
    if (
      selection.kind === "group" &&
      !detail.sections.some((s) => s.groups.some((g) => g.id === selection.groupId))
    ) {
      effective = { kind: "overview" };
    }
  }
  const effKey = selectionKey(effective);
  const steps = React.useMemo(() => (detail ? builderSteps(detail, { previewed, blockers }) : []), [detail, previewed, blockers]);
  const currentStep = stepForSelection(effective, chosenStep);
  function goToStep(step: BuilderStep) {
    setChosenStep(step.id);
    if (step.target.kind === "preview") {
      setPreviewed(true);
      setPreviewOpen(true);
      return;
    }
    requestSelect(step.target.selection);
  }

  // Switching documents scrolls the editor back to top; the shell stays mounted.
  React.useEffect(() => {
    if (firstRenderRef.current) {
      firstRenderRef.current = false;
      return;
    }
    topAnchorRef.current?.scrollIntoView({ block: "start", behavior: "auto" });
  }, [effKey]);

  // Protect sustained work from accidental tab close / reload.
  React.useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const registerSave = React.useCallback<RegisterSaveFn>((fn) => {
    saveRef.current = fn;
  }, []);

  const bumpActivity = React.useCallback(() => {
    editSeqRef.current += 1;
    setEditSeq(editSeqRef.current);
  }, []);

  const handleDirty = React.useCallback(
    (d: boolean) => {
      setDirty(d);
      if (d) {
        setSaveError(null);
        editSeqRef.current += 1;
        setEditSeq(editSeqRef.current);
      }
    },
    [],
  );

  const handleDraftChange = React.useCallback((draft: LivePreviewDraft | null) => {
    setLiveDraft(draft);
    if (draft) {
      editSeqRef.current += 1;
      setEditSeq(editSeqRef.current);
    }
  }, []);

  const isDraftAutoSaveEligible = Boolean(
    detail && !detail.isPublished && lifecycleOf(detail) !== "archived",
  );

  const executeSave = React.useCallback(
    async (opts?: SaveDraftOptions): Promise<boolean> => {
      const silent = opts?.silent === true;
      if (savingRef.current && savePromiseRef.current) {
        return savePromiseRef.current;
      }
      if (!saveRef.current) {
        if (!silent) toast.success(tx(t, "draftSavedIdle", "Draft saved — nothing pending."));
        return true;
      }
      const seqAtStart = editSeqRef.current;
      savingRef.current = true;
      setSaving(true);
      setSaveError(null);
      const run = (async () => {
        try {
          const ok = await saveRef.current!({ silent });
          if (ok) {
            setLastSavedAt(new Date());
            // Only clear dirty when no newer edits arrived while this save was in flight.
            if (editSeqRef.current === seqAtStart) {
              setDirty(false);
            }
            if (!silent) toast.success(tx(t, "draftSaved", "Draft saved."));
            return editSeqRef.current === seqAtStart;
          }
          // Validation or server rejection: edits stay intact in the panel, the
          // indicator switches to the failure state with a Retry action.
          setSaveError(tx(t, "saveFailedDetail", "Changes could not be saved."));
          return false;
        } catch (e) {
          const raw = e instanceof ApiError ? e.message : e instanceof Error ? e.message : null;
          // Never surface raw fetch/network strings to the user as primary copy.
          const looksTechnical =
            !!raw &&
            (raw.includes("Failed to fetch") || raw.startsWith("AxiosError") || raw.includes("NetworkError"));
          const msg = e instanceof ApiError ? raw! : looksTechnical ? tx(t, "saveFailedDetail", "Changes could not be saved.") : raw ?? tc("unknownError");
          setSaveError(msg);
          if (!silent) toast.error(looksTechnical ? tx(t, "saveFailedDetail", "Changes could not be saved.") : msg);
          if (looksTechnical) console.error("[exam-builder] save failed", e);
          return false;
        } finally {
          savingRef.current = false;
          savePromiseRef.current = null;
          setSaving(false);
        }
      })();
      savePromiseRef.current = run;
      return run;
    },
    [t, tc],
  );

  async function handleSaveDraft(): Promise<boolean> {
    return executeSave({ silent: false });
  }

  // Debounced background auto-save (~2.5s after last edit) for draft exams.
  React.useEffect(() => {
    if (!isDraftAutoSaveEligible || !dirty || saving || !saveRef.current) return;
    if (saveError && editSeq <= lastAutoSaveSeqRef.current) return;
    const seqAtSchedule = editSeq;
    const timer = window.setTimeout(() => {
      lastAutoSaveSeqRef.current = seqAtSchedule;
      void executeSave({ silent: true });
    }, AUTO_SAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [isDraftAutoSaveEligible, dirty, saving, saveError, editSeq, executeSave]);

  /** Navigation guard: flush pending draft auto-save seamlessly; only prompt if unsaved edits cannot be auto-persisted. */
  function requestSelect(next: Selection) {
    if (selectionKey(next) === effKey) return;
    if (!dirty) {
      setSelection(next);
      return;
    }
    if (isDraftAutoSaveEligible && !saveError && saveRef.current) {
      void (async () => {
        const ok = await executeSave({ silent: true });
        if (ok) setSelection(next);
        else setPendingSel(next);
      })();
      return;
    }
    setPendingSel(next);
  }

  function requestExit() {
    if (!dirty) {
      router.push("/exam-builder");
      return;
    }
    if (isDraftAutoSaveEligible && !saveError && saveRef.current) {
      void (async () => {
        const ok = await executeSave({ silent: true });
        if (ok) router.push("/exam-builder");
        else setPendingExit(true);
      })();
      return;
    }
    setPendingExit(true);
  }

  if (examQ.isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-12" />
        <div className="flex gap-4">
          <Skeleton className="hidden h-96 w-60 shrink-0 md:block" />
          <Skeleton className="h-96 min-w-0 flex-1" />
        </div>
      </div>
    );
  }
  if (examQ.isError || !detail) {
    return (
      <ErrorState
        title={tc("error")}
        action={
          <Button variant="outline" size="sm" onClick={() => examQ.refetch()}>
            {tc("retry")}
          </Button>
        }
      />
    );
  }

  const activeSection =
    effective.kind === "section"
      ? (detail.sections.find((s) => s.id === effective.sectionId) ?? null)
      : null;
  const activeGroup =
    effective.kind === "group"
      ? (detail.sections.flatMap((s) => s.groups.map((g) => ({ s, g }))).find((x) => x.g.id === effective.groupId) ?? null)
      : null;

  const saveState = saving ? (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-fg-muted" role="status" data-testid="autosave-status">
      <Loader2 className="size-3.5 animate-spin" aria-hidden />
      {tx(t, "saving", "Saving…")}
    </span>
  ) : saveError ? (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-danger" role="alert" data-testid="autosave-status">
      <XCircle className="size-3.5" aria-hidden />
      <span title={saveError}>
        {tx(t, "saveFailed", "Save failed")} —
      </span>
      <button
        type="button"
        disabled={saving}
        onClick={() => void handleSaveDraft()}
        className="underline underline-offset-2 hover:no-underline disabled:opacity-50"
        aria-label={tx(t, "retrySave", "Retry saving changes")}
      >
        {tx(t, "retry", "Retry")}
      </button>
    </span>
  ) : dirty ? (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-warning" role="status" data-testid="autosave-status">
      <span className="size-2 rounded-full bg-warning" aria-hidden />
      {isDraftAutoSaveEligible
        ? tx(t, "unsavedAutoSavePending", "Unsaved · auto-saving…")
        : tx(t, "unsaved", "Unsaved changes")}
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success" role="status" data-testid="autosave-status">
      <CheckCircle2 className="size-3.5" aria-hidden />
      {lastSavedAt
        ? `${tx(t, "allChangesSaved", "All changes saved")} · ${lastSavedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
        : tx(t, "allChangesSaved", "All changes saved")}
    </span>
  );

  return (
    <div className="-mx-4 -mt-6 min-w-0 max-w-full overflow-x-clip px-4 pt-6 sm:-mx-6 sm:px-6">
      <div ref={topAnchorRef} className="scroll-mt-20" />

      {/* Compact sticky top toolbar (sits under the app topbar: h-16 + z-20). */}
      <div className="sticky top-16 z-10 -mx-4 border-b border-border bg-bg/95 px-4 py-2 backdrop-blur sm:-mx-6 sm:px-6">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-2 sm:gap-y-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              aria-label={tx(t, "backToList", "Back to exams")}
              onClick={requestExit}
              className="shrink-0"
            >
              <ArrowLeft className="size-4" aria-hidden />
            </Button>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <h1 className="min-w-0 flex-1 truncate text-[15px] font-bold text-fg sm:flex-none sm:basis-auto">
                  {detail.title}
                </h1>
                <Badge variant={LIFECYCLE_BADGE[lifecycleOf(detail)].variant} className="shrink-0" data-testid="editor-lifecycle">
                  {tx(t, LIFECYCLE_BADGE[lifecycleOf(detail)].key, LIFECYCLE_BADGE[lifecycleOf(detail)].fallback)}
                </Badge>
                {provQ.data && (
                  <button
                    type="button"
                    onClick={() => setProvenanceOpen(true)}
                    className="shrink-0 rounded-full"
                    aria-label={tx(t, "provenanceTitle", "AI import details")}
                  >
                    <Badge variant="info">
                      {tx(t, "aiImported", "AI imported")}
                      {provQ.data.openIssues > 0 ? ` · ${provQ.data.openIssues}` : ""}
                    </Badge>
                  </button>
                )}
                <span className="shrink-0">{saveState}</span>
              </div>
              <p className="truncate text-xs text-fg-muted">
                {questionCountLabel(t, detail.questionCount)} · {detail.sections.length}{" "}
                {tx(t, "sections", "sections")}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-1.5 sm:ml-auto sm:flex sm:min-w-0 sm:max-w-full sm:flex-wrap sm:items-center sm:justify-end">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setSmartImportOpen(true)}
              className="min-h-9 justify-center border-brand/50 bg-brand/10 text-brand-subtle-fg hover:bg-brand/20 max-sm:w-full sm:min-h-0"
            >
              <Sparkles className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{tx(t, "quickImport", "Quick import (Smart / Excel / Audio)")}</span>
            </Button>
            <Button size="sm" variant="outline" onClick={() => { setPreviewed(true); setPreviewOpen(true); }} className="min-h-9 justify-center max-sm:w-full sm:min-h-0">
              <Eye className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{tx(t, "preview", "Preview")}</span>
            </Button>
            <Button
              size="sm"
              variant={splitPreview ? "subtle" : "outline"}
              aria-pressed={splitPreview}
              onClick={() => {
                setPreviewed(true);
                setSplitPreview((v) => !v);
              }}
              data-testid="toggle-split-preview"
              className={`hidden min-h-0 justify-center lg:inline-flex ${splitPreview ? "border border-brand/50 bg-brand/15 text-brand-subtle-fg" : ""}`}
            >
              <Columns2 className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{tx(t, "splitPreview", "Split preview")}</span>
            </Button>
            <Button
              size="sm"
              variant="outline"
              loading={clone.isPending}
              onClick={handleClone}
              aria-label={tx(t, "duplicate", "Duplicate")}
              className="min-h-9 justify-center max-sm:w-full sm:min-h-0"
            >
              <Copy className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{tx(t, "duplicate", "Duplicate")}</span>
            </Button>
            {lifecycleActions(lifecycleOf(detail)).canEditContent && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setBankOpen(true)}
                className="min-h-9 justify-center max-sm:w-full sm:min-h-0"
              >
                <Library className="size-4 shrink-0" aria-hidden />
                <span className="truncate">{tx(t, "bankOpen", "Question bank")}</span>
              </Button>
            )}
            {lifecycleActions(lifecycleOf(detail)).canValidate && (
              <Button
                size="sm"
                variant="outline"
                loading={validateExam.isPending}
                onClick={() =>
                  validateExam.mutate(examId, {
                    onSuccess: () => toast.success(tx(t, "validatedToast", "Validated — the exam is complete and ready to publish.")),
                    onError: (e) => {
                      toast.error(e instanceof ApiError ? e.message : tc("unknownError"));
                      requestSelect({ kind: "review" });
                    },
                  })
                }
                className="min-h-9 justify-center max-sm:w-full sm:min-h-0"
              >
                <ShieldCheck className="size-4 shrink-0" aria-hidden />
                <span className="truncate">{tx(t, "validateExam", "Validate")}</span>
              </Button>
            )}
            {lifecycleActions(lifecycleOf(detail)).canEditContent && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setJsonImportOpen(true)}
                className="min-h-9 justify-center max-sm:w-full sm:min-h-0"
              >
                <FileJson className="size-4 shrink-0" aria-hidden />
                <span className="truncate">{tx(t, "importJsonHere", "Import JSON")}</span>
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => setExportOpen(true)}
              className="min-h-9 justify-center max-sm:w-full sm:min-h-0"
            >
              <Download className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{tx(t, "exportJson", "Export JSON")}</span>
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => requestSelect({ kind: "review" })}
              aria-label={
                blockers > 0
                  ? `${tx(t, "review", "Review")} — ${blockers} ${tx(t, "blockers", "blockers")}`
                  : tx(t, "review", "Review")
              }
              className="min-h-9 justify-center max-sm:w-full sm:min-h-0"
            >
              <ClipboardList className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{tx(t, "review", "Review")}</span>
              {blockers > 0 && (
                <Badge variant="danger" className="ml-0.5 shrink-0">
                  {blockers}
                </Badge>
              )}
            </Button>
            <Button size="sm" variant="outline" loading={saving} onClick={() => void handleSaveDraft()} className="min-h-9 justify-center max-sm:w-full sm:min-h-0">
              <Save className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{tx(t, "saveDraft", "Save Draft")}</span>
            </Button>
            <Button size="sm" onClick={() => requestSelect({ kind: "publish" })} className="col-span-2 min-h-9 justify-center sm:col-span-1 sm:min-h-0">
              <Rocket className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{tx(t, "publish", "Publish")}</span>
            </Button>
          </div>
        </div>
      </div>

      {/* Live-edit warning (ported from the removed legacy manage view):
          published exams serve students immediately. */}
      {lifecycleOf(detail) === "archived" && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-field border border-border bg-bg-subtle px-3 py-2 text-xs text-fg-muted" role="status">
          <span className="flex-1">
            {tx(t, "archivedBanner", "Archived — students cannot find or start this exam; attempts and results are kept. Restore it to edit.")}
          </span>
          <Button
            size="sm"
            variant="outline"
            loading={restoreExam.isPending}
            onClick={() => restoreExam.mutate(examId, { onError: (e) => toast.error(e instanceof ApiError ? e.message : tc("unknownError")) })}
          >
            {tx(t, "restore", "Restore")}
          </Button>
        </div>
      )}
      {detail.isPublished && (
        <p className="mt-3 rounded-field border border-warning-border bg-warning-bg px-3 py-2 text-xs text-warning">
          {tx(
            t,
            "liveEditWarning",
            "Published — edits affect live students immediately. Unpublish first for structural changes.",
          )}
        </p>
      )}

      <BuilderStepper steps={steps} current={currentStep} onGo={goToStep} />
      <p className="mt-2 text-xs text-fg-subtle" data-testid="save-vs-publish">
        {tx(t, "saveVsPublish", "Save Draft stores your work and keeps the exam hidden from students. Publish makes it available to students and runs the final checks.")}
      </p>

      <div className="flex min-w-0 items-start gap-4 pt-4">
        <div className="hidden shrink-0 md:block">
          <Sidebar
            examId={examId}
            detail={detail}
            selection={effective}
            onSelect={requestSelect}
            blockers={blockers}
          />
        </div>

        <div className="min-w-0 flex-1">
          {/* Small widths: outline select keeps every section reachable, no overlap. */}
          <div className="mb-3 md:hidden">
            <label htmlFor="builder-outline" className="sr-only">
              {tx(t, "outline", "Exam outline")}
            </label>
            <select
              id="builder-outline"
              value={effKey}
              onChange={(e) => {
                const found = outlineOptions(detail, (k, f) => tx(t, k, f)).find(
                  (o) => o.key === e.target.value,
                );
                if (found) requestSelect(found.sel);
              }}
              className="h-10 w-full min-w-0 rounded-field border border-border bg-surface px-2 text-sm text-fg"
            >
              {outlineOptions(detail, (k, f) => tx(t, k, f)).map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>

          <EditorContextBar detail={detail} selection={effective} />

          <div className={splitPreview ? "lg:grid lg:grid-cols-2 lg:items-start lg:gap-4" : ""}>
          <main className="min-w-0" aria-live="off">
            {effective.kind === "overview" && (
              <OverviewPanel
                examId={examId}
                detail={detail}
                onSelect={requestSelect}
                registerSave={registerSave}
                onDirty={handleDirty}
                onActivity={bumpActivity}
              />
            )}
            {effective.kind === "section" && activeSection && activeSection.skill === "listening" && detail.type !== 'multilevel' && (
              <ListeningSectionPanel
                key={activeSection.id}
                examId={examId}
                detail={detail}
                sectionId={activeSection.id}
                focusField={effective.focusField}
                onSelect={requestSelect}
                registerSave={registerSave}
                onDirty={handleDirty}
                onActivity={bumpActivity}
              />
            )}
            {effective.kind === "section" && activeSection && activeSection.skill === "reading" && detail.type !== 'multilevel' && (
              <ReadingSectionPanel
                key={activeSection.id}
                examId={examId}
                detail={detail}
                sectionId={activeSection.id}
                onSelect={requestSelect}
                registerSave={registerSave}
                onDirty={handleDirty}
                onActivity={bumpActivity}
              />
            )}
            {effective.kind === "section" && activeSection && activeSection.skill === "writing" && detail.type !== 'multilevel' && (
              <WritingSectionPanel
                key={activeSection.id}
                examId={examId}
                detail={detail}
                sectionId={activeSection.id}
                onSelect={requestSelect}
                registerSave={registerSave}
                onDirty={handleDirty}
                onActivity={bumpActivity}
              />
            )}
            {effective.kind === "section" && activeSection && activeSection.skill === "speaking" && detail.type !== 'multilevel' && (
              <SpeakingSectionPanel
                key={activeSection.id}
                examId={examId}
                detail={detail}
                sectionId={activeSection.id}
                onSelect={requestSelect}
                registerSave={registerSave}
                onDirty={handleDirty}
                onActivity={bumpActivity}
              />
            )}
            {effective.kind === "section" && activeSection && (detail.type === 'multilevel' || (activeSection.skill !== "listening" && activeSection.skill !== "reading" && activeSection.skill !== "writing" && activeSection.skill !== "speaking")) && (
              <SectionPanel
                key={activeSection.id}
                examId={examId}
                detail={detail}
                sectionId={activeSection.id}
                onSelect={requestSelect}
                registerSave={registerSave}
                onDirty={handleDirty}
                onActivity={bumpActivity}
                onOpenJsonImport={() => setJsonImportOpen(true)}
              />
            )}
            {effective.kind === "group" && activeGroup && activeGroup.s.skill === "listening" && detail.type !== 'multilevel' && (
              <ListeningPartEditor
                key={activeGroup.g.id}
                examId={examId}
                detail={detail}
                sectionId={activeGroup.s.id}
                groupId={activeGroup.g.id}
                onSelect={requestSelect}
                registerSave={registerSave}
                onDirty={handleDirty}
                onDraftChange={handleDraftChange}
              />
            )}
            {effective.kind === "group" && activeGroup && activeGroup.s.skill === "reading" && detail.type !== 'multilevel' && (
              <ReadingPassageEditor
                key={activeGroup.g.id}
                examId={examId}
                detail={detail}
                sectionId={activeGroup.s.id}
                groupId={activeGroup.g.id}
                onSelect={requestSelect}
                registerSave={registerSave}
                onDirty={handleDirty}
                onDraftChange={handleDraftChange}
                splitMode={splitPreview}
              />
            )}
            {effective.kind === "group" && activeGroup && activeGroup.s.skill === "writing" && detail.type !== 'multilevel' && (
              <WritingTaskEditor
                key={activeGroup.g.id}
                examId={examId}
                detail={detail}
                sectionId={activeGroup.s.id}
                groupId={activeGroup.g.id}
                onSelect={requestSelect}
                registerSave={registerSave}
                onDirty={handleDirty}
                onDraftChange={handleDraftChange}
              />
            )}
            {effective.kind === "group" && activeGroup && activeGroup.s.skill === "speaking" && detail.type !== 'multilevel' && (
              <SpeakingTaskEditor
                key={activeGroup.g.id}
                examId={examId}
                detail={detail}
                sectionId={activeGroup.s.id}
                groupId={activeGroup.g.id}
                onSelect={requestSelect}
                registerSave={registerSave}
                onDirty={handleDirty}
                onDraftChange={handleDraftChange}
              />
            )}
            {effective.kind === "group" && activeGroup && (detail.type === 'multilevel' || (activeGroup.s.skill !== "listening" && activeGroup.s.skill !== "reading" && activeGroup.s.skill !== "writing" && activeGroup.s.skill !== "speaking")) && (
              <GroupEditor
                key={activeGroup.g.id}
                examId={examId}
                detail={detail}
                sectionId={activeGroup.s.id}
                groupId={activeGroup.g.id}
                onSelect={requestSelect}
                registerSave={registerSave}
                onDirty={handleDirty}
                onDraftChange={handleDraftChange}
              />
            )}
            {effective.kind === "review" && (
              <ReviewPanel
                examId={examId}
                detail={detail}
                mode="checks"
                onFix={requestSelect}
                onPreview={() => setPreviewOpen(true)}
                onSaveDraft={() => void handleSaveDraft()}
                registerSave={registerSave}
                onDirty={handleDirty}
                onActivity={bumpActivity}
              />
            )}
            {effective.kind === "publish" && (
              <ReviewPanel
                examId={examId}
                detail={detail}
                mode="publish"
                onFix={requestSelect}
                onPreview={() => setPreviewOpen(true)}
                onSaveDraft={() => void handleSaveDraft()}
                dirty={dirty}
              />
            )}
          </main>

          {splitPreview && (
            <aside
              aria-label={tx(t, "liveStudentPreview", "Live student preview")}
              data-testid="split-live-preview"
              className="hidden min-w-0 lg:block"
            >
              <div className="scrollbar-thin sticky top-32 max-h-[calc(100vh-9.5rem)] space-y-3 overflow-y-auto rounded-card border border-border bg-surface p-4">
                <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-brand">
                      {tx(t, "liveStudentPreview", "Live student preview")}
                    </p>
                    <p className="truncate text-xs text-fg-muted">
                      {tx(t, "livePreviewSyncHint", "Updates instantly as you edit text, options, or gaps.")}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 shrink-0 p-0"
                    onClick={() => setSplitPreview(false)}
                    aria-label={tx(t, "closeSplitPreview", "Close split preview")}
                  >
                    <X className="size-4" aria-hidden />
                  </Button>
                </div>

                {effective.kind === "group" && liveDraft ? (
                  <StudentPreview
                    group={liveDraft.group}
                    skill={liveDraft.skill}
                    audioSrc={liveDraft.audioSrc}
                    imageSrc={liveDraft.imageSrc}
                    variant="split"
                  />
                ) : effective.kind === "group" && activeGroup ? (
                  <StudentPreview
                    group={serverGroupToPreview(activeGroup.g)}
                    skill={activeGroup.s.skill}
                    variant="split"
                  />
                ) : effective.kind === "section" && activeSection ? (
                  activeSection.groups.length > 0 ? (
                    <div className="space-y-6">
                      {[...activeSection.groups]
                        .sort((a, b) => a.sortOrder - b.sortOrder)
                        .map((g) => (
                          <div key={g.id} className="border-b border-border pb-5 last:border-b-0 last:pb-0">
                            <StudentPreview
                              group={serverGroupToPreview(g)}
                              skill={activeSection.skill}
                              variant="split"
                            />
                          </div>
                        ))}
                    </div>
                  ) : (
                    <p className="py-6 text-center text-sm text-fg-muted">
                      {tx(t, "noQuestionsPreview", "No questions yet.")}
                    </p>
                  )
                ) : (() => {
                  const firstSec = detail.sections.find((s) => s.groups.length > 0);
                  const firstGrp = firstSec
                    ? [...firstSec.groups].sort((a, b) => a.sortOrder - b.sortOrder)[0]
                    : null;
                  if (!firstSec || !firstGrp) {
                    return (
                      <p className="py-6 text-center text-sm text-fg-muted">
                        {tx(t, "splitPreviewSelectHint", "Select a section or question block to preview the student view live.")}
                      </p>
                    );
                  }
                  return (
                    <StudentPreview
                      group={serverGroupToPreview(firstGrp)}
                      skill={firstSec.skill}
                      variant="split"
                    />
                  );
                })()}
              </div>
            </aside>
          )}
          </div>
        </div>
      </div>

      {previewOpen && <PreviewDialog examId={examId} onClose={() => setPreviewOpen(false)} />}

      {detail && (
        <ImportProvenanceDialog
          open={provenanceOpen}
          onClose={() => setProvenanceOpen(false)}
          detail={detail}
          provenance={provQ.data}
          loading={provQ.isLoading}
          onSelect={requestSelect}
          onResolve={handleResolveIssue}
          resolvingId={resolvingId}
        />
      )}

      {detail && (
        <>
        <JsonImportDialog
          open={jsonImportOpen}
          onClose={() => setJsonImportOpen(false)}
          initialTargetExamId={examId}
          initialFamily={detail.type === "sat" ? "sat" : detail.type === "multilevel" ? "multilevel" : "ielts"}
        />
        <QuestionBankDialog
          open={bankOpen}
          onClose={() => setBankOpen(false)}
          examId={examId}
          examType={detail.type}
          defaultSkill={activeGroup?.s.skill ?? activeSection?.skill}
          onInserted={() => void examQ.refetch()}
        />
        <ExportExamDialog
          open={exportOpen}
          onClose={() => setExportOpen(false)}
          examId={examId}
          title={detail.title}
          skills={detail.sections.map((section) => section.skill)}
        />
        <SmartBulkImportModal
          open={smartImportOpen}
          onOpenChange={setSmartImportOpen}
          examId={examId}
          examType={detail.type}
          groupId={activeGroup?.g.id}
          groupLabel={activeGroup?.g.title || undefined}
          defaultSkill={activeGroup?.s.skill ?? activeSection?.skill ?? "reading"}
          listeningGroups={detail.sections.find((s) => s.skill === "listening")?.groups ?? []}
          onImported={() => {
            void examQ.refetch();
          }}
        />
        </>
      )}

      {/* Unsaved-changes navigation guard (in-builder moves and leaving the exam) */}
      <Dialog
        open={pendingSel != null || pendingExit}
        onOpenChange={(o) => {
          if (!o) {
            setPendingSel(null);
            setPendingExit(false);
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {pendingExit
                ? tx(t, "unsavedChangesTitle", "You have unsaved changes.")
                : tx(t, "unsavedTitle", "Discard unsaved changes?")}
            </DialogTitle>
            <DialogDescription>
              {pendingExit
                ? tx(
                    t,
                    "unsavedExitDesc",
                    "Leave without saving? Your edits will be lost. Save first to keep them.",
                  )
                : tx(
                    t,
                    "unsavedDesc",
                    "You have unsaved edits in this panel. Switching now will lose them. Save first, or discard to continue.",
                  )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setPendingSel(null);
                setPendingExit(false);
              }}
            >
              {pendingExit ? tx(t, "stay", "Stay") : tx(t, "keepEditing", "Keep editing")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              loading={saving}
              onClick={() => {
                void (async () => {
                  const ok = await handleSaveDraft();
                  if (!ok) return;
                  const next = pendingSel;
                  const exit = pendingExit;
                  setPendingSel(null);
                  setPendingExit(false);
                  if (exit) router.push("/exam-builder");
                  else if (next) setSelection(next);
                })();
              }}
            >
              <Save className="size-4" aria-hidden />
              {tx(t, "saveDraft", "Save Draft")}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                const next = pendingSel;
                const exit = pendingExit;
                setPendingSel(null);
                setPendingExit(false);
                setDirty(false);
                setSaveError(null);
                if (exit) router.push("/exam-builder");
                else if (next) setSelection(next);
              }}
            >
              {pendingExit
                ? tx(t, "leaveWithoutSaving", "Leave without saving")
                : tx(t, "discard", "Discard changes")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function outlineOptions(
  detail: MockExamDetail,
  L: (key: string, fallback: string) => string,
): Array<{ key: string; label: string; sel: Selection }> {
  const opts: Array<{ key: string; label: string; sel: Selection }> = [
    { key: "overview", label: L("overview", "Overview"), sel: { kind: "overview" } },
  ];
  for (const s of detail.sections) {
    const name = s.skill.charAt(0).toUpperCase() + s.skill.slice(1);
    opts.push({ key: `section:${s.id}`, label: name, sel: { kind: "section", sectionId: s.id } });
    s.groups.forEach((g, gi) => {
      opts.push({
        key: `group:${g.id}`,
        label: `— ${g.title?.trim() || `Block ${gi + 1}`}`,
        sel: { kind: "group", groupId: g.id },
      });
    });
  }
  opts.push({ key: "review", label: L("review", "Review"), sel: { kind: "review" } });
  opts.push({ key: "publish", label: L("publish", "Publish"), sel: { kind: "publish" } });
  return opts;
}
