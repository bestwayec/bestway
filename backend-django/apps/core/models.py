"""Vocabulary and Spaced Repetition (SRS) models."""
import datetime
import uuid
from django.db import models
from apps.legacy_schema.models import Group, MockAttempt, MockExam, User


def uuid4_str() -> str:
    return str(uuid.uuid4())


class VocabularyLevel(models.TextChoices):
    A1 = "A1", "A1"
    A2 = "A2", "A2"
    B1 = "B1", "B1"
    B2 = "B2", "B2"
    C1 = "C1", "C1"
    C2 = "C2", "C2"
    ACADEMIC = "ACADEMIC", "Academic"
    IELTS = "IELTS", "IELTS"
    MULTILEVEL = "MULTILEVEL", "Multilevel"
    SAT = "SAT", "SAT"


class VocabularyExamTrack(models.TextChoices):
    GENERAL = "general", "General"
    IELTS = "ielts", "IELTS"
    MULTILEVEL = "multilevel", "Multilevel"
    SAT = "sat", "Digital SAT"


class VocabularyActivityMode(models.TextChoices):
    ANY = "any", "Any Mode"
    QUIZ = "quiz", "Vocabulary Quiz"
    RUNNER = "runner", "Subway Vocab Runner"
    SRS = "srs", "Flashcards / SRS"


class QuizMode(models.TextChoices):
    MIXED = "mixed", "Mixed (Aralash)"
    ENG_UZB = "eng_uzb", "English -> Uzbek"
    UZB_ENG = "uzb_eng", "Uzbek -> English"
    SPELLING = "spelling", "Spelling (Yozish)"
    LISTEN_CHOOSE = "listen_choose", "Listen and choose (Eshitib tanlash)"
    LISTEN_TYPE = "listen_type", "Listen and type (Eshitib yozish)"
    FILL_BLANK = "fill_blank", "Fill in the blank (Gapni to'ldirish)"
    CONTEXT_MEANING = "context_meaning", "Meaning in context (Gapdagi ma'no)"
    SYNONYM = "synonym", "Synonym (Sinonim)"
    SMART_MIX = "smart_mix", "All available types (Aralash 3.0)"


class VocabularySet(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    title = models.CharField(max_length=255)
    description = models.TextField(null=True, blank=True)
    group = models.ForeignKey(
        Group,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        db_constraint=False,
        related_name="vocabulary_sets",
    )
    created_by = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        db_constraint=False,
        related_name="created_vocabulary_sets",
    )
    level = models.CharField(
        max_length=20,
        choices=VocabularyLevel.choices,
        default=VocabularyLevel.B1,
    )
    exam_track = models.CharField(
        max_length=20,
        choices=VocabularyExamTrack.choices,
        default=VocabularyExamTrack.GENERAL,
        db_index=True,
    )
    is_public = models.BooleanField(default=True)
    revision = models.PositiveIntegerField(default=1)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "VocabularySet"
        ordering = ["-created_at"]

    def __str__(self):
        return self.title


class VocabularyWord(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    set = models.ForeignKey(
        VocabularySet,
        on_delete=models.CASCADE,
        related_name="words",
    )
    english = models.CharField(max_length=255)
    uzbek = models.CharField(max_length=255)
    context_sentence = models.TextField(null=True, blank=True)
    part_of_speech = models.CharField(max_length=50, null=True, blank=True)
    definition = models.TextField(blank=True, default="")
    synonyms = models.JSONField(default=list, blank=True)
    collocations = models.JSONField(default=list, blank=True)
    level = models.CharField(max_length=20, choices=VocabularyLevel.choices, blank=True, default="")
    pronunciation = models.CharField(max_length=255, blank=True, default="")
    audio_url = models.URLField(max_length=500, blank=True, default="")
    is_archived = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "VocabularyWord"
        ordering = ["english", "id"]

    def __str__(self):
        return f"{self.english} - {self.uzbek}"


class VocabularyAttempt(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    student = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        db_constraint=False,
        related_name="vocabulary_attempts",
    )
    set = models.ForeignKey(
        VocabularySet,
        on_delete=models.CASCADE,
        related_name="attempts",
    )
    score = models.IntegerField(default=0)
    total_words = models.IntegerField(default=0)
    percentage = models.FloatField(default=0.0)
    points_awarded = models.IntegerField(default=0)
    mode = models.CharField(
        max_length=20,
        choices=QuizMode.choices,
        default=QuizMode.MIXED,
    )
    wrong_answers = models.JSONField(default=list, blank=True)
    completed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "VocabularyAttempt"
        ordering = ["-completed_at"]

    def __str__(self):
        return f"{self.student_id} - {self.set_id} ({self.score}/{self.total_words})"


class UserWeakWord(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    student = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        db_constraint=False,
        related_name="weak_words",
    )
    word = models.ForeignKey(
        VocabularyWord,
        on_delete=models.CASCADE,
        related_name="weak_instances",
    )
    mistake_count = models.IntegerField(default=1)
    correct_streak = models.IntegerField(default=0)
    is_mastered = models.BooleanField(default=False)
    last_reviewed = models.DateTimeField(auto_now=True)
    next_review_at = models.DateTimeField(null=True, blank=True)
    review_count = models.PositiveIntegerField(default=0)
    interval_days = models.PositiveIntegerField(default=0)
    ease_factor = models.FloatField(default=2.5)
    lapses = models.PositiveIntegerField(default=0)

    class Meta:
        db_table = "UserWeakWord"
        unique_together = ("student", "word")
        ordering = ["-mistake_count", "-last_reviewed"]
        indexes = [
            models.Index(fields=["student", "next_review_at"], name="user_weak_word_due_idx"),
        ]

    def __str__(self):
        return f"{self.student_id} - {self.word_id} (mistakes: {self.mistake_count})"


class VocabularyReviewEvent(models.Model):
    review = models.ForeignKey(UserWeakWord, on_delete=models.CASCADE)
    reviewed_at = models.DateTimeField()
    next_review_at = models.DateTimeField()
    correct = models.BooleanField()
    interval_days = models.PositiveIntegerField()
    mastered = models.BooleanField()
    rating = models.CharField(max_length=16, blank=True, default="")
    ease_factor = models.FloatField(default=2.5)

    class Meta:
        indexes = [models.Index(fields=["review", "-reviewed_at"], name="vocab_review_event_history")]


class ParentTelegramLink(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    student = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        db_constraint=False,
        related_name="parent_links",
    )
    invite_code = models.CharField(max_length=32, unique=True, db_index=True)
    parent_chat_id = models.CharField(max_length=64, null=True, blank=True, db_index=True)
    parent_name = models.CharField(max_length=255, null=True, blank=True)
    parent_phone = models.CharField(max_length=64, null=True, blank=True)
    is_active = models.BooleanField(default=True)
    linked_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "ParentTelegramLink"
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.student_id} -> {self.parent_chat_id or 'NOT_LINKED'} ({self.invite_code})"


class BattleStatus(models.TextChoices):
    WAITING = "WAITING", "Waiting for players"
    QUESTION = "QUESTION", "Question active"
    LEADERBOARD = "LEADERBOARD", "Leaderboard review"
    FINISHED = "FINISHED", "Battle finished"


class VocabBattleSession(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    pin = models.CharField(max_length=10, unique=True, db_index=True)
    set = models.ForeignKey(
        VocabularySet,
        on_delete=models.CASCADE,
        related_name="battle_sessions",
    )
    host = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        db_constraint=False,
        related_name="hosted_battles",
    )
    status = models.CharField(
        max_length=20,
        choices=BattleStatus.choices,
        default=BattleStatus.WAITING,
    )
    current_question_index = models.IntegerField(default=0)
    questions = models.JSONField(default=list, blank=True)
    participants = models.JSONField(default=dict, blank=True)
    # Podium recorded once when the battle ends: [{rank, studentId, name, score, pointsAwarded}].
    # None = not awarded (a battle finished by an older build never recorded one).
    winners = models.JSONField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "VocabBattleSession"
        ordering = ["-created_at"]

    def __str__(self):
        return f"Battle {self.pin} ({self.status}) - {self.set.title}"


