"""Milestone 4 backend regression tests:
1. Translation feedback deduplication (blank -> concise "No translation entered.",
   no "Model answer: '...'" suffix, no double period "'.", wrong/partial omits redundant modelTranslation).
2. Live Exam Room (PIN) end-to-end support for General English & IELTS Entry Exam:
   create, join, lock_room / unlock_room, start_exam, real-time anti-cheat violation tracking,
   progress sync, monitor, close, and staff RBAC enforcement.
3. Draft RBAC for General English & IELTS Entry Exams:
   students cannot list, evaluate, or submit unpublished Draft exams (404 / filtered out),
   while staff see them with isPublished=False.
"""
from __future__ import annotations

from datetime import datetime, timezone as dt_tz
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import pytest
from django.core.cache import cache
from django.db import connection, transaction
from rest_framework.test import APIClient

from apps.core import entry_exam_grading, general_english_checker, live_exam_service
from apps.legacy_schema.models import (
    Group,
    MockAttempt,
    MockExam,
    MockSection,
    Notification,
    Question,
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
        LegacyTest,
        Question,
        MockExam,
        MockSection,
        MockAttempt,
    )
    existing = set(connection.introspection.table_names())
    created = []
    for model in models:
        if model._meta.db_table not in existing:
            with connection.schema_editor() as editor:
                editor.create_model(model)
            created.append(model)
    cache.clear()
    live_exam_service._live_tables_ensured = False
    try:
        with transaction.atomic():
            yield
            transaction.set_rollback(True)
    finally:
        cache.clear()
        live_exam_service._live_tables_ensured = False
        for model in reversed(created):
            with connection.schema_editor() as editor:
                editor.delete_model(model)


def _make_user(role: str, name: str) -> User:
    uid = str(uuid4())
    digits = "".join(ch for ch in uid if ch.isdigit())[:7].ljust(7, "4")
    now = datetime.now(dt_tz.utc)
    return User.objects.create(
        id=uid,
        name=name,
        phone=f"+99894{digits}",
        password_hash="hashed",
        role=role,
        is_active=True,
        created_at=now,
        updated_at=now,
    )


def _auth(user: User) -> APIClient:
    client = APIClient()
    client.force_authenticate(
        user=SimpleNamespace(id=user.id, role=user.role, name=user.name, is_authenticated=True)
    )
    return client


