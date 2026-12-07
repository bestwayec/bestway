"""Milestone 3 backend tests: Telegram proctor alerts (async, safe, rate-limited) and Gradebook integrity badges."""
from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from django.db import connection, transaction
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core import groups, proctoring, proctoring_alerts
from apps.core.models import Cohort, HomeworkAssignment, ProctorAttemptState, ProctorEvent
from apps.legacy_schema.models import (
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
    Setting,
    StudentProfile,
    User,
)

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture
def pg_m3_tables():
    models = (
        User,
        Group,
        StudentProfile,
        Notification,
        AuditLog,
        Setting,
        MockExam,
        MockSection,
        MockQuestionGroup,
        MockQuestion,
        MockAttempt,
        MockAnswer,
        MockCheatEvent,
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


def _make_user(role="student", name="User", telegram_chat_id=None):
    uid = str(uuid4())
    digits = "".join(ch for ch in uid if ch.isdigit())[:7].ljust(7, "3")
    user = User.objects.create(
        id=uid,
        name=name,
        phone=f"+99893{digits}",
        password_hash="hashed",
        role=role,
        is_active=True,
        telegram_chat_id=telegram_chat_id,
        created_at=timezone.now(),
        updated_at=timezone.now(),
    )
    if role == "student":
        with connection.cursor() as cursor:
            cursor.execute(
                """INSERT INTO "StudentProfile"
                    ("userId", "availablePrograms", "activeProgram", "isApproved",
                     "currentPoints", "gameQualified", "linkCode", "createdAt")
                   VALUES (%s, '{IELTS,MULTILEVEL}', 'IELTS', true, 0, false, %s, NOW())""",
                [uid, uid[:8].upper()],
            )
    return user


def _auth(user):
    client = APIClient()
    client.force_authenticate(
        user=SimpleNamespace(id=user.id, role=user.role, name=user.name, is_authenticated=True)
    )
    return client


def test_telegram_alerts_graceful_noop_formatting_and_rate_limit(pg_m3_tables, monkeypatch):
    admin = _make_user("admin", "Admin")
    teacher = _make_user("teacher", "Teacher Proctor", telegram_chat_id="987654321")
    student = _make_user("student", "Sardorbek Karimov")
    group = Group.objects.create(id=str(uuid4()), name="IELTS Intensive B2", teacher=teacher, created_at=timezone.now())
    groups.add_student(admin, group.id, student.id)

    exam = MockExam.objects.create(
        id=str(uuid4()),
        type="ielts_academic",
        title="Cambridge 18 Test 2",
        is_published=True,
        is_demo=False,
        price=0,
        is_free_for_approved=True,
        created_at=timezone.now(),
        updated_at=timezone.now(),
        profile="full_mock",
        content_version=1,
    )
    attempt = MockAttempt.objects.create(
        id=str(uuid4()),
        exam=exam,
        student_id=student.id,
        status="in_progress",
        started_at=timezone.now(),
        mode="timed",
        flow_mode="full_test",
        current_skill="reading",
        anti_cheat_count=0,
    )

    state = proctoring.get_or_init_state(attempt, is_strict=True)
    state.strike_count = 2
    state.max_strikes = 3
    state.save()

    high_event = ProctorEvent.objects.create(
        attempt=attempt,
        student=student,
        exam=exam,
        group=group,
        event_type="PASTE_ATTEMPT",
        severity="HIGH",
        skill="reading",
        question_ref="Reading Q17",
        away_duration_ms=14000,
        strike_delta=1,
        risk_delta=30,
    )

    # 1. Unconfigured TELEGRAM_BOT_TOKEN => graceful no-op (False, no crash)
    monkeypatch.delenv("TELEGRAM_BOT_TOKEN", raising=False)
    monkeypatch.delenv("PROCTOR_TELEGRAM_CHAT_ID", raising=False)
    sent_calls = []
    assert proctoring_alerts.dispatch_proctor_telegram_alert(
        attempt=attempt,
        state=state,
        event=high_event,
        group_id=group.id,
        supervisor_id=teacher.id,
        sync=True,
        sender=lambda *args: sent_calls.append(args),
    ) is False
    assert sent_calls == []

    # 2. Configured token => sends formatted message with all required fields
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "test-bot-token")
    t0 = timezone.now()
    dispatched = proctoring_alerts.dispatch_proctor_telegram_alert(
        attempt=attempt,
        state=state,
        event=high_event,
        group_id=group.id,
        supervisor_id=teacher.id,
        now=t0,
        sync=True,
        sender=lambda *args: sent_calls.append(args),
    )
    assert dispatched is True
    assert len(sent_calls) == 1
    token, chat_id, text, live_url = sent_calls[0]
    assert token == "test-bot-token"
    assert chat_id == "987654321"
    assert "Sardorbek Karimov" in text
    assert "IELTS Intensive B2" in text
    assert "Cambridge 18 Test 2" in text
    assert "PASTE_ATTEMPT" in text
    assert "2/3" in text
    assert "14s" in text
    assert "Reading Q17" in text
    assert f"/teacher/results?tab=proctor&attempt={attempt.id}" in live_url

    # 3. Rate limit: another HIGH event within 20s is suppressed
    dispatched_again = proctoring_alerts.dispatch_proctor_telegram_alert(
        attempt=attempt,
        state=state,
        event=high_event,
        group_id=group.id,
        supervisor_id=teacher.id,
        now=t0 + timedelta(seconds=5),
        sync=True,
        sender=lambda *args: sent_calls.append(args),
    )
    assert dispatched_again is False
    assert len(sent_calls) == 1

    # 4. LOW severity brief blur never sends Telegram alert
    low_event = ProctorEvent.objects.create(
        attempt=attempt,
        student=student,
        exam=exam,
        group=group,
        event_type="WINDOW_BLUR",
        severity="LOW",
        skill="reading",
        question_ref="Reading Q18",
        away_duration_ms=900,
    )
    assert proctoring_alerts.should_send_telegram_alert(state, low_event, now=t0 + timedelta(seconds=60)) is False

    # 5. CRITICAL auto-lock bypasses rate limit immediately
    state.is_proctor_locked = True
    state.lock_reason = "Strike limit reached (3/3)"
    state.strike_count = 3
    crit_event = ProctorEvent.objects.create(
        attempt=attempt,
        student=student,
        exam=exam,
        group=group,
        event_type="TAB_CLOSED",
        severity="CRITICAL",
        skill="reading",
        question_ref="Reading Q19",
    )
    assert proctoring_alerts.dispatch_proctor_telegram_alert(
        attempt=attempt,
        state=state,
        event=crit_event,
        group_id=group.id,
        supervisor_id=teacher.id,
        now=t0 + timedelta(seconds=6),
        sync=True,
        sender=lambda *args: sent_calls.append(args),
    ) is True
    assert len(sent_calls) == 2


