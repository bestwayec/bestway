"use client";

import { clipboardDecision } from "@/lib/writing-rules";
import * as React from "react";
import { EyeOff, Loader2, Lock, Maximize2, ShieldAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { FULLSCREEN_GUARD_EVENT } from "@/lib/microphone";
import { api, getAttemptSignature, PROCTOR_LOCKED_EVENT } from "@/lib/api-client";
import {
  getOrCreateProctorSessionToken,
  isBurstInputDelta,
  isInsideHighlightSurface,
  isInsideWritingEditor,
  isMultiMonitorScreen,
  isSplitScreenLayout,
  lockStrictKeys,
  sendTabClosedBeacon,
  STRICT_HEARTBEAT_INTERVAL_MS,
  unlockStrictKeys,
  type ProctorEventType,
  type ProctorHeartbeatState,
} from "@/lib/strict-proctoring";
import {
  ProctorFrozenOverlay,
  StrictBlurCurtain,
  StrictPreflightGate,
  TeacherWarningBanner,
} from "./strict-proctor-overlay";

interface QueuedGuardEvent {
  event: string;
  eventId?: string;
  observedAt: string;
  offlineSynced: boolean;
}

type ClientLockdownReason = "required" | "fullscreen" | "tab_switch" | "window_blur" | null;

function isEditableAnswerTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== "function") return false;
  const el = target as Element;
  const tag = el.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA") return true;
  return Boolean(el.closest("input, textarea, [contenteditable='true']"));
}

function guardQueueKey(attemptId: string): string {
  return `bw_guard_queue_${attemptId}`;
}

