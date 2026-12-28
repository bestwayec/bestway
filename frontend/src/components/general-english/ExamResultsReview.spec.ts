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
  post: vi.fn().mockResolvedValue({ recorded: true }),
}));

vi.mock("@/lib/api-client", () => ({
  api: apiMocks,
  ApiError: class ApiError extends Error {},
  getAttemptSignature: () => "sig",
  PROCTOR_LOCKED_EVENT: "bw-proctor-locked",
}));

import {
  ExamResultsReview,
  computeGrammarTopicBreakdown,
  parsePromptPrefixes,
  sanitizeReviewExplanation,
  type ReviewItemViewModel,
} from "./ExamResultsReview";
import { GeneralEnglishExamRunner } from "./GeneralEnglishExamRunner";
import { EntryExamRunner } from "./EntryExamRunner";
import type { EntryExamSpec } from "@/lib/entry-exam";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PARTS = [
  { key: "grammar", label: "Part 1: Grammar" },
  { key: "reading", label: "Part 2: Reading" },
  { key: "writing", label: "Part 3: Translation AI Review" },
];

function makeSampleItems(): ReviewItemViewModel[] {
  return [
    // C1. Tenses: 1/1 -> 100% (green >= 80%)
    {
      id: "gr-c1-1",
      number: 1,
      partKey: "grammar",
      partLabel: "Part 1: Grammar",
      badgeText: "GAP FILL",
      prompt: "[C1. Tenses] She ____ (work) here since 2021.",
      userAnswer: "has worked",
      modelAnswer: "has worked",
      acceptedAnswers: ["has worked", "has been working"],
      status: "correct",
      explanation: "Present perfect fits 'since 2021'.",
    },
    // C2. Articles: 1/2 -> 50% (amber 50-79%)
    {
      id: "gr-c2-1",
      number: 2,
      partKey: "grammar",
      partLabel: "Part 1: Grammar",
      badgeText: "MCQ",
      prompt: "[C2. Articles] He is ____ honest teacher.",
      userAnswer: "an",
      modelAnswer: "an",
      status: "correct",
    },
    {
      id: "gr-c2-2",
      number: 3,
      partKey: "grammar",
      partLabel: "Part 1: Grammar",
      badgeText: "GAP FILL",
      prompt: "[C2. Articles] She bought ____ umbrella yesterday.",
      userAnswer: "a",
      modelAnswer: "an",
      acceptedAnswers: ["an", "one"],
      status: "incorrect",
      explanation: "Use 'an' before a vowel sound.",
    },
    // C5. Conditionals: 0/2 -> 0% (red < 50%)
    {
      id: "gr-c5-1",
      number: 4,
      partKey: "grammar",
      partLabel: "Part 1: Grammar",
      badgeText: "GAP FILL",
      prompt: "[C5. Conditionals] If I ____ (know) earlier, I would have helped.",
      userAnswer: "knew",
      modelAnswer: "had known",
      acceptedAnswers: ["had known", "'d known"],
      status: "incorrect",
      explanation: "Third conditional requires past perfect in the if-clause.",
    },
    {
      id: "gr-c5-2",
      number: 5,
      partKey: "grammar",
      partLabel: "Part 1: Grammar",
      badgeText: "GAP FILL",
      prompt: "[C5. Conditionals] Unless it ____ (rain), we will walk.",
      userAnswer: "",
      modelAnswer: "rains",
      status: "incorrect",
      explanation: "No answer entered. The correct form here is 'rains'.",
    },
    // Reading item (wrong)
    {
      id: "rd-1",
      number: 6,
      partKey: "reading",
      partLabel: "Part 2: Reading",
      badgeText: "TFNG",
      prompt: "The passage claims solar power replaced all coal by 2020.",
      userAnswer: "TRUE",
      modelAnswer: "FALSE",
      status: "incorrect",
      explanation: "Paragraph 2 says coal still accounts for 30%.",
    },
    // Translation Task 1 — blank (should be Unanswered with suppressed duplicate feedback)
    {
      id: "tr-1",
      number: 7,
      partKey: "writing",
      partLabel: "Part 3: Translation AI Review",
      badgeText: "UZ → EN",
      prompt: "[Task 1 — 1] Grafik 2010 yildan beri o'sishni ko'rsatadi.",
      userAnswer: "",
      modelAnswer: "The chart shows growth since 2010.",
      status: "incorrect",
      explanation: "No translation entered. Model answer: 'The chart shows growth since 2010.'.",
      isTranslation: true,
    },
    // Translation Task 2 — partial (should strip duplicate Model answer tail)
    {
      id: "tr-2",
      number: 8,
      partKey: "writing",
      partLabel: "Part 3: Translation AI Review",
      badgeText: "UZ → EN",
      prompt: "[Task 2 — 12] Ta'lim jamiyat taraqqiyotida muhim rol o'ynaydi.",
      userAnswer: "Education play big role in society.",
      modelAnswer: "Education plays a crucial role in the development of society.",
      status: "partial",
      explanation: "Subject-verb agreement missing ('plays'). Model answer: 'Education plays a crucial role in the development of society.'.",
      isTranslation: true,
    },
  ];
}

