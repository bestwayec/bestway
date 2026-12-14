import type { MockSkill } from "@/lib/types";

const GAP_TAG_RE = /<span\s+data-gap="(\d{1,3})"\s*>\s*<\/span>/g;

/** Immutable list move; returns the original array reference when indices are invalid or unchanged. */
export function reorderList<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length
  ) {
    return items as T[];
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

/**
 * Safely remap `<span data-gap="OLD"></span>` placeholders in `contentHtml`
 * using a two-phase token swap so overlapping swaps (e.g. 1 <-> 2) never collide.
 */
export function remapGapNumbersInHtml(
  contentHtml: string,
  numberMap: ReadonlyMap<number, number>,
): string {
  if (!contentHtml || numberMap.size === 0) return contentHtml;
  const tokens = new Map<string, number>();
  let seq = 0;
  const staged = contentHtml.replace(GAP_TAG_RE, (full, rawNum: string) => {
    const oldNum = Number(rawNum);
    const mapped = numberMap.get(oldNum);
    if (mapped == null || mapped === oldNum) return full;
    const token = `__BW_GAP_REMAP_${seq++}__`;
    tokens.set(token, mapped);
    return token;
  });
  if (tokens.size === 0) return staged;
  let result = staged;
  for (const [token, nextNum] of tokens) {
    result = result.replace(token, `<span data-gap="${nextNum}"></span>`);
  }
  return result;
}

export interface ReorderQuestionsResult<T extends { number: number }> {
  questions: T[];
  contentHtml: string | null | undefined;
  changed: boolean;
  numberMap: Map<number, number>;
}

/**
 * Reorder questions inside a group and cleanly recalculate their numbers.
 *
 * Preserves the group's existing sorted slot numbers (e.g. Q14..Q20 stay 14..20
 * so sibling groups in the section never collide). If the group contained
 * duplicate numbers, assigns clean sequential numbers starting at the minimum.
 * Any `<span data-gap="N"></span>` tokens in `contentHtml` are remapped to match.
 */
export function reorderQuestionsWithNumbers<T extends { number: number }>(
  questions: readonly T[],
  fromIndex: number,
  toIndex: number,
  contentHtml?: string | null,
): ReorderQuestionsResult<T> {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= questions.length ||
    toIndex >= questions.length
  ) {
    return {
      questions: questions as T[],
      contentHtml,
      changed: false,
      numberMap: new Map(),
    };
  }

  const reordered = reorderList(questions, fromIndex, toIndex);
  const sortedNumbers = [...questions.map((q) => q.number)].sort((a, b) => a - b);
  const uniqueCount = new Set(sortedNumbers).size;
  const start = sortedNumbers[0] ?? 1;
  const targetSlots =
    uniqueCount === sortedNumbers.length
      ? sortedNumbers
      : sortedNumbers.map((_, idx) => start + idx);

  const numberMap = new Map<number, number>();
  const numbered = reordered.map((q, idx) => {
    const nextNumber = targetSlots[idx] ?? idx + 1;
    if (q.number !== nextNumber && !numberMap.has(q.number)) {
      numberMap.set(q.number, nextNumber);
    }
    return q.number === nextNumber ? q : { ...q, number: nextNumber };
  });

  const nextHtml =
    contentHtml && numberMap.size > 0
      ? remapGapNumbersInHtml(contentHtml, numberMap)
      : contentHtml;

  return {
    questions: numbered,
    contentHtml: nextHtml,
    changed: true,
    numberMap,
  };
}

export interface ReorderableGroup {
  id: string;
  sortOrder: number;
  partNumber?: number | null;
  contentHtml?: string | null;
  questions: Array<{ id: string; number: number; sortOrder?: number }>;
}

export interface ReorderGroupsResult<G extends ReorderableGroup> {
  groups: G[];
  changed: boolean;
  /** Group IDs whose questions or contentHtml changed due to renumbering. */
  renumberedGroupIds: string[];
}

/**
 * Reorder question groups within a section, recalculating `sortOrder`,
 * distinct listening `partNumber`s, and sequential 1..N question numbering
 * across the section cleanly (remapping inline `contentHtml` gaps too).
 */
export function reorderGroupsInSection<G extends ReorderableGroup>(
  groups: readonly G[],
  fromIndex: number,
  toIndex: number,
  skill: MockSkill,
): ReorderGroupsResult<G> {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= groups.length ||
    toIndex >= groups.length
  ) {
    return { groups: groups as G[], changed: false, renumberedGroupIds: [] };
  }

  const moved = reorderList(groups, fromIndex, toIndex);
  const distinctListeningParts =
    skill === "listening" &&
    moved.every((g) => g.partNumber != null) &&
    new Set(moved.map((g) => g.partNumber)).size === moved.length;

  let cursor = 1;
  const renumberedGroupIds: string[] = [];

  const updated = moved.map((g, gi) => {
    const numberMap = new Map<number, number>();
    let groupQuestionChanged = false;
    const nextQuestions = g.questions.map((q, qi) => {
      const nextNum = cursor++;
      if (q.number !== nextNum) {
        groupQuestionChanged = true;
        if (!numberMap.has(q.number)) numberMap.set(q.number, nextNum);
      }
      const nextSort = q.sortOrder !== undefined ? qi : q.sortOrder;
      return q.number === nextNum && q.sortOrder === nextSort
        ? q
        : { ...q, number: nextNum, ...(nextSort !== undefined ? { sortOrder: nextSort } : {}) };
    });

    const nextHtml =
      g.contentHtml && numberMap.size > 0
        ? remapGapNumbersInHtml(g.contentHtml, numberMap)
        : g.contentHtml;

    if (groupQuestionChanged || nextHtml !== g.contentHtml) {
      renumberedGroupIds.push(g.id);
    }

    return {
      ...g,
      sortOrder: gi,
      ...(distinctListeningParts ? { partNumber: gi + 1 } : {}),
      contentHtml: nextHtml,
      questions: nextQuestions,
    };
  });

  return {
    groups: updated,
    changed: true,
    renumberedGroupIds,
  };
}
