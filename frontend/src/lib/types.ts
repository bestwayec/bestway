/**
 * Backend bilan umumiy tiplar.
 * Manba: api-contract.md + backend controller va service fayllari
 * Bu yerdagi nomlar backenddagi javob maydonlariga bir milimetr aniqlikda mos.
 */


import type { BestwayRole } from "./group-contract.generated";
import type { WritingReport } from "./assessment-types";

export type Role = BestwayRole;
export type AttendanceState = "present" | "absent" | "late" | "empty" | "blank";
/**
 * To'lov holati. `empty` — client-only: DB da Payment yozuvi yo'q
 * (holat hali qayd etilmagan). `unpaid` dan farqi: unpaid — admin
 * "to'lamadi" deb aniq belgilagan; empty — hali hech narsa belgilanmagan.
 * Backend PUT /payments/bulk da `state: "empty"` yozuvni o'chiradi.
 */
export type PaymentState = "paid" | "unpaid" | "partial" | "empty";
export type PaymentMethod = "manual";
export type TestType = "ielts" | "multilevel";
export type TestSection = "listening" | "reading" | "writing" | "speaking";
export type QuestionType = "multiple_choice" | "short_answer" | "essay" | "speaking_prompt";
export type AttemptStatus = "in_progress" | "grading" | "completed";
export type NotificationType =
  | "points"
  | "payment_reminder"
  | "test_result"
  | "attendance"
  | "announcement"
  | "game";
export type PurchaseStatus = "pending_confirmation" | "purchased";

/* ── Javob konverti (backend/src/common/transform.interceptor.ts) ────────── */

export interface PageMeta {
  page?: number;
  limit: number;
  total: number;
  /** Cursor pagination (exam history): more rows exist after this page. */
  hasMore?: boolean;
  nextCursor?: string | null;
}

export interface ApiError {
  code: string;
  message: string;
}

export type ApiResponse<T> =
  | { success: true; data: T; meta?: PageMeta }
  | { success: false; error: ApiError };

/* ── Auth ────────────────────────────────────────────────────────────────── */

export interface PublicUser {
  id: string;
  name: string;
  phone: string;
  role: Role;
  createdAt: string;
}

export interface StudentSelfProfile {
  availablePrograms?: ('IELTS' | 'MULTILEVEL' | 'SAT')[];
  activeProgram?: 'IELTS' | 'MULTILEVEL' | 'SAT' | null;
  isApproved: boolean;
  groupId: string | null;
  groupName: string | null;
  currentPoints: number;
  linkCode: string;
}

export interface ChildSummary {
  studentId: string;
  name: string;
  groupId: string | null;
  groupName: string | null;
  isApproved: boolean;
  currentPoints: number;
}

export interface ParentSelfProfile {
  children: ChildSummary[];
}

export interface TeacherGroupSummary {
  id: string;
  name: string;
  studentsCount: number;
}

export interface TeacherSelfProfile {
  groups: TeacherGroupSummary[];
}

/** GET /auth/me */
export interface Me {
  user: PublicUser;
  profile: StudentSelfProfile | ParentSelfProfile | TeacherSelfProfile | null;
  unreadNotifications: number;
  telegramLinked: boolean;
}

export interface AuthTokens {
  user: PublicUser;
  accessToken: string;
  refreshToken: string;
}

/* ── Users / Groups ──────────────────────────────────────────────────────── */

export interface UserListItem {
  id: string;
  name: string;
  phone: string;
  role: Role;
  isActive: boolean;
  createdAt: string;
  student: {
    isApproved: boolean;
    groupId: string | null;
    groupName: string | null;
    currentPoints: number;
    linkCode?: string;
  } | null;
}

export type {
  GroupDetail,
  GroupInput,
  GroupListItem,
  GroupStudent,
  ScheduleItem,
  WeekDay,
} from "./group-contract.generated";

/* ── Attendance ──────────────────────────────────────────────────────────── */

/** GET /attendance — date: "YYYY-MM-DD" */
export interface AttendanceRow {
  studentId: string;
  date: string;
  state: AttendanceState;
}

/** PUT /attendance/bulk */
export interface AttendanceBulkBody {
  groupId: string;
  date: string;
  records: { studentId: string; state: AttendanceState }[];
}

/** GET /attendance/stats */
export interface AttendanceStatRow {
  studentId: string;
  name: string;
  present: number;
  absent: number;
  late: number;
}

/* ── Payments ────────────────────────────────────────────────────────────── */

export interface PaymentRow {
  studentId: string;
  studentName: string;
  month: number;
  year: number;
  state: PaymentState;
  amount: number;
  method: PaymentMethod;
  note: string | null;
}

/** PUT /payments/bulk */
export interface PaymentBulkBody {
  year: number;
  records: {
    studentId: string;
    month: number;
    state: PaymentState;
    amount?: number;
    note?: string;
  }[];
}

export interface DebtorRow {
  studentId: string;
  name: string;
  phone: string;
  groupName: string | null;
  state: PaymentState;
  amount: number;
  note: string | null;
}

/* ── Points ──────────────────────────────────────────────────────────────── */

export interface PointsHistoryItem {
  change: number;
  reason: string;
  byUserId: string | null;
  byUserName: string | null;
  date: string;
}

export interface PointsDetail {
  current: number;
  history: PointsHistoryItem[];
}

export interface LeaderboardRow {
  studentId: string;
  name: string;
  points: number;
  rank: number;
}

/* ── Notifications ───────────────────────────────────────────────────────── */

export interface NotificationItem {
  id: string;
  type: NotificationType;
  text: string;
  read: boolean;
  date: string;
}

/* ── Stats (GET /stats/dashboard) ────────────────────────────────────────── */

