"use client";

import * as React from "react";
import { Check, CheckCircle2, CloudOff, ExternalLink, Loader2, Pencil, Search, StickyNote, Trash2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { CbtStickyNote } from "./cbt-annotated-text";

export type NotesSyncState = "synced" | "pending" | "offline";

/**
 * Notes 2.0 (BESTWAY CBT 3.2):
 * Compact docked side panel on desktop / accessible drawer on mobile with:
 * - plain-text inline editing (no HTML execution),
 * - live search and skill filtering,
 * - source quotation + skill/passage/question badge,
 * - direct jump-to-text navigation,
 * - accurate sync state indicator.
 */
export function ExamNotesPanel({
  notes,
  onEdit,
  onDelete,
  onJump,
  onClose,
  syncState = "synced",
}: {
  notes: CbtStickyNote[];
  onEdit?: (note: CbtStickyNote, nextText: string) => void;
  onDelete: (note: CbtStickyNote) => void;
  onJump?: (note: CbtStickyNote) => void;
  onClose: () => void;
  syncState?: NotesSyncState;
}) {
  const t = useTranslations("mock.runnerUx");
  const tm = useTranslations("mock");
  const [confirming, setConfirming] = React.useState<string | null>(null);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editDraft, setEditDraft] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [skillFilter, setSkillFilter] = React.useState<string>("all");

  const availableSkills = React.useMemo(() => {
    const set = new Set<string>();
    for (const n of notes) {
      if (n.skill) set.add(n.skill);
    }
    return [...set];
  }, [notes]);

  const filteredNotes = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    return notes.filter((n) => {
      if (skillFilter !== "all" && n.skill !== skillFilter) return false;
      if (!q) return true;
      return (
        n.text.toLowerCase().includes(q) ||
        n.quote.toLowerCase().includes(q) ||
        (n.locationLabel?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [notes, query, skillFilter]);

  const startEdit = (note: CbtStickyNote) => {
    setConfirming(null);
    setEditingId(note.id);
    setEditDraft(note.text);
  };

  const commitEdit = (note: CbtStickyNote) => {
    const trimmed = editDraft.trim();
    if (trimmed && onEdit) {
      onEdit(note, trimmed);
    }
    setEditingId(null);
    setEditDraft("");
  };

  return (
    <aside
      aria-labelledby="exam-notes-title"
      data-testid="exam-notes-panel"
      className="flex max-h-[60dvh] flex-col rounded-card border border-border bg-surface shadow-e2 lg:h-full lg:max-h-none lg:w-80 lg:shrink-0 xl:w-96"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3.5 py-2.5">
        <div className="min-w-0">
          <h2 id="exam-notes-title" className="flex items-center gap-1.5 text-sm font-semibold text-fg">
            <StickyNote className="size-4 shrink-0 text-warning" aria-hidden />
            <span className="truncate">{t("notesTitle", { count: notes.length })}</span>
          </h2>
          <p className="mt-0.5 flex items-center gap-1 text-[11px] text-fg-muted" data-testid="notes-sync-status">
            {syncState === "pending" ? (
              <>
                <Loader2 className="size-3 animate-spin" aria-hidden />
                {t("notesSyncPending")}
              </>
            ) : syncState === "offline" ? (
              <>
                <CloudOff className="size-3 text-warning" aria-hidden />
                {t("notesSyncOffline")}
              </>
            ) : (
              <>
                <CheckCircle2 className="size-3 text-success" aria-hidden />
                {t("notesSyncSaved")}
              </>
            )}
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label={t("notesClose")} className="min-h-9 min-w-9 p-0">
          <X className="size-4" aria-hidden />
        </Button>
      </div>

      {notes.length > 0 && (
        <div className="shrink-0 space-y-2 border-b border-border/70 px-3 py-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden />
            <input
              type="search"
              data-testid="notes-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("notesSearchPlaceholder")}
              aria-label={t("notesSearchPlaceholder")}
              className="h-8 w-full rounded-field border border-border bg-bg pl-8 pr-2.5 text-xs text-fg placeholder:text-fg-subtle focus:border-brand focus:outline-none"
            />
          </div>
          {availableSkills.length > 1 && (
            <div className="flex flex-wrap gap-1" role="group" aria-label={t("notesTitle", { count: notes.length })}>
              <button
                type="button"
                onClick={() => setSkillFilter("all")}
                className={cn(
                  "rounded-chip px-2 py-0.5 text-[11px] font-medium transition-colors",
                  skillFilter === "all" ? "bg-brand text-brand-fg" : "bg-bg-subtle text-fg-muted hover:text-fg",
                )}
              >
                {t("notesFilterAll")}
              </button>
              {availableSkills.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSkillFilter(s)}
                  className={cn(
                    "rounded-chip px-2 py-0.5 text-[11px] font-medium transition-colors",
                    skillFilter === s ? "bg-brand text-brand-fg" : "bg-bg-subtle text-fg-muted hover:text-fg",
                  )}
                >
                  {s === "listening" || s === "reading" || s === "writing" || s === "speaking" ? tm(`skills.${s}`) : s}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-3 scrollbar-thin">
        {notes.length === 0 ? (
          <p className="text-xs leading-relaxed text-fg-muted">{t("notesEmpty")}</p>
        ) : filteredNotes.length === 0 ? (
          <p className="text-xs leading-relaxed text-fg-muted">{t("notesNoMatches")}</p>
        ) : (
          <ul className="space-y-2.5">
            {filteredNotes.map((note) => {
              const isEditing = editingId === note.id;
              return (
                <li
                  key={`${note.storageKey ?? ""}:${note.id}`}
                  data-testid="notes-list-item"
                  className="rounded-field border border-border bg-bg-subtle p-2.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    {note.locationLabel && (
                      <span className="rounded-chip border border-border bg-surface px-1.5 py-0.5 text-[10px] font-semibold text-fg-muted">
                        {note.locationLabel}
                      </span>
                    )}
                    {onJump && (
                      <button
                        type="button"
                        data-testid="note-jump-btn"
                        onClick={() => onJump(note)}
                        className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold text-brand hover:bg-brand-subtle"
                      >
                        <ExternalLink className="size-3" aria-hidden />
                        {t("noteJump")}
                      </button>
                    )}
                  </div>

                  <p className="mt-1.5 border-l-2 border-warning pl-2 text-[11px] italic text-fg-muted">
                    &ldquo;{note.quote}&rdquo;
                  </p>

                  {isEditing ? (
                    <div className="mt-2 space-y-1.5">
                      <textarea
                        data-testid="note-edit-textarea"
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                            e.preventDefault();
                            commitEdit(note);
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            setEditingId(null);
                          }
                        }}
                        rows={3}
                        className="w-full rounded-field border border-border bg-surface p-2 text-xs text-fg focus:border-brand focus:outline-none"
                        autoFocus
                      />
                      <div className="flex items-center gap-1.5">
                        <Button
                          size="sm"
                          data-testid="note-edit-save"
                          className="h-7 px-2.5 text-xs"
                          onClick={() => commitEdit(note)}
                        >
                          <Check className="mr-1 size-3" aria-hidden />
                          {t("noteSave")}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 px-2.5 text-xs"
                          onClick={() => setEditingId(null)}
                        >
                          {t("noteCancel")}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <p className="mt-1.5 whitespace-pre-wrap text-sm leading-snug text-fg" data-testid="note-body-text">
                      {note.text}
                    </p>
                  )}

                  {!isEditing && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-1.5">
                      {confirming === note.id ? (
                        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("noteDeleteConfirm")}>
                          <span className="text-[11px] font-medium text-fg">{t("noteDeleteConfirm")}</span>
                          <Button
                            size="sm"
                            variant="danger"
                            data-testid="note-delete-confirm-yes"
                            className="h-7 px-2 text-xs"
                            onClick={() => {
                              onDelete(note);
                              setConfirming(null);
                            }}
                          >
                            {t("noteDeleteYes")}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            onClick={() => setConfirming(null)}
                          >
                            {t("noteDeleteNo")}
                          </Button>
                        </div>
                      ) : (
                        <>
                          {onEdit && (
                            <Button
                              size="sm"
                              variant="ghost"
                              data-testid="note-edit-btn"
                              className="h-7 px-2 text-xs text-fg-muted hover:text-fg"
                              onClick={() => startEdit(note)}
                            >
                              <Pencil className="mr-1 size-3" aria-hidden />
                              {t("noteEdit")}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            data-testid="note-delete-btn"
                            className="h-7 px-2 text-xs text-danger"
                            onClick={() => setConfirming(note.id)}
                          >
                            <Trash2 className="mr-1 size-3" aria-hidden />
                            {t("noteDelete")}
                          </Button>
                        </>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
