"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  FileSpreadsheet,
  FileText,
  Save,
  ShieldAlert,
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
import type { EntryExamAttemptResult, EntryExamTranslationResultItem } from "@/lib/entry-exam";
import { cn } from "@/lib/utils";

export interface EntryExamResultRow {
  index: number;
  attemptId: string;
  studentId: string;
  studentName: string;
  groupId: string | null;
  groupName: string;
  partAScore: number;
  partAMax: number;
  partBScore: number;
  partBMax: number;
  partCScore: number;
  partCMax: number;
  partDScore: number;
  partDMax: number;
  totalScore: number;
  maxScore: number;
  percent: number;
  passed: boolean;
  statusUz: string;
  gradingStatus: string;
  violations: number;
  submittedAt: string;
}

export interface EntryExamResultsResponse {
  exam: {
    id: string;
    title: string;
    passingScorePercent: number;
    maxScores: {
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
    status: string;
    attemptScope: string;
  };
  groups: Array<{ id: string; name: string }>;
  summary: {
    total: number;
    passed: number;
    failed: number;
    passRate: number;
    avgScore: number;
    avgPercent: number;
    maxScore: number;
    passingScorePercent: number;
  };
  rows: EntryExamResultRow[];
  exportedAt: string;
}

export function buildEntryExportUrl(
  examId: string,
  format: "xlsx" | "pdf",
  filters: { groupId?: string; status?: string; attemptScope?: string },
): string {
  const params = new URLSearchParams();
  params.set("format", format);
  if (filters.groupId) params.set("group_id", filters.groupId);
  if (filters.status && filters.status !== "all") params.set("status", filters.status);
  params.set("attempt_scope", filters.attemptScope || "first");
  return `/api/backend/exams/${encodeURIComponent(examId)}/results/export?${params.toString()}`;
}

export function EntryExamResultsView({ examId }: { examId: string }) {
  const t = useTranslations("entryExamResults");
  const queryClient = useQueryClient();

  const [groupId, setGroupId] = React.useState("");
  const [status, setStatus] = React.useState<"all" | "passed" | "failed">("all");
  const [attemptScope, setAttemptScope] = React.useState<"first" | "latest" | "best">("first");
  const [selectedAttemptId, setSelectedAttemptId] = React.useState<string | null>(null);
  const [overrideEdits, setOverrideEdits] = React.useState<Record<string, { score: string; feedback: string }>>({});
  const [savingItemId, setSavingItemId] = React.useState<string | null>(null);

  const resultsQ = useQuery({
    queryKey: ["entry-exam-results", examId, groupId, status, attemptScope],
    queryFn: () =>
      api.get<EntryExamResultsResponse>(`/exams/${encodeURIComponent(examId)}/results`, {
        ...(groupId ? { group_id: groupId } : {}),
        ...(status !== "all" ? { status } : {}),
        attempt_scope: attemptScope,
      }),
  });

  const detailQ = useQuery({
    queryKey: ["entry-exam-attempt-detail", examId, selectedAttemptId],
    enabled: Boolean(selectedAttemptId),
    queryFn: () =>
      api.get<EntryExamAttemptResult>(
        `/exams/${encodeURIComponent(examId)}/attempts/${encodeURIComponent(selectedAttemptId!)}`,
      ),
  });

  const xlsxUrl = buildEntryExportUrl(examId, "xlsx", { groupId, status, attemptScope });
  const pdfUrl = buildEntryExportUrl(examId, "pdf", { groupId, status, attemptScope });

  async function handleSaveOverride(part: "partA" | "partB", item: EntryExamTranslationResultItem) {
    if (!selectedAttemptId) return;
    const draft = overrideEdits[item.id];
    const hasDraftScore = draft?.score !== undefined;
    if (hasDraftScore && draft.score.trim() === "") {
      toast.error(t("invalidScore"));
      return;
    }
    const parsedScore = hasDraftScore ? Number(draft.score) : item.score;
    const feedback = draft?.feedback !== undefined ? draft.feedback : item.feedback;
    if (!Number.isFinite(parsedScore) || parsedScore < 0 || parsedScore > item.maxScore) {
      toast.error(t("invalidScore"));
      return;
    }
    setSavingItemId(item.id);
    try {
      await api.patch(
        `/exams/${encodeURIComponent(examId)}/attempts/${encodeURIComponent(selectedAttemptId)}/override`,
        {
          itemId: item.id,
          part,
          score: parsedScore,
          feedback,
        },
      );
      toast.success(t("overrideSaved"));
      void queryClient.invalidateQueries({ queryKey: ["entry-exam-attempt-detail", examId, selectedAttemptId] });
      void queryClient.invalidateQueries({ queryKey: ["entry-exam-results", examId] });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("overrideFailed"));
    } finally {
      setSavingItemId(null);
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

      <section aria-label={t("summaryHeading")} className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <StatTile label={t("statTotal")} value={summary.total} />
        <StatTile label={t("statPassed")} value={summary.passed} />
        <StatTile label={t("statFailed")} value={summary.failed} />
        <StatTile label={t("statPassRate")} value={`${summary.passRate}%`} />
        <StatTile label={t("statAvgScore")} value={`${summary.avgScore}/${summary.maxScore}`} hint={`${summary.avgPercent}%`} />
      </section>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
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
                  <TableHead numeric>{t("colPartA", { max: maxS.partA })}</TableHead>
                  <TableHead numeric>{t("colPartB", { max: maxS.partB })}</TableHead>
                  <TableHead numeric>{t("colPartC", { max: maxS.partC })}</TableHead>
                  <TableHead numeric>{t("colReading", { max: maxS.partD })}</TableHead>
                  <TableHead numeric>{t("colTotal")}</TableHead>
                  <TableHead numeric>{t("colPercent")}</TableHead>
                  <TableHead>{t("colStatus")}</TableHead>
                  <TableHead numeric>{t("colViolations")}</TableHead>
                  <TableHead>{t("colSubmitted")}</TableHead>
                  <TableHead>{t("colActions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((row) => (
                  <TableRow key={row.attemptId} data-testid={`entry-result-row-${row.attemptId}`}>
                    <TableCell className="tabular-nums text-fg-muted">{row.index}</TableCell>
                    <TableCell className="font-medium text-fg">{row.studentName}</TableCell>
                    <TableCell className="text-fg-muted">{row.groupName}</TableCell>
                    <TableCell numeric className="tabular-nums">{row.partAScore}</TableCell>
                    <TableCell numeric className="tabular-nums">{row.partBScore}</TableCell>
                    <TableCell numeric className="tabular-nums">{row.partCScore}</TableCell>
                    <TableCell numeric className="tabular-nums">{row.partDScore}</TableCell>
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
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setSelectedAttemptId(selectedAttemptId === row.attemptId ? null : row.attemptId);
                          setOverrideEdits({});
                        }}
                      >
                        <Eye className="size-3.5" aria-hidden />
                        <span>{t("reviewBtn")}</span>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Teacher Sentence Override Inspector */}
      {selectedAttemptId && detailQ.data && (
        <Card className="space-y-4 p-4 sm:p-5" data-testid="entry-override-panel">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-fg">{t("overrideTitle")}</h2>
              <p className="text-xs text-fg-muted">
                {detailQ.data.totalScore}/{detailQ.data.maxScore} ({detailQ.data.percent}%) ·{" "}
                {detailQ.data.passed ? t("passedBadge") : t("failedBadge")}
              </p>
            </div>
            <Button size="sm" variant="outline" onClick={() => setSelectedAttemptId(null)}>
              {t("close")}
            </Button>
          </div>
          {(["partA", "partB"] as const).map((pk) => {
            const items = detailQ.data?.parts[pk]?.items ?? [];
            if (!items.length) return null;
            return (
              <div key={pk} className="space-y-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wide text-fg-subtle">
                  {pk === "partA" ? t("colPartA", { max: maxS.partA }) : t("colPartB", { max: maxS.partB })}
                </h3>
                {items.map((item) => {
                  const draft = overrideEdits[item.id];
                  const scoreVal = draft?.score ?? String(item.score);
                  const fbVal = draft?.feedback ?? item.feedback;
                  return (
                    <div
                      key={item.id}
                      className={cn(
                        "space-y-2 rounded-field border border-border bg-bg-subtle p-3 text-xs",
                      )}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold text-fg">{item.sourceText}</p>
                          <p className="mt-0.5 text-fg-muted">
                            {t("studentAnswerLabel")}: <span className="font-medium text-fg">{item.userAnswer || "—"}</span>
                          </p>
                          {item.modelTranslation && (
                            <p className="mt-0.5 text-success">
                              {t("modelLabel")}: {item.modelTranslation}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Input
                            type="number"
                            min={0}
                            max={item.maxScore}
                            step={0.5}
                            value={scoreVal}
                            aria-label={t("scoreInputLabel")}
                            onChange={(e) =>
                              setOverrideEdits((prev) => ({
                                ...prev,
                                [item.id]: { score: e.target.value, feedback: fbVal },
                              }))
                            }
                            className="h-8 w-20 bg-surface text-xs tabular-nums"
                          />
                          <Button
                            size="sm"
                            loading={savingItemId === item.id}
                            onClick={() => void handleSaveOverride(pk, item)}
                          >
                            <Save className="size-3.5" aria-hidden />
                            {t("saveOverride")}
                          </Button>
                        </div>
                      </div>
                      <Input
                        value={fbVal}
                        aria-label={t("feedbackInputLabel")}
                        onChange={(e) =>
                          setOverrideEdits((prev) => ({
                            ...prev,
                            [item.id]: { score: scoreVal, feedback: e.target.value },
                          }))
                        }
                        className="h-8 bg-surface text-xs"
                      />
                    </div>
                  );
                })}
              </div>
            );
          })}
        </Card>
      )}
    </div>
  );
}
