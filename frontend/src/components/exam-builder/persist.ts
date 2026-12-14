"use client";

import type { QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import type { MockGroup, MockSection } from "@/lib/types";
import { remapGapNumbersInHtml } from "./reorder";

function groupPayloadForSave(group: MockGroup) {
  return {
    title: group.title ?? undefined,
    instructions: group.instructions ?? "",
    passageText: group.passageText ?? "",
    contentHtml: group.contentHtml ?? "",
    contentLayout: group.contentLayout ?? undefined,
    optionsReusable: group.optionsReusable ?? null,
    partNumber: group.partNumber ?? undefined,
    audioScript: group.audioScript ?? "",
    audioDurationSec: group.audioDurationSec ?? undefined,
    audioPlayLimit: group.audioPlayLimit ?? 1,
    questions: group.questions.map((q) => ({
      id: q.id,
      number: q.number,
      type: q.type,
      prompt: q.prompt,
      options: q.options ?? [],
      correctAnswers: q.correctAnswers ?? [],
      acceptedVariants: q.acceptedVariants ?? [],
      points: q.points,
      wordLimit: q.wordLimit ?? undefined,
      answerRule: q.answerRule ?? null,
      evidenceText: q.evidenceText ?? null,
      reviewExplanation: q.reviewExplanation ?? null,
      audioStartSec: q.audioStartSec ?? null,
    })),
    deletedQuestionIds: [] as string[],
  };
}

/**
 * Persist batch section/group edits (from Auto-Fix or section-level Drag & Drop).
 *
 * Uses a safe 2-pass numbering step whenever multiple groups in the same section
 * swap overlapping question numbers so backend `_assert_numbers` (unique 1..200 per
 * section) never rejects an intermediate save with HTTP 400.
 */
export async function persistExamPatches({
  examId,
  originalSections,
  patchedSections,
  updatedSectionIds,
  updatedGroupIds,
  reorderedGroupIds = [],
  queryClient,
}: {
  examId: string;
  originalSections: MockSection[];
  patchedSections: MockSection[];
  updatedSectionIds: string[];
  updatedGroupIds: string[];
  reorderedGroupIds?: string[];
  queryClient: QueryClient;
}): Promise<void> {
  // 1. Update section metadata (e.g. default timing values)
  for (const sectionId of updatedSectionIds) {
    const nextSec = patchedSections.find((s) => s.id === sectionId);
    if (!nextSec) continue;
    await api.patch(`/mock/sections/${sectionId}`, {
      durationMinutes: nextSec.durationMinutes ?? undefined,
    });
  }

  // 2. Update group sortOrder / partNumber when groups were reordered
  const reorderSet = new Set(reorderedGroupIds);
  if (reorderSet.size > 0) {
    for (const sec of patchedSections) {
      for (const group of sec.groups) {
        if (!reorderSet.has(group.id)) continue;
        const origSec = originalSections.find((s) => s.id === sec.id);
        const origGroup = origSec?.groups.find((g) => g.id === group.id);
        const patch: Record<string, unknown> = {};
        if (!origGroup || origGroup.sortOrder !== group.sortOrder) {
          patch.sortOrder = group.sortOrder;
        }
        if (sec.skill === "listening" && origGroup?.partNumber !== group.partNumber && group.partNumber != null) {
          patch.partNumber = group.partNumber;
        }
        if (Object.keys(patch).length > 0) {
          await api.patch(`/mock/groups/${group.id}`, patch);
        }
      }
    }
  }

  // 3. Persist modified group contents (with collision-safe 2-pass numbering per section)
  const groupSet = new Set(updatedGroupIds);
  for (const nextSec of patchedSections) {
    const origSec = originalSections.find((s) => s.id === nextSec.id);
    const targetGroups = nextSec.groups.filter((g) => groupSet.has(g.id));
    if (targetGroups.length === 0) continue;

    // Check if writing target groups directly could collide with numbers currently held by sibling groups.
    const liveNumbersByGroup = new Map<string, Set<number>>();
    for (const g of origSec?.groups ?? nextSec.groups) {
      liveNumbersByGroup.set(g.id, new Set(g.questions.map((q) => q.number)));
    }

    const needsTwoPass = targetGroups.length > 1 && targetGroups.some((g) => {
      const nextNums = g.questions.map((q) => q.number);
      for (const [otherId, otherNums] of liveNumbersByGroup) {
        if (otherId === g.id) continue;
        if (nextNums.some((n) => otherNums.has(n))) return true;
      }
      return false;
    });

    if (needsTwoPass) {
      // Allocate temporary unused numbers counting down from 200 (backend allows 1..200).
      const usedEverywhere = new Set<number>();
      for (const set of liveNumbersByGroup.values()) for (const n of set) usedEverywhere.add(n);
      for (const g of targetGroups) for (const q of g.questions) usedEverywhere.add(q.number);

      let tempCursor = 200;
      const allocTemp = (): number => {
        while (tempCursor >= 1 && usedEverywhere.has(tempCursor)) tempCursor -= 1;
        if (tempCursor < 1) return 200;
        usedEverywhere.add(tempCursor);
        return tempCursor--;
      };

      for (const group of targetGroups) {
        if (group.questions.length === 0) continue;
        const tempMap = new Map<number, number>();
        const tempQuestions = group.questions.map((q) => {
          const tNum = allocTemp();
          tempMap.set(q.number, tNum);
          return { ...q, number: tNum };
        });
        const tempGroup: MockGroup = {
          ...group,
          contentHtml: group.contentHtml ? remapGapNumbersInHtml(group.contentHtml, tempMap) : group.contentHtml,
          questions: tempQuestions,
        };
        await api.put(`/mock/groups/${group.id}/content`, groupPayloadForSave(tempGroup));
        liveNumbersByGroup.set(group.id, new Set(tempQuestions.map((q) => q.number)));
      }
    }

    for (const group of targetGroups) {
      await api.put(`/mock/groups/${group.id}/content`, groupPayloadForSave(group));
    }
  }

  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["mock-exam"] }),
    queryClient.invalidateQueries({ queryKey: ["mock-exams"] }),
    queryClient.invalidateQueries({ queryKey: ["mock-readiness", examId] }),
  ]);
}
