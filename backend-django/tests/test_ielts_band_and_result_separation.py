"""Phase 5 regression tests: official IELTS Band tables vs Multilevel CEFR separation."""
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch

from django.test import SimpleTestCase

from apps.core import mock_attempts, mock_scoring, mock_submissions
from apps.core.multilevel import CURRENT_SPEC


def _ielts_attempt(
    *,
    exam_type="ielts_academic",
    flow_mode="partial_practice",
    skill="reading",
    raw_score=10,
    band=4.0,
    overall_band=None,
    cefr_level="B1",
):
    now = datetime(2026, 12, 7, 9, 0, tzinfo=timezone.utc)
    return SimpleNamespace(
        id="att-ielts-1",
        exam_id="exam-1",
        student_id="student-1",
        student=SimpleNamespace(user=SimpleNamespace(name="Dilnoza Karimova")),
        exam=SimpleNamespace(id="exam-1", title="IELTS Academic 01", type=exam_type),
        status="completed",
        mode="timed",
        flow_mode=flow_mode,
        current_skill=skill,
        section_deadlines=None,
        overall_deadline_at=now,
        deadline_at=now,
        raw_scores={skill: {"score": raw_score, "max": 40, "answered": 40}},
        section_bands={skill: band} if band is not None else {},
        overall_band=overall_band,
        cefr_level=cefr_level,
        standard_scores=None,
        overall_score=None,
        specification_version=None,
        score_method="PRACTICE_PARTIAL" if flow_mode == "partial_practice" else None,
        score_version=None,
        anti_cheat_count=0,
        started_at=now,
        submitted_at=now,
        finished_at=now,
        media_state={
            "__practice_scope": {
                "version": 1,
                "skills": [skill],
                "questionIds": [f"q-{i}" for i in range(40)],
            }
        }
        if flow_mode == "partial_practice"
        else {},
        annotations=[],
    )


