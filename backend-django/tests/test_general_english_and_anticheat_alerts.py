"""Milestone 4 regression tests:
1. Pinned / assigned exam anti-cheat violation -> teacher in-app notification (throttled/deduped) + non-blocking Telegram safety.
2. Assigned vocabulary homework anti-cheat violation -> persisted on session & result + teacher notification + teacher review breakdown.
3. General English template, validate, import, publish toggle, delete & live violation reporting.
"""
from __future__ import annotations

from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from django.core.cache import cache
from django.db import connection, transaction
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core import anticheat_notifications, groups, proctoring, teacher_workspace
from apps.core.homework_scoring import ASSIGNMENT_KEY
from apps.core.models import (
    Cohort,
    HomeworkAssignment,
    HomeworkSubmission,
    VocabularyHomeworkSession,
    VocabularySet,
    VocabularyWord,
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
    Question,
    Setting,
    SpeechTranscript,
    StudentProfile,
    Test as LegacyTest,
    User,
)

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture
def legacy_tables():
    models = (
        User,
        Group,
        StudentProfile,
        Notification,
        AuditLog,
        Setting,
        LegacyTest,
        Question,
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
    cache.clear()
    try:
        with transaction.atomic():
            yield
            transaction.set_rollback(True)
    finally:
        cache.clear()
        for model in reversed(created):
            with connection.schema_editor() as editor:
                editor.delete_model(model)


def _make_user(role: str = "student", name: str = "User", telegram_chat_id: str | None = None):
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


def test_pinned_assigned_exam_violation_notifies_teacher_with_throttling_and_telegram_safety(legacy_tables, monkeypatch):
    admin = _make_user("admin", "Admin")
    teacher = _make_user("teacher", "Teacher Dilnoza", telegram_chat_id="99887766")
    student = _make_user("student", "Sardor Karimov")

    group = Group.objects.create(
        id=str(uuid4()), name="IELTS Intensive", teacher=teacher, created_at=timezone.now()
    )
    groups.add_student(admin, group.id, student.id)

    exam = MockExam.objects.create(
        id=str(uuid4()),
        type="ielts_academic",
        title="IELTS Academic Pinned Mock 12",
        is_published=True,
        is_demo=False,
        price=0,
        is_free_for_approved=True,
        created_at=timezone.now(),
        updated_at=timezone.now(),
        profile="full_mock",
        content_version=1,
    )
    cohort = Cohort.objects.create(
        id=str(uuid4()), classroom=group, teacher=teacher, name="IELTS Intensive", invite_code="PIN123"
    )
    assignment = HomeworkAssignment.objects.create(
        id=str(uuid4()),
        cohort=cohort,
        title="Pinned IELTS Mock 12",
        exam=exam,
        deadline=timezone.now() + timedelta(hours=4),
    )
    # Even if mode were set to practice, an assigned/pinned exam MUST be treated as strict!
    attempt = MockAttempt.objects.create(
        id=str(uuid4()),
        exam=exam,
        student_id=student.id,
        status="in_progress",
        mode="practice",
        flow_mode="full_test",
        current_skill="reading",
        started_at=timezone.now() - timedelta(minutes=2),
        anti_cheat_count=0,
        media_state={ASSIGNMENT_KEY: assignment.id},
    )
    assert proctoring.is_attempt_strict(attempt) is True

    # Simulate broken Telegram network — must NEVER break HTTP response or notification persistence
    def failing_telegram(*_args, **_kwargs):
        raise RuntimeError("Telegram API unreachable")

    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "dummy-token-for-test")
    monkeypatch.setattr("apps.core.telegram_delivery.send", failing_telegram)

    sc = _auth(student)
    t0 = timezone.now()

    # First violation: PASTE_ATTEMPT -> creates in-app notification for teacher with student, exam, type, count
    r1 = sc.post(
        f"/v1/mock/attempts/{attempt.id}/proctor/event/",
        {"eventType": "PASTE_ATTEMPT", "skill": "reading", "questionRef": "Reading Q4"},
        format="json",
    )
    assert r1.status_code == 201
    notifs = list(Notification.objects.filter(user_id=teacher.id).order_by("created_at"))
    assert len(notifs) == 1
    assert "Sardor Karimov" in notifs[0].text
    assert "IELTS Academic Pinned Mock 12" in notifs[0].text
    assert "Copy/Paste attempt" in notifs[0].text
    assert "1 violation" in notifs[0].text

    # Second rapid violation within throttle window (15s) -> persisted as strike, but teacher notification throttled (no spam)
    res2 = proctoring.record_proctor_event(
        attempt,
        event_type="DEVTOOLS_ATTEMPT",
        skill="reading",
        now=t0 + timedelta(seconds=5),
    )
    assert res2["state"]["strikeCount"] == 2
    assert Notification.objects.filter(user_id=teacher.id).count() == 1

    # Third violation AFTER throttle window -> creates new notification cleanly
    res3 = proctoring.record_proctor_event(
        attempt,
        event_type="WINDOW_BLUR",
        away_duration_ms=5000,
        skill="reading",
        now=t0 + timedelta(seconds=25),
    )
    assert res3["state"]["strikeCount"] == 3
    assert Notification.objects.filter(user_id=teacher.id).count() == 2

    # Direct fail-safe check on anticheat_notifications with broken sync Telegram sender
    direct = anticheat_notifications.notify_teacher_anticheat_violation(
        student_id=student.id,
        teacher_id=teacher.id,
        group_id=group.id,
        title=exam.title,
        violation_type="tab_switch",
        total_count=4,
        source="exam",
        context_id=f"{attempt.id}-direct",
        now=t0 + timedelta(seconds=50),
        sync_telegram=True,
        telegram_sender=failing_telegram,
    )
    assert direct["notified"] is True
    assert direct["telegramQueued"] is True

    # Teacher's homework results view includes violationCount + breakdown
    HomeworkSubmission.objects.create(
        assignment=assignment,
        student_id=student.id,
        score_percent=82,
        is_passed=True,
        status="graded",
        source="exam_attempt",
        attempt_id=attempt.id,
        graded_at=timezone.now(),
    )
    hw_res = teacher_workspace.homework_results(teacher, "exam", assignment.id)
    row = next(r for r in hw_res["students"] if r["studentId"] == student.id)
    assert row["violationCount"] >= 3
    assert row["violationBreakdown"]


