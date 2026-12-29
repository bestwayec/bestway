"""Tests for GE/Entry Student Appeals, Teacher Overrides, Server-Side Recalculation, Finalize & RBAC."""
from __future__ import annotations

from uuid import uuid4

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core import general_english_checker
from apps.core.models import EntryExamAttempt
from apps.legacy_schema.models import Group, StudentProfile, User


def _make_user(role: str, name: str) -> User:
    now = timezone.now()
    uid = str(uuid4())
    return User.objects.create(
        id=uid,
        name=name,
        email=f"{uid[:8]}@test.local",
        phone=f"+99890{abs(hash(uid)) % 10_000_000:07d}",
        password_hash="x",
        role=role,
        is_active=True,
        created_at=now,
        updated_at=now,
    )


from types import SimpleNamespace


def _client_for(user: User) -> APIClient:
    client = APIClient()
    client.force_authenticate(
        user=SimpleNamespace(id=user.id, role=user.role, name=user.name, is_authenticated=True)
    )
    return client


def _sample_ge_spec() -> dict:
    return {
        "schemaVersion": "general-english-1.0",
        "title": "GE Appeals & Override Exam",
        "description": "3-part GE exam with C1/C2 grammar tags and Task 1/2 translations",
        "targetLevel": "A1-C1",
        "durationMinutes": 45,
        "publish": True,
        "parts": {
            "grammar": [
                {
                    "id": "gr-1",
                    "kind": "gap_fill",
                    "prompt": "[C1. Tenses] She _____ in Tashkent since 2020.",
                    "correctAnswers": ["has lived"],
                },
                {
                    "id": "gr-2",
                    "kind": "gap_fill",
                    "prompt": "[C2. Conditionals] If it _____ tomorrow, we will stay home.",
                    "correctAnswers": ["rains"],
                },
            ],
            "reading": {
                "title": "Reading Passage",
                "level": "B1",
                "passage": "Daily reading builds vocabulary and grammar intuition naturally over time.",
                "questions": [
                    {
                        "id": "rd-1",
                        "kind": "short_answer",
                        "prompt": "What builds vocabulary naturally?",
                        "correctAnswers": ["daily reading"],
                    }
                ],
            },
            "writing": [
                {
                    "id": "wr-1",
                    "direction": "uz_to_en",
                    "sourceText": "[Task 1 — 1] 2020-yilda elektr energiyasi 28 foizga yetdi.",
                    "referenceAnswers": ["In 2020, electricity reached 28%."],
                },
                {
                    "id": "wr-2",
                    "direction": "uz_to_en",
                    "sourceText": "[Task 2 — 1] Hukumatlar jamoat transportiga ko'proq mablag' sarflashi kerak.",
                    "referenceAnswers": ["Governments should spend more money on public transport."],
                },
            ],
        },
    }