def test_blank_and_wrong_translation_feedback_never_duplicates_model_answer_or_double_period():
    model_en = "I study English every day."

    # 1) General English checker — blank translation
    blank_res = general_english_checker.check_translation(
        student_answer="   ",
        reference_answers=[model_en],
        direction="uz_to_en",
        source_text="Men har kuni ingliz tilini o'rganaman.",
        use_ai_fallback=False,
    )
    assert blank_res["status"] == "unanswered"
    assert blank_res["isCorrect"] is False
    assert blank_res["explanation"] == "No translation entered."
    assert "Model answer" not in blank_res["explanation"]
    assert "Model translation" not in blank_res["explanation"]
    assert "'." not in blank_res["explanation"]
    assert model_en not in blank_res["explanation"]

    # 2) General English checker — wrong translation (deterministic fallback)
    wrong_res = general_english_checker.check_translation(
        student_answer="The cat sleeps on the sofa.",
        reference_answers=[model_en],
        direction="uz_to_en",
        source_text="Men har kuni ingliz tilini o'rganaman.",
        use_ai_fallback=False,
    )
    assert wrong_res["status"] == "incorrect"
    assert "Model answer" not in wrong_res["explanation"]
    assert "Model translation" not in wrong_res["explanation"]
    assert model_en not in wrong_res["explanation"]
    assert "'." not in wrong_res["explanation"]

    # 3) General English checker — AI feedback cleaner strips appended Model answer / double period
    cleaned = general_english_checker._clean_translation_feedback(
        "Missing tense agreement. Model answer: 'I study English every day.'.",
        model_en,
        is_blank=False,
    )
    assert "Model answer" not in cleaned
    assert model_en not in cleaned
    assert "'." not in cleaned
    assert "Missing tense agreement." in cleaned

    # 4) Entry exam offline grading — blank item
    offline_blank = entry_exam_grading._offline_grade_translation_item(
        {
            "id": "a1",
            "sourceText": "Bu grafik 2010–2020 yillar orasidagi o'sishni ko'rsatadi.",
            "referenceAnswers": ["This chart illustrates the growth between 2010 and 2020."],
            "maxScore": 2.0,
        },
        "",
        "partA",
    )
    assert offline_blank["verdict"] == "unanswered"
    assert offline_blank["score"] == 0.0
    assert offline_blank["feedback"] == "No translation entered."
    assert "Model answer" not in offline_blank["feedback"]
    assert "Model translation" not in offline_blank["feedback"]
    assert "'." not in offline_blank["feedback"]

    # 5) Entry exam AI batch grading — blank & wrong items never leak Model answer/translation
    ai_mock_response = (
        '{"items": ['
        '{"id": "a2", "score": 1, "verdict": "partial", '
        '"feedback": "Verb tense is off. Model translation: \'Prices rose sharply.\'.", '
        '"errorHighlights": []}]}'
    )

    def _mock_transport(*_args, **_kwargs):
        return {"choices": [{"message": {"role": "assistant", "content": ai_mock_response}}]}

    with patch.dict("os.environ", {"OPENROUTER_API_KEY": "test-key"}):
        graded = entry_exam_grading.grade_translation_batch(
            [
                {
                    "id": "a1",
                    "sourceText": "Bu grafik o'sishni ko'rsatadi.",
                    "referenceAnswers": ["This chart illustrates the growth."],
                    "maxScore": 2.0,
                },
                {
                    "id": "a2",
                    "sourceText": "Narxlar keskin oshdi.",
                    "referenceAnswers": ["Prices rose sharply."],
                    "maxScore": 2.0,
                },
            ],
            {"a1": "", "a2": "Prices rise sharply."},
            part_key="partA",
            transport=_mock_transport,
        )
    by_id = {item["id"]: item for item in graded["items"]}
    assert by_id["a1"]["verdict"] == "unanswered"
    assert by_id["a1"]["feedback"] == "No translation entered."
    assert "Model answer" not in by_id["a1"]["feedback"]
    assert "'." not in by_id["a1"]["feedback"]
    assert "Model translation" not in by_id["a2"]["feedback"]
    assert "Prices rose sharply." not in by_id["a2"]["feedback"]
    assert "Verb tense is off." in by_id["a2"]["feedback"]


