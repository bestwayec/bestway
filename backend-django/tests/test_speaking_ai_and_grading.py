"""Milestone 2: dynamic free audio AI Speaking grading, fallback chain, IELTS/Multilevel separation and teacher overrides."""
from __future__ import annotations

import copy
import json
import os
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from urllib.request import Request

from django.test import SimpleTestCase

from apps.core import (
    assessment,
    assessment_results as results,
    openrouter_free,
    speaking_grading,
    speaking_rubric,
)
from apps.core.assessment_quality import EVIDENCE_POLICY, PROMPT_VERSION
from apps.core.multilevel import CURRENT_SPEC
from common.api.exceptions import ContractAPIException


class FakeResponse:
    def __init__(self, payload: dict):
        self._payload = json.dumps(payload).encode()

    def read(self, *_args):
        return self._payload

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return None


class IeltsSpeakingRubricTests(SimpleTestCase):
    def test_band_is_mean_of_four_criteria_rounded_to_half(self):
        self.assertEqual(
            speaking_rubric.ielts_speaking_band(
                {
                    "fluencyCoherence": 6.5,
                    "lexicalResource": 6.0,
                    "grammaticalRange": 6.5,
                    "pronunciation": 6.0,
                }
            ),
            6.5,
        )
        self.assertEqual(
            speaking_rubric.ielts_speaking_band(
                {
                    "fluency_coherence": 7.0,
                    "lexical_resource": 7.0,
                    "grammatical_range": 7.0,
                    "pronunciation": 7.0,
                }
            ),
            7.0,
        )

    def test_provider_ielts_json_returns_structured_criteria_feedback_and_transcript(self):
        raw = {
            "transcript": [
                {"part": "Part 1", "questionId": "q1", "text": "I live in Tashkent and enjoy reading."},
            ],
            "criteria": {
                "fluencyCoherence": {"score": 6.5, "justification": "Speaks with only occasional repetition."},
                "lexicalResource": {"score": 6.0, "justification": "Adequate topic vocabulary."},
                "grammaticalRange": {"score": 6.5, "justification": "Uses simple and some complex forms."},
                "pronunciation": {"score": 6.0, "justification": "Generally clear with some L1 influence."},
            },
            "strengths": ["Clear answers", "Good topic vocabulary"],
            "improvements": ["Vary linking phrases", "Reduce hesitation"],
            "corrections": [
                {"original": "I am agree", "corrected": "I agree", "reason": "Agree is a verb."},
            ],
            "summary": "A solid IELTS Speaking response.",
        }
        normalized = speaking_rubric.normalize_provider_speaking(
            raw,
            program="IELTS",
            part_specs=[{"id": "speaking", "max": 9}],
        )
        self.assertEqual(normalized["overallBand"], 6.5)
        self.assertEqual(normalized["criteria"]["fluencyCoherence"]["score"], 6.5)
        self.assertIn("repetition", normalized["criteria"]["fluencyCoherence"]["justification"])
        self.assertEqual(normalized["strengths"], raw["strengths"])
        self.assertEqual(normalized["improvements"], raw["improvements"])
        self.assertEqual(normalized["corrections"][0]["reason"], "Agree is a verb.")
        self.assertEqual(normalized["summary"], raw["summary"])
        self.assertEqual(normalized["transcripts"][0]["text"], "I live in Tashkent and enjoy reading.")


