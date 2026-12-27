import { describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import type { Role } from "@/lib/types";
import { readFileSync } from "node:fs";
import path from "node:path";

vi.mock("next-intl/middleware", () => ({
  default: () => () => new NextResponse(null, { headers: { "x-intl": "pass" } }),
}));

import proxy from "./proxy";

function reqFor(pathname: string, role?: Role) {
  const token = role ? `hdr.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.sig` : undefined;
  return new NextRequest(`https://bestwayec.uz${pathname}`, {
    headers: role ? { cookie: `bw_at=${token}; bw_role=${role}` } : undefined,
  });
}

describe("Full-Platform Audit Frontend Regressions", () => {
  it("protects /vocabulary, /bamboozle, /exam-track, and /simulator for signed-out users", () => {
    for (const p of ["/vocabulary", "/en/bamboozle", "/exam-track", "/simulator"]) {
      const res = proxy(reqFor(p));
      const loc = new URL(res.headers.get("location")!);
      expect(loc.pathname.endsWith("/login")).toBe(true);
      expect(loc.searchParams.get("next")).toBe(p);
    }
  });

  it("restricts /exam-track and /vocabulary/assignment/* to students only", () => {
    expect(proxy(reqFor("/exam-track", "student")).headers.get("x-intl")).toBe("pass");
    expect(proxy(reqFor("/vocabulary/assignment/hw-1", "student")).headers.get("x-intl")).toBe("pass");

    for (const role of ["teacher", "admin", "super_admin"] as Role[]) {
      const trackLoc = new URL(proxy(reqFor("/exam-track", role)).headers.get("location")!);
      expect(trackLoc.pathname).not.toContain("/exam-track");

      const assignLoc = new URL(proxy(reqFor("/vocabulary/assignment/hw-1", role)).headers.get("location")!);
      expect(assignLoc.pathname).not.toContain("/vocabulary/assignment");
    }
  });

  it("uses semantic design tokens in StrictErrorBoundary with no hardcoded bg-white or text-slate classes", () => {
    const src = readFileSync(path.resolve(__dirname, "components/common/StrictErrorBoundary.tsx"), "utf8");
    expect(src).toContain("bg-surface");
    expect(src).toContain("text-fg");
    expect(src).toContain("border-danger-border");
    expect(src).not.toMatch(/\bbg-white\b|\btext-slate-|\bbg-red-|\btext-red-/);
  });

  it("builds locale-aware group invite URLs without deriving locale from pathname segment", () => {
    const src = readFileSync(path.resolve(__dirname, "components/groups/classroom-invitation.tsx"), "utf8");
    expect(src).toContain("useLocale");
    expect(src).toContain("routing.defaultLocale");
    expect(src).not.toContain('pathname.split("/")[1]');
  });

  it("prevents VocabBattlePlayer from clipping options C/D with overflow-hidden", () => {
    const src = readFileSync(path.resolve(__dirname, "components/vocabulary/VocabBattlePlayer.tsx"), "utf8");
    expect(src).toContain("overflow-y-auto");
    expect(src).not.toContain('isQuestionActive ? "overflow-hidden select-none"');
  });

  it("passes passingScorePercent and strictProctoring on Entry Exam import commit", () => {
    const src = readFileSync(path.resolve(__dirname, "components/exam-builder/JsonImportDialog.tsx"), "utf8");
    expect(src).toContain("passingScorePercent: entryPassingScore");
    expect(src).toContain("strictProctoring: entryStrictProctoring");
  });

  it("passes SAT program to NextSteps and TypeAccuracyCard and renders Digital SAT badge in ExamLauncherModal", () => {
    const resultSrc = readFileSync(path.resolve(__dirname, "components/mock/mock-result-view.tsx"), "utf8");
    expect(resultSrc).toContain('program={isSat ? "SAT" : isIelts ? "IELTS" : "MULTILEVEL"}');

    const launcherSrc = readFileSync(path.resolve(__dirname, "components/mock/exam-launcher-modal.tsx"), "utf8");
    expect(launcherSrc).toContain("Digital SAT");
    expect(launcherSrc).toContain("!isSat && (!skills || skills.includes(\"speaking\"))");
  });
});
