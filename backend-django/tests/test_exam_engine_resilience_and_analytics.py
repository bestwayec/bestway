"""Regression tests for Milestone 2 & 3:
- Student weak-area analytics aggregation accuracy across Mock (IELTS, SAT) and Entry Exams
- Zero N+1 bounded query count on GET /v1/student/exam-analytics
- O(1) bounded query count regression guards on mock_attempts.save_answers(),
  mock_submissions.band_tables(), and mock_grading.grade()
"""
from __future__ import annotations

from datetime import datetime, timezone as dt_tz
from types import SimpleNamespace
from uuid import uuid4

import pytest
from django.db import connection, transaction
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from apps.core import mock_attempts, mock_grading, mock_submissions
from apps.core.models import EntryExamAttempt
from apps.core.student_exam_analytics import get_student_exam_analytics
from apps.legacy_schema.models import (
    MockAnswer,
    MockAttempt,
    MockExam,
    MockQuestion,
    MockQuestionGroup,
    MockSection,
    Setting,
    StudentProfile,
    User,
)


@pytest.fixture
def analytics_tables():
    models = (
        User,
        StudentProfile,
        Setting,
        MockExam,
        MockSection,
        MockQuestionGroup,
        MockQuestion,
        MockAttempt,
        MockAnswer,
    )
    existing = set(connection.introspection.table_names())
    created = []
    for model in models:
        if model._meta.db_table not in existing:
            with connection.schema_editor() as editor:
                editor.create_model(model)
            created.append(model)
    try:
        with transaction.atomic():
            yield
            transaction.set_rollback(True)
    finally:
        for model in reversed(created):
            with connection.schema_editor() as editor:
                editor.delete_model(model)


