"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpDown,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  GraduationCap,
  PenLine,
  RefreshCw,
  Search,
} from "lucide-react";
import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import {
  buildGradebookCsv,
  formatManualSkillCell,
  formatObjectiveSkillCell,
  formatOverallCell,
  type GradebookResponse,
  type GradebookRow,
  type GradebookSortKey,
} from "./gradebook-helpers";
import { ForensicTimelineDrawer } from "./ForensicTimelineDrawer";
import { IntegrityBadge } from "./IntegrityBadge";

type StatusFilter = "all" | "needs_grading" | "graded";

function formatShortDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function AllStudentsBandGradebook({ initialGroupId = "" }: { initialGroupId?: string }) {
  const [groupOverride, setGroupOverride] = React.useState<string | null>(null);
  const groupId = groupOverride ?? initialGroupId;
  const setGroupId = (next: string) => setGroupOverride(next);
  const [examId, setExamId] = React.useState("");
  const [status, setStatus] = React.useState<StatusFilter>("all");
  const [search, setSearch] = React.useState("");
  const [sort, setSort] = React.useState<GradebookSortKey>("date_desc");
  const [timelineAttemptId, setTimelineAttemptId] = React.useState<string | null>(null);

  const queryParams = React.useMemo(() => {
    const sp = new URLSearchParams();
    if (groupId) sp.set("groupId", groupId);
    if (examId) sp.set("examId", examId);
    if (status !== "all") sp.set("status", status);
    if (search.trim()) sp.set("search", search.trim());
    sp.set("sort", sort);
    sp.set("limit", "200");
    return sp.toString();
  }, [groupId, examId, status, search, sort]);

  const q = useQuery({
    queryKey: ["teacher", "exam-gradebook", queryParams],
    queryFn: () => api.get<GradebookResponse>(`/teacher/exam-gradebook?${queryParams}`),
    staleTime: 30_000,
  });

  const data = q.data;
  const rows = data?.rows ?? [];
  const summary = data?.summary;
  const groups = data?.filters.groups ?? [];
  const exams = data?.filters.exams ?? [];

  function handleExportCsv() {
    if (!rows.length) return;
    const csv = buildGradebookCsv(rows);
    const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `exam-band-gradebook-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-4" data-testid="all-students-band-gradebook">
      {/* KPI strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card className="p-3.5">
          <div className="flex items-center justify-between text-xs font-medium text-fg-muted">
            <span>Total Attempts</span>
            <GraduationCap className="size-4 text-fg-subtle" />
          </div>
          <p className="mt-1.5 text-2xl font-bold tabular-nums text-fg" data-testid="gradebook-kpi-total">
            {summary?.total ?? "—"}
          </p>
        </Card>
        <Card className="p-3.5">
          <div className="flex items-center justify-between text-xs font-medium text-fg-muted">
            <span>Needs Grading</span>
            <Clock className="size-4 text-warning" />
          </div>
          <p className="mt-1.5 text-2xl font-bold tabular-nums text-warning" data-testid="gradebook-kpi-pending">
            {summary?.needsGrading ?? "—"}
          </p>
        </Card>
        <Card className="p-3.5">
          <div className="flex items-center justify-between text-xs font-medium text-fg-muted">
            <span>Graded</span>
            <CheckCircle2 className="size-4 text-success" />
          </div>
          <p className="mt-1.5 text-2xl font-bold tabular-nums text-success" data-testid="gradebook-kpi-graded">
            {summary?.graded ?? "—"}
          </p>
        </Card>
        <Card className="p-3.5">
          <div className="flex items-center justify-between text-xs font-medium text-fg-muted">
            <span>Avg IELTS Band</span>
            <Badge variant="brand" size="sm">Band</Badge>
          </div>
          <p className="mt-1.5 text-2xl font-bold tabular-nums text-brand" data-testid="gradebook-kpi-avg">
            {summary?.averageBand != null ? summary.averageBand.toFixed(1) : "—"}
          </p>
        </Card>
      </div>

      {/* Filters & actions */}
      <Card className="p-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-subtle" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search student or exam..."
              aria-label="Search student or exam"
              className="h-9 pl-9"
              data-testid="gradebook-search"
            />
          </div>

          <select
            value={groupId}
            onChange={(e) => setGroupId(e.target.value)}
            aria-label="Filter by group"
            data-testid="gradebook-group-filter"
            className="h-9 rounded-field border border-input-border bg-surface px-3 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-brand"
          >
            <option value="">All Groups</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>

          <select
            value={examId}
            onChange={(e) => setExamId(e.target.value)}
            aria-label="Filter by exam"
            data-testid="gradebook-exam-filter"
            className="h-9 max-w-[220px] rounded-field border border-input-border bg-surface px-3 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-brand"
          >
            <option value="">All Exams</option>
            {exams.map((ex) => (
              <option key={ex.id} value={ex.id}>
                {ex.title}
              </option>
            ))}
          </select>

          <div className="inline-flex rounded-field border border-border bg-bg-subtle p-0.5" role="group" aria-label="Grading status filter">
            {(
              [
                ["all", "All"],
                ["needs_grading", "Needs Grading"],
                ["graded", "Graded"],
              ] as Array<[StatusFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatus(key)}
                data-testid={`gradebook-status-${key}`}
                className={cn(
                  "rounded-chip px-2.5 py-1 text-xs font-medium transition-colors",
                  status === key
                    ? "bg-surface text-fg shadow-xs"
                    : "text-fg-muted hover:text-fg",
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-1.5 text-xs text-fg-muted">
            <ArrowUpDown className="size-3.5" />
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as GradebookSortKey)}
              aria-label="Sort results"
              data-testid="gradebook-sort"
              className="h-9 rounded-field border border-input-border bg-surface px-2.5 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-brand"
            >
              <option value="date_desc">Newest First</option>
              <option value="date_asc">Oldest First</option>
              <option value="band_desc">Highest Band</option>
              <option value="band_asc">Lowest Band</option>
              <option value="name_asc">Student A–Z</option>
            </select>
          </label>

          <div className="ml-auto flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => q.refetch()}
              aria-label="Refresh gradebook"
            >
              <RefreshCw className={cn("size-4", q.isFetching && "animate-spin")} />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!rows.length}
              onClick={handleExportCsv}
              data-testid="gradebook-export-csv"
            >
              <Download className="size-4" />
              Export CSV
            </Button>
          </div>
        </div>
      </Card>

      {/* Table */}
      {q.isError ? (
        <ErrorState
          title="Could not load exam gradebook"
          action={
            <Button variant="outline" size="sm" onClick={() => q.refetch()}>
              Retry
            </Button>
          }
        />
      ) : q.isLoading ? (
        <Skeleton className="h-72" />
      ) : rows.length === 0 ? (
        <EmptyState
          title="No student exam results match these filters"
          description="Try clearing a filter or wait for students to submit assigned mock exams."
        />
      ) : (
        <div className="overflow-x-auto rounded-card border border-border bg-surface">
          <table className="w-full min-w-[960px] text-sm" data-testid="gradebook-table">
            <thead className="bg-bg-subtle text-left text-xs font-semibold tracking-wide text-fg-muted uppercase">
              <tr>
                <th className="px-3 py-2.5">Student</th>
                <th className="px-3 py-2.5">Group</th>
                <th className="px-3 py-2.5">Exam / Mode</th>
                <th className="px-3 py-2.5">Date</th>
                <th className="px-3 py-2.5 text-center">Listening</th>
                <th className="px-3 py-2.5 text-center">Reading</th>
                <th className="px-3 py-2.5 text-center">Writing</th>
                <th className="px-3 py-2.5 text-center">Speaking</th>
                <th className="px-3 py-2.5 text-center">Overall</th>
                <th className="px-3 py-2.5">Integrity</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((row) => (
                <GradebookTableRow
                  key={row.attemptId}
                  row={row}
                  onOpenTimeline={() => setTimelineAttemptId(row.attemptId)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {timelineAttemptId && (
        <ForensicTimelineDrawer
          attemptId={timelineAttemptId}
          onClose={() => setTimelineAttemptId(null)}
          onActionCompleted={() => {
            void q.refetch();
          }}
        />
      )}
    </div>
  );
}

function GradebookTableRow({
  row,
  onOpenTimeline,
}: {
  row: GradebookRow;
  onOpenTimeline: () => void;
}) {
  const pending = row.gradingStatus === "needs_grading";
  const listening = formatObjectiveSkillCell(row.listening, row.gradingSystem);
  const reading = formatObjectiveSkillCell(row.reading, row.gradingSystem);
  const writing = formatManualSkillCell(row.writing, row.gradingSystem, pending);
  const speaking = formatManualSkillCell(row.speaking, row.gradingSystem, pending);
  const overall = formatOverallCell(row);

  return (
    <tr className="hover:bg-surface-hover/50 transition-colors" data-testid="gradebook-row">
      <td className="px-3 py-2.5 font-medium text-fg">{row.studentName || "—"}</td>
      <td className="px-3 py-2.5 text-fg-muted">{row.groupName}</td>
      <td className="px-3 py-2.5">
        <div className="font-medium text-fg line-clamp-1">{row.examTitle}</div>
        <div className="mt-0.5 flex items-center gap-1.5">
          <Badge variant={row.modeLabel === "Full Exam" ? "brand" : "neutral"} size="sm">
            {row.modeLabel}
          </Badge>
          <span className="text-[11px] uppercase text-fg-subtle">
            {row.gradingSystem === "ielts" ? "IELTS" : "Multilevel"}
          </span>
        </div>
      </td>
      <td className="px-3 py-2.5 whitespace-nowrap text-xs text-fg-muted tabular-nums">
        {formatShortDate(row.date)}
      </td>
      <td className="px-3 py-2.5 text-center tabular-nums">
        <div className="font-semibold text-fg">{listening.primary}</div>
        {listening.secondary && (
          <div className="text-[11px] text-fg-subtle">({listening.secondary})</div>
        )}
      </td>
      <td className="px-3 py-2.5 text-center tabular-nums">
        <div className="font-semibold text-fg">{reading.primary}</div>
        {reading.secondary && (
          <div className="text-[11px] text-fg-subtle">({reading.secondary})</div>
        )}
      </td>
      <td className="px-3 py-2.5 text-center tabular-nums">
        <span className={cn("font-semibold", writing === "Pending" ? "text-warning" : "text-fg")}>
          {writing}
        </span>
      </td>
      <td className="px-3 py-2.5 text-center tabular-nums">
        <span className={cn("font-semibold", speaking === "Pending" ? "text-warning" : "text-fg")}>
          {speaking}
        </span>
      </td>
      <td className="px-3 py-2.5 text-center tabular-nums">
        <div className={cn("font-bold", pending ? "text-warning" : "text-brand")}>
          {overall.primary}
        </div>
        {overall.secondary && (
          <div className="text-[11px] font-medium text-fg-muted">{overall.secondary}</div>
        )}
      </td>
      <td className="px-3 py-2.5 whitespace-nowrap">
        <IntegrityBadge
          status={row.integrityStatus ?? "CLEAN"}
          strikeCount={row.strikeCount}
          riskScore={row.riskScore}
          onClick={onOpenTimeline}
        />
      </td>
      <td className="px-3 py-2.5 whitespace-nowrap">
        {row.gradingStatus === "needs_grading" ? (
          <Badge variant="warning">Pending Grade</Badge>
        ) : row.gradingStatus === "graded" ? (
          <Badge variant="success">Graded</Badge>
        ) : (
          <Badge variant="neutral">In Progress</Badge>
        )}
      </td>
      <td className="px-3 py-2.5 text-right whitespace-nowrap">
        {pending && row.canGrade ? (
          <Button size="sm" asChild>
            <Link href={`/mock/attempt/${row.attemptId}`}>
              <PenLine className="size-3.5" />
              Grade
            </Link>
          </Button>
        ) : (
          <Button size="sm" variant="outline" asChild>
            <Link href={`/mock/attempt/${row.attemptId}`}>
              <Eye className="size-3.5" />
              View Report
            </Link>
          </Button>
        )}
      </td>
    </tr>
  );
}