class BattleViolationType(models.TextChoices):
    FULLSCREEN_EXIT = "fullscreen_exit", "Exited fullscreen"
    TAB_SWITCH = "tab_switch", "Switched browser tab"
    WINDOW_BLUR = "window_blur", "Left battle window"
    COPY_ATTEMPT = "copy_attempt", "Attempted copy/cut"
    CONTEXT_MENU = "context_menu", "Opened context menu"
    DEVTOOLS_SHORTCUT = "devtools_shortcut", "Pressed DevTools shortcut"


class VocabBattleViolation(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    session = models.ForeignKey(
        VocabBattleSession,
        on_delete=models.CASCADE,
        related_name="violation_logs",
    )
    student_id = models.CharField(max_length=255, db_index=True)
    student_name = models.CharField(max_length=255, default="")
    event_type = models.CharField(
        max_length=40,
        choices=BattleViolationType.choices,
        db_index=True,
    )
    question_index = models.IntegerField(default=0)
    detail = models.CharField(max_length=300, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        db_table = "VocabBattleViolation"
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["session", "-created_at"], name="idx_battle_viol_sess_time"),
            models.Index(fields=["session", "student_id", "event_type"], name="idx_battle_viol_dedupe"),
        ]

    def __str__(self):
        return f"Violation {self.event_type} by {self.student_name or self.student_id} in {self.session_id}"


# ============================================================================
# UNIFIED LMS & BAMBOOZLE ARENA MODELS
# ============================================================================

class Course(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    title = models.CharField(max_length=255)
    description = models.TextField(blank=True, default="")
    thumbnail_url = models.CharField(max_length=500, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "Course"
        ordering = ["title"]

    def __str__(self):
        return self.title


class Lesson(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    course = models.ForeignKey(
        Course,
        on_delete=models.CASCADE,
        related_name="lessons",
    )
    title = models.CharField(max_length=255)
    description = models.TextField(blank=True, default="")
    video_file = models.CharField(max_length=500, blank=True, default="")
    video_url = models.CharField(max_length=500, blank=True, default="")
    hls_playlist_url = models.CharField(max_length=500, blank=True, default="")
    duration = models.IntegerField(default=0)  # in seconds
    xp_reward = models.IntegerField(default=50)
    order_index = models.IntegerField(default=1)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "Lesson"
        ordering = ["order_index", "created_at"]

    def __str__(self):
        return f"{self.course.title} - {self.title}"


class QuizDeck(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    title = models.CharField(max_length=255)
    category = models.CharField(max_length=100, default="General")
    is_lesson_tied = models.BooleanField(default=False)
    lesson = models.ForeignKey(
        Lesson,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="quiz_decks",
    )
    created_by = models.ForeignKey(
        User,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        db_constraint=False,
        related_name="created_quiz_decks",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "QuizDeck"
        ordering = ["-created_at"]

    def __str__(self):
        return self.title


class CardType(models.TextChoices):
    QUESTION = "question", "Oddiy Savol"
    SWAP = "swap", "Ballarni Almashtirish (Swap)"
    STEAL = "steal", "Ball O'g'irlash (Steal)"
    DOUBLE = "double", "2x Ball (Double)"
    BOMB = "bomb", "Tuzoq / Bomba (Bomb)"


class QuizCard(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    quiz_deck = models.ForeignKey(
        QuizDeck,
        on_delete=models.CASCADE,
        related_name="cards",
    )
    question_text = models.TextField()
    points = models.IntegerField(default=10)  # 10, 15, 20
    options = models.JSONField(default=list, blank=True)
    correct_answer = models.CharField(max_length=255, blank=True, default="")
    card_type = models.CharField(
        max_length=20,
        choices=CardType.choices,
        default=CardType.QUESTION,
    )
    order_index = models.IntegerField(default=1)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "QuizCard"
        ordering = ["order_index", "id"]

    def __str__(self):
        return f"{self.quiz_deck.title} - Card #{self.order_index} ({self.card_type})"


class UserLessonProgress(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    user = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        db_constraint=False,
        related_name="lesson_progress",
    )
    lesson = models.ForeignKey(
        Lesson,
        on_delete=models.CASCADE,
        related_name="user_progress",
    )
    is_completed = models.BooleanField(default=False)
    watched_seconds = models.IntegerField(default=0)
    max_watched_seconds = models.IntegerField(default=0)
    earned_xp = models.IntegerField(default=0)
    completed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "UserLessonProgress"
        unique_together = [("user", "lesson")]
        ordering = ["-updated_at"]

    def __str__(self):
        status = "COMPLETED" if self.is_completed else f"{self.watched_seconds}s"
        return f"{self.user_id} - {self.lesson.title} ({status})"


# ============================================================================
# TEACHER WORKSPACE: COHORTS & HOMEWORK ASSIGNMENTS
# ============================================================================

class ClassroomArchive(models.Model):
    group = models.OneToOneField(Group, primary_key=True, on_delete=models.CASCADE, db_constraint=False)
    archived_at = models.DateTimeField(auto_now_add=True)


class ClassroomEnrollment(models.Model):
    group = models.ForeignKey(Group, on_delete=models.DO_NOTHING, db_constraint=False)
    student = models.ForeignKey(User, on_delete=models.CASCADE, db_constraint=False)
    started_at = models.DateTimeField(null=True, blank=True)
    ended_at = models.DateTimeField(null=True, blank=True)
    source = models.CharField(max_length=20, default="staff")

    class Meta:
        indexes = [models.Index(fields=["group", "student", "ended_at"], name="classroom_enroll_history")]
        constraints = [
            models.UniqueConstraint(
                fields=["student", "group"], condition=models.Q(ended_at__isnull=True), name="unique_open_classroom_group",
            ),
        ]


class ClassroomInvitation(models.Model):
    group = models.OneToOneField(Group, on_delete=models.CASCADE, db_constraint=False)
    code_hash = models.CharField(max_length=64, unique=True)
    version = models.PositiveIntegerField(default=1)
    expires_at = models.DateTimeField()
    max_uses = models.PositiveIntegerField(null=True, blank=True)
    uses = models.PositiveIntegerField(default=0)
    requires_approval = models.BooleanField(default=False)
    revoked_at = models.DateTimeField(null=True, blank=True)


class ClassroomJoinRequest(models.Model):
    invitation = models.ForeignKey(ClassroomInvitation, on_delete=models.CASCADE)
    student = models.ForeignKey(User, on_delete=models.CASCADE, db_constraint=False)
    invitation_version = models.PositiveIntegerField()
    status = models.CharField(max_length=10, default="pending")
    source = models.CharField(max_length=20)
    requested_at = models.DateTimeField(auto_now_add=True)
    decided_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["invitation", "student", "invitation_version"], name="unique_classroom_join_request",
            ),
        ]


class PracticeResultShare(models.Model):
    attempt = models.ForeignKey(MockAttempt, on_delete=models.CASCADE, db_constraint=False)
    teacher = models.ForeignKey(User, on_delete=models.CASCADE, db_constraint=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["attempt", "teacher"], name="unique_practice_result_share"),
        ]


class Cohort(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    classroom = models.OneToOneField(
        Group, null=True, blank=True, on_delete=models.PROTECT, db_constraint=False,
        related_name="homework_cohort",
    )
    teacher = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        db_constraint=False,
        related_name="teacher_cohorts",
    )
    name = models.CharField(max_length=255)
    invite_code = models.CharField(max_length=16, unique=True, db_index=True)
    description = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "Cohort"
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.name} ({self.invite_code})"


class CohortMembership(models.Model):
    STATUS_CHOICES = [
        ("active", "Active"),
        ("archived", "Archived"),
    ]
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    cohort = models.ForeignKey(
        Cohort,
        on_delete=models.CASCADE,
        related_name="memberships",
    )
    student = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        db_constraint=False,
        related_name="cohort_memberships",
    )
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default="active")
    joined_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "CohortMembership"
        unique_together = [("cohort", "student")]
        ordering = ["-joined_at"]

    def __str__(self):
        return f"{self.student_id} in {self.cohort.name} ({self.status})"


