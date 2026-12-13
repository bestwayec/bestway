"use client";

import * as React from "react";
import {
  ArrowRight,
  Award,
  BookOpenText,
  Clock,
  Headphones,
  History,
  Mic,
  PenLine,
  Play,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useStudentProgramScope } from "@/hooks/use-exam-programs";
import { useMockExams, useMyMockAttempts } from "@/hooks/use-mock";
import type { MockSkill } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/feedback";
import { Link } from "@/i18n/navigation";
import { AttemptScoreSummary } from "./attempt-score-summary";
import { CefrResultInfographic } from "./cefr-result-infographic";

const SKILL_CONFIG: Record<
  MockSkill,
  {
    icon: typeof Headphones;
    color: string;
    bg: string;
    duration: string;
  }
> = {
  listening: {
    icon: Headphones,
    color: "text-emerald-500",
    bg: "bg-emerald-500/10 border-emerald-500/20",
    duration: "45 min",
  },
  reading: {
    icon: BookOpenText,
    color: "text-blue-500",
    bg: "bg-blue-500/10 border-blue-500/20",
    duration: "60 min",
  },
  writing: {
    icon: PenLine,
    color: "text-purple-500",
    bg: "bg-purple-500/10 border-purple-500/20",
    duration: "60 min",
  },
  speaking: {
    icon: Mic,
    color: "text-amber-500",
    bg: "bg-amber-500/10 border-amber-500/20",
    duration: "15 min",
  },
  rw_module_1: {
    icon: BookOpenText,
    color: "text-blue-500",
    bg: "bg-blue-500/10 border-blue-500/20",
    duration: "32 min",
  },
  rw_module_2: {
    icon: BookOpenText,
    color: "text-indigo-500",
    bg: "bg-indigo-500/10 border-indigo-500/20",
    duration: "32 min",
  },
  math_module_1: {
    icon: PenLine,
    color: "text-emerald-500",
    bg: "bg-emerald-500/10 border-emerald-500/20",
    duration: "35 min",
  },
  math_module_2: {
    icon: PenLine,
    color: "text-teal-500",
    bg: "bg-teal-500/10 border-teal-500/20",
    duration: "35 min",
  },
};

