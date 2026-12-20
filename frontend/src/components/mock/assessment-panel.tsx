"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { Award, CheckCircle2, Image as ImageIcon, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { useAiGradeSpeaking, useAiGradeWriting, useAttemptAssessments, useReviewAssessment, useTeacherGradeAttempt } from "@/hooks/use-assessment";
import { ImageZoomModal } from "./writing-image-ocr";
import { ApiError } from "@/lib/api-client";
import { assessmentAudioPath, assessmentStatusKey, canAcceptAssessment, criterionKeys, hasActiveAssessments, isMultilevelWriting, MULTILEVEL_WRITING_KEYS, overrideParts, splitFeedbackLines } from "@/lib/assessment-model";
import { ieltsTaskBand, liveWritingSummary, multilevelTaskScore } from "@/lib/writing-grading";
import { ieltsSpeakingBand, liveSpeakingSummary, MULTILEVEL_SPEAKING_CRITERIA, multilevelSpeakingPartScore } from "@/lib/speaking-grading";
import type { AssessmentJobView, AssessmentPartFeedback, AssessmentResult, AssessmentReviewAction, AssessmentReviewInput, AttemptAssessments, SpeakingReport, WritingReport } from "@/lib/assessment-types";
import { deriveWritingReportFromAssessment, WritingFeedbackReport } from "./writing-feedback-report";
import { deriveSpeakingReportFromAssessment, SpeakingFeedbackReport } from "./speaking-feedback-report";

type Translate = ReturnType<typeof useTranslations>;
const TEXT_FEEDBACK = ["taskCoverage", "grammar", "vocabulary", "fluencyCohesion", "ideaDevelopment", "register", "spellingPunctuation", "position", "argumentBalance"] as const;
const LIST_FEEDBACK = ["strengths", "issues", "missedPrompts", "usefulPhrases"] as const;
const ACTIONS: AssessmentReviewAction[] = ["ACCEPT", "OVERRIDE", "SAVE_DRAFT", "EDIT_FEEDBACK", "REGRADE", "NEEDS_REVIEW"];

function AiWritingGradeButton({ attemptId, hasEvaluation }: { attemptId: string; hasEvaluation: boolean }) {
  const t = useTranslations("assessment");
  const mutation = useAiGradeWriting(attemptId);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      loading={mutation.isPending}
      onClick={() => mutation.mutate({}, {
        onSuccess: () => toast.success(t("liveWriting.aiGradeSuccess")),
        onError: (error) => toast.error(t("liveWriting.aiGradeFailed")),
      })}
      data-testid="ai-writing-grade-button"
    >
      <Sparkles className="size-3.5" aria-hidden />
      {mutation.isPending ? t("liveWriting.aiGrading") : t(hasEvaluation ? "liveWriting.aiRegrade" : "liveWriting.aiGrade")}
    </Button>
  );
}

function AiSpeakingGradeButton({ attemptId, hasEvaluation }: { attemptId: string; hasEvaluation: boolean }) {
  const t = useTranslations("assessment");
  const mutation = useAiGradeSpeaking(attemptId);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      loading={mutation.isPending}
      onClick={() => mutation.mutate({}, {
        onSuccess: () => toast.success(t("liveSpeaking.aiGradeSuccess")),
        onError: () => toast.error(t("liveSpeaking.aiGradeFailed")),
      })}
      data-testid="ai-speaking-grade-button"
    >
      <Sparkles className="size-3.5" aria-hidden />
      {mutation.isPending ? t("liveSpeaking.aiGrading") : t(hasEvaluation ? "liveSpeaking.aiRegrade" : "liveSpeaking.aiGrade")}
    </Button>
  );
}

