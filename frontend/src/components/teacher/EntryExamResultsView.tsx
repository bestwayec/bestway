"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  Lock,
  FileSpreadsheet,
  FileText,
  Radio,
  Save,
  ShieldAlert,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { StatTile } from "@/components/ui/stat-tile";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, ApiError } from "@/lib/api-client";
import { cn } from "@/lib/utils";

export interface EntryExamResultRow {
  index: number;
  attemptId: string;
  studentId: string;
  studentName: string;
  groupId: string | null;
  groupName: string;
  roomPin?: string;
  partAScore: number;
  partAMax: number;
  partBScore: number;
  partBMax: number;
  partCScore: number;
  partCMax: number;
  partDScore: number;
  partDMax: number;
  originalTotalScore?: number;
  scoreDelta?: number;
  totalScore: number;
  maxScore: number;
  percent: number;
  passed: boolean;
  statusUz: string;
  gradingStatus: string;
  violations: number;
  submittedAt: string;
  finalizedAt?: string | null;
  finalizedAtIso?: string | null;
  grammarScore?: number;
  readingScore?: number;
  writingScore?: number;
  reviewStatus?: "auto_graded" | "appeal_pending" | "finalized";
  pendingAppealsCount?: number;
  fallbackItemCount?: number;
}

export type ReviewFilter = "all" | "appeal_pending" | "fallback" | "finalized";

export interface EntryExamResultsResponse {
  exam: {
    id: string;
    title: string;
    passingScorePercent: number;
    examSubtype?: string;
    maxScores: {
      grammar?: number;
      reading?: number;
      writing?: number;
      partA: number;
      partB: number;
      partC: number;
      partD: number;
      total: number;
    };
  };
  filters: {
    groupId: string | null;
    groupName: string;
    roomId?: string | null;
    roomPin?: string | null;
    roomTitle?: string | null;
    status: string;
    attemptScope: string;
  };
  groups: Array<{ id: string; name: string }>;
  summary: {
    total: number;
    unfilteredTotal?: number;
    passed: number;
    failed: number;
    passRate: number;
    avgScore: number;
    avgPercent: number;
    maxScore: number;
    passingScorePercent: number;
    pendingAppeals?: number;
    fallbackGraded?: number;
    finalizedCount?: number;
  };
  rows: EntryExamResultRow[];
  exportedAt: string;
}

export function buildEntryExportUrl(
  examId: string,
  format: "xlsx" | "pdf",
  filters: { groupId?: string; roomId?: string | null; status?: string; attemptScope?: string; reviewFilter?: string },
): string {
  const params = new URLSearchParams();
  params.set("format", format);
  if (filters.groupId) params.set("group_id", filters.groupId);
  if (filters.roomId) params.set("room", filters.roomId);
  if (filters.status && filters.status !== "all") params.set("status", filters.status);
  params.set("attempt_scope", filters.attemptScope || "first");
  if (filters.reviewFilter && filters.reviewFilter !== "all") params.set("review_filter", filters.reviewFilter);
  return `/api/backend/exams/${encodeURIComponent(examId)}/results/export?${params.toString()}`;
}

export function buildAttemptExportUrl(examId: string, attemptId: string, format: "xlsx" | "pdf"): string {
  return `/api/backend/exams/${encodeURIComponent(examId)}/attempts/${encodeURIComponent(attemptId)}/export?format=${format}`;
}

interface ReviewItem {
  id: string;
  prompt?: string;
  sourceText?: string;
  userAnswer?: string | string[];
  correctAnswer?: string | string[];
  modelTranslation?: string;
  status?: string;
  score?: number;
  maxScore?: number;
  scorePercent?: number;
  gradedBy?: string;
  appealStatus?: string;
  appealNote?: string;
  teacherComment?: string;
  feedback?: string;
  explanation?: string;
}

interface AttemptDetail {
  id?: string;
  attemptId?: string;
  studentName?: string;
  totalScore: number;
  originalTotalScore?: number;
  scoreDelta?: number;
  maxScore: number;
  percent: number;
  passed: boolean;
  reviewStatus?: string;
  finalizedAt?: string | null;
  finalizedBy?: string | null;
  parts: Record<string, { items?: ReviewItem[] } | undefined>;
}

interface BulkFinalizeResponse {
  examId?: string;
  roomId?: string | null;
  roomPin?: string | null;
  finalizedCount?: number;
  attemptIds?: string[];
  finalizedAt?: string | null;
  finalizedBy?: string | null;
}

interface OverrideDraft {
  part: string;
  item: ReviewItem;
  status?: string;
  percent?: string;
  comment?: string;
  resolution?: string;
}

type ResultsReadyState =
  | {
      mode: "single";
      attemptId: string;
      studentName: string;
      totalScore: number;
      maxScore: number;
      finalPercent: number;
      originalPercent: number;
      finalizedAt: string;
      xlsxUrl: string;
      pdfUrl: string;
      examXlsxUrl: string;
      examPdfUrl: string;
    }
  | {
      mode: "bulk";
      finalizedCount: number;
      finalizedAt: string;
      xlsxUrl: string;
      pdfUrl: string;
    };

const PART_KEYS = ["grammar", "reading", "writing", "partA", "partB", "partC", "partD"] as const;

function itemPercent(item: ReviewItem): number {
  if (typeof item.scorePercent === "number") return Math.round(item.scorePercent);
  const max = item.maxScore && item.maxScore > 0 ? item.maxScore : 1;
  return Math.round(((item.score ?? 0) / max) * 100);
}

function formatItemAnswer(val: string | string[] | undefined): string {
  if (Array.isArray(val)) {
    return val.map((v) => String(v ?? "").trim()).filter(Boolean).join(" / ");
  }
  return String(val ?? "").trim();
}

