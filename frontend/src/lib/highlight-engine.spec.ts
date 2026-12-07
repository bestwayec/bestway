// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getContainerPlainText,
  getRelativeTextOffset,
  loadAnnotations,
  saveAnnotations,
  snapSelectionToWordBoundaries,
  unwrapHighlightMarksInDom,
  wrapHighlightRangeInDom,
} from "./highlight-engine";
import { GappedContent } from "@/components/mock/gapped-content";

describe("highlight-engine word-boundary snapping", () => {
  it("snaps mid-word drags outward to full word boundaries", () => {
    const single = "Complete the notes below.";
    const s1 = single.indexOf("mplete");
    expect(snapSelectionToWordBoundaries(single, s1, s1 + "mplete".length)).toEqual({
      start: 0,
      end: "Complete".length,
      quote: "Complete",
    });

    const phrase = "This is regarded as a problem today.";
    const pStart = phrase.indexOf("arded");
    const pEnd = phrase.indexOf("em today");
    expect(snapSelectionToWordBoundaries(phrase, pStart, pEnd)).toEqual({
      start: phrase.indexOf("regarded"),
      end: phrase.indexOf("problem") + "problem".length,
      quote: "regarded as a problem",
    });

    const midChar = "Clean water";
    const aIdx = midChar.indexOf("a", midChar.indexOf("water"));
    expect(snapSelectionToWordBoundaries(midChar, aIdx, aIdx + 1)).toEqual({
      start: midChar.indexOf("water"),
      end: midChar.length,
      quote: "water",
    });
  });

  it("trims trailing and leading whitespace from double-click selections", () => {
    const text = "Clean water supports industry.";
    const start = text.indexOf("water");
    const endWithSpace = start + "water ".length;
    expect(snapSelectionToWordBoundaries(text, start, endWithSpace)).toEqual({
      start,
      end: start + "water".length,
      quote: "water",
    });

    expect(snapSelectionToWordBoundaries(text, 5, 6)).toBeNull();
  });
});

describe("highlight-engine TreeWalker DOM wrapping & offset persistence", () => {
  let host: HTMLDivElement;

  beforeEach(() => {
    localStorage.clear();
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(() => {
    host.remove();
    localStorage.clear();
  });

  it("wraps and unwraps cross-node selections safely without surroundContents errors", () => {
    host.innerHTML =
      '<p>The <strong>quick brown</strong> <em>fox</em> jumps <span data-inline-slot="true"><input value="ignored" /></span>over.</p>';

    const plain = getContainerPlainText(host);
    expect(plain).toBe("The quick brown fox jumps over.");

    const strongText = host.querySelector("strong")!.firstChild!;
    const emText = host.querySelector("em")!.firstChild!;

    // Drag from mid-"quick" ("ick") inside <strong> to mid-"fox" ("fo") inside <em>
    const rawStart = getRelativeTextOffset(host, strongText, 2)!; // "ick brown"
    const rawEnd = getRelativeTextOffset(host, emText, 2)!; // "fo"
    const snapped = snapSelectionToWordBoundaries(plain, rawStart, rawEnd)!;

    expect(snapped.quote).toBe("quick brown fox");

    const marks = wrapHighlightRangeInDom(host, snapped.start, snapped.end, {
      markId: "m-1",
      color: "yellow",
    });

    expect(marks.length).toBe(3); // "quick brown" (in <strong>), " " (text node), "fox" (in <em>)
    expect(host.querySelectorAll("strong mark[data-annotation-id='m-1']").length).toBe(1);
    expect(host.querySelectorAll("em mark[data-annotation-id='m-1']").length).toBe(1);
    expect(getContainerPlainText(host)).toBe("The quick brown fox jumps over.");

    // Remove by markId and restore clean normalized DOM
    unwrapHighlightMarksInDom(host, "m-1");
    expect(host.querySelectorAll("mark").length).toBe(0);
    expect(getContainerPlainText(host)).toBe("The quick brown fox jumps over.");
  });

  it("persists highlights by relative text offsets per section/passage key", () => {
    saveAnnotations("att1.part1.passage", {
      highlights: [],
      underlines: [],
      ranges: [{ id: "r1", start: 4, end: 11, quote: "passage", color: "yellow" }],
      notes: [],
    });
    saveAnnotations("att1.part2.passage", {
      highlights: [],
      underlines: [],
      ranges: [{ id: "r2", start: 0, end: 6, quote: "Second", color: "yellow" }],
      notes: [],
    });

    expect(loadAnnotations("att1.part1.passage").ranges).toHaveLength(1);
    expect(loadAnnotations("att1.part1.passage").ranges![0]).toMatchObject({ id: "r1", start: 4, end: 11 });
    expect(loadAnnotations("att1.part2.passage").ranges![0]).toMatchObject({ id: "r2", start: 0, end: 6 });
  });

  it("highlights across HTML tags inside GappedContent and removes on click -> Clear", async () => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const gappedHost = document.createElement("div");
    document.body.appendChild(gappedHost);
    const root: Root = createRoot(gappedHost);

    await act(async () => {
      root.render(
        React.createElement(GappedContent, {
          contentHtml: "<p>Visit <strong>Museum</strong> <em>Square</em> on <span data-gap=\"1\"></span>.</p>",
          questions: [{ id: "q1", number: 1, prompt: "Day" }],
          highlightStorageKey: "att3.g1.content",
          renderGap: () => React.createElement("input", { "aria-label": "Q1" }),
        }),
      );
    });

    const p = gappedHost.querySelector("p")!;
    const strongText = p.querySelector("strong")!.firstChild!;
    const emText = p.querySelector("em")!.firstChild!;
    const range = document.createRange();
    range.setStart(strongText, 2); // "seum" inside Museum
    range.setEnd(emText, 4); // "Squa" inside Square
    range.getBoundingClientRect = () =>
      ({ top: 120, bottom: 140, left: 100, right: 200, width: 100, height: 20, x: 100, y: 120, toJSON: () => {} });
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    await act(async () => {
      gappedHost.firstElementChild!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 30));
    });

    const apply = document.body.querySelector<HTMLButtonElement>('[data-testid="gapped-highlight-apply"]')!;
    expect(apply).not.toBeNull();
    await act(async () => {
      apply.click();
    });

    const marks = gappedHost.querySelectorAll<HTMLElement>("mark[data-annotation-mark]");
    expect(marks.length).toBeGreaterThanOrEqual(2);
    expect(loadAnnotations("att3.g1.content").ranges![0].quote).toBe("Museum Square");

    // Click existing mark -> Clear removes it
    marks[0].getBoundingClientRect = () =>
      ({ top: 120, bottom: 140, left: 100, right: 200, width: 100, height: 20, x: 100, y: 120, toJSON: () => {} });
    await act(async () => {
      marks[0].click();
    });
    const clearBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="gapped-highlight-clear"]')!;
    await act(async () => {
      clearBtn.click();
    });
    expect(gappedHost.querySelectorAll("mark[data-annotation-mark]").length).toBe(0);
    expect(loadAnnotations("att3.g1.content").ranges).toEqual([]);

    await act(async () => root.unmount());
    gappedHost.remove();
  });
});
