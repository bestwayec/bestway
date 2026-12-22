"use client";

import * as React from "react";
import {
  Archive,
  BookOpen,
  CalendarClock,
  Pencil,
  Plus,
  Search,
  User,
  Users,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/feedback";
import { PageHeader } from "@/components/app/page-header";
import { GroupFormDialog } from "@/components/groups/group-form-dialog";
import { useGroups } from "@/hooks/use-groups";
import { GroupAnalyticsDashboard } from "@/components/teacher/group-analytics-dashboard";
import type { GroupListItem, ScheduleItem } from "@/lib/types";

function scheduleSummary(schedule: ScheduleItem[] | null, tw: (k: string) => string): string {
  if (!schedule || schedule.length === 0) return "";
  const days = [...new Set(schedule.map((s) => s.day))].map((d) => tw(d)).join(", ");
  const time = schedule[0] ? `${schedule[0].startTime}–${schedule[0].endTime}` : "";
  return time ? `${days} · ${time}` : days;
}

export function GroupsView() {
  const t = useTranslations("groups");
  const tc = useTranslations("common");
  const tw = useTranslations("weekdaysShort");
  const tm = useTranslations("classroomManagement");
  const ta = useTranslations("groupAnalytics");
  const [archived, setArchived] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const { data, isLoading, isError, refetch } = useGroups({ archived, search });

  const [dialog, setDialog] = React.useState<{ open: boolean; group: GroupListItem | null }>({
    open: false,
    group: null,
  });

  const groups = data ?? [];
  const [selectedGroupId, setSelectedGroupId] = React.useState<string>("");

  React.useEffect(() => {
    if (groups.length > 0 && (!selectedGroupId || !groups.some((g) => g.id === selectedGroupId))) {
      setSelectedGroupId(groups[0].id);
    }
  }, [groups, selectedGroupId]);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        title={t("title")}
        actions={
          <Button size="sm" onClick={() => setDialog({ open: true, group: null })}>
            <Plus aria-hidden />
            <span>{t("create")}</span>
          </Button>
        }
      />

      <div className="flex flex-col gap-3 rounded-card border border-border bg-surface p-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 sm:max-w-sm">
          <label htmlFor="groups-search-input" className="sr-only">
            {tm("search")}
          </label>
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-subtle"
            aria-hidden
          />
          <Input
            id="groups-search-input"
            type="search"
            maxLength={100}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={tm("search")}
            className="pl-9 pr-8"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              aria-label={tc("close")}
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded-control p-1 text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          )}
        </div>
        <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-control border border-border bg-bg-subtle px-3 py-1.5 text-sm font-medium text-fg transition-colors hover:border-border-strong focus-within:ring-2 focus-within:ring-brand">
          <input
            type="checkbox"
            checked={archived}
            onChange={(event) => setArchived(event.target.checked)}
            className="size-4 accent-brand"
          />
          <Archive className="size-3.5 text-fg-muted" aria-hidden />
          <span>{tm("archived")}</span>
        </label>
      </div>

      {isError ? (
        <ErrorState
          title={tc("error")}
          action={
            <Button variant="outline" size="sm" onClick={() => refetch()}>
              {tc("retry")}
            </Button>
          }
        />
      ) : isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-40 rounded-card" />
          ))}
        </div>
      ) : groups.length === 0 ? (
        <EmptyState
          icon={BookOpen}
          title={t("empty")}
          description={t("emptyHint")}
          action={
            <Button size="sm" onClick={() => setDialog({ open: true, group: null })}>
              <Plus aria-hidden />
              <span>{t("create")}</span>
            </Button>
          }
        />
      ) : (
        <>
          {selectedGroupId && (
            <div className="space-y-3">
              <label className="flex w-fit items-center gap-2.5 text-sm font-medium text-fg">
                <span className="text-fg-muted">{ta("selectGroup")}</span>
                <select
                  value={selectedGroupId}
                  onChange={(event) => setSelectedGroupId(event.target.value)}
                  className="min-h-10 rounded-field border border-input-border bg-surface px-3 text-sm text-fg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  {groups.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </select>
              </label>
              <GroupAnalyticsDashboard
                key={selectedGroupId}
                groupId={selectedGroupId}
                groupName={groups.find((group) => group.id === selectedGroupId)?.name}
              />
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            {groups.map((g) => (
              <Card
                key={g.id}
                className="flex flex-col justify-between p-5 transition-colors hover:border-brand/40"
              >
                <div>
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex min-w-0 items-start gap-3">
                      <div className="flex size-10 shrink-0 items-center justify-center rounded-control bg-brand-subtle text-brand">
                        <Users className="size-5" aria-hidden />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate text-base font-semibold text-fg">{g.name}</p>
                          {g.archived && <Badge variant="neutral">{tm("archived")}</Badge>}
                        </div>
                        <p className="mt-1 flex items-center gap-1.5 text-sm text-fg-muted">
                          <User className="size-3.5 shrink-0" aria-hidden />
                          <span className="truncate">{g.teacherName ?? t("noTeacher")}</span>
                        </p>
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("edit")}
                      onClick={() => setDialog({ open: true, group: g })}
                    >
                      <Pencil aria-hidden />
                    </Button>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-fg-muted">
                    <span className="inline-flex items-center gap-1.5">
                      <Users className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                      {t("studentsCount", { count: g.studentsCount })}
                    </span>
                    {scheduleSummary(g.schedule, tw) && (
                      <span className="inline-flex items-center gap-1.5">
                        <CalendarClock className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                        {scheduleSummary(g.schedule, tw)}
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-4 flex items-center gap-2 border-t border-border pt-3.5">
                  <Button asChild variant="outline" size="sm" className="flex-1">
                    <Link href={`/groups/${g.id}`}>{t("students")}</Link>
                  </Button>
                  <Button asChild variant="ghost" size="sm">
                    <Link href={`/attendance?group=${g.id}`}>{t("openPanel")}</Link>
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        </>
      )}

      <GroupFormDialog
        open={dialog.open}
        group={dialog.group}
        onClose={() => setDialog({ open: false, group: null })}
      />
    </div>
  );
}
