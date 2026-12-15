"use client";

import { examContentUnits } from "@/lib/exam-content-units";
import { UnitGroupActions } from "./unit-group-actions";
import * as React from "react";
import { CheckCircle2, GripVertical, Music, Plus, Save, Trash2, XCircle } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Textarea } from "@/components/ui/input";
import {
  useCreateMockGroup,
  useUpdateMockGroup,
  useDeleteMockSection,
  useUpdateMockSection,
} from "@/hooks/use-mock";
import { ApiError } from "@/lib/api-client";
import { listeningRequiredSeconds, validateListeningScheduleFit } from "@/lib/mock-timing";
import { objectivePositionCount } from "@/lib/objective-question";
import type { MockExamDetail } from "@/lib/types";
import { groupIssueCount, groupSourceStatuses } from "./checks";
import { ListeningAudioGatePanel } from "./ListeningAudioGatePanel";
import { ConfirmDialog } from "./ConfirmDialog";
import { partRangeLabel, partTypeSummary } from "./ListeningPartEditor";
import { UndoRedoBar } from "./UndoRedoBar";
import { useUndoableState } from "./undo-history";
import { reorderList, remapGapNumbersInHtml } from "./reorder";
import { persistExamPatches } from "./persist";
import { tx, type RegisterSaveFn, type SaveDraftOptions, type Selection } from "./types";

/**
 * Listening section view: Parts 1–4 at a glance.
 *
 * Each part card shows audio state, question range/count and what is still
 * missing — the admin moves between parts without learning any storage model.
 * Creating a part never asks for partNumber/sortOrder/ids: the next free
 * part number is derived automatically.
 */