class HomeworkAssignment(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    cohort = models.ForeignKey(
        Cohort,
        on_delete=models.CASCADE,
        related_name="assignments",
    )
    title = models.CharField(max_length=255)
    lesson = models.ForeignKey(
        Lesson,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="homework_assignments",
    )
    exam = models.ForeignKey(
        MockExam,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        db_constraint=False,
        related_name="homework_assignments",
    )
    vocabulary_set = models.ForeignKey(
        VocabularySet, null=True, blank=True, on_delete=models.PROTECT,
        related_name="homework_assignments",
    )
    vocabulary_revision = models.JSONField(null=True, blank=True)
    # Question type the teacher chose for vocabulary homework (None = the learner picks).
    vocabulary_mode = models.CharField(max_length=20, choices=QuizMode.choices, null=True, blank=True)
    # Activity format the teacher chose for vocabulary homework (runner / quiz / srs / any).
    vocabulary_activity = models.CharField(
        max_length=20,
        choices=VocabularyActivityMode.choices,
        default=VocabularyActivityMode.ANY,
    )
    participant_ids = models.JSONField(null=True, blank=True)
    deadline = models.DateTimeField()
    # Exam timing policy (BESTWAY 5.1). "individual": each student receives the exam's own
    # duration after starting; the deadline only closes new starts (pre-5.1 behaviour).
    # "fixed_close": every attempt also ends at the common deadline (supervised classroom exam).
    timing_policy = models.CharField(max_length=20, default="individual")
    opens_at = models.DateTimeField(null=True, blank=True)
    min_pass_percent = models.IntegerField(default=80)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "HomeworkAssignment"
        ordering = ["-deadline", "-created_at"]

    def __str__(self):
        return f"{self.cohort.name} - {self.title}"


class HomeworkSubmission(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    assignment = models.ForeignKey(
        HomeworkAssignment,
        on_delete=models.CASCADE,
        related_name="submissions",
    )
    student = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        db_constraint=False,
        related_name="homework_submissions",
    )
    score_percent = models.IntegerField(default=0)
    is_passed = models.BooleanField(default=False)
    completed_at = models.DateTimeField(auto_now_add=True)
    # graded | awaiting_result (exam attempt still being graded) | awaiting_review (teacher must grade)
    status = models.CharField(max_length=20, default="graded")
    # exam_attempt | teacher | student | legacy_self_reported (rows written before the score became server-side)
    source = models.CharField(max_length=30, default="legacy_self_reported")
    attempt_id = models.CharField(max_length=255, null=True, blank=True)
    graded_by_id = models.CharField(max_length=255, null=True, blank=True)
    graded_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "HomeworkSubmission"
        unique_together = [("assignment", "student")]
        ordering = ["-completed_at"]

    def __str__(self):
        status = "PASSED" if self.is_passed else "FAILED"
        return f"{self.student_id} - {self.assignment.title}: {self.score_percent}% ({status})"


class VocabularyPracticeSession(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    student = models.ForeignKey(User, on_delete=models.CASCADE, db_constraint=False)
    vocabulary_set = models.ForeignKey(VocabularySet, on_delete=models.CASCADE)
    mode = models.CharField(max_length=20, choices=QuizMode.choices)
    questions = models.JSONField()
    expires_at = models.DateTimeField()
    legacy = models.BooleanField(default=False)
    result = models.JSONField(null=True, blank=True)

    class Meta:
        indexes = [
            models.Index(fields=["student", "vocabulary_set", "mode", "legacy", "expires_at"],
                         name="vocab_practice_lookup"),
        ]


class VocabularyFlashcardProgress(models.Model):
    assignment = models.ForeignKey(HomeworkAssignment, on_delete=models.CASCADE)
    student = models.ForeignKey(User, on_delete=models.CASCADE, db_constraint=False)
    familiarity = models.JSONField(default=dict)
    word_order = models.JSONField(default=list)
    last_word_id = models.CharField(max_length=255, blank=True, default="")
    last_studied_at = models.DateTimeField(auto_now=True)
    sync_revision = models.PositiveBigIntegerField(default=0)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["assignment", "student"], name="unique_vocabulary_flashcard_progress"),
        ]


class VocabularyFlashcardReceipt(models.Model):
    progress = models.ForeignKey(VocabularyFlashcardProgress, on_delete=models.CASCADE)
    op_id = models.CharField(max_length=100)
    fingerprint = models.CharField(max_length=64)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["progress", "op_id"], name="unique_vocabulary_flashcard_receipt"),
        ]


