"use client";

import * as React from "react";
import { ArrowLeft, Eye, FileText } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/feedback";
import { GeneralEnglishExamRunner } from "@/components/general-english/GeneralEnglishExamRunner";
import { api, ApiError } from "@/lib/api-client";
import type { GeStoredExam } from "@/lib/general-english-checker";

export interface GeneralEnglishExamPageViewProps {
  examId: string;
  /** Start directly in active exam mode once the exam spec loads. */
  autoStart?: boolean;
  /** Disable network evaluation (useful for deterministic unit tests). */
  disableRemoteEval?: boolean;
  /** Request non-proctored staff preview (enforced strictly for teacher/admin/super_admin). */
  previewRequested?: boolean;
  /** Optional Live Exam Room ID when launched via 6-digit PIN. */
  liveRoomId?: string | null;
  /** Optional Live Exam Room 6-digit PIN. */
  liveRoomPin?: string | null;
}

/**
 * Dedicated launcher for both 3-part General English and 4-part IELTS Entry Exams
 * (`/mock/general-english/[id]`). Accessible to Student, Teacher, Admin, and Super Admin.
 */
export function GeneralEnglishExamPageView({
  examId,
  autoStart = true,
  disableRemoteEval = false,
  previewRequested = false,
  liveRoomId = null,
  liveRoomPin = null,
}: GeneralEnglishExamPageViewProps) {
  const tGe = useTranslations("generalEnglish");
  const tc = useTranslations("common");

  const urlParams = React.useMemo(() => {
    if (typeof window === "undefined") {
      return { preview: previewRequested, room: liveRoomId, pin: liveRoomPin };
    }
    const sp = new URLSearchParams(window.location.search);
    const p = sp.get("preview");
    return {
      preview: previewRequested || p === "1" || p === "true",
      room: liveRoomId || sp.get("room"),
      pin: liveRoomPin || sp.get("pin"),
    };
  }, [previewRequested, liveRoomId, liveRoomPin]);

  const examQ = useQuery({
    queryKey: ["general-english", "exam", examId, urlParams.room ?? ""],
    queryFn: async () => {
      const base = `/general-english/exams/${encodeURIComponent(examId)}`;
      const url = urlParams.room
        ? `${base}?room=${encodeURIComponent(urlParams.room)}`
        : base;
      const res = await api.get<{ exam?: GeStoredExam | null }>(url);
      return res?.exam ?? null;
    },
    staleTime: 30_000,
    retry: (failureCount, error) => {
      if (
        error instanceof ApiError &&
        (error.status === 404 || error.status === 403 || error.status === 401)
      ) {
        return false;
      }
      return failureCount < 2;
    },
  });

  const meQ = useQuery({
    queryKey: ["me", "ge-preview-role"],
    queryFn: () => api.get<{ user?: { id?: string; role?: string } }>("/auth/me"),
    enabled: urlParams.preview || (!disableRemoteEval && Boolean(examQ.data)),
    staleTime: 60_000,
    retry: false,
  });
  const role = meQ.data?.user?.role;
  const userId = meQ.data?.user?.id ?? null;
  const isStaff = role === "teacher" || role === "admin" || role === "super_admin";
  const previewMode = urlParams.preview && isStaff;

  const exam = examQ.data ?? null;
  const apiError = examQ.error instanceof ApiError ? examQ.error : null;
  const notFoundTitle = React.useMemo(() => {
    if (apiError?.code === "LIVE_ROOM_CLOSED") {
      return tGe("liveRoomClosedOrUnavailable");
    }
    if (urlParams.room) {
      return tGe("liveRoomExamUnavailable");
    }
    return tGe("examNotFound");
  }, [apiError, urlParams.room, tGe]);
  const isNotFoundError = Boolean(
    apiError && (apiError.status === 404 || apiError.code === "LIVE_ROOM_CLOSED"),
  );

  const [isExamActive, setIsExamActive] = React.useState(autoStart);

  const backHref = "/mock?track=general_english";
  const showBackLink = previewMode || !exam || !isExamActive;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 py-3" data-testid="ge-exam-page">
      {showBackLink && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            href={backHref}
            data-testid="ge-back-to-exams"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-field border border-border bg-surface px-3 text-xs font-medium text-fg-muted transition-colors hover:border-border-strong hover:bg-surface-hover hover:text-fg"
          >
            <ArrowLeft className="size-3.5 shrink-0" aria-hidden />
            <span>{tGe("backToExams")}</span>
          </Link>
        </div>
      )}

      {previewMode && exam && (
        <div
          data-testid="ge-staff-preview-banner"
          className="flex items-center gap-2 rounded-field border border-info-border bg-info-bg px-3.5 py-2 text-xs font-medium text-info"
        >
          <Eye className="size-4 shrink-0" aria-hidden />
          <span>{tGe("staffPreviewBanner")}</span>
        </div>
      )}

      {examQ.isPending || (urlParams.preview && meQ.isPending) ? (
        <div className="space-y-3" data-testid="ge-exam-loading">
          <Skeleton className="h-14 w-full rounded-card" />
          <Skeleton className="h-96 w-full rounded-card" />
        </div>
      ) : examQ.isError && !isNotFoundError ? (
        <ErrorState
          title={tGe("examLoadFailed")}
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button variant="outline" size="sm" onClick={() => void examQ.refetch()}>
                {tc("retry")}
              </Button>
              <Link href={backHref}>
                <Button size="sm">{tGe("backToExams")}</Button>
              </Link>
            </div>
          }
        />
      ) : !exam ? (
        <EmptyState
          icon={FileText}
          title={notFoundTitle}
          action={
            <Link href={backHref}>
              <Button size="sm">{tGe("backToExams")}</Button>
            </Link>
          }
        />
      ) : (
        <GeneralEnglishExamRunner
          key={exam.id}
          examId={exam.id}
          userId={userId}
          examSpec={exam.examSpec}
          autoStart={autoStart}
          disableRemoteEval={disableRemoteEval}
          previewMode={previewMode}
          liveRoomId={urlParams.room}
          liveRoomPin={urlParams.pin}
          onExamActiveChange={setIsExamActive}
        />
      )}
    </div>
  );
}
