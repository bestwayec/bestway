"""Security audit hardening regression tests (Part 1 + Part 2 media signatures)."""
from __future__ import annotations

import base64
from datetime import timedelta
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import pytest
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection, transaction
from django.utils import timezone
from rest_framework.test import APIClient, APIRequestFactory

from apps.core import (
    content_media,
    groups,
    legacy_authoring,
    live_exam_service,
    mock_media,
    proctoring,
    topic_service,
)
from apps.core.homework_scoring import ASSIGNMENT_KEY
from apps.core.mock_attempt_views import _extract_uploaded_images
from apps.core.models import (
    Cohort,
    HomeworkAssignment,
    ProctorAttemptState,
    ProctorExamPolicy,
)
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
from common.api.exceptions import ContractAPIException

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture
def pg_sec_tables():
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
    live_exam_service._live_tables_ensured = False
    live_exam_service.ensure_live_exam_tables()
    cache.clear()
    try:
        with transaction.atomic():
            yield
            transaction.set_rollback(True)
    finally:
        cache.clear()
        with connection.cursor() as cursor:
            cursor.execute('DROP TABLE IF EXISTS "LiveExamParticipant"')
            cursor.execute('DROP TABLE IF EXISTS "LiveExamSession"')
        live_exam_service._live_tables_ensured = False
        for model in reversed(created):
            with connection.schema_editor() as editor:
                editor.delete_model(model)


