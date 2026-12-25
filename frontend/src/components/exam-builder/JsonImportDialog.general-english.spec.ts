// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

const apiMocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
  api: apiMocks,
  ApiError: class ApiError extends Error {
    status: number;
    code: string;
    constructor(message: string, status = 400, code = "ERROR") {
      super(message);
      this.status = status;
      this.code = code;
    }
  },
}));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href, ...props }: React.ComponentProps<"a"> & { href: string }) =>
    React.createElement("a", { href, ...props }, children),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/hooks/use-mock", () => ({
  useValidateExamImport: () => ({ mutate: vi.fn(), isPending: false }),
  useStageImportMedia: () => ({ mutate: vi.fn(), isPending: false }),
  useCommitExamImport: () => ({ mutate: vi.fn(), isPending: false }),
  useImportStatus: () => ({ data: null }),
  useMockExams: () => ({ data: [], isLoading: false }),
}));

const translators = new Map<string, (key: string, values?: Record<string, string | number>) => string>();
vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => {
    let fn = translators.get(namespace);
    if (!fn) {
      const source = namespace === "examBuilder" ? en.examBuilder : en.common;
      fn = (key: string, values?: Record<string, string | number>) => {
        const val = (source as Record<string, unknown>)[key] ?? key;
        return typeof val === "string" && values
          ? val.replace(/\{(\w+)\}/g, (_, k: string) => String(values[k] ?? `{${k}}`))
          : String(val);
      };
      translators.set(namespace, fn);
    }
    return fn;
  },
}));

import { JsonImportDialog } from "./JsonImportDialog";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("JsonImportDialog — General English track in /exam-builder", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    apiMocks.get.mockReset();
    apiMocks.post.mockReset();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
  });

  it("renders General English as the 4th track tab, loads its template, validates, and imports via /general-english/import", async () => {
    apiMocks.post.mockImplementation(async (url: string) => {
      if (url === "/general-english/validate") {
        return {
          checksum: "ge-chk-1",
          issues: [],
          counts: { sections: 3, skills: 3, groups: 3, questions: 7, media: 0 },
          canImport: true,
          canPublish: true,
          sanitizerNotes: [],
          truncated: false,
          totalIssues: 0,
        };
      }
      if (url === "/general-english/import") {
        return {
          id: "ge-exam-99",
          title: "General English Diagnostic Exam (A1–C1)",
          isPublished: true,
          counts: { grammar: 3, reading: 2, writing: 2, total: 7 },
        };
      }
      return {};
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(JsonImportDialog, { open: true, onClose: vi.fn() }),
        ),
      );
    });

    // All 4 tracks exist side by side
    const geTab = document.querySelector<HTMLButtonElement>('[data-testid="import-family-general_english"]');
    expect(geTab).not.toBeNull();
    expect(geTab?.textContent).toContain("General English");
    expect(document.querySelector('[data-testid="import-family-ielts"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="import-family-multilevel"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="import-family-sat"]')).not.toBeNull();

    // Select General English track -> sub-options (Full Test, Grammar, Reading, Writing / Translation) appear
    await act(async () => geTab!.click());
    expect(document.querySelector('[data-testid="import-skill-full"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="import-skill-grammar"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="import-skill-reading"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="import-skill-writing"]')).not.toBeNull();

    // Load template -> populates textarea with valid general-english-1.0 JSON
    const loadBtn = Array.from(document.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Load template"),
    )!;
    await act(async () => loadBtn.click());
    const textarea = document.querySelector<HTMLTextAreaElement>("#json-input")!;
    expect(textarea.value).toContain('"schemaVersion": "general-english-1.0"');

    // Check import -> calls POST /general-english/validate and shows Ready to import
    const checkBtn = document.querySelector<HTMLButtonElement>('[data-testid="json-check-import-btn"]')!;
    await act(async () => checkBtn.click());
    expect(apiMocks.post).toHaveBeenCalledWith(
      "/general-english/validate",
      expect.objectContaining({
        package: expect.objectContaining({ schemaVersion: "general-english-1.0" }),
      }),
    );

    // Import & publish -> calls POST /general-english/import
    const commitBtn = document.querySelector<HTMLButtonElement>('[data-testid="json-commit-import-btn"]')!;
    expect(commitBtn).not.toBeNull();
    await act(async () => commitBtn.click());
    expect(apiMocks.post).toHaveBeenCalledWith(
      "/general-english/import",
      expect.objectContaining({
        schemaVersion: "general-english-1.0",
        publish: true,
      }),
    );
  });
});
