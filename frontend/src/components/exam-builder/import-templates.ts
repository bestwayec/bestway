import {
  createIeltsFullTemplate,
  createIeltsSpeakingTemplate,
  createIeltsWritingTemplate,
  createMultilevelTemplate,
} from "./template-packages";
import { DEFAULT_GENERAL_ENGLISH_EXAM } from "@/lib/general-english-checker";
import { DEFAULT_ENTRY_EXAM_TEMPLATE } from "@/lib/entry-exam";

export type ExamImportTemplateId =
  | "ielts-academic-full"
  | "listening-full"
  | "listening-part-1"
  | "listening-part-2"
  | "listening-part-3"
  | "listening-part-4"
  | "academic-reading-full"
  | "reading-passage-1"
  | "reading-passage-2"
  | "reading-passage-3"
  | "ielts-academic-writing"
  | "ielts-general-writing"
  | "ielts-speaking"
  | "multilevel-full"
  | "multilevel-listening"
  | "multilevel-reading"
  | "multilevel-writing"
  | "multilevel-speaking"
  | "sat-full"
  | "sat-rw-module-1"
  | "sat-rw-module-2"
  | "sat-math-module-1"
  | "sat-math-module-2"
  | "general-english-full"
  | "general-english-entry-exam"
  | "general-english-grammar"
  | "general-english-reading"
  | "general-english-writing";

/** The exam family a template belongs to; IELTS, Multilevel, Digital SAT and General English structures differ. */
export type ExamImportTemplateFamily = "ielts" | "multilevel" | "sat" | "general_english";
/** "full" = full mock / full test. */
export type ExamImportTemplateSkill = "full" | "listening" | "reading" | "writing" | "speaking" | "math" | "grammar";

export interface ExamImportTemplateOption {
  id: ExamImportTemplateId;
  family: ExamImportTemplateFamily;
  skill: ExamImportTemplateSkill;
  /** The `exam.type` the generated package declares (drives draft compatibility). */
  examType: "ielts_academic" | "ielts_general" | "multilevel" | "sat" | "general_english";
  label: string;
  description: string;
  fileName: string;
}

