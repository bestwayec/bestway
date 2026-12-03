"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Underline as UnderlineIcon, Trash2, StickyNote, Plus, X, Eraser } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import type {
  WorkspaceHighlightColor,
  WorkspaceNote,
  WorkspaceRangeMark,
} from "@/lib/exam-workspace";
import { scrollElementIntoViewSmart } from "@/lib/smart-scroll";

export type CbtStickyNote = WorkspaceNote & { storageKey?: string };

export interface CbtAnnotations {
  highlights: string[];
  greenHighlights?: string[];
  pinkHighlights?: string[];
  blueHighlights?: string[];
  underlines: string[];
  ranges?: WorkspaceRangeMark[];
  notes?: CbtStickyNote[];
}

export interface CbtAnnotatedTextProps {
  text: string;
  storageKey: string;
  className?: string;
  fontSize?: number | string;
  /** Render inside a line of text (Listening/Reading inline prompt or option label). */
  inline?: boolean;
  /** Contextual metadata attached to created notes for Notes 2.0 filtering & jumping. */
  skill?: string;
  locationLabel?: string;
  questionId?: string;
}

export const CBT_ANNOTATIONS_UPDATED_EVENT = "cbt-annotations-updated";
/** Sent by the exam toolbar's Highlight button: the text that holds the current selection highlights it. */
export const CBT_HIGHLIGHT_SELECTION_EVENT = "cbt-highlight-selection";
/** Sent by Notes 2.0 when the student clicks a note to jump straight to its source highlight. */
export const CBT_JUMP_TO_ANNOTATION_EVENT = "cbt-jump-to-annotation";

export type CbtHighlightRequest = { handled: boolean };
export type CbtJumpToAnnotationDetail = {
  storageKey: string;
  noteId?: string;
  rangeId?: string;
  quote?: string;
};

/** Asks the annotated text that holds the selection to highlight it; true when one did. */
export function highlightCurrentSelection(): boolean {
  if (typeof window === "undefined") return false;
  const request: CbtHighlightRequest = { handled: false };
  window.dispatchEvent(new CustomEvent<CbtHighlightRequest>(CBT_HIGHLIGHT_SELECTION_EVENT, { detail: request }));
  return request.handled;
}

/** Scrolls to and briefly highlights a specific annotation or note inside its owning text block. */
export function requestAnnotationJump(detail: CbtJumpToAnnotationDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<CbtJumpToAnnotationDetail>(CBT_JUMP_TO_ANNOTATION_EVENT, { detail }));
}

const VALID_COLORS = new Set<WorkspaceHighlightColor>(["yellow", "green", "pink", "blue"]);

function emptyAnnotations(): CbtAnnotations {
  return {
    highlights: [],
    greenHighlights: [],
    pinkHighlights: [],
    blueHighlights: [],
    underlines: [],
    ranges: [],
    notes: [],
  };
}

function loadAnnotations(key: string): CbtAnnotations {
  if (typeof window === "undefined") return emptyAnnotations();
  try {
    const raw = localStorage.getItem(`bestway.cbt_annotations.${key}`);
    if (!raw) return emptyAnnotations();
    const parsed = JSON.parse(raw);
    return {
      highlights: Array.isArray(parsed.highlights)
        ? parsed.highlights.filter((s: unknown): s is string => typeof s === "string")
        : [],
      greenHighlights: Array.isArray(parsed.greenHighlights)
        ? parsed.greenHighlights.filter((s: unknown): s is string => typeof s === "string")
        : [],
      pinkHighlights: Array.isArray(parsed.pinkHighlights)
        ? parsed.pinkHighlights.filter((s: unknown): s is string => typeof s === "string")
        : [],
      blueHighlights: Array.isArray(parsed.blueHighlights)
        ? parsed.blueHighlights.filter((s: unknown): s is string => typeof s === "string")
        : [],
      underlines: Array.isArray(parsed.underlines)
        ? parsed.underlines.filter((s: unknown): s is string => typeof s === "string")
        : [],
      ranges: Array.isArray(parsed.ranges)
        ? parsed.ranges.filter(
            (r: unknown): r is WorkspaceRangeMark =>
              Boolean(
                r &&
                  typeof r === "object" &&
                  typeof (r as WorkspaceRangeMark).id === "string" &&
                  typeof (r as WorkspaceRangeMark).start === "number" &&
                  typeof (r as WorkspaceRangeMark).end === "number" &&
                  (r as WorkspaceRangeMark).end > (r as WorkspaceRangeMark).start &&
                  typeof (r as WorkspaceRangeMark).quote === "string" &&
                  ((r as WorkspaceRangeMark).underline === true ||
                    VALID_COLORS.has((r as WorkspaceRangeMark).color as WorkspaceHighlightColor)),
              ),
          )
        : [],
      notes: Array.isArray(parsed.notes)
        ? parsed.notes.filter(
            (n: unknown): n is CbtStickyNote =>
              Boolean(n && typeof n === "object" && "id" in n && "quote" in n && "text" in n),
          )
        : [],
    };
  } catch {
    return emptyAnnotations();
  }
}

