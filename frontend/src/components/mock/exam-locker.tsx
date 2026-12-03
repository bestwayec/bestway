"use client";

import { clipboardDecision } from "@/lib/writing-rules";
import * as React from "react";
import { Maximize2, ShieldAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { FULLSCREEN_GUARD_EVENT } from "@/lib/microphone";
import { api } from "@/lib/api-client";

interface QueuedGuardEvent {
  event: string;
  eventId?: string;
  observedAt: string;
  offlineSynced: boolean;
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
  children,
}: ExamLockerProps) {
  const t = useTranslations("mock.locker");
  // Shown once per attempt: the browser's own "exit full screen" toast is system text we cannot
  // translate, so say in Uzbek what it is before the exam starts.
  const noticeKey = `bw_fullscreen_notice_${attemptId}`;
  const [noticeOpen, setNoticeOpen] = React.useState(false);
  React.useEffect(() => {
    if (!active) return;
    try {
      if (window.sessionStorage.getItem(noticeKey)) return;
    } catch {
      // storage unavailable: show the notice every time
    }
    setNoticeOpen(true);
  }, [active, noticeKey]);
  const [isFullscreen, setIsFullscreen] = React.useState(true);
  const [warningsCount, setWarningsCount] = React.useState(0);
  const [warningModalOpen, setWarningModalOpen] = React.useState(false);
  // iPhone Safari and some embedded browsers have no full-screen API: nothing to ask for there.
  const [fullscreenSupported] = React.useState(() => {
    if (typeof document === "undefined") return false;
    const el = document.documentElement as FullscreenElement;
    return Boolean(el.requestFullscreen || el.webkitRequestFullscreen);
  });
  // Paused while the app itself leaves full screen for a moment (microphone permission prompt).
  const guardPausedRef = React.useRef(false);
  const lastViolationTimeRef = React.useRef(0);
  const guardRequestInFlight = React.useRef(false);

  // Keep callback refs stable
  const onAnomalyRef = React.useRef(onAnomaly);
  React.useEffect(() => {
    onAnomalyRef.current = onAnomaly;
  }, [onAnomaly]);

  const flushGuardQueue = React.useCallback(async () => {
    if (!active || guardRequestInFlight.current || typeof window === "undefined" || navigator.onLine === false) return;
    const cutoff = Date.now() - 15 * 60_000;
    const queued = readGuardQueue(attemptId).filter((item) => Date.parse(item.observedAt) > cutoff);
    if (queued.length === 0) return;
    guardRequestInFlight.current = true;
    const sent = new Set(queued.map((item) => item.eventId ?? `${item.event}:${item.observedAt}`));
    try {
      await api.post(`/mock/attempts/${encodeURIComponent(attemptId)}/guard-events`, { events: queued });
      writeGuardQueue(attemptId, readGuardQueue(attemptId).filter((item) =>
        !sent.has(item.eventId ?? `${item.event}:${item.observedAt}`)));
    } catch {
      // keep queued for the next reconnect
    } finally {
      guardRequestInFlight.current = false;
    }
  }, [active, attemptId]);

  React.useEffect(() => {
    if (!active || typeof window === "undefined") return;
    void flushGuardQueue();
    const onOnline = () => {
      void flushGuardQueue();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [active, flushGuardQueue]);

  const emitGuardEvent = React.useCallback(
    (eventType: string) => {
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
    [attemptId],
  );


  const requestFullscreenSafe = React.useCallback(async () => {
    try {
      if (getFullscreenElement()) {
        setIsFullscreen(true);
        return;
      }
      const el = document.documentElement as FullscreenElement;
      if (el.requestFullscreen) {
        await el.requestFullscreen();
        setIsFullscreen(true);
      } else if (el.webkitRequestFullscreen) {
        await el.webkitRequestFullscreen();
        setIsFullscreen(true);
      }
    } catch {
      // Browser may require direct user interaction click
      setIsFullscreen(Boolean(getFullscreenElement()));
    }
  }, []);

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

        // Recorded for the teacher; the exam is never stopped or handed in because of it.
        return next;
      });
    },
    [active, emitGuardEvent]
  );

  // 1. Full screen is requested only from the student's click on the start notice (browsers
  //    refuse it without a user gesture), never automatically.

  // 2. Fullscreen tracking & enforcement
  React.useEffect(() => {
    if (!active) return;

    const handleFullscreenChange = () => {
      if (guardPausedRef.current) return;
      const full = Boolean(getFullscreenElement());
      setIsFullscreen(full);
      if (!full) {
        triggerViolation("exit_fullscreen");
      }
    };

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    document.addEventListener("webkitfullscreenchange", handleFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", handleFullscreenChange);
    };
  }, [active, triggerViolation]);

  // 2b. Short, app-initiated full-screen exit (see requestMicrophoneStream)
  React.useEffect(() => {
    if (!active) return;
    let expire: ReturnType<typeof setTimeout> | undefined;
    const onGuard = (event: Event) => {
      const paused = Boolean((event as CustomEvent<{ paused?: boolean }>).detail?.paused);
      if (expire) clearTimeout(expire);
      guardPausedRef.current = paused;
      if (paused) {
        // Never stay unguarded: a permission prompt that is never answered must not disable the guard.
        expire = setTimeout(() => { guardPausedRef.current = false; setIsFullscreen(Boolean(getFullscreenElement())); }, 60_000);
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

  // 3. Tab switch & blur detection
  React.useEffect(() => {
    if (!active) return;

    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        triggerViolation("tab_switch");
      }
    };

    const handleBlur = () => {
      // If the document is already hidden, visibilitychange handles it
      if (document.visibilityState === "hidden") return;
      triggerViolation("window_blur");
    };

    const handleMouseLeave = (e: MouseEvent) => {
      if (!e.relatedTarget && e.clientY <= 0) {
        triggerViolation("mouse_leave");
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("blur", handleBlur);
    document.documentElement.addEventListener("mouseleave", handleMouseLeave);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("blur", handleBlur);
      document.documentElement.removeEventListener("mouseleave", handleMouseLeave);
    };
  }, [active, triggerViolation]);

  // 4. Clipboard & DevTools & Shortcut blocking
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

    // Inside a writing answer the student may move their own text; anything else is blocked
    // and logged (exam content cannot be copied out, outside text cannot be pasted in).
    const guard = (kind: "copy" | "cut" | "paste", type: string) => (e: Event) => {
      if (clipboardDecision(kind, e as ClipboardEvent) === "allow") return;
      blockEvent(e, type);
    };
    const onCopy = guard("copy", "copy_blocked");
    const onCut = guard("cut", "cut_blocked");
    const onPaste = guard("paste", "paste_blocked");
    const onContextMenu = (e: Event) => blockEvent(e, "contextmenu_blocked");

    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key;

      // Block F12
      if (key === "F12") {
        blockEvent(e, "devtools_attempt");
        return;
      }

      // Block Ctrl+Shift+I / J / C (DevTools on Win/Linux) or Cmd+Opt+I/J/C (DevTools on Mac)
      if (
        ((e.ctrlKey || e.metaKey) && e.shiftKey && ["I", "J", "C"].includes(key.toUpperCase())) ||
        (e.metaKey && e.altKey && ["I", "J", "C"].includes(key.toUpperCase()))
      ) {
        blockEvent(e, "devtools_attempt");
        return;
      }

      // Block Ctrl+U / Cmd+U (View Source)
      if ((e.ctrlKey || e.metaKey) && (key === "u" || key === "U")) {
        blockEvent(e, "view_source_attempt");
        return;
      }
    };

    document.addEventListener("copy", onCopy, { capture: true });
    document.addEventListener("cut", onCut, { capture: true });
    document.addEventListener("paste", onPaste, { capture: true });
    document.addEventListener("contextmenu", onContextMenu, { capture: true });
    window.addEventListener("keydown", onKeyDown, { capture: true });

    return () => {
      document.removeEventListener("copy", onCopy, { capture: true });
      document.removeEventListener("cut", onCut, { capture: true });
      document.removeEventListener("paste", onPaste, { capture: true });
      document.removeEventListener("contextmenu", onContextMenu, { capture: true });
      window.removeEventListener("keydown", onKeyDown, { capture: true });
    };
  }, [active, emitGuardEvent]);

  const showNotice = active && !noticeOpen && (warningModalOpen || (!isFullscreen && fullscreenSupported));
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

  return (
    <ExamIntegrityContext.Provider value={ctxValue}>
      {slotCount === 0 && noticeElement}
      {children}

      {active && noticeOpen && (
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
