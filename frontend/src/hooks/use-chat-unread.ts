"use client";

import * as React from "react";
import { ApiError, api, isAbortError } from "@/lib/api-client";
import type { ChatUnreadCount } from "@/lib/chat-types";
import type { Role } from "@/lib/types";

const CHAT_UNREAD_POLL_MS = 20_000;
const CHAT_UNREAD_EVENT = "bw-chat-unread-refresh";
const ALLOWED_ROLES = new Set<Role>(["student", "teacher", "admin", "super_admin"]);
const ZERO_COUNTS: ChatUnreadCount = { totalUnread: 0, groupUnread: 0, directUnread: 0 };

export function notifyChatUnreadRefresh() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(CHAT_UNREAD_EVENT));
  }
}

export function useChatUnread(role?: Role | null): ChatUnreadCount {
  const enabled = Boolean(role && ALLOWED_ROLES.has(role));
  const [counts, setCounts] = React.useState<ChatUnreadCount>(ZERO_COUNTS);

  React.useEffect(() => {
    if (!enabled) return;
    let active = true;
    let authStopped = false;
    let controller: AbortController | null = null;
    let requestSeq = 0;

    const load = async (force = false) => {
      if (!active || authStopped) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      if (controller && !force) return;

      // A forced refresh (e.g. after marking a thread read) supersedes any stale in-flight poll.
      if (controller) {
        controller.abort();
      }
      const nextController = new AbortController();
      controller = nextController;
      const mySeq = ++requestSeq;

      try {
        const data = await api.get<ChatUnreadCount>("/chat/unread-count", undefined, {
          signal: nextController.signal,
        });
        if (!active || mySeq !== requestSeq || !data) return;
        setCounts({
          totalUnread: typeof data.totalUnread === "number" ? data.totalUnread : 0,
          groupUnread: typeof data.groupUnread === "number" ? data.groupUnread : 0,
          directUnread: typeof data.directUnread === "number" ? data.directUnread : 0,
        });
      } catch (err) {
        if (isAbortError(err) || !active || mySeq !== requestSeq) return;
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          authStopped = true;
          setCounts(ZERO_COUNTS);
        }
        // Transient network / 429 hiccups silently retry on the next scheduled tick.
      } finally {
        if (controller === nextController) {
          controller = null;
        }
      }
    };

    void load(false);
    const timer = window.setInterval(() => {
      void load(false);
    }, CHAT_UNREAD_POLL_MS);

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void load(false);
      }
    };
    const onRefresh = () => {
      authStopped = false;
      void load(true);
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener(CHAT_UNREAD_EVENT, onRefresh);

    return () => {
      active = false;
      controller?.abort();
      controller = null;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener(CHAT_UNREAD_EVENT, onRefresh);
    };
  }, [enabled, role]);

  return enabled ? counts : ZERO_COUNTS;
}
