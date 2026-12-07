import type { WorkspaceHighlightColor, WorkspaceNote, WorkspaceRangeMark } from "@/lib/exam-workspace";

export const ANNOTATION_STORAGE_PREFIX = "bestway.cbt_annotations.";
export const CBT_ANNOTATIONS_UPDATED_EVENT = "cbt-annotations-updated";
export const CBT_HIGHLIGHT_SELECTION_EVENT = "cbt-highlight-selection";
export const CBT_JUMP_TO_ANNOTATION_EVENT = "cbt-jump-to-annotation";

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

export const VALID_HIGHLIGHT_COLORS = new Set<WorkspaceHighlightColor>(["yellow", "green", "pink", "blue"]);

export function emptyAnnotations(): CbtAnnotations {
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

/** Loads persisted annotations and offset-anchored highlight ranges for a section/passage key. */
export function loadAnnotations(key: string): CbtAnnotations {
  if (typeof window === "undefined" || !key) return emptyAnnotations();
  try {
    const raw = localStorage.getItem(`${ANNOTATION_STORAGE_PREFIX}${key}`);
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
                    VALID_HIGHLIGHT_COLORS.has((r as WorkspaceRangeMark).color as WorkspaceHighlightColor)),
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

/** Persists annotations under the section/passage key and notifies listeners (notes & server sync). */
export function saveAnnotations(key: string, data: CbtAnnotations): void {
  if (typeof window === "undefined" || !key) return;
  try {
    localStorage.setItem(`${ANNOTATION_STORAGE_PREFIX}${key}`, JSON.stringify(data));
    window.dispatchEvent(new CustomEvent(CBT_ANNOTATIONS_UPDATED_EVENT, { detail: { storageKey: key } }));
  } catch {
    // Ignore private browsing storage quota exceptions
  }
}

const wordSegmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter("en", { granularity: "word" })
    : null;

interface WordSpan {
  start: number;
  end: number;
}

function collectWordSpans(text: string): WordSpan[] {
  const spans: WordSpan[] = [];
  if (wordSegmenter) {
    for (const seg of wordSegmenter.segment(text)) {
      if (seg.isWordLike) {
        spans.push({ start: seg.index, end: seg.index + seg.segment.length });
      }
    }
    return spans;
  }
  const regex = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    spans.push({ start: match.index, end: match.index + match[0].length });
  }
  return spans;
}

/**
 * Trims leading/trailing whitespace (such as browser double-click trailing spaces) and
 * snaps partial-word drag boundaries outward to full word boundaries.
 */
export function snapSelectionToWordBoundaries(
  fullText: string,
  rawStart: number,
  rawEnd: number,
): { start: number; end: number; quote: string } | null {
  if (!fullText) return null;
  let s = Math.max(0, Math.min(rawStart, fullText.length));
  let e = Math.max(0, Math.min(rawEnd, fullText.length));
  if (e <= s) return null;

  // Trim leading and trailing whitespace first so double-click trailing spaces never expand to the next word.
  while (s < e && /\s/.test(fullText[s])) s++;
  while (e > s && /\s/.test(fullText[e - 1])) e--;
  if (e <= s) return null;

  const spans = collectWordSpans(fullText);
  for (const span of spans) {
    if (span.start < s && s < span.end) {
      s = span.start;
    }
    if (span.start < e && e < span.end) {
      e = span.end;
    }
  }

  // Re-trim defensively in case any boundary shifted onto whitespace.
  while (s < e && /\s/.test(fullText[s])) s++;
  while (e > s && /\s/.test(fullText[e - 1])) e--;

  const quote = fullText.slice(s, e);
  if (!quote || !/\S/.test(quote)) return null;
  return { start: s, end: e, quote };
}

export const DEFAULT_IGNORE_SELECTOR = "[data-note-badge], [data-inline-slot], input, textarea, select, button";

function createTextWalker(root: HTMLElement, ignoreSelector: string): TreeWalker {
  return document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.tagName === "SCRIPT" || parent.tagName === "STYLE") return NodeFilter.FILTER_REJECT;
      if (ignoreSelector && parent.closest(ignoreSelector)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
}

/**
 * Computes the relative character offset of `(targetNode, targetOffset)` inside `root`
 * using `TreeWalker` over visible text nodes (skipping badges/embedded inputs).
 */
export function getRelativeTextOffset(
  root: HTMLElement,
  targetNode: Node,
  targetOffset: number,
  ignoreSelector = DEFAULT_IGNORE_SELECTOR,
): number | null {
  if (!root.contains(targetNode) && root !== targetNode) return null;
  const walker = createTextWalker(root, ignoreSelector);

  if (targetNode.nodeType === Node.TEXT_NODE) {
    let offset = 0;
    let current = walker.nextNode();
    while (current) {
      if (current === targetNode) {
        return offset + Math.max(0, Math.min(targetOffset, current.textContent?.length ?? 0));
      }
      offset += current.textContent?.length ?? 0;
      current = walker.nextNode();
    }
    return null;
  }

  // Element boundary offset (e.g. triple-click or cross-tag selection boundary).
  const refNode = targetOffset < targetNode.childNodes.length ? targetNode.childNodes[targetOffset] : null;
  let offset = 0;
  let current = walker.nextNode();
  while (current) {
    const len = current.textContent?.length ?? 0;
    if (refNode) {
      const rel = current.compareDocumentPosition(refNode);
      if (rel & Node.DOCUMENT_POSITION_FOLLOWING) {
        offset += len;
      } else {
        break;
      }
    } else if (
      targetNode.contains(current) ||
      (current.compareDocumentPosition(targetNode) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    ) {
      offset += len;
    } else {
      break;
    }
    current = walker.nextNode();
  }
  return offset;
}

/** Returns the concatenated text of all highlightable text nodes inside `root`. */
export function getContainerPlainText(
  root: HTMLElement,
  ignoreSelector = DEFAULT_IGNORE_SELECTOR,
): string {
  const walker = createTextWalker(root, ignoreSelector);
  let out = "";
  let current = walker.nextNode();
  while (current) {
    out += current.textContent ?? "";
    current = walker.nextNode();
  }
  return out;
}

export function highlightMarkClass(color: WorkspaceHighlightColor = "yellow"): string {
  switch (color) {
    case "green":
      return "cbt-highlight-green";
    case "pink":
      return "cbt-highlight-pink";
    case "blue":
      return "cbt-highlight-blue";
    default:
      return "cbt-highlight";
  }
}

function escapeAttrValue(val: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(val);
  return val.replace(/["\\]/g, "\\$&");
}

/**
 * Safely wraps `[startOffset, endOffset)` inside `root` by splitting and wrapping individual
 * text nodes collected via `TreeWalker` (never throws `surroundContents` cross-tag errors).
 */
export function wrapHighlightRangeInDom(
  root: HTMLElement,
  startOffset: number,
  endOffset: number,
  options: {
    markId?: string;
    color?: WorkspaceHighlightColor;
    className?: string;
    title?: string;
    ignoreSelector?: string;
  } = {},
): HTMLElement[] {
  if (endOffset <= startOffset) return [];
  const ignoreSelector = options.ignoreSelector ?? DEFAULT_IGNORE_SELECTOR;
  const walker = createTextWalker(root, ignoreSelector);
  const slices: Array<{ node: Text; start: number; end: number }> = [];
  let cursor = 0;
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const len = textNode.length;
    const nodeStart = cursor;
    const nodeEnd = cursor + len;
    cursor = nodeEnd;
    if (len > 0 && nodeEnd > startOffset && nodeStart < endOffset) {
      slices.push({ node: textNode, start: nodeStart, end: nodeEnd });
    }
    current = walker.nextNode();
  }

  const created: HTMLElement[] = [];
  const color = options.color ?? "yellow";
  const cls = options.className ?? `${highlightMarkClass(color)} cursor-pointer`;

  for (const slice of slices) {
    let target = slice.node;
    const localStart = Math.max(0, startOffset - slice.start);
    const localEnd = Math.min(target.length, endOffset - slice.start);
    if (localEnd <= localStart) continue;

    // Split end first so `localStart` stays accurate on `target`.
    if (localEnd < target.length) {
      target.splitText(localEnd);
    }
    if (localStart > 0) {
      target = target.splitText(localStart);
    }
    if (!target.parentNode || !target.textContent) continue;

    // Avoid nesting <mark> inside <mark>; update existing outer mark instead.
    const existingMark = target.parentElement?.closest<HTMLElement>("mark[data-annotation-mark]");
    if (existingMark) {
      if (options.markId) existingMark.dataset.annotationId = options.markId;
      existingMark.dataset.annotationColor = color;
      existingMark.className = cls;
      created.push(existingMark);
      continue;
    }

    const mark = document.createElement("mark");
    mark.setAttribute("data-annotation-mark", "");
    mark.dataset.annotationColor = color;
    if (options.markId) mark.dataset.annotationId = options.markId;
    if (options.title) mark.title = options.title;
    mark.className = cls;
    target.parentNode.insertBefore(mark, target);
    mark.appendChild(target);
    created.push(mark);
  }

  return created;
}

/** Unwraps `<mark data-annotation-mark>` nodes (all or matching `markId`) and normalizes text nodes. */
export function unwrapHighlightMarksInDom(root: HTMLElement, markId?: string): void {
  const selector = markId
    ? `mark[data-annotation-mark][data-annotation-id="${escapeAttrValue(markId)}"]`
    : "mark[data-annotation-mark], mark.cd-mark";
  const marks = [...root.querySelectorAll<HTMLElement>(selector)];
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark);
    }
    parent.removeChild(mark);
    parent.normalize();
  }
}
