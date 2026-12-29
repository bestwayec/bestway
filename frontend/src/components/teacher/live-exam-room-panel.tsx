"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  Flag,
  KeyRound,
  Lock,
  LockOpen,
  Monitor,
  Play,
  Plus,
  Radio,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  Users,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Link } from "@/i18n/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Avatar } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/feedback";
import {
  useCloseLiveExamRoom,
  useCreateLiveExamRoom,
  useLiveExamRoomAction,
  useLiveExamRoomMonitor,
  useLiveExamRooms,
  useMockExams,
} from "@/hooks/use-mock";
import { useGroups } from "@/hooks/use-groups";
import { api, ApiError } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { AnimatedProgressBar, RadarPulseDot } from "@/components/motion";
import type { LiveRoomSimulatorMode } from "@/lib/types";
import type { GeStoredExam } from "@/lib/general-english-checker";

function studentInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "??";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function LiveExamRoomPanel({
  defaultGroupId,
  className,
  compact = false,
  openCreateSignal = 0,
  preselectExamId = null,
}: {
  defaultGroupId?: string;
  className?: string;
  /** Ixcham gorizontal panel: faol xona bo'lmasa faqat bitta qator ko'rinadi */
  compact?: boolean;
  /** Qiymat o'zgarganda yaratish formasi ochiladi (tezkor harakatlar uchun) */
  openCreateSignal?: number;
  /** Pre-selected exam ID (Mock, General English, or IELTS Entry Exam) for Create Live Room */
  preselectExamId?: string | null;
}) {
  const t = useTranslations("liveRoom");
  const roomsQ = useLiveExamRooms(defaultGroupId);
  const examsQ = useMockExams(undefined, undefined, { acrossPrograms: true });
  const geExamsQ = useQuery({
    queryKey: ["general-english", "exams", "live-room"],
    queryFn: async () => {
      const res = await api.get<{ exams: GeStoredExam[] }>("/general-english/exams");
      return Array.isArray(res?.exams) ? res.exams : [];
    },
    staleTime: 60_000,
  });
  const groupsQ = useGroups();
  const createRoom = useCreateLiveExamRoom();
  const closeRoom = useCloseLiveExamRoom();
  const roomAction = useLiveExamRoomAction();

  const [showCreateForm, setShowCreateForm] = React.useState(Boolean(preselectExamId));
  const [selectedExamId, setSelectedExamId] = React.useState(preselectExamId ?? "");
  const [selectedGroupId, setSelectedGroupId] = React.useState(defaultGroupId ?? "");
  const [simulatorMode, setSimulatorMode] = React.useState<LiveRoomSimulatorMode>("cdi");
  const [roomTitle, setRoomTitle] = React.useState("");
  const [durationMinutes, setDurationMinutes] = React.useState("60");
  const [selectedRoomId, setSelectedRoomId] = React.useState<string | null>(null);
  const [copiedPin, setCopiedPin] = React.useState(false);
  const [copiedLink, setCopiedLink] = React.useState(false);
  const [downloadingExcel, setDownloadingExcel] = React.useState(false);
  const [closedRoomIds, setClosedRoomIds] = React.useState<string[]>([]);

  const mockExams = React.useMemo(() => examsQ.data ?? [], [examsQ.data]);
  const geExams = React.useMemo(() => geExamsQ.data ?? [], [geExamsQ.data]);

  const applyExamDefaults = React.useCallback(
    (examId: string) => {
      const mockMatch = mockExams.find((x) => x.id === examId);
      if (mockMatch) {
        setSimulatorMode(mockMatch.type === "multilevel" ? "dtm" : "cdi");
        if (mockMatch.durationMinutes && mockMatch.durationMinutes > 0) {
          setDurationMinutes(String(mockMatch.durationMinutes));
        }
        return;
      }
      const geMatch = geExams.find((x) => x.id === examId);
      if (geMatch) {
        setSimulatorMode("proctored");
        setDurationMinutes(String(geMatch.durationMinutes || (geMatch.examSubtype === "ielts_entry_exam" ? 60 : 45)));
      }
    },
    [mockExams, geExams],
  );

  React.useEffect(() => {
    if (openCreateSignal > 0) setShowCreateForm(true);
  }, [openCreateSignal]);

  React.useEffect(() => {
    if (!preselectExamId) return;
    setSelectedExamId(preselectExamId);
    setShowCreateForm(true);
    applyExamDefaults(preselectExamId);
  }, [preselectExamId, openCreateSignal, applyExamDefaults]);

  const rooms = roomsQ.data ?? [];
  const activeRooms = rooms.filter((r) => r.status === "active");

  React.useEffect(() => {
    if (!selectedRoomId && rooms.length > 0) {
      const firstActive = rooms.find((r) => r.status === "active") ?? rooms[0];
      setSelectedRoomId(firstActive.id);
    }
  }, [rooms, selectedRoomId]);

  React.useEffect(() => {
    if (selectedExamId) return;
    if (mockExams.length > 0) {
      setSelectedExamId(mockExams[0].id);
      if (mockExams[0].type === "multilevel") {
        setSimulatorMode("dtm");
      }
    } else if (geExams.length > 0) {
      setSelectedExamId(geExams[0].id);
      setSimulatorMode("proctored");
      setDurationMinutes(String(geExams[0].durationMinutes || 45));
    }
  }, [mockExams, geExams, selectedExamId]);

  const monitorQ = useLiveExamRoomMonitor(selectedRoomId, !!selectedRoomId);
  const currentRoom =
    monitorQ.data?.session ?? rooms.find((r) => r.id === selectedRoomId) ?? null;
  const participants = monitorQ.data?.participants ?? [];
  const summary = monitorQ.data?.summary;
  const totalAntiCheatAlerts =
    summary?.totalAntiCheatAlerts ??
    participants.reduce((acc, p) => acc + (p.antiCheatCount ?? 0), 0);
  const isCurrentRoomLocked =
    currentRoom?.isLocked === true || currentRoom?.examState === "locked";
  const isCurrentRoomWaiting = currentRoom?.examState === "waiting";
  const isGeOrEntryRoom = Boolean(
    currentRoom &&
      (currentRoom.examKind === "general_english" ||
        currentRoom.examType === "general_english" ||
        currentRoom.examType === "ielts_entry_exam" ||
        geExams.some((ge) => ge.id === currentRoom.examId)),
  );
  const isCurrentRoomClosed = Boolean(
    currentRoom &&
      (currentRoom.status === "completed" ||
        currentRoom.status === "closed" ||
        closedRoomIds.includes(currentRoom.id)),
  );
  const reviewGradesHref = currentRoom
    ? `/exam-builder/${encodeURIComponent(currentRoom.examId)}/entry-results?room=${encodeURIComponent(currentRoom.id)}`
    : "";
  const isExamDraft = React.useCallback(
    (examId?: string | null) => {
      if (!examId) return false;
      const geMatch = geExams.find((x) => x.id === examId);
      if (geMatch) return geMatch.isPublished === false;
      const mockMatch = mockExams.find((x) => x.id === examId);
      if (mockMatch) return mockMatch.isPublished === false;
      return false;
    },
    [geExams, mockExams],
  );
  const isSelectedExamDraft = isExamDraft(selectedExamId);
  const isCurrentRoomExamDraft = isExamDraft(currentRoom?.examId);

  async function handleCreateRoom(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedExamId) {
      toast.error(t("pickExamFirst"));
      return;
    }
    try {
      const created = await createRoom.mutateAsync({
        examId: selectedExamId,
        groupId: selectedGroupId || undefined,
        simulatorMode,
        title: roomTitle.trim() || undefined,
        durationMinutes: Number(durationMinutes) > 0 ? Number(durationMinutes) : undefined,
      });
      setSelectedRoomId(created.id);
      setShowCreateForm(false);
      toast.success(t("roomOpened", { pin: created.pin }));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t("createError"));
    }
  }

  async function handleCopyPin(pin: string) {
    try {
      await navigator.clipboard.writeText(pin);
      setCopiedPin(true);
      toast.success(t("pinCopied"));
      setTimeout(() => setCopiedPin(false), 2000);
    } catch {
      toast.error(t("copyError"));
    }
  }

  async function handleCopyInviteLink(pin: string) {
    try {
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      const url = `${origin}/mock?pin=${pin}`;
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      toast.success(t("linkCopied"));
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      toast.error(t("copyError"));
    }
  }

  async function handleDownloadExcel(roomId: string, pin: string) {
    setDownloadingExcel(true);
    try {
      const { blob, filename } = await api.downloadBlob(
        `/mock/live-rooms/${roomId}/export/excel`,
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename || `live_exam_${pin}_results.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success(t("excelDownloaded"));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t("excelError"));
    } finally {
      setDownloadingExcel(false);
    }
  }

  async function handleRoomControlAction(
    roomId: string,
    action: "start_exam" | "lock_room" | "unlock_room",
  ) {
    try {
      await roomAction.mutateAsync({ roomIdOrPin: roomId, action });
      if (action === "lock_room") toast.success(t("roomLockedToast"));
      else if (action === "unlock_room") toast.success(t("roomUnlockedToast"));
      else toast.success(t("examStartedToast"));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t("actionError"));
    }
  }

  async function handleCloseRoom(roomId: string) {
    try {
      await closeRoom.mutateAsync(roomId);
      setClosedRoomIds((prev) => (prev.includes(roomId) ? prev : [...prev, roomId]));
      toast.success(t("roomClosed"));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t("closeError"));
    }
  }

  function simulatorBadgeLabel(mode?: string) {
    if (mode === "proctored") return t("simulatorProctored");
    if (mode === "dtm") return t("simulatorDtm");
    return t("simulatorCdi");
  }

  return (
    <Card className={cn(compact ? "overflow-hidden border-brand/30 shadow-sm" : "mb-6 overflow-hidden border-brand/30 shadow-sm", className)}>
      <CardHeader className={cn("bg-bg-subtle/60", compact ? "py-3" : "border-b border-border pb-3")}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <RadarPulseDot tone="brand" size="md" active={activeRooms.length > 0} />
              <CardTitle className="text-base font-bold text-fg">
                {compact ? t("titleCompact") : t("title")}
              </CardTitle>
              <Badge variant={activeRooms.length > 0 ? "success" : "neutral"}>
                {activeRooms.length > 0 ? t("activeRooms", { count: activeRooms.length }) : t("noActiveRooms")}
              </Badge>
            </div>
            {!compact && (
              <CardDescription className="text-xs text-fg-muted">
                {t("description")}
              </CardDescription>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {selectedRoomId && (
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                onClick={() => void monitorQ.refetch()}
                title={t("refresh")}
                aria-label={t("refresh")}
              >
                <RefreshCw
                  className={cn("size-3.5", monitorQ.isFetching && "animate-spin")}
                />
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              onClick={() => setShowCreateForm((v) => !v)}
              className="bg-brand font-bold text-brand-fg hover:bg-brand-hover"
            >
              <Plus className="size-4 mr-1" />
              {showCreateForm ? t("close") : compact ? t("newRoomCompact") : t("newRoom")}
            </Button>
          </div>
        </div>
      </CardHeader>

      {(!compact || !!currentRoom || showCreateForm) && (
      <CardContent className="border-t border-border p-4 sm:p-5 space-y-5">
        {/* 1. Create Live Exam Room Form */}
        {showCreateForm && (
          <form
            onSubmit={(e) => void handleCreateRoom(e)}
            data-testid="live-room-create-form"
            className="rounded-xl border-2 border-brand/40 bg-bg-subtle/60 p-4 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold text-fg flex items-center gap-2">
                <KeyRound className="size-4 text-brand" />
                {t("formTitle")}
              </h4>
              <Badge variant="brand">{t("pinAuto")}</Badge>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="block text-xs font-semibold text-fg-muted mb-1">
                  {t("examLabel")}
                </label>
                <select
                  data-testid="live-room-exam-select"
                  value={selectedExamId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setSelectedExamId(id);
                    applyExamDefaults(id);
                  }}
                  className="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-fg"
                >
                  <option value="">{t("examPlaceholder")}</option>
                  {geExams.length > 0 && (
                    <optgroup label={t("examGroupGeneralEnglish")}>
                      {geExams.map((ge) => (
                        <option key={ge.id} value={ge.id}>
                          {ge.title} ({ge.examSubtype === "ielts_entry_exam" ? "Entry Exam" : "General English"})
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {mockExams.length > 0 && (
                    <optgroup label={t("examGroupMock")}>
                      {mockExams.map((ex) => (
                        <option key={ex.id} value={ex.id}>
                          {ex.title} ({ex.type === "multilevel" ? "Multi-Level" : ex.type === "sat" ? "Digital SAT" : "IELTS"})
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-fg-muted mb-1">
                  {t("groupLabel")}
                </label>
                <select
                  value={selectedGroupId}
                  onChange={(e) => setSelectedGroupId(e.target.value)}
                  className="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-fg"
                >
                  <option value="">{t("groupAll")}</option>
                  {(groupsQ.data ?? []).map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-fg-muted mb-1">
                  {t("simulatorLabel")}
                </label>
                <select
                  value={simulatorMode}
                  onChange={(e) => setSimulatorMode(e.target.value as LiveRoomSimulatorMode)}
                  className="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs font-bold text-fg"
                >
                  <option value="proctored">{t("simulatorProctored")}</option>
                  <option value="cdi">{t("simulatorCdi")}</option>
                  <option value="dtm">{t("simulatorDtm")}</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-fg-muted mb-1">
                  {t("durationLabel")}
                </label>
                <Input
                  type="number"
                  min={10}
                  max={240}
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(e.target.value)}
                  className="h-9 text-xs"
                />
              </div>
            </div>

            {isSelectedExamDraft && (
              <div
                data-testid="live-room-draft-pin-hint"
                className="flex flex-wrap items-center gap-2 rounded-field border border-warning-border bg-warning-bg px-3 py-2 text-xs text-warning"
              >
                <Badge variant="warning" className="shrink-0">
                  {t("pinOnlyDraftBadge")}
                </Badge>
                <span>{t("pinOnlyDraftHint")}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Input
                value={roomTitle}
                onChange={(e) => setRoomTitle(e.target.value)}
                placeholder={t("titlePlaceholder")}
                className="h-9 text-xs max-w-md"
              />
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setShowCreateForm(false)}
                >
                  {t("cancel")}
                </Button>
                <Button type="submit" size="sm" loading={createRoom.isPending}>
                  <Radio className="size-4 mr-1.5" />
                  {t("create")}
                </Button>
              </div>
            </div>
          </form>
        )}

        {/* Room selector tabs if multiple rooms exist */}
        {rooms.length > 1 && (
          <div className="flex flex-wrap items-center gap-2">
            {rooms.slice(0, 6).map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setSelectedRoomId(r.id)}
                className={cn(
                  "inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-all",
                  selectedRoomId === r.id
                    ? "border-brand bg-brand/15 text-brand-subtle-fg"
                    : "border-border bg-surface text-fg-muted hover:text-fg",
                )}
              >
                <span className="font-mono font-bold">PIN: {r.pin}</span>
                <span>·</span>
                <span className="truncate max-w-36">{r.title || r.examTitle || "Mock"}</span>
                <Badge variant={r.status === "active" ? "success" : "neutral"} className="text-[10px]">
                  {r.status === "active" ? t("statusActive") : t("statusClosed")}
                </Badge>
              </button>
            ))}
          </div>
        )}

        {/* Active Room Banner + Large 6-digit PIN */}
        {currentRoom ? (
          <div className="space-y-4">
            <div className="flex flex-col gap-4 rounded-2xl border border-brand/30 bg-gradient-to-r from-brand/10 via-surface to-surface p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={currentRoom.status === "active" ? "success" : "neutral"}>
                    {currentRoom.status === "active" ? t("roomLive") : t("statusClosed")}
                  </Badge>
                  {currentRoom.status === "active" && isCurrentRoomLocked && (
                    <Badge variant="warning" className="gap-1">
                      <Lock className="size-3" aria-hidden />
                      {t("roomLocked")}
                    </Badge>
                  )}
                  {isCurrentRoomExamDraft && (
                    <Badge
                      variant="warning"
                      title={t("pinOnlyDraftHint")}
                      data-testid="live-room-active-draft-badge"
                    >
                      {t("pinOnlyDraftBadge")}
                    </Badge>
                  )}
                  <Badge variant="info">
                    {simulatorBadgeLabel(currentRoom.simulatorMode)}
                  </Badge>
                  {currentRoom.groupName && (
                    <Badge variant="neutral">{currentRoom.groupName}</Badge>
                  )}
                </div>
                <h4 className="text-base font-bold text-fg">
                  {currentRoom.title || currentRoom.examTitle || t("untitled")}
                </h4>
                <p className="text-xs text-fg-muted">
                  {isCurrentRoomExamDraft ? t("pinOnlyDraftHint") : t("joinHint")}
                </p>
              </div>

              {/* Large 6-digit PIN display */}
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="rounded-card border-2 border-brand bg-bg px-4 py-2 text-center shadow-e1">
                  <p className="flex items-center justify-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-fg-muted">
                    {currentRoom.status === "active" ? <RadarPulseDot tone="brand" size="sm" /> : null}
                    {t("pinLabel")}
                  </p>
                  <p className="font-mono text-2xl sm:text-3xl font-black tracking-[0.28em] text-brand tabular-nums">
                    {currentRoom.pin}
                  </p>
                </div>

                <div className="flex flex-col gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void handleCopyPin(currentRoom.pin)}
                    className="h-8 text-xs justify-start active:scale-[0.98]"
                  >
                    {copiedPin ? <Check className="size-3.5 mr-1.5 text-brand" /> : <Copy className="size-3.5 mr-1.5" />}
                    {t("copyPin")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void handleCopyInviteLink(currentRoom.pin)}
                    className="h-8 text-xs justify-start active:scale-[0.98]"
                  >
                    {copiedLink ? <Check className="size-3.5 mr-1.5 text-brand" /> : <Monitor className="size-3.5 mr-1.5" />}
                    {t("copyLink")}
                  </Button>
                </div>
              </div>
            </div>

            {/* Summary Metrics + Clean Initials Chips (no fake avatar photos) + Room Controls */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="neutral" className="gap-1.5 py-1 px-2.5">
                  <Users className="size-3.5 text-brand" />
                  {t("joined")} <strong className="font-mono tabular-nums">{summary?.totalParticipants ?? summary?.totalStudents ?? participants.length}</strong>
                </Badge>
                {participants.length > 0 && (
                  <div className="flex items-center -space-x-1.5" aria-hidden>
                    {participants.slice(0, 4).map((p) => {
                      const label = p.name || p.studentName || "?";
                      return (
                        <span
                          key={p.attemptId || p.studentId}
                          title={label}
                          className="inline-flex size-7 items-center justify-center rounded-full border-2 border-surface bg-brand-subtle font-mono text-[10px] font-bold text-brand-subtle-fg"
                        >
                          {studentInitials(label)}
                        </span>
                      );
                    })}
                    {participants.length > 4 && (
                      <span className="inline-flex size-7 items-center justify-center rounded-full border-2 border-surface bg-bg-subtle font-mono text-[10px] font-bold text-fg-muted">
                        +{participants.length - 4}
                      </span>
                    )}
                  </div>
                )}
                <Badge variant="info" className="gap-1 py-1 px-2.5">
                  {t("inProgress")} <strong className="font-mono tabular-nums">{summary?.inProgressCount ?? participants.filter((p) => p.status === "in_progress" || p.status === "warning").length}</strong>
                </Badge>
                <Badge variant="success" className="gap-1 py-1 px-2.5">
                  {t("finished")} <strong className="font-mono tabular-nums">{summary?.completedCount ?? participants.filter((p) => p.status === "completed").length}</strong>
                </Badge>
                <Badge variant={totalAntiCheatAlerts > 0 ? "warning" : "neutral"} className="gap-1 py-1 px-2.5">
                  <ShieldAlert className="size-3.5" aria-hidden />
                  {t("antiCheatAlerts")} <strong className="font-mono tabular-nums">{totalAntiCheatAlerts}</strong>
                </Badge>
                {summary?.averageBand != null && (
                  <Badge variant="brand" className="gap-1 py-1 px-2.5">
                    {t("averageBand")} <strong className="font-mono tabular-nums">{Number(summary.averageBand).toFixed(1)}</strong>
                  </Badge>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {currentRoom.status === "active" && isCurrentRoomWaiting && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    loading={roomAction.isPending}
                    onClick={() => void handleRoomControlAction(currentRoom.id, "start_exam")}
                    className="active:scale-[0.98]"
                  >
                    <Play className="size-3.5 mr-1.5" />
                    {t("startExam")}
                  </Button>
                )}

                {currentRoom.status === "active" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    loading={roomAction.isPending}
                    onClick={() =>
                      void handleRoomControlAction(
                        currentRoom.id,
                        isCurrentRoomLocked ? "unlock_room" : "lock_room",
                      )
                    }
                    className="active:scale-[0.98]"
                  >
                    {isCurrentRoomLocked ? (
                      <LockOpen className="size-3.5 mr-1.5" />
                    ) : (
                      <Lock className="size-3.5 mr-1.5" />
                    )}
                    {isCurrentRoomLocked ? t("unlockRoom") : t("lockRoom")}
                  </Button>
                )}

                <Button
                  type="button"
                  size="sm"
                  loading={downloadingExcel}
                  onClick={() => void handleDownloadExcel(currentRoom.id, currentRoom.pin)}
                  className="bg-brand text-brand-fg hover:bg-brand-hover active:scale-[0.98]"
                >
                  <Download className="size-4 mr-1.5" />
                  {t("downloadExcel")}
                </Button>

                {currentRoom.status === "active" && !isCurrentRoomClosed && (
                  <Button
                    type="button"
                    size="sm"
                    variant="danger"
                    loading={closeRoom.isPending}
                    data-testid="live-room-close-btn"
                    onClick={() => void handleCloseRoom(currentRoom.id)}
                    className="active:scale-[0.98]"
                  >
                    <Square className="size-3.5 mr-1.5" />
                    {t("closeRoom")}
                  </Button>
                )}
              </div>
            </div>

            {isGeOrEntryRoom && isCurrentRoomClosed && (
              <div
                data-testid="live-room-review-handoff"
                className="flex flex-col gap-3 rounded-card border-2 border-brand/45 bg-brand-subtle/25 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex items-start gap-3">
                  <ClipboardCheck className="mt-0.5 size-5 shrink-0 text-brand" aria-hidden />
                  <div className="space-y-0.5">
                    <p className="text-sm font-bold text-fg">{t("reviewHandoffTitle")}</p>
                    <p className="text-xs text-fg-muted">{t("reviewHandoffHint")}</p>
                  </div>
                </div>
                <Button asChild size="sm" variant="primary" className="shrink-0 whitespace-nowrap">
                  <Link href={reviewGradesHref} data-testid="live-room-review-handoff-link">
                    <span>{t("reviewGradesAndExport")}</span>
                    <ArrowRight className="size-4" aria-hidden />
                  </Link>
                </Button>
              </div>
            )}

            {/* Participants Live Monitor Table */}
            {monitorQ.isLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
              </div>
            ) : participants.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border bg-bg-subtle/30 py-8 text-center">
                <p className="text-sm font-semibold text-fg">
                  {t("noParticipantsTitle")}
                </p>
                <p className="mt-1 text-xs text-fg-muted">
                  {t("noParticipantsBody", { pin: currentRoom.pin })}
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-border bg-surface">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-border bg-bg-subtle text-[11px] font-bold uppercase text-fg-muted">
                    <tr>
                      <th className="px-3.5 py-2.5">{t("colStudent")}</th>
                      <th className="px-3.5 py-2.5">{t("colSection")}</th>
                      <th className="px-3.5 py-2.5">{t("colProgress")}</th>
                      <th className="px-3.5 py-2.5">{t("colLog")}</th>
                      <th className="px-3.5 py-2.5 text-right">{t("colResult")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {participants.map((p) => {
                      const displayName = p.name || p.studentName || "—";
                      const totalQ = p.totalQuestions && p.totalQuestions > 0 ? p.totalQuestions : null;
                      const pct = totalQ ? Math.min(100, Math.round(((p.answeredCount || 0) / totalQ) * 100)) : null;
                      const isDone = p.status === "completed" || p.status === "grading";

                      return (
                        <tr key={p.attemptId || p.studentId} className="hover:bg-surface-hover/60">
                          <td className="px-3.5 py-3">
                            <div className="flex items-center gap-2.5">
                              <Avatar name={displayName} size="sm" />
                              <div>
                                <p className="font-bold text-fg">{displayName}</p>
                                {p.phone && <p className="text-[11px] text-fg-muted">{p.phone}</p>}
                              </div>
                            </div>
                          </td>

                          <td className="px-3.5 py-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {p.currentSkill ? (
                                <Badge variant="info" className="uppercase">{p.currentSkill}</Badge>
                              ) : null}
                              {p.currentQuestionNumber ? (
                                <span className="font-mono font-bold text-fg">
                                  {totalQ ? t("questionOf", { number: p.currentQuestionNumber, total: totalQ }) : t("questionNumber", { number: p.currentQuestionNumber })}
                                </span>
                              ) : !p.currentSkill ? <span className="text-fg-muted">—</span> : null}
                            </div>
                          </td>

                          <td className="px-3.5 py-3 min-w-[180px]">
                            <div className="flex items-center justify-between text-[11px] mb-1">
                              <span className="font-semibold text-brand">
                                {totalQ ? t("answeredOf", { answered: p.answeredCount || 0, total: totalQ, percent: pct ?? 0 }) : t("answered", { answered: p.answeredCount || 0 })}
                              </span>
                              {(p.flaggedCount ?? 0) > 0 && (
                                <span className="inline-flex items-center gap-0.5 font-semibold text-warning">
                                  <Flag className="size-3 fill-warning" />
                                  {p.flaggedCount}
                                </span>
                              )}
                            </div>
                            <AnimatedProgressBar value={pct ?? 0} tone="brand" instant className="h-2" />
                          </td>

                          <td className="px-3.5 py-3">
                            {(p.antiCheatCount ?? 0) > 0 ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-warning-border bg-warning-bg px-2.5 py-1 font-mono text-[11px] font-semibold text-warning tabular-nums">
                                <ShieldAlert className="size-3.5" aria-hidden />
                                {p.antiCheatCount ?? 0}/5 · {t("recorded", { count: p.antiCheatCount ?? 0 })}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-bg-subtle px-2.5 py-1 font-mono text-[11px] font-medium text-brand tabular-nums">
                                <ShieldCheck className="size-3.5" aria-hidden />
                                0/5
                              </span>
                            )}
                          </td>

                          <td className="px-3.5 py-3 text-right">
                            {isDone ? (
                              <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                <Badge variant="success" className="gap-1">
                                  <CheckCircle2 className="size-3" />
                                  {p.status === "grading" ? t("statusGrading") : t("statusDone")}
                                </Badge>
                                {p.bandScore != null && (
                                  <Badge variant="brand">Band {Number(p.bandScore).toFixed(1)}</Badge>
                                )}
                                {p.multilevelScore != null && (
                                  <Badge variant="warning">
                                    {Math.round(p.multilevelScore)}/75{p.cefrLevel ? ` (${p.cefrLevel === "BELOW_B1" ? t("belowB1") : p.cefrLevel})` : ""}
                                  </Badge>
                                )}
                                {p.bandScore == null && p.multilevelScore == null && p.rawScore != null && (
                                  <Badge variant="brand">
                                    {p.rawScore}{p.cefrLevel ? ` · ${p.cefrLevel}` : ""}
                                  </Badge>
                                )}
                              </div>
                            ) : p.status === "disqualified" ? (
                              <Badge variant="danger">{t("statusDisqualified")}</Badge>
                            ) : p.status === "warning" ? (
                              <Badge variant="warning">{t("statusWarning")}</Badge>
                            ) : p.status === "not_joined" ? (
                              <Badge variant="neutral">{t("statusNotJoined")}</Badge>
                            ) : (
                              <Badge variant="info">{t("working")}</Badge>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
          !showCreateForm && !compact && (
            <div className="rounded-xl border border-dashed border-border bg-bg-subtle/30 py-6 text-center">
              <p className="text-sm font-semibold text-fg">
                {t("emptyTitle")}
              </p>
              <p className="mt-1 text-xs text-fg-muted">
                {t("emptyBody")}
              </p>
            </div>
          )
        )}
      </CardContent>
      )}
    </Card>
  );
}
