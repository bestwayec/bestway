"""Regression tests for Phase 2 (Attempt #2+ Fixed Answers zero-N+1) and Phase 3 (General English Exam & Importer)."""
from __future__ import annotations

from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from django.db import connection, transaction
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core import general_english_checker
from apps.core.mock_authoring import new_id
from apps.legacy_schema.models import (
    AssessmentEvaluation,
    AssessmentJob,
    MockAnswer,
    MockAttempt,
    MockExam,
    MockQuestion,
    MockQuestionGroup,
    MockSection,
    Question,
    SpeechTranscript,
    StudentProfile,
    Test as LegacyTest,
    User,
)


@pytest.fixture
def pg_tables():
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
        LegacyTest,
        Question,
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


def _make_user(role: str, phone_suffix: str) -> User:
    now = timezone.now()
    uid = str(uuid4())
    user = User.objects.create(
        id=uid,
        role=role,
        name=f"Test {role.title()} {phone_suffix}",
        phone=f"+99890{phone_suffix}",
        password_hash="hashed",
        is_active=True,
        created_at=now,
        updated_at=now,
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


def _auth_client(user: User) -> APIClient:
    client = APIClient()
    client.force_authenticate(
        user=SimpleNamespace(id=user.id, role=user.role, name=user.name, is_authenticated=True)
    )
    return client


def _create_objective_mock_exam(num_questions: int = 8):
    now = timezone.now()
    exam = MockExam.objects.create(
        id=new_id(),
        type="ielts_academic",
        title="IELTS Academic Reading Retake Fixture",
        is_demo=True,
        is_published=True,
        is_free_for_approved=True,
        price=0,
        profile="full_mock",
        content_version=1,
        created_at=now,
        updated_at=now,
    )
    section = MockSection.objects.create(
        id=new_id(),
        exam=exam,
        skill="reading",
        title="Reading",
        duration_minutes=60,
        sort_order=0,
    )
    group = MockQuestionGroup.objects.create(
        id=new_id(),
        section=section,
        sort_order=0,
        title="Passage 1",
        passage_text="Sample passage for fixed-answer baseline tests.",
        audio_play_limit=1,
        created_at=now,
    )
    questions = []
    for i in range(1, num_questions + 1):
        questions.append(
            MockQuestion.objects.create(
                id=new_id(),
                group=group,
                number=i,
                sort_order=i - 1,
                type="multiple_choice",
                prompt=f"Question {i}",
                options=["A", "B", "C", "D"],
                correct_answers=["A"],
                points=1,
                created_at=now,
            )
        )
    return exam, questions


def _create_completed_attempt(
    student: User,
    exam: MockExam,
    questions: list[MockQuestion],
    correct_indices: set[int],
    offset_minutes: int,
):
    started = timezone.now() - timedelta(minutes=60 - offset_minutes)
    submitted = started + timedelta(minutes=20)
    score = len(correct_indices)
    attempt = MockAttempt.objects.create(
        id=new_id(),
        exam=exam,
        student_id=student.id,
        mode="practice",
        flow_mode="single_skill",
        status="completed",
        anti_cheat_count=0,
        raw_scores={"reading": {"score": score, "max": len(questions)}},
        overall_score=score,
        started_at=started,
        submitted_at=submitted,
        finished_at=submitted,
    )
    now = timezone.now()
    for idx, q in enumerate(questions):
        is_right = idx in correct_indices
        MockAnswer.objects.create(
            id=new_id(),
            attempt=attempt,
            question=q,
            response="A" if is_right else "B",
            score=1.0 if is_right else 0.0,
            is_correct=is_right,
            is_graded=True,
            updated_at=now,
        )
    return attempt


@pytest.mark.django_db(transaction=True)
def test_attempt_2_improvement_summary_immutable_baseline_and_zero_n_plus_1(pg_tables):
    student = _make_user("student", "1112233")
    client = _auth_client(student)

    exam_small, qs_small = _create_objective_mock_exam(num_questions=4)
    att1_small = _create_completed_attempt(student, exam_small, qs_small, {0}, offset_minutes=0)
    att2_small = _create_completed_attempt(student, exam_small, qs_small, {0, 1, 2}, offset_minutes=15)

    # Attempt #1: immutable baseline, no improvementSummary
    r1 = client.get(f"/api/v1/mock/attempts/{att1_small.id}")
    assert r1.status_code == 200
    d1 = r1.json()["data"]
    assert d1["firstAttemptResult"]["attemptId"] == att1_small.id
    assert d1.get("improvementSummary") is None

    # Attempt #2: computes fixed answers against immutable Attempt #1
    with CaptureQueriesContext(connection) as q_small:
        r2 = client.get(f"/api/v1/mock/attempts/{att2_small.id}")
    assert r2.status_code == 200
    d2 = r2.json()["data"]
    assert d2["firstAttemptResult"]["attemptId"] == att1_small.id
    summary = d2["improvementSummary"]
    assert summary["firstAttemptId"] == att1_small.id
    assert summary["firstAttemptScore"] == 1
    assert summary["currentScore"] == 3
    assert summary["delta"] == 2
    assert set(summary["fixedQuestionIds"]) == {qs_small[1].id, qs_small[2].id}
    assert summary["fixedCount"] == 2
    assert summary["stillWrongCount"] == 1

    # Per-question flag set only on newly fixed questions
    returned_qs = {
        q["id"]: q
        for sec in d2["sections"]
        for grp in sec["groups"]
        for q in grp["questions"]
    }
    assert returned_qs[qs_small[1].id].get("fixedFromFirstAttempt") is True
    assert returned_qs[qs_small[2].id].get("fixedFromFirstAttempt") is True
    assert returned_qs[qs_small[0].id].get("fixedFromFirstAttempt") is None
    assert returned_qs[qs_small[3].id].get("fixedFromFirstAttempt") is None

    # Zero N+1 check: 20 questions must execute the exact same query count as 4 questions
    exam_large, qs_large = _create_objective_mock_exam(num_questions=20)
    _create_completed_attempt(student, exam_large, qs_large, {0, 1}, offset_minutes=0)
    att2_large = _create_completed_attempt(student, exam_large, qs_large, set(range(12)), offset_minutes=15)

    with CaptureQueriesContext(connection) as q_large:
        r_large = client.get(f"/api/v1/mock/attempts/{att2_large.id}")
    assert r_large.status_code == 200
    assert r_large.json()["data"]["improvementSummary"]["fixedCount"] == 10
    assert len(q_large) == len(q_small)


def test_general_english_translation_deterministic_ai_and_offline_fallback(monkeypatch):
    # Exact UZ -> EN deterministic match
    exact_en = general_english_checker.check_translation(
        "I study English every day",
        ["I study English every day.", "I learn English every day."],
        direction="uz_to_en",
        source_text="Men har kuni ingliz tilini o‘rganaman.",
        use_ai_fallback=False,
    )
    assert exact_en["isCorrect"] is True
    assert exact_en["score"] == 1.0
    assert exact_en["source"] == "reference_match"

    # Exact EN -> UZ match across Uzbek apostrophe variants
    exact_uz = general_english_checker.check_translation(
        "U o'z uy vazifasini tugatdi",
        ["U o‘z uy vazifasini tugatdi."],
        direction="en_to_uz",
        source_text="She finished her homework.",
        use_ai_fallback=False,
    )
    assert exact_uz["isCorrect"] is True
    assert exact_uz["score"] == 1.0

    # OpenRouter free AI fallback invoked for valid semantic paraphrase
    called = {"count": 0}

    def fake_ai(student_ans, src, refs, direction):
        called["count"] += 1
        return {
            "isCorrect": True,
            "score": 0.95,
            "corrected": student_ans,
            "explanation": "Natural paraphrase capturing the full meaning.",
            "source": "openrouter_ai",
        }

    paraphrase = general_english_checker.check_translation(
        "Each morning I practice speaking English.",
        ["I study English every day."],
        direction="uz_to_en",
        use_ai_fallback=True,
        ai_caller=fake_ai,
    )
    assert called["count"] == 1
    assert paraphrase["isCorrect"] is True
    assert paraphrase["source"] == "openrouter_ai"

    # Offline / crashing AI caller must never crash — returns clean deterministic fallback
    monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)

    def broken_ai(*_args, **_kwargs):
        raise RuntimeError("network offline")

    offline = general_english_checker.check_translation(
        "Yesterday pizza blue",
        ["I study English every day."],
        direction="uz_to_en",
        use_ai_fallback=True,
        ai_caller=broken_ai,
    )
    assert offline["isCorrect"] is False
    assert offline["source"] == "deterministic"


