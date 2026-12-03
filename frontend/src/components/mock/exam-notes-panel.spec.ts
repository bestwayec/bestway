// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: Record<string, unknown>) => {
    const node = ns.split(".").reduce<any>((tree, part) => tree?.[part], en);
    const tpl = typeof node?.[key] === "string" ? node[key] : key;
    return tpl.replace(/\{(\w+)\}/g, (_, k: string) => String(values?.[k] ?? ""));
  },
}));

import { ExamNotesPanel } from "./exam-notes-panel";
import type { CbtStickyNote } from "./cbt-annotated-text";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("ExamNotesPanel Notes 2.0", () => {
  const sampleNotes: CbtStickyNote[] = [
    {
      id: "n1",
      quote: "executive function",
      text: "Check paragraph 2 <script>alert(1)</script>",
      createdAt: "2026-12-01T10:00:00Z",
      skill: "reading",
      locationLabel: "Passage 3",
      storageKey: "a1.g3.passage",
    },
    {
      id: "n2",
      quote: "weekly budget",
      text: "Number is pounds",
      createdAt: "2026-12-01T10:01:00Z",
      skill: "listening",
      locationLabel: "Part 1 · Q4",
      storageKey: "a1.q4.prompt",
    },
  ];

  it("renders plain text safely (never executes HTML), supports search, filter, edit, jump, and delete", async () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const onJump = vi.fn();
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        React.createElement(ExamNotesPanel, {
          notes: sampleNotes,
          onEdit,
          onDelete,
          onJump,
          onClose,
          syncState: "synced",
        }),
      );
    });

    // No <script> tag injected into DOM — rendered strictly as text
    expect(host.querySelector("script")).toBeNull();
    expect(host.textContent).toContain("<script>alert(1)</script>");
    expect(host.querySelectorAll('[data-testid="notes-list-item"]').length).toBe(2);

    // Search filters list
    const search = host.querySelector<HTMLInputElement>('[data-testid="notes-search-input"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(search, "pounds");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelectorAll('[data-testid="notes-list-item"]').length).toBe(1);

    // Jump triggers callback with matching note
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="note-jump-btn"]')!.click();
    });
    expect(onJump).toHaveBeenCalledWith(sampleNotes[1]);

    // Edit note inline
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="note-edit-btn"]')!.click();
    });
    const ta = host.querySelector<HTMLTextAreaElement>('[data-testid="note-edit-textarea"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(ta, "Updated pounds reminder");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="note-edit-save"]')!.click();
    });
    expect(onEdit).toHaveBeenCalledWith(sampleNotes[1], "Updated pounds reminder");

    // Delete with confirmation
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="note-delete-btn"]')!.click();
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="note-delete-confirm-yes"]')!.click();
    });
    expect(onDelete).toHaveBeenCalledWith(sampleNotes[1]);
  });
});
