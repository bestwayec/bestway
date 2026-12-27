"use client";

import * as React from "react";
import { ArrowLeft, Award, Check, Download, Loader2, Printer, Sparkles, Trash2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import {
  useDeleteMockAttempt,
  useExtendMockDeadline,
  useForceSubmitMock,
  useGradeMock,
  useReopenMock,
} from "@/hooks/use-mock";
import { useMe } from "@/hooks/use-me";
import { PracticeResultSharing } from "./practice-result-sharing";
import { ForensicTimelineDrawer } from "../teacher/ForensicTimelineDrawer";
import { IntegrityBadge } from "../teacher/IntegrityBadge";
import { CdReviewScreen } from "./CdReviewScreen";
import { ExamLogPanel } from "./exam-log-panel";
import type { MockAttemptDetail, MockAttemptQuestion, MockAttemptSection, MockSkill } from "@/lib/types";
import { cn } from "@/lib/utils";
import { mayShowSectionBand } from "@/lib/score-display";
import {
  DEFAULT_EXAM_SETTINGS,
  EXAM_SETTINGS_EVENT,
  TEXT_ZOOM,
  examSettingsClasses,
  loadExamSettings,
  type ExamSettings,
} from "@/lib/exam-settings";
import { objectiveReviewCounts, ResultReviewTable } from "./result-review-table";
import { IeltsResultBreakdown } from "./ielts-result-breakdown";
import { SatResultBreakdown } from "./sat-result-breakdown";
import { TypeAccuracyCard } from "./type-accuracy-card";
import { AssessmentPanel } from "./assessment-panel";
import { AiDiagnosticCoach } from "./ai-diagnostic-coach";
import { SkillBandChart, NextSteps, BandTrend, type SkillBand } from "./result-overview";
import { CertificateModal } from "./certificate-modal";
import { ExamFeedbackModal } from "./exam-feedback-modal";
import { multilevelTaskName, scoreMaximum } from "./multilevel-student-ui";
import { criteriaScore, gradeDraftKey, nextGradeIndex, readGradeDraft, writeGradeDraft } from "@/lib/grade-draft";
import { isEmptyAttempt } from "@/lib/empty-attempt";
import { multilevelLevelText } from "@/lib/multilevel-scale";
import { AttemptRecordingPlayer } from "./attempt-recording-player";

const media = (path: string) => `/api/backend${path}`;
const MANUAL_SKILLS = new Set<MockSkill>(["writing", "speaking"]);
const countEssayWords = (text: string) => (text.trim() ? text.trim().split(/\s+/).length : 0);

/** Shown only while a real assessment is outstanding; no scripted steps, the panel below shows the true job state. */
function GradingNotice() {
  const t = useTranslations("mock");
  return (
    <div role="status" className="mt-5 flex items-start gap-3 rounded-2xl border border-brand/20 bg-brand/[0.03] p-4 text-left">
      <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-brand" />
      <div className="text-sm">
        <p className="font-semibold text-fg">{t("resultView.checkingTitle")}</p>
        <p className="mt-0.5 text-xs text-fg-subtle">{t("resultView.checkingBody")}</p>
      </div>
    </div>
  );
}

// Raw aggregates include unanswered/ungraded work as zero. A manual section
// becomes a result only when every selected response has a persisted grade.
function hasCompleteManualGrade(section: MockAttemptSection): boolean {
  const questions = section.groups.flatMap((group) => group.questions);
  return questions.length > 0 && questions.every((question) => question.isGraded && question.score != null);
}

export function MockResultView({ attempt }: { attempt: MockAttemptDetail }) {
  const t = useTranslations("mock");
  const { data: me } = useMe();
  const role = me?.user.role;
  const isStaff = (role === "teacher" && attempt.canGrade !== false) || role === "admin" || role === "super_admin";
  const grade = useGradeMock(attempt.id);
  const [certModalOpen, setCertModalOpen] = React.useState(false);
  const [feedbackModalOpen, setFeedbackModalOpen] = React.useState(false);
  const [timelineOpen, setTimelineOpen] = React.useState(false);
  const [cdReviewOpen, setCdReviewOpen] = React.useState(false);
  const [examSettings, setExamSettings] = React.useState<ExamSettings>(DEFAULT_EXAM_SETTINGS);

  const canOpenCdReview =
    attempt.answerDisclosure?.disclosed !== false &&
    attempt.sections.some(
      (s) =>
        (s.skill === "listening" || s.skill === "reading") &&
        s.groups.some((g) => g.questions.length > 0),
    );

  React.useEffect(() => {
    const sync = () => setExamSettings(loadExamSettings());
    sync();
    window.addEventListener(EXAM_SETTINGS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(EXAM_SETTINGS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  // Personal mistake review: the student's own wrong and unanswered objective answers of this attempt.
  const [reviewMode, setReviewMode] = React.useState<"all" | "mistakes">(() => {
    try { return typeof window !== "undefined" && new URLSearchParams(window.location.search).get("review") === "mistakes" ? "mistakes" : "all"; }
    catch { return "all"; }
  });
  const mistakeCount = attempt.status === "completed" || attempt.status === "grading"
    ? attempt.sections.filter((section) => !MANUAL_SKILLS.has(section.skill))
      .reduce((total, section) => { const counts = objectiveReviewCounts(section.groups); return total + counts.wrong + counts.unanswered; }, 0)
    : 0;

  const isSat = attempt.gradingSystem === "sat" || attempt.examType === "sat";
  const isIelts = !isSat && (attempt.gradingSystem === "ielts" || (attempt.gradingSystem == null && attempt.examType !== "multilevel"));
  const completed = attempt.status === "completed";
  const empty = isEmptyAttempt(attempt);
  // Section practice (scoped practice or a legacy single-skill attempt) has
  // section scores only: no overall score, CEFR level or certificate.
  const partialPractice =
    attempt.flowMode === "partial_practice" || attempt.flowMode === "single_skill" || attempt.scoreMethod === "PRACTICE_PARTIAL";
  // AI / teacher review only exists for Writing and Speaking answers.
  const hasManualSkill = attempt.sections.some((section) => MANUAL_SKILLS.has(section.skill));
  // A Multilevel result with Writing/Speaking gets the BestWay internal result certificate (not an official one).
  const internalCertificate = !isIelts && hasManualSkill;
  // IELTS: Overall Band faqat 4 bo'lim baholangach chiqadi — aks holda Pending.
  const gradedCount = attempt.sections.filter((s) => (s.bandScore ?? s.band) != null).length;
  // An AI-scored Writing/Speaking result is an estimate until a teacher confirms it.
  const provisionalSkills = new Set(attempt.provisionalSkills ?? []);
  const teacherConfirmed = attempt.provisionalSkills
    ? provisionalSkills.size === 0
    : Boolean(attempt.isTeacherReviewed || attempt.mediaState?.is_teacher_reviewed);
  const cefrDescriptor = (level: string) => {
    const key = level.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "");
    return ["C2", "C1", "B2", "B1"].includes(key) ? t(`resultOverview.cefr${key}`) : t("resultOverview.cefrBelow");
  };

  const flaggedIds = React.useMemo(() => {
    const raw = attempt.annotations;
    if (!raw) return new Set<string>();
    if (Array.isArray(raw)) {
      return new Set<string>(
        raw.flatMap((item) =>
          typeof item === "object" && item && "flags" in item && Array.isArray((item as any).flags)
            ? (item as any).flags
            : []
        )
      );
    }
    if (typeof raw === "object" && "flags" in raw && Array.isArray((raw as any).flags)) {
      return new Set<string>((raw as any).flags);
    }
    return new Set<string>();
  }, [attempt.annotations]);

  if (cdReviewOpen && canOpenCdReview) {
    return (
      <CdReviewScreen
        attempt={attempt}
        onExitToResults={() => setCdReviewOpen(false)}
      />
    );
  }

  return (
    <div
      data-testid="mock-result-root"
      className={cn(
        "mx-auto max-w-3xl rounded-card bg-bg p-1.5 text-fg sm:p-3 print:m-0 print:max-w-none print:bg-transparent print:p-0 print:shadow-none",
        ...examSettingsClasses(examSettings),
      )}
      style={
        examSettings.textSize !== "regular"
          ? { fontSize: `${TEXT_ZOOM[examSettings.textSize]}rem` }
          : undefined
      }
    >
      <Link
        href="/mock"
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-fg-muted hover:text-fg print:hidden"
      >
        <ArrowLeft className="size-4" />
        {t("title")}
      </Link>

      {isStaff && !completed && <div className="print:hidden"><AttemptActions attemptId={attempt.id} status={attempt.status} isAdmin={role === "admin" || role === "super_admin"} /></div>}

      {empty && isStaff && Array.isArray(attempt.cheatEvents) && <ExamLogPanel events={attempt.cheatEvents.filter((item) => !item.event.startsWith("telemetry:"))} />}
      {empty && (
        <Card className="p-6 text-center" data-testid="empty-attempt">
          <p className="text-sm text-fg-muted">
            {attempt.examTitle}
            {isStaff && attempt.studentName ? ` · ${attempt.studentName}` : ""}
          </p>
          <h1 className="mt-3 text-xl font-bold text-fg">{t("emptyAttempt.title")}</h1>
          <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-fg-muted">{t("emptyAttempt.body")}</p>
          <Link href="/mock" className="mt-5 inline-flex min-h-[44px] items-center justify-center rounded-xl bg-brand px-5 text-sm font-semibold text-brand-fg">
            {t("emptyAttempt.retry")}
          </Link>
        </Card>
      )}
      {empty ? null : <>

      {/* Natija sarlavhasi */}
      <Card className="overflow-hidden border-brand/20 bg-gradient-to-b from-brand-subtle/60 to-surface p-5 sm:p-7 print:border-none print:shadow-none">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h1 className="text-xl font-semibold text-fg sm:text-2xl">
            {attempt.examTitle}
            {isStaff && attempt.studentName ? ` · ${attempt.studentName}` : ""}
          </h1>
          {canOpenCdReview && (
            <Button
              type="button"
              size="sm"
              data-testid="open-cd-review-btn"
              onClick={() => setCdReviewOpen(true)}
              className="shrink-0 font-semibold print:hidden"
            >
              {t("cdReview.openExamView")}
            </Button>
          )}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 print:hidden">
          <Badge variant={completed ? "success" : "warning"}>{t(`status.${attempt.status}`)}</Badge>
          {isStaff && (
            <IntegrityBadge
              status={attempt.proctorState?.integrityStatus ?? "CLEAN"}
              strikeCount={attempt.proctorState?.strikeCount ?? attempt.antiCheatCount}
              riskScore={attempt.proctorState?.riskScore}
              onClick={() => setTimelineOpen(true)}
            />
          )}
          {partialPractice && <Badge variant="outline">{t("resultView.sectionPractice")}</Badge>}
          {attempt.improvementSummary && attempt.improvementSummary.fixedCount > 0 && (
            <Badge variant="success" data-testid="fixed-answers-badge">
              <Check className="size-3" aria-hidden />
              {t("resultView.fixedBadge", { count: attempt.improvementSummary.fixedCount })}
            </Badge>
          )}
          {!hasManualSkill ? null : teacherConfirmed ? (
            <Badge variant="brand"><Award aria-hidden /> {t("resultView.teacherReviewed")}</Badge>
          ) : (
            <Badge variant="warning"><Sparkles aria-hidden /> {t("resultView.aiPending")}</Badge>
          )}
        </div>
        {Boolean(attempt.mediaState?.teacher_comment) && (
          <div className="mt-4 rounded-control border border-brand/30 bg-brand-subtle/40 p-4 text-left">
            <p className="text-sm font-semibold text-brand-subtle-fg">{t("resultView.teacherComment")}</p>
            <p className="mt-1 whitespace-pre-wrap text-sm italic text-fg">&ldquo;{String(attempt.mediaState?.teacher_comment)}&rdquo;</p>
          </div>
        )}

        {attempt.status === "grading" && <GradingNotice />}

        {isSat && completed && <SatResultBreakdown attempt={attempt} />}

        {!isSat && partialPractice && (
          <div className="mt-4 space-y-3 border-t border-border pt-4">
            <div className="space-y-1">
              <p className="font-semibold text-fg">{t("partialPracticeResult")}</p>
              <p className="text-sm text-fg-muted">
                {t(isIelts ? "resultView.partialNoteIelts" : "resultView.partialNote")}
              </p>
            </div>
            {isIelts &&
              completed &&
              attempt.mode !== "practice" &&
              (() => {
                const scoredSections = attempt.sections.filter((s) => {
                  const sectionBand = s.bandScore ?? s.band;
                  if (sectionBand == null) return false;
                  const qCount =
                    (s.groups ?? []).reduce((sum, g) => sum + (g.questions?.length ?? 0), 0) ||
                    s.total ||
                    s.max ||
                    0;
                  return mayShowSectionBand(attempt.examType, s.skill, qCount);
                });
                if (scoredSections.length === 0) return null;
                return (
                  <div className="flex flex-wrap gap-4" data-testid="section-band-hero">
                    {scoredSections.map((s) => {
                      const sectionBand = s.bandScore ?? s.band;
                      const rawScore = s.correct ?? s.score;
                      const rawTotal = s.total ?? s.max;
                      const pct =
                        rawScore != null && rawTotal
                          ? Math.round((rawScore / rawTotal) * 100)
                          : 0;
                      return (
                        <div key={s.id} className="space-y-0.5">
                          <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                            {t(`skills.${s.skill}`)} · {t("resultView.sectionBandHeading")}
                          </p>
                          <p className="text-3xl font-bold text-fg tabular-nums">
                            Band{" "}
                            {s.bandBelowRange
                              ? t("bandBelowRange")
                              : sectionBand!.toFixed(1)}
                          </p>
                          {rawScore != null && rawTotal != null && (
                            <p className="text-sm font-medium text-fg-muted tabular-nums">
                              {t("rawCorrect", { score: rawScore, max: rawTotal, percent: pct })}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
          </div>
        )}
        {!isSat && completed && !partialPractice && (
          <div className="mt-5 flex flex-col gap-6 border-t border-border pt-5 md:flex-row md:items-start md:gap-10">
            <div className="shrink-0 md:w-60">
              {isIelts ? (
                <>
                  <p className="text-sm font-semibold text-fg-muted">{t("overallBand")}</p>
                  <p className="text-display text-fg tabular-nums" data-testid="overall-band">
                    {attempt.overallBand?.toFixed(1) ?? "—"}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-sm font-semibold text-fg-muted">{attempt.specificationVersion ? 'Estimated Multilevel Result' : t('cefrLevel')}</p>
                  {attempt.specificationVersion && <p className="text-display text-fg tabular-nums">{attempt.overallScore ?? '—'}<span className="text-2xl font-semibold text-fg-muted"> /75</span></p>}
                  {!attempt.specificationVersion && <p className="text-display text-fg">{attempt.cefrLevel ? multilevelLevelText(attempt.cefrLevel, t("levelBelowB1")) : "—"}</p>}
                  {attempt.specificationVersion && <p className="mt-1 text-sm text-fg-subtle">{attempt.specificationVersion} · {attempt.scoreMethod} · {attempt.scoreVersion}</p>}
                </>
              )}
              {!isIelts && attempt.cefrLevel && (
                <div className="mt-3 space-y-1">
                  <Badge variant="brand" size="md" className="text-base">{t("resultOverview.cefrBadge", { level: multilevelLevelText(attempt.cefrLevel, t("levelBelowB1")) })}</Badge>
                  <p className="text-sm text-fg-muted">{cefrDescriptor(attempt.cefrLevel)}</p>
                </div>
              )}
              {attempt.classroomBenchmark && (
                <p className="mt-3 text-xs text-fg-muted">{t("resultOverview.classroomBenchmark", {
                  score: attempt.classroomBenchmark.median, count: attempt.classroomBenchmark.students,
                })}</p>
              )}
              {provisionalSkills.size > 0 && (
                <p className="mt-3 rounded-control border border-warning-border bg-warning-bg px-3 py-2 text-sm text-warning" data-testid="provisional-note">
                  {t("resultOverview.estimatedNote")}
                </p>
              )}
            </div>
            <SkillBandChart
              title={isIelts ? t("resultOverview.chartTitleIelts") : t("resultOverview.chartTitleMultilevel")}
              max={isIelts ? 9 : 75}
              format={(v) => (isIelts ? v.toFixed(1) : String(v))}
              rows={attempt.sections.map((s): SkillBand => {
                const pending = MANUAL_SKILLS.has(s.skill) && !hasCompleteManualGrade(s);
                const value = isIelts ? (s.bandScore ?? s.band) : s.standardScore ?? null;
                return {
                  skill: s.skill,
                  label: t(`skills.${s.skill}`),
                  value: pending ? null : value ?? null,
                  note: pending ? t("resultOverview.pendingShort") : s.bandBelowRange ? t("bandBelowRange") : undefined,
                  provisional: !pending && provisionalSkills.has(s.skill),
                };
              })}
            />
          </div>
        )}

        {!completed && isIelts && (
          <div className="mt-4">
            <p className="text-xs tracking-wide text-fg-subtle uppercase">{t("overallBand")}</p>
            <p className="text-3xl font-bold text-fg-muted tabular-nums">{t("overallPending")}</p>
            <p className="mt-1 text-xs text-fg-subtle tabular-nums">
              {t("sectionsGraded", { done: gradedCount, total: attempt.sections.length })}
            </p>
          </div>
        )}

        {/* Bo'lim ballari va aniqlik tahlili */}
        <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {attempt.sections.map((s) => {
            const rawSkill = attempt.rawScores?.[s.skill];
            const hasObjectiveResponse = s.groups?.some((group) => group.questions.some((q) => q.response?.trim() || q.isCorrect === true));
            const isSkipped = rawSkill?.skipped || rawSkill?.status === "SKIPPED" ||
              (s.score === 0 && s.standardScore == null && !s.band && completed && !MANUAL_SKILLS.has(s.skill) && !hasObjectiveResponse);
            const pendingManual = MANUAL_SKILLS.has(s.skill) && !hasCompleteManualGrade(s);
            const counts = !MANUAL_SKILLS.has(s.skill) ? objectiveReviewCounts(s.groups) : null;
            const accuracy = s.max && s.max > 0 && s.score != null ? Math.round(((s.score ?? 0) / s.max) * 100) : null;
            const questionCount = (s.groups ?? []).reduce((sum, g) => sum + (g.questions?.length ?? 0), 0) || (s.total ?? s.max ?? 0);
            const sectionBand = s.bandScore ?? s.band;
            // Practice (S4) is raw only: correct / asked, never a band, whatever its length.
            const fullSection = attempt.mode !== "practice" && mayShowSectionBand(attempt.examType, s.skill, questionCount);
            return (
              <div
                key={s.id}
                className="flex min-w-0 flex-col rounded-control border border-border bg-surface p-3.5 text-left"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-bold text-fg capitalize flex items-center gap-1.5">
                    {t(`skills.${s.skill}`)}
                    {MANUAL_SKILLS.has(s.skill) && !pendingManual && !isSkipped && provisionalSkills.has(s.skill) && (
                      <Badge variant="warning" className="text-[10px] font-medium normal-case" title={t("resultView.aiPending")}>
                        {t("resultView.provisional")}
                      </Badge>
                    )}
                  </span>
                  {isSkipped ? (
                    <Badge variant="neutral" className="text-[11px] font-medium">
                      {t("resultView.skipped")}
                    </Badge>
                  ) : pendingManual ? (
                    <Badge variant="warning" className="text-[11px]">
                      {t("awaitingGrade")}
                    </Badge>
                  ) : !isIelts && s.standardScore != null && fullSection ? (
                    <span className="font-bold text-sm text-brand tabular-nums">
                      {s.standardScore} /75 <span className="text-xs font-normal text-fg-muted">({s.score}/{s.max})</span>
                    </span>
                  ) : sectionBand != null && fullSection ? (
                    <span className="font-bold text-sm text-brand tabular-nums">
                      Band {s.bandBelowRange ? t("bandBelowRange") : isIelts ? sectionBand.toFixed(1) : sectionBand}
                    </span>
                  ) : s.score != null && s.max != null ? (
                    // Short / partial sets: raw result only, never a band or level (owner decision 2026-11-12).
                    <span className="font-bold text-sm text-brand tabular-nums">
                      {MANUAL_SKILLS.has(s.skill) ? `${s.score}/${s.max}` : t("rawCorrect", { score: s.score, max: s.max, percent: accuracy ?? 0 })}
                    </span>
                  ) : (
                    <Badge variant="neutral" className="text-[11px]">
                      {t("awaitingGrade")}
                    </Badge>
                  )}
                </div>
                {counts && (
                  <ul className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs tabular-nums text-fg-muted">
                    <li className="font-medium text-brand">{t("resultTable.filter_correct", { count: counts.correct })}</li>
                    <li>{t("resultTable.filter_wrong", { count: counts.wrong })}</li>
                    <li>{t("resultTable.filter_unanswered", { count: counts.unanswered })}</li>
                  </ul>
                )}

                {/* Writing / Speaking: the criteria marks (TA/TR, CC, LR, GRA; FC, LR, GRA, P), never a derived "accuracy". */}
                {MANUAL_SKILLS.has(s.skill) && !isSkipped && !pendingManual && (attempt.diagnosticFeedback?.[s.skill]?.criteria_scores?.length ?? 0) > 0 && (
                  <dl className="mt-2.5 flex flex-wrap gap-1.5" data-testid={`criteria-${s.skill}`}>
                    {attempt.diagnosticFeedback![s.skill].criteria_scores.map((c, i) => (
                      <div key={`${c.part ?? ""}-${c.code ?? c.criterion}-${i}`} className="inline-flex items-baseline gap-1 rounded-chip border border-border bg-surface px-2 py-0.5 text-sm" title={c.part ? `${c.part} · ${c.criterion}` : c.criterion}>
                        <dt className="font-medium text-fg-muted">{c.part && /2/.test(c.part) && s.skill === "writing" ? "T2 " : c.part && s.skill === "writing" ? "T1 " : ""}{c.code ?? c.criterion}</dt>
                        <dd className="font-semibold tabular-nums text-fg">{c.score}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {/* Accuracy percentage & visual progress bar (auto-marked sections only) */}
                {!MANUAL_SKILLS.has(s.skill) && !isSkipped && !pendingManual && accuracy !== null && (
                  <div className="mt-2.5 space-y-1">
                    <div className="flex items-center justify-between text-xs text-fg-muted">
                      <span>{t("accuracy")}</span>
                      <span className="font-semibold text-fg tabular-nums">{accuracy}%</span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-border overflow-hidden">
                      <div
                        className={cn(
                          "h-full rounded-full transition-all duration-500",
                          accuracy >= 80 ? "bg-brand" : accuracy >= 60 ? "bg-brand" : "bg-warning"
                        )}
                        style={{ width: `${Math.min(100, Math.max(0, accuracy))}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {completed && (
          <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-border pt-5 print:hidden">
            <a
              href={media(`/mock/attempts/${attempt.id}/certificate`)}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ variant: "primary" })}
            >
              <Download aria-hidden />
              {partialPractice ? t("resultView.practiceReport") : internalCertificate ? t("resultView.internalCertificate") : t("certificate")}
            </a>
            {hasManualSkill && (
              <Button type="button" variant="outline" onClick={() => setFeedbackModalOpen(true)}>
                <Sparkles aria-hidden />
                {t("feedbackButton")}
              </Button>
            )}
            <Button type="button" variant="ghost" onClick={() => window.print()}>
              <Printer aria-hidden />
              {t("resultView.print")}
            </Button>
          </div>
        )}
      </Card>
      <CertificateModal attempt={attempt} open={certModalOpen} onClose={() => setCertModalOpen(false)} />
      <ExamFeedbackModal
        open={feedbackModalOpen}
        onOpenChange={setFeedbackModalOpen}
        skillFeedbacks={attempt.diagnosticFeedback}
        speechDiagnostics={(attempt as any).mediaState?.speech_diagnostics}
        overallScore={isIelts ? attempt.overallBand : attempt.overallScore}
        examType={attempt.examType}
      />
      {isStaff && timelineOpen && (
        <ForensicTimelineDrawer attemptId={attempt.id} onClose={() => setTimelineOpen(false)} />
      )}

      {!isIelts && attempt.specificationVersion && <MultilevelResultBreakdown attempt={attempt} />}
      {isIelts && (completed || partialPractice) && <IeltsResultBreakdown attempt={attempt} />}

      {role === "student" && attempt.canSharePractice && <PracticeResultSharing attemptId={attempt.id} />}
      {attempt.status !== "in_progress" && !isSat && hasManualSkill && (
        <AssessmentPanel attemptId={attempt.id} isStaff={isStaff} />
      )}

      {/* Staff: what the exam window recorded, after the work to grade (also when no answer was given). */}
      {isStaff && Array.isArray(attempt.cheatEvents) && <div className="mt-6"><ExamLogPanel events={attempt.cheatEvents.filter((item) => !item.event.startsWith("telemetry:"))} /></div>}

      {attempt.status !== "in_progress" && attempt.diagnosticFeedback && Object.keys(attempt.diagnosticFeedback).length > 0 && (
        <div className="mt-6 space-y-4">
          {Object.entries(attempt.diagnosticFeedback).map(([skill, fb]) => (
            <AiDiagnosticCoach key={skill} skill={skill} feedback={fb} />
          ))}
        </div>
      )}

      {/* Accuracy per question type over the student's own released results (real data only). */}
      {!isStaff && attempt.status === "completed" && (
        <div className="mt-6 space-y-4">
          {isIelts && !partialPractice && <BandTrend currentId={attempt.id} />}
          <NextSteps program={isSat ? "SAT" : isIelts ? "IELTS" : "MULTILEVEL"} />
          <TypeAccuracyCard program={isSat ? "SAT" : isIelts ? "IELTS" : "MULTILEVEL"} />
        </div>
      )}

      {/* Savollar tahlili */}
      {attempt.answerDisclosure && attempt.answerDisclosure.disclosed === false && (
        <Card className="mt-6 border-warning-border bg-warning-bg p-4" data-testid="answer-disclosure-notice">
          <p className="text-sm font-semibold text-warning">{t("resultView.disclosureLockedTitle")}</p>
          <p className="mt-1 text-xs text-fg-muted">
            {attempt.answerDisclosure.discloseAt
              ? t("resultView.disclosureLockedDeadline", {
                  date: new Date(attempt.answerDisclosure.discloseAt).toLocaleString(),
                })
              : t("resultView.disclosureLockedGroup")}
          </p>
        </Card>
      )}
      {mistakeCount > 0 && (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-2 rounded-card border border-border bg-surface px-4 py-3" data-testid="mistake-review">
          <p className="text-sm text-fg">{t("resultView.mistakesSummary", { count: mistakeCount })}</p>
          <Button type="button" size="sm" variant={reviewMode === "mistakes" ? "subtle" : "outline"} aria-pressed={reviewMode === "mistakes"}
            onClick={() => setReviewMode((mode) => (mode === "mistakes" ? "all" : "mistakes"))}>
            {t(reviewMode === "mistakes" ? "resultView.showAllAnswers" : "resultView.reviewMistakes")}
          </Button>
        </div>
      )}
      <div className="mt-6 space-y-4">
        {attempt.sections.map((s) => {
          const canGrade = isStaff && MANUAL_SKILLS.has(s.skill);
          // Auto-marked sections read as one compact table; Writing and Speaking keep their cards (audio, grading).
          if (!MANUAL_SKILLS.has(s.skill)) {
            return (
              <ResultReviewTable
                key={`${s.id}-${reviewMode}`}
                initialFilter={reviewMode}
                title={t(`skills.${s.skill}`)}
                skill={s.skill}
                groups={s.groups}
                flaggedIds={flaggedIds}
                fixedIds={
                  attempt.improvementSummary?.fixedQuestionIds?.length
                    ? new Set(attempt.improvementSummary.fixedQuestionIds)
                    : undefined
                }
                canonicalListening={isIelts}
              />
            );
          }
          return (
            <div key={s.id}>
              <h2 className="mb-2 text-sm font-semibold text-fg-muted">{t(`skills.${s.skill}`)}</h2>
              <div className="space-y-2">
                {s.groups.flatMap((g) =>
                  g.questions.map((q) => (
                    <ReviewRow
                      key={q.id}
                      q={q}
                      skill={s.skill}
                      attemptId={attempt.id}
                      canGrade={canGrade}
                      grade={grade}
                    />
                  )),
                )}
              </div>
            </div>
          );
        })}
      </div>
      </>}
    </div>
  );
}

export function MultilevelResultBreakdown({ attempt }: { attempt: MockAttemptDetail }) {
  const t = useTranslations("mock");
  const manualSections = attempt.sections.filter((section) => section.skill === "writing" || section.skill === "speaking");
  const partialPractice = attempt.flowMode === "partial_practice";
  // Objective-only results (e.g. a Reading practice) have nothing to break down: no empty heading.
  if (manualSections.length === 0) return null;
  return <section aria-labelledby="multilevel-score-breakdown" className="mt-6 space-y-4">
    <h2 id="multilevel-score-breakdown" className="text-sm font-semibold text-fg-muted">Multilevel score breakdown</h2>
    {manualSections.map((section) => {
      const pendingManual = !hasCompleteManualGrade(section);
      return <Card key={section.id} className="p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold text-fg">{t(`skills.${section.skill}`)}</h3>
        {!pendingManual && section.standardScore != null && <Badge variant="info">Standardized {section.standardScore} /75</Badge>}
      </div>
      <div className="mt-3 space-y-2">
        {section.groups.map((group, index) => {
          const question = group.questions[0];
          if (!question) return null;
          const max = scoreMaximum(question.guidance) ?? question.points;
          return <div key={group.id} className="flex items-center justify-between gap-3 rounded-field bg-bg-subtle px-3 py-2 text-sm">
            <span className="font-medium text-fg">{multilevelTaskName(question.guidance, `${section.skill === "writing" ? "Task" : "Part"} ${index + 1}`)}</span>
            <span className="tabular-nums text-fg-muted">{section.skill === "speaking" ? group.questions.every((q) => q.isGraded && q.score != null) ? Math.round(group.questions.reduce((sum, q) => sum + (q.score ?? 0), 0) / group.questions.length * 2) / 2 : "—" : question.isGraded ? question.score ?? "—" : "—"} / {max}</span>
          </div>;
        })}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-fg-muted">
        <span>Raw <strong className="text-fg tabular-nums">{pendingManual ? "—" : section.score ?? "—"} / {section.max ?? "—"}</strong></span>
        {!partialPractice && <span>Standardized <strong className="text-fg tabular-nums">{pendingManual ? "—" : section.standardScore ?? "—"} /75</strong></span>}
      </div>
    </Card>;})}
  </section>;
}

/** Xodim urinish boshqaruvi: force-submit / extend / reopen / delete */
function AttemptActions({
  attemptId,
  status,
  isAdmin,
}: {
  attemptId: string;
  status: string;
  isAdmin: boolean;
}) {
  const tc = useTranslations("common");
  const force = useForceSubmitMock(attemptId);
  const extend = useExtendMockDeadline(attemptId);
  const reopen = useReopenMock(attemptId);
  const del = useDeleteMockAttempt();

  function onExtend() {
    const raw = prompt("Extra minutes (1–180):", "15");
    if (raw == null) return;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 180) {
      toast.error("1–180");
      return;
    }
    extend.mutate(n, {
      onSuccess: () => toast.success(tc("saved")),
      onError: () => toast.error(tc("unknownError")),
    });
  }

  return (
    <Card className="mb-4 flex flex-wrap gap-2 p-3">
      {status === "in_progress" && (
        <>
          <Button size="sm" variant="outline" loading={force.isPending} onClick={() => force.mutate(undefined, { onSuccess: () => toast.success(tc("saved")), onError: () => toast.error(tc("unknownError")) })}>
            Force submit
          </Button>
          <Button size="sm" variant="outline" loading={extend.isPending} onClick={onExtend}>
            + Extend time
          </Button>
        </>
      )}
      {status === "grading" && (
        <Button size="sm" variant="outline" loading={reopen.isPending} onClick={() => reopen.mutate(undefined, { onSuccess: () => toast.success(tc("saved")), onError: () => toast.error(tc("unknownError")) })}>
          Reopen
        </Button>
      )}
      {isAdmin && (
        <Button
          size="sm"
          variant="ghost"
          loading={del.isPending}
          onClick={() => {
            if (!confirm(tc("delete") + "?")) return;
            del.mutate(attemptId, {
              onSuccess: () => toast.success(tc("saved")),
              onError: () => toast.error(tc("unknownError")),
            });
          }}
        >
          <Trash2 className="text-danger" />
          {tc("delete")}
        </Button>
      )}
    </Card>
  );
}

function ReviewRow({  q,
  skill,
  attemptId,
  canGrade,
  grade,
}: {
  q: MockAttemptQuestion;
  skill: MockSkill;
  attemptId: string;
  canGrade: boolean;
  grade: ReturnType<typeof useGradeMock>;
}) {
  const t = useTranslations("mock");
  const auto = q.isCorrect != null;
  const manual = !auto && (q.isGraded || q.score != null);

  return (
    <Card className="p-4">
      <div className="flex items-start gap-2">
        <span
          className={cn(
            "grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold tabular-nums",
            q.isCorrect === true
              ? "bg-success-bg text-success"
              : q.isCorrect === false
                ? "bg-danger-bg text-danger"
                : "bg-brand-subtle text-brand-subtle-fg",
          )}
        >
          {q.isCorrect === true ? (
            <Check className="size-3.5" />
          ) : q.isCorrect === false ? (
            <X className="size-3.5" />
          ) : (
            q.displayNumber ?? q.number
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="whitespace-pre-line text-sm text-fg">{q.prompt}</p>

          {/* Speaking audio */}
          {q.hasAudio && (
            <AttemptRecordingPlayer
              src={media(`/mock/attempts/${attemptId}/answers/${q.id}/audio`)}
              className="mt-2 h-9 w-full max-w-sm"
            />
          )}

          {/* IELTS live speaking: nothing was recorded; the teacher scores the interview with the criteria. */}
          {canGrade && skill === "speaking" && !q.hasAudio && !q.guidance && (
            <p className="mt-2 rounded-field border border-border bg-bg-subtle px-3 py-2 text-xs text-fg-muted" role="note">
              {t("liveSpeakingNote")}
            </p>
          )}

          {/* Javob */}
          {q.response && !q.hasAudio && skill === "writing" && (() => {
            const words = countEssayWords(q.response);
            const minWords = q.type === "essay_task2" ? 250 : q.type === "essay_task1" ? 150 : null;
            const underMin = minWords != null && words < minWords;
            return (
              <div className="mt-2 rounded-field border border-border bg-bg-subtle/60 p-3" data-testid="writing-essay-review">
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-fg-subtle">{t("yourAnswer")}</span>
                  <Badge
                    variant={underMin ? "warning" : "neutral"}
                    data-testid="writing-essay-word-count"
                  >
                    {words} words{minWords != null ? ` (min ${minWords})` : ""}
                  </Badge>
                </div>
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-fg">{q.response}</p>
              </div>
            );
          })()}
          {q.response && !q.hasAudio && skill !== "writing" && (
            <p className="mt-1.5 text-sm">
              <span className="text-fg-subtle">{t("yourAnswer")}: </span>
              <span className={cn("font-medium", q.isCorrect === false ? "text-danger" : "text-fg")}>
                {q.response}
              </span>
            </p>
          )}

          {/* The key, on every question, whenever the server sends it (review allowed). */}
          {q.correctAnswers && q.correctAnswers.length > 0 && (
            <p className="mt-0.5 text-sm">
              <span className="text-fg-subtle">{t("correctAnswer")}: </span>
              <span className="font-medium text-success">{q.correctAnswers.join(" / ")}</span>
            </p>
          )}

          {/* Manual ball + izoh (o'quvchiga) */}
          {manual && !canGrade && (
            <p className="mt-1 text-sm text-fg-muted tabular-nums">
              {t("score")}: <span className="font-semibold text-fg">{q.isGraded ? q.score ?? "—" : "—"}</span> / {scoreMaximum(q.guidance) ?? q.points}
            </p>
          )}
          {q.feedback && !canGrade && (
            <p className="mt-1 rounded-chip bg-bg-subtle px-2.5 py-1.5 text-sm text-fg-muted">
              {q.feedback}
            </p>
          )}
          {q.rubricScores && !canGrade && (
            <p className="mt-1 text-xs text-fg-subtle tabular-nums">
              {Object.entries(q.rubricScores)
                .map(([k, v]) => `${k.toUpperCase()}: ${v}`)
                .join(" · ")}
            </p>
          )}

          {/* Baholash formasi (xodim) */}
          {canGrade && <GradeForm q={q} skill={skill} grade={grade} attemptId={attemptId} />}
        </div>
      </div>
    </Card>
  );
}

const RUBRICS: Record<string, Array<{ key: string; label: string }>> = {
  writing: [
    { key: "ta", label: "Task Achievement" },
    { key: "cc", label: "Coherence & Cohesion" },
    { key: "lr", label: "Lexical Resource" },
    { key: "gra", label: "Grammatical Range & Accuracy" },
  ],
  speaking: [
    { key: "fluency", label: "Fluency & Coherence" },
    { key: "lexical", label: "Lexical Resource" },
    { key: "grammar", label: "Grammatical Range & Accuracy" },
    { key: "pronunciation", label: "Pronunciation" },
  ],
};

function rubricsForQuestion(skill: MockSkill, questionType?: string) {
  const base = RUBRICS[skill] ?? [];
  if (skill === "writing" && questionType === "essay_task2") {
    return base.map((item) => (item.key === "ta" ? { ...item, label: "Task Response" } : item));
  }
  return base;
}

function GradeForm({
  q,
  skill,
  grade,
  attemptId,
}: {
  q: MockAttemptQuestion;
  skill: MockSkill;
  grade: ReturnType<typeof useGradeMock>;
  attemptId: string;
}) {
  const t = useTranslations("mock");
  const tc = useTranslations("common");
  const savedScore = q.isGraded && q.score != null ? String(q.score) : "";
  const savedFeedback = q.feedback ?? "";
  const draftKey = gradeDraftKey(attemptId, q.id);
  const storage = () => (typeof window === "undefined" ? null : window.localStorage);
  const [score, setScore] = React.useState(() => readGradeDraft(storage(), draftKey)?.score ?? savedScore);
  const [feedback, setFeedback] = React.useState(() => readGradeDraft(storage(), draftKey)?.feedback ?? savedFeedback);
  const hasDraft = score !== savedScore || feedback !== savedFeedback;
  const scoreTouched = React.useRef(false);
  // Unsent input stays in this browser until it is saved (reload, lost connection).
  React.useEffect(() => {
    writeGradeDraft(storage(), draftKey, { score, feedback }, { score: savedScore, feedback: savedFeedback });
  }, [draftKey, score, feedback, savedScore, savedFeedback]);
  // Alt+ArrowDown / Alt+ArrowUp move between the grade fields of this attempt.
  const onScoreKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    const fields = Array.from(document.querySelectorAll<HTMLInputElement>("input[data-grade-score]"));
    const target = nextGradeIndex(fields.length, fields.indexOf(event.currentTarget), event.key, event.altKey);
    if (target < 0) return;
    event.preventDefault();
    fields[target].focus();
    fields[target].scrollIntoView({ block: "center" });
  };
  const [rubrics, setRubrics] = React.useState<Record<string, string>>(
    () => Object.fromEntries(Object.entries(q.rubricScores ?? {}).map(([k, v]) => [k, String(v)])),
  );
  const saving = grade.isPending && grade.variables?.questionId === q.id;
  const maximum = scoreMaximum(q.guidance) ?? q.points;
  const rubricDefs = q.guidance ? [] : rubricsForQuestion(skill, q.type);
  const rubricsComplete =
    rubricDefs.length > 0 &&
    rubricDefs.every(
      (r) => rubrics[r.key] !== undefined && rubrics[r.key] !== "" && !Number.isNaN(Number(rubrics[r.key])),
    );
  const rubricAvg = rubricsComplete
    ? rubricDefs.reduce((s, r) => s + Number(rubrics[r.key]), 0) / rubricDefs.length
    : null;
  const roundedAvg = rubricAvg != null ? Math.round(rubricAvg * 2) / 2 : null;

  function save() {
    const rubricScores: Record<string, number> = {};
    for (const r of rubricDefs) {
      const raw = rubrics[r.key];
      if (raw === undefined || raw === "") continue;
      const v = Number(raw);
      if (Number.isNaN(v) || v < 0 || v > 9 || Math.round(v * 2) !== v * 2) {
        toast.error(`${r.label}: 0–9 (0.5)`);
        return;
      }
      rubricScores[r.key] = v;
    }
    // Ball bo'sh qoldirilsa — 4 ta mezon to'liq bo'lganda backend o'rtachadan hisoblaydi.
    let n: number | undefined;
    if (score.trim() !== "") {
      n = Number(score);
      if (!Number.isFinite(n) || n < 0 || n > maximum || (q.guidance && !Number.isInteger(n * 2))) {
        toast.error(`${t("score")}: 0–${maximum} (0.5)`);
        return;
      }
    } else if (!rubricDefs.length || Object.keys(rubricScores).length !== rubricDefs.length) {
      toast.error(t("scoreOrRubrics"));
      return;
    }
    grade.mutate(
      {
        questionId: q.id,
        ...(n !== undefined ? { score: n } : {}),
        feedback: feedback.trim() || undefined,
        rubricScores: Object.keys(rubricScores).length ? rubricScores : undefined,
      },
      {
        onSuccess: () => { try { window.localStorage.removeItem(draftKey); } catch { /* ignore */ } toast.success(tc("saved")); },
        onError: () => toast.error(tc("unknownError")),
      },
    );
  }

  return (
    <div className="mt-3 space-y-2 rounded-field border border-border bg-bg-subtle p-3">
      <div className="flex items-center gap-2">
        <label className="text-sm font-medium text-fg-muted">
          {t("score")} (0–{maximum})
        </label>
        <Input
          type="number"
          min={0}
          max={maximum}
          step={0.5}
          value={score}
          onChange={(e) => { scoreTouched.current = true; setScore(e.target.value); }}
          onKeyDown={onScoreKeyDown}
          data-grade-score=""
          aria-label={`${t("score")} (0–${maximum})`}
          aria-keyshortcuts="Alt+ArrowDown Alt+ArrowUp"
          title={t("gradeKeyboardHint")}
          className="h-9 w-24"
        />
        {q.isGraded && !hasDraft && <Badge variant="success">✓</Badge>}
        {hasDraft && <span className="text-xs text-fg-muted" role="status">{t("gradeDraftKept")}</span>}
        {roundedAvg != null && (
          <span className="ml-auto inline-flex items-center gap-2 text-xs text-fg-muted tabular-nums">
            Rubrics avg: {roundedAvg}
            <Button size="sm" variant="outline" onClick={() => setScore(String(roundedAvg))}>
              {t("useRubricAvg")}
            </Button>
          </span>
        )}
      </div>
      {rubricDefs.length > 0 && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {rubricDefs.map((r) => (
            <label key={r.key} className="flex items-center gap-2 text-xs text-fg-muted">
              <span className="min-w-0 flex-1 truncate">{r.label}</span>
              <Input
                type="number"
                min={0}
                max={9}
                step={0.5}
                value={rubrics[r.key] ?? ""}
                onChange={(e) => {
                  const next = { ...rubrics, [r.key]: e.target.value };
                  setRubrics(next);
                  // Criteria drive the score until the teacher types a score of their own.
                  const derived = criteriaScore(rubricDefs.map((d) => next[d.key]), rubricDefs.length);
                  if (derived != null && !scoreTouched.current) setScore(String(derived));
                }}
                className="h-8 w-20"
                aria-label={r.label}
              />
            </label>
          ))}
        </div>
      )}
      <Textarea
        value={feedback}
        onChange={(e) => setFeedback(e.target.value)}
        placeholder={t("feedback")}
        className="min-h-16"
      />
      <div className="flex justify-end">
        <Button size="sm" loading={saving} onClick={save}>
          {tc("save")}
        </Button>
      </div>
    </div>
  );
}
