import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import uz from "../../../messages/uz.json";

const locale = vi.hoisted(() => ({ current: "en" as "en" | "uz" }));
vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) => {
    const messages = (locale.current === "en" ? en : uz) as unknown as Record<string, any>;
    const template: string = namespace.split(".").reduce((node, part) => node?.[part], messages)?.[key] ?? key;
    return template.replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? ""));
  },
}));
import { CbtSectionStepper } from "./cbt-section-stepper";
import type { MockSection } from "@/lib/types";

const question = (n: number) => ({
  id: `q-${n}`, number: n, type: "note_completion", prompt: `Gap ${n}`, options: null, points: 1,
});

// A section whose first authored part is absent: numbering starts at 9.
const groups = [
  { id: "g2", title: "Part 2 — School Trip", partNumber: 2, questions: [9, 10, 11].map(question) },
  { id: "g4", title: "Part 4 — Map", partNumber: 4, questions: [19, 20].map(question) },
] as unknown as MockSection["groups"];

function render(answers: Record<string, string> = {}) {
  return renderToStaticMarkup(
    React.createElement(CbtSectionStepper, {
      skill: "listening",
      groups,
      answers,
      audioSet: new Set<string>(),
      renderGroupBlock: () => null,
    }),
  );
}

describe("CbtSectionStepper palette", () => {
  it("labels palette buttons with the authored question numbers", () => {
    const html = render();
    expect(html).toContain('aria-label="Question 9, Part 2 — School Trip, not answered"');
    expect(html).toContain('aria-label="Question 11, Part 2 — School Trip, not answered"');
    expect(html).not.toContain('aria-label="Question 1,');
    expect(html).toMatch(/>9<!-- -->|>9</);
  });

  it("marks the answered question by id, not by position", () => {
    const html = render({ "q-10": "C", "q-20": "C" });
    expect(html).toContain('aria-label="Question 10, Part 2 — School Trip, answered"');
    expect(html).toContain('aria-label="Question 9, Part 2 — School Trip, not answered"');
    expect(html).toContain("2/5");                          // the sheet button counts every part
  });

  it("uses short part labels and exposes tabs to assistive tech", () => {
    const html = render();
    expect(html).toContain('role="tablist"');
    expect(html).toContain(">Part 4<");
    expect(html).toContain('aria-label="Part 4 — Map: 0/2"');
  });

  it("shows the open part's questions in the bar; every question waits in the sheet", () => {
    const html = render();
    expect(html).toContain('aria-label="Questions in Part 2 — School Trip"');
    expect(html).not.toContain('aria-label="Question 20, Part 4 — Map, not answered"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain(">All questions<");
  });
});

describe("CbtSectionStepper copy", () => {
  it("never calls a Multi-Level (CEFR) palette 'DTM', in either locale or layout mode", () => {
    for (const language of ["uz", "en"] as const) {
      locale.current = language;
      const html = renderToStaticMarkup(
        React.createElement(CbtSectionStepper, { skill: "listening", groups, answers: {}, audioSet: new Set<string>(), simulatorMode: "dtm", renderGroupBlock: () => null }),
      );
      expect(html).not.toMatch(/DTM/i);
      expect(html).toContain(language === "uz" ? "Barcha savollar" : "All questions");
    }
    locale.current = "en";
  });

  it("has no English leftovers on the Uzbek exam screen", () => {
    locale.current = "uz";
    const html = renderToStaticMarkup(
      React.createElement(CbtSectionStepper, { skill: "listening", groups, answers: { "q-9": "x" }, audioSet: new Set<string>(), simulatorMode: "dtm", renderGroupBlock: () => null }),
    );
    for (const english of ["Next Part", "Previous Part", "Flag Question", "Question palette", "Review", "Answered"]) expect(html).not.toContain(english);
    expect(html).toContain("Keyingi savol");
    expect(html).toContain("9-savol");
    locale.current = "en";
  });

  it("labels Writing units as Task 1 and Task 2 in EN and 1-topshiriq / 2-topshiriq in UZ", () => {
    const writingGroups = [
      { id: "w1", title: "Writing Task 1", questions: [{ id: "qw1", number: 1, type: "essay_task1", prompt: "Chart", options: null, points: 9 }] },
      { id: "w2", title: "Writing Task 2", questions: [{ id: "qw2", number: 2, type: "essay_task2", prompt: "Essay", options: null, points: 9 }] },
    ] as unknown as MockSection["groups"];
    locale.current = "en";
    const enHtml = renderToStaticMarkup(
      React.createElement(CbtSectionStepper, { skill: "writing", groups: writingGroups, answers: {}, audioSet: new Set<string>(), renderGroupBlock: () => null }),
    );
    expect(enHtml).toContain(">Task 1<");
    expect(enHtml).toContain(">Task 2<");
    expect(enHtml).not.toContain(">Part 1<");
    expect(enHtml).not.toContain(">Part 2<");

    locale.current = "uz";
    const uzHtml = renderToStaticMarkup(
      React.createElement(CbtSectionStepper, { skill: "writing", groups: writingGroups, answers: {}, audioSet: new Set<string>(), renderGroupBlock: () => null }),
    );
    expect(uzHtml).toContain(">1-topshiriq<");
    expect(uzHtml).toContain(">2-topshiriq<");
    locale.current = "en";
  });

  it("never counts whitespace-only inputs or flags as answered, and keeps answered/flagged/pending states independent", () => {
    const p3 = [
      { id: "r3", title: "Passage 3", questions: Array.from({ length: 14 }, (_, i) => question(27 + i)) },
    ] as unknown as MockSection["groups"];
    const html = renderToStaticMarkup(
      React.createElement(CbtSectionStepper, {
        skill: "reading",
        groups: p3,
        answers: { "q-39": "   ", "q-40": "C" },
        audioSet: new Set<string>(),
        flaggedQuestions: new Set(["q-39", "q-40"]),
        unconfirmedQuestions: new Set(["q-40"]),
        renderGroupBlock: () => null,
      }),
    );
    expect(html).toContain("1/14");
    expect(html).toContain('aria-label="Question 39, Passage 3, not answered, flagged"');
    expect(html).toContain('aria-label="Question 40, Passage 3, answered, saving, flagged"');
  });
});
