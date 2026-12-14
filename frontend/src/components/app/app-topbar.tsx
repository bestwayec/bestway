"use client";

import { Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { Link, usePathname } from "@/i18n/navigation";
import { Brand } from "@/components/brand";
import { LanguageSwitcher } from "@/components/language-switcher";
import { ThemeToggle } from "@/components/theme-toggle";
import { openCommandPalette } from "./command-palette";
import { NotificationsBell } from "./notifications-bell";
import { MessagesBadgeButton } from "./messages-badge-button";
import { GuardAlertsBell } from "./teacher-guard-alerts";
import { UserMenu } from "./user-menu";
import { navForRole, isActive } from "@/lib/nav";
import type { Role } from "@/lib/types";

export function AppTopbar({ role }: { role: Role }) {
  const t = useTranslations("nav");
  const tc = useTranslations("commandPalette");
  const pathname = usePathname();
  const current = navForRole(role).find((i) => isActive(pathname, i.href));

  return (
    <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-2 sm:gap-3 border-b border-border bg-bg/95 px-3 sm:px-6 backdrop-blur">
      <div className="flex min-w-0 items-center gap-3">
        <Link href="/" className="lg:hidden" aria-label="BESTWAY EC">
          <Brand showText={false} />
        </Link>
        <h1 className="hidden truncate text-base font-semibold text-fg lg:block">
          {current ? t(current.key) : ""}
        </h1>
      </div>

      <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={openCommandPalette}
          aria-label={tc("openTrigger")}
          data-testid="command-palette-trigger"
          className="inline-flex h-9 items-center gap-2 rounded-field border border-border bg-surface px-2.5 text-xs text-fg-muted transition-colors hover:border-border-strong hover:bg-surface-hover hover:text-fg sm:px-3"
        >
          <Search className="size-4 shrink-0" aria-hidden />
          <span className="hidden max-w-[160px] truncate md:inline">{tc("triggerPlaceholder")}</span>
          <kbd className="hidden rounded-control border border-border bg-bg-subtle px-1.5 py-0.5 font-mono text-[10px] font-medium text-fg-subtle sm:inline">
            Ctrl K
          </kbd>
        </button>
        <div className="hidden items-center gap-2 sm:flex">
          <LanguageSwitcher />
          <ThemeToggle />
        </div>
        <GuardAlertsBell />
        <MessagesBadgeButton role={role} />
        <NotificationsBell />
        <UserMenu />
      </div>
    </header>
  );
}