function readGuardQueue(attemptId: string): QueuedGuardEvent[] {
  try {
    const raw = window.localStorage.getItem(guardQueueKey(attemptId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeGuardQueue(attemptId: string, items: QueuedGuardEvent[]) {
  try {
    if (items.length === 0) window.localStorage.removeItem(guardQueueKey(attemptId));
    else window.localStorage.setItem(guardQueueKey(attemptId), JSON.stringify(items.slice(-50)));
  } catch {
    // storage unavailable
  }
}

export interface ExamLockerProps {
  active: boolean;
  attemptId: string;
  onAnomaly: (event: string) => void;
  /** Enable Strict Mode v2 browser lockdown, blur curtain, heartbeat sync, and server lock overlay. */
  strictV2?: boolean;
  /** Enable strict client-side lockdown (mandatory fullscreen, blocking blur overlay, full shortcut/selection/drag blocking, navigation guard, hard violation limit) without MockAttempt heartbeat endpoints. */
  clientLockdown?: boolean;
  /** Max violation strikes before auto-submitting in clientLockdown mode (default 5). */
  maxViolations?: number;
  /** Controlled violation count for clientLockdown strike display. */
  violationCount?: number;
  /** Invoked once when maxViolations is reached in clientLockdown mode. */
  onMaxViolations?: () => void;
  /** Invoked when browser back/navigation is intercepted in clientLockdown mode. */
  onNavigationBlocked?: () => void;
  currentSkill?: string;
  currentQuestionRef?: string;
  sessionSignature?: string;
  initialProctorState?: Partial<ProctorHeartbeatState> | null;
  onForceSubmit?: () => void;
  onInvalidated?: () => void;
  onLockStateChange?: (locked: boolean, reason?: string) => void;
  children: React.ReactNode;
}

interface FullscreenDocument extends Document {
  webkitFullscreenElement?: Element | null;
  mozFullScreenElement?: Element | null;
  msFullscreenElement?: Element | null;
}

interface FullscreenElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
  mozRequestFullScreen?: () => Promise<void> | void;
  msRequestFullscreen?: () => Promise<void> | void;
}

function getFullscreenElement(): Element | null {
  if (typeof document === "undefined") return null;
  const doc = document as FullscreenDocument;
  return (
    doc.fullscreenElement ||
    doc.webkitFullscreenElement ||
    doc.mozFullScreenElement ||
    doc.msFullscreenElement ||
    null
  );
}

export function ExamLocker({
  active,
  attemptId,
  onAnomaly,
  strictV2 = false,
  clientLockdown = false,
  maxViolations = 5,
  violationCount,
  onMaxViolations,
  onNavigationBlocked,
  currentSkill = "",
  currentQuestionRef = "",
  sessionSignature,
  initialProctorState,
  onForceSubmit,
  onInvalidated,
  onLockStateChange,
  children,
}: ExamLockerProps) {
  const t = useTranslations("mock.locker");
  // Shown once per attempt in legacy mode; in strictV2, pre-flight gate requires fullscreen before start/resume.
  const noticeKey = `bw_fullscreen_notice_${attemptId}`;
  const [noticeOpen, setNoticeOpen] = React.useState(false);
  const [preflightDone, setPreflightDone] = React.useState(() => {
    if (!strictV2) return true;
    return Boolean(getFullscreenElement());
  });

  // iPhone Safari and some embedded browsers have no full-screen API: nothing to ask for there.
  const [fullscreenSupported] = React.useState(() => {
    if (typeof document === "undefined") return false;
    const el = document.documentElement as FullscreenElement;
    return Boolean(el.requestFullscreen || el.webkitRequestFullscreen);
  });

  const [clientLockdownReason, setClientLockdownReason] = React.useState<ClientLockdownReason>(() => {
    if (!active || !clientLockdown) return null;
    if (fullscreenSupported && !getFullscreenElement()) return "required";
    return null;
  });
  const [internalClientViolations, setInternalClientViolations] = React.useState(0);

  React.useEffect(() => {
    if (!active) {
      setClientLockdownReason(null);
      return;
    }
    if (clientLockdown) {
      if (fullscreenSupported && !getFullscreenElement()) {
        setClientLockdownReason((prev) => prev ?? "required");
      }
      return;
    }
    if (strictV2) {
      setPreflightDone(Boolean(getFullscreenElement()));
      return;
    }
    try {
      if (window.sessionStorage.getItem(noticeKey)) return;
    } catch {
      // storage unavailable: show the notice every time
    }
    setNoticeOpen(true);
  }, [active, noticeKey, strictV2, clientLockdown, fullscreenSupported]);

  const [isFullscreen, setIsFullscreen] = React.useState(() => Boolean(getFullscreenElement()) || (!strictV2 && !clientLockdown));
  const [warningsCount, setWarningsCount] = React.useState(0);
  const [warningModalOpen, setWarningModalOpen] = React.useState(false);
  const [blurCurtainVisible, setBlurCurtainVisible] = React.useState(false);

  // Server-synced Strict Mode v2 proctor state
  const [proctorLocked, setProctorLocked] = React.useState(Boolean(initialProctorState?.isLocked));
  const [lockReason, setLockReason] = React.useState(initialProctorState?.lockReason ?? "");
  const [strikeCount, setStrikeCount] = React.useState(initialProctorState?.strikeCount ?? 0);
  const [maxStrikes, setMaxStrikes] = React.useState(initialProctorState?.maxStrikes ?? 3);
  const [pendingWarning, setPendingWarning] = React.useState(initialProctorState?.pendingWarning ?? "");
  const [invalidated, setInvalidated] = React.useState(Boolean(initialProctorState?.invalidated));

  // Paused while the app itself leaves full screen for a moment (microphone permission prompt).
  const guardPausedRef = React.useRef(false);
  const lastViolationTimeRef = React.useRef(0);
  const lastGuardDispatchAtRef = React.useRef<Record<string, number>>({});
  const guardRequestInFlight = React.useRef(false);
  const awayStartedAtRef = React.useRef<number | null>(null);
  const awayEventTypeRef = React.useRef<ProctorEventType | null>(null);
  const forceSubmitFiredRef = React.useRef(false);
  const invalidatedFiredRef = React.useRef(false);
  const maxViolationsFiredRef = React.useRef(false);
  const beaconSentRef = React.useRef(false);
  const multiMonitorReportedRef = React.useRef(false);
  const lastSplitReportAtRef = React.useRef(0);
  const writingLengthsRef = React.useRef(new WeakMap<EventTarget, number>());

  const sessionTokenRef = React.useRef<string>("");
  React.useEffect(() => {
    if (!active || !strictV2) return;
    sessionTokenRef.current = getOrCreateProctorSessionToken(attemptId);
  }, [active, strictV2, attemptId]);

  const skillRef = React.useRef(currentSkill);
  const questionRefRef = React.useRef(currentQuestionRef);
  const signatureRef = React.useRef(sessionSignature);
  React.useEffect(() => {
    skillRef.current = currentSkill;
    questionRefRef.current = currentQuestionRef;
    signatureRef.current = sessionSignature || getAttemptSignature(attemptId);
  }, [currentSkill, currentQuestionRef, sessionSignature, attemptId]);

  // Keep callback refs stable
  const onAnomalyRef = React.useRef(onAnomaly);
  const onForceSubmitRef = React.useRef(onForceSubmit);
  const onInvalidatedRef = React.useRef(onInvalidated);
  const onLockStateChangeRef = React.useRef(onLockStateChange);
  const onMaxViolationsRef = React.useRef(onMaxViolations);
  const onNavigationBlockedRef = React.useRef(onNavigationBlocked);
  React.useEffect(() => {
    onAnomalyRef.current = onAnomaly;
    onForceSubmitRef.current = onForceSubmit;
    onInvalidatedRef.current = onInvalidated;
    onLockStateChangeRef.current = onLockStateChange;
    onMaxViolationsRef.current = onMaxViolations;
    onNavigationBlockedRef.current = onNavigationBlocked;
  }, [onAnomaly, onForceSubmit, onInvalidated, onLockStateChange, onMaxViolations, onNavigationBlocked]);

  const effectiveClientViolations = typeof violationCount === "number" ? violationCount : internalClientViolations;
  const clientMaxExceeded = Boolean(
    active && clientLockdown && maxViolations > 0 && effectiveClientViolations >= maxViolations,
  );

  React.useEffect(() => {
    if (!active) {
      maxViolationsFiredRef.current = false;
      setInternalClientViolations(0);
      return;
    }
    if (clientMaxExceeded && !maxViolationsFiredRef.current) {
      maxViolationsFiredRef.current = true;
      onMaxViolationsRef.current?.();
    }
  }, [active, clientMaxExceeded, attemptId]);

  React.useEffect(() => {
    onLockStateChangeRef.current?.(proctorLocked || invalidated || clientMaxExceeded, lockReason);
  }, [proctorLocked, invalidated, clientMaxExceeded, lockReason]);

  const applyServerState = React.useCallback((state?: Partial<ProctorHeartbeatState> | null) => {
    if (!state) return;
    if (typeof state.isLocked === "boolean") setProctorLocked(state.isLocked);
    if (typeof state.lockReason === "string") setLockReason(state.lockReason);
    if (typeof state.strikeCount === "number") setStrikeCount(state.strikeCount);
    if (typeof state.maxStrikes === "number") setMaxStrikes(state.maxStrikes);
    if (typeof state.pendingWarning === "string") setPendingWarning(state.pendingWarning);
    if (state.invalidated) {
      setInvalidated(true);
      setProctorLocked(true);
      if (!invalidatedFiredRef.current) {
        invalidatedFiredRef.current = true;
        onInvalidatedRef.current?.();
      }
    }
    if (state.forceSubmit && !state.invalidated && !forceSubmitFiredRef.current) {
      forceSubmitFiredRef.current = true;
      onForceSubmitRef.current?.();
    }
  }, []);

  const reportStrictProctorEvent = React.useCallback(
    async (
      eventType: ProctorEventType,
      opts?: { awayDurationMs?: number; metadata?: Record<string, unknown> },
    ) => {
      if (!active || !strictV2) return;
      try {
        const res = await api.post<{ state?: Partial<ProctorHeartbeatState> }>(
          `/mock/attempts/${encodeURIComponent(attemptId)}/proctor/event`,
          {
            eventType,
            skill: skillRef.current || "",
            questionRef: questionRefRef.current || "",
            awayDurationMs: opts?.awayDurationMs ?? 0,
            metadata: opts?.metadata ?? {},
            isStrict: true,
          },
          { keepalive: true },
        );
        if (res?.state) applyServerState(res.state);
      } catch {
        // Keep exam resilient if offline; heartbeat reconciles state on reconnect
      }
    },
    [active, strictV2, attemptId, applyServerState],
  );

  const flushGuardQueue = React.useCallback(async () => {
    if (!active || clientLockdown || guardRequestInFlight.current || typeof window === "undefined" || navigator.onLine === false) return;
    const cutoff = Date.now() - 15 * 60_000;
    const queued = readGuardQueue(attemptId).filter((item) => Date.parse(item.observedAt) > cutoff);
    if (queued.length === 0) return;
    guardRequestInFlight.current = true;
    const sent = new Set(queued.map((item) => item.eventId ?? `${item.event}:${item.observedAt}`));
    try {
      await api.post(`/mock/attempts/${encodeURIComponent(attemptId)}/guard-events`, { events: queued });
      writeGuardQueue(
        attemptId,
        readGuardQueue(attemptId).filter((item) => !sent.has(item.eventId ?? `${item.event}:${item.observedAt}`)),
      );
    } catch {
      // keep queued for the next reconnect
    } finally {
      guardRequestInFlight.current = false;
    }
  }, [active, clientLockdown, attemptId]);

  React.useEffect(() => {
    if (!active || clientLockdown || typeof window === "undefined") return;
    void flushGuardQueue();
    const onOnline = () => {
      void flushGuardQueue();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [active, clientLockdown, flushGuardQueue]);

  const emitGuardEvent = React.useCallback(
    (eventType: string) => {
      const now = Date.now();
      // Lightweight 500ms dedup so simultaneous blur + visibilitychange do not double-fire,
      // while the very first violation dispatches immediately with zero debounce delay.
      const dedupeBucket = eventType === "tab_switch" || eventType === "window_blur" ? "focus_leave" : eventType;
      const prev = lastGuardDispatchAtRef.current[dedupeBucket] ?? 0;
      if (now - prev < 500) {
        return;
      }
      lastGuardDispatchAtRef.current[dedupeBucket] = now;

      if (clientLockdown) {
        setInternalClientViolations((c) => c + 1);
        onAnomalyRef.current(eventType);
        return;
      }

      if (typeof window !== "undefined" && navigator.onLine === false) {
        const queued = readGuardQueue(attemptId);
        queued.push({
          event: eventType,
          eventId: window.crypto?.randomUUID?.(),
          observedAt: new Date().toISOString(),
          offlineSynced: true,
        });
        writeGuardQueue(attemptId, queued);
        return;
      }
      onAnomalyRef.current(eventType);
    },
    [attemptId, clientLockdown],
  );

  const requestFullscreenSafe = React.useCallback(async () => {
    try {
      if (getFullscreenElement()) {
        setIsFullscreen(true);
        if (strictV2 || clientLockdown) void lockStrictKeys();
        return;
      }
      const el = document.documentElement as FullscreenElement;
      if (el.requestFullscreen) {
        await el.requestFullscreen();
        setIsFullscreen(true);
        if (strictV2 || clientLockdown) void lockStrictKeys();
      } else if (el.webkitRequestFullscreen) {
        await el.webkitRequestFullscreen();
        setIsFullscreen(true);
        if (strictV2 || clientLockdown) void lockStrictKeys();
      }
    } catch {
      // Browser may require direct user interaction click
      setIsFullscreen(Boolean(getFullscreenElement()));
    }
  }, [strictV2, clientLockdown]);

  // Cleanup keyboard lock when exiting strict exam
  React.useEffect(() => {
    if (!active || (!strictV2 && !clientLockdown)) return;
    if (getFullscreenElement()) {
      void lockStrictKeys();
    }
    return () => {
      unlockStrictKeys();
    };
  }, [active, strictV2, clientLockdown]);

  // Listen to immediate HTTP 423 PROCTOR_LOCKED events from api-client
  React.useEffect(() => {
    if (!active || !strictV2 || typeof window === "undefined") return;
    const onLocked = (e: Event) => {
      const detail = (e as CustomEvent<{ attemptId?: string; lockReason?: string; strikeCount?: number; maxStrikes?: number }>).detail;
      if (detail?.attemptId && detail.attemptId !== attemptId) return;
      setProctorLocked(true);
      if (detail?.lockReason) setLockReason(detail.lockReason);
      if (typeof detail?.strikeCount === "number") setStrikeCount(detail.strikeCount);
      if (typeof detail?.maxStrikes === "number") setMaxStrikes(detail.maxStrikes);
    };
    window.addEventListener(PROCTOR_LOCKED_EVENT, onLocked);
    return () => window.removeEventListener(PROCTOR_LOCKED_EVENT, onLocked);
  }, [active, strictV2, attemptId]);

  // Server-synced Heartbeat loop (Strict Mode v2 only)
  const sendHeartbeat = React.useCallback(
    async (opts?: { ackWarning?: boolean }) => {
      if (!active || !strictV2) return;
      if (!sessionTokenRef.current) {
        sessionTokenRef.current = getOrCreateProctorSessionToken(attemptId);
      }
      try {
        const res = await api.post<ProctorHeartbeatState>(
          `/mock/attempts/${encodeURIComponent(attemptId)}/proctor/heartbeat`,
          {
            sessionToken: sessionTokenRef.current,
            skill: skillRef.current || "",
            questionRef: questionRefRef.current || "",
            isAway: Boolean(awayStartedAtRef.current !== null || blurCurtainVisible),
            ackWarning: Boolean(opts?.ackWarning),
            isStrict: true,
          },
        );
        applyServerState(res);
      } catch {
        // Retry next interval
      }
    },
    [active, strictV2, attemptId, blurCurtainVisible, applyServerState],
  );

  React.useEffect(() => {
    if (!active || !strictV2 || typeof window === "undefined") return;
    void sendHeartbeat();
    const timer = window.setInterval(() => {
      void sendHeartbeat();
    }, STRICT_HEARTBEAT_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [active, strictV2, sendHeartbeat]);

  const triggerViolation = React.useCallback(
    (eventType: string) => {
      if (!active || guardPausedRef.current) return;

      emitGuardEvent(eventType);

      const now = Date.now();
      // Debounce strike increments: don't count multiple simultaneous events as multiple strikes
      if (now - lastViolationTimeRef.current < 1500) {
        return;
      }
      lastViolationTimeRef.current = now;

      setWarningsCount((prev) => {
        const next = prev + 1;
        setWarningModalOpen(true);
        return next;
      });
    },
    [active, emitGuardEvent],
  );

  // Strict v2 helper: begin an absence and raise 0ms blur curtain
  const beginStrictAbsence = React.useCallback(
    (eventType: ProctorEventType) => {
      if (!active || !strictV2 || guardPausedRef.current || !preflightDone) return;
      // 0ms immediate blur curtain hiding all passages/questions
      setBlurCurtainVisible(true);
      if (awayStartedAtRef.current === null) {
        awayStartedAtRef.current = Date.now();
        awayEventTypeRef.current = eventType;
        if (eventType === "FULLSCREEN_EXIT") {
          void reportStrictProctorEvent("FULLSCREEN_EXIT", { metadata: { phase: "leave" } });
        } else {
          void reportStrictProctorEvent(eventType, { awayDurationMs: 0, metadata: { phase: "leave" } });
        }
      } else if (eventType === "FULLSCREEN_EXIT" && awayEventTypeRef.current !== "FULLSCREEN_EXIT") {
        awayEventTypeRef.current = "FULLSCREEN_EXIT";
        void reportStrictProctorEvent("FULLSCREEN_EXIT", { metadata: { phase: "leave" } });
      }
    },
    [active, strictV2, preflightDone, reportStrictProctorEvent],
  );

  const completeStrictAbsence = React.useCallback(() => {
    if (!active || !strictV2) return;
    const started = awayStartedAtRef.current;
    const kind = awayEventTypeRef.current;
    if (started !== null && kind) {
      const awayDurationMs = Math.max(0, Date.now() - started);
      awayStartedAtRef.current = null;
      awayEventTypeRef.current = null;
      if (kind !== "FULLSCREEN_EXIT" || awayDurationMs >= 3000) {
        void reportStrictProctorEvent(kind, { awayDurationMs, metadata: { phase: "return" } });
      }
    }
    const hasFocus = document.visibilityState !== "hidden";
    const hasFs = !fullscreenSupported || Boolean(getFullscreenElement());
    if (hasFocus && hasFs) {
      setBlurCurtainVisible(false);
    }
  }, [active, strictV2, fullscreenSupported, reportStrictProctorEvent]);

  // 2. Fullscreen tracking & enforcement
  React.useEffect(() => {
    if (!active) return;

    const handleFullscreenChange = () => {
      if (guardPausedRef.current) return;
      const full = Boolean(getFullscreenElement());
      setIsFullscreen(full);
      if (!full) {
        if (clientLockdown) {
          unlockStrictKeys();
          setClientLockdownReason("fullscreen");
          emitGuardEvent("exit_fullscreen");
          return;
        }
        if (strictV2) {
          unlockStrictKeys();
          beginStrictAbsence("FULLSCREEN_EXIT");
          if (isSplitScreenLayout(window, window.screen, false)) {
            const now = Date.now();
            if (now - lastSplitReportAtRef.current > 5000) {
              lastSplitReportAtRef.current = now;
              void reportStrictProctorEvent("SPLIT_SCREEN", {
                metadata: { outerWidth: window.outerWidth, availWidth: window.screen?.availWidth },
              });
            }
          }
        }
        triggerViolation("exit_fullscreen");
      } else if (clientLockdown) {
        void lockStrictKeys();
        setClientLockdownReason((prev) => (prev === "required" ? null : prev));
      } else if (strictV2) {
        void lockStrictKeys();
        setPreflightDone(true);
        completeStrictAbsence();
      }
    };

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    document.addEventListener("webkitfullscreenchange", handleFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", handleFullscreenChange);
    };
  }, [active, strictV2, clientLockdown, triggerViolation, emitGuardEvent, beginStrictAbsence, completeStrictAbsence, reportStrictProctorEvent]);

  // 2b. Short, app-initiated full-screen exit (see requestMicrophoneStream)
  React.useEffect(() => {
    if (!active) return;
    let expire: ReturnType<typeof setTimeout> | undefined;
    const onGuard = (event: Event) => {
      const paused = Boolean((event as CustomEvent<{ paused?: boolean }>).detail?.paused);
      if (expire) clearTimeout(expire);
      guardPausedRef.current = paused;
      if (paused) {
        expire = setTimeout(() => {
          guardPausedRef.current = false;
          setIsFullscreen(Boolean(getFullscreenElement()));
        }, 60_000);
      } else {
        lastViolationTimeRef.current = Date.now();
        setIsFullscreen(Boolean(getFullscreenElement()));
      }
    };
    window.addEventListener(FULLSCREEN_GUARD_EVENT, onGuard);
    return () => {
      if (expire) clearTimeout(expire);
      guardPausedRef.current = false;
      window.removeEventListener(FULLSCREEN_GUARD_EVENT, onGuard);
    };
  }, [active]);

  // 2c. Navigation guard (beforeunload + browser Back button popstate) in clientLockdown mode
  React.useEffect(() => {
    if (!active || !clientLockdown || typeof window === "undefined") return;

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };

    try {
      window.history.pushState({ __bwExamLock: attemptId }, "", window.location.href);
    } catch {
      // history API restricted
    }

    const onPopState = () => {
      try {
        window.history.pushState({ __bwExamLock: attemptId }, "", window.location.href);
      } catch {
        // history API restricted
      }
      onNavigationBlockedRef.current?.();
    };

    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("popstate", onPopState);
    };
  }, [active, clientLockdown, attemptId]);

  // 3. Tab switch, blur, focus return, split-screen, multi-monitor, and TAB_CLOSED sendBeacon
  React.useEffect(() => {
    if (!active) return;

    // Multi-monitor check once on strict mode start
    if (strictV2 && !multiMonitorReportedRef.current && isMultiMonitorScreen(window.screen)) {
      multiMonitorReportedRef.current = true;
      void reportStrictProctorEvent("MULTI_MONITOR", { metadata: { isExtended: true } });
    }

    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        if (clientLockdown) {
          setClientLockdownReason("tab_switch");
          emitGuardEvent("tab_switch");
          return;
        }
        if (strictV2) {
          beginStrictAbsence("TAB_HIDDEN");
          emitGuardEvent("tab_switch");
          return;
        }
        triggerViolation("tab_switch");
      } else if (strictV2) {
        completeStrictAbsence();
      }
    };

    const handleBlur = () => {
      if (clientLockdown) {
        if (document.visibilityState === "hidden") {
          setClientLockdownReason((prev) => prev ?? "tab_switch");
          return;
        }
        setClientLockdownReason((prev) => prev ?? "window_blur");
        emitGuardEvent("window_blur");
        return;
      }
      if (document.visibilityState === "hidden") return;
      if (strictV2) {
        beginStrictAbsence("WINDOW_BLUR");
        emitGuardEvent("window_blur");
        return;
      }
      triggerViolation("window_blur");
    };

    const handleFocus = () => {
      if (strictV2) {
        completeStrictAbsence();
      }
    };

    const handleResize = () => {
      if (!strictV2 || !preflightDone || guardPausedRef.current) return;
      const full = Boolean(getFullscreenElement());
      if (isSplitScreenLayout(window, window.screen, full)) {
        const now = Date.now();
        if (now - lastSplitReportAtRef.current > 5000) {
          lastSplitReportAtRef.current = now;
          void reportStrictProctorEvent("SPLIT_SCREEN", {
            metadata: { outerWidth: window.outerWidth, availWidth: window.screen?.availWidth },
          });
        }
      }
    };

    const handleMouseLeave = (e: MouseEvent) => {
      if (clientLockdown) return;
      if (!e.relatedTarget && e.clientY <= 0) {
        triggerViolation("mouse_leave");
      }
    };

    const handleUnloadBeacon = () => {
      if (!strictV2 || beaconSentRef.current) return;
      beaconSentRef.current = true;
      sendTabClosedBeacon(attemptId, {
        skill: skillRef.current,
        questionRef: questionRefRef.current,
        sessionSignature: signatureRef.current || getAttemptSignature(attemptId),
        sessionToken: sessionTokenRef.current,
      });
    };

    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("focus", handleFocus);
    window.addEventListener("resize", handleResize);
    document.documentElement.addEventListener("mouseleave", handleMouseLeave);
    if (strictV2) {
      window.addEventListener("pagehide", handleUnloadBeacon);
      window.addEventListener("beforeunload", handleUnloadBeacon);
    }

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("resize", handleResize);
      document.documentElement.removeEventListener("mouseleave", handleMouseLeave);
      if (strictV2) {
        window.removeEventListener("pagehide", handleUnloadBeacon);
        window.removeEventListener("beforeunload", handleUnloadBeacon);
      }
    };
  }, [
    active,
    strictV2,
    clientLockdown,
    preflightDone,
    attemptId,
    triggerViolation,
    emitGuardEvent,
    beginStrictAbsence,
    completeStrictAbsence,
    reportStrictProctorEvent,
  ]);

  // 4. Clipboard, Drop, Drag, Selection, Burst-Input, DevTools & Highlight-safe Right-Click blocking
  React.useEffect(() => {
    if (!active) return;

    const lastReportTimeRef = new Map<string, number>();
    const reportAnomalyThrottled = (type: string) => {
      const now = Date.now();
      const last = lastReportTimeRef.get(type) ?? 0;
      if (now - last < 500) return;
      lastReportTimeRef.set(type, now);
      emitGuardEvent(type);
    };

    const blockEvent = (e: Event, type: string) => {
      e.preventDefault();
      e.stopPropagation();
      reportAnomalyThrottled(type);
    };

    const guard = (kind: "copy" | "cut" | "paste", type: string) => (e: Event) => {
      // Strict client lockdown blocks ALL copy, cut, and paste everywhere (including inputs/textareas)
      if (clientLockdown) {
        blockEvent(e, type);
        return;
      }
      // Strict Mode v2 blocks ALL paste inside Writing editors & exam inputs and logs PASTE_ATTEMPT
      if (strictV2 && kind === "paste") {
        e.preventDefault();
        e.stopPropagation();
        reportAnomalyThrottled(type);
        void reportStrictProctorEvent("PASTE_ATTEMPT", {
          metadata: { inWriting: isInsideWritingEditor(e.target) },
        });
        return;
      }
      if (clipboardDecision(kind, e as ClipboardEvent) === "allow") return;
      blockEvent(e, type);
    };

    const onCopy = guard("copy", "copy_blocked");
    const onCut = guard("cut", "cut_blocked");
    const onPaste = guard("paste", "paste_blocked");

    const onDragStart = (e: Event) => {
      if (!clientLockdown) return;
      e.preventDefault();
      e.stopPropagation();
    };

    const onSelectStart = (e: Event) => {
      if (!clientLockdown) return;
      if (isEditableAnswerTarget(e.target)) return;
      e.preventDefault();
    };

    const onDrop = (e: Event) => {
      if (clientLockdown) {
        blockEvent(e, "drop_blocked");
        return;
      }
      if (!strictV2) return;
      if (isInsideWritingEditor(e.target)) {
        e.preventDefault();
        e.stopPropagation();
        reportAnomalyThrottled("paste_blocked");
        void reportStrictProctorEvent("PASTE_ATTEMPT", { metadata: { via: "drop", inWriting: true } });
      }
    };

    const onInput = (e: Event) => {
      if (!strictV2) return;
      const target = e.target;
      if (!(target instanceof HTMLTextAreaElement) || !isInsideWritingEditor(target)) return;
      const prevLen = writingLengthsRef.current.get(target) ?? 0;
      const nextLen = target.value.length;
      writingLengthsRef.current.set(target, nextLen);
      if (isBurstInputDelta(prevLen, nextLen)) {
        void reportStrictProctorEvent("BURST_INPUT", {
          metadata: { deltaChars: nextLen - prevLen, prevLen, nextLen },
        });
      }
    };

    const onContextMenu = (e: Event) => {
      if (clientLockdown) {
        blockEvent(e, "contextmenu_blocked");
        return;
      }
      // Suppress native browser context menu WITHOUT breaking BestWay's CD-IELTS Highlight/Clear popover
      if (isInsideHighlightSurface(e.target)) {
        e.preventDefault();
        return;
      }
      blockEvent(e, "contextmenu_blocked");
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key;
      const upper = key.toUpperCase();

      // Block F12
      if (key === "F12") {
        blockEvent(e, "devtools_attempt");
        if (strictV2) void reportStrictProctorEvent("DEVTOOLS_ATTEMPT", { metadata: { shortcut: "F12" } });
        return;
      }

      // Block Ctrl+Shift+I / J / C (DevTools on Win/Linux) or Cmd+Opt+I/J/C (DevTools on Mac)
      if (
        ((e.ctrlKey || e.metaKey) && e.shiftKey && ["I", "J", "C"].includes(upper)) ||
        (e.metaKey && e.altKey && ["I", "J", "C"].includes(upper))
      ) {
        blockEvent(e, "devtools_attempt");
        if (strictV2) void reportStrictProctorEvent("DEVTOOLS_ATTEMPT", { metadata: { shortcut: `DevTools+${key}` } });
        return;
      }

      // Block Ctrl+U / Cmd+U (View Source)
      if ((e.ctrlKey || e.metaKey) && upper === "U") {
        blockEvent(e, "view_source_attempt");
        if (strictV2) void reportStrictProctorEvent("DEVTOOLS_ATTEMPT", { metadata: { shortcut: "ViewSource" } });
        return;
      }

      // Block Ctrl/Cmd+P (Print) in both strictV2 and clientLockdown modes
      if ((strictV2 || clientLockdown) && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && upper === "P") {
        blockEvent(e, "print_attempt");
        if (strictV2) void reportStrictProctorEvent("PASTE_ATTEMPT", { metadata: { shortcut: "Print" } });
        return;
      }

      // Block Ctrl/Cmd+C/V/X in clientLockdown mode
      if (clientLockdown && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        if (upper === "C") {
          blockEvent(e, "copy_blocked");
          return;
        }
        if (upper === "V") {
          blockEvent(e, "paste_blocked");
          return;
        }
        if (upper === "X") {
          blockEvent(e, "cut_blocked");
          return;
        }
      }
    };

    document.addEventListener("copy", onCopy, { capture: true });
    document.addEventListener("cut", onCut, { capture: true });
    document.addEventListener("paste", onPaste, { capture: true });
    document.addEventListener("contextmenu", onContextMenu, { capture: true });
    window.addEventListener("keydown", onKeyDown, { capture: true });
    if (clientLockdown) {
      document.addEventListener("dragstart", onDragStart, { capture: true });
      document.addEventListener("selectstart", onSelectStart, { capture: true });
      document.addEventListener("drop", onDrop, { capture: true });
    }
    if (strictV2) {
      document.addEventListener("drop", onDrop, { capture: true });
      document.addEventListener("input", onInput, { capture: true });
    }

    return () => {
      document.removeEventListener("copy", onCopy, { capture: true });
      document.removeEventListener("cut", onCut, { capture: true });
      document.removeEventListener("paste", onPaste, { capture: true });
      document.removeEventListener("contextmenu", onContextMenu, { capture: true });
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      if (clientLockdown) {
        document.removeEventListener("dragstart", onDragStart, { capture: true });
        document.removeEventListener("selectstart", onSelectStart, { capture: true });
        document.removeEventListener("drop", onDrop, { capture: true });
      }
      if (strictV2) {
        document.removeEventListener("drop", onDrop, { capture: true });
        document.removeEventListener("input", onInput, { capture: true });
      }
    };
  }, [active, strictV2, clientLockdown, emitGuardEvent, reportStrictProctorEvent]);

  const showNotice = active && !strictV2 && !clientLockdown && !noticeOpen && (warningModalOpen || (!isFullscreen && fullscreenSupported));
  const [slotCount, setSlotCount] = React.useState(0);
  const registerSlot = React.useCallback(() => {
    setSlotCount((c) => c + 1);
    return () => setSlotCount((c) => Math.max(0, c - 1));
  }, []);

  const noticeElement = showNotice ? (
    <div
      role="status"
      aria-live="polite"
      data-testid="exam-integrity-notice"
      className="-mx-4 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-warning-border bg-warning-bg px-3 py-1.5 text-xs text-fg sm:text-sm lg:-mx-5 lg:px-5"
    >
      <ShieldAlert className="size-4 shrink-0 text-warning" aria-hidden />
      <p className="min-w-0 flex-1 leading-snug">
        {warningModalOpen ? t("recorded", { count: warningsCount }) : t("notFullscreen")}
      </p>
      <div className="flex shrink-0 items-center gap-1.5">
        {!isFullscreen && fullscreenSupported && (
          <Button
            type="button"
            size="sm"
            className="min-h-9 px-2.5 text-xs md:h-8 md:min-h-8"
            onClick={() => {
              setWarningModalOpen(false);
              lastViolationTimeRef.current = Date.now();
              void requestFullscreenSafe();
            }}
          >
            <Maximize2 className="mr-1 size-3.5" aria-hidden />
            {t("returnFullscreen")}
          </Button>
        )}
        {warningModalOpen && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="min-h-9 px-2.5 text-xs md:h-8 md:min-h-8"
            onClick={() => setWarningModalOpen(false)}
          >
            {t("dismiss")}
          </Button>
        )}
      </div>
    </div>
  ) : null;

  const ctxValue = React.useMemo(
    () => ({ notice: noticeElement, registerSlot }),
    [noticeElement, registerSlot],
  );

  const showPreflightGate = active && strictV2 && !preflightDone && !proctorLocked && !invalidated;
  const showBlurCurtain = active && strictV2 && preflightDone && blurCurtainVisible && !proctorLocked && !invalidated;
  const showClientLockdownOverlay = active && clientLockdown && !clientMaxExceeded && clientLockdownReason !== null;
  const clientObscured = active && clientLockdown && (clientLockdownReason !== null || clientMaxExceeded);
  const remainingWarnings = Math.max(0, maxViolations - effectiveClientViolations);

  const clientLockdownMessage =
    clientLockdownReason === "fullscreen"
      ? t("lockdownFullscreenReason")
      : clientLockdownReason === "tab_switch"
        ? t("lockdownTabSwitchReason")
        : clientLockdownReason === "window_blur"
          ? t("lockdownWindowBlurReason")
          : t("lockdownRequiredReason");

  return (
    <ExamIntegrityContext.Provider value={ctxValue}>
      {slotCount === 0 && noticeElement}
      {clientLockdown && active ? (
        <div
          data-exam-obscured={clientObscured ? "true" : "false"}
          aria-hidden={clientObscured || undefined}
          className={
            clientObscured
              ? "pointer-events-none select-none opacity-20 blur-xl transition-[filter,opacity] duration-150"
              : "select-none [&_input]:select-text [&_textarea]:select-text"
          }
        >
          {children}
        </div>
      ) : (
        children
      )}

      {/* Legacy non-strictV2 fullscreen notice (preserves existing exam-locker.spec.ts behavior) */}
      {active && !strictV2 && !clientLockdown && noticeOpen && (
        <div className="fixed inset-0 z-[9997] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm" role="alertdialog" aria-modal="true" aria-labelledby="exam-fullscreen-notice-title" data-testid="fullscreen-notice">
          <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-6 text-center shadow-2xl">
            <div className="mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl bg-brand-subtle text-brand-subtle-fg"><Maximize2 className="size-7" /></div>
            <h3 id="exam-fullscreen-notice-title" className="text-xl font-bold text-fg">{t("startTitle")}</h3>
            <p className="mt-2 text-sm leading-relaxed text-fg-muted">{t("startBody")}</p>
            <Button
              className="mt-6 min-h-[48px] w-full bg-brand font-semibold text-brand-fg touch-manipulation"
              onClick={() => {
                try { window.sessionStorage.setItem(noticeKey, "1"); } catch { /* ignore */ }
                setNoticeOpen(false);
                void requestFullscreenSafe();
              }}
            >
              {t("startButton")}
            </Button>
          </div>
        </div>
      )}

      {/* Strict Client Lockdown Blocking Overlay (General English & Entry Exam) */}
      {showClientLockdownOverlay && (
        <div
          data-testid="exam-lockdown-overlay"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="client-lockdown-title"
          className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/85 p-4 backdrop-blur-xl"
        >
          <div className="w-full max-w-md rounded-card border border-warning-border bg-surface p-6 text-center shadow-2xl">
            <div className="mx-auto mb-4 flex size-14 items-center justify-center rounded-card bg-warning-bg text-warning">
              <EyeOff className="size-7" aria-hidden />
            </div>
            <h2 id="client-lockdown-title" className="text-lg font-bold text-fg sm:text-xl">
              {t("lockdownPausedTitle")}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-fg-muted">{clientLockdownMessage}</p>
            <div className="mt-4 flex flex-col items-center gap-1.5">
              <span
                data-testid="lockdown-violation-counter"
                className="inline-flex items-center gap-1.5 rounded-full border border-warning-border bg-warning-bg px-3 py-1 text-xs font-bold tabular-nums text-warning"
              >
                <ShieldAlert className="size-3.5" aria-hidden />
                {t("violationStrikeBadge", { count: effectiveClientViolations, max: maxViolations })}
              </span>
              {effectiveClientViolations > 0 && remainingWarnings > 0 && (
                <p className="text-xs text-fg-muted">
                  {t("lockdownWarningRemaining", { remaining: remainingWarnings })}
                </p>
              )}
            </div>
            <Button
              type="button"
              data-testid="lockdown-resume-btn"
              className="mt-5 min-h-12 w-full bg-brand font-semibold text-brand-fg touch-manipulation"
              onClick={() => {
                lastViolationTimeRef.current = Date.now();
                void requestFullscreenSafe().then(() => {
                  if (!fullscreenSupported || Boolean(getFullscreenElement())) {
                    setClientLockdownReason(null);
                  }
                });
              }}
            >
              <Maximize2 className="mr-2 size-4" aria-hidden />
              {t("lockdownReturnFullscreenBtn")}
            </Button>
          </div>
        </div>
      )}

      {/* Strict Client Lockdown Max Violations Auto-Submit Overlay */}
      {clientMaxExceeded && (
        <div
          data-testid="exam-max-violations-overlay"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="client-max-violations-title"
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/90 p-4 backdrop-blur-2xl"
        >
          <div className="w-full max-w-md rounded-card border border-danger-border bg-surface p-6 text-center shadow-2xl">
            <div className="mx-auto mb-4 flex size-14 items-center justify-center rounded-card bg-danger-bg text-danger">
              <Lock className="size-7" aria-hidden />
            </div>
            <h2 id="client-max-violations-title" className="text-lg font-bold text-fg sm:text-xl">
              {t("lockdownMaxViolationsTitle")}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-fg-muted">
              {t("lockdownMaxViolationsBody", { count: effectiveClientViolations, max: maxViolations })}
            </p>
            <div className="mt-4 inline-flex items-center gap-2 rounded-full border border-danger-border bg-danger-bg px-3.5 py-1.5 text-xs font-semibold tabular-nums text-danger">
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
              {t("violationStrikeBadge", { count: effectiveClientViolations, max: maxViolations })}
            </div>
          </div>
        </div>
      )}

      {/* Strict Mode v2 Overlays */}
      {active && strictV2 && (
        <>
          <StrictPreflightGate
            open={showPreflightGate}
            fullscreenSupported={fullscreenSupported}
            onEnterFullscreen={() => {
              void requestFullscreenSafe().then(() => {
                if (!fullscreenSupported || Boolean(getFullscreenElement())) {
                  setPreflightDone(true);
                }
              });
            }}
          />
          <StrictBlurCurtain
            visible={showBlurCurtain}
            needsFullscreen={!isFullscreen}
            fullscreenSupported={fullscreenSupported}
            strikeCount={strikeCount}
            maxStrikes={maxStrikes}
            onRestore={() => {
              lastViolationTimeRef.current = Date.now();
              void requestFullscreenSafe().then(() => {
                completeStrictAbsence();
              });
            }}
          />
          <TeacherWarningBanner
            warning={pendingWarning}
            onAcknowledge={() => {
              setPendingWarning("");
              void sendHeartbeat({ ackWarning: true });
            }}
          />
          <ProctorFrozenOverlay
            locked={proctorLocked}
            invalidated={invalidated}
            lockReason={lockReason}
            strikeCount={strikeCount}
            maxStrikes={maxStrikes}
            onLeaveInvalidated={onInvalidated}
          />
        </>
      )}
    </ExamIntegrityContext.Provider>
  );
}

const ExamIntegrityContext = React.createContext<{
  notice: React.ReactNode;
  registerSlot: () => () => void;
} | null>(null);

/** Places the ExamLocker integrity notice in-flow inside the exam shell (directly below the header). */
export function ExamIntegrityBanner() {
  const ctx = React.useContext(ExamIntegrityContext);
  const registerSlot = ctx?.registerSlot;
  React.useEffect(() => (registerSlot ? registerSlot() : undefined), [registerSlot]);
  return <>{ctx?.notice ?? null}</>;
}
