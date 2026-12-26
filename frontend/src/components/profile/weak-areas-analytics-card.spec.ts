// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: Record<string, unknown>) => {
    const node = ns.split(".").reduce<Record<string, unknown> | undefined>(
      (tree, part) => (tree && typeof tree === "object" ? (tree[part] as Record<string, unknown>) : undefined),
      en as unknown as Record<string, unknown>,
    );
    const resolved = key.split(".").reduce<unknown>(
      (tree, part) => (tree && typeof tree === "object" ? (tree as Record<string, unknown>)[part] : undefined),
      node,
    );
    const template = typeof resolved === "string" ? resolved : key;
    return template.replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? ""));
  },
}));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) =>
    React.createElement("a", { href, ...rest }, children),
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  WeakAreasAnalyticsCard,
  type StudentExamAnalytics,
} from "./weak-areas-analytics-card";

let host: HTMLDivElement;
let root: Root;

function renderWithQuery(node: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return React.createElement(QueryClientProvider, { client }, node);
}

const SAMPLE_ANALYTICS: StudentExamAnalytics = {
  totalAnswered: 24,
  correctCount: 14,
  overallAccuracy: 58,
  analyzedAttempts: 3,
  weakestAreas: [
    {
      key: "true_false_notgiven",
      label: "TFNG",
      skill: "reading",
      totalAnswered: 8,
      correctCount: 2,
      incorrectCount: 6,
      accuracy: 25,
      latestAttemptId: "att-ielts-1",
      latestExamId: "exam-ielts-1",
      latestExamTitle: "IELTS Academic Mock 4",
      reviewUrl: "/mock/attempt/att-ielts-1?review=mistakes",
      retryUrl: "/mock/exam-ielts-1",
    },
    {
      key: "translation",
      label: "Translation",
      skill: "writing",
      totalAnswered: 6,
      correctCount: 2,
      incorrectCount: 4,
      accuracy: 33,
      latestAttemptId: "att-entry-1",
      latestExamId: "exam-entry-1",
      latestExamTitle: "IELTS Entry Exam",
      reviewUrl: "/mock/general-english/exam-entry-1",
      retryUrl: "/mock/general-english/exam-entry-1",
    },
    {
      key: "sat_math",
      label: "SAT Math",
      skill: "math",
      totalAnswered: 10,
      correctCount: 6,
      incorrectCount: 4,
      accuracy: 60,
      latestAttemptId: "att-sat-1",
      latestExamId: "exam-sat-1",
      latestExamTitle: "Digital SAT #1",
      reviewUrl: "/mock/attempt/att-sat-1?review=mistakes",
      retryUrl: "/mock/exam-sat-1",
    },
  ],
  allAreas: [],
};

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
});

describe("WeakAreasAnalyticsCard on /results", () => {
  it("renders top 3 weakest areas with accuracy bars and 1-click Review / Retry Mistakes CTAs", async () => {
    await act(async () => {
      root.render(renderWithQuery(React.createElement(WeakAreasAnalyticsCard, { data: SAMPLE_ANALYTICS })));
    });

    const card = host.querySelector('[data-testid="weak-areas-analytics-card"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("Weakest Areas & Next Step");
    expect(card?.textContent).toContain("Overall accuracy: 58%");
    expect(card?.textContent).toContain("3 completed exams");

    const items = host.querySelectorAll('[data-testid^="weak-area-item-"]');
    expect(items.length).toBe(3);

    // Check accuracy badges and progress bars
    expect(host.querySelector('[data-testid="weak-area-accuracy-true_false_notgiven"]')?.textContent).toBe("25%");
    expect(host.querySelector('[data-testid="weak-area-accuracy-translation"]')?.textContent).toBe("33%");
    expect(host.querySelector('[data-testid="weak-area-accuracy-sat_math"]')?.textContent).toBe("60%");

    const bars = host.querySelectorAll('[role="progressbar"]');
    expect(bars.length).toBe(3);
    expect(bars[0].getAttribute("aria-valuenow")).toBe("25");
    expect(bars[1].getAttribute("aria-valuenow")).toBe("33");
    expect(bars[2].getAttribute("aria-valuenow")).toBe("60");

    // Check 1-click Review / Retry Mistakes links
    const tfngLink = host.querySelector<HTMLAnchorElement>('[data-testid="weak-area-review-true_false_notgiven"]');
    expect(tfngLink?.getAttribute("href")).toBe("/mock/attempt/att-ielts-1?review=mistakes");
    expect(tfngLink?.textContent).toContain("Review / Retry Mistakes");

    const translationLink = host.querySelector<HTMLAnchorElement>('[data-testid="weak-area-review-translation"]');
    expect(translationLink?.getAttribute("href")).toBe("/mock/general-english/exam-entry-1");
  });

  it("renders clean empty state on /results when no completed attempts exist yet", async () => {
    await act(async () => {
      root.render(
        renderWithQuery(
          React.createElement(WeakAreasAnalyticsCard, {
            data: {
              totalAnswered: 0,
              correctCount: 0,
              overallAccuracy: 0,
              analyzedAttempts: 0,
              weakestAreas: [],
              allAreas: [],
            },
          }),
        ),
      );
    });

    const empty = host.querySelector('[data-testid="weak-areas-analytics-empty"]');
    expect(empty).not.toBeNull();
    expect(empty?.textContent).toContain("No mistake analytics yet");
    expect(empty?.querySelector('a[href="/mock"]')?.textContent).toContain("Start an Exam");
  });

  it("hides itself cleanly in compact dashboard mode when empty", async () => {
    await act(async () => {
      root.render(
        renderWithQuery(
          React.createElement(WeakAreasAnalyticsCard, {
            compact: true,
            data: {
              totalAnswered: 0,
              correctCount: 0,
              overallAccuracy: 0,
              analyzedAttempts: 0,
              weakestAreas: [],
              allAreas: [],
            },
          }),
        ),
      );
    });

    expect(host.innerHTML).toBe("");
  });
});
