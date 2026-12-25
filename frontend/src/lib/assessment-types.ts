/** Public assessment contract. Provider credentials and raw prompts stay on the server. */
export type AssessmentStatus = "PENDING" | "PROCESSING" | "SUCCEEDED" | "RETRY" | "FAILED" | "NEEDS_REVIEW";
export type AssessmentProgram = "IELTS_ACADEMIC" | "IELTS_GENERAL" | "MULTILEVEL";
export type AssessmentPolicy = "PRACTICE_AUTO_AI" | "FULL_MOCK_AI_WITH_REVIEW" | "MANUAL_ONLY";
export type PronunciationEvidence = "UNAVAILABLE" | "ACOUSTIC";
export type TopicRelevance = "on_topic" | "partially_off_topic" | "off_topic" | "memorized_or_irrelevant";

export interface AssessmentPartFeedback {
  taskCoverage: string;
  grammar: string;
  vocabulary: string;
  fluencyCohesion: string;
  ideaDevelopment: string;
  register: string;
  spellingPunctuation: string;
  strengths: string[];
  issues: string[];
  missedPrompts: string[];
  usefulPhrases: string[];
  forCovered: boolean | null;
  againstCovered: boolean | null;
  position: string;
  argumentBalance: string;
}

export interface WritingCriterionDetail {
  score: number | null;
  justification: string;
}

export interface WritingCriterionRow {
  key: string;
  code?: string | null;
  criterion: string;
  score: number | null;
  maxScore?: number | null;
  justification: string;
}

export type WritingCorrectionCategory = "grammar" | "lexical" | "coherence" | "task";

export interface WritingCorrection {
  original: string;
  corrected: string;
  reason: string;
  category?: WritingCorrectionCategory;
}

export interface WritingVocabularyUpgrade {
  original: string;
  upgraded?: string;
  alternative?: string;
  reason?: string;
  explanation?: string;
}

export interface WritingTaskReport {
  partId: string;
  part?: string;
  title?: string;
  taskType?: string;
  taskScore: number | null;
  band?: number | null;
  max?: number | null;
  maxScore?: number | null;
  criteria: Record<string, WritingCriterionDetail>;
  criteriaFeedback?: Record<string, WritingCriterionDetail>;
  criteria_rows?: WritingCriterionRow[];
  strengths: string[];
  improvements: string[];
  corrections: WritingCorrection[];
  sentenceCorrections?: WritingCorrection[];
  upgradedVocabulary?: WritingVocabularyUpgrade[];
  wordCount?: number | null;
  minWordCount?: number | null;
  summary: string;
}

export interface WritingReport {
  program: "IELTS" | "MULTILEVEL";
  overallBand?: number | null;
  overall_band?: number | null;
  overallScore?: number | null;
  overall_score?: number | null;
  overall?: number | null;
  standardScore?: number | null;
  rawTotal?: number | null;
  rawMax?: number | null;
  level?: string | null;
  cefrLevel?: string | null;
  cefr_level?: string | null;
  tasks: WritingTaskReport[];
  strengths: string[];
  improvements: string[];
  corrections: WritingCorrection[];
  sentenceCorrections?: WritingCorrection[];
  upgradedVocabulary?: WritingVocabularyUpgrade[];
  summary: string;
}

export interface SpeakingTranscriptEntry {
  partId?: string | null;
  part?: string | null;
  questionId?: string | null;
  prompt?: string | null;
  partNumber?: number | null;
  transcript?: string;
  text?: string;
  durationMs?: number | null;
  wordCount?: number | null;
  wpm?: number | null;
  provider?: string | null;
  model?: string | null;
}

export interface SpeakingPartReport {
  partId: string;
  part?: string;
  title?: string;
  taskType?: string;
  transcript?: string;
  transcripts?: SpeakingTranscriptEntry[];
  taskScore: number | null;
  band?: number | null;
  score?: number | null;
  rawScore?: number | null;
  max?: number | null;
  maxScore?: number | null;
  criteria: Record<string, WritingCriterionDetail>;
  criteria_rows?: WritingCriterionRow[];
  criteriaScores?: Record<string, number | null>;
  strengths: string[];
  improvements: string[];
  corrections: WritingCorrection[];
  summary: string;
  forCovered?: boolean | null;
  againstCovered?: boolean | null;
}

export interface SpeakingReport {
  program: "IELTS" | "MULTILEVEL";
  track?: "ielts" | "multilevel";
  overallBand?: number | null;
  overall_band?: number | null;
  overallScore?: number | null;
  overall_score?: number | null;
  overall?: number | null;
  rawTotal?: number | null;
  rawMax?: number | null;
  level?: string | null;
  cefrLevel?: string | null;
  cefr_level?: string | null;
  criteria?: Record<string, WritingCriterionDetail>;
  criteria_rows?: WritingCriterionRow[];
  parts: SpeakingPartReport[];
  tasks?: SpeakingPartReport[];
  transcript?: string;
  transcripts?: SpeakingTranscriptEntry[];
  strengths: string[];
  improvements: string[];
  corrections: WritingCorrection[];
  summary: string;
}

