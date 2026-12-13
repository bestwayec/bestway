"use client";

import { useTranslations } from "next-intl";
import { multilevelLevelText } from "@/lib/multilevel-scale";
import { extractSatScores } from "@/lib/sat";
import type { MockAttemptSummary, MockPracticeSkill } from "@/lib/types";

const ALL_SKILLS: MockPracticeSkill[] = [
  "listening",
  "reading",
  "writing",
  "speaking",
  "rw_module_1",
  "rw_module_2",
  "math_module_1",
  "math_module_2",
];
type ScoreSummary = Pick<
  MockAttemptSummary,
  "examType" | "gradingSystem" | "status" | "flowMode" | "practiceScope" | "rawScores" | "standardScores" | "satScores" | "overallScore" | "cefrLevel" | "overallBand"
> & {
  singleSection?: string;
  isSingleSection?: boolean;
  attemptTypeLabel?: string;
};

/** Histories show persisted skill grades, clearly distinguishing Single Section vs Full Mock. */
export function AttemptScoreSummary({ attempt }: { attempt: ScoreSummary }) {
  const t = useTranslations("mock");
  const partial = attempt.flowMode === "partial_practice";
  const scopeSkills = attempt.practiceScope?.skills ?? [];
  const isSingle =
    attempt.isSingleSection ||
    !!attempt.singleSection ||
    (partial && scopeSkills.length === 1);
  const singleSkillName =
    attempt.singleSection || (scopeSkills.length === 1 ? scopeSkills[0] : null);

  if (partial) {
    const skills = ALL_SKILLS.filter(
      (skill) => scopeSkills.includes(skill) || attempt.rawScores?.[skill] != null
    );

    return (
      <span
        className="inline-flex flex-wrap items-center justify-end gap-x-2 gap-y-1 text-sm tabular-nums"
        aria-label={t("partialPracticeResult")}
      >
        <span className="rounded-md bg-brand-subtle px-2 py-0.5 text-xs font-semibold text-brand-subtle-fg">
          {isSingle && singleSkillName
            ? t("scoreSummary.singleSection", {
                skill: ALL_SKILLS.includes(singleSkillName as MockPracticeSkill)
                  ? t(`skills.${singleSkillName}`)
                  : singleSkillName,
              })
            : t("scoreSummary.sectionPractice")}
        </span>

        {skills.length === 0 ? (
          <span className="text-fg-muted">{t("awaitingGrade")}</span>
        ) : (
          skills.map((skill) => {
            const raw = attempt.rawScores?.[skill];
            const historicalRaw = attempt.status === "completed" && raw != null && raw.max > 0;
            return (
              <span key={skill} className="text-fg-muted">
                {t(`skills.${skill}`)}:{" "}
                <strong className="font-semibold text-brand">
                  {historicalRaw ? `${raw.score} /${raw.max}` : t("awaitingGrade")}
                </strong>
              </span>
            );
          })
        )}
      </span>
    );
  }

  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
      <span className="rounded-md bg-info/10 px-2 py-0.5 text-xs font-semibold text-info">
        {t("scoreSummary.fullMock")}
      </span>
      {attempt.examType === "sat" || attempt.gradingSystem === "sat" ? (
        (() => {
          const sat = extractSatScores(attempt);
          const total = sat?.totalScore ?? attempt.overallScore;
          return (
            <span className="font-semibold text-brand tabular-nums">
              {total != null ? `${total}/1600` : t("awaitingGrade")}
            </span>
          );
        })()
      ) : attempt.examType === "multilevel" ? (
        <span className="font-semibold text-brand tabular-nums">
          {attempt.overallScore != null ? `${attempt.overallScore}/75` : attempt.cefrLevel ? "" : "—"}
          {attempt.cefrLevel ? `${attempt.overallScore != null ? " · " : ""}${multilevelLevelText(attempt.cefrLevel, t("levelBelowB1"))}` : ""}
        </span>
      ) : (
        <span className="font-semibold text-brand tabular-nums">
          {attempt.overallBand != null
            ? `${t("overallBand")}: ${attempt.overallBand.toFixed(1)}`
            : t("awaitingGrade")}
        </span>
      )}
    </span>
  );
}
