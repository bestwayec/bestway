"""Milestone 4 lightweight backend test: completed attempt review payload exposes userAnswer, correctAnswers, isCorrect, and status."""
from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from django.db import connection, transaction
from django.utils import timezone
from rest_framework.test import APIClient

from apps.legacy_schema.models import (
    AssessmentEvaluation,
    AssessmentJob,
    MockAnswer,
    MockAttempt,
    MockExam,
    MockQuestion,
    MockQuestionGroup,
    MockSection,
    SpeechTranscript,
    StudentProfile,
    User,
)

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture
def pg_review_tables():
    models = (
        User,
        StudentProfile,
        MockExam,
        MockSection,
        MockQuestionGroup,
        MockQuestion,
        MockAttempt,
        MockAnswer,
        AssessmentJob,
        AssessmentEvaluation,
        SpeechTranscript,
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


def test_completed_attempt_detail_exposes_clean_review_payload(pg_review_tables):
    uid = str(uuid4())
    student = User.objects.create(
        id=uid,
        name="Review Student",
        phone="+998941234567",
        password_hash="hashed",
        role="student",
        is_active=True,
        created_at=timezone.now(),
        updated_at=timezone.now(),
    )
    with connection.cursor() as cursor:
        cursor.execute(
            """INSERT INTO "StudentProfile"
                ("userId", "availablePrograms", "activeProgram", "isApproved",
                 "currentPoints", "gameQualified", "linkCode", "createdAt")
               VALUES (%s, '{IELTS,MULTILEVEL}', 'IELTS', true, 0, false, %s, NOW())""",
            [uid, uid[:8].upper()],
        )

    exam = MockExam.objects.create(
        id=str(uuid4()),
        type="ielts_academic",
        title="IELTS Academic Review Test",
        is_published=True,
        is_demo=False,
        price=0,
        is_free_for_approved=True,
        created_at=timezone.now(),
        updated_at=timezone.now(),
        profile="full_mock",
        content_version=1,
    )
    sec = MockSection.objects.create(
        id=str(uuid4()),
        exam=exam,
        skill="listening",
        title="Listening",
        sort_order=1,
        duration_minutes=30,
    )
    grp = MockQuestionGroup.objects.create(
        id=str(uuid4()),
        section=sec,
        sort_order=1,
        part_number=1,
        title="Part 1 Notes",
        audio_script="NARRATOR: You will hear a lecture.\nLECTURER: The famous composer wrote three symphonies.",
        audio_key="public/mock/part1.mp3",
        audio_play_limit=1,
        created_at=timezone.now(),
    )
    q1 = MockQuestion.objects.create(
        id=str(uuid4()),
        group=grp,
        number=1,
        sort_order=1,
        type="short_answer",
        prompt="Occupation: ___",
        correct_answers=["composer"],
        accepted_variants=["a composer"],
        points=1,
        created_at=timezone.now(),
    )
    q2 = MockQuestion.objects.create(
        id=str(uuid4()),
        group=grp,
        number=2,
        sort_order=2,
        type="short_answer",
        prompt="Number of works: ___",
        correct_answers=["three"],
        accepted_variants=["3"],
        points=1,
        created_at=timezone.now(),
    )
    q3 = MockQuestion.objects.create(
        id=str(uuid4()),
        group=grp,
        number=3,
        sort_order=3,
        type="short_answer",
        prompt="City: ___",
        correct_answers=["Vienna"],
        points=1,
        created_at=timezone.now(),
    )

    now = timezone.now()
    attempt = MockAttempt.objects.create(
        id=str(uuid4()),
        exam=exam,
        student_id=student.id,
        status="completed",
        started_at=now - timedelta(minutes=30),
        submitted_at=now,
        finished_at=now,
        mode="practice",
        flow_mode="single_skill",
        raw_scores={"listening": {"score": 1, "max": 3}},
        anti_cheat_count=0,
    )
    MockAnswer.objects.create(
        id=str(uuid4()),
        attempt=attempt,
        question=q1,
        response="musician",
        is_correct=False,
        score=0,
        is_graded=True,
        updated_at=now,
    )
    MockAnswer.objects.create(
        id=str(uuid4()),
        attempt=attempt,
        question=q2,
        response="three",
        is_correct=True,
        score=1,
        is_graded=True,
        updated_at=now,
    )
    # q3 deliberately left unanswered

    client = APIClient()
    client.force_authenticate(
        user=SimpleNamespace(id=student.id, role="student", name=student.name, is_authenticated=True)
    )
    resp = client.get(f"/api/v1/mock/attempts/{attempt.id}")
    assert resp.status_code == 200

    data = resp.json()["data"]
    assert data["answerDisclosure"]["disclosed"] is True
    group_out = data["sections"][0]["groups"][0]
    assert "NARRATOR:" in group_out["audioScript"]
    assert group_out["reviewAudioUrl"].endswith(f"/mock/attempts/{attempt.id}/review/audio/{grp.id}")

    qs = {q["id"]: q for q in group_out["questions"]}
    assert qs[q1.id]["userAnswer"] == "musician"
    assert qs[q1.id]["status"] == "wrong"
    assert qs[q1.id]["isCorrect"] is False
    assert qs[q1.id]["canonicalAnswer"] == "composer"
    assert qs[q1.id]["correctAnswers"] == ["composer", "a composer"]

    assert qs[q2.id]["userAnswer"] == "three"
    assert qs[q2.id]["status"] == "correct"
    assert qs[q2.id]["isCorrect"] is True

    assert qs[q3.id]["userAnswer"] == ""
    assert qs[q3.id]["status"] == "unanswered"
    assert qs[q3.id]["canonicalAnswer"] == "Vienna"
