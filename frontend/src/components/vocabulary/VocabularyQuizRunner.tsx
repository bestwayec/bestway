"use client";

import * as React from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Flame,
  HelpCircle,
  Info,
  Maximize2,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trophy,
  X,
  XCircle,
} from "lucide-react";
import { api } from "@/lib/api-client";
import { useTranslations } from "next-intl";
import { PronounceButton, PronunciationSettingsBar } from "@/lib/pronunciation/react";
import {
  LISTENING_TYPES,
  TYPED_TYPES,
  buildMaskedHintFromWord,
  isSpoilerFreeAutoPlay,
  normalizeTypedAnswer,
  speakableText,
  splitTranslationAndDefinition,
  type QuizQuestionType,
} from "./question-types";
export {
  LISTENING_TYPES,
  TYPED_TYPES,
  buildMaskedHintFromWord,
  isSpoilerFreeAutoPlay,
  normalizeTypedAnswer,
  speakableText,
  splitTranslationAndDefinition,
  type QuizQuestionType,
} from "./question-types";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/feedback";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";

import type { StandaloneVocabularyQuiz, VocabularySession, VocabularyReview } from "@/lib/group-contract.generated";

export interface QuizQuestion {
  id: string;
  wordId: string;
  prompt: string;
  type: QuizQuestionType;
  options: string[];
  contextSentence?: string | null;
  partOfSpeech?: string | null;
  firstLetter?: string;
  /** Progressive spelling pattern (first letter + blank slots), never reveals full word. */
  maskedHint?: string | null;
  /** Listening types: the word the learner hears (never displayed). */
  speak?: string | null;
  /** Teacher-provided pronunciation audio, preferred over the speech engine. */
  audioUrl?: string | null;
  /** IPA, only where it does not reveal a listening answer. */
  pronunciation?: string | null;
  /** Only populated during local missed-words retry drill (from previous wrongAnswers). */
  expectedAnswer?: string | null;
  /** Original Uzbek meaning for missed-word retry review. */
  uzbekMeaning?: string | null;
}

export interface QuizResult {
  attemptId?: string;
  score: number;
  totalWords: number;
  percentage: number;
  pointsAwarded: number;
  /** Points this result earns by the rule, and points this set already paid (server-provided). */
  pointsEarned?: number;
  pointsAlreadyAwarded?: number;
  mode: string;
  bestStreak?: number;
  isMissedRetry?: boolean;
  violationCount?: number;
  violationBreakdown?: Record<string, number>;
  wrongAnswers: Array<{
    wordId: string;
    english: string;
    uzbek: string;
    userAnswer?: string;
    correctAnswer?: string;
  }>;
}

export interface VocabularyQuizRunnerProps {
  setId?: string;
  assignmentId?: string;
  isSrs?: boolean;
  mode?: "mixed" | "smart_mix" | QuizQuestionType;
  onFinish?: (result: QuizResult) => void;
  onExit?: () => void;
}

const OPTION_LETTERS = ["A", "B", "C", "D", "E", "F"] as const;

const TYPE_LABEL: Record<QuizQuestionType, string> = {
  eng_uzb: "ENG → UZB",
  uzb_eng: "UZB → ENG",
  spelling: "SPELLING",
  listen_choose: "LISTEN → UZB",
  listen_type: "LISTEN → TYPE",
  fill_blank: "FILL THE GAP",
  context_meaning: "IN CONTEXT",
  synonym: "SYNONYM",
};

