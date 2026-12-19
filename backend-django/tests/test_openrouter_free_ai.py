"""OpenRouter free-model chain, strict IELTS JSON parsing, and failure fallback."""
import io
import json
import os
from unittest.mock import patch
from urllib.error import HTTPError

from django.test import SimpleTestCase

from apps.core import instant_evaluator, openrouter_free, writing_ocr

CHAIN = [
    "openrouter/free",
    "deepseek/deepseek-r1-0528:free",
    "meta-llama/llama-3.3-70b-instruct:free",
    "qwen/qwen3-235b-a22b:free",
    "google/gemma-3-27b-it:free",
]


def http_error(status: int) -> HTTPError:
    return HTTPError("https://openrouter.ai/api/v1/chat/completions", status, "error", {}, io.BytesIO(b""))


def chat_response(payload: dict) -> dict:
    return {"choices": [{"message": {"role": "assistant", "content": json.dumps(payload)}}]}


def request_model(call) -> str:
    payload = call.args[1]
    if isinstance(payload, dict):
        return payload["model"]
    return json.loads(payload)["model"]


WRITING_JSON = {
    "task_achievement": 6.7,
    "coherence_cohesion": 6.2,
    "lexical_resource": 7.1,
    "grammatical_range": 5.8,
    "strengths": ["Clear position", "Good topic vocabulary"],
    "weaknesses": ["Examples are underdeveloped", "Complex sentences are inconsistent"],
    "corrections": [
        {"original": "people thinks", "corrected": "people think", "explanation": "Plural subject needs plural verb"},
    ],
    "improvement_tips": ["Develop each body paragraph with a concrete example"],
    "vocabulary_upgrades": [
        {"original": "big problem", "alternative": "pressing issue", "explanation": "More academic collocation"},
    ],
    "model_answer": "A stronger rewrite.",
}

SPEAKING_JSON = {
    "fluency_coherence": 6.6,
    "lexical_resource": 7.2,
    "grammatical_range": 6.1,
    "pronunciation": 6.4,
    "strengths": ["Answers directly", "Connected ideas"],
    "weaknesses": ["Some hesitation markers"],
    "corrections": [
        {"original": "I am agree", "corrected": "I agree", "explanation": "Agree is a verb"},
    ],
    "improvement_tips": ["Use fuller linking phrases in Part 3"],
}