export interface DashboardStats {
  students: number;
  approvedStudents: number;
  activeStudents: number;
  studentsWithoutGroups: number;
  activeGroups: number;
  classroomExams: { assignments: number; submitted: number; finalized: number; pendingReview: number };
  teachers: number;
  parents: number;
  groups: number;
  tests: number;
  videos: number;
  today: {
    date: string;
    marked: number;
    present: number;
    absent: number;
    late: number;
    attendanceRate: number | null;
  };
  month: {
    month: number;
    year: number;
    income: number;
    paidCount: number;
    debtors: number;
  };
  queue: {
    grading: number;
    pendingPurchases: number;
  };
}

export interface IncomePoint {
  month: number;
  year: number;
  income: number;
  paidCount: number;
}

/* ── Exam activity (GET /stats/exam-activity) ─────────────────────────── */

export type ExamActivityRange = "today" | "7d" | "30d" | "3m" | "6m" | "year";

export interface ExamActivityBucket {
  /** Bucket start (ISO). Hourly for today, daily/weekly/monthly otherwise. */
  key: string;
  started: number;
  completed: number;
  avgScore: number | null;
}

export interface ExamActivity {
  range: ExamActivityRange;
  buckets: ExamActivityBucket[];
  totals: {
    started: number;
    completed: number;
    avgScore: number | null;
    completionRate: number;
  };
}

/* ── Settings ────────────────────────────────────────────────────────────── */

export interface Settings {
  teacherPointLimit: number;
  initialPoints: number;
  monthlyFee: number;
  gameThreshold: number;
}

export interface UpdateSettingsInput {
  teacherPointLimit?: number;
  initialPoints?: number;
  monthlyFee?: number;
  gameThreshold?: number;
}

/* ── IELTS band tables (super_admin) ─────────────────────────────────────── */

/** Xom→band jadvali: [[minRaw 0..40, band 0..9], ...] (kamayuvchi tartib) */
export type BandTable = Array<[number, number]>;

export interface IeltsBands {
  listening: BandTable;
  readingAcademic: BandTable;
  readingGeneral: BandTable;
}

export interface IeltsBandsResponse extends IeltsBands {
  customized: Record<keyof IeltsBands, boolean>;
}

export interface UpdateIeltsBandsInput {
  listening?: BandTable;
  readingAcademic?: BandTable;
  readingGeneral?: BandTable;
}

/* ── Articles ────────────────────────────────────────────────────────────── */