def test_assigned_vocab_homework_violations_persist_notify_teacher_and_show_in_results(legacy_tables):
    admin = _make_user("admin", "Admin")
    teacher = _make_user("teacher", "Teacher Bekzod")
    student = _make_user("student", "Madina Tursunova")

    group = Group.objects.create(
        id=str(uuid4()), name="General English B1", teacher=teacher, created_at=timezone.now()
    )
    groups.add_student(admin, group.id, student.id)

    vset = VocabularySet.objects.create(
        title="Unit 5 Travel",
        level="B1",
        group=group,
        created_by=teacher,
    )
    w1 = VocabularyWord.objects.create(set=vset, english="journey", uzbek="sayohat")
    w2 = VocabularyWord.objects.create(set=vset, english="luggage", uzbek="yuk")

    cohort = Cohort.objects.create(
        id=str(uuid4()), classroom=group, teacher=teacher, name="General English B1", invite_code="VOC555"
    )
    assignment = HomeworkAssignment.objects.create(
        id=str(uuid4()),
        cohort=cohort,
        title="Uy ishi lug'at — Unit 5",
        vocabulary_set=vset,
        vocabulary_mode="eng_uzb",
        deadline=timezone.now() + timedelta(days=1),
        min_pass_percent=70,
    )

    sc = _auth(student)
    # 1. Start assigned vocabulary homework quiz
    start_res = sc.post(f"/v1/student/assignments/{assignment.id}/vocabulary", {"mode": "eng_uzb"}, format="json")
    assert start_res.status_code == 200
    session_data = start_res.json()["data"]
    session_id = session_data["sessionId"]
    questions = session_data["questions"]
    assert len(questions) == 2

    # 2. Student triggers tab_switch and copy_blocked violations live
    v1 = sc.post(
        f"/v1/student/assignments/{assignment.id}/vocabulary/violation",
        {"sessionId": session_id, "event": "tab_switch", "questionIndex": 0},
        format="json",
    )
    assert v1.status_code == 201
    assert v1.json()["data"]["violationCount"] == 1
    assert v1.json()["data"]["teacherNotified"] is True

    v2 = sc.post(
        f"/v1/student/assignments/{assignment.id}/vocabulary/violation",
        {"sessionId": session_id, "event": "copy_blocked", "questionIndex": 1},
        format="json",
    )
    assert v2.status_code == 201
    assert v2.json()["data"]["violationCount"] == 2
    # Rapid second violation within throttle window does not spam duplicate in-app notification
    assert v2.json()["data"]["throttled"] is True

    teacher_notifs = list(Notification.objects.filter(user_id=teacher.id))
    assert len(teacher_notifs) == 1
    assert "Madina Tursunova" in teacher_notifs[0].text
    assert "Uy ishi lug'at — Unit 5" in teacher_notifs[0].text
    assert "Tab switch" in teacher_notifs[0].text

    # 3. Student submits homework answers + an extra offline violation
    answers = [
        {"wordId": w1.id, "answer": "sayohat"},
        {"wordId": w2.id, "answer": "yuk"},
    ]
    submit_res = sc.post(
        f"/v1/student/assignments/{assignment.id}/vocabulary/submit",
        {
            "sessionId": session_id,
            "answers": answers,
            "violations": [{"event": "paste_blocked", "at": "2026-12-25T10:00:00Z", "questionIndex": 1}],
        },
        format="json",
    )
    assert submit_res.status_code == 200
    result_data = submit_res.json()["data"]
    assert result_data["score"] == 2
    assert result_data["violationCount"] == 3
    assert result_data["violationBreakdown"]["Tab switch"] == 1
    assert result_data["violationBreakdown"]["Copy/Paste attempt"] == 2

    session_obj = VocabularyHomeworkSession.objects.get(pk=session_id)
    assert len(session_obj.violations) == 3

    # 4. Teacher results endpoints expose violationCount & breakdown
    tc = _auth(teacher)
    vocab_res = tc.get(f"/v1/groups/{group.id}/assignments/{assignment.id}/vocabulary-results")
    assert vocab_res.status_code == 200
    row = vocab_res.json()["data"]["students"][0]
    assert row["violationCount"] == 3
    assert row["integrityStatus"] == "FLAGGED"

    tw_res = teacher_workspace.homework_results(teacher, "vocabulary", assignment.id)
    tw_row = next(r for r in tw_res["students"] if r["studentId"] == student.id)
    assert tw_row["violationCount"] == 3
    assert tw_row["violationBreakdown"]["Tab switch"] == 1


