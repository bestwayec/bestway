"use client";

import * as React from "react";
import { Clock, Monitor, Smartphone, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { ErrorState, Skeleton } from "@/components/ui/feedback";
import { useMockPreview } from "@/hooks/use-mock";
import { sectionDisplayMinutes } from "@/lib/mock-timing";
import type { MockSkill } from "@/lib/types";
import { examContentUnits } from "@/lib/exam-content-units";
import { cn } from "@/lib/utils";
import { StudentPreview } from "./StudentPreview";
import { ReadingPreviewShell } from "./reading-preview-shell";
import { toPreviewGroup, type PreviewGroupSource } from "./preview-group";
import { tx } from "./types";

interface PreviewSection {
  id: string;
  skill: MockSkill;
  title?: string | null;
  durationMinutes?: number | null;
  instructions?: string | null;
  groups?: PreviewGroupSource[];
}

/** Whole-exam student preview (sanitized, no keys) — no publish needed to look.
 *  Closing returns to the exact builder location (selection state is untouched).
 *  Reading sections render as a full-screen exam workspace; other skills keep
 *  the stacked inline student view. Answers stay local and are never saved. */
export function PreviewDialog({ examId, onClose }: { examId: string; onClose: () => void }) {
  const t = useTranslations("examBuilder");
  const tc = useTranslations("common");
  const q = useMockPreview(examId, true);
  const data = q.data as unknown as { title?: string; type?: string; sections?: PreviewSection[] } | undefined;
  const sections = data?.sections ?? [];
  const [activeSection, setActiveSection] = React.useState(0);
  const [activePart, setActivePart] = React.useState(0);
  const [viewportMode, setViewportMode] = React.useState<"desktop" | "mobile">("desktop");
  const clampedSection = Math.min(activeSection, Math.max(0, sections.length - 1));
  const section = sections[clampedSection];
  const sectionGroups = React.useMemo(() => (section?.groups ?? []).map(toPreviewGroup), [section]);
  const parts = section?.skill === "listening" ? examContentUnits(sectionGroups, "listening", data?.type !== "multilevel") : [];
  const partIndex = Math.min(activePart, Math.max(0, parts.length - 1));
  const activeMinutes = section ? sectionDisplayMinutes({ skill: section.skill, durationMinutes: section.durationMinutes, groups: section.groups }, data?.type) : null;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent hideClose fullscreen className="flex flex-col p-0">
        <DialogTitle className="sr-only">
          {tx(t, "preview", "Preview")}: {data?.title ?? ""}
        </DialogTitle>
        <DialogDescription className="sr-only">
          Student preview — answers stay in this preview and are not saved.
        </DialogDescription>

        {/* Compact unobtrusive close */}
        <Button
          variant="ghost"
          size="icon"
          onClick={onClose}
          autoFocus
          aria-label={tx(t, "backToEditing", "Back to editing")}
          className="absolute right-3 top-2.5 z-10 size-8 rounded-chip border border-border bg-bg/80 text-fg-muted hover:bg-surface-hover hover:text-fg"
        >
          <X aria-hidden />
        </Button>

        {/* Slim top bar: section switcher + timing readout + Desktop/Mobile preview toggle */}
        {!q.isLoading && !q.isError && sections.length > 0 && (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-3 py-2 pr-14">
            {sections.length > 1 && (
              <div className="flex gap-1.5 overflow-x-auto" role="tablist" aria-label="Preview sections">
                {sections.map((s, i) => (
                  <button
                    key={s.id}
                    type="button"
                    role="tab"
                    aria-selected={i === clampedSection}
                    onClick={() => { setActiveSection(i); setActivePart(0); }}
                    className={cn(
                      "h-8 shrink-0 rounded-chip border px-2.5 text-xs font-medium capitalize transition-colors",
                      "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand",
                      i === clampedSection
                        ? "border-brand bg-brand-subtle text-brand-subtle-fg"
                        : "border-border bg-transparent text-fg-muted hover:text-fg",
                    )}
                  >
                    {s.title?.trim() || s.skill}
                  </button>
                ))}
              </div>
            )}
            <div className="ml-auto flex items-center gap-2">
              <span
                data-testid="preview-timing-badge"
                className="inline-flex h-7 items-center gap-1 rounded-chip border border-border bg-bg-subtle px-2.5 text-xs font-medium tabular-nums text-fg-muted"
              >
                <Clock className="size-3.5" aria-hidden />
                {activeMinutes != null ? `${activeMinutes} min` : tx(t, "timingNoOverallTimer", "No overall timer")}
              </span>
              <div className="hidden items-center gap-0.5 rounded-control border border-border bg-bg-subtle p-0.5 sm:flex" role="group" aria-label="Preview viewport">
                <button
                  type="button"
                  aria-pressed={viewportMode === "desktop"}
                  onClick={() => setViewportMode("desktop")}
                  className={cn(
                    "inline-flex h-6 items-center gap-1 rounded px-2 text-xs font-medium transition-colors",
                    viewportMode === "desktop" ? "bg-surface text-fg shadow-xs" : "text-fg-muted hover:text-fg",
                  )}
                >
                  <Monitor className="size-3.5" aria-hidden />
                  Desktop
                </button>
                <button
                  type="button"
                  aria-pressed={viewportMode === "mobile"}
                  onClick={() => setViewportMode("mobile")}
                  className={cn(
                    "inline-flex h-6 items-center gap-1 rounded px-2 text-xs font-medium transition-colors",
                    viewportMode === "mobile" ? "bg-surface text-fg shadow-xs" : "text-fg-muted hover:text-fg",
                  )}
                >
                  <Smartphone className="size-3.5" aria-hidden />
                  390px
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Workspace */}
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col overflow-hidden",
            viewportMode === "mobile" && "mx-auto my-3 w-[390px] max-w-full rounded-2xl border border-border-strong shadow-e3",
          )}
        >
          {q.isLoading && (
            <div
              className="space-y-2 overflow-y-auto px-5 py-4 md:px-8"
              role="status"
              aria-label={tx(t, "loadingPreview", "Loading preview")}
            >
              <Skeleton className="h-24" />
              <Skeleton className="h-24" />
            </div>
          )}
          {q.isError && (
            <div className="overflow-y-auto px-5 py-4 md:px-8">
              <ErrorState
                title={tx(t, "previewFailed", "Preview failed to load.")}
                action={
                  <Button variant="outline" size="sm" onClick={() => q.refetch()}>
                    {tc("retry")}
                  </Button>
                }
              />
            </div>
          )}
          {!q.isLoading && !q.isError && sections.length === 0 && (
            <p className="px-5 py-4 text-sm text-fg-muted md:px-8">
              {tx(t, "previewEmpty", "Nothing to preview yet — add sections and questions first.")}
            </p>
          )}
          {!q.isLoading && !q.isError && sections.length > 0 && section && (
            section.skill === "reading" ? (
              <div key={section.id} className="min-h-0 flex-1">
                <ReadingPreviewShell groups={sectionGroups} />
              </div>
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
                <section key={section.id} aria-label={section.title?.trim() || section.skill}>
                  <h3 className="mb-1 text-sm font-bold capitalize text-fg">
                    {section.title?.trim() || section.skill}
                  </h3>
                  {section.instructions?.trim() && (
                    <p className="mb-2 text-sm text-fg-muted">{section.instructions}</p>
                  )}
                  {parts.length > 0 && <div className="my-3 flex flex-wrap gap-2" role="tablist">
                    {parts.map((part, index) => (
                      <Button key={part.key} size="sm" variant={index === partIndex ? "primary" : "outline"}
                        role="tab" aria-selected={index === partIndex} onClick={() => setActivePart(index)}>
                        {tx(t, "partShort", "Part")} {part.number}
                      </Button>
                    ))}
                  </div>}
                  <div className="space-y-3 pb-2">
                    {(parts[partIndex]?.groups ?? sectionGroups).map((pg) => (
                      <StudentPreview
                        key={pg.id}
                        group={pg}
                        skill={section.skill}
                        variant="inline"
                      />
                    ))}
                  </div>
                </section>
              </div>
            )
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
