// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api-client";

const apiGet = vi.fn();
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

import { notifyChatUnreadRefresh, useChatUnread } from "./use-chat-unread";
import type { Role } from "@/lib/types";

function Harness({ role }: { role: Role | null }) {
  const counts = useChatUnread(role);
  return React.createElement(
    "div",
    { "data-testid": "counts" },
    `${counts.totalUnread}:${counts.groupUnread}:${counts.directUnread}`,
  );
}

describe("useChatUnread", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(async () => {
    apiGet.mockReset();
    if (root) {
      await act(async () => root!.unmount());
      root = null;
    }
    if (host) {
      host.remove();
      host = null;
    }
  });

  async function renderRole(role: Role | null) {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(React.createElement(Harness, { role }));
    });
    return host;
  }

  it("aborts a stale in-flight poll when notifyChatUnreadRefresh fires", async () => {
    let firstSignal: AbortSignal | undefined;
    let resolveFirst!: (val: unknown) => void;

    apiGet
      .mockImplementationOnce((_path: string, _query: unknown, opts?: { signal?: AbortSignal }) => {
        firstSignal = opts?.signal;
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      })
      .mockResolvedValueOnce({ totalUnread: 0, groupUnread: 0, directUnread: 0 });

    const el = await renderRole("student");
    expect(firstSignal).toBeDefined();
    expect(firstSignal?.aborted).toBe(false);

    // User marks thread read while the first poll is still in flight
    await act(async () => {
      notifyChatUnreadRefresh();
      await Promise.resolve();
    });

    expect(firstSignal?.aborted).toBe(true);

    // Even if the stale first promise resolves late with an old count, it must not overwrite 0
    await act(async () => {
      resolveFirst({ totalUnread: 9, groupUnread: 9, directUnread: 0 });
      await Promise.resolve();
    });

    expect(el.textContent).toBe("0:0:0");
  });

  it("resets counts to zero on 401/403 and aborts in-flight requests on unmount", async () => {
    let signalRef: AbortSignal | undefined;
    apiGet.mockRejectedValueOnce(new ApiError("UNAUTHORIZED", "Expired", 401));

    const el = await renderRole("teacher");
    await act(async () => {
      await Promise.resolve();
    });
    expect(el.textContent).toBe("0:0:0");

    // Re-trigger via refresh event and unmount while pending
    apiGet.mockImplementationOnce((_path: string, _query: unknown, opts?: { signal?: AbortSignal }) => {
      signalRef = opts?.signal;
      return new Promise(() => {});
    });
    await act(async () => {
      notifyChatUnreadRefresh();
      await Promise.resolve();
    });
    expect(signalRef?.aborted).toBe(false);

    await act(async () => {
      root!.unmount();
      root = null;
    });
    expect(signalRef?.aborted).toBe(true);
  });
});