def _make_user(role="student", name="User"):
    uid = str(uuid4())
    digits = "".join(ch for ch in uid if ch.isdigit())[:7].ljust(7, "4")
    user = User.objects.create(
        id=uid,
        name=name,
        phone=f"+99894{digits}",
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


def _make_exam():
    now = timezone.now()
    exam = MockExam.objects.create(
        id=str(uuid4()),
        type="ielts_academic",
        title="Security Audit Mock Exam",
        is_published=True,
        is_demo=False,
        price=0,
        is_free_for_approved=True,
        created_at=now,
        updated_at=now,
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
        passage_text="Passage text",
        audio_play_limit=1,
        created_at=now,
    )
    q = MockQuestion.objects.create(
        id=str(uuid4()),
        group=qg,
        number=1,
        sort_order=1,
        type="short_answer",
        prompt="Q1",
        correct_answers=["answer"],
        points=1,
        created_at=now,
    )
    return exam, q


def _make_attempt(student, exam, *, mode="timed", media_state=None):
    now = timezone.now()
    return MockAttempt.objects.create(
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
        media_state=media_state or {},
    )


def _insert_live_participant(session_id: str, student_id: str, attempt_id: str | None = None):
    with connection.cursor() as cursor:
        cursor.execute(
            """
            INSERT INTO "LiveExamParticipant"
            ("id", "session_id", "student_id", "attempt_id", "status", "current_skill",
             "current_question_number", "answered_count", "flagged_count", "total_questions",
             "anti_cheat_count", "joined_at", "updated_at")
            VALUES (%s, %s, %s, %s, 'in_progress', 'reading', 1, 0, 0, 40, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            """,
            [str(uuid4()), session_id, student_id, attempt_id],
        )


def test_vuln1_and_2_live_room_proctor_status_and_cross_teacher_idor(pg_sec_tables):
    admin = _make_user("admin", "Admin User")
    teacher_a = _make_user("teacher", "Teacher A")
    teacher_b = _make_user("teacher", "Teacher B")
    student = _make_user("student", "Student PII")
    exam, _ = _make_exam()

    room = live_exam_service.create_session(
        SimpleNamespace(id=teacher_a.id, role="teacher", name=teacher_a.name, is_authenticated=True),
        {"examId": exam.id, "title": "Teacher A Room", "durationMinutes": 60},
    )
    attempt = _make_attempt(student, exam)
    _insert_live_participant(room["id"], student.id, attempt.id)

    student_c = _auth(student)
    teacher_a_c = _auth(teacher_a)
    teacher_b_c = _auth(teacher_b)
    admin_c = _auth(admin)

    # Vuln 1: Student MUST NOT read proctor-status PII
    assert student_c.get(f"/v1/live-room/{room['pin']}/proctor-status").status_code == 403
    # Vuln 1: Cross-teacher MUST NOT read proctor-status
    assert teacher_b_c.get(f"/v1/live-room/{room['pin']}/proctor-status").status_code == 403

    # Owner teacher & admin CAN read proctor-status
    ok_a = teacher_a_c.get(f"/v1/live-room/{room['pin']}/proctor-status")
    assert ok_a.status_code == 200
    assert ok_a.json()["data"]["participants"][0]["studentId"] == student.id
    assert admin_c.get(f"/v1/live-room/{room['pin']}/proctor-status").status_code == 200

    # Vuln 2: Cross-teacher IDOR blocked across monitor, excel export, action, and close
    assert teacher_b_c.get(f"/v1/mock/live-rooms/{room['id']}/monitor").status_code == 403
    assert teacher_b_c.get(f"/v1/mock/live-rooms/{room['id']}/export/excel").status_code == 403
    assert teacher_b_c.post(f"/v1/live-room/{room['pin']}/action", {"action": "warn_student", "student_id": student.id}, format="json").status_code == 403
    assert teacher_b_c.post(f"/v1/mock/live-rooms/{room['id']}/close").status_code == 403

    # Owner teacher & admin succeed on monitor, export, action, close
    assert teacher_a_c.get(f"/v1/mock/live-rooms/{room['id']}/monitor").status_code == 200
    assert admin_c.get(f"/v1/mock/live-rooms/{room['id']}/monitor").status_code == 200
    exp_resp = teacher_a_c.get(f"/v1/mock/live-rooms/{room['id']}/export/excel")
    assert exp_resp.status_code == 200
    assert exp_resp["Content-Type"] == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    assert teacher_a_c.post(f"/v1/live-room/{room['pin']}/action", {"action": "warn_student", "student_id": student.id}, format="json").status_code == 200
    assert teacher_a_c.post(f"/v1/mock/live-rooms/{room['id']}/close").status_code == 200


def test_vuln3_client_cannot_bypass_strict_proctoring_v2(pg_sec_tables):
    student = _make_user("student", "Bypass Student")
    exam, q = _make_exam()
    ProctorExamPolicy.objects.create(exam_id=exam.id, strict_mode=True, max_strikes=2)
    attempt = _make_attempt(student, exam, mode="timed")
    client = _auth(student)

    # First heartbeat attempts to poison state with isStrict=False
    hb = client.post(
        f"/v1/mock/attempts/{attempt.id}/proctor/heartbeat/",
        {"sessionToken": "tok-bypass", "isStrict": False, "is_strict": False},
        format="json",
    )
    assert hb.status_code == 200
    state = ProctorAttemptState.objects.get(attempt_id=attempt.id)
    assert state.is_strict is True

    # Student sends 2 strike events with isStrict=False — must STILL lock!
    ev1 = client.post(
        f"/v1/mock/attempts/{attempt.id}/proctor/event/",
        {"eventType": "PASTE_ATTEMPT", "isStrict": False, "is_strict": False},
        format="json",
    )
    assert ev1.status_code == 201
    assert ev1.json()["data"]["state"]["isStrict"] is True

    # Ensure second event falls outside 1500ms coalescing window
    ProctorAttemptState.objects.filter(attempt_id=attempt.id).update(
        last_strike_at=timezone.now() - timedelta(seconds=10)
    )
    ev2 = client.post(
        f"/v1/mock/attempts/{attempt.id}/proctor/event/",
        {"eventType": "DEVTOOLS_ATTEMPT", "isStrict": False, "is_strict": False},
        format="json",
    )
    assert ev2.status_code == 201
    assert ev2.json()["data"]["state"]["isStrict"] is True
    assert ev2.json()["data"]["state"]["isLocked"] is True

    # Answer mutation must return 423 PROCTOR_LOCKED
    ans_resp = client.post(
        f"/v1/mock/attempts/{attempt.id}/answer",
        {"questionId": q.id, "response": "answer"},
        format="json",
    )
    assert ans_resp.status_code == 423

    # Direct service call with is_strict=False can never downgrade strict state or policy-enforced practice attempt
    st_after = proctoring.get_or_init_state(attempt, is_strict=False)
    assert st_after.is_strict is True

    practice_with_policy = _make_attempt(student, exam, mode="practice")
    st_pol = proctoring.get_or_init_state(practice_with_policy, is_strict=False)
    assert st_pol.is_strict is True


def test_vuln4_live_proctor_dashboard_excludes_other_teacher_supervised_attempts(pg_sec_tables):
    admin = _make_user("admin", "Admin")
    teacher_a = _make_user("teacher", "Teacher A")
    teacher_b = _make_user("teacher", "Teacher B")
    student = _make_user("student", "Shared Student")

    group_a = Group.objects.create(id=str(uuid4()), name="Group Alpha", teacher=teacher_a, created_at=timezone.now())
    group_b = Group.objects.create(id=str(uuid4()), name="Group Beta", teacher=teacher_b, created_at=timezone.now())
    groups.add_student(admin, group_a.id, student.id)
    groups.add_student(admin, group_b.id, student.id)

    exam, _ = _make_exam()
    cohort_a = Cohort.objects.create(id=str(uuid4()), classroom=group_a, teacher=teacher_a, name="Cohort A", invite_code="COHORTA1")
    hw_a = HomeworkAssignment.objects.create(
        id=str(uuid4()), cohort=cohort_a, title="HW A", exam=exam, deadline=timezone.now() + timedelta(hours=3)
    )

    # Attempt 1: Supervised by Teacher A via HomeworkAssignment
    att_hw_a = _make_attempt(student, exam, mode="timed", media_state={ASSIGNMENT_KEY: hw_a.id})
    # Attempt 2: Supervised by Teacher A via LiveExamSession
    room_a = live_exam_service.create_session(
        SimpleNamespace(id=teacher_a.id, role="teacher", name=teacher_a.name, is_authenticated=True),
        {"examId": exam.id, "groupId": group_a.id, "title": "Room A"},
    )
    att_live_a = _make_attempt(student, exam, mode="timed")
    _insert_live_participant(room_a["id"], student.id, att_live_a.id)
    # Attempt 3: Unassigned attempt by shared student (no competing supervisor)
    att_unassigned = _make_attempt(student, exam, mode="timed")

    ta_live = _auth(teacher_a).get("/v1/teacher/proctor/live/").json()["data"]
    tb_live = _auth(teacher_b).get("/v1/teacher/proctor/live/").json()["data"]

    ta_ids = {c["attemptId"] for c in ta_live["candidates"]}
    tb_ids = {c["attemptId"] for c in tb_live["candidates"]}

    assert att_hw_a.id in ta_ids
    assert att_live_a.id in ta_ids
    assert att_unassigned.id in ta_ids

    # Teacher B MUST NOT see Teacher A's homework-supervised or live-supervised attempts
    assert att_hw_a.id not in tb_ids
    assert att_live_a.id not in tb_ids
    assert att_unassigned.id in tb_ids
    # Teacher B's candidate row must not leak Teacher A's group name
    unassigned_row_b = next(c for c in tb_live["candidates"] if c["attemptId"] == att_unassigned.id)
    assert unassigned_row_b["groupName"] == "Group Beta"

    # Teacher B filtering by Teacher A's groupId gets empty result
    tb_wrong_group = _auth(teacher_b).get(f"/v1/teacher/proctor/live/?groupId={group_a.id}").json()["data"]
    assert tb_wrong_group["candidates"] == []


def test_vuln5_room_pin_minimal_metadata_membership_and_throttling(pg_sec_tables):
    admin = _make_user("admin", "Admin")
    teacher_a = _make_user("teacher", "Teacher A")
    teacher_b = _make_user("teacher", "Teacher B")
    member_student = _make_user("student", "Member Student")
    outsider_student = _make_user("student", "Outsider Student")

    group_a = Group.objects.create(id=str(uuid4()), name="Private IELTS Group", teacher=teacher_a, created_at=timezone.now())
    groups.add_student(admin, group_a.id, member_student.id)
    exam, _ = _make_exam()

    room = live_exam_service.create_session(
        SimpleNamespace(id=teacher_a.id, role="teacher", name=teacher_a.name, is_authenticated=True),
        {"examId": exam.id, "groupId": group_a.id, "title": "Group A Live Mock"},
    )

    member_c = _auth(member_student)
    outsider_c = _auth(outsider_student)
    teacher_b_c = _auth(teacher_b)

    # Outsider student & unrelated teacher blocked on group-bound PIN lookup & room detail
    assert outsider_c.get(f"/v1/mock/live-rooms/pin/{room['pin']}").status_code == 403
    assert outsider_c.get(f"/v1/mock/live-rooms/{room['id']}").status_code == 403
    assert outsider_c.post("/v1/mock/live-rooms/join", {"pin": room["pin"]}, format="json").status_code == 403
    assert teacher_b_c.get(f"/v1/mock/live-rooms/pin/{room['pin']}").status_code == 403
    assert teacher_b_c.get(f"/v1/mock/live-rooms/{room['id']}").status_code == 403

    # Group member sees ONLY minimal join metadata (no teacher/group/participant PII)
    for url in (f"/v1/mock/live-rooms/pin/{room['pin']}", f"/v1/mock/live-rooms/{room['id']}"):
        resp = member_c.get(url)
        assert resp.status_code == 200
        payload = resp.json()["data"]
        assert payload["pin"] == room["pin"]
        assert payload["status"] == "active"
        for sensitive_key in ("teacherId", "teacherName", "groupId", "groupName", "participantsCount", "examId", "joinUrl"):
            assert sensitive_key not in payload

    # Brute-force throttling on 6-digit PIN lookup (rate 10/min => 11th request is 429)
    cache.clear()
    probe_client = _auth(_make_user("student", "Brute Forcer"))
    statuses = [probe_client.get(f"/v1/mock/live-rooms/pin/{100000 + i}").status_code for i in range(11)]
    assert statuses[:10] == [404] * 10
    assert statuses[10] == 429


def test_vuln6_gradebook_does_not_leak_other_teacher_group_names(pg_sec_tables):
    admin = _make_user("admin", "Admin")
    teacher_a = _make_user("teacher", "Teacher A")
    teacher_b = _make_user("teacher", "Teacher B")
    student_in_b = _make_user("student", "Student In B Only")

    group_a = Group.objects.create(id=str(uuid4()), name="Teacher A Group", teacher=teacher_a, created_at=timezone.now())
    group_b = Group.objects.create(id=str(uuid4()), name="Secret Teacher B Group", teacher=teacher_b, created_at=timezone.now())
    groups.add_student(admin, group_b.id, student_in_b.id)
    exam, _ = _make_exam()

    # Student from Teacher B's group joins Teacher A's open live room
    room_a = live_exam_service.create_session(
        SimpleNamespace(id=teacher_a.id, role="teacher", name=teacher_a.name, is_authenticated=True),
        {"examId": exam.id, "title": "Open Live Session A"},
    )
    att = _make_attempt(student_in_b, exam, mode="timed")
    _insert_live_participant(room_a["id"], student_in_b.id, att.id)

    gb_resp = _auth(teacher_a).get("/v1/teacher/exam-gradebook")
    assert gb_resp.status_code == 200
    data = gb_resp.json()["data"]

    option_ids = {g["id"] for g in data["filters"]["groups"]}
    option_names = {g["name"] for g in data["filters"]["groups"]}
    assert group_a.id in option_ids
    assert group_b.id not in option_ids
    assert "Secret Teacher B Group" not in option_names

    row = next(r for r in data["rows"] if r["attemptId"] == att.id)
    assert row["groupId"] is None
    assert row["groupName"] == "—"


def test_part2_media_uploads_enforce_magic_byte_signatures():
    # 1. mock_media.validate_upload rejects spoofed HTML/text disguised as image or audio
    spoofed_cases = [
        ("evil.jpg", b"<html><script>alert(1)</script></html>", "image/jpeg", "image"),
        ("evil.png", b"<svg onload=alert(1)></svg>", "image/png", "image"),
        ("evil.webp", b"RIFF1234AVI fake", "image/webp", "image"),
        ("evil.mp3", b"MZ\x90\x00PE-executable-payload", "audio/mpeg", "audio"),
        ("evil.wav", b"not a real wave file", "audio/wav", "audio"),
    ]
    for name, payload, mime, field in spoofed_cases:
        with pytest.raises(ContractAPIException) as exc:
            mock_media.validate_upload(SimpleUploadedFile(name, payload, content_type=mime), field)
        assert exc.value.contract_code == "INVALID_FILE_TYPE"

    # Valid headers accepted by mock_media.validate_upload
    valid_cases = [
        ("ok.jpg", b"\xff\xd8\xff\xe0\x00\x10JFIF", "image/jpeg", "image"),
        ("ok.png", b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR", "image/png", "image"),
        ("ok.webp", b"RIFF\x24\x00\x00\x00WEBPVP8 ", "image/webp", "image"),
        ("ok.gif", b"GIF89a\x01\x00\x01\x00", "image/gif", "image"),
        ("ok.mp3", b"ID3\x03\x00\x00\x00\x00\x00\x00", "audio/mpeg", "audio"),
        ("ok.wav", b"RIFF\x24\x00\x00\x00WAVEfmt ", "audio/wav", "audio"),
        ("ok.webm", b"\x1a\x45\xdf\xa3\x9f\x42\x86\x81", "audio/webm", "audio"),
    ]
    for name, payload, mime, field in valid_cases:
        mock_media.validate_upload(SimpleUploadedFile(name, payload, content_type=mime), field)

    # 2. content_media.save_upload rejects spoofed images and videos
    with TemporaryDirectory() as tmp_dir, patch.dict("os.environ", {"STORAGE_DIR": tmp_dir}):
        with pytest.raises(ContractAPIException):
            content_media.save_upload(SimpleUploadedFile("bad.jpg", b"<svg/>", "image/jpeg"), "gallery")
        with pytest.raises(ContractAPIException):
            content_media.save_upload(SimpleUploadedFile("bad.mp4", b"<html>nope</html>", "video/mp4"), "videos")
        # Valid MP4 & PNG accepted
        mp4_key = content_media.save_upload(SimpleUploadedFile("ok.mp4", b"\x00\x00\x00\x18ftypmp42\x00\x00", "video/mp4"), "videos")
        assert mp4_key.startswith("videos/") and mp4_key.endswith(".mp4")

    # 3. topic_service.save_topic_image rejects non-image magic bytes
    with TemporaryDirectory() as tmp_dir, patch.dict("os.environ", {"STORAGE_DIR": tmp_dir}):
        with pytest.raises(ContractAPIException):
            topic_service.save_topic_image(b"<html>not-an-image</html>", "image/png")

    # 4. legacy_authoring.upload_audio rejects spoofed audio before touching DB
    with pytest.raises(ContractAPIException):
        legacy_authoring.upload_audio(
            SimpleNamespace(id="t1", role="teacher"),
            "q-1",
            SimpleUploadedFile("fake.mp3", b"plain text not audio", content_type="audio/mpeg"),
        )

    # 5. Writing OCR _extract_uploaded_images rejects spoofed multipart & base64 images
    rf = APIRequestFactory()
    bad_mp = rf.post("/v1/mock/writing-ocr", {"image": SimpleUploadedFile("bad.png", b"not-a-png", content_type="image/png")}, format="multipart")
    with pytest.raises(ContractAPIException):
        _extract_uploaded_images(bad_mp)

    bad_b64 = SimpleNamespace(
        FILES={},
        data={"image": "data:image/png;base64," + base64.b64encode(b"<html>fake</html>").decode()},
    )
    with pytest.raises(ContractAPIException):
        _extract_uploaded_images(bad_b64)


def test_part2_multipart_group_media_upload_and_magic_byte_seek_preservation(pg_sec_tables, settings):
    teacher = _make_user("teacher", "Media Author")
    now = timezone.now()
    exam = MockExam.objects.create(
        id=str(uuid4()),
        type="ielts_academic",
        title="Media Upload Regression Exam",
        is_published=False,
        is_demo=False,
        price=0,
        is_free_for_approved=True,
        created_by_id=teacher.id,
        created_at=now,
        updated_at=now,
        profile="practice",
        content_version=1,
    )
    sec = MockSection.objects.create(
        id=str(uuid4()),
        exam=exam,
        skill="writing",
        title="Writing",
        sort_order=1,
        duration_minutes=60,
    )
    group = MockQuestionGroup.objects.create(
        id=str(uuid4()),
        section=sec,
        sort_order=1,
        title="Task 1",
        audio_play_limit=1,
        created_at=now,
    )
    client = _auth(teacher)

    valid_images = [
        ("chart.png", b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" + b"PNG-BODY-BYTES" * 4, "image/png"),
        ("photo.jpg", b"\xff\xd8\xff\xe0\x00\x10JFIF" + b"JPEG-BODY-BYTES" * 4, "image/jpeg"),
        ("diagram.webp", b"RIFF\x24\x00\x00\x00WEBPVP8 " + b"WEBP-BODY-BYTES" * 4, "image/webp"),
        ("anim.gif", b"GIF89a\x01\x00\x01\x00" + b"GIF-BODY-BYTES" * 4, "image/gif"),
    ]
    valid_audios = [
        ("id3.mp3", b"ID3\x03\x00\x00\x00\x00\x00\x00" + b"MP3-ID3-BODY" * 4, "audio/mpeg"),
        ("raw.mp3", b"\xff\xfb\x90\x00" + b"MP3-RAW-SYNC-BODY" * 4, "audio/mpeg"),
        ("clip.wav", b"RIFF\x24\x00\x00\x00WAVEfmt " + b"WAV-BODY-BYTES" * 4, "audio/wav"),
        ("voice.ogg", b"OggS\x00\x02\x00\x00" + b"OGG-BODY-BYTES" * 4, "audio/ogg"),
        ("rec.m4a", b"\x00\x00\x00\x18ftypM4A \x00\x00" + b"M4A-BODY-BYTES" * 4, "audio/mp4"),
        ("track.mp4", b"\x00\x00\x00\x18ftypmp42\x00\x00" + b"MP4-BODY-BYTES" * 4, "video/mp4"),
        ("note.webm", b"\x1a\x45\xdf\xa3\x9f\x42\x86\x81" + b"WEBM-BODY-BYTES" * 4, "audio/webm"),
    ]

    with TemporaryDirectory() as tmp_dir, patch.dict("os.environ", {"STORAGE_DIR": tmp_dir}):
        settings.MEDIA_ROOT = tmp_dir

        # Multipart image uploads preserve exact leading magic bytes + body after seek(0)
        for filename, payload, mime in valid_images:
            upload = SimpleUploadedFile(filename, payload, content_type=mime)
            resp = client.post(
                f"/v1/mock/groups/{group.id}/media",
                {"image": upload},
                format="multipart",
            )
            assert resp.status_code == 201, f"{filename} failed: {resp.content}"
            group.refresh_from_db()
            stored = mock_media.resolve_key(group.image_key)
            assert stored.read_bytes() == payload, f"Byte corruption / missing seek(0) for {filename}"

        # Multipart audio uploads (all supported formats) preserve exact bytes after seek(0)
        for filename, payload, mime in valid_audios:
            upload = SimpleUploadedFile(filename, payload, content_type=mime)
            resp = client.post(
                f"/v1/mock/groups/{group.id}/media",
                {"audio": upload},
                format="multipart",
            )
            assert resp.status_code == 201, f"{filename} failed: {resp.content}"
            group.refresh_from_db()
            stored = mock_media.resolve_key(group.audio_key)
            assert stored.read_bytes() == payload, f"Byte corruption / missing seek(0) for {filename}"

        # content_media.save_upload also preserves full byte stream after read_header
        png_payload = valid_images[0][1]
        saved_key = content_media.save_upload(SimpleUploadedFile("g.png", png_payload, content_type="image/png"), "gallery")
        assert content_media.storage_path(saved_key).read_bytes() == png_payload

        # Missing file returns NO_FILE without hardcoded Uzbek message
        empty_resp = client.post(f"/v1/mock/groups/{group.id}/media", {}, format="multipart")
        assert empty_resp.status_code == 400
        err = empty_resp.json()["error"]
        assert err["code"] == "NO_FILE"
        assert "Fayl yuklanmadi" not in err["message"]
