export type GradebookGradingStatus = "needs_grading" | "graded" | "in_progress";
export type GradebookSortKey =
  | "date_desc"
  | "date_asc"
  | "band_desc"
  | "band_asc"
  | "name_asc"
  | "name_desc";

export interface GradebookSkillScore {
  band: number | null;
  raw: number | null;
  max: number | null;
  standardScore: number | null;
  level: string | null;
}

export interface GradebookRow {
  attemptId: string;
  studentId: string;
  studentName: string;
  groupId: string | null;
  groupName: string;
  examId: string;
  examTitle: string;
  examType: string;
  gradingSystem: "ielts" | "multilevel";
  mode: string;
  flowMode: string | null;
  modeLabel: "Full Exam" | "Practice";
  date: string | null;
  status: string;
  gradingStatus: GradebookGradingStatus;
  listening: GradebookSkillScore;
  reading: GradebookSkillScore;
  writing: GradebookSkillScore;
  speaking: GradebookSkillScore;
  overallBand: number | null;
  overallScore: number | null;
  cefrLevel: string | null;
  canGrade: boolean;
  integrityStatus?: "CLEAN" | "REVIEW" | "FLAGGED" | "LOCKED" | "INVALIDATED";
  strikeCount?: number;
  maxStrikes?: number;
  riskScore?: number;
  awayTotalMs?: number;
  isProctorLocked?: boolean;
}

export interface GradebookSummary {
  total: number;
  needsGrading: number;
  graded: number;
  inProgress: number;
  averageBand: number | null;
}

export interface GradebookResponse {
  rows: GradebookRow[];
  summary: GradebookSummary;
  filters: {
    groups: Array<{ id: string; name: string }>;
    exams: Array<{ id: string; title: string; examType: string }>;
  };
  meta: {
    page: number;
    limit: number;
    total: number;
  };
}

export function formatObjectiveSkillCell(
  skill: GradebookSkillScore,
  gradingSystem: "ielts" | "multilevel",
): { primary: string; secondary: string | null } {
  const rawPart =
    skill.raw != null && skill.max != null && skill.max > 0
      ? `${skill.raw}/${skill.max}`
      : null;

  if (gradingSystem === "ielts") {
    if (skill.band != null) {
      return { primary: skill.band.toFixed(1), secondary: rawPart };
    }
    return { primary: rawPart ?? "—", secondary: null };
  }

  if (skill.standardScore != null) {
    return { primary: `${skill.standardScore}/75`, secondary: rawPart };
  }
  return { primary: rawPart ?? "—", secondary: null };
}

export function formatManualSkillCell(
  skill: GradebookSkillScore,
  gradingSystem: "ielts" | "multilevel",
  pending: boolean,
): string {
  if (gradingSystem === "ielts") {
    if (skill.band != null) return skill.band.toFixed(1);
    return pending ? "Pending" : "—";
  }
  if (skill.standardScore != null) return `${skill.standardScore}/75`;
  return pending ? "Pending" : "—";
}

export function formatOverallCell(row: GradebookRow): { primary: string; secondary: string | null } {
  if (row.gradingStatus === "needs_grading") {
    return { primary: "Pending", secondary: null };
  }
  if (row.gradingSystem === "ielts") {
    if (row.overallBand != null) {
      return { primary: `Band ${row.overallBand.toFixed(1)}`, secondary: row.cefrLevel };
    }
    return { primary: "—", secondary: null };
  }
  if (row.overallScore != null) {
    return { primary: `${row.overallScore}/75`, secondary: row.cefrLevel };
  }
  return { primary: row.cefrLevel ?? "—", secondary: null };
}

function escapeCsvField(value: string | number | null | undefined): string {
  const text = value == null ? "" : String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildGradebookCsv(rows: GradebookRow[]): string {
  const headers = [
    "Student",
    "Group",
    "Exam",
    "Mode",
    "Date",
    "Status",
    "Listening",
    "Reading",
    "Writing",
    "Speaking",
    "Overall",
  ];

  const lines = [headers.map(escapeCsvField).join(",")];
  for (const row of rows) {
    const pending = row.gradingStatus === "needs_grading";
    const l = formatObjectiveSkillCell(row.listening, row.gradingSystem);
    const r = formatObjectiveSkillCell(row.reading, row.gradingSystem);
    const w = formatManualSkillCell(row.writing, row.gradingSystem, pending);
    const s = formatManualSkillCell(row.speaking, row.gradingSystem, pending);
    const overall = formatOverallCell(row);
    const statusLabel =
      row.gradingStatus === "needs_grading"
        ? "Pending Grade"
        : row.gradingStatus === "graded"
          ? "Graded"
          : "In Progress";

    const values = [
      row.studentName,
      row.groupName,
      row.examTitle,
      row.modeLabel,
      row.date ? row.date.slice(0, 10) : "",
      statusLabel,
      l.secondary ? `${l.primary} (${l.secondary})` : l.primary,
      r.secondary ? `${r.primary} (${r.secondary})` : r.primary,
      w,
      s,
      overall.secondary ? `${overall.primary} (${overall.secondary})` : overall.primary,
    ];
    lines.push(values.map(escapeCsvField).join(","));
  }
  return lines.join("\n");
}
