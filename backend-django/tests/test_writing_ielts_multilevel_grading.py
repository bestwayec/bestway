"""Milestone 1: accurate IELTS / Multilevel Writing rubric, weighted average and structured feedback."""
from __future__ import annotations

import copy
import json
import os
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from django.test import SimpleTestCase

from apps.core import assessment, assessment_results as results, openrouter_free, writing_grading, writing_rubric
from apps.core.assessment_quality import EVIDENCE_POLICY, PROMPT_VERSION
from apps.core.multilevel import CURRENT_SPEC
from common.api.exceptions import ContractAPIException


class IeltsWritingRubricTests(SimpleTestCase):
    def test_task_band_is_mean_of_four_criteria_rounded_to_half_band(self):
        self.assertEqual(
            writing_rubric.ielts_task_band(
                {"taskAchievement": 6.0, "coherenceCohesion": 6.5, "lexicalResource": 6.0, "grammaticalRange": 6.5},
                "task1",
            ),
            6.5,
        )
        self.assertEqual(
            writing_rubric.ielts_task_band(
                {"taskResponse": 7.0, "coherenceCohesion": 6.5, "lexicalResource": 7.0, "grammaticalRange": 6.5},
                "task2",
            ),
            7.0,
        )
        self.assertIsNone(writing_rubric.ielts_task_band({"taskResponse": 7.0}, "task2"))

    def test_weighted_overall_writing_formula(self):
        self.assertEqual(writing_rubric.ielts_overall_writing_band(6.0, 7.0), 6.5)
        self.assertEqual(writing_rubric.ielts_overall_writing_band(6.5, 7.5), 7.0)
        self.assertEqual(writing_rubric.ielts_overall_writing_band(6.0, None), 6.0)
        self.assertEqual(writing_rubric.ielts_overall_writing_band(None, 7.0), 7.0)
        self.assertIsNone(writing_rubric.ielts_overall_writing_band(None, None))

    def test_assessment_score_rounds_each_task_band_before_weighting(self):
        writing_input = dict(
            program="IELTS_ACADEMIC",
            skill="writing",
            parts=[dict(id="task1:q1", max=9, weight=1), dict(id="task2:q2", max=9, weight=2)],
        )
        result = dict(
            parts=[
                dict(
                    id="task1:q1",
                    rawScore=None,
                    criteria={"ta": 6.0, "cc": 6.5, "lr": 6.0, "gra": 6.5},
                    evidence={"ta": "t", "cc": "c", "lr": "l", "gra": "g"},
                    feedback={},
                ),
                dict(
                    id="task2:q2",
                    rawScore=None,
                    criteria={"ta": 7.0, "cc": 7.5, "lr": 7.0, "gra": 7.5},
                    evidence={"ta": "t", "cc": "c", "lr": "l", "gra": "g"},
                    feedback={},
                ),
            ],
            confidence=0.9,
        )
        scored = results.score(writing_input, result)
        self.assertEqual([p["score"] for p in scored["parts"]], [6.5, 7.5])
        self.assertEqual(scored["score"], 7.0)

    def test_single_task_assessment_uses_that_task_band(self):
        writing_input = dict(
            program="IELTS_ACADEMIC",
            skill="writing",
            parts=[dict(id="task1:q1", max=9, weight=1)],
        )
        result = dict(
            parts=[
                dict(
                    id="task1:q1",
                    rawScore=None,
                    criteria={"ta": 6.0, "cc": 6.0, "lr": 6.5, "gra": 6.5},
                    evidence={"ta": "t", "cc": "c", "lr": "l", "gra": "g"},
                    feedback={},
                )
            ],
            confidence=0.9,
        )
        self.assertEqual(results.score(writing_input, result)["score"], 6.5)