export const EXAM_IMPORT_TEMPLATES: readonly ExamImportTemplateOption[] = [
  {
    id: "ielts-academic-full",
    family: "ielts",
    skill: "full",
    examType: "ielts_academic",
    label: "IELTS Academic · Full mock · 4 skills",
    description:
      "Listening (4 parts / 40), Academic Reading (3 passages / 40), Writing Task 1 + Task 2 and Speaking Parts 1–3. Upload Listening audio and the Task 1 visual after import.",
    fileName: "ielts-academic-full-mock-template.json",
  },
  {
    id: "listening-full",
    family: "ielts",
    skill: "listening",
    examType: "ielts_academic",
    label: "IELTS Listening · Full test · 4 parts / 40 questions",
    description:
      "A 30-minute Listening package with four parts. Audio is added by the teacher in each Part editor after import.",
    fileName: "ielts-listening-full-template.json",
  },
  {
    id: "listening-part-1",
    family: "ielts",
    skill: "listening",
    examType: "ielts_academic",
    label: "Listening Part 1 · Questions 1–10",
    description:
      "Everyday social conversation with a form/table-completion scaffold. Teacher uploads the Part 1 audio after import.",
    fileName: "ielts-listening-part-1-template.json",
  },
  {
    id: "listening-part-2",
    family: "ielts",
    skill: "listening",
    examType: "ielts_academic",
    label: "Listening Part 2 · Questions 11–20",
    description:
      "Everyday social monologue with plan/map labels and single-answer multiple choice. Teacher adds audio and the visual in the editor.",
    fileName: "ielts-listening-part-2-template.json",
  },
  {
    id: "listening-part-3",
    family: "ielts",
    skill: "listening",
    examType: "ielts_academic",
    label: "Listening Part 3 · Questions 21–30",
    description:
      "Educational or training discussion with matching and multiple-choice questions. Teacher uploads the Part 3 audio after import.",
    fileName: "ielts-listening-part-3-template.json",
  },
  {
    id: "listening-part-4",
    family: "ielts",
    skill: "listening",
    examType: "ielts_academic",
    label: "Listening Part 4 · Questions 31–40",
    description:
      "Academic monologue/lecture with a note-completion scaffold. Teacher uploads the Part 4 audio after import.",
    fileName: "ielts-listening-part-4-template.json",
  },
  {
    id: "academic-reading-full",
    family: "ielts",
    skill: "reading",
    examType: "ielts_academic",
    label: "Academic Reading · Full test · 3 passages / 40 questions",
    description:
      "A 60-minute package containing Passage 1 (Q1–13), Passage 2 (Q14–26) and Passage 3 (Q27–40).",
    fileName: "ielts-academic-reading-full-template.json",
  },
  {
    id: "reading-passage-1",
    family: "ielts",
    skill: "reading",
    examType: "ielts_academic",
    label: "Reading Passage 1 · Questions 1–13",
    description: "Passage 1 reference covering TFNG, single choice, note completion and short answers.",
    fileName: "ielts-reading-passage-1-template.json",
  },
  {
    id: "reading-passage-2",
    family: "ielts",
    skill: "reading",
    examType: "ielts_academic",
    label: "Reading Passage 2 · Questions 14–26",
    description: "Passage 2 reference covering headings, features, sentence and table completion.",
    fileName: "ielts-reading-passage-2-template.json",
  },
  {
    id: "reading-passage-3",
    family: "ielts",
    skill: "reading",
    examType: "ielts_academic",
    label: "Reading Passage 3 · Questions 27–40",
    description: "Passage 3 reference covering YNNG, multi-select, matching, summary and diagram labels.",
    fileName: "ielts-reading-passage-3-template.json",
  },
  {
    id: "ielts-academic-writing",
    family: "ielts",
    skill: "writing",
    examType: "ielts_academic",
    label: "IELTS Academic Writing · Task 1 visual + Task 2 essay",
    description:
      "60 minutes: Task 1 chart/graph/table/map/process report (150 words) with an image to attach, and a Task 2 essay (250 words).",
    fileName: "ielts-academic-writing-template.json",
  },
  {
    id: "ielts-general-writing",
    family: "ielts",
    skill: "writing",
    examType: "ielts_general",
    label: "IELTS General Training Writing · Letter + essay",
    description: "60 minutes: Task 1 letter with three bullet points (150 words) and a Task 2 essay (250 words).",
    fileName: "ielts-general-writing-template.json",
  },
  {
    id: "ielts-speaking",
    family: "ielts",
    skill: "speaking",
    examType: "ielts_academic",
    label: "IELTS Speaking · Parts 1–3",
    description: "Part 1 interview topics, Part 2 cue card (1 min preparation, 2 min talk) and Part 3 discussion.",
    fileName: "ielts-speaking-template.json",
  },
  {
    id: "multilevel-full",
    family: "multilevel",
    skill: "full",
    examType: "multilevel",
    label: "CEFR Multilevel · Full mock · 4 sections (195 min)",
    description:
      "Listening 6 parts / 35 (45 min), Reading 5 parts / 35 (60 min), Writing 3 tasks (60 min), Speaking 4 parts (30 min) — BestWay's configured Multilevel blueprint.",
    fileName: "multilevel-full-mock-template.json",
  },
  {
    id: "multilevel-listening",
    family: "multilevel",
    skill: "listening",
    examType: "multilevel",
    label: "Multilevel Listening · 6 parts / 35 questions",
    description: "Parts 1–6 with the configured question types and option counts. Upload each part's audio after import.",
    fileName: "multilevel-listening-template.json",
  },
  {
    id: "multilevel-reading",
    family: "multilevel",
    skill: "reading",
    examType: "multilevel",
    label: "Multilevel Reading · 5 parts / 35 questions",
    description: "Parts 1–5: gap filling, matching, headings, multiple choice with True/False/Not Given, and mixed Part 5.",
    fileName: "multilevel-reading-template.json",
  },
  {
    id: "multilevel-writing",
    family: "multilevel",
    skill: "writing",
    examType: "multilevel",
    label: "Multilevel Writing · Task 1.1, Task 1.2 & Task 2",
    description:
      "60 minutes: informal letter (about 50 words) and formal letter (120–150 words) on one shared stimulus, and a publication task (180–200 words).",
    fileName: "multilevel-writing-template.json",
  },
  {
    id: "multilevel-speaking",
    family: "multilevel",
    skill: "speaking",
    examType: "multilevel",
    label: "Multilevel Speaking · Parts 1.1, 1.2, 2 & 3",
    description: "Interview, picture comparison (attach the two pictures), monologue and discussion with preparation times.",
    fileName: "multilevel-speaking-template.json",
  },
  {
    id: "sat-full",
    family: "sat",
    skill: "full",
    examType: "sat",
    label: "Digital SAT · Full Mock · 4 Modules (400–1600)",
    description:
      "Reading & Writing Modules 1–2 (32 min each) + Math Modules 1–2 (35 min each) with MCQ and Math SPR grid-in examples.",
    fileName: "digital-sat-full-mock-template.json",
  },
  {
    id: "sat-rw-module-1",
    family: "sat",
    skill: "reading",
    examType: "sat",
    label: "Digital SAT · Reading & Writing Module 1 (32 min)",
    description: "Single R&W Module 1 practice set with multiple-choice questions.",
    fileName: "digital-sat-rw-module-1-template.json",
  },
  {
    id: "sat-rw-module-2",
    family: "sat",
    skill: "reading",
    examType: "sat",
    label: "Digital SAT · Reading & Writing Module 2 (32 min)",
    description: "Single R&W Module 2 practice set with multiple-choice questions.",
    fileName: "digital-sat-rw-module-2-template.json",
  },
  {
    id: "sat-math-module-1",
    family: "sat",
    skill: "math",
    examType: "sat",
    label: "Digital SAT · Math Module 1 (35 min · MCQ + SPR)",
    description: "Math Module 1 set with multiple-choice and Student-Produced Response (grid-in) numeric questions.",
    fileName: "digital-sat-math-module-1-template.json",
  },
  {
    id: "sat-math-module-2",
    family: "sat",
    skill: "math",
    examType: "sat",
    label: "Digital SAT · Math Module 2 (35 min · MCQ + SPR)",
    description: "Math Module 2 set with multiple-choice and Student-Produced Response (grid-in) numeric questions.",
    fileName: "digital-sat-math-module-2-template.json",
  },
  {
    id: "general-english-full",
    family: "general_english",
    skill: "full",
    examType: "general_english",
    label: "General English · Full Test (Grammar + Reading + Writing)",
    description:
      "Complete 3-part proctored General English assessment (Grammar MCQ/Gap-Fill/Error Correction, Reading Passage, and EN↔UZ Translation) with CEFR A1–C1 & IELTS readiness scoring.",
    fileName: "general-english-full-template.json",
  },
  {
    id: "general-english-entry-exam",
    family: "general_english",
    skill: "full",
    examType: "general_english",
    label: "IELTS Entry Exam (Fundamental → IELTS) · 4 Parts / 105 Marks",
    description:
      "Ready-made 4-part IELTS Entry Exam: Part A Task 1 Translation (15×2=30), Part B Task 2 Translation (15×2=30), Part C Grammar across 8 sub-sections (40), and Part D Reading TFNG (5). Configurable passing score (default 70%) + strict anti-cheat.",
    fileName: "ielts-entry-exam-fundamental-template.json",
  },
  {
    id: "general-english-grammar",
    family: "general_english",
    skill: "grammar",
    examType: "general_english",
    label: "General English · Grammar Focus (MCQ + Gap-Fill + Error Correction)",
    description:
      "Grammar-focused General English template with expanded tenses, conditionals, and sentence correction items plus required Reading and Writing sections.",
    fileName: "general-english-grammar-template.json",
  },
  {
    id: "general-english-reading",
    family: "general_english",
    skill: "reading",
    examType: "general_english",
    label: "General English · Reading Comprehension Focus",
    description:
      "Reading-focused General English template with multi-paragraph passage, MCQ and short-answer questions plus companion Grammar and Translation items.",
    fileName: "general-english-reading-template.json",
  },
  {
    id: "general-english-writing",
    family: "general_english",
    skill: "writing",
    examType: "general_english",
    label: "General English · Writing / Translation (EN↔UZ) Focus",
    description:
      "Translation-focused General English template with expanded UZ→EN and EN→UZ items plus companion Grammar and Reading items.",
    fileName: "general-english-writing-template.json",
  },
] as const;

