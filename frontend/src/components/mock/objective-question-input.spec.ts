// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: Record<string, unknown>) => {
    const node = ns.split(".").reduce<any>((tree, part) => tree?.[part], en);
    const template = typeof node?.[key] === "string" ? node[key] : key;
    return template.replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? ""));
  },
}));

import { ObjectiveQuestionInput } from "./objective-question-input";
import type { ObjectiveQuestion } from "@/lib/objective-question";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("ObjectiveQuestionInput compact CBT 3.1 controls", () => {
  it("renders TRUE/FALSE/NOT GIVEN in a compact horizontal radio group with exact scoring values", async () => {
    const onChange = vi.fn();
    const q: ObjectiveQuestion = {
      id: "q-1",
      number: 1,
      type: "true_false_notgiven",
      prompt: "Stepwells were built for water storage.",
      options: ["TRUE", "FALSE", "NOT GIVEN"],
      wordLimit: null,
    };
    await act(async () =>
      root.render(React.createElement(ObjectiveQuestionInput, { question: q, value: "TRUE", onChange, compact: true })),
    );
    expect(host.querySelector("[data-compact-decision]")).not.toBeNull();
    const radios = [...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((r) => r.value)).toEqual(["TRUE", "FALSE", "NOT GIVEN"]);
    expect(radios[0].checked).toBe(true);
    await act(async () => radios[2].click());
    expect(onChange).toHaveBeenCalledWith("NOT GIVEN");
  });

  it("renders YES/NO/NOT GIVEN in a compact horizontal radio group and preserves clear action", async () => {
    const onChange = vi.fn();
    const q: ObjectiveQuestion = {
      id: "q-27",
      number: 27,
      type: "yes_no_notgiven",
      prompt: "Bilingualism improves executive function.",
      options: ["YES", "NO", "NOT GIVEN"],
      wordLimit: null,
    };
    await act(async () =>
      root.render(React.createElement(ObjectiveQuestionInput, { question: q, value: "YES", onChange, compact: true })),
    );
    const radios = [...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((r) => r.value)).toEqual(["YES", "NO", "NOT GIVEN"]);
    const clearBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Clear"));
    expect(clearBtn).toBeDefined();
    await act(async () => clearBtn!.click());
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("renders inline input for sentence completion blanks", async () => {
    const onChange = vi.fn();
    const q: ObjectiveQuestion = {
      id: "q-8",
      number: 8,
      type: "sentence_completion",
      prompt: "Stepwells provided communal ______ during summer.",
      options: null,
      wordLimit: null,
    };
    await act(async () =>
      root.render(React.createElement(ObjectiveQuestionInput, { question: q, value: "", onChange, compact: true })),
    );
    expect(host.querySelector("[data-compact-question]")).not.toBeNull();
    expect(host.querySelector("[data-compact-answer]")).not.toBeNull();
  });
});