export function VocabularyQuizRunner({
  setId,
  assignmentId,
  isSrs = false,
  mode = "mixed",
  onFinish,
  onExit,
}: VocabularyQuizRunnerProps) {
  const t = useTranslations("vocabQuiz");
  const tp = useTranslations("pronunciation");

  const [sessionId, setSessionId] = React.useState<string>();
  const [questions, setQuestions] = React.useState<QuizQuestion[]>([]);
  const [quizTitle, setQuizTitle] = React.useState<string>("");
  const [currentIndex, setCurrentIndex] = React.useState(0);
  const [answers, setAnswers] = React.useState<
    Array<{ wordId: string; answer: string; type: string }>
  >([]);
  const [selectedOption, setSelectedOption] = React.useState<string | null>(null);
  const [spellingText, setSpellingText] = React.useState<string>("");
  const [isAnswered, setIsAnswered] = React.useState(false);
  const [isCorrectCurrent, setIsCorrectCurrent] = React.useState<boolean | null>(null);
  const [shakeFeedback, setShakeFeedback] = React.useState(false);
  const [hintLevel, setHintLevel] = React.useState<0 | 1 | 2>(0);

  // Local missed-words retry drill state
  const [isMissedRetry, setIsMissedRetry] = React.useState(false);
  const [localCorrectCount, setLocalCorrectCount] = React.useState(0);
  const [currentStreak, setCurrentStreak] = React.useState(0);
  const [bestStreak, setBestStreak] = React.useState(0);
  const [localWrongAnswers, setLocalWrongAnswers] = React.useState<QuizResult["wrongAnswers"]>([]);

  // Compact popovers
  const [audioPopoverOpen, setAudioPopoverOpen] = React.useState(false);
  const [pointsTooltipOpen, setPointsTooltipOpen] = React.useState(false);
  const audioPopoverRef = React.useRef<HTMLDivElement | null>(null);
  const spellingInputRef = React.useRef<HTMLInputElement | null>(null);
  const advanceTimerRef = React.useRef<number | null>(null);
  const pendingAdvanceRef = React.useRef<(() => void) | null>(null);

  const [isLoading, setIsLoading] = React.useState(true);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [quizResult, setQuizResult] = React.useState<QuizResult | null>(null);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  // Browsers block audio until the learner interacts: automatic two-play pronunciation starts
  // only after the first tap/key press; before that the speaker button is the explicit start.
  const [interacted, setInteracted] = React.useState(false);

  // Assigned Vocabulary Homework Anti-Cheat state (active ONLY when assignmentId is set)
  const [hwViolations, setHwViolations] = React.useState<Array<{ event: string; at: string; questionIndex: number }>>([]);
  const [hwIsFullscreen, setHwIsFullscreen] = React.useState(false);
  const hwViolationsRef = React.useRef<Array<{ event: string; at: string; questionIndex: number }>>([]);
  const hwLastEventAtRef = React.useRef<Record<string, number>>({});
  const hwWasFullscreenRef = React.useRef(false);
  const currentIndexRef = React.useRef(0);
  const sessionIdRef = React.useRef<string | undefined>(undefined);
  React.useEffect(() => {
    currentIndexRef.current = currentIndex;
    sessionIdRef.current = sessionId;
  }, [currentIndex, sessionId]);

  const isHomeworkProctored =
    Boolean(assignmentId) &&
    !isLoading &&
    !errorMsg &&
    !quizResult &&
    !isMissedRetry &&
    questions.length > 0;

  const recordHomeworkViolation = React.useCallback(
    (eventType: string) => {
      if (!assignmentId) return;
      const nowMs = Date.now();
      const bucket = eventType === "tab_switch" || eventType === "window_blur" ? "focus_leave" : eventType;
      const prevMs = hwLastEventAtRef.current[bucket] ?? 0;
      if (nowMs - prevMs < 500) return;
      hwLastEventAtRef.current[bucket] = nowMs;

      const entry = {
        event: eventType,
        at: new Date(nowMs).toISOString(),
        questionIndex: currentIndexRef.current,
      };
      hwViolationsRef.current = [...hwViolationsRef.current, entry].slice(-100);
      setHwViolations(hwViolationsRef.current);

      void api
        .post(
          `/student/assignments/${encodeURIComponent(assignmentId)}/vocabulary/violation`,
          {
            sessionId: sessionIdRef.current,
            event: eventType,
            questionIndex: entry.questionIndex,
            observedAt: entry.at,
          },
          { keepalive: true },
        )
        .catch(() => {});
    },
    [assignmentId],
  );

  const blockHomeworkClipboard = React.useCallback(
    (e: React.ClipboardEvent | React.MouseEvent | React.DragEvent) => {
      if (!isHomeworkProctored) return;
      e.preventDefault();
      const mapped =
        e.type === "contextmenu"
          ? "contextmenu_blocked"
          : e.type === "paste"
            ? "paste_blocked"
            : e.type === "cut"
              ? "cut_blocked"
              : "copy_blocked";
      recordHomeworkViolation(mapped);
    },
    [isHomeworkProctored, recordHomeworkViolation],
  );

  const requestHomeworkFullscreen = React.useCallback(async () => {
    try {
      const el = document.documentElement as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void> | void;
      };
      if (el.requestFullscreen) {
        await el.requestFullscreen();
      } else if (el.webkitRequestFullscreen) {
        await el.webkitRequestFullscreen();
      }
      hwWasFullscreenRef.current = true;
      setHwIsFullscreen(true);
    } catch {
      // Browser declined fullscreen; tab-switch/blur/clipboard protection remains active
    }
  }, []);

  React.useEffect(() => {
    if (!isHomeworkProctored || typeof window === "undefined") return;

    const getFs = () =>
      Boolean(
        document.fullscreenElement ||
          (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement,
      );
    const initialFs = getFs();
    hwWasFullscreenRef.current = initialFs;
    setHwIsFullscreen(initialFs);

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        recordHomeworkViolation("tab_switch");
      }
    };
    const onBlur = () => {
      if (document.visibilityState === "hidden") return;
      recordHomeworkViolation("window_blur");
    };
    const onFullscreenChange = () => {
      const nowFs = getFs();
      setHwIsFullscreen(nowFs);
      if (nowFs) {
        hwWasFullscreenRef.current = true;
      } else if (hwWasFullscreenRef.current) {
        recordHomeworkViolation("fullscreen_exit");
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("blur", onBlur);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    document.addEventListener("webkitfullscreenchange", onFullscreenChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", onFullscreenChange);
    };
  }, [isHomeworkProctored, recordHomeworkViolation]);

  const clearPendingAdvance = React.useCallback(() => {
    if (advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
    pendingAdvanceRef.current = null;
  }, []);

  React.useEffect(() => () => clearPendingAdvance(), [clearPendingAdvance]);

  // Close audio settings popover on outside click
  React.useEffect(() => {
    if (!audioPopoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (audioPopoverRef.current && !audioPopoverRef.current.contains(e.target as Node)) {
        setAudioPopoverOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [audioPopoverOpen]);

  const tRef = React.useRef(t);
  React.useEffect(() => {
    tRef.current = t;
  }, [t]);

  // Fetch Quiz Questions. Only the latest load may set the questions: an
  // earlier response arriving later (remount, React StrictMode) used to replace
  // the questions under a student who had already answered, so the answer was
  // scored against another word.
  const loadSeq = React.useRef(0);
  const retryAnswers = React.useRef<typeof answers | null>(null);
  const loadQuiz = React.useCallback(async () => {
    const seq = ++loadSeq.current;
    clearPendingAdvance();
    setIsLoading(true);
    setErrorMsg(null);
    setIsMissedRetry(false);
    setLocalCorrectCount(0);
    setCurrentStreak(0);
    setBestStreak(0);
    setLocalWrongAnswers([]);
    hwViolationsRef.current = [];
    hwLastEventAtRef.current = {};
    setHwViolations([]);
    try {
      let completed: QuizResult | null = null;
      if (assignmentId) {
        const res = await api.post<
          VocabularySession & {
            violations?: { event?: string; at?: string; questionIndex?: number }[];
            violationCount?: number;
          }
        >(`/student/assignments/${encodeURIComponent(assignmentId)}/vocabulary`, { mode });
        if (seq !== loadSeq.current) return;
        setSessionId(res.sessionId);
        setQuestions(res.questions);
        setQuizTitle(tRef.current("defaultTitle"));
        if (Array.isArray(res.violations) && res.violations.length > 0) {
          const restored = res.violations
            .filter(
              (v): v is { event: string; at?: string; questionIndex?: number } =>
                typeof v?.event === "string" && v.event.trim().length > 0,
            )
            .map((v) => ({
              event: v.event,
              at: typeof v.at === "string" ? v.at : new Date().toISOString(),
              questionIndex: typeof v.questionIndex === "number" ? v.questionIndex : 0,
            }));
          hwViolationsRef.current = restored;
          setHwViolations(restored);
        }
        completed = res.result;
      } else if (isSrs) {
        const res = await api.get<VocabularyReview>("/v1/vocabulary/srs/quiz");
        if (seq !== loadSeq.current) return;
        setSessionId(res.sessionId);
        setQuestions(res.questions || []);
        // The server title is always Uzbek ("Zaif So'zlar Banki ..."); the SRS quiz has a fixed, translated name.
        setQuizTitle(tRef.current("srsBank"));
      } else if (setId) {
        const res = await api.get<StandaloneVocabularyQuiz>(`/v1/vocabulary/sets/${setId}/quiz?mode=${mode}&session=explicit`);
        if (seq !== loadSeq.current) return;
        setQuestions(res.questions || []);
        setSessionId(res.sessionId);
        setQuizTitle(res.setTitle || tRef.current("defaultTitle"));
      }
      setCurrentIndex(0);
      setAnswers([]);
      setSelectedOption(null);
      setSpellingText("");
      setIsAnswered(false);
      setIsCorrectCurrent(null);
      setShakeFeedback(false);
      setHintLevel(0);
      retryAnswers.current = null;
      setQuizResult(completed);
    } catch (err: unknown) {
      if (seq !== loadSeq.current) return;
      const msg = err instanceof Error ? err.message : tRef.current("loadFailed");
      setErrorMsg(msg || tRef.current("loadFailed"));
    } finally {
      if (seq === loadSeq.current) setIsLoading(false);
    }
  }, [setId, assignmentId, isSrs, mode, clearPendingAdvance]);

  React.useEffect(() => {
    loadQuiz();
    // A newer load (or unmount) makes this one stale.
    return () => { loadSeq.current += 1; };
  }, [loadQuiz]);

  const currentQ = questions[currentIndex];
  const typed = currentQ ? TYPED_TYPES.has(currentQ.type) : false;

  // Auto-focus spelling input on every typed question transition
  React.useEffect(() => {
    if (!typed || isLoading || quizResult || isAnswered) return;
    const id = window.requestAnimationFrame(() => {
      spellingInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(id);
  }, [typed, currentIndex, isLoading, quizResult, isAnswered]);

  const submitAttempt = React.useCallback(async (finalAnswers: typeof answers) => {
    setIsSubmitting(true);
    setErrorMsg(null);
    retryAnswers.current = finalAnswers;
    try {
      let result: QuizResult;
      if (assignmentId || isSrs) {
        const path = assignmentId
          ? `/student/assignments/${encodeURIComponent(assignmentId)}/vocabulary/submit`
          : "/v1/vocabulary/srs/submit";
        result = await api.post<QuizResult>(path, {
          sessionId,
          answers: finalAnswers.map(({ wordId, answer }) => ({ wordId, answer })),
          ...(assignmentId && hwViolationsRef.current.length > 0
            ? { violations: hwViolationsRef.current }
            : {}),
        });
      } else {
        result = await api.post<QuizResult>(`/v1/vocabulary/sets/${setId}/submit`, {
          sessionId,
          mode,
          answers: finalAnswers,
        });
      }
      retryAnswers.current = null;
      setQuizResult(result);
      if (onFinish) {
        onFinish(result);
      }
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr?.status === 409) retryAnswers.current = null;
      setErrorMsg(apiErr?.message || t("saveFailed"));
    } finally {
      setIsSubmitting(false);
    }
  }, [assignmentId, isSrs, sessionId, setId, mode, onFinish, t]);

  const advanceNextQuestion = React.useCallback(
    (
      accumulatedAnswers: typeof answers,
      localStats?: { correct: number; wrong: QuizResult["wrongAnswers"]; maxStreak: number },
    ) => {
      clearPendingAdvance();
      if (currentIndex + 1 < questions.length) {
        setCurrentIndex((prev) => prev + 1);
        setSelectedOption(null);
        setSpellingText("");
        setIsAnswered(false);
        setIsCorrectCurrent(null);
        setShakeFeedback(false);
        setHintLevel(0);
      } else if (isMissedRetry && localStats) {
        const total = questions.length;
        const pct = total > 0 ? Math.round((localStats.correct / total) * 100) : 100;
        setQuizResult({
          score: localStats.correct,
          totalWords: total,
          percentage: pct,
          pointsAwarded: 0,
          mode: "spelling",
          bestStreak: localStats.maxStreak,
          isMissedRetry: true,
          wrongAnswers: localStats.wrong,
        });
      } else {
        void submitAttempt(accumulatedAnswers);
      }
    },
    [clearPendingAdvance, currentIndex, questions.length, isMissedRetry, submitAttempt],
  );

  const scheduleAdvance = React.useCallback(
    (
      nextAnswers: typeof answers,
      delayMs: number,
      localStats?: { correct: number; wrong: QuizResult["wrongAnswers"]; maxStreak: number },
    ) => {
      clearPendingAdvance();
      const go = () => advanceNextQuestion(nextAnswers, localStats);
      pendingAdvanceRef.current = go;
      advanceTimerRef.current = window.setTimeout(go, delayMs);
    },
    [clearPendingAdvance, advanceNextQuestion],
  );

  const handleSelectOption = React.useCallback(
    (opt: string) => {
      if (isAnswered || !currentQ) return;
      setInteracted(true);
      setSelectedOption(opt);
      setIsAnswered(true);

      const nextAnswers = [
        ...answers,
        { wordId: currentQ.wordId, answer: opt, type: currentQ.type },
      ];
      setAnswers(nextAnswers);

      let localStats: { correct: number; wrong: QuizResult["wrongAnswers"]; maxStreak: number } | undefined;
      let delay = 450;
      if (isMissedRetry && currentQ.expectedAnswer) {
        const ok = normalizeTypedAnswer(opt) === normalizeTypedAnswer(currentQ.expectedAnswer);
        setIsCorrectCurrent(ok);
        if (!ok) setShakeFeedback(true);
        const nextCorrect = localCorrectCount + (ok ? 1 : 0);
        const nextStreak = ok ? currentStreak + 1 : 0;
        const nextBest = Math.max(bestStreak, nextStreak);
        const nextWrong = ok
          ? localWrongAnswers
          : [
              ...localWrongAnswers,
              {
                wordId: currentQ.wordId,
                english: currentQ.expectedAnswer,
                uzbek: currentQ.uzbekMeaning ?? currentQ.prompt,
                userAnswer: opt,
                correctAnswer: currentQ.expectedAnswer,
              },
            ];
        setLocalCorrectCount(nextCorrect);
        setCurrentStreak(nextStreak);
        setBestStreak(nextBest);
        setLocalWrongAnswers(nextWrong);
        localStats = { correct: nextCorrect, wrong: nextWrong, maxStreak: nextBest };
        delay = ok ? 550 : 1200;
      }

      scheduleAdvance(nextAnswers, delay, localStats);
    },
    [isAnswered, currentQ, answers, isMissedRetry, localCorrectCount, currentStreak, bestStreak, localWrongAnswers, scheduleAdvance],
  );

  const handleSpellingSubmit = React.useCallback(() => {
    if (isAnswered || !currentQ) return;
    const cleaned = spellingText.trim().replace(/\s+/g, " ");
    if (!cleaned) {
      setShakeFeedback(true);
      window.setTimeout(() => setShakeFeedback(false), 320);
      return;
    }
    setInteracted(true);
    setIsAnswered(true);

    const nextAnswers = [
      ...answers,
      { wordId: currentQ.wordId, answer: cleaned, type: currentQ.type },
    ];
    setAnswers(nextAnswers);

    let localStats: { correct: number; wrong: QuizResult["wrongAnswers"]; maxStreak: number } | undefined;
    let delay = 450;
    if (isMissedRetry && currentQ.expectedAnswer) {
      const ok = normalizeTypedAnswer(cleaned) === normalizeTypedAnswer(currentQ.expectedAnswer);
      setIsCorrectCurrent(ok);
      if (!ok) setShakeFeedback(true);
      const nextCorrect = localCorrectCount + (ok ? 1 : 0);
      const nextStreak = ok ? currentStreak + 1 : 0;
      const nextBest = Math.max(bestStreak, nextStreak);
      const nextWrong = ok
        ? localWrongAnswers
        : [
            ...localWrongAnswers,
            {
              wordId: currentQ.wordId,
              english: currentQ.expectedAnswer,
              uzbek: currentQ.uzbekMeaning ?? currentQ.prompt,
              userAnswer: cleaned,
              correctAnswer: currentQ.expectedAnswer,
            },
          ];
      setLocalCorrectCount(nextCorrect);
      setCurrentStreak(nextStreak);
      setBestStreak(nextBest);
      setLocalWrongAnswers(nextWrong);
      localStats = { correct: nextCorrect, wrong: nextWrong, maxStreak: nextBest };
      delay = ok ? 550 : 1400;
    }

    scheduleAdvance(nextAnswers, delay, localStats);
  }, [
    isAnswered,
    currentQ,
    spellingText,
    answers,
    isMissedRetry,
    localCorrectCount,
    currentStreak,
    bestStreak,
    localWrongAnswers,
    scheduleAdvance,
  ]);

  const startRetryMissedWords = React.useCallback(() => {
    if (!quizResult || !quizResult.wrongAnswers?.length) return;
    clearPendingAdvance();
    const missedQuestions: QuizQuestion[] = quizResult.wrongAnswers.map((w, idx) => ({
      id: `retry-${w.wordId}-${idx}`,
      wordId: w.wordId,
      prompt: w.uzbek,
      type: "spelling",
      options: [],
      firstLetter: w.english.trim().slice(0, 1).toUpperCase(),
      maskedHint: buildMaskedHintFromWord(w.english),
      expectedAnswer: w.english,
      uzbekMeaning: w.uzbek,
    }));
    setIsMissedRetry(true);
    setQuestions(missedQuestions);
    setQuizTitle(t("retryMissedTitle"));
    setCurrentIndex(0);
    setAnswers([]);
    setSelectedOption(null);
    setSpellingText("");
    setIsAnswered(false);
    setIsCorrectCurrent(null);
    setShakeFeedback(false);
    setHintLevel(0);
    setLocalCorrectCount(0);
    setCurrentStreak(0);
    setBestStreak(0);
    setLocalWrongAnswers([]);
    setQuizResult(null);
  }, [quizResult, clearPendingAdvance, t]);

  // Global keyboard shortcuts: 1-4 / A-D to answer, Enter to advance, R to replay audio, Esc to close popovers
  React.useEffect(() => {
    if (isLoading || errorMsg || quizResult || !currentQ) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "Escape") {
        setAudioPopoverOpen(false);
        setPointsTooltipOpen(false);
        return;
      }

      const target = e.target as HTMLElement | null;
      const inEditable =
        target != null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      // Enter advances immediately during feedback pause
      if (e.key === "Enter" && isAnswered && pendingAdvanceRef.current) {
        e.preventDefault();
        pendingAdvanceRef.current();
        return;
      }

      if (inEditable) return;

      // R replays pronunciation button when audio is allowed for this question (never spoils UZB->ENG / SPELLING)
      if ((e.key === "r" || e.key === "R") && speakableText(currentQ) && isSpoilerFreeAutoPlay(currentQ.type)) {
        const btn = document.querySelector<HTMLButtonElement>('[data-testid="pronounce-button"]');
        if (btn) {
          e.preventDefault();
          setInteracted(true);
          btn.click();
        }
        return;
      }

      // 1-4 or A-D select option on MCQ cards
      if (!typed && !isAnswered && currentQ.options.length > 0) {
        let idx = -1;
        if (e.key >= "1" && e.key <= "6") {
          idx = Number(e.key) - 1;
        } else {
          const upper = e.key.toUpperCase();
          idx = OPTION_LETTERS.indexOf(upper as (typeof OPTION_LETTERS)[number]);
        }
        if (idx >= 0 && idx < currentQ.options.length) {
          e.preventDefault();
          handleSelectOption(currentQ.options[idx]);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isLoading, errorMsg, quizResult, currentQ, typed, isAnswered, handleSelectOption]);

  if (isLoading) {
    return (
      // Skeleton in the shape of the quiz card (U5): header, progress, prompt, four options.
      <div className="space-y-4 rounded-2xl border border-border bg-surface/90 p-5 shadow-xl" aria-busy="true" data-testid="vocab-quiz-skeleton">
        <p className="sr-only" role="status">{t("preparing")}</p>
        <div className="flex items-center justify-between gap-3">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-6 w-20" />
        </div>
        <Skeleton className="h-2 w-full rounded-full" />
        <Skeleton className="h-24 w-full rounded-xl" />
        <div className="grid gap-3 sm:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-14 rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  if (errorMsg) {
    return (
      <div className="rounded-2xl border border-danger-border/50 bg-danger-bg/20 p-6 text-center text-danger space-y-4">
        <AlertCircle className="h-8 w-8 text-danger mx-auto" />
        <p className="font-medium">{errorMsg}</p>
        <div className="flex justify-center gap-3">
          <Button variant="outline" onClick={() => retryAnswers.current ? void submitAttempt(retryAnswers.current) : void loadQuiz()}>
            {t("retry")}
          </Button>
          {onExit && (
            <Button variant="ghost" onClick={onExit}>
              {t("exit")}
            </Button>
          )}
        </div>
      </div>
    );
  }

  if (!quizResult && questions.length === 0) {
    return (
      <div className="rounded-2xl border border-border bg-surface/90 backdrop-blur-xl p-10 text-center text-fg-muted space-y-4">
        <CheckCircle2 className="h-12 w-12 text-brand mx-auto" />
        <h3 className="text-xl font-bold text-fg">{t("emptyTitle")}</h3>
        <p className="text-sm text-fg-muted">{t("emptyBody")}</p>
        {onExit && (
          <Button onClick={onExit} className="bg-brand hover:bg-brand-hover text-brand-fg">
            {t("backToVocabulary")}
          </Button>
        )}
      </div>
    );
  }

  // Quiz Finished Summary Screen
  if (quizResult) {
    const isPerfect = quizResult.percentage === 100;
    const isGood = quizResult.percentage >= 80 && quizResult.percentage < 100;
    const hasBonus = quizResult.pointsAwarded > 0;
    const wrongCount = quizResult.wrongAnswers?.length || 0;

    return (
      <div
        className="rounded-2xl border border-border bg-surface/95 backdrop-blur-2xl p-5 sm:p-8 shadow-2xl text-fg max-w-2xl mx-auto space-y-5 animate-in fade-in zoom-in-95 duration-300"
        data-testid="vocab-quiz-summary"
      >
        {/* Celebration Header */}
        <div className="text-center space-y-1.5">
          <div className="inline-flex p-2.5 rounded-full bg-brand/10 border border-brand/20 mb-1">
            <Trophy className="h-9 w-9 text-brand" />
          </div>
          <h2 className="text-2xl font-extrabold text-fg">
            {quizResult.isMissedRetry && wrongCount === 0
              ? t("retryMissedComplete")
              : isPerfect
                ? t("headingPerfect")
                : isGood
                  ? t("headingGood")
                  : t("headingDone")}
          </h2>
          <p className="text-sm text-fg-muted">
            {isSrs
              ? t("srsReviewed")
              : t("setSubmitted", { title: quizTitle })}
          </p>
          {assignmentId && !quizResult.isMissedRetry && (
            <div className="pt-1 flex justify-center" data-testid="vocab-result-integrity">
              {(quizResult.violationCount ?? hwViolations.length) === 0 ? (
                <Badge variant="success" size="sm">
                  <ShieldCheck className="mr-1 size-3.5" aria-hidden />
                  {t("antiCheatClean")}
                </Badge>
              ) : (
                <Badge
                  variant={(quizResult.violationCount ?? hwViolations.length) >= 2 ? "danger" : "warning"}
                  size="sm"
                >
                  <ShieldAlert className="mr-1 size-3.5" aria-hidden />
                  {t("antiCheatResultViolations", { count: quizResult.violationCount ?? hwViolations.length })}
                </Badge>
              )}
            </div>
          )}
        </div>

        {/* Gamified Points Banner (only on scored server attempts) */}
        {!quizResult.isMissedRetry && (
          hasBonus ? (
            <div className="rounded-xl border border-warning-border bg-warning-bg/50 p-4 text-center space-y-1">
              <div className="flex items-center justify-center gap-2 text-warning font-extrabold text-base">
                <Sparkles className="h-4 w-4" />
                <span>{t("pointsAdded", { points: quizResult.pointsAwarded })}</span>
                <Sparkles className="h-4 w-4" />
              </div>
              <p className="text-xs text-fg-muted">{t("pointsRule")}</p>
            </div>
          ) : (
            <div className="rounded-xl border border-border bg-bg-subtle/60 p-3 text-center text-xs text-fg-muted">
              {(quizResult.pointsAlreadyAwarded ?? 0) > 0 && (quizResult.pointsEarned ?? 0) > 0
                ? t("pointsAlreadyPaid")
                : t("pointsNeed80")}
            </div>
          )
        )}

        {/* Score Breakdown Cards */}
        <div className={cn("grid gap-2.5 text-center", quizResult.bestStreak != null ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3")}>
          <div className="rounded-xl border border-border bg-bg-subtle/50 p-3">
            <div className="text-[11px] uppercase tracking-wider text-fg-muted">{t("correct")}</div>
            <div className="text-xl font-bold tabular-nums text-brand mt-0.5">
              {quizResult.score} / {quizResult.totalWords}
            </div>
          </div>
          <div className="rounded-xl border border-border bg-bg-subtle/50 p-3">
            <div className="text-[11px] uppercase tracking-wider text-fg-muted">{t("accuracy")}</div>
            <div className="text-xl font-bold tabular-nums text-fg mt-0.5">
              {quizResult.percentage}%
            </div>
          </div>
          <div className="rounded-xl border border-border bg-bg-subtle/50 p-3">
            <div className="text-[11px] uppercase tracking-wider text-fg-muted">{t("mistakes")}</div>
            <div className="text-xl font-bold tabular-nums text-danger mt-0.5">
              {wrongCount}
            </div>
          </div>
          {quizResult.bestStreak != null && (
            <div className="rounded-xl border border-border bg-bg-subtle/50 p-3">
              <div className="text-[11px] uppercase tracking-wider text-fg-muted">{t("bestStreak")}</div>
              <div className="text-xl font-bold tabular-nums text-warning mt-0.5 flex items-center justify-center gap-1">
                <Flame className="size-4" />
                {quizResult.bestStreak}
              </div>
            </div>
          )}
        </div>

        {/* Mistake Review List */}
        {wrongCount > 0 && (
          <div className="space-y-2.5 border-t border-border pt-4">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-fg-muted flex items-center gap-1.5">
              <XCircle className="h-4 w-4 text-danger" />
              <span>{t("wrongWords")}</span>
            </h4>
            <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
              {quizResult.wrongAnswers.map((w, idx) => {
                const split = splitTranslationAndDefinition(w.uzbek);
                return (
                  <div
                    key={`${w.wordId}-${idx}`}
                    className="rounded-lg border border-danger-border/40 bg-danger-bg/20 px-3 py-2 text-xs flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <span className="font-bold text-fg">{w.english}</span>
                      <span className="text-fg-muted ml-2">— {split.primary}</span>
                    </div>
                    {w.userAnswer && (
                      <div className="text-danger font-mono text-[11px] shrink-0 max-w-[140px] truncate">
                        {w.userAnswer}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-border pt-4">
          <div className="flex flex-wrap items-center gap-2">
            {wrongCount > 0 && (
              <Button
                type="button"
                onClick={startRetryMissedWords}
                data-testid="retry-missed-btn"
                className="bg-brand hover:bg-brand-hover text-brand-fg font-semibold"
              >
                <RotateCcw className="mr-1.5 h-4 w-4" />
                {t("retryMissed", { count: wrongCount })}
              </Button>
            )}
            {!assignmentId && (
              <Button
                type="button"
                variant="outline"
                onClick={loadQuiz}
                className="border-border-strong text-fg hover:bg-surface-hover"
              >
                <RotateCcw className="mr-1.5 h-4 w-4" />
                {t("retake")}
              </Button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Link href="/vocabulary/srs">
              <Button
                type="button"
                variant="outline"
                className="border-brand/40 text-brand hover:bg-brand/10"
              >
                {t("srsBank")}
              </Button>
            </Link>

            {onExit ? (
              <Button
                type="button"
                variant={wrongCount > 0 ? "outline" : "primary"}
                onClick={onExit}
              >
                {t("backToVocabulary")}
              </Button>
            ) : (
              <Link href="/vocabulary">
                <Button
                  type="button"
                  variant={wrongCount > 0 ? "outline" : "primary"}
                >
                  {t("backToVocabulary")}
                </Button>
              </Link>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Active Question Runner
  const progressPercent = Math.round(((currentIndex + 1) / questions.length) * 100);
  const spoken = speakableText(currentQ);
  const allowAudio = Boolean(spoken) && isSpoilerFreeAutoPlay(currentQ.type);
  const listening = LISTENING_TYPES.has(currentQ.type);
  const promptSplit =
    !listening && currentQ.type !== "fill_blank"
      ? splitTranslationAndDefinition(currentQ.prompt)
      : { primary: currentQ.prompt, secondary: null };

  const hasFirstLetterHint = Boolean(currentQ.firstLetter);
  const effectiveMaskedHint =
    currentQ.maskedHint ||
    (currentQ.expectedAnswer ? buildMaskedHintFromWord(currentQ.expectedAnswer) : null);
  const maxHintStage: 0 | 1 | 2 = effectiveMaskedHint ? 2 : hasFirstLetterHint ? 1 : 0;

  return (
    <div
      className={cn(
        "rounded-2xl border border-border bg-surface/95 backdrop-blur-xl p-4 sm:p-6 shadow-xl text-fg max-w-2xl mx-auto space-y-4",
        isHomeworkProctored && "select-none",
      )}
      onPointerDownCapture={() => setInteracted(true)}
      onKeyDownCapture={() => setInteracted(true)}
      onCopy={isHomeworkProctored ? blockHomeworkClipboard : undefined}
      onCut={isHomeworkProctored ? blockHomeworkClipboard : undefined}
      onPaste={isHomeworkProctored ? blockHomeworkClipboard : undefined}
      onContextMenu={isHomeworkProctored ? blockHomeworkClipboard : undefined}
      onDragStart={isHomeworkProctored ? blockHomeworkClipboard : undefined}
      data-testid="vocab-quiz"
      data-question-type={currentQ.type}
      data-anticheat-active={isHomeworkProctored ? "true" : "false"}
    >
      {/* Assigned Vocabulary Homework Anti-Cheat Banner */}
      {isHomeworkProctored && (
        <div
          data-testid="vocab-anticheat-banner"
          role={hwViolations.length > 0 ? "alert" : "status"}
          className={cn(
            "flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs",
            hwViolations.length >= 2
              ? "border-danger-border bg-danger-bg text-danger"
              : hwViolations.length > 0
                ? "border-warning-border bg-warning-bg text-warning"
                : "border-border bg-bg-subtle text-fg-muted",
          )}
        >
          <div className="flex min-w-0 items-center gap-2 font-medium">
            {hwViolations.length > 0 ? (
              <ShieldAlert className="size-4 shrink-0" aria-hidden />
            ) : (
              <ShieldCheck className="size-4 shrink-0 text-brand" aria-hidden />
            )}
            <span data-testid="vocab-anticheat-status">
              {hwViolations.length > 0
                ? t("antiCheatWarning", { count: hwViolations.length })
                : t("antiCheatActive")}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Badge
              variant={hwViolations.length >= 2 ? "danger" : hwViolations.length > 0 ? "warning" : "neutral"}
              size="sm"
              data-testid="vocab-violation-count"
            >
              {t("antiCheatViolationCounter", { count: hwViolations.length })}
            </Badge>
            {!hwIsFullscreen && (
              <button
                type="button"
                onClick={() => void requestHomeworkFullscreen()}
                className="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-surface px-2 text-[11px] font-medium text-fg hover:bg-surface-hover"
              >
                <Maximize2 className="size-3" aria-hidden />
                <span>{t("enterFullscreen")}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Top Bar: Title, Mode Badge, Compact Top-Right Audio Settings Popover & Progress */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2 text-xs text-fg-muted">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate font-semibold text-fg">{quizTitle}</span>
            <Badge
              variant="neutral"
              className="shrink-0 border-brand/30 text-brand text-[10px] uppercase font-mono"
            >
              {TYPE_LABEL[currentQ.type] ?? currentQ.type}
            </Badge>
            {currentStreak >= 2 && (
              <Badge variant="warning" className="shrink-0 gap-1 text-[10px] tabular-nums">
                <Flame className="size-3" />
                {currentStreak}
              </Badge>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {/* Compact Top-Right Audio Settings Popover */}
            <div className="relative" ref={audioPopoverRef}>
              <button
                type="button"
                onClick={() => setAudioPopoverOpen((open) => !open)}
                aria-expanded={audioPopoverOpen}
                aria-haspopup="dialog"
                data-testid="audio-settings-toggle"
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors whitespace-nowrap",
                  audioPopoverOpen
                    ? "border-brand bg-brand/10 text-brand"
                    : "border-border bg-bg-subtle text-fg-muted hover:border-border-strong hover:text-fg",
                )}
              >
                <SlidersHorizontal className="size-3.5" />
                <span>{t("audioSettings")}</span>
              </button>

              {audioPopoverOpen && (
                <div
                  role="dialog"
                  aria-label={tp("settings")}
                  data-testid="audio-settings-popover"
                  className="absolute right-0 top-9 z-30 w-72 rounded-xl border border-border-strong bg-surface p-3 shadow-xl"
                >
                  <PronunciationSettingsBar className="flex-col items-start gap-2.5 text-fg" />
                </div>
              )}
            </div>

            <span className="font-mono font-semibold tabular-nums text-fg">
              {currentIndex + 1} / {questions.length}
            </span>
          </div>
        </div>

        {/* Progress Bar */}
        <div className="h-1.5 w-full rounded-full bg-bg-subtle overflow-hidden">
          <div
            className="h-full bg-brand transition-all duration-300"
            style={{ width: `${progressPercent}%` }}
          />
        </div>
      </div>

      {/* Question Card (Decluttered & Vertically Balanced) */}
      <div className="rounded-xl border border-border bg-bg-subtle/40 px-4 py-5 sm:px-6 text-center space-y-2.5">
        {currentQ.partOfSpeech && (
          <span className="inline-block text-[10px] uppercase tracking-wider font-semibold text-brand-subtle-fg bg-brand/10 px-2 py-0.5 rounded-full border border-brand/20">
            {currentQ.partOfSpeech}
          </span>
        )}

        {listening ? (
          <div className="flex flex-col items-center gap-2.5">
            <PronounceButton
              key={currentQ.id}
              text={spoken ?? ""}
              audioUrl={currentQ.audioUrl}
              resetKey={currentQ.id}
              size="lg"
              autoPlay={interacted && allowAudio}
              label={interacted ? tp("play") : tp("startListening")}
            />
            <p className="text-xs text-fg-muted">
              {currentQ.type === "listen_choose" ? t("listenChooseHint") : t("listenTypeHint")}
            </p>
          </div>
        ) : currentQ.type === "fill_blank" ? (
          <p className="text-lg sm:text-xl font-semibold leading-relaxed text-fg" data-testid="vocab-prompt">
            {currentQ.prompt}
          </p>
        ) : (
          <div className="space-y-1">
            <div className="flex items-center justify-center gap-2.5">
              <h3 className="text-2xl sm:text-3xl font-extrabold text-fg tracking-tight leading-snug" data-testid="vocab-prompt">
                {promptSplit.primary}
              </h3>
              {allowAudio && spoken && (
                <PronounceButton
                  key={currentQ.id}
                  text={spoken}
                  audioUrl={currentQ.audioUrl}
                  resetKey={currentQ.id}
                  size="sm"
                  autoPlay={interacted}
                />
              )}
            </div>
            {promptSplit.secondary && (
              <p className="text-xs sm:text-sm text-fg-muted max-w-lg mx-auto leading-snug" data-testid="vocab-prompt-definition">
                {promptSplit.secondary}
              </p>
            )}
          </div>
        )}

        {currentQ.pronunciation && !listening && allowAudio && (
          <p className="font-mono text-xs text-fg-muted">{currentQ.pronunciation}</p>
        )}
        {currentQ.type === "synonym" && <p className="text-xs text-fg-muted">{t("synonymHint")}</p>}
        {currentQ.type === "fill_blank" && <p className="text-xs text-fg-muted">{t("fillBlankHint")}</p>}

        {currentQ.contextSentence && currentQ.type !== "fill_blank" && (
          <p className="text-xs text-fg-muted italic max-w-md mx-auto">
            &ldquo;{currentQ.contextSentence}&rdquo;
          </p>
        )}

        {/* Progressive Hint (Stage 1: First Letter -> Stage 2: Masked Letters) */}
        {typed && maxHintStage > 0 && (
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {hintLevel === 1 && currentQ.firstLetter && (
              <div
                className="inline-flex items-center gap-1.5 text-xs text-warning bg-warning-bg px-2.5 py-1 rounded-lg border border-warning-border"
                data-testid="spelling-hint-first-letter"
              >
                <HelpCircle className="h-3.5 w-3.5" />
                <span>{t("firstLetter")} <strong className="font-mono">{currentQ.firstLetter}…</strong></span>
              </div>
            )}
            {hintLevel === 2 && effectiveMaskedHint && (
              <div
                className="inline-flex items-center gap-1.5 text-xs text-warning bg-warning-bg px-2.5 py-1 rounded-lg border border-warning-border"
                data-testid="spelling-hint-masked"
              >
                <HelpCircle className="h-3.5 w-3.5" />
                <span>
                  {t("maskedHintLabel")}{" "}
                  <strong className="font-mono tracking-wider">{effectiveMaskedHint}</strong>
                </span>
              </div>
            )}
            {hintLevel < maxHintStage && !isAnswered && (
              <button
                type="button"
                onClick={() => setHintLevel((lvl) => (lvl < maxHintStage ? ((lvl + 1) as 1 | 2) : lvl))}
                data-testid="spelling-hint-btn"
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-medium text-fg-muted hover:border-border-strong hover:text-fg transition-colors"
              >
                <HelpCircle className="h-3.5 w-3.5" />
                <span>{hintLevel === 0 ? t("showHint") : t("moreHint")}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Answer Area: Typed Spelling or 4-Option Grid with LEFT A/B/C/D Badges */}
      {typed ? (
        <div className="space-y-2.5">
          <div className={cn("flex gap-2", shakeFeedback && "translate-x-1 transition-transform")}>
            <Input
              ref={spellingInputRef}
              autoFocus
              value={spellingText}
              onChange={(e) => setSpellingText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (isAnswered && pendingAdvanceRef.current) {
                    pendingAdvanceRef.current();
                  } else {
                    handleSpellingSubmit();
                  }
                }
              }}
              placeholder={t("spellingPlaceholder")}
              disabled={isAnswered}
              data-testid="spelling-input"
              className={cn(
                "bg-bg border-border-strong text-fg placeholder:text-fg-subtle text-base h-11 px-4 rounded-xl focus:border-brand focus:ring-brand",
                isAnswered && isCorrectCurrent === true && "border-success-border bg-success-bg/40 text-success",
                isAnswered && isCorrectCurrent === false && "border-danger-border bg-danger-bg/40 text-danger",
              )}
            />
            <Button
              type="button"
              onClick={handleSpellingSubmit}
              disabled={!spellingText.trim() || isAnswered || isSubmitting}
              data-testid="spelling-submit-btn"
              className="bg-brand hover:bg-brand-hover text-brand-fg h-11 px-5 rounded-xl font-semibold shrink-0"
            >
              {isAnswered && isCorrectCurrent === true ? (
                <Check className="size-4" />
              ) : isAnswered && isCorrectCurrent === false ? (
                <X className="size-4" />
              ) : (
                t("check")
              )}
            </Button>
          </div>

          {isAnswered && isCorrectCurrent !== null && (
            <div
              role="status"
              data-testid="spelling-feedback"
              className={cn(
                "flex items-center justify-between rounded-lg border px-3 py-2 text-xs font-medium",
                isCorrectCurrent
                  ? "border-success-border bg-success-bg/40 text-success"
                  : "border-danger-border bg-danger-bg/40 text-danger",
              )}
            >
              <span className="inline-flex items-center gap-1.5">
                {isCorrectCurrent ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />}
                {isCorrectCurrent ? t("correctLabel") : t("incorrectLabel")}
              </span>
              {!isCorrectCurrent && currentQ.expectedAnswer && (
                <span className="font-mono font-bold text-fg">
                  {t("correctWas")} {currentQ.expectedAnswer}
                </span>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5" data-testid="vocab-options-grid">
          {currentQ.options.map((opt, i) => {
            const letter = OPTION_LETTERS[i] ?? String(i + 1);
            const isSelected = selectedOption === opt;
            const split = splitTranslationAndDefinition(opt);
            return (
              <button
                key={`${currentQ.id}-${i}`}
                type="button"
                disabled={isAnswered}
                onClick={() => handleSelectOption(opt)}
                data-testid={`vocab-option-${i}`}
                className={cn(
                  "group rounded-xl border p-3 text-left transition-all duration-150 flex items-start gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                  isSelected
                    ? isCorrectCurrent === false
                      ? "border-danger-border bg-danger-bg/40 text-fg"
                      : isCorrectCurrent === true
                        ? "border-success-border bg-success-bg/40 text-fg"
                        : "border-brand bg-brand/15 text-fg ring-1 ring-brand/40"
                    : "border-border bg-surface hover:border-border-strong hover:bg-surface-hover/60 text-fg",
                )}
              >
                <span
                  data-testid={`option-badge-${letter}`}
                  className={cn(
                    "mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg border font-mono text-xs font-bold transition-colors",
                    isSelected
                      ? "border-brand bg-brand text-brand-fg"
                      : "border-border-strong bg-bg-subtle text-fg-muted group-hover:border-brand/50 group-hover:text-brand",
                  )}
                >
                  {letter}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold leading-snug text-fg" data-testid="option-primary">
                    {split.primary}
                  </span>
                  {split.secondary && (
                    <span className="mt-0.5 block text-xs leading-snug text-fg-muted line-clamp-2" data-testid="option-definition">
                      {split.secondary}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Footer Controls: Single-line Stop Practice + Compact Points Rule Badge & Shortcut Hint */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-fg-muted border-t border-border pt-3">
        {onExit ? (
          <button
            type="button"
            onClick={onExit}
            data-testid="stop-practice-btn"
            className="whitespace-nowrap shrink-0 font-medium text-fg-muted hover:text-fg transition-colors"
          >
            {t("stop")}
          </button>
        ) : (
          <Link
            href="/vocabulary"
            data-testid="stop-practice-btn"
            className="whitespace-nowrap shrink-0 font-medium text-fg-muted hover:text-fg transition-colors"
          >
            {t("stop")}
          </Link>
        )}

        <div className="flex items-center gap-3">
          <span className="hidden sm:inline text-[11px] text-fg-subtle">
            {typed ? t("shortcutsTypingHint") : t("shortcutsOptionHint")}
          </span>

          <div className="relative">
            <button
              type="button"
              onClick={() => setPointsTooltipOpen((open) => !open)}
              title={t("pointsRule")}
              aria-expanded={pointsTooltipOpen}
              data-testid="points-rule-badge"
              className="inline-flex items-center gap-1 rounded-full border border-border bg-bg-subtle px-2.5 py-0.5 text-[11px] font-medium text-fg-muted hover:text-fg transition-colors whitespace-nowrap"
            >
              <Info className="size-3" />
              <span>{t("pointsBadge")}</span>
            </button>
            {pointsTooltipOpen && (
              <div
                role="tooltip"
                data-testid="points-rule-tooltip"
                className="absolute right-0 bottom-8 z-20 w-64 rounded-lg border border-border-strong bg-surface p-2.5 text-[11px] leading-relaxed text-fg-muted shadow-lg"
              >
                {t("pointsRule")}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