type TemplateQuestionType =
  | "multiple_choice"
  | "multi_select"
  | "true_false_notgiven"
  | "yes_no_notgiven"
  | "matching"
  | "matching_headings"
  | "sentence_completion"
  | "note_completion"
  | "summary_completion"
  | "table_completion"
  | "short_answer"
  | "map_labelling";

interface TaskBlueprint {
  key: string;
  start: number;
  end: number;
  type: TemplateQuestionType;
  instructions: string;
  options?: string[];
  wordLimit?: number;
  contentLayout?: "document" | "table" | "notes" | "summary" | "sentences";
  documentTitle?: string;
}

interface PassageBlueprint {
  index: 1 | 2 | 3;
  start: number;
  end: number;
  taskGroups: TaskBlueprint[];
}

const PASSAGES: readonly PassageBlueprint[] = [
  {
    index: 1,
    start: 1,
    end: 13,
    taskGroups: [
      {
        key: "identifying-information",
        start: 1,
        end: 4,
        type: "true_false_notgiven",
        instructions:
          "Do the following statements agree with the information given in Reading Passage 1? Choose TRUE if the statement agrees with the information, FALSE if it contradicts the information, or NOT GIVEN if there is no information on this.",
      },
      {
        key: "multiple-choice",
        start: 5,
        end: 7,
        type: "multiple_choice",
        instructions: "Choose the correct letter, A, B, C or D.",
        options: [
          "REPLACE — Option A",
          "REPLACE — Option B",
          "REPLACE — Option C",
          "REPLACE — Option D",
        ],
      },
      {
        key: "note-completion",
        start: 8,
        end: 10,
        type: "note_completion",
        instructions:
          "Complete the notes below. Choose ONE WORD ONLY from the passage for each answer.",
        wordLimit: 1,
        contentLayout: "notes",
        documentTitle: "REPLACE — Notes title",
      },
      {
        key: "short-answer",
        start: 11,
        end: 13,
        type: "short_answer",
        instructions:
          "Answer the questions below. Choose NO MORE THAN THREE WORDS AND/OR A NUMBER from the passage for each answer.",
        wordLimit: 3,
      },
    ],
  },
  {
    index: 2,
    start: 14,
    end: 26,
    taskGroups: [
      {
        key: "matching-headings",
        start: 14,
        end: 17,
        type: "matching_headings",
        instructions:
          "Reading Passage 2 has six marked paragraphs, A–F. Choose the correct heading for each paragraph from the list of headings. There are more headings than paragraphs, so you will not use all of them. Each heading may be used only once.",
        options: [
          "REPLACE — Heading i",
          "REPLACE — Heading ii",
          "REPLACE — Heading iii",
          "REPLACE — Heading iv",
          "REPLACE — Heading v",
          "REPLACE — Heading vi",
          "REPLACE — Heading vii",
        ],
      },
      {
        key: "matching-features",
        start: 18,
        end: 20,
        type: "matching",
        instructions:
          "Match each statement with the correct feature, A–E. You may use any letter more than once.",
        options: ["Feature A", "Feature B", "Feature C", "Feature D", "Feature E"],
      },
      {
        key: "sentence-completion",
        start: 21,
        end: 23,
        type: "sentence_completion",
        instructions:
          "Complete the sentences below. Choose NO MORE THAN TWO WORDS from the passage for each answer.",
        wordLimit: 2,
        contentLayout: "sentences",
        documentTitle: "REPLACE — Sentence completion",
      },
      {
        key: "table-completion",
        start: 24,
        end: 26,
        type: "table_completion",
        instructions:
          "Complete the table below. Choose NO MORE THAN TWO WORDS AND/OR A NUMBER from the passage for each answer.",
        wordLimit: 2,
        contentLayout: "table",
        documentTitle: "REPLACE — Table title",
      },
    ],
  },
  {
    index: 3,
    start: 27,
    end: 40,
    taskGroups: [
      {
        key: "writers-views",
        start: 27,
        end: 30,
        type: "yes_no_notgiven",
        instructions:
          "Do the following statements agree with the views or claims of the writer in Reading Passage 3? Choose YES if the statement agrees with the writer, NO if it contradicts the writer, or NOT GIVEN if it is impossible to say what the writer thinks about this.",
      },
      {
        key: "multiple-choice-multiple-answers",
        start: 31,
        end: 32,
        type: "multi_select",
        instructions:
          "Choose TWO letters, A–E. Select exactly two answers for each numbered question.",
        options: [
          "REPLACE — Option A",
          "REPLACE — Option B",
          "REPLACE — Option C",
          "REPLACE — Option D",
          "REPLACE — Option E",
        ],
      },
      {
        key: "matching-information",
        start: 33,
        end: 35,
        type: "matching",
        instructions:
          "Which paragraph contains the following information? Choose the correct letter, A–F. You may use any letter more than once.",
        options: ["Paragraph A", "Paragraph B", "Paragraph C", "Paragraph D", "Paragraph E", "Paragraph F"],
      },
      {
        key: "summary-completion",
        start: 36,
        end: 38,
        type: "summary_completion",
        instructions:
          "Complete the summary below. Choose NO MORE THAN TWO WORDS AND/OR A NUMBER from the passage for each answer.",
        wordLimit: 2,
        contentLayout: "summary",
        documentTitle: "REPLACE — Summary title",
      },
      {
        key: "diagram-label-completion",
        start: 39,
        end: 40,
        type: "map_labelling",
        instructions:
          "Complete the labels on the diagram. Choose NO MORE THAN TWO WORDS from the passage for each answer. Add the diagram image in Exam Builder after import if required.",
        wordLimit: 2,
      },
    ],
  },
] as const;

