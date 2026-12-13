"""Milestone 1 tests: Server-Authoritative Strict Proctoring v2, coalescing, 423 lock enforcement, heartbeat, and teacher actions."""
import json
from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from django.db import connection, transaction
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core import attempt_signature, groups, proctoring
from apps.core.models import (
    ProctorAttemptState,
    ProctorEvent,
    ProctorExamPolicy,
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
    MockExamImport,
    MockQuestion,
    MockQuestionGroup,
    MockSection,
    Notification,
    Setting,
    SpeechTranscript,
    StudentProfile,
    User,
)

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture
def pg_proctor_tables():
    models = (
        User,
        Group,
        StudentProfile,
        Notification,
        AuditLog,
        Setting,
        MockExam,
        MockExamImport,
        MockSection,
        MockQuestionGroup,
        MockQuestion,
        MockAttempt,
        MockAnswer,
        MockCheatEvent,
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


def _make_user(role="student", name="User"):
    uid = str(uuid4())
    digits = "".join(ch for ch in uid if ch.isdigit())[:7].ljust(7, "2")
    user = User.objects.create(
        id=uid,
        name=name,
        phone=f"+99892{digits}",
        password_hash="hashed",
        role=role,
        is_active=True,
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


def _setup_exam_attempt(mode="timed", student=None):
    student = student or _make_user("student", "Ali Valiyev")
    exam = MockExam.objects.create(
        id=str(uuid4()),
        type="ielts_academic",
        title="IELTS Academic Mock 1",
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
        skill="reading",
        title="Reading",
        sort_order=1,
        duration_minutes=60,
    )
    qg = MockQuestionGroup.objects.create(
        id=str(uuid4()),
        section=sec,
        sort_order=1,
        title="Passage 1",
        passage_text="Sample passage content.",
        audio_play_limit=1,
        created_at=timezone.now(),
    )
    q = MockQuestion.objects.create(
        id=str(uuid4()),
        group=qg,
        number=17,
        sort_order=1,
        type="short_answer",
        prompt="Question 17",
        correct_answers=["composer"],
        points=1,
        created_at=timezone.now(),
    )
    now = attempt_signature.truncate_to_millis(timezone.now())
    attempt = MockAttempt.objects.create(
        id=str(uuid4()),
        exam=exam,
        student_id=student.id,
        status="in_progress",
        started_at=now,
        mode=mode,
        deadline_at=now + timedelta(hours=1) if mode == "timed" else None,
        overall_deadline_at=now + timedelta(hours=1) if mode == "timed" else None,
        flow_mode="full_test" if mode == "timed" else "single_skill",
        current_skill="reading",
        anti_cheat_count=0,
    )
    return student, exam, q, attempt


def test_coalescing_1500ms_and_brief_blur_false_positive_shield(pg_proctor_tables):
    student, exam, q, attempt = _setup_exam_attempt(mode="timed")
    base = timezone.now()

    # 1. Brief accidental blur (<2000ms without fullscreen exit) => LOW telemetry, 0 strikes, CLEAN
    res_brief = proctoring.record_proctor_event(
        attempt,
        event_type="WINDOW_BLUR",
        skill="reading",
        question_ref="Reading Q17",
        away_duration_ms=1200,
        now=base,
    )
    assert res_brief["event"]["severity"] == "LOW"
    assert res_brief["event"]["strikeDelta"] == 0
    assert res_brief["state"]["strikeCount"] == 0
    assert res_brief["state"]["riskScore"] == 0
    assert res_brief["state"]["integrityStatus"] == "CLEAN"
    assert Notification.objects.count() == 0

    # 2. Clustered FULLSCREEN_EXIT + WINDOW_BLUR (>=3s) + TAB_HIDDEN (>=3s) within 1500ms => ONE strike!
    t1 = base + timedelta(seconds=10)
    r1 = proctoring.record_proctor_event(
        attempt, event_type="FULLSCREEN_EXIT", skill="reading", question_ref="Reading Q17", now=t1
    )
    r2 = proctoring.record_proctor_event(
        attempt,
        event_type="WINDOW_BLUR",
        skill="reading",
        question_ref="Reading Q17",
        away_duration_ms=4000,
        now=t1 + timedelta(milliseconds=300),
    )
    r3 = proctoring.record_proctor_event(
        attempt,
        event_type="TAB_HIDDEN",
        skill="reading",
        question_ref="Reading Q17",
        away_duration_ms=4000,
        now=t1 + timedelta(milliseconds=900),
    )

    assert r1["state"]["strikeCount"] == 1
    assert r1["coalesced"] is False
    assert r2["coalesced"] is True
    assert r2["state"]["strikeCount"] == 1
    assert r3["coalesced"] is True
    assert r3["state"]["strikeCount"] == 1
    assert ProctorEvent.objects.filter(attempt_id=attempt.id).count() == 4  # 1 brief + 3 clustered

    # 3. After >1500ms, a new sustained absence (>=3000ms) counts as strike 2
    t2 = t1 + timedelta(seconds=5)
    r4 = proctoring.record_proctor_event(
        attempt,
        event_type="TAB_HIDDEN",
        skill="reading",
        question_ref="Reading Q17",
        away_duration_ms=4500,
        now=t2,
    )
    assert r4["coalesced"] is False
    assert r4["state"]["strikeCount"] == 2
    assert r4["state"]["integrityStatus"] == "FLAGGED"
    assert r4["state"]["isLocked"] is False


def test_auto_lock_on_max_strikes_and_423_enforcement_and_practice_compat(pg_proctor_tables):
    student, exam, q, attempt = _setup_exam_attempt(mode="timed")
    ProctorExamPolicy.objects.create(exam_id=exam.id, strict_mode=True, max_strikes=2)
    client = _auth(student)

    # Answer save works before lock
    ok_resp = client.post(
        f"/api/v1/mock/attempts/{attempt.id}/answer",
        {"questionId": q.id, "response": "composer"},
        format="json",
    )
    assert ok_resp.status_code in (200, 201)

    t0 = timezone.now()
    proctoring.record_proctor_event(attempt, event_type="FULLSCREEN_EXIT", now=t0)
    r_lock = proctoring.record_proctor_event(
        attempt, event_type="PASTE_ATTEMPT", skill="writing", question_ref="Writing Task 2", now=t0 + timedelta(seconds=5)
    )
    assert r_lock["state"]["strikeCount"] == 2
    assert r_lock["state"]["isLocked"] is True
    assert r_lock["state"]["integrityStatus"] == "LOCKED"

    # Answer save MUST be rejected with HTTP 423 PROCTOR_LOCKED (single + bulk)
    locked_resp = client.post(
        f"/api/v1/mock/attempts/{attempt.id}/answer",
        {"questionId": q.id, "response": "hacked"},
        format="json",
    )
    assert locked_resp.status_code == 423
    body = locked_resp.json()
    assert body["error"]["code"] == "PROCTOR_LOCKED"

    bulk_resp = client.post(
        f"/api/v1/mock/attempts/{attempt.id}/answers",
        {"answers": [{"questionId": q.id, "response": "hacked2"}]},
        format="json",
    )
    assert bulk_resp.status_code == 423
    assert bulk_resp.json()["error"]["code"] == "PROCTOR_LOCKED"

    # Practice mode attempt remains 100% unaffected
    _, _, pq, practice_attempt = _setup_exam_attempt(mode="practice", student=student)
    p_resp = client.post(
        f"/api/v1/mock/attempts/{practice_attempt.id}/answer",
        {"questionId": pq.id, "response": "composer"},
        format="json",
    )
    assert p_resp.status_code in (200, 201)


def test_single_absence_over_15s_auto_locks(pg_proctor_tables):
    student, exam, q, attempt = _setup_exam_attempt(mode="timed")
    res = proctoring.record_proctor_event(
        attempt,
        event_type="WINDOW_BLUR",
        skill="reading",
        question_ref="Reading Q17",
        away_duration_ms=16500,
    )
    assert res["state"]["isLocked"] is True
    assert res["state"]["integrityStatus"] == "LOCKED"
    assert res["event"]["severity"] == "CRITICAL"


def test_sendbeacon_tab_closed_and_signature_security(pg_proctor_tables):
    student, exam, q, attempt = _setup_exam_attempt(mode="timed")
    anon = APIClient()

    # Forged / unsigned beacon rejected with 401
    bad = anon.post(
        f"/api/v1/mock/attempts/{attempt.id}/proctor/event/",
        data=json.dumps({"eventType": "TAB_CLOSED", "sessionSignature": "forged"}),
        content_type="text/plain;charset=UTF-8",
    )
    assert bad.status_code == 401

    # Valid sendBeacon with HMAC sessionSignature succeeds even with text/plain content type
    sig = attempt_signature.sign(attempt)
    good = anon.post(
        f"/api/v1/mock/attempts/{attempt.id}/proctor/event/",
        data=json.dumps({
            "eventType": "TAB_CLOSED",
            "skill": "reading",
            "questionRef": "Reading Q17",
            "sessionSignature": sig,
        }),
        content_type="text/plain;charset=UTF-8",
    )
    assert good.status_code == 201
    data = good.json()["data"]
    assert data["event"]["eventType"] == "TAB_CLOSED"
    assert data["event"]["severity"] == "CRITICAL"
    assert data["state"]["strikeCount"] == 1


def test_heartbeat_duplicate_session_and_offline_gap(pg_proctor_tables):
    student, exam, q, attempt = _setup_exam_attempt(mode="timed")
    client = _auth(student)

    # First heartbeat registers session token A
    hb1 = client.post(
        f"/api/v1/mock/attempts/{attempt.id}/proctor/heartbeat/",
        {"sessionToken": "session-token-AAA", "skill": "reading", "questionRef": "Reading Q17"},
        format="json",
    )
    assert hb1.status_code == 200
    d1 = hb1.json()["data"]
    assert d1["isLocked"] is False
    assert d1["duplicateSessionDetected"] is False

    # Simulate 25-second offline gap on same session token
    ProctorAttemptState.objects.filter(attempt_id=attempt.id).update(
        last_heartbeat_at=timezone.now() - timedelta(seconds=25)
    )
    hb_gap = client.post(
        f"/api/v1/mock/attempts/{attempt.id}/proctor/heartbeat/",
        {"sessionToken": "session-token-AAA", "skill": "reading", "questionRef": "Reading Q17"},
        format="json",
    )
    assert hb_gap.status_code == 200
    assert hb_gap.json()["data"]["offlineGapDetected"] is True
    assert ProctorEvent.objects.filter(attempt_id=attempt.id, event_type="OFFLINE_GAP").exists()

    # Different session token B while session A is active => DUPLICATE_SESSION + auto-lock
    hb_dup = client.post(
        f"/api/v1/mock/attempts/{attempt.id}/proctor/heartbeat/",
        {"sessionToken": "session-token-BBB", "skill": "reading", "questionRef": "Reading Q17"},
        format="json",
    )
    assert hb_dup.status_code == 200
    d_dup = hb_dup.json()["data"]
    assert d_dup["duplicateSessionDetected"] is True
    assert d_dup["isLocked"] is True
    assert ProctorEvent.objects.filter(attempt_id=attempt.id, event_type="DUPLICATE_SESSION").exists()


def test_teacher_proctor_permissions_and_controls(pg_proctor_tables):
    admin = _make_user("admin", "Admin")
    teacher_a = _make_user("teacher", "Teacher A")
    teacher_b = _make_user("teacher", "Teacher B")
    student = _make_user("student", "Student One")

    group_a = Group.objects.create(id=str(uuid4()), name="IELTS Group A", teacher=teacher_a, created_at=timezone.now())
    groups.add_student(admin, group_a.id, student.id)

    _, exam, q, attempt = _setup_exam_attempt(mode="timed", student=student)
    # Lock via duplicate session
    proctoring.record_proctor_event(attempt, event_type="DUPLICATE_SESSION", skill="reading", question_ref="Reading Q17")

    student_client = _auth(student)
    teacher_a_client = _auth(teacher_a)
    teacher_b_client = _auth(teacher_b)

    # Student and unrelated Teacher B are FORBIDDEN (403)
    assert student_client.post(f"/api/v1/mock/attempts/{attempt.id}/proctor/unlock/", {}, format="json").status_code == 403
    assert teacher_b_client.post(f"/api/v1/mock/attempts/{attempt.id}/proctor/unlock/", {}, format="json").status_code == 403
    assert teacher_b_client.get(f"/api/v1/mock/attempts/{attempt.id}/proctor/timeline/").status_code == 403

    # Teacher A sees candidate in Live Proctor Dashboard
    live_resp = teacher_a_client.get("/api/v1/teacher/proctor/live/")
    assert live_resp.status_code == 200
    live_data = live_resp.json()["data"]
    assert any(c["attemptId"] == attempt.id and c["liveStatus"] == "LOCKED" for c in live_data["candidates"])

    # Teacher A sends warning -> student receives in heartbeat and clears via ackWarning
    warn_resp = teacher_a_client.post(
        f"/api/v1/mock/attempts/{attempt.id}/proctor/warn/",
        {"message": "Please return to fullscreen immediately."},
        format="json",
    )
    assert warn_resp.status_code == 200
    hb_warn = student_client.post(
        f"/api/v1/mock/attempts/{attempt.id}/proctor/heartbeat/",
        {"sessionToken": "tok-1", "skill": "reading"},
        format="json",
    )
    assert hb_warn.json()["data"]["pendingWarning"] == "Please return to fullscreen immediately."
    hb_ack = student_client.post(
        f"/api/v1/mock/attempts/{attempt.id}/proctor/heartbeat/",
        {"sessionToken": "tok-1", "ackWarning": True},
        format="json",
    )
    assert hb_ack.json()["data"]["pendingWarning"] == ""

    # Teacher A unlocks -> student can save answers again!
    unlock_resp = teacher_a_client.post(
        f"/api/v1/mock/attempts/{attempt.id}/proctor/unlock/",
        {"reason": "Verified classroom monitor"},
        format="json",
    )
    assert unlock_resp.status_code == 200
    assert unlock_resp.json()["data"]["state"]["isLocked"] is False

    save_after_unlock = student_client.post(
        f"/api/v1/mock/attempts/{attempt.id}/answer",
        {"questionId": q.id, "response": "composer"},
        format="json",
    )
    assert save_after_unlock.status_code in (200, 201)

    # Teacher A force-submits attempt
    fs_resp = teacher_a_client.post(
        f"/api/v1/mock/attempts/{attempt.id}/proctor/force-submit/",
        {"reason": "Time expired"},
        format="json",
    )
    assert fs_resp.status_code == 200
    assert fs_resp.json()["data"]["forceSubmitted"] is True
    attempt.refresh_from_db()
    assert attempt.status != "in_progress"

    # Teacher A invalidates a second attempt
    _, _, _, attempt2 = _setup_exam_attempt(mode="timed", student=student)
    inv_resp = teacher_a_client.post(
        f"/api/v1/mock/attempts/{attempt2.id}/proctor/invalidate/",
        {"reason": "Confirmed cheating"},
        format="json",
    )
    assert inv_resp.status_code == 200
    assert inv_resp.json()["data"]["state"]["integrityStatus"] == "INVALIDATED"
    assert inv_resp.json()["data"]["state"]["invalidated"] is True

    # Timeline returns chronological forensic events including teacher actions
    tl_resp = teacher_a_client.get(f"/api/v1/mock/attempts/{attempt.id}/proctor/timeline/")
    assert tl_resp.status_code == 200
    event_types = [e["eventType"] for e in tl_resp.json()["data"]["events"]]
    assert "DUPLICATE_SESSION" in event_types
    assert "TEACHER_WARNING" in event_types
    assert "TEACHER_UNLOCK" in event_types
    assert "TEACHER_FORCE_SUBMIT" in event_types
