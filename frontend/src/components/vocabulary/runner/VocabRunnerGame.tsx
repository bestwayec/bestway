"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  ArrowLeft,
  BookOpen,
  ClipboardCheck,
  Flame,
  GraduationCap,
  Heart,
  Pause,
  Play,
  RotateCcw,
  Send,
  Sparkles,
  Trophy,
  Volume2,
  VolumeX,
  Zap,
} from "lucide-react";
import { apiClient } from "@/lib/api-client";
import { Link } from "@/i18n/navigation";
import { getPronunciationEngine } from "@/lib/pronunciation/engine";
import {
  DIFFICULTY_CONFIG,
  RUNNER_MAX_LIVES,
  comboMultiplierForStreak,
  createTrackGeometry,
  gateRectForLane,
  gateVisualStyle,
  laneCenterX,
  laneFromClickX,
  nextDifficultySpeed,
  outerRailBoundsAtY,
  resolveGateCollision,
  type GatePhase,
  type LaneIndex,
  type RunnerDifficulty,
  type RunnerMistakeItem,
  type RunnerQuestionItem,
} from "./runner-engine";

export type RunnerQuestion = RunnerQuestionItem;
type RunnerMistake = RunnerMistakeItem;

interface VocabSetOption {
  id: string;
  title: string;
  level?: string;
  examTrack?: string;
  wordCount?: number;
}

interface VocabAssignmentOption {
  id: string;
  title: string;
  cohort_name: string;
  vocabulary_set_id?: string | null;
  vocabulary_activity?: string | null;
  deadline: string;
  min_pass_percent: number;
  status: string;
  is_submitted: boolean;
}

type ExamTrackId = "ielts" | "multilevel" | "sat";
type StartTabId = "quick_mix" | "assigned" | "exam_tracks" | "missed";

export type RunnerDeckSource =
  | { kind: "all" }
  | { kind: "category"; category: string }
  | { kind: "vocab_set"; setId: string; title: string; wordIds?: string[] }
  | { kind: "assignment"; assignmentId: string; title: string; groupName?: string; minPassPercent?: number; wordIds?: string[] }
  | { kind: "exam_track"; track: ExamTrackId; title: string }
  | { kind: "missed"; wordIds?: string[] };

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  size: number;
  alpha: number;
}

interface FloatingPopup {
  x: number;
  y: number;
  text: string;
  subtext?: string;
  color: string;
  alpha: number;
  vy: number;
}

interface ImpactState {
  phase: Exclude<GatePhase, "approaching">;
  chosenLane: LaneIndex;
  correctLane: LaneIndex;
  correctAnswer: string;
  timer: number;
  duration: number;
  question: RunnerQuestion;
}

// ---------------------------------------------------------------------------
// Pure Web Audio Synthesizer (No external audio files needed)
// ---------------------------------------------------------------------------
class RunnerSoundEngine {
  private ctx: AudioContext | null = null;
  public enabled = true;

  private getContext(): AudioContext | null {
    if (!this.enabled || typeof window === "undefined") return null;
    try {
      if (!this.ctx) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) this.ctx = new AudioCtx();
      }
      if (this.ctx && this.ctx.state === "suspended") {
        void this.ctx.resume();
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  playShift() {
    const ctx = this.getContext();
    if (!ctx) return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(340, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(520, ctx.currentTime + 0.06);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.07);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.07);
    } catch {
      /* ignore */
    }
  }

  playCorrectChime(multiplier: number) {
    const ctx = this.getContext();
    if (!ctx) return;
    try {
      const baseNotes = multiplier >= 3 ? [659.25, 783.99, 1046.5, 1318.5] : [523.25, 659.25, 783.99];
      baseNotes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, ctx.currentTime + idx * 0.045);
        gain.gain.setValueAtTime(0.14, ctx.currentTime + idx * 0.045);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + idx * 0.045 + 0.28);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + idx * 0.045);
        osc.stop(ctx.currentTime + idx * 0.045 + 0.28);
      });
    } catch {
      /* ignore */
    }
  }

  playThud() {
    const ctx = this.getContext();
    if (!ctx) return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(150, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(42, ctx.currentTime + 0.24);
      gain.gain.setValueAtTime(0.26, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.26);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.26);
    } catch {
      /* ignore */
    }
  }

  playGameOver() {
    const ctx = this.getContext();
    if (!ctx) return;
    try {
      const notes = [440, 392, 349.23, 293.66];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(freq, ctx.currentTime + idx * 0.11);
        gain.gain.setValueAtTime(0.2, ctx.currentTime + idx * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + idx * 0.11 + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + idx * 0.11);
        osc.stop(ctx.currentTime + idx * 0.11 + 0.35);
      });
    } catch {
      /* ignore */
    }
  }
}

const sounds = new RunnerSoundEngine();

const FALLBACK_QUESTIONS: RunnerQuestion[] = [
  { id: "f1", category: "Irregular Verbs", prompt: "Past Participle: CHOOSE", correct: "Chosen", options: ["Chose", "Chosen", "Choosed"] },
  { id: "f2", category: "Prepositions", prompt: "Interested ___ learning English", correct: "in", options: ["in", "at", "about"] },
  { id: "f3", category: "Collocations", prompt: "Make or Do? ___ a mistake", correct: "Make", options: ["Do", "Make", "Have"] },
  { id: "f4", category: "CEFR B2", prompt: "Synonym of: ABUNDANT", correct: "Plentiful", options: ["Scarce", "Plentiful", "Fragile"] },
  { id: "f5", category: "Irregular Verbs", prompt: "Past Participle: FLY", correct: "Flown", options: ["Flew", "Flown", "Flied"] },
  { id: "f6", category: "Collocations", prompt: "Catch or Take? ___ a cold", correct: "Catch", options: ["Take", "Catch", "Hold"] },
  { id: "f7", category: "CEFR C1", prompt: "Synonym of: METICULOUS", correct: "Thorough", options: ["Careless", "Thorough", "Hasty"] },
  { id: "f8", category: "Prepositions", prompt: "It depends ___ the weather", correct: "on", options: ["from", "on", "of"] },
];

const BUILTIN_CATEGORIES = [
  { id: "all", msgKey: "allTopics" },
  { id: "Irregular Verbs", msgKey: "catIrregularVerbs" },
  { id: "Collocations", msgKey: "catCollocations" },
  { id: "Prepositions", msgKey: "catPrepositions" },
] as const;

const EXAM_TRACK_CARDS: ReadonlyArray<{ id: ExamTrackId; titleKey: string; descKey: string }> = [
  { id: "ielts", titleKey: "trackIelts", descKey: "trackIeltsDesc" },
  { id: "multilevel", titleKey: "trackMultilevel", descKey: "trackMultilevelDesc" },
  { id: "sat", titleKey: "trackSat", descKey: "trackSatDesc" },
];

/** Shorten long dictionary definitions (e.g. "term: long explanation...") to a scannable lane label. */
export function conciseRunnerLabel(text: string, maxLen = 32): string {
  let clean = (text ?? "").trim().replace(/\s+/g, " ");
  if (!clean) return "";
  for (const sep of [":", " — ", " – ", " | ", ";", " - "]) {
    const idx = clean.indexOf(sep);
    if (idx > 0) {
      const head = clean.slice(0, idx).trim();
      if (head) clean = head;
    }
  }
  if (clean.length <= maxLen) return clean;
  let trimmed = clean.slice(0, maxLen - 1).trimEnd();
  const lastSpace = trimmed.lastIndexOf(" ");
  if (lastSpace >= Math.max(8, Math.floor(maxLen / 2))) {
    trimmed = trimmed.slice(0, lastSpace).replace(/[,;\-]+$/, "");
  }
  return `${trimmed}…`;
}

/** Render text neatly inside a perspective gate box, wrapping up to 2 lines and shrinking if needed. */
function drawFittedGateLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  centerX: number,
  centerY: number,
  maxWidth: number,
  baseFontPx: number,
) {
  const clean = conciseRunnerLabel(text, 32);
  if (!clean || maxWidth < 12) return;

  const minFont = maxWidth >= 90 ? 11 : 9;
  let fontSize = Math.max(minFont, Math.min(24, Math.floor(baseFontPx)));
  ctx.font = `800 ${fontSize}px Inter, system-ui, sans-serif`;
  ctx.shadowColor = "rgba(2, 6, 23, 0.9)";
  ctx.shadowBlur = 4;

  if (ctx.measureText(clean).width <= maxWidth) {
    ctx.fillText(clean, centerX, centerY);
    return;
  }

  // Try splitting onto two balanced lines if there is whitespace
  const words = clean.split(/\s+/);
  if (words.length >= 2) {
    let bestSplit = Math.ceil(words.length / 2);
    let bestMax = Infinity;
    for (let i = 1; i < words.length; i++) {
      const l1 = words.slice(0, i).join(" ");
      const l2 = words.slice(i).join(" ");
      const m = Math.max(l1.length, l2.length);
      if (m < bestMax) {
        bestMax = m;
        bestSplit = i;
      }
    }
    const line1 = words.slice(0, bestSplit).join(" ");
    const line2 = words.slice(bestSplit).join(" ");
    while (fontSize > minFont && (ctx.measureText(line1).width > maxWidth || ctx.measureText(line2).width > maxWidth)) {
      fontSize -= 1;
      ctx.font = `800 ${fontSize}px Inter, system-ui, sans-serif`;
    }
    const lineGap = fontSize * 1.16;
    ctx.fillText(line1, centerX, centerY - lineGap * 0.5, maxWidth);
    ctx.fillText(line2, centerX, centerY + lineGap * 0.5, maxWidth);
    return;
  }

  while (fontSize > minFont && ctx.measureText(clean).width > maxWidth) {
    fontSize -= 1;
    ctx.font = `800 ${fontSize}px Inter, system-ui, sans-serif`;
  }
  ctx.fillText(clean, centerX, centerY, maxWidth);
}