def test_general_english_template_validate_import_publish_and_violation_alert(legacy_tables):
    admin = _make_user("admin", "Admin")
    teacher = _make_user("teacher", "Teacher Aziz")
    student = _make_user("student", "Javohir Alimov")

    group = Group.objects.create(
        id=str(uuid4()), name="GE Starter", teacher=teacher, created_at=timezone.now()
    )
    groups.add_student(admin, group.id, student.id)

    tc = _auth(teacher)
    sc = _auth(student)

    # Students cannot access staff-only template / validate / import endpoints
    assert sc.get("/v1/general-english/template").status_code == 403
    assert sc.post("/v1/general-english/validate", {"package": {}}, format="json").status_code == 403
    assert sc.post("/v1/general-english/import", {}, format="json").status_code == 403

    # Staff can load template, dry-run validate, import, toggle publish, and list
    tpl_res = tc.get("/v1/general-english/template")
    assert tpl_res.status_code == 200
    tpl = tpl_res.json()["data"]
    assert tpl["schemaVersion"] == "general-english-1.0"

    val_res = tc.post("/v1/general-english/validate", {"package": tpl}, format="json")
    assert val_res.status_code == 200
    assert val_res.json()["data"]["canImport"] is True
    assert val_res.json()["data"]["counts"]["questions"] == 7

    bad_val = tc.post("/v1/general-english/validate", {"package": {"title": "x"}}, format="json")
    assert bad_val.status_code == 200
    assert bad_val.json()["data"]["canImport"] is False
    assert len(bad_val.json()["data"]["issues"]) >= 1

    imp_res = tc.post("/v1/general-english/import", {**tpl, "publish": False}, format="json")
    assert imp_res.status_code == 201
    created_id = imp_res.json()["data"]["id"]
    assert imp_res.json()["data"]["isPublished"] is False

    # Unpublished exam is hidden from student, visible to staff
    assert all(e["id"] != created_id for e in sc.get("/v1/general-english/exams").json()["data"]["exams"])
    assert any(e["id"] == created_id for e in tc.get("/v1/general-english/exams").json()["data"]["exams"])

    # Publish via PATCH -> visible to student
    pub_res = tc.patch(f"/v1/general-english/exams/{created_id}", {"isPublished": True}, format="json")
    assert pub_res.status_code == 200
    assert pub_res.json()["data"]["isPublished"] is True
    assert any(e["id"] == created_id for e in sc.get("/v1/general-english/exams").json()["data"]["exams"])

    # Student triggers violation during General English exam -> notifies group teacher
    ge_v = sc.post(
        "/v1/general-english/violation",
        {"examId": created_id, "event": "tab_switch", "count": 1},
        format="json",
    )
    assert ge_v.status_code == 201
    assert ge_v.json()["data"]["teacherNotified"] is True
    notifs = list(Notification.objects.filter(user_id=teacher.id))
    assert len(notifs) == 1
    assert "Javohir Alimov" in notifs[0].text
    assert "General English" in notifs[0].text

    # Delete exam via DELETE
    del_res = tc.delete(f"/v1/general-english/exams/{created_id}")
    assert del_res.status_code == 200
    assert del_res.json()["data"]["deleted"] is True


