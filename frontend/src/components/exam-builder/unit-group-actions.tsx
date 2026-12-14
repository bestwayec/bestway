"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { MockGroup } from "@/lib/types";
import { tx } from "./types";

export function UnitGroupActions({ groups, select, add, busy, duplicate, move, reorder, targets }: {
  groups: MockGroup[];
  select: (id: string) => void;
  add?: () => void;
  busy: boolean;
  duplicate?: (groupId: string) => void;
  move?: (groupId: string, parentGroupId: string) => void;
  reorder?: (groupId: string, siblingId: string, before: boolean) => void;
  targets?: Array<{ id: string; label: string }>;
}) {
  const t = useTranslations("examBuilder");
  const [dragId, setDragId] = React.useState<string | null>(null);
  const [overId, setOverId] = React.useState<string | null>(null);

  return <div className="flex flex-wrap gap-2 border-t border-border p-2">
    {groups.map((group, index) => {
      const previous = groups[index - 1];
      const next = groups[index + 1];
      const canDrag = Boolean(reorder && groups.length > 1 && !busy);
      return (
        <div
          key={group.id}
          draggable={canDrag}
          onDragStart={(e) => {
            if (!canDrag) return;
            e.stopPropagation();
            setDragId(group.id);
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", group.id);
          }}
          onDragOver={(e) => {
            if (!dragId || dragId === group.id) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = "move";
            if (overId !== group.id) setOverId(group.id);
          }}
          onDrop={(e) => {
            if (!reorder || !dragId || dragId === group.id) return;
            e.preventDefault();
            e.stopPropagation();
            const fromIndex = groups.findIndex((g) => g.id === dragId);
            setDragId(null);
            setOverId(null);
            if (fromIndex < 0) return;
            reorder(dragId, group.id, fromIndex > index);
          }}
          onDragEnd={() => {
            setDragId(null);
            setOverId(null);
          }}
          className={`flex flex-wrap items-center gap-1.5 rounded-field transition ${overId === group.id && dragId !== group.id ? "ring-2 ring-brand" : ""} ${dragId === group.id ? "opacity-60" : ""}`}
        >
          {canDrag && (
            <span
              className="cursor-grab text-fg-subtle hover:text-fg active:cursor-grabbing"
              title={tx(t, "dragToReorder", "Drag to reorder")}
              aria-hidden
            >
              <GripVertical className="size-3.5" />
            </span>
          )}
          {groups.length > 1 && <Button type="button" variant="outline" size="sm" onClick={() => select(group.id)}>
            {group.title || t("questions")}
          </Button>}
          {duplicate && <Button type="button" variant="outline" size="sm" disabled={busy}
            aria-label={t("duplicateUnitTaskGroup", { group: group.title || t("questions") })}
            onClick={() => duplicate(group.id)}>{t("duplicateUnitTaskGroupShort")}</Button>}
          {reorder && (
            <>
              {previous && <Button type="button" variant="ghost" size="sm" disabled={busy}
                aria-label={t("moveUnitTaskGroupUp", { group: group.title || t("questions") })}
                onClick={() => reorder(group.id, previous.id, true)}><ArrowUp className="size-4" aria-hidden /></Button>}
              {next && <Button type="button" variant="ghost" size="sm" disabled={busy}
                aria-label={t("moveUnitTaskGroupDown", { group: group.title || t("questions") })}
                onClick={() => reorder(group.id, next.id, false)}><ArrowDown className="size-4" aria-hidden /></Button>}
            </>
          )}
          {move && !!targets?.length && !group.passageText?.trim() && !group.hasAudio && (
            <select aria-label={t("moveUnitTaskGroup", { group: group.title ?? t("questions") })}
              className="h-8 max-w-48 rounded-field border border-border bg-surface px-1.5 text-xs"
              value="" disabled={busy} onChange={(event) => move(group.id, event.target.value)}>
              <option value="" disabled>{t("moveUnitTaskGroupShort")}</option>
              {targets.map((target) => <option key={target.id} value={target.id}>{target.label}</option>)}
            </select>
          )}
        </div>
      );
    })}
    {add && <Button type="button" variant="outline" size="sm" loading={busy} onClick={add}>{t("addUnitTaskGroup")}</Button>}
  </div>;
}
