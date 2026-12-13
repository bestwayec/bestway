"""Phase 5 verification: off-topic deterministic score caps, scoring consistency,
teacher handoff, and Telegram classroom group result delivery.
"""
from __future__ import annotations

import copy
from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from django.db import connection, transaction
from django.test import SimpleTestCase, TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core import (
    assessment,
    assessment_prompts,
    assessment_quality as quality,
    assessment_results as results,
    exam_report,
    exam_report_delivery,
    groups,
    mock_scoring,
    teacher_gradebook,
    telegram_notify,
)
from apps.core.homework_scoring import ASSIGNMENT_KEY
from apps.core.models import (
    Cohort,
    ExamIntegrityIncident,
    ExamReportState,
    HomeworkAssignment,
    HomeworkSubmission,
    TelegramClassroomBinding,
    TelegramOutbox,
)
from apps.legacy_schema.models import (
    AssessmentEvaluation,
    AssessmentJob,
    AuditLog,
    Group,
    MockAnswer,
    MockAttempt,
    MockExam,
    MockExamImport,
    MockQuestion,
    MockQuestionGroup,
    MockSection,
    Notification,
    ParentStudent,
    SpeechTranscript,
    StudentProfile,
    User,
)
from common.api.exceptions import ContractAPIException
from tests.test_assessment import fixture as legacy_fixture


def _evidence_fixture(program="IELTS_ACADEMIC", skill="writing", raw=7.5, source=None):
    source = source or (
        "Football and basketball are my favorite hobbies because playing team sports keeps me healthy and active every weekend."
    )
    inp, res = legacy_fixture(program, skill)
    inp.update(
        promptVersion=quality.PROMPT_VERSION,
        evaluationPolicy=quality.EVIDENCE_POLICY,
    )
    if program == "MULTILEVEL":
        part = inp["parts"][0]
        part.update(id="informal_email" if skill == "writing" else "1.1", max=5)
        raw = min(raw, 5)
    elif skill == "speaking":
        inp["pronunciationEvidence"] = "ACOUSTIC"
        res["pronunciationEvidence"] = "ACOUSTIC"
    part = inp["parts"][0]
    resp = part["responses"][0]
    if skill == "speaking":
        resp.update(originalResponse="", transcript=source, transcriptConfidence=0.95, audioDurationMs=15000)
    else:
        resp["originalResponse"] = source
    rated = res["parts"][0]
    crit_keys = results.keys(inp)
    rated.update(
        id=part["id"],
        rawScore=raw,
        criteria={k: raw for k in crit_keys},
        evidence={k: f"Evidence for {k}" for k in crit_keys},
        evidenceQuotes=[dict(criterion=k, responseIndex=0, quote=source) for k in crit_keys],
    )
    res["confidence"] = 0.92
    return inp, res