export function ListeningSectionPanel({
  examId,
  detail,
  sectionId,
  focusField,
  onSelect,
  registerSave,
  onDirty,
  onActivity,
}: {
  examId: string;
  detail: MockExamDetail;
  sectionId: string;
  focusField?: "duration";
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
  const updateGroup = useUpdateMockGroup(examId);
  const isMultilevel = detail.type === "multilevel";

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
  const durationInputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (focusField !== "duration") return;
    const el = durationInputRef.current;
    if (!el) return;
    el.scrollIntoView?.({ behavior: "smooth", block: "center" });
    el.focus();
    el.select?.();
  }, [focusField]);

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

  const parsedDuration = duration.trim() === "" ? null : Number(duration);
  const scheduleFitError = React.useMemo(
    () =>
      section
        ? validateListeningScheduleFit(
            { ...section, durationMinutes: parsedDuration != null && Number.isFinite(parsedDuration) ? parsedDuration : null },
            detail.type,
          )
        : null,
    [detail.type, parsedDuration, section],
  );
  const requiredAudioSec = React.useMemo(
    () => (section ? listeningRequiredSeconds(section.groups, detail.type) : 0),
    [detail.type, section],
  );

  const save = React.useCallback(async (opts?: SaveDraftOptions) => {
    const silent = opts?.silent === true;
    if (!section) return false;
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
  }, [section, title, duration, instructions, isMultilevel, update, t, tc]);

  React.useEffect(() => {
    registerSave((opts) => save(opts));
    return () => registerSave(null);
  }, [registerSave, save]);

  if (!section) return null;

  const parts = examContentUnits([...section.groups].sort((a, b) => a.sortOrder - b.sortOrder), "listening", detail.type !== "multilevel");
  const sources = groupSourceStatuses(section.groups, "listening", detail.type !== "multilevel");
  const questionCount = section.groups.reduce((a, g) => a + g.questions.length, 0);
  const nextPartNo = parts.reduce((m, g) => Math.max(m, g.number), parts.length) + 1;
  const maxParts = isMultilevel ? 6 : 4;
  const canAddPart = parts.length < maxParts && nextPartNo <= maxParts;

  async function handleReorderParts(fromIndex: number, toIndex: number) {
    if (!section || reordering || fromIndex === toIndex) return;
    const movedParts = reorderList(parts, fromIndex, toIndex);
    let cursor = 1;
    let sortCursor = 0;
    const renumberedGroupIds: string[] = [];
    const nextGroups = movedParts.flatMap((part, pi) =>
      part.groups.map((g) => {
        const numberMap = new Map<number, number>();
        let qChanged = false;
        const nextQuestions = g.questions.map((q, qi) => {
          const nextNum = cursor++;
          if (q.number !== nextNum) {
            qChanged = true;
            if (!numberMap.has(q.number)) numberMap.set(q.number, nextNum);
          }
          return q.number === nextNum && q.sortOrder === qi ? q : { ...q, number: nextNum, sortOrder: qi };
        });
        const nextHtml = g.contentHtml && numberMap.size > 0 ? remapGapNumbersInHtml(g.contentHtml, numberMap) : g.contentHtml;
        if (qChanged || nextHtml !== g.contentHtml) renumberedGroupIds.push(g.id);
        return {
          ...g,
          sortOrder: sortCursor++,
          partNumber: pi + 1,
          contentHtml: nextHtml,
          questions: nextQuestions,
        };
      }),
    );
    setReordering(true);
    try {
      const patchedSections = detail.sections.map((s) =>
        s.id === section.id ? { ...s, groups: nextGroups } : s,
      );
      await persistExamPatches({
        examId,
        originalSections: detail.sections,
        patchedSections,
        updatedSectionIds: [],
        updatedGroupIds: renumberedGroupIds,
        reorderedGroupIds: nextGroups.map((g) => g.id),
        queryClient: qc,
      });
      toast.success(tx(t, "groupsReordered", "Order updated and question numbering synced."));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : tc("unknownError"));
    } finally {
      setReordering(false);
    }
  }

  function handleAddPart() {
    if (!canAddPart) {
      toast.error(tx(t, "maxPartsReached", "Listening has 4 parts — all configured."));
      return;
    }
    createGroup.mutate(
      {
        sectionId: section!.id,
        input: {
          title: `Part ${nextPartNo}`,
          sortOrder: Math.max(-1, ...section!.groups.map((g) => g.sortOrder)) + 1,
          partNumber: nextPartNo,
          audioPlayLimit: 1,
        },
      },
      {
        onSuccess: (g) => onSelect({ kind: "group", groupId: (g as { id: string }).id }),
        onError: (e) => toast.error(e instanceof ApiError ? e.message : tc("unknownError")),
      },
    );
  }

  const moveTaskGroup = (groupId: string, parentGroupId: string) => updateGroup.mutate(
    { groupId, input: { parentGroupId } },
    { onError: (e) => toast.error(e instanceof ApiError ? e.message : tc("unknownError")) },
  );
  const reorderTaskGroup = (groupId: string, siblingId: string, before: boolean) => updateGroup.mutate(
    { groupId, input: { groupPlacement: { siblingId, before } } },
    { onError: (e) => toast.error(e instanceof ApiError ? e.message : tc("unknownError")) },
  );
  const selectGroup = (groupId: string) => onSelect({ kind: "group", groupId });
  const duplicateTaskGroup = (copyFromGroupId: string) => createGroup.mutate(
    { sectionId: section.id, input: { copyFromGroupId } },
    {
      onSuccess: (g) => selectGroup((g as { id: string }).id),
      onError: (e) => toast.error(e instanceof ApiError ? e.message : tc("unknownError")),
    },
  );
  const addTaskGroup = (parentGroupId: string) => createGroup.mutate(
    { sectionId: section.id, input: { parentGroupId, title: t("newUnitTaskGroup") } },
    {
      onSuccess: (g) => selectGroup((g as { id: string }).id),
      onError: (e) => toast.error(e instanceof ApiError ? e.message : tc("unknownError")),
    },
  );

  return (
    <div className="space-y-4">
      <ListeningAudioGatePanel examId={examId} />
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-bold text-fg">
          {tx(t, "parts", "Parts")} ({parts.length})
          <span className="ml-2 font-normal text-fg-muted">
            {questionCount} {questionCount === 1 ? tx(t, "questionOne", "question") : tx(t, "questions", "questions")}
          </span>
        </h3>
        <div className="ml-auto">
          <Button
            size="sm"
            loading={createGroup.isPending}
            onClick={handleAddPart}
            disabled={!canAddPart}
            title={!canAddPart ? tx(t, "maxPartsReached", "Listening has 4 parts — all configured.") : undefined}
          >
            <Plus className="size-4" aria-hidden />
            {parts.length === 0
              ? tx(t, "createPart1", "Create Part 1")
              : canAddPart
                ? tx(t, "addPart", `Add Part ${nextPartNo}`)
                : tx(t, "partsComplete", "Parts complete")}
          </Button>
        </div>
      </div>

      {parts.length === 0 ? (
        <Card>
          <CardContent className="space-y-2 p-5">
            <p className="text-sm font-semibold text-fg">
              {tx(t, "noPartsTitle", "Listening has no parts yet.")}
            </p>
            <p className="text-sm text-fg-muted">
              {tx(
                t,
                "noPartsHint",
                "IELTS Listening has 4 parts. Each part holds its own audio and question group — create Part 1 to begin, then upload its audio.",
              )}
            </p>
            <Button size="sm" loading={createGroup.isPending} onClick={handleAddPart}>
              <Plus className="size-4" aria-hidden />
              {tx(t, "createPart1", "Create Part 1")}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {parts.map(({ source: g, groups, number: partNo }, pi) => {
            const questions = groups.flatMap((group) => group.questions);
            const issues = groups.reduce((total, group) => total + groupIssueCount(group, "listening", sources.get(group.id)), 0);
            const n = questions.length;
            const range = partRangeLabel(questions.flatMap((q) => [
              q.displayNumber ?? q.number, q.displayNumberEnd ?? q.displayNumber ?? q.number,
            ]));
            const scoringPositions = questions.reduce((total, q) => total + objectivePositionCount(q), 0);
            const summary = partTypeSummary(questions.map((q) => q.type));
            const hasPartAudio = Boolean(g.hasAudio || g.audioUrl || groups.some((grp) => grp.hasAudio || grp.audioUrl));
            const missing: string[] = [];
            if (!hasPartAudio && n > 0) missing.push(tx(t, "audioMissingShort", "Audio missing"));
            if (n === 0) missing.push(tx(t, "noQuestionsShort", "No questions yet"));
            if (issues > 0 && n > 0 && hasPartAudio)
              missing.push(
                issues === 1
                  ? tx(t, "oneIssue", "1 issue")
                  : `${issues} ${tx(t, "issues", "issues")}`,
              );
            return (
              <div
                key={g.id}
                draggable={parts.length > 1 && !reordering}
                onDragStart={(e) => {
                  setDragIndex(pi);
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", String(pi));
                }}
                onDragOver={(e) => {
                  if (dragIndex == null) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  if (dragOverIndex !== pi) setDragOverIndex(pi);
                }}
                onDrop={(e) => {
                  if (dragIndex == null) return;
                  e.preventDefault();
                  const from = dragIndex;
                  setDragIndex(null);
                  setDragOverIndex(null);
                  if (from !== pi) void handleReorderParts(from, pi);
                }}
                onDragEnd={() => {
                  setDragIndex(null);
                  setDragOverIndex(null);
                }}
                className={`min-w-0 rounded-card border border-border transition ${dragOverIndex === pi && dragIndex !== pi ? "ring-2 ring-brand" : ""} ${dragIndex === pi ? "opacity-60" : ""}`}
              >
              <button
                type="button"
                onClick={() => onSelect({ kind: "group", groupId: g.id })}
                aria-label={`Part ${partNo}${g.title?.trim() ? ` — ${g.title.trim()}` : ""} — ${missing.length ? missing.join(", ") : tx(t, "ready", "Ready")}`}
                className="w-full rounded-card bg-surface p-4 text-left transition hover:bg-bg-subtle focus-visible:outline-2 focus-visible:outline-brand"
              >
                <div className="flex items-center gap-2">
                  {parts.length > 1 && (
                    <GripVertical className="size-4 shrink-0 cursor-grab text-fg-subtle" aria-hidden />
                  )}
                  {missing.length > 0 ? (
                    <XCircle className="size-4 shrink-0 text-danger" aria-hidden />
                  ) : (
                    <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden />
                  )}
                  <span className="truncate text-sm font-semibold text-fg">
                    Part {partNo}
                    {g.title?.trim() && g.title.trim() !== `Part ${partNo}` && (
                      <span className="font-normal text-fg-muted"> · {g.title.trim()}</span>
                    )}
                  </span>
                  <span className="ml-auto shrink-0 text-xs text-fg-muted">
                    {range ? `Q${range}` : "—"}
                    {" · "}
                    {n} {n === 1 ? tx(t, "questionOne", "question") : tx(t, "questions", "questions")}
                    {scoringPositions !== n && ` · ${t("scoringPositions", { count: scoringPositions })}`}
                  </span>
                </div>
                {summary && <p className="mt-1 text-xs text-fg-muted">{summary}</p>}
                <p className={`mt-1.5 flex items-center gap-1.5 text-[11px] ${missing.length ? "text-danger" : "text-success"}`}>
                  <Music className="size-3.5 shrink-0" aria-hidden />
                  {hasPartAudio
                    ? tx(t, "audioReady", "Audio ready")
                    : tx(t, "audioMissingShort", "Audio missing")}
                  {missing.length > 0 && (
                    <span className="text-fg-subtle">· {missing.join(" · ")}</span>
                  )}
                  <span className="ml-auto shrink-0 text-fg-subtle">
                    {tx(t, "openEditor", "Open editor →")}
                  </span>
                </p>
              </button>
              <UnitGroupActions groups={groups} select={selectGroup} add={g.partNumber && detail.type !== "multilevel" ? () => addTaskGroup(g.id) : undefined}
                duplicate={g.partNumber && detail.type !== "multilevel" ? duplicateTaskGroup : undefined}
                move={detail.type !== "multilevel" ? moveTaskGroup : undefined}
                reorder={detail.type !== "multilevel" ? reorderTaskGroup : undefined}
                busy={createGroup.isPending || updateGroup.isPending}
                targets={parts.filter((part) => part.source.id !== g.id && part.source.partNumber).map((part) => ({
                  id: part.source.id, label: part.source.title ?? `${t("partShort")} ${part.number}`,
                }))} />
              </div>
            );
          })}
        </div>
      )}

      {/* Section settings — duration matters for Timed mode. */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-sm">
              {tx(t, "listeningSettings", "Listening settings")}
            </CardTitle>
            <UndoRedoBar history={formHistory} />
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={tx(t, "title", "Title")} htmlFor="ls-title">
              <Input
                id="ls-title"
                value={title}
                onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
                placeholder="Listening"
              />
            </Field>
            <Field
              label={tx(t, "duration", "Duration (minutes)")}
              hint={
                isMultilevel
                  ? tx(t, "durationHintListeningMultilevel", "Fixed by the Multilevel specification (45 minutes).")
                  : tx(t, "durationHintListening", "Standard IELTS Listening is 30 minutes total across Parts 1–4. Leave empty to calculate timing automatically from uploaded audio + 2-minute review.")
              }
              htmlFor="ls-dur"
            >
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <Input
                    ref={durationInputRef}
                    id="ls-dur"
                    type="number"
                    min={1}
                    max={300}
                    value={isMultilevel ? "45" : duration}
                    onChange={(e) => setForm((prev) => ({ ...prev, duration: e.target.value }))}
                    placeholder={isMultilevel ? "45" : "Audio-derived"}
                    disabled={isMultilevel}
                  />
                  {!isMultilevel && duration !== "30" && (
                    <Button type="button" size="sm" variant="outline" onClick={() => setForm((prev) => ({ ...prev, duration: "30" }))}>
                      30 min
                    </Button>
                  )}
                  {!isMultilevel && duration !== "" && (
                    <Button type="button" size="sm" variant="ghost" onClick={() => setForm((prev) => ({ ...prev, duration: "" }))}>
                      {tx(t, "audioDerivedMode", "Auto")}
                    </Button>
                  )}
                </div>
                {requiredAudioSec > 0 && !isMultilevel && (
                  <p className="text-[11px] text-fg-muted">
                    {tx(t, "listeningRequiredSchedule", "Required playback schedule (audio + preview + 2 min review):")} {Math.ceil(requiredAudioSec / 60)} min
                  </p>
                )}
                {scheduleFitError && (
                  <div
                    role="alert"
                    data-testid="listening-duration-fit-error"
                    className="space-y-2 rounded-field border border-danger-border bg-danger-bg px-2.5 py-2 text-xs text-danger"
                  >
                    <p>{scheduleFitError}</p>
                    {!isMultilevel && requiredAudioSec > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          data-testid="listening-autofix-min-duration"
                          onClick={() =>
                            setForm((prev) => ({
                              ...prev,
                              duration: String(Math.ceil(requiredAudioSec / 60)),
                            }))
                          }
                        >
                          {tx(t, "useRequiredMinutes", "Set to {minutes} min", {
                            minutes: Math.ceil(requiredAudioSec / 60),
                          })}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          data-testid="listening-autofix-audio-derived"
                          onClick={() => setForm((prev) => ({ ...prev, duration: "" }))}
                        >
                          {tx(t, "switchToAudioDerived", "Use audio-derived timing")}
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </Field>
          </div>
          <Field label={tx(t, "sectionInstructions", "Section instructions")} htmlFor="ls-instr">
            <Textarea
              id="ls-instr"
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
        title={`${tx(t, "deleteSection", "Delete section")} — Listening?`}
        description={tx(
          t,
          "deleteSectionConfirm",
          `Delete this section with all its content? This will remove its ${section.groups.length} parts and ${questionCount} questions.`,
        )}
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