interface ListeningBlockBlueprint {
  start: number;
  end: number;
  type: TemplateQuestionType;
  instructions: string;
  options?: string[];
  wordLimit?: number;
}

interface ListeningPartBlueprint {
  index: 1 | 2 | 3 | 4;
  start: number;
  end: number;
  context: string;
  contentLayout: "document" | "table" | "notes";
  blocks: ListeningBlockBlueprint[];
}

/**
 * Official IELTS Listening shape: four recordings, ten marks per Part.
 * Not every official task type appears in one test, so the full scaffold uses
 * a realistic mix while keeping exactly one persisted group per Part.
 */
const LISTENING_PARTS: readonly ListeningPartBlueprint[] = [
  {
    index: 1,
    start: 1,
    end: 10,
    context: "Everyday social conversation between two speakers",
    contentLayout: "table",
    blocks: [
      {
        start: 1,
        end: 10,
        type: "table_completion",
        instructions:
          "Questions 1-10. Complete the form or table. Write ONE WORD AND/OR A NUMBER for each answer.",
        wordLimit: 2,
      },
    ],
  },
  {
    index: 2,
    start: 11,
    end: 20,
    context: "Everyday social monologue about a place, service or facility",
    contentLayout: "document",
    blocks: [
      {
        start: 11,
        end: 15,
        type: "map_labelling",
        instructions:
          "Questions 11-15. Label the plan, map or diagram. Write NO MORE THAN TWO WORDS for each answer. Upload the visual in the Part editor after import.",
        wordLimit: 2,
      },
      {
        start: 16,
        end: 20,
        type: "multiple_choice",
        instructions: "Questions 16-20. Choose the correct letter, A, B or C.",
        options: [
          "REPLACE - Option A",
          "REPLACE - Option B",
          "REPLACE - Option C",
        ],
      },
    ],
  },
  {
    index: 3,
    start: 21,
    end: 30,
    context: "Educational or training discussion with two to four speakers",
    contentLayout: "document",
    blocks: [
      {
        start: 21,
        end: 25,
        type: "matching",
        instructions:
          "Questions 21-25. Match each statement with the correct speaker, opinion or category, A-E. You may use any letter more than once.",
        options: [
          "REPLACE - Option A",
          "REPLACE - Option B",
          "REPLACE - Option C",
          "REPLACE - Option D",
          "REPLACE - Option E",
        ],
      },
      {
        start: 26,
        end: 30,
        type: "multiple_choice",
        instructions: "Questions 26-30. Choose the correct letter, A, B or C.",
        options: [
          "REPLACE - Option A",
          "REPLACE - Option B",
          "REPLACE - Option C",
        ],
      },
    ],
  },
  {
    index: 4,
    start: 31,
    end: 40,
    context: "Academic monologue or lecture",
    contentLayout: "notes",
    blocks: [
      {
        start: 31,
        end: 40,
        type: "note_completion",
        instructions:
          "Questions 31-40. Complete the notes. Write NO MORE THAN TWO WORDS for each answer.",
        wordLimit: 2,
      },
    ],
  },
] as const;

function safeStamp(now: Date): string {
  return now.toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
}

function numbers(start: number, end: number): number[] {
  return Array.from({ length: end - start + 1 }, (_, offset) => start + offset);
}

function optionsFor(task: TaskBlueprint): string[] {
  if (task.options) return task.options;
  if (task.type === "true_false_notgiven") return ["TRUE", "FALSE", "NOT GIVEN"];
  if (task.type === "yes_no_notgiven") return ["YES", "NO", "NOT GIVEN"];
  return [];
}

function placeholderAnswers(task: TaskBlueprint): string[] {
  if (task.type === "true_false_notgiven") return ["TRUE"];
  if (task.type === "yes_no_notgiven") return ["YES"];
  if (task.type === "multi_select") return ["A", "B"];
  if (
    task.type === "multiple_choice" ||
    task.type === "matching" ||
    task.type === "matching_headings"
  ) {
    return ["A"];
  }
  return ["REPLACE"];
}

function questionPrompt(task: TaskBlueprint, number: number): string {
  if (task.type === "true_false_notgiven" || task.type === "yes_no_notgiven") {
    return `REPLACE — Statement for question ${number}.`;
  }
  if (task.type === "matching_headings") {
    const paragraph = String.fromCharCode(65 + (number - task.start));
    return `Paragraph ${paragraph}`;
  }
  if (task.type === "matching") return `REPLACE — Information statement for question ${number}.`;
  if (task.type === "multiple_choice") return `REPLACE — Multiple-choice question ${number}.`;
  return `REPLACE — Completion prompt for question ${number}.`;
}

