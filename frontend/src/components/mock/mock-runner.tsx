"use client";

import * as React from "react";
import {
  AlertTriangle,
  Camera,
  Clock,
  CheckCircle2,
  Keyboard,
  Contrast,
  Flag,
  Loader2,
  Send,
  StickyNote,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import { useTheme } from "@/components/theme-provider";
import { StrictErrorBoundary } from "@/components/common/StrictErrorBoundary";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { ErrorState, Skeleton } from "@/components/ui/feedback";
import {
  useAdvanceMockSection,
  useAudioTimestamps,
  useBulkMockAnswers,
  useFlagMockCheat,
  useMockExam,
  useReportLiveRoomProgress,
  useSubmitMock,
} from "@/hooks/use-mock";
import type {
  AudioTimestampItem,
  ExamSimulatorMode,
  MockAttemptDetail,
  MockExamDetail,
  MockQuestion,
  MockQuestionType,
  MockSection,
  MockSkill,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { ListeningAudio, UnifiedListeningExamBar, type UnifiedListeningPart } from "@/components/mock/listening-engine";
import {
  createInitialListeningState,
  isListeningTimerRunning,
  loadListeningExamState,
  recoverListeningExamState,
  saveListeningExamState,
  transitionListeningState,
  type ListeningExamState,
} from "@/lib/listening-exam-machine";
import { GappedContent, hasGappedDocument, sanitizeGappedContent } from "@/components/mock/gapped-content";
import { MultilevelListening, MultilevelRecorder, type MediaPhase } from './multilevel-media';
import { SpeakingRecorder } from './speaking-recorder';
import { microphonePermission, recordingFileName } from '@/lib/microphone';
import { canReuseMicReady, rememberMicReady } from '@/lib/mic-readiness';
import { api } from '@/lib/api-client';
import { hasPendingRecordings, hasActiveRecording } from '@/lib/durable-recordings';
import { MatchingOptionBank, ObjectiveQuestionInput } from './objective-question-input';
import { sharedMatchingOptions, usedMatchingOptions } from '@/lib/objective-question';
import { MultilevelSectionProgress, MultilevelTaskMeta, MultilevelTaskProgress, multilevelTaskLabels, multilevelTaskName, isExplainedSaveError, studentSaveErrorMessage, studentSubmitMessage, studentSubmitNeedsReview } from './multilevel-student-ui';
import { MultilevelSubmitReview } from './multilevel-submit-review';
import { multilevelMissingWork } from '@/lib/multilevel-completeness';
import { isPartialPractice, practiceExam } from '@/lib/mock-practice';
import { ResponseProgress, WritingResponseGuide } from './exam-response-progress';
import { multilevelQuestionAnswered } from '@/lib/multilevel-completeness';
import { canSelectSpeakingPart, nextSpeakingTarget, requestSpeakingAutoStart } from '@/lib/speaking-sequence';
import { ExamIntegrityBanner, ExamLocker } from "./exam-locker";
import { ReadingSplitDivider, useReadingSplit, useWritingSplit } from "./reading-split-divider";
import type { ListeningSchedule } from "@/lib/listening-schedule";
import { ExamSessionGate, useExamSession } from "./exam-session-gate";
import { MicCheckModal } from "./mic-check-modal";
import { CbtSectionStepper } from "./cbt-section-stepper";
import { SectionTransitionModal } from "./section-transition-modal";
import {
  CBT_ANNOTATIONS_UPDATED_EVENT,
  CbtAnnotatedText,
  type CbtStickyNote,
  deleteAttemptNote,
  loadAttemptNotes,
  requestAnnotationJump,
  updateAttemptNote,
} from "./cbt-annotated-text";
import { SubmitConfirmModal } from "./submit-confirm-modal";
import { AdvanceConfirmModal } from "./advance-confirm-modal";
import { clipboardDecision, countWords, distinctWritingTaskContent, suggestedWritingMinutes, WRITING_AREA_ATTRIBUTE } from "@/lib/writing-rules";
import { ExamToolbar, type ExamToolbarHandle } from "./exam-toolbar";
import { examSettingsClasses, DEFAULT_EXAM_SETTINGS, EXAM_SETTINGS_EVENT, EXAM_VOLUME_EVENT, loadExamSettings, saveExamSettings, TEXT_ZOOM, timerAlert, timerTone, type ExamSettings } from "@/lib/exam-settings";
import { readLocal, resolveOnOpen, toDocument, touchLocal } from "@/lib/exam-workspace";
import { ExamNotesPanel } from "./exam-notes-panel";
import { VocabLookup, VOCAB_TEXT_ATTRIBUTE } from "./vocab-lookup";
import { RevealAnswer } from "./practice-tools";
import { RunnerTools, PhoneToolsRow, ClearAnswersDialog } from "./runner-tools";
import { ShortcutsDialog, useRunnerShortcuts } from "./runner-shortcuts";
import { highlightCurrentSelection } from "./cbt-annotated-text";
import {
  isMemoryEdit, loadQueue, persistEdit, readUnconfirmedSubmit, rememberUnconfirmedSubmit, removeEdit,
  type AnswerEdit, type AnswerReceipt, type QueuedAnswer,
} from "@/lib/answer-queue";
import { AnswerQueueBanner } from "./answer-queue-banner";
import { submitReview } from "@/lib/submit-review";
import { requestQuestionJump } from "./cbt-section-stepper";
import { ApiError } from "@/lib/api-client";
import { installHaptics } from "@/lib/haptics";
import { WritingImageOcr } from "./writing-image-ocr";
import { ErrorBoundary } from "@/components/common/error-boundary";
import { LoadErrorPanel } from "@/components/common/load-error-panel";
import { readPanelScroll, savePanelScroll } from "@/lib/smart-scroll";

const ESSAY = new Set<MockQuestionType>(["essay_task1", "essay_task2"]);

type SaveState = "idle" | "queued" | "saving" | "saved" | "retrying" | "error" | "offline" | "conflict";
/** The header also reports the hand-in and the locked state after the deadline. */
export type DisplaySaveState = SaveState | "submitting" | "submitted" | "locked";

const SAVE_LABEL: Record<DisplaySaveState, string> = {
  idle: "saveIdle", queued: "saveQueued", saving: "saveSaving", saved: "saveSaved", retrying: "saveRetrying",
  error: "saveError", offline: "saveOffline", conflict: "saveConflict", submitting: "saveSubmitting", submitted: "saveSubmitted", locked: "saveLocked",
};
export function saveLabelKey(state: DisplaySaveState, memoryOnly: boolean): string {
  // Offline edits are kept in this browser's storage unless storage is unavailable.
  if (state === "offline" && !memoryOnly) return "saveOfflineKept";
  return SAVE_LABEL[state];
}

/**
 * Shows "saving" only when a save takes longer than a moment, so the chip does not flash on every
 * keystroke. Every other state (including "waiting to save" and failures) is shown at once, so the
 * header never says "saved" before a receipt.
 */
export function useCalmSaveState(state: SaveState, delayMs = 700): SaveState {
  const [shown, setShown] = React.useState(state);
  React.useEffect(() => {
    if (state !== "saving" && state !== "retrying") {
      setShown(state);
      return;
    }
    const id = window.setTimeout(() => setShown(state), delayMs);
    return () => window.clearTimeout(id);
  }, [state, delayMs]);
  return shown;
}

function isExamTimeUp(error: unknown) {
  return error instanceof ApiError && ["MOCK_TIME_UP", "MOCK_SECTION_TIME_UP"].includes(error.code);
}

function isSubmitted(status: unknown): boolean {
  return status === "grading" || status === "completed";
}


/** Media backend proxy orqali oqadi — token httpOnly cookie'da */
const media = (path: string) => `/api/backend${path}`;

import { examContentUnits } from "@/lib/exam-content-units";
import { gapNumbersIn } from "@/components/exam-builder/reading-preview-model";
import { nextSectionOnTimeout } from "@/lib/section-timeout";
import { GroupImage } from "./group-image";
export { GroupImage };

function countAnswered(exam: MockExamDetail, answers: Record<string, string>, audio: Set<string>): number {
  let n = 0;
  for (const s of (exam?.sections || [])) {
    const groups = s?.groups || (s as any)?.parts || [];
    for (const g of groups) {
      for (const q of (g?.questions || [])) {
        if ((q.type as string) === "speaking_task" || (q.type as string) === "speaking" || (q as any).questionType === "speaking_prompt") {
          if (audio.has(q.id)) n++;
        } else if ((answers[q.id] ?? "").trim()) n++;
      }
    }
  }
  return n;
}

// Sections list their groups as `groups` (newer exams) or `parts` (older ones).
type SectionGroupShape = { title?: string | null; hasAudio?: boolean; questions?: Array<{ id: string; number?: number; displayNumber?: number | null; type?: unknown }> };
function sectionGroupsOf(section: unknown): SectionGroupShape[] {
  const value = section as { groups?: unknown; parts?: unknown } | null | undefined;
  if (value?.groups) return value.groups as SectionGroupShape[];
  return (value?.parts as SectionGroupShape[] | undefined) || [];
}

export function MockRunner({ attempt, refreshAttempt }: { attempt: MockAttemptDetail; refreshAttempt?: () => void }) {
  const t = useTranslations("mock");
  const tc = useTranslations("common");
  const tm = useTranslations("errorPanel");
  const tr = useTranslations("mock.runnerUx");
  const ts = useTranslations("mock.sectionStart");
  const examQ = useMockExam(attempt.examId);
  const audioTimestampsQ = useAudioTimestamps(attempt.examId);
  const exam = React.useMemo(() => practiceExam(examQ.data, attempt), [examQ.data, attempt]);
  const isSingleSection = Boolean(
    attempt.isSingleSection ||
    attempt.singleSection ||
    (attempt.flowMode ?? "single_skill") === "single_skill" ||
    (attempt.practiceScope?.skills && attempt.practiceScope.skills.length === 1) ||
    (exam && exam.sections.length === 1)
  );
  const targetSkill = (exam?.sections[0]?.skill || attempt.singleSection || (attempt.practiceScope?.skills?.[0])) as MockSkill | undefined;
  const partialPractice = attempt.flowMode === "partial_practice" || isSingleSection || isPartialPractice(attempt);
  const isFullTest = attempt.flowMode === "full_test" && !isSingleSection;
  const versioned = !!attempt.specificationVersion;

  // Simulator Mode ('cdi' | 'dtm') + CDI Contrast Theme + Notes Drawer + Fullscreen
  const [simulatorMode, setSimulatorMode] = React.useState<ExamSimulatorMode>("cdi");
  const { setTheme: setSiteTheme } = useTheme();
  // Text size, colours and volume chosen in Settings (persisted across exam routes).
  const [examSettings, setExamSettings] = React.useState<ExamSettings>(() => (typeof window === "undefined" ? DEFAULT_EXAM_SETTINGS : loadExamSettings()));
  const updateExamSettings = React.useCallback((next: ExamSettings) => { setExamSettings(next); saveExamSettings(next); }, []);
  React.useEffect(() => {
    const loaded = loadExamSettings();
    setExamSettings(loaded);
    if (loaded.theme !== "site") {
      setSiteTheme(loaded.theme);
    }
    const onSettingsSync = () => setExamSettings(loadExamSettings());
    const onStorage = (event: StorageEvent) => {
      if (event.key === "bw_exam_settings") setExamSettings(loadExamSettings());
    };
    window.addEventListener(EXAM_SETTINGS_EVENT, onSettingsSync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(EXAM_SETTINGS_EVENT, onSettingsSync);
      window.removeEventListener("storage", onStorage);
    };
  }, [setSiteTheme]);
  React.useEffect(() => {
    const onVolume = (event: Event) => {
      const volume = Number((event as CustomEvent<number>).detail);
      if (Number.isFinite(volume)) setExamSettings((current) => { const next = { ...current, volume }; saveExamSettings(next); return next; });
    };
    window.addEventListener(EXAM_VOLUME_EVENT, onVolume);
    return () => window.removeEventListener(EXAM_VOLUME_EVENT, onVolume);
  }, []);
  const [notesDrawerOpen, setNotesDrawerOpen] = React.useState(false);
  // Header panels and tools: Info (status and instructions), focus mode, word lookup (practice only), clear answers.
  const [infoOpen, setInfoOpen] = React.useState(false);
  const [focusMode, setFocusMode] = React.useState(false);
  // "?" lists the keyboard shortcuts; H highlights the selected text (N / P / F live in the stepper).
  const [shortcutsOpen, setShortcutsOpen] = React.useState(false);
  useRunnerShortcuts({
    help: () => setShortcutsOpen(true),
    highlight: () => { if (!highlightCurrentSelection()) toast.info(tr("highlightHint")); },
  });
  const [vocabOn, setVocabOn] = React.useState(false);
  const [clearOpen, setClearOpen] = React.useState(false);
  const toolbarRef = React.useRef<ExamToolbarHandle>(null);
  const [attemptNotes, setAttemptNotes] = React.useState<CbtStickyNote[]>([]);
  const [isFullscreen, setIsFullscreen] = React.useState(false);
  // Flags, highlights and notes are kept with the attempt on the server; the newer of the
  // server copy and this device's cache is shown when the exam opens.
  const [workspaceAtOpen] = React.useState(() => resolveOnOpen(attempt.id, attempt.annotations));
  const [flaggedQuestions, setFlaggedQuestions] = React.useState<Set<string>>(() => new Set(workspaceAtOpen.workspace.flags));
  // The question the student is on, remembered with its section so another section never shows it.
  const [activeQuestion, setActiveQuestion] = React.useState<{ section: string | null; number: number }>({ section: null, number: 1 });
  const [liveRoomId, setLiveRoomId] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const urlSim = params.get("simulator");
    const roomParam = params.get("room") || sessionStorage.getItem(`bw_live_room_${attempt.id}`);
    if (roomParam) {
      setLiveRoomId(roomParam);
    }
    const storedSim = sessionStorage.getItem("bw_simulator_mode");
    if (urlSim === "cdi" || urlSim === "dtm") {
      setSimulatorMode(urlSim);
    } else if (storedSim === "cdi" || storedSim === "dtm") {
      setSimulatorMode(storedSim);
    } else if (exam?.type === "multilevel") {
      setSimulatorMode("dtm");
    } else {
      setSimulatorMode("cdi");
    }
  }, [attempt.id, exam?.type]);

  // Send the workspace to the server one second after the last change; retried on the next
  // change or when the connection comes back. Failures never interrupt the exam.
  // Server clock offset, measured once when the attempt opens; edit times and deadlines are on the server clock.
  const [openingOffset] = React.useState(() => (attempt.serverTime ? Date.parse(attempt.serverTime) - Date.now() : 0));
  const serverOffsetRef = React.useRef(openingOffset);
  const workspacePending = React.useRef(workspaceAtOpen.push);
  const workspaceTimer = React.useRef<number | null>(null);
  const flagsRef = React.useRef(flaggedQuestions);
  const pushWorkspace = React.useCallback(() => {
    if (!workspacePending.current) return;
    const local = readLocal(attempt.id);
    const document = toDocument({ ...local, flags: [...flagsRef.current] });
    api.put(`/mock/attempts/${attempt.id}/annotations`, { annotations: document })
      .then(() => { workspacePending.current = false; })
      .catch(() => { workspacePending.current = true; });
  }, [attempt.id]);
  const scheduleWorkspace = React.useCallback(() => {
    workspacePending.current = true;
    touchLocal(attempt.id, [...flagsRef.current], Date.now() + serverOffsetRef.current);
    if (workspaceTimer.current) window.clearTimeout(workspaceTimer.current);
    workspaceTimer.current = window.setTimeout(pushWorkspace, 1000);
  }, [attempt.id, pushWorkspace]);
  React.useEffect(() => {
    if (workspaceAtOpen.push) pushWorkspace();
    window.addEventListener("online", pushWorkspace);
    return () => {
      window.removeEventListener("online", pushWorkspace);
      if (workspaceTimer.current) window.clearTimeout(workspaceTimer.current);
    };
  }, [pushWorkspace, workspaceAtOpen.push]);

  React.useEffect(() => {
    const syncNotes = () => setAttemptNotes(loadAttemptNotes(attempt.id));
    syncNotes();
    const changed = () => { syncNotes(); scheduleWorkspace(); };
    window.addEventListener(CBT_ANNOTATIONS_UPDATED_EVENT, changed);
    return () => window.removeEventListener(CBT_ANNOTATIONS_UPDATED_EVENT, changed);
  }, [attempt.id, scheduleWorkspace]);

  React.useEffect(() => {
    if (typeof document === "undefined") return;
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const toggleFullscreen = React.useCallback(async () => {
    if (typeof document === "undefined") return;
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore fullscreen permission errors
    }
  }, []);

  const toggleQuestionFlag = React.useCallback((qid: string) => {
    const next = new Set(flagsRef.current);
    if (next.has(qid)) next.delete(qid);
    else next.add(qid);
    flagsRef.current = next;
    setFlaggedQuestions(next);
    scheduleWorkspace();
  }, [scheduleWorkspace]);

  const bulk = useBulkMockAnswers(attempt.id);
  const submit = useSubmitMock(attempt.id);
  const flag = useFlagMockCheat(attempt.id);
  const advance = useAdvanceMockSection(attempt.id);
  const reportLiveProgress = useReportLiveRoomProgress(liveRoomId);
  const reportProgressMutate = reportLiveProgress.mutate;
  // Mutation wrappers change on every render; their callbacks stay stable.
  // Depending on a wrapper resets the 1500ms debounce on each 1000ms clock tick.
  const bulkMutateAsync = bulk.mutateAsync;
  const submitMutateAsync = submit.mutateAsync;
  const advanceMutateAsync = advance.mutateAsync;
  const flagMutate = flag.mutate;

  // Timed = exam-strict playback (full_test ham, single_skill ham).
  // Eslatma: `strict` clipboard/contextmenu bloklashni ham yoqadi — Timed
  // Reading/Writing single_skill da ham ataylab bloklanadi (exam sharti, izchil).
  const strict = attempt.mode === "timed";

  // Boshlang'ich javoblar + speaking audio holati (attempt'dan)
  const initial = React.useMemo(() => {
    const ans: Record<string, string> = {};
    const audio = new Set<string>();
    const durations: Record<string, number> = {};
    const revisions: Record<string, string | null> = {};
    for (const s of (attempt?.sections || [])) {
      const groups = s?.groups || (s as any)?.parts || [];
      for (const g of groups) {
        for (const q of (g?.questions || [])) {
          ans[q.id] = q.response ?? "";
          revisions[q.id] = q.answerRevision ?? null;
          if (q.hasAudio) audio.add(q.id);
          if (q.hasAudio && q.audioDurationMs != null) durations[q.id] = q.audioDurationMs;
        }
      }
    }
    return { ans, audio, durations, revisions };
  }, [attempt]);

  // Recover device edits over the last authorized server snapshot.
  const [queuedAtStart] = React.useState(() => loadQueue(attempt.id));
  const [answers, setAnswers] = React.useState<Record<string, string>>(() => {
    const merged = { ...initial.ans };
    for (const [questionId, entry] of Object.entries(queuedAtStart)) if (questionId in merged) merged[questionId] = entry.response;
    return merged;
  });
  const [audioSet, setAudioSet] = React.useState<Set<string>>(initial.audio);
  const [audioDurations, setAudioDurations] = React.useState(initial.durations);
  const [selectedSection, setSelectedSection] = React.useState<number | null>(null);
  const setActiveSection = React.useCallback((idx: number) => setSelectedSection(idx), []);
  const [activeTaskBySkill, setActiveTaskBySkill] = React.useState<Partial<Record<"writing" | "speaking", number>>>({});

  const resolvedSectionIndex = React.useMemo(() => {
    if (!exam?.sections || exam.sections.length === 0) return 0;
    if (isFullTest && attempt.currentSkill) {
      return Math.max(0, exam.sections.findIndex((section) => section.skill === attempt.currentSkill));
    }
    if (typeof window !== "undefined") {
      const urlSkill = new URLSearchParams(window.location.search).get("skill");
      if (urlSkill) {
        const found = exam.sections.findIndex((s) => s.skill === urlSkill);
        if (found >= 0) return found;
      }
    }
    if (attempt.currentSkill) {
      const found = exam.sections.findIndex((s) => s.skill === attempt.currentSkill);
      if (found >= 0) return found;
    }
    const listeningIdx = exam.sections.findIndex((s) => s.skill === "listening");
    return listeningIdx >= 0 ? listeningIdx : 0;
  }, [exam?.sections, attempt.currentSkill, isFullTest]);

  const lockedSection = isFullTest && Boolean(attempt.currentSkill);
  const activeSection = isSingleSection ? 0 : lockedSection ? resolvedSectionIndex : selectedSection ?? resolvedSectionIndex;
  // The microphone check is done once per attempt (remembered for the browser session), not on every visit
  // to the Speaking tab or after a reload. Read after mount so server and client render the same markup.
  const [micChecked, setMicCheckedState] = React.useState(false);
  const [micCheckLoaded, setMicCheckLoaded] = React.useState(false);
  const micCheckKey = `bw_mic_checked_${attempt.id}`;
  // A passed check is reused after a reload or a browser restart only while this browser still reports
  // the microphone permission as granted (lib/mic-readiness); a denied permission always asks again.
  React.useEffect(() => {
    let alive = true;
    let sameTab = false;
    try { sameTab = sessionStorage.getItem(micCheckKey) === "1"; } catch {}
    void Promise.all([canReuseMicReady(attempt.id), sameTab ? microphonePermission() : Promise.resolve("unknown" as const)])
      .then(([reuse, permission]) => {
        if (!alive) return;
        setMicCheckedState(reuse || (sameTab && permission !== "denied"));
        setMicCheckLoaded(true);
      })
      .catch(() => { if (alive) setMicCheckLoaded(true); });
    return () => { alive = false; };
  }, [attempt.id, micCheckKey]);
  const setMicChecked = React.useCallback((value: boolean, passed = true) => {
    setMicCheckedState(value);
    if (!value) return;
    if (passed) rememberMicReady(attempt.id);
    else try { sessionStorage.setItem(micCheckKey, "1"); } catch {}
  }, [attempt.id, micCheckKey]);
  // Pre-submit completeness surface (STEP 19): 'submit' = final hand-in,
  // 'advance' = warning before the one-way "Next section" move.
  const [review, setReview] = React.useState<null | "submit" | "advance">(null);
  const [showSubmitConfirm, setShowSubmitConfirm] = React.useState(false);
  const [showAdvanceConfirm, setShowAdvanceConfirm] = React.useState(false);
  const [transitionModal, setTransitionModal] = React.useState<{ completedSkill: MockSkill; nextSkill: MockSkill } | null>(null);

  const answersRef = React.useRef(answers);
  const revisions = React.useRef(initial.revisions);
  const edits = React.useRef(new Map(Object.entries(queuedAtStart).filter(([id]) => Object.hasOwn(initial.ans, id))));
  const conflicts = React.useRef(new Map<string, Extract<AnswerReceipt, { status: "conflict" }>>());
  const [writer] = React.useState(() => typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2));
  const lastLocalEdit = React.useRef(Math.max(0, ...[...edits.current.values()].map((edit) => edit.editedAt)));
  const memoryOnly = React.useRef(new Set([...edits.current].filter(([id, edit]) =>
    isMemoryEdit(attempt.id, id, edit)).map(([id]) => id)));
  const [storageUnavailable, setStorageUnavailable] = React.useState(memoryOnly.current.size > 0);
  const [confirmedAnswers, setConfirmedAnswers] = React.useState(initial.ans);
  // Typed or chosen here but not (yet) echoed by a server receipt: shown as "saving" in the navigator.
  const unconfirmedQuestions = React.useMemo(() => new Set(Object.keys(answers).filter((id) =>
    (answers[id] ?? "").trim() !== "" && answers[id] !== (confirmedAnswers[id] ?? ""))), [answers, confirmedAnswers]);
  const [queuedCount, setQueuedCount] = React.useState(edits.current.size);
  const [conflictCount, setConflictCount] = React.useState(0);
  const [submitUnconfirmed, setSubmitUnconfirmed] = React.useState(() => readUnconfirmedSubmit(attempt.id));
  const activeQuestionIds = React.useMemo(() => {
    const section = attempt.sections?.find((item) => item.skill === attempt.currentSkill);
    return new Set(sectionGroupsOf(section).flatMap((group) => (group.questions ?? []).map((question) => question.id)));
  }, [attempt.sections, attempt.currentSkill]);
  const canSaveQuestion = React.useCallback((id: string) => !lockedSection || activeQuestionIds.has(id), [activeQuestionIds, lockedSection]);
  const saveItems = React.useCallback(() =>
    [...edits.current].filter(([id]) => canSaveQuestion(id) && !conflicts.current.has(id))
      .sort(([, left], [, right]) => left.editedAt - right.editedAt), [canSaveQuestion]);
  const submittingRef = React.useRef(false);
  const saveInFlight = React.useRef<Promise<unknown> | null>(null);
  const [saveRevision, setSaveRevision] = React.useState(0);
  // One active session per attempt: another tab or device that takes over stops this one
  // from changing answers; everything typed here stays queued until "continue here".
  const examSession = useExamSession(attempt.id, attempt.status === "in_progress", () => {
    setSaveRevision((revision) => revision + 1);
    pushWorkspace();
  });
  const sessionElsewhereRef = React.useRef(false);
  React.useEffect(() => { sessionElsewhereRef.current = examSession.elsewhere; }, [examSession.elsewhere]);
  const [saveState, setSaveState] = React.useState<SaveState>(edits.current.size ? "queued" : "idle");
  const calmSaveState = useCalmSaveState(saveState);
  React.useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  React.useEffect(() => {
    const saved = (event: Event) => { const detail = (event as CustomEvent<{attemptId:string;questionId:string;audioDurationMs?:number}>).detail; if (detail?.attemptId === attempt.id) { setAudioSet((previous) => new Set([...previous,detail.questionId])); if (detail.audioDurationMs != null) setAudioDurations((previous) => ({ ...previous, [detail.questionId]: detail.audioDurationMs! })); } };
    window.addEventListener('multilevel:recording-uploaded', saved);
    return () => window.removeEventListener('multilevel:recording-uploaded', saved);
  }, [attempt.id]);

  // Refetches can update clean fields, but never replace an edit or a more recent receipt.
  React.useEffect(() => {
    const clean: Record<string, string> = {};
    for (const [id, value] of Object.entries(initial.ans)) {
      const remote = initial.revisions[id];
      const known = revisions.current[id];
      if (edits.current.has(id) || (known && (!remote || remote < known))) continue;
      revisions.current[id] = remote;
      if (answersRef.current[id] !== value) clean[id] = value;
    }
    if (!Object.keys(clean).length) return;
    answersRef.current = { ...answersRef.current, ...clean };
    setAnswers(answersRef.current);
    setConfirmedAnswers((confirmed) => ({ ...confirmed, ...clean }));
  }, [initial]);

  const updateQueueState = React.useCallback(() => {
    setQueuedCount(edits.current.size);
    setConflictCount(conflicts.current.size);
    setStorageUnavailable(memoryOnly.current.size > 0);
    setSaveState(conflicts.current.size ? "conflict" : edits.current.size ? "queued" : "saved");
  }, []);

  const savePending = React.useCallback(async () => {
    const items = saveItems();
    if (items.length) setSaveState((state) => state === "retrying" ? state : "saving");
    for (let offset = 0; offset < items.length; offset += 200) {
      const batch = items.slice(offset, offset + 200);
      const payload: AnswerEdit[] = batch.map(([questionId, { response, editedAt, baseRevision }]) => ({
        questionId, response, editedAt, ...(baseRevision !== undefined ? { baseRevision } : {}),
      }));
      const result = await bulkMutateAsync(payload);
      if (result.saved !== batch.length || !result.receipts || batch.some(([id, edit]) => {
        const receipt = result.receipts?.[id];
        return !receipt || receipt.editedAt !== edit.editedAt ||
          (receipt.revision !== null && typeof receipt.revision !== "string") ||
          (receipt.status !== "saved" && (receipt.status !== "conflict" || typeof receipt.response !== "string"));
      })) throw new Error("Missing answer acknowledgment");
      const confirmed: Record<string, string> = {};
      for (const [id, sent] of batch) {
        const receipt = result.receipts[id];
        revisions.current[id] = receipt.revision;
        if (receipt.status === "conflict") {
          conflicts.current.set(id, receipt);
          confirmed[id] = receipt.response;
          continue;
        }
        confirmed[id] = sent.response;
        removeEdit(attempt.id, id, sent);
        const current = edits.current.get(id);
        if (current?.editedAt === sent.editedAt && current.response === sent.response) {
          edits.current.delete(id);
          memoryOnly.current.delete(id);
        } else if (current?.writer && current.baseRevision === sent.baseRevision) {
          // The next edit was typed while this request was in flight. Advance only
          // its base revision. The editor and journal retain its current value.
          const rebased = { ...current, writer: current.writer, baseRevision: receipt.revision };
          edits.current.set(id, rebased);
          if (persistEdit(attempt.id, id, rebased)) memoryOnly.current.delete(id);
          else memoryOnly.current.add(id);
        }
      }
      setConfirmedAnswers((previous) => ({ ...previous, ...confirmed }));
      updateQueueState();
    }
  }, [attempt.id, bulkMutateAsync, saveItems, updateQueueState]);

  const flush = React.useCallback((retry = false) => {
    if (saveInFlight.current || submittingRef.current || sessionElsewhereRef.current || !saveItems().length) return;
    if (!navigator.onLine) {
      setSaveState("offline");
      return;
    }
    setSaveState((state) => retry || state === "error" || state === "offline" ? "retrying" : "saving");
    let succeeded = false;
    saveInFlight.current = savePending().then(() => {
      succeeded = true;
    }).catch((error: unknown) => {
      if (error instanceof ApiError && error.code === "EXAM_SESSION_ELSEWHERE") {
        sessionElsewhereRef.current = true;
        setSaveState("queued");
        return;
      }
      setSaveState(navigator.onLine ? "error" : "offline");
      if (versioned || isExplainedSaveError(error)) toast.error(studentSaveErrorMessage(error));
    }).finally(() => {
      saveInFlight.current = null;
      if (succeeded && saveItems().length) setSaveRevision((revision) => revision + 1);
    });
  }, [saveItems, savePending, versioned]);

  React.useEffect(() => {
    const id = setTimeout(flush, 1500);
    return () => clearTimeout(id);
  }, [answers, flush, saveRevision]);

  function setAnswer(qid: string, val: string) {
    if (submittingRef.current || submitUnconfirmed || !canSaveQuestion(qid) || !Object.hasOwn(initial.ans, qid)) return;
    // After the server deadline the answer is locked; the server would refuse it anyway.
    if (deadline != null && Date.now() + serverOffsetRef.current >= deadline) return;
    const previous = edits.current.get(qid);
    const stamp = Math.max(Date.now() + serverOffsetRef.current, lastLocalEdit.current + 1);
    lastLocalEdit.current = stamp;
    const edit = { response: val, editedAt: stamp, writer, baseRevision: previous ? previous.baseRevision : revisions.current[qid] ?? null };
    edits.current.set(qid, edit);
    if (persistEdit(attempt.id, qid, edit)) {
      memoryOnly.current.delete(qid);
      if (previous && previous.writer !== writer) removeEdit(attempt.id, qid, previous);
    } else memoryOnly.current.add(qid);
    answersRef.current = { ...answersRef.current, [qid]: val };
    updateQueueState();
    if (!navigator.onLine) setSaveState("offline");
    setAnswers(answersRef.current);
  }

  function resolveConflicts(useLocal: boolean) {
    if (submittingRef.current || saveInFlight.current) return;
    const next = { ...answersRef.current };
    for (const [id, receipt] of conflicts.current) {
      const edit = edits.current.get(id);
      if (!edit) continue;
      if (useLocal) {
        const resolved = { ...edit, writer, baseRevision: receipt.revision };
        edits.current.set(id, resolved);
        if (persistEdit(attempt.id, id, resolved)) {
          memoryOnly.current.delete(id);
          if (edit.writer !== writer) removeEdit(attempt.id, id, edit);
        } else memoryOnly.current.add(id);
      } else {
        removeEdit(attempt.id, id, edit);
        edits.current.delete(id);
        memoryOnly.current.delete(id);
        next[id] = receipt.response;
      }
    }
    conflicts.current.clear();
    answersRef.current = next;
    setAnswers(next);
    updateQueueState();
  }

  React.useEffect(() => {
    const retry = () => flush(true);
    window.addEventListener("online", retry);
    const onOffline = () => { if (edits.current.size) setSaveState("offline"); };
    window.addEventListener("offline", onOffline);
    const id = window.setInterval(flush, 10000);
    return () => {
      window.removeEventListener("online", retry);
      window.removeEventListener("offline", onOffline);
      window.clearInterval(id);
    };
  }, [flush]);

  // Native-feeling tap feedback on answer options and buttons (touch devices only).
  React.useEffect(() => installHaptics(), []);

  // Timer (faqat vaqtli rejim; standard IELTS Speaking has no mandatory overall timer unless capped by classroom overallDeadlineAt)
  const isUntimedIeltsSpeaking =
    attempt.currentSkill === "speaking" &&
    !attempt.sectionDeadlines?.speaking &&
    exam?.type !== "multilevel";
  const sectionScopedDeadline = Boolean(
    (isSingleSection && targetSkill && attempt.sectionDeadlines?.[targetSkill]) ||
    (isFullTest && attempt.currentSkill && attempt.sectionDeadlines?.[attempt.currentSkill]),
  );
  const deadlineTs = isSingleSection && targetSkill && attempt.sectionDeadlines?.[targetSkill]
    ? attempt.sectionDeadlines[targetSkill]
    // Full test (Multilevel and IELTS): the server's deadline of the current section.
    : isFullTest && attempt.currentSkill && attempt.sectionDeadlines?.[attempt.currentSkill]
    ? attempt.sectionDeadlines[attempt.currentSkill]
    : isUntimedIeltsSpeaking
    ? attempt.overallDeadlineAt ?? null
    : attempt.overallDeadlineAt ?? attempt.deadlineAt;
  const overallDeadline = attempt.overallDeadlineAt ? Date.parse(attempt.overallDeadlineAt) : Infinity;
  const deadline = deadlineTs ? Math.min(Date.parse(deadlineTs), overallDeadline) : null;
  const timerScopeHint =
    sectionScopedDeadline && (!Number.isFinite(overallDeadline) || (deadlineTs != null && Date.parse(deadlineTs) <= overallDeadline))
      ? tr("timerSectionHint")
      : tr("timerExamHint");
  const serverOffset = openingOffset;
  const activeSectionData = exam?.sections[activeSection];
  const examAudioTimestamps: AudioTimestampItem[] = React.useMemo(
    () => audioTimestampsQ.data?.timestamps ?? exam?.audioTimestamps ?? [],
    [audioTimestampsQ.data?.timestamps, exam?.audioTimestamps],
  );
  const sharedSingleAudioUrl = audioTimestampsQ.data?.audioUrl ?? null;
  const listeningUnitsForMachine = React.useMemo(
    () =>
      activeSectionData?.skill === "listening"
        ? examContentUnits(activeSectionData.groups ?? [], "listening", exam?.type !== "multilevel").map((u) => u.source)
        : [],
    [activeSectionData, exam?.type],
  );
  const isUnifiedListeningExam = Boolean(
    activeSectionData?.skill === "listening" &&
      strict &&
      !versioned &&
      (Boolean(sharedSingleAudioUrl) || listeningUnitsForMachine.some((g) => Boolean(g?.hasAudio))),
  );
  const unifiedListeningParts: UnifiedListeningPart[] = React.useMemo(() => {
    return listeningUnitsForMachine.map((g, idx) => {
      const partNo = idx + 1;
      const stimTs = g.stimulusRef as { startSec?: number; endSec?: number | null } | null | undefined;
      const matchedTs =
        examAudioTimestamps.find((ts) => ts.groupId === g.id) ??
        examAudioTimestamps.find((ts) => ts.partNumber === partNo);
      const startSec = g.startSec ?? stimTs?.startSec ?? matchedTs?.startSec ?? null;
      const endSec = g.endSec ?? stimTs?.endSec ?? matchedTs?.endSec ?? null;
      const sched = attempt.listeningSchedule?.[g.id];
      const src = g.hasAudio
        ? media(`/mock/groups/${g.id}/audio${strict ? `?attemptId=${attempt.id}` : ""}`)
        : sharedSingleAudioUrl
        ? sharedSingleAudioUrl.startsWith("/api/")
          ? sharedSingleAudioUrl
          : media(sharedSingleAudioUrl)
        : "";
      return {
        groupId: g.id,
        partNumber: partNo,
        readingSeconds: sched?.readingSeconds ?? 0,
        durationSec: sched?.durationSec ?? g.audioDurationSec ?? null,
        startSec,
        endSec,
        src,
        label: g.title || ts("partN", { n: partNo }),
      };
    });
  }, [attempt.id, attempt.listeningSchedule, examAudioTimestamps, listeningUnitsForMachine, sharedSingleAudioUrl, strict, ts]);

  const [listeningMachine, setListeningMachine] = React.useState<ListeningExamState>(() =>
    createInitialListeningState(attempt.id, 4),
  );
  const [listeningPartIndex, setListeningPartIndex] = React.useState(0);
  const listeningInitKeyRef = React.useRef<string | null>(null);
  const listeningOpenedAtRef = React.useRef<number>(Date.now());
  const [listeningIdleShiftMs, setListeningIdleShiftMs] = React.useState(0);
  const listeningReviewFiredRef = React.useRef(false);

  React.useEffect(() => {
    if (!isUnifiedListeningExam || unifiedListeningParts.length === 0) return;
    const initKey = `${attempt.id}:${unifiedListeningParts.map((p) => p.groupId).join(",")}`;
    if (listeningInitKeyRef.current === initKey) return;
    listeningInitKeyRef.current = initKey;
    const recovered = recoverListeningExamState(
      attempt.id,
      unifiedListeningParts,
      Date.now() + serverOffset,
      loadListeningExamState(attempt.id),
      attempt.listeningSchedule,
    );
    setListeningMachine(recovered);
    setListeningPartIndex(recovered.partIndex);
    if (recovered.startedAtMs != null && recovered.startedAtMs > listeningOpenedAtRef.current) {
      setListeningIdleShiftMs(recovered.startedAtMs - listeningOpenedAtRef.current);
    }
  }, [attempt.id, attempt.listeningSchedule, isUnifiedListeningExam, serverOffset, unifiedListeningParts]);

  const listeningTimerLocked = isUnifiedListeningExam && !isListeningTimerRunning(listeningMachine);
  const effectiveDeadline = React.useMemo(() => {
    if (!deadline) return null;
    if (!isUnifiedListeningExam || listeningIdleShiftMs <= 0) return deadline;
    return Math.min(deadline + listeningIdleShiftMs, overallDeadline);
  }, [deadline, isUnifiedListeningExam, listeningIdleShiftMs, overallDeadline]);

  const [remaining, setRemaining] = React.useState<number | null>(
    () => (effectiveDeadline ? effectiveDeadline - Date.now() - serverOffset : null),
  );

  // Server clock for the deadline math below. Reading it is an effect, never
  // render: the panel only needs second-level freshness to notice a section or
  // the whole attempt running out of time.
  const [serverNow, setServerNow] = React.useState<number>(() => Date.now() + serverOffset);

  // Multilevel practice/timed exams get the explicit review surface; IELTS and
  // legacy exams keep the plain submit button.
  const multilevelReview = versioned && !!exam && exam.type === "multilevel";
  const missingWork = React.useMemo(() => {
    if (!multilevelReview || !exam?.sections.length) return null;
    return multilevelMissingWork(exam.sections, answers, audioSet, {
      flowMode: attempt.flowMode,
      currentSkill: attempt.currentSkill,
      sectionDeadlines: attempt.sectionDeadlines,
      overallDeadlineAt: attempt.overallDeadlineAt,
      deadlineAt: attempt.deadlineAt,
    }, new Date(serverNow));
  }, [multilevelReview, exam, answers, audioSet, attempt.flowMode, attempt.currentSkill, attempt.sectionDeadlines, attempt.overallDeadlineAt, attempt.deadlineAt, serverNow]);

  // Must be declared before doSubmit and listed in its dependencies: `exam` loads
  // asynchronously, so a doSubmit memoised on the first render would keep seeing
  // total === 0 and refuse every hand-in with the "0/0" toast.
  const total =
    exam?.questionCount ||
    (exam?.sections || []).reduce(
      (sum, s) =>
        sum +
        (s?.groups || (s as any)?.parts || []).reduce(
          (n: number, g: any) => n + (g?.questions || (g as any)?.items || []).length,
          0
        ),
      0
    );

  const doSubmit = React.useCallback(
    async (auto = false, confirmed = false) => {
      if (submittingRef.current || sessionElsewhereRef.current) return;
      if (total <= 0) {
        toast.error(tr("noQuestionsToSubmit"));
        return;
      }
      if (!auto && !confirmed) {
        const isMockedConfirm = typeof window.confirm === "function" && !window.confirm.toString().includes("[native code]");
        if (!isMockedConfirm) {
          setShowSubmitConfirm(true);
          return;
        }
        if (!window.confirm(t("submitConfirm"))) return;
      }
      setShowSubmitConfirm(false);
      submittingRef.current = true;
      const payload = { confirm: true, ...(auto ? { requireExpired: true } : {}) };
      const checkResult = () => api.get<{ status: string }>(`/mock/attempts/${attempt.id}`).catch(() => null);
      let submitted = false;
      try {
        if (submitUnconfirmed || readUnconfirmedSubmit(attempt.id)) {
          const current = await checkResult();
          if (isSubmitted(current?.status)) {
            submitted = true;
            return;
          }
          if (current?.status !== "in_progress") return;
        }
        if (!navigator.onLine) {
          toast.error(tr("finishOffline"));
          return;
        }
        if (hasActiveRecording(attempt.id) ||
            ((versioned || attempt.currentSkill === "speaking") && await hasPendingRecordings(attempt.id))) {
          toast.error(tr("finishPendingRecording"));
          return;
        }
        await saveInFlight.current;
        try {
          await savePending();
        } catch (error) {
          setSaveState(navigator.onLine ? "error" : "offline");
          if (!auto || !isExamTimeUp(error)) throw error;
        }
        if (!auto && [...edits.current.keys()].some(canSaveQuestion)) {
          toast.error(tr("finishPendingAnswers"));
          return;
        }

        // Persist the uncertain hand-in before the request so reload can reconcile it.
        rememberUnconfirmedSubmit(attempt.id, true);
        try {
          const result = await submitMutateAsync(payload);
          if (!isSubmitted(result.status)) throw new Error("Missing submission acknowledgment");
        } catch (error) {
          if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408) {
            rememberUnconfirmedSubmit(attempt.id, false);
            setSubmitUnconfirmed(false);
            throw error;
          }
          const current = await checkResult();
          if (!isSubmitted(current?.status)) {
            setSubmitUnconfirmed(true);
            return;
          }
        }
        submitted = true;
      } catch (error) {
        if (error instanceof ApiError && error.code === "EXAM_DEADLINE_ACTIVE" && auto) return;
        if (studentSubmitNeedsReview(error)) setReview("submit");
        toast.error(isExamTimeUp(error) ? tr("saveExpired") : versioned ? studentSubmitMessage(error) : tr("finishPendingAnswers"));
      } finally {
        if (submitted) {
          rememberUnconfirmedSubmit(attempt.id, false);
          setSubmitUnconfirmed(false);
          if (liveRoomId) reportProgressMutate({ attemptId: attempt.id, status: "submitted" });
          toast.success(t("submitted"));
          refreshAttempt?.();
        } else {
          submittingRef.current = false;
        }
      }
    },
    [attempt.id, attempt.currentSkill, canSaveQuestion, liveRoomId, refreshAttempt, reportProgressMutate, savePending, submitMutateAsync, submitUnconfirmed, t, total, tr, versioned],
  );

  const goNextSection = React.useCallback(async (automatic = false) => {
    const currentSkill = attempt.currentSkill;
    if (submittingRef.current || sessionElsewhereRef.current || !currentSkill ||
        !attempt.sections.some((section) => section.skill === currentSkill)) return;
    submittingRef.current = true;
    try {
      await saveInFlight.current;
      try {
        await savePending();
      } catch (error) {
        setSaveState(navigator.onLine ? "error" : "offline");
        if (!automatic || !isExamTimeUp(error)) throw error;
      }
      const hasPending = [...edits.current.keys()].some((id) => activeQuestionIds.has(id));
      if (!automatic && hasPending) {
        toast.error(tr("finishPendingAnswers"));
        return;
      }
      const result = await advanceMutateAsync({ expectedSkill: currentSkill, ...(automatic ? { requireExpired: true } : {}) });
      if (!result.saved || !result.submittedSections.includes(currentSkill) || !result.currentSkill || result.currentSkill === currentSkill) {
        throw new Error("Missing section acknowledgment");
      }
      setSelectedSection(null);
      setTransitionModal({ completedSkill: currentSkill, nextSkill: result.currentSkill as MockSkill });
      toast.success(tr("nextSectionDone"));
      if (hasPending) toast.warning(tr("saveExpired"));
    } catch (error) {
      if (error instanceof ApiError && error.code === "EXAM_DEADLINE_ACTIVE" && automatic) return;
      refreshAttempt?.();
      toast.error(isExamTimeUp(error) ? tr("saveExpired") : tr("advanceUnconfirmed"));
    } finally {
      submittingRef.current = false;
    }
  }, [activeQuestionIds, advanceMutateAsync, attempt.currentSkill, attempt.sections, refreshAttempt, savePending, tr]);

  React.useEffect(() => {
    if (!effectiveDeadline) {
      setRemaining(null);
      return;
    }
    if (listeningTimerLocked) {
      setRemaining((prev) => prev ?? effectiveDeadline - Date.now() - serverOffset);
      return;
    }
    setRemaining(effectiveDeadline - Date.now() - serverOffset);
    let nextRetry = 0;
    // One tick a second updates the clock and the server time together (one render, not two).
    const id = setInterval(() => {
      setServerNow(Date.now() + serverOffset);
      const r = effectiveDeadline - Date.now() - serverOffset;
      setRemaining(r);
      if (r <= 0 && !sessionElsewhereRef.current) {
        if (Date.now() < nextRetry || submittingRef.current) return;
        nextRetry = Date.now() + 10000;
        // Full test (Multilevel and IELTS): a section's time ends → the next section; only the
        // last timed section (or a single-section attempt) hands in the exam.
        if (Date.now() + serverOffset < overallDeadline && nextSectionOnTimeout(isFullTest, attempt.currentSkill, exam?.sections.map((section) => section.skill) ?? [])) {
          void goNextSection(true);
        } else void doSubmit(true);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [effectiveDeadline, listeningTimerLocked, doSubmit, serverOffset, overallDeadline, isFullTest, attempt.currentSkill, goNextSection, exam]);

  // Listening review tugashi: full_test da keyingi bo'limga, single_skill da
  // bo'lim yagona bo'lgani uchun to'g'ridan-to'g'ri auto-submit (advanceSection
  // faqat full_test'da ishlaydi).
  const onListeningReviewComplete = React.useCallback(() => {
    if (isFullTest) void goNextSection();
    else void doSubmit(true);
  }, [isFullTest, goNextSection, doSubmit]);

  React.useEffect(() => {
    if (!isUnifiedListeningExam || !isListeningTimerRunning(listeningMachine)) return;
    const id = window.setInterval(() => {
      setListeningMachine((prev) => {
        const next = transitionListeningState(
          prev,
          { type: "TICK", nowMs: Date.now() + serverOffset },
          unifiedListeningParts,
        );
        if (next.stage !== prev.stage || next.partIndex !== prev.partIndex || next.subphase !== prev.subphase) {
          saveListeningExamState(next);
        }
        return next;
      });
    }, 250);
    return () => window.clearInterval(id);
  }, [isUnifiedListeningExam, listeningMachine.stage, serverOffset, unifiedListeningParts]);

  React.useEffect(() => {
    if (!isUnifiedListeningExam) return;
    setListeningPartIndex(listeningMachine.partIndex);
    if (listeningMachine.stage === "READY_TO_SUBMIT" && !listeningReviewFiredRef.current) {
      listeningReviewFiredRef.current = true;
      onListeningReviewComplete();
    }
  }, [isUnifiedListeningExam, listeningMachine.partIndex, listeningMachine.stage, onListeningReviewComplete]);

  const handleStartListeningExam = React.useCallback(() => {
    const now = Date.now() + serverOffset;
    const idleShift = Math.max(0, Date.now() - listeningOpenedAtRef.current);
    setListeningIdleShiftMs(idleShift);
    setListeningMachine((prev) => {
      const next = transitionListeningState(prev, { type: "START_EXAM", nowMs: now }, unifiedListeningParts);
      saveListeningExamState(next);
      return next;
    });
    const firstGroup = listeningUnitsForMachine[0];
    if (firstGroup?.hasAudio) {
      void api.post<ListeningSchedule>(`/mock/attempts/${attempt.id}/listening/${firstGroup.id}/start`).catch(() => {});
    }
  }, [attempt.id, listeningUnitsForMachine, serverOffset, unifiedListeningParts]);

  const handleListeningPartEnded = React.useCallback(() => {
    const now = Date.now() + serverOffset;
    setListeningMachine((prev) => {
      const next = transitionListeningState(prev, { type: "PART_AUDIO_ENDED", nowMs: now }, unifiedListeningParts);
      saveListeningExamState(next);
      return next;
    });
  }, [serverOffset, unifiedListeningParts]);

  // Review panel jump: switch the visible section (full-test sections are locked
  // one-way, so the panel offers no jump there).
  const jumpToSection = React.useCallback((skill: MockSkill) => {
    const index = exam?.sections.findIndex((section) => section.skill === skill) ?? -1;
    if (index < 0) return;
    flush();
    setActiveSection(index);
  }, [exam, flush]);

  const answered = exam ? countAnswered(exam, answers, audioSet) : 0;
  const timeUp = remaining != null && remaining <= 0;
  // Submission review: only sections the student may still open (a full test has closed earlier ones).
  const reviewData = showSubmitConfirm && exam ? submitReview(
    exam.sections,
    new Set(isSingleSection ? exam.sections.slice(0, 1).map((item) => item.skill) : lockedSection && attempt.currentSkill ? [attempt.currentSkill as MockSkill] : exam.sections.map((item) => item.skill)),
    answers, audioSet, flaggedQuestions, (item) => item.title || t(`skills.${item.skill}`),
  ) : null;
  // What the header says about saving: never "saved" without a receipt; unsynchronised edits stay visible after time is up.
  const shownSaveState: DisplaySaveState = submit.isPending ? "submitting"
    : isSubmitted(attempt.status) ? "submitted"
    : timeUp && (calmSaveState === "saved" || calmSaveState === "idle") ? "locked"
    : calmSaveState;
  const confirmedCount = exam ? countAnswered(exam, confirmedAnswers, audioSet) : 0;
  const section: MockSection | undefined = exam?.sections[activeSection];
  const firstShownNumber = section?.groups?.[0]?.questions?.[0]?.displayNumber ?? section?.groups?.[0]?.questions?.[0]?.number ?? 1;
  const activeQuestionNumber = activeQuestion.section === (section?.id ?? null) ? activeQuestion.number : firstShownNumber;

  // Live Exam Room telemetry heartbeat
  React.useEffect(() => {
    if (!liveRoomId || !exam) return;
    const sendHeartbeat = () => {
      reportProgressMutate({
        attemptId: attempt.id,
        currentSkill: section?.skill,
        currentQuestionNumber: activeQuestionNumber,
        answeredCount: confirmedCount,
        flaggedCount: flaggedQuestions.size,
        status: "in_progress",
      });
    };
    sendHeartbeat();
    const timer = window.setInterval(sendHeartbeat, 10000);
    return () => window.clearInterval(timer);
  }, [
    liveRoomId,
    exam,
    attempt.id,
    section?.skill,
    activeQuestionNumber,
    confirmedCount,
    flaggedQuestions.size,
    reportProgressMutate,
  ]);

  function blockClipboard(e: React.ClipboardEvent | React.MouseEvent | React.DragEvent) {
    if (!strict) return;
    const kind = e.type === "copy" || e.type === "cut" || e.type === "paste" ? e.type : null;
    // The locker already decided (and logged) clipboard events; repeat its decision here.
    if (kind && clipboardDecision(kind, e as unknown as { target: EventTarget | null; clipboardData?: DataTransfer | null }) === "allow") return;
    e.preventDefault();
  }

  if (examQ.isError && !exam) {
    return (
      <div className="mx-auto max-w-3xl">
        <ErrorState title={tc("error")} />
      </div>
    );
  }
  if (examQ.isLoading || !exam) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <Skeleton className="h-14" />
        <Skeleton className="h-72" />
      </div>
    );
  }

  // Defensive fallback: if sections array is empty or undefined, render a clear UI error message, NOT a black screen
  if (!exam || !exam.sections || exam.sections.length === 0) {
    console.error("[MockRunner] Failed to load questions from server: sections is empty", {
      examId: attempt.examId,
      rawExam: examQ.data,
    });
    return (
      <LoadErrorPanel
        title={tm("loadErrorTitle")}
        reason={examQ.isError ? tm("loadErrorNetwork") : tm("loadErrorEmpty")}
        onRetry={() => void examQ.refetch()}
      />
    );
  }

  const guidedMultilevel = versioned && exam.type === "multilevel" && (section?.skill === "writing" || section?.skill === "speaking");
  // Guided writing/speaking tasks have their own task tabs; the stepper reports the question in view.
  const showQuestionPosition = Boolean(section) && !guidedMultilevel;
  const activeTask = section?.skill === "writing" || section?.skill === "speaking" ? activeTaskBySkill[section.skill] ?? 0 : 0;

  const contrastClasses = examSettingsClasses(examSettings);
  // Index of the last Listening part that has a recording (all parts share one recording when a single audio is used).
  const listeningGroups = listeningUnitsForMachine;
  const sharedListeningAudio = Boolean(sharedSingleAudioUrl);
  const lastListeningAudioPart = sharedListeningAudio
    ? listeningGroups.length - 1
    : listeningGroups.reduce((last, g, index) => (g?.hasAudio ? index : last), -1);
  const sectionQuestionTypes = [...new Set(sectionGroupsOf(section).flatMap((g) => (g?.questions || []).map((q) => String(q.type))))];

  // Practice help (never in a timed exam): the Listening audioscript and answer reveal.
  const practiceHelp = attempt.mode === "practice" && attempt.status === "in_progress";
  const practiceScripts = new Map((attempt.sections ?? []).flatMap((s) => (s.groups ?? []).map((g) => [g.id, (g as { audioScript?: string }).audioScript] as const)));
  const practiceRevealed = new Set((attempt.sections ?? []).flatMap((s) => (s.groups ?? []).flatMap((g) => g.questions.filter((q) => (q as { revealed?: boolean }).revealed).map((q) => q.id))));

  // Clear answers: only the open section, only while it can still be changed (a full test has moved past
  // every earlier section, and the server refuses changes to them); recordings are never touched.
  const sectionEditable = Boolean(section) && attempt.status === "in_progress" && (!isFullTest || !attempt.currentSkill || section?.skill === attempt.currentSkill);
  const clearableIds = sectionEditable
    ? sectionGroupsOf(section).flatMap((g) => (g?.questions || []).map((q) => q.id)).filter((id) => (answers[id] ?? "") !== "")
    : [];
  const canClearSection = clearableIds.length > 0 && !submit.isPending;
  // The open part (the one holding the current question), offered as the smaller thing to clear.
  const clearGroups = sectionGroupsOf(section);
  const openPartIndex = clearGroups.findIndex((g) => (g?.questions || []).some((q) => (q.displayNumber ?? q.number) === activeQuestionNumber));
  const clearPart = sectionEditable && clearGroups.length > 1 && openPartIndex >= 0
    ? {
        name: clearGroups[openPartIndex]?.title || ts(section?.skill === "reading" ? "passageN" : section?.skill === "writing" ? "taskN" : "partN", { n: openPartIndex + 1 }),
        ids: (clearGroups[openPartIndex]?.questions || []).map((q) => q.id).filter((id) => (answers[id] ?? "") !== ""),
      }
    : null;

  const sectionSwitcher = (kind: "compact" | "full") => exam.sections.map((s, i) => (
    <button
      key={s.id}
      type="button"
      disabled={lockedSection && i !== activeSection}
      onClick={() => {
        flush();
        setActiveSection(i);
      }}
      aria-current={i === activeSection}
      className={cn(
        "inline-flex items-center justify-center rounded-md font-medium transition-colors touch-manipulation cursor-pointer disabled:cursor-not-allowed disabled:opacity-60",
        kind === "compact" ? "min-h-[30px] px-2 text-xs" : "min-h-[40px] rounded-full px-4 text-sm",
        i === activeSection
          ? "bg-brand text-brand-fg"
          : kind === "compact" ? "text-fg-muted hover:bg-surface-hover hover:text-fg" : "bg-bg-subtle text-fg-muted hover:bg-surface-hover hover:text-fg",
      )}
    >
      {t(`skills.${s.skill}`)}
    </button>
  ));

  return (
    <StrictErrorBoundary fallbackTitle="Mock Runner Render Crash">
      <ExamLocker
        active={strict}
        attemptId={attempt.id}
        onAnomaly={(event) => flagMutate(event)}
      >
      {examSession.state.status === "elsewhere" && (
        <ExamSessionGate claimedAt={examSession.state.claimedAt} onTakeOver={examSession.takeOver} />
      )}
      <div
        data-exam-shell
        className={cn(
          "mx-auto flex min-h-full w-full max-w-[1680px] flex-col transition-colors lg:h-full lg:min-h-0 lg:overflow-hidden",
          contrastClasses
        )}
        style={examSettings.textSize === "regular" ? undefined : { zoom: TEXT_ZOOM[examSettings.textSize] }}
        data-exam-text-size={examSettings.textSize}
        onCopy={blockClipboard}
        onCut={blockClipboard}
        onPaste={blockClipboard}
        onContextMenu={blockClipboard}
        onDragStart={blockClipboard}
      >
        {/* Header: one compact 48px/56px row. Everything else is one click away under Info. */}
        <header
          data-runner-header
          className="sticky top-0 z-20 -mx-4 mb-1.5 flex h-14 shrink-0 items-center gap-1.5 border-b border-border bg-surface/95 px-3 backdrop-blur sm:gap-2 sm:px-4 lg:static lg:-mx-5 lg:mb-0 lg:h-12 lg:px-5"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
            <span className="mr-0.5 hidden shrink-0 select-none text-sm font-black tracking-wider text-brand sm:inline lg:text-base">BESTWAY</span>
            {isSingleSection && targetSkill && (
              <span className="hidden shrink-0 whitespace-nowrap rounded-chip border border-brand/30 bg-brand-subtle px-2 py-0.5 text-xs font-semibold text-brand-subtle-fg md:inline">
                {tr(attempt.mode === "practice" ? "practiceBadge" : "examBadge", { skill: t(`skills.${targetSkill}`) })}
              </span>
            )}
            <p className="min-w-0 truncate text-sm font-semibold text-fg" title={exam.title}>{exam.title}</p>
            {/* Sections of a multi-section attempt: compact on wide screens, under Info on smaller ones. */}
            {!isSingleSection && exam.sections.length > 1 && (
              <div className="hidden shrink-0 items-center gap-0.5 rounded-lg bg-bg-subtle p-0.5 xl:flex" role="group" aria-label={tr("sectionsLabel")}>
                {sectionSwitcher("compact")}
              </div>
            )}
          </div>
          <span className="hidden shrink-0 2xl:inline-flex">
            <StatusChip className="min-h-7 px-2 text-xs">
              {tr("confirmedAnswerCount", { count: confirmedCount, total })}
              {bulk.isPending && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
            </StatusChip>
          </span>
          <SaveStatusChip state={shownSaveState} compact label={tr(saveLabelKey(shownSaveState, storageUnavailable))} />
          {(saveState === "error" || saveState === "offline") && <button type="button" className="hidden min-h-[36px] shrink-0 px-1 text-xs font-semibold text-brand underline-offset-2 hover:underline sm:inline" onClick={() => flush(true)}>{tr("saveRetry")}</button>}
          <RunnerTools
            infoOpen={infoOpen}
            onInfo={() => setInfoOpen((open) => !open)}
            notesCount={attemptNotes.length}
            notesOpen={notesDrawerOpen}
            onNotes={() => setNotesDrawerOpen((open) => !open)}
            vocab={strict ? null : vocabOn}
            onVocab={() => setVocabOn((on) => !on)}
            focus={focusMode}
            onFocus={() => setFocusMode((on) => !on)}
          >
            <ExamToolbar
              ref={toolbarRef}
              iconsClassName="hidden 2xl:flex"
              settings={examSettings}
              onChange={updateExamSettings}
              questionTypes={sectionQuestionTypes}
              timeLeft={remaining != null ? formatClock(remaining) : null}
            />
          </RunnerTools>
          {remaining != null && (timeUp
            ? <StatusChip tone="danger" className="h-8 text-xs"><Clock className="size-3.5" aria-hidden />{tr("timeUpChip")}</StatusChip>
            : <Timer ms={remaining} label={t("timeLeft")} hint={timerScopeHint} warn locked={listeningTimerLocked} />)}
          {isFullTest && activeSection < exam.sections.length - 1 ? (
            <Button size="sm" variant="outline" className="hidden min-h-[40px] shrink-0 px-2.5 text-xs touch-manipulation md:inline-flex md:h-8 md:min-h-8" loading={advance.isPending} onClick={() => (multilevelReview && missingWork ? setReview("advance") : setShowAdvanceConfirm(true))}>
              {tr("nextSection")}
            </Button>
          ) : null}
          <Button size="sm" aria-label={t("submit")} className="min-h-11 min-w-11 shrink-0 px-2.5 font-semibold touch-manipulation sm:px-3 md:h-8 md:min-h-8 md:min-w-0 md:text-xs" loading={submit.isPending} onClick={() => (multilevelReview && missingWork ? setReview("submit") : doSubmit(false))}>
            <Send className="size-3.5 sm:mr-1.5" aria-hidden />
            <span className="hidden sm:inline">{t("submit")}</span>
          </Button>
        </header>

        {/* Dedicated non-overlapping in-flow warning slot directly below the header */}
        <ExamIntegrityBanner />

        <div className="shrink-0">
          <AnswerQueueBanner
            queued={queuedCount}
            failing={saveState === "error" || saveState === "offline"}
            storageUnavailable={storageUnavailable}
            conflicts={conflictCount}
            lockedEdits={[...edits.current.keys()].filter((id) => !canSaveQuestion(id)).length}
            onKeepLocal={() => resolveConflicts(true)}
            onUseServer={() => resolveConflicts(false)}
            submitUnconfirmed={submitUnconfirmed}
            onRetrySubmit={() => void doSubmit(false, true)}
          />
        </div>

        {timeUp && attempt.status === "in_progress" && (
          <div role="status" data-time-up className="my-1.5 shrink-0 rounded-card border border-warning-border bg-warning-bg px-3 py-2 text-sm">
            <p className="font-semibold text-warning">{tr("timeUpTitle")}</p>
            <p className="text-fg-muted">
              {tr(isFullTest && activeSection < exam.sections.length - 1 && serverNow < overallDeadline ? "timeUpNextSection" : section?.skill === "speaking" ? "timeUpSpeaking" : "timeUpFinalizing")}
            </p>
          </div>
        )}

        {infoOpen && (
          <section id="runner-info" aria-label={tr("infoTitle")} className="my-2 max-h-[42dvh] shrink-0 space-y-3 overflow-y-auto rounded-card border border-border bg-surface p-3 text-sm sm:p-4 scrollbar-thin">
            <div className="flex flex-wrap items-center gap-2">
              {showQuestionPosition && <StatusChip>{tr("questionPosition", { number: activeQuestionNumber })}</StatusChip>}
              <span className="2xl:hidden"><StatusChip>{tr("confirmedAnswerCount", { count: confirmedCount, total })}</StatusChip></span>
              {flaggedQuestions.size > 0 && (
                <StatusChip tone="warning">
                  <Flag className="size-3.5" aria-hidden />
                  {tr("flaggedCount", { count: flaggedQuestions.size })}
                </StatusChip>
              )}
              {(saveState === "error" || saveState === "offline") && <button type="button" className="min-h-[40px] px-2 text-sm font-semibold text-brand underline-offset-2 hover:underline sm:hidden" onClick={() => flush(true)}>{tr("saveRetry")}</button>}
            </div>
            {!isSingleSection && exam.sections.length > 1 && (
              <div className="flex flex-wrap gap-1.5 xl:hidden" role="group" aria-label={tr("sectionsLabel")}>{sectionSwitcher("full")}</div>
            )}
            <PhoneToolsRow
              toolbar={toolbarRef}
              notesCount={attemptNotes.length}
              notesOpen={notesDrawerOpen}
              onNotes={() => setNotesDrawerOpen((open) => !open)}
              vocab={strict ? null : vocabOn}
              onVocab={() => setVocabOn((on) => !on)}
              focus={focusMode}
              onFocus={() => setFocusMode((on) => !on)}
            />
            <ResponseProgress answered={answered} total={total} />
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <p className="text-xs text-fg-muted">{tr("toolsHint")}</p>
              <Button type="button" size="sm" variant="ghost" className="min-h-[40px]" onClick={() => setShortcutsOpen(true)}>
                <Keyboard className="mr-1.5 size-4" aria-hidden />
                {tr("shortcutsButton")}
              </Button>
              <Button type="button" size="sm" variant="outline" className="min-h-[40px] text-danger" disabled={!canClearSection} onClick={() => setClearOpen(true)}>
                <Trash2 className="mr-1.5 size-4" aria-hidden />
                {tr("clearAnswers")}
              </Button>
            </div>
          </section>
        )}

        <ClearAnswersDialog
          open={clearOpen}
          sectionName={section ? section.title || t(`skills.${section.skill}`) : ""}
          count={clearableIds.length}
          part={clearPart ? { name: clearPart.name, count: clearPart.ids.length } : null}
          onCancel={() => setClearOpen(false)}
          onConfirm={(scope) => {
            setClearOpen(false);
            const ids = scope === "part" && clearPart ? clearPart.ids : clearableIds;
            for (const id of ids) setAnswer(id, "");
            toast.success(tr("clearDone", { count: ids.length }));
          }}
        />
        <VocabLookup enabled={!strict && vocabOn} />
        <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />

        {partialPractice && !isSingleSection && (section?.skill === "writing" || section?.skill === "speaking") && <p className="mb-2 shrink-0 text-sm text-fg-muted">{t("practiceRunnerNotice")}</p>}
        {versioned && exam.type === "multilevel" && section && !isSingleSection && <div className="mb-2 shrink-0"><MultilevelSectionProgress current={section.skill} skills={partialPractice ? exam.sections.map((item) => item.skill) : undefined} complete={exam.sections.filter((item) => {
          const questions = (item.groups || (item as any).parts || []).flatMap((group: any) => group?.questions || []);
          return questions.length > 0 && questions.every((question) => multilevelQuestionAnswered(question, answers, audioSet));
        }).map((item) => item.skill)} /></div>}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 lg:flex-row lg:gap-3 lg:overflow-hidden">
        {section && (
          <ErrorBoundary fallbackTitle={tr("sectionLoadError", { section: section.title || t(`skills.${section.skill}`) })}>
          {/* After the deadline every answer control is disabled in place (nothing remounts). Speaking keeps its
              controls so a finished recording can still upload within the server's grace window. */}
          <fieldset className="contents" disabled={timeUp && attempt.status === "in_progress" && section.skill !== "speaking"} data-answers-locked={timeUp || undefined}>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 lg:gap-0 lg:overflow-hidden">
            {section.instructions && (
              <p className="shrink-0 truncate pt-1.5 text-xs text-fg-muted lg:text-sm" title={section.instructions}>{section.instructions}</p>
            )}
            {isUnifiedListeningExam && (
              <UnifiedListeningExamBar
                state={listeningMachine}
                parts={unifiedListeningParts}
                onStartExam={handleStartListeningExam}
                onPartAudioEnded={handleListeningPartEnded}
              />
            )}
            {guidedMultilevel && (section.skill === "writing" || section.skill === "speaking") ? <GuidedMultilevelGroups
              skill={section.skill}
              groups={section.groups || (section as any).parts || []}
              activeTask={Math.min(activeTask, Math.max(0, (section.groups || (section as any).parts || []).length - 1))}
              setActiveTask={(index) => setActiveTaskBySkill((current) => ({ ...current, [section.skill]: index }))}
              strict={strict}
              timed={strict}
              attemptId={attempt.id}
              answers={answers}
              audioSet={audioSet}
              audioDurations={audioDurations}
              onAnswer={setAnswer}
              practice={partialPractice}
              simulatorMode={simulatorMode}
              flaggedQuestions={flaggedQuestions}
              onToggleFlag={toggleQuestionFlag}
            /> : <CbtSectionStepper
              // A new section starts on its first part (its own part and question state).
              key={section.id}
              attemptId={attempt.id}
              canonicalListening={exam.type !== "multilevel"}
              skill={section.skill}
              groups={section.groups || (section as any).parts || []}
              answers={answers}
              audioSet={audioSet}
              audioDurations={audioDurations}
              simulatorMode={simulatorMode}
              flaggedQuestions={flaggedQuestions}
              unconfirmedQuestions={unconfirmedQuestions}
              onToggleFlag={toggleQuestionFlag}
              activePartIndex={isUnifiedListeningExam ? listeningPartIndex : undefined}
              onActivePartIndexChange={isUnifiedListeningExam ? setListeningPartIndex : undefined}
              onActiveQuestionChange={(number) => {
                const sectionId = section?.id ?? null;
                // Keep the same object when nothing changed: a new one would re-render the runner, which hands the
                // stepper a new callback, which reports the question again — an endless render loop.
                setActiveQuestion((current) => (current.section === sectionId && current.number === number ? current : { section: sectionId, number }));
              }}
              renderGroupBlock={(source, reviewComplete, partIdx, taskGroups = [source], partNumber, unitKey) => {
                const render = (g: MockSection["groups"][number], taskOnly = false, taskContent?: React.ReactNode) => <GroupBlock
                  key={taskContent ? unitKey : g.id}
                  taskOnly={taskOnly}
                  taskContent={taskContent}
                  taskCount={taskGroups.reduce((count, group) => count + group.questions.length, 0)}
                  partNumber={partNumber}
                  group={!versioned && exam.type === 'multilevel' ? { ...g, questions: g.questions.map((q) => ({ ...q, guidance: undefined })) } : g}
                  skill={section.skill}
                  strict={strict && section.skill === "listening"}
                  timed={strict}
                  attemptId={attempt.id}
                  contentVersion={exam.contentVersion}
                  answers={answers}
                  audioSet={audioSet}
                  audioDurations={audioDurations}
                  onAnswer={setAnswer}
                  // The 2-minute check runs once, after the last part's recording, never after earlier parts.
                  onReviewComplete={section.skill === "listening" && partIdx === lastListeningAudioPart ? reviewComplete ?? onListeningReviewComplete : undefined}
                  reviewAtEnd={section.skill !== "listening" || partIdx === lastListeningAudioPart}
                  simulatorMode={simulatorMode}
                  flaggedQuestions={flaggedQuestions}
                  onToggleFlag={toggleQuestionFlag}
                  partIndex={partIdx}
                  audioTimestamps={examAudioTimestamps}
                  sharedSingleAudioUrl={taskOnly ? null : sharedSingleAudioUrl}
                  // Timed IELTS: each part's start is kept on the server, so a reload resumes the recording.
                  listeningSchedule={attempt.listeningSchedule?.[g.id] ?? null}
                  mediaAlreadyStarted={strict && (attempt.mediaStarted ?? []).includes(g.id)}
                  startListening={strict && section.skill === "listening" && !versioned && g.hasAudio
                    ? () => api.post<ListeningSchedule>(`/mock/attempts/${attempt.id}/listening/${g.id}/start`)
                    : undefined}
                  serverOffsetMs={openingOffset}
                  practice={practiceHelp ? { script: practiceScripts.get(g.id), revealed: practiceRevealed } : null}
                  hideListeningPlayer={isUnifiedListeningExam}
                />;
                if (section.skill === "reading") {
                  return render({ ...source, questions: [], contentHtml: null, instructions: null }, false,
                    taskGroups.map((group) => render(group.id === source.id ? { ...group, title: null, imageUrl: null } : group, true)));
                }
                if (section.skill === "listening" && taskGroups.length > 1) {
                  const timestamp = examAudioTimestamps.find((item) => item.partNumber === partNumber);
                  const audioSource = taskGroups.find((group) => attempt.listeningSchedule?.[group.id])
                    ?? taskGroups.find((group) => group.hasAudio && group.id === timestamp?.groupId)
                    ?? source;
                  return <div key={unitKey} className="flex min-h-0 flex-1 flex-col gap-2 lg:my-2 lg:overflow-hidden">
                    <div className="shrink-0">{render({ ...audioSource, title: null, questions: [], contentHtml: null, instructions: null, imageUrl: null }, true)}</div>
                    <div data-scroll-panel className="min-h-0 flex-1 space-y-3 lg:overflow-y-auto lg:overscroll-contain lg:pr-1 lg:pb-8 scrollbar-thin">
                      {taskGroups.map((group) => <div key={group.id}>{render(group, true)}</div>)}
                    </div>
                  </div>;
                }
                return render(source);
              }}
              onReviewComplete={section.skill === "listening" ? onListeningReviewComplete : undefined}
              onNextSection={() => {
                if (multilevelReview && missingWork) setReview("advance");
                else setShowAdvanceConfirm(true);
              }}
              onSubmitSection={() => {
                void doSubmit(false);
              }}
              isLastSection={activeSection >= exam.sections.length - 1}
              isFullTest={isFullTest}
              focus={focusMode}
            />}
          </div>
          </fieldset>
          </ErrorBoundary>
        )}

        {notesDrawerOpen && (
          <div className="shrink-0 lg:my-2 lg:h-[calc(100%-1rem)]">
            <ExamNotesPanel
              notes={attemptNotes}
              syncState={saveState === "offline" ? "offline" : saveState === "saving" || saveState === "retrying" ? "pending" : "synced"}
              onClose={() => setNotesDrawerOpen(false)}
              onEdit={(note, nextText) => {
                if (note.storageKey) updateAttemptNote(note.storageKey, note.id, nextText);
              }}
              onDelete={(note) => {
                if (note.storageKey) deleteAttemptNote(note.storageKey, note.id);
              }}
              onJump={(note) => {
                const targetSkillIdx = note.skill ? exam.sections.findIndex((s) => s.skill === note.skill) : -1;
                if (targetSkillIdx >= 0 && targetSkillIdx !== activeSection && !lockedSection) {
                  flush();
                  setActiveSection(targetSkillIdx);
                }
                // Resolve owning questionId if note was created on a passage/group so the right passage opens first
                let targetQid = note.questionId;
                if (!targetQid && note.storageKey) {
                  const parts = note.storageKey.split(".");
                  const groupId = parts[1];
                  for (const sec of exam.sections) {
                    const matchedGroup = (sec.groups || []).find((g) => g.id === groupId);
                    if (matchedGroup?.questions?.[0]?.id) {
                      targetQid = matchedGroup.questions[0].id;
                      break;
                    }
                  }
                }
                if (targetQid) requestQuestionJump(targetQid);
                if (note.storageKey) {
                  window.setTimeout(() => {
                    requestAnnotationJump({
                      storageKey: note.storageKey!,
                      noteId: note.id,
                      rangeId: note.rangeId,
                      quote: note.quote,
                    });
                  }, 180);
                }
              }}
            />
          </div>
        )}
        </div>

        {review && missingWork && (
          <MultilevelSubmitReview
            work={missingWork}
            advance={review === "advance"}
            allowIncomplete={true}
            busy={submit.isPending || advance.isPending}
            onClose={() => setReview(null)}
            onJump={(skill) => { setReview(null); jumpToSection(skill); }}
            onConfirm={() => {
              const purpose = review;
              setReview(null);
              if (purpose === "advance") void goNextSection();
              else void doSubmit(false, true);
            }}
          />
        )}

        <MicCheckModal
          // Nothing left to record (e.g. reopened only to hand in): no microphone test is needed.
          open={section?.skill === "speaking" && micCheckLoaded && !micChecked
            && section.groups.some((group) => group.questions.some((question) => question.type === "speaking_task" && !audioSet.has(question.id)))}
          onConfirm={() => setMicChecked(true)}
          onClose={!strict ? () => setMicChecked(true, false) : undefined}
        />

        <SectionTransitionModal
          open={transitionModal !== null}
          completedSkill={transitionModal?.completedSkill ?? "listening"}
          nextSkill={transitionModal?.nextSkill ?? "reading"}
          onStartNext={() => setTransitionModal(null)}
        />

        <AdvanceConfirmModal
          open={showAdvanceConfirm}
          onOpenChange={setShowAdvanceConfirm}
          busy={advance.isPending}
          onConfirm={() => { setShowAdvanceConfirm(false); void goNextSection(); }}
        />

        <SubmitConfirmModal
          open={showSubmitConfirm}
          onOpenChange={setShowSubmitConfirm}
          onConfirm={() => void doSubmit(false, true)}
          isSubmitting={submit.isPending}
          answered={answered}
          total={total}
          flaggedCount={flaggedQuestions.size}
          isSingleSection={isSingleSection}
          skillName={targetSkill}
          unansweredItems={reviewData?.unanswered}
          flaggedItems={reviewData?.flagged}
          writing={reviewData?.writing}
          speaking={reviewData?.speaking}
          pendingSaves={queuedCount}
          offline={saveState === "offline"}
          onJump={(item) => {
            setShowSubmitConfirm(false);
            const index = exam.sections.findIndex((candidate) => candidate.skill === item.skill);
            if (index >= 0 && index !== activeSection && !lockedSection) { flush(); setActiveSection(index); }
            // The navigator of the (re)opened section listens for the jump once it is on screen.
            window.setTimeout(() => requestQuestionJump(item.id), 150);
          }}
        />
      </div>
    </ExamLocker>
    </StrictErrorBoundary>
  );
}

/** Compact header chip (docs/design/DESIGN_SYSTEM.md §5). */
export function StatusChip({ tone = "neutral", children, className }: { tone?: "neutral" | "warning" | "success" | "danger"; children?: React.ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex min-h-7 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-sm font-medium tabular-nums",
        tone === "neutral" && "border-border bg-bg-subtle text-fg-muted",
        tone === "warning" && "border-warning-border bg-warning-bg text-warning",
        tone === "success" && "border-success-border bg-success-bg text-success",
        tone === "danger" && "border-danger-border bg-danger-bg text-danger",
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Save state as an icon + text chip; the only live region in the runner header. */
export function SaveStatusChip({ state, label, compact = false }: { state: DisplaySaveState; label: string; compact?: boolean }) {
  const failed = state === "error" || state === "offline" || state === "conflict";
  const working = state === "saving" || state === "retrying" || state === "submitting";
  const synced = state === "idle" || state === "saved" || state === "submitted";
  return (
    <span role="status" aria-live="polite" title={label} className="shrink-0">
      <StatusChip tone={failed ? "danger" : synced ? "success" : state === "locked" ? "warning" : "neutral"} className={compact ? "max-sm:max-w-[28vw] sm:max-w-[175px] px-2 text-xs" : undefined}>
        {working ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
        ) : state === "offline" ? (
          <WifiOff className="size-3.5 shrink-0" aria-hidden />
        ) : failed ? (
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
        ) : synced ? (
          <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />
        ) : null}
        <span className={cn(compact && "min-w-0 truncate")}>{label}</span>
      </StatusChip>
    </span>
  );
}

function formatClock(ms: number) {
  const total = Math.floor(Math.max(0, ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${h > 0 ? `${pad(h)}:` : ""}${pad(m)}:${pad(total % 60)}`;
}

/** Always visible. Flashes after 10:00 and 5:00 in Reading/Writing; danger colour in the last minute. */
function Timer({ ms, label, hint, warn, locked = false }: { ms: number; label: string; hint?: string; warn: boolean; locked?: boolean }) {
  const t = useTranslations("mock.examTools");
  const alert = locked ? "none" : timerAlert(ms, warn);
  const tone = locked ? "normal" : timerTone(ms);
  const notice = alert === "five" ? t("timeWarning", { minutes: 5 }) : alert === "one" ? t("timeWarningOne") : "";
  return (
    <span className="relative inline-flex shrink-0">
      <span
        className={cn(
          "inline-flex h-9 items-center gap-1.5 rounded-control border px-2 text-sm font-semibold tabular-nums transition-colors duration-base sm:px-2.5 sm:text-base md:h-8",
          tone === "danger" ? "border-danger-border bg-danger-bg text-danger" : tone === "warning" ? "border-warning-border bg-warning-bg text-warning" : "border-border bg-surface text-fg",
        )}
        role="timer"
        aria-label={`${label}: ${formatClock(ms)}`}
        title={locked ? t("listeningTimerLocked") : hint}
        data-timer-alert={alert}
        data-timer-tone={tone}
        data-timer-locked={locked ? "true" : undefined}
      >
        <Clock className="size-3.5 sm:size-4" aria-hidden />
        {formatClock(ms)}
      </span>
      {/* A calm notice under the clock for ten seconds at 5:00 and 1:00; screen readers hear it once. */}
      <span
        aria-live="assertive"
        data-timer-notice
        className={cn(
          "pointer-events-none absolute right-0 top-full z-30 mt-2 whitespace-nowrap rounded-control border px-3 py-1.5 text-sm font-medium shadow-e2",
          tone === "danger" ? "border-danger-border bg-surface text-danger" : "border-warning-border bg-surface text-warning",
          notice ? "anim-fade" : "sr-only",
        )}
      >
        {notice}
      </span>
    </span>
  );
}

export function GuidedMultilevelGroups({
  skill,
  groups,
  activeTask,
  setActiveTask,
  strict,
  timed,
  attemptId,
  answers,
  audioSet,
  audioDurations,
  onAnswer,
  practice = false,
  simulatorMode = "cdi",
  flaggedQuestions,
  onToggleFlag,
}: {
  skill: "writing" | "speaking";
  groups: MockSection["groups"];
  activeTask: number;
  setActiveTask: (index: number) => void;
  strict: boolean;
  timed: boolean;
  attemptId: string;
  answers: Record<string, string>;
  audioSet: Set<string>;
  audioDurations?: Record<string, number>;
  onAnswer: (qid: string, value: string) => void;
  practice?: boolean;
  simulatorMode?: ExamSimulatorMode;
  flaggedQuestions?: Set<string>;
  onToggleFlag?: (qid: string) => void;
}) {
  const tg = useTranslations("mock.runnerUx");
  const tt = useTranslations("mock.textTools");
  const safeGroups = groups || [];
  const group = safeGroups[activeTask] ?? safeGroups[0];
  const sequence = skill === "speaking" && timed;
  // Timed Speaking: an uploaded answer opens the next question (and its part) automatically.
  const groupsRef = React.useRef(safeGroups);
  React.useEffect(() => { groupsRef.current = safeGroups; });
  React.useEffect(() => {
    if (!sequence) return;
    const onUploaded = (event: Event) => {
      const detail = (event as CustomEvent<{ attemptId: string; questionId: string }>).detail;
      if (detail?.attemptId !== attemptId) return;
      const next = nextSpeakingTarget(groupsRef.current, detail.questionId);
      if (!next) return;
      setActiveTask(next.groupIndex);
      requestSpeakingAutoStart(attemptId, next.questionId);
    };
    window.addEventListener("multilevel:recording-uploaded", onUploaded);
    return () => window.removeEventListener("multilevel:recording-uploaded", onUploaded);
  }, [sequence, attemptId, setActiveTask]);
  const selectTask = (index: number) => { if (canSelectSpeakingPart(sequence, activeTask, index)) setActiveTask(index); };
  if (!group) return null;
  const labels = safeGroups.map((candidate, index) => {
    const key = multilevelTaskLabels(candidate?.questions || [])[0] ?? String(index + 1);
    if (skill !== "writing") return key;
    return ({ informal_email: "1.1", formal_email: "1.2", publication: "2" } as Record<string, string>)[key] ?? key;
  });
  const sharedWritingStimulus = skill === "writing"
    ? safeGroups.slice(0, 2).map((candidate) => candidate.passageText || candidate.instructions).find((value) => !!value?.trim()) ?? undefined
    : undefined;
  const completed = safeGroups.flatMap((candidate, index) => (candidate?.questions || []).length > 0 && candidate.questions.every((question) => multilevelQuestionAnswered(question, answers, audioSet)) ? [index] : []);
  return <div className="flex min-h-0 flex-1 flex-col gap-3 lg:my-2 lg:overflow-hidden">
    <div className="shrink-0">
      <MultilevelTaskProgress skill={skill} current={activeTask} total={safeGroups.length} labels={labels} onSelect={selectTask} practice={practice} completed={completed} rawMaximum={practice ? safeGroups.reduce((sum, item) => sum + (item.questions[0]?.guidance?.rawMax ?? item.maxScore ?? 0), 0) : undefined} />
    </div>
    <GroupBlock
      group={group}
      skill={skill}
      strict={strict}
      timed={timed}
      attemptId={attemptId}
      answers={answers}
      audioSet={audioSet}
      audioDurations={audioDurations}
      onAnswer={onAnswer}
      sharedWritingStimulus={sharedWritingStimulus}
      simulatorMode={simulatorMode}
      flaggedQuestions={flaggedQuestions}
      onToggleFlag={onToggleFlag}
      partIndex={activeTask}
    />
    <div className="flex shrink-0 items-center justify-between gap-3 py-1">
      <Button type="button" variant="outline" className="min-h-[44px] min-w-[100px] px-4 touch-manipulation" disabled={activeTask === 0 || sequence} onClick={() => selectTask(activeTask - 1)}>{tg("previousTask")}</Button>
      <Button type="button" variant="outline" className="min-h-[44px] min-w-[100px] px-4 touch-manipulation" disabled={activeTask === safeGroups.length - 1} onClick={() => setActiveTask(activeTask + 1)}>{tg("nextTask")}</Button>
    </div>
  </div>;
}

function GroupBlock({
  group,
  taskOnly = false,
  taskContent,
  taskCount,
  partNumber,
  skill,
  strict,
  timed,
  attemptId,
  contentVersion,
  answers,
  audioSet,
  audioDurations,
  onAnswer,
  onReviewComplete,
  sharedWritingStimulus,
  flaggedQuestions,
  onToggleFlag,
  partIndex = 0,
  reviewAtEnd = true,
  audioTimestamps = [],
  sharedSingleAudioUrl,
  listeningSchedule = null,
  mediaAlreadyStarted = false,
  startListening,
  serverOffsetMs = 0,
  practice = null,
  hideListeningPlayer = false,
}: {
  group: MockSection["groups"][number];
  taskOnly?: boolean;
  taskContent?: React.ReactNode;
  taskCount?: number;
  partNumber?: number;
  skill: MockSkill;
  strict: boolean;
  timed: boolean;
  attemptId: string;
  contentVersion?: number | null;
  answers: Record<string, string>;
  audioSet: Set<string>;
  audioDurations?: Record<string, number>;
  onAnswer: (qid: string, val: string) => void;
  onReviewComplete?: () => void;
  sharedWritingStimulus?: string;
  simulatorMode?: ExamSimulatorMode;
  flaggedQuestions?: Set<string>;
  onToggleFlag?: (qid: string) => void;
  partIndex?: number;
  reviewAtEnd?: boolean;
  audioTimestamps?: AudioTimestampItem[];
  sharedSingleAudioUrl?: string | null;
  listeningSchedule?: ListeningSchedule | null;
  mediaAlreadyStarted?: boolean;
  startListening?: () => Promise<ListeningSchedule>;
  serverOffsetMs?: number;
  /** Practice only: the audioscript of this Listening part and the revealed answers. */
  practice?: { script?: string | null; revealed: Set<string> } | null;
  hideListeningPlayer?: boolean;
}) {
  const tg = useTranslations("mock.runnerUx");
  const tt = useTranslations("mock.textTools");
  const tp = useTranslations("mock.practiceTools");
  const [scriptOpen, setScriptOpen] = React.useState(false);
  const readingPositionKey = `bw_exam_reading_${attemptId}_v${contentVersion ?? 0}_${group.id}`;
  const [readingMobileTab, setReadingMobileTab] = React.useState<"passage" | "questions">(() => {
    try { return sessionStorage.getItem(`${readingPositionKey}_tab`) === "questions" ? "questions" : "passage"; }
    catch { return "passage"; }
  });
  const passageRef = React.useRef<HTMLDivElement>(null);
  const questionsRef = React.useRef<HTMLDivElement>(null);
  const writingTaskRef = React.useRef<HTMLDivElement>(null);
  const bodyScrollRef = React.useRef<HTMLDivElement>(null);
  const hasPassage = !taskOnly && !!(group.passageText || (skill === "reading" && group.imageUrl)) && !(skill === "writing" && sharedWritingStimulus);
  const hasGappedContent = hasGappedDocument(group.contentHtml);
  const matchingBank = sharedMatchingOptions(group.questions);
  const gapNumbers = React.useMemo(() => new Set(gapNumbersIn(sanitizeGappedContent(group.contentHtml ?? ""))), [group.contentHtml]);

  // Resolve single-audio timestamp boundaries for this Listening part
  const stimTs = group.stimulusRef as { startSec?: number; endSec?: number | null } | null | undefined;
  const matchedTs = audioTimestamps.find((ts) => ts.groupId === group.id)
    ?? audioTimestamps.find((ts) => ts.partNumber === (partNumber ?? partIndex + 1));
  const startSec = group.startSec ?? stimTs?.startSec ?? matchedTs?.startSec;
  const endSec = group.endSec ?? stimTs?.endSec ?? matchedTs?.endSec ?? null;

  const hasListeningAudio = !taskOnly && Boolean(group.hasAudio || (skill === "listening" && sharedSingleAudioUrl));
  const audioSrc = group.hasAudio
    ? media(`/mock/groups/${group.id}/audio${strict ? `?attemptId=${attemptId}` : ""}`)
    : sharedSingleAudioUrl
    ? sharedSingleAudioUrl.startsWith("/api/")
      ? sharedSingleAudioUrl
      : media(sharedSingleAudioUrl)
    : "";

  // Wide screens: passage | divider | questions, each column scrolling on its own.
  // Writing: the task (picture, instructions, text, prompt) beside the answer. One split only — the passage lives in
  // the task column, so there is never a split inside a split.
  const isWritingSplit = skill === "writing" && !hasGappedContent;
  const isPassageSplit = hasPassage && !isWritingSplit;
  // Passage / Questions tabs on phones are for Reading; Writing stacks the task above the answer.
  const tabbed = isPassageSplit && skill === "reading";
  const [readingSplit, setReadingSplit] = useReadingSplit();
  const [writingSplit, setWritingSplit] = useWritingSplit();
  const splitRef = React.useRef<HTMLDivElement>(null);
  const isMapSplit = Boolean(skill === "listening" && group.imageUrl);
  React.useEffect(() => {
    if (!tabbed) return;
    try { sessionStorage.setItem(`${readingPositionKey}_tab`, readingMobileTab); } catch {}
  }, [readingMobileTab, readingPositionKey, tabbed]);
  React.useEffect(() => {
    if (taskOnly) return;
    const attach = (panelKey: string, panel: HTMLDivElement | null) => {
      if (!panel || !panel.getClientRects().length) return undefined;
      const saved = readPanelScroll(attemptId, contentVersion, panelKey);
      let lastTop = saved ?? 0;
      if (saved != null && saved > 0) {
        panel.scrollTop = saved;
      }
      let rafId = 0;
      const onScroll = () => {
        lastTop = panel.scrollTop;
        if (rafId) return;
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          savePanelScroll(attemptId, contentVersion, panelKey, lastTop);
        });
      };
      panel.addEventListener("scroll", onScroll, { passive: true });
      return () => {
        if (rafId) cancelAnimationFrame(rafId);
        savePanelScroll(attemptId, contentVersion, panelKey, lastTop);
        panel.removeEventListener("scroll", onScroll);
      };
    };
    const cleanups = [
      tabbed ? attach(`passage:${group.id}`, passageRef.current) : undefined,
      tabbed ? attach(`questions:${group.id}`, questionsRef.current) : undefined,
      isWritingSplit ? attach(`writing-task:${group.id}`, writingTaskRef.current) : undefined,
      !isPassageSplit && !isWritingSplit ? attach(`body:${group.id}`, bodyScrollRef.current) : undefined,
    ];
    return () => {
      for (const fn of cleanups) fn?.();
    };
  }, [attemptId, contentVersion, group.id, readingMobileTab, tabbed, isWritingSplit, isPassageSplit, taskOnly]);
  React.useEffect(() => {
    const element = splitRef.current;
    if (!tabbed || !element) return;
    const show = (event: Event) => {
      if (readingMobileTab === "passage" && window.matchMedia("(max-width: 1023px)").matches) {
        event.preventDefault();
        setReadingMobileTab("questions");
      }
    };
    element.addEventListener("bw-exam-show-question", show);
    return () => element.removeEventListener("bw-exam-show-question", show);
  }, [tabbed, readingMobileTab]);

  // Jump targets must clear the real sticky stack (exam header + this part's audio panel),
  // whose height varies with wrapping, zoom and viewport: measure it instead of guessing.
  const stickyHost = React.useRef<HTMLDivElement>(null);
  const stickyAudio = React.useRef<HTMLDivElement>(null);
  const [stickyOffset, setStickyOffset] = React.useState(112);
  React.useEffect(() => {
    const panel = stickyAudio.current;
    if (!panel || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const sticky = getComputedStyle(panel).position === "sticky";
      const header = document.querySelector<HTMLElement>("[data-runner-header]")?.offsetHeight ?? 56;
      setStickyOffset(Math.ceil(header + (sticky ? panel.offsetHeight : 0) + 12));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, []);
  const isBoundedSplit = !taskOnly && (isPassageSplit || isWritingSplit);
  return (
    <Card
      className={cn(
        taskOnly
          ? "p-3 sm:p-4"
          : "flex min-h-0 flex-1 flex-col p-3 sm:p-4 lg:my-2 lg:overflow-hidden",
      )}
      ref={stickyHost}
      style={{ "--bw-sticky-offset": `${stickyOffset}px` } as React.CSSProperties}
    >
      {group.title && !taskContent && <h3 className="shrink-0 font-semibold text-fg">{group.title}</h3>}
      {!hideListeningPlayer && hasListeningAudio && skill === "listening" ? (
        // The recording stays pinned above the scrollable questions on desktop (never clips question instructions).
        <div data-layout-content data-testid="listening-sticky-audio" ref={stickyAudio} className={cn("z-10 -mx-3 mb-2 shrink-0 border-b border-border bg-surface/95 px-3 py-1 backdrop-blur-xl sm:-mx-4 sm:px-4 max-lg:[@media(min-height:720px)_and_(min-width:640px)]:sticky max-lg:[@media(min-height:720px)_and_(min-width:640px)]:top-14", group.title ? "mt-1.5" : "-mt-3 rounded-t-card sm:-mt-4")}>
          {group.questions[0]?.guidance && strict ? <MultilevelListening
            prepare={() => api.post<MediaPhase>(`/mock/attempts/${attemptId}/listening/${group.id}/prepare`)}
            play={() => api.post<MediaPhase>(`/mock/attempts/${attemptId}/listening/${group.id}/play`)}
            load={async () => { const res = await fetch(audioSrc); if (!res.ok) throw new Error('Audio loading failed'); return res.blob(); }}
            alreadyStarted={mediaAlreadyStarted}
          /> : <ListeningAudio
            src={audioSrc}
            strict={strict}
            onReviewComplete={strict ? onReviewComplete : undefined}
            reviewAtEnd={reviewAtEnd}
            startSec={startSec}
            endSec={endSec}
            partLabel={group.title || tg("partN", { n: partIndex + 1 })}
            timestamps={audioTimestamps}
            schedule={listeningSchedule}
            startSchedule={group.hasAudio ? startListening : undefined}
            serverOffsetMs={serverOffsetMs}
            hasScript={Boolean(practice && skill === "listening" && practice.script?.trim())}
            scriptOpen={scriptOpen}
            onToggleScript={() => setScriptOpen((v) => !v)}
          />}
        </div>
      ) : (
        !hideListeningPlayer && !taskOnly && group.hasAudio && (
          <audio
            controls
            src={audioSrc}
            className="mt-2 w-full shrink-0"
            preload="none"
          >
            <track kind="captions" />
          </audio>
        )
      )}
      {!hideListeningPlayer && skill === "listening" && !taskOnly && !hasListeningAudio && <p role="status" className="shrink-0 text-sm text-fg-muted">{tg("partAudioUnavailable")}</p>}

      {/* Mobile Tab Switcher for Reading when passage exists */}
      {tabbed && (
        <div className="mt-2 flex shrink-0 rounded-control border border-border bg-bg-subtle p-1 lg:hidden" role="group" aria-label={tg("passageOrQuestions")}>
          <button
            type="button"
            aria-pressed={readingMobileTab === "passage"}
            onClick={() => setReadingMobileTab("passage")}
            className={cn(
              "min-h-10 flex-1 rounded-field text-sm font-semibold transition-colors duration-fast touch-manipulation",
              readingMobileTab === "passage"
                ? "bg-surface text-fg shadow-e1"
                : "text-fg-muted hover:text-fg"
            )}
          >
            {tg("passageTab")}
          </button>
          <button
            type="button"
            aria-pressed={readingMobileTab === "questions"}
            onClick={() => setReadingMobileTab("questions")}
            className={cn(
              "min-h-10 flex-1 rounded-field text-sm font-semibold transition-colors duration-fast touch-manipulation",
              readingMobileTab === "questions"
                ? "bg-surface text-fg shadow-e1"
                : "text-fg-muted hover:text-fg"
            )}
          >
            {tg("questionsTab", { count: taskCount ?? group.questions.length })}
          </button>
        </div>
      )}

      {(() => {
        const showPracticeScript = Boolean(practice && skill === "listening" && scriptOpen && practice.script?.trim());
        const mainBody = (
          <div
            ref={!taskOnly && !isBoundedSplit ? bodyScrollRef : undefined}
            data-scroll-panel={!taskOnly && !isBoundedSplit ? "" : undefined}
            className={cn(
              !taskOnly && !isBoundedSplit && "min-h-0 flex-1 lg:overflow-y-auto lg:overscroll-contain lg:pr-1 lg:pb-6 scrollbar-thin",
              isBoundedSplit && "flex min-h-0 flex-1 flex-col lg:overflow-hidden",
            )}
          >
      {group.imageUrl && !(skill === "reading" && taskContent) && !isMapSplit && !isWritingSplit && (
        <div className="mt-2">
          <GroupImage groupId={group.id} compact={skill === "speaking"} alt={group.title ? tg("pictureFor", { title: group.title }) : tg("pictureForPart")} />
        </div>
      )}
      {group.instructions && !isWritingSplit && (
        <div data-testid="group-instructions" className="mt-2 scroll-mt-[var(--bw-sticky-offset,7rem)] text-sm font-medium text-fg-muted">
          <CbtAnnotatedText
            text={group.instructions}
            storageKey={`${attemptId}.${group.id}.instructions`}
            skill={skill}
            locationLabel={group.title ?? `${skill} ${partNumber ?? partIndex + 1}`}
          />
        </div>
      )}
      {skill === "speaking" && group.questions[0]?.guidance && (
        <section className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-control border border-brand/20 bg-brand-subtle p-3">
          <div>
            {/* The part name is already the group heading when the two agree. */}
            {multilevelTaskName(group.questions[0].guidance, tg("speakingPart")) !== group.title && (
              <p className="font-semibold text-fg">{multilevelTaskName(group.questions[0].guidance, tg("speakingPart"))}</p>
            )}
            <p className="text-sm text-fg-muted">{tg("responsesCount", { count: group.questions.length })}</p>
            {group.questions.length > 1 && <p className="mt-1 text-sm text-fg-muted">{tg("responseTiming")}: {group.questions.map((question) => question.guidance?.responseSeconds ? `${question.guidance.responseSeconds}s` : null).filter(Boolean).join(" · ")}</p>}
          </div>
          <MultilevelTaskMeta question={group.questions[0]} />
        </section>
      )}
      {skill === "writing" && sharedWritingStimulus && (
        <section className="mt-2 shrink-0 rounded-control border border-brand/20 bg-brand-subtle p-3" aria-label={tg("sharedSituation")}>
          <p className="text-sm font-semibold text-brand-subtle-fg">{tg("sharedSituation")}</p>
          <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-fg">{sharedWritingStimulus}</p>
        </section>
      )}

      <div
        ref={splitRef}
        className={cn(
          isBoundedSplit ? "mt-2 min-h-0 flex-1" : "mt-2",
          isPassageSplit || isWritingSplit
            ? "lg:grid lg:h-full lg:grid-cols-[minmax(280px,var(--reading-passage))_auto_minmax(320px,var(--reading-questions))] lg:items-stretch lg:gap-2 lg:overflow-hidden"
            : isMapSplit && !hasGappedContent && "lg:grid lg:grid-cols-2 lg:items-start lg:gap-6",
        )}
        style={isPassageSplit
          ? ({ "--reading-passage": `${readingSplit}fr`, "--reading-questions": `${100 - readingSplit}fr` } as React.CSSProperties)
          : isWritingSplit
            ? ({ "--reading-passage": `${writingSplit}fr`, "--reading-questions": `${100 - writingSplit}fr` } as React.CSSProperties)
            : undefined}
      >
        {isMapSplit && (
          // Sticky only beside the questions on wide screens; on phones a sticky
          // map would cover the questions it belongs to.
          <div className="mb-3 flex flex-col items-center justify-center rounded-xl border border-border bg-bg-subtle/50 p-3 shadow-inner lg:sticky lg:top-0 lg:mb-0 lg:max-h-full lg:overflow-y-auto">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-fg-muted">
              {group.title || tg("map")}
            </p>
            <GroupImage groupId={group.id} alt={group.title ? tg("mapFor", { title: group.title }) : tg("mapForPart")} />
          </div>
        )}
        {isWritingSplit && (() => {
          const singleQuestion = (group?.questions || []).length === 1 ? group.questions[0] : null;
          const deduped = singleQuestion
            ? distinctWritingTaskContent(group.instructions, singleQuestion.prompt)
            : { instructions: group.instructions ?? null, prompt: null };
          const taskLoc = group.title ?? `Task ${partNumber ?? partIndex + 1}`;
          return (
          <div
            ref={writingTaskRef}
            data-scroll-panel
            data-testid="writing-task-panel"
            className={cn("mb-4 space-y-3 rounded-card border border-border bg-surface p-4 sm:p-5 lg:mb-0 lg:h-full lg:min-h-0 lg:min-w-0 lg:overflow-y-auto lg:overscroll-contain lg:rounded-none lg:border-0 lg:bg-transparent lg:py-1 lg:pl-1 lg:pr-3 lg:pb-8 scrollbar-thin", !(group.imageUrl || group.instructions || hasPassage || (group?.questions || []).some((q) => q.prompt?.trim())) && "hidden lg:block")}
            // The task scrolls on its own beside the answer: keyboard users can focus and scroll it.
            tabIndex={0}
            role="region"
            aria-label={tg("writingTaskRegion")}
          >
            {group.imageUrl && <GroupImage groupId={group.id} uncropped alt={group.title ? tg("pictureFor", { title: group.title }) : tg("pictureForPart")} />}
            {deduped.instructions && (
              <div className="text-sm font-medium leading-relaxed text-fg-muted">
                <CbtAnnotatedText text={deduped.instructions} storageKey={`${attemptId}.${group.id}.instructions`} skill={skill} locationLabel={taskLoc} />
              </div>
            )}
            {hasPassage && (
              <div className="whitespace-pre-line text-base leading-relaxed text-fg sm:text-[16px] sm:leading-[1.7]" {...{ [VOCAB_TEXT_ATTRIBUTE]: "" }}>
                <CbtAnnotatedText text={group.passageText ?? ""} storageKey={`${attemptId}.${group.id}.passage`} skill={skill} locationLabel={taskLoc} />
              </div>
            )}
            {/* Wide screens: the prompt sits with the task (phones keep it with the answer, below). */}
            <div className="hidden space-y-3 lg:block">
              {singleQuestion ? (
                deduped.prompt ? (
                  <div key={singleQuestion.id} className="whitespace-pre-line text-base leading-relaxed text-fg sm:text-[16px] sm:leading-[1.7]" {...{ [VOCAB_TEXT_ATTRIBUTE]: "" }}>
                    <CbtAnnotatedText text={deduped.prompt} storageKey={`${attemptId}.${singleQuestion.id}.prompt`} skill={skill} locationLabel={taskLoc} questionId={singleQuestion.id} />
                  </div>
                ) : null
              ) : (group?.questions || []).map((q) => (
                <div key={q.id} className="whitespace-pre-line text-base leading-relaxed text-fg sm:text-[16px] sm:leading-[1.7]" {...{ [VOCAB_TEXT_ATTRIBUTE]: "" }}>
                  <CbtAnnotatedText text={q.prompt ?? ""} storageKey={`${attemptId}.${q.id}.prompt`} skill={skill} locationLabel={taskLoc} questionId={q.id} />
                </div>
              ))}
            </div>
          </div>
          );
        })()}
        {isWritingSplit && <ReadingSplitDivider variant="writing" value={writingSplit} onChange={setWritingSplit} containerRef={splitRef} />}
        {isPassageSplit && (
          <div
            ref={passageRef}
            data-scroll-panel
            className={cn(
              "whitespace-pre-line rounded-card border border-border bg-surface p-4 font-normal text-base leading-relaxed text-fg max-w-[70ch] sm:text-[16px] sm:leading-[1.72] lg:max-w-none lg:rounded-none lg:border-0 lg:bg-transparent lg:py-1 lg:pl-1 lg:pr-4 lg:pb-8 scrollbar-thin",
              "lg:block lg:h-full lg:min-h-0 lg:min-w-0 lg:overflow-y-auto lg:overscroll-contain",
              readingMobileTab === "passage" ? "mb-4 block" : "hidden"
            )}
            // The passage scrolls on its own: keyboard users can focus and scroll it.
            tabIndex={0}
            {...{ [VOCAB_TEXT_ATTRIBUTE]: "" }}
            role="region"
            aria-label={tg("passageRegion")}
          >
            {group.title && (
              <h2 className="mb-3 border-b border-border/60 pb-2 text-lg font-semibold tracking-tight text-fg sm:text-xl">
                {group.title}
              </h2>
            )}
            {taskContent && group.imageUrl && <GroupImage groupId={group.id} alt={group.title ?? tg("pictureForPart")} />}
            <div className="max-w-[68ch] font-normal leading-[1.72] text-fg/95">
              <CbtAnnotatedText
                text={group.passageText ?? ""}
                storageKey={`${attemptId}.${group.id}.passage`}
                skill={skill}
                locationLabel={group.title ?? `Passage ${partNumber ?? partIndex + 1}`}
              />
            </div>
            <div className="mt-4 border-t border-border/60 pt-3 text-center lg:hidden">
              <Button
                type="button"
                size="sm"
                className="w-full bg-brand font-semibold text-bg touch-manipulation"
                aria-pressed={readingMobileTab === "questions"}
                onClick={() => setReadingMobileTab("questions")}
              >
                {tg("goToQuestions")} →
              </Button>
            </div>
          </div>
        )}
        {isPassageSplit && <ReadingSplitDivider value={readingSplit} onChange={setReadingSplit} containerRef={splitRef} />}
        {taskContent ? <div ref={questionsRef} data-scroll-panel data-testid="reading-task-groups" className={cn(
          "min-h-0 min-w-0 space-y-3 lg:block lg:h-full lg:overflow-y-auto lg:overscroll-contain lg:pr-1 lg:pb-8 scrollbar-thin",
          tabbed && readingMobileTab === "passage" && "hidden",
        )}>{taskContent}</div> : <div className={cn("min-h-0 min-w-0", isWritingSplit ? "flex flex-col lg:h-full lg:overflow-y-auto lg:overscroll-contain lg:pl-2 lg:pr-1 scrollbar-thin" : "space-y-4")}>
        {hasGappedContent && (
          <div className="overflow-x-auto rounded-field border border-border bg-surface p-3 sm:p-4">
            {practice && (skill === "listening" || skill === "reading") && (
              <details className="mb-3 text-sm">
                <summary className="cursor-pointer text-xs font-medium text-fg-muted">{tg("practiceShowAnswers")}</summary>
                <ul className="mt-2 space-y-1">
                  {group.questions.map((q) => (
                    <li key={q.id} className="flex flex-wrap items-baseline gap-2">
                      <span className="font-semibold tabular-nums text-fg">{(q as { displayNumber?: number }).displayNumber ?? q.number}</span>
                      <RevealAnswer attemptId={attemptId} questionId={q.id} initiallyRevealed={practice.revealed.has(q.id)} />
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <GappedContent
              contentHtml={group.contentHtml!}
              questions={group.questions}
              highlightStorageKey={skill === "listening" || skill === "reading" ? `${attemptId}.${group.id}.content` : undefined}
              highlightLabels={{ highlight: tt("highlight"), clear: tt("clearShort"), toolbar: tt("toolbar") }}
              renderGap={({ number, question }) =>
                question ? (
                  <span id={`q-${question.id}`} className="mx-1 inline-flex max-w-full items-center gap-1 align-middle">
                    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-brand-subtle text-xs font-semibold text-brand-subtle-fg tabular-nums">
                      {(question as { displayNumber?: number }).displayNumber ?? number}
                    </span>
                    <Input
                      value={answers[question.id] ?? ""}
                      onChange={(event) => onAnswer(question.id, event.target.value)}
                      aria-label={tg("answerFor", { number: (question as { displayNumber?: number }).displayNumber ?? number })}
                      className="inline-flex h-8 min-w-24 w-32 sm:w-40"
                    />
                  </span>
                ) : (
                  <span className="mx-1 inline-flex rounded bg-danger-bg px-2 py-1 text-xs text-danger" role="alert">
                    Q{number}
                  </span>
                )
              }
            />
          </div>
        )}
          <div
            className={cn(
              isWritingSplit ? "flex min-h-0 flex-1 flex-col" : "space-y-3",
              "lg:block",
              isWritingSplit && "lg:flex lg:h-full lg:min-h-0 lg:flex-col",
              isPassageSplit && "lg:h-full lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:pr-1 lg:pb-8 scrollbar-thin",
              isMapSplit && "lg:pl-2 lg:pr-1",
              tabbed ? (readingMobileTab === "questions" ? "block" : "hidden") : "block"
            )}
          >
            {tabbed && (
              <div className="mb-2 flex items-center justify-between border-b border-border/60 pb-2 lg:hidden">
                <span className="text-xs font-medium text-fg-muted">{tg("questionCount", { count: (group?.questions || []).length })}</span>
                <button
                  type="button"
                  aria-pressed={readingMobileTab === "passage"}
                  onClick={() => setReadingMobileTab("passage")}
                  className="text-xs font-semibold text-brand underline underline-offset-4 touch-manipulation"
                >
                  ← {tg("backToPassage")}
                </button>
              </div>
            )}
            <MatchingOptionBank options={matchingBank} />
            {group.questions.filter((q) => !gapNumbers.has(q.number)).map((q) => (
              <div key={q.id} id={`q-${q.id}`} data-q-row className={cn("scroll-mt-[var(--bw-sticky-offset,7rem)] [&:has([data-compact-question])]:-my-1.5 [&:has([data-compact-question])]:border-b [&:has([data-compact-question])]:border-border/60", isWritingSplit && "flex min-h-0 flex-1 flex-col")} {...(isWritingSplit ? { "data-testid": "writing-answer-panel" } : {})}>
                <QuestionInput
                  key={q.id}
                  question={q}
                  groupTitle={group.title ?? undefined}
                  groupInstructions={group.instructions}
                  attemptId={attemptId}
                  value={answers[q.id] ?? ""}
                  hasAudio={audioSet.has(q.id)}
                  audioDurationMs={audioDurations?.[q.id]}
                  timed={timed}
                  sharedBank={matchingBank.length > 0}
                  unavailableOptions={group.optionsReusable === false ? usedMatchingOptions(group.questions, answers, q.id) : []}
                  onChange={(v) => onAnswer(q.id, v)}
                  multilevelSkill={skill}
                  isFlagged={flaggedQuestions?.has(q.id)}
                  onToggleFlag={onToggleFlag ? () => onToggleFlag(q.id) : undefined}
                  promptInTaskPanel={isWritingSplit}
                />
                {practice && (skill === "listening" || skill === "reading") && (
                  <RevealAnswer attemptId={attemptId} questionId={q.id} initiallyRevealed={practice.revealed.has(q.id)} />
                )}
              </div>
            ))}
          </div>
        </div>}
      </div>
      </div>
        );
        if (!showPracticeScript) return mainBody;
        return (
          <div className="flex min-h-0 flex-1 flex-col gap-3 lg:grid lg:grid-cols-[minmax(280px,38%)_minmax(0,1fr)] lg:gap-4 lg:overflow-hidden">
            <aside
              data-testid="practice-audioscript-pane"
              role="region"
              aria-label={tp("scriptTitle")}
              className="max-h-60 shrink-0 overflow-y-auto rounded-field border border-border bg-bg-subtle p-3 text-sm leading-relaxed text-fg lg:max-h-none lg:h-full scrollbar-thin"
            >
              <div className="mb-2 flex items-center justify-between gap-2 border-b border-border pb-1.5">
                <span className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{tp("scriptTitle")}</span>
                <button
                  type="button"
                  onClick={() => setScriptOpen(false)}
                  aria-label={tp("hideScript")}
                  className="inline-flex size-6 items-center justify-center rounded text-fg-muted hover:bg-surface-hover hover:text-fg"
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              </div>
              <p className="whitespace-pre-line">{practice?.script}</p>
            </aside>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:overflow-hidden">
              {mainBody}
            </div>
          </div>
        );
      })()}
    </Card>
  );
}

export function EssayQuestionEditor({
  q,
  attemptId,
  value,
  onChange,
  multilevelSkill,
  groupTitle,
  header,
  promptInTaskPanel = false,
}: {
  promptInTaskPanel?: boolean;
  q: MockQuestion;
  attemptId: string;
  value: string;
  onChange: (v: string) => void;
  multilevelSkill?: MockSkill;
  groupTitle?: string;
  header: React.ReactNode;
}) {
  const tx = useTranslations("mock.runnerUx");
  // Spec §2.3: Task1 min 150, Task2 min 250 (soft — warning, no hard block).
  const minWords = q.guidance?.wordMin ?? (q.type === "essay_task1" ? 150 : q.type === "essay_task2" ? 250 : (q.wordLimit ?? 0));

  // A browser draft may be older than the server (for example after another tab
  // saved or cleared an answer). Offer it explicitly rather than overwriting.
  const draftKey = `bw_writing_draft_${attemptId}_${q.id}`;
  const [dismissedDraftKey, setDismissedDraftKey] = React.useState<string | null>(null);
  const subscribeDraft = React.useCallback((notify: () => void) => {
    window.addEventListener("storage", notify);
    return () => window.removeEventListener("storage", notify);
  }, []);
  const browserDraft = React.useSyncExternalStore(subscribeDraft, () => {
    try {
      return localStorage.getItem(draftKey);
    } catch { return null; }
  }, () => null);

  const handleWritingChange = (text: string) => {
    setDismissedDraftKey(draftKey);
    onChange(text);
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem(draftKey, text);
        setLocalDraft(text);
      } catch { setLocalDraft(null); }
    }
  };

  const [writingMode, setWritingMode] = React.useState<"type" | "image">("type");
  const [localDraft, setLocalDraft] = React.useState<string | null>(browserDraft);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {browserDraft !== null && browserDraft !== value && dismissedDraftKey !== draftKey && (
        <details className="shrink-0 rounded-xl border border-warning-border bg-warning-bg p-3 text-sm text-fg">
          <summary className="cursor-pointer font-semibold">{tx("writingDraftFound")}</summary>
          <p className="mt-2 text-fg-muted">{tx("writingDraftExplanation")}</p>
          <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-surface p-2 font-sans">{browserDraft.trim() ? browserDraft : tx("writingDraftEmpty")}</pre>
          <Button type="button" variant="outline" className="mt-2 min-h-[44px]" onClick={() => handleWritingChange(browserDraft)}>{tx("writingDraftRestore")}</Button>
        </details>
      )}
      {q.guidance && multilevelSkill === "writing" ? (
        <div className="shrink-0 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {multilevelTaskName(q.guidance, `Task ${q.number}`) === groupTitle
              ? <span />
              : <p className="font-semibold text-fg">{multilevelTaskName(q.guidance, `Task ${q.number}`)}</p>}
            <MultilevelTaskMeta question={q} />
          </div>
          <p className={cn("whitespace-pre-line text-sm text-fg", promptInTaskPanel && "lg:hidden")}>{q.prompt}</p>
        </div>
      ) : <div className="shrink-0">{header}</div>}

      {/* Writing input mode switcher: typing vs handwritten paper upload */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1 rounded-control border border-border bg-bg-subtle p-1" role="group" aria-label={tx("writingModeLabel")}>
          <button
            type="button"
            aria-pressed={writingMode === "type"}
            onClick={() => setWritingMode("type")}
            className={cn(
              "flex min-h-8 items-center gap-1.5 rounded-field px-2.5 text-sm font-medium transition-colors duration-fast",
              writingMode === "type"
                ? "bg-surface text-fg shadow-e1"
                : "text-fg-muted hover:text-fg"
            )}
          >
            <Keyboard className="size-3.5" aria-hidden /> {tx("writingModeType")}
          </button>
          <button
            type="button"
            aria-pressed={writingMode === "image"}
            onClick={() => setWritingMode("image")}
            className={cn(
              "flex min-h-8 items-center gap-1.5 rounded-field px-2.5 text-sm font-medium transition-colors duration-fast",
              writingMode === "image"
                ? "bg-surface text-fg shadow-e1"
                : "text-fg-muted hover:text-fg"
            )}
          >
            <Camera className="size-3.5" aria-hidden /> {tx("writingModeOcr")}
          </button>
        </div>
        {value.trim() && localDraft === value && (
          <span className="flex items-center gap-1 text-sm font-medium text-brand-subtle-fg">
            <CheckCircle2 className="size-3" aria-hidden /> {tx("writingDraftKept")}
          </span>
        )}
      </div>

      {writingMode === "image" ? (
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
          <WritingImageOcr
            attemptId={attemptId}
            questionId={q.id}
            currentText={value}
            onExtractedText={(ocrText, mode) => {
              const nextText =
                mode === "append" && value.trim()
                  ? `${value.trim()}\n\n${ocrText}`
                  : ocrText;
              handleWritingChange(nextText);
            }}
          />
          {value.trim() && (
            <div className="space-y-1.5 rounded-xl border border-brand/20 bg-brand-subtle/20 p-3">
              <div className="flex items-center justify-between text-xs font-semibold text-brand">
                <span>{tx("ocrEditTitle")}</span>
                <span className="tabular-nums">{tx("wordCount", { count: countWords(value) })}</span>
              </div>
              <Textarea
                value={value}
                onChange={(e) => handleWritingChange(e.target.value)}
                className="min-h-36 resize-y font-sans text-base leading-relaxed"
                placeholder={tx("ocrPlaceholder")}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
                {...{ [WRITING_AREA_ATTRIBUTE]: "" }}
              />
            </div>
          )}
        </div>
      ) : (
        <>
          <Textarea
            value={value}
            onChange={(e) => handleWritingChange(e.target.value)}
            className="min-h-60 flex-1 resize-y font-sans text-base leading-relaxed touch-manipulation focus-visible:border-brand sm:text-[16px] lg:min-h-[12rem] lg:resize-none"
            aria-label={tx("writingResponseLabel", { number: q.displayNumber ?? q.number })}
            placeholder={tx("writingPlaceholder")}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            autoComplete="off"
            {...{ [WRITING_AREA_ATTRIBUTE]: "" }}
          />
          <div className="shrink-0 pt-0.5 text-xs">
            <WritingResponseGuide value={value} minimum={minWords} maximum={q.guidance?.wordMax} taskKey={`${attemptId}:${q.id}`} suggestedMinutes={suggestedWritingMinutes(q.type)} />
          </div>
        </>
      )}
    </div>
  );
}

function QuestionInput({
  question: q,
  attemptId,
  value,
  hasAudio,
  audioDurationMs,
  timed,
  onChange,
  unavailableOptions,
  sharedBank,
  multilevelSkill,
  groupTitle,
  isFlagged,
  onToggleFlag,
  promptInTaskPanel = false,
  groupInstructions,
}: {
  /** Writing split view: on wide screens the prompt is shown in the task column, not again above the answer. */
  promptInTaskPanel?: boolean;
  groupInstructions?: string | null;
  question: MockQuestion;
  attemptId: string;
  value: string;
  hasAudio: boolean;
  audioDurationMs?: number;
  timed: boolean;
  onChange: (v: string) => void;
  unavailableOptions?: string[];
  sharedBank?: boolean;
  multilevelSkill?: MockSkill;
  groupTitle?: string;
  isFlagged?: boolean;
  onToggleFlag?: () => void;
}) {
  const tx = useTranslations("mock.runnerUx");

  // Flag sits beside the question number: one tap target (44 px on phones), state in aria-pressed.
  const flagButton = onToggleFlag ? (
    <button
      type="button"
      onClick={onToggleFlag}
      aria-pressed={!!isFlagged}
      aria-label={isFlagged ? tx("unflagTitle") : tx("flagActionTitle")}
      title={isFlagged ? tx("unflagTitle") : tx("flagActionTitle")}
      data-question-flag
      className={cn(
        "-my-1.5 -mr-1.5 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-control px-2 text-sm font-medium transition-colors duration-fast md:min-h-9 md:min-w-9",
        isFlagged ? "bg-warning-bg text-warning" : "text-fg-subtle hover:bg-surface-hover hover:text-fg",
      )}
    >
      <Flag className={cn("size-4", isFlagged && "fill-current")} aria-hidden />
      <span className="hidden lg:inline">{isFlagged ? tx("flaggedShort") : tx("flagAction")}</span>
    </button>
  ) : null;

  const ts = useTranslations("mock.stepper");
  const writingTaskHeading = ESSAY.has(q.type)
    ? ts("taskN", { n: q.type === "essay_task2" ? 2 : q.displayNumber ?? q.number })
    : null;

  const header = (
    <div className="flex items-start gap-2.5">
      <span className="grid size-7 shrink-0 place-items-center rounded-field border border-border-strong bg-bg-subtle text-sm font-bold text-fg tabular-nums">
        {q.displayNumber ?? q.number}
      </span>
      <p className={cn("min-w-0 flex-1 whitespace-pre-line pt-0.5 text-base leading-relaxed text-fg", promptInTaskPanel && "lg:hidden")}>{q.prompt}</p>
      {promptInTaskPanel && (
        <span className="hidden min-w-0 flex-1 items-center gap-2 pt-0.5 text-sm font-semibold text-fg lg:flex">
          <span className="truncate">{writingTaskHeading ?? groupTitle}</span>
        </span>
      )}
      {flagButton}
    </div>
  );

  if (q.type === "speaking_task") {
    return (
      <div className="space-y-3" data-testid="speaking-workspace">
        <div className="max-h-[38dvh] overflow-y-auto rounded-card border border-border bg-surface p-3.5 sm:p-4 scrollbar-thin" data-testid="speaking-cue-card">
          {header}
        </div>
        <div className="shrink-0" data-testid="speaking-controls">
          {q.guidance ? <MultilevelRecorder attemptId={attemptId} questionId={q.id} timed={timed} initialHasAudio={hasAudio} initialAudioDurationMs={audioDurationMs} responseSeconds={q.guidance.responseSeconds} prompt={q.prompt}
            startPhase={() => api.post<MediaPhase>(`/mock/attempts/${attemptId}/speaking/${q.id}/start`)}
            upload={async (blob) => { const form = new FormData(); form.append('audio', blob, recordingFileName(blob)); return api.post(`/mock/attempts/${attemptId}/speaking/${q.id}`, form); }}
          /> : <SpeakingRecorder attemptId={attemptId} questionId={q.id} initialHasAudio={hasAudio} prompt={q.prompt} />}
        </div>
      </div>
    );
  }

  if (ESSAY.has(q.type)) {
    return (
      <EssayQuestionEditor
        q={q}
        attemptId={attemptId}
        value={value}
        onChange={onChange}
        multilevelSkill={multilevelSkill}
        groupTitle={groupTitle}
        header={header}
        promptInTaskPanel={promptInTaskPanel}
      />
    );
  }

  const canAnnotateObjective = multilevelSkill === "listening" || multilevelSkill === "reading";
  const questionLoc = `${groupTitle ? `${groupTitle} · ` : ""}Q${q.displayNumber ?? q.number}`;

  return (
    <div className="space-y-2">
      <ObjectiveQuestionInput
        question={q}
        value={value}
        onChange={onChange}
        unavailableOptions={unavailableOptions}
        sharedBank={sharedBank}
        headerAction={flagButton}
        // Reading and Listening question prompts and option labels can be highlighted and annotated (kept with the attempt).
        renderPrompt={canAnnotateObjective ? (text, part) => (
          <CbtAnnotatedText
            inline={part !== undefined}
            text={text}
            storageKey={`${attemptId}.${q.id}.prompt${part && part !== "a" ? `.${part}` : ""}`}
            skill={multilevelSkill}
            locationLabel={questionLoc}
            questionId={q.id}
          />
        ) : undefined}
        renderOption={canAnnotateObjective ? (optionText, optIdx) => (
          <CbtAnnotatedText
            inline
            text={optionText}
            storageKey={`${attemptId}.${q.id}.opt${optIdx}`}
            skill={multilevelSkill}
            locationLabel={questionLoc}
            questionId={q.id}
          />
        ) : undefined}
        compact={canAnnotateObjective}
        groupInstructions={groupInstructions}
      />
    </div>
  );
}