describe("ExamResultsReview — Terminology, Unanswered State, Topic Breakdown & Clean Cards", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    activeLocale.current = "en";
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("parses [C1..C8] and [Task 1/2 — N] prefixes and sanitizes duplicate feedback", () => {
    expect(parsePromptPrefixes("[C5. Conditionals] If I had known...")).toEqual({
      cleanText: "If I had known...",
      topicTag: "C5. Conditionals",
      taskTag: undefined,
    });
    expect(parsePromptPrefixes("[Task 2 — 12] Ta'lim muhim.")).toEqual({
      cleanText: "Ta'lim muhim.",
      topicTag: undefined,
      taskTag: "Task 2",
    });

    expect(
      sanitizeReviewExplanation(
        "No translation entered. Model answer: 'Hello world.'.",
        "Hello world.",
        true,
      ),
    ).toBe("");
    expect(
      sanitizeReviewExplanation(
        "Check verb tense. Model answer: 'Hello world.'.",
        "Hello world.",
        false,
      ),
    ).toBe("Check verb tense.");

    const breakdown = computeGrammarTopicBreakdown(makeSampleItems());
    expect(breakdown).toEqual([
      { key: "c1", order: 1, label: "C1. Tenses", correct: 1, total: 1, percent: 100 },
      { key: "c2", order: 2, label: "C2. Articles", correct: 1, total: 2, percent: 50 },
      { key: "c5", order: 5, label: "C5. Conditionals", correct: 0, total: 2, percent: 0 },
    ]);
  });

  it("defaults to Incorrect when wrong items exist, renders Correct answer vs Model translation, accepted answers, Unanswered badges, stripped prefix badges, and clickable C1–C8 breakdown", async () => {
    await act(async () => {
      root.render(
        React.createElement(ExamResultsReview, {
          items: makeSampleItems(),
          parts: PARTS,
          testIdPrefix: "ge",
        }),
      );
    });

    // Default filter is "Incorrect" because wrong/partial answers exist
    expect(
      host.querySelector('[data-testid="ge-results-filter-incorrect"]')?.getAttribute("aria-selected"),
    ).toBe("true");
    // Unanswered pill is shown with count (2: gr-c5-2 & tr-1)
    expect(host.querySelector('[data-testid="ge-results-filter-unanswered"]')?.textContent).toContain("2");

    // Grammar & Reading cards show "Correct answer" (NEVER "Model answer") + multiple accepted answers
    const c5Wrong = host.querySelector('[data-testid="ge-review-item-gr-c5-1"]')!;
    expect(c5Wrong).not.toBeNull();
    expect(c5Wrong.textContent).not.toContain("[C5. Conditionals]");
    expect(host.querySelector('[data-testid="ge-review-topic-gr-c5-1"]')?.textContent).toBe("C5. Conditionals");
    const c5Target = host.querySelector('[data-testid="ge-review-target-gr-c5-1"]')!;
    expect(c5Target.textContent).toContain("Correct answer");
    expect(c5Target.textContent).not.toContain("Model answer");
    expect(c5Target.textContent).toContain("had known / 'd known");

    const rdCard = host.querySelector('[data-testid="ge-review-target-rd-1"]')!;
    expect(rdCard.textContent).toContain("Correct answer");
    expect(rdCard.textContent).not.toContain("Model answer");

    // Translation card shows "Model translation", Task 2 badge without raw "[Task 2 — 12]", and deduplicated feedback
    const tr2Card = host.querySelector('[data-testid="ge-review-item-tr-2"]')!;
    expect(tr2Card.textContent).not.toContain("[Task 2 — 12]");
    expect(host.querySelector('[data-testid="ge-review-task-tr-2"]')?.textContent).toBe("Task 2");
    expect(host.querySelector('[data-testid="ge-review-target-tr-2"]')?.textContent).toContain("Model translation");
    const tr2Expl = host.querySelector('[data-testid="ge-review-explanation-tr-2"]')!;
    expect(tr2Expl.textContent).toContain("Subject-verb agreement missing");
    expect(tr2Expl.textContent).not.toContain("Model answer");

    // Switch to Unanswered tab -> neutral styling, Unanswered badge, zero redundant explanation
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="ge-results-filter-unanswered"]')!.click();
    });
    const tr1Card = host.querySelector('[data-testid="ge-review-item-tr-1"]')!;
    expect(tr1Card).not.toBeNull();
    expect(tr1Card.getAttribute("data-status")).toBe("unanswered");
    expect(tr1Card.className).not.toContain("border-danger-border");
    expect(host.querySelector('[data-testid="ge-review-status-tr-1"]')?.textContent).toContain("Unanswered");
    expect(host.querySelector('[data-testid="ge-review-task-tr-1"]')?.textContent).toBe("Task 1");
    expect(host.querySelector('[data-testid="ge-review-explanation-tr-1"]')).toBeNull();

    // Grammar Topic Accuracy Breakdown displays color-coded bars and filters on click
    const breakdown = host.querySelector('[data-testid="ge-topic-breakdown"]')!;
    expect(breakdown).not.toBeNull();
    expect(host.querySelector('[data-testid="ge-topic-bar-c1"]')?.className).toContain("bg-success");
    expect(host.querySelector('[data-testid="ge-topic-bar-c2"]')?.className).toContain("bg-warning");
    expect(host.querySelector('[data-testid="ge-topic-bar-c5"]')?.className).toContain("bg-danger");

    // Clicking C5. Conditionals filters review list to C5 items only
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="ge-topic-card-c5"]')!.click();
    });
    expect(host.querySelector('[data-testid="ge-review-item-gr-c5-2"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="ge-review-item-rd-1"]')).toBeNull();
    expect(host.querySelector('[data-testid="ge-topic-clear"]')).not.toBeNull();
  });

  it("renders Uzbek terminology (To‘g‘ri javob, Namunaviy tarjima, Javob berilmagan) and defaults to Unanswered when only blank answers exist", async () => {
    activeLocale.current = "uz";
    const blankOnlyItems: ReviewItemViewModel[] = [
      {
        id: "gr-blank",
        number: 1,
        partKey: "grammar",
        partLabel: "1-qism: Grammatika",
        prompt: "[C1. Tenses] He ____ to school.",
        userAnswer: "",
        modelAnswer: "goes",
        status: "unanswered",
      },
      {
        id: "tr-blank",
        number: 2,
        partKey: "writing",
        partLabel: "3-qism: Tarjima AI tahlili",
        prompt: "[Task 1 — 1] Men talabaman.",
        userAnswer: "",
        modelAnswer: "I am a student.",
        status: "unanswered",
        isTranslation: true,
      },
    ];

    await act(async () => {
      root.render(
        React.createElement(ExamResultsReview, {
          items: blankOnlyItems,
          parts: PARTS,
          testIdPrefix: "ge",
        }),
      );
    });

    expect(
      host.querySelector('[data-testid="ge-results-filter-unanswered"]')?.getAttribute("aria-selected"),
    ).toBe("true");
    expect(host.querySelector('[data-testid="ge-review-status-gr-blank"]')?.textContent).toContain("Javob berilmagan");
    expect(host.querySelector('[data-testid="ge-review-target-gr-blank"]')?.textContent).toContain("To‘g‘ri javob");
    expect(host.querySelector('[data-testid="ge-review-target-tr-blank"]')?.textContent).toContain("Namunaviy tarjima");
  });

  it("renders the auto-submit violation alert banner cleanly without stray green highlight classes on 'reached.'", async () => {
    await act(async () => {
      root.render(
        React.createElement(GeneralEnglishExamRunner, {
          autoStart: true,
          maxViolations: 1,
          disableRemoteEval: true,
        }),
      );
    });

    const shell = host.querySelector<HTMLElement>('[data-testid="ge-proctored-exam"]')!;
    await act(async () => {
      shell.dispatchEvent(new Event("paste", { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const banner = host.querySelector<HTMLElement>('[data-testid="ge-auto-submitted-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain("reached.");
    expect(banner?.className).toContain("select-none");
    expect(banner?.className).toContain("selection:bg-danger/15");
    expect(banner?.className).not.toContain("bg-brand");
    expect(banner?.className).not.toContain("bg-success");
    expect(banner?.querySelector("mark")).toBeNull();
  });

  it("renders gradedBy badges (AI/Fallback), Partial · 85% pill, fallback banner, appeal submit -> pending, teacher override change, and finalized PDF link", async () => {
    const onAppeal = vi.fn().mockResolvedValue(undefined);
    const items: ReviewItemViewModel[] = [
      {
        id: "wr-ai",
        number: 1,
        partKey: "writing",
        partLabel: "Part 3: Translation AI Review",
        badgeText: "UZ → EN",
        prompt: "Men kitob o'qiyman.",
        userAnswer: "I am reading book.",
        modelAnswer: "I read books.",
        status: "partial",
        scorePercent: 85,
        gradedBy: "ai",
        explanation: "Missing article.",
        isTranslation: true,
      },
      {
        id: "wr-fb",
        number: 2,
        partKey: "writing",
        partLabel: "Part 3: Translation AI Review",
        badgeText: "UZ → EN",
        prompt: "2015-yilda savdo 20% oshdi.",
        userAnswer: "Sales rose 20% in 2015.",
        modelAnswer: "In 2015, sales increased by 20%.",
        status: "incorrect",
        scorePercent: 30,
        gradedBy: "fallback",
        isTranslation: true,
      },
      {
        id: "wr-teacher",
        number: 3,
        partKey: "writing",
        partLabel: "Part 3: Translation AI Review",
        badgeText: "UZ → EN",
        prompt: "Ta'lim juda muhim.",
        userAnswer: "Education is very important.",
        modelAnswer: "Education is paramount.",
        status: "correct",
        gradedBy: "teacher",
        score: 1,
        originalScore: 0.5,
        appealStatus: "accepted",
        teacherComment: "Natural and accurate.",
        isTranslation: true,
      },
    ];

    await act(async () => {
      root.render(
        React.createElement(ExamResultsReview, {
          items,
          parts: PARTS,
          testIdPrefix: "ge",
          onAppeal,
        }),
      );
    });

    // Fallback banner + gradedBy badges + Partial · 85%
    expect(host.querySelector('[data-testid="ge-fallback-banner"]')?.textContent).toContain("1");
    expect(host.querySelector('[data-testid="ge-review-gradedby-wr-ai"]')?.textContent).toBe("AI");
    expect(host.querySelector('[data-testid="ge-review-gradedby-wr-fb"]')?.textContent).toBe("Fallback");
    expect(host.querySelector('[data-testid="ge-review-pill-text-wr-ai"]')?.textContent).toBe("Partial · 85%");

    // Open appeal form on fallback item, submit, verify callback & Appeal pending badge
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="ge-appeal-open-wr-fb"]')!.click();
    });
    const noteInput = host.querySelector<HTMLTextAreaElement>('[data-testid="ge-appeal-note-wr-fb"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(noteInput, "Meaning and year match exactly.");
      noteInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="ge-appeal-submit-wr-fb"]')!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onAppeal).toHaveBeenCalledWith("wr-fb", "Meaning and year match exactly.", "writing");
    expect(host.querySelector('[data-testid="ge-appeal-status-wr-fb"]')?.textContent).toBe("Appeal pending");

    // Switch to All tab to inspect teacher override item
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="ge-results-filter-all"]')!.click();
    });
    expect(host.querySelector('[data-testid="ge-review-gradedby-wr-teacher"]')?.textContent).toBe("Reviewed by teacher");
    expect(host.querySelector('[data-testid="ge-appeal-status-wr-teacher"]')?.textContent).toBe("Appeal accepted");
    const teacherBox = host.querySelector('[data-testid="ge-teacher-review-wr-teacher"]')!;
    expect(teacherBox.textContent).toContain("50% → 100%");
    expect(teacherBox.textContent).toContain("Natural and accurate.");

    // Finalized mode hides appeal button and renders Download PDF link
    await act(async () => {
      root.render(
        React.createElement(ExamResultsReview, {
          items: [items[1]],
          parts: PARTS,
          testIdPrefix: "ge",
          finalized: true,
          pdfUrl: "/api/backend/exams/ex-1/attempts/att-1/export?format=pdf",
          onAppeal,
        }),
      );
    });
    expect(host.querySelector('[data-testid="ge-finalized-note"]')?.textContent).toContain("finalized");
    expect(host.querySelector('[data-testid="ge-download-pdf"]')?.getAttribute("href")).toBe(
      "/api/backend/exams/ex-1/attempts/att-1/export?format=pdf",
    );
    expect(host.querySelector('[data-testid="ge-appeal-open-wr-fb"]')).toBeNull();
  });

  it("wires GeneralEnglishExamRunner onAppeal to POST /exams/:examId/attempts/:attemptId/appeals and shows finalized pdfUrl", async () => {
    apiMocks.post.mockReset();
    apiMocks.post.mockImplementation(async (url: string) => {
      if (url === "/general-english/evaluate-exam") {
        return {
          attemptId: "att-ge-9",
          examId: "exam-ge-9",
          reviewStatus: "auto_graded",
          examTitle: "GE Diagnostic",
          totalScore: 1,
          maxScore: 2,
          percentage: 50,
          cefrLevel: "B1",
          ieltsReadiness: {
            ready: false,
            verdictCode: "build_foundation",
            label: "Build Foundation",
            weakestPart: "writing",
            summary: "Keep practicing.",
          },
          violationsCount: 0,
          fallbackItemCount: 1,
          usedFallback: true,
          parts: {
            grammar: { score: 1, maxScore: 1, accuracy: 100, items: [] },
            reading: { score: 0, maxScore: 0, accuracy: 0, items: [] },
            writing: {
              score: 0.85,
              maxScore: 1,
              accuracy: 85,
              items: [
                {
                  id: "w-1",
                  direction: "uz_to_en",
                  sourceText: "Salom dunyo",
                  userAnswer: "Hi world",
                  correctAnswer: "Hello world.",
                  isCorrect: false,
                  status: "partial",
                  score: 0.85,
                  scorePercent: 85,
                  maxScore: 1,
                  explanation: "Close.",
                  source: "deterministic",
                  gradedBy: "fallback",
                },
              ],
            },
          },
        };
      }
      if (url === "/exams/exam-ge-9/attempts/att-ge-9/appeals") {
        return {
          attemptId: "att-ge-9",
          examId: "exam-ge-9",
          reviewStatus: "appeal_pending",
          pendingAppealsCount: 1,
          parts: {
            grammar: { score: 1, maxScore: 1, accuracy: 100, items: [] },
            reading: { score: 0, maxScore: 0, accuracy: 0, items: [] },
            writing: {
              score: 0.85,
              maxScore: 1,
              accuracy: 85,
              items: [
                {
                  id: "w-1",
                  direction: "uz_to_en",
                  sourceText: "Salom dunyo",
                  userAnswer: "Hi world",
                  correctAnswer: "Hello world.",
                  isCorrect: false,
                  status: "partial",
                  score: 0.85,
                  scorePercent: 85,
                  maxScore: 1,
                  explanation: "Close.",
                  source: "deterministic",
                  gradedBy: "fallback",
                  appealStatus: "pending",
                  appealNote: "Natural greeting",
                },
              ],
            },
          },
        };
      }
      return { recorded: true };
    });

    await act(async () => {
      root.render(
        React.createElement(GeneralEnglishExamRunner, {
          examId: "exam-ge-9",
          autoStart: true,
          previewMode: true,
        }),
      );
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="ge-submit-exam-btn"]')!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(host.querySelector('[data-testid="ge-review-pill-text-w-1"]')?.textContent).toBe("Partial · 85%");
    expect(host.querySelector('[data-testid="ge-review-gradedby-w-1"]')?.textContent).toBe("Fallback");

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="ge-appeal-open-w-1"]')!.click();
    });
    const noteEl = host.querySelector<HTMLTextAreaElement>('[data-testid="ge-appeal-note-w-1"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(noteEl, "Natural greeting");
      noteEl.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="ge-appeal-submit-w-1"]')!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(apiMocks.post).toHaveBeenCalledWith(
      "/exams/exam-ge-9/attempts/att-ge-9/appeals",
      { itemId: "w-1", note: "Natural greeting", part: "writing" },
    );
    expect(host.querySelector('[data-testid="ge-appeal-status-w-1"]')?.textContent).toBe("Appeal pending");
  });

  it("wires EntryExamRunner finalized state, pdfUrl, and normalized teacher score change", async () => {
    const minimalSpec: EntryExamSpec = {
      schemaVersion: "entry-exam-1.0",
      examSubtype: "ielts_entry_exam",
      title: "Entry Check",
      description: "Test",
      targetLevel: "B1",
      durationMinutes: 30,
      passingScorePercent: 70,
      strictProctoring: false,
      parts: {
        partA: [
          { id: "pa-1", part: "partA", direction: "uz_to_en", maxScore: 2, sourceText: "Salom" },
        ],
        partB: [],
        partC: [],
        partD: { title: "Read", passage: "Short reading passage text.", questions: [] },
      },
    };
    apiMocks.post.mockReset();
    apiMocks.post.mockResolvedValue({
      attemptId: "att-ent-5",
      examId: "exam-ent-5",
      examTitle: "Entry Check",
      status: "completed",
      gradingStatus: "COMPLETED",
      reviewStatus: "finalized",
      passingScorePercent: 70,
      partAScore: 2,
      partAMax: 2,
      partBScore: 0,
      partBMax: 0,
      partCScore: 0,
      partCMax: 0,
      partDScore: 0,
      partDMax: 0,
      totalScore: 2,
      maxScore: 2,
      percent: 100,
      passed: true,
      violationsCount: 0,
      parts: {
        partA: {
          score: 2,
          maxScore: 2,
          items: [
            {
              id: "pa-1",
              part: "partA",
              sourceText: "Salom",
              userAnswer: "Hello",
              score: 2,
              maxScore: 2,
              verdict: "correct",
              modelTranslation: "Hello.",
              feedback: "Good",
              errorHighlights: [],
              gradedBy: "teacher",
              originalScore: 1,
              teacherComment: "Full credit given.",
            },
          ],
        },
        partB: { score: 0, maxScore: 0, items: [] },
        partC: { score: 0, maxScore: 0, items: [] },
        partD: { score: 0, maxScore: 0, items: [] },
      },
    });

    await act(async () => {
      root.render(
        React.createElement(EntryExamRunner, {
          spec: minimalSpec,
          examId: "exam-ent-5",
          autoStart: true,
          previewMode: true,
        }),
      );
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="entry-submit-exam-btn"]')!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(host.querySelector('[data-testid="entry-finalized-note"]')?.textContent).toContain("finalized");
    expect(host.querySelector('[data-testid="entry-download-pdf"]')?.getAttribute("href")).toBe(
      "/api/backend/exams/exam-ent-5/attempts/att-ent-5/export?format=pdf",
    );
    expect(host.querySelector('[data-testid="entry-teacher-review-pa-1"]')?.textContent).toContain("50% → 100%");
  });
});