function makeQuestion(task: TaskBlueprint, number: number) {
  return {
    key: `reading-question-${number}`,
    number,
    type: task.type,
    prompt: questionPrompt(task, number),
    options: optionsFor(task),
    // Schema-valid placeholders keep the package importable as a draft. A
    // package-level review issue still blocks publication until source review.
    correctAnswers: placeholderAnswers(task),
    acceptedVariants: [],
    points: 1,
    ...(task.wordLimit ? { wordLimit: task.wordLimit } : {}),
    sourceRef: `REPLACE — Passage source location for question ${number}`,
  };
}

function contentHtmlFor(task: TaskBlueprint): string {
  if (!task.contentLayout) return "";
  if (task.contentLayout === "table") {
    const rows = numbers(task.start, task.end)
      .map(
        (number) =>
          `<tr><td>REPLACE — Row ${number}</td><td><span data-gap="${number}"></span></td></tr>`,
      )
      .join("");
    return `<h3>${task.documentTitle}</h3><table><thead><tr><th>REPLACE — Category</th><th>REPLACE — Detail</th></tr></thead><tbody>${rows}</tbody></table>`;
  }
  const items = numbers(task.start, task.end)
    .map(
      (number) =>
        `<li>REPLACE — Question ${number} context: <span data-gap="${number}"></span></li>`,
    )
    .join("");
  return `<h3>${task.documentTitle}</h3><ol>${items}</ol>`;
}

function listeningQuestionPrompt(
  block: ListeningBlockBlueprint,
  number: number,
): string {
  if (block.type === "table_completion") {
    return `REPLACE - Form or table field for question ${number}: ______`;
  }
  if (block.type === "note_completion") {
    return `REPLACE - Note for question ${number}: ______`;
  }
  if (block.type === "map_labelling") {
    return `REPLACE - Label the numbered location or feature for question ${number}.`;
  }
  if (block.type === "matching") {
    return `REPLACE - Statement to match for question ${number}.`;
  }
  return `REPLACE - Multiple-choice question ${number}.`;
}

function makeListeningQuestion(
  block: ListeningBlockBlueprint,
  number: number,
) {
  const choice =
    block.type === "multiple_choice" ||
    block.type === "matching" ||
    block.type === "matching_headings";
  return {
    key: `listening-question-${number}`,
    number,
    type: block.type,
    prompt: listeningQuestionPrompt(block, number),
    options: block.options ?? [],
    correctAnswers: choice ? ["A"] : ["REPLACE"],
    acceptedVariants: [],
    points: 1,
    ...(block.wordLimit ? { wordLimit: block.wordLimit } : {}),
    sourceRef: `REPLACE - Recording Part source location for question ${number}`,
  };
}

function listeningContentHtml(part: ListeningPartBlueprint): string {
  if (part.contentLayout === "document") return "";
  const block = part.blocks[0];
  if (part.contentLayout === "table") {
    const rows = numbers(block.start, block.end)
      .map(
        (number) =>
          `<tr><td>REPLACE - Field ${number}</td><td><span data-gap="${number}"></span></td></tr>`,
      )
      .join("");
    return `<h3>REPLACE - Part 1 form or table title</h3><table><thead><tr><th>REPLACE - Field</th><th>REPLACE - Details</th></tr></thead><tbody>${rows}</tbody></table>`;
  }
  const items = numbers(block.start, block.end)
    .map(
      (number) =>
        `<li>REPLACE - Lecture note ${number}: <span data-gap="${number}"></span></li>`,
    )
    .join("");
  return `<h3>REPLACE - Part 4 lecture notes title</h3><ul>${items}</ul>`;
}

function makeListeningPart(part: ListeningPartBlueprint) {
  return {
    key: `listening-part-${part.index}`,
    title: `Part ${part.index} - REPLACE - ${part.context}`,
    instructions: part.blocks.map((block) => block.instructions).join("\n\n"),
    // Listening transcripts are staff review material, never the student-side
    // passage. The teacher can add the transcript and audio in the Part editor.
    passageText: "",
    contentHtml: listeningContentHtml(part),
    contentLayout: part.contentLayout,
    audioScript: "",
    partNumber: part.index,
    audioPlayLimit: 1,
    questions: part.blocks.flatMap((block) =>
      numbers(block.start, block.end).map((number) =>
        makeListeningQuestion(block, number),
      ),
    ),
  };
}

function selectedListeningParts(
  id: ExamImportTemplateId,
): readonly ListeningPartBlueprint[] {
  if (id === "listening-full") return LISTENING_PARTS;
  const match = id.match(/^listening-part-([1-4])$/);
  if (!match) return [];
  const index = Number(match[1]);
  return LISTENING_PARTS.filter((part) => part.index === index);
}

