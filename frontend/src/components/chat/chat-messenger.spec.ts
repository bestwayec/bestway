import { describe, expect, it } from "vitest";
import {
  createOptimisticTextMessage,
  filterChatThreads,
  formatUnreadBadge,
  formatVoiceDuration,
  isOptimisticMessageId,
  markOptimisticMessageFailed,
  MAX_VOICE_BYTES,
  mergeUniqueMessages,
  reconcileOptimisticMessage,
  removeOptimisticMessage,
  resolveChatAudioSrc,
  resolveSafeCardHref,
  validateVoiceBlobSize,
  type ChatMessage,
  type ChatThread,
} from "@/lib/chat-types";
import { groupedNavForRole, navForRole } from "@/lib/nav";

const SAMPLE_THREADS: ChatThread[] = [
  {
    id: "t-group-1",
    type: "group",
    title: "IELTS Band 8 Morning",
    subtitle: "Teacher Ali",
    groupId: "g-1",
    teacherId: "u-teacher",
    memberCount: 14,
    telegramBound: true,
    telegramChatTitle: "IELTS Band 8 TG",
    peer: null,
    unreadCount: 3,
    lastMessage: {
      id: "m-1",
      kind: "text",
      senderId: "u-teacher",
      senderName: "Teacher Ali",
      preview: "Submit Task 2 essay tonight",
      createdAt: "2026-12-14T10:00:00Z",
    },
    lastMessageAt: "2026-12-14T10:00:00Z",
    createdAt: "2026-12-01T10:00:00Z",
  },
  {
    id: "t-dm-1",
    type: "direct",
    title: "Aziza Karimova",
    subtitle: "student",
    groupId: null,
    teacherId: null,
    memberCount: 2,
    telegramBound: false,
    telegramChatTitle: "",
    peer: { id: "u-student-1", name: "Aziza Karimova", role: "student" },
    unreadCount: 0,
    lastMessage: {
      id: "m-2",
      kind: "voice",
      senderId: "u-student-1",
      senderName: "Aziza Karimova",
      preview: "Voice note (42s)",
      createdAt: "2026-12-14T09:00:00Z",
    },
    lastMessageAt: "2026-12-14T09:00:00Z",
    createdAt: "2026-12-02T10:00:00Z",
  },
];

