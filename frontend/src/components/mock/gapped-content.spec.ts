// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GappedContent,
  hasGappedDocument,
  sanitizeGappedContent,
} from "./gapped-content";
import { loadAnnotations } from "@/lib/highlight-engine";

describe("GappedContent", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
  });

  it("defensively strips active and source-only markup", () => {
    const safe = sanitizeGappedContent(
      '<p style="color:red" onclick="bad()">Text<script>alert(1)</script><img src="https://evil.test/a.png"><span data-gap="3"></span></p>',
    );
    expect(safe).toBe('<p>Text<span data-gap="3"></span></p>');
    expect(safe).not.toMatch(/onclick|style|script|img|evil/i);
  });

  it("preserves table structure and replaces a gap with the caller slot", () => {
    const html = renderToStaticMarkup(
      React.createElement(GappedContent, {
        contentHtml: '<table><tbody><tr><td>Room <span data-gap="7"></span></td></tr></tbody></table>',
        questions: [{ id: "q-7", number: 7, prompt: "Room" }],
        renderGap: ({ number, question }) => React.createElement("input", {
          "data-number": number,
          "data-question": question?.id,
          "aria-label": `Answer ${number}`,
        }),
      }),
    );
    expect(html).toContain("<table>");
    expect(html).toContain('data-number="7"');
    expect(html).toContain('data-question="q-7"');
    expect(html).not.toContain("data-gap");
  });

  it("leaves legacy groups on the old rendering path", () => {
    expect(hasGappedDocument(null)).toBe(false);
    expect(hasGappedDocument("   ")).toBe(false);
    expect(hasGappedDocument('<p><span data-gap="1"></span></p>')).toBe(true);
  });

  it("keeps declarative highlights intact without DOM removeChild errors when typing in an adjacent gap input", async () => {
    function Harness() {
      const [answer, setAnswer] = React.useState("");
      return React.createElement(GappedContent, {
        contentHtml: '<table><tbody><tr><td><strong>North</strong> Wing <span data-gap="7"></span> open daily.</td></tr></tbody></table>',
        questions: [{ id: "q-7", number: 7, prompt: "Day" }],
        highlightStorageKey: "att-gap.g7.content",
        renderGap: () =>
          React.createElement("input", {
            "aria-label": "Answer 7",
            value: answer,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setAnswer(e.target.value),
          }),
      });
    }

    await act(async () => {
      root.render(React.createElement(Harness));
    });

    // Select across <strong>North</strong> Wing -> snaps to "North Wing"
    const strongText = host.querySelector("strong")!.firstChild!;
    const tdText = host.querySelector("td")!.childNodes[1]!;
    const range = document.createRange();
    range.setStart(strongText, 1); // "orth"
    range.setEnd(tdText, 4); // " Win"
    range.getBoundingClientRect = () =>
      ({ top: 100, bottom: 120, left: 80, right: 180, width: 100, height: 20, x: 80, y: 100, toJSON: () => {} });
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    await act(async () => {
      host.firstElementChild!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 30));
    });

    const applyBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="gapped-highlight-apply"]')!;
    await act(async () => {
      applyBtn.click();
    });

    expect(host.querySelectorAll("mark[data-annotation-mark]").length).toBeGreaterThanOrEqual(2);
    expect(loadAnnotations("att-gap.g7.content").ranges?.[0]?.quote).toBe("North Wing");

    // Type multiple keystrokes into the adjacent inline gap input and verify zero DOM reconciliation errors
    const input = host.querySelector<HTMLInputElement>('[data-inline-slot="true"] input')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    for (const nextVal of ["M", "Mo", "Mon", "Monday"]) {
      await act(async () => {
        setter.call(input, nextVal);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }

    expect(input.value).toBe("Monday");
    const marksAfterTyping = [...host.querySelectorAll<HTMLElement>("mark[data-annotation-mark]")];
    expect(marksAfterTyping.length).toBeGreaterThanOrEqual(2);
    expect(marksAfterTyping.map((m) => m.textContent).join("")).toBe("North Wing");
  });
});