class VocabularyHomeworkSession(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    assignment = models.ForeignKey(HomeworkAssignment, on_delete=models.CASCADE)
    student = models.ForeignKey(User, on_delete=models.CASCADE, db_constraint=False)
    questions = models.JSONField()
    mode = models.CharField(max_length=20, choices=QuizMode.choices)
    result = models.JSONField(null=True, blank=True)
    violations = models.JSONField(default=list, blank=True)

    class Meta:
        db_table = "VocabularyHomeworkSession"
        constraints = [
            models.UniqueConstraint(fields=("assignment", "student"), name="unique_vocabulary_homework_session"),
        ]


class PlacementTestResult(models.Model):
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    student = models.ForeignKey(
        User,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        db_constraint=False,
        related_name="placement_results",
    )
    guest_session_id = models.CharField(max_length=255, db_index=True)
    result_token = models.CharField(max_length=255, unique=True, db_index=True)
    cefr_level = models.CharField(max_length=10)
    cefr_label = models.CharField(max_length=100)
    estimated_ielts_band = models.CharField(max_length=50)
    score = models.IntegerField(default=0)
    total_questions = models.IntegerField(default=20)
    score_percent = models.IntegerField(default=0)
    weak_topics = models.JSONField(default=list)
    analysis = models.TextField(default="", blank=True)
    answers = models.JSONField(default=dict)
    is_claimed = models.BooleanField(default=False)
    claimed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "PlacementTestResult"
        ordering = ["-created_at"]

    def __str__(self):
        status = "CLAIMED" if self.is_claimed else "GUEST"
        return f"Placement {self.result_token[:8]} - {self.cefr_level} ({self.score}/{self.total_questions}) [{status}]"


# =============================================================================
# Computer-Delivered (CD) Exam Models (100% Dynamic, PostgreSQL Driven)
# =============================================================================

class Exam(models.Model):
    """Dynamic Computer-Delivered Exam definition for CEFR Multi-Level & IELTS."""
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    title = models.CharField(max_length=255)
    code = models.CharField(max_length=100, unique=True, db_index=True, help_text="Unique exam identifier e.g. MOCK-RECORD-01")
    exam_type = models.CharField(
        max_length=50,
        default="CEFR_MULTILEVEL",
        choices=[
            ("CEFR_MULTILEVEL", "CEFR Multi-Level"),
            ("IELTS_ACADEMIC", "IELTS Academic"),
            ("IELTS_GENERAL", "IELTS General Training"),
        ],
    )
    duration_minutes = models.IntegerField(default=150, help_text="Total exam duration in minutes")
    is_cd_format = models.BooleanField(default=True, help_text="Computer-Delivered IELTS/Multi-Level split UI")
    is_published = models.BooleanField(default=True)
    description = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "cd_exams"
        ordering = ["code"]
        verbose_name = "CD Exam"
        verbose_name_plural = "CD Exams"

    def __str__(self):
        return f"{self.code} - {self.title}"


CDExam = Exam


class Section(models.Model):
    """Exam section (Listening, Reading, Writing, Speaking)."""
    SECTION_TYPES = [
        ("listening", "Listening"),
        ("reading", "Reading"),
        ("writing", "Writing"),
        ("speaking", "Speaking"),
    ]

    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    exam = models.ForeignKey(Exam, on_delete=models.CASCADE, related_name="sections")
    section_type = models.CharField(max_length=30, choices=SECTION_TYPES)
    title = models.CharField(max_length=255)
    time_limit = models.IntegerField(default=35, help_text="Time limit for this section in minutes")
    order = models.IntegerField(default=0)
    instructions = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "cd_sections"
        ordering = ["exam", "order"]
        verbose_name = "CD Section"
        verbose_name_plural = "CD Sections"

    def __str__(self):
        return f"{self.exam.code} - {self.title} ({self.get_section_type_display()})"


CDSection = Section


class QuestionGroup(models.Model):
    """Passage or Question Group (split-screen context pane)."""
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    section = models.ForeignKey(Section, on_delete=models.CASCADE, related_name="groups")
    title = models.CharField(max_length=255, blank=True, default="")
    part_number = models.IntegerField(default=1)
    sort_order = models.IntegerField(default=0)
    audio_url = models.CharField(max_length=500, blank=True, default="", help_text="Path to audio file e.g. /media/multilevel/assets/...")
    media_image = models.CharField(max_length=500, blank=True, default="", help_text="Path to image file e.g. /media/exams/record_mock_1/...")
    passage_html = models.TextField(blank=True, default="", help_text="Full passage or reading text with paragraphs / gap templates")
    instructions = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "cd_question_groups"
        ordering = ["section", "sort_order", "part_number"]
        verbose_name = "CD Question Group / Passage"
        verbose_name_plural = "CD Question Groups / Passages"

    def __str__(self):
        return f"{self.section.exam.code} {self.section.section_type.title()} Part {self.part_number}: {self.title or 'Untitled'}"


Passage = QuestionGroup
CDQuestionGroup = QuestionGroup


class Question(models.Model):
    """Individual Question item with prompt, payload and scoring parameters."""
    QUESTION_TYPES = [
        ("single_choice", "Multiple Choice (Single Option A/B/C/D)"),
        ("in_text_blank", "In-text Blank / Gap Fill"),
        ("speaker_matching", "Speaker Matching Dropdown"),
        ("map_labeling", "Map / Diagram Labeling"),
        ("matching_statements", "Matching Statements / Paragraphs"),
        ("matching_headings", "Matching Headings"),
        ("true_false_ng", "True / False / Not Given"),
        ("summary_completion", "Summary Note Completion"),
        ("essay", "Writing Essay (Task 1 / Task 2)"),
        ("speaking_prompt", "Speaking Prompt / Cue Card"),
    ]

    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    group = models.ForeignKey(QuestionGroup, on_delete=models.CASCADE, related_name="questions")
    order = models.IntegerField(default=1, help_text="1-based question number across section (e.g. 1 to 35)")
    question_type = models.CharField(max_length=50, choices=QUESTION_TYPES)
    prompt = models.TextField(blank=True, default="")
    points = models.FloatField(default=1.0)
    word_limit = models.IntegerField(null=True, blank=True, help_text="Maximum word limit (e.g. 1 for ONE WORD ONLY)")
    payload_json = models.JSONField(default=dict, blank=True, help_text="Options array, map pins, timing, or guidance")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "cd_questions"
        ordering = ["group", "order"]
        verbose_name = "CD Question"
        verbose_name_plural = "CD Questions"

    def __str__(self):
        return f"Q{self.order} [{self.get_question_type_display()}]: {self.prompt[:40] if self.prompt else self.id}"


CDQuestion = Question


class AnswerKey(models.Model):
    """Official answer key and scoring criteria for a Question."""
    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    question = models.OneToOneField(Question, on_delete=models.CASCADE, related_name="answer_key")
    valid_answers_list = models.JSONField(default=list, help_text="List of acceptable answer strings e.g. ['C']")
    case_sensitive = models.BooleanField(default=False, help_text="Whether letter case matters")
    explanation = models.TextField(blank=True, default="", help_text="Pedagogical explanation or rubric notes")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "cd_answer_keys"
        verbose_name = "CD Answer Key"
        verbose_name_plural = "CD Answer Keys"

    def __str__(self):
        return f"Key for Q{self.question.order}: {self.valid_answers_list}"


CDAnswerKey = AnswerKey


class SubmissionHandoff(models.Model):
    """Outbox row written in the same transaction as a mock hand-in.

    Finish answers as soon as the deterministic score is stored. Building the
    assessment snapshots (which reads every speaking recording to hash it), creating
    the AI/teacher jobs and the notifications run afterwards from this row, once:
    `done_at` is set in the same transaction as that work. A row left pending (the
    web process died after the response) is picked up by the assessment worker.
    """

    attempt_id = models.CharField(primary_key=True, max_length=255)
    skills = models.JSONField(null=True, blank=True)
    created_at = models.DateTimeField()
    done_at = models.DateTimeField(null=True, blank=True, db_index=True)
    tries = models.IntegerField(default=0)
    last_error = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "SubmissionHandoff"


class MockExamGate(models.Model):
    """Per-exam publication gate for mocks built from supplied material.

    ``exam_id`` points at the Prisma-owned ``MockExam.id`` (no database FK, like every other
    Django-managed table here). While ``content_rights`` is ``unverified`` or a Listening part
    lacks verified audio, readiness refuses to publish the exam. Exams without a row are not
    affected, so existing mocks keep their behaviour.
    """

    RIGHTS = (("unverified", "unverified"), ("verified", "verified"), ("original", "original"))

    exam_id = models.CharField(max_length=255, unique=True)
    content_rights = models.CharField(max_length=12, choices=RIGHTS, default="unverified")
    rights_sources = models.JSONField(default=dict)  # per skill: provided_material | original_practice
    rights_note = models.TextField(blank=True, default="")
    rights_verified_by_id = models.CharField(max_length=255, null=True, blank=True)
    rights_verified_at = models.DateTimeField(null=True, blank=True)
    require_verified_audio = models.BooleanField(default=True)
    source_digests = models.JSONField(default=dict)  # sha256 of the owner-supplied source files
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)


class MockListeningAudio(models.Model):
    """Validated recording of one Listening part and its verification state.

    Status is derived, never trusted: MISSING (no ``audio_key``), UPLOADED, or VERIFIED only
    while the file, its checksum and the part's answer keys are exactly what a staff member
    attested to. Replacing the file or editing a key therefore drops the part back to UPLOADED.
    """

    STATUS = (("uploaded", "uploaded"), ("verified", "verified"))

    group_id = models.CharField(max_length=255, unique=True)
    exam_id = models.CharField(max_length=255, db_index=True)
    part_number = models.PositiveSmallIntegerField()
    storage_key = models.TextField()
    sha256 = models.CharField(max_length=64)
    size_bytes = models.BigIntegerField()
    original_name = models.CharField(max_length=255, blank=True, default="")
    mime_type = models.CharField(max_length=100, blank=True, default="")
    container = models.CharField(max_length=8)
    codec = models.CharField(max_length=24)
    duration_ms = models.PositiveIntegerField()
    sample_rate = models.PositiveIntegerField(null=True, blank=True)
    channels = models.PositiveSmallIntegerField(null=True, blank=True)
    revision = models.PositiveIntegerField(default=1)
    uploaded_by_id = models.CharField(max_length=255)
    uploaded_at = models.DateTimeField()
    status = models.CharField(max_length=10, choices=STATUS, default="uploaded")
    verified_by_id = models.CharField(max_length=255, null=True, blank=True)
    verified_at = models.DateTimeField(null=True, blank=True)
    verified_sha256 = models.CharField(max_length=64, null=True, blank=True)
    verified_fingerprint = models.CharField(max_length=64, null=True, blank=True)  # answer keys attested
    verification_note = models.TextField(blank=True, default="")


class TelegramUpdateReceipt(models.Model):
    """One row per Telegram update_id ever accepted: webhook retries, polling restarts and replays are processed once.

    The unique constraint is the atomic claim; rows older than the retention window are pruned opportunistically.
    """

    update_id = models.BigIntegerField(unique=True)
    kind = models.CharField(max_length=20, blank=True, default="")
    received_at = models.DateTimeField(auto_now_add=True, db_index=True)


# ---------------------------------------------------------------------------------------------------------------------
# Classroom quizzes (grammar / vocabulary / mixed teacher-created tests). Separate from IELTS/Multilevel mocks: results
# are percentages, never bands. Assignments hold an IMMUTABLE issued snapshot, so editing a quiz later never rewrites
# what students saw or how they were graded.
# ---------------------------------------------------------------------------------------------------------------------

