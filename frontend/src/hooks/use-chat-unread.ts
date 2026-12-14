"use client";

import * as React from "react";
import { api } from "@/lib/api-client";
import type { ChatUnreadCount } from "@/lib/chat-types";
import type { Role } from "@/lib/types";

const CHAT_UNREAD_POLL_MS = 20_000;
const CHAT_UNREAD_EVENT = "bw-chat-unread-refresh";
const ALLOWED_ROLES = new Set<Role>(["student", "teacher", "admin", "super_admin"]);

export function notifyChatUnreadRefresh() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(CHAT_UNREAD_EVENT));
  }
}

export function useChatUnread(role?: Role | null): ChatUnreadCount {
  const enabled = Boolean(role && ALLOWED_ROLES.has(role));
  const [counts, setCounts] = React.useState<ChatUnreadCount>({
    totalUnread: 0,
    groupUnread: 0,
    directUnread: 0,
  });

  React.useEffect(() => {
    if (!enabled) return;
    let active = true;
    let inflight = false;

    const load = async () => {
      if (inflight) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      inflight = true;
      try {
        const data = await api.get<ChatUnreadCount>("/chat/unread-count");
        if (!active || !data) return;
        setCounts({
          totalUnread: typeof data.totalUnread === "number" ? data.totalUnread : 0,
          groupUnread: typeof data.groupUnread === "number" ? data.groupUnread : 0,
          directUnread: typeof data.directUnread === "number" ? data.directUnread : 0,
        });
      } catch {
        // Silent fallback on transient network hiccups
      } finally {
        inflight = false;
      }
    };

    void load();
    const timer = window.setInterval(() => {
      void load();
    }, CHAT_UNREAD_POLL_MS);

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void load();
      }
    };
    const onRefresh = () => {
      void load();
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener(CHAT_UNREAD_EVENT, onRefresh);

    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener(CHAT_UNREAD_EVENT, onRefresh);
    };
  }, [enabled]);

  return counts;
}
