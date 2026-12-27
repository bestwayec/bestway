"""Regression tests for the Complete Full-Platform Audit & Bug-Closure Release (Phases 2–5)."""
from __future__ import annotations

from datetime import timedelta
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import openpyxl
import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core import (
    assessment,
    cd_exam_views,
    chat_service,
    entry_exam,
    entry_exam_export,
    entry_exam_grading,
    general_english_checker,
    group_exam_export,
    group_report,
    legacy_tests,
    live_exam_guard,
    mock_certificate,
    mock_support,
    openrouter_free,
    speaking_grading,
    vocabulary_homework,
    vocabulary_service,
    writing_grading,
)
from apps.core.models import (
    ChatMessage,
    ChatParticipant,
    ChatThread,
    Cohort,
    EntryExamAttempt,
    HomeworkAssignment,
    VocabularyAttempt,
    VocabularyHomeworkSession,
    VocabularySet,
    VocabularyWord,
)
from apps.legacy_schema.models import (
    Group,
    MockAttempt,
    MockExam,
    MockQuestion,
    MockQuestionGroup,
    MockSection,
    Question,
    StudentProfile,
    Test as LegacyTest,
    User,
)
from common.api.exceptions import ContractAPIException


def _make_user(role: str, name: str, phone_suffix: str | None = None) -> User:
    now = timezone.now()
    uid = str(uuid4())
    phone = f"+99890{phone_suffix or str(abs(hash(uid)))[:7].zfill(7)}"
    user = User.objects.create(
        id=uid,
        name=name,
        phone=phone,
        password_hash="x",
        role=role,
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    if role == "student":
        StudentProfile.objects.create(
            user=user,
            available_programs=["IELTS", "MULTILEVEL", "SAT"],
            active_program="IELTS",
            is_approved=True,
            current_points=0,
            link_code=uid[:6].upper(),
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


def _make_mock_exam(exam_type: str, title: str) -> MockExam:
    now = timezone.now()
    return MockExam.objects.create(
        id=str(uuid4()),
        type=exam_type,
        title=title,
        is_demo=False,
        is_published=True,
        is_free_for_approved=True,
        profile=exam_type,
        content_version=1,
        price=0,
        created_at=now,
        updated_at=now,
    )


# ── Phase 2 Regressions ──────────────────────────────────────────────────────


@pytest.mark.django_db
def test_legacy_tests_strips_exam_spec_and_embedded_hints_for_students():
    student = _make_user("student", "Student Sanitize")
    teacher = _make_user("teacher", "Teacher Sanitize")
    now = timezone.now()

    test = LegacyTest.objects.create(
        id=str(uuid4()),
        type="ielts",
        title="Secret GE Exam",
        level="B1",
        is_demo=False,
        is_active=True,
        duration_minutes=45,
        section_question_counts={
            "format": "general_english_v1",
            "grammar": 1,
            "examSpec": {"title": "Secret", "grammar": [{"correctAnswers": ["went"], "hint": "past simple"}]},
        },
        created_at=now,
    )
    q = Question.objects.create(
        id=str(uuid4()),
        test=test,
        section="reading",
        type="short_answer",
        prompt="Yesterday I ___ home.",
        correct_answer="went",
        instructions='{"part": "grammar", "hint": "Use past tense", "explanation": "Yesterday signals past"}',
        max_score=1,
        created_at=now,
    )

    student_def = legacy_tests.definition(student, test.id)
    assert "examSpec" not in (student_def["sectionQuestionCounts"] or {})

    sanitized_q = legacy_tests.sanitize(q)
    assert "hint" not in (sanitized_q["instructions"] or "")
    assert "explanation" not in (sanitized_q["instructions"] or "")

    # Unpublished test must return 404 to student, 200 to staff
    test.is_active = False
    test.save(update_fields=["is_active"])
    with pytest.raises(ContractAPIException) as exc:
        legacy_tests.definition(student, test.id)
    assert exc.value.status_code == 404
    staff_def = legacy_tests.definition(teacher, test.id)
    assert "examSpec" in (staff_def["sectionQuestionCounts"] or {})


def test_cd_exam_sanitizer_strips_hints_and_answer_metadata():
    raw = {
        "prompt": "Pick A or B",
        "options": [{"id": "A", "label": "Alpha", "hint": "Pick me", "isCorrect": True}],
        "expectedAnswers": ["Alpha"],
        "modelAnswer": "Sample essay",
        "referenceAnswers": ["Ref"],
        "rationale": "Because...",
        "rubric": {"max": 9},
        "guidance": {"prepSeconds": 60, "hint": "Secret hint"},
    }
    cleaned = cd_exam_views._without_answer_metadata(raw)
    assert "expectedAnswers" not in cleaned
    assert "modelAnswer" not in cleaned
    assert "referenceAnswers" not in cleaned
    assert "rationale" not in cleaned
    assert "rubric" not in cleaned
    assert "hint" not in cleaned["options"][0]
    assert "isCorrect" not in cleaned["options"][0]
    assert cleaned["guidance"] == {"prepSeconds": 60}


@pytest.mark.django_db
def test_live_exam_guard_accepts_sat_skills_and_view_source_events():
    student = _make_user("student", "SAT Student")
    now = timezone.now()
    exam = _make_mock_exam("sat", "Digital SAT Practice 1")
    attempt = MockAttempt.objects.create(
        id=str(uuid4()),
        exam=exam,
        student_id=student.id,
        status="in_progress",
        mode="timed",
        current_skill="rw_module_1",
        started_at=now - timedelta(minutes=2),
        deadline_at=now + timedelta(minutes=30),
        anti_cheat_count=0,
    )
    res1 = live_exam_guard.record_event(student, attempt, "tab_switch", skill="rw_module_1")
    assert res1["eventType"] == "PAGE_HIDDEN"
    res2 = live_exam_guard.record_event(student, attempt, "view_source_attempt", skill="math_module_2")
    assert res2["eventType"] == "DEVTOOLS_OPENED"
    res3 = live_exam_guard.record_event(student, attempt, "print_attempt", skill="math_module_1")
    assert res3["eventType"] == "CLIPBOARD_ACTION_BLOCKED"


@pytest.mark.django_db
def test_digital_sat_certificate_renders_sat_sections_and_mock_verify_url():
    student = _make_user("student", "SAT Cert Student")
    now = timezone.now()
    exam = _make_mock_exam("sat", "Digital SAT Official Mock")
    attempt = MockAttempt.objects.create(
        id=str(uuid4()),
        exam=exam,
        student_id=student.id,
        status="completed",
        mode="timed",
        anti_cheat_count=0,
        started_at=now - timedelta(hours=1),
        finished_at=now,
        overall_score=1420,
        raw_scores={
            "rw_module_1": {"score": 24, "max": 27},
            "rw_module_2": {"score": 22, "max": 27},
            "math_module_1": {"score": 20, "max": 22},
            "math_module_2": {"score": 19, "max": 22},
        },
        standard_scores={
            "rw_module_1": 710,
            "math_module_1": 710,
        },
    )
    data = mock_support.certificate_data(student, attempt.id)
    assert data["isSat"] is True
    assert data["isIelts"] is False
    assert len(data["sections"]) == 4
    assert data["overallScore"] == 1420
    pdf_bytes = mock_certificate.generate(data)
    assert pdf_bytes.startswith(b"%PDF-")


# ── Phase 3 Regressions ──────────────────────────────────────────────────────


def test_openrouter_normalize_ielts_result_accepts_nested_criteria_keys():
    writing_raw = {
        "criteria": {
            "task_achievement": {"score": 7.0, "justification": "Clear overview."},
            "coherence_cohesion": {"score": 6.5, "justification": "Logical paragraphs."},
            "lexical_resource": {"score": 7.0, "justification": "Good collocations."},
            "grammatical_range": {"score": 6.5, "justification": "Minor tense slips."},
        },
        "strengths": ["Clear structure"],
        "improvements": ["Use more complex clauses"],
        "corrections": [{"original": "He go", "corrected": "He goes", "reason": "Subject-verb agreement"}],
        "summary": "Solid Band 7.0 essay.",
    }
    res_w = openrouter_free.normalize_ielts_result(writing_raw, skill="writing", word_count=260)
    assert res_w["overall_band"] == 7.0
    assert res_w["criteria"]["task_achievement"] == 7.0

    speaking_raw = {
        "criteria": {
            "fluencyCoherence": {"score": 7.0, "justification": "Natural pacing."},
            "lexicalResource": {"score": 6.5, "justification": "Good topic vocabulary."},
            "grammaticalRange": {"score": 6.5, "justification": "Accurate past forms."},
            "pronunciation": {"score": 7.0, "justification": "Clear articulation."},
        },
        "strengths": ["Confident delivery"],
        "improvements": ["Reduce fillers"],
        "summary": "Strong speaking performance.",
    }
    res_s = openrouter_free.normalize_ielts_result(speaking_raw, skill="speaking", word_count=120)
    assert res_s["overall_band"] == 7.0


def test_writing_grading_maps_ielts_grammar_and_vocabulary_justifications():
    snapshot = {
        "program": "IELTS",
        "skill": "writing",
        "evaluationPolicy": "EVIDENCE_V2",
        "pronunciationEvidence": "UNAVAILABLE",
        "parts": [
            {
                "id": "task-2",
                "task": "Discuss both views.",
                "max": 9,
                "responses": [{"prompt": "Discuss both views.", "originalResponse": "Education matters greatly for society."}],
            }
        ],
    }
    internal_tasks = [
        {
            "id": "task-2",
            "taskType": "task2",
            "max": 9,
            "taskScore": 7.0,
            "criteriaDetails": {
                "ta": {"score": 7.0, "justification": "Directly answers prompt."},
                "cc": {"score": 7.0, "justification": "Cohesive linking."},
                "lr": {"score": 7.0, "justification": "Wide lexical range."},
                "gra": {"score": 7.0, "justification": "Varied complex sentences."},
            },
            "strengths": ["Good ideas"],
            "improvements": ["Refine punctuation"],
            "corrections": [],
            "upgradedVocabulary": [],
            "summary": "Well-argued essay.",
            "topic_relevance": "partially_off_topic",
            "off_topic_reason": "Missed one side briefly.",
        }
    ]
    validated = writing_grading._build_validated_result(snapshot, "IELTS", internal_tasks)
    fb = validated["parts"][0]["feedback"]
    assert fb["grammar"] == "Varied complex sentences."
    assert fb["vocabulary"] == "Wide lexical range."
    assert validated["topic_relevance"] == "partially_off_topic"


def test_speaking_override_feedback_wins_over_existing_ai_feedback():
    existing_report = {
        "parts": [
            {
                "partId": "speaking",
                "summary": "Old AI summary",
                "strengths": ["Old AI strength"],
                "improvements": ["Old AI tip"],
                "corrections": [{"original": "a", "corrected": "b", "reason": "old"}],
                "criteria": {
                    "fluency": {"score": 6.0, "justification": "ai"},
                    "lexical": {"score": 6.0, "justification": "ai"},
                    "grammar": {"score": 6.0, "justification": "ai"},
                    "pronunciation": {"score": 6.0, "justification": "ai"},
                },
            }
        ]
    }
    override = [
        {
            "partId": "speaking",
            "summary": "Teacher custom summary",
            "strengths": ["Teacher strength"],
            "improvements": ["Teacher tip"],
            "criteria": {
                "fluency": {"score": 7.5, "justification": "teacher"},
                "lexical": {"score": 7.0, "justification": "teacher"},
                "grammar": {"score": 7.0, "justification": "teacher"},
                "pronunciation": {"score": 7.5, "justification": "teacher"},
            },
        }
    ]
    report, _, _ = speaking_grading.normalize_speaking_override_report(
        override,
        program="IELTS",
        base_report=existing_report,
    )
    part = report["parts"][0]
    assert part["summary"] == "Teacher custom summary"
    assert part["strengths"] == ["Teacher strength"]
    assert part["improvements"] == ["Teacher tip"]


@pytest.mark.django_db
def test_teacher_grade_speaking_alone_preserves_existing_writing_band():
    admin = _make_user("admin", "Admin Grader")
    student = _make_user("student", "IELTS Student")
    now = timezone.now()
    exam = _make_mock_exam("ielts_academic", "IELTS Full Mock")
    attempt = MockAttempt.objects.create(
        id=str(uuid4()),
        exam=exam,
        student_id=student.id,
        status="grading",
        mode="timed",
        anti_cheat_count=0,
        started_at=now - timedelta(hours=2),
        submitted_at=now - timedelta(minutes=10),
        section_bands={"listening": 7.5, "reading": 7.0, "writing": 6.5},
        standard_scores={"listening": 7.5, "reading": 7.0, "writing": 6.5},
    )
    assessment.teacher_grade_attempt(
        admin,
        attempt.id,
        {"speakingScore": 7.0, "teacherComment": "Good speaking fluency"},
    )
    attempt.refresh_from_db()
    assert attempt.section_bands["writing"] == 6.5
    assert attempt.section_bands["speaking"] == 7.0
    assert attempt.overall_band == 7.0


@pytest.mark.django_db
def test_entry_exam_export_rbac_teacher_with_zero_groups_gets_empty_rows():
    teacher_with_group = _make_user("teacher", "Teacher A")
    teacher_no_groups = _make_user("teacher", "Teacher Zero Groups")
    student = _make_user("student", "Entry Student")
    now = timezone.now()

    group = Group.objects.create(id=str(uuid4()), name="Group Alpha", teacher=teacher_with_group, created_at=now)
    spec = {
        "examSubtype": "ielts_entry_exam",
        "title": "Entry RBAC Test",
        "durationMinutes": 45,
        "passingScorePercent": 70,
        "parts": {
            "partA": [{"id": "pa-1", "sourceText": "Men maktabga boraman.", "referenceAnswers": ["I go to school."], "maxScore": 2}],
            "partB": [{"id": "pb-1", "sourceText": "U kitob o'qiydi.", "referenceAnswers": ["He reads a book."], "maxScore": 2}],
            "partC": [{"id": "pc-1", "subsection": "tenses", "prompt": "She ___ here.", "correctAnswers": ["lives"], "maxScore": 1}],
            "partD": {
                "title": "Passage",
                "passage": "Water boils at 100 degrees Celsius.",
                "questions": [{"id": "pd-1", "prompt": "Water boils at 100C.", "correctAnswers": ["TRUE"], "maxScore": 1}],
            },
        },
    }
    created = entry_exam.import_entry_exam(spec, actor=teacher_with_group)
    EntryExamAttempt.objects.create(
        id=str(uuid4()),
        exam_id=created["id"],
        student=student,
        group=group,
        status="completed",
        grading_status="COMPLETED",
        total_score=5.0,
        max_score=6.0,
        percent=83.3,
        passed=True,
        submitted_at=now,
    )

    zero_data = entry_exam_export.get_entry_exam_results_data(teacher_no_groups, created["id"])
    assert zero_data["rows"] == []
    assert zero_data["summary"]["total"] == 0


def test_group_report_handles_sat_track_without_keyerror():
    sample = {
        "groupName": "SAT Elite",
        "teacherName": "Mr. Smith",
        "totalStudents": 1,
        "totalEligible": 1,
        "startedStudents": 1,
        "submittedStudents": 1,
        "pendingStudents": 0,
        "gradedStudents": 1,
        "notSubmittedStudents": 0,
        "completionRate": 100,
        "groupAverageAttendance": 95,
        "totalMockAttempts": 1,
        "groupAveragesByScale": {"sat": 1380},
        "scaleSummary": {"sat": {"median": 1380, "best": 1380}},
        "students": [{"name": "Ali", "attendanceRate": 95, "mockAttemptsCount": 1, "scoresByScale": {"sat": 1380}, "lastActiveAt": "2026-12-27"}],
        "ranking": [{"rank": 1, "name": "Ali", "track": "sat", "score": 1380, "specificationVersion": "1", "scoreVersion": "1"}],
        "weakTopicsHeatmap": [{"track": "sat", "skill": "math_module_1", "topic": "Algebra", "correct": 8, "incorrect": 2, "unanswered": 0, "accuracy": 80}],
        "skills": {"sat": {"math_module_1": {"average": 690, "students": 1, "attempts": 1}}},
        "questionDifficulty": [],
        "scoreDistribution": {"sat": [{"score": 1380, "count": 1}]},
        "weeklyHistory": [],
        "history": [],
        "examHistory": [],
        "skillHistory": [],
    }
    tables = group_report._tables(sample)
    assert "Hisobot" in tables
    assert any("Digital SAT" in str(row[0]) for row in tables["Hisobot"])


@pytest.mark.django_db
def test_vocabulary_excel_export_handles_string_wrong_answers_and_sanitizes_formulas():
    teacher = _make_user("teacher", "Vocab Teacher")
    student = _make_user("student", "=CMD|' /C calc'!A0")
    now = timezone.now()
    vset = VocabularySet.objects.create(title="=HYPERLINK()", level="B1", created_by=teacher)
    VocabularyWord.objects.create(set=vset, english="mitigate", uzbek="yumshatmoq")
    VocabularyAttempt.objects.create(
        set=vset,
        student=student,
        score=0,
        total_words=1,
        percentage=0.0,
        points_awarded=0,
        wrong_answers=["mitigate"],  # legacy string entry instead of dict
        completed_at=now,
    )
    xlsx_bytes = vocabulary_service.export_vocabulary_set_excel(vset.id, actor=teacher)
    wb = openpyxl.load_workbook(BytesIO(xlsx_bytes))
    ws = wb.active
    assert ws.cell(row=5, column=2).value == "'=CMD|' /C calc'!A0"
    assert ws.cell(row=5, column=3).value == "-"  # phone redacted for non-admin teacher
    assert ws.cell(row=5, column=10).value == "mitigate"


# ── Phase 4 Regressions ──────────────────────────────────────────────────────


@pytest.mark.django_db
def test_users_post_and_parent_digest_and_leaderboard_rbac_and_validation():
    student = _make_user("student", "Regular Student")
    teacher = _make_user("teacher", "Teacher Solo")

    # POST /v1/users must return 403 for student/teacher before enumerating phone/group
    for actor in (student, teacher):
        res = _client_for(actor).post(
            "/v1/users",
            {"name": "Hack", "phone": student.phone, "password": "Password123", "role": "teacher"},
            format="json",
        )
        assert res.status_code == 403

    # POST /v1/parents/send-weekly-digest without studentId must be 403 for teacher
    digest_res = _client_for(teacher).post("/v1/parents/send-weekly-digest", {}, format="json")
    assert digest_res.status_code == 403

    # GET /v1/gamification/leaderboard?limit=bad must not 500
    lb_res = _client_for(student).get("/v1/gamification/leaderboard?limit=notanumber")
    assert lb_res.status_code == 200


@pytest.mark.django_db
def test_admin_dm_inspection_does_not_mutate_participants():
    admin = _make_user("admin", "Admin Oversight")
    teacher = _make_user("teacher", "Chat Teacher")
    student = _make_user("student", "Chat Student")
    now = timezone.now()

    thread = ChatThread.objects.create(id=str(uuid4()), type="direct", direct_key=f"dm:{min(teacher.id, student.id)}:{max(teacher.id, student.id)}")
    ChatParticipant.objects.create(thread=thread, user=teacher)
    ChatParticipant.objects.create(thread=thread, user=student)
    ChatMessage.objects.create(id=str(uuid4()), thread=thread, sender=student, kind="text", body="Hello teacher", created_at=now)

    res = chat_service.list_messages(admin, thread.id)
    assert len(res["messages"]) == 1
    assert ChatParticipant.objects.filter(thread=thread).count() == 2
    assert not ChatParticipant.objects.filter(thread=thread, user=admin).exists()


@pytest.mark.django_db
def test_vocabulary_homework_session_payload_returns_persisted_violations():
    teacher = _make_user("teacher", "HW Teacher")
    student = _make_user("student", "HW Student")
    now = timezone.now()
    group = Group.objects.create(id=str(uuid4()), name="Vocab Group", teacher=teacher, created_at=now)
    vset = VocabularySet.objects.create(title="Unit 1", level="B1", group=group, created_by=teacher)
    cohort = Cohort.objects.create(id=str(uuid4()), classroom=group, teacher=teacher, name="Vocab Group", invite_code="V12345")
    assignment = HomeworkAssignment.objects.create(
        id=str(uuid4()),
        cohort=cohort,
        title="Vocab HW",
        vocabulary_set=vset,
        vocabulary_mode="eng_uzb",
        deadline=now + timedelta(days=1),
        min_pass_percent=70,
    )
    session = VocabularyHomeworkSession.objects.create(
        assignment=assignment,
        student_id=student.id,
        mode="eng_uzb",
        questions=[],
        violations=[{"event": "tab_switch", "at": now.isoformat()}],
    )
    payload = vocabulary_homework.session_payload(session)
    assert payload["violationCount"] == 1
    assert len(payload["violations"]) == 1