class MultilevelSpeakingRubricTests(SimpleTestCase):
    def _part(self, part_id, maximum, score):
        return {
            "id": part_id,
            "max": maximum,
            "rawScore": score,
            "criteria": {
                key: {"score": score, "justification": f"{key} evidence"}
                for key in speaking_rubric.MULTILEVEL_SPEAKING_CRITERIA
            },
        }

    def test_multilevel_parts_use_native_scale_and_convert_to_cefr(self):
        overall = speaking_rubric.multilevel_speaking_overall(
            [
                self._part("1.1", 5, 4.0),
                self._part("1.2", 5, 4.0),
                self._part("2", 5, 4.0),
                self._part("3", 6, 5.0),
            ]
        )
        self.assertEqual(overall["rawTotal"], 17.0)
        self.assertEqual(overall["rawMax"], 21)
        self.assertEqual(overall["score"], 61)
        self.assertEqual(overall["cefrLevel"], "B2")

    def test_part_three_top_six_requires_both_sides(self):
        criteria = {key: 6.0 for key in speaking_rubric.MULTILEVEL_SPEAKING_CRITERIA}
        self.assertEqual(
            speaking_rubric.multilevel_speaking_part_score(
                criteria, 6, part_id="3", for_covered=True, against_covered=True
            ),
            6.0,
        )
        self.assertEqual(
            speaking_rubric.multilevel_speaking_part_score(
                criteria, 6, part_id="3", for_covered=True, against_covered=False
            ),
            5.5,
        )

    def test_provider_multilevel_json_separates_parts_and_cefr(self):
        raw = {
            "parts": [
                self._part("1.1", 5, 4.5),
                self._part("1.2", 5, 4.0),
                self._part("2", 5, 4.5),
                self._part("3", 6, 5.5),
            ],
            "strengths": ["Natural personal answers"],
            "improvements": ["Develop Part 3 arguments"],
            "corrections": [{"original": "peoples is", "corrected": "people are", "reason": "Plural agreement."}],
            "summary": "Good B2 performance.",
        }
        normalized = speaking_rubric.normalize_provider_speaking(raw, program="MULTILEVEL")
        self.assertEqual(normalized["program"], "MULTILEVEL")
        self.assertIsNone(normalized["overallBand"])
        self.assertEqual(normalized["rawTotal"], 18.5)
        self.assertEqual([part["id"] for part in normalized["parts"]], ["1.1", "1.2", "2", "3"])
        self.assertIn(normalized["cefrLevel"], {"A2", "B1", "B2", "C1"})
        self.assertEqual(normalized["overallScore"], results.convert_expert("speaking", 18.5))


class FreeAudioModelDiscoveryTests(SimpleTestCase):
    CATALOG = {
        "data": [
            {"id": "free/audio:free", "architecture": {"input_modalities": ["text", "audio"]}},
            {"id": "free/text-only:free", "architecture": {"input_modalities": ["text"]}},
            {
                "id": "zero/audio-model",
                "pricing": {"prompt": "0", "completion": "$0"},
                "input_modalities": ["text", "audio"],
            },
            {
                "id": "paid/audio",
                "pricing": {"prompt": "0.001", "completion": "0.002"},
                "architecture": {"input_modalities": ["text", "audio"]},
            },
        ]
    }

    def test_discovers_only_free_audio_models_and_caches_for_six_hours(self):
        openrouter_free.clear_free_audio_model_cache()
        self.assertEqual(
            openrouter_free.discover_free_audio_models(
                transport=lambda url, headers, timeout: (self.assertEqual(url, "https://openrouter.ai/api/v1/models") or self.CATALOG)
            ),
            ["free/audio:free", "zero/audio-model"],
        )
        calls = []

        def fake_urlopen(request, timeout=10):
            calls.append(request.full_url)
            return FakeResponse(self.CATALOG)

        with patch("urllib.request.urlopen", side_effect=fake_urlopen), patch.object(
            openrouter_free.time, "time", side_effect=[1000.0, 1000.0 + 60.0]
        ):
            openrouter_free.clear_free_audio_model_cache()
            first = openrouter_free.discover_free_audio_models()
            second = openrouter_free.discover_free_audio_models()
        self.assertEqual(first, ["free/audio:free", "zero/audio-model"])
        self.assertEqual(second, first)
        self.assertEqual(len(calls), 1)
        with patch("urllib.request.urlopen", side_effect=lambda request, timeout=10: FakeResponse(self.CATALOG)), patch.object(
            openrouter_free.time, "time", side_effect=[1000.0, 1000.0 + 6 * 60 * 60 + 1]
        ):
            openrouter_free.clear_free_audio_model_cache()
            openrouter_free.discover_free_audio_models()
            refreshed = openrouter_free.discover_free_audio_models()
        self.assertEqual(refreshed, first)


