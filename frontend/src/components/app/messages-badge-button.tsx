"use client";

import { MessageCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { Link, usePathname } from "@/i18n/navigation";
import { useChatUnread } from "@/hooks/use-chat-unread";
import { formatUnreadBadge } from "@/lib/chat-types";
import { isActive } from "@/lib/nav";
import type { Role } from "@/lib/types";
import { cn } from "@/lib/utils";

export function MessagesBadgeButton({ role }: { role: Role }) {
  const t = useTranslations("nav");
  const pathname = usePathname();
  const { totalUnread } = useChatUnread(role);

  if (role === "parent") return null;

  const active = isActive(pathname, "/messages");
  const badge = formatUnreadBadge(totalUnread);

  return (
    <Link
      href="/messages"
      aria-label={t("messages")}
      title={t("messages")}
      className={cn(
        "relative inline-flex size-8 items-center justify-center rounded-field transition-colors",
        active
          ? "bg-brand-subtle text-brand"
          : "text-fg-muted hover:bg-surface-hover hover:text-fg",
      )}
    >
      <MessageCircle className="size-[18px]" />
      {badge && (
        <span
          data-testid="topbar-chat-unread-badge"
          className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold text-white tabular-nums"
        >
          {badge}
        </span>
      )}
    </Link>
  );
}