def test_open_track_access_allows_any_student_across_all_four_exam_tracks(legacy_tables):
    """Any logged-in student (even with IELTS-only STAFF_ASSIGNED profile) can view and start
    published IELTS, Multi-Level (CEFR), Digital SAT, and General English / Entry exams."""
    Setting.objects.update_or_create(
        key="examProgramAccessPolicy",
        defaults={"value": "STAFF_ASSIGNED"},
    )
    teacher = _make_user("teacher", "Teacher Nilufar")
    student = _make_user("student", "Student Bobur")
    # Restrict StudentProfile strictly to IELTS only
    with connection.cursor() as cursor:
        cursor.execute(
            'UPDATE "StudentProfile" SET "availablePrograms"=\'{IELTS}\', "activeProgram"=\'IELTS\' WHERE "userId"=%s',
            [student.id],
        )

    now = timezone.now()
    ielts_exam = MockExam.objects.create(
        id=str(uuid4()),
        type="ielts_academic",
        title="Open IELTS Academic 1",
        is_published=True,
        is_demo=False,
        price=0,
        is_free_for_approved=True,
        created_at=now,
        updated_at=now,
        profile="practice",
        content_version=1,
    )
    ml_exam = MockExam.objects.create(
        id=str(uuid4()),
        type="multilevel",
        title="Open Multi-Level B2",
        level="B2",
        is_published=True,
        is_demo=False,
        price=0,
        is_free_for_approved=True,
        created_at=now,
        updated_at=now,
        profile="practice",
        content_version=1,
    )
    sat_exam = MockExam.objects.create(
        id=str(uuid4()),
        type="sat",
        title="Open Digital SAT 1",
        is_published=True,
        is_demo=False,
        price=0,
        is_free_for_approved=True,
        created_at=now,
        updated_at=now,
        profile="practice",
        content_version=1,
    )
    sat_sec = MockSection.objects.create(
        id=str(uuid4()),
        exam=sat_exam,
        skill="rw_module_1",
        title="R&W Module 1",
        sort_order=0,
        duration_minutes=32,
    )
    sat_grp = MockQuestionGroup.objects.create(
        id=str(uuid4()),
        section=sat_sec,
        title="Module 1",
        sort_order=0,
        audio_play_limit=1,
        created_at=now,
    )
    MockQuestion.objects.create(
        id=str(uuid4()),
        group=sat_grp,
        number=1,
        sort_order=0,
        type="multiple_choice",
        prompt="Which choice best completes the text?",
        options=["A", "B", "C", "D"],
        correct_answers=["A"],
        points=1,
        created_at=now,
    )

    tc = _auth(teacher)
    sc = _auth(student)

    # 1. Sample 7-question diagnostic template defaults to draft-only (publish=False)
    sample_tpl = tc.get("/v1/general-english/template").json()["data"]
    assert sample_tpl["publish"] is False

    # 2. Import published IELTS Entry Exam
    entry_tpl = tc.get("/v1/general-english/entry-template").json()["data"]
    entry_res = tc.post("/v1/general-english/import", entry_tpl, format="json")
    assert entry_res.status_code == 201
    entry_id = entry_res.json()["data"]["id"]

    # 3. Student sees ALL 3 mock tracks in a single GET /v1/mock/exams call (no 409 / track filter)
    all_res = sc.get("/v1/mock/exams")
    assert all_res.status_code == 200
    returned_ids = {item["id"] for item in all_res.json()["data"]}
    assert {ielts_exam.id, ml_exam.id, sat_exam.id}.issubset(returned_ids)
    by_id = {item["id"]: item for item in all_res.json()["data"]}
    assert by_id[ielts_exam.id]["access"] == "granted"
    assert by_id[ml_exam.id]["access"] == "granted"
    assert by_id[sat_exam.id]["access"] == "granted"

    # 4. Explicit ?program=SAT or ?program=MULTILEVEL works without 409 PROGRAM_CHANGED
    sat_list = sc.get("/v1/mock/exams?program=SAT")
    assert sat_list.status_code == 200
    assert any(item["id"] == sat_exam.id for item in sat_list.json()["data"])

    # 5. Student with IELTS-only profile can START a published Digital SAT exam without 403
    start_res = sc.post(
        f"/v1/mock/exams/{sat_exam.id}/start",
        {"mode": "practice", "skills": ["rw_module_1"]},
        format="json",
    )
    assert start_res.status_code == 201
    assert start_res.json()["data"]["attemptId"]

    # 6. Student sees published IELTS Entry Exam in GET /v1/general-english/exams
    ge_res = sc.get("/v1/general-english/exams")
    assert ge_res.status_code == 200
    assert any(e["id"] == entry_id for e in ge_res.json()["data"]["exams"])


