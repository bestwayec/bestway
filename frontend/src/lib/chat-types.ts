export type ChatThreadType = "group" | "direct";
export type ChatThreadFilter = "all" | "group" | "direct";
export type ChatMessageKind =
  | "text"
  | "voice"
  | "result_card"
  | "assignment_card"
  | "system";

export interface ChatPeer {
  id: string;
  name: string;
  role: string;
}

export interface ChatLastMessage {
  id: string;
  kind: ChatMessageKind;
  senderId: string;
  senderName: string;
  preview: string;
  createdAt: string;
}

export interface ChatThread {
  id: string;
  type: ChatThreadType;
  title: string;
  subtitle: string;
  groupId: string | null;
  teacherId: string | null;
  memberCount: number;
  telegramBound: boolean;
  telegramChatTitle: string;
  peer: ChatPeer | null;
  unreadCount: number;
  lastMessage: ChatLastMessage | null;
  lastMessageAt: string | null;
  createdAt: string;
}

export interface ChatAssignmentCardMeta {
  assignmentId?: string;
  title?: string;
  assignmentType?: string;
  vocabularyActivity?: string;
  dueDate?: string | null;
  groupId?: string | null;
  href?: string;
}

export interface ChatResultCardMeta {
  attemptId?: string;
  title?: string;
  scoreLabel?: string;
  band?: number | null;
  cefrLevel?: string;
  program?: string;
  studentName?: string;
  href?: string;
}

export type ChatDeliveryStatus = "sending" | "failed";

export interface ChatMessage {
  id: string;
  threadId: string;
  senderId: string;
  senderName: string;
  senderRole: string;
  isOwn: boolean;
  /** Server-evaluated delete permission (sender or group teacher/admin). */
  canDelete?: boolean;
  kind: ChatMessageKind;
  body: string;
  audioUrl: string | null;
  audioDurationSec: number | null;
  metadata: Record<string, unknown>;
  telegramForwardedAt: string | null;
  telegramChatTitle: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  /** Client-only optimistic delivery indicator (absent on server-confirmed messages). */
  deliveryStatus?: ChatDeliveryStatus;
}

export interface ChatDeleteMessageResponse {
  deleted: boolean;
  messageId: string;
  threadId: string;
  deletedAt: string | null;
  lastMessage: ChatLastMessage | null;
  lastMessageAt: string | null;
}

export interface ChatMessagesPage {
  thread: ChatThread;
  messages: ChatMessage[];
  hasMore: boolean;
  nextCursor: string | null;
  latestMessageId: string | null;
}

export interface ChatContact {
  id: string;
  name: string;
  role: string;
  groups: string[];
}

export interface ChatShareableAssignment {
  assignmentId: string;
  title: string;
  assignmentType: string;
  vocabularyActivity: string;
  dueDate: string | null;
  groupId: string | null;
  href: string;
}

export interface ChatShareableResult {
  attemptId: string;
  title: string;
  scoreLabel: string;
  band: number | null;
  cefrLevel: string;
  program: string;
  studentName: string;
  href: string;
}

export interface ChatShareables {
  assignments: ChatShareableAssignment[];
  results: ChatShareableResult[];
}

export interface ChatUnreadCount {
  totalUnread: number;
  groupUnread: number;
  directUnread: number;
}

export const MAX_VOICE_DURATION_SECONDS = 60;
export const MAX_VOICE_BYTES = 5 * 1024 * 1024;
export const MAX_CHAT_MESSAGE_LENGTH = 2000;

export function filterChatThreads(
  threads: ChatThread[],
  filter: ChatThreadFilter,
  search: string,
): ChatThread[] {
  const q = search.trim().toLowerCase();
  return threads.filter((thread) => {
    if (filter !== "all" && thread.type !== filter) return false;
    if (!q) return true;
    const title = (thread.title || "").toLowerCase();
    const subtitle = (thread.subtitle || "").toLowerCase();
    const preview = (thread.lastMessage?.preview || "").toLowerCase();
    return title.includes(q) || subtitle.includes(q) || preview.includes(q);
  });
}

export function formatVoiceDuration(seconds: number | null | undefined): string {
  const safe = Math.max(0, Math.min(MAX_VOICE_DURATION_SECONDS, Math.round(seconds ?? 0)));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function resolveChatAudioSrc(audioUrl: string | null | undefined): string {
  if (!audioUrl) return "";
  if (audioUrl.startsWith("/api/backend/")) return audioUrl;
  if (audioUrl.startsWith("/v1/")) return `/api/backend/${audioUrl.slice(4)}`;
  if (audioUrl.startsWith("/api/v1/")) return `/api/backend/${audioUrl.slice(8)}`;
  if (audioUrl.startsWith("/")) return `/api/backend${audioUrl}`;
  return "";
}

export function resolveSafeCardHref(href: unknown, fallback: string): string {
  if (typeof href === "string") {
    const trimmed = href.trim();
    if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.includes("\\")) {
      return trimmed;
    }
  }
  return fallback;
}

export function formatUnreadBadge(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "";
  return count > 99 ? "99+" : String(Math.floor(count));
}