class OffTopicEnforcementUnitTests(SimpleTestCase):
    def test_prompts_and_schema_require_topic_relevance_fields(self):
        for program in ("IELTS_ACADEMIC", "MULTILEVEL"):
            for skill in ("writing", "speaking"):
                inp, _ = _evidence_fixture(program, skill)
                prompt = assessment_prompts.system_prompt(inp)
                self.assertIn("topic_relevance", prompt)
                self.assertIn("off_topic_reason", prompt)
                self.assertIn("partially_off_topic", prompt)
                self.assertIn("memorized_or_irrelevant", prompt)

                sch = results.schema(inp)
                self.assertFalse(sch["additionalProperties"])
                self.assertIn("topic_relevance", sch["properties"])
                self.assertIn("off_topic_reason", sch["properties"])
                part_props = sch["properties"]["parts"]["items"]["properties"]
                self.assertEqual(
                    part_props["topic_relevance"]["enum"],
                    ["on_topic", "partially_off_topic", "off_topic", "memorized_or_irrelevant"],
                )
                self.assertIn("off_topic_reason", part_props)

    def test_ielts_writing_off_topic_and_memorized_caps(self):
        inp, res = _evidence_fixture("IELTS_ACADEMIC", "writing", raw=8.0)
        res["parts"][0]["topic_relevance"] = "off_topic"
        res["parts"][0]["off_topic_reason"] = "Candidate wrote about sports instead of urban transport."

        validated = results.validate(res, inp)
        part = validated["parts"][0]
        self.assertEqual(validated["topic_relevance"], "off_topic")
        self.assertTrue(validated["off_topic"])
        self.assertTrue(validated["needs_review"])
        self.assertIn("urban transport", validated["off_topic_reason"])
        self.assertLessEqual(part["criteria"]["ta"], 3.5)
        self.assertLessEqual(results.score(inp, validated)["score"], 3.5)
        self.assertLessEqual(validated["confidence"], 0.65)

        # Gibberish / completely unrelated response must cap at <= 2.0
        inp_gib, res_gib = _evidence_fixture(
            "IELTS_ACADEMIC",
            "writing",
            raw=7.5,
            source="asdfghjk qwrtypsdf zxcvbnmkl aaaaaaaa",
        )
        res_gib["parts"][0]["topic_relevance"] = "memorized_or_irrelevant"
        res_gib["parts"][0]["off_topic_reason"] = "Pure keyboard mash / gibberish."
        val_gib = results.validate(res_gib, inp_gib)
        self.assertLessEqual(val_gib["parts"][0]["criteria"]["ta"], 2.0)
        self.assertLessEqual(results.score(inp_gib, val_gib)["score"], 2.0)
        self.assertTrue(val_gib["off_topic"])
        self.assertTrue(val_gib["needs_review"])

    def test_ielts_writing_partially_off_topic_caps_ta_at_5_0(self):
        inp, res = _evidence_fixture("IELTS_ACADEMIC", "writing", raw=7.5)
        res["parts"][0]["topic_relevance"] = "partially_off_topic"
        res["parts"][0]["off_topic_reason"] = "Addresses only half of the prompt."

        validated = results.validate(res, inp)
        self.assertEqual(validated["topic_relevance"], "partially_off_topic")
        self.assertFalse(validated["off_topic"])
        self.assertEqual(validated["parts"][0]["criteria"]["ta"], 5.0)
        # Other language criteria remain intact
        self.assertEqual(validated["parts"][0]["criteria"]["lr"], 7.5)

    def test_ielts_speaking_off_topic_and_partially_off_topic_caps(self):
        inp, res = _evidence_fixture("IELTS_ACADEMIC", "speaking", raw=7.5)
        res["parts"][0]["topic_relevance"] = "off_topic"
        res["parts"][0]["off_topic_reason"] = "Memorized speech unrelated to the cue card."

        validated = results.validate(res, inp)
        self.assertTrue(validated["off_topic"])
        self.assertTrue(validated["needs_review"])
        self.assertLessEqual(results.score(inp, validated)["score"], 3.5)

        inp_p, res_p = _evidence_fixture("IELTS_ACADEMIC", "speaking", raw=7.0)
        res_p["parts"][0]["topic_relevance"] = "partially_off_topic"
        res_p["parts"][0]["off_topic_reason"] = "Drifted away from Part 3 questions."
        val_p = results.validate(res_p, inp_p)
        self.assertEqual(val_p["parts"][0]["criteria"]["fluency"], 5.0)

    def test_multilevel_writing_and_speaking_caps_prevent_b2_c1_inflation(self):
        # Full Multilevel Writing (5 + 5 + 6 = 16) with LLM trying to give max scores on memorized template
        inp, res = _evidence_fixture("MULTILEVEL", "writing", raw=5.0)
        source = inp["parts"][0]["responses"][0]["originalResponse"]
        p2 = copy.deepcopy(inp["parts"][0])
        p2.update(id="formal_email", max=5)
        p3 = copy.deepcopy(inp["parts"][0])
        p3.update(id="publication", max=6)
        inp["parts"] = [inp["parts"][0], p2, p3]

        r1 = res["parts"][0]
        r2 = copy.deepcopy(r1)
        r2["id"] = "formal_email"
        r3 = copy.deepcopy(r1)
        r3.update(
            id="publication",
            rawScore=6.0,
            criteria={k: 6.0 for k in results.keys(inp)},
            evidenceQuotes=[dict(criterion=k, responseIndex=0, quote=source) for k in results.keys(inp)],
        )
        for rp in (r1, r2, r3):
            rp["topic_relevance"] = "memorized_or_irrelevant"
            rp["off_topic_reason"] = "Memorized essay template ignoring prompt."
        res["parts"] = [r1, r2, r3]

        validated = results.validate(res, inp)
        self.assertEqual(validated["parts"][0]["rawScore"], 1.0)  # <= 25% of 5
        self.assertEqual(validated["parts"][1]["rawScore"], 1.0)  # <= 25% of 5
        self.assertEqual(validated["parts"][2]["rawScore"], 1.5)  # <= 25% of 6
        scored = results.score(inp, validated)
        self.assertEqual(scored["rawTotal"], 3.5)
        self.assertEqual(scored["level"], "BELOW_B1")  # Cannot inflate to B2/C1!
        self.assertTrue(validated["off_topic"])
        self.assertTrue(validated["needs_review"])

        # Partially off-topic Multilevel Speaking (max=6 -> <= 3.0)
        inp_s, res_s = _evidence_fixture("MULTILEVEL", "speaking", raw=5.5)
        inp_s["parts"][0].update(id="3", max=6)
        res_s["parts"][0].update(
            id="3",
            rawScore=5.5,
            criteria={k: 5.5 for k in results.keys(inp_s)},
            topic_relevance="partially_off_topic",
            off_topic_reason="Only discussed one side briefly.",
        )
        val_s = results.validate(res_s, inp_s)
        self.assertEqual(val_s["parts"][0]["rawScore"], 3.0)  # <= 50% of 6
        self.assertEqual(val_s["parts"][0]["criteria"]["taskCoverage"], 3.0)

    def test_combine_preserves_stricter_topic_relevance(self):
        inp, primary = _evidence_fixture("IELTS_ACADEMIC", "writing", raw=7.0)
        adjudicator = copy.deepcopy(primary)
        primary["parts"][0]["topic_relevance"] = "off_topic"
        primary["parts"][0]["off_topic_reason"] = "Primary rater flagged unrelated topic."
        adjudicator["parts"][0]["topic_relevance"] = "on_topic"
        adjudicator["parts"][0]["off_topic_reason"] = ""

        combined = results.combine(results.validate(primary, inp), results.validate(adjudicator, inp), inp)
        self.assertEqual(combined["topic_relevance"], "off_topic")
        self.assertTrue(combined["off_topic"])
        self.assertLessEqual(results.score(inp, combined)["score"], 3.5)

    def test_per_section_scoring_edge_cases(self):
        # 0-score IELTS attempt produces 0 raw and proper bands
        sections = [
            {"skill": "listening", "groups": [{"id": "g1", "questions": [{"id": "q1", "type": "mcq", "correctAnswer": "A", "points": 1}]}]},
            {"skill": "reading", "groups": [{"id": "g2", "questions": [{"id": "q2", "type": "mcq", "correctAnswer": "B", "points": 1}]}]},
        ]
        res_zero, _ = mock_scoring.calculate(
            "ielts_academic",
            sections,
            {"q1": {"response": "C"}, "q2": {"response": ""}},
            full_test=True,
        )
        self.assertEqual(res_zero["status"], "completed")
        self.assertEqual(res_zero["rawScores"]["listening"]["score"], 0)
        self.assertEqual(res_zero["rawScores"]["reading"]["score"], 0)

        # Official quarter-band IELTS overall rounding: 6.25 -> 6.5, 6.75 -> 7.0
        self.assertEqual(mock_scoring.ielts_overall_band([6.0, 6.0, 6.5, 6.5], full_test=True), 6.5)
        self.assertEqual(mock_scoring.ielts_overall_band([6.5, 6.5, 7.0, 7.0], full_test=True), 7.0)
        self.assertEqual(mock_scoring.round_half(6.25), 6.5)


