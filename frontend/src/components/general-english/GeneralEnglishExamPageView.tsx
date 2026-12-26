"use client";

import * as React from "react";
import { ArrowLeft, FileText } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/feedback";
import { GeneralEnglishExamRunner } from "@/components/general-english/GeneralEnglishExamRunner";
import { api } from "@/lib/api-client";
import type { GeStoredExam } from "@/lib/general-english-checker";

export interface GeneralEnglishExamPageViewProps {
  examId: string;
  /** Start directly in active proctored exam mode once the exam spec loads. */
  autoStart?: boolean;
  /** Disable network evaluation (useful for deterministic unit tests). */
  disableRemoteEval?: boolean;
}

/**
 * Dedicated launcher for both 3-part General English and 4-part IELTS Entry Exams
 * (`/mock/general-english/[id]`). Accessible to Student, Teacher, Admin, and Super Admin.
 */
export function GeneralEnglishExamPageView({
  examId,
  autoStart = true,
  disableRemoteEval = false,
}: GeneralEnglishExamPageViewProps) {
  const tGe = useTranslations("generalEnglish");
  const tc = useTranslations("common");

  const examsQ = useQuery({
    queryKey: ["general-english", "exams"],
    queryFn: async () => {
      const res = await api.get<{ exams: GeStoredExam[] }>("/general-english/exams");
      return Array.isArray(res?.exams) ? res.exams : [];
    },
    staleTime: 30_000,
  });

  const exam = React.useMemo(
    () => (examsQ.data ?? []).find((item) => item.id === examId) ?? null,
    [examsQ.data, examId],
  );

  const [isExamActive, setIsExamActive] = React.useState(autoStart);

  const backHref = "/mock?track=general_english";
  const showBackLink = !exam || !isExamActive;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 py-3" data-testid="ge-exam-page">
      {showBackLink && (
        <div className="flex items-center justify-between gap-2">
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

      {examsQ.isPending ? (
        <div className="space-y-3" data-testid="ge-exam-loading">
          <Skeleton className="h-14 w-full rounded-card" />
          <Skeleton className="h-96 w-full rounded-card" />
        </div>
      ) : examsQ.isError ? (
        <ErrorState
          title={tGe("examLoadFailed")}
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button variant="outline" size="sm" onClick={() => void examsQ.refetch()}>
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
          title={tGe("examNotFound")}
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
          examSpec={exam.examSpec}
          autoStart={autoStart}
          disableRemoteEval={disableRemoteEval}
          onExamActiveChange={setIsExamActive}
        />
      )}
    </div>
  );
}
