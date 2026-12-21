"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Award,
  CheckCircle2,
  Ear,
  FileText,
  Flame,
  Gamepad2,
  Gauge,
  HelpCircle,
  Keyboard,
  Layers,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Volume2,
  XCircle,
} from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Link } from "@/i18n/navigation";
import {
  buildClozeOptions,
  buildClozePrompt,
  gradeSpelling,
  highlightWordInSentence,
  normalizeVocabText,
  type SpellingGradeResult,
} from "@/lib/vocab-grading";
import { isSpeechSupported, speakWord, stopSpeech, type SpeechAccent } from "@/lib/vocab-speech";
import type {
  RichVocabWord,
  SrsQueueResponse,
  SrsQueueType,
  SrsRating,
  SrsReviewResult,
  VocabStudyMode,
} from "./vocab-types";

export interface VocabStudyEngineProps {
  initialMode?: VocabStudyMode;
  queueType?: SrsQueueType;
  setId?: string;
  track?: string;
  initialItems?: RichVocabWord[];
  initialDistractors?: string[];
  currentStreak?: number;
  onComplete?: () => void;
  onExit?: () => void;
}

interface PendingReviewOp {
  wordId: string;
  rating: SrsRating;
}

const RATINGS: ReadonlyArray<{
  id: SrsRating;
  keyHint: string;
  labelKey: string;
  toneClass: string;
}> = [
  {
    id: "again",
    keyHint: "1",
    labelKey: "rateAgain",
    toneClass: "border-danger-border bg-danger-bg text-danger hover:bg-danger/15",
  },
  {
    id: "hard",
    keyHint: "2",
    labelKey: "rateHard",
    toneClass: "border-warning-border bg-warning-bg text-warning hover:bg-warning/15",
  },
  {
    id: "good",
    keyHint: "3",
    labelKey: "rateGood",
    toneClass: "border-brand/40 bg-brand-subtle text-brand-subtle-fg hover:bg-brand/15",
  },
  {
    id: "easy",
    keyHint: "4",
    labelKey: "rateEasy",
    toneClass: "border-success-border bg-success-bg text-success hover:bg-success/15",
  },
];

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable;
}