export interface Article {
  id: string;
  title: string;
  body: string;
  category: string | null;
  tags: string[];
  authorId?: string;
  authorName?: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface CreateArticleInput {
  title: string;
  body: string;
  category: string;
  tags?: string[];
}

/* ── Gallery (AccordionGallery) ─────────────────────────────────────────── */

export interface GalleryImage {
  id: string;
  image: string;
  label?: string;
  link?: string;
  alt?: string;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
}

export interface GalleryAdminItem extends GalleryImage {
  imageKey: string;
  updatedAt: string;
}

export interface CreateGalleryInput {
  label?: string;
  link?: string;
  alt?: string;
  sortOrder?: number;
  isActive?: boolean;
}

export interface UpdateGalleryInput {
  label?: string;
  link?: string;
  alt?: string;
  sortOrder?: number;
  isActive?: boolean;
}

/* ── Users (management) ──────────────────────────────────────────────────── */

/** GET /users/:id — base + rolga qarab children yoki groups */
export interface UserDetail extends UserListItem {
  children?: ChildSummary[];
  groups?: TeacherGroupSummary[];
}

export interface CreateUserInput {
  name: string;
  phone: string;
  password: string;
  role: Exclude<Role, "super_admin">;
  groupId?: string;
}

export interface UpdateUserInput {
  name?: string;
  phone?: string;
  password?: string;
  role?: Exclude<Role, "super_admin">;
  isActive?: boolean;
  isApproved?: boolean;
  groupId?: string | null;
}

/* ── Groups (management) ─────────────────────────────────────────────────── */

/* ── Audit ───────────────────────────────────────────────────────────────── */

export interface AuditLogItem {
  id: string;
  userId: string | null;
  action: string;
  entity: string;
  entityId: string | null;
  oldValue: unknown;
  newValue: unknown;
  createdAt: string;
}

/* ── Telegram ────────────────────────────────────────────────────────────── */

export interface TelegramStatus {
  linked: boolean;
  botUsername: string | null;
}

export interface TelegramLinkToken {
  url: string;
  token: string;
  expiresAt: string;
}

/* ── Tests ───────────────────────────────────────────────────────────────── */

export interface TestFirstAttemptResult {
  attemptId: string;
  totalScore: number | null;
  maxScore: number | null;
  percentage: number | null;
  finishedAt: string | null;
}

export interface TestListItem {
  id: string;
  type: TestType;
  title: string;
  level: string | null;
  isDemo: boolean;
  isActive: boolean;
  durationMinutes: number | null;
  questionCount: number;
  sections: TestSection[];
  firstAttemptResult?: TestFirstAttemptResult | null;
}

export interface TestQuestionFull {
  id: string;
  testId: string;
  section: TestSection;
  type: QuestionType;
  prompt: string;
  options: string[] | null;
  correctAnswer: string | null;
  maxScore: number;
  createdAt: string;
  /** Comfortable testing: passage / instructions / audio (nullable — legacy rows lack them) */
  passageText?: string | null;
  instructions?: string | null;
  audioUrl?: string | null;
  hasAudio?: boolean;
}

export interface TestDetail {
  id: string;
  type: TestType;
  title: string;
  level: string | null;
  isDemo: boolean;
  isActive: boolean;
  durationMinutes: number | null;
  sectionQuestionCounts: Record<string, number> | null;
  questionCount: number;
  /** faqat xodimlar uchun */
  questions?: TestQuestionFull[];
}

/** O'quvchiga yuboriladigan savol — to'g'ri javobsiz */
export interface RunnerQuestion {
  id: string;
  section: TestSection;
  type: QuestionType;
  prompt: string;
  options: string[] | null;
  maxScore: number;
}

export interface StartResult {
  attemptId: string;
  resumed: boolean;
  durationMinutes: number | null;
  startedAt: string;
  questions: RunnerQuestion[];
  savedAnswers?: Record<string, string>;
}

export interface AttemptSummary {
  id: string;
  studentId: string;
  studentName?: string;
  testId: string;
  testTitle?: string;
  testType?: TestType;
  status: AttemptStatus;
  autoScore: number | null;
  manualScore: number | null;
  totalScore: number | null;
  antiCheatCount: number;
  startedAt: string;
  finishedAt: string | null;
}

export interface AttemptQuestion {
  order: number;
  questionId: string;
  section: TestSection;
  type: QuestionType;
  prompt: string;
  options: string[] | null;
  maxScore: number;
  correctAnswer?: string | null;
  answer: string | null;
  score: number | null;
  isGraded: boolean;
  comment: string | null;
}

export interface AttemptDetail extends AttemptSummary {
  questions: AttemptQuestion[];
  cheatEvents?: { event: string; date: string }[];
}

export interface CreateTestInput {
  type: TestType;
  title: string;
  level?: string;
  isDemo?: boolean;
  durationMinutes?: number;
  sectionQuestionCounts?: Record<string, number>;
}

export interface CreateQuestionInput {
  section: TestSection;
  type: QuestionType;
  prompt: string;
  options?: string[];
  correctAnswer?: string;
  maxScore?: number;
  passageText?: string;
  instructions?: string;
  audioUrl?: string;
}

export interface TestImportIssue {
  line?: number;
  message: string;
}

export interface TestImportQuestion extends CreateQuestionInput {
  number: number;
  line: number;
  maxScore: number;
}

export interface TestImportPreview {
  questions: TestImportQuestion[];
  errors: TestImportIssue[];
  warnings: TestImportIssue[];
  sectionCounts: Partial<Record<TestSection, number>>;
}

/* ── Videos ──────────────────────────────────────────────────────────────── */

export type VideoAccess = "granted" | "pending_confirmation" | "locked";

export interface VideoLessonItem {
  id: string;
  title: string;
  description: string | null;
  price: number;
  isFreeForApproved: boolean;
  thumbnailUrl: string | null;
  createdAt: string;
  /** login bo'lganda qo'shiladi */
  access?: VideoAccess;
}

export interface VideoPurchaseItem {
  id: string;
  userId: string;
  userName: string;
  userPhone: string;
  videoId: string;
  videoTitle: string;
  price: number;
  status: PurchaseStatus;
  method: string;
  createdAt: string;
}

export interface StreamUrl {
  url: string;
  expiresAt: string;
}

/* ── Broadcast ───────────────────────────────────────────────────────────── */

export type BroadcastAudience = "all" | "role" | "group" | "debtors";

export interface BroadcastInput {
  audience: BroadcastAudience;
  role?: Role;
  groupId?: string;
  includeParents?: boolean;
  text: string;
}

/* ── Mock exams (backend/src/mock) ───────────────────────────────────────── */

export type MockExamType = "ielts_academic" | "ielts_general" | "multilevel" | "sat";
export type PracticeLevel = "A1" | "A2" | "B1" | "B2" | "C1";
export type ObjectiveAnswerRule = "ONE_WORD" | "ONE_WORD_AND_OR_NUMBER";
export type MockContentLayout = "document" | "table" | "notes" | "summary" | "sentences" | "headings" | "speakers" | "short_texts" | "paragraphs" | "map" | "multi_extract";
export interface TaskGuidance { taskKey: string; displayLabel?: string; rawMax?: number; wordMin?: number; wordMax?: number; prepSeconds?: number; responseSeconds?: number }
export interface PartSpecification { key: string; count: number; types: string[]; rawMax?: number; options?: number; wordMin?: number; wordMax?: number }
export type SatSkill = "rw_module_1" | "rw_module_2" | "math_module_1" | "math_module_2";
export type MockSkill = "listening" | "reading" | "writing" | "speaking" | SatSkill;
export type MockQuestionType =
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
  | "map_labelling"
  | "essay_task1"
  | "essay_task2"
  | "speaking_task"
  | "math_spr";
export type MockAttemptStatus = "in_progress" | "grading" | "completed";
export type MockAttemptMode = "practice" | "timed";
export type MockAccess = "granted" | "pending" | "locked";

/** Latest AI JSON import for an exam (null = created manually). */
export interface MockExamImportRef {
  packageId: string;
  revision: number;
  importedAt: string;
}

/** GET /mock/exams */
/** DRAFT → VALIDATED → PUBLISHED → ARCHIVED (staff responses only). */
export type ExamLifecycle = "draft" | "validated" | "published" | "archived";

export interface FirstAttemptResult {
  attemptId: string;
  examType?: MockExamType | string | null;
  gradingSystem?: "ielts" | "multilevel" | "sat" | string | null;
  flowMode?: string | null;
  overallBand: number | null;
  overallScore: number | null;
  cefrLevel: string | null;
  rawScores?: Record<string, { score: number; max: number; answered?: number }> | null;
  satScores?: SatScoreBreakdown | null;
  submittedAt: string | null;
}

export interface MockExamListItem {
  id: string;
  lifecycle?: ExamLifecycle;
  type: MockExamType;
  profile?: string;
  title: string;
  description: string | null;
  level: string | null;
  practiceLevel?: PracticeLevel | null;
  isDemo: boolean;
  isPublished: boolean;
  /** Server-authoritative start readiness. */
  ready?: boolean;
  /** Authored Writing/Speaking practice availability; full readiness stays separate. */
  practiceReady?: boolean;
  practiceSkills?: MockPracticeSkill[];
  practiceQuestionCount?: number;
  canEdit: boolean;
  skills: MockSkill[];
  questionCount: number;
  durationMinutes: number | null;
  /** Server time limit per section in minutes (single source of truth). */
  sectionDurations?: Partial<Record<MockSkill, number>>;
  price: number;
  access: MockAccess;
  imported: MockExamImportRef | null;
  firstAttemptResult?: FirstAttemptResult | null;
}

/** Runner savoli — o'quvchiga to'g'ri javobsiz; xodimga `correctAnswers` qo'shiladi */
export interface MockQuestion {
  id: string;
  number: number;
  /** Number shown to the student (IELTS: from 1 in every section). `number` stays the stored key. */
  displayNumber?: number;
  displayNumberEnd?: number;
  sortOrder: number;
  type: MockQuestionType;
  prompt: string;
  text?: string;
  kind?: string;
  questionType?: string;
  options: string[] | null;
  points: number;
  score?: number;
  maxScore?: number;
  wordLimit: number | null;
  answerRule?: ObjectiveAnswerRule | null;
  guidance?: TaskGuidance;
  payload?: Record<string, any>;
  correctAnswers?: string[] | null;
  acceptedVariants?: string[] | null;
  /** Staff authoring only: review material (where the answer is). */
  evidenceText?: string | null;
  reviewExplanation?: string | null;
  evidenceOffset?: number | null;
  audioStartSec?: number | null;
}

export interface MockGroup {
  id: string;
  sortOrder: number;
  sourcePartIndex?: number;
  key?: string;
  label?: string;
  title: string | null;
  instructions: string | null;
  passageText: string | null;
  contentHtml: string | null;
  passageHtml?: string | null;
  contentLayout: string | null;
  optionsReusable?: boolean | null;
  /** Normalized response mode for map/diagram groups ("letter_select" | "word_input"). */
  inputMode?: "letter_select" | "word_input" | null;
  /** Staff authoring responses only; omitted from student-shaped exams. */
  audioScript?: string | null;
  hasAudio: boolean;
  strictAudio?: boolean;
  audioUrl: string | null;
  imageUrl: string | null;
  /** Staff-only semantic Multilevel task/part cap. */
  maxScore?: number | null;
  /** Staff-only shared Multilevel source relationship. */
  stimulusRef?: string | null;
  partNumber: number | null;
  audioDurationSec: number | null;
  audioPlayLimit: number;
  startSec?: number | null;
  endSec?: number | null;
  audioStartSeconds?: number | null;
  audioEndSeconds?: number | null;
  questions: MockQuestion[];
  items?: MockQuestion[];
}

export interface MockSection {
  id: string;
  skill: MockSkill;
  title: string | null;
  sortOrder: number;
  order?: number;
  durationMinutes: number | null;
  timeLimit?: number;
  instructions: string | null;
  audioUrl?: string | null;
  audioTimestamps?: AudioTimestampItem[] | null;
  listeningTimestamps?: AudioTimestampItem[] | null;
  listeningAudioUrl?: string | null;
  groups: MockGroup[];
  parts?: MockGroup[];
  questionCount?: number;
}

/** shapeExam natijasi (start javobidagi `exam`) — narx/access YO'Q */
export interface MockExamStructure {
  id: string;
  lifecycle?: ExamLifecycle | null;
  code?: string;
  type: MockExamType;
  examType?: string;
  specificationVersion?: string;
  specification?: Partial<Record<MockSkill, { durationSeconds: number; parts: PartSpecification[] }>>;
  /** practice = 1–4 skill, full_mock = strict IELTS blueprint. */
  profile: string;
  title: string;
  description: string | null;
  level: string | null;
  practiceLevel?: PracticeLevel | null;
  isPublished: boolean;
  isDemo: boolean;
  isCdFormat?: boolean;
  createdAt: string;
  updatedAt: string;
  /** Optimistic content version (stale-tab save guard). */
  contentVersion: number;
  questionCount: number;
  totalQuestions?: number;
  durationMinutes?: number | null;
  audioTimestamps?: AudioTimestampItem[] | null;
  listeningTimestamps?: AudioTimestampItem[] | null;
  listeningAudioUrl?: string | null;
  sections: MockSection[];
  parts?: MockGroup[];
}

/** GET /mock/exams/:id */
export interface MockExamDetail extends MockExamStructure {
  /** Server-authoritative start readiness. */
  ready?: boolean;
  practiceReady?: boolean;
  practiceSkills?: MockPracticeSkill[];
  practiceQuestionCount?: number;
  sectionDurations?: Partial<Record<MockSkill, number>>;
  price: number;
  isFreeForApproved: boolean;
  access: MockAccess;
  firstAttemptResult?: FirstAttemptResult | null;
}

/** POST /mock/exams/:id/start */
export interface StartMockResult {
  attemptId: string;
  resumed: boolean;
  mode: MockAttemptMode;
  startedAt: string;
  deadlineAt: string | null;
  serverTime: string;
  durationMinutes: number | null;
  flowMode: string;
  practiceScope?: MockPracticeScope | null;
  currentSkill: MockSkill | null;
  sectionDeadlines: Partial<Record<string, string>> | null;
  overallDeadlineAt: string | null;
  exam: MockExamStructure;
  annotations: unknown[];
  savedAnswers: Record<string, string>;
}

export interface MockSectionScore {
  score: number;
  max: number;
  skipped?: boolean;
  status?: string;
  answered?: number;
}

export type MockPracticeSkill = "listening" | "reading" | "writing" | "speaking" | SatSkill;
export interface MockPracticeScope {
  skills: MockPracticeSkill[];
  questionIds: string[];
}

export interface SatDomainScore {
  scaledScore: number;
  rawScore: number;
  rawMax: number;
  answered?: number;
  accuracy?: number;
  modules: string[];
  estimated?: boolean;
}

export interface SatModuleScore {
  domain: "reading_writing" | "math" | null;
  rawScore: number;
  rawMax: number;
  answered: number;
  accuracy: number;
}

export interface SatScoreBreakdown {
  totalScore: number | null;
  readingWriting: SatDomainScore | null;
  math: SatDomainScore | null;
  modules: Record<string, SatModuleScore>;
  isFullSat: boolean;
  scoreVersion?: string;
  scaleMin?: number;
  scaleMax?: number;
}

export interface MockAttemptSummary {
  id: string;
  examId: string;
  examTitle?: string;
  examType?: MockExamType;
  gradingSystem?: "ielts" | "multilevel" | "cefr" | "sat" | null;
  studentId: string;
  studentName?: string;
  status: MockAttemptStatus;
  mode: MockAttemptMode;
  deadlineAt: string | null;
  flowMode: string;
  practiceScope?: MockPracticeScope | null;
  attemptTypeLabel?: string;
  singleSection?: MockSkill | string;
  isSingleSection?: boolean;
  currentSkill: MockSkill | null;
  sectionDeadlines: Partial<Record<string, string>> | null;
  overallDeadlineAt: string | null;
  rawScores: Record<string, MockSectionScore> | null;
  sectionBands: Record<string, number> | null;
  overallBand: number | null;
  cefrLevel: string | null;
  specificationVersion?: string;
  scoreMethod?: 'ESTIMATED' | 'OFFICIAL_CALIBRATED' | 'PRACTICE_PARTIAL' | 'SAT_SCALED';
  scoreVersion?: string;
  standardScores?: Record<string, any>;
  satScores?: SatScoreBreakdown | null;
  overallScore?: number | null;
  serverTime?: string;
  isTeacherReviewed?: boolean;
  mediaState?: Record<string, any>;
  /** Ids of Listening parts / Speaking questions whose server window is already open (in-progress attempt). */
  mediaStarted?: string[];
  /** Timed IELTS Listening: when each part was started on the server (resume after a reload). */
  listeningSchedule?: Record<string, import("./listening-schedule").ListeningSchedule>;
  antiCheatCount: number;
  startedAt: string;
  submittedAt: string | null;
  finishedAt: string | null;
}

export interface MockAttemptQuestion {
  id: string;
  number: number;
  /** Number shown to the student (IELTS: from 1 in every section). `number` stays the stored key. */
  displayNumber?: number;
  displayNumberEnd?: number;
  type: MockQuestionType;
  prompt: string;
  options: string[] | null;
  points: number;
  wordLimit: number | null;
  answerRule?: ObjectiveAnswerRule | null;
  guidance?: TaskGuidance;
  response: string | null;
  answerRevision?: string | null;
  hasAudio: boolean;
  audioDurationMs?: number | null;
  audioUrl: string | null;
  score: number | null;
  isCorrect: boolean | null;
  isGraded: boolean;
  feedback: string | null;
  rubricScores?: Record<string, number> | null;
  correctAnswers?: string[] | null;
  userAnswer?: string | null;
  status?: "correct" | "wrong" | "unanswered";
  canonicalAnswer?: string | null;
  /** Released review only: the words of the passage / audioscript that hold the answer. */
  evidence?: { text: string; offset: number };
  reviewExplanation?: string;
  /** Released review only, Listening: where the answer is heard. */
  audioStartSec?: number;
  /** Attempt #2+: true when this question was wrong/unanswered on Attempt #1 and answered correctly here. */
  fixedFromFirstAttempt?: boolean;
}

export interface MockAttemptGroup {
  id: string;
  stimulusRef?: string | null;
  partNumber?: number | null;
  reviewText?: string;
  title: string | null;
  instructions: string | null;
  passageText: string | null;
  contentHtml?: string | null;
  contentLayout?: string | null;
  optionsReusable?: boolean | null;
  inputMode?: "letter_select" | "word_input" | null;
  hasAudio: boolean;
  audioDurationSec?: number | null;
  hasImage?: boolean;
  imageUrl?: string | null;
  questions: MockAttemptQuestion[];
  /** Released review only, Listening: the audioscript (plain text) and the review recording. */
  audioScript?: string;
  reviewAudioUrl?: string;
}

export interface MockAttemptSection {
  id: string;
  skill: MockSkill;
  title: string | null;
  durationMinutes: number | null;
  instructions: string | null;
  score: number | null;
  max: number | null;
  correct?: number | null;
  total?: number | null;
  band: number | null;
  bandScore?: number | null;
  /** IELTS Listening/Reading under the lowest published raw mark: `band` is a 3.5 placeholder, show "below 4.0". */
  bandBelowRange?: boolean;
  standardScore?: number | null;
  groups: MockAttemptGroup[];
}

export interface DiagnosticFeedback {
  /** IELTS: TA/TR, CC, LR, GRA (Writing, per task) or FC, LR, GRA, P (Speaking); `part` names the task. */
  criteria_scores: { criterion: string; score: number; comment?: string; code?: string | null; part?: string }[];
  /** True while the score is the AI's estimate and no teacher has confirmed it. */
  provisional?: boolean;
  mistakes_and_fixes: { original: string; corrected: string; explanation?: string; reason?: string }[];
  vocabulary_upgrades: { original: string; alternative: string; explanation?: string }[];
  action_plan: string[];
  band_8_rewrite: string;
  weaknesses?: string[];
  writingReport?: WritingReport | null;
}

export interface AttemptImprovementSummary {
  firstAttemptId?: string;
  firstAttemptScore: number;
  currentScore: number;
  delta: number;
  fixedQuestionIds: string[];
  fixedCount: number;
  stillWrongCount: number;
}

export interface MockAttemptDetail extends MockAttemptSummary {
  canSharePractice?: boolean;
  canGrade?: boolean;
  annotations: unknown[];
  sections: MockAttemptSection[];
  listeningAudioUrl?: string | null;
  listeningAudioDurationSec?: number | null;
  listeningTimestamps?: AudioTimestampItem[] | null;
  cheatEvents?: { event: string; date: string }[];
  diagnosticFeedback?: Record<string, DiagnosticFeedback>;
  classroomBenchmark?: { students: number; median: number };
  /** Writing/Speaking skills whose score is still an AI estimate (not yet confirmed by a teacher). */
  provisionalSkills?: string[];
  answerDisclosure?: {
    disclosed: boolean;
    reason: string;
    discloseAt: string | null;
  };
  firstAttemptResult?: FirstAttemptResult | null;
  improvementSummary?: AttemptImprovementSummary | null;
  groupName?: string | null;
  sessionSignature?: string;
  proctorState?: {
    isStrict?: boolean;
    isLocked?: boolean;
    lockReason?: string;
    strikeCount?: number;
    maxStrikes?: number;
    awayTotalMs?: number;
    riskScore?: number;
    integrityStatus?: "CLEAN" | "REVIEW" | "FLAGGED" | "LOCKED" | "INVALIDATED";
    pendingWarning?: string;
    forceSubmit?: boolean;
    invalidated?: boolean;
  } | null;
}

export interface MockPurchaseItem {
  id: string;
  userId: string;
  userName: string;
  userPhone: string;
  examId: string;
  examTitle: string;
  amount: number;
  status: PurchaseStatus;
  createdAt: string;
}

/* ── Mock authoring inputs ───────────────────────────────────────────────── */

export interface CreateMockExamInput {
  starterStructure?: boolean;
  profile?: "practice" | "full_mock";
  /** Starter sections are created only for these skills (default: all four). */
  skills?: MockSkill[];
  type: MockExamType;
  title: string;
  description?: string;
  level?: string;
  practiceLevel?: PracticeLevel | null;
  isDemo?: boolean;
  price?: number;
  isFreeForApproved?: boolean;
}

export interface UpdateMockExamInput {
  title?: string;
  description?: string;
  level?: string;
  practiceLevel?: PracticeLevel | null;
  isPublished?: boolean;
  isDemo?: boolean;
  price?: number;
  isFreeForApproved?: boolean;
}

export interface CreateMockSectionInput {
  skill: MockSkill;
  title?: string;
  sortOrder?: number;
  durationMinutes?: number | null;
  instructions?: string;
}

export interface MockGroupInput {
  parentGroupId?: string;
  maxScore?: number;
  stimulusRef?: string;
  sortOrder?: number;
  title?: string;
  instructions?: string;
  passageText?: string;
  contentHtml?: string;
  audioScript?: string;
  contentLayout?: MockContentLayout;
  optionsReusable?: boolean | null;
  partNumber?: number;
  audioDurationSec?: number;
  audioPlayLimit?: number;
}

export interface MockQuestionInput {
  number: number;
  sortOrder?: number;
  type: MockQuestionType;
  prompt: string;
  options?: string[];
  correctAnswers?: string[];
  acceptedVariants?: string[];
  points?: number;
  wordLimit?: number;
  answerRule?: ObjectiveAnswerRule | null;
}

/* ── AI JSON import (POST /mock/exam-imports/*) ─────────────────────────── */

export interface MockImportIssue {
  code: string;
  path: string;
  message: string;
  blocks: Array<"import" | "publish">;
  sourceKey?: string;
}

export interface MockImportReport {
  checksum: string;
  issues: MockImportIssue[];
  counts: { sections: number; skills: number; groups: number; questions: number; media: number };
  canImport: boolean;
  canPublish: boolean;
  sanitizerNotes: Array<{ path: string; changed: boolean }>;
  truncated: boolean;
  totalIssues: number;
}

export interface MockStagedUpload {
  uploadId: string;
  fileName: string;
  mimeType: string | null;
  sizeBytes: number;
  kind: string;
  expiresAt: string;
}

export interface MockImportCommit {
  examId: string;
  importId: string;
  revision: number;
  replay: boolean;
  addedToExisting: boolean;
  editorUrl: string;
}

/** GET /mock/exam-imports/by-exam/:examId — staff-only provenance, no answer keys. */
export interface MockImportProvenanceIssue {
  id: string;
  code: string;
  path: string;
  message: string;
  sourceKey: string | null;
  entityKind: string | null;
  status: string;
}

export interface MockImportSourceMap {
  kind: string;
  sourceKey: string;
  entityId: string;
}

export interface MockExamImportProvenance {
  packageId: string;
  revision: number;
  profile: string;
  importedAt: string;
  openIssues: number;
  issues: MockImportProvenanceIssue[];
  sourceMaps: MockImportSourceMap[];
}

/* ── Smart Bulk Import, Audio Timestamps, Score Prediction & Live Exam Rooms ── */

export type ExamSimulatorMode = "cdi" | "dtm";

export interface SmartParseQuestion {
  number: number;
  partNumber?: number;
  type: MockQuestionType;
  prompt: string;
  options?: string[] | null;
  correctAnswers?: string[] | null;
  acceptedVariants?: string[] | null;
  points?: number;
  wordLimit?: number | null;
  answerRule?: string | null;
  needsReview?: boolean;
  reviewReason?: string | null;
  prepTimeSec?: number;
  speakingTimeSec?: number;
  cueCard?: string;
}

export interface SmartParsePart {
  partNumber: number;
  title?: string;
  instructions?: string;
  passageText?: string;
  imageKey?: string;
  audioKey?: string;
  questions: SmartParseQuestion[];
}

export interface SmartParseResult {
  instructions?: string | null;
  passageText?: string | null;
  skill?: MockSkill;
  status?: "complete" | "partial" | "needs_review" | "invalid";
  passages?: SmartParsePart[];
  parts?: SmartParsePart[];
  questions: SmartParseQuestion[];
  answers: Record<string, string>;
  count: number;
  needsReview?: number[];
  summary?: {
    total: number;
    withAnswers: number;
    byType: Record<string, number>;
    passagesCount?: number;
    isCompleteIeltsReading?: boolean;
    isCompleteIeltsListening?: boolean;
    isCompleteIeltsWriting?: boolean;
    isCompleteIeltsSpeaking?: boolean;
    task1Present?: boolean;
    task2Present?: boolean;
    part1Present?: boolean;
    part2Present?: boolean;
    part3Present?: boolean;
    requiresManualGrading?: boolean;
    needsReviewCount?: number;
  };
}

export interface AudioTimestampItem {
  partNumber: number;
  groupId?: string;
  label?: string;
  startSec: number;
  endSec?: number;
  audioStartSeconds?: number;
  audioEndSeconds?: number | null;
}

export interface AudioTimestampsResponse {
  audioKey?: string | null;
  audioUrl?: string | null;
  durationSec?: number | null;
  timestamps: AudioTimestampItem[];
}

export interface ScorePredictionWeakModule {
  module: string;
  skill: string;
  questionType: string;
  partLabel: string;
  totalQuestions: number;
  correctCount: number;
  errorCount: number;
  accuracyPercent: number;
  errorRatePercent: number;
  severity: "high" | "medium" | "low";
  recommendation: string;
}

export interface ScorePredictionHistoryItem {
  attemptId: string;
  examId: string;
  examTitle: string;
  examType: string;
  date: string;
  ieltsBand: number | null;
  multilevelScore: number | null;
  cefrLevel: string | null;
  skills: Record<string, number>;
}

export interface ScorePredictionResponse {
  ielts: {
    currentBand: number | null;
    /** Band change from the first analysed attempt to the projection (backend `trendDelta`). */
    trendDelta?: number;
    predictedBand: number | null;
    targetBand: number;
    targetProgressPercent: number;
    cefrLevel: string;
    skillBreakdown: {
      listening?: number;
      reading?: number;
      writing?: number;
      speaking?: number;
    };
  };
  multilevel: {
    currentScore: number | null;
    predictedScore: number | null;
    targetScore: number;
    targetCefr?: string;
    targetProgressPercent: number;
    cefrLevel: "A2" | "B1" | "B2" | "C1" | string;
    scaleBands: Array<{ level: string; min: number; max: number }>;
    skillBreakdown: {
      listening?: number;
      reading?: number;
      writing?: number;
      speaking?: number;
    };
  };
  history: ScorePredictionHistoryItem[];
  weakModules: ScorePredictionWeakModule[];
  trend: "improving" | "stable" | "declining" | "insufficient_data";
  attemptsAnalyzed: number;
  sectionAttemptsAnalyzed?: number;
}

export type LiveRoomSimulatorMode = ExamSimulatorMode | "proctored";

export interface LiveExamRoom {
  id: string;
  pin: string;
  examId: string;
  examTitle?: string;
  examType?: string;
  examKind?: "mock" | "general_english" | string;
  groupId?: string | null;
  groupName?: string | null;
  simulatorMode: LiveRoomSimulatorMode;
  title?: string | null;
  durationMinutes?: number | null;
  status: "active" | "closed" | "completed" | string;
  examState?: "waiting" | "in_progress" | "locked" | "completed" | string;
  isLocked?: boolean;
  joinUrl?: string;
  participantCount?: number;
  participantsCount?: number;
  createdAt?: string;
}

export interface LiveRoomJoinResult {
  session: LiveExamRoom;
  attemptId: string;
  attemptToken?: string;
  sessionSignature?: string;
  examId: string;
  examType?: string;
  examKind?: "mock" | "general_english" | string;
  redirectUrl?: string;
  simulatorMode: LiveRoomSimulatorMode;
}

export interface LiveRoomParticipant {
  studentId: string;
  name?: string;
  studentName?: string;
  phone?: string;
  attemptId: string | null;
  status: "in_progress" | "grading" | "completed" | "warning" | "disqualified" | "not_joined" | string;
  currentSkill?: string | null;
  currentQuestionNumber?: number | null;
  answeredCount: number;
  flaggedCount: number;
  totalQuestions: number;
  antiCheatCount: number;
  rawScore?: number | null;
  bandScore?: number | null;
  multilevelScore?: number | null;
  cefrLevel?: string | null;
  joinedAt?: string | null;
  finishedAt?: string | null;
}

export interface LiveRoomMonitorResponse {
  session: LiveExamRoom;
  summary: {
    totalParticipants?: number;
    totalStudents?: number;
    inProgressCount: number;
    completedCount: number;
    notJoinedCount?: number;
    totalAntiCheatAlerts?: number;
    averageScore?: number | null;
    averageBand?: number | null;
  };
  participants: LiveRoomParticipant[];
}



/* ── Adaptive Study Plan & Mistake Vault Types ───────────────────────── */

export interface StudyPlanTask {
  id: string;
  title: string;
  skill: string;
  count: number;
  completed: boolean;
}

export interface StudyPlanProgress {
  targetQuestions: number;
  completedQuestions: number;
  targetEssays?: number;
  completedEssays?: number;
  percent: number;
}

export interface AdaptiveStudyPlanResponse {
  studentId: string;
  studentName: string;
  intensityLevel: "intensive" | "balanced" | "foundation";
  intensityLabel: string;
  targetMonths: number;
  targetExamDate: string;
  daysRemaining: number;
  dailyHeadline: string;
  dailyTasks: StudyPlanTask[];
  baseDailyQuestionsTarget: number;
  dailyQuestionsTarget: number;
  dailyEssaysTarget: number;
  weeklyProgress: StudyPlanProgress;
  monthlyProgress: StudyPlanProgress;
  isBehindSchedule: boolean;
  rebalanceAdjustment: number;
  rebalanceMessage: string | null;
  updatedAt: string;
}

export interface MistakeVaultCategory {
  id: string;
  name: string;
  skill: "reading" | "listening" | "writing" | "speaking";
  wrongCount: number;
  totalAttempted: number;
  accuracy: number;
  lastTrained: string;
  recommendedFocus: string;
}

export interface MistakeVaultResponse {
  studentId: string;
  totalMistakes: number;
  categories: MistakeVaultCategory[];
  overallAccuracy: number;
  urgentCategory: MistakeVaultCategory | null;
  updatedAt: string;
}

export interface TargetedPracticeQuestion {
  id: string;
  number: number;
  question: string;
  context?: string;
  options?: string[];
  correctAnswer: string;
  explanation: string;
}

export interface TargetedPracticeResponse {
  categoryId: string;
  categoryName: string;
  skill: string;
  questionCount: number;
  questions: TargetedPracticeQuestion[];
  instructions: string;
}

/* ── Teacher Hub Group Analytics & Attendance ─────────────────────────── */

export interface GroupAnalyticsStudent {
  studentId: string;
  name: string;
  attendanceRate: number | null;
  mockAttemptsCount: number;
  essaysCount: number;
  averageScore: number | null;
  scoresByScale: Record<string, number>;
  lastActiveAt: string | null;
  status: AttemptStatus | null;
}

export type GroupGradingStage = "fullyGraded" | "awaitingTranscription" | "awaitingAi" | "awaitingTeacher";

export interface GroupAnalyticsResponse {
  groupId: string;
  groupName: string;
  teacherName: string;
  totalStudents: number;
  totalEligible: number;
  assignedStudents: number | null;
  startedStudents: number;
  submittedStudents: number;
  pendingStudents: number;
  gradedStudents: number;
  notSubmittedStudents: number;
  completionRate: number | null;
  groupAverageScore: number | null;
  groupAveragesByScale: Record<string, number>;
  scaleSummary: Record<string, { median: number; best: number; students: number }>;
  groupAverageAttendance: number | null;
  totalMockAttempts: number;
  totalEssays: number;
  students: GroupAnalyticsStudent[];
  gradingQueue?: {
    counts: Record<GroupGradingStage | "notStarted" | "inProgress" | "submitted", number>;
    rows: Array<{
      attemptId: string;
      studentId: string;
      name: string;
      exam: string;
      track: string;
      skills: Partial<Record<"writing" | "speaking", { state: GroupGradingStage; failureCode: string | null }>>;
    }>;
  };
  weakTopicsHeatmap: Array<{
    track: string; skill: string; questionType: string; accuracy: number | null;
    correct: number; incorrect: number; unanswered: number; affectedStudentsCount: number;
  }>;
  questionDifficulty: Array<{
    questionId: string; number: number; skill: string; questionType: string;
    correct: number; incorrect: number; unanswered: number; commonIncorrectChoices?: Array<{ option: string; students: number }>;
  }>;
  ranking: Array<{
    rank: number; score: number; track: string; examId: string; specificationVersion: string | null;
    scoreVersion: string | null; studentId: string; name: string; attemptId: string | null;
    submittedAt: string | null; attempts: number; improvement: number | null; skills: Record<string, number | null>;
  }>;
  skills: Record<string, Record<string, { average: number | null; students: number; attempts: number }>>;
  rankingPolicy: "latest" | "best";
  assessments: Array<{ id: string; title: string }>;
  assignments: Array<{ id: string; title: string; exam_id: string }>;
  history: Array<{ track: string; month: string; average: number; attempts: number }>;
  skillHistory: Array<{ track: string; skill: string; month: string; average: number; attempts: number }>;
  weeklyHistory: Array<{ track: string; week: string; average: number; attempts: number }>;
  examHistory: Array<{ track: string; examId: string; title: string; specificationVersion: string | null;
    scoreVersion: string | null; average: number; attempts: number }>;
  scoreDistribution: Record<string, Array<{ score: number; count: number }>>;
}

export interface GroupAttendanceSummaryResponse {
  groupId: string;
  groupName: string;
  date: string;
  totalStudents: number;
  presentCount: number;
  lateCount: number;
  absentCount: number;
  attendanceRate: number | null;
  students: Array<{
    id: string;
    studentId: string;
    studentName: string;
    state: "present" | "late" | "absent";
    isExcused: boolean;
    note: string;
  }>;
}

export type GuardIncidentStatus = "open" | "acknowledged" | "explained" | "flagged";
export type GuardIncidentSeverity = "info" | "warning" | "high" | "critical";

export interface GuardAlertIncident {
  id: string;
  attemptId: string;
  examId: string;
  examTitle: string;
  studentId: string;
  studentName: string;
  groupId: string | null;
  groupName: string;
  sessionId: string | null;
  assignmentId: string | null;
  supervisorId: string | null;
  eventType: string;
  severity: GuardIncidentSeverity;
  skill: string;
  questionRef: string;
  integrityMode: string;
  occurrenceCount: number;
  status: GuardIncidentStatus;
  offlineSynced: boolean;
  metadata: Record<string, unknown>;
  firstObservedAt: string;
  lastObservedAt: string;
  reviewedAt: string | null;
  reviewNote: string;
}

export interface GroupLiveGuardStudent {
  attemptId: string | null;
  studentId: string;
  name: string;
  examTitle: string | null;
  status: string;
  currentSkill: string | null;
  answeredCount: number;
  totalQuestions: number;
  lastActivityAt: string | null;
  connectionStatus: "online" | "offline" | "idle" | "finished";
  incidentCount: number;
  unreviewedCount: number;
  timeline: Array<Pick<GuardAlertIncident, "id" | "eventType" | "occurrenceCount" | "status" | "offlineSynced" | "reviewNote"> & {
    observedAt: string;
  }>;
}