class GroqAndFallbackTests(SimpleTestCase):
    def test_groq_transcription_uses_official_endpoint_and_whisper_turbo(self):
        captured = {}

        def transport(url, body, headers, timeout):
            captured.update(url=url, body=body, headers=headers)
            return {"text": "I enjoy learning English every day.", "duration": 4.0}

        with patch.dict(os.environ, {"GROQ_API_KEY": "groq-key"}, clear=True):
            result = speaking_grading.transcribe_with_groq(b"RIFF....WAVE", "audio/wav", transport=transport)
        self.assertEqual(captured["url"], "https://api.groq.com/openai/v1/audio/transcriptions")
        self.assertEqual(captured["headers"]["Authorization"], "Bearer groq-key")
        self.assertIn(b'name="model"\r\n\r\nwhisper-large-v3-turbo', captured["body"])
        self.assertEqual(result["text"], "I enjoy learning English every day.")
        self.assertEqual(result["durationMs"], 4000)

    def _ielts_snapshot(self):
        return {
            "program": "IELTS_ACADEMIC",
            "skill": "speaking",
            "rubricVersion": "IELTS_SPEAKING_RUBRIC_V1",
            "promptVersion": PROMPT_VERSION,
            "evaluationPolicy": EVIDENCE_POLICY,
            "pronunciationEvidence": "UNAVAILABLE",
            "parts": [
                {
                    "id": "speaking",
                    "max": 9,
                    "task": "IELTS Speaking Parts 1-3",
                    "context": "",
                    "responses": [
                        {
                            "questionId": f"q{part}",
                            "prompt": f"Part {part} question",
                            "partNumber": part,
                            "originalResponse": "",
                            "audioKey": f"private/speaking/q{part}.webm",
                            "audioHash": f"hash{part}",
                            "mimeType": "audio/webm",
                            "durationMs": 30000,
                        }
                        for part in (1, 2, 3)
                    ],
                }
            ],
        }

    def test_audio_model_success_skips_groq_and_returns_ielts_report(self):
        raw = {
            "transcript": [
                {"part": "Part 1", "questionId": "q1", "text": "I live in Tashkent and I like reading books."},
            ],
            "criteria": {
                "fluencyCoherence": {"score": 7.0, "justification": "Fluent with natural linking."},
                "lexicalResource": {"score": 7.0, "justification": "Varied vocabulary."},
                "grammaticalRange": {"score": 7.0, "justification": "Accurate complex structures."},
                "pronunciation": {"score": 7.0, "justification": "Clear pronunciation from audio."},
            },
            "strengths": ["Clear pronunciation"],
            "improvements": ["Expand answers"],
            "corrections": [{"original": "I am agree", "corrected": "I agree", "reason": "Verb agreement."}],
            "summary": "Band 7 response.",
        }
        normalized = speaking_rubric.normalize_provider_speaking(raw, program="IELTS", part_specs=[{"id": "speaking", "max": 9}])
        normalized["_audio"] = True
        with patch.object(openrouter_free, "free_audio_models", return_value=["audio/free:free"]), \
                patch.object(speaking_grading, "_audio_payload", return_value={"data": "YWJj", "format": "webm", "mimeType": "audio/webm"}), \
                patch.object(openrouter_free, "evaluate_speaking_audio", return_value=normalized) as audio_grade, \
                patch.object(speaking_grading, "transcribe_with_groq") as groq:
            graded = speaking_grading._grade_submission(SimpleNamespace(), self._ielts_snapshot(), "IELTS")
        audio_grade.assert_called_once()
        groq.assert_not_called()
        report = graded["report"]
        self.assertEqual(report["overallBand"], 7.0)
        self.assertEqual(report["criteria"]["pronunciation"]["score"], 7.0)
        self.assertIn("Clear pronunciation", report["strengths"])
        self.assertEqual(report["corrections"][0]["reason"], "Verb agreement.")
        self.assertEqual(graded["validated_result"]["parts"][0]["criteria"]["pronunciation"], 7.0)

    def test_falls_back_to_groq_whisper_then_openrouter_free_text_chain(self):
        snapshot = self._ielts_snapshot()
        text_normalized = speaking_rubric.normalize_provider_speaking(
            {
                "criteria": {
                    "fluencyCoherence": {"score": 6.0, "justification": "Some hesitation."},
                    "lexicalResource": {"score": 6.0, "justification": "Adequate vocabulary."},
                    "grammaticalRange": {"score": 6.0, "justification": "Some complex forms."},
                    "pronunciation": {"score": 6.0, "justification": "Clear enough."},
                },
                "strengths": ["Relevant answers"],
                "improvements": ["Use more linking words"],
                "corrections": [{"original": "he go", "corrected": "he goes", "reason": "Third person -s."}],
                "summary": "Band 6 response.",
            },
            program="IELTS",
            part_specs=[{"id": "speaking", "max": 9}],
        )
        with patch.object(openrouter_free, "free_audio_models", return_value=[]), \
                patch.object(speaking_grading, "_resolve_audio_path", return_value=Path("dummy.webm")), \
                patch.object(speaking_grading, "transcribe_with_groq", return_value={
                    "text": "I live in Tashkent and I enjoy reading books.", "provider": "groq",
                    "model": "whisper-large-v3-turbo", "durationMs": 30000, "segments": [],
                }) as groq, \
                patch.object(openrouter_free, "evaluate_speaking_text", return_value=text_normalized) as text_grade:
            graded = speaking_grading._grade_submission(SimpleNamespace(), snapshot, "IELTS")
        self.assertEqual(groq.call_count, 3)
        text_grade.assert_called_once()
        transcripts = graded["transcripts"]
        self.assertTrue(all(entry["transcript"] for entry in transcripts))
        self.assertEqual(transcripts[0]["wordCount"], 9)
        self.assertEqual(transcripts[0]["wpm"], 18.0)
        self.assertEqual(graded["report"]["overallBand"], 6.0)
        self.assertEqual(graded["report"]["provider"], "openrouter")

    def test_audio_model_failure_falls_back_to_groq_then_openrouter_text(self):
        snapshot = self._ielts_snapshot()
        text_normalized = speaking_rubric.normalize_provider_speaking(
            {
                "criteria": {
                    "fluencyCoherence": {"score": 6.0, "justification": "Some hesitation."},
                    "lexicalResource": {"score": 6.0, "justification": "Adequate vocabulary."},
                    "grammaticalRange": {"score": 6.0, "justification": "Some complex forms."},
                    "pronunciation": {"score": 6.0, "justification": "Clear enough."},
                },
                "strengths": ["Relevant answers"],
                "improvements": ["Use more linking words"],
                "corrections": [],
                "summary": "Band 6 response.",
            },
            program="IELTS",
            part_specs=[{"id": "speaking", "max": 9}],
        )
        with patch.object(openrouter_free, "free_audio_models", return_value=["audio/free:free"]), \
                patch.object(speaking_grading, "_audio_payload", return_value={"data": "YWJj", "format": "webm", "mimeType": "audio/webm"}), \
                patch.object(openrouter_free, "evaluate_speaking_audio", side_effect=openrouter_free.OpenRouterUnavailable("http_error", status=429)) as audio_grade, \
                patch.object(speaking_grading, "_resolve_audio_path", return_value=Path("dummy.webm")), \
                patch.object(speaking_grading, "transcribe_with_groq", return_value={
                    "text": "I live in Tashkent and I enjoy reading books.", "provider": "groq",
                    "model": "whisper-large-v3-turbo", "durationMs": 30000, "segments": [],
                }) as groq, \
                patch.object(openrouter_free, "evaluate_speaking_text", return_value=text_normalized) as text_grade:
            graded = speaking_grading._grade_submission(SimpleNamespace(), snapshot, "IELTS")
        audio_grade.assert_called_once()
        self.assertEqual(groq.call_count, 3)
        text_grade.assert_called_once()
        self.assertEqual(graded["report"]["overallBand"], 6.0)

    def test_missing_keys_raises_unavailable_without_crashing_submission(self):
        snapshot = self._ielts_snapshot()
        for response in snapshot["parts"][0]["responses"]:
            response.pop("audioKey", None)
        with patch.object(openrouter_free, "free_audio_models", return_value=[]), \
                patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(speaking_grading.SpeakingAIUnavailable):
                speaking_grading._grade_submission(SimpleNamespace(), snapshot, "IELTS")

    def test_multilevel_audio_grading_returns_dedicated_rubric_cefr_and_transcripts(self):
        parts_spec = [("1.1", 5), ("1.2", 5), ("2", 5), ("3", 6)]
        snapshot = {
            "program": "MULTILEVEL",
            "skill": "speaking",
            "specificationVersion": CURRENT_SPEC,
            "promptVersion": PROMPT_VERSION,
            "evaluationPolicy": EVIDENCE_POLICY,
            "pronunciationEvidence": "UNAVAILABLE",
            "parts": [
                {
                    "id": part_id,
                    "max": maximum,
                    "task": f"Part {part_id}",
                    "context": "",
                    "responses": [{
                        "questionId": f"q-{part_id}",
                        "prompt": "Prompt",
                        "partNumber": 1,
                        "originalResponse": "",
                        "audioKey": f"private/speaking/q-{part_id}.webm",
                        "audioHash": f"hash-{part_id}",
                        "mimeType": "audio/webm",
                        "durationMs": 30000,
                    }],
                }
                for part_id, maximum in parts_spec
            ],
        }
        raw = {
            "transcript": [{"part": "Part 1.1", "questionId": "q-1.1", "text": "My spoken answer for the first part."}],
            "parts": [
                {
                    "id": part_id,
                    "criteria": {
                        key: {"score": 4.0 if part_id != "3" else 5.0, "justification": f"{key} justification"}
                        for key in speaking_rubric.MULTILEVEL_SPEAKING_CRITERIA
                    },
                    "strengths": ["Relevant answers"],
                    "improvements": ["Add examples"],
                    "corrections": [{"original": "peoples is", "corrected": "people are", "reason": "Plural agreement."}],
                    "summary": f"Part {part_id} summary.",
                    "forCovered": True,
                    "againstCovered": True,
                }
                for part_id, _maximum in parts_spec
            ],
            "strengths": ["Natural answers"],
            "improvements": ["Develop Part 3"],
            "corrections": [{"original": "peoples is", "corrected": "people are", "reason": "Plural agreement."}],
            "summary": "Good B2 speaking.",
        }
        normalized = speaking_rubric.normalize_provider_speaking(raw, program="MULTILEVEL", part_specs=[{"id": part_id, "max": maximum} for part_id, maximum in parts_spec])
        normalized["_audio"] = True
        with patch.object(openrouter_free, "free_audio_models", return_value=["audio/free:free"]), \
                patch.object(speaking_grading, "_audio_payload", return_value={"data": "YWJj", "format": "webm", "mimeType": "audio/webm"}), \
                patch.object(openrouter_free, "evaluate_speaking_audio", return_value=normalized):
            graded = speaking_grading._grade_submission(SimpleNamespace(), snapshot, "MULTILEVEL")
        report = graded["report"]
        self.assertEqual(report["program"], "MULTILEVEL")
        self.assertEqual(report["rawTotal"], 17.0)
        self.assertEqual(report["overallScore"], 61)
        self.assertEqual(report["cefrLevel"], "B2")
        self.assertIsNone(report["overallBand"])
        self.assertEqual([part["partId"] for part in report["parts"]], ["1.1", "1.2", "2", "3"])
        self.assertEqual(report["parts"][0]["criteria"]["taskCoverage"]["score"], 4.0)
        self.assertIn("My spoken answer", report["parts"][0]["transcript"])
        self.assertEqual(report["corrections"][0]["reason"], "Plural agreement.")
        self.assertEqual(graded["validated_result"]["parts"][0]["rawScore"], 4.0)

    def test_ai_grade_speaking_persists_new_generation_and_returns_report(self):
        snapshot = self._ielts_snapshot()
        latest_job = SimpleNamespace(
            generation=1,
            policy_mode="FULL_MOCK_AI_WITH_REVIEW",
            rubric_version="IELTS_SPEAKING_RUBRIC_V1",
            prompt_version=PROMPT_VERSION,
            input_snapshot=copy.deepcopy(snapshot),
            input_hash="hash-existing",
        )
        attempt = SimpleNamespace(
            id="attempt-speak",
            student_id="student-1",
            status="grading",
            exam=SimpleNamespace(type="ielts_academic"),
            flow_mode="full_test",
            student=SimpleNamespace(id="student-1"),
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
        graded = {
            "normalized": {"provider": "openrouter", "model": "openrouter/free"},
            "validated_result": results.empty(snapshot),
            "validation_input": snapshot,
            "stored_snapshot": snapshot,
            "report": {
                "program": "IELTS", "track": "ielts", "provider": "openrouter",
                "overallBand": 6.5, "overallScore": None, "overall": 6.5,
                "criteria": {}, "transcript": "hello", "transcripts": [],
                "parts": [{"partId": "speaking", "taskScore": 6.5}],
                "strengths": ["Clear"], "improvements": ["Expand"], "corrections": [], "summary": "Good",
            },
            "transcripts": [],
            "transcript_map": {},
            "provider": "openrouter",
            "model": "openrouter/free",
            "models": ["openrouter/free"],
            "transcript_provider": None,
            "transcript_model": None,
        }
        with patch.object(speaking_grading.MockAttempt, "objects", attempts), \
                patch.object(speaking_grading.AssessmentJob, "objects", jobs), \
                patch.object(speaking_grading.AssessmentEvaluation, "objects", evaluations), \
                patch("apps.core.assessment.authorize_attempt"), \
                patch.object(speaking_grading, "_save_transcripts"), \
                patch.object(speaking_grading, "_grade_submission", return_value=graded):
            result = speaking_grading.ai_grade_speaking(teacher, "attempt-speak")
        self.assertEqual(result["overallBand"], 6.5)
        self.assertEqual(result["track"], "ielts")
        self.assertEqual(result["speakingReport"]["overallBand"], 6.5)
        self.assertEqual(created_job_payloads[0]["generation"], 2)
        self.assertEqual(created_job_payloads[0]["status"], "NEEDS_REVIEW")
        self.assertEqual(created_job_payloads[0]["skill"], "speaking")
        self.assertEqual(created_eval_payloads[0]["provider"], "openrouter")

    def test_ai_grade_unavailable_returns_503_without_creating_job(self):
        snapshot = self._ielts_snapshot()
        latest_job = SimpleNamespace(
            generation=0, policy_mode="FULL_MOCK_AI_WITH_REVIEW",
            rubric_version="IELTS_SPEAKING_RUBRIC_V1", prompt_version=PROMPT_VERSION,
            input_snapshot=snapshot, input_hash="hash-existing",
        )
        attempt = SimpleNamespace(
            id="attempt-speak", student_id="student-1", status="grading",
            exam=SimpleNamespace(type="ielts_academic"), flow_mode="full_test",
            student=SimpleNamespace(id="student-1"),
        )
        attempts = MagicMock()
        attempts.select_for_update.return_value.select_related.return_value.filter.return_value.first.return_value = attempt
        jobs = MagicMock()
        jobs.filter.return_value.order_by.return_value.first.return_value = latest_job
        teacher = SimpleNamespace(id="teacher-1", role="teacher", name="Teacher")
        with patch.object(speaking_grading.MockAttempt, "objects", attempts), \
                patch.object(speaking_grading.AssessmentJob, "objects", jobs), \
                patch("apps.core.assessment.authorize_attempt"), \
                patch.object(speaking_grading, "_grade_submission", side_effect=speaking_grading.SpeakingAIUnavailable("missing")):
            with self.assertRaises(ContractAPIException) as error:
                speaking_grading.ai_grade_speaking(teacher, "attempt-speak")
        self.assertEqual(error.exception.contract_code, "SPEAKING_AI_UNAVAILABLE")
        self.assertEqual(error.exception.status_code, 503)
        jobs.create.assert_not_called()


class TeacherSpeakingOverrideTests(SimpleTestCase):
    def test_teacher_result_support_multilevel_speaking_criteria_and_draft_validation(self):
        input_snapshot = {
            "program": "MULTILEVEL", "skill": "speaking", "pronunciationEvidence": "ACOUSTIC",
            "parts": [
                {"id": "1.1", "max": 5}, {"id": "1.2", "max": 5},
                {"id": "2", "max": 5}, {"id": "3", "max": 6},
            ],
        }
        base = results.empty(input_snapshot)
        base["pronunciationEvidence"] = "ACOUSTIC"
        parts = [
            {
                "id": part_id,
                "criteria": {key: 4.0 if part_id != "3" else 5.0 for key in speaking_rubric.MULTILEVEL_SPEAKING_CRITERIA},
                "forCovered": True,
                "againstCovered": True,
            }
            for part_id in ("1.1", "1.2", "2", "3")
        ]
        validated = assessment.validate_draft_parts(input_snapshot, copy.deepcopy(parts))
        self.assertEqual(len(validated), 4)
        approved = results.teacher_result(input_snapshot, base, parts)
        scored = results.score(input_snapshot, approved)
        self.assertEqual([part["score"] for part in scored["parts"]], [4.0, 4.0, 4.0, 5.0])
        self.assertEqual(scored["rawTotal"], 17.0)
        self.assertEqual(scored["score"], 61)
        self.assertEqual(scored["level"], "B2")

    def test_teacher_result_ielts_speaking_criteria_rounds_average_to_half_and_allows_band_override(self):
        input_snapshot = {
            "program": "IELTS_ACADEMIC", "skill": "speaking", "pronunciationEvidence": "ACOUSTIC",
            "parts": [{"id": "speaking", "max": 9}],
        }
        base = results.empty(input_snapshot)
        base["pronunciationEvidence"] = "ACOUSTIC"
        criteria = {"fluency": 7.0, "lexical": 6.5, "grammar": 6.5, "pronunciation": 6.5}
        approved = results.teacher_result(input_snapshot, base, [{"id": "speaking", "criteria": criteria}])
        self.assertEqual(results.score(input_snapshot, approved)["score"], 6.5)
        override = results.teacher_result(
            input_snapshot, base,
            [{"id": "speaking", "criteria": criteria, "rawScore": 7.5}],
        )
        self.assertEqual(results.score(input_snapshot, override)["score"], 7.5)

    def test_teacher_override_edits_ielts_criteria_and_recalculates_overall(self):
        teacher = SimpleNamespace(id="teacher-1", name="Teacher", role="teacher", is_authenticated=True)
        attempt = SimpleNamespace(
            id="attempt-1", student_id="student-1",
            overall_band=None, overall_score=None,
            section_bands={"listening": 7.0, "reading": 7.0, "writing": 7.0, "speaking": 6.0},
            standard_scores={}, media_state={}, status="grading",
            exam=SimpleNamespace(type="ielts_academic"), finished_at=None,
            save=lambda **kwargs: None, cefr_level=None,
        )
        input_snapshot = {
            "program": "IELTS_ACADEMIC", "skill": "speaking",
            "pronunciationEvidence": "ACOUSTIC",
            "promptVersion": PROMPT_VERSION,
            "parts": [{
                "id": "speaking", "max": 9, "task": "Speaking", "context": "",
                "responses": [
                    {"questionId": "q1", "prompt": "P1", "partNumber": 1, "originalResponse": "", "transcript": "I live in Tashkent."},
                    {"questionId": "q2", "prompt": "P2", "partNumber": 2, "originalResponse": "", "transcript": "I want to describe a book."},
                    {"questionId": "q3", "prompt": "P3", "partNumber": 3, "originalResponse": "", "transcript": "I think education matters."},
                ],
            }],
        }
        base_result = results.empty(input_snapshot)
        base_result["pronunciationEvidence"] = "ACOUSTIC"
        base_result["parts"][0]["criteria"] = {"fluency": 6.0, "lexical": 6.0, "grammar": 6.0, "pronunciation": 6.0}
        base_result["parts"][0]["evidence"] = {key: "old" for key in ("fluency", "lexical", "grammar", "pronunciation")}
        base_result["parts"][0]["feedback"] = {
            "taskCoverage": "old", "grammar": "old", "vocabulary": "old",
            "fluencyCohesion": "old", "ideaDevelopment": "old", "register": "",
            "spellingPunctuation": "", "position": "", "argumentBalance": "",
            "strengths": [], "issues": [], "missedPrompts": [], "usefulPhrases": [],
            "forCovered": None, "againstCovered": None,
        }
        job = SimpleNamespace(
            id="job-s", skill="speaking", status="SUCCEEDED",
            approved_feedback=None, final_result=base_result,
            input_snapshot=input_snapshot, ai_score=6.0, teacher_score=None,
            final_score=None, final_score_source="AI",
        )
        payload = {
            "teacher_comment": "Reviewed",
            "speaking_parts": [{
                "id": "speaking",
                "criteria": {
                    "fluencyCoherence": {"score": 7.0, "justification": "Improved fluency."},
                    "lexicalResource": {"score": 7.0, "justification": "Good vocabulary."},
                    "grammaticalRange": {"score": 7.0, "justification": "Accurate grammar."},
                    "pronunciation": {"score": 7.0, "justification": "Clear speech."},
                },
                "strengths": ["Clear speech"],
                "improvements": ["Use examples"],
                "corrections": [{"original": "I am agree", "corrected": "I agree", "reason": "Verb."}],
                "summary": "Band 7 speaking.",
            }],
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
        self.assertEqual(result["sectionBands"]["speaking"], 7.0)
        self.assertEqual(result["finalScore"], 7.0)
        self.assertEqual(result["speakingReport"]["overallBand"], 7.0)
        self.assertEqual(result["speakingTasks"][0]["criteria"]["fluencyCoherence"]["score"], 7.0)
        self.assertEqual(result["speakingReport"]["corrections"][0]["corrected"], "I agree")

    def test_teacher_override_edits_multilevel_speaking_and_recalculates_cefr_and_overall(self):
        teacher = SimpleNamespace(id="teacher-1", name="Teacher", role="teacher", is_authenticated=True)
        attempt = SimpleNamespace(
            id="attempt-ml", student_id="student-1",
            overall_band=None, overall_score=None,
            section_bands={}, standard_scores={
                "listening": {"estimatedStandardScore": 60},
                "reading": {"estimatedStandardScore": 60},
                "writing": {"estimatedStandardScore": 60},
                "speaking": {"estimatedStandardScore": 50},
            },
            media_state={}, status="grading",
            exam=SimpleNamespace(type="multilevel"), finished_at=None,
            save=lambda **kwargs: None, cefr_level=None,
        )
        parts_spec = [("1.1", 5), ("1.2", 5), ("2", 5), ("3", 6)]
        input_snapshot = {
            "program": "MULTILEVEL", "skill": "speaking",
            "specificationVersion": CURRENT_SPEC,
            "pronunciationEvidence": "ACOUSTIC",
            "promptVersion": PROMPT_VERSION,
            "parts": [
                {
                    "id": part_id, "max": maximum, "task": f"Part {part_id}", "context": "",
                    "responses": [{
                        "questionId": f"q-{part_id}", "prompt": "Prompt", "partNumber": 1,
                        "originalResponse": "", "transcript": "This is my spoken answer for the part.",
                    }],
                }
                for part_id, maximum in parts_spec
            ],
        }
        base_result = results.empty(input_snapshot)
        base_result["pronunciationEvidence"] = "ACOUSTIC"
        job = SimpleNamespace(
            id="job-ml", skill="speaking", status="SUCCEEDED",
            approved_feedback=None, final_result=base_result,
            input_snapshot=input_snapshot, ai_score=50.0, teacher_score=None,
            final_score=None, final_score_source="AI",
        )

        def criteria(score):
            return {
                key: {"score": score, "justification": f"{key} justification"}
                for key in speaking_rubric.MULTILEVEL_SPEAKING_CRITERIA
            }

        payload = {
            "teacher_comment": "Checked",
            "speaking_parts": [
                {"id": "1.1", "criteria": criteria(4.0)},
                {"id": "1.2", "criteria": criteria(4.0)},
                {"id": "2", "criteria": criteria(4.0)},
                {"id": "3", "criteria": criteria(5.0), "forCovered": True, "againstCovered": True},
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
            result = assessment.teacher_grade_attempt(teacher, "attempt-ml", payload)
        self.assertEqual(result["sectionBands"]["speaking"], 61)
        self.assertEqual(result["speakingReport"]["rawTotal"], 17.0)
        self.assertEqual(result["speakingReport"]["cefrLevel"], "B2")
        self.assertEqual(result["finalScore"], 60.2)