class ClassQuiz(models.Model):
    CATEGORIES = (("grammar", "grammar"), ("vocabulary", "vocabulary"), ("mixed", "mixed"))
    STATUSES = (("draft", "draft"), ("published", "published"), ("archived", "archived"))

    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    owner = models.ForeignKey(User, on_delete=models.CASCADE, db_constraint=False, related_name="class_quizzes")
    title = models.CharField(max_length=200)
    description = models.TextField(blank=True, default="")
    category = models.CharField(max_length=12, choices=CATEGORIES, default="grammar")
    status = models.CharField(max_length=10, choices=STATUSES, default="draft")
    time_limit_minutes = models.PositiveIntegerField(null=True, blank=True)
    max_attempts = models.PositiveSmallIntegerField(default=1)
    shuffle_questions = models.BooleanField(default=False)
    revision = models.PositiveIntegerField(default=1)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "ClassQuiz"
        ordering = ["-updated_at"]


class ClassQuizQuestion(models.Model):
    TYPES = (("mcq", "mcq"), ("tf", "tf"), ("text", "text"))

    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    quiz = models.ForeignKey(ClassQuiz, on_delete=models.CASCADE, related_name="questions")
    position = models.PositiveIntegerField()
    type = models.CharField(max_length=6, choices=TYPES)
    prompt = models.TextField()
    options = models.JSONField(default=list, blank=True)          # mcq: option texts; tf: ["True", "False"]
    correct_answers = models.JSONField(default=list)               # mcq/tf: [option index]; text: accepted answers
    accepted_variants = models.JSONField(default=list, blank=True)  # text only: extra approved spellings/translations
    explanation = models.TextField(blank=True, default="")
    points = models.PositiveSmallIntegerField(default=1)
    vocabulary_word_id = models.CharField(max_length=255, null=True, blank=True)

    class Meta:
        db_table = "ClassQuizQuestion"
        ordering = ["position"]
        constraints = [models.UniqueConstraint(fields=["quiz", "position"], name="unique_class_quiz_position")]


class ClassQuizAssignment(models.Model):
    STATUSES = (("active", "active"), ("closed", "closed"))

    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    quiz = models.ForeignKey(ClassQuiz, on_delete=models.PROTECT, related_name="assignments")
    group = models.ForeignKey(Group, on_delete=models.DO_NOTHING, db_constraint=False, related_name="class_quiz_assignments")
    assigned_by = models.ForeignKey(User, on_delete=models.DO_NOTHING, db_constraint=False, related_name="+")
    snapshot = models.JSONField()                      # immutable issued copy (title, settings, questions with keys)
    snapshot_hash = models.CharField(max_length=64)
    deadline = models.DateTimeField()
    time_limit_minutes = models.PositiveIntegerField(null=True, blank=True)
    max_attempts = models.PositiveSmallIntegerField(default=1)
    status = models.CharField(max_length=8, choices=STATUSES, default="active")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "ClassQuizAssignment"
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["group", "status", "deadline"], name="class_quiz_assign_group")]


class ClassQuizAttempt(models.Model):
    STATUSES = (("in_progress", "in_progress"), ("submitted", "submitted"))

    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    assignment = models.ForeignKey(ClassQuizAssignment, on_delete=models.CASCADE, related_name="attempts")
    student = models.ForeignKey(User, on_delete=models.CASCADE, db_constraint=False, related_name="class_quiz_attempts")
    attempt_no = models.PositiveSmallIntegerField(default=1)
    status = models.CharField(max_length=12, choices=STATUSES, default="in_progress")
    question_order = models.JSONField(default=list)     # question ids in the order this student sees them
    started_at = models.DateTimeField()
    deadline_at = models.DateTimeField()                # server-authoritative: min(assignment deadline, start + limit)
    submitted_at = models.DateTimeField(null=True, blank=True)
    auto_submitted = models.BooleanField(default=False)
    correct_count = models.PositiveSmallIntegerField(null=True, blank=True)
    question_count = models.PositiveSmallIntegerField(default=0)
    score = models.FloatField(null=True, blank=True)
    max_score = models.FloatField(null=True, blank=True)
    percent = models.FloatField(null=True, blank=True)
    duration_seconds = models.PositiveIntegerField(null=True, blank=True)
    result_version = models.PositiveSmallIntegerField(default=1)  # bumped by an approved correction (see appeals)

    class Meta:
        db_table = "ClassQuizAttempt"
        ordering = ["-started_at"]
        constraints = [
            models.UniqueConstraint(fields=["assignment", "student", "attempt_no"], name="unique_class_quiz_attempt_no"),
            models.UniqueConstraint(fields=["assignment", "student"], condition=models.Q(status="in_progress"),
                                    name="one_active_class_quiz_attempt"),
        ]
        indexes = [models.Index(fields=["student", "status"], name="class_quiz_attempt_student")]


class ClassQuizAnswer(models.Model):
    id = models.BigAutoField(primary_key=True)
    attempt = models.ForeignKey(ClassQuizAttempt, on_delete=models.CASCADE, related_name="answers")
    question_id = models.CharField(max_length=255)
    response = models.TextField(blank=True, default="")
    is_correct = models.BooleanField(null=True, blank=True)
    points = models.FloatField(null=True, blank=True)
    saved_at = models.DateTimeField()

    class Meta:
        db_table = "ClassQuizAnswer"
        constraints = [models.UniqueConstraint(fields=["attempt", "question_id"], name="unique_class_quiz_answer")]


class TelegramDialogState(models.Model):
    """Durable multi-step dialog position of one user (e.g. 'type your answer to question 7').

    Critical exam state is NOT kept here: the attempt and its saved answers are PostgreSQL rows and the bot derives the
    next question from them. This row only remembers which free-text question the next message answers, and expires.
    """

    user_id = models.CharField(max_length=255, unique=True)
    state = models.CharField(max_length=40)
    payload = models.JSONField(default=dict)
    updated_at = models.DateTimeField(auto_now=True)
    expires_at = models.DateTimeField()


class TelegramPreference(models.Model):
    """Per-user bot preferences: language, notification opt-in and quiet hours (local time in `timezone`)."""

    user_id = models.CharField(max_length=255, unique=True)
    language = models.CharField(max_length=2, default="uz")
    notify_enabled = models.BooleanField(default=True)
    quiet_start = models.TimeField(default=datetime.time(22, 0))
    quiet_end = models.TimeField(default=datetime.time(7, 0))
    timezone = models.CharField(max_length=40, default="Asia/Tashkent")
    muted_kinds = models.JSONField(default=list, blank=True)   # notification kinds the user switched off
    updated_at = models.DateTimeField(auto_now=True)


class VocabularyAnswerVariant(models.Model):
    """A teacher-approved alternative answer for one word and direction (valid translation, accepted spelling).

    Added only by an authorised teacher or through an approved correction; scoring consults it for NEW sessions, while
    sessions already issued keep their own snapshot (history is never rewritten silently).
    """

    DIRECTIONS = (("eng_uzb", "eng_uzb"), ("uzb_eng", "uzb_eng"), ("spelling", "spelling"))

    word = models.ForeignKey(VocabularyWord, on_delete=models.CASCADE, related_name="answer_variants")
    direction = models.CharField(max_length=10, choices=DIRECTIONS)
    text = models.CharField(max_length=255)
    canonical = models.CharField(max_length=255)
    approved_by_id = models.CharField(max_length=255)
    source = models.CharField(max_length=20, default="teacher")   # teacher | appeal
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["word", "direction", "canonical"], name="unique_vocabulary_answer_variant")]


