// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
import { CbtAnnotatedText, loadAttemptNotes, updateAttemptNote } from "./cbt-annotated-text";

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

describe("CbtAnnotatedText CBT 3.2", () => {
  it("renders text and splits paragraphs on SSR without crashing", () => {
    const sampleText = "Paragraph 1 with important details.\n\nParagraph 2 with extra notes.";
    const html = renderToStaticMarkup(
      React.createElement(CbtAnnotatedText, {
        text: sampleText,
        storageKey: "test.group2.passage",
      }),
    );
    expect(html).toContain("Paragraph 1 with important details.");
    expect(html).toContain("Paragraph 2 with extra notes.");
  });

  it("highlights ONLY the selected occurrence of a repeated word and supports interactive color change and single removal", async () => {
    const text = "Clean water supports farming and water also supports industry.";
    const storageKey = "att1.g1.passage";
    await act(async () => {
      root.render(
        React.createElement(CbtAnnotatedText, {
          text,
          storageKey,
          skill: "reading",
          locationLabel: "Passage 1",
        }),
      );
    });

    // Select the SECOND occurrence of "water" (index 33..38)
    const para = host.querySelector<HTMLElement>('[data-para-idx="0"]')!;
    const textNode = para.firstChild!;
    const secondStart = text.lastIndexOf("water");
    const range = document.createRange();
    range.setStart(textNode, secondStart);
    range.setEnd(textNode, secondStart + 5);
    range.getBoundingClientRect = () =>
      ({ top: 180, bottom: 200, left: 200, right: 250, width: 50, height: 20, x: 200, y: 180, toJSON: () => {} });
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    // Trigger mouseup -> wait for selection timeout
    await act(async () => {
      para.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 40));
    });

    const toolbar = document.body.querySelector('[data-testid="annotation-toolbar"]');
    expect(toolbar).not.toBeNull();

    // Click yellow highlight
    await act(async () => {
      toolbar!.querySelector<HTMLButtonElement>('[data-testid="highlight-yellow"]')!.click();
    });

    // Only ONE <mark> exists (the second "water", NOT the first!)
    const marks = host.querySelectorAll<HTMLElement>("mark[data-annotation-mark]");
    expect(marks.length).toBe(1);
    expect(marks[0].textContent).toBe("water");
    expect(marks[0].dataset.annotationColor).toBe("yellow");
    expect(para.textContent).toBe(text);

    // Click the mark to open interactive toolbar -> switch color to blue
    marks[0].getBoundingClientRect = () =>
      ({ top: 180, bottom: 200, left: 200, right: 250, width: 50, height: 20, x: 200, y: 180, toJSON: () => {} });
    await act(async () => {
      marks[0].click();
    });
    const editToolbar = document.body.querySelector('[data-testid="annotation-toolbar"]');
    expect(editToolbar).not.toBeNull();
    await act(async () => {
      editToolbar!.querySelector<HTMLButtonElement>('[data-testid="highlight-blue"]')!.click();
    });

    const blueMark = host.querySelector<HTMLElement>("mark[data-annotation-mark]")!;
    expect(blueMark.dataset.annotationColor).toBe("blue");

    // Click mark -> add note -> edit note via updateAttemptNote
    blueMark.getBoundingClientRect = () =>
      ({ top: 180, bottom: 200, left: 200, right: 250, width: 50, height: 20, x: 200, y: 180, toJSON: () => {} });
    await act(async () => {
      blueMark.click();
    });
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="highlight-add-note"]')!.click();
    });
    const noteInput = document.body.querySelector<HTMLInputElement>('[data-testid="annotation-note-input"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(noteInput, "Industrial water demand");
      noteInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="annotation-note-save"]')!.click();
    });

    const notes = loadAttemptNotes("att1");
    expect(notes.length).toBe(1);
    expect(notes[0].quote).toBe("water");
    expect(notes[0].text).toBe("Industrial water demand");
    expect(notes[0].skill).toBe("reading");
    expect(notes[0].locationLabel).toBe("Passage 1");

    await act(async () => {
      updateAttemptNote(storageKey, notes[0].id, "Updated note text");
    });
    expect(loadAttemptNotes("att1")[0].text).toBe("Updated note text");

    // Remove ONLY this annotation
    const currentMark = host.querySelector<HTMLElement>("mark[data-annotation-mark]")!;
    currentMark.getBoundingClientRect = () =>
      ({ top: 180, bottom: 200, left: 200, right: 250, width: 50, height: 20, x: 200, y: 180, toJSON: () => {} });
    await act(async () => {
      currentMark.click();
    });
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="highlight-remove"]')!.click();
    });
    expect(host.querySelectorAll("mark[data-annotation-mark]").length).toBe(0);
  });
});
