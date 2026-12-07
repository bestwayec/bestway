"""Milestone 3 tests: Teacher IELTS Writing/Speaking grading, overall band recalculation,
Multilevel preservation, and All-Students Band Gradebook endpoint."""
import json
from datetime import timedelta

from django.db import connection
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core.auth_service import issue_access
from apps.core.homework_scoring import ASSIGNMENT_KEY
from apps.core.mock_scoring import ielts_overall_band
from apps.core.models import (
    ClassroomEnrollment,
    Cohort,
    CohortMembership,
    HomeworkAssignment,
    HomeworkSubmission,
)
from apps.legacy_schema.models import (
    AssessmentEvaluation,
    AssessmentJob,
    AuditLog,
    Group,
    MockAnswer,
    MockAttempt,
    MockCheatEvent,
    MockExam,
    MockQuestion,
    MockQuestionGroup,
    MockSection,
    Notification,
    ParentStudent,
    Setting,
    StudentProfile,
    User,
)

LEGACY_TABLES = [
    User,
    Group,
    StudentProfile,
    ParentStudent,
    MockExam,
    MockSection,
    MockQuestionGroup,
    MockQuestion,
    MockAttempt,
    MockAnswer,
    MockCheatEvent,
    Notification,
    AuditLog,
    Setting,
    AssessmentJob,
    AssessmentEvaluation,
]


def _make_user(uid, role, name, phone):
    now = timezone.now()
    return User.objects.create(
        id=uid,
        name=name,
        phone=phone,
        password_hash="hash",
        role=role,
        is_active=True,
        created_at=now,
        updated_at=now,
    )


def _client_for(user):
    client = APIClient()
    token = issue_access(user.id, user.role)
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
    return client


def _create_full_ielts_exam(exam_id="m3-ielts-exam"):
    now = timezone.now()
    exam = MockExam.objects.create(
        id=exam_id,
        title="IELTS Academic Full Test M3",
        type="ielts_academic",
        is_published=True,
        is_demo=True,
        is_free_for_approved=True,
        price=0,
        content_version=1,
        created_at=now,
        updated_at=now,
    )
    # Listening: 40 questions
    l_sec = MockSection.objects.create(
        id=f"{exam_id}-l", exam=exam, skill="listening", title="Listening", sort_order=1, duration_minutes=30,
    )
    l_grp = MockQuestionGroup.objects.create(
        id=f"{exam_id}-lg", section=l_sec, title="Part 1-4", sort_order=1, audio_play_limit=1, created_at=now,
    )
    l_qs = [
        MockQuestion.objects.create(
            id=f"{exam_id}-lq-{i}",
            group=l_grp,
            number=i,
            sort_order=i,
            type="short_answer",
            prompt=f"L Q{i}",
            correct_answers=["ans"],
            points=1,
            created_at=now,
        )
        for i in range(1, 41)
    ]

    # Reading: 40 questions
    r_sec = MockSection.objects.create(
        id=f"{exam_id}-r", exam=exam, skill="reading", title="Reading", sort_order=2, duration_minutes=60,
    )
    r_grp = MockQuestionGroup.objects.create(
        id=f"{exam_id}-rg", section=r_sec, title="Passages 1-3", sort_order=1, audio_play_limit=1, created_at=now,
    )
    r_qs = [
        MockQuestion.objects.create(
            id=f"{exam_id}-rq-{i}",
            group=r_grp,
            number=i,
            sort_order=i,
            type="short_answer",
            prompt=f"R Q{i}",
            correct_answers=["ans"],
            points=1,
            created_at=now,
        )
        for i in range(1, 41)
    ]

    # Writing: Task 1 & Task 2
    w_sec = MockSection.objects.create(
        id=f"{exam_id}-w", exam=exam, skill="writing", title="Writing", sort_order=3, duration_minutes=60,
    )
    w_g1 = MockQuestionGroup.objects.create(
        id=f"{exam_id}-wg1", section=w_sec, title="Task 1", sort_order=1, audio_play_limit=1, created_at=now,
    )
    w_q1 = MockQuestion.objects.create(
        id=f"{exam_id}-wq1",
        group=w_g1,
        number=1,
        sort_order=1,
        type="essay_task1",
        prompt="Summarize the chart.",
        correct_answers=[],
        points=9,
        created_at=now,
    )
    w_g2 = MockQuestionGroup.objects.create(
        id=f"{exam_id}-wg2", section=w_sec, title="Task 2", sort_order=2, audio_play_limit=1, created_at=now,
    )
    w_q2 = MockQuestion.objects.create(
        id=f"{exam_id}-wq2",
        group=w_g2,
        number=2,
        sort_order=2,
        type="essay_task2",
        prompt="Discuss both views.",
        correct_answers=[],
        points=9,
        created_at=now,
    )

    # Speaking: Part 1
    s_sec = MockSection.objects.create(
        id=f"{exam_id}-s", exam=exam, skill="speaking", title="Speaking", sort_order=4, duration_minutes=15,
    )
    s_g1 = MockQuestionGroup.objects.create(
        id=f"{exam_id}-sg1", section=s_sec, title="Part 1", sort_order=1, audio_play_limit=1, created_at=now,
    )
    s_q1 = MockQuestion.objects.create(
        id=f"{exam_id}-sq1",
        group=s_g1,
        number=1,
        sort_order=1,
        type="speaking_task",
        prompt="Talk about your hometown.",
        correct_answers=[],
        points=9,
        created_at=now,
    )

    return exam, {"l": l_qs, "r": r_qs, "w1": w_q1, "w2": w_q2, "s1": s_q1}