export function VocabStudyEngine({
  initialMode = "flashcard",
  queueType = "due",
  setId,
  track,
  initialItems,
  initialDistractors,
  currentStreak = 0,
  onComplete,
  onExit,
}: VocabStudyEngineProps) {
  const ts = useTranslations("vocabulary.study");
  const tSrs = useTranslations("vocabulary.srs");

  const [mode, setMode] = React.useState<VocabStudyMode>(initialMode);
  const [items, setItems] = React.useState<RichVocabWord[]>(initialItems ?? []);
  const [distractors, setDistractors] = React.useState<string[]>(initialDistractors ?? []);
  const [isLoading, setIsLoading] = React.useState(!initialItems);
  const [loadError, setLoadError] = React.useState<string | null>(null);

  // Active card & session tracking
  const [index, setIndex] = React.useState(0);
  const [isFlipped, setIsFlipped] = React.useState(false);
  const [isFinished, setIsFinished] = React.useState(false);

  // Audio controls
  const [accent, setAccent] = React.useState<SpeechAccent>("en-GB");
  const [slowSpeed, setSlowSpeed] = React.useState(false);
  const [speechAvailable, setSpeechAvailable] = React.useState(true);

  // Cloze state
  const [clozeInputMode, setClozeInputMode] = React.useState<"pick" | "type">("pick");
  const [clozeAnswer, setClozeAnswer] = React.useState("");
  const [clozeSelectedOption, setClozeSelectedOption] = React.useState<string | null>(null);
  const [clozeSubmitted, setClozeSubmitted] = React.useState(false);
  const [clozeCorrect, setClozeCorrect] = React.useState<boolean | null>(null);

  // Listening & Spelling state
  const [spellingInput, setSpellingInput] = React.useState("");
  const [spellingGrade, setSpellingGrade] = React.useState<SpellingGradeResult | null>(null);
  const [showSpellingHint, setShowSpellingHint] = React.useState(false);

  // Session summary metrics
  const [reviewedCount, setReviewedCount] = React.useState(0);
  const [correctCount, setCorrectCount] = React.useState(0);
  const [xpEarned, setXpEarned] = React.useState(0);
  const [missedWords, setMissedWords] = React.useState<RichVocabWord[]>([]);
  const [newlyMasteredWords, setNewlyMasteredWords] = React.useState<RichVocabWord[]>([]);

  // Optimistic background sync & safe retry queue
  const [inFlightSyncs, setInFlightSyncs] = React.useState(0);
  const [failedOps, setFailedOps] = React.useState<PendingReviewOp[]>([]);

  React.useEffect(() => {
    setSpeechAvailable(isSpeechSupported());
    return () => stopSpeech();
  }, []);

  const loadQueue = React.useCallback(async () => {
    if (initialItems) return;
    setIsLoading(true);
    setLoadError(null);
    try {
      const params = new URLSearchParams();
      params.set("queue", setId ? (queueType === "weak" ? "weak" : "deck") : queueType);
      params.set("limit", "25");
      if (setId) params.set("setId", setId);
      if (track && track !== "all" && track !== "saved") params.set("track", track);
      const res = await api.get<SrsQueueResponse>(`/v1/vocabulary/srs/queue?${params.toString()}`);
      setItems(res.items ?? []);
      setDistractors(res.distractorPool?.english ?? []);
      setIndex(0);
      setIsFlipped(false);
      setIsFinished(false);
    } catch {
      setLoadError(ts("loadError"));
    } finally {
      setIsLoading(false);
    }
  }, [initialItems, queueType, setId, track, ts]);

  React.useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  const currentCard = items[index] ?? null;
  const targetWord = currentCard ? (currentCard.word || currentCard.english || "") : "";
  const translationUz = currentCard ? (currentCard.translationUz || currentCard.uzbek || "") : "";
  const definitionEn = currentCard ? (currentCard.definitionEn || currentCard.definition || "") : "";
  const phonetic = currentCard ? (currentCard.phonetic || currentCard.pronunciation || "") : "";
  const exampleSentence = currentCard ? (currentCard.exampleSentence || currentCard.contextSentence || "") : "";
  const collocations = currentCard?.collocations ?? [];
  const synonyms = currentCard?.synonyms ?? [];

  const resetCardInteraction = React.useCallback(() => {
    setIsFlipped(false);
    setClozeAnswer("");
    setClozeSelectedOption(null);
    setClozeSubmitted(false);
    setClozeCorrect(null);
    setSpellingInput("");
    setSpellingGrade(null);
    setShowSpellingHint(false);
  }, []);

  const handlePlayAudio = React.useCallback(
    (overrideSlow?: boolean, overrideAccent?: SpeechAccent) => {
      if (!targetWord) return;
      const spoke = speakWord(targetWord, {
        accent: overrideAccent ?? accent,
        slow: overrideSlow ?? slowSpeed,
        audioUrl: currentCard?.audioUrl ?? null,
      });
      if (!spoke && !isSpeechSupported()) {
        setSpeechAvailable(false);
      }
    },
    [accent, currentCard?.audioUrl, slowSpeed, targetWord],
  );

  // Auto-play audio when entering a Listening & Spelling card
  React.useEffect(() => {
    if (mode === "listening_spelling" && currentCard && !isFinished && !isLoading) {
      handlePlayAudio();
    }
  }, [mode, currentCard, isFinished, isLoading, handlePlayAudio]);

  // Background optimistic sync with retry capture
  const syncReviewInBackground = React.useCallback(
    (card: RichVocabWord, rating: SrsRating) => {
      setInFlightSyncs((n) => n + 1);
      api
        .post<SrsReviewResult>("/v1/vocabulary/srs/review", {
          wordId: card.wordId || card.id,
          rating,
          mode,
        })
        .then((res) => {
          if (res?.newlyMastered) {
            setNewlyMasteredWords((prev) =>
              prev.some((w) => w.id === card.id) ? prev : [...prev, card],
            );
            setXpEarned((xp) => xp + 5);
          }
        })
        .catch(() => {
          setFailedOps((prev) => [...prev, { wordId: card.wordId || card.id, rating }]);
        })
        .finally(() => {
          setInFlightSyncs((n) => Math.max(0, n - 1));
        });
    },
    [mode],
  );

  const retryFailedSyncs = React.useCallback(async () => {
    if (failedOps.length === 0) return;
    const opsToRetry = [...failedOps];
    setFailedOps([]);
    setInFlightSyncs((n) => n + 1);
    try {
      await api.post("/v1/vocabulary/srs/review", { reviews: opsToRetry });
    } catch {
      setFailedOps((prev) => [...opsToRetry, ...prev]);
    } finally {
      setInFlightSyncs((n) => Math.max(0, n - 1));
    }
  }, [failedOps]);

  const recordOutcome = React.useCallback(
    (card: RichVocabWord, rating: SrsRating) => {
      const isCorrect = rating !== "again";
      setReviewedCount((c) => c + 1);
      if (isCorrect) {
        setCorrectCount((c) => c + 1);
        setXpEarned((xp) => xp + 2);
      } else {
        setXpEarned((xp) => xp + 1);
        setMissedWords((prev) => (prev.some((w) => w.id === card.id) ? prev : [...prev, card]));
      }
      syncReviewInBackground(card, rating);
    },
    [syncReviewInBackground],
  );

  const advanceCard = React.useCallback(() => {
    stopSpeech();
    if (index + 1 >= items.length) {
      setIsFinished(true);
      onComplete?.();
    } else {
      setIndex((i) => i + 1);
      resetCardInteraction();
    }
  }, [index, items.length, onComplete, resetCardInteraction]);

  const handleFlashcardRate = React.useCallback(
    (rating: SrsRating) => {
      if (!currentCard) return;
      recordOutcome(currentCard, rating);
      advanceCard();
    },
    [advanceCard, currentCard, recordOutcome],
  );

  // Context Cloze data & handlers
  const clozePrompt = React.useMemo(
    () => buildClozePrompt(targetWord, exampleSentence),
    [exampleSentence, targetWord],
  );

  const clozeOptions = React.useMemo(() => {
    if (!currentCard || !targetWord) return [];
    const pool = [...distractors, ...items.map((i) => i.word || i.english || "")];
    return buildClozeOptions(targetWord, pool, `${currentCard.id}-${index}`, 4);
  }, [currentCard, distractors, index, items, targetWord]);

  const handleClozePick = React.useCallback(
    (option: string) => {
      if (!currentCard || clozeSubmitted) return;
      const isRight = normalizeVocabText(option) === normalizeVocabText(targetWord);
      setClozeSelectedOption(option);
      setClozeSubmitted(true);
      setClozeCorrect(isRight);
      recordOutcome(currentCard, isRight ? "good" : "again");
    },
    [clozeSubmitted, currentCard, recordOutcome, targetWord],
  );

  const handleClozeTypeSubmit = React.useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      if (!currentCard || clozeSubmitted || !clozeAnswer.trim()) return;
      const isRight = normalizeVocabText(clozeAnswer) === normalizeVocabText(targetWord);
      setClozeSubmitted(true);
      setClozeCorrect(isRight);
      recordOutcome(currentCard, isRight ? "good" : "again");
    },
    [clozeAnswer, clozeSubmitted, currentCard, recordOutcome, targetWord],
  );

  // Listening & Spelling handler
  const handleSpellingSubmit = React.useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      if (!currentCard || spellingGrade || !spellingInput.trim()) return;
      const result = gradeSpelling(spellingInput, targetWord);
      setSpellingGrade(result);
      recordOutcome(currentCard, result.status === "exact" ? "good" : "again");
    },
    [currentCard, recordOutcome, spellingGrade, spellingInput, targetWord],
  );

  const handleRetryMissedWords = React.useCallback(() => {
    if (missedWords.length === 0) return;
    setItems([...missedWords]);
    setIndex(0);
    setIsFinished(false);
    setReviewedCount(0);
    setCorrectCount(0);
    setXpEarned(0);
    setMissedWords([]);
    setNewlyMasteredWords([]);
    resetCardInteraction();
  }, [missedWords, resetCardInteraction]);

  const handleRestartSession = React.useCallback(() => {
    setIndex(0);
    setIsFinished(false);
    setReviewedCount(0);
    setCorrectCount(0);
    setXpEarned(0);
    setMissedWords([]);
    setNewlyMasteredWords([]);
    resetCardInteraction();
    if (!initialItems) {
      void loadQueue();
    }
  }, [initialItems, loadQueue, resetCardInteraction]);

  // Global desktop keyboard shortcuts: Space flip, 1/2/3/4 rate, R replay audio, Enter advance
  React.useEffect(() => {
    if (isLoading || isFinished || !currentCard) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const typing = isTypingTarget(event.target);

      if (mode === "flashcard" && !typing) {
        if (event.code === "Space" || event.key === " ") {
          event.preventDefault();
          setIsFlipped((prev) => !prev);
          return;
        }
        if (isFlipped && ["1", "2", "3", "4"].includes(event.key)) {
          event.preventDefault();
          const ratingMap: Record<string, SrsRating> = {
            "1": "again",
            "2": "hard",
            "3": "good",
            "4": "easy",
          };
          handleFlashcardRate(ratingMap[event.key]);
          return;
        }
      }

      if (!typing && (event.key === "r" || event.key === "R")) {
        event.preventDefault();
        handlePlayAudio();
        return;
      }

      if (event.key === "Enter") {
        if (mode === "cloze" && clozeSubmitted) {
          event.preventDefault();
          advanceCard();
        } else if (mode === "listening_spelling" && spellingGrade) {
          event.preventDefault();
          advanceCard();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    advanceCard,
    clozeSubmitted,
    currentCard,
    handleFlashcardRate,
    handlePlayAudio,
    isFinished,
    isFlipped,
    isLoading,
    mode,
    spellingGrade,
  ]);

  const runnerHref = setId
    ? `/vocabulary/runner?setId=${encodeURIComponent(setId)}`
    : queueType === "weak"
      ? "/vocabulary/runner?mode=missed"
      : "/vocabulary/runner";

  const queueTitleKey =
    queueType === "weak"
      ? "queueWeak"
      : queueType === "deck"
        ? "queueDeck"
        : queueType === "all"
          ? "queueAll"
          : "queueDue";

  const masteryLabel = (state: RichVocabWord["masteryState"]) => {
    if (state === "mastered") return tSrs("mastered");
    if (state === "review") return tSrs("stateReview");
    if (state === "learning") return tSrs("learning");
    return tSrs("stateNew");
  };

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-card border border-border bg-surface py-16 text-fg-muted">
        <RefreshCw className="h-8 w-8 animate-spin text-brand" />
        <p className="text-sm font-medium">{ts("loadingQueue")}</p>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="space-y-4 rounded-card border border-danger-border bg-danger-bg p-6 text-center">
        <AlertCircle className="mx-auto h-8 w-8 text-danger" />
        <p className="text-sm font-medium text-danger">{loadError}</p>
        <div className="flex justify-center gap-2">
          <Button type="button" variant="outline" onClick={() => void loadQueue()}>
            <RefreshCw className="mr-2 h-4 w-4" />
            {ts("studyAgain")}
          </Button>
          {onExit && (
            <Button type="button" variant="ghost" onClick={onExit}>
              {ts("exit")}
            </Button>
          )}
        </div>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="space-y-4 rounded-card border border-dashed border-border bg-surface p-10 text-center">
        <CheckCircle2 className="mx-auto h-12 w-12 text-brand" />
        <h2 className="text-lg font-bold text-fg">{ts("emptyQueueTitle")}</h2>
        <p className="mx-auto max-w-md text-sm text-fg-muted">{ts("emptyQueueBody")}</p>
        <div className="flex flex-wrap justify-center gap-2 pt-2">
          {onExit ? (
            <Button type="button" variant="outline" onClick={onExit}>
              <ArrowLeft className="mr-2 h-4 w-4" />
              {ts("backToHub")}
            </Button>
          ) : (
            <Link href="/vocabulary">
              <Button variant="outline">
                <ArrowLeft className="mr-2 h-4 w-4" />
                {ts("backToHub")}
              </Button>
            </Link>
          )}
        </div>
      </div>
    );
  }

  // End-of-session summary card
  if (isFinished) {
    const accuracyPct = reviewedCount > 0 ? Math.round((correctCount / reviewedCount) * 100) : 0;
    return (
      <section
        className="space-y-6 rounded-card border border-border bg-surface p-6 sm:p-8"
        data-testid="study-session-summary"
      >
        <div className="text-center space-y-2">
          <div className="mx-auto inline-flex rounded-full border border-brand/30 bg-brand-subtle p-3 text-brand-subtle-fg">
            <Award className="h-8 w-8" />
          </div>
          <h2 className="text-2xl font-bold text-fg">{ts("summaryTitle")}</h2>
          <p className="text-sm text-fg-muted">{ts("summarySubtitle")}</p>
        </div>

        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-card border border-border bg-bg-subtle p-4 text-center">
            <dt className="text-xs font-medium text-fg-muted">{ts("summaryAccuracy")}</dt>
            <dd className="mt-1 text-2xl font-bold tabular-nums text-brand" data-testid="summary-accuracy">
              {accuracyPct}%
            </dd>
          </div>
          <div className="rounded-card border border-border bg-bg-subtle p-4 text-center">
            <dt className="text-xs font-medium text-fg-muted">{ts("summaryXp")}</dt>
            <dd className="mt-1 text-2xl font-bold tabular-nums text-fg" data-testid="summary-xp">
              +{xpEarned}
            </dd>
          </div>
          <div className="rounded-card border border-border bg-bg-subtle p-4 text-center">
            <dt className="text-xs font-medium text-fg-muted">{ts("summaryNewlyMastered")}</dt>
            <dd className="mt-1 text-2xl font-bold tabular-nums text-success" data-testid="summary-mastered">
              {newlyMasteredWords.length}
            </dd>
          </div>
          <div className="rounded-card border border-border bg-bg-subtle p-4 text-center">
            <dt className="text-xs font-medium text-fg-muted">{ts("summaryStreak")}</dt>
            <dd className="mt-1 flex items-center justify-center gap-1 text-2xl font-bold tabular-nums text-fg">
              <Flame className="h-5 w-5 text-warning" aria-hidden />
              <span>{Math.max(1, currentStreak)}</span>
            </dd>
          </div>
        </dl>

        {failedOps.length > 0 && (
          <div className="flex items-center justify-between gap-3 rounded-card border border-warning-border bg-warning-bg px-4 py-3 text-xs text-warning">
            <span>{ts("syncRetry")}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => void retryFailedSyncs()}>
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              {ts("syncRetry")}
            </Button>
          </div>
        )}

        {missedWords.length === 0 ? (
          <div className="rounded-card border border-success-border bg-success-bg p-4 text-center text-sm font-medium text-success">
            {ts("summaryAllClean")}
          </div>
        ) : (
          <div className="space-y-2.5 rounded-card border border-border bg-bg-subtle p-4">
            <h3 className="text-sm font-semibold text-fg">
              {ts("summaryMissedTitle", { count: missedWords.length })}
            </h3>
            <ul className="divide-y divide-border">
              {missedWords.map((w) => (
                <li key={w.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span className="font-semibold text-fg">{w.word || w.english}</span>
                  <span className="text-fg-muted">{w.translationUz || w.uzbek}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-center">
          {missedWords.length > 0 && (
            <Button
              type="button"
              onClick={handleRetryMissedWords}
              data-testid="retry-missed-words-btn"
              className="min-h-11 bg-brand font-semibold text-brand-fg hover:bg-brand-hover"
            >
              <RotateCcw className="mr-2 h-4 w-4" />
              {ts("retryMissed")}
            </Button>
          )}
          <Button type="button" variant="outline" onClick={handleRestartSession} className="min-h-11">
            <Sparkles className="mr-2 h-4 w-4" />
            {ts("studyAgain")}
          </Button>
          {onExit ? (
            <Button type="button" variant="ghost" onClick={onExit} className="min-h-11">
              <ArrowLeft className="mr-2 h-4 w-4" />
              {ts("backToHub")}
            </Button>
          ) : (
            <Link href="/vocabulary">
              <Button variant="ghost" className="min-h-11 w-full sm:w-auto">
                <ArrowLeft className="mr-2 h-4 w-4" />
                {ts("backToHub")}
              </Button>
            </Link>
          )}
        </div>
      </section>
    );
  }

  const progressPct = Math.round(((index + 1) / Math.max(1, items.length)) * 100);
  const intervals = currentCard?.srs?.intervalPreviews ?? {
    again: "10m",
    hard: "12h",
    good: "1d",
    easy: "4d",
  };

  return (
    <div className="space-y-5" data-testid="vocab-study-engine">
      {/* Top Header + Mode Switcher */}
      <div className="space-y-3 rounded-card border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {onExit && (
              <Button type="button" variant="ghost" size="sm" onClick={onExit} className="text-fg-muted hover:text-fg">
                <ArrowLeft className="mr-1.5 h-4 w-4" />
                {ts("exit")}
              </Button>
            )}
            <Badge variant="neutral" className="text-xs font-semibold">
              {ts(queueTitleKey)}
            </Badge>
            <span className="text-xs font-medium tabular-nums text-fg-muted" data-testid="study-progress-label">
              {ts("progress", { current: index + 1, total: items.length })}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {inFlightSyncs > 0 && (
              <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
                <RefreshCw className="h-3 w-3 animate-spin" />
                {ts("syncPending", { count: inFlightSyncs })}
              </span>
            )}
            {failedOps.length > 0 && (
              <button
                type="button"
                onClick={() => void retryFailedSyncs()}
                data-testid="sync-retry-btn"
                className="inline-flex items-center gap-1 rounded-control border border-warning-border bg-warning-bg px-2.5 py-1 text-xs font-semibold text-warning"
              >
                <RefreshCw className="h-3 w-3" />
                {ts("syncRetry")}
              </button>
            )}
          </div>
        </div>

        {/* Progress Bar */}
        <div className="h-2 w-full overflow-hidden rounded-full bg-bg-subtle">
          <div
            className="h-full rounded-full bg-brand transition-all duration-base"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {/* 4 Active-Recall Study Mode Switcher */}
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label={ts("activeRecallTitle")}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "flashcard"}
            data-testid="study-mode-flashcard"
            onClick={() => {
              setMode("flashcard");
              resetCardInteraction();
            }}
            className={`inline-flex min-h-10 items-center gap-1.5 rounded-control px-3 text-xs font-semibold transition-colors ${
              mode === "flashcard"
                ? "bg-brand text-brand-fg"
                : "bg-bg-subtle text-fg-muted hover:text-fg"
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            <span>{ts("modeFlashcard")}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={mode === "cloze"}
            data-testid="study-mode-cloze"
            onClick={() => {
              setMode("cloze");
              resetCardInteraction();
            }}
            className={`inline-flex min-h-10 items-center gap-1.5 rounded-control px-3 text-xs font-semibold transition-colors ${
              mode === "cloze"
                ? "bg-brand text-brand-fg"
                : "bg-bg-subtle text-fg-muted hover:text-fg"
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            <span>{ts("modeCloze")}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={mode === "listening_spelling"}
            data-testid="study-mode-listening"
            onClick={() => {
              setMode("listening_spelling");
              resetCardInteraction();
            }}
            className={`inline-flex min-h-10 items-center gap-1.5 rounded-control px-3 text-xs font-semibold transition-colors ${
              mode === "listening_spelling"
                ? "bg-brand text-brand-fg"
                : "bg-bg-subtle text-fg-muted hover:text-fg"
            }`}
          >
            <Ear className="h-3.5 w-3.5" />
            <span>{ts("modeListening")}</span>
          </button>

          <Link
            href={runnerHref}
            data-testid="study-mode-runner-link"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-control border border-border bg-bg-subtle px-3 text-xs font-semibold text-fg-muted transition-colors hover:border-brand/40 hover:text-fg"
          >
            <Gamepad2 className="h-3.5 w-3.5 text-brand" />
            <span>{ts("modeRunner")}</span>
          </Link>
        </div>
      </div>

      {/* MODE 1: FLASHCARD (SM-2 SRS) */}
      {mode === "flashcard" && currentCard && (
        <div className="space-y-4">
          <div
            data-testid="vocab-flashcard"
            className="rounded-card border border-border bg-surface p-6 sm:p-8 shadow-sm transition-colors"
          >
            {/* Card meta row */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-border/60">
              <div className="flex flex-wrap items-center gap-1.5">
                {currentCard.level && (
                  <Badge className="bg-brand/10 text-brand-subtle-fg border border-brand/20 text-xs font-mono">
                    {currentCard.level}
                  </Badge>
                )}
                {currentCard.partOfSpeech && (
                  <Badge variant="neutral" className="text-xs italic">
                    {currentCard.partOfSpeech}
                  </Badge>
                )}
                <Badge
                  variant={currentCard.masteryState === "mastered" ? "success" : "warning"}
                  className="text-xs"
                >
                  {masteryLabel(currentCard.masteryState)}
                </Badge>
              </div>

              {/* Pronunciation controls */}
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const nextAccent: SpeechAccent = accent === "en-GB" ? "en-US" : "en-GB";
                    setAccent(nextAccent);
                    handlePlayAudio(undefined, nextAccent);
                  }}
                  data-testid="flashcard-accent-toggle"
                  className="min-h-9 rounded-control border border-border bg-bg-subtle px-2.5 text-xs font-semibold text-fg-muted hover:text-fg"
                >
                  {accent === "en-GB" ? ts("accentUk") : ts("accentUs")}
                </button>
                <button
                  type="button"
                  onClick={() => handlePlayAudio()}
                  data-testid="flashcard-audio-btn"
                  aria-label={ts("pronounce")}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-control border border-brand/30 bg-brand-subtle px-3 text-xs font-semibold text-brand-subtle-fg hover:bg-brand/15"
                >
                  <Volume2 className="h-4 w-4" />
                  <span>{ts("pronounce")}</span>
                </button>
              </div>
            </div>

            {/* Front side */}
            <div
              role="button"
              tabIndex={0}
              onClick={() => setIsFlipped((prev) => !prev)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  setIsFlipped((prev) => !prev);
                }
              }}
              className="cursor-pointer py-8 text-center space-y-2 focus-visible:outline-2 focus-visible:outline-brand rounded-control"
            >
              <h2 className="text-3xl sm:text-4xl font-bold tracking-tight text-fg" data-testid="flashcard-word">
                {targetWord}
              </h2>
              {phonetic && (
                <p className="font-mono text-base text-fg-muted" data-testid="flashcard-ipa">
                  {phonetic}
                </p>
              )}
              {!isFlipped && (
                <p className="pt-2 text-xs text-fg-subtle">{ts("tapToFlip")}</p>
              )}
            </div>

            {!speechAvailable && (
              <p className="mb-4 rounded-control border border-border bg-bg-subtle px-3 py-2 text-center text-xs text-fg-muted">
                {ts("speechUnavailable")}
              </p>
            )}

            {/* Reveal CTA or Back Details */}
            {!isFlipped ? (
              <div className="pt-2 text-center">
                <Button
                  type="button"
                  onClick={() => setIsFlipped(true)}
                  data-testid="flashcard-flip-btn"
                  className="min-h-11 w-full sm:w-auto sm:min-w-[200px] bg-brand font-semibold text-brand-fg hover:bg-brand-hover"
                >
                  {ts("flipCard")}
                </Button>
              </div>
            ) : (
              <div className="space-y-4 border-t border-border pt-5" data-testid="flashcard-back">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-control border border-border bg-bg-subtle p-3.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-fg-muted">
                      {ts("uzbekTranslation")}
                    </p>
                    <p className="mt-1 text-lg font-bold text-fg" data-testid="flashcard-translation">
                      {translationUz}
                    </p>
                  </div>
                  {definitionEn && (
                    <div className="rounded-control border border-border bg-bg-subtle p-3.5">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-fg-muted">
                        {ts("englishDefinition")}
                      </p>
                      <p className="mt-1 text-sm text-fg leading-relaxed">{definitionEn}</p>
                    </div>
                  )}
                </div>

                {exampleSentence && (
                  <div className="rounded-control border border-border bg-bg-subtle/60 p-3.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-fg-muted">
                      {ts("exampleSentence")}
                    </p>
                    <p className="mt-1 text-sm text-fg leading-relaxed">
                      {highlightWordInSentence(exampleSentence, targetWord).map((seg, idx) =>
                        seg.highlighted ? (
                          <mark
                            key={idx}
                            className="rounded px-1 font-semibold bg-brand-subtle text-brand-subtle-fg"
                          >
                            {seg.text}
                          </mark>
                        ) : (
                          <React.Fragment key={idx}>{seg.text}</React.Fragment>
                        ),
                      )}
                    </p>
                  </div>
                )}

                {(collocations.length > 0 || synonyms.length > 0) && (
                  <div className="flex flex-wrap gap-4">
                    {collocations.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-fg-muted">
                          {ts("collocations")}
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {collocations.map((col) => (
                            <Badge key={col} variant="neutral" className="text-xs">
                              {col}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    )}
                    {synonyms.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-fg-muted">
                          {ts("synonyms")}
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {synonyms.map((syn) => (
                            <Badge key={syn} variant="neutral" className="text-xs">
                              {syn}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* SM-2 Rating Buttons */}
                <div className="space-y-2 pt-2">
                  <p className="text-center text-xs font-medium text-fg-muted">{ts("ratePrompt")}</p>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {RATINGS.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        data-testid={`rate-${r.id}`}
                        onClick={() => handleFlashcardRate(r.id)}
                        className={`flex min-h-14 flex-col items-center justify-center rounded-control border px-3 py-2 text-center font-semibold transition-colors cursor-pointer ${r.toneClass}`}
                      >
                        <span className="flex items-center gap-1.5 text-sm">
                          <span>{ts(r.labelKey)}</span>
                          <kbd className="hidden sm:inline-block rounded border border-current/25 px-1 text-[10px] font-mono opacity-75">
                            {r.keyHint}
                          </kbd>
                        </span>
                        <span className="mt-0.5 text-[11px] font-mono opacity-85" data-testid={`interval-${r.id}`}>
                          {intervals[r.id]}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          <p className="hidden sm:flex items-center justify-center gap-1.5 text-xs text-fg-muted">
            <Keyboard className="h-3.5 w-3.5" aria-hidden />
            <span>{ts("shortcutLegend")}</span>
          </p>
        </div>
      )}

      {/* MODE 2: CONTEXT CLOZE */}
      {mode === "cloze" && currentCard && (
        <div className="space-y-5 rounded-card border border-border bg-surface p-6 sm:p-8" data-testid="vocab-cloze-card">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
              {clozePrompt.hasBlank ? ts("clozeInstruction") : ts("clozeFallbackPrompt")}
            </p>
            <div className="inline-flex rounded-control border border-border bg-bg-subtle p-0.5">
              <button
                type="button"
                data-testid="cloze-mode-pick"
                onClick={() => setClozeInputMode("pick")}
                className={`rounded-field px-3 py-1 text-xs font-semibold transition-colors ${
                  clozeInputMode === "pick" ? "bg-brand text-brand-fg" : "text-fg-muted hover:text-fg"
                }`}
              >
                {ts("clozePickMode")}
              </button>
              <button
                type="button"
                data-testid="cloze-mode-type"
                onClick={() => setClozeInputMode("type")}
                className={`rounded-field px-3 py-1 text-xs font-semibold transition-colors ${
                  clozeInputMode === "type" ? "bg-brand text-brand-fg" : "text-fg-muted hover:text-fg"
                }`}
              >
                {ts("clozeTypeMode")}
              </button>
            </div>
          </div>

          {/* Prompt box */}
          <div className="rounded-card border border-border bg-bg-subtle p-5 text-center space-y-2">
            {clozePrompt.hasBlank ? (
              <p className="text-lg sm:text-xl font-medium text-fg leading-relaxed" data-testid="cloze-sentence">
                {clozePrompt.before}
                <span className="mx-1 inline-block min-w-[96px] border-b-2 border-brand px-2 font-bold text-brand">
                  {clozeSubmitted ? targetWord : "_____"}
                </span>
                {clozePrompt.after}
              </p>
            ) : (
              <p className="text-lg sm:text-xl font-semibold text-fg" data-testid="cloze-sentence">
                {definitionEn || translationUz}
              </p>
            )}
            <p className="text-xs text-fg-muted">
              {translationUz}
              {currentCard.partOfSpeech ? ` · ${currentCard.partOfSpeech}` : ""}
            </p>
          </div>

          {/* Pick or Type controls */}
          {clozeInputMode === "pick" ? (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {clozeOptions.map((opt, idx) => {
                const isTarget = normalizeVocabText(opt) === normalizeVocabText(targetWord);
                const isSelected = clozeSelectedOption === opt;
                let styleClass = "border-border bg-surface text-fg hover:border-brand/50 hover:bg-bg-subtle";
                if (clozeSubmitted) {
                  if (isTarget) {
                    styleClass = "border-success-border bg-success-bg text-success font-bold";
                  } else if (isSelected) {
                    styleClass = "border-danger-border bg-danger-bg text-danger font-semibold";
                  } else {
                    styleClass = "border-border bg-surface text-fg-muted opacity-60";
                  }
                }
                return (
                  <button
                    key={`${opt}-${idx}`}
                    type="button"
                    disabled={clozeSubmitted}
                    data-testid={`cloze-option-${idx}`}
                    onClick={() => handleClozePick(opt)}
                    className={`min-h-12 rounded-control border px-4 py-3 text-left text-sm font-medium transition-colors cursor-pointer disabled:cursor-default ${styleClass}`}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>
          ) : (
            <form onSubmit={handleClozeTypeSubmit} className="flex flex-col gap-2.5 sm:flex-row">
              <Input
                value={clozeAnswer}
                onChange={(e) => setClozeAnswer(e.target.value)}
                disabled={clozeSubmitted}
                placeholder={ts("clozeTypePlaceholder")}
                data-testid="cloze-type-input"
                className="min-h-11 flex-1 bg-surface text-base"
                autoComplete="off"
                spellCheck={false}
              />
              {!clozeSubmitted && (
                <Button
                  type="submit"
                  disabled={!clozeAnswer.trim()}
                  data-testid="cloze-check-btn"
                  className="min-h-11 bg-brand font-semibold text-brand-fg hover:bg-brand-hover"
                >
                  {ts("checkAnswer")}
                </Button>
              )}
            </form>
          )}

          {/* Instant Feedback & Explanation */}
          {clozeSubmitted && (
            <div
              data-testid={clozeCorrect ? "cloze-feedback-correct" : "cloze-feedback-wrong"}
              className={`space-y-3 rounded-card border p-4 ${
                clozeCorrect
                  ? "border-success-border bg-success-bg text-success"
                  : "border-danger-border bg-danger-bg text-danger"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-bold text-sm">
                  {clozeCorrect ? <CheckCircle2 className="h-5 w-5" /> : <XCircle className="h-5 w-5" />}
                  <span>
                    {clozeCorrect ? ts("feedbackCorrect") : `${ts("feedbackWrong")} ${targetWord}`}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handlePlayAudio()}
                  className="inline-flex items-center gap-1 rounded-control border border-current/25 px-2.5 py-1 text-xs font-semibold"
                >
                  <Volume2 className="h-3.5 w-3.5" />
                  <span>{ts("replayAudio")}</span>
                </button>
              </div>
              <div className="text-xs text-fg space-y-1">
                <p>
                  <span className="font-semibold">{targetWord}</span>
                  {phonetic ? ` ${phonetic}` : ""} — {translationUz}
                </p>
                {definitionEn && <p className="text-fg-muted">{definitionEn}</p>}
              </div>
              <Button
                type="button"
                onClick={advanceCard}
                data-testid="study-next-btn"
                className="min-h-11 w-full bg-brand font-semibold text-brand-fg hover:bg-brand-hover sm:w-auto"
              >
                <span>{index + 1 >= items.length ? ts("finishSession") : ts("nextCard")}</span>
                <ArrowRight className="ml-2 h-4 w-4" />
              </Button>
            </div>
          )}
        </div>
      )}

      {/* MODE 3: LISTENING & SPELLING */}
      {mode === "listening_spelling" && currentCard && (
        <div className="space-y-5 rounded-card border border-border bg-surface p-6 sm:p-8" data-testid="vocab-listening-card">
          <div className="text-center space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
              {ts("listeningInstruction")}
            </p>
            {currentCard.partOfSpeech && (
              <Badge variant="neutral" className="text-xs italic">
                {currentCard.partOfSpeech}
              </Badge>
            )}
          </div>

          {/* Audio Player Bar */}
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <Button
              type="button"
              onClick={() => handlePlayAudio()}
              data-testid="listening-play-btn"
              className="min-h-12 bg-brand px-6 font-semibold text-brand-fg hover:bg-brand-hover"
            >
              <Volume2 className="mr-2 h-5 w-5" />
              <span>{ts("playWord")}</span>
              <kbd className="ml-2 hidden sm:inline-block rounded border border-brand-fg/30 px-1.5 text-[10px] font-mono">
                R
              </kbd>
            </Button>

            <Button
              type="button"
              variant="outline"
              onClick={() => {
                const nextSlow = !slowSpeed;
                setSlowSpeed(nextSlow);
                handlePlayAudio(nextSlow);
              }}
              data-testid="listening-slow-toggle"
              className={`min-h-12 ${slowSpeed ? "border-brand bg-brand-subtle text-brand-subtle-fg" : ""}`}
            >
              <Gauge className="mr-1.5 h-4 w-4" />
              <span>{slowSpeed ? ts("slowSpeed") : ts("normalSpeed")}</span>
            </Button>

            <Button
              type="button"
              variant="outline"
              onClick={() => {
                const nextAccent: SpeechAccent = accent === "en-GB" ? "en-US" : "en-GB";
                setAccent(nextAccent);
                handlePlayAudio(undefined, nextAccent);
              }}
              data-testid="listening-accent-toggle"
              className="min-h-12 font-mono text-xs"
            >
              {accent === "en-GB" ? ts("accentUk") : ts("accentUs")}
            </Button>
          </div>

          {!speechAvailable && (
            <div className="rounded-control border border-warning-border bg-warning-bg p-3 text-center text-xs text-warning">
              <p>{ts("speechUnavailable")}</p>
              <p className="mt-1 font-semibold text-fg">
                {translationUz} {phonetic ? `· ${phonetic}` : ""}
              </p>
            </div>
          )}

          {/* Meaning & Optional First-Letter Hint */}
          <div className="flex flex-col items-center gap-1.5 text-center">
            <p className="text-sm font-medium text-fg-muted">{translationUz}</p>
            {!spellingGrade && !showSpellingHint && targetWord && (
              <button
                type="button"
                onClick={() => setShowSpellingHint(true)}
                data-testid="listening-hint-btn"
                className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"
              >
                <HelpCircle className="h-3.5 w-3.5" />
                <span>{ts("showHint")}</span>
              </button>
            )}
            {showSpellingHint && targetWord && (
              <p className="font-mono text-xs text-brand" data-testid="listening-hint-text">
                {ts("hintLabel", { letter: targetWord[0].toUpperCase(), length: targetWord.length })}
              </p>
            )}
          </div>

          {/* Spelling Input Form */}
          <form onSubmit={handleSpellingSubmit} className="flex flex-col gap-2.5 sm:flex-row">
            <Input
              value={spellingInput}
              onChange={(e) => setSpellingInput(e.target.value)}
              disabled={Boolean(spellingGrade)}
              placeholder={ts("listeningPlaceholder")}
              data-testid="listening-input"
              className="min-h-12 flex-1 bg-surface text-base font-mono"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
            {!spellingGrade && (
              <Button
                type="submit"
                disabled={!spellingInput.trim()}
                data-testid="listening-check-btn"
                className="min-h-12 bg-brand font-semibold text-brand-fg hover:bg-brand-hover"
              >
                {ts("checkAnswer")}
              </Button>
            )}
          </form>

          {/* Exact / Near-Miss / Wrong Spelling Feedback */}
          {spellingGrade && (
            <div
              data-testid={`spelling-feedback-${spellingGrade.status}`}
              className={`space-y-3 rounded-card border p-4 ${
                spellingGrade.status === "exact"
                  ? "border-success-border bg-success-bg text-success"
                  : spellingGrade.status === "near_miss"
                    ? "border-warning-border bg-warning-bg text-warning"
                    : "border-danger-border bg-danger-bg text-danger"
              }`}
            >
              <div className="flex items-center gap-2 text-sm font-bold">
                {spellingGrade.status === "exact" ? (
                  <CheckCircle2 className="h-5 w-5" />
                ) : spellingGrade.status === "near_miss" ? (
                  <AlertCircle className="h-5 w-5" />
                ) : (
                  <XCircle className="h-5 w-5" />
                )}
                <span>
                  {spellingGrade.status === "exact"
                    ? ts("feedbackCorrect")
                    : spellingGrade.status === "near_miss"
                      ? `${ts("feedbackNearMiss")} ${targetWord}`
                      : `${ts("feedbackWrong")} ${targetWord}`}
                </span>
              </div>
              <div className="text-xs text-fg space-y-1">
                <p>
                  <span className="font-mono font-bold">{targetWord}</span>
                  {phonetic ? ` ${phonetic}` : ""} — {translationUz}
                </p>
                {exampleSentence && <p className="text-fg-muted">{exampleSentence}</p>}
              </div>
              <Button
                type="button"
                onClick={advanceCard}
                data-testid="study-next-btn"
                className="min-h-11 w-full bg-brand font-semibold text-brand-fg hover:bg-brand-hover sm:w-auto"
              >
                <span>{index + 1 >= items.length ? ts("finishSession") : ts("nextCard")}</span>
                <ArrowRight className="ml-2 h-4 w-4" />
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
