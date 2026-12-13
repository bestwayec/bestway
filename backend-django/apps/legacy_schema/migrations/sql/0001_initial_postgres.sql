-- Authoritative idempotent PostgreSQL baseline DDL for apps.legacy_schema (39 tables, 21 ENUMs).
-- Equivalent to the final converged state of Prisma migrations 20260710140141_init ..
-- 20261125000000_question_review_explanation plus core.0006 additive nullable columns.
-- Strictly non-destructive: safe on fresh databases and guaranteed no-op on existing production databases.

-- 1. Native PostgreSQL ENUM types
DO $$ BEGIN CREATE TYPE "Role" AS ENUM ('super_admin', 'admin', 'teacher', 'student', 'parent'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "AttendanceState" AS ENUM ('present', 'absent', 'late'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "PaymentState" AS ENUM ('paid', 'unpaid', 'partial'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "PaymentMethod" AS ENUM ('manual'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "TestType" AS ENUM ('ielts', 'multilevel'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "ExamProgram" AS ENUM ('IELTS', 'MULTILEVEL'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "PracticeLevel" AS ENUM ('A1', 'A2', 'B1', 'B2', 'C1'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "TestSection" AS ENUM ('listening', 'reading', 'writing', 'speaking'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "QuestionType" AS ENUM ('multiple_choice', 'short_answer', 'essay', 'speaking_prompt'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "AttemptStatus" AS ENUM ('in_progress', 'grading', 'completed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "NotificationType" AS ENUM ('points', 'payment_reminder', 'test_result', 'attendance', 'announcement', 'game'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "PurchaseStatus" AS ENUM ('pending_confirmation', 'purchased'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "MockExamType" AS ENUM ('ielts_academic', 'ielts_general', 'multilevel'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "MockSkill" AS ENUM ('listening', 'reading', 'writing', 'speaking'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "MockQuestionType" AS ENUM ('multiple_choice', 'multi_select', 'true_false_notgiven', 'yes_no_notgiven', 'matching', 'matching_headings', 'sentence_completion', 'note_completion', 'summary_completion', 'table_completion', 'short_answer', 'map_labelling', 'essay_task1', 'essay_task2', 'speaking_task'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "MockAttemptStatus" AS ENUM ('in_progress', 'grading', 'completed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "MockAttemptMode" AS ENUM ('practice', 'timed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "AssessmentPolicyMode" AS ENUM ('PRACTICE_AUTO_AI', 'FULL_MOCK_AI_WITH_REVIEW', 'MANUAL_ONLY'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "AssessmentJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'SUCCEEDED', 'RETRY', 'FAILED', 'NEEDS_REVIEW'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "AssessmentScoreSource" AS ENUM ('AI', 'TEACHER', 'ADJUDICATED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "AssessmentCallStatus" AS ENUM ('STARTED', 'SUCCEEDED', 'FAILED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 2. Tables (all IF NOT EXISTS, exact Prisma column names, types, defaults, and primary keys)
CREATE TABLE IF NOT EXISTS "User" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "passwordHash" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "telegramChatId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "TelegramLinkToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TelegramLinkToken_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "RefreshToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "familyId" TEXT NOT NULL DEFAULT '',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RefreshToken_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "DesktopAuthCode" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DesktopAuthCode_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Group" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "teacherId" TEXT,
    "schedule" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Group_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "StudentProfile" (
    "userId" TEXT NOT NULL,
    "availablePrograms" "ExamProgram"[] NOT NULL DEFAULT ARRAY['IELTS']::"ExamProgram"[],
    "activeProgram" "ExamProgram" DEFAULT 'IELTS',
    "isApproved" BOOLEAN NOT NULL DEFAULT false,
    "groupId" TEXT,
    "currentPoints" INTEGER NOT NULL DEFAULT 0,
    "linkCode" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "pointsPeriod" TEXT,
    "gameQualified" BOOLEAN NOT NULL DEFAULT false,
    "qualifiedAt" TIMESTAMP(3),
    "initialLevel" TEXT,
    "diagnosticCefrScore" DOUBLE PRECISION,
    CONSTRAINT "StudentProfile_pkey" PRIMARY KEY ("userId")
);

CREATE TABLE IF NOT EXISTS "MonthlyPointsArchive" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "points" INTEGER NOT NULL,
    "qualified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MonthlyPointsArchive_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ParentStudent" (
    "parentUserId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ParentStudent_pkey" PRIMARY KEY ("parentUserId", "studentId")
);

CREATE TABLE IF NOT EXISTS "Attendance" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "state" "AttendanceState" NOT NULL,
    "markedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Attendance_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Payment" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "month" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "state" "PaymentState" NOT NULL,
    "amount" INTEGER NOT NULL DEFAULT 0,
    "method" "PaymentMethod" NOT NULL DEFAULT 'manual',
    "note" TEXT,
    "markedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "PointsLog" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "change" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "byUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PointsLog_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Test" (
    "id" TEXT NOT NULL,
    "type" "TestType" NOT NULL,
    "title" TEXT NOT NULL,
    "level" TEXT,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "durationMinutes" INTEGER,
    "sectionQuestionCounts" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Test_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Question" (
    "id" TEXT NOT NULL,
    "testId" TEXT NOT NULL,
    "section" "TestSection" NOT NULL,
    "type" "QuestionType" NOT NULL,
    "prompt" TEXT NOT NULL,
    "options" JSONB,
    "correctAnswer" TEXT,
    "maxScore" INTEGER NOT NULL DEFAULT 1,
    "audioUrl" TEXT,
    "passageText" TEXT,
    "instructions" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Question_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "TestAttempt" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "testId" TEXT NOT NULL,
    "status" "AttemptStatus" NOT NULL DEFAULT 'in_progress',
    "questionOrder" JSONB NOT NULL,
    "autoScore" DOUBLE PRECISION,
    "manualScore" DOUBLE PRECISION,
    "totalScore" DOUBLE PRECISION,
    "antiCheatCount" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "TestAttempt_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AntiCheatEvent" (
    "id" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AntiCheatEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Answer" (
    "id" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "score" DOUBLE PRECISION,
    "isGraded" BOOLEAN NOT NULL DEFAULT false,
    "gradedById" TEXT,
    "comment" TEXT,
    "highlights" JSONB,
    "note" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Answer_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "VideoLesson" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "price" INTEGER NOT NULL DEFAULT 0,
    "isFreeForApproved" BOOLEAN NOT NULL DEFAULT true,
    "fileKey" TEXT NOT NULL,
    "mimeType" TEXT,
    "thumbnailKey" TEXT,
    "hlsPlaylistUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VideoLesson_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "VideoPurchase" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "videoId" TEXT NOT NULL,
    "status" "PurchaseStatus" NOT NULL DEFAULT 'pending_confirmation',
    "method" "PaymentMethod" NOT NULL DEFAULT 'manual',
    "confirmedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "VideoPurchase_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Article" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "tags" TEXT[],
    "authorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Article_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Teacher" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "specialty" TEXT NOT NULL,
    "achievement" TEXT,
    "bio" TEXT,
    "experienceYears" INTEGER,
    "photoKey" TEXT,
    "socialUrl" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Teacher_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "GalleryImage" (
    "id" TEXT NOT NULL,
    "imageKey" TEXT NOT NULL,
    "label" TEXT,
    "link" TEXT,
    "alt" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GalleryImage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "NotificationType" NOT NULL,
    "text" TEXT NOT NULL,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AuditLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT,
    "oldValue" JSONB,
    "newValue" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Setting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    CONSTRAINT "Setting_pkey" PRIMARY KEY ("key")
);

CREATE TABLE IF NOT EXISTS "MockExam" (
    "id" TEXT NOT NULL,
    "assessmentPolicy" "AssessmentPolicyMode",
    "speakingProfileVersion" TEXT,
    "specificationVersion" TEXT,
    "type" "MockExamType" NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "level" TEXT,
    "practiceLevel" "PracticeLevel",
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "price" INTEGER NOT NULL DEFAULT 0,
    "isFreeForApproved" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "profile" TEXT NOT NULL DEFAULT 'practice',
    "blueprintRef" TEXT,
    "contentVersion" INTEGER NOT NULL DEFAULT 1,
    "validatedAt" TIMESTAMP(3),
    "validatedVersion" INTEGER,
    "archivedAt" TIMESTAMP(3),
    CONSTRAINT "MockExam_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "MockExamImport" (
    "id" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "packageId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "schemaVersion" TEXT NOT NULL DEFAULT '1.0',
    "profile" TEXT NOT NULL DEFAULT 'practice',
    "rawChecksum" TEXT NOT NULL,
    "normalizedChecksum" TEXT NOT NULL,
    "validatedChecksum" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MockExamImport_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "MockImportSourceMap" (
    "id" TEXT NOT NULL,
    "importId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    CONSTRAINT "MockImportSourceMap_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "MockImportReviewIssue" (
    "id" TEXT NOT NULL,
    "importId" TEXT NOT NULL,
    "sourceKey" TEXT,
    "entityKind" TEXT,
    "code" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MockImportReviewIssue_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "MockStagedMedia" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT,
    "sizeBytes" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "claimedAt" TIMESTAMP(3),
    "claimedImportId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MockStagedMedia_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "MockPurchase" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "status" "PurchaseStatus" NOT NULL DEFAULT 'pending_confirmation',
    "method" "PaymentMethod" NOT NULL DEFAULT 'manual',
    "amount" INTEGER NOT NULL DEFAULT 0,
    "confirmedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MockPurchase_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "MockSection" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "skill" "MockSkill" NOT NULL,
    "title" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "durationMinutes" INTEGER,
    "instructions" TEXT,
    CONSTRAINT "MockSection_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "MockQuestionGroup" (
    "id" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "title" TEXT,
    "instructions" TEXT,
    "passageText" TEXT,
    "contentHtml" TEXT,
    "audioScript" TEXT,
    "contentLayout" TEXT,
    "optionsReusable" BOOLEAN,
    "audioKey" TEXT,
    "imageKey" TEXT,
    "maxScore" INTEGER,
    "stimulusRef" TEXT,
    "partNumber" INTEGER,
    "audioPlayLimit" INTEGER NOT NULL DEFAULT 1,
    "audioDurationSec" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MockQuestionGroup_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "MockQuestion" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "type" "MockQuestionType" NOT NULL,
    "prompt" TEXT NOT NULL,
    "options" JSONB,
    "correctAnswers" JSONB,
    "points" INTEGER NOT NULL DEFAULT 1,
    "wordLimit" INTEGER,
    "answerRule" TEXT,
    "acceptedVariants" JSONB,
    "cefrLevel" TEXT,
    "skillTags" JSONB,
    "evidenceText" TEXT,
    "evidenceOffset" INTEGER,
    "reviewExplanation" TEXT,
    "audioStartSec" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MockQuestion_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "MockAttempt" (
    "id" TEXT NOT NULL,
    "speakingProfileVersion" TEXT,
    "specificationVersion" TEXT,
    "scoreMethod" TEXT,
    "scoreVersion" TEXT,
    "standardScores" JSONB,
    "overallScore" DOUBLE PRECISION,
    "mediaState" JSONB,
    "examId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "status" "MockAttemptStatus" NOT NULL DEFAULT 'in_progress',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "rawScores" JSONB,
    "sectionBands" JSONB,
    "overallBand" DOUBLE PRECISION,
    "cefrLevel" TEXT,
    "antiCheatCount" INTEGER NOT NULL DEFAULT 0,
    "mode" "MockAttemptMode" NOT NULL DEFAULT 'practice',
    "deadlineAt" TIMESTAMP(3),
    "annotations" JSONB,
    "flowMode" TEXT,
    "currentSkill" "MockSkill",
    "sectionDeadlines" JSONB,
    "overallDeadlineAt" TIMESTAMP(3),
    "audioPlays" JSONB,
    "submittedSections" JSONB,
    CONSTRAINT "MockAttempt_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "MockAnswer" (
    "id" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "response" TEXT NOT NULL DEFAULT '',
    "audioKey" TEXT,
    "isCorrect" BOOLEAN,
    "score" DOUBLE PRECISION,
    "isGraded" BOOLEAN NOT NULL DEFAULT false,
    "gradedById" TEXT,
    "feedback" TEXT,
    "rubricScores" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MockAnswer_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "MockCheatEvent" (
    "id" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MockCheatEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AssessmentJob" (
    "id" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "program" TEXT NOT NULL,
    "skill" "MockSkill" NOT NULL,
    "inputHash" TEXT NOT NULL,
    "inputSnapshot" JSONB NOT NULL,
    "generation" INTEGER NOT NULL DEFAULT 0,
    "rubricVersion" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "policyMode" "AssessmentPolicyMode" NOT NULL,
    "status" "AssessmentJobStatus" NOT NULL DEFAULT 'PENDING',
    "version" INTEGER NOT NULL DEFAULT 1,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "leaseToken" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "retryAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "failureCode" TEXT,
    "selectedEvaluationId" TEXT,
    "aiScore" DOUBLE PRECISION,
    "teacherScore" DOUBLE PRECISION,
    "finalScore" DOUBLE PRECISION,
    "finalScoreSource" "AssessmentScoreSource",
    "confidence" DOUBLE PRECISION,
    "finalResult" JSONB,
    "approvedFeedback" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AssessmentJob_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AssessmentEvaluation" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "inputHash" TEXT NOT NULL,
    "status" "AssessmentCallStatus" NOT NULL DEFAULT 'STARTED',
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "result" JSONB,
    "confidence" DOUBLE PRECISION,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "latencyMs" INTEGER,
    "failureCode" TEXT,
    "uncertain" BOOLEAN NOT NULL DEFAULT false,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "AssessmentEvaluation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "SpeechTranscript" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "audioHash" TEXT NOT NULL,
    "status" "AssessmentCallStatus" NOT NULL DEFAULT 'STARTED',
    "attemptNumber" INTEGER NOT NULL DEFAULT 1,
    "text" TEXT,
    "segments" JSONB,
    "confidence" DOUBLE PRECISION,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "durationMs" INTEGER,
    "pronunciationEvidence" TEXT NOT NULL DEFAULT 'UNAVAILABLE',
    "failureCode" TEXT,
    "uncertain" BOOLEAN NOT NULL DEFAULT false,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "SpeechTranscript_pkey" PRIMARY KEY ("id")
);

-- 3. Indexes (all IF NOT EXISTS)
CREATE UNIQUE INDEX IF NOT EXISTS "User_phone_key" ON "User"("phone");
CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key" ON "User"("email");
CREATE UNIQUE INDEX IF NOT EXISTS "User_telegramChatId_key" ON "User"("telegramChatId");
CREATE INDEX IF NOT EXISTS "User_role_idx" ON "User"("role");

CREATE UNIQUE INDEX IF NOT EXISTS "TelegramLinkToken_tokenHash_key" ON "TelegramLinkToken"("tokenHash");
CREATE INDEX IF NOT EXISTS "TelegramLinkToken_userId_idx" ON "TelegramLinkToken"("userId");

CREATE UNIQUE INDEX IF NOT EXISTS "RefreshToken_tokenHash_key" ON "RefreshToken"("tokenHash");
CREATE INDEX IF NOT EXISTS "RefreshToken_userId_idx" ON "RefreshToken"("userId");
CREATE INDEX IF NOT EXISTS "RefreshToken_familyId_idx" ON "RefreshToken"("familyId");

CREATE UNIQUE INDEX IF NOT EXISTS "DesktopAuthCode_codeHash_key" ON "DesktopAuthCode"("codeHash");
CREATE INDEX IF NOT EXISTS "DesktopAuthCode_userId_idx" ON "DesktopAuthCode"("userId");
CREATE INDEX IF NOT EXISTS "DesktopAuthCode_expiresAt_idx" ON "DesktopAuthCode"("expiresAt");

CREATE UNIQUE INDEX IF NOT EXISTS "StudentProfile_linkCode_key" ON "StudentProfile"("linkCode");
CREATE INDEX IF NOT EXISTS "StudentProfile_groupId_idx" ON "StudentProfile"("groupId");

CREATE INDEX IF NOT EXISTS "MonthlyPointsArchive_year_month_idx" ON "MonthlyPointsArchive"("year", "month");
CREATE UNIQUE INDEX IF NOT EXISTS "MonthlyPointsArchive_studentId_year_month_key" ON "MonthlyPointsArchive"("studentId", "year", "month");

CREATE INDEX IF NOT EXISTS "Attendance_groupId_date_idx" ON "Attendance"("groupId", "date");
CREATE UNIQUE INDEX IF NOT EXISTS "Attendance_studentId_groupId_date_key" ON "Attendance"("studentId", "groupId", "date");

CREATE INDEX IF NOT EXISTS "Payment_year_month_idx" ON "Payment"("year", "month");
CREATE UNIQUE INDEX IF NOT EXISTS "Payment_studentId_month_year_key" ON "Payment"("studentId", "month", "year");

CREATE INDEX IF NOT EXISTS "PointsLog_studentId_createdAt_idx" ON "PointsLog"("studentId", "createdAt");

CREATE INDEX IF NOT EXISTS "Question_testId_section_idx" ON "Question"("testId", "section");
CREATE INDEX IF NOT EXISTS "TestAttempt_studentId_idx" ON "TestAttempt"("studentId");
CREATE INDEX IF NOT EXISTS "TestAttempt_status_idx" ON "TestAttempt"("status");
CREATE INDEX IF NOT EXISTS "AntiCheatEvent_attemptId_idx" ON "AntiCheatEvent"("attemptId");
CREATE UNIQUE INDEX IF NOT EXISTS "Answer_attemptId_questionId_key" ON "Answer"("attemptId", "questionId");

CREATE UNIQUE INDEX IF NOT EXISTS "VideoPurchase_userId_videoId_key" ON "VideoPurchase"("userId", "videoId");
CREATE INDEX IF NOT EXISTS "Article_category_idx" ON "Article"("category");
CREATE INDEX IF NOT EXISTS "Teacher_isActive_sortOrder_idx" ON "Teacher"("isActive", "sortOrder");
CREATE INDEX IF NOT EXISTS "GalleryImage_isActive_sortOrder_idx" ON "GalleryImage"("isActive", "sortOrder");
CREATE INDEX IF NOT EXISTS "Notification_userId_read_idx" ON "Notification"("userId", "read");
CREATE INDEX IF NOT EXISTS "AuditLog_entity_createdAt_idx" ON "AuditLog"("entity", "createdAt");
CREATE INDEX IF NOT EXISTS "AuditLog_userId_idx" ON "AuditLog"("userId");

CREATE INDEX IF NOT EXISTS "MockExam_type_idx" ON "MockExam"("type");
CREATE UNIQUE INDEX IF NOT EXISTS "MockExamImport_createdById_packageId_revision_key" ON "MockExamImport"("createdById", "packageId", "revision");
CREATE INDEX IF NOT EXISTS "MockExamImport_examId_idx" ON "MockExamImport"("examId");
CREATE UNIQUE INDEX IF NOT EXISTS "MockImportSourceMap_importId_kind_sourceKey_key" ON "MockImportSourceMap"("importId", "kind", "sourceKey");
CREATE INDEX IF NOT EXISTS "MockImportSourceMap_importId_idx" ON "MockImportSourceMap"("importId");
CREATE INDEX IF NOT EXISTS "MockImportReviewIssue_importId_status_idx" ON "MockImportReviewIssue"("importId", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "MockStagedMedia_storageKey_key" ON "MockStagedMedia"("storageKey");
CREATE INDEX IF NOT EXISTS "MockStagedMedia_ownerId_idx" ON "MockStagedMedia"("ownerId");
CREATE INDEX IF NOT EXISTS "MockStagedMedia_expiresAt_idx" ON "MockStagedMedia"("expiresAt");
CREATE INDEX IF NOT EXISTS "MockPurchase_status_idx" ON "MockPurchase"("status");
CREATE UNIQUE INDEX IF NOT EXISTS "MockPurchase_userId_examId_key" ON "MockPurchase"("userId", "examId");
CREATE INDEX IF NOT EXISTS "MockSection_examId_sortOrder_idx" ON "MockSection"("examId", "sortOrder");
CREATE UNIQUE INDEX IF NOT EXISTS "MockSection_examId_skill_key" ON "MockSection"("examId", "skill");
CREATE INDEX IF NOT EXISTS "MockQuestionGroup_sectionId_sortOrder_idx" ON "MockQuestionGroup"("sectionId", "sortOrder");
CREATE INDEX IF NOT EXISTS "MockQuestion_groupId_sortOrder_idx" ON "MockQuestion"("groupId", "sortOrder");
CREATE INDEX IF NOT EXISTS "MockAttempt_studentId_idx" ON "MockAttempt"("studentId");
CREATE INDEX IF NOT EXISTS "MockAttempt_status_idx" ON "MockAttempt"("status");
CREATE INDEX IF NOT EXISTS "MockAttempt_examId_idx" ON "MockAttempt"("examId");
CREATE INDEX IF NOT EXISTS "MockAnswer_attemptId_idx" ON "MockAnswer"("attemptId");
CREATE UNIQUE INDEX IF NOT EXISTS "MockAnswer_attemptId_questionId_key" ON "MockAnswer"("attemptId", "questionId");
CREATE INDEX IF NOT EXISTS "MockCheatEvent_attemptId_idx" ON "MockCheatEvent"("attemptId");

CREATE INDEX IF NOT EXISTS "AssessmentJob_status_retryAt_createdAt_idx" ON "AssessmentJob"("status", "retryAt", "createdAt");
CREATE INDEX IF NOT EXISTS "AssessmentJob_attemptId_skill_createdAt_idx" ON "AssessmentJob"("attemptId", "skill", "createdAt");
CREATE INDEX IF NOT EXISTS "AssessmentJob_studentId_createdAt_idx" ON "AssessmentJob"("studentId", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "AssessmentJob_attemptId_skill_inputHash_generation_key" ON "AssessmentJob"("attemptId", "skill", "inputHash", "generation");
CREATE INDEX IF NOT EXISTS "AssessmentEvaluation_jobId_status_idx" ON "AssessmentEvaluation"("jobId", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "AssessmentEvaluation_jobId_role_attemptNumber_key" ON "AssessmentEvaluation"("jobId", "role", "attemptNumber");
CREATE INDEX IF NOT EXISTS "SpeechTranscript_audioHash_status_idx" ON "SpeechTranscript"("audioHash", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "SpeechTranscript_jobId_questionId_attemptNumber_key" ON "SpeechTranscript"("jobId", "questionId", "attemptNumber");

-- 4. Foreign keys and check constraints (idempotent, guarded by pg_constraint)
DO $$
DECLARE
    ddl TEXT;
    cname TEXT;
BEGIN
    FOR cname, ddl IN VALUES
        ('TelegramLinkToken_userId_fkey', 'ALTER TABLE "TelegramLinkToken" ADD CONSTRAINT "TelegramLinkToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('RefreshToken_userId_fkey', 'ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('DesktopAuthCode_userId_fkey', 'ALTER TABLE "DesktopAuthCode" ADD CONSTRAINT "DesktopAuthCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('StudentProfile_userId_fkey', 'ALTER TABLE "StudentProfile" ADD CONSTRAINT "StudentProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('StudentProfile_groupId_fkey', 'ALTER TABLE "StudentProfile" ADD CONSTRAINT "StudentProfile_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE SET NULL ON UPDATE CASCADE'),
        ('StudentProfile_activeProgram_available', 'ALTER TABLE "StudentProfile" ADD CONSTRAINT "StudentProfile_activeProgram_available" CHECK ("activeProgram" IS NULL OR "activeProgram" = ANY("availablePrograms"))'),
        ('MonthlyPointsArchive_studentId_fkey', 'ALTER TABLE "MonthlyPointsArchive" ADD CONSTRAINT "MonthlyPointsArchive_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "StudentProfile"("userId") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('ParentStudent_parentUserId_fkey', 'ALTER TABLE "ParentStudent" ADD CONSTRAINT "ParentStudent_parentUserId_fkey" FOREIGN KEY ("parentUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('ParentStudent_studentId_fkey', 'ALTER TABLE "ParentStudent" ADD CONSTRAINT "ParentStudent_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "StudentProfile"("userId") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('Group_teacherId_fkey', 'ALTER TABLE "Group" ADD CONSTRAINT "Group_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE'),
        ('Attendance_studentId_fkey', 'ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "StudentProfile"("userId") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('Attendance_groupId_fkey', 'ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('Payment_studentId_fkey', 'ALTER TABLE "Payment" ADD CONSTRAINT "Payment_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "StudentProfile"("userId") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('PointsLog_studentId_fkey', 'ALTER TABLE "PointsLog" ADD CONSTRAINT "PointsLog_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "StudentProfile"("userId") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('Question_testId_fkey', 'ALTER TABLE "Question" ADD CONSTRAINT "Question_testId_fkey" FOREIGN KEY ("testId") REFERENCES "Test"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('TestAttempt_studentId_fkey', 'ALTER TABLE "TestAttempt" ADD CONSTRAINT "TestAttempt_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "StudentProfile"("userId") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('TestAttempt_testId_fkey', 'ALTER TABLE "TestAttempt" ADD CONSTRAINT "TestAttempt_testId_fkey" FOREIGN KEY ("testId") REFERENCES "Test"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('AntiCheatEvent_attemptId_fkey', 'ALTER TABLE "AntiCheatEvent" ADD CONSTRAINT "AntiCheatEvent_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "TestAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('Answer_attemptId_fkey', 'ALTER TABLE "Answer" ADD CONSTRAINT "Answer_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "TestAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('Answer_questionId_fkey', 'ALTER TABLE "Answer" ADD CONSTRAINT "Answer_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "Question"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('VideoPurchase_userId_fkey', 'ALTER TABLE "VideoPurchase" ADD CONSTRAINT "VideoPurchase_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('VideoPurchase_videoId_fkey', 'ALTER TABLE "VideoPurchase" ADD CONSTRAINT "VideoPurchase_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "VideoLesson"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('Article_authorId_fkey', 'ALTER TABLE "Article" ADD CONSTRAINT "Article_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE'),
        ('Notification_userId_fkey', 'ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('MockExamImport_examId_fkey', 'ALTER TABLE "MockExamImport" ADD CONSTRAINT "MockExamImport_examId_fkey" FOREIGN KEY ("examId") REFERENCES "MockExam"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('MockImportSourceMap_importId_fkey', 'ALTER TABLE "MockImportSourceMap" ADD CONSTRAINT "MockImportSourceMap_importId_fkey" FOREIGN KEY ("importId") REFERENCES "MockExamImport"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('MockImportReviewIssue_importId_fkey', 'ALTER TABLE "MockImportReviewIssue" ADD CONSTRAINT "MockImportReviewIssue_importId_fkey" FOREIGN KEY ("importId") REFERENCES "MockExamImport"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('MockPurchase_userId_fkey', 'ALTER TABLE "MockPurchase" ADD CONSTRAINT "MockPurchase_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('MockPurchase_examId_fkey', 'ALTER TABLE "MockPurchase" ADD CONSTRAINT "MockPurchase_examId_fkey" FOREIGN KEY ("examId") REFERENCES "MockExam"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('MockSection_examId_fkey', 'ALTER TABLE "MockSection" ADD CONSTRAINT "MockSection_examId_fkey" FOREIGN KEY ("examId") REFERENCES "MockExam"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('MockQuestionGroup_sectionId_fkey', 'ALTER TABLE "MockQuestionGroup" ADD CONSTRAINT "MockQuestionGroup_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "MockSection"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('MockQuestion_groupId_fkey', 'ALTER TABLE "MockQuestion" ADD CONSTRAINT "MockQuestion_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "MockQuestionGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('MockAttempt_examId_fkey', 'ALTER TABLE "MockAttempt" ADD CONSTRAINT "MockAttempt_examId_fkey" FOREIGN KEY ("examId") REFERENCES "MockExam"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('MockAttempt_studentId_fkey', 'ALTER TABLE "MockAttempt" ADD CONSTRAINT "MockAttempt_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "StudentProfile"("userId") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('MockAnswer_attemptId_fkey', 'ALTER TABLE "MockAnswer" ADD CONSTRAINT "MockAnswer_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "MockAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('MockAnswer_questionId_fkey', 'ALTER TABLE "MockAnswer" ADD CONSTRAINT "MockAnswer_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "MockQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('MockCheatEvent_attemptId_fkey', 'ALTER TABLE "MockCheatEvent" ADD CONSTRAINT "MockCheatEvent_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "MockAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('AssessmentJob_attemptId_fkey', 'ALTER TABLE "AssessmentJob" ADD CONSTRAINT "AssessmentJob_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "MockAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('AssessmentJob_studentId_fkey', 'ALTER TABLE "AssessmentJob" ADD CONSTRAINT "AssessmentJob_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "StudentProfile"("userId") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('AssessmentEvaluation_jobId_fkey', 'ALTER TABLE "AssessmentEvaluation" ADD CONSTRAINT "AssessmentEvaluation_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "AssessmentJob"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
        ('SpeechTranscript_jobId_fkey', 'ALTER TABLE "SpeechTranscript" ADD CONSTRAINT "SpeechTranscript_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "AssessmentJob"("id") ON DELETE CASCADE ON UPDATE CASCADE')
    LOOP
        IF NOT EXISTS (
            SELECT 1
            FROM pg_constraint c
            JOIN pg_namespace n ON n.oid = c.connamespace
            WHERE c.conname = cname AND n.nspname = current_schema()
        ) THEN
            EXECUTE ddl;
        END IF;
    END LOOP;
END $$;