class MultilevelWritingRubricTests(SimpleTestCase):
    def test_task_score_uses_four_criteria(self):
        score = writing_rubric.multilevel_task_score(
            {"content": 4.0, "organization": 3.5, "vocabulary": 4.0, "grammar": 3.5}, 5
        )
        self.assertEqual(score, 4.0)
        self.assertEqual(
            writing_rubric.multilevel_task_score(
                {"taskCoverage": 5.0, "cohesion": 4.5, "vocabulary": 5.0, "grammar": 4.5}, 6
            ),
            5.0,
        )

    def test_overall_standard_score_and_cefr_level(self):
        tasks = [
            {"id": "informal_email", "max": 5, "criteria": {"content": 4.5, "organization": 4.5, "vocabulary": 4.5, "grammar": 4.5}},
            {"id": "formal_email", "max": 5, "criteria": {"content": 4.5, "organization": 4.5, "vocabulary": 4.5, "grammar": 4.5}},
            {"id": "publication", "max": 6, "criteria": {"content": 5.5, "organization": 5.5, "vocabulary": 5.5, "grammar": 5.5}},
        ]
        overall = writing_rubric.multilevel_writing_overall(tasks)
        self.assertEqual([p["score"] for p in overall["parts"]], [4.5, 4.5, 5.5])
        self.assertEqual(overall["rawTotal"], 14.5)
        self.assertEqual(overall["rawMax"], 16)
        self.assertEqual(overall["standardScore"], 67)
        self.assertEqual(overall["level"], "C1")
        self.assertEqual(overall["cefrLevel"], "C1")

    def test_partial_multilevel_writing_keeps_raw_score_without_level(self):
        overall = writing_rubric.multilevel_writing_overall(
            [{"id": "informal_email", "max": 5, "criteria": {"content": 3.0, "organization": 3.0, "vocabulary": 3.0, "grammar": 3.0}}],
            partial=True,
        )
        self.assertEqual(overall["rawTotal"], 3.0)
        self.assertEqual(overall["score"], 3.0)
        self.assertIsNone(overall["level"])
        self.assertIsNone(overall["cefrLevel"])

    def test_low_multilevel_score_maps_to_a2_display_band(self):
        overall = writing_rubric.multilevel_writing_overall(
            [{"id": "informal_email", "max": 5, "criteria": {"content": 1.0, "organization": 1.0, "vocabulary": 1.0, "grammar": 1.0}}],
        )
        self.assertEqual(overall["level"], "BELOW_B1")
        self.assertEqual(overall["cefrLevel"], "A2")

    def test_multilevel_teacher_override_computes_task_and_overall(self):
        input_snapshot = dict(
            program="MULTILEVEL",
            skill="writing",
            parts=[dict(id="informal_email", max=5), dict(id="formal_email", max=5), dict(id="publication", max=6)],
        )
        base = results.empty(input_snapshot)
        approved = results.teacher_result(
            input_snapshot,
            base,
            [
                {"id": "informal_email", "criteria": {"content": 4.0, "organization": 4.0, "vocabulary": 4.0, "grammar": 4.0}},
                {"id": "formal_email", "criteria": {"content": 4.5, "organization": 4.5, "vocabulary": 4.5, "grammar": 4.5}},
                {"id": "publication", "criteria": {"content": 5.0, "organization": 5.0, "vocabulary": 5.0, "grammar": 5.0}},
            ],
        )
        scored = results.score(input_snapshot, approved)
        self.assertEqual([p["score"] for p in scored["parts"]], [4.0, 4.5, 5.0])
        self.assertEqual(scored["rawTotal"], 13.5)
        self.assertEqual(scored["score"], results.convert_expert("writing", 13.5))
        self.assertEqual(scored["level"], results.multilevel_level(scored["score"]))
        self.assertEqual(approved["parts"][0]["criteria"]["content"], 4.0)