@pytest.fixture
def pg_phase5_tables():
    models = (
        User,
        Group,
        StudentProfile,
        Notification,
        ParentStudent,
        AuditLog,
        MockExam,
        MockExamImport,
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


def _make_user(role="student", name="User", tg_chat=None):
    uid = str(uuid4())
    digits = "".join(ch for ch in uid if ch.isdigit())[:7].ljust(7, "2")
    now = timezone.now()
    u = User.objects.create(
        id=uid,
        name=name,
        phone=f"+99893{digits}",
        email=f"{uid[:8]}@bestway.local",
        role=role,
        password_hash="x",
        is_active=True,
        telegram_chat_id=tg_chat,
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
    return u


def _make_ielts_writing_exam(title="Phase 5 IELTS Mock"):
    now = timezone.now()
    exam = MockExam.objects.create(
        id=str(uuid4()),
        type="ielts_academic",
        title=title,
        is_published=True,
        is_demo=False,
        price=0,
        is_free_for_approved=True,
        created_at=now,
        updated_at=now,
        profile="full_mock",
        content_version=1,
    )
    sec_l = MockSection.objects.create(id=str(uuid4()), exam=exam, skill="listening", sort_order=1, title="Listening", duration_minutes=30)
    grp_l = MockQuestionGroup.objects.create(id=str(uuid4()), section=sec_l, sort_order=1, part_number=1, title="L1", options_reusable=False, audio_play_limit=1, created_at=now)
    q_l = MockQuestion.objects.create(id=str(uuid4()), group=grp_l, number=1, sort_order=1, type="multiple_choice", prompt="Q1", correct_answers=["A"], points=1, created_at=now)

    sec_w = MockSection.objects.create(id=str(uuid4()), exam=exam, skill="writing", sort_order=2, title="Writing", duration_minutes=60)
    grp_w1 = MockQuestionGroup.objects.create(id=str(uuid4()), section=sec_w, sort_order=1, part_number=1, title="Task 1", options_reusable=False, audio_play_limit=1, created_at=now)
    q_w1 = MockQuestion.objects.create(id=str(uuid4()), group=grp_w1, number=1, sort_order=1, type="essay_task1", prompt="Describe the chart.", points=9, created_at=now)
    grp_w2 = MockQuestionGroup.objects.create(id=str(uuid4()), section=sec_w, sort_order=2, part_number=2, title="Task 2", options_reusable=False, audio_play_limit=1, created_at=now)
    q_w2 = MockQuestion.objects.create(id=str(uuid4()), group=grp_w2, number=2, sort_order=2, type="essay_task2", prompt="Discuss urban transport.", points=9, created_at=now)
    return exam, q_l, q_w1, q_w2


@pytest.mark.django_db(transaction=True)
def test_off_topic_handoff_teacher_review_override_and_notifications(pg_phase5_tables):
    teacher_a = _make_user("teacher", "Teacher Alpha", tg_chat="71001")
    teacher_b = _make_user("teacher", "Teacher Beta", tg_chat="71002")
    student = _make_user("student", "Ali Valiyev", tg_chat="81001")
    parent = _make_user("parent", "Parent Valiyev", tg_chat="91001")
    ParentStudent.objects.create(parent_user_id=parent.id, student_id=student.id, created_at=timezone.now())

    group_a = Group.objects.create(id=str(uuid4()), name="IELTS A1", teacher=teacher_a, created_at=timezone.now())
    groups.add_student(teacher_a, group_a.id, student.id)
    cohort_a = Cohort.objects.create(
        id=str(uuid4()), classroom=group_a, name=group_a.name, teacher=teacher_a, invite_code=uuid4().hex[:8].upper(),
    )
    exam, q_l, q_w1, q_w2 = _make_ielts_writing_exam()
    assignment = HomeworkAssignment.objects.create(
        id=str(uuid4()),
        cohort=cohort_a,
        title="Mock Writing 1",
        exam=exam,
        deadline=timezone.now() + timedelta(days=1),
    )

    now = timezone.now()
    attempt = MockAttempt.objects.create(
        id=str(uuid4()),
        exam=exam,
        student_id=student.id,
        status="grading",
        mode="timed",
        flow_mode="full_test",
        started_at=now - timedelta(minutes=30),
        submitted_at=now,
        anti_cheat_count=0,
        raw_scores={"listening": {"score": 1, "max": 1}},
        section_bands={"listening": 6.5},
        media_state={ASSIGNMENT_KEY: assignment.id},
    )
    MockAnswer.objects.create(
        id=str(uuid4()), attempt=attempt, question=q_l, response="A", is_correct=True, score=1.0, is_graded=True, updated_at=now,
    )
    task1_text = "The chart illustrates steady population growth across three major cities between 2010 and 2020."
    essay_text = "Football is a very exciting game played all over the world by millions of fans every single week."
    MockAnswer.objects.create(
        id=str(uuid4()), attempt=attempt, question=q_w1, response=task1_text, is_graded=False, updated_at=now,
    )
    MockAnswer.objects.create(
        id=str(uuid4()), attempt=attempt, question=q_w2, response=essay_text, is_graded=False, updated_at=now,
    )

    part1_id = f"task1:{q_w1.id}"
    part2_id = f"task2:{q_w2.id}"
    snapshot = {
        "program": "IELTS_ACADEMIC",
        "skill": "writing",
        "pronunciationEvidence": "UNAVAILABLE",
        "rubricVersion": "IELTS_WRITING_RUBRIC_V1",
        "promptVersion": quality.PROMPT_VERSION,
        "evaluationPolicy": quality.EVIDENCE_POLICY,
        "specificationVersion": None,
        "speakingProfileVersion": None,
        "parts": [
            {
                "id": part1_id,
                "max": 9,
                "weight": 1,
                "task": "Describe the chart.",
                "context": "",
                "responses": [{"questionId": q_w1.id, "prompt": "Describe the chart.", "partNumber": 1, "originalResponse": task1_text}],
            },
            {
                "id": part2_id,
                "max": 9,
                "weight": 2,
                "task": "Discuss urban transport.",
                "context": "",
                "responses": [{"questionId": q_w2.id, "prompt": "Discuss urban transport.", "partNumber": 2, "originalResponse": essay_text}],
            },
        ],
    }
    raw_ai = results.empty(snapshot)
    raw_ai["confidence"] = 0.91
    raw_ai["parts"][0].update(
        rawScore=6.0,
        criteria={"ta": 6.0, "cc": 6.0, "lr": 6.0, "gra": 6.0},
        evidence={k: f"Task 1 {k}" for k in ("ta", "cc", "lr", "gra")},
        evidenceQuotes=[{"criterion": k, "responseIndex": 0, "quote": task1_text} for k in ("ta", "cc", "lr", "gra")],
        topic_relevance="on_topic",
        off_topic_reason="",
    )
    raw_ai["parts"][1].update(
        rawScore=7.5,
        criteria={"ta": 7.5, "cc": 7.5, "lr": 7.5, "gra": 7.5},
        evidence={k: f"Demonstrated {k}" for k in ("ta", "cc", "lr", "gra")},
        evidenceQuotes=[{"criterion": k, "responseIndex": 0, "quote": essay_text} for k in ("ta", "cc", "lr", "gra")],
        topic_relevance="off_topic",
        off_topic_reason="Essay discusses football instead of urban transport.",
    )
    validated_ai = results.validate(raw_ai, snapshot)
    assert validated_ai["off_topic"] is True
    assert validated_ai["parts"][1]["rawScore"] <= 3.5
    assert results.score(snapshot, validated_ai)["score"] == 4.5  # (6.0 + 2*3.5) / 3 = 4.33 -> 4.5

    job = AssessmentJob.objects.create(
        id=str(uuid4()),
        attempt=attempt,
        student_id=student.id,
        program="IELTS_ACADEMIC",
        skill="writing",
        input_hash="hash-p5",
        input_snapshot=snapshot,
        generation=0,
        attempt_count=1,
        version=1,
        rubric_version="IELTS_WRITING_RUBRIC_V1",
        prompt_version=quality.PROMPT_VERSION,
        policy_mode="FULL_MOCK_AI_WITH_REVIEW",
        status="PROCESSING",
        lease_token="lease-p5",
        lease_expires_at=now + timedelta(minutes=10),
        created_at=now,
        updated_at=now,
    )
    ev = AssessmentEvaluation.objects.create(
        id=str(uuid4()),
        job=job,
        role="PRIMARY",
        attempt_number=1,
        status="SUCCEEDED",
        provider="openrouter",
        model="test-model",
        input_hash="hash-p5",
        result=validated_ai,
        uncertain=False,
        started_at=now,
        completed_at=now,
    )

    # AI finishes -> forces NEEDS_REVIEW with OFF_TOPIC_REVIEW_REQUIRED + alerts Teacher A
    with TestCase.captureOnCommitCallbacks(execute=True):
        assessment.finish(job, validated_ai, ev.id, False)

    job.refresh_from_db()
    assert job.status == "NEEDS_REVIEW"
    assert job.failure_code == "OFF_TOPIC_REVIEW_REQUIRED"
    assert job.ai_score == 4.5
    assert Notification.objects.filter(user_id=teacher_a.id, text__icontains="Off-topic").exists()
    assert TelegramOutbox.objects.filter(
        recipient_id=teacher_a.id, kind="teacher", dedupe_key=f"off_topic_review:{attempt.id}:writing:{teacher_a.id}",
    ).exists()

    # Teacher A sees offTopic flag in gradebook and assessment details; student does NOT see unreleased feedback
    actor_a = SimpleNamespace(id=teacher_a.id, role="teacher", name=teacher_a.name, is_authenticated=True)
    actor_b = SimpleNamespace(id=teacher_b.id, role="teacher", name=teacher_b.name, is_authenticated=True)
    actor_stu = SimpleNamespace(id=student.id, role="student", name=student.name, is_authenticated=True)

    gb = teacher_gradebook.build_gradebook(actor_a, {})
    row = next(r for r in gb["rows"] if r["attemptId"] == attempt.id)
    assert row["offTopic"] is True
    assert row["topicRelevance"] == "off_topic"
    assert row["needsTeacherReview"] is True

    teacher_view = assessment.for_attempt(actor_a, attempt.id)
    assert teacher_view["offTopic"] is True
    assert teacher_view["topicRelevance"] == "off_topic"
    assert "football" in teacher_view["offTopicReason"].lower()

    student_before = assessment.for_attempt(actor_stu, attempt.id)
    assert student_before["offTopic"] is False
    assert student_before["assessments"][0]["approvedFeedback"] is None

    # Cross-teacher authorization: Teacher B cannot review Teacher A's student attempt
    with pytest.raises(ContractAPIException) as forbidden:
        assessment.review(actor_b, job.id, {
            "action": "ACCEPT",
            "expectedVersion": job.version,
            "reason": "Unauthorized attempt",
        })
    assert forbidden.value.status_code in (403, 404)

    # Teacher A accepts the capped AI result -> atomic recompute -> student + parent notified
    review_res = assessment.review(actor_a, job.id, {
        "action": "ACCEPT",
        "expectedVersion": job.version,
        "reason": "Confirmed off-topic response.",
        "comment": "Please answer the exact prompt next time.",
    })
    assert review_res["saved"] is True
    assert review_res["status"] == "SUCCEEDED"

    attempt.refresh_from_db()
    assert attempt.status == "completed"
    assert attempt.section_bands["writing"] == 4.5
    assert Notification.objects.filter(user_id=student.id, type="test_result").exists()
    assert Notification.objects.filter(user_id=parent.id, type="test_result").exists()
    assert TelegramOutbox.objects.filter(
        recipient_id=student.id, kind="results", dedupe_key__startswith=f"attempt_final:{attempt.id}:",
    ).exists()

    # Teacher A overrides scores -> atomic recompute updates writing band & notifies again
    job.refresh_from_db()
    override_res = assessment.review(actor_a, job.id, {
        "action": "OVERRIDE",
        "expectedVersion": job.version,
        "reason": "Adjusting after manual review.",
        "parts": [
            {"id": part1_id, "criteria": {"ta": 5.0, "cc": 5.0, "lr": 5.0, "gra": 5.0}},
            {"id": part2_id, "criteria": {"ta": 3.0, "cc": 3.0, "lr": 3.0, "gra": 3.0}},
        ],
    })
    assert override_res["saved"] is True
    attempt.refresh_from_db()
    assert attempt.section_bands["writing"] == 3.5  # (5.0 + 2*3.0)/3 = 3.67 -> 3.5

    # Now student sees released offTopic badge & reason
    student_after = assessment.for_attempt(actor_stu, attempt.id)
    assert student_after["offTopic"] is True
    assert student_after["topicRelevance"] == "off_topic"


@pytest.mark.django_db(transaction=True)
def test_telegram_group_results_escaping_chunking_idempotency_and_ownership(pg_phase5_tables):
    teacher_a = _make_user("teacher", "Teacher Board A", tg_chat="72001")
    teacher_b = _make_user("teacher", "Teacher Board B", tg_chat="72002")
    group_a = Group.objects.create(id=str(uuid4()), name="IELTS <Elite> & Co", teacher=teacher_a, created_at=timezone.now())
    group_b = Group.objects.create(id=str(uuid4()), name="Other Group", teacher=teacher_b, created_at=timezone.now())
    cohort_a = Cohort.objects.create(
        id=str(uuid4()), classroom=group_a, name=group_a.name, teacher=teacher_a, invite_code=uuid4().hex[:8].upper(),
    )
    cohort_b = Cohort.objects.create(
        id=str(uuid4()), classroom=group_b, name=group_b.name, teacher=teacher_b, invite_code=uuid4().hex[:8].upper(),
    )
    TelegramClassroomBinding.objects.create(
        group=group_a,
        chat_id="-100777888",
        chat_title="IELTS Elite Chat",
        bound_by_id=teacher_a.id,
        verified_telegram_id=teacher_a.telegram_chat_id,
        is_active=True,
        bot_can_post=True,
        verified_at=timezone.now(),
    )

    exam, _, _, _ = _make_ielts_writing_exam("Final Mock <2026>")
    now = timezone.now()
    # Create 50 students to guarantee the ranked report exceeds 4096 chars and must split cleanly
    students = []
    for i in range(50):
        name = f"<script>Student {i:02d} & LongName</script>" if i == 0 else f"Student Candidate Number {i:02d} Karimov"
        st = _make_user("student", name)
        groups.add_student(teacher_a, group_a.id, st.id)
        students.append(st)

    assignment_a = HomeworkAssignment.objects.create(
        id=str(uuid4()),
        cohort=cohort_a,
        title="Group Mock <Final>",
        exam=exam,
        deadline=now - timedelta(hours=1),
        participant_ids=[s.id for s in students],
    )
    assignment_b = HomeworkAssignment.objects.create(
        id=str(uuid4()),
        cohort=cohort_b,
        title="Teacher B Exam",
        exam=exam,
        deadline=now - timedelta(hours=1),
    )

    for idx, st in enumerate(students):
        band = 8.0 - (idx % 6) * 0.5
        att = MockAttempt.objects.create(
            id=str(uuid4()),
            exam=exam,
            student_id=st.id,
            status="completed",
            mode="timed",
            flow_mode="full_test",
            started_at=now - timedelta(hours=2),
            submitted_at=now - timedelta(hours=1, minutes=10),
            finished_at=now - timedelta(hours=1),
            anti_cheat_count=0,
            section_bands={"listening": band, "reading": band, "writing": 3.0 if idx == 0 else band, "speaking": band},
            overall_band=band,
            media_state={ASSIGNMENT_KEY: assignment_a.id, "is_teacher_reviewed": True},
        )
        if idx == 0:
            # Flag student 0 with off-topic Writing and an integrity incident
            AssessmentJob.objects.create(
                id=str(uuid4()),
                attempt=att,
                student_id=st.id,
                program="IELTS_ACADEMIC",
                skill="writing",
                input_hash="h-ot",
                input_snapshot={"program": "IELTS_ACADEMIC", "skill": "writing", "parts": []},
                generation=0,
                attempt_count=1,
                version=1,
                rubric_version="IELTS_WRITING_RUBRIC_V1",
                prompt_version=quality.PROMPT_VERSION,
                policy_mode="FULL_MOCK_AI_WITH_REVIEW",
                status="SUCCEEDED",
                final_score=3.0,
                final_score_source="TEACHER",
                final_result={"topic_relevance": "off_topic", "off_topic": True, "off_topic_reason": "Unrelated essay."},
                approved_feedback={"topic_relevance": "off_topic", "off_topic": True, "off_topic_reason": "Unrelated essay."},
                created_at=now,
                updated_at=now,
            )
            ExamIntegrityIncident.objects.create(
                id=str(uuid4()),
                attempt=att,
                student_id=st.id,
                exam=exam,
                group=group_a,
                supervisor_id=teacher_a.id,
                event_type="window_blur",
                observed_at=now,
            )

    report = exam_report.build(assignment_a, now=now)
    assert report["stage"] == "final"
    first_row = next(r for r in report["rows"] if r["studentId"] == students[0].id)
    assert first_row["offTopicSkills"] == ["writing"]
    assert first_row["monitor"]["incidents"] == 1

    # Verify Uzbek & English formatting, HTML escaping, flags, and strict <= 3500 (< 4096) splitting
    for lang in ("uz", "en"):
        pages = exam_report_delivery.pages(report, lang)
        assert len(pages) >= 2
        assert sum(len(p) for p in pages) > 4096
        for page in pages:
            assert len(page) <= exam_report_delivery.PAGE_LIMIT
            assert len(page) <= 4096
            assert "<script>" not in page
        combined = "\n".join(pages)
        assert "&lt;script&gt;Student 00 &amp; LongName&lt;/script&gt;" in combined
        assert "⚠️ Off-topic (W)" in combined
        assert "🛡️ 1" in combined
        assert "L:" in combined and "R:" in combined and "W:" in combined and "S:" in combined

    # Deliver ranked group summary to bound Telegram classroom group + verify idempotency on retry
    actor_a = SimpleNamespace(id=teacher_a.id, role="teacher", name=teacher_a.name, is_authenticated=True)
    actor_b = SimpleNamespace(id=teacher_b.id, role="teacher", name=teacher_b.name, is_authenticated=True)

    first_delivery = exam_report_delivery.deliver_group_summary(assignment_a.id, actor=actor_a, now=now)
    assert first_delivery["queued"] == first_delivery["pages"] >= 2
    assert first_delivery["chatId"] == "-100777888"

    retry_delivery = exam_report_delivery.deliver_group_summary(assignment_a.id, actor=actor_a, now=now + timedelta(seconds=10))
    assert retry_delivery["queued"] == 0
    assert TelegramOutbox.objects.filter(
        group_id=group_a.id, dedupe_key__startswith=f"exam_group_board:{assignment_a.id}:",
    ).count() == first_delivery["pages"]

    # Manual homework_group_report is also idempotent on retry
    m1 = telegram_notify.homework_group_report(assignment_a.id, reason="manual", now=now)
    m2 = telegram_notify.homework_group_report(assignment_a.id, reason="manual", now=now + timedelta(seconds=5))
    assert m1["queuedGroup"] is True
    assert m2["queuedGroup"] is False

    # Ownership enforcement on POST /v1/groups/<group_id>/telegram-report
    client_a = APIClient()
    client_a.force_authenticate(user=actor_a)
    client_b = APIClient()
    client_b.force_authenticate(user=actor_b)

    # Teacher B cannot publish for Group A
    assert client_b.post(
        f"/v1/groups/{group_a.id}/telegram-report",
        {"assignmentId": assignment_a.id, "includeLeaderboard": True},
        format="json",
    ).status_code == 403

    # Teacher A cannot hijack Group B's assignment through Group A's endpoint
    assert client_a.post(
        f"/v1/groups/{group_a.id}/telegram-report",
        {"assignmentId": assignment_b.id, "includeLeaderboard": True},
        format="json",
    ).status_code == 404

    # Teacher A calling own group + own assignment succeeds (and idempotently reuses existing outbox rows)
    ok_resp = client_a.post(
        f"/v1/groups/{group_a.id}/telegram-report",
        {"assignmentId": assignment_a.id, "includeLeaderboard": True},
        format="json",
    )
    assert ok_resp.status_code == 200
    assert ok_resp.json()["data"]["leaderboard"]["chatId"] == "-100777888"