def _make_user(role: str, name: str) -> User:
    now = datetime.now(dt_tz.utc)
    user = User.objects.create(
        id=str(uuid4()),
        name=name,
        phone=f"+99890{str(uuid4().int)[:7]}",
        email=None,
        password_hash="not-used",
        role=role,
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    if role == "student":
        StudentProfile.objects.create(
            user=user,
            available_programs=["IELTS", "MULTILEVEL"],
            active_program="IELTS",
            is_approved=True,
            current_points=0,
            link_code=f"L{str(uuid4().int)[:7]}",
            created_at=now,
            game_qualified=False,
        )
    return user


def _client_for(user: User) -> APIClient:
    client = APIClient()
    client.force_authenticate(
        user=SimpleNamespace(id=user.id, role=user.role, name=user.name, is_authenticated=True)
    )
    return client


def _make_exam_with_questions(
    *,
    exam_type: str,
    title: str,
    skill: str,
    q_specs: list[tuple[str, str]],
) -> tuple[MockExam, list[MockQuestion]]:
    now = datetime.now(dt_tz.utc)
    exam = MockExam.objects.create(
        id=str(uuid4()),
        type=exam_type,
        title=title,
        is_published=True,
        is_demo=False,
        price=0,
        is_free_for_approved=True,
        created_at=now,
        updated_at=now,
        profile="STANDARD",
        content_version=1,
    )
    section = MockSection.objects.create(
        id=str(uuid4()),
        exam=exam,
        skill=skill,
        sort_order=0,
    )
    group = MockQuestionGroup.objects.create(
        id=str(uuid4()),
        section=section,
        sort_order=0,
        title=f"{title} Group",
        audio_play_limit=0,
        created_at=now,
    )
    questions: list[MockQuestion] = []
    for idx, (q_type, correct_answer) in enumerate(q_specs, start=1):
        questions.append(
            MockQuestion.objects.create(
                id=str(uuid4()),
                group=group,
                number=idx,
                sort_order=idx - 1,
                type=q_type,
                prompt=f"Question {idx}",
                correct_answers=[correct_answer],
                points=1,
                created_at=now,
            )
        )
    return exam, questions


@pytest.mark.django_db(transaction=True)
class TestStudentExamAnalytics:
    def test_aggregates_mock_and_entry_exam_weak_areas_accurately(self, analytics_tables):
        student = _make_user("student", "Malika")
        other_student = _make_user("student", "Sardor")
        now = datetime.now(dt_tz.utc)

        # 1. IELTS Academic Reading exam with TFNG (1/4 = 25%), Matching Headings (1/3 = 33%), Gap Fill (3/3 = 100%)
        ielts_exam, ielts_qs = _make_exam_with_questions(
            exam_type="ielts_academic",
            title="IELTS Academic Mock 7",
            skill="reading",
            q_specs=[
                ("true_false_notgiven", "TRUE"),
                ("true_false_notgiven", "FALSE"),
                ("true_false_notgiven", "NOT GIVEN"),
                ("true_false_notgiven", "TRUE"),
                ("matching_headings", "i"),
                ("matching_headings", "ii"),
                ("matching_headings", "iii"),
                ("sentence_completion", "solar"),
                ("note_completion", "wind"),
                ("summary_completion", "hydro"),
            ],
        )
        ielts_attempt = MockAttempt.objects.create(
            id=str(uuid4()),
            exam=ielts_exam,
            student_id=student.id,
            status="completed",
            started_at=now,
            finished_at=now,
            submitted_at=now,
            anti_cheat_count=0,
            mode="timed",
        )
        outcomes = [True, False, False, False, True, False, False, True, True, True]
        for q, ok in zip(ielts_qs, outcomes):
            MockAnswer.objects.create(
                id=str(uuid4()),
                attempt=ielts_attempt,
                question=q,
                response=q.correct_answers[0] if ok else "wrong",
                is_correct=ok,
                score=1.0 if ok else 0.0,
                is_graded=True,
                updated_at=now,
            )

        # Unfinished attempt & other student's attempt must NOT pollute student's analytics
        other_attempt = MockAttempt.objects.create(
            id=str(uuid4()),
            exam=ielts_exam,
            student_id=other_student.id,
            status="completed",
            started_at=now,
            finished_at=now,
            anti_cheat_count=0,
            mode="timed",
        )
        MockAnswer.objects.create(
            id=str(uuid4()),
            attempt=other_attempt,
            question=ielts_qs[0],
            response="wrong",
            is_correct=False,
            score=0.0,
            is_graded=True,
            updated_at=now,
        )

        # 2. SAT Math exam (1/2 = 50%)
        sat_exam, sat_qs = _make_exam_with_questions(
            exam_type="sat",
            title="Digital SAT Practice 1",
            skill="math_module_1",
            q_specs=[("math_spr", "42"), ("multiple_choice", "A")],
        )
        sat_attempt = MockAttempt.objects.create(
            id=str(uuid4()),
            exam=sat_exam,
            student_id=student.id,
            status="completed",
            started_at=now,
            finished_at=now,
            anti_cheat_count=0,
            mode="timed",
        )
        for q, ok in zip(sat_qs, [False, True]):
            MockAnswer.objects.create(
                id=str(uuid4()),
                attempt=sat_attempt,
                question=q,
                response="42" if ok else "0",
                is_correct=ok,
                score=1.0 if ok else 0.0,
                is_graded=True,
                updated_at=now,
            )

        # 3. Entry Exam attempt: Translation (0/2 = 0% - weakest!), Grammar Tenses (1/2 = 50%)
        entry_exam_id = str(uuid4())
        EntryExamAttempt.objects.create(
            id=str(uuid4()),
            exam_id=entry_exam_id,
            student_id=student.id,
            status="completed",
            started_at=now,
            submitted_at=now,
            evaluation_json={
                "examTitle": "IELTS Entry Exam A",
                "parts": {
                    "partA": {
                        "items": [
                            {"verdict": "incorrect", "score": 0.0, "maxScore": 2.0},
                            {"verdict": "pending", "score": 0.0, "maxScore": 2.0},
                        ]
                    },
                    "partB": {
                        "items": [
                            {"verdict": "incorrect", "score": 0.5, "maxScore": 2.0},
                        ]
                    },
                    "partC": {
                        "items": [
                            {"subsection": "tenses", "subsectionLabel": "Tenses", "isCorrect": False},
                            {"subsection": "tenses", "subsectionLabel": "Tenses", "isCorrect": True},
                        ]
                    },
                    "partD": {"items": []},
                },
            },
        )

        # Call endpoint and verify bounded queries (<= 2 SQL queries inside analytics)
        client = _client_for(student)
        with CaptureQueriesContext(connection) as ctx:
            res = client.get("/v1/student/exam-analytics")
        assert res.status_code == 200
        assert len(ctx) <= 2, f"Expected <=2 queries, got {len(ctx)}: {[q['sql'] for q in ctx]}"

        data = res.json()["data"]
        assert data["analyzedAttempts"] == 3
        # 10 (IELTS) + 2 (SAT) + 2 (Translation non-pending) + 2 (Grammar Tenses) = 16
        assert data["totalAnswered"] == 16
        assert data["correctCount"] == 7  # 5 + 1 + 0 + 1
        assert data["overallAccuracy"] == round(7 / 16 * 100)

        # Top 3 weakest areas sorted by lowest accuracy:
        # 1. Translation (0%, 0/2) -> /mock/general-english/<examId>
        # 2. TFNG (25%, 1/4) -> /mock/attempt/<ielts_attempt.id>?review=mistakes
        # 3. Matching Headings (33%, 1/3) -> /mock/attempt/<ielts_attempt.id>?review=mistakes
        weakest = data["weakestAreas"]
        assert len(weakest) == 3
        assert [w["key"] for w in weakest] == ["translation", "true_false_notgiven", "matching_headings"]
        assert [w["accuracy"] for w in weakest] == [0, 25, 33]
        assert weakest[0]["reviewUrl"] == f"/mock/general-english/{entry_exam_id}"
        assert weakest[1]["reviewUrl"] == f"/mock/attempt/{ielts_attempt.id}?review=mistakes"
        assert weakest[2]["reviewUrl"] == f"/mock/attempt/{ielts_attempt.id}?review=mistakes"

    def test_analytics_query_count_is_constant_zero_n_plus_one(self, analytics_tables):
        student = _make_user("student", "Olim")
        now = datetime.now(dt_tz.utc)
        exam, qs = _make_exam_with_questions(
            exam_type="ielts_academic",
            title="Scale Check Exam",
            skill="reading",
            q_specs=[("true_false_notgiven", "TRUE")] * 15,
        )

        # Create 5 completed attempts with 15 answers each (75 rows) + 4 entry exams
        for i in range(5):
            att = MockAttempt.objects.create(
                id=str(uuid4()),
                exam=exam,
                student_id=student.id,
                status="completed",
                started_at=now,
                finished_at=now,
                anti_cheat_count=0,
                mode="timed",
            )
            MockAnswer.objects.bulk_create([
                MockAnswer(
                    id=str(uuid4()),
                    attempt=att,
                    question=q,
                    response="TRUE" if idx % 2 == 0 else "FALSE",
                    is_correct=(idx % 2 == 0),
                    score=1.0 if idx % 2 == 0 else 0.0,
                    is_graded=True,
                    updated_at=now,
                )
                for idx, q in enumerate(qs)
            ])
        for i in range(4):
            EntryExamAttempt.objects.create(
                id=str(uuid4()),
                exam_id=str(uuid4()),
                student_id=student.id,
                status="completed",
                started_at=now,
                submitted_at=now,
                evaluation_json={
                    "examTitle": f"Entry {i}",
                    "parts": {
                        "partC": {"items": [{"subsection": "articles", "subsectionLabel": "Articles", "isCorrect": False}]}
                    },
                },
            )

        with CaptureQueriesContext(connection) as ctx:
            result = get_student_exam_analytics(SimpleNamespace(id=student.id))
        assert result["analyzedAttempts"] == 9
        assert result["totalAnswered"] == 79
        assert len(ctx) == 2, f"Expected exactly 2 SQL queries (zero N+1), got {len(ctx)}"


@pytest.mark.django_db(transaction=True)
class TestAttemptSaveAndGradeQueryCountGuards:
    def test_bulk_save_answers_query_count_is_o1_not_n_plus_one(self, analytics_tables):
        student = _make_user("student", "Timur")
        now = datetime.now(dt_tz.utc)
        exam, qs = _make_exam_with_questions(
            exam_type="ielts_academic",
            title="Bulk Save Perf Exam",
            skill="reading",
            q_specs=[("short_answer", f"ans{i}") for i in range(20)],
        )
        attempt = MockAttempt.objects.create(
            id=str(uuid4()),
            exam=exam,
            student_id=student.id,
            status="in_progress",
            started_at=now,
            anti_cheat_count=0,
            mode="practice",
        )
        actor = SimpleNamespace(id=student.id, role="student")

        # Save 5 answers in a single batch
        small_batch = [{"questionId": q.id, "response": f"v1-{i}"} for i, q in enumerate(qs[:5])]
        with CaptureQueriesContext(connection) as small_ctx:
            res_small = mock_attempts.save_answers(actor, attempt.id, small_batch)
        assert res_small is True or (isinstance(res_small, dict) and res_small.get("saved") in (True, 5))

        # Save all 20 answers in a single batch (5 updates + 15 inserts)
        large_batch = [{"questionId": q.id, "response": f"v2-{i}"} for i, q in enumerate(qs)]
        with CaptureQueriesContext(connection) as large_ctx:
            res_large = mock_attempts.save_answers(actor, attempt.id, large_batch)
        assert res_large is True or (isinstance(res_large, dict) and res_large.get("saved") in (True, 20))

        # O(1) bounded queries: 4 SELECTs + 1 bulk INSERT + 1 bulk UPDATE (6 non-savepoint SQL statements for 20 answers)
        real_sql = [q["sql"] for q in large_ctx if not q["sql"].startswith(("SAVEPOINT", "RELEASE SAVEPOINT"))]
        assert len(real_sql) <= 6, f"Expected <=6 O(1) SQL queries for 20 answers, got {len(real_sql)}: {[s[:80] for s in real_sql]}"
        assert MockAnswer.objects.filter(attempt=attempt).count() == 20

    def test_band_tables_and_submit_use_batched_o1_queries(self, analytics_tables):
        from unittest.mock import patch

        student = _make_user("student", "Aziz")
        now = datetime.now(dt_tz.utc)
        for key in ("ieltsBandListening", "ieltsBandReadingAcademic", "ieltsBandReadingGeneral"):
            Setting.objects.create(key=key, value=[[0, 4.0], [20, 6.0], [35, 8.0]])

        with CaptureQueriesContext(connection) as table_ctx:
            tables = mock_submissions.band_tables()
        assert len(table_ctx) == 1, f"band_tables should use 1 query, got {len(table_ctx)}"
        assert "listening" in tables
        assert "readingAcademic" in tables
        assert "readingGeneral" in tables

        exam, qs = _make_exam_with_questions(
            exam_type="ielts_academic",
            title="Bulk Submit Perf Exam",
            skill="reading",
            q_specs=[("short_answer", f"ok{i}") for i in range(12)],
        )
        attempt = MockAttempt.objects.create(
            id=str(uuid4()),
            exam=exam,
            student_id=student.id,
            status="in_progress",
            started_at=now,
            anti_cheat_count=0,
            mode="practice",
        )
        MockAnswer.objects.bulk_create([
            MockAnswer(
                id=str(uuid4()),
                attempt=attempt,
                question=q,
                response=f"ok{i}",
                is_graded=False,
                updated_at=now,
            )
            for i, q in enumerate(qs)
        ])

        actor = SimpleNamespace(id=student.id, role="student")
        with patch("apps.core.mock_submission_handoff.record") as mock_handoff:
            with CaptureQueriesContext(connection) as submit_ctx:
                result = mock_submissions.submit(actor, attempt.id)

        assert result["status"] == "completed"
        assert result["rawScores"]["reading"] == {"score": 12, "max": 12}
        assert mock_handoff.called
        # Bounded O(1) SQL queries for 12 answers (no per-answer UPDATE or per-setting SELECT)
        assert len(submit_ctx) <= 12, f"Expected O(1) bounded queries to submit 12 answers, got {len(submit_ctx)}: {[q['sql'][:80] for q in submit_ctx]}"
        assert MockAnswer.objects.filter(attempt=attempt, is_correct=True, is_graded=True).count() == 12