class BotVocabRun(models.Model):
    """One Telegram vocabulary run (practice or spaced-repetition review): server-held questions, answers and result.

    Review runs apply each answer to the spaced-repetition schedule in the same transaction that records it, and a
    repeated callback finds its stored answer instead of updating the schedule twice.
    """

    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    student = models.ForeignKey(User, on_delete=models.CASCADE, db_constraint=False, related_name="bot_vocab_runs")
    kind = models.CharField(max_length=10)                      # practice | review
    mode_letter = models.CharField(max_length=1, blank=True, default="")   # A..E for practice
    set = models.ForeignKey(VocabularySet, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    practice_session_id = models.CharField(max_length=255, null=True, blank=True)
    questions = models.JSONField(default=list)                  # [{wordId, type, prompt, options, expected, accepted}]
    answers = models.JSONField(default=dict)                    # {wordId: {response, correct, at}}
    status = models.CharField(max_length=10, default="active")  # active | finished
    started_at = models.DateTimeField()
    finished_at = models.DateTimeField(null=True, blank=True)
    result = models.JSONField(null=True, blank=True)

    class Meta:
        db_table = "BotVocabRun"
        indexes = [models.Index(fields=["student", "status"], name="bot_vocab_run_student")]


class VocabularyAnswerReport(models.Model):
    """Student's "my answer should be accepted" request for one vocabulary answer; decided by an authorised teacher."""

    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    student = models.ForeignKey(User, on_delete=models.CASCADE, db_constraint=False, related_name="+")
    word = models.ForeignKey(VocabularyWord, on_delete=models.CASCADE, related_name="answer_reports")
    run_id = models.CharField(max_length=255)
    direction = models.CharField(max_length=10)
    response = models.CharField(max_length=500)
    status = models.CharField(max_length=10, default="pending")   # pending | approved | rejected
    decided_by_id = models.CharField(max_length=255, null=True, blank=True)
    decided_at = models.DateTimeField(null=True, blank=True)
    note = models.CharField(max_length=500, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["student", "run_id", "word"], name="one_vocab_report_per_answer")]
        indexes = [models.Index(fields=["status", "created_at"], name="vocab_report_status")]