function createListeningImportTemplate(
  id: ExamImportTemplateId,
  now: Date,
): Record<string, unknown> {
  const parts = selectedListeningParts(id);
  const full = id === "listening-full";
  const first = parts[0];
  const last = parts[parts.length - 1];

  return {
    schemaVersion: "1.0",
    packageId: `${id}-${safeStamp(now)}`,
    revision: 1,
    // Listening is identical for IELTS Academic and General Training. This is
    // a single-skill practice component, not a four-skill full mock.
    profile: "practice",
    source: {
      kind: "provided_material",
      label: full
        ? "IELTS Listening - four-part template"
        : `IELTS Listening Part ${first.index} template`,
      notes:
        "Replace every REPLACE placeholder and answer key using licensed or original material. After import, upload audio in each Part editor. Do not add audioRef or media entries when the teacher will upload audio later.",
    },
    exam: {
      type: "ielts_academic",
      title: full
        ? "REPLACE - IELTS Listening Practice Test"
        : `REPLACE - IELTS Listening Part ${first.index} Practice`,
      description: full
        ? "A 30-minute IELTS Listening practice test with four recordings and 40 questions."
        : `Single-part IELTS Listening practice for Questions ${first.start}-${last.end}.`,
      level: "IELTS",
      isDemo: false,
      price: 0,
      isFreeForApproved: false,
      sections: [
        {
          key: "listening",
          skill: "listening",
          title: "IELTS Listening",
          instructions: full
            ? "You will hear four recordings once only. Answer Questions 1-40. Each correct answer receives one mark."
            : `You will hear the Part ${first.index} recording once only. Answer Questions ${first.start}-${last.end}.`,
          durationMinutes: full ? 30 : 10,
          groups: parts.map(makeListeningPart),
        },
      ],
    },
    // Audio is deliberately omitted from JSON. The teacher uploads one file
    // per Part from the editor; server readiness blocks publish until then.
    media: [],
    reviewIssues: [
      {
        key: "replace-listening-template-placeholders",
        code: "OTHER",
        path: "/exam/sections/0",
        message: full
          ? "Replace and verify all Listening placeholders and answer keys, upload audio for Parts 1-4 in the teacher editor, and upload the Part 2 plan/map/diagram if that task is used."
          : `Replace and verify all Part ${first.index} placeholders and answer keys, then upload its audio in the teacher editor${first.index === 2 ? " and add the plan/map/diagram visual" : ""}.`,
        sourceRef: "Generated IELTS Listening import template",
      },
    ],
  };
}

function makePassageGroups(passage: PassageBlueprint) {
  const passageText = [
    `REPLACE WITH THE COMPLETE TEXT FOR READING PASSAGE ${passage.index}.`,
    "Preserve all paragraph breaks. For matching tasks, include paragraph labels such as A, B, C and so on in the passage text.",
    "For a complete Academic Reading test, the combined length of all three passages should be approximately 2,150–2,750 words.",
  ].join("\n\n");
  const passageTitle = `REPLACE — Reading Passage ${passage.index} title`;

  return passage.taskGroups.map((task) => ({
    key: `reading-passage-${passage.index}-${task.key}`,
    title: passageTitle,
    instructions: task.instructions,
    // The schema has no shared-passage reference. Exact repetition allows the
    // existing preview adapter to cluster these task groups into one passage.
    passageText,
    contentHtml: contentHtmlFor(task),
    contentLayout: task.contentLayout ?? "document",
    audioScript: "",
    questions: numbers(task.start, task.end).map((number) => makeQuestion(task, number)),
  }));
}

function selectedPassages(id: ExamImportTemplateId): readonly PassageBlueprint[] {
  if (id === "academic-reading-full") return PASSAGES;
  const index = Number(id.at(-1));
  return PASSAGES.filter((passage) => passage.index === index);
}

