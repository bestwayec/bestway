/**
 * Smart Scroll Engine 2.0 (BESTWAY CBT 3.2).
 *
 * - Scrolls only the relevant inner exam panel on desktop instead of jolting the outer document.
 * - Computes dynamic clearances from actual header, sticky audio bar, and bottom navigation rects.
 * - Persists and restores per-panel reading/writing scroll positions strictly scoped to
 *   (attemptId, contentVersion) so stale positions from other attempts or exam versions never leak.
 */

const SCROLL_STORAGE_PREFIX = "bw_cbt_scroll_v1:";
const MAX_STORED_SCROLL_ENTRIES = 60;

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function isVerticallyScrollable(el: HTMLElement): boolean {
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  if (el.hasAttribute("data-scroll-panel")) return true;
  if (typeof window === "undefined") return false;
  const style = window.getComputedStyle(el);
  const overflowY = style.overflowY;
  if (overflowY !== "auto" && overflowY !== "scroll" && overflowY !== "overlay") {
    return false;
  }
  // CSS Overflow spec computes overflow-y: auto whenever overflow-x: auto is set
  // (e.g. horizontal table wrappers). Ignore tiny incidental vertical overflow on
  // those wrappers so they never hijack scrolling from the real exam panel.
  const overflowX = style.overflowX;
  if (
    (overflowX === "auto" || overflowX === "scroll") &&
    el.scrollHeight - el.clientHeight <= 8
  ) {
    return false;
  }
  return true;
}

/**
 * Finds the nearest vertically scrollable panel owning `element`.
 * Always prioritizes an explicit scrollable `[data-scroll-panel]` ancestor over
 * intermediate `overflow-x-auto` wrappers (e.g. tables) so bottom-bar jumps never
 * stall inside a table wrapper. Stops at `[data-exam-shell]` on desktop so inner
 * question jumps do not scroll the document.
 */
export function findScrollContainer(element: HTMLElement): HTMLElement | null {
  let fallbackScrollable: HTMLElement | null = null;
  let node: HTMLElement | null = element.parentElement;
  while (node && node !== document.body && node !== document.documentElement) {
    if (node.hasAttribute("data-scroll-panel") && node.scrollHeight > node.clientHeight + 1) {
      return node;
    }
    if (!fallbackScrollable && isVerticallyScrollable(node)) {
      fallbackScrollable = node;
    }
    if (node.hasAttribute("data-exam-shell")) {
      if (fallbackScrollable) return fallbackScrollable;
      // On desktop the exam shell is bounded; only fall through to <main> if <main> itself scrolls (mobile).
      const main = node.closest("main");
      if (main instanceof HTMLElement && isVerticallyScrollable(main)) return main;
      return null;
    }
    node = node.parentElement;
  }
  return fallbackScrollable;
}

/**
 * Scrolls `element` cleanly into view inside its owning scroll panel (or window on mobile),
 * accounting for actual sticky audio bar, header, and bottom navigation geometry.
 */