@pytest.mark.django_db
def test_ge_submission_persists_student_appeal_teacher_override_recalc_and_finalize():
    teacher = _make_user("teacher", "Ustoz Kamola")
    other_teacher = _make_user("teacher", "Other Teacher")
    student = _make_user("student", "O'tkirbek G'ulomov")
    other_student = _make_user("student", "Other Student")
    now = timezone.now()

    group = Group.objects.create(id=str(uuid4()), name="B2 Evening", teacher=teacher, created_at=now)
    StudentProfile.objects.create(
        user=student,
        group=group,
        available_programs=["IELTS"],
        active_program="IELTS",
        is_approved=True,
        current_points=0,
        link_code=f"LK{str(uuid4())[:6]}",
        game_qualified=False,
        created_at=now,
    )

    created = general_english_checker.import_general_english_exam(_sample_ge_spec(), actor=teacher)
    exam_id = created["id"]

    s_client = _client_for(student)
    other_s_client = _client_for(other_student)
    t_client = _client_for(teacher)
    other_t_client = _client_for(other_teacher)

    # 1. Student submits GE exam (offline fallback used for writing items)
    submit_resp = s_client.post(
        "/api/v1/general-english/evaluate-exam",
        {
            "examId": exam_id,
            "useAiFallback": False,
            "answers": {
                "gr-1": "has lived",
                "gr-2": "rained",  # wrong C2
                "rd-1": "daily reading",
                "wr-1": "In 2020, electricity reached 25%.",  # numeric mismatch (25% vs 28%)
                "wr-2": "Governments should spent more money on public transport.",  # ~0.85 partial
            },
        },
        format="json",
    )
    assert submit_resp.status_code == 200
    eval_data = submit_resp.json()["data"]
    attempt_id = eval_data["attemptId"]
    assert attempt_id
    assert eval_data["reviewStatus"] == "auto_graded"
    assert eval_data["usedFallback"] is True
    assert eval_data["fallbackItemCount"] == 2

    attempt = EntryExamAttempt.objects.get(id=attempt_id)
    orig_total = attempt.total_score
    assert attempt.original_total_score == orig_total

    # 2. Cross-student appeal rejected with 403
    bad_appeal = other_s_client.post(
        f"/api/v1/exams/{exam_id}/attempts/{attempt_id}/appeals",
        {"itemId": "wr-2", "note": "Trying to appeal another student's work"},
        format="json",
    )
    assert bad_appeal.status_code == 403

    # 3. Student cannot call teacher override or finalize (403)
    assert s_client.patch(
        f"/api/v1/exams/{exam_id}/attempts/{attempt_id}/override",
        {"itemId": "wr-2", "overrideScore": 1.0},
        format="json",
    ).status_code == 403
    assert s_client.post(
        f"/api/v1/exams/{exam_id}/attempts/{attempt_id}/finalize",
        {},
        format="json",
    ).status_code == 403

    # 4. Owning student submits appeal on wr-2 and gr-2
    appeal_resp = s_client.post(
        f"/api/v1/exams/{exam_id}/attempts/{attempt_id}/appeals",
        {"itemId": "wr-2", "note": "My answer means the same thing, just small verb typo."},
        format="json",
    )
    assert appeal_resp.status_code == 200
    appeal_data = appeal_resp.json()["data"]
    assert appeal_data["reviewStatus"] == "appeal_pending"
    assert appeal_data["pendingAppealsCount"] == 1

    # 5. Staff results list shows GE submission & filters by pending_appeals / fallback
    other_t_res = other_t_client.get(f"/api/v1/exams/{exam_id}/results")
    assert other_t_res.status_code == 200
    assert other_t_res.json()["data"]["rows"] == []

    res_pending = t_client.get(f"/api/v1/exams/{exam_id}/results?review_filter=appeal_pending")
    assert res_pending.status_code == 200
    res_data = res_pending.json()["data"]
    assert len(res_data["rows"]) == 1
    assert res_data["rows"][0]["attemptId"] == attempt_id
    assert res_data["rows"][0]["pendingAppealsCount"] == 1
    assert res_data["rows"][0]["fallbackItemCount"] == 2
    assert res_data["summary"]["pendingAppeals"] == 1
    assert res_data["summary"]["fallbackGraded"] == 1

    # 6. Teacher overrides wr-2 (score 1.0, accepted) & gr-2 (correct) — server recalculates totals & C1-C8
    ov_resp = t_client.patch(
        f"/api/v1/exams/{exam_id}/attempts/{attempt_id}/override",
        {
            "overrides": [
                {
                    "itemId": "wr-2",
                    "overrideStatus": "correct",
                    "overrideScore": 1.0,
                    "teacherComment": "Meaning is clear; accepted on appeal.",
                    "appealResolution": "accepted",
                },
                {
                    "itemId": "gr-2",
                    "overrideStatus": "correct",
                    "overrideScore": 1.0,
                    "teacherComment": "Oral confirmation accepted.",
                },
            ]
        },
        format="json",
    )
    assert ov_resp.status_code == 200
    ov_data = ov_resp.json()["data"]
    assert ov_data["pendingAppealsCount"] == 0
    assert ov_data["resolvedAppealsCount"] == 1
    assert ov_data["totalScore"] > orig_total
    assert ov_data["originalTotalScore"] == orig_total
    assert ov_data["scoreDelta"] == round(ov_data["totalScore"] - orig_total, 2)

    wr2 = next(i for i in ov_data["parts"]["writing"]["items"] if i["id"] == "wr-2")
    assert wr2["gradedBy"] == "teacher"
    assert wr2["originalGradedBy"] == "fallback"
    assert wr2["appealStatus"] == "accepted"
    assert wr2["teacherComment"] == "Meaning is clear; accepted on appeal."
    assert wr2["overriddenBy"] == "Ustoz Kamola"

    # C2 topic accuracy recalculated to 100%
    c2_topic = next(t for t in ov_data["topicAccuracy"] if t["key"] == "c2")
    assert c2_topic["percent"] == 100

    # 7. Teacher finalizes attempt -> locks further student appeals with 409
    fin_resp = t_client.post(f"/api/v1/exams/{exam_id}/attempts/{attempt_id}/finalize", {}, format="json")
    assert fin_resp.status_code == 200
    fin_data = fin_resp.json()["data"]
    assert fin_data["reviewStatus"] == "finalized"
    assert fin_data["finalizedBy"] == "Ustoz Kamola"
    assert fin_data["finalizedAt"] is not None

    locked_appeal = s_client.post(
        f"/api/v1/exams/{exam_id}/attempts/{attempt_id}/appeals",
        {"itemId": "wr-1", "note": "Too late appeal"},
        format="json",
    )
    assert locked_appeal.status_code == 409