@override_settings(JWT_SECRET="m3-test-jwt-secret-key-at-least-32-chars-long")
class Milestone3TeacherGradingAndGradebookTests(TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        existing = set(connection.introspection.table_names())
        with connection.schema_editor() as editor:
            for model in LEGACY_TABLES:
                if model._meta.db_table not in existing:
                    editor.create_model(model)
                    existing.add(model._meta.db_table)

    def setUp(self):
        now = timezone.now()
        self.admin = _make_user("m3-admin", "admin", "Admin User", "+998901110001")
        self.teacher = _make_user("m3-teacher", "teacher", "Teacher Ali", "+998901110002")
        self.other_teacher = _make_user("m3-teacher2", "teacher", "Teacher Bob", "+998901110003")

        self.group = Group.objects.create(
            id="m3-grp-1", name="IELTS Intensive A", teacher=self.teacher, created_at=now,
        )
        self.other_group = Group.objects.create(
            id="m3-grp-2", name="Other Group B", teacher=self.other_teacher, created_at=now,
        )

        self.student1_user = _make_user("m3-stu-1", "student", "Dilshod Karimov", "+998901110011")
        self.student1 = StudentProfile.objects.create(
            user=self.student1_user,
            group=self.group,
            available_programs=["IELTS", "MULTILEVEL"],
            active_program="IELTS",
            is_approved=True,
            current_points=0,
            link_code="M3LNK1",
            game_qualified=False,
            created_at=now,
        )
        ClassroomEnrollment.objects.create(
            group=self.group, student=self.student1_user,
        )

        self.student2_user = _make_user("m3-stu-2", "student", "Malika Umarova", "+998901110012")
        self.student2 = StudentProfile.objects.create(
            user=self.student2_user,
            group=self.group,
            available_programs=["IELTS", "MULTILEVEL"],
            active_program="IELTS",
            is_approved=True,
            current_points=0,
            link_code="M3LNK2",
            game_qualified=False,
            created_at=now,
        )
        ClassroomEnrollment.objects.create(
            group=self.group, student=self.student2_user,
        )

        self.other_student_user = _make_user("m3-stu-3", "student", "Private Student", "+998901110013")
        self.other_student = StudentProfile.objects.create(
            user=self.other_student_user,
            group=self.other_group,
            available_programs=["IELTS"],
            active_program="IELTS",
            is_approved=True,
            current_points=0,
            link_code="M3LNK3",
            game_qualified=False,
            created_at=now,
        )

        self.cohort = Cohort.objects.create(
            id="m3-cohort-1",
            name="IELTS Intensive A",
            teacher=self.teacher,
            classroom=self.group,
            invite_code="M3CODE1",
        )
        CohortMembership.objects.create(cohort=self.cohort, student=self.student1_user)
        CohortMembership.objects.create(cohort=self.cohort, student=self.student2_user)

        self.exam, self.qs = _create_full_ielts_exam()
        self.assignment = HomeworkAssignment.objects.create(
            id="m3-hw-1",
            cohort=self.cohort,
            exam=self.exam,
            title="Weekly Full IELTS Mock",
            deadline=now + timedelta(days=3),
            participant_ids=[self.student1.pk, self.student2.pk],
        )

    def _create_submitted_attempt(self, attempt_id, student, l_correct, r_correct, assigned=True):
        now = timezone.now()
        media_state = {ASSIGNMENT_KEY: self.assignment.id} if assigned else {}
        attempt = MockAttempt.objects.create(
            id=attempt_id,
            exam=self.exam,
            student=student,
            mode="timed",
            flow_mode="full_test",
            status="grading",
            anti_cheat_count=0,
            media_state=media_state,
            started_at=now - timedelta(hours=2),
            submitted_at=now - timedelta(minutes=10),
        )
        # Seed Listening & Reading answers
        for i, q in enumerate(self.qs["l"]):
            MockAnswer.objects.create(
                id=f"{attempt_id}-la-{i}",
                attempt=attempt,
                question=q,
                response="ans" if i < l_correct else "wrong",
                is_correct=(i < l_correct),
                is_graded=True,
                score=1 if i < l_correct else 0,
                updated_at=now,
            )
        for i, q in enumerate(self.qs["r"]):
            MockAnswer.objects.create(
                id=f"{attempt_id}-ra-{i}",
                attempt=attempt,
                question=q,
                response="ans" if i < r_correct else "wrong",
                is_correct=(i < r_correct),
                is_graded=True,
                score=1 if i < r_correct else 0,
                updated_at=now,
            )
        # Seed ungraded Writing & Speaking answers
        MockAnswer.objects.create(
            id=f"{attempt_id}-w1",
            attempt=attempt,
            question=self.qs["w1"],
            response=" ".join(["chart"] * 160),
            is_graded=False,
            updated_at=now,
        )
        MockAnswer.objects.create(
            id=f"{attempt_id}-w2",
            attempt=attempt,
            question=self.qs["w2"],
            response=" ".join(["essay"] * 260),
            is_graded=False,
            updated_at=now,
        )
        MockAnswer.objects.create(
            id=f"{attempt_id}-s1",
            attempt=attempt,
            question=self.qs["s1"],
            response="",
            audio_key="speaking_submissions/test.wav",
            is_graded=False,
            updated_at=now,
        )
        if assigned:
            HomeworkSubmission.objects.create(
                assignment=self.assignment,
                student=student.user,
                attempt_id=attempt.id,
                source="exam_attempt",
                status="submitted",
            )
        return attempt

    def test_ielts_overall_band_rounding_rules(self):
        # .25 -> .5, .75 -> next whole band
        self.assertEqual(ielts_overall_band([7.0, 6.5, 6.0, 5.5], full_test=True), 6.5)  # 6.25 -> 6.5
        self.assertEqual(ielts_overall_band([7.0, 7.0, 6.5, 6.5], full_test=True), 7.0)  # 6.75 -> 7.0
        self.assertEqual(ielts_overall_band([6.0, 6.0, 6.5, 6.0], full_test=True), 6.0)  # 6.125 -> 6.0
        self.assertEqual(ielts_overall_band([7.0, 6.5, 6.5, 6.5], full_test=True), 6.5)  # 6.625 -> 6.5

    def test_teacher_grading_recalculates_overall_band_and_updates_status(self):
        # L: 30/40 = Band 7.0; R: 27/40 = Band 6.5
        attempt = self._create_submitted_attempt("m3-att-1", self.student1, l_correct=30, r_correct=27)
        teacher_client = _client_for(self.teacher)

        # Grade Writing Task 1 -> 6.0
        res1 = teacher_client.post(
            f"/v1/mock/attempts/{attempt.id}/grade",
            data=json.dumps({
                "questionId": self.qs["w1"].id,
                "rubricScores": {"ta": 6.0, "cc": 6.0, "lr": 6.0, "gra": 6.0},
                "feedback": "Clear overview of main trends.",
            }),
            content_type="application/json",
        )
        self.assertEqual(res1.status_code, 201)
        self.assertEqual(res1.json()["data"]["status"], "grading")

        # Grade Writing Task 2 -> 6.0 (Writing overall = (6.0 + 2*6.0)/3 = 6.0)
        res2 = teacher_client.post(
            f"/v1/mock/attempts/{attempt.id}/grade",
            data=json.dumps({
                "questionId": self.qs["w2"].id,
                "rubricScores": {"ta": 6.0, "cc": 6.0, "lr": 6.0, "gra": 6.0},
                "feedback": "Well-structured argument.",
            }),
            content_type="application/json",
        )
        self.assertEqual(res2.status_code, 201)
        self.assertEqual(res2.json()["data"]["sectionBands"]["writing"], 6.0)

        # Grade Speaking -> 5.5
        # L=7.0, R=6.5, W=6.0, S=5.5 => avg = 6.25 => rounds up to 6.5!
        res3 = teacher_client.post(
            f"/v1/mock/attempts/{attempt.id}/grade",
            data=json.dumps({
                "questionId": self.qs["s1"].id,
                "rubricScores": {"fluency": 5.5, "lexical": 5.5, "grammar": 5.5, "pronunciation": 5.5},
                "feedback": "Good fluency; work on lexical variety.",
            }),
            content_type="application/json",
        )
        self.assertEqual(res3.status_code, 201)
        payload = res3.json()["data"]
        self.assertEqual(payload["status"], "completed")
        self.assertEqual(payload["sectionBands"]["listening"], 7.0)
        self.assertEqual(payload["sectionBands"]["reading"], 6.5)
        self.assertEqual(payload["sectionBands"]["writing"], 6.0)
        self.assertEqual(payload["sectionBands"]["speaking"], 5.5)
        self.assertEqual(payload["overallBand"], 6.5)
        self.assertEqual(payload["cefrLevel"], "B2")

        # Verify persisted on attempt and visible to student
        attempt.refresh_from_db()
        self.assertEqual(attempt.status, "completed")
        self.assertEqual(attempt.overall_band, 6.5)

        student_client = _client_for(self.student1_user)
        detail = student_client.get(f"/v1/mock/attempts/{attempt.id}")
        self.assertEqual(detail.status_code, 200)
        detail_data = detail.json()["data"]
        self.assertEqual(detail_data["status"], "completed")
        self.assertEqual(detail_data["overallBand"], 6.5)

    def test_teacher_gradebook_lists_all_students_with_filters_and_privacy(self):
        # Student 1: graded (L 7.0, R 6.5, W 7.0, S 6.5 => avg 6.75 => Overall 7.0)
        att1 = self._create_submitted_attempt("m3-gb-1", self.student1, l_correct=30, r_correct=27)
        att1.status = "completed"
        att1.raw_scores = {"listening": {"score": 30, "max": 40}, "reading": {"score": 27, "max": 40}}
        att1.section_bands = {"listening": 7.0, "reading": 6.5, "writing": 7.0, "speaking": 6.5}
        att1.overall_band = 7.0
        att1.cefr_level = "C1"
        att1.save()

        # Student 2: pending grade (L 23/40 = 6.0, R 19/40 = 5.5)
        att2 = self._create_submitted_attempt("m3-gb-2", self.student2, l_correct=23, r_correct=19)
        att2.raw_scores = {"listening": {"score": 23, "max": 40}, "reading": {"score": 19, "max": 40}}
        att2.section_bands = {"listening": 6.0, "reading": 5.5}
        att2.save()

        # Other teacher's student (unassigned to self.teacher -> must NOT appear for self.teacher)
        att3 = self._create_submitted_attempt(
            "m3-gb-3", self.other_student, l_correct=35, r_correct=35, assigned=False,
        )
        att3.status = "completed"
        att3.overall_band = 8.0
        att3.save()

        teacher_client = _client_for(self.teacher)
        res = teacher_client.get("/v1/teacher/exam-gradebook")
        self.assertEqual(res.status_code, 200)
        data = res.json()["data"]

        # Teacher only sees their 2 authorized students
        self.assertEqual(data["summary"]["total"], 2)
        self.assertEqual(data["summary"]["needsGrading"], 1)
        self.assertEqual(data["summary"]["graded"], 1)
        self.assertEqual(data["summary"]["averageBand"], 7.0)

        rows_by_id = {r["attemptId"]: r for r in data["rows"]}
        self.assertIn(att1.id, rows_by_id)
        self.assertIn(att2.id, rows_by_id)
        self.assertNotIn(att3.id, rows_by_id)

        r1 = rows_by_id[att1.id]
        self.assertEqual(r1["studentName"], "Dilshod Karimov")
        self.assertEqual(r1["groupName"], "IELTS Intensive A")
        self.assertEqual(r1["listening"]["band"], 7.0)
        self.assertEqual(r1["listening"]["raw"], 30)
        self.assertEqual(r1["reading"]["band"], 6.5)
        self.assertEqual(r1["writing"]["band"], 7.0)
        self.assertEqual(r1["speaking"]["band"], 6.5)
        self.assertEqual(r1["overallBand"], 7.0)
        self.assertEqual(r1["gradingStatus"], "graded")

        # Filter: needs_grading
        pending_res = teacher_client.get("/v1/teacher/exam-gradebook?status=needs_grading")
        self.assertEqual(pending_res.status_code, 200)
        pending_rows = pending_res.json()["data"]["rows"]
        self.assertEqual(len(pending_rows), 1)
        self.assertEqual(pending_rows[0]["attemptId"], att2.id)

        # Search by student name
        search_res = teacher_client.get("/v1/teacher/exam-gradebook?search=malika")
        self.assertEqual(len(search_res.json()["data"]["rows"]), 1)
        self.assertEqual(search_res.json()["data"]["rows"][0]["studentName"], "Malika Umarova")

        # Admin sees all 3 attempts including att3
        admin_client = _client_for(self.admin)
        admin_res = admin_client.get("/v1/teacher/exam-gradebook?sort=band_desc")
        self.assertEqual(admin_res.status_code, 200)
        admin_rows = admin_res.json()["data"]["rows"]
        self.assertEqual(len(admin_rows), 3)
        self.assertEqual(admin_rows[0]["attemptId"], att3.id)  # 8.0 highest first