class StructuredWritingFeedbackTests(SimpleTestCase):
    RAW = {
        "criteria": {
            "taskResponse": {"score": 7.0, "justification": "The essay addresses both views and states a clear position."},
            "coherenceCohesion": {"score": 6.5, "justification": "Paragraphs are logical, although some links are repetitive."},
            "lexicalResource": {"score": 6.5, "justification": "Good topic vocabulary with occasional imprecise collocations."},
            "grammaticalRange": {"score": 6.0, "justification": "A mix of complex structures with recurring article errors."},
        },
        "strengths": ["Clear thesis statement", "Relevant examples in both body paragraphs"],
        "improvements": ["Vary linking words", "Proofread articles and plurals"],
        "corrections": [
            {"original": "people thinks", "corrected": "people think", "reason": "Plural subject needs a plural verb."},
        ],
        "summary": "A well-organised response that needs more precise grammar and vocabulary.",
    }

    def test_structured_feedback_parser_keeps_justifications_and_reason(self):
        parsed = writing_rubric.structured_feedback(self.RAW, ("ta", "cc", "lr", "gra"))
        self.assertEqual(parsed["criteria"]["ta"]["score"], 7.0)
        self.assertIn("clear position", parsed["criteria"]["ta"]["justification"])
        self.assertEqual(parsed["strengths"], self.RAW["strengths"])
        self.assertEqual(parsed["improvements"], self.RAW["improvements"])
        self.assertEqual(parsed["corrections"], [dict(original="people thinks", corrected="people think", reason="Plural subject needs a plural verb.")])
        self.assertEqual(parsed["summary"], self.RAW["summary"])

    def test_openrouter_writing_task_returns_structured_task_and_falls_back_on_429(self):
        raw = {
            "criteria": {
                "content": {"score": 4.5, "justification": "Covers the purpose and both required points."},
                "organization": {"score": 4.0, "justification": "Clear paragraphing with a simple opening."},
                "vocabulary": {"score": 4.0, "justification": "Appropriate everyday vocabulary for a friendly email."},
                "grammar": {"score": 4.5, "justification": "Accurate simple and some complex sentences."},
            },
            "strengths": ["Friendly tone", "Covers both invitation points"],
            "improvements": ["Add a closing sentence", "Use more varied linking words"],
            "corrections": [
                {"original": "I am agree", "corrected": "I agree", "reason": "Agree is a verb, so no auxiliary is needed."},
            ],
            "summary": "A clear informal email with minor grammar slips.",
        }
        calls = []

        def transport(url, payload, headers, timeout=8.0):
            calls.append(payload["model"])
            if len(calls) == 1:
                raise openrouter_free.OpenRouterUnavailable("http_error", model=payload["model"], status=429)
            return {"choices": [{"message": {"role": "assistant", "content": json.dumps(raw)}}]}

        with patch.dict(os.environ, {"OPENROUTER_API_KEY": "or-key"}, clear=True):
            result = openrouter_free.evaluate_writing_task(
                program="MULTILEVEL",
                task_type="informal_email",
                max_score=5,
                text="Hi Tom, I am agree that we should meet. I can bring snacks.",
                prompt="Write an informal email to a friend.",
                transport=transport,
            )
        self.assertEqual(calls[:2], openrouter_free.DEFAULT_FREE_MODELS[:2])
        self.assertEqual(result["provider"], "openrouter")
        self.assertEqual(result["task_score"], 4.5)
        self.assertEqual(result["criteria"]["content"]["score"], 4.5)
        self.assertIn("purpose", result["criteria"]["content"]["justification"])
        self.assertEqual(result["strengths"], raw["strengths"])
        self.assertEqual(result["improvements"], raw["improvements"])
        self.assertEqual(result["corrections"][0]["reason"], "Agree is a verb, so no auxiliary is needed.")
        self.assertEqual(result["summary"], raw["summary"])

    def test_openrouter_legacy_normalizer_exposes_structured_fields(self):
        legacy = {
            "task_achievement": 6.5,
            "coherence_cohesion": 6.0,
            "lexical_resource": 6.5,
            "grammatical_range": 6.0,
            "strengths": ["Clear position", "Good vocabulary"],
            "weaknesses": ["Examples are short", "Grammar errors"],
            "corrections": [{"original": "people thinks", "corrected": "people think", "explanation": "Plural verb."}],
            "improvement_tips": ["Develop examples", "Check subject-verb agreement"],
            "feedback": "Solid response.",
        }
        normalised = openrouter_free.normalize_ielts_result(legacy, skill="writing", word_count=260)
        self.assertEqual(normalised["overall_band"], 6.5)
        self.assertEqual(normalised["criteria"]["task_achievement"], 6.5)
        self.assertEqual(normalised["structured"]["criteria"]["task_achievement"]["score"], 6.5)
        self.assertEqual(normalised["structured"]["improvements"], ["Develop examples", "Check subject-verb agreement"])
        self.assertEqual(normalised["structured"]["corrections"][0]["reason"], "Plural verb.")
        self.assertEqual(normalised["structured"]["summary"], "Solid response.")