function saveAnnotations(key: string, data: CbtAnnotations) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(`bestway.cbt_annotations.${key}`, JSON.stringify(data));
    window.dispatchEvent(new CustomEvent(CBT_ANNOTATIONS_UPDATED_EVENT, { detail: { storageKey: key } }));
  } catch {
    // Ignore private browsing storage quota exceptions
  }
}

export function loadAttemptNotes(attemptId: string): CbtStickyNote[] {
  if (typeof window === "undefined" || !attemptId) return [];
  const prefix = `bestway.cbt_annotations.${attemptId}.`;
  const result: CbtStickyNote[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const fullKey = localStorage.key(i);
      if (!fullKey || !fullKey.startsWith(prefix)) continue;
      const storageKey = fullKey.slice("bestway.cbt_annotations.".length);
      const data = loadAnnotations(storageKey);
      for (const note of data.notes ?? []) {
        result.push({ ...note, storageKey });
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function updateAttemptNote(storageKey: string, noteId: string, nextText: string) {
  const trimmed = nextText.trim();
  if (!trimmed) return;
  const current = loadAnnotations(storageKey);
  const updatedAt = new Date().toISOString();
  const next: CbtAnnotations = {
    ...current,
    notes: (current.notes ?? []).map((n) => (n.id === noteId ? { ...n, text: trimmed, updatedAt } : n)),
  };
  saveAnnotations(storageKey, next);
}

export function deleteAttemptNote(storageKey: string, noteId: string) {
  const current = loadAnnotations(storageKey);
  const next: CbtAnnotations = {
    ...current,
    notes: (current.notes ?? []).filter((n) => n.id !== noteId),
  };
  saveAnnotations(storageKey, next);
}

interface ParagraphMeta {
  text: string;
  start: number;
}

interface Segment {
  text: string;
  start: number;
  end: number;
  color?: WorkspaceHighlightColor;
  isUnderline: boolean;
  rangeId?: string;
  legacyQuote?: string;
  note?: CbtStickyNote;
}

function resolveRangeInParagraph(
  para: string,
  paraStart: number,
  start: number,
  end: number,
  quote: string,
): [number, number] | null {
  const paraEnd = paraStart + para.length;
  const localStart = start - paraStart;
  const localEnd = end - paraStart;
  if (localStart >= 0 && localEnd <= para.length && localEnd > localStart) {
    if (!quote || para.slice(localStart, localEnd) === quote) {
      return [localStart, localEnd];
    }
  }
  // Cross-paragraph partial overlap
  if (start < paraEnd && end > paraStart) {
    const clampedStart = Math.max(0, localStart);
    const clampedEnd = Math.min(para.length, localEnd);
    if (clampedEnd > clampedStart) return [clampedStart, clampedEnd];
  }
  return null;
}

function buildParagraphSegments(
  para: string,
  paraStart: number,
  annotations: CbtAnnotations,
): Segment[] {
  if (!para) return [];
  const len = para.length;
  const colorCode = new Uint8Array(len); // 0=none, 1=yellow, 2=green, 3=pink, 4=blue
  const underlineFlags = new Uint8Array(len);
  const rangeIdx = new Int16Array(len).fill(-1);
  const noteIdx = new Int16Array(len).fill(-1);
  const legacyQuoteByPos: (string | undefined)[] = new Array(len);

  const colorToCode: Record<WorkspaceHighlightColor, number> = {
    yellow: 1,
    green: 2,
    pink: 3,
    blue: 4,
  };
  const codeToColor: (WorkspaceHighlightColor | undefined)[] = [
    undefined,
    "yellow",
    "green",
    "pink",
    "blue",
  ];

  // 1. Legacy phrase-based highlights (backward compatibility with historical attempts)
  const applyLegacy = (phrases: string[] | undefined, code: number, isUnderline = false) => {
    for (const phrase of phrases ?? []) {
      if (!phrase || phrase.length < 2) continue;
      let cursor = 0;
      while (cursor < len) {
        const at = para.indexOf(phrase, cursor);
        if (at === -1) break;
        for (let i = at; i < at + phrase.length; i++) {
          if (isUnderline) underlineFlags[i] = 1;
          else colorCode[i] = code;
          if (!legacyQuoteByPos[i]) legacyQuoteByPos[i] = phrase;
        }
        cursor = at + 1;
      }
    }
  };

  applyLegacy(annotations.highlights, 1);
  applyLegacy(annotations.greenHighlights, 2);
  applyLegacy(annotations.pinkHighlights, 3);
  applyLegacy(annotations.blueHighlights, 4);
  applyLegacy(annotations.underlines, 0, true);

  // 2. Offset-anchored CBT 3.2 ranges (exact single-occurrence highlighting)
  const ranges = annotations.ranges ?? [];
  ranges.forEach((r, idx) => {
    const resolved = resolveRangeInParagraph(para, paraStart, r.start, r.end, r.quote);
    if (!resolved) return;
    const [s, e] = resolved;
    for (let i = s; i < e; i++) {
      if (r.color) colorCode[i] = colorToCode[r.color];
      if (r.underline) underlineFlags[i] = 1;
      rangeIdx[i] = idx;
    }
  });

  // 3. Notes (prefer exact offset anchor; fall back to legacy quote match)
  const notes = annotations.notes ?? [];
  notes.forEach((n, idx) => {
    if (typeof n.start === "number" && typeof n.end === "number" && n.end > n.start) {
      const resolved = resolveRangeInParagraph(para, paraStart, n.start, n.end, n.quote);
      if (resolved) {
        for (let i = resolved[0]; i < resolved[1]; i++) noteIdx[i] = idx;
      }
      // Offset-anchored notes belong exclusively to their exact range; never fall back to quote matching in other paragraphs.
      return;
    }
    if (!n.quote || n.quote.length < 2) return;
    const at = para.indexOf(n.quote);
    if (at !== -1) {
      for (let i = at; i < at + n.quote.length; i++) noteIdx[i] = idx;
    }
  });

  const segments: Segment[] = [];
  let curStart = 0;

  for (let i = 1; i <= len; i++) {
    const same =
      i < len &&
      colorCode[i] === colorCode[curStart] &&
      underlineFlags[i] === underlineFlags[curStart] &&
      rangeIdx[i] === rangeIdx[curStart] &&
      noteIdx[i] === noteIdx[curStart];

    if (!same || i === len) {
      const rIndex = rangeIdx[curStart];
      const nIndex = noteIdx[curStart];
      segments.push({
        text: para.slice(curStart, i),
        start: paraStart + curStart,
        end: paraStart + i,
        color: codeToColor[colorCode[curStart]],
        isUnderline: underlineFlags[curStart] === 1,
        rangeId: rIndex >= 0 ? ranges[rIndex]?.id : undefined,
        legacyQuote: rIndex < 0 ? legacyQuoteByPos[curStart] : undefined,
        note: nIndex >= 0 ? notes[nIndex] : undefined,
      });
      curStart = i;
    }
  }

  return segments;
}

/**
 * Computes the exact character offset of `(targetNode, targetOffset)` inside a paragraph element,
 * skipping note-indicator `<button data-note-badge>` nodes so badges never drift text offsets.
 */
function offsetInsideParagraph(paraEl: HTMLElement, targetNode: Node, targetOffset: number): number | null {
  let offset = 0;
  const walker = document.createTreeWalker(paraEl, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (parent?.closest("[data-note-badge]")) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  if (targetNode.nodeType === Node.TEXT_NODE) {
    let current = walker.nextNode();
    while (current) {
      if (current === targetNode) {
        return offset + targetOffset;
      }
      offset += current.textContent?.length ?? 0;
      current = walker.nextNode();
    }
    return null;
  }

  // Element boundary offset (e.g. triple-click or boundary drag)
  const boundary = document.createRange();
  try {
    boundary.setStart(paraEl, 0);
    boundary.setEnd(targetNode, targetOffset);
  } catch {
    return null;
  }
  const clone = boundary.cloneContents();
  clone.querySelectorAll("[data-note-badge]").forEach((el) => el.remove());
  return clone.textContent?.length ?? 0;
}

function computeSelectionAnchor(
  container: HTMLElement,
  selection: Selection,
  paragraphs: ParagraphMeta[],
): { start: number; end: number; quote: string } | null {
  if (!selection.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) return null;

  const findPara = (node: Node): HTMLElement | null => {
    const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
    return el?.closest<HTMLElement>("[data-para-idx]") ?? null;
  };

  const startPara = findPara(range.startContainer);
  const endPara = findPara(range.endContainer);
  if (!startPara || !endPara) return null;

  const startIdx = Number(startPara.dataset.paraIdx);
  const endIdx = Number(endPara.dataset.paraIdx);
  if (!Number.isInteger(startIdx) || !Number.isInteger(endIdx)) return null;
  const startMeta = paragraphs[startIdx];
  const endMeta = paragraphs[endIdx];
  if (!startMeta || !endMeta) return null;

  const localStart = offsetInsideParagraph(startPara, range.startContainer, range.startOffset);
  const localEnd = offsetInsideParagraph(endPara, range.endContainer, range.endOffset);
  if (localStart === null || localEnd === null) return null;

  const rawStart = startMeta.start + localStart;
  const rawEnd = endMeta.start + localEnd;
  if (rawEnd <= rawStart) return null;

  const fullText = paragraphs.map((p) => p.text).join("\n\n");
  let s = rawStart;
  let e = rawEnd;
  // Trim leading/trailing whitespace while keeping exact offsets
  while (s < e && /\s/.test(fullText[s])) s++;
  while (e > s && /\s/.test(fullText[e - 1])) e--;
  const quote = fullText.slice(s, e);
  if (quote.length < 2) return null;
  return { start: s, end: e, quote };
}

function clampToolbarPosition(anchorRect: DOMRect, hasNoteDraft: boolean): { x: number; y: number } {
  if (typeof window === "undefined") return { x: 16, y: 16 };
  const toolbarWidth = hasNoteDraft ? 320 : 296;
  const toolbarHeight = hasNoteDraft ? 96 : 44;
  const x = Math.max(8, Math.min(anchorRect.left + anchorRect.width / 2 - toolbarWidth / 2, window.innerWidth - toolbarWidth - 8));
  const fitsAbove = anchorRect.top >= toolbarHeight + 62;
  const y = fitsAbove
    ? anchorRect.top - toolbarHeight - 8
    : Math.min(window.innerHeight - toolbarHeight - 56, anchorRect.bottom + 8);
  return { x: Math.round(x), y: Math.max(8, Math.round(y)) };
}

interface ActiveToolbarState {
  anchorRect: DOMRect;
  selectedText: string;
  start: number;
  end: number;
  /** Non-null when the student clicked an existing offset-anchored highlight to edit/remove it. */
  activeRangeId?: string;
  /** Non-null when editing a legacy phrase-based highlight. */
  legacyQuote?: string;
  /** Existing note id if editing a note attached to this span. */
  existingNoteId?: string;
}

export function CbtAnnotatedText({
  text,
  storageKey,
  className,
  fontSize,
  inline = false,
  skill,
  locationLabel,
  questionId,
}: CbtAnnotatedTextProps) {
  const t = useTranslations("mock.textTools");
  const [annotations, setAnnotations] = React.useState<CbtAnnotations>(() => loadAnnotations(storageKey));
  const [menu, setMenu] = React.useState<ActiveToolbarState | null>(null);
  const [noteDraftOpen, setNoteDraftOpen] = React.useState(false);
  const [noteDraftText, setNoteDraftText] = React.useState("");
  const [confirmClearAll, setConfirmClearAll] = React.useState(false);
  const [activeNotePopover, setActiveNotePopover] = React.useState<CbtStickyNote | null>(null);
  const [flashedId, setFlashedId] = React.useState<string | null>(null);

  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const toolbarRef = React.useRef<HTMLDivElement | null>(null);

  const paragraphs = React.useMemo<ParagraphMeta[]>(() => {
    const raw = text
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter(Boolean);
    let cursor = 0;
    return raw.map((p, idx) => {
      const start = cursor;
      cursor += p.length + (idx < raw.length - 1 ? 2 : 0);
      return { text: p, start };
    });
  }, [text]);

  React.useEffect(() => {
    setAnnotations(loadAnnotations(storageKey));
    setMenu(null);
    setNoteDraftOpen(false);
    setNoteDraftText("");
    setConfirmClearAll(false);
  }, [storageKey]);

  React.useEffect(() => {
    const onExternalUpdate = (e: Event) => {
      const detail = (e as CustomEvent<{ storageKey?: string }>).detail;
      if (!detail?.storageKey || detail.storageKey === storageKey) {
        setAnnotations(loadAnnotations(storageKey));
      }
    };
    window.addEventListener(CBT_ANNOTATIONS_UPDATED_EVENT, onExternalUpdate);
    return () => window.removeEventListener(CBT_ANNOTATIONS_UPDATED_EVENT, onExternalUpdate);
  }, [storageKey]);

  // Jump-to-annotation handler for Notes 2.0
  React.useEffect(() => {
    let flashTimer: ReturnType<typeof setTimeout> | undefined;
    const onJump = (event: Event) => {
      const detail = (event as CustomEvent<CbtJumpToAnnotationDetail>).detail;
      if (!detail || detail.storageKey !== storageKey || !containerRef.current) return;
      const root = containerRef.current;
      const target =
        (detail.rangeId ? root.querySelector<HTMLElement>(`[data-annotation-id="${CSS.escape(detail.rangeId)}"]`) : null) ??
        (detail.noteId ? root.querySelector<HTMLElement>(`[data-note-id="${CSS.escape(detail.noteId)}"]`) : null) ??
        root;
      scrollElementIntoViewSmart(target, { block: "center" });
      const token = detail.rangeId ?? detail.noteId ?? "__container__";
      setFlashedId(token);
      if (flashTimer) clearTimeout(flashTimer);
      flashTimer = setTimeout(() => setFlashedId(null), 1800);
    };
    window.addEventListener(CBT_JUMP_TO_ANNOTATION_EVENT, onJump);
    return () => {
      if (flashTimer) clearTimeout(flashTimer);
      window.removeEventListener(CBT_JUMP_TO_ANNOTATION_EVENT, onJump);
    };
  }, [storageKey]);

  const updateAnnotations = React.useCallback(
    (updater: (prev: CbtAnnotations) => CbtAnnotations) => {
      setAnnotations((prev) => {
        const next = updater(prev);
        saveAnnotations(storageKey, next);
        return next;
      });
    },
    [storageKey],
  );

  // Dismiss floating toolbar on outside pointer interaction or scroll of its owning ancestor container
  React.useEffect(() => {
    if (!menu) return;
    const openedAt = Date.now();
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (toolbarRef.current?.contains(target)) return;
      if (target instanceof HTMLElement && target.closest("[data-annotation-mark]") && containerRef.current?.contains(target)) {
        return;
      }
      setMenu(null);
      setNoteDraftOpen(false);
      setConfirmClearAll(false);
    };
    const onScroll = (e: Event) => {
      const target = e.target;
      if (target instanceof Node && toolbarRef.current?.contains(target)) return;
      const isOwningScroller =
        target === document ||
        target === window ||
        (target instanceof Node && Boolean(containerRef.current) && target.contains(containerRef.current));
      if (!isOwningScroller) return;
      // Ignore residual smooth-scroll inertia frames right after opening the toolbar
      if (Date.now() - openedAt < 180) return;
      setMenu(null);
      setNoteDraftOpen(false);
      setConfirmClearAll(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [menu]);

  // Exam toolbar's global Highlight button: highlight current selection cleanly with exact offsets
  React.useEffect(() => {
    const onHighlight = (event: Event) => {
      const request = (event as CustomEvent<CbtHighlightRequest>).detail;
      const selection = window.getSelection();
      const container = containerRef.current;
      if (!request || request.handled || !selection || selection.isCollapsed || !container) return;
      const anchor = computeSelectionAnchor(container, selection, paragraphs);
      if (!anchor) return;
      request.handled = true;
      updateAnnotations((prev) => {
        const ranges = prev.ranges ?? [];
        const existing = ranges.find((r) => r.start === anchor.start && r.end === anchor.end);
        const nextRanges: WorkspaceRangeMark[] = existing
          ? ranges.map((r) => (r.id === existing.id ? { ...r, color: "yellow" } : r))
          : [
              ...ranges,
              {
                id: `rng-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                start: anchor.start,
                end: anchor.end,
                quote: anchor.quote,
                color: "yellow",
              },
            ];
        return { ...prev, ranges: nextRanges };
      });
      selection.removeAllRanges();
      setMenu(null);
    };
    window.addEventListener(CBT_HIGHLIGHT_SELECTION_EVENT, onHighlight);
    return () => window.removeEventListener(CBT_HIGHLIGHT_SELECTION_EVENT, onHighlight);
  }, [paragraphs, updateAnnotations]);

  const handleSelection = React.useCallback(() => {
    if (typeof window === "undefined") return;
    const sel = window.getSelection();
    const container = containerRef.current;
    if (!sel || sel.isCollapsed || !container) return;
    const anchor = computeSelectionAnchor(container, sel, paragraphs);
    if (!anchor) return;
    try {
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      const matchingRange = (annotations.ranges ?? []).find(
        (r) => r.start === anchor.start && r.end === anchor.end,
      );
      const matchingNote = (annotations.notes ?? []).find(
        (n) => (n.start === anchor.start && n.end === anchor.end) || (matchingRange && n.rangeId === matchingRange.id),
      );
      setMenu({
        anchorRect: rect,
        selectedText: anchor.quote,
        start: anchor.start,
        end: anchor.end,
        activeRangeId: matchingRange?.id,
        existingNoteId: matchingNote?.id,
      });
      setNoteDraftOpen(false);
      setNoteDraftText(matchingNote?.text ?? "");
      setConfirmClearAll(false);
    } catch {
      // Ignore transient range failures
    }
  }, [annotations.notes, annotations.ranges, paragraphs]);

  const openMarkMenu = React.useCallback(
    (e: React.MouseEvent<HTMLElement>, seg: Segment) => {
      // If the user is completing a drag selection, let handleSelection take over
      const sel = typeof window !== "undefined" ? window.getSelection() : null;
      if (sel && !sel.isCollapsed && sel.toString().trim().length >= 2) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = e.currentTarget.getBoundingClientRect();
      const matchingRange = seg.rangeId
        ? (annotations.ranges ?? []).find((r) => r.id === seg.rangeId)
        : undefined;
      const quote = matchingRange?.quote ?? seg.legacyQuote ?? seg.text;
      const start = matchingRange?.start ?? seg.start;
      const end = matchingRange?.end ?? seg.end;
      const existingNote = seg.note ?? (annotations.notes ?? []).find(
        (n) => (matchingRange && n.rangeId === matchingRange.id) || (n.start === start && n.end === end),
      );
      setMenu({
        anchorRect: rect,
        selectedText: quote,
        start,
        end,
        activeRangeId: matchingRange?.id,
        legacyQuote: seg.legacyQuote,
        existingNoteId: existingNote?.id,
      });
      setNoteDraftOpen(false);
      setNoteDraftText(existingNote?.text ?? "");
      setConfirmClearAll(false);
    },
    [annotations.notes, annotations.ranges],
  );

  const applyColor = React.useCallback(
    (color: WorkspaceHighlightColor) => {
      if (!menu) return;
      updateAnnotations((prev) => {
        const ranges = prev.ranges ?? [];
        if (menu.activeRangeId) {
          return {
            ...prev,
            ranges: ranges.map((r) => (r.id === menu.activeRangeId ? { ...r, color } : r)),
          };
        }
        // Promote legacy quote click into an exact range mark if needed
        const nextPrev = menu.legacyQuote
          ? {
              ...prev,
              highlights: prev.highlights.filter((h) => h !== menu.legacyQuote),
              greenHighlights: (prev.greenHighlights ?? []).filter((h) => h !== menu.legacyQuote),
              pinkHighlights: (prev.pinkHighlights ?? []).filter((h) => h !== menu.legacyQuote),
              blueHighlights: (prev.blueHighlights ?? []).filter((h) => h !== menu.legacyQuote),
            }
          : prev;
        const exact = ranges.find((r) => r.start === menu.start && r.end === menu.end);
        const nextRanges: WorkspaceRangeMark[] = exact
          ? ranges.map((r) => (r.id === exact.id ? { ...r, color } : r))
          : [
              ...ranges,
              {
                id: `rng-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                start: menu.start,
                end: menu.end,
                quote: menu.selectedText,
                color,
              },
            ];
        return { ...nextPrev, ranges: nextRanges };
      });
      window.getSelection()?.removeAllRanges();
      setMenu(null);
      setNoteDraftOpen(false);
    },
    [menu, updateAnnotations],
  );

  const toggleUnderline = React.useCallback(() => {
    if (!menu) return;
    updateAnnotations((prev) => {
      const ranges = prev.ranges ?? [];
      if (menu.activeRangeId) {
        const nextRanges = ranges
          .map((r) => (r.id === menu.activeRangeId ? { ...r, underline: !r.underline } : r))
          .filter((r) => Boolean(r.color || r.underline));
        return { ...prev, ranges: nextRanges };
      }
      const exact = ranges.find((r) => r.start === menu.start && r.end === menu.end);
      const nextRanges: WorkspaceRangeMark[] = exact
        ? ranges
            .map((r) => (r.id === exact.id ? { ...r, underline: !r.underline } : r))
            .filter((r) => Boolean(r.color || r.underline))
        : [
            ...ranges,
            {
              id: `rng-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              start: menu.start,
              end: menu.end,
              quote: menu.selectedText,
              underline: true,
            },
          ];
      return { ...prev, ranges: nextRanges };
    });
    window.getSelection()?.removeAllRanges();
    setMenu(null);
    setNoteDraftOpen(false);
  }, [menu, updateAnnotations]);

  const saveStickyNote = React.useCallback(() => {
    if (!menu) return;
    const trimmed = noteDraftText.trim();
    if (!trimmed) return;

    updateAnnotations((prev) => {
      const ranges = prev.ranges ?? [];
      let rangeId = menu.activeRangeId;
      let nextRanges = ranges;
      if (!rangeId) {
        const existing = ranges.find((r) => r.start === menu.start && r.end === menu.end);
        if (existing) {
          rangeId = existing.id;
        } else {
          rangeId = `rng-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          nextRanges = [
            ...ranges,
            {
              id: rangeId,
              start: menu.start,
              end: menu.end,
              quote: menu.selectedText,
              color: "yellow",
            },
          ];
        }
      }
      const nowIso = new Date().toISOString();
      const existingNotes = prev.notes ?? [];
      const nextNotes: CbtStickyNote[] = menu.existingNoteId
        ? existingNotes.map((n) =>
            n.id === menu.existingNoteId ? { ...n, text: trimmed, updatedAt: nowIso, rangeId } : n,
          )
        : [
            ...existingNotes,
            {
              id: `note-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              quote: menu.selectedText,
              text: trimmed,
              createdAt: nowIso,
              rangeId,
              start: menu.start,
              end: menu.end,
              skill,
              locationLabel,
              questionId,
              storageKey,
            },
          ];
      return { ...prev, ranges: nextRanges, notes: nextNotes };
    });

    window.getSelection()?.removeAllRanges();
    setMenu(null);
    setNoteDraftOpen(false);
    setNoteDraftText("");
  }, [locationLabel, menu, noteDraftText, questionId, skill, storageKey, updateAnnotations]);

  const removeSelectedAnnotation = React.useCallback(() => {
    if (!menu) return;
    updateAnnotations((prev) => {
      // Remove ONLY the clicked/selected occurrence, never repeated words elsewhere
      if (menu.activeRangeId) {
        return {
          ...prev,
          ranges: (prev.ranges ?? []).filter((r) => r.id !== menu.activeRangeId),
          notes: (prev.notes ?? []).filter((n) => n.rangeId !== menu.activeRangeId),
        };
      }
      if (menu.legacyQuote) {
        const q = menu.legacyQuote;
        return {
          ...prev,
          highlights: prev.highlights.filter((h) => h !== q),
          greenHighlights: (prev.greenHighlights ?? []).filter((h) => h !== q),
          pinkHighlights: (prev.pinkHighlights ?? []).filter((h) => h !== q),
          blueHighlights: (prev.blueHighlights ?? []).filter((h) => h !== q),
          underlines: prev.underlines.filter((u) => u !== q),
          notes: (prev.notes ?? []).filter((n) => n.quote !== q),
        };
      }
      // Remove ranges overlapping the exact selected offset window
      const removedIds = new Set(
        (prev.ranges ?? [])
          .filter((r) => r.start < menu.end && r.end > menu.start)
          .map((r) => r.id),
      );
      return {
        ...prev,
        ranges: (prev.ranges ?? []).filter((r) => !removedIds.has(r.id)),
        notes: (prev.notes ?? []).filter((n) => !n.rangeId || !removedIds.has(n.rangeId)),
      };
    });
    window.getSelection()?.removeAllRanges();
    setMenu(null);
    setNoteDraftOpen(false);
  }, [menu, updateAnnotations]);

  const clearAllMarksInBlock = React.useCallback(() => {
    updateAnnotations((prev) => ({
      ...emptyAnnotations(),
      notes: prev.notes ?? [],
    }));
    setConfirmClearAll(false);
    setMenu(null);
  }, [updateAnnotations]);

  React.useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setMenu(null);
        setNoteDraftOpen(false);
        setConfirmClearAll(false);
        setActiveNotePopover(null);
        return;
      }
      if (!menu) return;
      if (e.altKey && (e.key === "h" || e.key === "H")) {
        e.preventDefault();
        applyColor("yellow");
      } else if (e.altKey && (e.key === "u" || e.key === "U")) {
        e.preventDefault();
        toggleUnderline();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [applyColor, menu, toggleUnderline]);

  const totalMarksCount =
    (annotations.ranges?.length ?? 0) +
    annotations.highlights.length +
    (annotations.greenHighlights?.length ?? 0) +
    (annotations.pinkHighlights?.length ?? 0) +
    (annotations.blueHighlights?.length ?? 0) +
    annotations.underlines.length;

  const toolbarPos = menu ? clampToolbarPosition(menu.anchorRect, noteDraftOpen || confirmClearAll) : null;

  const toolbarNode =
    menu && toolbarPos && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={toolbarRef}
            role="toolbar"
            data-testid="annotation-toolbar"
            aria-label={t("toolbar")}
            className="fixed z-[90] flex flex-col gap-2 rounded-xl border border-border-strong bg-surface/95 p-2 shadow-e3 backdrop-blur-md"
            style={{ left: `${toolbarPos.x}px`, top: `${toolbarPos.y}px` }}
            onMouseDown={(e) => {
              const tag = (e.target as HTMLElement).tagName;
              if (tag !== "INPUT" && tag !== "TEXTAREA") {
                e.preventDefault();
              }
            }}
          >
            <div className="flex items-center gap-1">
              {(
                [
                  ["yellow", "cbt-swatch-yellow", t("highlightYellow")],
                  ["green", "cbt-swatch-green", t("highlightGreen")],
                  ["pink", "cbt-swatch-pink", t("highlightPink")],
                  ["blue", "cbt-swatch-blue", t("highlightBlue")],
                ] as const
              ).map(([color, swatchClass, label]) => (
                <button
                  key={color}
                  type="button"
                  data-testid={`highlight-${color}`}
                  onClick={() => applyColor(color)}
                  title={label}
                  aria-label={label}
                  className="inline-flex h-7 min-w-7 items-center justify-center rounded-md px-1.5 text-xs font-semibold text-fg transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-brand touch-manipulation"
                >
                  <span className={cn("size-3.5 rounded-full border border-border-strong", swatchClass)} />
                </button>
              ))}

              <button
                type="button"
                data-testid="highlight-underline"
                onClick={toggleUnderline}
                title={t("underlineHint")}
                aria-label={t("underline")}
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-semibold text-fg transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-brand touch-manipulation"
              >
                <UnderlineIcon className="size-3.5" aria-hidden />
                <span className="hidden sm:inline">{t("underline")}</span>
              </button>

              <button
                type="button"
                data-testid="highlight-add-note"
                onClick={() => {
                  setConfirmClearAll(false);
                  setNoteDraftOpen((v) => !v);
                }}
                title={t("addNote")}
                aria-label={t("addNote")}
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-brand touch-manipulation",
                  noteDraftOpen ? "bg-brand text-brand-fg" : "text-brand hover:bg-brand-subtle",
                )}
              >
                <StickyNote className="size-3.5" aria-hidden />
                <span>{t("note")}</span>
              </button>

              <div className="mx-0.5 h-4 w-px bg-border" />

              <button
                type="button"
                data-testid="highlight-remove"
                onClick={removeSelectedAnnotation}
                title={t("clear")}
                aria-label={t("clear")}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-danger-bg hover:text-danger focus-visible:outline-2 focus-visible:outline-brand touch-manipulation"
              >
                <Trash2 className="size-3.5" aria-hidden />
              </button>

              {menu.activeRangeId && totalMarksCount > 1 && (
                <button
                  type="button"
                  data-testid="highlight-clear-all"
                  onClick={() => {
                    setNoteDraftOpen(false);
                    setConfirmClearAll((v) => !v);
                  }}
                  title={t("clearAllMarks")}
                  aria-label={t("clearAllMarks")}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-brand touch-manipulation"
                >
                  <Eraser className="size-3.5" aria-hidden />
                </button>
              )}
            </div>

            {noteDraftOpen && (
              <div className="flex items-center gap-1.5 border-t border-border pt-2">
                <input
                  type="text"
                  data-testid="annotation-note-input"
                  value={noteDraftText}
                  onChange={(e) => setNoteDraftText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      saveStickyNote();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setNoteDraftOpen(false);
                    }
                  }}
                  placeholder={t("notePlaceholder")}
                  aria-label={t("notePlaceholder")}
                  className="h-8 w-52 rounded-md border border-border bg-bg px-2 text-xs text-fg focus:border-brand focus:outline-none"
                  autoFocus
                />
                <button
                  type="button"
                  data-testid="annotation-note-save"
                  onClick={saveStickyNote}
                  className="inline-flex h-8 items-center gap-1 rounded-md bg-brand px-2.5 text-xs font-semibold text-brand-fg hover:bg-brand-hover"
                >
                  <Plus className="size-3" aria-hidden />
                  {t("saveNote")}
                </button>
              </div>
            )}

            {confirmClearAll && (
              <div className="flex items-center justify-between gap-2 border-t border-border pt-2 text-xs">
                <span className="text-fg-muted">{t("clearAllConfirm")}</span>
                <button
                  type="button"
                  data-testid="highlight-clear-all-confirm"
                  onClick={clearAllMarksInBlock}
                  className="shrink-0 rounded-md bg-danger px-2 py-1 text-xs font-semibold text-surface"
                >
                  {t("clearAllMarks")}
                </button>
              </div>
            )}
          </div>,
          document.body,
        )
      : null;

  const WrapperTag = inline ? "span" : "div";
  const ParaTag = inline ? "span" : "p";

  return (
    <WrapperTag
      ref={containerRef as React.RefObject<HTMLDivElement>}
      data-annotated-storage={storageKey}
      data-annotation-flash={flashedId === "__container__" ? "true" : undefined}
      className={cn("relative select-text", inline && "inline", className)}
      style={fontSize ? { fontSize } : undefined}
      onMouseUp={() => {
        window.setTimeout(handleSelection, 15);
      }}
      onTouchEnd={() => {
        window.setTimeout(handleSelection, 90);
      }}
    >
      {toolbarNode}

      {activeNotePopover && !inline && (
        <div
          data-testid="inline-note-popover"
          className="mb-3 flex items-start justify-between gap-2 rounded-lg border border-warning-border bg-warning-bg p-2.5 text-xs text-fg"
        >
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-warning">&ldquo;{activeNotePopover.quote}&rdquo;</p>
            <p className="mt-0.5 whitespace-pre-wrap text-fg">{activeNotePopover.text}</p>
          </div>
          <button
            type="button"
            onClick={() => setActiveNotePopover(null)}
            aria-label={t("clear")}
            className="rounded p-0.5 text-fg-muted hover:text-fg"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      )}

      <WrapperTag className={inline ? "inline" : "space-y-3"}>
        {paragraphs.map((para, pIdx) => {
          const segments = buildParagraphSegments(para.text, para.start, annotations);
          return (
            <ParaTag key={pIdx} data-para-idx={pIdx} className={inline ? "inline" : "leading-relaxed"}>
              {segments.map((seg, sIdx) => {
                let content: React.ReactNode = seg.text;
                const isFlashed =
                  (seg.rangeId && flashedId === seg.rangeId) || (seg.note && flashedId === seg.note.id);

                if (seg.isUnderline) {
                  content = (
                    <span
                      key={`u-${sIdx}`}
                      data-annotation-mark
                      data-annotation-id={seg.rangeId}
                      data-annotation-flash={isFlashed && !seg.color ? "true" : undefined}
                      className="cbt-underline cursor-pointer"
                      onClick={(e) => openMarkMenu(e, seg)}
                      title={t("removeUnderline")}
                    >
                      {content}
                    </span>
                  );
                }

                if (seg.color) {
                  const markClass =
                    seg.color === "green"
                      ? "cbt-highlight-green"
                      : seg.color === "pink"
                      ? "cbt-highlight-pink"
                      : seg.color === "blue"
                      ? "cbt-highlight-blue"
                      : "cbt-highlight";
                  content = (
                    <mark
                      key={`m-${sIdx}`}
                      data-annotation-mark
                      data-annotation-color={seg.color}
                      data-annotation-id={seg.rangeId}
                      data-annotation-flash={isFlashed ? "true" : undefined}
                      className={cn(markClass, "cursor-pointer")}
                      onClick={(e) => openMarkMenu(e, seg)}
                      title={t("editHighlight")}
                    >
                      {content}
                    </mark>
                  );
                }

                if (seg.note) {
                  content = (
                    <span key={`note-${sIdx}`} data-note-id={seg.note.id} className="inline items-baseline">
                      {content}
                      <button
                        type="button"
                        data-note-badge
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setActiveNotePopover(seg.note ?? null);
                        }}
                        title={t("noteTitle", { text: seg.note.text })}
                        aria-label={t("noteTitle", { text: seg.note.text })}
                        className="ml-0.5 inline-flex size-4 items-center justify-center rounded bg-warning-bg align-middle text-warning hover:opacity-80"
                      >
                        <StickyNote className="size-2.5" aria-hidden />
                      </button>
                    </span>
                  );
                }

                return <React.Fragment key={sIdx}>{content}</React.Fragment>;
              })}
            </ParaTag>
          );
        })}
      </WrapperTag>
    </WrapperTag>
  );
}
