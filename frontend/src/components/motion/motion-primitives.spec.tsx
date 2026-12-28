// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reducedMotionState = { current: false };

vi.mock("motion/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("motion/react")>();
  return {
    ...actual,
    useReducedMotion: () => reducedMotionState.current,
  };
});

import {
  AnimatedNumber,
  AnimatedProgressBar,
  CircularProgressRing,
  MotionProvider,
  PageTransition,
  RadarPulseDot,
  Reveal,
  SharedTabPill,
  StaggerGroup,
  StaggerItem,
  SurfaceCard,
} from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  reducedMotionState.current = false;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
});

describe("BestWay motion primitives", () => {
  it("renders AnimatedNumber with decimals, prefix/suffix, and instant display under reduced motion", async () => {
    reducedMotionState.current = true;
    await act(async () => {
      root.render(
        <MotionProvider>
          <AnimatedNumber value={7.5} decimals={1} prefix="Band " suffix="+" />
        </MotionProvider>,
      );
    });
    expect(host.textContent).toBe("Band 7.5+");
  });

  it("renders CircularProgressRing with semantic threshold classes and clamps out-of-range values", async () => {
    await act(async () => {
      root.render(
        <MotionProvider>
          <CircularProgressRing value={88} ariaLabel="Grammar C1" />
          <CircularProgressRing value={62} ariaLabel="Grammar C2" />
          <CircularProgressRing value={25} ariaLabel="Grammar C5" />
          <CircularProgressRing value={140} decorative />
        </MotionProvider>,
      );
    });

    const progressbars = host.querySelectorAll('[role="progressbar"]');
    expect(progressbars.length).toBe(3);
    expect(progressbars[0].getAttribute("aria-valuenow")).toBe("88");
    expect(progressbars[0].innerHTML).toContain("stroke-success");
    expect(progressbars[1].innerHTML).toContain("stroke-warning");
    expect(progressbars[2].innerHTML).toContain("stroke-danger");

    // Decorative ring clamps to 100% and stays aria-hidden
    expect(host.textContent).toContain("100%");
  });

  it("renders AnimatedProgressBar with clamped ARIA attributes and GPU transform-origin", async () => {
    await act(async () => {
      root.render(
        <MotionProvider>
          <AnimatedProgressBar value={72} tone="brand" ariaLabel="Reading progress" />
        </MotionProvider>,
      );
    });

    const bar = host.querySelector('[role="progressbar"]');
    expect(bar).not.toBeNull();
    expect(bar?.getAttribute("aria-valuenow")).toBe("72");
    expect(bar?.getAttribute("aria-label")).toBe("Reading progress");
    const inner = bar?.firstElementChild as HTMLElement | null;
    expect(inner?.style.transformOrigin).toContain("left");
  });

  it("renders SharedTabPill, Reveal, StaggerGroup, RadarPulseDot, SurfaceCard, and PageTransition safely in both normal and reduced motion modes", async () => {
    for (const reduced of [false, true]) {
      reducedMotionState.current = reduced;
      await act(async () => {
        root.render(
          <MotionProvider>
            <PageTransition transitionKey={`k-${reduced}`}>
              <Reveal immediate>
                <SurfaceCard interactive>
                  <button type="button" className="relative">
                    <SharedTabPill layoutId="test-tab-pill" />
                    <span className="relative z-10">IELTS</span>
                  </button>
                  <RadarPulseDot tone="brand" active ariaLabel="Live monitoring" />
                </SurfaceCard>
              </Reveal>
              <StaggerGroup immediate>
                <StaggerItem>Item A</StaggerItem>
                <StaggerItem>Item B</StaggerItem>
              </StaggerGroup>
            </PageTransition>
          </MotionProvider>,
        );
      });

      expect(host.textContent).toContain("IELTS");
      expect(host.textContent).toContain("Item A");
      expect(host.textContent).toContain("Item B");
      expect(host.querySelector('[role="status"][aria-label="Live monitoring"]')).not.toBeNull();
      expect(host.querySelector(".bw-card-interactive")).not.toBeNull();
    }
  });
});
