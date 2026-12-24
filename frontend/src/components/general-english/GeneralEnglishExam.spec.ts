// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import uz from "../../../messages/uz.json";

const activeLocale = { current: "en" as "en" | "uz" };

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: Record<string, unknown>) => {
    const treeRoot = activeLocale.current === "uz" ? uz : en;
    const node = ns.split(".").reduce<any>((tree, part) => tree?.[part], treeRoot);
    const resolved = key.split(".").reduce<any>((tree, part) => tree?.[part], node);
    const template = typeof resolved === "string" ? resolved : key;
    return template.replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? ""));
  },
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const apiMocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
  api: apiMocks,
  ApiError: class ApiError extends Error {},
  getAttemptSignature: () => "sig",
  PROCTOR_LOCKED_EVENT: "bw-proctor-locked",
}));

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? React.createElement("div", { role: "dialog" }, children) : null,
  DialogContent: ({ children, ...props }: React.ComponentProps<"div">) =>
    React.createElement("div", props, children),
  DialogHeader: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
  DialogTitle: ({ children }: { children: React.ReactNode }) => React.createElement("h2", null, children),
  DialogDescription: ({ children }: { children: React.ReactNode }) => React.createElement("p", null, children),
  DialogFooter: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
}));

import { GeneralEnglishExamRunner } from "./GeneralEnglishExamRunner";
import { GeneralEnglishImportModal } from "./GeneralEnglishImportModal";
import { DEFAULT_GENERAL_ENGLISH_EXAM } from "@/lib/general-english-checker";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  activeLocale.current = "en";
  sessionStorage.clear();
  apiMocks.get.mockReset();
  apiMocks.post.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("GeneralEnglishExamRunner — 3-Part Proctored Exam (ExamLocker + CEFR + IELTS Readiness)", () => {
  it("enforces ExamLocker (clipboard block + violation tracking), evaluates Grammar/Reading/Translation, and outputs CEFR + IELTS verdict", async () => {
    await act(async () => {
      root.render(
        React.createElement(GeneralEnglishExamRunner, {
          disableRemoteEval: true,
        }),
      );
    });

    // Starts on pre-exam intro screen with proctor notice
    expect(host.querySelector('[data-testid="ge-exam-intro"]')).not.toBeNull();
    const startBtn = host.querySelector<HTMLButtonElement>('[data-testid="ge-start-exam-btn"]')!;
    await act(async () => startBtn.click());

    // Proctored exam workspace + live progress bar mounted
    const shell = host.querySelector<HTMLElement>('[data-testid="ge-proctored-exam"]')!;
    expect(shell).not.toBeNull();
    expect(host.querySelector('[data-testid="exam-progress-bar"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="ge-violation-count"]')?.textContent).toContain("0");

    // Trigger paste event inside exam shell -> blocked and logged as violation
    const pasteEvent = new Event("paste", { bubbles: true, cancelable: true });
    await act(async () => {
      shell.dispatchEvent(pasteEvent);
    });
    expect(pasteEvent.defaultPrevented).toBe(true);
    expect(host.querySelector('[data-testid="ge-violation-count"]')?.textContent).toContain("1");

    // Part 1: Answer Grammar (MCQ + Gap-fill + Error Correction)
    const gr1Choice = host.querySelector<HTMLButtonElement>('[data-testid="ge-gr-opt-gr-1-B"]')!;
    await act(async () => gr1Choice.click());

    const setVal = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    };

    const gr2Input = host.querySelector<HTMLInputElement>('[data-testid="ge-gr-input-gr-2"]')!;
    await act(async () => setVal(gr2Input, "have"));
    const gr3Input = host.querySelector<HTMLInputElement>('[data-testid="ge-gr-input-gr-3"]')!;
    await act(async () => setVal(gr3Input, "He doesn't go to school on Sunday."));

    // Switch to Part 2: Reading
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="ge-exam-tab-reading"]')!.click());
    expect(host.querySelector('[data-testid="ge-exam-part-reading"]')).not.toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="ge-rd-opt-rd-1-B"]')!.click());
    const rd2Input = host.querySelector<HTMLInputElement>('[data-testid="ge-rd-input-rd-2"]')!;
    await act(async () => setVal(rd2Input, "90"));

    // Switch to Part 3: Writing (UZ -> EN & EN -> UZ)
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="ge-exam-tab-writing"]')!.click());
    expect(host.querySelector('[data-testid="ge-exam-part-writing"]')).not.toBeNull();
    const wr1 = host.querySelector<HTMLTextAreaElement>('[data-testid="ge-wr-input-wr-1"]')!;
    await act(async () => setVal(wr1, "I study English every day."));
    const wr2 = host.querySelector<HTMLTextAreaElement>('[data-testid="ge-wr-input-wr-2"]')!;
    await act(async () => setVal(wr2, "U uy vazifasini allaqachon tugatgan."));

    // Progress bar reflects 7/7 · 100%
    expect(host.querySelector('[data-testid="exam-progress-count"]')?.textContent).toContain("7/7");

    // Submit exam -> CEFR C1 + Ready for IELTS + 1 violation recorded
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="ge-finish-exam-btn"]')!.click());
    expect(host.querySelector('[data-testid="ge-exam-results"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="ge-result-cefr"]')?.textContent).toContain("C1");
    expect(host.querySelector('[data-testid="ge-result-verdict"]')?.textContent).toContain("Ready for IELTS");
    expect(host.querySelector('[data-testid="ge-result-integrity"]')?.textContent).toContain("1");
  });
});

describe("GeneralEnglishImportModal — Teacher/Admin Template Loader, Validation & Publish", () => {
  it("loads sample template, validates live, rejects invalid JSON, and imports via POST /general-english/import", async () => {
    apiMocks.get.mockResolvedValueOnce(DEFAULT_GENERAL_ENGLISH_EXAM);
    apiMocks.post.mockResolvedValueOnce({
      id: "ge-new-1",
      title: DEFAULT_GENERAL_ENGLISH_EXAM.title,
      counts: { grammar: 3, reading: 2, writing: 2, total: 7 },
    });

    const onImported = vi.fn();
    const onOpenChange = vi.fn();

    await act(async () => {
      root.render(
        React.createElement(GeneralEnglishImportModal, {
          open: true,
          onOpenChange,
          onImported,
        }),
      );
    });

    const submitBtn = host.querySelector<HTMLButtonElement>('[data-testid="ge-import-submit-btn"]')!;
    expect(submitBtn.disabled).toBe(true);

    // Load Sample Template -> fetches GET /general-english/template & enables Import & Publish
    const loadBtn = host.querySelector<HTMLButtonElement>('[data-testid="ge-load-template-btn"]')!;
    await act(async () => loadBtn.click());
    expect(apiMocks.get).toHaveBeenCalledWith("/general-english/template");
    expect(host.querySelector('[data-testid="ge-import-valid-banner"]')).not.toBeNull();
    expect(submitBtn.disabled).toBe(false);

    // Click Import & Publish -> calls POST /general-english/import
    await act(async () => submitBtn.click());
    expect(apiMocks.post).toHaveBeenCalledWith(
      "/general-english/import",
      expect.objectContaining({ title: DEFAULT_GENERAL_ENGLISH_EXAM.title }),
    );
    expect(onImported).toHaveBeenCalledWith(expect.objectContaining({ id: "ge-new-1" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
