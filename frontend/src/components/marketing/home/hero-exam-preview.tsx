"use client";

import * as React from "react";
import { AnimatedProgressBar, RadarPulseDot, Reveal } from "@/components/motion";
import { cn } from "@/lib/utils";

interface HeroExamPreviewProps {
  header: string;
  timer: string;
  passageTitle: string;
  passageBefore: string;
  passageHighlight: string;
  passageAfter: string;
  question: string;
  options: readonly [string, string, string];
  footer: string;
}

/**
 * Interactive sample of the BestWay CBT exam window — pure CSS/SVG UI preview, zero stock images.
 */
export function HeroExamPreview({
  header,
  timer,
  passageTitle,
  passageBefore,
  passageHighlight,
  passageAfter,
  question,
  options,
  footer,
}: HeroExamPreviewProps) {
  const [selected, setSelected] = React.useState(0);

  return (
    <Reveal
      immediate
      delay={0.08}
      y={10}
      className="min-w-0 flex-[1_1_440px]"
    >
      <div
        aria-hidden
        className="bw-card-interactive overflow-hidden rounded-dialog border border-border bg-surface select-none"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3.5 text-[13px] text-fg-subtle">
          <span className="inline-flex items-center gap-2">
            <RadarPulseDot tone="brand" size="sm" />
            <span>{header}</span>
          </span>
          <span className="font-mono font-bold text-brand-hover tabular-nums">{timer}</span>
        </div>

        <AnimatedProgressBar
          value={35 + selected * 15}
          tone="brand"
          className="h-1 rounded-none bg-bg-subtle"
          barClassName="rounded-none"
        />

        <div className="flex flex-wrap">
          <div className="flex-[1_1_220px] border-border p-[22px] text-sm leading-[1.7] text-fg-muted min-[700px]:border-r">
            <p className="m-0 mb-2.5 font-bold text-fg">{passageTitle}</p>
            <p className="m-0">
              {passageBefore}{" "}
              <mark className="rounded-chip bg-brand-subtle px-1 py-px text-brand-subtle-fg">
                {passageHighlight}
              </mark>
              {passageAfter}
            </p>
          </div>
          <div className="flex-[1_1_200px] p-[22px]">
            <p className="m-0 mb-3 text-sm font-bold text-fg">{question}</p>
            <div className="flex flex-col gap-2">
              {options.map((opt, idx) => {
                const active = selected === idx;
                return (
                  <button
                    key={opt}
                    type="button"
                    tabIndex={-1}
                    onClick={() => setSelected(idx)}
                    className={cn(
                      "rounded-control border px-3.5 py-[11px] text-left text-[13px] transition-all duration-150 active:scale-[0.99]",
                      active
                        ? "border-brand bg-brand-subtle font-bold text-fg"
                        : "border-border-strong font-semibold text-fg-muted hover:border-brand/50 hover:text-fg",
                    )}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        <div className="border-t border-border px-5 py-3 text-[13px] text-fg-subtle">{footer}</div>
      </div>
    </Reveal>
  );
}
