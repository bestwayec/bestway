// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  findScrollContainer,
  readPanelScroll,
  savePanelScroll,
  scrollElementIntoViewSmart,
  scrollStorageKey,
  waitForElementById,
} from "./smart-scroll";

describe("Smart Scroll Engine 2.0", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("finds the nearest scrollable exam panel and does not scroll the outer document", () => {
    const shell = document.createElement("div");
    shell.setAttribute("data-exam-shell", "");
    const panel = document.createElement("div");
    panel.setAttribute("data-scroll-panel", "");
    panel.style.overflowY = "auto";
    Object.defineProperty(panel, "scrollHeight", { value: 2000, configurable: true });
    Object.defineProperty(panel, "clientHeight", { value: 500, configurable: true });
    const question = document.createElement("div");
    question.id = "q-40";
    panel.appendChild(question);
    shell.appendChild(panel);
    document.body.appendChild(shell);

    expect(findScrollContainer(question)).toBe(panel);

    const panelScrollTo = vi.fn();
    const windowScrollBy = vi.fn();
    panel.scrollTo = panelScrollTo;
    window.scrollBy = windowScrollBy;
    panel.scrollTop = 100;

    panel.getBoundingClientRect = () => ({ top: 100, bottom: 600, left: 0, right: 600, width: 600, height: 500, x: 0, y: 100, toJSON: () => {} });
    question.getBoundingClientRect = () => ({ top: 820, bottom: 900, left: 0, right: 600, width: 600, height: 80, x: 0, y: 820, toJSON: () => {} });

    scrollElementIntoViewSmart(question, { block: "center" });

    expect(panelScrollTo).toHaveBeenCalledTimes(1);
    expect(windowScrollBy).not.toHaveBeenCalled();
    const args = panelScrollTo.mock.calls[0][0];
    expect(args.top).toBeGreaterThan(500);
    expect(args.top).toBeLessThan(800);
  });

  it("accounts for a sticky audio bar inside the same scroll container", () => {
    const panel = document.createElement("div");
    panel.setAttribute("data-scroll-panel", "");
    Object.defineProperty(panel, "scrollHeight", { value: 1800, configurable: true });
    Object.defineProperty(panel, "clientHeight", { value: 500, configurable: true });

    const audio = document.createElement("div");
    audio.setAttribute("data-testid", "listening-sticky-audio");
    const target = document.createElement("div");
    panel.appendChild(audio);
    panel.appendChild(target);
    document.body.appendChild(panel);

    const panelScrollTo = vi.fn();
    panel.scrollTo = panelScrollTo;
    panel.scrollTop = 300;
    panel.getBoundingClientRect = () => ({ top: 80, bottom: 580, left: 0, right: 800, width: 800, height: 500, x: 0, y: 80, toJSON: () => {} });
    audio.getBoundingClientRect = () => ({ top: 80, bottom: 160, left: 0, right: 800, width: 800, height: 80, x: 0, y: 80, toJSON: () => {} });
    target.getBoundingClientRect = () => ({ top: 100, bottom: 150, left: 0, right: 800, width: 800, height: 50, x: 0, y: 100, toJSON: () => {} });

    scrollElementIntoViewSmart(target, { block: "nearest", padding: 16 });
    expect(panelScrollTo).toHaveBeenCalledTimes(1);
    // Relative top = (100 - 80) + 300 = 320; sticky offset = 80; padding = 16 => 320 - 80 - 16 = 224
    expect(panelScrollTo.mock.calls[0][0].top).toBe(224);
  });

  it("scopes saved scroll positions strictly to (attemptId, contentVersion) so stale positions never leak", () => {
    savePanelScroll("attempt-A", 1, "passage:g1", 420);
    expect(readPanelScroll("attempt-A", 1, "passage:g1")).toBe(420);
    // Different contentVersion or attemptId must NOT return stale scroll position
    expect(readPanelScroll("attempt-A", 2, "passage:g1")).toBeNull();
    expect(readPanelScroll("attempt-B", 1, "passage:g1")).toBeNull();
    expect(scrollStorageKey("attempt-A", 1, "passage:g1")).not.toBe(scrollStorageKey("attempt-A", 2, "passage:g1"));
  });

  it("waits across frames until a newly switched passage question renders", () => {
    const callbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      callbacks.push(cb);
      return callbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    const found = vi.fn();
    waitForElementById("q-late", found, 5);
    expect(found).not.toHaveBeenCalled();

    // Frame 1: not yet rendered
    callbacks.shift()!(16);
    expect(found).not.toHaveBeenCalled();

    // Now render it before Frame 2
    const el = document.createElement("div");
    el.id = "q-late";
    document.body.appendChild(el);
    callbacks.shift()!(32);
    expect(found).toHaveBeenCalledWith(el);
  });
});