class AiWritingGradeServiceTests(SimpleTestCase):
    def _snapshot(self):
        return {
            "program": "MULTILEVEL",
            "skill": "writing",
            "specificationVersion": CURRENT_SPEC,
            "rubricVersion": "MULTILEVEL_WRITING_RUBRIC_V1",
            "promptVersion": PROMPT_VERSION,
            "evaluationPolicy": EVIDENCE_POLICY,
            "pronunciationEvidence": "UNAVAILABLE",
            "parts": [
                {
                    "id": part_id,
                    "max": maximum,
                    "task": f"{part_id} task",
                    "context": "",
                    "responses": [{"questionId": f"q-{part_id}", "prompt": "Write the task.", "partNumber": 1, "originalResponse": "A clear and relevant response to the task with enough supporting detail for the reader."}],
                }
                for part_id, maximum in (("informal_email", 5), ("formal_email", 5), ("publication", 6))
            ],
        }

    def _task_result(self, task_type, maximum, score, justification):
        keys = writing_rubric.MULTILEVEL_CRITERIA
        return {
            "program": "MULTILEVEL",
            "task_type": task_type,
            "provider": "openrouter",
            "model": "openrouter/free",
            "criteria": {key: {"score": score, "justification": f"{justification} {key}."} for key in keys},
            "criteria_scores": {key: score for key in keys},
            "task_score": score,
            "taskScore": score,
            "strengths": ["Clear purpose", "Relevant details"],
            "improvements": ["Vary linking words", "Check articles"],
            "corrections": [{"original": "I am agree", "corrected": "I agree", "reason": "Agree is a verb."}],
            "summary": f"Good {task_type} task.",
            "word_count": 20,
            "wordCount": 20,
            "available": True,
        }

    def test_ai_grade_builds_structured_multilevel_report_and_persists_new_generation(self):
        snapshot = self._snapshot()
        latest_job = SimpleNamespace(
            generation=2, policy_mode="MANUAL_ONLY", rubric_version="MULTILEVEL_WRITING_RUBRIC_V1",
            prompt_version=PROMPT_VERSION, input_snapshot=copy.deepcopy(snapshot), input_hash="hash-existing",
        )
        attempt = SimpleNamespace(
            id="attempt-ai", student_id="student-1", status="grading",
            exam=SimpleNamespace(type="multilevel"), flow_mode="full_test", student=SimpleNamespace(id="student-1"),
        )
        attempts = MagicMock()
        attempts.select_for_update.return_value.select_related.return_value.filter.return_value.first.return_value = attempt
        jobs = MagicMock()
        jobs.filter.return_value.order_by.return_value.first.return_value = latest_job
        created_job_payloads = []
        def create_job(**kwargs):
            created_job_payloads.append(kwargs)
            return SimpleNamespace(id=kwargs["id"])
        jobs.create.side_effect = create_job
        evaluations = MagicMock()
        created_eval_payloads = []
        def create_eval(**kwargs):
            created_eval_payloads.append(kwargs)
            return SimpleNamespace(id=kwargs["id"])
        evaluations.create.side_effect = create_eval
        teacher = SimpleNamespace(id="teacher-1", role="teacher", name="Teacher")
        scores = {"informal_email": 4.0, "formal_email": 4.0, "publication": 5.0}
        def evaluate(**kwargs):
            return self._task_result(kwargs["task_type"], kwargs["max_score"], scores[kwargs["task_type"]], "Good response")
        with patch.object(writing_grading.MockAttempt, "objects", attempts), \
                patch.object(writing_grading.AssessmentJob, "objects", jobs), \
                patch.object(writing_grading.AssessmentEvaluation, "objects", evaluations), \
                patch("apps.core.assessment.authorize_attempt"), \
                patch.object(openrouter_free, "evaluate_writing_task", side_effect=evaluate):
            result = writing_grading.ai_grade_writing(teacher, "attempt-ai")

        self.assertEqual(result["program"], "MULTILEVEL")
        self.assertEqual(result["rawTotal"], 13.0)
        self.assertEqual(result["overallScore"], 63)
        self.assertEqual(result["cefrLevel"], "B2")
        self.assertEqual(len(result["tasks"]), 3)
        self.assertEqual(result["tasks"][0]["criteria"]["content"]["score"], 4.0)
        self.assertIn("Good response", result["tasks"][0]["criteria"]["content"]["justification"])
        self.assertEqual(result["corrections"][0]["reason"], "Agree is a verb.")
        self.assertEqual(result["strengths"], ["Clear purpose", "Relevant details"])
        self.assertEqual(result["improvements"], ["Vary linking words", "Check articles"])
        self.assertEqual(created_job_payloads[0]["generation"], 3)
        self.assertEqual(created_job_payloads[0]["status"], "NEEDS_REVIEW")
        self.assertEqual(created_job_payloads[0]["ai_score"], 63)
        self.assertEqual(created_job_payloads[0]["policy_mode"], "MANUAL_ONLY")
        self.assertEqual(set(created_job_payloads[0]["final_result"]["parts"][0]["criteria"]), set(writing_rubric.MULTILEVEL_CRITERIA))
        self.assertEqual(created_eval_payloads[0]["model"], "openrouter/free")
        self.assertEqual(created_eval_payloads[0]["result"]["parts"][0]["criteria"]["content"], 4.0)

    def test_ai_grade_returns_503_when_openrouter_chain_is_unavailable(self):
        snapshot = self._snapshot()
        latest_job = SimpleNamespace(
            generation=0, policy_mode="FULL_MOCK_AI_WITH_REVIEW", rubric_version="MULTILEVEL_WRITING_RUBRIC_V1",
            prompt_version=PROMPT_VERSION, input_snapshot=snapshot, input_hash="hash-existing",
        )
        attempt = SimpleNamespace(
            id="attempt-ai", student_id="student-1", status="grading",
            exam=SimpleNamespace(type="multilevel"), flow_mode="full_test", student=SimpleNamespace(id="student-1"),
        )
        attempts = MagicMock()
        attempts.select_for_update.return_value.select_related.return_value.filter.return_value.first.return_value = attempt
        jobs = MagicMock()
        jobs.filter.return_value.order_by.return_value.first.return_value = latest_job
        teacher = SimpleNamespace(id="teacher-1", role="teacher", name="Teacher")
        with patch.object(writing_grading.MockAttempt, "objects", attempts), \
                patch.object(writing_grading.AssessmentJob, "objects", jobs), \
                patch("apps.core.assessment.authorize_attempt"), \
                patch.object(openrouter_free, "evaluate_writing_task", side_effect=openrouter_free.OpenRouterUnavailable("providers_unavailable")):
            with self.assertRaises(ContractAPIException) as error:
                writing_grading.ai_grade_writing(teacher, "attempt-ai")
        self.assertEqual(error.exception.contract_code, "WRITING_AI_UNAVAILABLE")
        self.assertEqual(error.exception.status_code, 503)
        jobs.create.assert_not_called()