describe("chat-messenger helpers", () => {
  it("filters threads by tab (all / group / direct) and search query", () => {
    expect(filterChatThreads(SAMPLE_THREADS, "all", "")).toHaveLength(2);
    expect(filterChatThreads(SAMPLE_THREADS, "group", "").map((t) => t.id)).toEqual(["t-group-1"]);
    expect(filterChatThreads(SAMPLE_THREADS, "direct", "").map((t) => t.id)).toEqual(["t-dm-1"]);
    expect(filterChatThreads(SAMPLE_THREADS, "all", "essay").map((t) => t.id)).toEqual(["t-group-1"]);
    expect(filterChatThreads(SAMPLE_THREADS, "all", "aziza").map((t) => t.id)).toEqual(["t-dm-1"]);
    expect(filterChatThreads(SAMPLE_THREADS, "group", "aziza")).toEqual([]);
  });

  it("formats voice note durations clamped to 0..60 seconds", () => {
    expect(formatVoiceDuration(0)).toBe("0:00");
    expect(formatVoiceDuration(9)).toBe("0:09");
    expect(formatVoiceDuration(45)).toBe("0:45");
    expect(formatVoiceDuration(60)).toBe("1:00");
    expect(formatVoiceDuration(120)).toBe("1:00");
    expect(formatVoiceDuration(-5)).toBe("0:00");
  });

  it("maps backend voice audio URLs to the authenticated Next.js backend proxy", () => {
    expect(resolveChatAudioSrc("/v1/chat/messages/msg-1/audio")).toBe("/api/backend/chat/messages/msg-1/audio");
    expect(resolveChatAudioSrc("/api/v1/chat/messages/msg-1/audio")).toBe("/api/backend/chat/messages/msg-1/audio");
    expect(resolveChatAudioSrc("/api/backend/chat/messages/msg-1/audio")).toBe("/api/backend/chat/messages/msg-1/audio");
    expect(resolveChatAudioSrc("https://evil.example/a.mp3")).toBe("");
    expect(resolveChatAudioSrc(null)).toBe("");
  });

  it("sanitizes clickable assignment/result card hrefs against open redirects and javascript URLs", () => {
    expect(resolveSafeCardHref("/vocabulary/runner?assignmentId=abc", "/homework")).toBe(
      "/vocabulary/runner?assignmentId=abc",
    );
    expect(resolveSafeCardHref("/mock/attempt/att-9", "/profile")).toBe("/mock/attempt/att-9");
    expect(resolveSafeCardHref("javascript:alert(1)", "/homework")).toBe("/homework");
    expect(resolveSafeCardHref("//evil.example/phish", "/profile")).toBe("/profile");
    expect(resolveSafeCardHref("https://evil.example", "/homework")).toBe("/homework");
  });

  it("validates voice blob sizes against the 5 MB limit", () => {
    expect(validateVoiceBlobSize(0)).toBe("empty");
    expect(validateVoiceBlobSize(-10)).toBe("empty");
    expect(validateVoiceBlobSize(128_000)).toBe("ok");
    expect(validateVoiceBlobSize(MAX_VOICE_BYTES)).toBe("ok");
    expect(validateVoiceBlobSize(MAX_VOICE_BYTES + 1)).toBe("too_large");
  });

  it("formats unread badge counts cleanly with 99+ cap", () => {
    expect(formatUnreadBadge(0)).toBe("");
    expect(formatUnreadBadge(-2)).toBe("");
    expect(formatUnreadBadge(7)).toBe("7");
    expect(formatUnreadBadge(99)).toBe("99");
    expect(formatUnreadBadge(140)).toBe("99+");
  });

  it("deduplicates messages when appending incremental polls or prepending older pages", () => {
    const makeMsg = (id: string, body: string): ChatMessage => ({
      id,
      threadId: "t-1",
      senderId: "u-1",
      senderName: "Teacher",
      senderRole: "teacher",
      isOwn: true,
      kind: "text",
      body,
      audioUrl: null,
      audioDurationSec: null,
      metadata: {},
      telegramForwardedAt: null,
      telegramChatTitle: null,
      createdAt: "2026-12-14T10:00:00Z",
      editedAt: null,
      deletedAt: null,
    });
    const m1 = makeMsg("m1", "First");
    const m2 = makeMsg("m2", "Second");
    const m3 = makeMsg("m3", "Third");

    expect(mergeUniqueMessages([m1, m2], [m2, m3], "append").map((m) => m.id)).toEqual([
      "m1",
      "m2",
      "m3",
    ]);
    expect(mergeUniqueMessages([m2, m3], [m1, m2], "prepend").map((m) => m.id)).toEqual([
      "m1",
      "m2",
      "m3",
    ]);
  });

  it("exposes /messages in navigation for student, teacher, admin, super_admin, but not parent", () => {
    for (const role of ["student", "teacher", "admin", "super_admin"] as const) {
      expect(navForRole(role).some((item) => item.href === "/messages")).toBe(true);
    }
    expect(navForRole("parent").some((item) => item.href === "/messages")).toBe(false);
    expect(
      groupedNavForRole("teacher")
        .sections.find((s) => s.id === "learning")
        ?.items.some((i) => i.href === "/messages"),
    ).toBe(true);
  });

  it("handles optimistic text message send, server reconciliation, failure marking, and rollback", () => {
    const tempId = "optimistic-1700000000-abc";
    const optimistic = createOptimisticTextMessage({
      tempId,
      threadId: "t-group-1",
      senderId: "u-1",
      senderName: "Teacher Ali",
      senderRole: "teacher",
      body: "Great job today!",
      createdAt: "2026-12-14T10:05:00Z",
    });

    expect(isOptimisticMessageId(optimistic.id)).toBe(true);
    expect(optimistic.deliveryStatus).toBe("sending");
    expect(optimistic.isOwn).toBe(true);

    const serverMsg: ChatMessage = {
      ...optimistic,
      id: "msg-server-42",
      deliveryStatus: undefined,
    };

    // Reconcile replaces optimistic placeholder with server-confirmed message
    const reconciled = reconcileOptimisticMessage([optimistic], tempId, serverMsg);
    expect(reconciled).toHaveLength(1);
    expect(reconciled[0].id).toBe("msg-server-42");
    expect(reconciled[0].deliveryStatus).toBeUndefined();

    // Deduplicates cleanly if background polling already appended serverMsg before reconcile ran
    const deduped = reconcileOptimisticMessage([optimistic, serverMsg], tempId, serverMsg);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].id).toBe("msg-server-42");

    // Marks failed on error and rolls back cleanly on dismiss
    const failed = markOptimisticMessageFailed([optimistic], tempId);
    expect(failed[0].deliveryStatus).toBe("failed");
    expect(removeOptimisticMessage(failed, tempId)).toEqual([]);
  });
});
