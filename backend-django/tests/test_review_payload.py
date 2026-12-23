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


@pytest.mark.django_db
def test_single_file_listening_review_audio_payload_and_stream(tmp_path, settings):
    """Single-file full-mock Listening exams resolve review-safe audio URLs on all parts and stream cleanly on completed attempts."""
    from apps.core.exam_import_service import save_listening_timestamps_in_tx

    settings.MEDIA_ROOT = str(tmp_path)
    audio_rel = "mock/test2-full-listening.mp3"
    audio_file = tmp_path / audio_rel
    audio_file.parent.mkdir(parents=True, exist_ok=True)
    audio_bytes = b"ID3" + (b"\x00" * 512)
    audio_file.write_bytes(audio_bytes)

    student = User.objects.create(
        id=str(uuid4()),
        name="Review Audio Student",
        phone=f"+99890{str(uuid4().int)[:7]}",
        password_hash="x",
        role="student",
        is_active=True,
        created_at=timezone.now(),
        updated_at=timezone.now(),
    )
    StudentProfile.objects.create(
        user=student,
        available_programs=["IELTS"],
        is_approved=True,
        link_code=f"RA{str(uuid4().int)[:6]}",
        current_points=0,
        game_qualified=False,
        created_at=timezone.now(),
    )

    exam = MockExam.objects.create(
        id=str(uuid4()),
        title="IELTS Academic Full Mock — Test 2",
        type="ielts_academic",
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
    grp1 = MockQuestionGroup.objects.create(
        id=str(uuid4()),
        section=sec,
        sort_order=1,
        part_number=1,
        title="Part 1",
        audio_key=audio_rel,
        audio_duration_sec=1800,
        audio_play_limit=1,
        created_at=timezone.now(),
    )
    grp2 = MockQuestionGroup.objects.create(
        id=str(uuid4()),
        section=sec,
        sort_order=2,
        part_number=2,
        title="Part 2",
        audio_key=None,
        audio_play_limit=1,
        created_at=timezone.now(),
    )
    q1 = MockQuestion.objects.create(
        id=str(uuid4()),
        group=grp1,
        number=1,
        sort_order=1,
        type="short_answer",
        prompt="Name: ___",
        correct_answers=["Alice"],
        points=1,
        audio_start_sec=45.0,
        created_at=timezone.now(),
    )
    MockQuestion.objects.create(
        id=str(uuid4()),
        group=grp2,
        number=11,
        sort_order=1,
        type="short_answer",
        prompt="Place: ___",
        correct_answers=["Garden"],
        points=1,
        audio_start_sec=410.0,
        created_at=timezone.now(),
    )

    save_listening_timestamps_in_tx(
        exam_id=exam.id,
        section_id=sec.id,
        timestamps=[
            {"partNumber": 1, "groupId": grp1.id, "startSec": 0, "endSec": 360},
            {"partNumber": 2, "groupId": grp2.id, "startSec": 360, "endSec": 780},
        ],
        audio_key=audio_rel,
        duration_sec=1800,
        first_group_id=grp1.id,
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
        flow_mode="full_test",
        raw_scores={"listening": {"score": 1, "max": 2}},
        anti_cheat_count=0,
    )
    MockAnswer.objects.create(
        id=str(uuid4()),
        attempt=attempt,
        question=q1,
        response="Alice",
        is_correct=True,
        score=1,
        is_graded=True,
        updated_at=now,
    )

    client = APIClient()
    client.force_authenticate(
        user=SimpleNamespace(id=student.id, role="student", name=student.name, is_authenticated=True)
    )
    resp = client.get(f"/api/v1/mock/attempts/{attempt.id}")
    assert resp.status_code == 200
    data = resp.json()["data"]

    assert data["listeningAudioDurationSec"] == 1800
    assert len(data["listeningTimestamps"]) == 2
    # Must point to the authenticated review stream, NOT the in_progress-only /mock/groups/<id>/audio endpoint
    assert f"/mock/attempts/{attempt.id}/review/audio/{grp1.id}" in data["listeningAudioUrl"]
    groups_out = data["sections"][0]["groups"]
    assert groups_out[0]["reviewAudioUrl"].endswith(f"/mock/attempts/{attempt.id}/review/audio/{grp1.id}")
    assert groups_out[1]["reviewAudioUrl"].endswith(f"/mock/attempts/{attempt.id}/review/audio/{grp1.id}")
    assert groups_out[0]["audioDurationSec"] == 1800

    # Streaming both grp1 and grp2 (via MockListeningConfig fallback) works on completed attempt
    stream1 = client.get(f"/api/v1/mock/attempts/{attempt.id}/review/audio/{grp1.id}")
    assert stream1.status_code == 200
    assert stream1["Accept-Ranges"] == "bytes"
    assert b"".join(stream1.streaming_content) == audio_bytes

    stream2 = client.get(f"/api/v1/mock/attempts/{attempt.id}/review/audio/{grp2.id}")
    assert stream2.status_code == 200
    assert b"".join(stream2.streaming_content) == audio_bytes

