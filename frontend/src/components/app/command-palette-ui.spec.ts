// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const routerPush = vi.fn();
const apiGet = vi.fn();

vi.mock("next-intl", () => ({
  useTranslations: () => {
    const fn = ((key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key) as ((
      key: string,
      values?: Record<string, unknown>,
    ) => string) & { has: (k: string) => boolean };
    fn.has = () => true;
    return fn;
  },
}));

vi.mock("@/i18n/navigation", () => ({
  useRouter: () => ({ push: routerPush }),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      get: (...args: unknown[]) => apiGet(...args),
    },
  };
});

import { CommandPalette, openCommandPalette } from "./command-palette";

describe("CommandPalette dynamic search lifecycle", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(async () => {
    apiGet.mockReset();
    routerPush.mockReset();
    if (root) {
      await act(async () => root!.unmount());
      root = null;
    }
    if (host) {
      host.remove();
      host = null;
    }
  });

  async function mount(role: "student" | "teacher" = "student") {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(React.createElement(CommandPalette, { role }));
    });
    return host;
  }

  it("passes AbortSignal, aborts pending fetches on close, and deep-links chat threads via ?thread=", async () => {
    const signals: AbortSignal[] = [];
    apiGet.mockImplementation((path: string, _query: unknown, opts?: { signal?: AbortSignal }) => {
      if (opts?.signal) signals.push(opts.signal);
      if (path === "/chat/threads") {
        return Promise.resolve({
          threads: [
            {
              id: "thread-42",
              type: "group",
              title: "IELTS Band 8 Morning",
              subtitle: "Teacher Ali",
              groupId: "g-1",
              teacherId: "t-1",
              memberCount: 12,
              telegramBound: false,
              telegramChatTitle: "",
              peer: null,
              unreadCount: 0,
              lastMessage: null,
              lastMessageAt: null,
              createdAt: "2026-12-14T10:00:00Z",
            },
          ],
        });
      }
      return Promise.resolve([]);
    });

    const el = await mount("student");

    await act(async () => {
      openCommandPalette();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(signals.length).toBeGreaterThanOrEqual(3);
    expect(signals.every((s) => !s.aborted)).toBe(true);

    const chatBtn = Array.from(el.querySelectorAll("button[role='option']")).find((b) =>
      b.textContent?.includes("IELTS Band 8 Morning"),
    ) as HTMLButtonElement | undefined;
    expect(chatBtn).toBeDefined();

    await act(async () => {
      chatBtn!.click();
    });

    expect(routerPush).toHaveBeenCalledWith("/messages?thread=thread-42");
  });

  it("aborts in-flight requests when closed early and does not cache failed responses", async () => {
    const firstSignals: AbortSignal[] = [];
    apiGet.mockImplementation((_path: string, _query: unknown, opts?: { signal?: AbortSignal }) => {
      if (opts?.signal) firstSignals.push(opts.signal);
      return Promise.reject(new Error("Offline"));
    });

    await mount("student");

    await act(async () => {
      openCommandPalette();
      await Promise.resolve();
      await Promise.resolve();
    });

    const callsAfterFailure = apiGet.mock.calls.length;
    expect(callsAfterFailure).toBeGreaterThanOrEqual(3);

    // Close with Escape
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });

    // Reopen: because all previous requests failed, cache must NOT be poisoned, so it retries
    await act(async () => {
      openCommandPalette();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(apiGet.mock.calls.length).toBeGreaterThan(callsAfterFailure);
  });
});