export function TeacherAttemptOverrideCard({
  attemptId,
  data,
}: {
  attemptId: string;
  data?: AttemptAssessments;
}) {
  const t = useTranslations("assessment.override");
  const mutation = useTeacherGradeAttempt(attemptId);
  const writingJob = data?.assessments.find((a) => a.skill === "writing");
  const speakingJob = data?.assessments.find((a) => a.skill === "speaking");

  const [writingScore, setWritingScore] = React.useState<string>(
    writingJob?.finalScore != null ? String(writingJob.finalScore) : ""
  );
  const [speakingScore, setSpeakingScore] = React.useState<string>(
    speakingJob?.finalScore != null ? String(speakingJob.finalScore) : ""
  );
  const [overallScore, setOverallScore] = React.useState<string>("");
  const [comment, setComment] = React.useState<string>(data?.teacherComment || "");
  const [isOpen, setIsOpen] = React.useState(false);

  React.useEffect(() => {
    if (isOpen) return;
    if (writingJob?.finalScore != null) {
      setWritingScore(String(writingJob.finalScore));
    }
    if (speakingJob?.finalScore != null) {
      setSpeakingScore(String(speakingJob.finalScore));
    }
    if (data?.teacherComment) {
      setComment(data.teacherComment);
    }
  }, [data?.teacherComment, isOpen, speakingJob?.finalScore, writingJob?.finalScore]);

  const hasAiProposal = Boolean(data?.assessments.some((a) => a.finalScore != null && a.finalScoreSource !== "TEACHER"));
  const isReviewed = Boolean(data?.isTeacherReviewed || data?.assessments.some((a) => a.finalScoreSource === "TEACHER"));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const w = writingScore.trim() ? parseFloat(writingScore) : undefined;
    const s = speakingScore.trim() ? parseFloat(speakingScore) : undefined;
    const o = overallScore.trim() ? parseFloat(overallScore) : undefined;

    if (w == null && s == null && o == null && !comment.trim()) {
      toast.error(t("needSomething"));
      return;
    }

    mutation.mutate(
      {
        writing_score: w,
        speaking_score: s,
        final_score: o,
        teacher_comment: comment.trim(),
      },
      {
        onSuccess: () => {
          toast.success(t("saved"));
          setIsOpen(false);
        },
        onError: (err) => {
          toast.error(err instanceof Error ? err.message : t("saveFailed"));
        },
      }
    );
  };

  return (
    <Card className="overflow-hidden border border-brand/40 bg-surface shadow-xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/50 bg-brand-subtle/20 p-4">
        <div className="flex items-center gap-2.5">
          <div className="grid size-9 place-items-center rounded-xl bg-brand/20 text-brand-subtle-fg">
            <Award className="size-5" />
          </div>
          <div>
            <h3 className="flex items-center gap-2 font-bold text-fg text-sm sm:text-base">
              {t("title")}
              {isReviewed ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-brand/40 bg-brand/20 px-2.5 py-0.5 text-[11px] font-semibold text-brand-subtle-fg">
                  <CheckCircle2 className="size-3" /> {t("reviewed")}
                </span>
              ) : hasAiProposal ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-warning-border bg-warning-bg px-2.5 py-0.5 text-[11px] font-semibold text-warning">
                  <Sparkles className="size-3" /> {t("aiProposal")}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2.5 py-0.5 text-[11px] font-semibold text-fg-muted">
                  {t("awaitingReview")}
                </span>
              )}
            </h3>
            <p className="text-xs text-fg-muted">
              {t("description")}
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setIsOpen(!isOpen)}
          className="border-brand/30 text-xs text-brand hover:bg-brand-hover/10"
        >
          {isOpen ? t("close") : t("open")}
        </Button>
      </div>

      {data?.teacherComment && !isOpen && (
        <div className="border-b border-border/30 bg-brand-subtle/10 p-4">
          <p className="text-xs font-semibold uppercase tracking-wider text-brand">{t("teacherComment")}</p>
          <p className="mt-1 whitespace-pre-wrap text-sm italic text-fg">&ldquo;{data.teacherComment}&rdquo;</p>
          {(data.teacherReviewedBy || data.teacher_reviewed_by) && (
            <p className="mt-1 text-[11px] text-fg-subtle">— {(data.teacherReviewedBy || data.teacher_reviewed_by)}</p>
          )}
        </div>
      )}

      {isOpen && (
        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-fg-muted">
                {t("writingFinal")}
              </label>
              <Input
                type="number"
                step="0.5"
                min="0"
                max="75"
                placeholder={t("scorePlaceholder")}
                value={writingScore}
                onChange={(e) => setWritingScore(e.target.value)}
                className="bg-surface font-mono"
              />
              {writingJob?.finalScore != null && (
                <span className="mt-1 block text-[11px] text-fg-subtle">
                  {t("aiValue", { value: writingJob.finalScore })}
                </span>
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-fg-muted">
                {t("speakingFinal")}
              </label>
              <Input
                type="number"
                step="0.5"
                min="0"
                max="75"
                placeholder={t("scorePlaceholder")}
                value={speakingScore}
                onChange={(e) => setSpeakingScore(e.target.value)}
                className="bg-surface font-mono"
              />
              {speakingJob?.finalScore != null && (
                <span className="mt-1 block text-[11px] text-fg-subtle">
                  {t("aiValue", { value: speakingJob.finalScore })}
                </span>
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-fg-muted">
                {t("overall")}
              </label>
              <Input
                type="number"
                step="0.5"
                min="0"
                max="75"
                placeholder={t("overallPlaceholder")}
                value={overallScore}
                onChange={(e) => setOverallScore(e.target.value)}
                className="bg-surface font-mono"
              />
              <span className="mt-1 block text-[11px] text-fg-subtle">
                {t("overallHint")}
              </span>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-fg-muted">
              {t("commentLabel")}
            </label>
            <Textarea
              rows={3}
              placeholder={t("commentPlaceholder")}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              className="bg-surface text-sm leading-relaxed"
            />
          </div>

          <div className="flex items-center justify-end gap-3 pt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setIsOpen(false)}
            >
              {t("cancel")}
            </Button>
            <Button
              type="submit"
              size="sm"
              loading={mutation.isPending}
              className="bg-brand font-semibold text-brand-fg hover:bg-brand-hover"
            >
              <CheckCircle2 className="size-4" /> {t("submit")}
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

export function AssessmentPanel({ attemptId, isStaff }: { attemptId: string; isStaff: boolean }) {
  const t = useTranslations("assessment");
  const query = useAttemptAssessments(attemptId);
  return (
    <section id="assessment-feedback" aria-labelledby="assessment-feedback-title" className="mt-6 space-y-4 scroll-mt-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="assessment-feedback-title" className="font-semibold text-fg">{t("title")}</h2>
        <Button variant="outline" size="sm" loading={query.isFetching} onClick={() => query.refresh()}>{t("refresh")}</Button>
      </div>
      {isStaff && query.data?.assessments.length === 0 && <TeacherAttemptOverrideCard attemptId={attemptId} data={query.data} />}
      {query.isLoading && <p role="status" className="text-sm text-fg-muted">{t("loading")}</p>}
      {query.isError && <Card role="alert" className="p-4 text-sm text-fg-muted">{t("loadError")}</Card>}
      {!query.isLoading && !query.isError && query.data?.assessments.length === 0 && (
        <Card className="p-4 text-sm text-fg-muted">{t("manualFallback")}</Card>
      )}
      {query.pollingStopped && hasActiveAssessments(query.data) && <p role="status" className="text-sm text-fg-muted">{t("pollingPaused")}</p>}
      {query.data?.assessments.map((job) => <AssessmentCard key={job.id} job={job} attemptId={attemptId} isStaff={isStaff} />)}
    </section>
  );
}

export function AssessmentCard({ job, attemptId, isStaff }: { job: AssessmentJobView; attemptId: string; isStaff: boolean }) {
  const t = useTranslations("assessment");
  const [selectedZoomImage, setSelectedZoomImage] = React.useState<{ url: string; title: string } | null>(null);
  const result = isStaff
    ? job.approvedFeedback ?? job.finalResult ?? job.evaluation?.result
    : job.status === "SUCCEEDED" || job.finalScoreSource === "TEACHER" ? job.approvedFeedback ?? job.finalResult : null;
  const writingReport: WritingReport | null = job.skill === "writing" && result
    ? (job.writingReport ?? result.writingReport ?? deriveWritingReportFromAssessment(job, result))
    : null;
  const speakingReport: SpeakingReport | null = job.skill === "speaking"
    ? (job.speakingReport ?? result?.speakingReport ?? (result ? deriveSpeakingReportFromAssessment(job, result) : null))
    : null;
  const speakingTranscriptEntries = React.useMemo(() => {
    if (!speakingReport) return [];
    if (speakingReport.transcripts?.length) return speakingReport.transcripts;
    return (speakingReport.parts ?? speakingReport.tasks ?? []).flatMap((part) => part.transcripts ?? []);
  }, [speakingReport]);
  const partial = job.practiceMode === "PARTIAL";
  const title = partial ? t("partialPractice", { skill: job.skill === "writing" ? "Writing" : "Speaking" }) : job.program === "MULTILEVEL" ? t(`multilevel.${job.skill}`) : t(`ielts.${job.skill}`);
  const reviewed = job.finalScoreSource === "TEACHER";
  const active = ["PENDING", "PROCESSING", "RETRY"].includes(job.status);
  const status = !isStaff && reviewed ? "reviewed" : assessmentStatusKey(job);
  const variant = status === "reviewed" || job.status === "SUCCEEDED" ? "success" : active ? "info" : "warning";
  // The worker records why speech could not be transcribed; STT_NOT_CONFIGURED is a server setup gap, not a missing answer.
  const scoringUnavailable = job.skill === "speaking" && job.failureCode === "STT_NOT_CONFIGURED";
  const pronunciationUnavailable = job.skill === "speaking" && result?.pronunciationEvidence !== "ACOUSTIC";
  const topicRelevance = result
    ? (result.topic_relevance ?? job.topicRelevance ?? null)
    : null;
  const offTopicReason = result
    ? (result.off_topic_reason || job.offTopicReason || "")
    : "";
  const isTopicFlagged = Boolean(topicRelevance && topicRelevance !== "on_topic");
  const topicVariant = topicRelevance === "partially_off_topic" ? "warning" : "danger";
  return (
    <Card className="overflow-hidden">
      <div className="space-y-3 border-b border-border p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h3 className="font-semibold text-fg">{title}</h3>
          <div className="flex flex-wrap items-center gap-1.5">
            {isStaff && job.skill === "writing" && (
              <AiWritingGradeButton attemptId={attemptId} hasEvaluation={Boolean(job.evaluation || job.aiScore != null)} />
            )}
            {isStaff && job.skill === "speaking" && (
              <AiSpeakingGradeButton attemptId={attemptId} hasEvaluation={Boolean(job.evaluation || job.aiScore != null)} />
            )}
            {isTopicFlagged && topicRelevance && (
              <Badge variant={topicVariant}>{t(`topicRelevance.${topicRelevance}`)}</Badge>
            )}
            <Badge variant={variant}>{t(`status.${status}`)}</Badge>
          </div>
        </div>
        {isTopicFlagged && topicRelevance && (
          <div
            role="status"
            className={cn(
              "rounded-field border p-3 text-sm",
              topicVariant === "danger"
                ? "border-danger-border bg-danger-bg text-danger"
                : "border-warning-border bg-warning-bg text-warning",
            )}
          >
            <p className="font-semibold">{t("topicRelevance.cappedNotice")}</p>
            {offTopicReason && <p className="mt-1 whitespace-pre-wrap text-xs">{offTopicReason}</p>}
          </div>
        )}
        <dl className="grid gap-2 sm:grid-cols-3">
          {(isStaff ? ["aiScore", "teacherScore", "finalScore"] as const : ["teacherScore", "finalScore"] as const).map((key) => {
            const value = job[key];
            return <div key={key} className="rounded-field bg-bg-subtle p-3">
            <dt className="text-xs text-fg-muted">{t(key)}</dt>
            <dd className="mt-1 text-lg font-semibold text-fg tabular-nums">{value ?? t("pending")}{value != null && partial ? ` /${job.rawMax ?? job.parts.reduce((sum, part) => sum + part.max, 0)} raw` : value != null && job.program === "MULTILEVEL" ? " /75" : ""}</dd>
          </div>;})}
        </dl>
        <div className="flex flex-wrap gap-2 text-xs text-fg-muted">
          <span>{t("source")}: {job.finalScoreSource ? t(`sources.${job.finalScoreSource}`) : t("pending")}</span>
          {isStaff && <span>{t("confidence")}: {job.confidence == null ? t("unavailable") : `${Math.round(job.confidence * 100)}%`}</span>}
          {isStaff && job.evaluation?.model && <span>{job.evaluation.provider} · {job.evaluation.model}</span>}
          {isStaff && <span>{t(`policies.${job.policyMode}`)}</span>}
        </div>
        {pronunciationUnavailable && <p className="rounded-field bg-warning-bg p-3 text-sm text-warning">{t("pronunciationUnavailable")}</p>}
        {isStaff && (job.status === "FAILED" || job.status === "NEEDS_REVIEW") && <p className="text-sm text-fg-muted">{t("reviewFallback")}{job.failureCode && ` · ${job.failureCode}`}</p>}
        {job.finalScore == null && <p className="text-sm text-fg-muted">{t("resultPending")}</p>}
        {job.teacherComment && <p className="whitespace-pre-wrap text-sm">{job.teacherComment}</p>}
        {reviewed && <p className="text-sm text-fg-muted">{t(job.evaluation ? "teacherReviewed" : "teacherReviewedManual")}</p>}
      </div>
      {writingReport && (
        <div className="border-b border-border p-5">
          <WritingFeedbackReport report={writingReport} />
        </div>
      )}
      {speakingReport && (
        <div className="border-b border-border p-5">
          <SpeakingFeedbackReport report={speakingReport} />
        </div>
      )}
      <div className="space-y-5 p-5">
        {job.parts.map((part) => {
          const partResult = result?.parts.find((item) => item.id === part.id);
          const submissions = job.submissions.filter((submission) => submission.partId === part.id);
          return <section key={part.id} className="space-y-3" aria-label={part.task}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-semibold text-fg">{part.task}</h4>
              <div className="flex flex-wrap items-center gap-1.5">
                {partResult?.topic_relevance && partResult.topic_relevance !== "on_topic" && (
                  <Badge variant={partResult.topic_relevance === "partially_off_topic" ? "warning" : "danger"} size="sm">
                    {t(`topicRelevance.${partResult.topic_relevance}`)}
                  </Badge>
                )}
                {job.program === "MULTILEVEL" && partResult && <Badge variant="neutral">{t(reviewed ? "teacherRawPart" : "aiRawPart")}: {partResult.rawScore ?? t("pending")} /{part.max}</Badge>}
              </div>
            </div>
            {partResult?.topic_relevance && partResult.topic_relevance !== "on_topic" && partResult.off_topic_reason && (
              <p className={cn(
                "rounded-field border px-3 py-2 text-xs",
                partResult.topic_relevance === "partially_off_topic"
                  ? "border-warning-border bg-warning-bg text-warning"
                  : "border-danger-border bg-danger-bg text-danger",
              )}>
                {partResult.off_topic_reason}
              </p>
            )}
            {part.context && <p className="whitespace-pre-wrap text-sm text-fg-muted">{part.context}</p>}
            {isStaff && part.imageGroupId && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/api/backend/mock/groups/${encodeURIComponent(part.imageGroupId)}/image`} alt={t("taskImage")} className="max-h-96 max-w-full object-contain" />
            )}
            {isStaff && job.program === "MULTILEVEL" && job.skill === "speaking" && submissions.length > 1 && <p className="text-xs text-fg-subtle">{t("holisticPart")}</p>}
            {submissions.map((submission) => <div key={submission.questionId} className="space-y-2 rounded-control border border-border p-3">
              <p className="whitespace-pre-wrap text-sm font-medium text-fg">{submission.prompt}</p>
              {submission.context && submission.context !== part.context && <p className="whitespace-pre-wrap text-sm text-fg-muted">{submission.context}</p>}
              <h5 className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">{t("original")}</h5>
              {job.skill === "writing" && <p className="text-xs text-fg-muted">{t("wordCount", { count: submission.wordCount })}</p>}
              {submission.originalResponse && <p className="whitespace-pre-wrap break-words text-sm text-fg">{submission.originalResponse}</p>}
              {submission.imageUrls && submission.imageUrls.length > 0 && (
                <div className="space-y-2 rounded-xl border border-brand/30 bg-brand-subtle/15 p-3">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-brand">
                      <ImageIcon className="size-3.5" /> {t("panel.handwritingPages", { count: submission.imageUrls.length })}
                    </span>
                    <span className="text-[11px] text-fg-subtle">{t("panel.zoomHint")}</span>
                  </div>
                  <div className="flex flex-wrap gap-2.5 pt-1">
                    {submission.imageUrls.map((url, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setSelectedZoomImage({ url, title: t("panel.handwritingPage", { task: part.task, page: idx + 1 }) })}
                        className="group relative size-20 overflow-hidden rounded-lg border border-border-strong bg-black/40 transition hover:border-brand hover:ring-2 hover:ring-brand/40"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={url} alt={t("panel.handwritingPageAlt", { page: idx + 1 })} className="size-full object-cover transition-transform duration-200 group-hover:scale-110" />
                        <span className="absolute bottom-1 right-1 rounded bg-black/80 px-1 py-0.5 text-[9px] font-bold text-fg">#{idx + 1}</span>
                      </button>
                    ))}
                  </div>
                  {submission.ocrText && (
                    <div className="mt-2 rounded-lg border border-border/50 bg-bg-subtle p-2.5">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-fg-subtle">{t("panel.ocrText")}</p>
                      <p className="mt-1 whitespace-pre-wrap font-mono text-xs leading-relaxed text-fg">{submission.ocrText}</p>
                    </div>
                  )}
                </div>
              )}
              {submission.audioUrl && <audio controls preload="none" className="w-full max-w-md" aria-label={t("originalAudio")}
                src={assessmentAudioPath(job.id, submission.questionId)}><track kind="captions" /></audio>}
              {isStaff && submission.audioDurationMs != null && <p className="text-xs text-fg-muted">{t("audioDuration", { seconds: Math.round(submission.audioDurationMs / 1000) })}</p>}
              {!submission.originalResponse && !submission.audioUrl && (!submission.imageUrls || submission.imageUrls.length === 0) && <p className="text-sm text-fg-muted">{scoringUnavailable ? t("scoringUnavailable") : t("noResponse")}</p>}
              {isStaff && job.skill === "speaking" && (() => {
                const reportTranscript = speakingTranscriptEntries.find((entry) =>
                  entry.questionId === submission.questionId
                  || (!entry.questionId && entry.partId === submission.partId),
                );
                const transcriptText = submission.transcript?.text
                  || (reportTranscript?.transcript || reportTranscript?.text || "");
                return <div className="rounded-field bg-bg-subtle p-3">
                <h5 className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">{t("transcript")}</h5>
                <p className="mt-1 whitespace-pre-wrap text-sm text-fg-muted">{transcriptText || (scoringUnavailable ? t("scoringUnavailable") : t("transcriptPending"))}</p>
                {reportTranscript?.provider && !submission.transcript && <p className="mt-1 text-xs text-fg-subtle">{reportTranscript.provider} · {reportTranscript.model}</p>}
                {submission.transcriptStatus && <p className="mt-1 text-xs text-fg-subtle">{t(`transcriptionStates.${submission.transcriptStatus}`)}</p>}
                {submission.transcript && <p className="mt-1 text-xs text-fg-subtle">
                  {submission.transcript.provider} · {submission.transcript.model}
                  {submission.transcript.language && ` · ${submission.transcript.language.toUpperCase()}`}
                </p>}
                {submission.transcript && <TranscriptCorrection job={job} attemptId={attemptId} submission={submission} />}
                {submission.transcript?.confidence != null && <p className="mt-1 text-xs text-fg-subtle">{t("transcriptConfidence")}: {Math.round(submission.transcript.confidence * 100)}%</p>}
                {!!submission.transcript?.segments.length && <details className="mt-2 text-xs text-fg-muted"><summary className="cursor-pointer">{t("segments")}</summary>
                  <ol className="mt-2 space-y-1">{submission.transcript.segments.map((segment, index) => <li key={index}>{segment.start.toFixed(1)}–{segment.end.toFixed(1)}s · {segment.text}</li>)}</ol>
                </details>}
                {submission.transcript?.speechDiagnostics && (
                  <div className="mt-2.5 space-y-2 rounded-md border border-border/60 bg-bg/50 p-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-fg">{t("panel.speechAnalysis")}</span>
                      {submission.transcript.speechDiagnostics.fluency_score ? (
                        <span className="rounded bg-brand/10 px-1.5 py-0.5 text-[10px] font-bold text-brand-subtle-fg">
                          {t("panel.fluency", { score: submission.transcript.speechDiagnostics.fluency_score })}
                        </span>
                      ) : null}
                    </div>
                    {!!submission.transcript.speechDiagnostics.mispronounced_words?.length && (
                      <div className="space-y-1">
                        <p className="text-[11px] font-medium text-warning">{t("panel.unclearWords")}</p>
                        <ul className="space-y-1 pl-2 text-[11px] text-fg-muted">
                          {submission.transcript.speechDiagnostics.mispronounced_words.map((m, mIdx) => (
                            <li key={mIdx}>
                              <strong className="text-fg">{m.word}</strong>: {m.issue} {m.suggestion && <span className="text-brand">({m.suggestion})</span>}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {!!submission.transcript.speechDiagnostics.pauses_and_hesitations?.length && (
                      <p className="text-[11px] text-fg-subtle">
                        {t("panel.pauses", { count: submission.transcript.speechDiagnostics.pauses_and_hesitations.length })} ({submission.transcript.speechDiagnostics.pauses_and_hesitations.map((p) => p.text).slice(0, 4).join(", ")})
                      </p>
                    )}
                  </div>
                )}
              </div>;
              })()}
            </div>)}
            {partResult && <div className="space-y-3 rounded-control bg-bg-subtle p-4">
              <h5 className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">{t("feedback")}</h5>
              {!!Object.keys(partResult.criteria).length && <p className="text-xs font-medium text-fg-subtle">{t(reviewed ? "teacherRubric" : "aiRubric")}</p>}
              <dl className="grid gap-2 sm:grid-cols-2">{Object.entries(partResult.criteria).map(([key, score]) => <div key={key} className="text-sm">
                <dt className="text-fg-muted">{t.has(`criteria.${key}`) ? t(`criteria.${key}`) : key}</dt>
                <dd className="font-semibold text-fg tabular-nums">{score ?? t("unavailable")}</dd>
                {partResult.evidence[key] && <p className="mt-1 whitespace-pre-wrap text-xs text-fg-muted">{partResult.evidence[key]}</p>}
              </div>)}</dl>
              <PartFeedbackView feedback={partResult.feedback} t={t} />
            </div>}
            {result?.improvedExamples.filter((example) => example.partId === part.id).map((example, index) => (
              <div key={index} className="rounded-xl border border-brand/30 bg-brand-subtle/20 p-4 space-y-2 backdrop-blur-sm shadow-md">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-brand/40 bg-brand/20 px-2.5 py-0.5 text-[11px] font-bold text-brand-subtle-fg">
                    <Sparkles className="size-3" /> {t("panel.exampleAnswer")}
                  </span>
                </div>
                <p className="text-xs text-fg-muted">{t("exampleNotice")}</p>
                <div className="mt-2 whitespace-pre-wrap break-words rounded-lg border border-border bg-bg-subtle/80 p-3.5 text-xs sm:text-sm font-serif leading-relaxed text-fg">
                  {example.text}
                </div>
              </div>
            ))}
          </section>;
        })}
        {result && <OverallFeedback result={result} t={t} />}
        {isStaff && job.approvedFeedback && job.evaluation && <details className="rounded-control border border-border p-3">
          <summary className="cursor-pointer text-sm font-medium">{t("originalAiFeedback")}</summary>
          <div className="mt-3 space-y-3">{job.evaluation.result.parts.map((part) => <div key={part.id}><h5 className="text-sm font-semibold">{part.id}</h5><PartFeedbackView feedback={part.feedback} t={t} /></div>)}
            <OverallFeedback result={job.evaluation.result} t={t} />
            <FeedbackList title={t("example")} values={job.evaluation.result.improvedExamples.map((example) => `${example.partId}: ${example.text}`)} />
          </div>
        </details>}
        <details className="text-xs text-fg-subtle"><summary className="cursor-pointer">{t("assessmentDetails")}</summary>
          <p className="mt-1 break-words">{job.rubricVersion} · {job.promptVersion}</p>
        </details>
        {isStaff && <AssessmentReviewForm job={job} attemptId={attemptId} />}
      </div>
      <ImageZoomModal
        url={selectedZoomImage?.url ?? null}
        title={selectedZoomImage?.title}
        onClose={() => setSelectedZoomImage(null)}
      />
    </Card>
  );
}

function TranscriptCorrection({ job, attemptId, submission }: { job: AssessmentJobView; attemptId: string; submission: AssessmentJobView["submissions"][number] }) {
  const t = useTranslations("assessment");
  const mutation = useReviewAssessment(attemptId, job.id);
  const [draft, setDraft] = React.useState<{ text: string; version: number } | null>(null);
  const [reason, setReason] = React.useState("");
  const [error, setError] = React.useState(false);
  const transcript = submission.transcript;
  if (!transcript) return null;
  return <details className="mt-2 text-sm">
    <summary className="cursor-pointer">{t("transcriptCorrection")}</summary>
    {transcript.correctedText && <p className="my-2 whitespace-pre-wrap">{transcript.correctedText}</p>}
    <form className="mt-2 space-y-2" onSubmit={(event) => {
      event.preventDefault();
      const text = draft?.text.trim();
      if (!draft || !text || !reason.trim()) return;
      setError(false);
      mutation.mutate({ action: "CORRECT_TRANSCRIPT", expectedVersion: draft.version, reason: reason.trim(), questionId: submission.questionId, transcript: text }, {
        onSuccess: () => { setDraft(null); setReason(""); toast.success(t("reviewSaved")); },
        onError: () => setError(true),
      });
    }}>
      <label className="block">{t("correctedTranscript")}
        <Textarea value={draft?.text ?? transcript.correctedText ?? transcript.text} maxLength={100000} required
          onChange={(event) => setDraft({ text: event.target.value, version: draft?.version ?? job.version })} />
      </label>
      <label className="block">{t("reason")}<Input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={2000} required /></label>
      {error && <p role="alert">{t("reviewError")}</p>}
      <Button type="submit" size="sm" loading={mutation.isPending} disabled={!draft}>{t("saveCorrection")}</Button>
    </form>
  </details>;
}

function FeedbackList({ title, values }: { title: string; values: string[] }) {
  if (!values.length) return null;
  return <div><h5 className="text-sm font-semibold text-fg">{title}</h5><ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-fg-muted">{values.map((value, index) => <li key={index} className="whitespace-pre-wrap break-words">{value}</li>)}</ul></div>;
}

function PartFeedbackView({ feedback, t }: { feedback: AssessmentPartFeedback; t: Translate }) {
  return <div className="space-y-3">
    {TEXT_FEEDBACK.map((key) => feedback[key] && <div key={key}><h5 className="text-sm font-semibold text-fg">{t(`feedbackFields.${key}`)}</h5><p className="mt-1 whitespace-pre-wrap text-sm text-fg-muted">{feedback[key]}</p></div>)}
    {LIST_FEEDBACK.map((key) => <FeedbackList key={key} title={t(`feedbackFields.${key}`)} values={feedback[key]} />)}
    {(feedback.forCovered != null || feedback.againstCovered != null) && <div className="flex flex-wrap gap-3 text-sm text-fg-muted">
      <span>{t("forCoverage")}: {feedback.forCovered == null ? t("unavailable") : t(feedback.forCovered ? "covered" : "missed")}</span>
      <span>{t("againstCoverage")}: {feedback.againstCovered == null ? t("unavailable") : t(feedback.againstCovered ? "covered" : "missed")}</span>
    </div>}
  </div>;
}

function OverallFeedback({ result, t }: { result: AssessmentResult; t: Translate }) {
  return (
    <div className="space-y-5 border-t border-border pt-5">
      <FeedbackList title={t("strengths")} values={result.overallStrengths} />
      <FeedbackList title={t("priorities")} values={result.priorityImprovements} />

      {!!result.grammarCorrections.length && (
        <div className="space-y-2.5">
          <h5 className="text-sm font-bold text-fg flex items-center gap-1.5">
            <span className="inline-block size-2 rounded-full bg-danger" />
            {t("corrections")} ({result.grammarCorrections.length})
          </h5>
          <ul className="space-y-2.5">
            {result.grammarCorrections.map((item, index) => (
              <li
                key={index}
                className="rounded-xl border border-border bg-surface/60 p-3.5 text-xs sm:text-sm space-y-2 backdrop-blur-sm shadow-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-md border border-danger/30 bg-danger/15 px-2 py-0.5 text-xs font-mono font-medium text-danger line-through">
                    {item.original}
                  </span>
                  <span className="text-fg-subtle text-xs">→</span>
                  <span className="rounded-md border border-brand/30 bg-brand/15 px-2 py-0.5 text-xs font-mono font-bold text-brand-subtle-fg">
                    {item.corrected}
                  </span>
                </div>
                {item.explanation && (
                  <p className="text-xs text-fg-muted leading-relaxed pt-0.5">
                    {item.explanation}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {!!result.vocabularyUpgrades.length && (
        <div className="space-y-2.5">
          <h5 className="text-sm font-bold text-fg flex items-center gap-1.5">
            <span className="inline-block size-2 rounded-full bg-brand" />
            {t("vocabularyUpgrades")} ({result.vocabularyUpgrades.length})
          </h5>
          <ul className="space-y-2.5">
            {result.vocabularyUpgrades.map((item, index) => (
              <li
                key={index}
                className="rounded-xl border border-border bg-surface/60 p-3.5 text-xs sm:text-sm space-y-2 backdrop-blur-sm shadow-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-fg-muted font-mono text-xs">{item.original}</span>
                  <span className="text-brand text-xs">→</span>
                  <span className="rounded-md border border-brand/30 bg-brand/15 px-2 py-0.5 text-xs font-mono font-bold text-brand-subtle-fg">
                    {item.alternative}
                  </span>
                </div>
                {item.explanation && (
                  <p className="text-xs text-fg-muted leading-relaxed pt-0.5">
                    {item.explanation}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <FeedbackList title={t("practice")} values={result.recommendedPractice} />
    </div>
  );
}

const WRITING_CRITERIA_ALIASES: Record<string, string[]> = {
  content: ["content", "taskCoverage"],
  organization: ["organization", "cohesion", "ideaDevelopment"],
  vocabulary: ["vocabulary", "lexicalResource", "lr"],
  grammar: ["grammar", "grammaticalRange", "gra"],
  taskCoverage: ["taskCoverage", "content"],
  cohesion: ["cohesion", "coherence", "organization"],
  ideaDevelopment: ["ideaDevelopment", "development"],
  ta: ["ta", "taskAchievement", "taskResponse"],
  cc: ["cc", "coherenceCohesion"],
  lr: ["lr", "lexicalResource"],
  gra: ["gra", "grammaticalRange"],
  fluency: ["fluency", "fluencyCoherence"],
  lexical: ["lexical", "lexicalResource"],
  pronunciation: ["pronunciation"],
};

function criterionInitial(
  criteria: Record<string, number | null | { score?: number | null } | undefined> | undefined,
  key: string,
): string {
  if (!criteria) return "";
  for (const alias of WRITING_CRITERIA_ALIASES[key] ?? [key]) {
    const value = criteria[alias];
    if (value != null) {
      if (typeof value === "object") {
        if (value.score != null) return String(value.score);
      } else {
        return String(value);
      }
    }
  }
  return "";
}

function speakingReportPart(job: AssessmentJobView, partId: string) {
  const report = job.speakingReport ?? job.approvedFeedback?.speakingReport ?? job.finalResult?.speakingReport ?? null;
  if (!report) return null;
  return (report.parts ?? report.tasks ?? []).find((part) => part.partId === partId) ?? null;
}

function initialOverrideValues(job: AssessmentJobView): Record<string, Record<string, string>> {
  return Object.fromEntries(job.parts.map((part) => {
    const result = (job.finalResult ?? job.approvedFeedback ?? job.evaluation?.result)?.parts.find((item) => item.id === part.id);
    const draft = job.teacherDraft?.parts.find((item) => item.id === part.id);
    const reportPart = job.skill === "speaking" ? speakingReportPart(job, part.id) : null;
    if (isMultilevelWriting(job)) {
      const criteriaSource = draft?.criteria ?? result?.criteria;
      const values: Record<string, string> = Object.fromEntries(
        MULTILEVEL_WRITING_KEYS.map((key) => [key, criterionInitial(criteriaSource, key)]),
      );
      const raw = draft?.rawScore ?? result?.rawScore;
      if (raw != null) values.rawScore = String(raw);
      else if (MULTILEVEL_WRITING_KEYS.every((key) => values[key] !== "")) {
        const score = multilevelTaskScore(values, part.max);
        values.rawScore = score == null ? "" : String(score);
      } else {
        values.rawScore = "";
      }
      return [part.id, values];
    }
    if (job.skill === "speaking" && job.program === "MULTILEVEL") {
      const criteriaSource = [draft?.criteria, result?.criteria, reportPart?.criteria]
        .find((source) => source && Object.keys(source).length > 0) as Record<string, number | null | { score?: number | null } | undefined> | undefined;
      const values: Record<string, string> = Object.fromEntries(
        MULTILEVEL_SPEAKING_CRITERIA.map((key) => [key, criterionInitial(criteriaSource, key)]),
      );
      const feedback = result?.feedback;
      const computed = MULTILEVEL_SPEAKING_CRITERIA.every((key) => values[key] !== "")
        ? multilevelSpeakingPartScore(values, part.max, {
            partId: part.id,
            forCovered: feedback?.forCovered,
            againstCovered: feedback?.againstCovered,
          })
        : null;
      const raw = draft?.rawScore ?? computed ?? result?.rawScore ?? reportPart?.taskScore ?? reportPart?.rawScore;
      values.rawScore = raw == null ? "" : String(raw);
      return [part.id, values];
    }
    if (job.program === "MULTILEVEL") {
      return [part.id, { rawScore: draft?.rawScore?.toString() ?? (result?.rawScore == null ? "" : String(result.rawScore)) }];
    }
    const speakingCriteriaSource = [draft?.criteria, result?.criteria, reportPart?.criteria]
      .find((source) => source && Object.keys(source).length > 0) as Record<string, number | null | { score?: number | null } | undefined> | undefined;
    const values: Record<string, string> = Object.fromEntries(
      criterionKeys(job).map((key) => [key, criterionInitial(speakingCriteriaSource, key)]),
    );
    if (job.skill === "writing") {
      const raw = draft?.rawScore ?? result?.rawScore;
      const computed = ieltsTaskBand(values);
      values.rawScore = raw != null ? String(raw) : computed == null ? "" : String(computed);
    } else if (job.skill === "speaking") {
      const raw = draft?.rawScore ?? result?.rawScore;
      const computed = ieltsSpeakingBand(values);
      values.rawScore = computed != null ? String(computed) : raw != null ? String(raw) : reportPart?.taskScore != null ? String(reportPart.taskScore) : "";
    }
    return [part.id, values];
  }));
}

function CorrectionsEditor({
  feedback,
  onChange,
  t,
}: {
  feedback: AssessmentResult;
  onChange: (next: AssessmentResult) => void;
  t: Translate;
}) {
  const corrections = feedback.grammarCorrections ?? [];
  const update = (index: number, field: "original" | "corrected" | "explanation", value: string) => {
    onChange({
      ...feedback,
      grammarCorrections: corrections.map((item, position) => position === index ? { ...item, [field]: value, ...(field === "explanation" ? { reason: value } : {}) } : item),
    });
  };
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-fg-muted">{t("liveWriting.corrections")}</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onChange({ ...feedback, grammarCorrections: [...corrections, { original: "", corrected: "", explanation: "" }] })}
        >
          {t("liveWriting.addCorrection")}
        </Button>
      </div>
      {corrections.map((item, index) => (
        <div key={index} className="grid gap-2 rounded-field border border-border bg-bg-subtle p-2.5 sm:grid-cols-3">
          <Input value={item.original} onChange={(event) => update(index, "original", event.target.value)} placeholder={t("liveWriting.original")} aria-label={t("liveWriting.original")} maxLength={500} />
          <Input value={item.corrected} onChange={(event) => update(index, "corrected", event.target.value)} placeholder={t("liveWriting.corrected")} aria-label={t("liveWriting.corrected")} maxLength={500} />
          <div className="flex items-center gap-2">
            <Input value={item.explanation} onChange={(event) => update(index, "explanation", event.target.value)} placeholder={t("liveWriting.reason")} aria-label={t("liveWriting.reason")} maxLength={1000} />
            <Button type="button" variant="ghost" size="sm" onClick={() => onChange({ ...feedback, grammarCorrections: corrections.filter((_, position) => position !== index) })}>
              {t("liveWriting.remove")}
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}

export function AssessmentReviewForm({ job, attemptId }: { job: AssessmentJobView; attemptId: string }) {
  const t = useTranslations("assessment");
  const mutation = useReviewAssessment(attemptId, job.id);
  const [action, setAction] = React.useState<AssessmentReviewAction>(
    job.skill === "speaking" ? "OVERRIDE" : canAcceptAssessment(job) && !job.teacherDraft ? "ACCEPT" : "OVERRIDE",
  );
  const [reason, setReason] = React.useState<string | null>(null);
  const [comment, setComment] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [editingVersion, setEditingVersion] = React.useState<number | null>(null);
  const [confirmRegrade, setConfirmRegrade] = React.useState(false);
  const [editedScores, setScores] = React.useState<Record<string, Record<string, string>> | null>(null);
  const scores = editedScores ?? initialOverrideValues(job);
  const [editedFeedback, setFeedback] = React.useState<AssessmentResult | null>(null);
  const [feedbackDirty, setFeedbackDirty] = React.useState(false);
  const feedback = editedFeedback ?? job.approvedFeedback ?? job.finalResult ?? job.evaluation?.result ?? null;
  const busy = ["PENDING", "PROCESSING", "RETRY"].includes(job.status);
  const editingScores = action === "OVERRIDE" || action === "SAVE_DRAFT";
  const stale = editingVersion != null && editingVersion !== job.version;
  const reasonText = reason ?? job.teacherDraft?.reason ?? "";
  const commentText = comment ?? job.teacherDraft?.comment ?? job.teacherComment ?? "";
  const multilevelWriting = isMultilevelWriting(job);
  const multilevelSpeaking = job.skill === "speaking" && job.program === "MULTILEVEL";
  const draftParts = job.parts.map((part) => {
    const values = scores[part.id] ?? {};
    if (multilevelWriting) {
      return {
        id: part.id,
        max: part.max,
        criteria: Object.fromEntries(MULTILEVEL_WRITING_KEYS.map((key) => [key, values[key] ?? ""])),
        rawScore: values.rawScore,
      };
    }
    return { id: part.id, max: 9, criteria: values };
  });
  const liveSummary = job.skill === "writing"
    ? liveWritingSummary(job.program === "MULTILEVEL" ? "MULTILEVEL" : "IELTS", draftParts, {
        partial: job.practiceMode === "PARTIAL",
      })
    : null;
  const speakingDraftParts = job.skill === "speaking"
    ? job.parts.map((part) => {
        const values = scores[part.id] ?? {};
        const feedbackPart = feedback?.parts.find((item) => item.id === part.id)?.feedback;
        const criteria = multilevelSpeaking
          ? Object.fromEntries(MULTILEVEL_SPEAKING_CRITERIA.map((key) => [key, values[key] ?? ""]))
          : Object.fromEntries(criterionKeys(job).map((key) => [key, values[key] ?? ""]));
        return {
          id: part.id,
          max: part.max,
          criteria,
          rawScore: values.rawScore,
          forCovered: feedbackPart?.forCovered,
          againstCovered: feedbackPart?.againstCovered,
        };
      })
    : [];
  const liveSpeaking = job.skill === "speaking"
    ? liveSpeakingSummary(job.program === "MULTILEVEL" ? "MULTILEVEL" : "IELTS", speakingDraftParts, {
        partial: job.practiceMode === "PARTIAL",
      })
    : null;

  function updatePartFeedback<K extends keyof AssessmentPartFeedback>(partId: string, key: K, value: AssessmentPartFeedback[K]) {
    if (feedback) {
      setFeedback({ ...feedback, parts: feedback.parts.map((part) => part.id === partId ? { ...part, feedback: { ...part.feedback, [key]: value } } : part) });
      setFeedbackDirty(true);
    }
  }

  function updatePartEvidence(partId: string, key: string, value: string) {
    if (feedback) {
      setFeedback({
        ...feedback,
        parts: feedback.parts.map((part) => part.id === partId
          ? { ...part, evidence: { ...part.evidence, [key]: value } }
          : part),
      });
      setFeedbackDirty(true);
    }
  }

  function updateScore(partId: string, key: string, value: string) {
    const next = { ...scores, [partId]: { ...scores[partId], [key]: value } };
    if (job.skill === "writing" && key !== "rawScore") {
      const part = job.parts.find((item) => item.id === partId);
      if (multilevelWriting) {
        const criteria = Object.fromEntries(MULTILEVEL_WRITING_KEYS.map((criterion) => [criterion, next[partId]?.[criterion] ?? ""]));
        const derived = multilevelTaskScore(criteria, part?.max ?? 6);
        next[partId] = { ...next[partId], rawScore: derived == null ? "" : String(derived) };
      } else {
        const criteria = Object.fromEntries(criterionKeys(job).map((criterion) => [criterion, next[partId]?.[criterion] ?? ""]));
        const derived = ieltsTaskBand(criteria);
        next[partId] = { ...next[partId], rawScore: derived == null ? "" : String(derived) };
      }
    } else if (job.skill === "speaking" && key !== "rawScore") {
      const part = job.parts.find((item) => item.id === partId);
      if (multilevelSpeaking) {
        const criteria = Object.fromEntries(MULTILEVEL_SPEAKING_CRITERIA.map((criterion) => [criterion, next[partId]?.[criterion] ?? ""]));
        const feedbackPart = feedback?.parts.find((item) => item.id === partId)?.feedback;
        const derived = multilevelSpeakingPartScore(criteria, part?.max ?? 5, {
          partId,
          forCovered: feedbackPart?.forCovered,
          againstCovered: feedbackPart?.againstCovered,
        });
        next[partId] = { ...next[partId], rawScore: derived == null ? "" : String(derived) };
      } else {
        const criteria = Object.fromEntries(criterionKeys(job).map((criterion) => [criterion, next[partId]?.[criterion] ?? ""]));
        const derived = ieltsSpeakingBand(criteria);
        next[partId] = { ...next[partId], rawScore: derived == null ? "" : String(derived) };
      }
    }
    setScores(next);
  }

  function updateOverallFeedback(key: "overallStrengths" | "priorityImprovements" | "recommendedPractice", value: string[]) {
    if (feedback) {
      setFeedback({ ...feedback, [key]: value });
      setFeedbackDirty(true);
    }
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (reasonText.trim().length < 3) { setError(t("reasonRequired")); return; }
    if (action === "ACCEPT" && !canAcceptAssessment(job)) { setError(t("acceptUnavailable")); return; }
    if (action === "REGRADE" && !confirmRegrade) { setError(t("regradeConfirm")); return; }
    const input: AssessmentReviewInput = { action, expectedVersion: editingVersion ?? job.version, reason: reasonText.trim(), comment: commentText.trim() };
    if (editingScores) {
      try { input.parts = overrideParts(job, scores, action === "SAVE_DRAFT"); } catch { setError(t("invalidScore")); return; }
    }
    if (action === "EDIT_FEEDBACK") {
      if (!feedback) { setError(t("feedbackUnavailable")); return; }
      input.feedback = feedback;
    } else if (action === "OVERRIDE" && feedback && feedbackDirty) {
      input.feedback = feedback;
    }
    mutation.mutate(input, {
      onSuccess: () => { setEditingVersion(null); setFeedbackDirty(false); toast.success(t("reviewSaved")); },
      onError: (failure) => setError(failure instanceof ApiError && /CONFLICT|STALE/.test(failure.code) ? t("staleReview") : t("reviewError")),
    });
  }

  // Keyboard: Ctrl/⌘ + Enter saves the review from any field.
  const onKeyDown = (event: React.KeyboardEvent<HTMLFormElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.currentTarget.requestSubmit(); }
  };

  return <form onSubmit={submit} onKeyDown={onKeyDown}
    onChange={() => setEditingVersion((version) => version ?? job.version)}
    className="space-y-3 rounded-card border border-border bg-bg-subtle p-4" aria-label={t("teacherReview")}>
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h4 className="font-semibold">{t("teacherReview")}</h4>
      <p className="text-sm text-fg-subtle">{t("saveShortcut")}</p>
    </div>
    <p className="text-sm text-fg-muted">{t("auditNotice")}</p>
    {/* The actions as one segmented choice: accept the AI suggestion, or edit it. */}
    <div role="radiogroup" aria-label={t("action")} className="flex flex-wrap gap-1 rounded-control border border-border bg-surface p-1">
      {ACTIONS.map((value) => (
        <button
          type="button"
          role="radio"
          key={value}
          value={value}
          aria-checked={action === value}
          onClick={() => { setAction(value); setError(null); }}
          className={cn(
            "min-h-10 rounded-field px-3 text-sm font-medium transition-colors duration-fast",
            action === value ? "bg-brand text-brand-fg" : "text-fg-muted hover:bg-surface-hover hover:text-fg",
          )}
        >
          {t(`actions.${value}`)}
        </button>
      ))}
    </div>
    {action === "ACCEPT" && !canAcceptAssessment(job) && <p className="text-sm text-fg-muted">{t("acceptUnavailable")}</p>}
    {job.skill === "writing" && liveSummary && (
      <div className="space-y-2.5 rounded-control border border-border bg-surface p-3" data-testid="live-writing-summary">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h5 className="text-sm font-semibold text-fg">{t("liveWriting.title")}</h5>
          <span className="text-xs text-fg-muted">{t(job.program === "MULTILEVEL" ? "liveWriting.rubricMultilevel" : "liveWriting.rubricIelts")}</span>
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          {liveSummary.parts.map((part) => {
            const jobPart = job.parts.find((item) => item.id === part.id);
            return (
              <div key={part.id} className="rounded-field border border-border bg-bg-subtle px-3 py-2 text-xs">
                <span className="block font-medium text-fg-muted">{jobPart?.task ?? part.id}</span>
                <span className="mt-0.5 block font-mono font-semibold text-fg">
                  {job.program === "MULTILEVEL"
                    ? `${t("liveWriting.taskScore")}: ${part.taskScore == null ? "—" : part.taskScore.toFixed(1)} / ${part.maxScore}`
                    : `${t("liveWriting.taskBand")}: ${part.taskScore == null ? "—" : part.taskScore.toFixed(1)}`}
                </span>
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-field border border-brand/30 bg-brand-subtle px-3 py-2 text-sm" data-testid="live-writing-overall">
          {job.program === "MULTILEVEL" ? (
            <>
              <span className="text-fg">
                {t("liveWriting.overallScore")}: <strong className="font-mono text-brand">{liveSummary.overallScore == null ? "—" : `${liveSummary.overallScore} / 75`}</strong>
              </span>
              {liveSummary.rawTotal != null && liveSummary.rawMax != null && (
                <span className="text-xs text-fg-muted">{t("liveWriting.rawTotal", { raw: liveSummary.rawTotal, max: liveSummary.rawMax })}</span>
              )}
              {liveSummary.cefrLevel && <Badge variant="info">{t("liveWriting.cefr")}: {liveSummary.cefrLevel}</Badge>}
            </>
          ) : (
            <span className="text-fg">
              {t("liveWriting.overallBand")}: <strong className="font-mono text-brand">{liveSummary.overallBand == null ? "—" : liveSummary.overallBand.toFixed(1)}</strong>
            </span>
          )}
        </div>
        {(liveSummary.overallBand == null && liveSummary.overallScore == null) && (
          <p className="text-xs text-fg-muted">{t("liveWriting.incomplete")}</p>
        )}
        {job.practiceMode === "PARTIAL" && <p className="text-xs text-fg-muted">{t("liveWriting.partialNote")}</p>}
      </div>
    )}
    {job.skill === "speaking" && liveSpeaking && (
      <div className="space-y-2.5 rounded-control border border-border bg-surface p-3" data-testid="live-speaking-summary">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h5 className="text-sm font-semibold text-fg">{t("liveSpeaking.title")}</h5>
          <span className="text-xs text-fg-muted">{t(job.program === "MULTILEVEL" ? "liveSpeaking.rubricMultilevel" : "liveSpeaking.rubricIelts")}</span>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {liveSpeaking.parts.map((part) => {
            const jobPart = job.parts.find((item) => item.id === part.id);
            return (
              <div key={part.id} className="rounded-field border border-border bg-bg-subtle px-3 py-2 text-xs">
                <span className="block font-medium text-fg-muted">{jobPart?.task ?? part.id}</span>
                <span className="mt-0.5 block font-mono font-semibold text-fg">
                  {job.program === "MULTILEVEL"
                    ? `${t("liveSpeaking.partScore")}: ${part.taskScore == null ? "—" : part.taskScore.toFixed(1)} / ${part.maxScore}`
                    : `${t("liveSpeaking.partBand")}: ${part.taskScore == null ? "—" : part.taskScore.toFixed(1)}`}
                </span>
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-field border border-brand/30 bg-brand-subtle px-3 py-2 text-sm" data-testid="live-speaking-overall">
          {job.program === "MULTILEVEL" ? (
            <>
              <span className="text-fg">
                {t("liveSpeaking.overallScore")}: <strong className="font-mono text-brand">{liveSpeaking.overallScore == null ? "—" : `${liveSpeaking.overallScore} / 75`}</strong>
              </span>
              {liveSpeaking.rawTotal != null && liveSpeaking.rawMax != null && (
                <span className="text-xs text-fg-muted">{t("liveSpeaking.rawTotal", { raw: liveSpeaking.rawTotal, max: liveSpeaking.rawMax })}</span>
              )}
              {liveSpeaking.cefrLevel && <Badge variant="info">{t("liveSpeaking.cefr")}: {liveSpeaking.cefrLevel}</Badge>}
            </>
          ) : (
            <span className="text-fg">
              {t("liveSpeaking.overallBand")}: <strong className="font-mono text-brand">{liveSpeaking.overallBand == null ? "—" : liveSpeaking.overallBand.toFixed(1)}</strong>
            </span>
          )}
        </div>
        {(liveSpeaking.overallBand == null && liveSpeaking.overallScore == null) && (
          <p className="text-xs text-fg-muted">{t("liveSpeaking.incomplete")}</p>
        )}
        {job.practiceMode === "PARTIAL" && <p className="text-xs text-fg-muted">{t("liveSpeaking.partialNote")}</p>}
        <p className="text-xs text-fg-subtle">{t("liveSpeaking.overallMockHint")}</p>
      </div>
    )}
    {editingScores && <div className="space-y-3">
      {job.skill === "speaking" && job.program !== "MULTILEVEL" && (feedback?.pronunciationEvidence !== "ACOUSTIC" || feedback?.parts?.every((part) => part.criteria?.pronunciation == null)) && <p className="text-sm text-warning">{t("teacherPronunciation")}</p>}
      {job.parts.map((part) => <fieldset key={part.id} className="grid gap-2 rounded-control border border-border bg-surface p-3 sm:grid-cols-2 xl:grid-cols-4"><legend className="px-1 text-sm font-semibold">{part.task}</legend>
        {multilevelWriting ? (
          <>
            {MULTILEVEL_WRITING_KEYS.map((key) => (
              <label key={key} className="flex items-center justify-between gap-3 text-sm sm:flex-col sm:items-start sm:gap-1">
                <span>{t(`criteria.${key}`)} (0–{part.max})</span>
                <Input type="number" min={0} max={part.max} step={0.5} required={action === "OVERRIDE"} value={scores[part.id]?.[key] ?? ""} className="w-24"
                  onChange={(event) => updateScore(part.id, key, event.target.value)} />
              </label>
            ))}
            <label className="flex items-center justify-between gap-3 text-sm sm:flex-col sm:items-start sm:gap-1">
              <span>{t("liveWriting.taskScore")} (0–{part.max})</span>
              <Input type="number" min={0} max={part.max} step={0.5} required={action === "OVERRIDE"} value={scores[part.id]?.rawScore ?? ""} className="w-24"
                onChange={(event) => updateScore(part.id, "rawScore", event.target.value)} />
            </label>
          </>
        ) : job.skill === "writing" ? (
          <>
            {criterionKeys(job).map((key) => (
              <label key={key} className="flex items-center justify-between gap-3 text-sm sm:flex-col sm:items-start sm:gap-1">
                <span>{key === "ta" && /task\s*2|essay_task2/i.test(`${part.task} ${part.id}`) ? t("criteria.taskResponse") : key === "ta" ? t("criteria.taskAchievement") : t(`criteria.${key}`)} (0–9)</span>
                <Input type="number" min={0} max={9} step={0.5} required={action === "OVERRIDE"} value={scores[part.id]?.[key] ?? ""} className="w-24"
                  onChange={(event) => updateScore(part.id, key, event.target.value)} />
              </label>
            ))}
            <label className="flex items-center justify-between gap-3 text-sm sm:flex-col sm:items-start sm:gap-1">
              <span>{t("liveWriting.taskBand")} (0–9)</span>
              <Input type="number" min={0} max={9} step={0.5} required={action === "OVERRIDE"} value={scores[part.id]?.rawScore ?? ""} className="w-24"
                onChange={(event) => updateScore(part.id, "rawScore", event.target.value)} />
            </label>
          </>
        ) : multilevelSpeaking ? (
          <>
            {MULTILEVEL_SPEAKING_CRITERIA.map((key) => (
              <label key={key} className="flex items-center justify-between gap-3 text-sm sm:flex-col sm:items-start sm:gap-1">
                <span>{t(`criteria.${key}`)} (0–{part.max})</span>
                <Input type="number" min={0} max={part.max} step={0.5} required={action === "OVERRIDE"} value={scores[part.id]?.[key] ?? ""} className="w-24"
                  onChange={(event) => updateScore(part.id, key, event.target.value)} />
              </label>
            ))}
            <label className="flex items-center justify-between gap-3 text-sm sm:flex-col sm:items-start sm:gap-1">
              <span>{t("liveSpeaking.partScore")} (0–{part.max})</span>
              <Input type="number" min={0} max={part.max} step={0.5} required={action === "OVERRIDE"} value={scores[part.id]?.rawScore ?? ""} className="w-24"
                onChange={(event) => updateScore(part.id, "rawScore", event.target.value)} />
            </label>
          </>
        ) : job.skill === "speaking" ? (
          <>
            {criterionKeys(job).map((key) => (
              <label key={key} className="flex items-center justify-between gap-3 text-sm sm:flex-col sm:items-start sm:gap-1">
                <span>{t(`criteria.${key}`)} (0–9)</span>
                <Input type="number" min={0} max={9} step={0.5} required={action === "OVERRIDE"} value={scores[part.id]?.[key] ?? ""} className="w-24"
                  onChange={(event) => updateScore(part.id, key, event.target.value)} />
              </label>
            ))}
            <label className="flex items-center justify-between gap-3 text-sm sm:flex-col sm:items-start sm:gap-1">
              <span>{t("liveSpeaking.overallBand")} (0–9)</span>
              <Input type="number" min={0} max={9} step={0.5} required={action === "OVERRIDE"} value={scores[part.id]?.rawScore ?? ""} className="w-24"
                onChange={(event) => updateScore(part.id, "rawScore", event.target.value)} />
            </label>
          </>
        ) : (
          (job.program === "MULTILEVEL" ? ["rawScore"] : criterionKeys(job)).map((key) => <label key={key} className="flex items-center justify-between gap-3 text-sm sm:flex-col sm:items-start sm:gap-1">
            <span>{key === "rawScore" ? t("rawPart") : t(`criteria.${key}`)} (0–{job.program === "MULTILEVEL" ? part.max : 9})</span>
            <Input type="number" min={0} max={job.program === "MULTILEVEL" ? part.max : 9} step={0.5} required={action === "OVERRIDE"} value={scores[part.id]?.[key] ?? ""} className="w-24"
              onChange={(event) => updateScore(part.id, key, event.target.value)} />
          </label>)
        )}
      </fieldset>)}
    </div>}
    {action === "OVERRIDE" && feedback && (
      <details className="rounded-control border border-border bg-surface p-3">
        <summary className="cursor-pointer text-sm font-semibold text-fg">{t("liveWriting.feedbackEditor")}</summary>
        <div className="mt-3 space-y-3">
          {(["overallStrengths", "priorityImprovements", "recommendedPractice"] as const).map((key) => (
            <label key={key} className="block space-y-1 text-sm">
              <span>{t(key === "overallStrengths" ? "strengths" : key === "priorityImprovements" ? "priorities" : "practice")}</span>
              <Textarea value={(feedback[key] ?? []).join("\n")} maxLength={12000} onChange={(event) => updateOverallFeedback(key, splitFeedbackLines(event.target.value))} />
            </label>
          ))}
          {feedback.parts.map((part) => {
            const jobPart = job.parts.find((item) => item.id === part.id);
            return (
              <div key={part.id} className="space-y-2 rounded-field border border-border bg-bg-subtle p-3">
                <span className="text-xs font-semibold text-fg">{jobPart?.task ?? part.id}</span>
                {(job.skill === "writing" || job.skill === "speaking") && Object.keys(part.evidence ?? {}).map((key) => (
                  <label key={key} className="block space-y-1 text-xs">
                    <span>{t.has(`criteria.${key}`) ? t(`criteria.${key}`) : key}</span>
                    <Textarea value={part.evidence?.[key] ?? ""} maxLength={8000} onChange={(event) => updatePartEvidence(part.id, key, event.target.value)} />
                  </label>
                ))}
                {(job.skill === "writing" || job.skill === "speaking") && (
                  <label className="block space-y-1 text-xs">
                    <span>{t(job.skill === "speaking" ? "liveSpeaking.summary" : "writingReport.summary")}</span>
                    <Textarea value={part.feedback.taskCoverage ?? ""} maxLength={8000} onChange={(event) => updatePartFeedback(part.id, "taskCoverage", event.target.value)} />
                  </label>
                )}
                {job.skill === "speaking" && (
                  <>
                    <label className="block space-y-1 text-xs">
                      <span>{t("liveSpeaking.strengths")}</span>
                      <Textarea value={(part.feedback.strengths ?? []).join("\n")} maxLength={12000} onChange={(event) => updatePartFeedback(part.id, "strengths", splitFeedbackLines(event.target.value))} />
                    </label>
                    <label className="block space-y-1 text-xs">
                      <span>{t("liveSpeaking.improvements")}</span>
                      <Textarea value={(part.feedback.issues ?? []).join("\n")} maxLength={12000} onChange={(event) => updatePartFeedback(part.id, "issues", splitFeedbackLines(event.target.value))} />
                    </label>
                  </>
                )}
              </div>
            );
          })}
          <CorrectionsEditor feedback={feedback} onChange={(next) => { setFeedback(next); setFeedbackDirty(true); }} t={t} />
        </div>
      </details>
    )}
    {action === "EDIT_FEEDBACK" && (feedback ? <div className="space-y-3">
      {(["overallStrengths", "priorityImprovements", "recommendedPractice"] as const).map((key) => <label className="block space-y-1 text-sm" key={key}><span>{t(key === "overallStrengths" ? "strengths" : key === "priorityImprovements" ? "priorities" : "practice")}</span>
        <Textarea value={(feedback[key] ?? []).join("\n")} maxLength={12000} onChange={(event) => updateOverallFeedback(key, splitFeedbackLines(event.target.value))} />
      </label>)}
      {feedback.parts.map((part) => <details key={part.id} className="rounded-field border border-border p-3"><summary className="cursor-pointer text-sm font-semibold">{job.parts.find((item) => item.id === part.id)?.task ?? part.id}</summary>
        <div className="mt-3 space-y-3">{TEXT_FEEDBACK.map((key) => <label key={key} className="block space-y-1 text-sm"><span>{t(`feedbackFields.${key}`)}</span>
          <Textarea value={part.feedback[key] ?? ""} maxLength={12000} onChange={(event) => updatePartFeedback(part.id, key, event.target.value)} />
        </label>)}{LIST_FEEDBACK.map((key) => <label key={key} className="block space-y-1 text-sm"><span>{t(`feedbackFields.${key}`)}</span>
          <Textarea value={(part.feedback[key] ?? []).join("\n")} maxLength={12000} onChange={(event) => updatePartFeedback(part.id, key, splitFeedbackLines(event.target.value))} />
        </label>)}</div>
      </details>)}
      <CorrectionsEditor feedback={feedback} onChange={(next) => { setFeedback(next); setFeedbackDirty(true); }} t={t} />
      {(feedback.improvedExamples ?? []).map((example, index) => <label key={`${example.partId}:${index}`} className="block space-y-1 text-sm"><span>{t("example")} · {job.parts.find((part) => part.id === example.partId)?.task ?? example.partId}</span>
        <Textarea value={example.text} maxLength={20000} onChange={(event) => setFeedback({ ...feedback, improvedExamples: feedback.improvedExamples.map((item, position) => position === index ? { ...item, text: event.target.value } : item) })} />
      </label>)}
    </div> : <p className="text-sm text-fg-muted">{t("feedbackUnavailable")}</p>)}
    {action === "REGRADE" && <label className="flex items-start gap-2 text-sm text-fg-muted"><input type="checkbox" checked={confirmRegrade} onChange={(event) => setConfirmRegrade(event.target.checked)} className="mt-1" />{t("regradeConfirm")}</label>}
    {(editingScores || action === "ACCEPT") && <label className="block space-y-1 text-sm"><span>{t("teacherComment")}</span><Textarea value={commentText} onChange={(event) => setComment(event.target.value)} maxLength={2000} /></label>}
    <label className="block space-y-1 text-sm"><span>{t("reason")}</span><Textarea value={reasonText} onChange={(event) => setReason(event.target.value)} minLength={3} maxLength={2000} required /></label>
    {stale && <div role="status" className="flex flex-wrap items-center gap-2">
      <p className="text-sm text-warning">{t("staleReview")}</p>
      <Button type="button" size="sm" onClick={() => { setEditingVersion(job.version); setError(null); }}>{t("useLatestReviewVersion")}</Button>
    </div>}
    {busy && <p role="status" className="text-sm text-fg-muted">{t("waitForWorker")}</p>}
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    <Button type="submit" size="sm" loading={mutation.isPending} disabled={stale || (busy && action === "REGRADE") || (action === "ACCEPT" && !canAcceptAssessment(job)) || (action === "EDIT_FEEDBACK" && !feedback)}>
      {t(action === "SAVE_DRAFT" ? "actions.SAVE_DRAFT" : action === "OVERRIDE" || action === "ACCEPT" ? "finalizeGrade" : "saveReview")}
    </Button>
  </form>;
}
