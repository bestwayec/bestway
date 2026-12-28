"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { AppSidebar } from "@/components/app/app-sidebar";
import { AppTopbar } from "@/components/app/app-topbar";
import { CommandPalette } from "@/components/app/command-palette";
import { MobileNav } from "@/components/app/mobile-nav";
import { TeacherGuardAlertsProvider } from "@/components/app/teacher-guard-alerts";
import { PageTransition } from "@/components/motion";
import type { Role } from "@/lib/types";

export function AppLayoutShell({
  role,
  children,
}: {
  role: Role;
  children: React.ReactNode;
}) {
  const pathname = usePathname() || "";
  const isExamAttempt =
    pathname.includes("/mock/attempt") ||
    pathname.includes("/mock/general-english/") ||
    pathname.includes("/tests/attempt") ||
    pathname.includes("/demo/mock") ||
    pathname.includes("/simulator");

  // Prevent accidental navigation away during exam attempt
  React.useEffect(() => {
    if (!isExamAttempt) return;

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isExamAttempt]);

  if (isExamAttempt) {
    return (
      <div className="fixed inset-0 z-50 flex h-screen h-dvh w-full flex-col overflow-hidden bg-bg">
        {/* Desktop active runner claims full bounded viewport height; mobile and result views scroll naturally. */}
        <main className="min-h-0 flex-1 w-full overflow-y-auto bg-bg-subtle px-4 lg:px-5 [&:has([data-exam-shell])]:lg:overflow-hidden">
          {children}
        </main>
      </div>
    );
  }

  return (
    <TeacherGuardAlertsProvider role={role}>
      <div className="flex min-h-dvh bg-bg">
        <AppSidebar role={role} />
        <div className="flex min-w-0 flex-1 flex-col">
          <AppTopbar role={role} />
          <main className="min-w-0 flex-1 px-4 pt-6 pb-32 sm:px-6 sm:pb-36 lg:pb-8">
            <PageTransition transitionKey={pathname}>{children}</PageTransition>
          </main>
        </div>
        <MobileNav role={role} />
        <CommandPalette role={role} />
      </div>
    </TeacherGuardAlertsProvider>
  );
}
