"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Highlighter, Trash2 } from "lucide-react";
import parse, { Element } from "html-react-parser";
import sanitizeHtml from "sanitize-html";
import { cn } from "@/lib/utils";
import type { WorkspaceRangeMark } from "@/lib/exam-workspace";
import {
  CBT_ANNOTATIONS_UPDATED_EVENT,
  CBT_HIGHLIGHT_SELECTION_EVENT,
  type CbtAnnotations,
  getContainerPlainText,
  getRelativeTextOffset,
  highlightMarkClass,
  loadAnnotations,
  saveAnnotations,
  snapSelectionToWordBoundaries,
} from "@/lib/highlight-engine";

const ALLOWED_TAGS = [
  "p", "br", "strong", "em", "u", "ul", "ol", "li",
  "table", "thead", "tbody", "tr", "th", "td", "h3", "h4", "span",
];

export interface GappedQuestionRef {
  id: string;
  number: number;
  displayNumber?: number;
  prompt: string;
}

export interface GappedSlot<Question extends GappedQuestionRef = GappedQuestionRef> {
  number: number;
  question: Question | null;
}

export interface GappedHighlightLabels {
  highlight: string;
  clear: string;
  toolbar: string;
}

export function hasGappedDocument(contentHtml: string | null | undefined): contentHtml is string {
  return !!contentHtml?.trim();
}

/** Defense in depth: never trust stored HTML at the rendering boundary. */
export function sanitizeGappedContent(value: string): string {
  return sanitizeHtml(value, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: { span: ["data-gap"] },
    allowedSchemes: [],
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    transformTags: {
      span: (_tagName, attributes): sanitizeHtml.Tag => {
        const raw = attributes["data-gap"];
        const number = raw && /^\d{1,3}$/.test(raw) ? Number(raw) : 0;
        return number >= 1 && number <= 200
          ? { tagName: "span", attribs: { "data-gap": String(number) } }
          : { tagName: "span", attribs: {} };
      },
    },
    exclusiveFilter: (frame) => frame.tag === "span" && !frame.attribs["data-gap"],
  });
}

interface PopoverState {
  x: number;
  y: number;
  start: number;
  end: number;
  quote: string;
  activeRangeId?: string;
}

function positionPopover(rect: DOMRect): { x: number; y: number } {
  if (typeof window === "undefined") return { x: 16, y: 16 };
  const width = 188;
  const height = 42;
  const x = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8));
  const y = rect.top >= height + 62 ? rect.top - height - 8 : Math.min(window.innerHeight - height - 56, rect.bottom + 8);
  return { x: Math.round(x), y: Math.max(8, Math.round(y)) };
}

/**
 * Declaratively slices a single HTML text node around persisted `[start, end)` highlight ranges
 * so React owns every `<mark>` element and adjacent inline `<input>` updates never cause DOM
 * reconciliation mismatches (`NotFoundError: removeChild`).
 */
function renderHighlightedTextSlice(
  text: string,
  nodeStart: number,
  ranges: WorkspaceRangeMark[],
  nodeKeyPrefix: string,
): React.JSX.Element | string {
  if (!text || ranges.length === 0) return text;
  const nodeEnd = nodeStart + text.length;
  const owner = new Int32Array(text.length).fill(-1);
  let hasOverlap = false;

  for (let rIdx = 0; rIdx < ranges.length; rIdx++) {
    const r = ranges[rIdx];
    if (r.end <= nodeStart || r.start >= nodeEnd) continue;
    hasOverlap = true;
    const localStart = Math.max(0, r.start - nodeStart);
    const localEnd = Math.min(text.length, r.end - nodeStart);
    for (let i = localStart; i < localEnd; i++) {
      owner[i] = rIdx;
    }
  }

  if (!hasOverlap) return text;

  const nodes: React.ReactNode[] = [];
  let segStart = 0;
  for (let i = 1; i <= text.length; i++) {
    if (i < text.length && owner[i] === owner[segStart]) continue;
    const chunk = text.slice(segStart, i);
    const rIdx = owner[segStart];
    if (rIdx < 0) {
      nodes.push(<React.Fragment key={`${nodeKeyPrefix}-t-${segStart}`}>{chunk}</React.Fragment>);
    } else {
      const r = ranges[rIdx];
      const color = r.color ?? "yellow";
      nodes.push(
        <mark
          key={`${nodeKeyPrefix}-m-${segStart}-${r.id}`}
          data-annotation-mark=""
          data-annotation-id={r.id}
          data-annotation-color={color}
          className={cn(highlightMarkClass(color), "cursor-pointer")}
        >
          {chunk}
        </mark>,
      );
    }
    segStart = i;
  }
  return <>{nodes}</>;
}

/**
 * Shared rich document renderer. The caller owns the slot UI, so the exact
 * same sanitized document can host student inputs, preview inputs or builder
 * markers without duplicating document parsing.
 */