class IeltsBandAndResultSeparationTests(SimpleTestCase):
    def test_official_raw_to_band_conversion_tables(self):
        # IELTS Listening
        self.assertEqual(mock_scoring.band_from_raw("listening", "ielts_academic", 10, 40), 3.5)
        self.assertEqual(mock_scoring.band_from_raw("listening", "ielts_academic", 11, 40), 4.0)
        self.assertEqual(mock_scoring.band_from_raw("listening", "ielts_academic", 23, 40), 6.0)
        self.assertEqual(mock_scoring.band_from_raw("listening", "ielts_academic", 30, 40), 7.0)
        self.assertEqual(mock_scoring.band_from_raw("listening", "ielts_academic", 35, 40), 8.0)
        self.assertEqual(mock_scoring.band_from_raw("listening", "ielts_academic", 39, 40), 9.0)

        # IELTS Academic Reading
        self.assertEqual(mock_scoring.band_from_raw("reading", "ielts_academic", 9, 40), 3.5)
        self.assertEqual(mock_scoring.band_from_raw("reading", "ielts_academic", 10, 40), 4.0)
        self.assertEqual(mock_scoring.band_from_raw("reading", "ielts_academic", 23, 40), 6.0)
        self.assertEqual(mock_scoring.band_from_raw("reading", "ielts_academic", 30, 40), 7.0)
        self.assertEqual(mock_scoring.band_from_raw("reading", "ielts_academic", 35, 40), 8.0)

        # IELTS General Training Reading
        self.assertEqual(mock_scoring.band_from_raw("reading", "ielts_general", 14, 40), 3.5)
        self.assertEqual(mock_scoring.band_from_raw("reading", "ielts_general", 15, 40), 4.0)
        self.assertEqual(mock_scoring.band_from_raw("reading", "ielts_general", 30, 40), 6.0)
        self.assertEqual(mock_scoring.band_from_raw("reading", "ielts_general", 34, 40), 7.0)
        self.assertEqual(mock_scoring.band_from_raw("reading", "ielts_general", 37, 40), 8.0)
        self.assertEqual(mock_scoring.band_from_raw("reading", "ielts_general", 40, 40), 9.0)

    def test_overall_band_quarter_rounding_rules(self):
        # .25 rounds up to .5
        self.assertEqual(mock_scoring.ielts_overall_band([6.0, 6.0, 6.5, 6.5], full_test=True), 6.5)
        # .75 rounds up to next whole band
        self.assertEqual(mock_scoring.ielts_overall_band([6.5, 6.5, 7.0, 7.0], full_test=True), 7.0)
        # .125 rounds down to .0
        self.assertEqual(mock_scoring.ielts_overall_band([6.0, 6.0, 6.0, 6.5], full_test=True), 6.0)

    def test_ielts_attempt_summary_and_saved_result_omit_cefr_and_expose_grading_system(self):
        # Legacy IELTS section practice row missing stored section_bands computes Band 4.0 for 10/40
        sec_practice = _ielts_attempt(
            flow_mode="partial_practice",
            skill="reading",
            raw_score=10,
            band=None,
            overall_band=None,
            cefr_level="B1",
        )
        summary = mock_attempts.summary(sec_practice)
        self.assertEqual(summary["gradingSystem"], "ielts")
        self.assertEqual(summary["sectionBands"]["reading"], 4.0)
        self.assertIsNone(summary["cefrLevel"])

        saved = mock_submissions.saved_result(sec_practice)
        self.assertEqual(saved["gradingSystem"], "ielts")
        self.assertIsNone(saved["cefrLevel"])

        # Full IELTS mock keeps overallBand and suppresses leaked CEFR label
        full_ielts = _ielts_attempt(
            flow_mode="full_test",
            skill="listening",
            raw_score=30,
            band=7.0,
            overall_band=7.0,
            cefr_level="C1",
        )
        full_summary = mock_attempts.summary(full_ielts)
        self.assertEqual(full_summary["gradingSystem"], "ielts")
        self.assertEqual(full_summary["overallBand"], 7.0)
        self.assertIsNone(full_summary["cefrLevel"])

    def test_ielts_detail_exposes_band_score_and_raw_counts_while_multilevel_keeps_cefr(self):
        attempt = _ielts_attempt(
            flow_mode="partial_practice",
            skill="reading",
            raw_score=10,
            band=None,
            overall_band=None,
            cefr_level="B1",
        )
        actor = SimpleNamespace(id="student-1", role="student")
        section = SimpleNamespace(
            id="sec-r",
            skill="reading",
            title="Reading",
            duration_minutes=60,
            instructions="Read carefully",
        )
        group = SimpleNamespace(
            id="grp-r",
            section_id="sec-r",
            sort_order=0,
            title="Passage 1",
            instructions="",
            passage_text="Text",
            content_html=None,
            content_layout=None,
            options_reusable=None,
            audio_key=None,
            stimulus_ref=None,
        )
        questions = [
            SimpleNamespace(
                id=f"q-{i}",
                group_id="grp-r",
                number=i + 1,
                sort_order=i,
                type="short_answer",
                prompt=f"Q{i + 1}",
                options=[],
                points=1,
                word_limit=2,
                answer_rule=None,
                correct_answers=["ans"],
                accepted_variants=[],
                guidance=None,
                evidence_text=None,
                audio_start_sec=None,
                review_explanation=None,
            )
            for i in range(40)
        ]

        with patch.object(mock_attempts.MockAttempt.objects, "select_related") as att_qs, \
             patch.object(mock_attempts, "assert_view"), \
             patch("apps.core.classroom_results.answer_disclosure_status", return_value={"disclosed": True}), \
             patch.object(mock_attempts.MockAnswer.objects, "filter", return_value=[]), \
             patch.object(mock_attempts.MockSection.objects, "filter") as sec_qs, \
             patch.object(mock_attempts.MockQuestionGroup.objects, "filter") as grp_qs, \
             patch.object(mock_attempts.MockQuestion.objects, "filter") as q_qs, \
             patch.object(mock_attempts.attempt_signature, "sign", return_value="sig"):
            att_qs.return_value.filter.return_value.first.return_value = attempt
            sec_qs.return_value.order_by.return_value = [section]
            grp_qs.return_value.order_by.return_value = [group]
            q_qs.return_value.order_by.return_value = questions

            payload = mock_attempts.detail(actor, attempt.id)

        self.assertEqual(payload["gradingSystem"], "ielts")
        self.assertIsNone(payload["cefrLevel"])
        self.assertEqual(len(payload["sections"]), 1)
        sec_payload = payload["sections"][0]
        self.assertEqual(sec_payload["band"], 4.0)
        self.assertEqual(sec_payload["bandScore"], 4.0)
        self.assertEqual(sec_payload["correct"], 10)
        self.assertEqual(sec_payload["total"], 40)

        # Multilevel full mock retains gradingSystem="multilevel" and CEFR level
        now = attempt.started_at
        multilevel_attempt = SimpleNamespace(
            id="att-ml-1",
            exam_id="exam-ml",
            student_id="student-1",
            exam=SimpleNamespace(id="exam-ml", title="Multilevel Test", type="multilevel"),
            status="completed",
            mode="timed",
            flow_mode="full_test",
            current_skill="listening",
            section_deadlines=None,
            overall_deadline_at=now,
            deadline_at=now,
            raw_scores={"listening": {"score": 25, "max": 35}},
            section_bands=None,
            overall_band=None,
            cefr_level="B2",
            standard_scores={"listening": {"estimatedStandardScore": 58}},
            overall_score=58.0,
            specification_version=CURRENT_SPEC,
            score_method="ESTIMATED",
            score_version="v1",
            anti_cheat_count=0,
            started_at=now,
            submitted_at=now,
            finished_at=now,
            media_state={},
        )
        ml_summary = mock_attempts.summary(multilevel_attempt)
        self.assertEqual(ml_summary["gradingSystem"], "multilevel")
        self.assertEqual(ml_summary["cefrLevel"], "B2")
        self.assertEqual(ml_summary["overallScore"], 58.0)