def test_gradebook_exposes_proctor_integrity_badges(pg_m3_tables):
    admin = _make_user("admin", "Admin")
    teacher = _make_user("teacher", "Teacher Gradebook")
    student = _make_user("student", "Madina Aliyeva")
    group = Group.objects.create(id=str(uuid4()), name="IELTS C1", teacher=teacher, created_at=timezone.now())
    groups.add_student(admin, group.id, student.id)

    exam = MockExam.objects.create(
        id=str(uuid4()),
        type="ielts_academic",
        title="IELTS Mock 9",
        is_published=True,
        is_demo=False,
        price=0,
        is_free_for_approved=True,
        created_at=timezone.now(),
        updated_at=timezone.now(),
        profile="full_mock",
        content_version=1,
    )
    cohort = Cohort.objects.create(id=str(uuid4()), classroom=group, teacher=teacher, name="C1", invite_code="C1CODE")
    hw = HomeworkAssignment.objects.create(
        id=str(uuid4()),
        cohort=cohort,
        title="Mock HW",
        exam=exam,
        deadline=timezone.now() + timedelta(days=1),
    )
    from apps.core.homework_scoring import ASSIGNMENT_KEY
    attempt = MockAttempt.objects.create(
        id=str(uuid4()),
        exam=exam,
        student_id=student.id,
        status="completed",
        started_at=timezone.now() - timedelta(hours=1),
        submitted_at=timezone.now(),
        finished_at=timezone.now(),
        mode="timed",
        flow_mode="full_test",
        media_state={ASSIGNMENT_KEY: hw.id},
        anti_cheat_count=2,
    )
    ProctorAttemptState.objects.create(
        attempt=attempt,
        is_strict=True,
        strike_count=2,
        max_strikes=3,
        risk_score=65,
        away_total_ms=11000,
        integrity_status="FLAGGED",
        is_proctor_locked=False,
    )

    resp = _auth(teacher).get("/api/v1/teacher/exam-gradebook/")
    assert resp.status_code == 200
    rows = resp.json()["data"]["rows"]
    row = next(r for r in rows if r["attemptId"] == attempt.id)
    assert row["integrityStatus"] == "FLAGGED"
    assert row["strikeCount"] == 2
    assert row["riskScore"] == 65
    assert row["awayTotalMs"] == 11000
    assert row["isProctorLocked"] is False