@pytest.mark.django_db
def test_finalized_excel_and_pdf_exports_with_formula_neutralization_uzbek_utf8_and_rbac():
    import io
    import openpyxl

    teacher = _make_user("teacher", "Ustoz Gulnora")
    student = _make_user("student", "O‘tkirbek G‘ulomov")
    other_student = _make_user("student", "Boshqa Talaba")
    now = timezone.now()

    group = Group.objects.create(id=str(uuid4()), name="IELTS Foundation", teacher=teacher, created_at=now)
    StudentProfile.objects.create(
        user=student,
        group=group,
        available_programs=["IELTS"],
        active_program="IELTS",
        is_approved=True,
        current_points=0,
        link_code=f"LK{str(uuid4())[:6]}",
        game_qualified=False,
        created_at=now,
    )

    created = general_english_checker.import_general_english_exam(_sample_ge_spec(), actor=teacher)
    exam_id = created["id"]
    s_client = _client_for(student)
    other_s_client = _client_for(other_student)
    t_client = _client_for(teacher)

    # Submit with Excel formula injection payload in answer + Uzbek appeal note
    sub = s_client.post(
        "/api/v1/general-english/evaluate-exam",
        {
            "examId": exam_id,
            "useAiFallback": False,
            "answers": {
                "gr-1": "has lived",
                "gr-2": "=SUM(A1:A10)",
                "rd-1": "daily reading",
                "wr-1": "In 2020, electricity reached 28%.",
                "wr-2": "Governments should spent more money on public transport.",
            },
        },
        format="json",
    )
    assert sub.status_code == 200
    attempt_id = sub.json()["data"]["attemptId"]

    # Student raises appeal with formula-like text & Uzbek characters
    app_res = s_client.post(
        f"/api/v1/exams/{exam_id}/attempts/{attempt_id}/appeals",
        {"itemId": "wr-2", "note": "=HYPERLINK(\"http://evil\") O‘zbekcha e’tirozim bor"},
        format="json",
    )
    assert app_res.status_code == 200

    # Before finalize: student cannot download own single PDF (403 REPORT_NOT_FINALIZED)
    pre_fin = s_client.get(f"/api/v1/exams/{exam_id}/attempts/{attempt_id}/export?format=pdf")
    assert pre_fin.status_code == 403

    # Teacher overrides wr-2 to 1.0 and bulk-finalizes exam
    ov = t_client.patch(
        f"/api/v1/exams/{exam_id}/attempts/{attempt_id}/override",
        {
            "itemId": "wr-2",
            "overrideStatus": "correct",
            "overrideScore": 1.0,
            "teacherComment": "O‘quvchi javobi to‘g‘ri deb qabul qilindi",
            "appealResolution": "accepted",
        },
        format="json",
    )
    assert ov.status_code == 200
    final_total = ov.json()["data"]["totalScore"]

    bulk_fin = t_client.post(f"/api/v1/exams/{exam_id}/results/finalize", {}, format="json")
    assert bulk_fin.status_code == 200
    assert bulk_fin.json()["data"]["finalizedCount"] == 1

    # 1. Staff full exam Excel (.xlsx) export
    xlsx_resp = t_client.get(f"/api/v1/exams/{exam_id}/results/export?format=xlsx")
    assert xlsx_resp.status_code == 200
    assert "attachment" in xlsx_resp["Content-Disposition"]
    assert xlsx_resp["X-Content-Type-Options"] == "nosniff"

    wb = openpyxl.load_workbook(io.BytesIO(xlsx_resp.content))
    assert wb.sheetnames == ["Summary", "Detailed Answers & Audit"]
    ws_sum = wb["Summary"]
    assert ws_sum.cell(row=5, column=2).value == "O‘tkirbek G‘ulomov"
    assert float(ws_sum.cell(row=5, column=8).value) == final_total
    assert ws_sum.cell(row=5, column=13).value == "finalized"
    assert ws_sum.cell(row=5, column=19).value == "Ustoz Gulnora"

    ws_audit = wb["Detailed Answers & Audit"]
    audit_cells = [
        str(ws_audit.cell(row=r, column=c).value or "")
        for r in range(4, ws_audit.max_row + 1)
        for c in range(1, ws_audit.max_column + 1)
    ]
    # Formula injection neutralized with leading apostrophe
    assert any(val.startswith("'=SUM(A1:A10)") for val in audit_cells)
    assert any(val.startswith("'=HYPERLINK(") for val in audit_cells)
    assert any("O‘quvchi javobi to‘g‘ri deb qabul qilindi" in val for val in audit_cells)

    # 2. Staff full exam PDF (.pdf) export
    pdf_resp = t_client.get(f"/api/v1/exams/{exam_id}/results/export?format=pdf")
    assert pdf_resp.status_code == 200
    assert pdf_resp["Content-Type"] == "application/pdf"
    assert "attachment" in pdf_resp["Content-Disposition"]
    assert pdf_resp["X-Content-Type-Options"] == "nosniff"
    assert pdf_resp.content.startswith(b"%PDF-")
    assert len(pdf_resp.content) > 1500

    # 3. Single-student PDF & Excel after finalize: owner allowed, other student 403
    stu_pdf = s_client.get(f"/api/v1/exams/{exam_id}/attempts/{attempt_id}/export?format=pdf")
    assert stu_pdf.status_code == 200
    assert stu_pdf.content.startswith(b"%PDF-")
    assert "attachment" in stu_pdf["Content-Disposition"]
    assert len(stu_pdf.content) > 1500

    stu_xlsx = s_client.get(f"/api/v1/exams/{exam_id}/attempts/{attempt_id}/export?format=xlsx")
    assert stu_xlsx.status_code == 200
    wb_single = openpyxl.load_workbook(io.BytesIO(stu_xlsx.content))
    assert wb_single.sheetnames == ["Summary", "Detailed Answers & Audit"]

    other_pdf = other_s_client.get(f"/api/v1/exams/{exam_id}/attempts/{attempt_id}/export?format=pdf")
    assert other_pdf.status_code == 403


