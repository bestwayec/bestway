"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  MessageCircle,
  MessageSquarePlus,
  Mic,
  Search,
  Send,
  Share2,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { notifyChatUnreadRefresh } from "@/hooks/use-chat-unread";
import { useMe } from "@/hooks/use-me";
import { ApiError, api, isAbortError } from "@/lib/api-client";
import {
  applyMessageDeletedToThreads,
  createOptimisticTextMessage,
  filterChatThreads,
  formatChatDayLabel,
  formatMessageTimestamp,
  formatUnreadBadge,
  isOptimisticMessageId,
  isSameCalendarDay,
  markOptimisticMessageFailed,
  MAX_CHAT_MESSAGE_LENGTH,
  mergeUniqueMessages,
  OPTIMISTIC_MESSAGE_PREFIX,
  reconcileOptimisticMessage,
  removeMessageById,
  removeOptimisticMessage,
  shouldGroupWithPrevious,
  type ChatDeleteMessageResponse,
  type ChatLastMessage,
  type ChatMessage,
  type ChatMessagesPage,
  type ChatShareableAssignment,
  type ChatShareableResult,
  type ChatThread,
  type ChatThreadFilter,
} from "@/lib/chat-types";
import { cn } from "@/lib/utils";
import { MessageBubble } from "./MessageBubble";
import { NewDmDialog } from "./NewDmDialog";
import { ShareCardDialog } from "./ShareCardDialog";
import { VoiceRecorderBar } from "./VoiceRecorderBar";

const MESSAGE_POLL_MS = 8_000;
const THREAD_POLL_MS = 20_000;