export function ExamTrackDashboard() {
  const t = useTranslations("examTrack");
  const tm = useTranslations("mock");
  const tc = useTranslations("common");
  const td = useTranslations("trackDashboard");
  const { program, ready, needsProgramSelection } = useStudentProgramScope();
  const exams = useMockExams();
  const history = useMyMockAttempts();

  const programPending = !ready && !needsProgramSelection;
  if (!program) {
    // Reserve the hero's height while the active track is resolving, instead of
    // rendering nothing and pushing the page down when it appears (O3).
    return programPending ? (
      <div className="my-6 space-y-6" aria-busy="true" data-testid="exam-track-dashboard-skeleton">
        <Skeleton className="h-56 rounded-2xl" />
        <Skeleton className="h-48 rounded-2xl" />
      </div>
    ) : null;
  }

  const matches = (type?: string) =>
    program === "MULTILEVEL" ? type === "multilevel" : type !== "multilevel";

  const allProgramExams = (exams.data ?? []).filter(
    (e) => (e.isPublished || e.isDemo) && matches(e.type),
  );

  // Identify full mock exam
  const fullMock = allProgramExams.find(
    (e) => e.profile === "full_mock" || e.skills.length >= 4,
  ) ?? allProgramExams[0];

  // Latest completed attempt with CEFR data
  const completedAttempts = (history.data ?? []).filter(
    (a) => matches(a.examType) && a.status === "completed",
  );
  const latestCompleted = completedAttempts[0];
  const isInternalPractice = latestCompleted && latestCompleted.flowMode === "partial_practice";

  return (
    <div className="my-6 space-y-6">
      {/* Hero Full Mock Card */}
      <div className="relative overflow-hidden rounded-2xl border border-brand/40 bg-gradient-to-br from-brand/15 via-surface to-bg p-6 shadow-sm">
        <div className="pointer-events-none absolute -right-16 -top-16 h-64 w-64 rounded-full bg-brand/10 blur-3xl" />
        <div className="relative z-10 flex flex-col gap-5 md:flex-row md:items-center md:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="success" className="gap-1.5 font-semibold">
                <Sparkles className="size-3.5 fill-current" />
                {td("officialStandard")}
              </Badge>
              <span className="text-xs text-fg-muted font-medium">
                {td("sectionOrder")}
              </span>
            </div>
            <h2 className="text-xl font-bold tracking-tight text-fg sm:text-2xl">
              {program === "MULTILEVEL" ? td("fullMockMultilevel") : td("fullMockIelts")}
            </h2>
            <p className="max-w-xl text-sm text-fg-muted leading-relaxed">
              Standard CBT imtihon muhiti: ketma-ket 4 ta bo&apos;lim, vaqt nazorati va
              imtihon yakunida xolis AI baholash orqali rasmiy CEFR darajasi hamda bo&apos;lim ballari.
            </p>
          </div>

          <div className="flex shrink-0 flex-col gap-2 sm:flex-row md:flex-col lg:flex-row">
            {fullMock ? (
              <Button asChild size="lg" className="min-h-12 bg-brand px-6 font-bold text-brand-fg shadow-md hover:bg-brand-hover">
                <Link href={`/mock/${fullMock.id}`}>
                  <Play className="size-4 fill-current mr-2" />
                  {td("startFullMock")}
                </Link>
              </Button>
            ) : (
              <Button asChild size="lg" className="min-h-12 bg-brand px-6 font-bold text-brand-fg shadow-md hover:bg-brand-hover">
                <Link href="/mock">
                  <Play className="size-4 fill-current mr-2" />
                  {td("browseFullMocks")}
                </Link>
              </Button>
            )}
            <Button asChild variant="outline" size="lg" className="min-h-12">
              <Link href="/mock">
                {td("viewAllExams")}
                <ArrowRight className="size-4 ml-1.5" />
              </Link>
            </Button>
          </div>
        </div>
      </div>

      {/* 4 Practice Section Cards */}
      <div>
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-fg sm:text-lg">
              {t("practice")} — {td("individualSections")}
            </h3>
            <p className="text-xs text-fg-muted">
              {td("practiceHint")}
            </p>
          </div>
          <Link
            href="/mock"
            className="text-xs font-semibold text-brand hover:underline"
          >
            {t("browse")} →
          </Link>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {(["listening", "reading", "writing", "speaking"] as MockSkill[]).map(
            (skill) => {
              const cfg = SKILL_CONFIG[skill];
              const Icon = cfg.icon;
              const skillExams = allProgramExams.filter((e) =>
                e.skills.includes(skill),
              );
              const count = skillExams.length;

              return (
                <Card
                  key={skill}
                  className="group relative flex flex-col justify-between overflow-hidden border border-border/80 bg-surface/80 p-4 transition-all hover:border-brand/50 hover:shadow-md"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <div
                        className={`flex size-10 items-center justify-center rounded-xl border ${cfg.bg} ${cfg.color}`}
                      >
                        <Icon className="size-5" />
                      </div>
                      <Badge variant="neutral" className="tabular-nums text-[11px]">
                        {td("examCount", { count })}
                      </Badge>
                    </div>

                    <h4 className="mt-3 font-bold text-fg group-hover:text-brand transition-colors">
                      {tm(`skills.${skill}`)}
                    </h4>
                    <p className="mt-1 text-xs text-fg-muted leading-relaxed">
                      {td(`skillDesc.${skill}`)}
                    </p>
                  </div>

                  <div className="mt-4 pt-3 border-t border-border/50">
                    <div className="mb-2 flex items-center justify-between text-[11px] text-fg-subtle">
                      <span className="flex items-center gap-1">
                        <Clock className="size-3" />
                        {cfg.duration}
                      </span>
                      <span>{td("target", { program: program === "MULTILEVEL" ? "Multi-Level" : "IELTS" })}</span>
                    </div>
                    {skillExams.length > 0 ? (
                      <Button
                        asChild
                        size="sm"
                        variant="outline"
                        className="w-full justify-center font-semibold group-hover:bg-brand group-hover:text-white group-hover:border-brand transition-all"
                      >
                        <Link href={`/mock/${skillExams[0].id}?section=${skill}`}>
                          {td("start")}
                        </Link>
                      </Button>
                    ) : (
                      <Button size="sm" variant="outline" disabled className="w-full justify-center text-xs">
                        {td("start")}
                      </Button>
                    )}
                  </div>
                </Card>
              );
            },
          )}
        </div>
      </div>

      {/* Latest Result Infographic */}
      {latestCompleted && !isInternalPractice && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold text-fg sm:text-lg flex items-center gap-2">
              <Award className="size-5 text-brand" />
              {td("latestResult")}
            </h3>
            <Link
              href={`/mock/attempt/${latestCompleted.id}`}
              className="text-xs font-semibold text-brand hover:underline"
            >
              {td("fullBreakdown")} →
            </Link>
          </div>

          <CefrResultInfographic
            cefrLevel={latestCompleted.cefrLevel}
            overallScore={latestCompleted.overallScore}
            overallBand={latestCompleted.overallBand}
            isIelts={latestCompleted.examType !== "multilevel"}
            examTitle={latestCompleted.examTitle}
            verified={Boolean(latestCompleted.isTeacherReviewed || latestCompleted.scoreMethod === "OFFICIAL_CALIBRATED")}
            sections={(["listening", "reading", "writing", "speaking"] as MockSkill[]).map((s) => {
              const raw = latestCompleted.rawScores?.[s];
              return {
                skill: s,
                title: tm(`skills.${s}`),
                score: raw?.score,
                max: raw?.max,
                band: latestCompleted.sectionBands?.[s] ?? null,
                standardScore: latestCompleted.standardScores?.[s]?.estimatedStandardScore ?? null,
              };
            })}
          />
        </div>
      )}

      {/* Oxirgi topshirilgan natijalar */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-fg flex items-center gap-2">
            <History className="size-4 text-brand" />
            Oxirgi topshirilgan natijalar
          </h3>
          <Link
            href="/mock"
            className="text-xs font-semibold text-brand hover:underline"
          >
            {t("history")} →
          </Link>
        </div>

        {history.isError && <p role="alert" className="text-sm text-danger">{t("loadError")}</p>}
        {history.isPending && <p role="status" className="text-sm text-fg-muted">{t("loading")}</p>}
        {!history.isPending && !history.isError && (history.data?.length ?? 0) === 0 && (
          <p className="text-sm text-fg-muted">{t("noHistory")}</p>
        )}

        {(() => {
          const list = (history.data ?? []).filter((a) => matches(a.examType)).slice(0, 5);
          if (list.length === 0) return null;

          return (
            <div className="overflow-x-auto rounded-xl border border-border bg-surface">
              <table className="w-full text-left text-xs sm:text-sm">
                <thead className="border-b border-border bg-bg-subtle/50 text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
                  <tr>
                    <th className="px-4 py-3">Sana</th>
                    <th className="px-4 py-3">Imtihon / Bo&apos;lim</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-center">Ball / Band</th>
                    <th className="px-4 py-3 text-right">Amal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {list.map((a) => {
                    const dateStr = a.startedAt
                      ? new Date(a.startedAt).toLocaleDateString("uz-UZ", {
                          day: "2-digit",
                          month: "2-digit",
                          year: "numeric",
                        })
                      : "—";
                    const isSingle =
                      (a as unknown as { isSingleSection?: boolean; singleSection?: string }).isSingleSection ||
                      (a as unknown as { singleSection?: string }).singleSection ||
                      a.practiceScope?.skills?.length === 1;
                    const singleSkill =
                      (a as unknown as { singleSection?: string }).singleSection ||
                      a.practiceScope?.skills?.[0];

                    return (
                      <tr key={a.id} className="hover:bg-surface-hover/70 transition-colors">
                        <td className="whitespace-nowrap px-4 py-3 font-medium text-fg-muted">
                          {dateStr}
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-semibold text-fg line-clamp-1">{a.examTitle}</p>
                          <p className="text-[11px] text-fg-muted">
                            {isSingle ? (
                              <span className="font-semibold text-brand">
                                {singleSkill ? `${singleSkill.toUpperCase()} Practice` : "Section Practice"}
                              </span>
                            ) : (
                              <span className="font-semibold text-sky-500">Full Mock</span>
                            )}
                          </p>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3">
                          <Badge
                            variant={
                              a.status === "completed"
                                ? "success"
                                : a.status === "grading"
                                ? "warning"
                                : "neutral"
                            }
                            className="text-[11px] capitalize"
                          >
                            {a.status === "grading" ? "AI Tekshiruvda" : tm(`status.${a.status}`)}
                          </Badge>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-center">
                          <AttemptScoreSummary attempt={a} />
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right">
                          <Button asChild size="sm" variant="outline" className="h-8 px-3 text-xs">
                            <Link href={`/mock/attempt/${a.id}${a.status !== "in_progress" ? "#assessment-feedback" : ""}`}>
                              {a.status === "in_progress" ? "Davom ettirish" : "Details"}
                            </Link>
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          );
        })()}
      </div>
    </div>
  );
}