def test_live_exam_room_supports_general_english_and_entry_exam_with_rbac_and_violations(legacy_tables):
    teacher = _make_user("teacher", "Teacher Kamola")
    student = _make_user("student", "Student Jasur")
    student_two = _make_user("student", "Student Madina")

    t_client = _auth(teacher)
    s_client = _auth(student)
    s2_client = _auth(student_two)

    # Import a published General English exam AND a published IELTS Entry Exam
    ge_tpl = t_client.get("/v1/general-english/template").json()["data"]
    ge_tpl["title"] = "General English Live Room Test"
    ge_tpl["publish"] = True
    ge_imp = t_client.post("/v1/general-english/import", ge_tpl, format="json")
    assert ge_imp.status_code == 201
    ge_exam_id = ge_imp.json()["data"]["id"]

    entry_tpl = t_client.get("/v1/general-english/entry-template").json()["data"]
    entry_tpl["title"] = "IELTS Entry Live Room Test"
    entry_tpl["publish"] = True
    entry_imp = t_client.post("/v1/general-english/import", entry_tpl, format="json")
    assert entry_imp.status_code == 201
    entry_exam_id = entry_imp.json()["data"]["id"]

    # Student RBAC: cannot create live rooms
    denied_create = s_client.post(
        "/v1/mock/live-rooms",
        {"examId": ge_exam_id, "simulatorMode": "proctored", "durationMinutes": 45},
        format="json",
    )
    assert denied_create.status_code == 403

    # 1) Create Live Room for General English exam
    ge_room_res = t_client.post(
        "/v1/mock/live-rooms",
        {"examId": ge_exam_id, "simulatorMode": "proctored", "durationMinutes": 45},
        format="json",
    )
    assert ge_room_res.status_code == 201
    ge_room = ge_room_res.json()["data"]
    assert ge_room["examId"] == ge_exam_id
    assert ge_room["examType"] == "general_english"
    assert len(ge_room["pin"]) == 6
    ge_room_id = ge_room["id"]
    ge_pin = ge_room["pin"]

    # Student RBAC: cannot monitor or control room
    assert s_client.get(f"/v1/mock/live-rooms/{ge_room_id}/monitor").status_code == 403
    assert (
        s_client.post(
            f"/v1/mock/live-rooms/{ge_room_id}/action",
            {"action": "lock_room"},
            format="json",
        ).status_code
        == 403
    )

    # Student 1 joins by PIN -> redirected to /mock/general-english/<id>?room=...&pin=...
    join_res = s_client.post("/v1/mock/live-rooms/join", {"pin": ge_pin}, format="json")
    assert join_res.status_code in (200, 201)
    join_data = join_res.json()["data"]
    assert join_data["examId"] == ge_exam_id
    assert join_data["examType"] == "general_english"
    assert join_data["redirectUrl"] == f"/mock/general-english/{ge_exam_id}?room={ge_room_id}&pin={ge_pin}"

    # Teacher locks room -> new student 2 blocked with 403 LIVE_ROOM_LOCKED, existing student 1 can still resume
    lock_res = t_client.post(
        f"/v1/mock/live-rooms/{ge_room_id}/action",
        {"action": "lock_room"},
        format="json",
    )
    assert lock_res.status_code == 200
    assert lock_res.json()["data"]["session"]["examState"] == "locked"

    blocked_join = s2_client.post("/v1/mock/live-rooms/join", {"pin": ge_pin}, format="json")
    assert blocked_join.status_code == 403
    assert s_client.post("/v1/mock/live-rooms/join", {"pin": ge_pin}, format="json").status_code in (200, 201)

    # Unlock + start exam
    assert (
        t_client.post(
            f"/v1/mock/live-rooms/{ge_room_id}/action",
            {"action": "unlock_room"},
            format="json",
        ).status_code
        == 200
    )
    assert (
        t_client.post(
            f"/v1/mock/live-rooms/{ge_room_id}/action",
            {"action": "start_exam"},
            format="json",
        ).status_code
        == 200
    )

    # Student triggers anti-cheat violation -> propagates to Live Room monitor
    viol_res = s_client.post(
        "/v1/general-english/violation",
        {
            "examId": ge_exam_id,
            "examTitle": ge_tpl["title"],
            "event": "tab_hidden",
            "count": 1,
            "maxViolations": 5,
            "roomId": ge_room_id,
            "roomPin": ge_pin,
        },
        format="json",
    )
    assert viol_res.status_code in (200, 201)

    mon_res = t_client.get(f"/v1/mock/live-rooms/{ge_room_id}/monitor")
    assert mon_res.status_code == 200
    mon_data = mon_res.json()["data"]
    assert mon_data["summary"]["totalParticipants"] == 1
    assert mon_data["summary"]["totalAntiCheatAlerts"] >= 1
    assert mon_data["participants"][0]["antiCheatCount"] >= 1
    assert mon_data["participants"][0]["name"] == "Student Jasur"

    # Close GE room
    close_res = t_client.post(f"/v1/mock/live-rooms/{ge_room_id}/close", {}, format="json")
    assert close_res.status_code == 200
    assert close_res.json()["data"]["status"] == "completed"

    # 2) Create Live Room for IELTS Entry Exam & verify join metadata
    entry_room_res = t_client.post(
        "/v1/mock/live-rooms",
        {"examId": entry_exam_id, "simulatorMode": "proctored", "durationMinutes": 60},
        format="json",
    )
    assert entry_room_res.status_code == 201
    entry_room = entry_room_res.json()["data"]
    assert entry_room["examId"] == entry_exam_id
    assert entry_room["examType"] == "ielts_entry_exam"

    entry_join = s_client.post(
        "/v1/mock/live-rooms/join",
        {"pin": entry_room["pin"]},
        format="json",
    )
    assert entry_join.status_code in (200, 201)
    assert entry_join.json()["data"]["examType"] == "ielts_entry_exam"
    assert entry_join.json()["data"]["redirectUrl"].startswith(f"/mock/general-english/{entry_exam_id}?room=")