export function MessengerView() {
  const t = useTranslations("chat");
  const tr = useTranslations("roles");
  const locale = useLocale();
  const searchParams = useSearchParams();
  const requestedThreadId = searchParams.get("thread");
  const { data: me } = useMe();

  const [threads, setThreads] = React.useState<ChatThread[]>([]);
  const [threadsLoading, setThreadsLoading] = React.useState(true);
  const [filter, setFilter] = React.useState<ChatThreadFilter>("all");
  const [search, setSearch] = React.useState("");
  const [activeThreadId, setActiveThreadId] = React.useState<string | null>(null);
  const [mobileShowChat, setMobileShowChat] = React.useState(false);

  const [messages, setMessages] = React.useState<ChatMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = React.useState(false);
  const [hasMore, setHasMore] = React.useState(false);
  const [nextCursor, setNextCursor] = React.useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = React.useState(false);

  const [draft, setDraft] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [recordingVoice, setRecordingVoice] = React.useState(false);
  const [forwardingId, setForwardingId] = React.useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = React.useState<ChatMessage | null>(null);
  const [deletingId, setDeletingId] = React.useState<string | null>(null);

  const [newDmOpen, setNewDmOpen] = React.useState(false);
  const [shareOpen, setShareOpen] = React.useState(false);

  const messagesEndRef = React.useRef<HTMLDivElement | null>(null);
  const latestMessageIdRef = React.useRef<string | null>(null);
  const activeThreadIdRef = React.useRef<string | null>(null);
  const messagesLoadingRef = React.useRef(false);
  const threadsAbortRef = React.useRef<AbortController | null>(null);
  const olderAbortRef = React.useRef<AbortController | null>(null);
  const appliedRequestedThreadRef = React.useRef<string | null>(null);

  const resolveErrorToast = React.useCallback(
    (err: unknown, fallback: string) => {
      if (err instanceof ApiError) {
        const detail = err.message?.trim();
        if (detail) {
          if (err.status >= 400 && err.status < 500) {
            return detail;
          }
          return detail === fallback ? fallback : `${fallback} (${detail})`;
        }
      } else if (err instanceof Error && err.message?.trim()) {
        const detail = err.message.trim();
        return detail === fallback ? fallback : `${fallback} (${detail})`;
      }
      return fallback;
    },
    [],
  );

  React.useEffect(() => {
    activeThreadIdRef.current = activeThreadId;
  }, [activeThreadId]);

  React.useEffect(() => {
    messagesLoadingRef.current = messagesLoading;
  }, [messagesLoading]);

  React.useEffect(() => {
    const confirmed = [...messages].reverse().find((m) => !isOptimisticMessageId(m.id));
    latestMessageIdRef.current = confirmed ? confirmed.id : null;
  }, [messages]);

  const activeThread = React.useMemo(
    () => threads.find((item) => item.id === activeThreadId) ?? null,
    [threads, activeThreadId],
  );

  const filteredThreads = React.useMemo(
    () => filterChatThreads(threads, filter, search),
    [threads, filter, search],
  );

  const userRole = me?.user?.role;
  const isStaff = userRole === "teacher" || userRole === "admin" || userRole === "super_admin";

  const scrollToBottom = React.useCallback((behavior: ScrollBehavior = "smooth") => {
    window.requestAnimationFrame(() => {
      messagesEndRef.current?.scrollIntoView?.({ behavior, block: "end" });
    });
  }, []);

  const markThreadRead = React.useCallback(async (threadId: string) => {
    try {
      await api.post(`/chat/threads/${encodeURIComponent(threadId)}/read`, {});
      setThreads((prev) =>
        prev.map((item) => (item.id === threadId ? { ...item, unreadCount: 0 } : item)),
      );
      notifyChatUnreadRefresh();
    } catch {
      // ignore non-critical mark-read error
    }
  }, []);

  const loadThreads = React.useCallback(
    async (initial = false) => {
      threadsAbortRef.current?.abort();
      const controller = new AbortController();
      threadsAbortRef.current = controller;
      if (initial) setThreadsLoading(true);
      try {
        const res = await api.get<{ threads: ChatThread[] }>("/chat/threads", undefined, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        const list = Array.isArray(res?.threads) ? res.threads : [];
        setThreads(list);
        setActiveThreadId((prev) => {
          if (
            requestedThreadId &&
            appliedRequestedThreadRef.current !== requestedThreadId &&
            list.some((item) => item.id === requestedThreadId)
          ) {
            appliedRequestedThreadRef.current = requestedThreadId;
            return requestedThreadId;
          }
          if (prev && list.some((item) => item.id === prev)) return prev;
          return list[0]?.id ?? null;
        });
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        if (initial) toast.error(resolveErrorToast(err, t("loadThreadsFailed")));
      } finally {
        if (threadsAbortRef.current === controller) {
          threadsAbortRef.current = null;
        }
        if (initial && !controller.signal.aborted) setThreadsLoading(false);
      }
    },
    [requestedThreadId, resolveErrorToast, t],
  );

  React.useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void loadThreads(true);
    });
    return () => {
      active = false;
      threadsAbortRef.current?.abort();
      threadsAbortRef.current = null;
    };
  }, [loadThreads]);

  // Honor deep-link `?thread=<id>` changes when navigating from the Command Palette
  React.useEffect(() => {
    if (!requestedThreadId || appliedRequestedThreadRef.current === requestedThreadId) return;
    if (threads.some((item) => item.id === requestedThreadId)) {
      appliedRequestedThreadRef.current = requestedThreadId;
      void Promise.resolve().then(() => {
        setActiveThreadId(requestedThreadId);
        setMobileShowChat(true);
      });
    }
  }, [requestedThreadId, threads]);

  // Periodic background refresh of thread list when tab is visible
  React.useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadThreads(false);
      }
    }, THREAD_POLL_MS);
    return () => window.clearInterval(timer);
  }, [loadThreads]);

  // Load messages when active thread changes (abort any prior load or older-page fetch)
  React.useEffect(() => {
    olderAbortRef.current?.abort();
    olderAbortRef.current = null;
    latestMessageIdRef.current = null;

    if (!activeThreadId) {
      void Promise.resolve().then(() => {
        setMessages([]);
        setHasMore(false);
        setNextCursor(null);
        setLoadingOlder(false);
      });
      return;
    }

    const controller = new AbortController();
    const threadId = activeThreadId;

    const loadInitialMessages = async () => {
      await Promise.resolve();
      if (controller.signal.aborted) return;
      messagesLoadingRef.current = true;
      setMessagesLoading(true);
      setRecordingVoice(false);
      setLoadingOlder(false);

      try {
        const page = await api.get<ChatMessagesPage>(
          `/chat/threads/${encodeURIComponent(threadId)}/messages`,
          { limit: 30 },
          { signal: controller.signal },
        );
        if (controller.signal.aborted || !page) return;
        const list = Array.isArray(page.messages) ? page.messages : [];
        const latest = [...list].reverse().find((m) => !isOptimisticMessageId(m.id));
        latestMessageIdRef.current = latest ? latest.id : null;
        setMessages(list);
        setHasMore(Boolean(page.hasMore));
        setNextCursor(page.nextCursor ?? null);
        if (page.thread) {
          setThreads((prev) =>
            prev.map((item) => (item.id === page.thread.id ? { ...item, ...page.thread } : item)),
          );
        }
        scrollToBottom("auto");
        void markThreadRead(threadId);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        toast.error(resolveErrorToast(err, t("loadMessagesFailed")));
      } finally {
        if (!controller.signal.aborted) {
          messagesLoadingRef.current = false;
          setMessagesLoading(false);
        }
      }
    };

    void loadInitialMessages();

    return () => {
      controller.abort();
      olderAbortRef.current?.abort();
      olderAbortRef.current = null;
    };
  }, [activeThreadId, markThreadRead, resolveErrorToast, scrollToBottom, t]);

  // Lightweight incremental polling for active thread messages
  React.useEffect(() => {
    if (!activeThreadId) return;
    let pollController: AbortController | null = null;
    let authStopped = false;

    const poll = async () => {
      if (authStopped) return;
      if (document.visibilityState !== "visible") return;
      if (messagesLoadingRef.current) return;
      const currentId = activeThreadIdRef.current;
      if (!currentId || currentId !== activeThreadId) return;
      if (pollController) return;

      const controller = new AbortController();
      pollController = controller;
      const after = latestMessageIdRef.current;
      try {
        const page = await api.get<ChatMessagesPage>(
          `/chat/threads/${encodeURIComponent(currentId)}/messages`,
          after ? { after, limit: 50 } : { limit: 30 },
          { signal: controller.signal },
        );
        if (controller.signal.aborted || !page || activeThreadIdRef.current !== currentId) return;
        const incoming = Array.isArray(page.messages) ? page.messages : [];
        if (incoming.length > 0) {
          setMessages((prev) => mergeUniqueMessages(prev, incoming, "append"));
          scrollToBottom("smooth");
          void markThreadRead(currentId);
          void loadThreads(false);
        }
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        if (err instanceof ApiError && (err.status === 401 || err.status === 403 || err.status === 404)) {
          authStopped = true;
        }
        // transient network / 429 hiccups silently retry next tick
      } finally {
        if (pollController === controller) {
          pollController = null;
        }
      }
    };

    const timer = window.setInterval(() => {
      void poll();
    }, MESSAGE_POLL_MS);

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void poll();
        void loadThreads(false);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      pollController?.abort();
      pollController = null;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [activeThreadId, loadThreads, markThreadRead, scrollToBottom]);

  const handleLoadOlder = async () => {
    const requestThreadId = activeThreadId;
    if (!requestThreadId || !nextCursor || loadingOlder) return;
    olderAbortRef.current?.abort();
    const controller = new AbortController();
    olderAbortRef.current = controller;
    setLoadingOlder(true);
    try {
      const page = await api.get<ChatMessagesPage>(
        `/chat/threads/${encodeURIComponent(requestThreadId)}/messages`,
        { before: nextCursor, limit: 30 },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || !page || activeThreadIdRef.current !== requestThreadId) return;
      const older = Array.isArray(page.messages) ? page.messages : [];
      setMessages((prev) => mergeUniqueMessages(prev, older, "prepend"));
      setHasMore(Boolean(page.hasMore));
      setNextCursor(page.nextCursor ?? null);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      toast.error(resolveErrorToast(err, t("loadMessagesFailed")));
    } finally {
      if (olderAbortRef.current === controller) {
        olderAbortRef.current = null;
      }
      if (!controller.signal.aborted && activeThreadIdRef.current === requestThreadId) {
        setLoadingOlder(false);
      }
    }
  };

  const updateThreadPreview = React.useCallback(
    (msg: ChatMessage) => {
      setThreads((prev) => {
        const updated = prev.map((item) =>
          item.id === msg.threadId
            ? {
                ...item,
                unreadCount: 0,
                lastMessageAt: msg.createdAt,
                lastMessage: {
                  id: msg.id,
                  kind: msg.kind,
                  senderId: msg.senderId,
                  senderName: msg.senderName,
                  preview:
                    msg.kind === "voice"
                      ? t("voiceNoteLabel")
                      : msg.body ||
                        String((msg.metadata as { title?: string })?.title || ""),
                  createdAt: msg.createdAt,
                },
              }
            : item,
        );
        return updated.sort((a, b) =>
          (b.lastMessageAt || b.createdAt).localeCompare(a.lastMessageAt || a.createdAt),
        );
      });
    },
    [t],
  );

  const appendSentMessage = React.useCallback(
    (msg: ChatMessage) => {
      if (activeThreadIdRef.current === msg.threadId) {
        setMessages((prev) => mergeUniqueMessages(prev, [msg], "append"));
        scrollToBottom("smooth");
      }
      updateThreadPreview(msg);
      notifyChatUnreadRefresh();
    },
    [scrollToBottom, updateThreadPreview],
  );

  const sendTextOptimistically = React.useCallback(
    async (threadId: string, text: string, retryTempId?: string) => {
      const tempId =
        retryTempId ??
        `${OPTIMISTIC_MESSAGE_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      const optimistic = createOptimisticTextMessage({
        tempId,
        threadId,
        senderId: me?.user?.id ?? "me",
        senderName: me?.user?.name ?? "",
        senderRole: me?.user?.role ?? "student",
        body: text,
      });

      if (retryTempId) {
        setMessages((prev) =>
          prev.map((m) => (m.id === retryTempId ? { ...m, deliveryStatus: "sending" } : m)),
        );
      } else {
        setMessages((prev) => [...prev, optimistic]);
        scrollToBottom("smooth");
      }

      try {
        const sent = await api.post<ChatMessage>(
          `/chat/threads/${encodeURIComponent(threadId)}/messages`,
          { kind: "text", body: text },
        );
        if (activeThreadIdRef.current === threadId) {
          setMessages((prev) => reconcileOptimisticMessage(prev, tempId, sent));
        }
        updateThreadPreview(sent);
        notifyChatUnreadRefresh();
      } catch (err) {
        if (activeThreadIdRef.current === threadId) {
          setMessages((prev) => markOptimisticMessageFailed(prev, tempId));
        }
        toast.error(resolveErrorToast(err, t("sendFailed")));
      }
    },
    [me?.user?.id, me?.user?.name, me?.user?.role, resolveErrorToast, scrollToBottom, t, updateThreadPreview],
  );

  const handleSendText = async () => {
    if (!activeThreadId || sending) return;
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    setSending(true);
    try {
      await sendTextOptimistically(activeThreadId, text);
    } finally {
      setSending(false);
    }
  };

  const handleRetryMessage = (failedMsg: ChatMessage) => {
    if (!activeThreadId || !failedMsg.body.trim()) return;
    void sendTextOptimistically(activeThreadId, failedMsg.body.trim(), failedMsg.id);
  };

  const handleDismissFailedMessage = (tempId: string) => {
    setMessages((prev) => removeOptimisticMessage(prev, tempId));
  };

  const handleSendVoice = async (blob: Blob, durationSec: number, ext: string) => {
    if (!activeThreadId) return;
    const form = new FormData();
    form.append("audio", blob, `voice-note.${ext}`);
    form.append("durationSec", String(durationSec));
    const sent = await api.post<ChatMessage>(
      `/chat/threads/${encodeURIComponent(activeThreadId)}/voice`,
      form,
    );
    setRecordingVoice(false);
    appendSentMessage(sent);
    toast.success(t("voiceSent"));
  };

  const handleShareAssignment = async (item: ChatShareableAssignment, note: string) => {
    if (!activeThreadId) return;
    const sent = await api.post<ChatMessage>(
      `/chat/threads/${encodeURIComponent(activeThreadId)}/messages`,
      {
        kind: "assignment_card",
        body: note,
        metadata: item,
      },
    );
    appendSentMessage(sent);
  };

  const handleShareResult = async (item: ChatShareableResult, note: string) => {
    if (!activeThreadId) return;
    const sent = await api.post<ChatMessage>(
      `/chat/threads/${encodeURIComponent(activeThreadId)}/messages`,
      {
        kind: "result_card",
        body: note,
        metadata: item,
      },
    );
    appendSentMessage(sent);
  };

  const handleForwardTelegram = async (messageId: string) => {
    if (forwardingId) return;
    setForwardingId(messageId);
    try {
      const res = await api.post<{
        forwarded: boolean;
        alreadyForwarded: boolean;
        forwardedAt: string;
        chatTitle: string;
      }>(`/chat/messages/${encodeURIComponent(messageId)}/forward-telegram`, {});
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                telegramForwardedAt: res.forwardedAt || new Date().toISOString(),
                telegramChatTitle: res.chatTitle || m.telegramChatTitle,
              }
            : m,
        ),
      );
      toast.success(res.alreadyForwarded ? t("alreadyForwardedToast") : t("forwardedToast"));
    } catch (err) {
      toast.error(resolveErrorToast(err, t("forwardTelegramFailed")));
    } finally {
      setForwardingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    const target = pendingDelete;
    if (!target || deletingId) return;

    setPendingDelete(null);
    setDeletingId(target.id);

    const prevMessages = messages;
    const prevThreads = threads;
    const nextMessages = removeMessageById(prevMessages, target.id);
    const optimisticLast = nextMessages[nextMessages.length - 1] ?? null;
    const optimisticPreview: ChatLastMessage | null = optimisticLast
      ? {
          id: optimisticLast.id,
          kind: optimisticLast.kind,
          senderId: optimisticLast.senderId,
          senderName: optimisticLast.senderName,
          preview:
            optimisticLast.kind === "voice"
              ? t("voiceNoteLabel")
              : optimisticLast.body ||
                String((optimisticLast.metadata as { title?: string })?.title || ""),
          createdAt: optimisticLast.createdAt,
        }
      : null;

    setMessages(nextMessages);
    setThreads((prev) =>
      applyMessageDeletedToThreads(
        prev,
        target.threadId,
        optimisticPreview,
        optimisticLast ? optimisticLast.createdAt : null,
      ),
    );

    try {
      const res = await api.delete<ChatDeleteMessageResponse>(
        `/chat/messages/${encodeURIComponent(target.id)}`,
      );
      setThreads((prev) =>
        applyMessageDeletedToThreads(
          prev,
          res?.threadId || target.threadId,
          res?.lastMessage ?? null,
          res?.lastMessageAt ?? null,
        ),
      );
      notifyChatUnreadRefresh();
      toast.success(t("messageDeleted"));
    } catch (err) {
      if (activeThreadIdRef.current === target.threadId) {
        setMessages(prevMessages);
      }
      setThreads(prevThreads);
      toast.error(resolveErrorToast(err, t("deleteMessageFailed")));
    } finally {
      setDeletingId(null);
    }
  };

  const handleSelectThread = (thread: ChatThread) => {
    setActiveThreadId(thread.id);
    setMobileShowChat(true);
  };

  const handleDmOpened = (thread: ChatThread) => {
    setThreads((prev) => {
      const exists = prev.some((item) => item.id === thread.id);
      if (exists) return prev.map((item) => (item.id === thread.id ? thread : item));
      return [thread, ...prev];
    });
    setActiveThreadId(thread.id);
    setMobileShowChat(true);
  };

  const unreadCounts = React.useMemo(() => {
    let group = 0;
    let direct = 0;
    for (const item of threads) {
      if (item.type === "group") group += item.unreadCount;
      else direct += item.unreadCount;
    }
    return { all: group + direct, group, direct };
  }, [threads]);

  const filterTabs: Array<{ id: ChatThreadFilter; label: string; unread: number }> = [
    { id: "all", label: t("filterAll"), unread: unreadCounts.all },
    { id: "group", label: t("filterGroups"), unread: unreadCounts.group },
    { id: "direct", label: t("filterDirect"), unread: unreadCounts.direct },
  ];

  const canForwardInActive = Boolean(
    isStaff && activeThread?.type === "group" && activeThread.telegramBound,
  );

  const canModerateActive = Boolean(
    activeThread &&
      (userRole === "admin" ||
        userRole === "super_admin" ||
        (activeThread.type === "group" &&
          userRole === "teacher" &&
          activeThread.teacherId === me?.user?.id)),
  );

  const deletePreviewText = pendingDelete
    ? pendingDelete.body ||
      (pendingDelete.kind === "voice"
        ? t("voiceNoteLabel")
        : String((pendingDelete.metadata as { title?: string })?.title || ""))
    : "";

  return (
    <div className="mx-auto flex h-[calc(100dvh-10.5rem)] w-full max-w-6xl min-w-0 flex-col lg:h-[calc(100dvh-7rem)]">
      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 overflow-hidden rounded-card border border-border bg-surface shadow-e1 lg:grid-cols-[340px_minmax(0,1fr)]">
        {/* LEFT PANE: Thread List */}
        <section
          aria-label={t("threadsHeading")}
          className={cn(
            "flex min-h-0 min-w-0 flex-col border-border bg-surface lg:border-r",
            mobileShowChat ? "hidden lg:flex" : "flex",
          )}
        >
          <div className="space-y-3 border-b border-border p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold tracking-tight text-fg">{t("title")}</h2>
                {unreadCounts.all > 0 && (
                  <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-brand px-1.5 text-[11px] font-semibold text-brand-fg tabular-nums">
                    {formatUnreadBadge(unreadCounts.all)}
                  </span>
                )}
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setNewDmOpen(true)}
              >
                <MessageSquarePlus className="size-4" aria-hidden />
                <span>{t("newDm")}</span>
              </Button>
            </div>

            <div
              role="tablist"
              aria-label={t("threadsHeading")}
              className="flex gap-1 rounded-field border border-border bg-bg-subtle p-1"
            >
              {filterTabs.map((item) => {
                const badge = formatUnreadBadge(item.unread);
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={filter === item.id}
                    onClick={() => setFilter(item.id)}
                    className={cn(
                      "flex flex-1 items-center justify-center gap-1.5 rounded-control px-2.5 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                      filter === item.id
                        ? "bg-surface text-fg shadow-e1"
                        : "text-fg-muted hover:text-fg",
                    )}
                  >
                    <span>{item.label}</span>
                    {badge && (
                      <span
                        className={cn(
                          "inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold tabular-nums",
                          filter === item.id
                            ? "bg-brand text-brand-fg"
                            : "bg-surface text-fg-muted",
                        )}
                      >
                        {badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-subtle"
                aria-hidden
              />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("searchThreads")}
                aria-label={t("searchThreads")}
                className="pl-9 pr-8"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  aria-label={t("clearSearch")}
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded-control p-1 text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              )}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {threadsLoading ? (
              <div className="space-y-2 p-2" role="status" aria-label={t("loading")} data-testid="chat-threads-skeleton">
                {[1, 2, 3, 4].map((n) => (
                  <div key={n} className="flex items-center gap-3 rounded-card p-2.5">
                    <Skeleton className="size-10 shrink-0 rounded-full" />
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <Skeleton className="h-3.5 w-28" />
                        <Skeleton className="h-3 w-10" />
                      </div>
                      <Skeleton className="h-3 w-44 max-w-full" />
                    </div>
                  </div>
                ))}
              </div>
            ) : filteredThreads.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2.5 px-4 py-12 text-center">
                <span className="inline-flex size-11 items-center justify-center rounded-full bg-bg-subtle text-fg-subtle">
                  <MessageCircle className="size-5" aria-hidden />
                </span>
                <p className="text-sm font-semibold text-fg">{t("noThreadsTitle")}</p>
                <p className="max-w-[16rem] text-xs text-fg-muted">{t("noThreadsHint")}</p>
              </div>
            ) : (
              <div className="space-y-1">
                {filteredThreads.map((thread) => {
                  const selected = thread.id === activeThreadId;
                  const unread = formatUnreadBadge(thread.unreadCount);
                  const lastPreview = thread.lastMessage?.preview || "";
                  const preview = lastPreview
                    ? thread.type === "group" && thread.lastMessage?.senderName
                      ? `${thread.lastMessage.senderName.split(" ")[0]}: ${lastPreview}`
                      : lastPreview
                    : thread.type === "group"
                      ? t("groupChatEmptyPreview")
                      : t("directChatEmptyPreview");
                  const time = formatMessageTimestamp(
                    thread.lastMessageAt || thread.createdAt,
                    locale,
                  );
                  return (
                    <button
                      key={thread.id}
                      type="button"
                      onClick={() => handleSelectThread(thread)}
                      className={cn(
                        "flex w-full items-center gap-3 rounded-card px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                        selected
                          ? "bg-brand-subtle text-brand-subtle-fg"
                          : "hover:bg-surface-hover",
                      )}
                    >
                      {thread.type === "group" ? (
                        <span
                          className={cn(
                            "inline-flex size-10 shrink-0 items-center justify-center rounded-full",
                            selected
                              ? "bg-brand text-brand-fg"
                              : "bg-brand-subtle text-brand",
                          )}
                        >
                          <Users className="size-4" aria-hidden />
                        </span>
                      ) : (
                        <Avatar
                          name={thread.title}
                          size="md"
                          className={cn(
                            "size-10",
                            selected && "bg-brand text-brand-fg",
                          )}
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <p className="truncate text-sm font-semibold text-fg">
                            {thread.title}
                          </p>
                          {time && (
                            <span className="shrink-0 text-[11px] text-fg-subtle tabular-nums">
                              {time}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center justify-between gap-2">
                          <p
                            className={cn(
                              "truncate text-xs",
                              thread.unreadCount > 0
                                ? "font-medium text-fg"
                                : "text-fg-muted",
                            )}
                          >
                            {preview}
                          </p>
                          {unread && (
                            <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-brand px-1.5 text-[11px] font-semibold text-brand-fg tabular-nums">
                              {unread}
                            </span>
                          )}
                        </div>
                        {thread.type === "group" && thread.telegramBound && (
                          <div className="mt-1">
                            <span className="inline-flex items-center rounded-full border border-border bg-bg-subtle px-2 py-0.5 text-[10px] font-medium text-fg-muted">
                              {t("telegramLinkedBadge")}
                            </span>
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* RIGHT PANE: Active Conversation */}
        <section
          aria-label={t("conversationHeading")}
          className={cn(
            "flex min-h-0 min-w-0 flex-col bg-bg-subtle/40",
            mobileShowChat ? "flex" : "hidden lg:flex",
          )}
        >
          {!activeThread ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3.5 p-6 text-center">
              <span className="inline-flex size-14 items-center justify-center rounded-full bg-brand-subtle text-brand">
                <MessageCircle className="size-7" aria-hidden />
              </span>
              <div className="space-y-1">
                <p className="text-base font-semibold text-fg">{t("selectThreadTitle")}</p>
                <p className="max-w-xs text-sm text-fg-muted">{t("selectThreadHint")}</p>
              </div>
              <Button type="button" size="sm" onClick={() => setNewDmOpen(true)}>
                <MessageSquarePlus className="size-4" aria-hidden />
                <span>{t("newDm")}</span>
              </Button>
            </div>
          ) : (
            <>
              {/* Chat Header */}
              <header className="flex items-center justify-between gap-3 border-b border-border bg-surface px-4 py-3">
                <div className="flex min-w-0 items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setMobileShowChat(false)}
                    aria-label={t("backToThreads")}
                    className="inline-flex size-9 shrink-0 items-center justify-center rounded-control text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand lg:hidden"
                  >
                    <ArrowLeft className="size-5" aria-hidden />
                  </button>
                  {activeThread.type === "group" ? (
                    <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-brand-subtle text-brand">
                      <Users className="size-4" aria-hidden />
                    </span>
                  ) : (
                    <Avatar name={activeThread.title} size="md" className="size-10" />
                  )}
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-semibold text-fg">
                      {activeThread.title}
                    </h3>
                    <p className="truncate text-xs text-fg-muted">
                      {activeThread.type === "group"
                        ? t("groupMembersCount", { count: activeThread.memberCount })
                        : activeThread.peer?.role && tr.has(activeThread.peer.role)
                          ? tr(activeThread.peer.role)
                          : activeThread.subtitle}
                    </p>
                  </div>
                </div>

                {activeThread.type === "group" && activeThread.telegramBound && (
                  <Badge variant="outline" className="shrink-0 text-xs">
                    {t("telegramConnected")}
                  </Badge>
                )}
              </header>

              {/* Messages Timeline */}
              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
                {hasMore && (
                  <div className="mb-3 flex justify-center">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={loadingOlder}
                      onClick={() => void handleLoadOlder()}
                    >
                      {loadingOlder ? t("loading") : t("loadOlder")}
                    </Button>
                  </div>
                )}

                {messagesLoading ? (
                  <div className="space-y-3" role="status" aria-label={t("loading")} data-testid="chat-messages-skeleton">
                    <div className="flex justify-start">
                      <Skeleton className="h-14 w-3/4 max-w-xs rounded-card" />
                    </div>
                    <div className="flex justify-end">
                      <Skeleton className="h-12 w-2/3 max-w-xs rounded-card" />
                    </div>
                    <div className="flex justify-start">
                      <Skeleton className="h-16 w-4/5 max-w-sm rounded-card" />
                    </div>
                    <div className="flex justify-end">
                      <Skeleton className="h-10 w-1/2 max-w-[200px] rounded-card" />
                    </div>
                  </div>
                ) : messages.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-2.5 py-16 text-center">
                    <span className="inline-flex size-12 items-center justify-center rounded-full bg-surface text-fg-subtle shadow-e1">
                      <MessageCircle className="size-6" aria-hidden />
                    </span>
                    <p className="text-sm font-semibold text-fg">{t("noMessagesTitle")}</p>
                    <p className="max-w-xs text-xs text-fg-muted">{t("noMessagesHint")}</p>
                  </div>
                ) : (
                  <div>
                    {messages.map((msg, idx) => {
                      const prev = idx > 0 ? messages[idx - 1] : undefined;
                      const showDayDivider =
                        idx === 0 || !isSameCalendarDay(prev?.createdAt, msg.createdAt);
                      const dayLabel = showDayDivider
                        ? formatChatDayLabel(
                            msg.createdAt,
                            locale,
                            t("today"),
                            t("yesterday"),
                          )
                        : "";
                      const grouped = !showDayDivider && shouldGroupWithPrevious(prev, msg);
                      const canDeleteMsg =
                        !isOptimisticMessageId(msg.id) &&
                        msg.kind !== "system" &&
                        (msg.canDelete ?? (msg.isOwn || canModerateActive));

                      return (
                        <React.Fragment key={msg.id}>
                          {showDayDivider && dayLabel && (
                            <div className="my-4 flex items-center justify-center first:mt-0">
                              <span className="rounded-full border border-border bg-surface px-3 py-0.5 text-[11px] font-medium text-fg-muted shadow-e1">
                                {dayLabel}
                              </span>
                            </div>
                          )}
                          <MessageBubble
                            message={msg}
                            isGroupThread={activeThread.type === "group"}
                            groupedWithPrevious={grouped}
                            canForwardToTelegram={canForwardInActive}
                            canDelete={canDeleteMsg}
                            forwarding={forwardingId === msg.id}
                            deleting={deletingId === msg.id}
                            onForwardTelegram={(id) => void handleForwardTelegram(id)}
                            onRequestDelete={(m) => setPendingDelete(m)}
                            onRetryMessage={handleRetryMessage}
                            onDismissMessage={handleDismissFailedMessage}
                          />
                        </React.Fragment>
                      );
                    })}
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Composer */}
              <footer className="sticky bottom-0 z-10 border-t border-border bg-surface p-2.5 sm:p-3">
                {recordingVoice ? (
                  <VoiceRecorderBar
                    disabled={sending}
                    onSendVoice={handleSendVoice}
                    onCancel={() => setRecordingVoice(false)}
                  />
                ) : (
                  <div className="flex items-end gap-1.5 sm:gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setShareOpen(true)}
                      title={t("shareCardButton")}
                      aria-label={t("shareCardButton")}
                      className="size-11 shrink-0 p-0 sm:size-10"
                    >
                      <Share2 className="size-4" aria-hidden />
                    </Button>

                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setRecordingVoice(true)}
                      title={t("recordVoiceButton")}
                      aria-label={t("recordVoiceButton")}
                      className="size-11 shrink-0 p-0 sm:size-10"
                    >
                      <Mic className="size-4" aria-hidden />
                    </Button>

                    <textarea
                      value={draft}
                      onChange={(e) => setDraft(e.target.value.slice(0, MAX_CHAT_MESSAGE_LENGTH))}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          void handleSendText();
                        }
                      }}
                      rows={1}
                      placeholder={t("composerPlaceholder")}
                      aria-label={t("composerPlaceholder")}
                      className="max-h-32 min-h-[44px] sm:min-h-[40px] min-w-0 flex-1 resize-none rounded-field border border-input-border bg-bg px-3 py-2.5 sm:py-2 text-sm text-fg placeholder:text-fg-subtle transition-colors focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                    />

                    <Button
                      type="button"
                      size="sm"
                      disabled={sending || !draft.trim()}
                      onClick={() => void handleSendText()}
                      aria-label={t("send")}
                      className="h-11 sm:h-10 shrink-0 px-3.5"
                    >
                      <Send className="size-4" aria-hidden />
                      <span className="hidden sm:inline">{t("send")}</span>
                    </Button>
                  </div>
                )}
              </footer>
            </>
          )}
        </section>
      </div>

      <Dialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => {
          if (!open && !deletingId) setPendingDelete(null);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <div className="flex items-center gap-2.5">
              <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-control bg-danger-bg text-danger">
                <Trash2 className="size-4" aria-hidden />
              </span>
              <div className="min-w-0">
                <DialogTitle>{t("deleteConfirmTitle")}</DialogTitle>
                <DialogDescription className="mt-0.5">{t("deleteConfirmHint")}</DialogDescription>
              </div>
            </div>
          </DialogHeader>
          {deletePreviewText && (
            <DialogBody>
              <p className="line-clamp-3 rounded-control border border-border bg-bg-subtle px-3 py-2 text-xs text-fg-muted">
                {deletePreviewText}
              </p>
            </DialogBody>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              autoFocus
              disabled={Boolean(deletingId)}
              onClick={() => setPendingDelete(null)}
            >
              {t("cancel")}
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={Boolean(deletingId)}
              onClick={() => void handleConfirmDelete()}
            >
              {deletingId ? t("deleting") : t("deleteConfirmAction")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <NewDmDialog
        open={newDmOpen}
        onOpenChange={setNewDmOpen}
        onThreadOpened={handleDmOpened}
      />

      <ShareCardDialog
        open={shareOpen}
        threadId={activeThreadId}
        onOpenChange={setShareOpen}
        onShareAssignment={handleShareAssignment}
        onShareResult={handleShareResult}
      />
    </div>
  );
}
