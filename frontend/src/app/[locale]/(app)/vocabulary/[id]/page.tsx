"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { ArrowLeft, Ear, FileText, Gamepad2, Layers, Sparkles } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { VocabularyQuizRunner } from "@/components/vocabulary/VocabularyQuizRunner";
import { VocabStudyEngine } from "@/components/vocabulary/VocabStudyEngine";
import type { VocabStudyMode } from "@/components/vocabulary/vocab-types";

type QuizModeType =
  | "mixed" | "eng_uzb" | "uzb_eng" | "spelling"
  | "smart_mix" | "listen_choose" | "listen_type" | "fill_blank" | "context_meaning" | "synonym";
type NewType = "listen_choose" | "listen_type" | "fill_blank" | "context_meaning" | "synonym";

export default function VocabularyDetailPage() {
  const t = useTranslations("vocabulary");
  const tc = useTranslations("vocabulary.catalog");
  const tm = useTranslations("vocabulary.mode");
  const tStudy = useTranslations("vocabulary.study");
  const tq = useTranslations("vocabQuiz");
  const params = useParams();
  const setId = params.id as string;

  // The set's own title, level and size from the server; nothing is shown until (or unless) it loads.
  const setQ = useQuery({
    queryKey: ["vocabulary-set", setId],
    queryFn: () =>
      api.get<{
        title: string;
        level: string;
        wordCount: number;
        masterySummary?: {
          mastered: number;
          due: number;
          weak: number;
          total: number;
          masteredPercent: number;
        };
        questionTypes?: Partial<Record<NewType, number>>;
      }>(`/v1/vocabulary/sets/${setId}`),
    enabled: !!setId,
  });

  const [mode, setMode] = React.useState<QuizModeType>("mixed");
  const [isQuizStarted, setIsQuizStarted] = React.useState(false);
  const [activeStudyMode, setActiveStudyMode] = React.useState<VocabStudyMode | null>(null);

  const counts = setQ.data?.questionTypes;
  const available = (type: NewType) => (counts ? (counts[type] ?? 0) : undefined);
  const MODES: Array<{ id: QuizModeType; label: string; desc: string; count?: number }> = [
    { id: "mixed", label: tm("mixed"), desc: tm("mixedDesc") },
    { id: "eng_uzb", label: tm("engUzb"), desc: tm("engUzbDesc") },
    { id: "uzb_eng", label: tm("uzbEng"), desc: tm("uzbEngDesc") },
    { id: "spelling", label: tm("spelling"), desc: tm("spellingDesc") },
    { id: "smart_mix", label: tm("smartMix"), desc: tm("smartMixDesc") },
    { id: "listen_choose", label: tm("listenChoose"), desc: tm("listenChooseDesc"), count: available("listen_choose") },
    { id: "listen_type", label: tm("listenType"), desc: tm("listenTypeDesc"), count: available("listen_type") },
    { id: "fill_blank", label: tm("fillBlank"), desc: tm("fillBlankDesc"), count: available("fill_blank") },
    { id: "context_meaning", label: tm("contextMeaning"), desc: tm("contextMeaningDesc"), count: available("context_meaning") },
    { id: "synonym", label: tm("synonym"), desc: tm("synonymDesc"), count: available("synonym") },
  ];

  if (activeStudyMode) {
    return (
      <div className="mx-auto max-w-3xl px-2 py-2 sm:py-4">
        <VocabStudyEngine
          initialMode={activeStudyMode}
          queueType="deck"
          setId={setId}
          onComplete={() => {
            void setQ.refetch();
          }}
          onExit={() => {
            setActiveStudyMode(null);
            void setQ.refetch();
          }}
        />
      </div>
    );
  }

  if (isQuizStarted) {
    return (
      <div className="mx-auto max-w-2xl px-2 py-2 sm:py-3">
        <VocabularyQuizRunner
          setId={setId}
          mode={mode}
          onExit={() => setIsQuizStarted(false)}
        />
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-6 py-4">
      {/* Back button */}
      <div>
        <Link href="/vocabulary">
          <Button variant="ghost" size="sm" className="text-fg-muted hover:text-fg">
            <ArrowLeft className="mr-2 h-4 w-4" />
            {t("backToCatalog")}
          </Button>
        </Link>
      </div>

      {/* Active-Recall 4-Mode Studio Launcher */}
      <section className="rounded-card border border-brand/30 bg-surface p-5 sm:p-6 space-y-4">
        <div className="space-y-1">
          <h2 className="text-base font-bold text-fg flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-brand" aria-hidden />
            <span>{tStudy("activeRecallTitle")}</span>
          </h2>
          <p className="text-xs text-fg-muted">{tStudy("activeRecallSubtitle")}</p>
        </div>

        {setQ.data?.masterySummary && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-fg-muted">
              <span>
                {tc("deckMastery", {
                  percent: Math.round(setQ.data.masterySummary.masteredPercent),
                  mastered: setQ.data.masterySummary.mastered,
                  total: setQ.data.masterySummary.total,
                })}
              </span>
              <span className="font-mono font-semibold text-fg">
                {Math.round(setQ.data.masterySummary.masteredPercent)}%
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-bg-subtle">
              <div
                className="h-full rounded-full bg-brand transition-all duration-base"
                style={{ width: `${Math.min(100, setQ.data.masterySummary.masteredPercent)}%` }}
              />
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <Button
            type="button"
            onClick={() => setActiveStudyMode("flashcard")}
            data-testid="detail-launch-flashcard"
            className="min-h-11 bg-brand text-brand-fg hover:bg-brand-hover"
          >
            <Layers className="mr-1.5 h-4 w-4 shrink-0" />
            <span className="truncate">{tStudy("modeFlashcard")}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => setActiveStudyMode("cloze")}
            data-testid="detail-launch-cloze"
            className="min-h-11"
          >
            <FileText className="mr-1.5 h-4 w-4 shrink-0 text-brand" />
            <span className="truncate">{tStudy("modeCloze")}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => setActiveStudyMode("listening_spelling")}
            data-testid="detail-launch-listening"
            className="min-h-11"
          >
            <Ear className="mr-1.5 h-4 w-4 shrink-0 text-brand" />
            <span className="truncate">{tStudy("modeListening")}</span>
          </Button>
          <Link href={`/vocabulary/runner?setId=${encodeURIComponent(setId)}`}>
            <Button type="button" variant="outline" className="min-h-11 w-full">
              <Gamepad2 className="mr-1.5 h-4 w-4 shrink-0 text-brand" />
              <span className="truncate">{tStudy("modeRunner")}</span>
            </Button>
          </Link>
        </div>
      </section>

      {/* Mode Selection Header (Classic & Exam 3.0 Quiz Modes) */}
      <div className="rounded-card border border-border bg-surface p-6 md:p-8 shadow-xl space-y-6">
        <div className="text-center space-y-2">
          <div className="inline-flex p-3 rounded-full bg-brand/10 border border-brand/20 text-brand-subtle-fg mb-2">
            <Sparkles className="h-8 w-8" />
          </div>
          {setQ.data && (
            <div className="flex flex-wrap items-center justify-center gap-2">
              <span className="text-lg font-bold text-fg">{setQ.data.title}</span>
              {setQ.data.level && <Badge variant="brand" className="text-xs">{setQ.data.level}</Badge>}
              <span className="text-sm text-fg-muted">{t("words", { count: setQ.data.wordCount })}</span>
            </div>
          )}
          <h1 className="text-2xl sm:text-3xl font-extrabold text-fg">
            {tm("title")}
          </h1>
          <p className="text-sm text-fg-muted max-w-md mx-auto">
            {tq("pointsRule")}
          </p>
        </div>

        {/* Mode cards */}
        <div role="radiogroup" aria-label={tm("title")} className="space-y-3">
          {MODES.map((m) => {
            const isSelected = mode === m.id;
            const unavailable = m.count === 0;
            return (
              <button
                key={m.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                disabled={unavailable}
                onClick={() => setMode(m.id)}
                className={`w-full rounded-card border p-4 text-left transition-all duration-200 flex items-center justify-between gap-4 disabled:cursor-not-allowed disabled:opacity-50 ${
                  isSelected
                    ? "border-brand bg-brand/10 shadow-md ring-1 ring-brand"
                    : "border-border bg-surface hover:bg-bg-subtle/50 hover:border-border"
                }`}
              >
                <div className="space-y-1">
                  <div className="font-semibold text-fg text-sm flex items-center gap-2">
                    <span>{m.label}</span>
                    {isSelected && (
                      <Badge className="bg-brand text-brand-fg text-[10px] h-4 px-1.5">
                        {tm("selected")}
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs text-fg-muted">{m.desc}</p>
                  {m.count !== undefined && (
                    <p className="text-[11px] text-fg-subtle">
                      {unavailable ? tm("typeUnavailable") : tm("typeWords", { count: m.count })}
                    </p>
                  )}
                </div>
                <div
                  className={`h-5 w-5 rounded-full border flex items-center justify-center shrink-0 ${
                    isSelected ? "border-brand bg-brand text-brand-fg" : "border-border-strong"
                  }`}
                >
                  {isSelected && <div className="h-2 w-2 rounded-full bg-surface" />}
                </div>
              </button>
            );
          })}
        </div>

        {/* Start CTA + Direct Subway Vocab Runner CTA */}
        <div className="flex flex-col sm:flex-row gap-3">
          <Button
            type="button"
            onClick={() => setIsQuizStarted(true)}
            className="flex-1 bg-brand hover:bg-brand-hover text-brand-fg h-12 text-base font-semibold shadow-lg"
          >
            {tm("start")}
          </Button>
          <Link href={`/vocabulary/runner?setId=${encodeURIComponent(setId)}`} className="sm:w-auto">
            <Button type="button" variant="outline" className="w-full h-12 text-sm font-semibold">
              <Gamepad2 className="mr-2 h-4 w-4 text-brand" />
              {tc("detailPlayRunner")}
            </Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