def test_students_cannot_view_or_start_draft_general_english_or_entry_exams(legacy_tables):
    teacher = _make_user("teacher", "Teacher Aziz")
    student = _make_user("student", "Student Malika")

    t_client = _auth(teacher)
    s_client = _auth(student)

    # Import Draft General English exam
    ge_tpl = t_client.get("/v1/general-english/template").json()["data"]
    ge_tpl["title"] = "Secret Draft GE Exam"
    ge_tpl["publish"] = False
    ge_res = t_client.post("/v1/general-english/import", ge_tpl, format="json")
    assert ge_res.status_code == 201
    ge_draft_id = ge_res.json()["data"]["id"]

    # Import Draft IELTS Entry Exam
    entry_tpl = t_client.get("/v1/general-english/entry-template").json()["data"]
    entry_tpl["title"] = "Secret Draft Entry Exam"
    entry_tpl["publish"] = False
    entry_res = t_client.post("/v1/general-english/import", entry_tpl, format="json")
    assert entry_res.status_code == 201
    entry_draft_id = entry_res.json()["data"]["id"]

    # Staff sees both Draft exams with isPublished=False
    staff_list = t_client.get("/v1/general-english/exams")
    assert staff_list.status_code == 200
    staff_by_id = {e["id"]: e for e in staff_list.json()["data"]["exams"]}
    assert ge_draft_id in staff_by_id and staff_by_id[ge_draft_id]["isPublished"] is False
    assert entry_draft_id in staff_by_id and staff_by_id[entry_draft_id]["isPublished"] is False

    # Student list filters out both Draft exams completely
    student_list = s_client.get("/v1/general-english/exams")
    assert student_list.status_code == 200
    student_ids = {e["id"] for e in student_list.json()["data"]["exams"]}
    assert ge_draft_id not in student_ids
    assert entry_draft_id not in student_ids

    # Student cannot evaluate Draft GE exam directly -> 404
    eval_denied = s_client.post(
        "/v1/general-english/evaluate-exam",
        {"examId": ge_draft_id, "answers": {}, "useAiFallback": False},
        format="json",
    )
    assert eval_denied.status_code == 404

    # Student cannot submit Draft Entry exam directly -> 404
    submit_denied = s_client.post(
        f"/v1/exams/{entry_draft_id}/entry-submit",
        {"answers": {}, "violations": []},
        format="json",
    )
    assert submit_denied.status_code == 404

    # Ensure live_exam_service helper cleanly reports False without active room
    assert live_exam_service.has_active_live_room_access(student.id, ge_draft_id) is False


