import { describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import type { Role } from "@/lib/types";

vi.mock("next-intl/middleware", () => ({
  default: () => () => new NextResponse(null, { headers: { "x-intl": "pass" } }),
}));

import proxy from "./proxy";

function request(path: string, role?: Role) {
  const token = role ? `header.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.signature` : undefined;
  return new NextRequest(`https://bestwayec.uz${path}`, {
    headers: role ? { cookie: `bw_at=${token}; bw_role=${role}` } : undefined,
  });
}

function destination(response: Response) {
  return new URL(response.headers.get("location")!);
}

describe("super-admin URL routing", () => {
  it("lets divergent JWT and role-cookie hints reach authoritative super-admin verification", () => {
    const token = `header.${Buffer.from(JSON.stringify({ role: "admin" })).toString("base64url")}.signature`;
    const req = new NextRequest("https://bestwayec.uz/super-admin", { headers: { cookie: `bw_at=${token}; bw_role=super_admin` } });
    expect(proxy(req).headers.get("x-intl")).toBe("pass");
  });

  it.each(["/super-admin", "/en/dashboard"])("restores %s when only a refresh cookie remains", (path) => {
    const req = new NextRequest(`https://bestwayec.uz${path}`, { headers: { cookie: "bw_rt=valid-refresh" } });
    const result = destination(proxy(req));
    expect(result.pathname).toBe("/api/auth/resume");
    expect(result.searchParams.get("next")).toBe(path);
  });
  it.each(["/super-admin", "/en/super-admin"])("sends anonymous %s to login with its return URL", (path) => {
    const result = destination(proxy(request(`${path}?view=month`)));
    expect(result.pathname).toBe(path.startsWith("/en/") ? "/en/login" : "/login");
    expect(result.searchParams.get("next")).toBe(`${path}?view=month`);
  });

  it.each(["admin", "teacher", "student", "parent"] as Role[])("leaves %s authorization to the protected server page", (role) => {
    expect(proxy(request("/en/super-admin", role)).headers.get("x-intl")).toBe("pass");
    expect(proxy(request("/dashboard", role)).headers.get("x-intl")).toBe("pass");
  });

  it("redirects legacy admin URLs with locale and query intact", () => {
    const result = destination(proxy(request("/en/admin?section=staff&view=week")));
    expect(result.pathname).toBe("/en/super-admin");
    expect(result.search).toBe("?section=staff&view=week");
    expect(destination(proxy(request("/admin/"))).pathname).toBe("/super-admin");
  });

  it("uses the canonical login home but leaves dashboard role verification to the server", () => {
    expect(destination(proxy(request("/login", "super_admin"))).pathname).toBe("/super-admin");
    expect(proxy(request("/en/dashboard?view=month", "super_admin")).headers.get("x-intl")).toBe("pass");
    expect(proxy(request("/super-admin", "super_admin")).headers.get("x-intl")).toBe("pass");
  });

  it("allows login after the server rejects stale or forged cookies", () => {
    expect(proxy(request("/en/login?next=%2Fen%2Fsuper-admin&reauth=1", "super_admin")).headers.get("x-intl")).toBe("pass");
  });
});

describe("teacher workspace routing", () => {
  it("sends students and parents to their home instead of a page whose API refuses them", () => {
    for (const role of ["student", "parent"] as Role[]) {
      const response = proxy(request("/en/teacher", role));
      expect(destination(response).pathname).not.toContain("/teacher");
    }
  });

  it("lets staff open it and sends signed-out visitors to login", () => {
    for (const role of ["teacher", "admin", "super_admin"] as Role[]) {
      expect(proxy(request("/en/teacher", role)).headers.get("x-intl")).toBe("pass");
    }
    expect(destination(proxy(request("/en/teacher"))).pathname).toBe("/en/login");
  });
});

describe("General English & Entry Exam routing", () => {
  it("routes /tests?tab=ge_exam&examId=<id> directly to /mock/general-english/<id> instead of bouncing to /mock", () => {
    const enResult = destination(proxy(request("/en/tests?tab=ge_exam&examId=ge-uuid-123", "student")));
    expect(enResult.pathname).toBe("/en/mock/general-english/ge-uuid-123");
    expect(enResult.search).toBe("");

    const defaultLocaleResult = destination(proxy(request("/tests?tab=ge_exam&examId=entry-uuid-456", "teacher")));
    expect(defaultLocaleResult.pathname).toBe("/mock/general-english/entry-uuid-456");
    expect(defaultLocaleResult.search).toBe("");
  });

  it("routes /tests?tab=ge_exam without examId to /mock?track=general_english and legacy /tests to /mock", () => {
    const tabOnly = destination(proxy(request("/en/tests?tab=ge_exam", "student")));
    expect(tabOnly.pathname).toBe("/en/mock");
    expect(tabOnly.search).toBe("?track=general_english");

    const legacy = destination(proxy(request("/en/tests", "student")));
    expect(legacy.pathname).toBe("/en/mock");
    expect(legacy.search).toBe("");
  });

  it("allows student, teacher, admin, and super_admin into /mock/general-english/[id] and sends signed-out users to login", () => {
    for (const role of ["student", "teacher", "admin", "super_admin"] as Role[]) {
      expect(proxy(request("/en/mock/general-english/ge-uuid-123", role)).headers.get("x-intl")).toBe("pass");
    }
    const anon = destination(proxy(request("/en/mock/general-english/ge-uuid-123")));
    expect(anon.pathname).toBe("/en/login");
    expect(anon.searchParams.get("next")).toBe("/en/mock/general-english/ge-uuid-123");
  });
});