def test_general_english_3part_exam_cefr_and_ielts_readiness_verdicts():
    tpl = general_english_checker.general_english_template()

    # High-scoring submission -> C1 + Ready for IELTS
    perfect_answers = {
        "gr-1": "has lived",
        "gr-2": "have",
        "gr-3": "He doesn't go to school on Sunday.",
        "rd-1": "It shows how vocabulary, grammar, and tone work in real context.",
        "rd-2": "90",
        "wr-1": "I study English every day.",
        "wr-2": "U uy vazifasini allaqachon tugatgan.",
    }
    res_high = general_english_checker.evaluate_general_english_exam(
        tpl, perfect_answers, violations=[], use_ai_fallback=False
    )
    assert res_high["percentage"] == 100
    assert res_high["cefrLevel"] == "C1"
    assert res_high["ieltsReadiness"]["ready"] is True
    assert res_high["ieltsReadiness"]["label"] == "Ready for IELTS"
    assert res_high["violationsCount"] == 0

    # Low-scoring submission -> A1 + Build General English Foundation
    low_answers = {
        "gr-1": "lives",
        "gr-2": "had",
        "gr-3": "He don't goes.",
        "rd-1": "It only works for native speakers.",
        "rd-2": "10",
        "wr-1": "hello",
        "wr-2": "salom",
    }
    res_low = general_english_checker.evaluate_general_english_exam(
        tpl, low_answers, violations=["tab_switch", "clipboard_paste"], use_ai_fallback=False
    )
    assert res_low["cefrLevel"] == "A1"
    assert res_low["ieltsReadiness"]["ready"] is False
    assert res_low["ieltsReadiness"]["label"] == "Build General English Foundation"
    assert res_low["violationsCount"] == 2