class TeacherOverrideRecalculationTests(SimpleTestCase):
    def test_ielts_teacher_override_recomputes_weighted_band(self):
        input_snapshot = dict(
            program="IELTS_ACADEMIC",
            skill="writing",
            parts=[dict(id="task1:q1", max=9, weight=1), dict(id="task2:q2", max=9, weight=2)],
        )
        base = results.empty(input_snapshot)
        approved = results.teacher_result(
            input_snapshot,
            base,
            [
                {"id": "task1:q1", "criteria": {"ta": 6.0, "cc": 6.0, "lr": 6.0, "gra": 6.0}},
                {"id": "task2:q2", "criteria": {"ta": 7.0, "cc": 7.0, "lr": 7.0, "gra": 7.0}},
            ],
        )
        self.assertEqual(results.score(input_snapshot, approved)["score"], 6.5)
        self.assertEqual(approved["parts"][0]["rawScore"], 6.0)
        self.assertEqual(approved["parts"][1]["rawScore"], 7.0)

    def test_ielts_teacher_can_edit_task_score_and_feedback_edit_preserves_override(self):
        input_snapshot = dict(
            program="IELTS_ACADEMIC",
            skill="writing",
            parts=[dict(id="task1:q1", max=9, weight=1), dict(id="task2:q2", max=9, weight=2)],
        )
        base = results.empty(input_snapshot)
        approved = results.teacher_result(
            input_snapshot,
            base,
            [
                {"id": "task1:q1", "criteria": {"ta": 6.0, "cc": 6.0, "lr": 6.0, "gra": 6.0}, "rawScore": 6.5},
                {"id": "task2:q2", "criteria": {"ta": 7.0, "cc": 7.0, "lr": 7.0, "gra": 7.0}},
            ],
        )
        self.assertEqual(approved["parts"][0]["rawScore"], 6.5)
        self.assertTrue(approved["parts"][0]["taskScoreOverride"])
        self.assertEqual(results.score(input_snapshot, approved)["parts"][0]["score"], 6.5)
        edited = copy.deepcopy(approved)
        edited["priorityImprovements"] = ["Check article use."]
        kept = results.feedback_edit(edited, approved)
        self.assertEqual(kept["priorityImprovements"], ["Check article use."])
        self.assertTrue(kept["parts"][0]["taskScoreOverride"])
        self.assertEqual(results.score(input_snapshot, kept)["parts"][0]["score"], 6.5)

    def test_teacher_grade_attempt_writing_tasks_recalculates_writing_and_overall(self):
        teacher = SimpleNamespace(id="teacher-1", name="Teacher", role="teacher", is_authenticated=True)
        attempt = SimpleNamespace(
            id="attempt-1",
            student_id="student-1",
            overall_band=None,
            overall_score=None,
            section_bands={"listening": 7.0, "reading": 6.5},
            standard_scores={},
            media_state={},
            status="grading",
            exam=SimpleNamespace(type="ielts_academic"),
            finished_at=None,
            save=lambda **kwargs: None,
            cefr_level=None,
        )
        job = SimpleNamespace(
            id="job-w",
            skill="writing",
            status="SUCCEEDED",
            approved_feedback=None,
            final_result={
                "parts": [
                    {"id": "task1:q1", "rawScore": 6.0, "criteria": {"ta": 6.0, "cc": 6.0, "lr": 6.0, "gra": 6.0}, "feedback": {}},
                    {"id": "task2:q2", "rawScore": 6.0, "criteria": {"ta": 6.0, "cc": 6.0, "lr": 6.0, "gra": 6.0}, "feedback": {}},
                ]
            },
            ai_score=6.0,
            teacher_score=None,
            final_score=None,
            final_score_source="AI",
        )
        payload = {
            "teacher_comment": "Good work",
            "writing_tasks": [
                {"id": "task1:q1", "criteria": {"ta": 6.0, "cc": 6.0, "lr": 6.0, "gra": 6.0}},
                {"id": "task2:q2", "criteria": {"ta": 7.0, "cc": 7.0, "lr": 7.0, "gra": 7.0}},
            ],
        }
        with patch.object(assessment.MockAttempt, "objects") as attempts, \
                patch.object(assessment.AssessmentJob, "objects") as jobs, \
                patch.object(assessment.MockAnswer, "objects") as answers, \
                patch.object(assessment, "authorize_attempt"), \
                patch("apps.core.homework_scoring.propagate_attempt_finalization"):
            attempts.filter.return_value.select_related.return_value.first.return_value = attempt
            job_qs = MagicMock()
            job_qs.__iter__.return_value = iter([job])
            jobs.filter.return_value = job_qs
            answers.filter.return_value = answers
            answers.update.return_value = 0
            result = assessment.teacher_grade_attempt(teacher, "attempt-1", payload)
        self.assertEqual(result["sectionBands"]["writing"], 6.5)
        # (7.0 + 6.5 + 6.5) / 3 = 6.67 -> 6.5 (or 6.75 rounds to 7? check calculation)
        self.assertEqual(result["finalScore"], 6.5)
        self.assertEqual(result["writingTasks"][0]["band"], 6.0)
        self.assertEqual(result["writingTasks"][1]["band"], 7.0)