class ClassQuizAppeal(models.Model):
    """Student request "my answer should be accepted" for one wrong text answer of a submitted quiz attempt."""

    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    attempt = models.ForeignKey(ClassQuizAttempt, on_delete=models.CASCADE, related_name="appeals")
    question_id = models.CharField(max_length=255)
    student = models.ForeignKey(User, on_delete=models.CASCADE, db_constraint=False, related_name="+")
    response = models.TextField()
    status = models.CharField(max_length=10, default="pending")   # pending | approved | rejected
    decided_by_id = models.CharField(max_length=255, null=True, blank=True)
    decided_at = models.DateTimeField(null=True, blank=True)
    note = models.CharField(max_length=500, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "ClassQuizAppeal"
        constraints = [models.UniqueConstraint(fields=["attempt", "question_id"], name="one_class_quiz_appeal_per_answer")]
        indexes = [models.Index(fields=["status", "created_at"], name="class_quiz_appeal_status")]


class ClassQuizAcceptedAnswer(models.Model):
    """Teacher-approved extra accepted answer for one question of one ISSUED assignment (the snapshot is never edited)."""

    id = models.BigAutoField(primary_key=True)
    assignment = models.ForeignKey(ClassQuizAssignment, on_delete=models.CASCADE, related_name="accepted_answers")
    question_id = models.CharField(max_length=255)
    text = models.CharField(max_length=500)
    approved_by_id = models.CharField(max_length=255)
    appeal = models.ForeignKey(ClassQuizAppeal, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "ClassQuizAcceptedAnswer"


class ClassQuizCorrection(models.Model):
    """Append-only audit row for every grading change an approved appeal caused (who, when, why, before/after)."""

    id = models.BigAutoField(primary_key=True)
    attempt = models.ForeignKey(ClassQuizAttempt, on_delete=models.CASCADE, related_name="corrections")
    question_id = models.CharField(max_length=255)
    appeal = models.ForeignKey(ClassQuizAppeal, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    old_correct_count = models.PositiveSmallIntegerField()
    new_correct_count = models.PositiveSmallIntegerField()
    old_percent = models.FloatField()
    new_percent = models.FloatField()
    result_version_after = models.PositiveSmallIntegerField()
    decided_by_id = models.CharField(max_length=255)
    reason = models.CharField(max_length=500, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "ClassQuizCorrection"


class ResultCardDelivery(models.Model):
    """One automatic result image per (result, recipient): the unique key makes a duplicate callback/restart a no-op."""

    kind = models.CharField(max_length=12)          # quiz | vocab | group
    ref_id = models.CharField(max_length=255)
    recipient_id = models.CharField(max_length=255)  # user id (private) or 'chat:<id>' (authorised group summary)
    version = models.PositiveSmallIntegerField(default=1)   # result_version: a corrected result may be re-issued once
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "ResultCardDelivery"
        constraints = [models.UniqueConstraint(fields=["kind", "ref_id", "recipient_id", "version"], name="one_result_card_per_result")]


class TelegramOutbox(models.Model):
    """Durable notification queue. Producers insert rows (unique dedupe key); a worker delivers them with leases, bounded
    retries and rate limits, so a restart or a Telegram failure never loses or duplicates a notification."""

    STATUSES = ("pending", "sending", "sent", "failed", "skipped", "dead")

    id = models.BigAutoField(primary_key=True)
    recipient_id = models.CharField(max_length=255)
    kind = models.CharField(max_length=24)               # tests | deadlines | vocab | results | feedback | attendance | teacher | announcements
    dedupe_key = models.CharField(max_length=255, unique=True)
    group_id = models.CharField(max_length=255, null=True, blank=True, db_index=True)
    chat_id_override = models.CharField(max_length=64, null=True, blank=True)
    text = models.TextField()
    keyboard = models.JSONField(null=True, blank=True)
    status = models.CharField(max_length=10, default="pending")
    attempts = models.PositiveSmallIntegerField(default=0)
    send_after = models.DateTimeField()                  # quiet-hours / scheduling deferral
    next_attempt_at = models.DateTimeField()             # retry backoff
    locked_until = models.DateTimeField(null=True, blank=True)   # worker lease; an expired lease is recoverable
    last_error = models.CharField(max_length=60, blank=True, default="")   # short code only, never content/token
    sent_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "TelegramOutbox"
        indexes = [models.Index(fields=["status", "next_attempt_at"], name="telegram_outbox_due"),
                   models.Index(fields=["recipient_id", "kind"], name="telegram_outbox_recipient")]


class AccountReconciliationLog(models.Model):
    """Immutable audit and recovery record of an administrator-executed account merge."""

    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    canonical_user_id = models.CharField(max_length=255, db_index=True)
    source_user_id = models.CharField(max_length=255, db_index=True)
    actor_id = models.CharField(max_length=255)
    reason = models.TextField()
    identity_basis = models.CharField(max_length=64)
    snapshot_before = models.JSONField(default=dict)
    transferred_summary = models.JSONField(default=dict)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "AccountReconciliationLog"
        ordering = ["-created_at"]


class ExamIntegrityIncident(models.Model):
    """Durable, supervisor-scoped exam integrity observation (never auto-penalizes grades)."""

    STATUSES = ("open", "acknowledged", "explained", "flagged")

    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    attempt = models.ForeignKey(MockAttempt, on_delete=models.CASCADE, db_constraint=False, related_name="integrity_incidents")
    student = models.ForeignKey(User, on_delete=models.CASCADE, db_constraint=False, related_name="+")
    exam = models.ForeignKey(MockExam, on_delete=models.CASCADE, db_constraint=False, related_name="+")
    group = models.ForeignKey(Group, null=True, blank=True, on_delete=models.SET_NULL, db_constraint=False, related_name="+")
    supervisor = models.ForeignKey(User, null=True, blank=True, on_delete=models.SET_NULL, db_constraint=False, related_name="supervised_incidents")
    event_type = models.CharField(max_length=48, db_index=True)
    skill = models.CharField(max_length=24, blank=True, default="")
    question_ref = models.CharField(max_length=120, blank=True, default="")
    integrity_mode = models.CharField(max_length=24, default="supervised_mock")
    occurrence_count = models.PositiveIntegerField(default=1)
    observed_at = models.DateTimeField()
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True, db_index=True)
    status = models.CharField(max_length=20, default="open", db_index=True)
    reviewed_by_id = models.CharField(max_length=255, null=True, blank=True)
    reviewed_at = models.DateTimeField(null=True, blank=True)
    review_note = models.TextField(blank=True, default="")
    metadata = models.JSONField(default=dict, blank=True)

    class Meta:
        db_table = "ExamIntegrityIncident"
        ordering = ["-updated_at"]
        indexes = [
            models.Index(fields=["supervisor", "status", "-updated_at"], name="guard_supervisor_status"),
            models.Index(fields=["attempt", "-updated_at"], name="guard_attempt_updated"),
        ]


class TelegramClassroomBinding(models.Model):
    """Explicitly verified binding between a BESTWAY classroom Group and a Telegram group chat."""

    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    group = models.OneToOneField(Group, on_delete=models.CASCADE, db_constraint=False, related_name="telegram_binding")
    chat_id = models.CharField(max_length=64, db_index=True)
    chat_title = models.CharField(max_length=255, blank=True, default="")
    bound_by_id = models.CharField(max_length=255)
    verified_telegram_id = models.CharField(max_length=64, null=True, blank=True)
    is_active = models.BooleanField(default=True)
    bot_can_post = models.BooleanField(default=True)
    verified_at = models.DateTimeField()
    disconnected_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "TelegramClassroomBinding"
        constraints = [
            models.UniqueConstraint(
                fields=["chat_id"],
                condition=models.Q(is_active=True, verified_telegram_id__isnull=False),
                name="telegram_unique_verified_chat",
            ),
        ]


class ExamReportState(models.Model):
    """Durable lifecycle of the automatic exam reports of one assignment (BESTWAY 5.1).

    The sweep compares the authoritative report revision with the last revision queued for
    each stage, so a report is produced once per content change, after downtime as well, and
    never depends on the worker running inside one narrow window after the deadline."""

    assignment = models.OneToOneField(HomeworkAssignment, on_delete=models.CASCADE, primary_key=True,
                                      related_name="report_state")
    preliminary_revision = models.CharField(max_length=64, blank=True, default="")
    preliminary_at = models.DateTimeField(null=True, blank=True)
    final_revision = models.CharField(max_length=64, blank=True, default="")
    final_at = models.DateTimeField(null=True, blank=True)
    final_version = models.PositiveIntegerField(default=0)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "ExamReportState"


# ============================================================================
# STRICT PROCTORING V2: SERVER-AUTHORITATIVE LOCK, RISK SCORING & FORENSICS
# ============================================================================

class ProctorExamPolicy(models.Model):
    """Optional per-exam strict proctoring policy (defaults apply when absent)."""

    exam_id = models.CharField(max_length=255, unique=True)
    strict_mode = models.BooleanField(default=False)
    max_strikes = models.PositiveSmallIntegerField(default=3)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "ProctorExamPolicy"


class ProctorAttemptState(models.Model):
    """Normalized server-authoritative proctoring state for a MockAttempt."""

    INTEGRITY_STATUS_CHOICES = [
        ("CLEAN", "Clean"),
        ("REVIEW", "Review"),
        ("FLAGGED", "Flagged"),
        ("LOCKED", "Locked"),
        ("INVALIDATED", "Invalidated"),
    ]

    attempt = models.OneToOneField(
        MockAttempt,
        primary_key=True,
        on_delete=models.CASCADE,
        db_constraint=False,
        related_name="proctor_state",
    )
    is_strict = models.BooleanField(default=False, db_index=True)
    max_strikes = models.PositiveSmallIntegerField(default=3)
    strike_count = models.PositiveIntegerField(default=0)
    away_total_ms = models.BigIntegerField(default=0)
    risk_score = models.PositiveSmallIntegerField(default=0)
    integrity_status = models.CharField(
        max_length=20,
        choices=INTEGRITY_STATUS_CHOICES,
        default="CLEAN",
        db_index=True,
    )
    is_proctor_locked = models.BooleanField(default=False, db_index=True)
    lock_reason = models.TextField(blank=True, default="")
    locked_at = models.DateTimeField(null=True, blank=True)
    unlocked_by_id = models.CharField(max_length=255, null=True, blank=True)
    unlocked_at = models.DateTimeField(null=True, blank=True)
    active_session_token = models.CharField(max_length=128, blank=True, default="")
    last_heartbeat_at = models.DateTimeField(null=True, blank=True, db_index=True)
    last_skill = models.CharField(max_length=24, blank=True, default="")
    last_question_ref = models.CharField(max_length=120, blank=True, default="")
    is_away_now = models.BooleanField(default=False)
    away_since = models.DateTimeField(null=True, blank=True)
    pending_teacher_warning = models.TextField(blank=True, default="")
    pending_warning_at = models.DateTimeField(null=True, blank=True)
    pending_warning_by_id = models.CharField(max_length=255, null=True, blank=True)
    force_submitted_by_teacher = models.BooleanField(default=False)
    invalidated_by_id = models.CharField(max_length=255, null=True, blank=True)
    invalidated_reason = models.TextField(blank=True, default="")
    invalidated_at = models.DateTimeField(null=True, blank=True)
    last_strike_at = models.DateTimeField(null=True, blank=True)
    last_strike_event_id = models.CharField(max_length=255, blank=True, default="")
    last_strike_event_type = models.CharField(max_length=40, blank=True, default="")
    last_telegram_alert_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True, db_index=True)

    class Meta:
        db_table = "ProctorAttemptState"
        indexes = [
            models.Index(fields=["is_proctor_locked", "-updated_at"], name="proctor_state_locked_idx"),
            models.Index(fields=["integrity_status", "-updated_at"], name="proctor_state_status_idx"),
        ]


class ProctorEvent(models.Model):
    """Structured forensic proctoring timeline event linked to a MockAttempt."""

    EVENT_TYPE_CHOICES = [
        ("FULLSCREEN_EXIT", "Fullscreen Exit"),
        ("WINDOW_BLUR", "Window Blur"),
        ("TAB_HIDDEN", "Tab Hidden"),
        ("TAB_CLOSED", "Tab Closed"),
        ("SPLIT_SCREEN", "Split Screen"),
        ("MULTI_MONITOR", "Multi Monitor"),
        ("PASTE_ATTEMPT", "Paste Attempt"),
        ("BURST_INPUT", "Burst Input"),
        ("DEVTOOLS_ATTEMPT", "DevTools Attempt"),
        ("OFFLINE_GAP", "Offline Gap"),
        ("DUPLICATE_SESSION", "Duplicate Session"),
        ("TEACHER_UNLOCK", "Teacher Unlock"),
        ("TEACHER_WARNING", "Teacher Warning"),
        ("TEACHER_FORCE_SUBMIT", "Teacher Force Submit"),
        ("TEACHER_INVALIDATE", "Teacher Invalidate"),
    ]

    SEVERITY_CHOICES = [
        ("LOW", "Low"),
        ("MEDIUM", "Medium"),
        ("HIGH", "High"),
        ("CRITICAL", "Critical"),
    ]

    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    attempt = models.ForeignKey(
        MockAttempt,
        on_delete=models.CASCADE,
        db_constraint=False,
        related_name="proctor_events",
    )
    student = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        db_constraint=False,
        related_name="+",
    )
    exam = models.ForeignKey(
        MockExam,
        on_delete=models.CASCADE,
        db_constraint=False,
        related_name="+",
    )
    group = models.ForeignKey(
        Group,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        db_constraint=False,
        related_name="+",
    )
    actor_id = models.CharField(max_length=255, null=True, blank=True)
    event_type = models.CharField(max_length=40, choices=EVENT_TYPE_CHOICES, db_index=True)
    severity = models.CharField(max_length=16, choices=SEVERITY_CHOICES, default="LOW", db_index=True)
    skill = models.CharField(max_length=24, blank=True, default="")
    question_ref = models.CharField(max_length=120, blank=True, default="")
    away_duration_ms = models.BigIntegerField(default=0)
    strike_delta = models.PositiveSmallIntegerField(default=0)
    risk_delta = models.PositiveSmallIntegerField(default=0)
    coalesced_into_id = models.CharField(max_length=255, null=True, blank=True)
    metadata = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        db_table = "ProctorEvent"
        ordering = ["created_at"]
        indexes = [
            models.Index(fields=["attempt", "created_at"], name="proctor_event_attempt_idx"),
            models.Index(fields=["severity", "-created_at"], name="proctor_event_severity_idx"),
        ]


class RunnerGameSession(models.Model):
    """Persisted Subway Vocab Runner run linked to a vocabulary set, assignment, or exam track."""

    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    student = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        db_constraint=False,
        related_name="runner_sessions",
    )
    vocabulary_set = models.ForeignKey(
        VocabularySet,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="runner_sessions",
    )
    assignment = models.ForeignKey(
        HomeworkAssignment,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="runner_sessions",
    )
    source_mode = models.CharField(max_length=32, default="mix")
    exam_track = models.CharField(max_length=20, blank=True, default="")
    score = models.IntegerField(default=0)
    correct_count = models.IntegerField(default=0)
    total_answered = models.IntegerField(default=0)
    accuracy_percent = models.FloatField(default=0.0)
    best_streak = models.IntegerField(default=0)
    distance_meters = models.FloatField(default=0.0)
    duration_seconds = models.FloatField(default=0.0)
    xp_earned = models.IntegerField(default=0)
    missed_words = models.JSONField(default=list, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        db_table = "RunnerGameSession"
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["vocabulary_set", "-created_at"], name="runner_sess_set_idx"),
            models.Index(fields=["assignment", "student", "-score"], name="runner_sess_assign_idx"),
            models.Index(fields=["student", "-created_at"], name="runner_sess_student_idx"),
        ]

    def __str__(self):
        return f"Runner {self.student_id} - {self.score} pts ({self.accuracy_percent}%)"