@pytest.mark.django_db(transaction=True)
def test_general_english_template_and_import_permissions_and_validation(pg_tables):
    teacher = _make_user("teacher", "2223344")
    student = _make_user("student", "3334455")
    t_client = _auth_client(teacher)
    s_client = _auth_client(student)

    # Student gets 403 on template and import
    assert s_client.get("/api/v1/general-english/template").status_code == 403
    assert s_client.post("/api/v1/general-english/import", {}, format="json").status_code == 403

    # Teacher fetches template
    tpl_resp = t_client.get("/api/v1/general-english/template")
    assert tpl_resp.status_code == 200
    tpl = tpl_resp.json()["data"]
    assert len(tpl["parts"]["grammar"]) >= 3
    assert len(tpl["parts"]["reading"]["questions"]) >= 2
    assert len(tpl["parts"]["writing"]) >= 2

    # Invalid payload -> 400
    bad_resp = t_client.post(
        "/api/v1/general-english/import",
        {"title": "X", "parts": {"grammar": []}},
        format="json",
    )
    assert bad_resp.status_code == 400

    # Sample template defaults to draft-only so dummy diagnostic templates are never auto-published
    assert tpl["publish"] is False

    # Valid payload (explicitly published) -> 201 and stored exam appears in /exams (sanitized for students)
    import_resp = t_client.post("/api/v1/general-english/import", {**tpl, "publish": True}, format="json")
    assert import_resp.status_code == 201
    created = import_resp.json()["data"]
    assert created["counts"]["grammar"] == len(tpl["parts"]["grammar"])
    assert created["counts"]["reading"] == len(tpl["parts"]["reading"]["questions"])
    assert created["counts"]["writing"] == len(tpl["parts"]["writing"])

    # Student sees published exam without leaked answer keys
    list_resp = s_client.get("/api/v1/general-english/exams")
    assert list_resp.status_code == 200
    exams = list_resp.json()["data"]["exams"]
    match = next(e for e in exams if e["id"] == created["id"])
    assert "correctAnswers" not in match["examSpec"]["parts"]["grammar"][0]
    assert "referenceAnswers" not in match["examSpec"]["parts"]["writing"][0]

    # Student evaluates exam by examId against server-side answer keys
    eval_resp = s_client.post(
        "/api/v1/general-english/evaluate-exam",
        {
            "examId": created["id"],
            "answers": {
                "gr-1": "has lived",
                "gr-2": "have",
                "gr-3": "He doesn't go to school on Sunday.",
                "rd-1": "It shows how vocabulary, grammar, and tone work in real context.",
                "rd-2": "90",
                "wr-1": "I study English every day.",
                "wr-2": "U uy vazifasini allaqachon tugatgan.",
            },
            "useAiFallback": False,
        },
        format="json",
    )
    assert eval_resp.status_code == 200
    eval_data = eval_resp.json()["data"]
    assert eval_data["cefrLevel"] == "C1"
    assert eval_data["ieltsReadiness"]["ready"] is True
