// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: Record<string, unknown>) => {
    const node = ns.split(".").reduce<any>((tree, part) => tree?.[part], en);
    const resolved = key.split(".").reduce<any>((tree, part) => tree?.[part], node);
    const template = typeof resolved === "string" ? resolved : key;
    return template.replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? ""));
  },
}));

import { SatBluebookRunner } from "./sat-bluebook-runner";
import { DESMOS_SAT_URL } from "./desmos-calculator-drawer";
import type { MockGroup, MockQuestion } from "@/lib/types";

function makeSatMathGroups(count = 22): MockGroup[] {
  const questions: MockQuestion[] = Array.from({ length: count }, (_, idx) => {
    const num = idx + 1;
    if (num === 3) {
      return {
        id: `sat-math-q${num}`,
        number: num,
        displayNumber: num,
        sortOrder: idx,
        type: "math_spr",
        prompt: `If $4x = 2$, what is the value of $x$? (Q${num})`,
        options: [],
        points: 1,
        wordLimit: null,
      };
    }
    return {
      id: `sat-math-q${num}`,
      number: num,
      displayNumber: num,
      sortOrder: idx,
      type: "multiple_choice",
      prompt: `Solve $2x + ${num} = ${num + 8}$`,
      options: ["A. 1", "B. 2", "C. 3", "D. 4"],
      points: 1,
      wordLimit: null,
    };
  });

  return [
    {
      id: "sat-math-m1-g1",
      sortOrder: 0,
      title: "Math — Module 1",
      instructions: null,
      passageText: null,
      contentHtml: null,
      contentLayout: "document",
      hasAudio: false,
      audioUrl: null,
      imageUrl: null,
      partNumber: 1,
      audioDurationSec: null,
      audioPlayLimit: 0,
      questions,
    },
  ];
}

function makeSatRwGroups(): MockGroup[] {
  return [
    {
      id: "sat-rw-g1",
      sortOrder: 0,
      title: "Question 1",
      instructions: null,
      passageText: "Biologists studying alpine meadows found that early snowmelt shifted flowering times by two weeks.",
      contentHtml: null,
      contentLayout: "document",
      hasAudio: false,
      audioUrl: null,
      imageUrl: null,
      partNumber: 1,
      audioDurationSec: null,
      audioPlayLimit: 0,
      questions: [
        {
          id: "sat-rw-q1",
          number: 1,
          displayNumber: 1,
          sortOrder: 0,
          type: "multiple_choice",
          prompt: "Which choice best states the main finding of the study?",
          options: [
            "A linear increase in rainfall",
            "Earlier snowmelt altered flowering schedules",
            "Meadow plants stopped blooming altogether",
            "Pollinators migrated to lower elevations",
          ],
          points: 1,
          wordLimit: null,
        },
      ],
    },
    {
      id: "sat-rw-g2",
      sortOrder: 1,
      title: "Question 2",
      instructions: null,
      passageText: "Archival letters from 1894 reveal that the bridge designer revised the cable tension twice.",
      contentHtml: null,
      contentLayout: "document",
      hasAudio: false,
      audioUrl: null,
      imageUrl: null,
      partNumber: 2,
      audioDurationSec: null,
      audioPlayLimit: 0,
      questions: [
        {
          id: "sat-rw-q2",
          number: 2,
          displayNumber: 2,
          sortOrder: 1,
          type: "multiple_choice",
          prompt: "Which choice most logically completes the text?",
          options: ["A. reinforced the piers", "B. adjusted the cables", "C. halted construction", "D. lowered the roadway"],
          points: 1,
          wordLimit: null,
        },
      ],
    },
  ];
}

