"""Regression tests for Milestones 1–4:
- 4-part IELTS Entry Exam template, validation, import & passingScorePercent config
- Deterministic Part C (multi-gap + contractions) & Part D (TFNG) grading
- Semantic DeepSeek translation grading (synonyms -> 2.0, wrong/blank -> 0.0, fallback, offline)
- Background worker processing + teacher override recalculation
- Examiner-grade IELTS Writing Task 1 & Task 2 structured feedback parser + IELTS vs Multilevel separation
- Bulk Excel (.xlsx) & PDF (.pdf) export endpoints with 403 RBAC for students
"""
from __future__ import annotations

import io
import json
import os
from datetime import datetime, timezone as dt_tz
from unittest.mock import patch
from uuid import uuid4

import openpyxl
import pytest
from django.db import connection, transaction
from rest_framework.test import APIClient

from apps.core import entry_exam, entry_exam_export, entry_exam_grading, openrouter_free, writing_rubric
from apps.core.models import EntryExamAttempt
from apps.legacy_schema.models import Group, Question, StudentProfile, Test as LegacyTest, User


@pytest.fixture
def legacy_tables():
    models = (User, Group, StudentProfile, LegacyTest, Question)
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


def _make_user(role: str, name: str) -> User:
    now = datetime.now(dt_tz.utc)
    return User.objects.create(
        id=str(uuid4()),
        name=name,
        phone=f"+99890{str(uuid4().int)[:7]}",
        email=None,
        password_hash="not-used",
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


@pytest.mark.django_db(transaction=True)
class TestEntryExamEndToEnd:
    def test_template_structure_import_and_passing_score_update(self, legacy_tables):
        teacher = _make_user("teacher", "Teacher Dilnoza")
        student = _make_user("student", "Student Ali")

        # Student forbidden from template endpoint
        assert _client_for(student).get("/api/v1/general-english/entry-template").status_code == 403

        # Teacher fetches ready-made 105-mark Entry Exam template
        t_client = _client_for(teacher)
        tpl_res = t_client.get("/api/v1/general-english/entry-template")
        assert tpl_res.status_code == 200
        tpl = tpl_res.json()["data"]
        assert tpl["schemaVersion"] == "entry-exam-1.0"
        assert tpl["passingScorePercent"] == 70
        assert tpl["strictProctoring"] is True
        assert len(tpl["parts"]["partA"]) == 15
        assert len(tpl["parts"]["partB"]) == 15
        assert len(tpl["parts"]["partD"]["questions"]) == 5
        scores = entry_exam.compute_entry_exam_max_scores(tpl)
        assert scores == {"partA": 30.0, "partB": 30.0, "partC": 40.0, "partD": 5.0, "total": 105.0}

        # Validate & import
        val_res = t_client.post("/api/v1/general-english/validate", {"package": tpl}, format="json")
        assert val_res.status_code == 200
        assert val_res.json()["data"]["canImport"] is True

        imp_res = t_client.post("/api/v1/general-english/import", tpl, format="json")
        assert imp_res.status_code == 201
        created = imp_res.json()["data"]
        exam_id = created["id"]
        assert created["examSubtype"] == "ielts_entry_exam"
        assert created["passingScorePercent"] == 70.0
        assert created["maxScores"]["total"] == 105.0

        # Teacher updates passingScorePercent
        patch_res = t_client.patch(
            f"/api/v1/general-english/exams/{exam_id}",
            {"passingScorePercent": 75},
            format="json",
        )
        assert patch_res.status_code == 200
        assert patch_res.json()["data"]["passingScorePercent"] == 75.0

    def test_strip_entry_exam_answers_removes_all_hints_and_keys(self):
        tpl = entry_exam.entry_exam_template()
        assert any(item.get("hint") for item in tpl["parts"]["partA"])
        assert any(item.get("hint") for item in tpl["parts"]["partB"])

        stripped = entry_exam.strip_entry_exam_answers(tpl)
        for part_key in ("partA", "partB"):
            assert len(stripped["parts"][part_key]) == 15
            for item in stripped["parts"][part_key]:
                assert "hint" not in item
                assert "referenceAnswers" not in item
        for item in stripped["parts"]["partC"]:
            assert "hint" not in item
            assert "correctAnswers" not in item
            assert "explanation" not in item
            for gap in item.get("gaps") or []:
                assert "correctAnswers" not in gap
        for item in stripped["parts"]["partD"]["questions"]:
            assert "hint" not in item
            assert "correctAnswers" not in item
            assert "explanation" not in item

    def test_deterministic_part_c_multi_gap_contractions_and_part_d_tfng(self):
        tpl = entry_exam.entry_exam_template()
        answers = {
            # Contraction normalization: "don't get" == "do not get"
            "pc-22": "  don't   get ",
            # Multi-gap item (pc-11): 2 gaps -> 2 marks
            "pc-11-g1": "harder",
            "pc-11-g2": "more confident",
            # Multi-gap item (pc-12): 1 right, 1 wrong -> 1/2 marks
            "pc-12-g1": "further",
            "pc-12-g2": "comfortablest",
            # Part D TFNG normalized variants
            "pd-1": "t",
            "pd-2": "FALSE",
            "pd-3": "true",
            "pd-4": "ng",
            "pd-5": "FALSE",  # wrong
        }
        part_c = entry_exam_grading.grade_entry_part_c(tpl["parts"]["partC"], answers)
        assert part_c["maxScore"] == 40.0
        by_id_c = {i["id"]: i for i in part_c["items"]}
        assert by_id_c["pc-22"]["isCorrect"] is True
        assert by_id_c["pc-11"]["score"] == 2.0
        assert by_id_c["pc-12"]["score"] == 1.0

        part_d = entry_exam_grading.grade_entry_part_d(tpl["parts"]["partD"], answers)
        assert part_d["maxScore"] == 5.0
        assert part_d["score"] == 4.0

    def test_semantic_deepseek_translation_grading_synonyms_strict_zero_and_fallback(self):
        items = [
            {
                "id": "pa-1",
                "sourceText": "2015-yilda elektr avtomobillar savdosi keskin oshdi.",
                "referenceAnswers": ["In 2015, sales of electric cars rose sharply."],
                "maxScore": 2,
            },
            {
                "id": "pa-2",
                "sourceText": "Ushbu chiziqli grafik internet foydalanuvchilarini ko'rsatadi.",
                "referenceAnswers": ["The line graph shows internet users."],
                "maxScore": 2,
            },
            {
                "id": "pa-3",
                "sourceText": "2018-yildan keyin ko'mir iste'moli sezilarli darajada kamaydi.",
                "referenceAnswers": ["After 2018, coal consumption fell significantly."],
                "maxScore": 2,
            },
            {
                "id": "pa-4",
                "sourceText": "Jadval o'rtacha ish haqini taqqoslaydi.",
                "referenceAnswers": ["The table compares average salaries."],
                "maxScore": 2,
            },
        ]
        answers = {
            # Synonym-rich paraphrase ("increased dramatically" instead of "rose sharply") -> 2.0
            "pa-1": "Electric vehicle sales increased dramatically in 2015.",
            # Wrong meaning -> 0.0 (zero pity marks)
            "pa-2": "Yesterday I ate apples in the garden.",
            # Blank -> deterministic 0.0 before AI call
            "pa-3": "",
            # Minor article slip -> 1.5
            "pa-4": "Table compares average salaries.",
        }

        calls: list[str] = []

        def mocked_transport(url, payload, headers, timeout=25.0):
            calls.append(payload["model"])
            # First call simulates primary DeepSeek rate-limited -> fallback to next model
            if len(calls) == 1:
                raise openrouter_free.OpenRouterUnavailable("http_error", model=payload["model"], status=429)
            body = {
                "items": [
                    {
                        "id": "pa-1",
                        "score": 2.0,
                        "maxScore": 2,
                        "verdict": "correct",
                        "modelTranslation": "Electric car sales increased dramatically in 2015.",
                        "feedback": "Accurate meaning and natural synonyms accepted.",
                        "errorHighlights": [],
                    },
                    {
                        "id": "pa-2",
                        "score": 0.0,
                        "maxScore": 2,
                        "verdict": "incorrect",
                        "modelTranslation": "The line graph illustrates internet users.",
                        "feedback": "Completely wrong meaning.",
                        "errorHighlights": [
                            {"original": "ate apples", "corrected": "shows internet users", "reason": "Wrong meaning"}
                        ],
                    },
                    {
                        "id": "pa-4",
                        "score": 1.5,
                        "maxScore": 2,
                        "verdict": "correct",
                        "modelTranslation": "The table compares average salaries.",
                        "feedback": "Missing definite article 'The'.",
                        "errorHighlights": [
                            {"original": "Table", "corrected": "The table", "reason": "Missing article 'The'"}
                        ],
                    },
                ]
            }
            return {"choices": [{"message": {"role": "assistant", "content": json.dumps(body)}}]}

        with patch.dict(
            os.environ,
            {
                "OPENROUTER_API_KEY": "test-key",
                "OPENROUTER_MODEL": "deepseek/deepseek-v4.1-flash-1214",
                "OPENROUTER_FREE_MODELS": "openrouter/free,deepseek/deepseek-r1-0528:free",
            },
            clear=False,
        ):
            res = entry_exam_grading.grade_translation_batch(
                items,
                answers,
                part_key="partA",
                transport=mocked_transport,
            )

        assert calls[0] == "deepseek/deepseek-v4.1-flash-1214"
        assert calls[1] == "openrouter/free"
        by_id = {i["id"]: i for i in res["items"]}
        assert by_id["pa-1"]["score"] == 2.0
        assert by_id["pa-1"]["verdict"] == "correct"
        assert by_id["pa-2"]["score"] == 0.0
        assert by_id["pa-2"]["verdict"] == "incorrect"
        assert by_id["pa-3"]["score"] == 0.0
        assert by_id["pa-3"]["source"] == "deterministic_zero"
        assert by_id["pa-4"]["score"] == 1.5
        assert len(by_id["pa-4"]["errorHighlights"]) == 1
        assert res["score"] == 3.5

        # Safe offline fallback (no API key) never crashes and accepts exact/synonym match while rejecting blank/wrong
        with patch.dict(os.environ, {"OPENROUTER_API_KEY": ""}, clear=False):
            offline = entry_exam_grading.grade_translation_batch(items, answers, part_key="partA")
        off_by_id = {i["id"]: i for i in offline["items"]}
        assert off_by_id["pa-1"]["score"] == 2.0
        assert off_by_id["pa-2"]["score"] == 0.0
        assert off_by_id["pa-3"]["score"] == 0.0

    def test_worker_grading_pass_fail_teacher_override_and_xlsx_pdf_export(self, legacy_tables):
        teacher = _make_user("teacher", "Teacher Sardor")
        other_teacher = _make_user("teacher", "Other Teacher")
        student_pass = _make_user("student", "Aziza Karimova")
        student_fail = _make_user("student", "Bobur Toshmatov")
        now = datetime.now(dt_tz.utc)
        group = Group.objects.create(id=str(uuid4()), name="IELTS Foundation A", teacher=teacher, created_at=now)
        StudentProfile.objects.create(
            user=student_pass,
            available_programs=["IELTS"],
            active_program="IELTS",
            is_approved=True,
            group=group,
            current_points=0,
            link_code=f"L-{uuid4().hex[:6]}",
            created_at=now,
            game_qualified=False,
        )
        StudentProfile.objects.create(
            user=student_fail,
            available_programs=["IELTS"],
            active_program="IELTS",
            is_approved=True,
            group=group,
            current_points=0,
            link_code=f"L-{uuid4().hex[:6]}",
            created_at=now,
            game_qualified=False,
        )

        # Compact 4-part Entry Exam (Part A: 2x2=4, Part B: 2x2=4, Part C: 2=2, Part D: 2=2 => 12 marks, pass=70%)
        compact_spec = {
            "schemaVersion": "entry-exam-1.0",
            "examSubtype": "ielts_entry_exam",
            "title": "Compact Entry Exam",
            "description": "Compact 4-part test",
            "targetLevel": "Fundamental -> IELTS",
            "durationMinutes": 30,
            "passingScorePercent": 70,
            "strictProctoring": True,
            "publish": True,
            "parts": {
                "partA": [
                    {"id": "pa-1", "direction": "uz_to_en", "maxScore": 2, "sourceText": "Savdo keskin oshdi.", "referenceAnswers": ["Sales rose sharply."]},
                    {"id": "pa-2", "direction": "uz_to_en", "maxScore": 2, "sourceText": "Grafik o'sishni ko'rsatadi.", "referenceAnswers": ["The graph shows growth."]},
                ],
                "partB": [
                    {"id": "pb-1", "direction": "uz_to_en", "maxScore": 2, "sourceText": "Ta'lim juda muhim.", "referenceAnswers": ["Education is very important."]},
                    {"id": "pb-2", "direction": "uz_to_en", "maxScore": 2, "sourceText": "Sport salomatlikni yaxshilaydi.", "referenceAnswers": ["Sport improves health."]},
                ],
                "partC": [
                    {"id": "pc-1", "subsection": "tenses", "kind": "gap_fill", "prompt": "Water ___ at 100C.", "correctAnswers": ["boils"], "points": 1},
                    {"id": "pc-2", "subsection": "articles", "kind": "gap_fill", "prompt": "She waited ___ hour.", "correctAnswers": ["an"], "points": 1},
                ],
                "partD": {
                    "title": "Short Passage",
                    "passage": "Green roofs cool buildings during summer and absorb rainwater during storms.",
                    "questions": [
                        {"id": "pd-1", "kind": "tfng", "prompt": "Green roofs cool buildings.", "correctAnswers": ["TRUE"]},
                        {"id": "pd-2", "kind": "tfng", "prompt": "Green roofs increase heat.", "correctAnswers": ["FALSE"]},
                    ],
                },
            },
        }
        created = entry_exam.import_entry_exam(compact_spec, actor=teacher)
        exam_id = created["id"]

        # Submit student_pass (async -> queued PENDING) & student_fail
        s1_client = _client_for(student_pass)
        sub1 = s1_client.post(
            f"/api/v1/exams/{exam_id}/entry-submit",
            {
                "answers": {
                    "pa-1": "Sales increased dramatically.",
                    "pa-2": "The chart illustrates growth.",
                    "pb-1": "Education is very important.",
                    "pb-2": "Sport improves health.",
                    "pc-1": "boils",
                    "pc-2": "an",
                    "pd-1": "TRUE",
                    "pd-2": "FALSE",
                },
                "violations": [],
            },
            format="json",
        )
        assert sub1.status_code == 201
        att1_id = sub1.json()["data"]["attemptId"]
        assert sub1.json()["data"]["gradingStatus"] == "PENDING"
        assert sub1.json()["data"]["partCScore"] == 2.0
        assert sub1.json()["data"]["partDScore"] == 2.0

        s2_client = _client_for(student_fail)
        sub2 = s2_client.post(
            f"/api/v1/exams/{exam_id}/entry-submit",
            {
                "answers": {
                    "pa-1": "wrong answer",
                    "pa-2": "",
                    "pb-1": "",
                    "pb-2": "",
                    "pc-1": "boils",
                    "pc-2": "a",
                    "pd-1": "TRUE",
                    "pd-2": "TRUE",
                },
                "violations": ["tab_switch", "fullscreen_exit"],
            },
            format="json",
        )
        assert sub2.status_code == 201
        att2_id = sub2.json()["data"]["attemptId"]

        # Run worker processing offline (no API key) -> grades both attempts cleanly
        with patch.dict(os.environ, {"OPENROUTER_API_KEY": ""}, clear=False):
            processed = entry_exam_grading.process_pending_entry_exam_attempts(limit=5)
        assert processed == 2

        att1 = EntryExamAttempt.objects.get(id=att1_id)
        att2 = EntryExamAttempt.objects.get(id=att2_id)
        assert att1.grading_status == "COMPLETED"
        assert att1.passed is True
        assert att1.total_score == 12.0
        assert att1.percent == 100.0
        assert att2.grading_status == "COMPLETED"
        assert att2.passed is False
        assert att2.violations_count == 2

        # Teacher override on att2 -> raise all 4 translation items to 2.0 -> total 10/12 (83.3%) -> flips passed to True!
        t_client = _client_for(teacher)
        ov_res = t_client.patch(
            f"/api/v1/exams/{exam_id}/attempts/{att2_id}/override",
            {
                "overrides": [
                    {"itemId": "pa-1", "part": "partA", "score": 2.0, "feedback": "Accepted by teacher"},
                    {"itemId": "pa-2", "part": "partA", "score": 2.0, "feedback": "Accepted by teacher"},
                    {"itemId": "pb-1", "part": "partB", "score": 2.0, "feedback": "Accepted by teacher"},
                    {"itemId": "pb-2", "part": "partB", "score": 2.0, "feedback": "Accepted by teacher"},
                ]
            },
            format="json",
        )
        assert ov_res.status_code == 200
        ov_data = ov_res.json()["data"]
        assert ov_data["partAScore"] == 4.0
        assert ov_data["partBScore"] == 4.0
        assert ov_data["totalScore"] == 10.0
        assert ov_data["percent"] == 83.3
        assert ov_data["passed"] is True

        # Flip att2 back to failing (0 on pa-1, pa-2, pb-1, pb-2) so export has 1 Passed & 1 Failed
        t_client.patch(
            f"/api/v1/exams/{exam_id}/attempts/{att2_id}/override",
            {
                "overrides": [
                    {"itemId": "pa-1", "part": "partA", "score": 0.0, "feedback": "Incorrect"},
                    {"itemId": "pa-2", "part": "partA", "score": 0.0, "feedback": "Blank"},
                    {"itemId": "pb-1", "part": "partB", "score": 0.0, "feedback": "Blank"},
                    {"itemId": "pb-2", "part": "partB", "score": 0.0, "feedback": "Blank"},
                ]
            },
            format="json",
        )

        # RBAC: student gets 403 on results and exports; other teacher gets 403 on teacher's group
        assert s1_client.get(f"/api/v1/exams/{exam_id}/results").status_code == 403
        assert s1_client.get(f"/api/v1/exams/{exam_id}/results/export?format=xlsx").status_code == 403
        assert s1_client.get(f"/api/v1/exams/{exam_id}/results/export?format=pdf").status_code == 403
        assert _client_for(other_teacher).get(f"/api/v1/exams/{exam_id}/results/export?format=xlsx&group_id={group.id}").status_code == 403

        # Excel (.xlsx) export: valid workbook with exact columns, rows, and Pass/Fail summary
        xlsx_res = t_client.get(f"/api/v1/exams/{exam_id}/results/export?format=xlsx&group_id={group.id}&attempt_scope=first")
        assert xlsx_res.status_code == 200
        assert "spreadsheetml" in xlsx_res["Content-Type"]
        wb = openpyxl.load_workbook(io.BytesIO(xlsx_res.content))
        ws = wb.active
        header_vals = [ws.cell(row=4, column=c).value for c in range(1, 13)]
        assert header_vals[0] == "#"
        assert header_vals[1] == "Student Name"
        assert header_vals[2] == "Group"
        assert header_vals[9] == "Status (O'tgan / O'tmagan)"
        assert header_vals[10] == "Violations"
        assert header_vals[11] == "Submitted At"
        statuses = {ws.cell(row=5, column=10).value, ws.cell(row=6, column=10).value}
        assert statuses == {"O'tgan", "O'tmagan"}
        summary_text = str(ws.cell(row=8, column=1).value)
        assert "Total: 2" in summary_text
        assert "Passed: 1" in summary_text
        assert "Failed: 1" in summary_text

        # PDF (.pdf) export: valid PDF header & non-trivial bytes
        pdf_res = t_client.get(f"/api/v1/exams/{exam_id}/results/export?format=pdf&group_id={group.id}&attempt_scope=first")
        assert pdf_res.status_code == 200
        assert pdf_res["Content-Type"] == "application/pdf"
        assert pdf_res.content.startswith(b"%PDF-")
        assert len(pdf_res.content) > 1000


class TestExaminerGradeIeltsWritingFeedback:
    def test_ielts_writing_structured_feedback_rounding_and_word_count_honesty(self):
        raw_t2 = {
            "criteriaFeedback": {
                "taskResponse": {"score": 7.0, "justification": "Addresses both views with clear examples."},
                "coherenceCohesion": {"score": 6.5, "justification": "Clear paragraphing with minor linker repetition."},
                "lexicalResource": {"score": 6.5, "justification": "Good topic vocabulary with occasional basic phrasing."},
                "grammaticalRange": {"score": 7.0, "justification": "Varied complex structures with few slips."},
            },
            "topic_relevance": "on_topic",
            "strengths": [
                "Clear thesis maintained from introduction to conclusion",
                "Well-supported body paragraph on public transport investment",
            ],
            "improvements": [
                "Replace repetitive basic words like 'very good' with C1 academic collocations",
                "Use referencing pronouns instead of repeating 'governments' in consecutive clauses",
                "Develop the counter-argument with a concrete real-world example",
                "Proofread subject-verb agreement in complex relative clauses",
            ],
            "sentenceCorrections": [
                {
                    "original": "Many peoples thinks that cars is better.",
                    "corrected": "Many people believe that cars are preferable.",
                    "reason": "'People' is plural and takes 'believe'; 'cars' requires plural verb 'are'.",
                    "category": "grammar",
                },
                {
                    "original": "This is a very big problem for cities.",
                    "corrected": "This poses a pressing challenge for metropolitan areas.",
                    "reason": "Upgrades informal phrasing to Band 7.5+ academic lexis.",
                    "category": "lexical",
                },
            ],
            "upgradedVocabulary": [
                {"original": "very important", "upgraded": "paramount / pivotal", "reason": "Stronger academic register"},
                {"original": "big problem", "upgraded": "pressing challenge", "reason": "Natural Band 7.5 collocation"},
            ],
            "summary": "A solid Band 7.0 Task 2 essay with clear arguments and strong grammatical range.",
        }

        # Mean = (7.0 + 6.5 + 6.5 + 7.0) / 4 = 6.75 -> official IELTS rounding => 7.0!
        parsed = openrouter_free.normalize_writing_task(
            raw_t2,
            program="IELTS",
            task_type="task2",
            word_count=280,
            model="deepseek/deepseek-v4.1-flash-1214",
        )
        assert parsed["program"] == "IELTS"
        assert parsed["task_score"] == 7.0
        assert parsed["criteriaFeedback"]["taskResponse"]["score"] == 7.0
        assert len(parsed["improvements"]) == 4
        assert len(parsed["sentenceCorrections"]) == 2
        assert parsed["sentenceCorrections"][0]["category"] == "grammar"
        assert parsed["sentenceCorrections"][1]["category"] == "lexical"
        assert len(parsed["upgradedVocabulary"]) == 2
        assert parsed["upgradedVocabulary"][0]["upgraded"] == "paramount / pivotal"
        assert parsed["wordCountPenaltyApplied"] is False

        # Official IELTS rounding check: 6.25 -> 6.5, 6.75 -> 7.0
        assert writing_rubric.round_half(6.25, maximum=9) == 6.5
        assert writing_rubric.round_half(6.75, maximum=9) == 7.0

        # Under-length IELTS Task 2 (<100 words) MUST cap TA/TR honestly (never inflate to 7.0!)
        under_length = openrouter_free.normalize_writing_task(
            raw_t2,
            program="IELTS",
            task_type="task2",
            word_count=85,
            model="deepseek/deepseek-v4.1-flash-1214",
        )
        assert under_length["wordCountPenaltyApplied"] is True
        assert under_length["criteriaFeedback"]["taskResponse"]["score"] <= 4.5
        assert under_length["task_score"] < 7.0

        # Strict IELTS vs Multilevel separation: Multilevel uses native /5 or /6 scale & 4 CEFR criteria
        ml_raw = {
            "criteria": {
                "content": {"score": 4.5, "justification": "Covers all points."},
                "organization": {"score": 4.0, "justification": "Clear layout."},
                "vocabulary": {"score": 4.5, "justification": "Good register."},
                "grammar": {"score": 4.0, "justification": "Accurate forms."},
            },
            "strengths": ["Clear purpose"],
            "improvements": ["Add closing formula"],
            "corrections": [],
            "summary": "Strong Multilevel Task 1.1.",
        }
        ml_parsed = openrouter_free.normalize_writing_task(
            ml_raw,
            program="MULTILEVEL",
            task_type="informal_email",
            max_score=5,
            word_count=55,
        )
        assert ml_parsed["program"] == "MULTILEVEL"
        assert ml_parsed["task_score"] == 4.5
        assert set(ml_parsed["criteria"].keys()) == {"content", "organization", "vocabulary", "grammar"}
        assert ml_parsed["wordCountPenaltyApplied"] is False