export function GappedContent<Question extends GappedQuestionRef>({
  contentHtml,
  questions,
  renderGap,
  className,
  highlightStorageKey,
  highlightLabels = { highlight: "Highlight", clear: "Clear", toolbar: "Text tools" },
}: {
  contentHtml: string;
  questions: Question[];
  renderGap: (slot: GappedSlot<Question>) => React.ReactNode;
  className?: string;
  highlightStorageKey?: string;
  highlightLabels?: GappedHighlightLabels;
}) {
  const byNumber = React.useMemo(() => {
    const map = new Map<number, Question>();
    for (const question of questions) {
      map.set(question.number, question);
    }
    for (const question of questions) {
      if (typeof question.displayNumber === "number" && !map.has(question.displayNumber)) {
        map.set(question.displayNumber, question);
      }
    }
    return map;
  }, [questions]);
  const safeHtml = React.useMemo(() => sanitizeGappedContent(contentHtml), [contentHtml]);
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const popoverRef = React.useRef<HTMLDivElement | null>(null);
  const [annotations, setAnnotations] = React.useState<CbtAnnotations>(() =>
    highlightStorageKey ? loadAnnotations(highlightStorageKey) : { highlights: [], underlines: [], ranges: [], notes: [] },
  );
  const [popover, setPopover] = React.useState<PopoverState | null>(null);

  React.useEffect(() => {
    if (!highlightStorageKey) return;
    setAnnotations(loadAnnotations(highlightStorageKey));
    setPopover(null);
  }, [highlightStorageKey]);

  React.useEffect(() => {
    if (!highlightStorageKey) return;
    const onExternal = (event: Event) => {
      const detail = (event as CustomEvent<{ storageKey?: string }>).detail;
      if (!detail?.storageKey || detail.storageKey === highlightStorageKey) {
        setAnnotations(loadAnnotations(highlightStorageKey));
      }
    };
    window.addEventListener(CBT_ANNOTATIONS_UPDATED_EVENT, onExternal);
    return () => window.removeEventListener(CBT_ANNOTATIONS_UPDATED_EVENT, onExternal);
  }, [highlightStorageKey]);

  const updateRanges = React.useCallback(
    (updater: (prev: WorkspaceRangeMark[]) => WorkspaceRangeMark[]) => {
      if (!highlightStorageKey) return;
      setAnnotations((prev) => {
        const next: CbtAnnotations = { ...prev, ranges: updater(prev.ranges ?? []) };
        saveAnnotations(highlightStorageKey, next);
        return next;
      });
    },
    [highlightStorageKey],
  );

  const resolveSelection = React.useCallback(() => {
    const root = rootRef.current;
    if (!root || !highlightStorageKey || typeof window === "undefined") return null;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
    const rawStart = getRelativeTextOffset(root, range.startContainer, range.startOffset);
    const rawEnd = getRelativeTextOffset(root, range.endContainer, range.endOffset);
    if (rawStart === null || rawEnd === null || rawEnd <= rawStart) return null;
    const plain = getContainerPlainText(root);
    const snapped = snapSelectionToWordBoundaries(plain, rawStart, rawEnd);
    if (!snapped) return null;
    return { snapped, rect: range.getBoundingClientRect(), sel };
  }, [highlightStorageKey]);

  React.useEffect(() => {
    if (!highlightStorageKey) return;
    const onGlobalHighlight = (event: Event) => {
      const request = (event as CustomEvent<{ handled: boolean }>).detail;
      if (!request || request.handled) return;
      const resolved = resolveSelection();
      if (!resolved) return;
      request.handled = true;
      const { snapped, sel } = resolved;
      updateRanges((prev) => {
        const exists = prev.some((r) => r.start === snapped.start && r.end === snapped.end);
        if (exists) return prev;
        return [
          ...prev,
          {
            id: `rng-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            start: snapped.start,
            end: snapped.end,
            quote: snapped.quote,
            color: "yellow",
          },
        ];
      });
      sel.removeAllRanges();
      setPopover(null);
    };
    window.addEventListener(CBT_HIGHLIGHT_SELECTION_EVENT, onGlobalHighlight);
    return () => window.removeEventListener(CBT_HIGHLIGHT_SELECTION_EVENT, onGlobalHighlight);
  }, [highlightStorageKey, resolveSelection, updateRanges]);

  React.useEffect(() => {
    if (!popover) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (popoverRef.current?.contains(target)) return;
      if (target instanceof HTMLElement && target.closest("mark[data-annotation-mark]") && rootRef.current?.contains(target)) return;
      setPopover(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [popover]);

  const handleMouseUp = () => {
    if (!highlightStorageKey) return;
    window.setTimeout(() => {
      const resolved = resolveSelection();
      if (!resolved) return;
      const { snapped, rect } = resolved;
      if (rect.width === 0 && rect.height === 0) return;
      const pos = positionPopover(rect);
      const existing = (annotations.ranges ?? []).find((r) => r.start === snapped.start && r.end === snapped.end);
      setPopover({
        x: pos.x,
        y: pos.y,
        start: snapped.start,
        end: snapped.end,
        quote: snapped.quote,
        activeRangeId: existing?.id,
      });
    }, 15);
  };

  const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!highlightStorageKey) return;
    const sel = typeof window !== "undefined" ? window.getSelection() : null;
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
    const mark = (event.target as HTMLElement | null)?.closest<HTMLElement>("mark[data-annotation-mark]");
    if (!mark || !rootRef.current?.contains(mark)) return;
    const markId = mark.dataset.annotationId;
    const range = markId ? (annotations.ranges ?? []).find((r) => r.id === markId) : undefined;
    if (!range) return;
    event.preventDefault();
    event.stopPropagation();
    const pos = positionPopover(mark.getBoundingClientRect());
    setPopover({
      x: pos.x,
      y: pos.y,
      start: range.start,
      end: range.end,
      quote: range.quote,
      activeRangeId: range.id,
    });
  };

  const activeRanges = highlightStorageKey ? (annotations.ranges ?? []) : [];
  const rendered = new Set<number>();
  let textCursor = 0;
  let textNodeIndex = 0;

  const parsedBody = parse(safeHtml, {
    replace(node) {
      if (node instanceof Element && node.name === "span") {
        const raw = node.attribs?.["data-gap"];
        if (!raw || !/^\d{1,3}$/.test(raw)) return undefined;
        const number = Number(raw);
        if (rendered.has(number)) return <span aria-hidden>____</span>;
        rendered.add(number);
        return (
          <span key={`gap-${number}`} data-inline-slot="true" className="inline-flex align-middle">
            {renderGap({ number, question: byNumber.get(number) ?? null })}
          </span>
        );
      }

      if (highlightStorageKey && node.type === "text" && "data" in node && typeof node.data === "string" && node.data.length > 0) {
        const start = textCursor;
        textCursor += node.data.length;
        const idx = textNodeIndex++;
        if (activeRanges.length === 0) return undefined;
        const hasHit = activeRanges.some((r) => r.end > start && r.start < start + node.data.length);
        if (!hasHit) return undefined;
        return renderHighlightedTextSlice(node.data, start, activeRanges, `gn-${idx}`);
      }
      return undefined;
    },
  });

  const popoverNode =
    popover && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={popoverRef}
            role="toolbar"
            data-testid="gapped-annotation-toolbar"
            aria-label={highlightLabels.toolbar}
            className="fixed z-[90] flex items-center gap-1 rounded-xl border border-border-strong bg-surface/95 p-1.5 shadow-e3 backdrop-blur-md"
            style={{ left: `${popover.x}px`, top: `${popover.y}px` }}
            onMouseDown={(event) => event.preventDefault()}
          >
            <button
              type="button"
              data-testid="gapped-highlight-apply"
              onClick={() => {
                updateRanges((prev) => {
                  if (popover.activeRangeId) return prev;
                  if (prev.some((r) => r.start === popover.start && r.end === popover.end)) return prev;
                  return [
                    ...prev,
                    {
                      id: `rng-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                      start: popover.start,
                      end: popover.end,
                      quote: popover.quote,
                      color: "yellow",
                    },
                  ];
                });
                window.getSelection()?.removeAllRanges();
                setPopover(null);
              }}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-semibold text-fg transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-brand"
            >
              <Highlighter className="size-3.5" aria-hidden />
              <span>{highlightLabels.highlight}</span>
            </button>
            <div className="h-4 w-px bg-border" />
            <button
              type="button"
              data-testid="gapped-highlight-clear"
              onClick={() => {
                updateRanges((prev) =>
                  popover.activeRangeId
                    ? prev.filter((r) => r.id !== popover.activeRangeId)
                    : prev.filter((r) => !(r.start < popover.end && r.end > popover.start)),
                );
                window.getSelection()?.removeAllRanges();
                setPopover(null);
              }}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-semibold text-fg-muted transition-colors hover:bg-danger-bg hover:text-danger focus-visible:outline-2 focus-visible:outline-brand"
            >
              <Trash2 className="size-3.5" aria-hidden />
              <span>{highlightLabels.clear}</span>
            </button>
          </div>,
          document.body,
        )
      : null;

  return (
    <div
      ref={rootRef}
      onMouseUp={highlightStorageKey ? handleMouseUp : undefined}
      onTouchEnd={highlightStorageKey ? handleMouseUp : undefined}
      onClick={highlightStorageKey ? handleClick : undefined}
      className={cn(
        "gapped-content min-w-0 text-sm leading-relaxed text-fg",
        highlightStorageKey && "select-text",
        "[&_h3]:mb-2 [&_h3]:text-base [&_h3]:font-semibold [&_h4]:mb-2 [&_h4]:font-semibold",
        "[&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-2 [&_table]:w-full",
        "[&_table]:border-collapse [&_td]:border [&_td]:border-border [&_td]:p-2 [&_th]:border",
        "[&_th]:border-border [&_th]:bg-bg-subtle [&_th]:p-2 [&_th]:text-left [&_ul]:my-2",
        "[&_ul]:list-disc [&_ul]:pl-6",
        className,
      )}
    >
      {popoverNode}
      {parsedBody}
    </div>
  );
}
