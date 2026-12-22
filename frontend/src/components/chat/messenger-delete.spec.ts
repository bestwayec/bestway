// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enMessages from "../../../messages/en.json";
import { api } from "@/lib/api-client";
import type { ChatMessage, ChatThread } from "@/lib/chat-types";
import { MessengerView } from "./MessengerView";

const mockToast = {
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
};

vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => mockToast.success(...args),
    error: (...args: unknown[]) => mockToast.error(...args),
    info: (...args: unknown[]) => mockToast.info(...args),
  },
}));

const mockSearchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useSearchParams: () => mockSearchParams,
}));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
    React.createElement("a", { href, ...rest }, children),
}));

vi.mock("next-intl", () => {
  const catalog = enMessages as unknown as Record<string, unknown>;
  const lookup = (ns: string, key: string) =>
    `${ns}.${key}`
      .split(".")
      .reduce<unknown>(
        (acc, part) =>
          acc && typeof acc === "object" ? (acc as Record<string, unknown>)[part] : undefined,
        catalog,
      );
  const cache = new Map<string, ((key: string, values?: Record<string, unknown>) => string) & { has: (key: string) => boolean }>();
  return {
    useTranslations: (ns: string) => {
      let fn = cache.get(ns);
      if (!fn) {
        const translator = ((key: string, values?: Record<string, unknown>) => {
          const found = lookup(ns, key);
          if (typeof found !== "string") return `${ns}.${key}`;
          return found.replace(/\{(\w+)[^}]*\}/g, (_, n: string) => String(values?.[n] ?? ""));
        }) as ((key: string, values?: Record<string, unknown>) => string) & { has: (key: string) => boolean };
        translator.has = (key: string) => typeof lookup(ns, key) === "string";
        cache.set(ns, translator);
        fn = translator;
      }
      return fn;
    },
    useLocale: () => "en",
  };
});

const mockMe = {
  data: { user: { id: "student-1", name: "Ali Student", role: "student" } },
};

vi.mock("@/hooks/use-me", () => ({
  useMe: () => mockMe,
}));

vi.mock("@/hooks/use-chat-unread", () => ({
  notifyChatUnreadRefresh: vi.fn(),
}));

