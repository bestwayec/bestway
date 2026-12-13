"use client";

import * as React from "react";
import { AlertTriangle, BookOpenText, Calculator, CheckCircle2, Clock, Headphones, Mic, PenLine, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useUpdateMockSection } from "@/hooks/use-mock";
import { ApiError } from "@/lib/api-client";
import {
  displayTotalMinutes,
  IELTS_STANDARD_MINUTES,
  isIeltsType,
  isStandardIeltsTiming,
  sectionDisplayMinutes,
  validateListeningScheduleFit,
} from "@/lib/mock-timing";
import type { MockExamDetail, MockSkill } from "@/lib/types";
import { tx, type Selection } from "./types";

const SKILL_ICON: Record<MockSkill, typeof Headphones> = {
  listening: Headphones,
  reading: BookOpenText,
  writing: PenLine,
  speaking: Mic,
  rw_module_1: BookOpenText,
  rw_module_2: BookOpenText,
  math_module_1: Calculator,
  math_module_2: Calculator,
};

/**
 * Exam Builder Timing System 2.0 (BESTWAY CBT 3.2):
 * Authoritative overview of per-skill timing modes, durations, policies, validation state,
 * timed subtotal (150 min for standard IELTS L+R+W), and one-click "Restore standard IELTS timing".
 */
export function ExamTimingPanel({
  examId,
  detail,
  onSelect,
}: {
  examId: string;
  detail: MockExamDetail;
  onSelect: (s: Selection) => void;
}) {
  const t = useTranslations("examBuilder");
  const tc = useTranslations("common");
  const updateSection = useUpdateMockSection(examId);
  const [restoring, setRestoring] = React.useState(false);

  const isIelts = isIeltsType(detail.type);
  const isMultilevel = detail.type === "multilevel";
  const standardIelts = isStandardIeltsTiming(detail.sections, detail.type);
  const totalMin = displayTotalMinutes(detail.sections, detail.type);

  const hasListeningError = detail.sections.some(
    (s) => s.skill === "listening" && Boolean(validateListeningScheduleFit(s, detail.type)),
  );

  async function restoreStandardIelts() {
    if (!isIelts || restoring) return;
    setRestoring(true);
    try {
      for (const sec of detail.sections) {
        const expected = IELTS_STANDARD_MINUTES[sec.skill];
        if ((sec.durationMinutes ?? null) !== expected) {
          await updateSection.mutateAsync({
            sectionId: sec.id,
            input: { durationMinutes: expected },
          });
        }
      }
      toast.success(tx(t, "timingRestored", "Standard IELTS timing restored (30 / 60 / 60 min; Speaking untimed overall)."));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : tc("unknownError"));
    } finally {
      setRestoring(false);
    }
  }

  if (detail.sections.length === 0) return null;

  return (
    <Card className="min-w-0" data-testid="exam-timing-panel">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <Clock className="size-4 text-brand" aria-hidden />
            {tx(t, "timingTitle", "Examination timing configuration")}
          </CardTitle>
          <Badge variant={hasListeningError ? "danger" : standardIelts ? "success" : "info"}>
            {isMultilevel
              ? tx(t, "timingModeMultilevel", "Multilevel specification")
              : standardIelts
                ? tx(t, "timingModeStandardIelts", "Standard IELTS")
                : tx(t, "timingModeCustom", "Custom timed")}
          </Badge>
          {totalMin != null && (
            <Badge variant="neutral" data-testid="timing-subtotal-badge">
              {tx(t, "timingSubtotal", "Timed subtotal")}: {totalMin} min
              {isIelts ? ` (${tx(t, "timingExcludesSpeaking", "L+R+W")})` : ""}
            </Badge>
          )}
        </div>
        {isIelts && !standardIelts && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="restore-standard-timing"
            loading={restoring}
            onClick={() => void restoreStandardIelts()}
          >
            <RotateCcw className="mr-1.5 size-3.5" aria-hidden />
            {tx(t, "restoreStandardTiming", "Restore standard IELTS timing")}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="grid gap-2 md:grid-cols-2">
          {detail.sections.map((sec) => {
            const Icon = SKILL_ICON[sec.skill];
            const displayMin = sectionDisplayMinutes(sec, detail.type);
            const fitError = sec.skill === "listening" ? validateListeningScheduleFit(sec, detail.type) : null;
            const unitLabel =
              sec.skill === "reading"
                ? `${sec.groups.length} ${tx(t, "timingPassages", "passage(s)")}`
                : sec.skill === "writing"
                  ? `${sec.groups.length} ${tx(t, "timingTasks", "task(s)")}`
                  : `${sec.groups.length} ${tx(t, "timingParts", "part(s)")}`;

            const policyHint =
              sec.skill === "listening"
                ? isIelts
                  ? sec.durationMinutes == null
                    ? tx(t, "timingPolicyListeningAuto", "Audio-derived + 2 min review · once-only playback")
                    : tx(t, "timingPolicyListeningStd", "One section timer across all parts · once-only playback")
                  : tx(t, "timingPolicyListeningMulti", "Fixed 45 min · 2 plays per part")
                : sec.skill === "reading"
                  ? tx(t, "timingPolicyReading", "Shared timer across all passages")
                  : sec.skill === "writing"
                    ? isIelts
                      ? tx(t, "timingPolicyWritingIelts", "Shared 60 min · Task 1 (20 min) & Task 2 (40 min) recommended")
                      : tx(t, "timingPolicyWritingMulti", "Fixed 60 min shared across writing tasks")
                    : isIelts
                      ? tx(t, "timingPolicySpeakingIelts", "No mandatory overall timer · task-level recording limits apply")
                      : tx(t, "timingPolicySpeakingMulti", "Fixed 30 min · 8 guided recording positions");

            return (
              <button
                key={sec.id}
                type="button"
                data-testid={`timing-row-${sec.skill}`}
                onClick={() => onSelect({ kind: "section", sectionId: sec.id })}
                className="flex w-full items-start gap-2.5 rounded-field border border-border bg-bg-subtle/60 p-3 text-left transition hover:border-brand/50 hover:bg-surface-hover"
              >
                <Icon className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-sm font-semibold capitalize text-fg">{sec.skill}</span>
                    <span className="text-xs font-bold tabular-nums text-fg">
                      {displayMin != null
                        ? `${displayMin} min`
                        : tx(t, "timingNoOverallTimer", "No overall timer")}
                    </span>
                  </div>
                  <p className="text-[11px] text-fg-muted">
                    {unitLabel} · {policyHint}
                  </p>
                  {fitError ? (
                    <p className="mt-1 flex items-start gap-1 text-[11px] font-medium text-danger">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                      <span>{fitError}</span>
                    </p>
                  ) : (
                    <p className="mt-0.5 flex items-center gap-1 text-[11px] text-success">
                      <CheckCircle2 className="size-3 shrink-0" aria-hidden />
                      <span>{tx(t, "timingValid", "Valid")}</span>
                    </p>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