export function scrollElementIntoViewSmart(
  element: HTMLElement,
  options: { block?: "center" | "nearest"; padding?: number } = {},
): void {
  if (typeof window === "undefined") return;
  const behavior: ScrollBehavior = prefersReducedMotion() ? "auto" : "smooth";
  const padding = options.padding ?? 16;
  const block = options.block ?? "center";
  const container = findScrollContainer(element);

  if (container) {
    const elRect = element.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();

    // Check if there is a sticky audio bar inside this same scroll container
    const stickyAudio = container.querySelector<HTMLElement>('[data-testid="listening-sticky-audio"]');
    const stickyBottomOffset =
      stickyAudio && stickyAudio !== element && !stickyAudio.contains(element)
        ? Math.max(0, stickyAudio.getBoundingClientRect().bottom - containerRect.top)
        : 0;

    const visibleTop = containerRect.top + stickyBottomOffset + padding;
    const visibleBottom = containerRect.bottom - padding;
    const elHeight = elRect.height;
    const visibleHeight = Math.max(40, visibleBottom - visibleTop);

    // Already completely visible inside the panel with comfortable clearance
    if (block === "nearest" && elRect.top >= visibleTop && elRect.bottom <= visibleBottom) {
      return;
    }

    const relativeTop = elRect.top - containerRect.top + container.scrollTop;
    let targetTop: number;
    if (elHeight >= visibleHeight) {
      // Taller than the visible panel: align top just below any sticky bar
      targetTop = relativeTop - stickyBottomOffset - padding;
    } else if (block === "center") {
      const centeredOffset = stickyBottomOffset + padding + (visibleHeight - elHeight) / 2;
      targetTop = relativeTop - centeredOffset;
    } else if (elRect.top < visibleTop) {
      targetTop = relativeTop - stickyBottomOffset - padding;
    } else {
      targetTop = relativeTop - (containerRect.height - padding - elHeight);
    }

    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    const clampedTop = Math.max(0, Math.min(maxScroll, Math.round(targetTop)));
    if (typeof container.scrollTo === "function") {
      container.scrollTo({ top: clampedTop, behavior });
    } else {
      container.scrollTop = clampedTop;
    }
    return;
  }

  // Fallback for mobile / window-level scroll: compute actual header, sticky audio, and footer heights.
  const docEl = document.documentElement;
  const windowScrollable = Boolean(
    docEl && docEl.scrollHeight > (window.innerHeight || docEl.clientHeight || 0) + 1,
  );
  if (!windowScrollable && typeof element.scrollIntoView === "function") {
    element.scrollIntoView({ behavior, block, inline: "nearest" });
    return;
  }

  const header = document.querySelector<HTMLElement>("[data-runner-header]");
  const stickyAudio = document.querySelector<HTMLElement>('[data-testid="listening-sticky-audio"]');
  const footer = document.querySelector<HTMLElement>("[data-runner-bottom]");
  const topObstacle = Math.max(
    header ? header.getBoundingClientRect().bottom : 0,
    stickyAudio && !stickyAudio.contains(element) ? stickyAudio.getBoundingClientRect().bottom : 0,
  );
  const bottomObstacle = footer ? Math.max(0, window.innerHeight - footer.getBoundingClientRect().top) : 0;
  const elRect = element.getBoundingClientRect();
  const visibleHeight = Math.max(80, window.innerHeight - topObstacle - bottomObstacle - padding * 2);

  const desiredTop =
    elRect.height >= visibleHeight
      ? topObstacle + padding
      : topObstacle + padding + (visibleHeight - elRect.height) / 2;
  const delta = elRect.top - desiredTop;
  if (Math.abs(delta) > 2) {
    if (typeof window.scrollBy === "function") {
      window.scrollBy({ top: Math.round(delta), behavior });
    } else if (typeof element.scrollIntoView === "function") {
      element.scrollIntoView({ behavior, block, inline: "nearest" });
    }
  }
}

/**
 * Waits up to `maxFrames` animation frames for an element with `id` to appear in the DOM.
 * Returns a cancellation function.
 */
export function waitForElementById(
  id: string,
  onFound: (element: HTMLElement) => void,
  maxFrames = 24,
): () => void {
  if (typeof document === "undefined") return () => {};
  let cancelled = false;
  let rafId = 0;
  let remaining = maxFrames;

  const attempt = () => {
    if (cancelled) return;
    const el = document.getElementById(id);
    if (el) {
      onFound(el);
      return;
    }
    remaining -= 1;
    if (remaining > 0 && typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(attempt);
    }
  };

  if (typeof requestAnimationFrame === "function") {
    rafId = requestAnimationFrame(attempt);
  } else {
    attempt();
  }

  return () => {
    cancelled = true;
    if (rafId && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
    }
  };
}

export function scrollStorageKey(
  attemptId: string,
  contentVersion: number | string | null | undefined,
  panelKey: string,
): string {
  return `${SCROLL_STORAGE_PREFIX}${attemptId}:v${contentVersion ?? 0}:${panelKey}`;
}

function getSessionStore(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function savePanelScroll(
  attemptId: string | null | undefined,
  contentVersion: number | string | null | undefined,
  panelKey: string,
  scrollTop: number,
): void {
  if (!attemptId || !panelKey || !Number.isFinite(scrollTop)) return;
  const store = getSessionStore();
  if (!store) return;
  try {
    const key = scrollStorageKey(attemptId, contentVersion, panelKey);
    store.setItem(key, String(Math.max(0, Math.round(scrollTop))));

    // Keep storage bounded: prune keys belonging to other attempts/versions if over cap
    const ownPrefix = `${SCROLL_STORAGE_PREFIX}${attemptId}:v${contentVersion ?? 0}:`;
    const scrollKeys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k && k.startsWith(SCROLL_STORAGE_PREFIX)) scrollKeys.push(k);
    }
    if (scrollKeys.length > MAX_STORED_SCROLL_ENTRIES) {
      const stale = scrollKeys.filter((k) => !k.startsWith(ownPrefix));
      for (const k of stale.slice(0, scrollKeys.length - MAX_STORED_SCROLL_ENTRIES)) {
        store.removeItem(k);
      }
    }
  } catch {
    // Ignore private browsing or storage quota errors
  }
}

export function readPanelScroll(
  attemptId: string | null | undefined,
  contentVersion: number | string | null | undefined,
  panelKey: string,
): number | null {
  if (!attemptId || !panelKey) return null;
  const store = getSessionStore();
  if (!store) return null;
  try {
    const raw = store.getItem(scrollStorageKey(attemptId, contentVersion, panelKey));
    if (raw == null) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  } catch {
    return null;
  }
}
