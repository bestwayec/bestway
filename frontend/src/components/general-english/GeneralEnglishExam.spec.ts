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
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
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
import { DEFAULT_ENTRY_EXAM_TEMPLATE } from "@/lib/entry-exam";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  activeLocale.current = "en";
  sessionStorage.clear();
  localStorage.clear();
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
  it("enforces ExamLocker (clipboard block + violation tracking), hides all hints, navigates via palette, evaluates Grammar/Reading/Translation, and renders filterable Results Review", async () => {
    await act(async () => {
      root.render(
        React.createElement(GeneralEnglishExamRunner, {
          disableRemoteEval: true,
        }),
      );
    });

    // Starts on pre-exam intro screen with strict lockdown proctor notice
    expect(host.querySelector('[data-testid="ge-exam-intro"]')).not.toBeNull();
    const startBtn = host.querySelector<HTMLButtonElement>('[data-testid="ge-start-exam-btn"]')!;
    await act(async () => startBtn.click());

    // Proctored exam workspace + live progress bar + Question Navigator mounted
    const shell = host.querySelector<HTMLElement>('[data-testid="ge-proctored-exam"]')!;
    expect(shell).not.toBeNull();
    expect(host.querySelector('[data-testid="exam-progress-bar"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="ge-question-navigator"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="ge-violation-count"]')?.textContent).toContain("0/5");

    // Trigger paste event inside exam shell -> blocked and logged as violation
    const pasteEvent = new Event("paste", { bubbles: true, cancelable: true });
    await act(async () => {
      shell.dispatchEvent(pasteEvent);
    });
    expect(pasteEvent.defaultPrevented).toBe(true);
    expect(host.querySelector('[data-testid="ge-violation-count"]')?.textContent).toContain("1/5");

    // Part 1: Answer Grammar (MCQ + Gap-fill + Error Correction)
    const gr1Choice = host.querySelector<HTMLButtonElement>('[data-testid="ge-gr-opt-gr-1-B"]')!;
    await act(async () => gr1Choice.click());
    expect(host.querySelector('[data-testid="ge-nav-q-1"]')?.getAttribute("data-answered")).toBe("true");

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

    // Jump directly to Part 2 Reading via Question Navigator chip #4
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="ge-nav-q-4"]')!.click());
    expect(host.querySelector('[data-testid="ge-exam-part-reading"]')).not.toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="ge-rd-opt-rd-1-B"]')!.click());
    const rd2Input = host.querySelector<HTMLInputElement>('[data-testid="ge-rd-input-rd-2"]')!;
    await act(async () => setVal(rd2Input, "90"));

    // Jump directly to Part 3 Writing via Question Navigator chip #6
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="ge-nav-q-6"]')!.click());
    expect(host.querySelector('[data-testid="ge-exam-part-writing"]')).not.toBeNull();

    // ZERO HINTS: translation hints from DEFAULT_GENERAL_ENGLISH_EXAM must NEVER appear in the DOM
    for (const item of DEFAULT_GENERAL_ENGLISH_EXAM.parts.writing) {
      if (item.hint) {
        expect(host.textContent).not.toContain(item.hint);
      }
    }

    const wr1 = host.querySelector<HTMLTextAreaElement>('[data-testid="ge-wr-input-wr-1"]')!;
    await act(async () => setVal(wr1, "I study English every day."));
    const wr2 = host.querySelector<HTMLTextAreaElement>('[data-testid="ge-wr-input-wr-2"]')!;
    await act(async () => setVal(wr2, "U uy vazifasini allaqachon tugatgan."));

    // Progress bar reflects 7/7 · 100%
    expect(host.querySelector('[data-testid="exam-progress-count"]')?.textContent).toContain("7/7");

    // Submit exam -> CEFR C1 + Ready for IELTS + 1 violation recorded + Full 3-part filterable Review
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="ge-finish-exam-btn"]')!.click());
    expect(host.querySelector('[data-testid="ge-exam-results"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="ge-result-cefr"]')?.textContent).toContain("C1");
    expect(host.querySelector('[data-testid="ge-result-verdict"]')?.textContent).toContain("Ready for IELTS");
    expect(host.querySelector('[data-testid="ge-result-integrity"]')?.textContent).toContain("1");

    // Full Results Review covers Grammar, Reading, and Translation with All / Incorrect / Correct tabs
    expect(host.querySelector('[data-testid="ge-results-review"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="ge-results-section-grammar"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="ge-results-section-reading"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="ge-results-section-writing"]')).not.toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="ge-results-filter-incorrect"]')!.click());
    expect(host.querySelector('[data-testid="ge-results-empty-filter"]')?.textContent).toContain("No incorrect answers");
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="ge-results-filter-correct"]')!.click());
    expect(host.querySelectorAll('[data-testid^="ge-review-item-"]').length).toBe(7);
  });

  it("never renders hints in EntryExamRunner even when the spec contains hint strings", async () => {
    await act(async () => {
      root.render(
        React.createElement(GeneralEnglishExamRunner, {
          examSpec: DEFAULT_ENTRY_EXAM_TEMPLATE,
          autoStart: true,
          disableRemoteEval: true,
        }),
      );
    });

    expect(host.querySelector('[data-testid="entry-section-partA"]')).not.toBeNull();
    for (const item of DEFAULT_ENTRY_EXAM_TEMPLATE.parts.partA) {
      if (item.hint) expect(host.textContent).not.toContain(item.hint);
    }

    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="entry-tab-partB"]')!.click());
    expect(host.querySelector('[data-testid="entry-section-partB"]')).not.toBeNull();
    for (const item of DEFAULT_ENTRY_EXAM_TEMPLATE.parts.partB) {
      if (item.hint) expect(host.textContent).not.toContain(item.hint);
    }
  });

  it("blurs exam and shows blocking lockdown overlay on fullscreen exit and window blur, blocks cheat shortcuts/selection/beforeunload, and auto-submits on max violations", async () => {
    let fsElement: Element | null = document.documentElement;
    Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => fsElement });
    const reqFs = vi.fn(async () => {
      fsElement = document.documentElement;
      document.dispatchEvent(new Event("fullscreenchange"));
    });
    document.documentElement.requestFullscreen = reqFs;

    let now = 1_750_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    apiMocks.post.mockResolvedValue({ recorded: true, teacherNotified: true });

    await act(async () => {
      root.render(
        React.createElement(GeneralEnglishExamRunner, {
          examId: "ge-strict-1",
          autoStart: true,
          maxViolations: 3,
          disableRemoteEval: false,
        }),
      );
    });

    // Initially in fullscreen -> not obscured
    expect(host.querySelector('[data-testid="exam-lockdown-overlay"]')).toBeNull();
    expect(host.querySelector('[data-exam-obscured="false"]')).not.toBeNull();

    // 1) Exit fullscreen -> immediate blur/cover blocking overlay + Strike 1/3
    await act(async () => {
      fsElement = null;
      document.dispatchEvent(new Event("fullscreenchange"));
    });
    expect(host.querySelector('[data-exam-obscured="true"]')).not.toBeNull();
    const overlay = host.querySelector('[data-testid="exam-lockdown-overlay"]');
    expect(overlay).not.toBeNull();
    expect(overlay?.textContent).toContain("Exam Paused — Return to Fullscreen to Continue");
    expect(host.querySelector('[data-testid="lockdown-violation-counter"]')?.textContent).toContain("Violation 1/3");

    // Clicking "Return to Fullscreen to Continue" restores fullscreen and unblocks exam
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="lockdown-resume-btn"]')!.click();
    });
    expect(reqFs).toHaveBeenCalled();
    expect(host.querySelector('[data-testid="exam-lockdown-overlay"]')).toBeNull();

    // Verify selectstart outside inputs is blocked, while inside inputs is allowed
    const heading = host.querySelector("h2")!;
    const selectOutside = new Event("selectstart", { bubbles: true, cancelable: true });
    heading.dispatchEvent(selectOutside);
    expect(selectOutside.defaultPrevented).toBe(true);

    const inputEl = host.querySelector<HTMLInputElement>('[data-testid="ge-gr-input-gr-2"]')!;
    const selectInside = new Event("selectstart", { bubbles: true, cancelable: true });
    inputEl.dispatchEvent(selectInside);
    expect(selectInside.defaultPrevented).toBe(false);

    // Verify beforeunload navigation guard prevents closing without confirmation
    const beforeUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(true);

    // 2) Window blur -> triggers blocking overlay + Strike 2/3
    now += 2000;
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(host.querySelector('[data-testid="exam-lockdown-overlay"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="lockdown-violation-counter"]')?.textContent).toContain("Violation 2/3");

    // 3) DevTools F12 shortcut -> Strike 3/3 -> auto-submits exam & posts autoSubmitted=true!
    now += 2000;
    apiMocks.post.mockImplementation(async (url: string) => {
      if (url === "/general-english/evaluate-exam") {
        return {
          examTitle: DEFAULT_GENERAL_ENGLISH_EXAM.title,
          totalScore: 0,
          maxScore: 7,
          percentage: 0,
          cefrLevel: "A1",
          violationsCount: 3,
          ieltsReadiness: {
            ready: false,
            verdictCode: "build_foundation",
            label: "Build General English Foundation",
            weakestPart: "grammar",
            summary: "Auto-submitted.",
          },
          parts: {
            grammar: { score: 0, maxScore: 3, accuracy: 0, items: [] },
            reading: { score: 0, maxScore: 2, accuracy: 0, items: [] },
            writing: { score: 0, maxScore: 2, accuracy: 0, items: [] },
          },
        };
      }
      return { recorded: true, teacherNotified: true };
    });

    const f12 = new KeyboardEvent("keydown", { key: "F12", bubbles: true, cancelable: true });
    await act(async () => {
      window.dispatchEvent(f12);
    });
    expect(f12.defaultPrevented).toBe(true);

    expect(apiMocks.post).toHaveBeenCalledWith(
      "/general-english/violation",
      expect.objectContaining({
        examId: "ge-strict-1",
        event: "devtools_attempt",
        count: 3,
        maxViolations: 3,
        autoSubmitted: true,
      }),
      { keepalive: true },
    );
    expect(host.querySelector('[data-testid="ge-exam-results"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="ge-auto-submitted-banner"]')).not.toBeNull();

    nowSpy.mockRestore();
    delete (document.documentElement as unknown as Record<string, unknown>).requestFullscreen;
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

