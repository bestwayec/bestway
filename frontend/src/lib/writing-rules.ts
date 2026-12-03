/**
 * Writing rules of the exam window.
 *
 * Word count, close to how IELTS examiners count: words are separated by spaces; a
 * hyphenated word ("well-known") or a contraction ("don't") is one word; numbers count as
 * words; a token with no letter or digit (a dash, dots, a lone bracket) is not a word.
 */
const HAS_WORD_CHARACTER = /[\p{L}\p{N}]/u;

export function countWords(text: string): number {
  return text.split(/\s+/u).filter((token) => HAS_WORD_CHARACTER.test(token)).length;
}

/** Paragraphs: blocks of text separated by a line break; empty lines and lines with no word do not count. */
export function countParagraphs(text: string): number {
  return text.split(/\r?\n+/u).filter((line) => HAS_WORD_CHARACTER.test(line)).length;
}

/** IELTS Writing guidance: about 20 minutes on Task 1 and 40 on Task 2 (the test's own advice). */
export function suggestedWritingMinutes(questionType: string | undefined): number | null {
  return questionType === "essay_task1" ? 20 : questionType === "essay_task2" ? 40 : null;
}

/**
 * Clipboard policy in the timed exam: text cannot be pasted in from outside the exam, and
 * exam content cannot be copied out; inside a writing answer the student may cut, copy and
 * paste their own text. Only the last text copied inside the answer can be pasted.
 */
export const WRITING_AREA_ATTRIBUTE = "data-exam-writing";
let internalClipboard: string | null = null;

const normalise = (text: string) => text.replace(/\r\n/g, "\n").trim();

function inWritingArea(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(`[${WRITING_AREA_ATTRIBUTE}]`));
}

function selectedText(target: EventTarget | null): string {
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
    const start = target.selectionStart ?? 0;
    const end = target.selectionEnd ?? 0;
    return target.value.slice(start, end);
  }
  return typeof window !== "undefined" ? String(window.getSelection() ?? "") : "";
}

export type ClipboardDecision = "allow" | "block";

/** Decide one copy / cut / paste event. Copying inside an answer remembers the text. */
export function clipboardDecision(kind: "copy" | "cut" | "paste", event: { target: EventTarget | null; clipboardData?: DataTransfer | null }): ClipboardDecision {
  if (!inWritingArea(event.target)) return "block";
  if (kind === "copy" || kind === "cut") {
    const text = selectedText(event.target);
    internalClipboard = text ? normalise(text) : internalClipboard;
    return "allow";
  }
  const pasted = event.clipboardData?.getData("text/plain") ?? "";
  return internalClipboard !== null && normalise(pasted) === internalClipboard && pasted.length > 0 ? "allow" : "block";
}

/** For tests and a new attempt. */
export function resetInternalClipboard() {
  internalClipboard = null;
}

function normalizeForCompare(text: string): string {
  return text.toLowerCase().replace(/[\s\u00a0]+/g, " ").replace(/[()[\].,;:!?—–-]+/g, " ").trim();
}

/**
 * Separates Writing task instructions from the question prompt when an imported or authored
 * exam stored the exact same text in both fields, without removing unique instructions.
 */
export function distinctWritingTaskContent(
  instructions: string | null | undefined,
  prompt: string | null | undefined,
): { instructions: string | null; prompt: string | null } {
  const cleanInstr = (instructions ?? "").trim() || null;
  const cleanPrompt = (prompt ?? "").trim() || null;
  if (!cleanInstr || !cleanPrompt) {
    return { instructions: cleanInstr, prompt: cleanPrompt };
  }
  const normInstr = normalizeForCompare(cleanInstr);
  const normPrompt = normalizeForCompare(cleanPrompt);
  if (!normInstr || !normPrompt) {
    return { instructions: cleanInstr, prompt: cleanPrompt };
  }
  if (normInstr === normPrompt || normInstr.includes(normPrompt)) {
    return { instructions: cleanInstr, prompt: null };
  }
  if (normPrompt.includes(normInstr)) {
    return { instructions: null, prompt: cleanPrompt };
  }
  return { instructions: cleanInstr, prompt: cleanPrompt };
}