function createSatTemplate(id: ExamImportTemplateId, now: Date): Record<string, unknown> {
  const stamp = safeStamp(now);
  const rwM1 = {
    key: "rw-m1",
    skill: "rw_module_1",
    title: "Reading & Writing — Module 1",
    instructions: "Choose the best answer for each question.",
    durationMinutes: 32,
    groups: [
      {
        key: "rw-m1-g1",
        title: "Module 1 Questions",
        instructions: "Read the text carefully and select the best choice.",
        passageText:
          "Astronomers analyzing archival telescope plates discovered that a faint binary star system had dimmed cyclically every eleven years, matching a previously unmodeled dust cloud.",
        contentHtml: "",
        contentLayout: "document",
        audioScript: "",
        questions: [
          {
            key: "rw-m1-q1",
            number: 1,
            type: "multiple_choice",
            prompt: "Which choice best states the main finding described in the text?",
            options: [
              "Archival plates revealed a periodic dimming linked to a dust cloud.",
              "Telescope mirrors degrade every eleven years.",
              "Binary star systems never produce dust clouds.",
              "Astronomers stopped using archival plates after modeling dust.",
            ],
            correctAnswers: ["A"],
            acceptedVariants: [],
            points: 1,
            sourceRef: "sat-rw-m1-q1",
          },
        ],
      },
    ],
  };
  const rwM2 = {
    key: "rw-m2",
    skill: "rw_module_2",
    title: "Reading & Writing — Module 2",
    instructions: "Choose the best answer for each question.",
    durationMinutes: 32,
    groups: [
      {
        key: "rw-m2-g1",
        title: "Module 2 Questions",
        instructions: "Choose the option that conforms to the conventions of Standard English.",
        passageText:
          "Because the ceramic fragments were fired at unusually high temperatures, archaeologists _____ able to trace their origin to a single kiln.",
        contentHtml: "",
        contentLayout: "document",
        audioScript: "",
        questions: [
          {
            key: "rw-m2-q1",
            number: 1,
            type: "multiple_choice",
            prompt: "Which choice completes the text so that it conforms to the conventions of Standard English?",
            options: ["was", "were", "is", "has been"],
            correctAnswers: ["B"],
            acceptedVariants: [],
            points: 1,
            sourceRef: "sat-rw-m2-q1",
          },
        ],
      },
    ],
  };
  const mathM1 = {
    key: "math-m1",
    skill: "math_module_1",
    title: "Math — Module 1",
    instructions: "Solve each problem. For grid-in questions, enter a single number, decimal, or fraction.",
    durationMinutes: 35,
    groups: [
      {
        key: "math-m1-g1",
        title: "Module 1 Questions",
        instructions: "Calculator allowed.",
        passageText: "",
        contentHtml: "",
        contentLayout: "document",
        audioScript: "",
        questions: [
          {
            key: "math-m1-q1",
            number: 1,
            type: "multiple_choice",
            prompt: "If 3x + 7 = 22, what is the value of x?",
            options: ["3", "5", "7", "15"],
            correctAnswers: ["B"],
            acceptedVariants: [],
            points: 1,
            sourceRef: "sat-math-m1-q1",
          },
          {
            key: "math-m1-q2",
            number: 2,
            type: "math_spr",
            prompt: "If 4t = 2, what is the value of t? (Enter a decimal or fraction.)",
            options: [],
            correctAnswers: ["1/2"],
            acceptedVariants: ["0.5"],
            points: 1,
            sourceRef: "sat-math-m1-q2",
          },
        ],
      },
    ],
  };
  const mathM2 = {
    key: "math-m2",
    skill: "math_module_2",
    title: "Math — Module 2",
    instructions: "Solve each problem. For grid-in questions, enter a single number, decimal, or fraction.",
    durationMinutes: 35,
    groups: [
      {
        key: "math-m2-g1",
        title: "Module 2 Questions",
        instructions: "Calculator allowed.",
        passageText: "",
        contentHtml: "",
        contentLayout: "document",
        audioScript: "",
        questions: [
          {
            key: "math-m2-q1",
            number: 1,
            type: "multiple_choice",
            prompt: "A line has slope 2 and passes through (0, -3). What is its y-intercept?",
            options: ["-3", "-2", "2", "3"],
            correctAnswers: ["A"],
            acceptedVariants: [],
            points: 1,
            sourceRef: "sat-math-m2-q1",
          },
          {
            key: "math-m2-q2",
            number: 2,
            type: "math_spr",
            prompt: "What is the positive solution to x^2 - 9 = 0?",
            options: [],
            correctAnswers: ["3"],
            acceptedVariants: [],
            points: 1,
            sourceRef: "sat-math-m2-q2",
          },
        ],
      },
    ],
  };

  const full = id === "sat-full";
  const sections =
    id === "sat-rw-module-1"
      ? [rwM1]
      : id === "sat-rw-module-2"
        ? [rwM2]
        : id === "sat-math-module-1"
          ? [mathM1]
          : id === "sat-math-module-2"
            ? [mathM2]
            : [rwM1, rwM2, mathM1, mathM2];
  const titleMap: Record<string, string> = {
    "sat-full": "Digital SAT Practice Test 1",
    "sat-rw-module-1": "Digital SAT — Reading & Writing Module 1",
    "sat-rw-module-2": "Digital SAT — Reading & Writing Module 2",
    "sat-math-module-1": "Digital SAT — Math Module 1",
    "sat-math-module-2": "Digital SAT — Math Module 2",
  };
  return {
    schemaVersion: "1.0",
    packageId: `${id}-${stamp}`,
    revision: 1,
    profile: full ? "full_mock" : "practice",
    source: {
      kind: "original_practice",
      label: titleMap[id] ?? "Digital SAT Template",
      notes: "Edit or append your SAT module questions before publishing.",
    },
    exam: {
      type: "sat",
      title: titleMap[id] ?? "Digital SAT Practice",
      description: full
        ? "Full 4-module Digital SAT practice test with automatic 400–1600 scoring."
        : "Digital SAT single-module practice with automatic scaled score estimate.",
      level: "Digital SAT",
      isDemo: false,
      price: 0,
      isFreeForApproved: true,
      sections,
    },
    media: [],
    reviewIssues: [
      {
        key: "replace-template-placeholders",
        code: "OTHER",
        path: "/exam",
        message:
          "Template placeholders and sample answer keys must be replaced and verified against the source before publication.",
        sourceRef: "Generated Digital SAT import template",
      },
    ],
  };
}

function createGeneralEnglishTemplate(id: ExamImportTemplateId): Record<string, unknown> {
  if (id === "general-english-entry-exam") {
    return JSON.parse(JSON.stringify(DEFAULT_ENTRY_EXAM_TEMPLATE)) as Record<string, unknown>;
  }
  const base = JSON.parse(JSON.stringify(DEFAULT_GENERAL_ENGLISH_EXAM)) as Record<string, unknown> & {
    parts: {
      grammar: Array<Record<string, unknown>>;
      reading: { title: string; level: string; passage: string; questions: Array<Record<string, unknown>> };
      writing: Array<Record<string, unknown>>;
    };
  };

  if (id === "general-english-grammar") {
    return {
      ...base,
      title: "General English · Grammar Mastery Test (A2–C1)",
      description:
        "Grammar-focused General English assessment covering verb tenses, conditionals, and error correction with companion reading & translation checks.",
      targetLevel: "A2-C1",
      durationMinutes: 30,
      publish: true,
      parts: {
        ...base.parts,
        grammar: [
          ...base.parts.grammar,
          {
            id: "gr-4",
            kind: "mcq",
            prompt: "By the time we arrived at the station, the train _____ already _____.",
            options: ["has / left", "had / left", "was / leaving", "will / leave"],
            correctAnswers: ["had / left"],
            explanation: "Use past perfect ('had left') for an action completed before another past event.",
          },
          {
            id: "gr-5",
            kind: "gap_fill",
            prompt: "She is interested _____ studying computer science at university.",
            correctAnswers: ["in"],
            explanation: "The adjective 'interested' takes the preposition 'in'.",
          },
        ],
      },
    };
  }

  if (id === "general-english-reading") {
    return {
      ...base,
      title: "General English · Reading Comprehension Test (B1–B2)",
      description:
        "Reading-focused General English assessment with passage comprehension questions plus companion grammar and translation checks.",
      targetLevel: "B1-B2",
      durationMinutes: 35,
      publish: true,
      parts: {
        ...base.parts,
        reading: {
          ...base.parts.reading,
          questions: [
            ...base.parts.reading.questions,
            {
              id: "rd-3",
              kind: "mcq",
              prompt: "What happens when learners choose texts with around 90 percent familiar vocabulary?",
              options: [
                "They stop learning any new words.",
                "They stay motivated and can infer unfamiliar meanings from context.",
                "They no longer need to practice reading daily.",
                "They memorize isolated word lists faster.",
              ],
              correctAnswers: ["They stay motivated and can infer unfamiliar meanings from context."],
              explanation: "Paragraph 2 states this balance keeps motivation high while allowing readers to infer new meanings from context.",
            },
          ],
        },
      },
    };
  }

  if (id === "general-english-writing") {
    return {
      ...base,
      title: "General English · Writing & Translation Test (EN↔UZ)",
      description:
        "Sentence translation-focused General English assessment (UZ→EN and EN→UZ) with companion grammar and reading checks.",
      targetLevel: "A2-B2",
      durationMinutes: 35,
      publish: true,
      parts: {
        ...base.parts,
        writing: [
          ...base.parts.writing,
          {
            id: "wr-3",
            direction: "uz_to_en",
            sourceText: "Agar ertaga yomg‘ir yog‘sa, biz uyda qolamiz.",
            referenceAnswers: [
              "If it rains tomorrow, we will stay at home.",
              "If it rains tomorrow, we'll stay home.",
            ],
            hint: "Use First Conditional: If + Present Simple, will + verb.",
          },
          {
            id: "wr-4",
            direction: "en_to_uz",
            sourceText: "Reading books in English helps you improve your vocabulary.",
            referenceAnswers: [
              "Ingliz tilida kitob o‘qish lug‘at boyligingizni oshirishga yordam beradi.",
              "Ingliz tilida kitob o'qish so'z boyligingizni rivojlantirishga yordam beradi.",
            ],
            hint: "Translate 'helps you improve your vocabulary' naturally.",
          },
        ],
      },
    };
  }

  return {
    ...base,
    publish: true,
  };
}