// ---------------------------------------------------------------------------
// Main VocabRunnerGame Component
// ---------------------------------------------------------------------------
export function VocabRunnerGame() {
  const t = useTranslations("vocabRunner");
  const searchParams = useSearchParams();
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const viewportRef = React.useRef<HTMLDivElement | null>(null);

  const initialSetId = searchParams?.get("setId") ?? searchParams?.get("collectionId") ?? "";
  const initialAssignmentId = searchParams?.get("assignmentId") ?? "";
  const initialMode = (searchParams?.get("mode") ?? "").toLowerCase();
  const initialTrack = (searchParams?.get("track") ?? "").toLowerCase();
  const initialWordIds = (searchParams?.get("wordIds") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const [startTab, setStartTab] = React.useState<StartTabId>(() => {
    if (initialAssignmentId) return "assigned";
    if (initialMode === "missed" || initialMode === "weak" || initialMode === "saved") return "missed";
    if (initialTrack === "ielts" || initialTrack === "multilevel" || initialTrack === "sat") return "exam_tracks";
    return "quick_mix";
  });

  // Game Mode & Deck Selection
  const [deckSource, setDeckSource] = React.useState<RunnerDeckSource>(() => {
    if (initialAssignmentId) {
      return {
        kind: "assignment",
        assignmentId: initialAssignmentId,
        title: "Assignment",
        wordIds: initialWordIds.length > 0 ? initialWordIds : undefined,
      };
    }
    if (initialMode === "missed" || initialMode === "weak" || initialMode === "saved") {
      return { kind: "missed", wordIds: initialWordIds.length > 0 ? initialWordIds : undefined };
    }
    if (initialSetId) {
      return {
        kind: "vocab_set",
        setId: initialSetId,
        title: "Vocabulary Set",
        wordIds: initialWordIds.length > 0 ? initialWordIds : undefined,
      };
    }
    if (initialTrack === "ielts" || initialTrack === "multilevel" || initialTrack === "sat") {
      return {
        kind: "exam_track",
        track: initialTrack,
        title: initialTrack === "ielts" ? "IELTS Academic" : initialTrack === "sat" ? "Digital SAT" : "Multilevel CEFR",
      };
    }
    return { kind: "all" };
  });
  const [difficulty, setDifficulty] = React.useState<RunnerDifficulty>("standard");
  const [vocabSets, setVocabSets] = React.useState<VocabSetOption[]>([]);
  const [vocabAssignments, setVocabAssignments] = React.useState<VocabAssignmentOption[]>([]);
  const [missedWordsCount, setMissedWordsCount] = React.useState<number>(0);
  const [emptyDeckWarning, setEmptyDeckWarning] = React.useState<string | null>(null);
  const [assignmentPassed, setAssignmentPassed] = React.useState<boolean | null>(null);
  const [assignmentCompleted, setAssignmentCompleted] = React.useState(false);

  // Lifecycle State
  const [isPlaying, setIsPlaying] = React.useState(false);
  const [isPaused, setIsPaused] = React.useState(false);
  const [isGameOver, setIsGameOver] = React.useState(false);
  const [soundEnabled, setSoundEnabled] = React.useState(true);

  // HUD State
  const [score, setScore] = React.useState(0);
  const [highScore, setHighScore] = React.useState(() => {
    try {
      const saved = typeof window !== "undefined" ? localStorage.getItem("bestway_runner_highscore") : null;
      return saved ? parseInt(saved, 10) || 0 : 0;
    } catch {
      return 0;
    }
  });
  const [isNewHighScore, setIsNewHighScore] = React.useState(false);
  const [lives, setLives] = React.useState(RUNNER_MAX_LIVES);
  const [streak, setStreak] = React.useState(0);
  const [bestStreak, setBestStreak] = React.useState(0);
  const [distance, setDistance] = React.useState(0);
  const [correctCount, setCorrectCount] = React.useState(0);
  const [answeredCount, setAnsweredCount] = React.useState(0);
  const [xpEarned, setXpEarned] = React.useState(0);
  const [totalXp, setTotalXp] = React.useState<number | null>(null);
  const [mistakes, setMistakes] = React.useState<RunnerMistake[]>([]);
  const [wrongFlashBanner, setWrongFlashBanner] = React.useState<string | null>(null);
  const [isSaving, setIsSaving] = React.useState(false);
  const [saveMessage, setSaveMessage] = React.useState<string | null>(null);

  // Questions
  const [questions, setQuestions] = React.useState<RunnerQuestion[]>(FALLBACK_QUESTIONS);
  const [currentQIndex, setCurrentQIndex] = React.useState(0);
  const [activeLane, setActiveLane] = React.useState<LaneIndex>(0);
  const currentQuestion = questions[currentQIndex] ?? null;

  // Mutable simulation refs (keep 60 FPS animation loop decoupled from React re-renders!)
  const isPlayingRef = React.useRef(false);
  const isPausedRef = React.useRef(false);
  const isGameOverRef = React.useRef(false);
  const difficultyRef = React.useRef<RunnerDifficulty>("standard");
  const questionsRef = React.useRef<RunnerQuestion[]>(FALLBACK_QUESTIONS);
  const simRef = React.useRef({
    score: 0,
    lives: RUNNER_MAX_LIVES,
    streak: 0,
    bestStreak: 0,
    distance: 0,
    correctCount: 0,
    answeredCount: 0,
    qIdx: 0,
    mistakes: [] as RunnerMistake[],
  });

  const sessionIdRef = React.useRef<string | null>(null);
  const choicesRef = React.useRef<Array<{ questionId: string; chosen: string }>>([]);
  const startTimeRef = React.useRef<number>(0);
  const lastTimeRef = React.useRef<number>(0);
  const lastHudDistanceRef = React.useRef<number>(0);

  // Runner & Track Physics Refs
  const playerLaneRef = React.useRef<LaneIndex>(0);
  const playerCurrentXRef = React.useRef<number>(0);
  const gateZRef = React.useRef<number>(1.0);
  const gateSpeedRef = React.useRef<number>(DIFFICULTY_CONFIG.standard.baseSpeed);
  const trackOffsetRef = React.useRef<number>(0);
  const screenShakeRef = React.useRef<number>(0);
  const impactRef = React.useRef<ImpactState | null>(null);
  const particlesRef = React.useRef<Particle[]>([]);
  const popupsRef = React.useRef<FloatingPopup[]>([]);
  const wrongFlashTimeoutRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);
  React.useEffect(() => {
    isPausedRef.current = isPaused;
  }, [isPaused]);
  React.useEffect(() => {
    isGameOverRef.current = isGameOver;
  }, [isGameOver]);
  React.useEffect(() => {
    difficultyRef.current = difficulty;
  }, [difficulty]);
  React.useEffect(() => {
    sounds.enabled = soundEnabled;
  }, [soundEnabled]);

  // Load user/teacher vocabulary sets, student vocabulary assignments, and saved/missed word stats on mount
  React.useEffect(() => {
    let active = true;
    apiClient
      .get<VocabSetOption[] | { items?: VocabSetOption[]; sets?: VocabSetOption[] }>("/v1/vocabulary/sets")
      .then((res) => {
        if (!active || !res) return;
        const list = Array.isArray(res) ? res : (res.items ?? res.sets ?? []);
        const valid = list.filter((s) => s && s.id && s.title && (s.wordCount == null || s.wordCount >= 1));
        setVocabSets(valid);
        if (initialSetId) {
          const found = valid.find((s) => s.id === initialSetId);
          if (found) {
            setDeckSource((prev) =>
              prev.kind === "vocab_set" && prev.setId === initialSetId
                ? { ...prev, title: found.title }
                : prev,
            );
          }
        }
      })
      .catch(() => {
        /* unauthenticated or offline: built-in categories still work */
      });

    apiClient
      .get<VocabAssignmentOption[]>("/student/my-assignments")
      .then((res) => {
        if (!active || !Array.isArray(res)) return;
        const vocabOnly = res.filter((a) => Boolean(a && a.vocabulary_set_id));
        setVocabAssignments(vocabOnly);
        if (initialAssignmentId) {
          const found = vocabOnly.find((a) => a.id === initialAssignmentId);
          if (found) {
            setDeckSource((prev) =>
              prev.kind === "assignment" && prev.assignmentId === initialAssignmentId
                ? {
                    ...prev,
                    title: found.title,
                    groupName: found.cohort_name,
                    minPassPercent: found.min_pass_percent,
                  }
                : prev,
            );
          }
        }
      })
      .catch(() => {
        /* guest or teacher: ignore */
      });

    apiClient
      .get<{ totalWeakWords?: number; weakWords?: unknown[] }>("/v1/vocabulary/srs/stats")
      .then((res) => {
        if (!active || !res) return;
        const count = Number(res.totalWeakWords ?? (Array.isArray(res.weakWords) ? res.weakWords.length : 0));
        setMissedWordsCount(Number.isFinite(count) ? count : 0);
      })
      .catch(() => {
        /* guest: ignore */
      });

    return () => {
      active = false;
      if (wrongFlashTimeoutRef.current !== null) {
        window.clearTimeout(wrongFlashTimeoutRef.current);
      }
    };
  }, [initialAssignmentId, initialSetId]);

  // Auto-play audio prompt for audio questions (anti-spoiler: English prompt, Uzbek options)
  React.useEffect(() => {
    if (!isPlaying || isPaused || isGameOver || !soundEnabled || !currentQuestion) return;
    if (currentQuestion.questionType === "audio" && (currentQuestion.speak || currentQuestion.audioUrl)) {
      void getPronunciationEngine().play({
        text: currentQuestion.speak || "",
        audioUrl: currentQuestion.audioUrl ?? undefined,
        repeat: 1,
        owner: "vocab-runner",
      });
    }
  }, [isPlaying, isPaused, isGameOver, soundEnabled, currentQuestion]);

  // Fetch runner questions for the chosen deck (All / Category / Set / Assignment / Exam Track / Missed)
  const fetchQuestions = React.useCallback(async (source: RunnerDeckSource) => {
    setEmptyDeckWarning(null);
    try {
      const params = new URLSearchParams({ limit: "40", session: "1" });
      if (source.kind === "category") {
        params.set("category", source.category);
      } else if (source.kind === "vocab_set") {
        params.set("setId", source.setId);
        if (source.wordIds && source.wordIds.length > 0) {
          params.set("wordIds", source.wordIds.join(","));
        }
      } else if (source.kind === "assignment") {
        params.set("assignmentId", source.assignmentId);
        if (source.wordIds && source.wordIds.length > 0) {
          params.set("wordIds", source.wordIds.join(","));
        }
      } else if (source.kind === "exam_track") {
        params.set("track", source.track);
      } else if (source.kind === "missed") {
        params.set("mode", "missed");
        if (source.wordIds && source.wordIds.length > 0) {
          params.set("wordIds", source.wordIds.join(","));
        }
      }
      const res = await apiClient.get<{
        sessionId: string | null;
        questions: RunnerQuestion[];
        meta?: {
          emptyReason?: string;
          assignmentTitle?: string;
          groupName?: string;
          minPassPercent?: number;
        };
      }>(`/v1/games/runner/questions?${params.toString()}`);
      if (res && Array.isArray(res.questions) && res.questions.length > 0) {
        sessionIdRef.current = res.sessionId;
        questionsRef.current = res.questions;
        setQuestions(res.questions);
        if (source.kind === "assignment" && res.meta?.assignmentTitle) {
          setDeckSource((prev) =>
            prev.kind === "assignment"
              ? {
                  ...prev,
                  title: res.meta?.assignmentTitle || prev.title,
                  groupName: res.meta?.groupName || prev.groupName,
                  minPassPercent: res.meta?.minPassPercent ?? prev.minPassPercent,
                }
              : prev,
          );
        }
        return res.questions;
      }
      if (source.kind === "missed") {
        setEmptyDeckWarning(t("missedEmpty"));
        return [];
      }
    } catch {
      if (source.kind === "missed") {
        setEmptyDeckWarning(t("missedEmpty"));
        return [];
      }
    }
    sessionIdRef.current = null;
    const filteredFallback =
      source.kind === "category"
        ? FALLBACK_QUESTIONS.filter((q) => q.category.toLowerCase() === source.category.toLowerCase())
        : FALLBACK_QUESTIONS;
    const list = filteredFallback.length > 0 ? filteredFallback : FALLBACK_QUESTIONS;
    questionsRef.current = list;
    setQuestions(list);
    return list;
  }, [t]);

  const spawnParticles = React.useCallback((x: number, y: number, color: string, count = 20) => {
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = Math.random() * 140 + 40;
      particlesRef.current.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 30,
        color,
        size: Math.random() * 4 + 2,
        alpha: 1,
      });
    }
  }, []);

  const spawnPopup = React.useCallback((x: number, y: number, text: string, color: string, subtext?: string) => {
    popupsRef.current.push({
      x,
      y,
      text,
      subtext,
      color,
      alpha: 1,
      vy: -65,
    });
  }, []);

  const setLaneDirect = React.useCallback((lane: LaneIndex) => {
    if (!isPlayingRef.current || isPausedRef.current || isGameOverRef.current) return;
    if (playerLaneRef.current !== lane) {
      playerLaneRef.current = lane;
      setActiveLane(lane);
      sounds.playShift();
    }
  }, []);

  const moveLane = React.useCallback((dir: -1 | 1) => {
    if (!isPlayingRef.current || isPausedRef.current || isGameOverRef.current) return;
    const next = Math.max(-1, Math.min(1, playerLaneRef.current + dir)) as LaneIndex;
    if (next !== playerLaneRef.current) {
      playerLaneRef.current = next;
      setActiveLane(next);
      sounds.playShift();
    }
  }, []);

  const togglePause = React.useCallback(() => {
    if (!isPlayingRef.current || isGameOverRef.current) return;
    setIsPaused((prev) => {
      const next = !prev;
      isPausedRef.current = next;
      if (!next) {
        lastTimeRef.current = performance.now();
      }
      return next;
    });
  }, []);

  const submitScore = React.useCallback(
    async (finalScore: number, finalDistance: number, finalCorrect: number, recordedMistakes: RunnerMistake[]) => {
      setIsSaving(true);
      const durationSeconds = Math.max(1, (Date.now() - startTimeRef.current) / 1000);
      try {
        const res = await apiClient.post<{
          score: number;
          distance_meters: number;
          correct_count: number;
          xp_earned: number;
          total_xp: number | null;
          saved: boolean;
          daily_cap_reached?: boolean;
          assignmentCompleted?: boolean;
          assignmentPassed?: boolean | null;
          message?: string;
        }>("/v1/games/runner/submit-score", {
          sessionId: sessionIdRef.current,
          answers: choicesRef.current,
          score: finalScore,
          distance_meters: finalDistance,
          duration_seconds: durationSeconds,
          correct_count: finalCorrect,
          mistakes: recordedMistakes,
        });
        if (res) {
          const earnedXp = res.saved ? res.xp_earned : 0;
          setXpEarned(earnedXp);
          if (res.total_xp != null) setTotalXp(res.total_xp);
          if (res.saved) {
            setSaveMessage(
              res.daily_cap_reached
                ? t("xpAddedCapped", { xp: earnedXp })
                : t("xpAdded", { xp: earnedXp }),
            );
          } else {
            setSaveMessage(t("xpStudentOnly"));
          }
          setAssignmentCompleted(Boolean(res.assignmentCompleted));
          setAssignmentPassed(res.assignmentPassed ?? null);
        }
      } catch (err) {
        setXpEarned(0);
        setSaveMessage(
          err instanceof Error && err.message ? err.message : t("syncErrorFallback"),
        );
      } finally {
        setIsSaving(false);
      }
    },
    [t],
  );

  const highScoreRef = React.useRef(highScore);
  React.useEffect(() => {
    highScoreRef.current = highScore;
  }, [highScore]);

  const finishRun = React.useCallback(
    (finalScore: number, finalDistance: number, finalCorrect: number, recordedMistakes: RunnerMistake[]) => {
      isPlayingRef.current = false;
      isGameOverRef.current = true;
      setIsPlaying(false);
      setIsGameOver(true);
      sounds.playGameOver();

      if (finalScore > highScoreRef.current) {
        setHighScore(finalScore);
        highScoreRef.current = finalScore;
        setIsNewHighScore(true);
        try {
          localStorage.setItem("bestway_runner_highscore", String(finalScore));
        } catch {
          /* ignore */
        }
      }

      void submitScore(finalScore, finalDistance, finalCorrect, recordedMistakes);
    },
    [submitScore],
  );

  const startGame = React.useCallback(async (overrideSource?: RunnerDeckSource) => {
    const activeSource = overrideSource ?? deckSource;
    const loaded = await fetchQuestions(activeSource);
    if (!loaded || loaded.length === 0) {
      return;
    }
    const baseSpeed = DIFFICULTY_CONFIG[difficultyRef.current].baseSpeed;

    simRef.current = {
      score: 0,
      lives: RUNNER_MAX_LIVES,
      streak: 0,
      bestStreak: 0,
      distance: 0,
      correctCount: 0,
      answeredCount: 0,
      qIdx: 0,
      mistakes: [],
    };
    choicesRef.current = [];
    playerLaneRef.current = 0;
    playerCurrentXRef.current = 0;
    gateZRef.current = 1.0;
    gateSpeedRef.current = baseSpeed;
    trackOffsetRef.current = 0;
    screenShakeRef.current = 0;
    impactRef.current = null;
    particlesRef.current = [];
    popupsRef.current = [];
    lastHudDistanceRef.current = 0;

    setScore(0);
    setLives(RUNNER_MAX_LIVES);
    setStreak(0);
    setBestStreak(0);
    setDistance(0);
    setCorrectCount(0);
    setAnsweredCount(0);
    setMistakes([]);
    setXpEarned(0);
    setSaveMessage(null);
    setAssignmentCompleted(false);
    setAssignmentPassed(null);
    setWrongFlashBanner(null);
    setIsNewHighScore(false);
    setCurrentQIndex(0);
    setActiveLane(0);
    setIsPaused(false);
    setIsGameOver(false);
    setIsPlaying(true);

    isPausedRef.current = false;
    isGameOverRef.current = false;
    isPlayingRef.current = true;
    startTimeRef.current = Date.now();
    lastTimeRef.current = performance.now();
  }, [deckSource, fetchQuestions]);

  const handleRetryMissedWords = React.useCallback(() => {
    const missedIds = mistakes
      .map((m) => m.wordId || m.questionId)
      .filter((id): id is string => Boolean(id));
    let retrySource: RunnerDeckSource;
    if (deckSource.kind === "assignment" && missedIds.length > 0) {
      retrySource = { ...deckSource, wordIds: missedIds };
    } else if (deckSource.kind === "vocab_set" && missedIds.length > 0) {
      retrySource = { ...deckSource, wordIds: missedIds };
    } else if (missedIds.length > 0) {
      retrySource = { kind: "missed", wordIds: missedIds };
    } else {
      retrySource = { kind: "missed" };
    }
    setDeckSource(retrySource);
    void startGame(retrySource);
  }, [deckSource, mistakes, startGame]);

  // Keyboard Controls: ArrowLeft/Right, A/D, 1/2/3 direct lane jump, Esc/Space/P pause/resume
  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "SELECT" || target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
        return;
      }

      if (e.key === "Escape" || e.key === " " || e.key.toLowerCase() === "p") {
        if (isPlayingRef.current && !isGameOverRef.current) {
          e.preventDefault();
          togglePause();
        }
        return;
      }

      if (!isPlayingRef.current || isPausedRef.current || isGameOverRef.current) return;

      if (e.key === "ArrowLeft" || e.key.toLowerCase() === "a") {
        e.preventDefault();
        moveLane(-1);
      } else if (e.key === "ArrowRight" || e.key.toLowerCase() === "d") {
        e.preventDefault();
        moveLane(1);
      } else if (e.key === "1") {
        e.preventDefault();
        setLaneDirect(-1);
      } else if (e.key === "2") {
        e.preventDefault();
        setLaneDirect(0);
      } else if (e.key === "3") {
        e.preventDefault();
        setLaneDirect(1);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [moveLane, setLaneDirect, togglePause]);

  // Pointer & Touch Swipe / Direct Lane Tap Controls
  const touchStartRef = React.useRef<{ x: number; y: number } | null>(null);
  const lastTouchHandledRef = React.useRef<number>(0);

  const handleTouchStart = (e: React.TouchEvent) => {
    if (!isPlayingRef.current || isPausedRef.current || isGameOverRef.current) return;
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (!touchStartRef.current) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - touchStartRef.current.x;
    const rect = e.currentTarget.getBoundingClientRect();
    const tapX = t.clientX - rect.left;
    touchStartRef.current = null;
    lastTouchHandledRef.current = Date.now();

    if (Math.abs(dx) >= 24) {
      moveLane(dx < 0 ? -1 : 1);
    } else {
      setLaneDirect(laneFromClickX(tapX, rect.width));
    }
  };

  const handleViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isPlayingRef.current || isPausedRef.current || isGameOverRef.current) return;
    if (Date.now() - lastTouchHandledRef.current < 350) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setLaneDirect(laneFromClickX(e.clientX - rect.left, rect.width));
  };

  // Single Stable 60 FPS Render & Simulation Loop
  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    lastTimeRef.current = performance.now();

    const drawFrame = (time: number) => {
      const dt = Math.min(Math.max((time - lastTimeRef.current) / 1000, 0), 0.08);
      lastTimeRef.current = time;

      const width = canvas.width;
      const height = canvas.height;
      const geom = createTrackGeometry(width, height);
      const active = isPlayingRef.current && !isPausedRef.current && !isGameOverRef.current;

      // 1. Update Simulation
      if (active) {
        const speed = gateSpeedRef.current;
        trackOffsetRef.current = (trackOffsetRef.current + speed * dt * 4.2) % 1;
        simRef.current.distance += speed * dt * 55;
        const flooredDist = Math.floor(simRef.current.distance);
        if (flooredDist !== lastHudDistanceRef.current) {
          lastHudDistanceRef.current = flooredDist;
          setDistance(flooredDist);
        }

        // Smooth lane-shift interpolation
        const targetX = playerLaneRef.current;
        playerCurrentXRef.current += (targetX - playerCurrentXRef.current) * Math.min(dt * 16, 1);

        // Either advance active impact flash or move approaching gate wave
        if (impactRef.current) {
          impactRef.current.timer += dt;
          if (impactRef.current.timer >= impactRef.current.duration) {
            const wasDead = simRef.current.lives <= 0;
            const totalQs = Math.max(1, questionsRef.current.length);
            const completedAll = simRef.current.answeredCount >= totalQs;
            impactRef.current = null;

            if (wasDead || completedAll) {
              finishRun(
                simRef.current.score,
                Math.floor(simRef.current.distance),
                simRef.current.correctCount,
                simRef.current.mistakes,
              );
            } else {
              simRef.current.qIdx = (simRef.current.qIdx + 1) % totalQs;
              setCurrentQIndex(simRef.current.qIdx);
              gateZRef.current = 1.0;
            }
          }
        } else {
          gateZRef.current -= speed * dt;

          // Collision Check when gate reaches player plane (z <= 0.06)
          if (gateZRef.current <= 0.06) {
            gateZRef.current = 0.06;
            const q = questionsRef.current[simRef.current.qIdx];
            if (q) {
              const lane = playerLaneRef.current;
              const outcome = resolveGateCollision(q, lane, simRef.current);
              choicesRef.current.push({ questionId: q.id, chosen: outcome.chosenOption });

              simRef.current.score = outcome.score;
              simRef.current.lives = outcome.lives;
              simRef.current.streak = outcome.streak;
              simRef.current.bestStreak = outcome.bestStreak;
              simRef.current.correctCount = outcome.correctCount;
              simRef.current.answeredCount += 1;
              simRef.current.mistakes = outcome.mistakes;

              setScore(outcome.score);
              setLives(outcome.lives);
              setStreak(outcome.streak);
              setBestStreak(outcome.bestStreak);
              setCorrectCount(outcome.correctCount);
              setAnsweredCount(simRef.current.answeredCount);
              setMistakes(outcome.mistakes);

              const correctIdx = q.options.findIndex(
                (o) => o.trim().toLowerCase() === q.correct.trim().toLowerCase(),
              );
              const correctLane = (correctIdx >= 0 ? correctIdx - 1 : 0) as LaneIndex;
              const hitX = laneCenterX(lane, geom.playerY, geom);

              if (outcome.isCorrect) {
                sounds.playCorrectChime(outcome.multiplier);
                gateSpeedRef.current = nextDifficultySpeed(outcome.correctCount, difficultyRef.current);
                spawnParticles(hitX, geom.playerY - 30, "#10B981", 22);
                spawnPopup(
                  hitX,
                  geom.playerY - 75,
                  `+${outcome.pointsDelta}`,
                  "#34D399",
                  outcome.multiplier > 1 ? `COMBO x${outcome.multiplier}!` : undefined,
                );
                impactRef.current = {
                  phase: "impact_correct",
                  chosenLane: lane,
                  correctLane,
                  correctAnswer: q.correct,
                  timer: 0,
                  duration: 0.3,
                  question: q,
                };
              } else {
                sounds.playThud();
                screenShakeRef.current = 12;
                spawnParticles(hitX, geom.playerY - 30, "#EF4444", 20);
                spawnPopup(hitX, geom.playerY - 75, "WRONG", "#F87171", `✓ ${q.correct}`);
                setWrongFlashBanner(t("wrongBanner", { answer: q.correct }));
                if (wrongFlashTimeoutRef.current !== null) {
                  window.clearTimeout(wrongFlashTimeoutRef.current);
                }
                wrongFlashTimeoutRef.current = window.setTimeout(() => {
                  setWrongFlashBanner(null);
                }, 1300);

                impactRef.current = {
                  phase: "impact_wrong",
                  chosenLane: lane,
                  correctLane,
                  correctAnswer: q.correct,
                  timer: 0,
                  duration: 0.55,
                  question: q,
                };
              }
            } else {
              gateZRef.current = 1.0;
            }
          }
        }

        if (screenShakeRef.current > 0) {
          screenShakeRef.current = Math.max(0, screenShakeRef.current - dt * 36);
        }
      }

      // 2. Render Background & Perspective Track
      ctx.save();
      if (screenShakeRef.current > 0) {
        ctx.translate(
          (Math.random() - 0.5) * screenShakeRef.current,
          (Math.random() - 0.5) * screenShakeRef.current,
        );
      }

      // Deep night gradient sky
      const skyGrad = ctx.createLinearGradient(0, 0, 0, height);
      skyGrad.addColorStop(0, "#050914");
      skyGrad.addColorStop(0.36, "#0B1325");
      skyGrad.addColorStop(1, "#060B16");
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, width, height);

      // Subtle horizon glow
      const horizonGlow = ctx.createLinearGradient(0, geom.horizonY - 70, 0, geom.horizonY + 70);
      horizonGlow.addColorStop(0, "transparent");
      horizonGlow.addColorStop(0.5, "rgba(56, 189, 248, 0.22)");
      horizonGlow.addColorStop(1, "transparent");
      ctx.fillStyle = horizonGlow;
      ctx.fillRect(0, geom.horizonY - 70, width, 140);

      // Track floor polygon (exact outer rails from horizon to bottom)
      const topBounds = outerRailBoundsAtY(geom.horizonY, geom);
      const botBounds = outerRailBoundsAtY(height, geom);

      const floorGrad = ctx.createLinearGradient(0, geom.horizonY, 0, height);
      floorGrad.addColorStop(0, "#0F172A");
      floorGrad.addColorStop(1, "#090E1B");
      ctx.fillStyle = floorGrad;
      ctx.beginPath();
      ctx.moveTo(topBounds.left, geom.horizonY);
      ctx.lineTo(topBounds.right, geom.horizonY);
      ctx.lineTo(botBounds.right, height);
      ctx.lineTo(botBounds.left, height);
      ctx.closePath();
      ctx.fill();

      // Highlight player's currently selected lane subtly on the floor
      const activeLane = playerLaneRef.current;
      const topLaneLeft = geom.vanishingX + (activeLane - 0.5) * geom.trackWidthHorizon;
      const topLaneRight = geom.vanishingX + (activeLane + 0.5) * geom.trackWidthHorizon;
      const botLaneLeft = geom.vanishingX + (activeLane - 0.5) * geom.laneWidthBottom;
      const botLaneRight = geom.vanishingX + (activeLane + 0.5) * geom.laneWidthBottom;
      const laneGlow = ctx.createLinearGradient(0, geom.horizonY, 0, height);
      laneGlow.addColorStop(0, "rgba(56, 189, 248, 0.02)");
      laneGlow.addColorStop(1, "rgba(56, 189, 248, 0.14)");
      ctx.fillStyle = laneGlow;
      ctx.beginPath();
      ctx.moveTo(topLaneLeft, geom.horizonY);
      ctx.lineTo(topLaneRight, geom.horizonY);
      ctx.lineTo(botLaneRight, height);
      ctx.lineTo(botLaneLeft, height);
      ctx.closePath();
      ctx.fill();

      // Moving horizontal depth ties
      ctx.lineWidth = 1.5;
      for (let i = 0; i < 12; i++) {
        const t = (i / 12 + trackOffsetRef.current / 12) % 1;
        const p = Math.pow(t, 2.2);
        const y = geom.horizonY + p * (height - geom.horizonY);
        const bounds = outerRailBoundsAtY(y, geom);
        ctx.strokeStyle = `rgba(56, 189, 248, ${0.08 + p * 0.28})`;
        ctx.beginPath();
        ctx.moveTo(bounds.left, y);
        ctx.lineTo(bounds.right, y);
        ctx.stroke();
      }

      // Subtle speed lines along outer flanks
      if (active) {
        const speedNorm = Math.min(1, gateSpeedRef.current / 0.65);
        ctx.lineWidth = 1.5;
        for (let i = 0; i < 6; i++) {
          const t = (i / 6 + trackOffsetRef.current * 1.4) % 1;
          const p = Math.pow(t, 2);
          const y1 = geom.horizonY + p * (height - geom.horizonY);
          const y2 = Math.min(height, y1 + 14 + p * 34);
          const b1 = outerRailBoundsAtY(y1, geom);
          const b2 = outerRailBoundsAtY(y2, geom);
          const offset1 = 18 + p * 44;
          const offset2 = 22 + p * 54;
          ctx.strokeStyle = `rgba(56, 189, 248, ${0.12 + speedNorm * p * 0.25})`;
          ctx.beginPath();
          ctx.moveTo(b1.left - offset1, y1);
          ctx.lineTo(b2.left - offset2, y2);
          ctx.moveTo(b1.right + offset1, y1);
          ctx.lineTo(b2.right + offset2, y2);
          ctx.stroke();
        }
      }

      // Lane rails & inner dividers (exact geometry)
      ([-1.5, -0.5, 0.5, 1.5] as const).forEach((edge) => {
        const isOuter = Math.abs(edge) === 1.5;
        const xTop = geom.vanishingX + edge * geom.trackWidthHorizon;
        const xBot = geom.vanishingX + edge * geom.laneWidthBottom;
        ctx.strokeStyle = isOuter ? "#38BDF8" : "rgba(148, 163, 184, 0.35)";
        ctx.lineWidth = isOuter ? 3 : 1.5;
        ctx.beginPath();
        ctx.moveTo(xTop, geom.horizonY);
        ctx.lineTo(xBot, height);
        ctx.stroke();
      });

      // Lane number markers near bottom
      const markerY = height - 18;
      ([-1, 0, 1] as const).forEach((lane) => {
        const cx = laneCenterX(lane, markerY, geom);
        ctx.font = "700 11px monospace";
        ctx.fillStyle = lane === activeLane ? "rgba(56, 189, 248, 0.9)" : "rgba(148, 163, 184, 0.45)";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(`[${lane + 2}]`, cx, markerY);
      });

      // 3. Draw Approaching or Impacting Gates (STRICTLY BOUNDED INSIDE PERSPECTIVE LANES + ZERO SPOILER!)
      const activeImpact = impactRef.current;
      const gateQ = activeImpact ? activeImpact.question : questionsRef.current[simRef.current.qIdx];
      const gz = activeImpact ? 0.06 : gateZRef.current;
      const gatePhase: GatePhase = activeImpact ? activeImpact.phase : "approaching";

      if (gateQ && gz >= 0.04 && gz < 0.995) {
        const options = gateQ.options;
        const correctIdx = options.findIndex(
          (o) => o.trim().toLowerCase() === gateQ.correct.trim().toLowerCase(),
        );

        ([-1, 0, 1] as const).forEach((lane) => {
          const rect = gateRectForLane(lane, gz, geom);
          const optText = options[lane + 1] ?? "";
          const isChosen = activeImpact ? activeImpact.chosenLane === lane : false;
          const isCorrect = correctIdx === lane + 1;
          const style = gateVisualStyle(gatePhase, isChosen, isCorrect);

          const radius = Math.max(4, Math.min(14, rect.width * 0.1));
          ctx.save();
          ctx.fillStyle = style.fill;
          ctx.strokeStyle = style.stroke;
          ctx.lineWidth = Math.max(1.5, Math.min(3.5, rect.width * 0.02));
          if (style.glow !== "transparent") {
            ctx.shadowColor = style.glow;
            ctx.shadowBlur = Math.min(16, rect.width * 0.1);
          }

          ctx.beginPath();
          ctx.roundRect(rect.x, rect.y, rect.width, rect.height, [radius, radius, 4, 4]);
          ctx.fill();
          ctx.stroke();
          ctx.restore();

          // Option label clipped/fitted strictly inside gate width
          if (rect.width >= 26) {
            ctx.save();
            ctx.fillStyle = style.labelColor;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            drawFittedGateLabel(
              ctx,
              optText,
              rect.centerX,
              rect.y + rect.height * 0.5,
              rect.width - 10,
              Math.max(12, rect.width * 0.165),
            );
            ctx.restore();
          }
        });
      }

      // 4. Draw Player Avatar (aligned with exact laneCenterX at playerY + smooth lean/tilt!)
      const playerX = laneCenterX(playerCurrentXRef.current, geom.playerY, geom);
      const tiltRad = (playerLaneRef.current - playerCurrentXRef.current) * 0.28;
      const bobY = active ? Math.abs(Math.sin(time * 0.015)) * 5 : 0;
      const runnerY = geom.playerY - bobY;

      // Ground shadow
      ctx.fillStyle = "rgba(0, 0, 0, 0.5)";
      ctx.beginPath();
      ctx.ellipse(playerX, geom.playerY + 6, 26, 8, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.translate(playerX, runnerY);
      ctx.rotate(tiltRad);

      // Runner torso
      ctx.shadowColor = "#10B981";
      ctx.shadowBlur = 14;
      ctx.fillStyle = "#10B981";
      ctx.beginPath();
      ctx.roundRect(-15, -52, 30, 38, 8);
      ctx.fill();

      // Helmet
      ctx.fillStyle = "#0F172A";
      ctx.beginPath();
      ctx.arc(0, -64, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#34D399";
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Visor
      ctx.fillStyle = "#38BDF8";
      ctx.shadowColor = "#38BDF8";
      ctx.shadowBlur = 8;
      ctx.fillRect(-8, -67, 16, 5);

      // Animated running legs
      const stride = active ? Math.sin(time * 0.019) * 12 : 0;
      ctx.strokeStyle = "#34D399";
      ctx.lineWidth = 4.5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-7, -14);
      ctx.lineTo(-7 + stride, 4);
      ctx.moveTo(7, -14);
      ctx.lineTo(7 - stride, 4);
      ctx.stroke();
      ctx.restore();

      // 5. Particles
      for (let i = particlesRef.current.length - 1; i >= 0; i--) {
        const p = particlesRef.current[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 260 * dt;
        p.alpha -= dt * 2.1;
        if (p.alpha <= 0) {
          particlesRef.current.splice(i, 1);
        } else {
          ctx.fillStyle = p.color;
          ctx.globalAlpha = Math.max(0, p.alpha);
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }

      // 6. Floating Score / Combo Popups
      for (let i = popupsRef.current.length - 1; i >= 0; i--) {
        const pop = popupsRef.current[i];
        pop.y += pop.vy * dt;
        pop.alpha -= dt * 1.15;
        if (pop.alpha <= 0) {
          popupsRef.current.splice(i, 1);
        } else {
          ctx.save();
          ctx.globalAlpha = Math.max(0, pop.alpha);
          ctx.textAlign = "center";
          ctx.font = "900 22px Inter, system-ui, sans-serif";
          ctx.fillStyle = pop.color;
          ctx.fillText(pop.text, pop.x, pop.y);
          if (pop.subtext) {
            ctx.font = "800 13px Inter, system-ui, sans-serif";
            ctx.fillStyle = "#F8FAFC";
            ctx.fillText(pop.subtext, pop.x, pop.y + 20);
          }
          ctx.restore();
        }
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(drawFrame);
    };

    rafId = window.requestAnimationFrame(drawFrame);
    return () => window.cancelAnimationFrame(rafId);
  }, [finishRun, spawnParticles, spawnPopup]);

  const multiplier = comboMultiplierForStreak(streak);
  const accuracy = answeredCount > 0 ? Math.round((correctCount / answeredCount) * 100) : 0;
  const activeDeckLabel =
    deckSource.kind === "all"
      ? t("allTopics")
      : deckSource.kind === "category"
        ? deckSource.category
        : deckSource.kind === "missed"
          ? t("missedTitle")
          : deckSource.title;

  const canSpeakPrompt = Boolean(
    currentQuestion &&
    currentQuestion.questionType !== "fill_blank" &&
    (currentQuestion.speak || currentQuestion.audioUrl),
  );

  const handlePlayPromptAudio = () => {
    if (!currentQuestion || !canSpeakPrompt) return;
    void getPronunciationEngine().play({
      text: currentQuestion.speak || "",
      audioUrl: currentQuestion.audioUrl ?? undefined,
      repeat: 1,
      owner: "vocab-runner",
    });
  };

  const difficultyLabel = (level: RunnerDifficulty) =>
    level === "relaxed" ? t("diffRelaxed") : level === "turbo" ? t("diffTurbo") : t("diffStandard");

  const backHref =
    deckSource.kind === "assignment"
      ? `/vocabulary/assignment/${encodeURIComponent(deckSource.assignmentId)}`
      : deckSource.kind === "vocab_set"
        ? `/vocabulary/${encodeURIComponent(deckSource.setId)}`
        : "/vocabulary";
  const backLabel =
    deckSource.kind === "assignment"
      ? t("backToAssignment")
      : deckSource.kind === "vocab_set"
        ? t("backToSet")
        : t("backToVocab");

  return (
    <div className="relative mx-auto flex w-full max-w-5xl min-w-0 flex-col items-center select-none" data-testid="vocab-runner-game">
      {/* Compact Game HUD */}
      <div className="mb-2 flex w-full min-w-0 flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-surface/95 px-3 py-1.5 sm:px-4 shadow-md backdrop-blur-md">
        <div className="flex items-center gap-2.5 sm:gap-3">
          <Link
            href={backHref}
            className="inline-flex items-center gap-1 text-xs font-semibold text-fg-muted hover:text-fg transition whitespace-nowrap"
          >
            <ArrowLeft className="h-4 w-4" />
            <span className="hidden sm:inline">{backLabel}</span>
          </Link>

          {/* Hearts (Lives) */}
          <div className="flex items-center gap-1" aria-label={`Lives: ${lives} of ${RUNNER_MAX_LIVES}`} data-testid="runner-lives">
            {[1, 2, 3].map((heart) => (
              <Heart
                key={heart}
                className={`h-4 w-4 sm:h-5 sm:w-5 transition-all duration-200 ${
                  heart <= lives
                    ? "fill-red-500 text-red-500 scale-100"
                    : "fill-slate-700/40 text-slate-600/40 scale-90"
                }`}
              />
            ))}
          </div>

          {/* Streak & Combo Multiplier */}
          {streak > 0 && (
            <div
              data-testid="runner-combo"
              className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/40 px-2.5 py-0.5 text-xs font-black text-amber-500"
            >
              <Flame className="h-3.5 w-3.5 fill-current" />
              <span>{streak}</span>
              {multiplier > 1 && <span className="ml-0.5 text-emerald-500">x{multiplier}</span>}
            </div>
          )}
        </div>

        {/* Progress, Score & Controls */}
        <div className="flex items-center gap-2.5 sm:gap-4">
          <div className="text-right">
            <span className="hidden sm:block text-[10px] uppercase font-bold tracking-wider text-fg-muted">{t("progress")}</span>
            <p className="font-mono text-xs sm:text-sm font-bold text-fg tabular-nums" data-testid="runner-progress">
              {Math.min(currentQIndex + 1, questions.length)}/{questions.length}
            </p>
          </div>
          <div className="text-right">
            <span className="hidden sm:block text-[10px] uppercase font-bold tracking-wider text-fg-muted">{t("score")}</span>
            <p className="font-mono text-base sm:text-lg font-black text-success tabular-nums" data-testid="runner-score">
              {score}
            </p>
          </div>

          {isPlaying && !isGameOver && (
            <button
              type="button"
              onClick={togglePause}
              aria-label={isPaused ? t("resumeLabel") : t("pauseLabel")}
              data-testid="runner-pause-btn"
              className="rounded-xl border border-border bg-bg-subtle p-1.5 sm:p-2 text-fg-muted hover:text-fg hover:border-border-strong transition"
              title={t("pausedHint")}
            >
              {isPaused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
            </button>
          )}

          <button
            type="button"
            onClick={() => setSoundEnabled((v) => !v)}
            aria-label={soundEnabled ? t("muteLabel") : t("unmuteLabel")}
            data-testid="runner-mute-btn"
            className="rounded-xl border border-border bg-bg-subtle p-1.5 sm:p-2 text-fg-muted hover:text-fg hover:border-border-strong transition"
          >
            {soundEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Prompt Card (High-contrast, Compact & Anti-Spoiler Audio) */}
      {isPlaying && !isGameOver && currentQuestion && (
        <div
          className="mb-2 w-full rounded-card border border-brand/35 bg-surface/95 px-4 py-2 text-center shadow-md backdrop-blur-md"
          data-testid="runner-prompt-card"
        >
          <div className="flex items-center justify-center gap-2 mb-0.5">
            <span className="rounded-full bg-brand-subtle border border-brand/30 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-brand-subtle-fg">
              {currentQuestion.category}
            </span>
            <span className="text-[10px] font-semibold uppercase text-fg-muted">
              {difficultyLabel(difficulty)}
            </span>
            {currentQuestion.pronunciation && (
              <span className="text-[10px] font-mono text-fg-muted">{currentQuestion.pronunciation}</span>
            )}
          </div>
          <div className="flex items-center justify-center gap-2 min-w-0">
            <h2 className="text-sm sm:text-xl font-black text-fg tracking-tight line-clamp-2 break-words max-w-2xl">
              {currentQuestion.questionType === "audio" ? t("listenPrompt") : currentQuestion.prompt}
            </h2>
            {canSpeakPrompt && (
              <button
                type="button"
                onClick={handlePlayPromptAudio}
                data-testid="runner-prompt-audio-btn"
                aria-label={t("listenWord")}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-brand/40 bg-brand-subtle px-2.5 py-1 text-xs font-bold text-brand-subtle-fg hover:bg-brand/15 transition"
              >
                <Volume2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{t("listenWord")}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main 3-Lane Perspective Viewport */}
      <div
        ref={viewportRef}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onClick={handleViewportClick}
        className={`relative mx-auto w-full aspect-[16/9] overflow-hidden rounded-2xl sm:rounded-3xl border border-border-strong shadow-2xl bg-slate-950 touch-none select-none cursor-pointer ${
          isPlaying && !isGameOver
            ? "max-h-[min(520px,calc(100dvh-290px))] max-w-[min(100%,calc((100dvh-290px)*16/9))]"
            : "min-h-[430px] sm:min-h-0 max-h-[min(560px,calc(100dvh-160px))]"
        }`}
      >
        <canvas
          ref={canvasRef}
          width={960}
          height={540}
          className="h-full w-full object-contain"
        />

        {/* Wrong-gate Correct-Answer Flash Banner */}
        {isPlaying && !isGameOver && wrongFlashBanner && (
          <div
            role="status"
            data-testid="runner-wrong-flash"
            className="pointer-events-none absolute top-3 inset-x-0 flex justify-center px-4"
          >
            <div className="rounded-full border border-emerald-400/50 bg-slate-950/90 px-4 py-1.5 text-xs sm:text-sm font-bold text-emerald-300 shadow-lg backdrop-blur-md">
              {wrongFlashBanner}
            </div>
          </div>
        )}

        {/* Controls Footer Pill while Playing */}
        {isPlaying && !isPaused && !isGameOver && (
          <div className="pointer-events-none absolute inset-x-0 bottom-2.5 flex justify-center px-4">
            <div className="inline-flex items-center gap-2.5 rounded-full bg-slate-950/75 px-3.5 py-1 text-[10px] sm:text-xs font-medium text-slate-300 border border-white/10 backdrop-blur-md">
              <span>{t("controlsHint")}</span>
            </div>
          </div>
        )}

        {/* Start Screen Overlay with Mode Tabs (Quick Mix / Assigned Homework / Exam Sets / My Saved & Missed) */}
        {!isPlaying && !isGameOver && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/88 backdrop-blur-md p-4 sm:p-6 text-center overflow-y-auto cursor-default"
            data-testid="runner-start-screen"
          >
            <div className="w-full max-w-2xl space-y-3.5">
              <div className="space-y-1">
                <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-500 to-emerald-500 text-white shadow-lg">
                  <Zap className="h-5 w-5 fill-current" />
                </div>
                <h1 className="text-xl sm:text-2xl font-black tracking-tight text-white">
                  {t("title")}
                </h1>
                <p className="text-xs text-slate-300 max-w-md mx-auto">
                  {t("subtitle")}
                </p>
              </div>

              {/* Mode Tabs */}
              <div className="flex flex-wrap items-center justify-center gap-1.5" role="tablist">
                {(
                  [
                    { id: "quick_mix", label: t("tabQuickMix"), icon: Zap },
                    { id: "assigned", label: t("tabAssigned"), icon: ClipboardCheck, count: vocabAssignments.length },
                    { id: "exam_tracks", label: t("tabExamTracks"), icon: GraduationCap },
                    { id: "missed", label: t("tabMissed"), icon: Sparkles, count: missedWordsCount },
                  ] as Array<{ id: StartTabId; label: string; icon: React.ElementType; count?: number }>
                ).map((tab) => {
                  const Icon = tab.icon;
                  const active = startTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-testid={`runner-tab-${tab.id}`}
                      onClick={() => {
                        setStartTab(tab.id);
                        setEmptyDeckWarning(null);
                        if (tab.id === "missed") {
                          setDeckSource({ kind: "missed" });
                        }
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                        active
                          ? "border-emerald-400 bg-emerald-500/20 text-white"
                          : "border-white/15 bg-white/5 text-slate-300 hover:bg-white/10"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{tab.label}</span>
                      {typeof tab.count === "number" && tab.count > 0 && (
                        <span className="rounded-full bg-emerald-500/30 px-1.5 py-0.2 text-[10px] text-emerald-200 tabular-nums">
                          {tab.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Tab Panel: Quick Mix + Vocab Set Picker */}
              {startTab === "quick_mix" && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-center gap-1.5">
                    {BUILTIN_CATEGORIES.map((cat) => {
                      const selected =
                        (cat.id === "all" && deckSource.kind === "all") ||
                        (deckSource.kind === "category" && deckSource.category === cat.id);
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() =>
                            setDeckSource(cat.id === "all" ? { kind: "all" } : { kind: "category", category: cat.id })
                          }
                          data-testid={`runner-deck-${cat.id.toLowerCase().replace(/\s+/g, "-")}`}
                          className={`rounded-full border px-3 py-1 text-xs font-semibold transition ${
                            selected
                              ? "border-sky-400 bg-sky-500/25 text-white"
                              : "border-white/15 bg-white/5 text-slate-300 hover:bg-white/10"
                          }`}
                        >
                          {t(cat.msgKey)}
                        </button>
                      );
                    })}
                  </div>

                  {vocabSets.length > 0 && (
                    <div className="mx-auto flex max-w-sm items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 py-1.5">
                      <BookOpen className="h-4 w-4 shrink-0 text-emerald-400" />
                      <select
                        aria-label={t("chooseSetLabel")}
                        data-testid="runner-vocab-set-select"
                        value={deckSource.kind === "vocab_set" ? deckSource.setId : ""}
                        onChange={(e) => {
                          const chosen = vocabSets.find((s) => s.id === e.target.value);
                          if (chosen) {
                            setDeckSource({ kind: "vocab_set", setId: chosen.id, title: chosen.title });
                          } else {
                            setDeckSource({ kind: "all" });
                          }
                        }}
                        className="w-full bg-transparent text-xs font-medium text-white focus:outline-none"
                      >
                        <option value="" className="bg-slate-900 text-slate-200">
                          {t("chooseSetPlaceholder")}
                        </option>
                        {vocabSets.map((s) => (
                          <option key={s.id} value={s.id} className="bg-slate-900 text-white">
                            {s.title}{s.wordCount ? ` (${t("wordsCount", { count: s.wordCount })})` : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

              {/* Tab Panel: Assigned Vocabulary Homework */}
              {startTab === "assigned" && (
                <div className="mx-auto max-w-lg space-y-2" data-testid="runner-assigned-list">
                  {vocabAssignments.length === 0 && deckSource.kind !== "assignment" ? (
                    <p className="rounded-xl border border-white/10 bg-white/5 p-3 text-xs text-slate-300">
                      {t("noAssignments")}
                    </p>
                  ) : (
                    <div className="grid max-h-36 gap-1.5 overflow-y-auto text-left">
                      {vocabAssignments.map((a) => {
                        const selected = deckSource.kind === "assignment" && deckSource.assignmentId === a.id;
                        return (
                          <button
                            key={a.id}
                            type="button"
                            data-testid={`runner-assignment-${a.id}`}
                            onClick={() =>
                              setDeckSource({
                                kind: "assignment",
                                assignmentId: a.id,
                                title: a.title,
                                groupName: a.cohort_name,
                                minPassPercent: a.min_pass_percent,
                              })
                            }
                            className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs transition ${
                              selected
                                ? "border-emerald-400 bg-emerald-500/20 text-white"
                                : "border-white/15 bg-white/5 text-slate-200 hover:bg-white/10"
                            }`}
                          >
                            <div className="min-w-0">
                              <p className="font-bold truncate">{a.title}</p>
                              <p className="text-[11px] text-slate-300">
                                {t("assignmentBanner", { group: a.cohort_name, percent: a.min_pass_percent })}
                              </p>
                            </div>
                            <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] uppercase font-bold">
                              {a.status}
                            </span>
                          </button>
                        );
                      })}
                      {deckSource.kind === "assignment" &&
                        !vocabAssignments.some((a) => a.id === deckSource.assignmentId) && (
                          <div className="rounded-xl border border-emerald-400 bg-emerald-500/20 px-3 py-2 text-xs text-white">
                            <p className="font-bold">{deckSource.title}</p>
                            {deckSource.groupName && (
                              <p className="text-[11px] text-slate-200">
                                {t("assignmentBanner", {
                                  group: deckSource.groupName,
                                  percent: deckSource.minPassPercent ?? 70,
                                })}
                              </p>
                            )}
                          </div>
                        )}
                    </div>
                  )}
                </div>
              )}

              {/* Tab Panel: Exam Tracks (IELTS / Multilevel / Digital SAT) */}
              {startTab === "exam_tracks" && (
                <div className="mx-auto grid max-w-xl grid-cols-1 sm:grid-cols-3 gap-2" data-testid="runner-exam-tracks">
                  {EXAM_TRACK_CARDS.map((card) => {
                    const selected = deckSource.kind === "exam_track" && deckSource.track === card.id;
                    return (
                      <button
                        key={card.id}
                        type="button"
                        data-testid={`runner-track-${card.id}`}
                        onClick={() =>
                          setDeckSource({ kind: "exam_track", track: card.id, title: t(card.titleKey) })
                        }
                        className={`rounded-xl border p-3 text-left transition ${
                          selected
                            ? "border-sky-400 bg-sky-500/25 text-white"
                            : "border-white/15 bg-white/5 text-slate-200 hover:bg-white/10"
                        }`}
                      >
                        <p className="text-xs font-black">{t(card.titleKey)}</p>
                        <p className="mt-1 text-[11px] text-slate-300 leading-snug">{t(card.descKey)}</p>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Tab Panel: My Saved / Missed Words */}
              {startTab === "missed" && (
                <div className="mx-auto max-w-md rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 text-xs text-slate-200" data-testid="runner-missed-panel">
                  <p className="font-bold text-white">{t("missedTitle")}</p>
                  <p className="mt-1 text-[11px] text-slate-300">
                    {missedWordsCount > 0 ? t("missedReady", { count: missedWordsCount }) : t("missedEmpty")}
                  </p>
                </div>
              )}

              {emptyDeckWarning && (
                <p role="alert" className="mx-auto max-w-md rounded-xl border border-amber-400/40 bg-amber-500/15 px-3 py-2 text-xs text-amber-200">
                  {emptyDeckWarning}
                </p>
              )}

              {/* Difficulty Selector */}
              <div className="inline-flex rounded-xl border border-white/15 bg-white/5 p-1" role="group" aria-label={t("difficulty")}>
                {(["relaxed", "standard", "turbo"] as RunnerDifficulty[]).map((level) => (
                  <button
                    key={level}
                    type="button"
                    onClick={() => setDifficulty(level)}
                    data-testid={`runner-difficulty-${level}`}
                    className={`rounded-lg px-3 py-1 text-xs font-bold transition ${
                      difficulty === level
                        ? "bg-emerald-500 text-slate-950"
                        : "text-slate-300 hover:text-white"
                    }`}
                  >
                    {difficultyLabel(level)}
                  </button>
                ))}
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => void startGame()}
                  data-testid="runner-start-btn"
                  className="inline-flex items-center gap-2.5 rounded-2xl bg-gradient-to-r from-emerald-500 to-sky-500 hover:from-emerald-400 hover:to-sky-400 text-slate-950 font-black px-8 py-3 text-sm sm:text-base shadow-xl transition cursor-pointer hover:scale-[1.02] active:scale-95"
                >
                  <Play className="h-5 w-5 fill-current" />
                  <span>{t("startRun", { deck: activeDeckLabel })}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Pause Overlay */}
        {isPlaying && isPaused && !isGameOver && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/80 backdrop-blur-sm p-6 text-center cursor-default"
            data-testid="runner-pause-overlay"
          >
            <h2 className="text-2xl font-black text-white mb-2">{t("paused")}</h2>
            <p className="text-xs text-slate-300 mb-5">{t("pausedHint")}</p>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={togglePause}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold px-6 py-2.5 text-sm shadow-lg transition"
              >
                <Play className="h-4 w-4 fill-current" />
                {t("resume")}
              </button>
              <button
                type="button"
                onClick={() => {
                  isPlayingRef.current = false;
                  isPausedRef.current = false;
                  setIsPlaying(false);
                  setIsPaused(false);
                }}
                className="rounded-xl border border-white/20 bg-white/10 hover:bg-white/15 text-white font-semibold px-5 py-2.5 text-sm transition"
              >
                {t("changeDeck")}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Touch & Tap 3-Lane Controls (Portrait Mobile & Desktop Direct Jump) */}
      {isPlaying && !isGameOver && currentQuestion && (
        <div
          className="mt-2 grid w-full max-w-2xl grid-cols-3 gap-1.5 sm:gap-2"
          role="group"
          aria-label={t("controlsHint")}
          data-testid="runner-lane-controls"
        >
          {([-1, 0, 1] as LaneIndex[]).map((lane, idx) => {
            const rawOpt = currentQuestion.options[idx] ?? "";
            const label = conciseRunnerLabel(rawOpt, 24);
            const selected = activeLane === lane;
            return (
              <button
                key={lane}
                type="button"
                disabled={isPaused}
                onClick={() => setLaneDirect(lane)}
                data-testid={`runner-lane-btn-${idx + 1}`}
                aria-pressed={selected}
                className={`flex min-h-[52px] min-w-0 flex-col items-center justify-center rounded-xl border px-2 py-2 text-center transition active:scale-95 ${
                  selected
                    ? "border-brand bg-brand-subtle text-brand-subtle-fg font-bold"
                    : "border-border bg-surface text-fg hover:bg-surface-hover font-semibold"
                }`}
              >
                <span className="text-[10px] font-mono uppercase text-fg-muted">{idx + 1}</span>
                <span className="line-clamp-2 break-words text-xs sm:text-sm leading-tight">
                  {label}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* End-of-Run Summary Modal */}
      {isGameOver && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 backdrop-blur-md p-4 text-center cursor-default"
          data-testid="runner-summary"
        >
          <div className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-3xl border border-border-strong bg-surface p-5 sm:p-6 shadow-2xl text-center text-fg">
              <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/15 border border-amber-500/30">
                <Trophy className="h-6 w-6 text-amber-500" />
              </div>

              <h2 className="text-xl sm:text-2xl font-black text-fg">{t("runComplete")}</h2>

              {isNewHighScore && (
                <div className="mt-1 inline-flex items-center gap-1 rounded-full bg-amber-500/20 border border-amber-500/40 px-3 py-0.5 text-xs font-black text-amber-500">
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{t("newHighScore")}</span>
                </div>
              )}

              {/* Stats Grid: Score, Accuracy, Best Streak, Distance */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 my-4">
                <div className="rounded-xl bg-bg-subtle border border-border p-2.5">
                  <span className="text-[10px] uppercase font-bold text-fg-muted">{t("score")}</span>
                  <p className="font-mono text-lg font-black text-success tabular-nums">{score}</p>
                </div>
                <div className="rounded-xl bg-bg-subtle border border-border p-2.5">
                  <span className="text-[10px] uppercase font-bold text-fg-muted">{t("accuracy")}</span>
                  <p className="font-mono text-lg font-black text-fg tabular-nums">{accuracy}%</p>
                </div>
                <div className="rounded-xl bg-bg-subtle border border-border p-2.5">
                  <span className="text-[10px] uppercase font-bold text-fg-muted">{t("bestStreak")}</span>
                  <p className="font-mono text-lg font-black text-amber-500 tabular-nums">{bestStreak}</p>
                </div>
                <div className="rounded-xl bg-bg-subtle border border-border p-2.5">
                  <span className="text-[10px] uppercase font-bold text-fg-muted">{t("distance")}</span>
                  <p className="font-mono text-lg font-black text-brand tabular-nums">{distance}m</p>
                </div>
              </div>

              {/* Assignment completion status */}
              {deckSource.kind === "assignment" && assignmentCompleted && (
                <div
                  data-testid="runner-assignment-status"
                  className={`mb-3 rounded-xl border px-3.5 py-2 text-xs font-semibold ${
                    assignmentPassed
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-500"
                      : "border-amber-500/40 bg-amber-500/10 text-amber-500"
                  }`}
                >
                  {assignmentPassed
                    ? t("assignmentPassed")
                    : t("assignmentRecorded", { percent: deckSource.minPassPercent ?? 70 })}
                </div>
              )}

              {/* XP Sync Banner */}
              <div className="mb-4 flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs">
                <div className="flex items-center gap-2 font-bold text-emerald-500">
                  <Zap className="h-4 w-4 fill-current" />
                  <span>{isSaving ? t("syncingXp") : saveMessage ?? `+${xpEarned} XP`}</span>
                </div>
                {totalXp !== null && (
                  <span className="font-mono font-bold text-fg">{t("totalXp", { xp: totalXp })}</span>
                )}
              </div>

              {/* Missed Words Review + One-Click Retry Missed Words */}
              {mistakes.length > 0 && (
                <div className="mb-4 max-h-32 overflow-y-auto rounded-xl bg-bg-subtle border border-border p-3 text-left" data-testid="runner-missed-words">
                  <span className="text-[10px] uppercase font-bold text-fg-muted block mb-1.5">
                    {t("missedWordsCount", { count: mistakes.length })}
                  </span>
                  <div className="space-y-1.5">
                    {mistakes.map((m, idx) => (
                      <div key={idx} className="flex items-start justify-between gap-2 border-b border-border/60 pb-1 last:border-0 text-xs">
                        <div className="min-w-0">
                          <p className="font-semibold text-fg truncate">{m.prompt}</p>
                          <p className="text-[11px] text-danger">{t("yourChoice", { chosen: m.chosen })}</p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="font-bold text-success">✓ {m.correct}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Actions */}
              <div className="flex flex-wrap items-center gap-2">
                {mistakes.length > 0 && (
                  <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={handleRetryMissedWords}
                      data-testid="runner-retry-missed-btn"
                      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-control border border-warning-border bg-warning-bg hover:bg-warning/20 text-warning font-bold py-2.5 px-4 text-sm transition cursor-pointer"
                    >
                      <RotateCcw className="h-4 w-4" />
                      <span>{t("retryMissed")}</span>
                    </button>
                    <Link
                      href="/vocabulary/srs?queue=weak&start=1"
                      data-testid="runner-drill-srs-link"
                      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-control border border-brand/35 bg-brand-subtle hover:bg-brand/15 text-brand-subtle-fg font-bold py-2.5 px-4 text-sm transition"
                    >
                      <Sparkles className="h-4 w-4" />
                      <span>{t("drillMissedInSrs")}</span>
                    </Link>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => void startGame()}
                  className="flex-1 min-h-11 inline-flex items-center justify-center gap-2 rounded-control bg-brand hover:bg-brand-hover text-brand-fg font-bold py-2.5 px-4 text-sm shadow-md transition cursor-pointer"
                >
                  <RotateCcw className="h-4 w-4" />
                  <span>{t("playAgain")}</span>
                </button>

                {(deckSource.kind === "assignment" || deckSource.kind === "vocab_set") ? (
                  <Link
                    href={backHref}
                    data-testid="runner-back-source-link"
                    className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-control border border-border-strong bg-bg-subtle hover:bg-surface-hover text-fg font-semibold py-2.5 px-4 text-sm transition"
                  >
                    <ArrowLeft className="h-4 w-4" />
                    <span>{backLabel}</span>
                  </Link>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      isGameOverRef.current = false;
                      setIsGameOver(false);
                    }}
                    className="min-h-11 rounded-control border border-border-strong bg-bg-subtle hover:bg-surface-hover text-fg font-semibold py-2.5 px-4 text-sm transition cursor-pointer"
                  >
                    {t("changeDeck")}
                  </button>
                )}

                <a
                  href={`https://t.me/share/url?url=${encodeURIComponent("https://bestwayec.uz/en/vocabulary/runner")}&text=${encodeURIComponent(
                    `Subway Vocab Runner: ${score} pts (${accuracy}% accuracy, ${bestStreak} streak)!`,
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-control border border-brand/35 bg-brand-subtle hover:bg-brand/15 text-brand-subtle-fg font-bold py-2.5 px-3.5 text-sm transition"
                >
                  <Send className="h-4 w-4" />
                </a>
              </div>
            </div>
          </div>
        )}
    </div>
  );
}