class OpenRouterFreeConfigTests(SimpleTestCase):
    def test_default_free_chain_starts_with_openrouter_free(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(openrouter_free.free_models(), CHAIN)
            self.assertEqual(openrouter_free.openrouter_url(), "https://openrouter.ai/api/v1/chat/completions")

    def test_free_chain_is_overridable_from_environment(self):
        with patch.dict(os.environ, {"OPENROUTER_FREE_MODELS": "one/free, two/free"}, clear=True):
            self.assertEqual(openrouter_free.free_models(), ["one/free", "two/free"])
        with patch.dict(os.environ, {"OPENROUTER_FREE_MODELS": '["alpha/free", "beta/free"]'}, clear=True):
            self.assertEqual(openrouter_free.free_models(), ["alpha/free", "beta/free"])


class WritingEvaluationFallbackTests(SimpleTestCase):
    def test_writing_uses_openrouter_free_then_falls_back_on_429_and_500(self):
        calls = []

        def transport(url, payload, headers, timeout=8.0):
            calls.append((url, payload["model"], payload["response_format"], timeout))
            if len(calls) == 1:
                raise http_error(429)
            if len(calls) == 2:
                raise http_error(500)
            return chat_response(WRITING_JSON)

        with patch.dict(os.environ, {"OPENROUTER_API_KEY": "or-key"}, clear=True), \
                patch.object(writing_ocr, "_post_json", side_effect=transport):
            result = writing_ocr.evaluate_writing_text("People thinks technology is very important. " * 30, task_prompt="Discuss technology.", task_type="task2")

        self.assertEqual(calls[0][0], "https://openrouter.ai/api/v1/chat/completions")
        self.assertEqual([call[1] for call in calls], CHAIN[:3])
        self.assertTrue(all(call[2] == {"type": "json_object"} for call in calls))
        self.assertEqual(result["provider"], "openrouter")
        self.assertTrue(result["available"])
        self.assertEqual(result["task_achievement"], 6.5)
        self.assertEqual(result["coherence_cohesion"], 6.0)
        self.assertEqual(result["lexical_resource"], 7.0)
        self.assertEqual(result["grammatical_range"], 6.0)
        self.assertEqual(result["overall_band"], 6.5)
        self.assertEqual(result["corrections"][0]["corrected"], "people think")
        self.assertEqual(result["improvement_tips"], ["Develop each body paragraph with a concrete example"])

    def test_writing_returns_unavailable_when_every_free_model_fails_or_is_malformed(self):
        with patch.dict(os.environ, {"OPENROUTER_API_KEY": "or-key", "XKIRO_API_KEY": "", "GEMINI_API_KEY": ""}, clear=True), \
                patch.object(writing_ocr, "_post_json", side_effect=TimeoutError("slow")):
            result = writing_ocr.evaluate_writing_text("Some essay text. " * 40)
        self.assertFalse(result["available"])
        self.assertIsNone(result["overall_band"])
        self.assertEqual(result["provider"], "unavailable")


class StructuredWritingAndSpeakingJsonTests(SimpleTestCase):
    def test_ielts_writing_and_speaking_json_are_strict_half_band_structured(self):
        for skill, payload in (("writing", WRITING_JSON), ("speaking", SPEAKING_JSON)):
            with self.subTest(skill=skill), patch.dict(os.environ, {"OPENROUTER_API_KEY": "or-key"}, clear=True), \
                    patch.object(openrouter_free, "_post_json", return_value=chat_response(payload)) as http:
                result = openrouter_free.evaluate_ielts_response(
                    skill=skill, text="Candidate response text.", prompt="Prompt",
                    task_type="task2", transport=openrouter_free._post_json,
                )
            self.assertEqual(request_model(http.call_args), "openrouter/free")
            self.assertEqual(result["provider"], "openrouter")
            self.assertEqual(result["model"], "openrouter/free")
            self.assertEqual(result["overall_band"] * 2, int(result["overall_band"] * 2))
            for value in result["criteria"].values():
                self.assertEqual(value * 2, int(value * 2))
                self.assertTrue(0 <= value <= 9)
            self.assertTrue(result["strengths"])
            self.assertTrue(result["corrections"])
            self.assertTrue(result["improvement_tips"])
        self.assertEqual(set(openrouter_free.normalize_ielts_result(SPEAKING_JSON, skill="speaking")["criteria"]),
                         {"fluency_coherence", "lexical_resource", "grammatical_range", "pronunciation"})

    def test_malformed_model_answer_falls_back_to_next_free_model(self):
        bad = {"task_achievement": 7.0, "overall_band": 9.0}
        with patch.dict(os.environ, {"OPENROUTER_API_KEY": "or-key"}, clear=True), \
                patch.object(openrouter_free, "_post_json", side_effect=[chat_response(bad), http_error(502), chat_response(WRITING_JSON)]) as http:
            result = openrouter_free.evaluate_ielts_response(skill="writing", text="Candidate response", transport=openrouter_free._post_json)
        self.assertEqual(result["model"], CHAIN[2])
        self.assertEqual([request_model(call) for call in http.call_args_list], CHAIN[:3])

    def test_instant_evaluator_returns_structured_writing_and_speaking_or_503(self):
        for skill, payload in (("writing", WRITING_JSON), ("speaking", SPEAKING_JSON)):
            with self.subTest(skill=skill), patch.dict(os.environ, {"OPENROUTER_API_KEY": "or-key"}, clear=True), \
                    patch.object(openrouter_free, "_post_json", return_value=chat_response(payload)):
                result = instant_evaluator.evaluate_text_instant(text="Candidate response text.", prompt="Prompt", skill=skill)
            self.assertTrue(result["available"])
            self.assertEqual(result["band"] * 2, int(result["band"] * 2))
            self.assertIn("criteria_scores", result)
            self.assertTrue(result["strengths"])
            self.assertTrue(result["corrections"])
            self.assertTrue(result["improvement_tips"])
        from common.api.exceptions import ContractAPIException
        with patch.dict(os.environ, {"OPENROUTER_API_KEY": ""}, clear=True):
            with self.assertRaises(ContractAPIException) as error:
                instant_evaluator.evaluate_text_instant(text="Candidate response")
        self.assertEqual(error.exception.contract_code, "INSTANT_ASSESSMENT_UNAVAILABLE")