def test_student_exam_payloads_strip_hints_and_auto_submit_violation_forces_teacher_alert(legacy_tables):
    """Students must NEVER receive hint, explanation, or answer keys in General English / Entry Exam payloads,
    while staff keeps full specs. Auto-submit max-violation reports must bypass dedupe throttling."""
    admin = _make_user("admin", "Admin")
    teacher = _make_user("teacher", "Teacher Kamola")
    student = _make_user("student", "Student Jasur")

    group = Group.objects.create(
        id=str(uuid4()), name="GE B1 Strict", teacher=teacher, created_at=timezone.now()
    )
    groups.add_student(admin, group.id, student.id)

    tc = _auth(teacher)
    sc = _auth(student)

    # Import both a 3-part General English exam and a 4-part Entry Exam (both contain hints in template)
    ge_tpl = tc.get("/v1/general-english/template").json()["data"]
    ge_tpl["publish"] = True
    ge_id = tc.post("/v1/general-english/import", ge_tpl, format="json").json()["data"]["id"]

    entry_tpl = tc.get("/v1/general-english/entry-template").json()["data"]
    entry_tpl["publish"] = True
    entry_id = tc.post("/v1/general-english/import", entry_tpl, format="json").json()["data"]["id"]

    # Student payload: zero hints and zero answers/explanations in BOTH exams
    student_exams = {e["id"]: e for e in sc.get("/v1/general-english/exams").json()["data"]["exams"]}
    student_ge = student_exams[ge_id]["examSpec"]
    for item in student_ge["parts"]["writing"]:
        assert "hint" not in item
        assert "referenceAnswers" not in item
        assert "explanation" not in item
    for item in student_ge["parts"]["grammar"]:
        assert "hint" not in item
        assert "correctAnswers" not in item
        assert "explanation" not in item
    for item in student_ge["parts"]["reading"]["questions"]:
        assert "hint" not in item
        assert "correctAnswers" not in item
        assert "explanation" not in item

    student_entry = student_exams[entry_id]["examSpec"]
    for part_key in ("partA", "partB"):
        for item in student_entry["parts"][part_key]:
            assert "hint" not in item
            assert "referenceAnswers" not in item
    for item in student_entry["parts"]["partC"]:
        assert "hint" not in item
        assert "correctAnswers" not in item
        assert "explanation" not in item
    for item in student_entry["parts"]["partD"]["questions"]:
        assert "hint" not in item
        assert "correctAnswers" not in item
        assert "explanation" not in item

    # Staff payload: hints & answer keys are preserved for exam builder
    staff_exams = {e["id"]: e for e in tc.get("/v1/general-english/exams").json()["data"]["exams"]}
    assert any(item.get("hint") for item in staff_exams[ge_id]["examSpec"]["parts"]["writing"])
    assert any(item.get("hint") for item in staff_exams[entry_id]["examSpec"]["parts"]["partA"])

    # Violation reporting: strike 1 notifies teacher, rapid strike 5 with autoSubmitted=True bypasses throttle
    v1 = sc.post(
        "/v1/general-english/violation",
        {"examId": ge_id, "event": "exit_fullscreen", "count": 1, "maxViolations": 5, "autoSubmitted": False},
        format="json",
    )
    assert v1.status_code == 201
    assert v1.json()["data"]["teacherNotified"] is True
    assert v1.json()["data"]["autoSubmitted"] is False

    v5 = sc.post(
        "/v1/general-english/violation",
        {"examId": ge_id, "event": "window_blur", "count": 5, "maxViolations": 5, "autoSubmitted": True},
        format="json",
    )
    assert v5.status_code == 201
    assert v5.json()["data"]["autoSubmitted"] is True
    assert v5.json()["data"]["teacherNotified"] is True
    assert v5.json()["data"]["throttled"] is False
    assert Notification.objects.filter(user_id=teacher.id).count() == 2