export function createExamImportTemplate(
  id: ExamImportTemplateId,
  now = new Date(),
): Record<string, unknown> {
  if (id.startsWith("general-english-")) return createGeneralEnglishTemplate(id);
  if (id.startsWith("sat-")) return createSatTemplate(id, now);
  if (id === "multilevel-full") return createMultilevelTemplate(["listening", "reading", "writing", "speaking"], "multilevel-full", now);
  if (id === "multilevel-listening") return createMultilevelTemplate(["listening"], id, now);
  if (id === "multilevel-reading") return createMultilevelTemplate(["reading"], id, now);
  if (id === "multilevel-writing") return createMultilevelTemplate(["writing"], id, now);
  if (id === "multilevel-speaking") return createMultilevelTemplate(["speaking"], id, now);
  if (id === "ielts-academic-writing") return createIeltsWritingTemplate("academic", now);
  if (id === "ielts-general-writing") return createIeltsWritingTemplate("general", now);
  if (id === "ielts-speaking") return createIeltsSpeakingTemplate(now);
  if (id === "ielts-academic-full") {
    const firstSection = (pkg: Record<string, unknown>) =>
      (pkg.exam as { sections: Array<Record<string, unknown>> }).sections[0];
    const listening = firstSection(createListeningImportTemplate("listening-full", now));
    const reading = firstSection(createExamImportTemplate("academic-reading-full", now));
    return createIeltsFullTemplate(now, listening, reading);
  }
  if (id.startsWith("listening-")) {
    return createListeningImportTemplate(id, now);
  }
  const passages = selectedPassages(id);
  const full = id === "academic-reading-full";
  const first = passages[0];
  const last = passages[passages.length - 1];
  const packageStem = full ? "academic-reading-full" : `reading-passage-${first.index}`;

  return {
    schemaVersion: "1.0",
    packageId: `${packageStem}-${safeStamp(now)}`,
    revision: 1,
    // This is a complete Reading component, not a four-skill IELTS mock.
    profile: "practice",
    source: {
      kind: "provided_material",
      label: full
        ? "IELTS Academic Reading — three-passage template"
        : `IELTS Academic Reading Passage ${first.index} template`,
      notes:
        "Replace every REPLACE placeholder with licensed or original material and supply source-verified answer keys before importing.",
    },
    exam: {
      type: "ielts_academic",
      title: full
        ? "REPLACE — IELTS Academic Reading Practice Test"
        : `REPLACE — IELTS Academic Reading Passage ${first.index}`,
      description: full
        ? "A 60-minute Academic Reading practice test with three passages and 40 questions."
        : `Single-passage Academic Reading practice for Questions ${first.start}–${last.end}.`,
      level: "Academic",
      isDemo: false,
      price: 0,
      isFreeForApproved: false,
      sections: [
        {
          key: "reading",
          skill: "reading",
          title: "Academic Reading",
          instructions: full
            ? "You should spend about 60 minutes on Questions 1–40, which are based on Reading Passages 1, 2 and 3. Answer all questions."
            : `You should spend about 20 minutes on Questions ${first.start}–${last.end}, which are based on Reading Passage ${first.index}.`,
          durationMinutes: full ? 60 : 20,
          groups: passages.flatMap(makePassageGroups),
        },
      ],
    },
    media: [],
    reviewIssues: [
      {
        key: "replace-template-placeholders",
        code: "OTHER",
        path: "/exam",
        message:
          "Template placeholders and sample answer keys must be replaced and verified against the source before publication.",
        sourceRef: "Generated IELTS Reading import template",
      },
    ],
  };
}

export function serializeExamImportTemplate(id: ExamImportTemplateId, now = new Date()): string {
  return `${JSON.stringify(createExamImportTemplate(id, now), null, 2)}\n`;
}