export function validateVoiceBlobSize(sizeBytes: number): "empty" | "too_large" | "ok" {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return "empty";
  if (sizeBytes > MAX_VOICE_BYTES) return "too_large";
  return "ok";
}

export function mergeUniqueMessages(
  existing: ChatMessage[],
  incoming: ChatMessage[],
  position: "prepend" | "append" = "append",
): ChatMessage[] {
  const seen = new Set<string>();
  const combined = position === "prepend" ? [...incoming, ...existing] : [...existing, ...incoming];
  const out: ChatMessage[] = [];
  for (const msg of combined) {
    if (seen.has(msg.id)) continue;
    seen.add(msg.id);
    out.push(msg);
  }
  return out;
}

export function formatMessageTimestamp(iso: string | null | undefined, locale = "en"): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString(locale === "uz" ? "uz-UZ" : "en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  return date.toLocaleDateString(locale === "uz" ? "uz-UZ" : "en-US", {
    month: "short",
    day: "numeric",
  });
}

export const OPTIMISTIC_MESSAGE_PREFIX = "optimistic-";

export function isOptimisticMessageId(id: string): boolean {
  return id.startsWith(OPTIMISTIC_MESSAGE_PREFIX);
}

export function createOptimisticTextMessage(params: {
  tempId: string;
  threadId: string;
  senderId: string;
  senderName: string;
  senderRole: string;
  body: string;
  createdAt?: string;
}): ChatMessage {
  return {
    id: params.tempId,
    threadId: params.threadId,
    senderId: params.senderId,
    senderName: params.senderName,
    senderRole: params.senderRole,
    isOwn: true,
    kind: "text",
    body: params.body,
    audioUrl: null,
    audioDurationSec: null,
    metadata: {},
    telegramForwardedAt: null,
    telegramChatTitle: null,
    createdAt: params.createdAt ?? new Date().toISOString(),
    editedAt: null,
    deletedAt: null,
    deliveryStatus: "sending",
  };
}

/**
 * Replaces an optimistic placeholder with the server-confirmed message,
 * deduplicating cleanly if background polling already delivered the confirmed ID.
 */
export function reconcileOptimisticMessage(
  messages: ChatMessage[],
  tempId: string,
  confirmed: ChatMessage,
): ChatMessage[] {
  const withoutDuplicate = messages.filter((m) => m.id !== confirmed.id || m.id === tempId);
  let replaced = false;
  const next = withoutDuplicate.map((m) => {
    if (m.id === tempId) {
      replaced = true;
      return confirmed;
    }
    return m;
  });
  return replaced ? next : mergeUniqueMessages(next, [confirmed], "append");
}

export function markOptimisticMessageFailed(
  messages: ChatMessage[],
  tempId: string,
): ChatMessage[] {
  return messages.map((m) => (m.id === tempId ? { ...m, deliveryStatus: "failed" } : m));
}

export function removeOptimisticMessage(
  messages: ChatMessage[],
  tempId: string,
): ChatMessage[] {
  return messages.filter((m) => m.id !== tempId);
}

export function removeMessageById(
  messages: ChatMessage[],
  messageId: string,
): ChatMessage[] {
  return messages.filter((m) => m.id !== messageId);
}

export function applyMessageDeletedToThreads(
  threads: ChatThread[],
  threadId: string,
  lastMessage: ChatLastMessage | null,
  lastMessageAt: string | null,
): ChatThread[] {
  return threads
    .map((item) =>
      item.id === threadId
        ? {
            ...item,
            lastMessage,
            lastMessageAt,
          }
        : item,
    )
    .sort((a, b) =>
      (b.lastMessageAt || b.createdAt).localeCompare(a.lastMessageAt || a.createdAt),
    );
}

export function isSameCalendarDay(aIso: string | null | undefined, bIso: string | null | undefined): boolean {
  if (!aIso || !bIso) return false;
  const a = new Date(aIso);
  const b = new Date(bIso);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return false;
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function formatChatDayLabel(
  iso: string | null | undefined,
  locale: string,
  todayLabel: string,
  yesterdayLabel: string,
  now: Date = new Date(),
): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((todayStart - targetStart) / 86_400_000);
  if (diffDays === 0) return todayLabel;
  if (diffDays === 1) return yesterdayLabel;
  return date.toLocaleDateString(locale === "uz" ? "uz-UZ" : "en-US", {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

const GROUP_WINDOW_MS = 5 * 60 * 1000;

export function shouldGroupWithPrevious(
  prev: ChatMessage | undefined,
  curr: ChatMessage,
): boolean {
  if (!prev) return false;
  if (prev.kind === "system" || curr.kind === "system") return false;
  if (prev.senderId !== curr.senderId) return false;
  if (!isSameCalendarDay(prev.createdAt, curr.createdAt)) return false;
  const tPrev = new Date(prev.createdAt).getTime();
  const tCurr = new Date(curr.createdAt).getTime();
  if (Number.isNaN(tPrev) || Number.isNaN(tCurr)) return false;
  return Math.abs(tCurr - tPrev) <= GROUP_WINDOW_MS;
}