@pytest.mark.django_db
def test_live_room_pin_resolution_room_scoped_results_rbac_and_close_does_not_auto_finalize():
    """Verify Live Room PIN resolution from roomId, ?room= filtering RBAC, unfilteredTotal, and safe room close."""
    from apps.core import live_exam_service

    admin = _make_user("admin", "Admin Importer")
    host_teacher = _make_user("teacher", "Host Teacher")
    other_teacher = _make_user("teacher", "Other Teacher")
    student_room_a = _make_user("student", "Student Room A")
    student_room_b = _make_user("student", "Student Room B")

    spec = _sample_ge_spec()
    spec["publish"] = False  # Draft exam accessed via Live Room PIN
    imported = general_english_checker.import_general_english_exam(spec, actor=admin)
    exam_id = imported["id"]

    host_client = _client_for(host_teacher)
    other_t_client = _client_for(other_teacher)
    admin_client = _client_for(admin)
    s_a_client = _client_for(student_room_a)
    s_b_client = _client_for(student_room_b)

    # Host teacher creates Room A; other teacher creates Room B for the SAME admin-imported Draft exam
    room_a = live_exam_service.create_session(
        SimpleNamespace(id=host_teacher.id, role="teacher", name=host_teacher.name, is_authenticated=True),
        {"examId": exam_id, "simulatorMode": "proctored", "durationMinutes": 45},
    )
    room_b = live_exam_service.create_session(
        SimpleNamespace(id=other_teacher.id, role="teacher", name=other_teacher.name, is_authenticated=True),
        {"examId": exam_id, "simulatorMode": "proctored", "durationMinutes": 45},
    )

    live_exam_service.join_by_pin(
        SimpleNamespace(id=student_room_a.id, role="student", name=student_room_a.name, is_authenticated=True),
        room_a["pin"],
    )
    live_exam_service.join_by_pin(
        SimpleNamespace(id=student_room_b.id, role="student", name=student_room_b.name, is_authenticated=True),
        room_b["pin"],
    )

    # Students submit passing ONLY roomId (no roomPin!) — backend must resolve room_pin from LiveExamSession
    sub_a = s_a_client.post(
        "/api/v1/general-english/evaluate-exam",
        {
            "examId": exam_id,
            "roomId": room_a["id"],
            "answers": {"gr-1": "has lived", "gr-2": "rains", "rd-1": "daily reading", "wr-1": "wrong", "wr-2": "wrong"},
            "useAiFallback": False,
        },
        format="json",
    )
    assert sub_a.status_code == 200
    att_a_id = sub_a.json()["data"]["attemptId"]
    assert sub_a.json()["data"]["roomPin"] == room_a["pin"]

    sub_b = s_b_client.post(
        "/api/v1/general-english/evaluate-exam",
        {
            "examId": exam_id,
            "roomId": room_b["id"],
            "answers": {"gr-1": "has lived", "gr-2": "rains", "rd-1": "daily reading", "wr-1": "wrong", "wr-2": "wrong"},
            "useAiFallback": False,
        },
        format="json",
    )
    assert sub_b.status_code == 200
    att_b_id = sub_b.json()["data"]["attemptId"]
    assert sub_b.json()["data"]["roomPin"] == room_b["pin"]

    # Student A appeals an item so review_filter=appeal_pending differs from All
    app_a = s_a_client.post(
        f"/api/v1/exams/{exam_id}/attempts/{att_a_id}/appeals",
        {"itemId": "wr-1", "note": "Please recheck", "part": "writing"},
        format="json",
    )
    assert app_a.status_code == 200

    # Closing Room A MUST NOT auto-finalize student attempts
    closed = live_exam_service.close_session(
        SimpleNamespace(id=host_teacher.id, role="teacher", name=host_teacher.name, is_authenticated=True),
        room_a["id"],
    )
    assert closed["status"] == "completed"
    att_a_obj = EntryExamAttempt.objects.get(id=att_a_id)
    assert att_a_obj.review_status == "appeal_pending"
    assert att_a_obj.finalized_at is None

    # Host teacher sees ONLY Room A's attempt when filtering by ?room=<room_a.id>
    res_host_a = host_client.get(f"/api/v1/exams/{exam_id}/results?room={room_a['id']}")
    assert res_host_a.status_code == 200
    d_a = res_host_a.json()["data"]
    assert [r["attemptId"] for r in d_a["rows"]] == [att_a_id]
    assert d_a["filters"]["roomId"] == room_a["id"]
    assert d_a["filters"]["roomPin"] == room_a["pin"]
    assert d_a["summary"]["unfilteredTotal"] == 1

    # Even without ?room=, host teacher sees their hosted live room attempt (not other teacher's)
    res_host_all = host_client.get(f"/api/v1/exams/{exam_id}/results")
    assert res_host_all.status_code == 200
    assert [r["attemptId"] for r in res_host_all.json()["data"]["rows"]] == [att_a_id]

    # RBAC: Other teacher gets 403 on Room A results, export, and bulk finalize
    assert other_t_client.get(f"/api/v1/exams/{exam_id}/results?room={room_a['id']}").status_code == 403
    assert other_t_client.get(f"/api/v1/exams/{exam_id}/results/export?format=xlsx&room={room_a['id']}").status_code == 403
    assert other_t_client.post(f"/api/v1/exams/{exam_id}/results/finalize", {"roomId": room_a["id"]}, format="json").status_code == 403
    assert s_a_client.get(f"/api/v1/exams/{exam_id}/results?room={room_a['id']}").status_code == 403

    # Admin sees both attempts unfiltered, and summary.unfilteredTotal stays 2 when filtered by appeal_pending
    res_admin_appeals = admin_client.get(f"/api/v1/exams/{exam_id}/results?review_filter=appeal_pending")
    assert res_admin_appeals.status_code == 200
    d_adm = res_admin_appeals.json()["data"]
    assert len(d_adm["rows"]) == 1
    assert d_adm["summary"]["unfilteredTotal"] == 2
    assert d_adm["summary"]["pendingAppeals"] == 1

    # Host teacher bulk-finalizes Room A ONLY -> Room B attempt remains unfinalized
    bulk_a = host_client.post(f"/api/v1/exams/{exam_id}/results/finalize", {"roomId": room_a["id"]}, format="json")
    assert bulk_a.status_code == 200
    assert bulk_a.json()["data"]["finalizedCount"] == 1
    assert bulk_a.json()["data"]["attemptIds"] == [att_a_id]

    att_a_obj.refresh_from_db()
    att_b_obj = EntryExamAttempt.objects.get(id=att_b_id)
    assert att_a_obj.review_status == "finalized"
    assert att_b_obj.review_status != "finalized"

    # Room-scoped export returns valid Excel containing ONLY Student Room A
    import io
    import openpyxl

    exp_a = host_client.get(f"/api/v1/exams/{exam_id}/results/export?format=xlsx&room={room_a['id']}")
    assert exp_a.status_code == 200
    wb = openpyxl.load_workbook(io.BytesIO(exp_a.content))
    ws = wb["Summary"]
    names = [ws.cell(row=r, column=2).value for r in range(5, ws.max_row + 1) if ws.cell(row=r, column=2).value]
    assert "Student Room A" in names
    assert "Student Room B" not in names