function StatefulRunner(props: {
  attemptId: string;
  skill: "rw_module_1" | "math_module_1";
  sectionTitle: string;
  groups: MockGroup[];
  calculatorOpen?: boolean;
  onCalculatorOpenChange?: (open: boolean) => void;
}) {
  const [answers, setAnswers] = React.useState<Record<string, string>>({});
  const [flagged, setFlagged] = React.useState<Set<string>>(() => new Set());

  return React.createElement(SatBluebookRunner, {
    attemptId: props.attemptId,
    skill: props.skill,
    sectionTitle: props.sectionTitle,
    groups: props.groups,
    answers,
    onAnswer: (qid: string, val: string) => setAnswers((prev) => ({ ...prev, [qid]: val })),
    flaggedQuestions: flagged,
    onToggleFlag: (qid: string) =>
      setFlagged((prev) => {
        const next = new Set(prev);
        if (next.has(qid)) next.delete(qid);
        else next.add(qid);
        return next;
      }),
    calculatorOpen: props.calculatorOpen,
    onCalculatorOpenChange: props.onCalculatorOpenChange,
  });
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("SatBluebookRunner — Digital SAT Bluebook 1-by-1 Exam UI", () => {
  it("renders R&W in split-pane 1-question-at-a-time layout and navigates with Previous / Next / Review Section", async () => {
    const groups = makeSatRwGroups();
    await act(async () => {
      root.render(
        React.createElement(StatefulRunner, {
          attemptId: "sat-att-rw-1",
          skill: "rw_module_1",
          sectionTitle: "Reading & Writing — Module 1",
          groups,
        }),
      );
    });

    // Split pane: passage left, question right, only 1 question displayed at a time
    expect(host.querySelector('[data-testid="sat-split-pane"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="sat-passage-pane"]')?.textContent).toContain("alpine meadows");
    expect(host.querySelector('[data-testid="sat-question-pane"]')?.textContent).toContain("main finding");
    expect(host.querySelector('[data-testid="sat-question-pane"]')?.textContent).not.toContain("Archival letters");

    // Bottom bar shows Question 1 of 2 and 0/2 counter
    expect(host.querySelector('[data-testid="sat-review-trigger"]')?.textContent).toContain("Question 1 of 2");
    expect(host.querySelector('[data-testid="sat-answer-counter"]')?.textContent).toBe("0/2");

    // Previous disabled on Q1, Next advances to Q2
    const prevBtn = host.querySelector<HTMLButtonElement>('[data-testid="sat-prev-btn"]')!;
    const nextBtn = host.querySelector<HTMLButtonElement>('[data-testid="sat-next-btn"]')!;
    expect(prevBtn.disabled).toBe(true);
    expect(nextBtn.disabled).toBe(false);

    await act(async () => nextBtn.click());
    expect(host.querySelector('[data-testid="sat-review-trigger"]')?.textContent).toContain("Question 2 of 2");
    expect(host.querySelector('[data-testid="sat-passage-pane"]')?.textContent).toContain("Archival letters");
    expect(nextBtn.disabled).toBe(true);
    expect(prevBtn.disabled).toBe(false);

    // Open Review Section popover and jump back to Q1
    const reviewTrigger = host.querySelector<HTMLButtonElement>('[data-testid="sat-review-trigger"]')!;
    await act(async () => reviewTrigger.click());
    expect(host.querySelector('[data-testid="sat-review-popover"]')).not.toBeNull();

    const jumpQ1 = host.querySelector<HTMLButtonElement>('[data-testid="sat-review-q-1"]')!;
    await act(async () => jumpQ1.click());
    expect(host.querySelector('[data-testid="sat-review-popover"]')).toBeNull();
    expect(host.querySelector('[data-testid="sat-review-trigger"]')?.textContent).toContain("Question 1 of 2");

    // Verify option starting with "A linear..." kept letter A and did not strip "A "
    const choiceA = host.querySelector<HTMLButtonElement>('[data-testid="sat-choice-sat-rw-q1-A"]')!;
    expect(choiceA.textContent).toContain("A linear increase in rainfall");
  });

  it("immediately turns option D solid active and increments 0/22 to 1/22 in SAT Math, plus supports number strip jump and SPR", async () => {
    const groups = makeSatMathGroups(22);
    await act(async () => {
      root.render(
        React.createElement(StatefulRunner, {
          attemptId: "sat-att-math-1",
          skill: "math_module_1",
          sectionTitle: "Math — Module 1",
          groups,
        }),
      );
    });

    // Centered layout (no passage), 22 clickable numbers in strip
    expect(host.querySelector('[data-testid="sat-centered-pane"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="sat-answer-counter"]')?.textContent).toBe("0/22");
    expect(host.querySelectorAll('[data-testid^="sat-nav-q-"]').length).toBe(22);

    // Click choice D on Q1
    const choiceD = host.querySelector<HTMLButtonElement>('[data-testid="sat-choice-sat-math-q1-D"]')!;
    expect(choiceD.getAttribute("aria-checked")).toBe("false");
    expect(choiceD.getAttribute("data-selected")).toBe("false");

    await act(async () => choiceD.click());

    // Choice D immediately turns solid active and counter increments to 1/22
    expect(choiceD.getAttribute("aria-checked")).toBe("true");
    expect(choiceD.getAttribute("data-selected")).toBe("true");
    expect(choiceD.className).toContain("bg-brand");
    expect(host.querySelector('[data-testid="sat-answer-counter"]')?.textContent).toBe("1/22");
    expect(host.querySelector('[data-testid="sat-nav-q-1"]')?.getAttribute("data-answered")).toBe("true");

    // Jump directly to Q3 (SPR grid-in) via bottom number strip
    const navQ3 = host.querySelector<HTMLButtonElement>('[data-testid="sat-nav-q-3"]')!;
    await act(async () => navQ3.click());
    expect(host.querySelector('[data-testid="sat-review-trigger"]')?.textContent).toContain("Question 3 of 22");
    expect(host.querySelector('[data-testid="sat-spr-input-sat-math-q3"]')).not.toBeNull();
  });

  it("toggles X option eliminator strikethrough and persists eliminated state across question navigation", async () => {
    const groups = makeSatMathGroups(5);
    await act(async () => {
      root.render(
        React.createElement(StatefulRunner, {
          attemptId: "sat-att-elim-1",
          skill: "math_module_1",
          sectionTitle: "Math — Module 1",
          groups,
        }),
      );
    });

    const choiceB = host.querySelector<HTMLButtonElement>('[data-testid="sat-choice-sat-math-q1-B"]')!;
    const elimB = host.querySelector<HTMLButtonElement>('[data-testid="sat-eliminate-sat-math-q1-B"]')!;

    expect(elimB.getAttribute("aria-pressed")).toBe("false");
    expect(choiceB.getAttribute("data-eliminated")).toBe("false");

    // Eliminate option B -> strikethrough + muted opacity, answer counter still 0/5
    await act(async () => elimB.click());
    expect(elimB.getAttribute("aria-pressed")).toBe("true");
    expect(choiceB.getAttribute("data-eliminated")).toBe("true");
    expect(choiceB.className).toContain("line-through");
    expect(host.querySelector('[data-testid="sat-answer-counter"]')?.textContent).toBe("0/5");

    // Navigate to Q2 and back to Q1 -> eliminated state persists
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="sat-next-btn"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="sat-prev-btn"]')!.click());

    const choiceBAfter = host.querySelector<HTMLButtonElement>('[data-testid="sat-choice-sat-math-q1-B"]')!;
    const elimBAfter = host.querySelector<HTMLButtonElement>('[data-testid="sat-eliminate-sat-math-q1-B"]')!;
    expect(choiceBAfter.getAttribute("data-eliminated")).toBe("true");
    expect(elimBAfter.getAttribute("aria-pressed")).toBe("true");

    // Click X again -> restores option B
    await act(async () => elimBAfter.click());
    expect(choiceBAfter.getAttribute("data-eliminated")).toBe("false");
    expect(elimBAfter.getAttribute("aria-pressed")).toBe("false");
  });

  it("renders no duplicate Calculator button inside the SAT Math question card and opens Desmos via the single header button", async () => {
    const groups = makeSatMathGroups(4);
    function HeaderAndRunner() {
      const [calcOpen, setCalcOpen] = React.useState(false);
      return React.createElement(
        "div",
        null,
        React.createElement(
          "button",
          {
            type: "button",
            "data-testid": "header-sat-calculator-btn",
            "aria-pressed": calcOpen,
            onClick: () => setCalcOpen((open) => !open),
          },
          "Calculator",
        ),
        React.createElement(StatefulRunner, {
          attemptId: "sat-att-calc-1",
          skill: "math_module_1",
          sectionTitle: "Math — Module 1",
          groups,
          calculatorOpen: calcOpen,
          onCalculatorOpenChange: setCalcOpen,
        }),
      );
    }

    await act(async () => {
      root.render(React.createElement(HeaderAndRunner));
    });

    // No redundant Calculator button inside the SAT Math question card
    expect(host.querySelector('[data-testid="sat-calculator-toggle"]')).toBeNull();
    const calculatorButtons = Array.from(host.querySelectorAll("button")).filter((btn) =>
      (btn.textContent ?? "").toLowerCase().includes("calculator"),
    );
    expect(calculatorButtons).toHaveLength(1);
    expect(calculatorButtons[0].getAttribute("data-testid")).toBe("header-sat-calculator-btn");
    expect(host.querySelector('[data-testid="desmos-calculator-drawer"]')).toBeNull();

    // Open Desmos calculator via the single top header button
    await act(async () => calculatorButtons[0].click());
    const drawer = host.querySelector('[data-testid="desmos-calculator-drawer"]');
    expect(drawer).not.toBeNull();

    const iframe = host.querySelector<HTMLIFrameElement>('[data-testid="desmos-iframe"]');
    expect(iframe?.getAttribute("src")).toBe(DESMOS_SAT_URL);

    const newTabLink = host.querySelector<HTMLAnchorElement>('[data-testid="desmos-open-new-tab"]');
    expect(newTabLink?.getAttribute("href")).toBe(DESMOS_SAT_URL);
    expect(newTabLink?.getAttribute("target")).toBe("_blank");

    // Non-blocking: student can still click an answer while calculator is open
    const choiceC = host.querySelector<HTMLButtonElement>('[data-testid="sat-choice-sat-math-q1-C"]')!;
    await act(async () => choiceC.click());
    expect(host.querySelector('[data-testid="sat-answer-counter"]')?.textContent).toBe("1/4");

    // Close calculator
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="desmos-close-btn"]')!.click());
    expect(host.querySelector('[data-testid="desmos-calculator-drawer"]')).toBeNull();
  });

  it("hides the Calculator drawer and button in Reading & Writing modules", async () => {
    const groups = makeSatRwGroups();
    await act(async () => {
      root.render(
        React.createElement(StatefulRunner, {
          attemptId: "sat-att-rw-nocalc",
          skill: "rw_module_1",
          sectionTitle: "Reading & Writing — Module 1",
          groups,
        }),
      );
    });

    expect(host.querySelector('[data-testid="sat-calculator-toggle"]')).toBeNull();
    expect(host.querySelector('[data-testid="desmos-calculator-drawer"]')).toBeNull();
  });

  it("splits SAT R&W into 50/50 passage/question panes with draggable divider even when passage is embedded inside question.prompt", async () => {
    const embeddedRwGroups: MockGroup[] = [
      {
        id: "sat-rw-embedded-g1",
        sortOrder: 0,
        title: "R&W Embedded",
        instructions: null,
        passageText: null,
        contentHtml: null,
        contentLayout: "document",
        hasAudio: false,
        audioUrl: null,
        imageUrl: null,
        partNumber: 1,
        audioDurationSec: null,
        audioPlayLimit: 0,
        questions: [
          {
            id: "sat-rw-emb-q1",
            number: 1,
            displayNumber: 1,
            sortOrder: 0,
            type: "multiple_choice",
            prompt:
              "Marine biologists discovered that coral reefs near deep channels recovered twice as fast after heatwaves. Which choice best states the main finding of the passage?",
            options: [
              "A. Reefs near deep channels recovered faster after heatwaves.",
              "B. Deep channels caused coral bleaching.",
              "C. Heatwaves ended permanently.",
              "D. Biologists relocated coral colonies.",
            ],
            points: 1,
            wordLimit: null,
          },
        ],
      },
    ];

    await act(async () => {
      root.render(
        React.createElement(StatefulRunner, {
          attemptId: "sat-att-rw-emb",
          skill: "rw_module_1",
          sectionTitle: "Reading & Writing — Module 1",
          groups: embeddedRwGroups,
        }),
      );
    });

    expect(host.querySelector('[data-testid="sat-split-pane"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="reading-split-divider"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="sat-passage-pane"]')?.textContent).toContain("coral reefs near deep channels");
    expect(host.querySelector('[data-testid="sat-question-pane"]')?.textContent).toContain("Which choice best states");
    expect(host.querySelector('[data-testid="sat-question-pane"]')?.textContent).not.toContain("Marine biologists discovered");
  });

  it("renders live top exam progress bar and transitions SAT Math into side-by-side resizable Desmos split when Calculator opens", async () => {
    const groups = makeSatMathGroups(22);
    function MathWithHeaderCalc() {
      const [calcOpen, setCalcOpen] = React.useState(false);
      return React.createElement(
        "div",
        null,
        React.createElement(
          "button",
          {
            type: "button",
            "data-testid": "header-sat-calculator-btn",
            onClick: () => setCalcOpen((open) => !open),
          },
          "Calculator",
        ),
        React.createElement(StatefulRunner, {
          attemptId: "sat-att-math-split",
          skill: "math_module_1",
          sectionTitle: "Math — Module 1",
          groups,
          calculatorOpen: calcOpen,
          onCalculatorOpenChange: setCalcOpen,
        }),
      );
    }

    await act(async () => {
      root.render(React.createElement(MathWithHeaderCalc));
    });

    // Top progress bar starts at 0/22 · 0%
    expect(host.querySelector('[data-testid="exam-progress-count"]')?.textContent).toContain("0/22");

    // Answer Q1 and Q2 -> progress bar updates live to 2/22 · 9%
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="sat-choice-sat-math-q1-D"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="sat-next-btn"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="sat-choice-sat-math-q2-A"]')!.click());
    expect(host.querySelector('[data-testid="exam-progress-count"]')?.textContent).toContain("2/22");

    // Open Desmos -> transitions smoothly into side-by-side resizable split layout
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="header-sat-calculator-btn"]')!.click());
    expect(host.querySelector('[data-testid="sat-math-desmos-split"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="sat-math-question-pane"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="desmos-split-divider"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="desmos-calculator-drawer"]')?.getAttribute("data-layout")).toBe("split");
  });
});
