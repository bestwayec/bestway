/**
 * Strict Mode v2 browser lockdown helpers (fullscreen + keyboard lock, split-screen &
 * multi-monitor detection, writing burst-input detection, sendBeacon TAB_CLOSED, and
 * highlight-safe context menu filtering).
 */

export type ProctorEventType =
  | "FULLSCREEN_EXIT"
  | "WINDOW_BLUR"
  | "TAB_HIDDEN"
  | "TAB_CLOSED"
  | "SPLIT_SCREEN"
  | "MULTI_MONITOR"
  | "PASTE_ATTEMPT"
  | "BURST_INPUT"
  | "DEVTOOLS_ATTEMPT"
  | "OFFLINE_GAP"
  | "DUPLICATE_SESSION"
  | "TEACHER_UNLOCK"
  | "TEACHER_WARNING"
  | "TEACHER_FORCE_SUBMIT"
  | "TEACHER_INVALIDATE";

export type ProctorSeverity = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
export type IntegrityStatus = "CLEAN" | "REVIEW" | "FLAGGED" | "LOCKED" | "INVALIDATED";

export interface ProctorHeartbeatState {
  isLocked: boolean;
  lockReason: string;
  strikeCount: number;
  maxStrikes: number;
  riskScore: number;
  integrityStatus: IntegrityStatus;
  awayTotalMs: number;
  pendingWarning: string;
  forceSubmit: boolean;
  invalidated: boolean;
  serverTime?: string;
}

export interface ProctorEventPayload {
  eventType: ProctorEventType;
  skill?: string;
  questionRef?: string;
  awayDurationMs?: number;
  metadata?: Record<string, unknown>;
  isStrict?: boolean;
}

export const STRICT_HEARTBEAT_INTERVAL_MS = 6000;
export const BURST_INPUT_CHAR_THRESHOLD = 80;
export const SPLIT_SCREEN_WIDTH_RATIO = 0.9;

interface NavigatorWithKeyboard extends Navigator {
  keyboard?: {
    lock?: (keyCodes?: string[]) => Promise<void>;
    unlock?: () => void;
  };
}

interface ScreenWithExtended extends Screen {
  isExtended?: boolean;
}

/**
 * Lock Escape & F11 in Chromium fullscreen where supported so accidental single Esc presses
 * do not exit fullscreen. Safely no-ops in Firefox/Safari/unsupported environments.
 */
export async function lockStrictKeys(): Promise<boolean> {
  if (typeof navigator === "undefined") return false;
  const kb = (navigator as NavigatorWithKeyboard).keyboard;
  if (!kb || typeof kb.lock !== "function") return false;
  try {
    await kb.lock(["Escape", "F11"]);
    return true;
  } catch {
    return false;
  }
}

export function unlockStrictKeys(): void {
  if (typeof navigator === "undefined") return;
  const kb = (navigator as NavigatorWithKeyboard).keyboard;
  if (!kb || typeof kb.unlock !== "function") return;
  try {
    kb.unlock();
  } catch {
    // ignore cleanup errors
  }
}

/** Detect non-fullscreen split-screen window layout (`outerWidth / screen.availWidth < 0.9`). */
export function isSplitScreenLayout(
  win: Pick<Window, "outerWidth"> | undefined,
  scr: Pick<Screen, "availWidth"> | undefined,
  isFullscreen: boolean,
): boolean {
  if (isFullscreen || !win || !scr) return false;
  const avail = Number(scr.availWidth);
  const outer = Number(win.outerWidth);
  if (!Number.isFinite(avail) || avail <= 0 || !Number.isFinite(outer) || outer <= 0) return false;
  return outer / avail < SPLIT_SCREEN_WIDTH_RATIO;
}

/** Detect extended multi-monitor setup via Screen Details API (`screen.isExtended === true`). */
export function isMultiMonitorScreen(scr: Screen | undefined): boolean {
  if (!scr) return false;
  return (scr as ScreenWithExtended).isExtended === true;
}

/** Detect abnormal single-event text jumps (>80 chars) inside Writing editors. */
export function isBurstInputDelta(previousLength: number, nextLength: number, threshold = BURST_INPUT_CHAR_THRESHOLD): boolean {
  return nextLength - previousLength > threshold;
}

/** Returns true if the DOM target is inside BestWay's CD-IELTS highlight/annotation system. */
export function isInsideHighlightSurface(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== "function") return false;
  const el = target as Element;
  return Boolean(
    el.closest('[data-annotated-storage]') ||
      el.closest('[data-highlight-popover]') ||
      el.closest('[data-testid="cbt-highlight-toolbar"]') ||
      el.closest('[data-testid="inline-note-popover"]'),
  );
}

/** Returns true if the target is inside a Writing answer editor in Strict Mode. */
export function isInsideWritingEditor(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== "function") return false;
  const el = target as Element;
  return Boolean(el.closest("[data-exam-writing]"));
}

/** Per-tab stable session token for duplicate-session detection. */
export function getOrCreateProctorSessionToken(attemptId: string): string {
  const key = `bw_proctor_session_${attemptId}`;
  if (typeof window !== "undefined") {
    try {
      const existing = window.sessionStorage.getItem(key);
      if (existing) return existing;
    } catch {
      // ignore storage errors
    }
  }
  const token =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `ps-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.setItem(key, token);
    } catch {
      // ignore storage errors
    }
  }
  return token;
}

/** Send a safe TAB_CLOSED beacon on pagehide/beforeunload using navigator.sendBeacon. */
export function sendTabClosedBeacon(
  attemptId: string,
  params: {
    skill?: string;
    questionRef?: string;
    sessionSignature?: string;
    sessionToken?: string;
  },
): boolean {
  if (typeof navigator === "undefined" || typeof navigator.sendBeacon !== "function") return false;
  const url = `/api/backend/mock/attempts/${encodeURIComponent(attemptId)}/proctor/event/`;
  const payload = JSON.stringify({
    eventType: "TAB_CLOSED",
    skill: params.skill ?? "",
    questionRef: params.questionRef ?? "",
    sessionSignature: params.sessionSignature ?? "",
    sessionToken: params.sessionToken ?? "",
    isStrict: true,
    metadata: { via: "sendBeacon" },
  });
  try {
    const blob = new Blob([payload], { type: "text/plain;charset=UTF-8" });
    return navigator.sendBeacon(url, blob);
  } catch {
    try {
      return navigator.sendBeacon(url, payload);
    } catch {
      return false;
    }
  }
}
