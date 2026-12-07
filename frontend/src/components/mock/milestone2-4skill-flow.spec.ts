// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enMessages from "../../../messages/en.json";

const services = vi.hoisted(() => ({
  upload: vi.fn(),
  recover: vi.fn(),
  retain: vi.fn(),
  release: vi.fn(),
  active: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useTranslations:
    (ns?: string) =>
    (key: string, values?: Record<string, unknown>) => {
      const root = (
        ns
          ? ns
              .split(".")
              .reduce<unknown>(
                (acc, part) => (acc as Record<string, unknown>)?.[part],
                enMessages,
              )
          : enMessages
      ) as Record<string, string> | undefined;
      const template = root?.[key] ?? key;
      if (!values) return template;
      if (key === "wordCount" && typeof values.count === "number") {
        return values.count === 1 ? "1 word" : `${values.count} words`;
      }
      return Object.entries(values).reduce(
        (acc, [k, v]) => acc.replace(`{${k}}`, String(v)),
        template,
      );
    },
}));
vi.mock("sonner", () => ({
  toast: { error: services.toastError, success: services.toastSuccess },
}));
vi.mock("@/hooks/use-mock", () => ({
  useUploadMockSpeaking: () => ({ isPending: false, mutateAsync: services.upload }),
}));
vi.mock("@/lib/durable-recordings", () => ({
  recordingKey: (attempt: string, question: string) => `${attempt}:${question}`,
  recoverRecording: services.recover,
  retainRecording: services.retain,
  releaseRecording: services.release,
  markActiveRecording: services.active,
}));

import { WritingResponseGuide } from "./exam-response-progress";
import { SpeakingRecorder } from "./speaking-recorder";

class FakeRecorder {
  static instances: FakeRecorder[] = [];
  static isTypeSupported() {
    return true;
  }
  state: RecordingState = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeRecorder.instances.push(this);
  }
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["recorded-audio-data"], { type: this.mimeType }) });
    this.onstop?.();
  }
}

describe("Milestone 2: Writing word-count warning & IELTS Speaking Part 2 / mic-fallback", () => {
  let host: HTMLDivElement;
  let root: Root;
  let getUserMedia: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    Object.values(services).forEach((fn) => fn.mockReset());
    services.upload.mockResolvedValue({ saved: true });
    services.recover.mockResolvedValue(undefined);
    services.retain.mockResolvedValue(undefined);
    services.release.mockResolvedValue(undefined);
    FakeRecorder.instances = [];
    const input = { getTracks: () => [{ stop: vi.fn() }] } as unknown as MediaStream;
    getUserMedia = vi.fn().mockResolvedValue(input);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    vi.stubGlobal("MediaRecorder", FakeRecorder);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("shows amber under-target warning for Writing Task 1 (<150 words) and Task 2 (<250 words), clearing once reached", async () => {
    const shortEssay = "This essay has only eight short sample words.";
    await act(async () => {
      root.render(
        React.createElement(WritingResponseGuide, {
          value: shortEssay,
          minimum: 150,
          taskKey: "att-1:t1",
          suggestedMinutes: 20,
        }),
      );
    });
    expect(host.querySelector('[data-testid="writing-word-warning"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="writing-word-count"]')?.textContent).toContain("8");

    const fullTask2 = Array.from({ length: 255 }, () => "policy").join(" ");
    await act(async () => {
      root.render(
        React.createElement(WritingResponseGuide, {
          value: fullTask2,
          minimum: 250,
          taskKey: "att-1:t2",
          suggestedMinutes: 40,
        }),
      );
    });
    expect(host.querySelector('[data-testid="writing-word-warning"]')).toBeNull();
    expect(host.querySelector('[data-testid="writing-word-count"]')?.textContent).toContain("255");
  });

  it("runs IELTS Speaking Part 2 1-minute prep countdown, allows skipping to 2-minute talk, and auto-stops at 2:00", async () => {
    await act(async () => {
      root.render(
        React.createElement(SpeakingRecorder, {
          attemptId: "att-2",
          questionId: "q-s2",
          initialHasAudio: false,
          partNumber: 2,
          groupTitle: "Part 2 — Cue Card",
          prompt: "Describe a memorable journey.",
        }),
      );
    });

    expect(host.querySelector('[data-testid="speaking-part-badge"]')?.textContent).toContain("Part 2");
    const prepBtn = host.querySelector<HTMLButtonElement>('[data-testid="speaking-part2-prep-btn"]');
    expect(prepBtn).not.toBeNull();

    await act(async () => prepBtn!.click());
    expect(host.querySelector('[data-testid="speaking-prep-timer"]')?.textContent).toContain("01:00");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(host.querySelector('[data-testid="speaking-prep-timer"]')?.textContent).toContain("00:55");

    const skipBtn = host.querySelector<HTMLButtonElement>('[data-testid="speaking-skip-prep-btn"]');
    expect(skipBtn).not.toBeNull();
    await act(async () => skipBtn!.click());

    expect(FakeRecorder.instances).toHaveLength(1);
    expect(host.querySelector('[data-testid="speaking-timer"]')?.textContent).toContain("02:00");

    // Advance 120 seconds -> Part 2 auto-stops and uploads cleanly
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(services.upload).toHaveBeenCalledTimes(1);
    expect(host.querySelector("audio")).not.toBeNull();
  });

  it("offers graceful text fallback when microphone hardware is unavailable", async () => {
    getUserMedia.mockRejectedValueOnce(new DOMException("No microphone found", "NotFoundError"));
    const onFallbackResponse = vi.fn();

    await act(async () => {
      root.render(
        React.createElement(SpeakingRecorder, {
          attemptId: "att-2",
          questionId: "q-s1",
          initialHasAudio: false,
          partNumber: 1,
          fallbackResponse: "",
          onFallbackResponse,
        }),
      );
    });

    const recordBtn = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.toLowerCase().includes("record"),
    );
    expect(recordBtn).toBeDefined();
    await act(async () => recordBtn!.click());

    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    const fallbackToggle = host.querySelector<HTMLButtonElement>('[data-testid="speaking-mic-fallback-toggle"]');
    expect(fallbackToggle).not.toBeNull();

    await act(async () => fallbackToggle!.click());
    const textarea = host.querySelector<HTMLTextAreaElement>('[data-testid="speaking-mic-fallback-input"]');
    expect(textarea).not.toBeNull();
  });
});