export interface AssessmentResult {
  parts: Array<{
    id: string;
    rawScore: number | null;
    criteria: Record<string, number | null>;
    evidence: Record<string, string>;
    evidenceQuotes?: Array<{ criterion: string; responseIndex: number; quote: string }>;
    feedback: AssessmentPartFeedback;
    topic_relevance?: TopicRelevance;
    off_topic_reason?: string;
    off_topic?: boolean;
    needs_review?: boolean;
  }>;
  overallStrengths: string[];
  priorityImprovements: string[];
  grammarCorrections: Array<{ original: string; corrected: string; explanation: string; reason?: string }>;
  vocabularyUpgrades: Array<{ original: string; alternative: string; explanation: string }>;
  improvedExamples: Array<{ partId: string; text: string }>;
  recommendedPractice: string[];
  confidence: number;
  pronunciationEvidence: PronunciationEvidence;
  topic_relevance?: TopicRelevance;
  off_topic_reason?: string;
  off_topic?: boolean;
  needs_review?: boolean;
  writingReport?: WritingReport | null;
  speakingReport?: SpeakingReport | null;
  summary?: string;
}

export interface AssessmentJobView {
  id: string;
  skill: "writing" | "speaking";
  program: AssessmentProgram;
  status: AssessmentStatus;
  /** Why the job stopped (e.g. STT_NOT_CONFIGURED), from AssessmentJob.failureCode. */
  failureCode?: string | null;
  policyMode: AssessmentPolicy;
  version: number;
  aiScore: number | null;
  teacherScore: number | null;
  finalScore: number | null;
  finalScoreSource: "AI" | "TEACHER" | "ADJUDICATED" | null;
  confidence: number | null;
  rubricVersion: string;
  promptVersion: string;
  practiceMode?: "PARTIAL";
  rawMax?: number;
  evaluation: { result: AssessmentResult; provider?: string; model?: string } | null;
  teacherDraft?: { parts: NonNullable<AssessmentReviewInput["parts"]>; reason: string; comment: string };
  teacherComment?: string | null;
  topicRelevance?: TopicRelevance | null;
  offTopic?: boolean;
  offTopicReason?: string;
  approvedFeedback: AssessmentResult | null;
  finalResult?: AssessmentResult | null;
  writingReport?: WritingReport | null;
  speakingReport?: SpeakingReport | null;
  submissions: Array<{
    questionId: string;
    partId: string;
    prompt: string;
    context: string;
    originalResponse: string;
    wordCount: number;
    audioUrl: string | null;
    audioDurationMs?: number | null;
    imageUrls?: string[];
    imageKeys?: string[];
    ocrText?: string;
    teacherScore?: number | null;
    teacherFeedback?: string | null;
    transcriptStatus?: string | null;
    transcript: {
      text: string;
      correctedText?: string | null;
      provider?: string;
      model?: string;
      language?: string;
      durationMs?: number | null;
      confidence: number | null;
      segments: Array<{ start: number; end: number; text: string; confidence: number | null }>;
      pronunciationEvidence: PronunciationEvidence;
      speechDiagnostics?: {
        mispronounced_words?: Array<{ word: string; issue: string; suggestion: string; approximate_ms?: number }>;
        pauses_and_hesitations?: Array<{ type: string; text: string; approximate_ms?: number }>;
        fluency_score?: number;
        clarity_rating?: string;
      } | null;
    } | null;
  }>;
  parts: Array<{ id: string; max: number; task: string; context: string; imageGroupId?: string }>;
}

export interface AttemptAssessments {
  attemptId: string;
  status?: string;
  overall_band?: number | null;
  confidence?: number | null;
  provisional?: boolean;
  teacher_confirmed?: boolean;
  is_teacher_reviewed?: boolean;
  isTeacherReviewed?: boolean;
  teacher_comment?: string | null;
  teacherComment?: string | null;
  teacher_reviewed_by?: string | null;
  teacherReviewedBy?: string | null;
  topicRelevance?: TopicRelevance | null;
  topic_relevance?: TopicRelevance | null;
  offTopic?: boolean;
  off_topic?: boolean;
  offTopicReason?: string;
  off_topic_reason?: string;
  criteria_scores?: Record<string, number>;
  strengths?: string[];
  weaknesses?: string[];
  mistakes_and_fixes?: Array<{ original: string; corrected: string; explanation: string }>;
  vocabulary_upgrades?: Array<{ original: string; alternative: string; explanation: string }>;
  next_action?: string;
  band_8_rewrite?: string;
  speechDiagnostics?: Record<string, any> | null;
  writingReport?: WritingReport | null;
  speakingReport?: SpeakingReport | null;
  assessments: AssessmentJobView[];
}