def test_live_room_verified_participant_access_for_draft_ge_and_entry_exams(legacy_tables):
    teacher = _make_user("teacher", "Teacher Dilnoza")
    student_joined = _make_user("student", "Student Sardor")
    student_other = _make_user("student", "Student Laylo")

    t_client = _auth(teacher)
    s1_client = _auth(student_joined)
    s2_client = _auth(student_other)

    # Import Draft General English exam
    ge_tpl = t_client.get("/v1/general-english/template").json()["data"]
    ge_tpl["title"] = "Closed PIN-Only Draft GE Exam"
    ge_tpl["publish"] = False
    ge_imp = t_client.post("/v1/general-english/import", ge_tpl, format="json")
    assert ge_imp.status_code == 201
    ge_draft_id = ge_imp.json()["data"]["id"]

    # Import Draft IELTS Entry Exam
    entry_tpl = t_client.get("/v1/general-english/entry-template").json()["data"]
    entry_tpl["title"] = "Closed PIN-Only Draft Entry Exam"
    entry_tpl["publish"] = False
    entry_imp = t_client.post("/v1/general-english/import", entry_tpl, format="json")
    assert entry_imp.status_code == 201
    entry_draft_id = entry_imp.json()["data"]["id"]

    # Import a separate Published GE exam to host a different room
    other_tpl = t_client.get("/v1/general-english/template").json()["data"]
    other_tpl["title"] = "Other Active Room Exam"
    other_tpl["publish"] = True
    other_imp = t_client.post("/v1/general-english/import", other_tpl, format="json")
    assert other_imp.status_code == 201
    other_exam_id = other_imp.json()["data"]["id"]

    # Teacher creates active Live Exam Rooms for Draft GE, Draft Entry, and Other exam
    ge_room = t_client.post(
        "/v1/mock/live-rooms",
        {"examId": ge_draft_id, "simulatorMode": "proctored", "durationMinutes": 45},
        format="json",
    ).json()["data"]
    entry_room = t_client.post(
        "/v1/mock/live-rooms",
        {"examId": entry_draft_id, "simulatorMode": "proctored", "durationMinutes": 60},
        format="json",
    ).json()["data"]
    other_room = t_client.post(
        "/v1/mock/live-rooms",
        {"examId": other_exam_id, "simulatorMode": "proctored", "durationMinutes": 45},
        format="json",
    ).json()["data"]

    ge_room_id, ge_pin = ge_room["id"], ge_room["pin"]
    entry_room_id, entry_pin = entry_room["id"], entry_room["pin"]
    other_room_id, other_pin = other_room["id"], other_room["pin"]

    # (a) Student without room membership gets 404 on Draft detail & submit (and 403 on PATCH/DELETE)
    assert s1_client.get(f"/v1/general-english/exams/{ge_draft_id}").status_code == 404
    assert s1_client.get(f"/v1/general-english/exams/{entry_draft_id}").status_code == 404
    # Passing PIN alone (or unjoined roomId) MUST NOT grant access
    assert s1_client.get(f"/v1/general-english/exams/{ge_draft_id}?pin={ge_pin}").status_code == 404
    assert s1_client.get(f"/v1/general-english/exams/{ge_draft_id}?room={ge_room_id}").status_code == 404
    assert s1_client.patch(f"/v1/general-english/exams/{ge_draft_id}", {"isPublished": True}, format="json").status_code == 403
    assert s1_client.delete(f"/v1/general-english/exams/{ge_draft_id}").status_code == 403

    # (b) Student 1 joins both Draft rooms by PIN -> 200 on detail (no answer leaks) and can submit
    join_ge = s1_client.post("/v1/mock/live-rooms/join", {"pin": ge_pin}, format="json")
    assert join_ge.status_code in (200, 201)
    assert join_ge.json()["data"]["redirectUrl"] == f"/mock/general-english/{ge_draft_id}?room={ge_room_id}&pin={ge_pin}"

    join_entry = s1_client.post("/v1/mock/live-rooms/join", {"pin": entry_pin}, format="json")
    assert join_entry.status_code in (200, 201)
    assert join_entry.json()["data"]["redirectUrl"] == f"/mock/general-english/{entry_draft_id}?room={entry_room_id}&pin={entry_pin}"

    # Draft exams remain hidden from student /general-english/exams list even after joining
    list_ids = {e["id"] for e in s1_client.get("/v1/general-english/exams").json()["data"]["exams"]}
    assert ge_draft_id not in list_ids
    assert entry_draft_id not in list_ids

    # Joined student fetches Draft GE exam with ?room=<ge_room_id> -> 200 & stripped answers
    ge_detail = s1_client.get(f"/v1/general-english/exams/{ge_draft_id}?room={ge_room_id}")
    assert ge_detail.status_code == 200
    ge_exam = ge_detail.json()["data"]["exam"]
    assert ge_exam["id"] == ge_draft_id
    assert ge_exam["isPublished"] is False
    for g in ge_exam["examSpec"]["parts"]["grammar"]:
        assert "correctAnswers" not in g
    for w in ge_exam["examSpec"]["parts"]["writing"]:
        assert "referenceAnswers" not in w

    # Joined student still gets 404 if omitting room param on detail or submit
    assert s1_client.get(f"/v1/general-english/exams/{ge_draft_id}").status_code == 404
    assert (
        s1_client.post(
            "/v1/general-english/evaluate-exam",
            {"examId": ge_draft_id, "answers": {}, "useAiFallback": False},
            format="json",
        ).status_code
        == 404
    )

    # Joined student submits Draft GE exam with roomId -> 200
    ge_eval = s1_client.post(
        "/v1/general-english/evaluate-exam",
        {"examId": ge_draft_id, "roomId": ge_room_id, "answers": {}, "useAiFallback": False},
        format="json",
    )
    assert ge_eval.status_code == 200
    assert ge_eval.json()["data"]["examTitle"] == "Closed PIN-Only Draft GE Exam"

    # Joined student fetches Draft IELTS Entry Exam with ?room=<entry_room_id> -> 200 & stripped answers
    entry_detail = s1_client.get(f"/v1/general-english/exams/{entry_draft_id}?room={entry_room_id}")
    assert entry_detail.status_code == 200
    entry_exam_data = entry_detail.json()["data"]["exam"]
    assert entry_exam_data["id"] == entry_draft_id
    assert entry_exam_data["examSubtype"] == "ielts_entry_exam"
    for item in entry_exam_data["examSpec"]["parts"]["partA"]:
        assert "referenceAnswers" not in item
    for item in entry_exam_data["examSpec"]["parts"]["partC"]:
        assert "correctAnswers" not in item

    # Joined student submits Draft IELTS Entry Exam with roomId -> 201
    with patch.dict("os.environ", {"OPENROUTER_API_KEY": ""}, clear=False):
        entry_submit = s1_client.post(
            f"/v1/exams/{entry_draft_id}/entry-submit",
            {"answers": {}, "violations": [], "roomId": entry_room_id},
            format="json",
        )
    assert entry_submit.status_code == 201
    assert entry_submit.json()["data"]["examId"] == entry_draft_id

    # (c) Student in a DIFFERENT active room gets 404 on detail & submit
    assert s2_client.post("/v1/mock/live-rooms/join", {"pin": other_pin}, format="json").status_code in (200, 201)
    assert s2_client.get(f"/v1/general-english/exams/{ge_draft_id}?room={other_room_id}").status_code == 404
    assert s2_client.get(f"/v1/general-english/exams/{ge_draft_id}?room={ge_room_id}").status_code == 404
    assert (
        s2_client.post(
            "/v1/general-english/evaluate-exam",
            {"examId": ge_draft_id, "roomId": other_room_id, "answers": {}, "useAiFallback": False},
            format="json",
        ).status_code
        == 404
    )
    # Cross-room misuse by Student 1 (supplying GE room for Entry exam) -> 404
    assert s1_client.get(f"/v1/general-english/exams/{entry_draft_id}?room={ge_room_id}").status_code == 404
    assert (
        s1_client.post(
            f"/v1/exams/{entry_draft_id}/entry-submit",
            {"answers": {}, "violations": [], "roomId": ge_room_id},
            format="json",
        ).status_code
        == 404
    )

    # (d) Once teacher closes the rooms, previously joined Student 1 gets 404 LIVE_ROOM_CLOSED
    assert t_client.post(f"/v1/mock/live-rooms/{ge_room_id}/close", {}, format="json").status_code == 200
    assert t_client.post(f"/v1/mock/live-rooms/{entry_room_id}/close", {}, format="json").status_code == 200

    closed_ge_detail = s1_client.get(f"/v1/general-english/exams/{ge_draft_id}?room={ge_room_id}")
    assert closed_ge_detail.status_code == 404
    assert closed_ge_detail.json()["error"]["code"] == "LIVE_ROOM_CLOSED"

    closed_ge_eval = s1_client.post(
        "/v1/general-english/evaluate-exam",
        {"examId": ge_draft_id, "roomId": ge_room_id, "answers": {}, "useAiFallback": False},
        format="json",
    )
    assert closed_ge_eval.status_code == 404
    assert closed_ge_eval.json()["error"]["code"] == "LIVE_ROOM_CLOSED"

    closed_entry_detail = s1_client.get(f"/v1/general-english/exams/{entry_draft_id}?room={entry_room_id}")
    assert closed_entry_detail.status_code == 404
    assert closed_entry_detail.json()["error"]["code"] == "LIVE_ROOM_CLOSED"

    closed_entry_submit = s1_client.post(
        f"/v1/exams/{entry_draft_id}/entry-submit",
        {"answers": {}, "violations": [], "roomId": entry_room_id},
        format="json",
    )
    assert closed_entry_submit.status_code == 404
    assert closed_entry_submit.json()["error"]["code"] == "LIVE_ROOM_CLOSED"