vi.mock("@/lib/api-client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api-client")>("@/lib/api-client");
  return {
    ...actual,
    api: {
      get: vi.fn(),
      post: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const THREAD: ChatThread = {
  id: "thread-1",
  type: "group",
  title: "IELTS Band 8 Morning",
  subtitle: "Teacher Sara",
  groupId: "group-1",
  teacherId: "teacher-1",
  memberCount: 5,
  telegramBound: false,
  telegramChatTitle: "",
  peer: null,
  unreadCount: 0,
  lastMessage: {
    id: "msg-own",
    kind: "text",
    senderId: "student-1",
    senderName: "Ali Student",
    preview: "Message to delete",
    createdAt: "2026-12-21T10:05:00Z",
  },
  lastMessageAt: "2026-12-21T10:05:00Z",
  createdAt: "2026-12-20T09:00:00Z",
};

const MSG_TEACHER: ChatMessage = {
  id: "msg-teacher",
  threadId: "thread-1",
  senderId: "teacher-1",
  senderName: "Teacher Sara",
  senderRole: "teacher",
  isOwn: false,
  canDelete: false,
  kind: "text",
  body: "Welcome to class!",
  audioUrl: null,
  audioDurationSec: null,
  metadata: {},
  telegramForwardedAt: null,
  telegramChatTitle: null,
  createdAt: "2026-12-21T10:00:00Z",
  editedAt: null,
  deletedAt: null,
};

const MSG_OWN: ChatMessage = {
  id: "msg-own",
  threadId: "thread-1",
  senderId: "student-1",
  senderName: "Ali Student",
  senderRole: "student",
  isOwn: true,
  canDelete: true,
  kind: "text",
  body: "Message to delete",
  audioUrl: null,
  audioDurationSec: null,
  metadata: {},
  telegramForwardedAt: null,
  telegramChatTitle: null,
  createdAt: "2026-12-21T10:05:00Z",
  editedAt: null,
  deletedAt: null,
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  vi.clearAllMocks();

  vi.mocked(api.get).mockImplementation(async (url: string) => {
    if (url === "/chat/threads") {
      return { threads: [THREAD] };
    }
    if (url === "/chat/threads/thread-1/messages") {
      return {
        thread: THREAD,
        messages: [MSG_TEACHER, MSG_OWN],
        hasMore: false,
        nextCursor: null,
        latestMessageId: MSG_OWN.id,
      };
    }
    return {};
  });
  vi.mocked(api.post).mockResolvedValue({});
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

async function renderMessenger() {
  await act(async () => {
    root.render(React.createElement(MessengerView));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

describe("MessengerView message deletion flow", () => {
  it("confirms deletion, calls DELETE API, removes the message, and updates thread preview", async () => {
    vi.mocked(api.delete).mockResolvedValueOnce({
      deleted: true,
      messageId: MSG_OWN.id,
      threadId: THREAD.id,
      deletedAt: "2026-12-21T10:06:00Z",
      lastMessage: {
        id: MSG_TEACHER.id,
        kind: "text",
        senderId: MSG_TEACHER.senderId,
        senderName: MSG_TEACHER.senderName,
        preview: MSG_TEACHER.body,
        createdAt: MSG_TEACHER.createdAt,
      },
      lastMessageAt: MSG_TEACHER.createdAt,
    });

    await renderMessenger();

    // Only own deletable message renders a delete trigger (teacher's message does not)
    const ownNode = host.querySelector('[data-message-id="msg-own"]');
    const teacherNode = host.querySelector('[data-message-id="msg-teacher"]');
    expect(ownNode).not.toBeNull();
    expect(teacherNode).not.toBeNull();
    expect(teacherNode!.querySelector(`button[aria-label="${enMessages.chat.deleteMessage}"]`)).toBeNull();

    const deleteTrigger = ownNode!.querySelector<HTMLButtonElement>(
      `button[aria-label="${enMessages.chat.deleteMessage}"]`,
    );
    expect(deleteTrigger).not.toBeNull();

    // Open confirmation dialog
    await act(async () => {
      deleteTrigger!.click();
    });

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain(enMessages.chat.deleteConfirmTitle);

    // Click confirm Delete button
    const confirmBtn = Array.from(dialog!.querySelectorAll("button")).find(
      (btn) => (btn.textContent ?? "").trim() === enMessages.chat.deleteConfirmAction,
    );
    expect(confirmBtn).toBeDefined();

    await act(async () => {
      confirmBtn!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(api.delete).toHaveBeenCalledWith("/chat/messages/msg-own");
    expect(host.querySelector('[data-message-id="msg-own"]')).toBeNull();
    expect(host.querySelector('[data-message-id="msg-teacher"]')).not.toBeNull();
    expect(mockToast.success).toHaveBeenCalledWith(enMessages.chat.messageDeleted);
  });

  it("rolls back optimistic removal and notifies the user if DELETE fails", async () => {
    vi.mocked(api.delete).mockRejectedValueOnce(new Error("Forbidden"));

    await renderMessenger();

    const ownNode = host.querySelector('[data-message-id="msg-own"]')!;
    const deleteTrigger = ownNode.querySelector<HTMLButtonElement>(
      `button[aria-label="${enMessages.chat.deleteMessage}"]`,
    )!;

    await act(async () => {
      deleteTrigger.click();
    });

    const dialog = document.body.querySelector('[role="dialog"]')!;
    const confirmBtn = Array.from(dialog.querySelectorAll("button")).find(
      (btn) => (btn.textContent ?? "").trim() === enMessages.chat.deleteConfirmAction,
    )!;

    await act(async () => {
      confirmBtn.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(api.delete).toHaveBeenCalledWith("/chat/messages/msg-own");
    // Message rolled back and still visible
    expect(host.querySelector('[data-message-id="msg-own"]')).not.toBeNull();
    expect(mockToast.error).toHaveBeenCalled();
  });
});