export interface TeacherWritingTaskInput {
  id: string;
  max?: number;
  maxScore?: number;
  criteria?: Record<string, number>;
  rawScore?: number;
  taskScore?: number;
  band?: number;
  strengths?: string[];
  improvements?: string[];
  corrections?: WritingCorrection[];
  summary?: string;
}

export interface TeacherSpeakingPartInput {
  id?: string;
  max?: number;
  maxScore?: number;
  criteria?: Record<string, number | { score?: number; justification?: string }>;
  rawScore?: number;
  taskScore?: number;
  band?: number;
  score?: number;
  strengths?: string[];
  improvements?: string[];
  corrections?: WritingCorrection[];
  summary?: string;
  forCovered?: boolean | null;
  againstCovered?: boolean | null;
}

export interface TeacherGradeAttemptInput {
  final_score?: number;
  finalScore?: number;
  writing_score?: number;
  writingScore?: number;
  speaking_score?: number;
  speakingScore?: number;
  teacher_comment?: string;
  teacherComment?: string;
  comment?: string;
  criteria_scores?: Record<string, number>;
  criteriaScores?: Record<string, number>;
  writing_tasks?: TeacherWritingTaskInput[];
  writingTasks?: TeacherWritingTaskInput[];
  writing_feedback?: Record<string, unknown>;
  writingFeedback?: Record<string, unknown>;
  speaking_parts?: TeacherSpeakingPartInput[];
  speakingParts?: TeacherSpeakingPartInput[];
  speaking_feedback?: Record<string, unknown>;
  speakingFeedback?: Record<string, unknown>;
  speaking_report?: Record<string, unknown>;
  speakingReport?: Record<string, unknown>;
  feedback?: Record<string, unknown>;
}

export type AssessmentReviewAction = "ACCEPT" | "OVERRIDE" | "SAVE_DRAFT" | "CORRECT_TRANSCRIPT" | "EDIT_FEEDBACK" | "REGRADE" | "NEEDS_REVIEW";
export interface AssessmentReviewInput {
  action: AssessmentReviewAction;
  expectedVersion: number;
  reason: string;
  comment?: string;
  questionId?: string;
  transcript?: string;
  parts?: Array<{ id: string; rawScore?: number; criteria?: Record<string, number> }>;
  feedback?: AssessmentResult;
}

export interface AssessmentOverviewWeakModule {
  module: string;
  skill: string;
  questionType?: string;
  questionTypeLabel?: string;
  parts?: string[];
  totalQuestions: number;
  correctCount: number;
  errorCount: number;
  accuracyPercent: number;
  errorRatePercent: number;
  severity: "high" | "medium" | "low";
  recommendation: string;
}

export interface DualScaleIeltsPrediction {
  currentBand: number;
  predictedBand: number;
  trendDelta: number;
  targetBand: number;
  targetProgressPercent: number;
  gapToTarget: number;
  cefrLevel: string;
  skillBreakdown?: Record<string, number>;
}

export interface DualScaleMultilevelPrediction {
  currentScore: number;
  predictedScore: number;
  trendDelta: number;
  targetScore: number;
  targetCefr: string;
  targetProgressPercent: number;
  gapToTarget: number;
  cefrLevel: string;
  scaleBands?: Array<{ level: string; min: number; max: number; label: string }>;
  skillBreakdown?: Record<string, number>;
}

export interface StudentPredictionOverview {
  studentId: string;
  studentName?: string | null;
  activeProgram?: string;
  attemptsAnalyzed: number;
  trend: "improving" | "stable" | "declining" | "insufficient_data";
  ielts: DualScaleIeltsPrediction;
  multilevel: DualScaleMultilevelPrediction;
  history?: Array<{
    attemptId: string;
    examId?: string;
    examTitle: string;
    examType?: string;
    date: string;
    rawScore?: number;
    rawMax?: number;
    ieltsBand?: number;
    multilevelScore?: number;
    cefrLevel?: string;
    skills?: Record<string, number>;
    skillsMultilevel?: Record<string, number>;
  }>;
  weakModules: AssessmentOverviewWeakModule[];
}

export interface AssessmentOverviewData {
  user: {
    id: string;
    name?: string | null;
    phone?: string | null;
    role?: string;
  };
  prediction: StudentPredictionOverview;
  recentAttempts?: Array<{
    id: string;
    examId?: string;
    examTitle?: string;
    type?: string;
    status?: string;
    overallBand?: number;
    overallScore?: number;
    startedAt?: string;
    finishedAt?: string;
    [key: string]: unknown;
  }>;
  writingAssessments?: Array<AssessmentJobView>;
  speakingAssessments?: Array<AssessmentJobView>;
  statistics?: {
    totalAttempts?: number;
    averageIeltsBand?: number;
    averageMultilevelScore?: number;
    bestIeltsBand?: number;
    bestMultilevelScore?: number;
    [key: string]: unknown;
  };
}