describe("GeneralEnglishExamRunner — User-Scoped Autosave Draft, 502 Persistence & Retry Submit", () => {
  it("persists answers by examId+userId, keeps draft on 502, shows Retry Submit, and clears draft only after 200", async () => {
    const studentSpec = {
      ...DEFAULT_GENERAL_ENGLISH_EXAM,
      parts: {
        grammar: DEFAULT_GENERAL_ENGLISH_EXAM.parts.grammar.map(({ correctAnswers: _c, explanation: _e, ...rest }) => rest),
        reading: {
          ...DEFAULT_GENERAL_ENGLISH_EXAM.parts.reading,
          questions: DEFAULT_GENERAL_ENGLISH_EXAM.parts.reading.questions.map(
            ({ correctAnswers: _c, explanation: _e, ...rest }) => rest,
          ),
        },
        writing: DEFAULT_GENERAL_ENGLISH_EXAM.parts.writing.map(({ referenceAnswers: _r, ...rest }) => rest),
      },
    };

    const storageKey = "bw_exam_draft_v1:ge:exam-502:student-42";
    apiMocks.post.mockRejectedValueOnce(new Error("Server error (502)"));

    await act(async () => {
      root.render(
        React.createElement(GeneralEnglishExamRunner, {
          examId: "exam-502",
          userId: "student-42",
          examSpec: studentSpec,
          autoStart: true,
        }),
      );
    });

    const gr1Choice = host.querySelector<HTMLButtonElement>('[data-testid="ge-gr-opt-gr-1-B"]')!;
    await act(async () => gr1Choice.click());

    const rawBeforeSubmit = localStorage.getItem(storageKey);
    expect(rawBeforeSubmit).not.toBeNull();
    expect(JSON.parse(rawBeforeSubmit!).answers["gr-1"]).toBe("has lived");

    // Submit fails with 502 -> draft MUST remain intact & Retry Submit banner MUST appear
    const submitBtn = host.querySelector<HTMLButtonElement>('[data-testid="ge-submit-exam-btn"]')!;
    await act(async () => submitBtn.click());

    expect(localStorage.getItem(storageKey)).not.toBeNull();
    expect(host.querySelector('[data-testid="ge-submit-error-banner"]')?.textContent).toContain("502");
    expect(host.querySelector('[data-testid="ge-exam-results"]')).toBeNull();

    // Retry Submit succeeds with 200 -> clears draft and shows results
    apiMocks.post.mockResolvedValueOnce({
      examTitle: studentSpec.title,
      totalScore: 1,
      maxScore: 7,
      percentage: 14,
      cefrLevel: "A1",
      violationsCount: 0,
      ieltsReadiness: {
        ready: false,
        verdictCode: "build_foundation",
        label: "Build General English Foundation",
        weakestPart: "reading",
        summary: "Keep practicing.",
      },
      parts: {
        grammar: { score: 1, maxScore: 3, accuracy: 33, items: [] },
        reading: { score: 0, maxScore: 2, accuracy: 0, items: [] },
        writing: { score: 0, maxScore: 2, accuracy: 0, items: [] },
      },
    });

    const retryBtn = host.querySelector<HTMLButtonElement>('[data-testid="ge-retry-submit-btn"]')!;
    await act(async () => retryBtn.click());

    expect(localStorage.getItem(storageKey)).toBeNull();
    expect(host.querySelector('[data-testid="ge-exam-results"]')).not.toBeNull();
  });

  it("restores saved answers from localStorage on remount/reload and shows restored banner", async () => {
    const storageKey = "bw_exam_draft_v1:ge:exam-restore:student-7";
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        version: 1,
        key: "ge:exam-restore:student-7",
        answers: { "gr-2": "have" },
        position: { partId: "grammar" },
        pendingSync: true,
        updatedAt: Date.now(),
      }),
    );

    await act(async () => {
      root.render(
        React.createElement(GeneralEnglishExamRunner, {
          examId: "exam-restore",
          userId: "student-7",
          examSpec: DEFAULT_GENERAL_ENGLISH_EXAM,
          autoStart: true,
        }),
      );
    });

    expect(host.querySelector('[data-testid="ge-draft-restored-banner"]')).not.toBeNull();
    const gr2Input = host.querySelector<HTMLInputElement>('[data-testid="ge-gr-input-gr-2"]')!;
    expect(gr2Input.value).toBe("have");
  });
});
