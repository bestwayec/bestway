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
import { useAttemptAssessments, useReviewAssessment, useTeacherGradeAttempt } from "@/hooks/use-assessment";
import { ImageZoomModal } from "./writing-image-ocr";
import { ApiError } from "@/lib/api-client";
import { assessmentAudioPath, assessmentStatusKey, canAcceptAssessment, criterionKeys, hasActiveAssessments, overrideParts, splitFeedbackLines } from "@/lib/assessment-model";
import type { AssessmentJobView, AssessmentPartFeedback, AssessmentResult, AssessmentReviewAction, AssessmentReviewInput, AttemptAssessments } from "@/lib/assessment-types";

type Translate = ReturnType<typeof useTranslations>;
const TEXT_FEEDBACK = ["taskCoverage", "grammar", "vocabulary", "fluencyCohesion", "ideaDevelopment", "register", "spellingPunctuation", "position", "argumentBalance"] as const;
const LIST_FEEDBACK = ["strengths", "issues", "missedPrompts", "usefulPhrases"] as const;
const ACTIONS: AssessmentReviewAction[] = ["ACCEPT", "OVERRIDE", "SAVE_DRAFT", "EDIT_FEEDBACK", "REGRADE", "NEEDS_REVIEW"];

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
    if (data?.teacherComment && !comment) {
      setComment(data.teacherComment);
    }
  }, [data?.teacherComment, comment]);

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
              {isStaff && job.skill === "speaking" && <div className="rounded-field bg-bg-subtle p-3">
                <h5 className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">{t("transcript")}</h5>
                <p className="mt-1 whitespace-pre-wrap text-sm text-fg-muted">{submission.transcript?.text || (scoringUnavailable ? t("scoringUnavailable") : t("transcriptPending"))}</p>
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
              </div>}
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

function initialOverrideValues(job: AssessmentJobView): Record<string, Record<string, string>> {
  return Object.fromEntries(job.parts.map((part) => {
    const result = (job.finalResult ?? job.approvedFeedback ?? job.evaluation?.result)?.parts.find((item) => item.id === part.id);
    if (job.teacherDraft) {
      const draft = job.teacherDraft.parts.find((item) => item.id === part.id);
      return [part.id, job.program === "MULTILEVEL" ? { rawScore: draft?.rawScore?.toString() ?? "" }
        : Object.fromEntries(criterionKeys(job).map((key) => [key, draft?.criteria?.[key]?.toString() ?? ""]))];
    }
    return [part.id, job.program === "MULTILEVEL" ? { rawScore: result?.rawScore == null ? "" : String(result.rawScore) }
      : Object.fromEntries(criterionKeys(job).map((key) => [key, result?.criteria[key] == null ? "" : String(result.criteria[key])]))];
  }));
}

export function AssessmentReviewForm({ job, attemptId }: { job: AssessmentJobView; attemptId: string }) {
  const t = useTranslations("assessment");
  const mutation = useReviewAssessment(attemptId, job.id);
  const [action, setAction] = React.useState<AssessmentReviewAction>(canAcceptAssessment(job) && !job.teacherDraft ? "ACCEPT" : "OVERRIDE");
  const [reason, setReason] = React.useState<string | null>(null);
  const [comment, setComment] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [editingVersion, setEditingVersion] = React.useState<number | null>(null);
  const [confirmRegrade, setConfirmRegrade] = React.useState(false);
  const [editedScores, setScores] = React.useState<Record<string, Record<string, string>> | null>(null);
  const scores = editedScores ?? initialOverrideValues(job);
  const [editedFeedback, setFeedback] = React.useState<AssessmentResult | null>(null);
  const feedback = editedFeedback ?? job.approvedFeedback ?? job.finalResult ?? job.evaluation?.result ?? null;
  const busy = ["PENDING", "PROCESSING", "RETRY"].includes(job.status);
  const editingScores = action === "OVERRIDE" || action === "SAVE_DRAFT";
  const stale = editingVersion != null && editingVersion !== job.version;
  const reasonText = reason ?? job.teacherDraft?.reason ?? "";
  const commentText = comment ?? job.teacherDraft?.comment ?? job.teacherComment ?? "";

  function updatePartFeedback<K extends keyof AssessmentPartFeedback>(partId: string, key: K, value: AssessmentPartFeedback[K]) {
    if (feedback) setFeedback({ ...feedback, parts: feedback.parts.map((part) => part.id === partId ? { ...part, feedback: { ...part.feedback, [key]: value } } : part) });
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
    }
    mutation.mutate(input, {
      onSuccess: () => { setEditingVersion(null); toast.success(t("reviewSaved")); },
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
    {editingScores && <div className="space-y-3">
      {job.skill === "speaking" && job.program !== "MULTILEVEL" && <p className="text-sm text-warning">{t("teacherPronunciation")}</p>}
      {job.parts.map((part) => <fieldset key={part.id} className="grid gap-2 rounded-control border border-border bg-surface p-3 sm:grid-cols-2 xl:grid-cols-4"><legend className="px-1 text-sm font-semibold">{part.task}</legend>
        {(job.program === "MULTILEVEL" ? ["rawScore"] : criterionKeys(job)).map((key) => <label key={key} className="flex items-center justify-between gap-3 text-sm sm:flex-col sm:items-start sm:gap-1">
          <span>{key === "rawScore" ? t("rawPart") : t(`criteria.${key}`)} (0–{job.program === "MULTILEVEL" ? part.max : 9})</span>
          <Input type="number" min={0} max={job.program === "MULTILEVEL" ? part.max : 9} step={0.5} required={action === "OVERRIDE"} value={scores[part.id]?.[key] ?? ""} className="w-24"
            onChange={(event) => setScores({ ...scores, [part.id]: { ...scores[part.id], [key]: event.target.value } })} />
        </label>)}
      </fieldset>)}
    </div>}
    {action === "EDIT_FEEDBACK" && (feedback ? <div className="space-y-3">
      {(["overallStrengths", "priorityImprovements", "recommendedPractice"] as const).map((key) => <label className="block space-y-1 text-sm" key={key}><span>{t(key === "overallStrengths" ? "strengths" : key === "priorityImprovements" ? "priorities" : "practice")}</span>
        <Textarea value={feedback[key].join("\n")} maxLength={12000} onChange={(event) => setFeedback({ ...feedback, [key]: splitFeedbackLines(event.target.value) })} />
      </label>)}
      {feedback.parts.map((part) => <details key={part.id} className="rounded-field border border-border p-3"><summary className="cursor-pointer text-sm font-semibold">{job.parts.find((item) => item.id === part.id)?.task ?? part.id}</summary>
        <div className="mt-3 space-y-3">{TEXT_FEEDBACK.map((key) => <label key={key} className="block space-y-1 text-sm"><span>{t(`feedbackFields.${key}`)}</span>
          <Textarea value={part.feedback[key]} maxLength={12000} onChange={(event) => updatePartFeedback(part.id, key, event.target.value)} />
        </label>)}{LIST_FEEDBACK.map((key) => <label key={key} className="block space-y-1 text-sm"><span>{t(`feedbackFields.${key}`)}</span>
          <Textarea value={part.feedback[key].join("\n")} maxLength={12000} onChange={(event) => updatePartFeedback(part.id, key, splitFeedbackLines(event.target.value))} />
        </label>)}</div>
      </details>)}
      {feedback.improvedExamples.map((example, index) => <label key={`${example.partId}:${index}`} className="block space-y-1 text-sm"><span>{t("example")} · {job.parts.find((part) => part.id === example.partId)?.task ?? example.partId}</span>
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
