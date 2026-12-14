"use client";

import * as React from "react";
import { CheckCircle2, GripVertical, Mic, Plus, Save, Trash2, XCircle } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Textarea } from "@/components/ui/input";
import {
  useCreateMockGroup,
  useDeleteMockSection,
  useUpdateMockSection,
} from "@/hooks/use-mock";
import { ApiError } from "@/lib/api-client";
import type { MockExamDetail } from "@/lib/types";
import { groupIssueCount } from "./checks";
import { ConfirmDialog } from "./ConfirmDialog";
import { UndoRedoBar } from "./UndoRedoBar";
import { useUndoableState } from "./undo-history";
import { reorderGroupsInSection } from "./reorder";
import { persistExamPatches } from "./persist";
import { tx, type RegisterSaveFn, type SaveDraftOptions, type Selection } from "./types";

/**
 * Speaking section view: a clean task list.
 *
 * Each task shows its number/context, a short prompt preview, configuration
 * status and validation state. No answer keys, no MC/completion UI — prompts
 * only, teacher-graded (students record audio).
 */
export function SpeakingSectionPanel({
  examId,
  detail,
  sectionId,
  onSelect,
  registerSave,
  onDirty,
  onActivity,
}: {
  examId: string;
  detail: MockExamDetail;
  sectionId: string;
  onSelect: (s: Selection) => void;
  registerSave: RegisterSaveFn;
  onDirty: (d: boolean) => void;
  onActivity?: () => void;
}) {
  const t = useTranslations("examBuilder");
  const tc = useTranslations("common");
  const qc = useQueryClient();
  const section = detail.sections.find((s) => s.id === sectionId);
  const update = useUpdateMockSection(examId);
  const delSection = useDeleteMockSection(examId);
  const createGroup = useCreateMockGroup(examId);

  const formHistory = useUndoableState(() => ({
    title: section?.title ?? "",
    duration: section?.durationMinutes != null ? String(section.durationMinutes) : "",
    instructions: section?.instructions ?? "",
  }));
  const { title, duration, instructions } = formHistory.value;
  const setForm = formHistory.set;
  const [saving, setSaving] = React.useState(false);
  const [reordering, setReordering] = React.useState(false);
  const [dragIndex, setDragIndex] = React.useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = React.useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [creating, setCreating] = React.useState(false);

  const dirty = React.useMemo(() => {
    if (!section) return false;
    return (
      title !== (section.title ?? "") ||
      duration !== (section.durationMinutes != null ? String(section.durationMinutes) : "") ||
      instructions !== (section.instructions ?? "")
    );
  }, [title, duration, instructions, section]);
  React.useEffect(() => onDirty(dirty), [dirty, onDirty]);
  React.useEffect(() => {
    if (dirty) onActivity?.();
  }, [dirty, title, duration, instructions, onActivity]);

  const save = React.useCallback(async (opts?: SaveDraftOptions) => {
    const silent = opts?.silent === true;
    if (!section) return false;
    const isMultilevel = detail.type === "multilevel";
    const dur = duration.trim() === "" ? null : Number(duration);
    if (dur !== null && (!Number.isInteger(dur) || dur < 1 || dur > 300)) {
      if (!silent) toast.error(tx(t, "durationInvalid", "Duration must be 1–300 minutes."));
      return false;
    }
    setSaving(true);
    try {
      await update.mutateAsync({
        sectionId: section.id,
        input: {
          title: title.trim() || undefined,
          durationMinutes: isMultilevel ? undefined : dur,
          instructions: instructions.trim() || undefined,
        },
      });
      if (!silent) toast.success(tc("saved"));
      return true;
    } catch (e) {
      if (!silent) toast.error(e instanceof ApiError ? e.message : tc("unknownError"));
      return false;
    } finally {
      setSaving(false);
    }
  }, [section, detail.type, title, duration, instructions, update, t, tc]);

  React.useEffect(() => {
    registerSave((opts) => save(opts));
    return () => registerSave(null);
  }, [registerSave, save]);

  if (!section) return null;

  const tasks = [...section.groups].sort((a, b) => a.sortOrder - b.sortOrder);

  async function handleReorderTasks(fromIndex: number, toIndex: number) {
    if (!section || reordering) return;
    const result = reorderGroupsInSection(tasks, fromIndex, toIndex, "speaking");
    if (!result.changed) return;
    setReordering(true);
    try {
      const patchedSections = detail.sections.map((s) =>
        s.id === section.id ? { ...s, groups: result.groups } : s,
      );
      await persistExamPatches({
        examId,
        originalSections: detail.sections,
        patchedSections,
        updatedSectionIds: [],
        updatedGroupIds: result.renumberedGroupIds,
        reorderedGroupIds: result.groups.map((g) => g.id),
        queryClient: qc,
      });
      toast.success(tx(t, "groupsReordered", "Order updated and question numbering synced."));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : tc("unknownError"));
    } finally {
      setReordering(false);
    }
  }

  async function handleAddTask() {
    if (!section || creating) return;
    setCreating(true);
    try {
      const n = section.groups.length + 1;
      const g = (await createGroup.mutateAsync({
        sectionId: section.id,
        input: { title: `Part ${n}`, sortOrder: section.groups.length },
      })) as { id: string };
      onSelect({ kind: "group", groupId: g.id });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : tc("unknownError"));
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex items-center gap-2 text-sm font-bold text-fg">
          <Mic className="size-4 text-fg-muted" aria-hidden />
          Speaking · Tasks ({tasks.length})
        </h3>
        <Badge variant="info" className="ml-auto">
          Teacher graded
        </Badge>
      </div>
      <p className="text-xs text-fg-muted">
        Speaking prompts. Students record audio answers — teachers score 0–9.
      </p>

      {tasks.length === 0 ? (
        <Card>
          <CardContent className="space-y-2 p-5">
            <p className="text-sm font-semibold text-fg">No speaking tasks have been configured.</p>
            <p className="text-sm text-fg-muted">
              Add the first prompt — e.g. Part 1 introduction, Part 2 long turn, Part 3 discussion.
            </p>
            <Button size="sm" variant="outline" loading={creating} onClick={() => void handleAddTask()}>
              <Plus className="size-4" aria-hidden />
              Add Speaking Task
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="flex justify-end">
            <Button size="sm" variant="outline" loading={creating} onClick={() => void handleAddTask()}>
              <Plus className="size-4" aria-hidden />
              Add Speaking Task
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {tasks.map((g, gi) => {
              const issues = groupIssueCount(g, "speaking");
              const q = g.questions[0] ?? null;
              const prompt = q?.prompt?.trim() ?? "";
              const ready = issues === 0 && prompt !== "";
              const label = g.title?.trim() || `Part ${gi + 1}`;
              return (
                <div
                  key={g.id}
                  draggable={tasks.length > 1 && !reordering}
                  onDragStart={(e) => {
                    setDragIndex(gi);
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", String(gi));
                  }}
                  onDragOver={(e) => {
                    if (dragIndex == null) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (dragOverIndex !== gi) setDragOverIndex(gi);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const from = dragIndex ?? Number(e.dataTransfer.getData("text/plain"));
                    setDragIndex(null);
                    setDragOverIndex(null);
                    if (Number.isInteger(from) && from !== gi) void handleReorderTasks(from, gi);
                  }}
                  onDragEnd={() => {
                    setDragIndex(null);
                    setDragOverIndex(null);
                  }}
                  className={`rounded-card border border-border bg-surface transition ${dragOverIndex === gi && dragIndex !== gi ? "ring-2 ring-brand" : ""} ${dragIndex === gi ? "opacity-60" : ""}`}
                >
                  <button
                    type="button"
                    onClick={() => onSelect({ kind: "group", groupId: g.id })}
                    aria-label={`${label} — ${ready ? "Ready" : "Needs attention"}`}
                    className="w-full rounded-card p-4 text-left transition hover:bg-bg-subtle focus-visible:outline-2 focus-visible:outline-brand"
                  >
                    <div className="flex items-center gap-2">
                      {tasks.length > 1 && (
                        <GripVertical className="size-4 shrink-0 cursor-grab text-fg-subtle" aria-hidden />
                      )}
                      {ready ? (
                        <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden />
                      ) : (
                        <XCircle className="size-4 shrink-0 text-danger" aria-hidden />
                      )}
                      <span className="truncate text-sm font-semibold text-fg">{label}</span>
                      <span className="ml-auto shrink-0 text-[11px] text-fg-subtle">
                        {ready ? "Ready" : prompt ? "Needs attention" : "Prompt missing"}
                      </span>
                    </div>
                    {prompt ? (
                      <p className="mt-1.5 line-clamp-2 whitespace-pre-wrap text-[13px] text-fg">
                        {prompt}
                      </p>
                    ) : (
                      <p className="mt-1.5 text-[13px] text-danger">
                        Prompt missing — open the editor to add it.
                      </p>
                    )}
                    <p className="mt-1.5 text-[11px] text-fg-subtle">
                      {g.questions.length === 0
                        ? "Not configured"
                        : prompt
                          ? "Prompt configured"
                          : "Configuration incomplete"}{" "}
                      · Open editor →
                    </p>
                  </button>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Section settings */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-sm">Speaking settings</CardTitle>
            <UndoRedoBar history={formHistory} />
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={tx(t, "title", "Title")} htmlFor="ss-title">
              <Input
                id="ss-title"
                value={title}
                onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
                placeholder="Speaking"
              />
            </Field>
            <Field
              label={tx(t, "duration", "Duration (minutes)")}
              hint={
                detail.type === "multilevel"
                  ? tx(t, "durationHintMultilevel", "Fixed by the Multilevel exam specification (30 minutes).")
                  : tx(t, "durationHintSpeaking", "Standard IELTS Speaking has no mandatory overall section timer — task-level preparation and recording timers (and any fixed classroom closing time) apply.")
              }
              htmlFor="ss-dur"
            >
              <div className="flex items-center gap-2">
                <Input
                  id="ss-dur"
                  type="text"
                  value={detail.type === "multilevel" ? "30" : duration || "—"}
                  readOnly
                  disabled
                  aria-readonly="true"
                />
                {detail.type !== "multilevel" && duration !== "" && (
                  <Button type="button" size="sm" variant="outline" onClick={() => setForm((prev) => ({ ...prev, duration: "" }))}>
                    {tx(t, "clearDuration", "Use standard (untimed)")}
                  </Button>
                )}
              </div>
            </Field>
          </div>
          <Field label={tx(t, "sectionInstructions", "Section instructions")} htmlFor="ss-instr">
            <Textarea
              id="ss-instr"
              value={instructions}
              onChange={(e) => setForm((prev) => ({ ...prev, instructions: e.target.value }))}
              className="min-h-20"
              placeholder={tx(t, "sectionInstrHint", "Shown once at the start of this section.")}
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" loading={saving} onClick={() => void save()}>
              <Save className="size-4" aria-hidden />
              {tc("save")}
            </Button>
            <Button
              size="sm"
              variant="danger"
              loading={delSection.isPending}
              onClick={() => setConfirmDelete(true)}
              className="ml-auto"
            >
              <Trash2 className="size-4" aria-hidden />
              {tx(t, "deleteSection", "Delete section")}
            </Button>
          </div>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirmDelete}
        title={`${tx(t, "deleteSection", "Delete section")} — Speaking?`}
        description={`Delete this section with all its content? This will remove its ${tasks.length} tasks.`}
        confirmLabel={tx(t, "deleteSection", "Delete section")}
        loading={delSection.isPending}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() =>
          delSection.mutate(section.id, {
            onSuccess: () => {
              toast.success(tx(t, "deletedGeneric", "Deleted"));
              onSelect({ kind: "overview" });
            },
            onError: (e) => toast.error(e instanceof ApiError ? e.message : tc("unknownError")),
          })
        }
      />
    </div>
  );
}
