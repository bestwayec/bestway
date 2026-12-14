import { describe, expect, it } from "vitest";
import {
  buildRoleCommandPages,
  filterCommandItems,
  isCommandPaletteShortcut,
  nextActiveIndex,
} from "@/lib/command-palette";

describe("command-palette helpers", () => {
  it("builds role-aware navigation pages without leaking staff routes to students or parents", () => {
    const studentHrefs = buildRoleCommandPages("student").map((item) => item.href);
    expect(studentHrefs).toContain("/dashboard");
    expect(studentHrefs).toContain("/mock");
    expect(studentHrefs).toContain("/vocabulary");
    expect(studentHrefs).toContain("/vocabulary/runner");
    expect(studentHrefs).toContain("/messages");
    expect(studentHrefs).toContain("/profile");
    expect(studentHrefs).toContain("/leaderboard");
    expect(studentHrefs).not.toContain("/exam-builder");
    expect(studentHrefs).not.toContain("/exam-builder/new");
    expect(studentHrefs).not.toContain("/groups");

    const teacherHrefs = buildRoleCommandPages("teacher").map((item) => item.href);
    expect(teacherHrefs).toContain("/exam-builder");
    expect(teacherHrefs).toContain("/exam-builder/new");
    expect(teacherHrefs).toContain("/groups");
    expect(teacherHrefs).toContain("/teacher");
    expect(teacherHrefs).toContain("/messages");
    expect(teacherHrefs).toContain("/vocabulary/runner");

    const parentHrefs = buildRoleCommandPages("parent").map((item) => item.href);
    expect(parentHrefs).toContain("/children");
    expect(parentHrefs).not.toContain("/exam-builder");
    expect(parentHrefs).not.toContain("/messages");
    expect(parentHrefs).not.toContain("/vocabulary/runner");
  });

  it("filters and ranks command items across titles, subtitles, and keywords", () => {
    const sample = [
      { id: "1", resolvedTitle: "Dashboard", resolvedSubtitle: "Overview", keywords: ["home"] },
      { id: "2", resolvedTitle: "Exam Builder", resolvedSubtitle: "Create exams", keywords: ["studio"] },
      { id: "3", resolvedTitle: "Subway Vocab Runner", resolvedSubtitle: "3-lane arcade sprint", keywords: ["game", "vocab"] },
      { id: "4", resolvedTitle: "IELTS Band 8 Morning", resolvedSubtitle: "14 members", keywords: ["group"] },
    ];

    expect(filterCommandItems(sample, "")).toHaveLength(4);
    expect(filterCommandItems(sample, "exam").map((i) => i.id)).toEqual(["2"]);
    expect(filterCommandItems(sample, "arcade sprint").map((i) => i.id)).toEqual(["3"]);
    expect(filterCommandItems(sample, "ielts 8").map((i) => i.id)).toEqual(["4"]);
    expect(filterCommandItems(sample, "nonexistent-xyz")).toEqual([]);
  });

  it("cycles active index cleanly with ArrowDown and ArrowUp", () => {
    expect(nextActiveIndex(0, 1, 3)).toBe(1);
    expect(nextActiveIndex(2, 1, 3)).toBe(0);
    expect(nextActiveIndex(0, -1, 3)).toBe(2);
    expect(nextActiveIndex(-1, 1, 3)).toBe(0);
    expect(nextActiveIndex(-1, -1, 3)).toBe(2);
    expect(nextActiveIndex(0, 1, 0)).toBe(-1);
  });

  it("detects Ctrl+K and Cmd+K shortcuts while ignoring AltGr or plain K", () => {
    expect(isCommandPaletteShortcut({ key: "k", ctrlKey: true })).toBe(true);
    expect(isCommandPaletteShortcut({ key: "K", metaKey: true })).toBe(true);
    expect(isCommandPaletteShortcut({ key: "k", ctrlKey: true, altKey: true })).toBe(false);
    expect(isCommandPaletteShortcut({ key: "k" })).toBe(false);
    expect(isCommandPaletteShortcut({ key: "p", ctrlKey: true })).toBe(false);
  });
});