function formatDisplayTimestamp(raw: string | null | undefined): string {
  if (!raw) return new Date().toISOString().slice(0, 16).replace("T", " ");
  return raw.replace("T", " ").slice(0, 16);
}

function buildOverridePayloadEntry(draft: OverrideDraft): { ok: true; entry: Record<string, unknown> } | { ok: false } {
  const { item, part } = draft;
  if (draft.percent !== undefined && draft.percent.trim() === "") {
    return { ok: false };
  }
  const percent = draft.percent !== undefined ? Number(draft.percent) : itemPercent(item);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    return { ok: false };
  }
  const entry: Record<string, unknown> = {
    itemId: item.id,
    part,
    scorePercent: percent,
    overrideStatus: draft.status ?? (percent >= 90 ? "correct" : percent >= 40 ? "partial" : "incorrect"),
    teacherComment: draft.comment ?? item.teacherComment ?? "",
  };
  if (draft.resolution) entry.appealResolution = draft.resolution;
  return { ok: true, entry };
}

export function EntryExamResultsView({
  examId,
  initialRoomId = null,
}: {
  examId: string;
  initialRoomId?: string | null;
}) {
  const t = useTranslations("entryExamResults");
  const queryClient = useQueryClient();

  const [roomId, setRoomId] = React.useState<string | null>(initialRoomId);
  const [groupId, setGroupId] = React.useState("");
  const [status, setStatus] = React.useState<"all" | "passed" | "failed">("all");
  const [attemptScope, setAttemptScope] = React.useState<"first" | "latest" | "best">("first");
  const [selectedAttemptId, setSelectedAttemptId] = React.useState<string | null>(null);
  const [reviewFilter, setReviewFilter] = React.useState<ReviewFilter>("all");
  const [showAllItems, setShowAllItems] = React.useState(false);
  const [draftsByAttempt, setDraftsByAttempt] = React.useState<Record<string, Record<string, OverrideDraft>>>({});
  const [savingItemId, setSavingItemId] = React.useState<string | null>(null);
  const [finalizingId, setFinalizingId] = React.useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = React.useState(false);
  const [finalizeError, setFinalizeError] = React.useState<string | null>(null);
  const [resultsReady, setResultsReady] = React.useState<ResultsReadyState | null>(null);
  const [knownTotalCount, setKnownTotalCount] = React.useState<number | null>(null);

  React.useEffect(() => {
    setRoomId(initialRoomId);
  }, [initialRoomId]);

  React.useEffect(() => {
    if (!resultsReady) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setResultsReady(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [resultsReady]);

  const resultsQ = useQuery({
    queryKey: ["entry-exam-results", examId, groupId, roomId, status, attemptScope, reviewFilter],
    queryFn: () =>
      api.get<EntryExamResultsResponse>(`/exams/${encodeURIComponent(examId)}/results`, {
        ...(groupId ? { group_id: groupId } : {}),
        ...(roomId ? { room: roomId } : {}),
        ...(status !== "all" ? { status } : {}),
        ...(reviewFilter !== "all" ? { review_filter: reviewFilter } : {}),
        attempt_scope: attemptScope,
      }),
  });

  React.useEffect(() => {
    if (reviewFilter === "all" && resultsQ.data) {
      setKnownTotalCount(resultsQ.data.summary.unfilteredTotal ?? resultsQ.data.summary.total);
    }
  }, [reviewFilter, resultsQ.data]);

  const detailQ = useQuery({
    queryKey: ["entry-exam-attempt-detail", examId, selectedAttemptId],
    enabled: Boolean(selectedAttemptId),
    queryFn: () =>
      api.get<AttemptDetail>(
        `/exams/${encodeURIComponent(examId)}/attempts/${encodeURIComponent(selectedAttemptId!)}`,
      ),
  });

  const exportFilters = { groupId, roomId, status, attemptScope, reviewFilter };
  const xlsxUrl = buildEntryExportUrl(examId, "xlsx", exportFilters);
  const pdfUrl = buildEntryExportUrl(examId, "pdf", exportFilters);

  const activeDrafts = React.useMemo(
    () => (selectedAttemptId ? (draftsByAttempt[selectedAttemptId] ?? {}) : {}),
    [draftsByAttempt, selectedAttemptId],
  );
  const activeDirtyCount = Object.keys(activeDrafts).length;

  function updateItemDraft(attemptId: string, part: string, item: ReviewItem, patch: Partial<Omit<OverrideDraft, "part" | "item">>) {
    setFinalizeError(null);
    setDraftsByAttempt((prev) => {
      const attemptDrafts = prev[attemptId] ?? {};
      const existing = attemptDrafts[item.id] ?? { part, item };
      return {
        ...prev,
        [attemptId]: {
          ...attemptDrafts,
          [item.id]: { ...existing, part, item, ...patch },
        },
      };
    });
  }

  function clearAttemptDrafts(attemptId: string, itemId?: string) {
    setDraftsByAttempt((prev) => {
      const next = { ...prev };
      if (!next[attemptId]) return prev;
      if (itemId) {
        const copy = { ...next[attemptId] };
        delete copy[itemId];
        if (Object.keys(copy).length === 0) delete next[attemptId];
        else next[attemptId] = copy;
      } else {
        delete next[attemptId];
      }
      return next;
    });
  }

  function refreshAll() {
    void queryClient.invalidateQueries({ queryKey: ["entry-exam-attempt-detail", examId] });
    void queryClient.invalidateQueries({ queryKey: ["entry-exam-results", examId] });
  }

  async function saveDirtyOverridesForAttempt(targetAttemptId: string): Promise<boolean> {
    const attemptDrafts = draftsByAttempt[targetAttemptId];
    if (!attemptDrafts) return true;
    const entries = Object.values(attemptDrafts);
    if (entries.length === 0) return true;

    const overrides: Record<string, unknown>[] = [];
    for (const draft of entries) {
      const built = buildOverridePayloadEntry(draft);
      if (!built.ok) {
        const msg = t("overrideInvalidAbortFinalize");
        setFinalizeError(msg);
        toast.error(msg);
        return false;
      }
      overrides.push(built.entry);
    }

    try {
      await api.patch(
        `/exams/${encodeURIComponent(examId)}/attempts/${encodeURIComponent(targetAttemptId)}/override`,
        overrides.length === 1 ? overrides[0] : { overrides },
      );
      clearAttemptDrafts(targetAttemptId);
      return true;
    } catch (e) {
      const msg = e instanceof ApiError && e.message ? `${t("overrideSaveAbortFinalize")} (${e.message})` : t("overrideSaveAbortFinalize");
      setFinalizeError(msg);
      toast.error(msg);
      return false;
    }
  }

  async function handleSaveOverride(part: string, item: ReviewItem) {
    if (!selectedAttemptId) return;
    setFinalizeError(null);
    const draft: OverrideDraft = activeDrafts[item.id] ?? { part, item };
    const built = buildOverridePayloadEntry(draft);
    if (!built.ok) {
      toast.error(t("invalidScore"));
      return;
    }
    setSavingItemId(item.id);
    try {
      await api.patch(
        `/exams/${encodeURIComponent(examId)}/attempts/${encodeURIComponent(selectedAttemptId)}/override`,
        built.entry,
      );
      toast.success(t("overrideSaved"));
      clearAttemptDrafts(selectedAttemptId, item.id);
      refreshAll();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("overrideFailed"));
    } finally {
      setSavingItemId(null);
    }
  }

  async function handleFinalize(attemptId: string, reopen = false) {
    setFinalizeError(null);
    setFinalizingId(attemptId);
    try {
      if (!reopen) {
        const savedOk = await saveDirtyOverridesForAttempt(attemptId);
        if (!savedOk) return;
      }
      const finalizedResp = await api.post<Partial<AttemptDetail> | undefined>(
        `/exams/${encodeURIComponent(examId)}/attempts/${encodeURIComponent(attemptId)}/finalize`,
        reopen ? { reopen: true } : {},
      );
      toast.success(reopen ? t("reopened") : t("finalized"));
      refreshAll();

      if (!reopen) {
        const row = resultsQ.data?.rows.find((r) => r.attemptId === attemptId);
        const maxScore = Number(finalizedResp?.maxScore ?? row?.maxScore ?? resultsQ.data?.exam.maxScores.total ?? 100);
        const totalScore = Number(finalizedResp?.totalScore ?? row?.totalScore ?? 0);
        const origScore = Number(finalizedResp?.originalTotalScore ?? row?.originalTotalScore ?? totalScore);
        const finalPercent =
          typeof finalizedResp?.percent === "number"
            ? Math.round(finalizedResp.percent)
            : maxScore > 0
              ? Math.round((totalScore / maxScore) * 100)
              : Math.round(row?.percent ?? 0);
        const originalPercent = maxScore > 0 ? Math.round((origScore / maxScore) * 100) : finalPercent;
        const examExportFilters = { groupId, roomId, status, attemptScope };
        setResultsReady({
          mode: "single",
          attemptId,
          studentName: String(finalizedResp?.studentName ?? row?.studentName ?? attemptId),
          totalScore,
          maxScore,
          finalPercent,
          originalPercent,
          finalizedAt: formatDisplayTimestamp(finalizedResp?.finalizedAt ?? undefined),
          xlsxUrl: buildAttemptExportUrl(examId, attemptId, "xlsx"),
          pdfUrl: buildAttemptExportUrl(examId, attemptId, "pdf"),
          examXlsxUrl: buildEntryExportUrl(examId, "xlsx", examExportFilters),
          examPdfUrl: buildEntryExportUrl(examId, "pdf", examExportFilters),
        });
      }
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : t("finalizeFailed");
      setFinalizeError(msg);
      toast.error(msg);
    } finally {
      setFinalizingId(null);
    }
  }

  async function handleBulkFinalize() {
    setFinalizeError(null);
    setBulkBusy(true);
    try {
      const dirtyAttemptIds = Object.keys(draftsByAttempt).filter(
        (aid) => Object.keys(draftsByAttempt[aid] ?? {}).length > 0,
      );
      for (const aid of dirtyAttemptIds) {
        const savedOk = await saveDirtyOverridesForAttempt(aid);
        if (!savedOk) return;
      }

      const bulkResp = await api.post<BulkFinalizeResponse | undefined>(
        `/exams/${encodeURIComponent(examId)}/results/finalize`,
        {
          ...(groupId ? { groupId } : {}),
          ...(roomId ? { roomId } : {}),
        },
      );
      toast.success(t("bulkFinalized"));
      refreshAll();

      const bulkExportFilters = { groupId, roomId, status, attemptScope };
      const count =
        typeof bulkResp?.finalizedCount === "number"
          ? bulkResp.finalizedCount
          : (resultsQ.data?.rows.length ?? 0);
      setResultsReady({
        mode: "bulk",
        finalizedCount: count,
        finalizedAt: formatDisplayTimestamp(bulkResp?.finalizedAt ?? undefined),
        xlsxUrl: buildEntryExportUrl(examId, "xlsx", bulkExportFilters),
        pdfUrl: buildEntryExportUrl(examId, "pdf", bulkExportFilters),
      });
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : t("finalizeFailed");
      setFinalizeError(msg);
      toast.error(msg);
    } finally {
      setBulkBusy(false);
    }
  }

  if (resultsQ.isPending) {
    return (
      <p role="status" className="p-4 text-sm text-fg-muted">
        {t("loading")}
      </p>
    );
  }
  if (resultsQ.isError || !resultsQ.data) {
    return (
      <div role="alert" className="space-y-2 p-4 text-sm text-danger">
        <p>{t("failed")}</p>
        <Button size="sm" variant="outline" onClick={() => void resultsQ.refetch()}>
          {t("retry")}
        </Button>
      </div>
    );
  }

  const data = resultsQ.data;
  const { summary, exam } = data;
  const maxS = exam.maxScores;
  const isGe = exam.examSubtype === "general_english";
  const allCount = summary.unfilteredTotal ?? (reviewFilter === "all" ? summary.total : (knownTotalCount ?? summary.total));
  const pendingAppealsTotal = summary.pendingAppeals ?? 0;
  const fallbackTotal = summary.fallbackGraded ?? 0;
  const finalizedTotal = summary.finalizedCount ?? 0;

  const reviewTabs: Array<{ id: ReviewFilter; label: string }> = [
    { id: "all", label: t("reviewFilterAll", { count: allCount }) },
    { id: "appeal_pending", label: t("reviewFilterAppeals", { count: pendingAppealsTotal }) },
    { id: "fallback", label: t("reviewFilterFallback", { count: fallbackTotal }) },
    { id: "finalized", label: t("reviewFilterFinalized", { count: finalizedTotal }) },
  ];

  const partLabelForKey = (pk: string): string => {
    switch (pk) {
      case "grammar":
        return t("partLabelGrammar");
      case "reading":
        return t("partLabelReading");
      case "writing":
        return t("partLabelWriting");
      case "partA":
        return t("colPartA", { max: maxS.partA });
      case "partB":
        return t("colPartB", { max: maxS.partB });
      case "partC":
        return t("colPartC", { max: maxS.partC });
      case "partD":
        return t("colReading", { max: maxS.partD });
      default:
        return pk;
    }
  };

  const reviewStatusBadge = (revStatus?: string) => {
    if (revStatus === "finalized") {
      return (
        <Badge variant="success" size="sm" className="gap-1">
          <Lock className="size-3" aria-hidden />
          {t("reviewStatusFinalized")}
        </Badge>
      );
    }
    if (revStatus === "appeal_pending") {
      return (
        <Badge variant="warning" size="sm">
          {t("reviewStatusAppeal")}
        </Badge>
      );
    }
    return (
      <Badge variant="neutral" size="sm">
        {t("reviewStatusAuto")}
      </Badge>
    );
  };

  const isFlaggedItem = (item: ReviewItem): boolean =>
    item.appealStatus === "pending" || item.gradedBy === "fallback";

  const detailBlocks = PART_KEYS.map((pk) => ({
    key: pk,
    items: detailQ.data?.parts?.[pk]?.items ?? [],
  })).filter((b) => b.items.length > 0);
  const hasFlaggedItems = detailBlocks.some((b) => b.items.some(isFlaggedItem));
  const selectedRow = data.rows.find((r) => r.attemptId === selectedAttemptId) ?? null;

  return (
    <div className="space-y-4" data-testid="entry-exam-results-view">
      <header className="rounded-card border border-border bg-surface p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <Link
              href="/exam-builder"
              className="inline-flex items-center gap-1 text-xs font-medium text-fg-muted hover:text-fg"
            >
              <ArrowLeft className="size-3.5" aria-hidden />
              {t("backToBuilder")}
            </Link>
            <h1 className="mt-1 text-xl font-semibold text-fg sm:text-2xl">{exam.title}</h1>
            <p className="mt-0.5 text-xs text-fg-muted">
              {t("subtitle", { pass: exam.passingScorePercent, total: maxS.total })}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              loading={bulkBusy}
              disabled={bulkBusy || data.rows.length === 0}
              onClick={() => void handleBulkFinalize()}
              data-testid="bulk-finalize-btn"
            >
              <Lock className="size-4" aria-hidden />
              {t("bulkFinalizeBtn")}
            </Button>
            <Button asChild variant="outline" size="sm" data-testid="export-entry-xlsx-btn">
              <a href={xlsxUrl} download>
                <FileSpreadsheet className="size-4 text-success" aria-hidden />
                {t("exportExcel")}
              </a>
            </Button>
            <Button asChild variant="outline" size="sm" data-testid="export-entry-pdf-btn">
              <a href={pdfUrl} download>
                <FileText className="size-4 text-danger" aria-hidden />
                {t("exportPdf")}
              </a>
            </Button>
          </div>
        </div>
      </header>

      {roomId && (
        <div
          data-testid="entry-room-filter-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-field border border-brand/35 bg-brand-subtle/25 px-3.5 py-2.5 text-xs"
        >
          <span className="inline-flex items-center gap-2 font-semibold text-fg">
            <Radio className="size-3.5 text-brand" aria-hidden />
            {t("roomFilterBanner", { pin: data.filters.roomPin || roomId })}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="entry-clear-room-filter"
            onClick={() => setRoomId(null)}
          >
            {t("clearRoomFilter")}
          </Button>
        </div>
      )}

      {finalizeError && (
        <div
          role="alert"
          data-testid="entry-finalize-error"
          className="flex items-start justify-between gap-2 rounded-field border border-danger-border bg-danger-bg px-3.5 py-2.5 text-xs font-medium text-danger"
        >
          <span className="inline-flex items-start gap-2">
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{finalizeError}</span>
          </span>
          <button
            type="button"
            aria-label={t("close")}
            onClick={() => setFinalizeError(null)}
            className="rounded p-0.5 text-danger hover:bg-danger/10"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      )}

      <section aria-label={t("summaryHeading")} className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <StatTile label={t("statTotal")} value={summary.total} />
        <StatTile label={t("statPassed")} value={summary.passed} />
        <StatTile label={t("statFailed")} value={summary.failed} />
        <StatTile label={t("statPassRate")} value={`${summary.passRate}%`} />
        <StatTile label={t("statAvgScore")} value={`${summary.avgScore}/${summary.maxScore}`} hint={`${summary.avgPercent}%`} />
      </section>

      <Card>
        <CardHeader className="flex flex-col gap-3 space-y-0">
          <div className="flex flex-row flex-wrap items-center justify-between gap-3">
            <CardTitle>{t("tableTitle")}</CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label={t("filterGroup")}
                data-testid="entry-filter-group"
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
                className="h-9 rounded-field border border-border bg-surface px-2.5 text-xs text-fg"
              >
                <option value="">{t("allGroups")}</option>
                {data.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
              <select
                aria-label={t("filterStatus")}
                data-testid="entry-filter-status"
                value={status}
                onChange={(e) => setStatus(e.target.value as "all" | "passed" | "failed")}
                className="h-9 rounded-field border border-border bg-surface px-2.5 text-xs text-fg"
              >
                <option value="all">{t("statusAll")}</option>
                <option value="passed">{t("statusPassed")}</option>
                <option value="failed">{t("statusFailed")}</option>
              </select>
              <select
                aria-label={t("filterScope")}
                data-testid="entry-filter-scope"
                value={attemptScope}
                onChange={(e) => setAttemptScope(e.target.value as "first" | "latest" | "best")}
                className="h-9 rounded-field border border-border bg-surface px-2.5 text-xs text-fg"
              >
                <option value="first">{t("scopeFirst")}</option>
                <option value="latest">{t("scopeLatest")}</option>
                <option value="best">{t("scopeBest")}</option>
              </select>
            </div>
          </div>

          <div
            role="tablist"
            aria-label={t("reviewFilterLabel")}
            className="inline-flex w-fit max-w-full flex-wrap items-center gap-1 rounded-field border border-border bg-bg-subtle p-1"
          >
            {reviewTabs.map((tab) => {
              const active = reviewFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`entry-review-filter-${tab.id}`}
                  onClick={() => setReviewFilter(tab.id)}
                  className={cn(
                    "min-h-8 rounded-field px-3 text-xs font-semibold tabular-nums transition-colors",
                    active
                      ? "bg-brand text-brand-fg shadow-xs"
                      : "text-fg-muted hover:text-fg",
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </CardHeader>
        <CardContent>
          {data.rows.length === 0 ? (
            <p className="py-6 text-center text-sm text-fg-muted">{t("empty")}</p>
          ) : (
            <Table wrapperClassName="overflow-x-auto rounded-field border border-border" className="text-sm">
              <TableHeader className="sticky top-0 z-10 bg-surface shadow-[0_1px_0_var(--border)]">
                <TableRow>
                  <TableHead className="w-10">#</TableHead>
                  <TableHead className="min-w-40">{t("colStudent")}</TableHead>
                  <TableHead>{t("colGroup")}</TableHead>
                  {isGe ? (
                    <>
                      <TableHead numeric>{t("colGrammar", { max: maxS.grammar ?? maxS.partC })}</TableHead>
                      <TableHead numeric>{t("colReadingGe", { max: maxS.reading ?? maxS.partD })}</TableHead>
                      <TableHead numeric>{t("colWriting", { max: maxS.writing ?? maxS.partA + maxS.partB })}</TableHead>
                    </>
                  ) : (
                    <>
                      <TableHead numeric>{t("colPartA", { max: maxS.partA })}</TableHead>
                      <TableHead numeric>{t("colPartB", { max: maxS.partB })}</TableHead>
                      <TableHead numeric>{t("colPartC", { max: maxS.partC })}</TableHead>
                      <TableHead numeric>{t("colReading", { max: maxS.partD })}</TableHead>
                    </>
                  )}
                  <TableHead numeric>{t("colTotal")}</TableHead>
                  <TableHead numeric>{t("colPercent")}</TableHead>
                  <TableHead>{t("colStatus")}</TableHead>
                  <TableHead>{t("colReviewStatus")}</TableHead>
                  <TableHead numeric>{t("colAppeals")}</TableHead>
                  <TableHead numeric>{t("colFallback")}</TableHead>
                  <TableHead numeric>{t("colViolations")}</TableHead>
                  <TableHead>{t("colSubmitted")}</TableHead>
                  <TableHead>{t("colActions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((row) => {
                  const rowFinalized = row.reviewStatus === "finalized";
                  const rowXlsxUrl = buildAttemptExportUrl(examId, row.attemptId, "xlsx");
                  const rowPdfUrl = buildAttemptExportUrl(examId, row.attemptId, "pdf");
                  const pendingAppeals = row.pendingAppealsCount ?? 0;
                  const fallbackCount = row.fallbackItemCount ?? 0;

                  return (
                    <TableRow key={row.attemptId} data-testid={`entry-result-row-${row.attemptId}`}>
                      <TableCell className="tabular-nums text-fg-muted">{row.index}</TableCell>
                      <TableCell className="font-medium text-fg">{row.studentName}</TableCell>
                      <TableCell className="text-fg-muted">{row.groupName}</TableCell>
                      {isGe ? (
                        <>
                          <TableCell numeric className="tabular-nums" data-testid={`entry-ge-grammar-${row.attemptId}`}>
                            {row.grammarScore ?? row.partCScore}
                          </TableCell>
                          <TableCell numeric className="tabular-nums" data-testid={`entry-ge-reading-${row.attemptId}`}>
                            {row.readingScore ?? row.partDScore}
                          </TableCell>
                          <TableCell numeric className="tabular-nums" data-testid={`entry-ge-writing-${row.attemptId}`}>
                            {row.writingScore ?? row.partAScore + row.partBScore}
                          </TableCell>
                        </>
                      ) : (
                        <>
                          <TableCell numeric className="tabular-nums">{row.partAScore}</TableCell>
                          <TableCell numeric className="tabular-nums">{row.partBScore}</TableCell>
                          <TableCell numeric className="tabular-nums">{row.partCScore}</TableCell>
                          <TableCell numeric className="tabular-nums">{row.partDScore}</TableCell>
                        </>
                      )}
                      <TableCell numeric className="font-semibold tabular-nums text-fg">
                        {row.totalScore}/{row.maxScore}
                      </TableCell>
                      <TableCell numeric className="font-semibold tabular-nums">
                        {row.percent}%
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={row.passed ? "success" : "danger"}
                          size="sm"
                          data-testid={`entry-status-badge-${row.attemptId}`}
                          className="gap-1"
                        >
                          {row.passed ? (
                            <CheckCircle2 className="size-3" aria-hidden />
                          ) : (
                            <XCircle className="size-3" aria-hidden />
                          )}
                          {row.passed ? t("passedBadge") : t("failedBadge")}
                        </Badge>
                      </TableCell>
                      <TableCell data-testid={`entry-review-status-${row.attemptId}`}>
                        {reviewStatusBadge(row.reviewStatus)}
                      </TableCell>
                      <TableCell numeric className="tabular-nums">
                        {pendingAppeals > 0 ? (
                          <Badge variant="warning" size="sm" className="tabular-nums">
                            {pendingAppeals}
                          </Badge>
                        ) : (
                          <span className="text-fg-muted">0</span>
                        )}
                      </TableCell>
                      <TableCell numeric className="tabular-nums">
                        {fallbackCount > 0 ? (
                          <Badge variant="warning" size="sm" className="tabular-nums">
                            {fallbackCount}
                          </Badge>
                        ) : (
                          <span className="text-fg-muted">0</span>
                        )}
                      </TableCell>
                      <TableCell numeric>
                        {row.violations > 0 ? (
                          <Badge variant="warning" size="sm" className="gap-1 tabular-nums">
                            <ShieldAlert className="size-3" aria-hidden />
                            {row.violations}
                          </Badge>
                        ) : (
                          <span className="tabular-nums text-fg-muted">0</span>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-fg-muted tabular-nums">
                        {row.submittedAt}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            data-testid={`entry-review-btn-${row.attemptId}`}
                            onClick={() => {
                              setSelectedAttemptId(selectedAttemptId === row.attemptId ? null : row.attemptId);
                              setShowAllItems(false);
                            }}
                          >
                            <Eye className="size-3.5" aria-hidden />
                            <span>{t("reviewBtn")}</span>
                          </Button>
                          <Button
                            size="sm"
                            variant={rowFinalized ? "outline" : "subtle"}
                            loading={finalizingId === row.attemptId}
                            disabled={finalizingId === row.attemptId}
                            data-testid={`entry-finalize-btn-${row.attemptId}`}
                            onClick={() => void handleFinalize(row.attemptId, rowFinalized)}
                            className="whitespace-nowrap"
                          >
                            <Lock className="size-3.5" aria-hidden />
                            <span>{rowFinalized ? t("reopenBtn") : t("finalizeBtn")}</span>
                          </Button>
                          <Button
                            asChild
                            size="sm"
                            variant="ghost"
                            className="px-2"
                            data-testid={`entry-attempt-xlsx-${row.attemptId}`}
                          >
                            <a href={rowXlsxUrl} download aria-label={t("exportAttemptXlsx")} title={t("exportAttemptXlsx")}>
                              <FileSpreadsheet className="size-3.5 text-success" aria-hidden />
                            </a>
                          </Button>
                          <Button
                            asChild
                            size="sm"
                            variant="ghost"
                            className="px-2"
                            data-testid={`entry-attempt-pdf-${row.attemptId}`}
                          >
                            <a href={rowPdfUrl} download aria-label={t("exportAttemptPdf")} title={t("exportAttemptPdf")}>
                              <FileText className="size-3.5 text-danger" aria-hidden />
                            </a>
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Expandable Per-Attempt Review & Override Inspector */}
      {selectedAttemptId && (
        <Card className="space-y-4 p-4 sm:p-5" data-testid="entry-override-panel">
          {detailQ.isPending ? (
            <p role="status" className="text-sm text-fg-muted">
              {t("loadingAttempt")}
            </p>
          ) : detailQ.isError || !detailQ.data ? (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-danger">
              <span>{t("attemptLoadFailed")}</span>
              <Button size="sm" variant="outline" onClick={() => void detailQ.refetch()}>
                {t("retry")}
              </Button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold text-fg">{t("overrideTitle")}</h2>
                    {reviewStatusBadge(detailQ.data.reviewStatus ?? selectedRow?.reviewStatus)}
                    {activeDirtyCount > 0 && (
                      <Badge variant="warning" size="sm" data-testid="entry-unsaved-edits-badge">
                        {t("unsavedEditsBadge", { count: activeDirtyCount })}
                      </Badge>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-fg-muted tabular-nums">
                    {selectedRow ? `${selectedRow.studentName} · ` : ""}
                    {detailQ.data.totalScore}/{detailQ.data.maxScore} ({detailQ.data.percent}%) ·{" "}
                    {detailQ.data.passed ? t("passedBadge") : t("failedBadge")}
                  </p>
                  {activeDirtyCount > 0 && (
                    <p className="mt-0.5 text-[11px] text-warning">{t("unsavedEditsAutoSaveNote")}</p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {hasFlaggedItems && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="entry-toggle-show-all"
                      onClick={() => setShowAllItems((prev) => !prev)}
                    >
                      {showAllItems ? t("showNeedsReview") : t("showAllItems")}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant={(detailQ.data.reviewStatus ?? selectedRow?.reviewStatus) === "finalized" ? "outline" : "primary"}
                    loading={finalizingId === selectedAttemptId}
                    disabled={finalizingId === selectedAttemptId}
                    data-testid="entry-panel-finalize-btn"
                    onClick={() =>
                      void handleFinalize(
                        selectedAttemptId,
                        (detailQ.data.reviewStatus ?? selectedRow?.reviewStatus) === "finalized",
                      )
                    }
                  >
                    <Lock className="size-3.5" aria-hidden />
                    {(detailQ.data.reviewStatus ?? selectedRow?.reviewStatus) === "finalized"
                      ? t("reopenBtn")
                      : t("finalizeBtn")}
                  </Button>
                  <Button asChild size="sm" variant="outline" data-testid="entry-panel-xlsx-btn">
                    <a href={buildAttemptExportUrl(examId, selectedAttemptId, "xlsx")} download>
                      <FileSpreadsheet className="size-3.5 text-success" aria-hidden />
                      {t("exportExcel")}
                    </a>
                  </Button>
                  <Button asChild size="sm" variant="outline" data-testid="entry-panel-pdf-btn">
                    <a href={buildAttemptExportUrl(examId, selectedAttemptId, "pdf")} download>
                      <FileText className="size-3.5 text-danger" aria-hidden />
                      {t("exportPdf")}
                    </a>
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setSelectedAttemptId(null)}>
                    {t("close")}
                  </Button>
                </div>
              </div>

              {detailBlocks.length === 0 ? (
                <p className="text-sm text-fg-muted">{t("noReviewItems")}</p>
              ) : (
                detailBlocks.map(({ key: pk, items }) => {
                  const visibleItems =
                    !showAllItems && hasFlaggedItems ? items.filter(isFlaggedItem) : items;
                  if (visibleItems.length === 0) return null;

                  return (
                    <div key={pk} className="space-y-2.5" data-testid={`entry-review-part-${pk}`}>
                      <h3 className="text-xs font-bold uppercase tracking-wide text-fg-subtle">
                        {partLabelForKey(pk)}
                      </h3>
                      {visibleItems.map((item) => {
                        const draft = activeDrafts[item.id];
                        const defaultPct = String(itemPercent(item));
                        const pctVal = draft?.percent ?? defaultPct;
                        const defaultStatus =
                          item.status === "correct" || item.status === "partial" || item.status === "incorrect"
                            ? item.status
                            : Number(pctVal) >= 90
                              ? "correct"
                              : Number(pctVal) >= 40
                                ? "partial"
                                : "incorrect";
                        const statusVal = draft?.status ?? defaultStatus;
                        const commentVal = draft?.comment ?? item.teacherComment ?? "";
                        const resolutionVal = draft?.resolution ?? "";
                        const promptText = item.sourceText || item.prompt || item.id;
                        const formattedUserAnswer = formatItemAnswer(item.userAnswer);
                        const targetText = item.modelTranslation || formatItemAnswer(item.correctAnswer);

                        return (
                          <div
                            key={item.id}
                            data-testid={`entry-override-item-${item.id}`}
                            className="space-y-2.5 rounded-field border border-border bg-bg-subtle p-3 text-xs"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-mono font-bold text-fg-muted">{item.id}</span>
                                  {item.gradedBy === "fallback" && (
                                    <Badge variant="warning" size="sm">{t("gradedByFallback")}</Badge>
                                  )}
                                  {item.gradedBy === "ai" && (
                                    <Badge variant="neutral" size="sm">{t("gradedByAi")}</Badge>
                                  )}
                                  {item.gradedBy === "teacher" && (
                                    <Badge variant="success" size="sm">{t("gradedByTeacher")}</Badge>
                                  )}
                                  {item.appealStatus === "pending" && (
                                    <Badge variant="warning" size="sm">{t("appealPending")}</Badge>
                                  )}
                                  {item.appealStatus === "accepted" && (
                                    <Badge variant="success" size="sm">{t("appealAccepted")}</Badge>
                                  )}
                                  {item.appealStatus === "rejected" && (
                                    <Badge variant="neutral" size="sm">{t("appealRejected")}</Badge>
                                  )}
                                </div>
                                <p className="font-semibold text-fg">{promptText}</p>
                                <p className="text-fg-muted">
                                  {t("studentAnswerLabel")}:{" "}
                                  <span className="font-medium text-fg">{formattedUserAnswer || "—"}</span>
                                </p>
                                {targetText && (
                                  <p className="text-success">
                                    {t("modelLabel")}: {targetText}
                                  </p>
                                )}
                                {item.appealNote && (
                                  <p className="rounded-field border border-warning-border bg-warning-bg/35 px-2 py-1 text-warning">
                                    <span className="font-semibold">{t("appealNoteTitle")}: </span>
                                    {item.appealNote}
                                  </p>
                                )}
                              </div>
                            </div>

                            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[140px_110px_1fr_160px_auto]">
                              <select
                                aria-label={t("overrideStatusLabel")}
                                data-testid={`entry-override-status-${item.id}`}
                                value={statusVal}
                                onChange={(e) => {
                                  const nextStatus = e.target.value;
                                  const suggestedPct =
                                    nextStatus === "correct"
                                      ? "100"
                                      : nextStatus === "partial"
                                        ? "50"
                                        : "0";
                                  updateItemDraft(selectedAttemptId, pk, item, {
                                    status: nextStatus,
                                    percent: suggestedPct,
                                  });
                                }}
                                className="h-9 rounded-field border border-border bg-surface px-2.5 text-xs text-fg"
                              >
                                <option value="correct">{t("overrideStatusCorrect")}</option>
                                <option value="partial">{t("overrideStatusPartial")}</option>
                                <option value="incorrect">{t("overrideStatusIncorrect")}</option>
                              </select>

                              <Input
                                type="number"
                                min={0}
                                max={100}
                                step={1}
                                value={pctVal}
                                aria-label={t("scorePercentLabel")}
                                placeholder={t("scorePercentLabel")}
                                data-testid={`entry-override-percent-${item.id}`}
                                onChange={(e) =>
                                  updateItemDraft(selectedAttemptId, pk, item, { percent: e.target.value })
                                }
                                className="h-9 bg-surface text-xs tabular-nums"
                              />

                              <Input
                                value={commentVal}
                                aria-label={t("feedbackInputLabel")}
                                placeholder={t("feedbackInputLabel")}
                                data-testid={`entry-override-comment-${item.id}`}
                                onChange={(e) =>
                                  updateItemDraft(selectedAttemptId, pk, item, { comment: e.target.value })
                                }
                                className="h-9 bg-surface text-xs"
                              />

                              {item.appealStatus && item.appealStatus !== "none" ? (
                                <select
                                  aria-label={t("appealResolutionLabel")}
                                  data-testid={`entry-override-resolution-${item.id}`}
                                  value={resolutionVal}
                                  onChange={(e) =>
                                    updateItemDraft(selectedAttemptId, pk, item, { resolution: e.target.value })
                                  }
                                  className="h-9 rounded-field border border-border bg-surface px-2.5 text-xs text-fg"
                                >
                                  <option value="">{t("appealResolutionKeep")}</option>
                                  <option value="accepted">{t("appealResolutionAccept")}</option>
                                  <option value="rejected">{t("appealResolutionReject")}</option>
                                </select>
                              ) : (
                                <div className="hidden lg:block" aria-hidden />
                              )}

                              <Button
                                type="button"
                                size="sm"
                                loading={savingItemId === item.id}
                                disabled={savingItemId === item.id}
                                data-testid={`entry-save-override-${item.id}`}
                                onClick={() => void handleSaveOverride(pk, item)}
                                className="h-9 whitespace-nowrap"
                              >
                                <Save className="size-3.5" aria-hidden />
                                {t("saveOverrideBtn")}
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })
              )}
            </>
          )}
        </Card>
      )}

      {/* Instant Results Ready Export Modal right after single-row or bulk Finish & Finalize */}
      {resultsReady && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-bg/80 p-4 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) setResultsReady(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="results-ready-modal-title"
            data-testid="results-ready-modal"
            className="w-full max-w-lg space-y-4 rounded-card border border-brand/40 bg-surface p-5 shadow-e3 sm:p-6"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <span className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-success-bg text-success">
                  <CheckCircle2 className="size-5" aria-hidden />
                </span>
                <div>
                  <h2 id="results-ready-modal-title" className="text-lg font-bold text-fg">
                    {t("resultsReadyTitle")}
                  </h2>
                  <p className="mt-0.5 text-xs text-fg-muted">
                    {resultsReady.mode === "single"
                      ? t("resultsReadySingleSubtitle", { student: resultsReady.studentName })
                      : t("resultsReadyBulkSubtitle", { count: resultsReady.finalizedCount })}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label={t("close")}
                onClick={() => setResultsReady(null)}
                className="rounded-field p-1 text-fg-muted hover:bg-surface-hover hover:text-fg"
              >
                <X className="size-4" aria-hidden />
              </button>
            </div>

            <div className="space-y-1.5 rounded-field border border-success-border bg-success-bg/25 p-3.5 text-xs">
              {resultsReady.mode === "single" && (
                <>
                  <p className="font-bold text-fg tabular-nums" data-testid="results-ready-score">
                    {t("resultsReadyScoreSummary", {
                      score: resultsReady.totalScore,
                      max: resultsReady.maxScore,
                      percent: resultsReady.finalPercent,
                    })}
                  </p>
                  <p className="font-semibold text-success tabular-nums" data-testid="results-ready-delta">
                    {resultsReady.originalPercent !== resultsReady.finalPercent
                      ? t("resultsReadyDelta", {
                          from: resultsReady.originalPercent,
                          to: resultsReady.finalPercent,
                        })
                      : t("resultsReadyUnchanged", { percent: resultsReady.finalPercent })}
                  </p>
                </>
              )}
              <p className="text-fg-muted tabular-nums" data-testid="results-ready-timestamp">
                {t("resultsReadyFinalizedAt", { time: resultsReady.finalizedAt })}
              </p>
              <p className="pt-1 text-fg-muted">{t("resultsReadyLockedNotice")}</p>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <Button asChild variant="primary" size="sm" className="min-h-10 justify-center">
                <a href={resultsReady.xlsxUrl} download data-testid="results-ready-download-xlsx">
                  <FileSpreadsheet className="size-4" aria-hidden />
                  {t("resultsReadyDownloadExcel")}
                </a>
              </Button>
              <Button asChild variant="outline" size="sm" className="min-h-10 justify-center">
                <a href={resultsReady.pdfUrl} download data-testid="results-ready-download-pdf">
                  <FileText className="size-4 text-danger" aria-hidden />
                  {t("resultsReadyDownloadPdf")}
                </a>
              </Button>
            </div>

            {resultsReady.mode === "single" && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs text-fg-muted">
                <span>{t("resultsReadyExamReportHint")}</span>
                <div className="flex items-center gap-2">
                  <a
                    href={resultsReady.examXlsxUrl}
                    download
                    data-testid="results-ready-exam-xlsx"
                    className="font-semibold text-brand hover:underline"
                  >
                    {t("exportExcel")}
                  </a>
                  <span>·</span>
                  <a
                    href={resultsReady.examPdfUrl}
                    download
                    data-testid="results-ready-exam-pdf"
                    className="font-semibold text-brand hover:underline"
                  >
                    {t("exportPdf")}
                  </a>
                </div>
              </div>
            )}

            <div className="flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="results-ready-close"
                onClick={() => setResultsReady(null)}
              >
                {t("resultsReadyDone")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