# ============================================================================
# IN-APP MESSENGER (WAVE 2 — PHASE 2): GROUP CHATS, TEACHER-STUDENT DMS & VOICE
# ============================================================================


class ChatThread(models.Model):
    """Conversation thread: either 1:1 with an active Group or a Direct Message between two users."""

    TYPE_CHOICES = [
        ("group", "Group"),
        ("direct", "Direct"),
    ]

    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    type = models.CharField(max_length=16, choices=TYPE_CHOICES, db_index=True)
    group = models.OneToOneField(
        Group,
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        db_constraint=False,
        related_name="chat_thread",
    )
    direct_key = models.CharField(max_length=520, null=True, blank=True, unique=True)
    participants = models.ManyToManyField(
        User,
        through="ChatParticipant",
        related_name="chat_threads",
    )
    last_message_at = models.DateTimeField(null=True, blank=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "ChatThread"
        ordering = ["-last_message_at", "-created_at"]
        indexes = [
            models.Index(fields=["type", "-last_message_at"], name="chat_thread_type_last_idx"),
        ]

    def __str__(self):
        return f"ChatThread({self.type}:{self.group_id or self.direct_key or self.id})"


class ChatParticipant(models.Model):
    """Per-user thread membership, read watermark, and mute preference."""

    id = models.BigAutoField(primary_key=True)
    thread = models.ForeignKey(
        ChatThread,
        on_delete=models.CASCADE,
        related_name="memberships",
    )
    user = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        db_constraint=False,
        related_name="chat_memberships",
    )
    last_read_at = models.DateTimeField(null=True, blank=True)
    muted = models.BooleanField(default=False)
    joined_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "ChatParticipant"
        constraints = [
            models.UniqueConstraint(fields=["thread", "user"], name="unique_chat_participant"),
        ]
        indexes = [
            models.Index(fields=["user", "thread"], name="chat_participant_user_idx"),
        ]

    def __str__(self):
        return f"ChatParticipant({self.thread_id}:{self.user_id})"


class ChatMessage(models.Model):
    """Message inside a ChatThread: text, 60s voice note, clickable assignment/result card, or system notice."""

    KIND_CHOICES = [
        ("text", "Text"),
        ("voice", "Voice Note"),
        ("result_card", "Exam Result Card"),
        ("assignment_card", "Assignment Card"),
        ("system", "System"),
    ]

    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    thread = models.ForeignKey(
        ChatThread,
        on_delete=models.CASCADE,
        related_name="messages",
    )
    sender = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        db_constraint=False,
        related_name="chat_messages",
    )
    kind = models.CharField(max_length=24, choices=KIND_CHOICES, default="text", db_index=True)
    body = models.TextField(blank=True, default="")
    audio_key = models.CharField(max_length=500, blank=True, default="")
    audio_url = models.CharField(max_length=500, blank=True, default="")
    audio_duration_sec = models.PositiveSmallIntegerField(null=True, blank=True)
    metadata = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    edited_at = models.DateTimeField(null=True, blank=True)
    deleted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "ChatMessage"
        ordering = ["created_at", "id"]
        indexes = [
            models.Index(fields=["thread", "-created_at"], name="chat_msg_thread_created_idx"),
        ]

    def __str__(self):
        return f"ChatMessage({self.kind} by {self.sender_id} in {self.thread_id})"


class EntryExamAttempt(models.Model):
    """Submitted 4-part IELTS Entry Exam attempt with deterministic Part C/D scores,
    async semantic DeepSeek Part A/B grading, teacher overrides, and export-ready aggregates."""

    STATUS_CHOICES = [
        ("in_progress", "In Progress"),
        ("grading", "Grading"),
        ("completed", "Completed"),
    ]
    GRADING_STATUS_CHOICES = [
        ("PENDING", "Pending"),
        ("PROCESSING", "Processing"),
        ("COMPLETED", "Completed"),
        ("FAILED", "Failed"),
    ]

    REVIEW_STATUS_CHOICES = [
        ("auto_graded", "Auto Graded"),
        ("appeal_pending", "Appeal Pending"),
        ("finalized", "Finalized"),
    ]

    id = models.CharField(primary_key=True, max_length=255, default=uuid4_str)
    exam_id = models.CharField(max_length=255, db_index=True)
    student = models.ForeignKey(
        User,
        on_delete=models.DO_NOTHING,
        db_constraint=False,
        related_name="entry_exam_attempts",
    )
    group = models.ForeignKey(
        Group,
        null=True,
        blank=True,
        on_delete=models.DO_NOTHING,
        db_constraint=False,
        related_name="entry_exam_attempts",
    )
    status = models.CharField(max_length=24, choices=STATUS_CHOICES, default="grading", db_index=True)
    grading_status = models.CharField(
        max_length=24,
        choices=GRADING_STATUS_CHOICES,
        default="PENDING",
        db_index=True,
    )
    review_status = models.CharField(
        max_length=24,
        choices=REVIEW_STATUS_CHOICES,
        default="auto_graded",
        db_index=True,
    )
    finalized_at = models.DateTimeField(null=True, blank=True)
    finalized_by_id = models.CharField(max_length=255, blank=True, default="")
    finalized_by_name = models.CharField(max_length=255, blank=True, default="")
    pending_appeals_count = models.IntegerField(default=0, db_index=True)
    fallback_item_count = models.IntegerField(default=0)
    original_total_score = models.FloatField(null=True, blank=True)
    room_pin = models.CharField(max_length=32, blank=True, default="")
    passing_score_percent = models.FloatField(default=70.0)
    part_a_score = models.FloatField(default=0.0)
    part_a_max = models.FloatField(default=30.0)
    part_b_score = models.FloatField(default=0.0)
    part_b_max = models.FloatField(default=30.0)
    part_c_score = models.FloatField(default=0.0)
    part_c_max = models.FloatField(default=40.0)
    part_d_score = models.FloatField(default=0.0)
    part_d_max = models.FloatField(default=5.0)
    total_score = models.FloatField(default=0.0)
    max_score = models.FloatField(default=105.0)
    percent = models.FloatField(default=0.0)
    passed = models.BooleanField(default=False)
    violations_count = models.IntegerField(default=0)
    violations_json = models.JSONField(default=list, blank=True)
    answers_json = models.JSONField(default=dict, blank=True)
    evaluation_json = models.JSONField(default=dict, blank=True)
    ai_model = models.CharField(max_length=200, blank=True, default="")
    lease_token = models.CharField(max_length=64, blank=True, default="")
    lease_expires_at = models.DateTimeField(null=True, blank=True)
    grading_attempts = models.IntegerField(default=0)
    last_error = models.TextField(blank=True, default="")
    started_at = models.DateTimeField(auto_now_add=True)
    submitted_at = models.DateTimeField(null=True, blank=True, db_index=True)
    graded_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "EntryExamAttempt"
        ordering = ["-submitted_at", "-started_at", "id"]
        indexes = [
            models.Index(fields=["exam_id", "submitted_at"], name="entry_exam_sub_idx"),
            models.Index(fields=["exam_id", "student", "submitted_at"], name="entry_exam_stu_idx"),
            models.Index(fields=["grading_status", "lease_expires_at"], name="entry_exam_grade_idx"),
        ]

    def __str__(self):
        return f"EntryExamAttempt({self.exam_id}:{self.student_id} {self.total_score}/{self.max_score})"




