export interface ContentGroup {
  id?: string;
  title?: string | null;
  passageText?: string | null;
  stimulusRef?: string | null;
  partNumber?: number | null;
  hasAudio?: boolean;
  audioStartSeconds?: number | null;
  audioEndSeconds?: number | null;
  startSec?: number | null;
  endSec?: number | null;
}

export interface ContentUnit<T extends ContentGroup> {
  key: string;
  number: number;
  source: T;
  groups: T[];
}

export function examContentUnits<T extends ContentGroup>(
  groups: readonly T[],
  skill: string,
  canonicalListening = true,
): ContentUnit<T>[] {
  const units: ContentUnit<T>[] = [];
  const explicit = new Map<string, ContentUnit<T>>();
  let previousText = "";
  let previousPassage: string | undefined;
  let previousListeningRef: string | null = null;
  let previousListeningSlice: string | null = null;
  for (const [index, group] of groups.entries()) {
    let ref: string | null = null;
    if (skill === "reading") {
      ref = group.stimulusRef ?? null;
    } else if (skill === "listening" && canonicalListening) {
      const start = group.audioStartSeconds ?? group.startSec;
      const end = group.audioEndSeconds ?? group.endSec;
      const slice = start != null && end != null ? `${start}:${end}` : null;
      if (group.partNumber) {
        ref = String(group.partNumber);
      } else {
        // Continuation groups can arrive without an explicit partNumber in legacy
        // content. Resolve them from an authored "Part N" title, their shared audio
        // slice, or the preceding part instead of creating a bogus extra tab.
        const titlePart = group.title?.match(/\bpart\s+([1-9][0-9]*)\b/i)?.[1];
        const sameSlice = slice != null && slice === previousListeningSlice;
        if (titlePart) ref = titlePart;
        else if (slice && !sameSlice) ref = `time:${slice}`;
        else ref = previousListeningRef;
      }
      if (ref) previousListeningRef = ref;
      previousListeningSlice = slice;
    }
    const text = skill === "reading" && !ref ? (group.passageText ?? "").trim().replace(/\s+/g, " ") : "";
    const passage = text ? group.title?.match(/\bpassage\s+([1-9][0-9]*)\b/i)?.[1] : undefined;
    const samePassage = !passage || !previousPassage || passage === previousPassage;
    let unit = ref ? explicit.get(ref) : text && text === previousText && samePassage ? units.at(-1) : undefined;
    if (!unit) {
      unit = { key: ref ? `${skill}:${ref}` : group.id ?? String(index), number: units.length + 1, source: group, groups: [] };
      units.push(unit);
      previousPassage = undefined;
      if (ref) explicit.set(ref, unit);
    }
    unit.groups.push(group);
    if (skill === "reading" && !unit.source.passageText?.trim() && group.passageText?.trim()) unit.source = group;
    if (skill === "listening" && !unit.source.hasAudio && group.hasAudio) unit.source = group;
    previousPassage = passage ?? previousPassage;
    previousText = text;
  }
  if (skill === "listening" && canonicalListening && units.every((unit) => unit.source.partNumber)) {
    units.sort((a, b) => a.source.partNumber! - b.source.partNumber!);
  }
  return units.map((unit, index) => ({
    ...unit,
    number: skill === "listening" ? unit.source.partNumber ?? index + 1 : index + 1,
  }));
}
