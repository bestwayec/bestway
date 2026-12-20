"""Regression tests for deepseek/deepseek-v4.1-flash-1214 routing, openrouter/free fallback, and faster_whisper STT."""
from __future__ import annotations

import io
import json
import os
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.error import HTTPError

from django.test import SimpleTestCase

from apps.core import (
    assessment_provider_policy as policy,
    assessment_providers as providers,
    openrouter_free,
    speaking_grading,
)
from apps.core.assessment_results import ProviderError
from tests.test_assessment_quality import fixture


def _http_error(status: int) -> HTTPError:
    return HTTPError("https://openrouter.ai/api/v1/chat/completions", status, "error", {}, io.BytesIO(b""))


class DeepSeekV41AndSttFallbackTests(SimpleTestCase):
    route = {
        "ASSESSMENT_PROVIDER": "openrouter",
        "OPENROUTER_API_KEY": "fixture",
        "OPENROUTER_ALLOWED_PROVIDERS": "configured-route",
        "ASSESSMENT_EXTERNAL_AI_ALLOWED": "true",
        "OPENROUTER_MODEL": "deepseek/deepseek-v4.1-flash-1214",
        "OPENROUTER_EVAL_MODEL": "deepseek/deepseek-v4.1-flash-1214",
    }

    def _answer(self, result):
        return {
            "choices": [{"finish_reason": "stop", "message": {"role": "assistant", "content": json.dumps(result)}}],
            "usage": {"prompt_tokens": 120, "completion_tokens": 50},
        }

    def test_deepseek_v41_flash_1214_is_accepted_and_falls_back_to_openrouter_free_on_429_5xx(self):
        input_data, result = fixture("speaking")
        with patch.dict(os.environ, self.route, clear=True), \
                patch.object(providers.policy, "reserve_request"), \
                patch.object(
                    providers,
                    "provider_json",
                    side_effect=[
                        ProviderError("PROVIDER_RATE_LIMITED", True),
                        ProviderError("PROVIDER_UNAVAILABLE", True),
                        self._answer(result),
                    ],
                ) as http:
            output = providers.assess(input_data, "PRIMARY")

        called_models = [json.loads(call.args[1])["model"] for call in http.call_args_list]
        self.assertEqual(
            called_models,
            [
                "deepseek/deepseek-v4.1-flash-1214",
                "openrouter/free",
                "deepseek/deepseek-r1-0528:free",
            ],
        )
        self.assertEqual(output["model"], "deepseek/deepseek-r1-0528:free")

    def test_deepseek_v41_flash_1214_succeeds_directly_through_privacy_route(self):
        input_data, result = fixture("writing")
        with patch.dict(os.environ, self.route, clear=True), \
                patch.object(providers.policy, "reserve_request"), \
                patch.object(providers, "provider_json", return_value=self._answer(result)) as http:
            output = providers.assess(input_data, "PRIMARY")

        self.assertEqual(output["model"], "deepseek/deepseek-v4.1-flash-1214")
        self.assertEqual(http.call_count, 1)

    def test_deepseek_v41_flash_1214_falls_back_to_openrouter_free_on_404_or_402(self):
        input_data, result = fixture("speaking")
        for code in ("PROVIDER_MODEL_UNAVAILABLE", "PROVIDER_REQUEST_REJECTED"):
            with self.subTest(code=code), patch.dict(os.environ, self.route, clear=True), \
                    patch.object(providers.policy, "reserve_request"), \
                    patch.object(
                        providers,
                        "provider_json",
                        side_effect=[ProviderError(code), self._answer(result)],
                    ) as http:
                output = providers.assess(input_data, "PRIMARY")
            called_models = [json.loads(call.args[1])["model"] for call in http.call_args_list]
            self.assertEqual(called_models, ["deepseek/deepseek-v4.1-flash-1214", "openrouter/free"])
            self.assertEqual(output["model"], "openrouter/free")

    def test_openrouter_free_models_prepends_deepseek_v41_flash_1214_and_falls_back_on_429_or_402(self):
        with patch.dict(
            os.environ,
            {
                "OPENROUTER_API_KEY": "or-key",
                "OPENROUTER_MODEL": "deepseek/deepseek-v4.1-flash-1214",
                "OPENROUTER_EVAL_MODEL": "deepseek/deepseek-v4.1-flash-1214",
            },
            clear=True,
        ):
            models = openrouter_free.free_models()
            self.assertEqual(models[0], "deepseek/deepseek-v4.1-flash-1214")
            self.assertEqual(models[1], "openrouter/free")

            attempted = []

            def transport(_url, payload, _headers, timeout=8.0):
                attempted.append(payload["model"])
                if len(attempted) == 1:
                    raise _http_error(429)
                if len(attempted) == 2:
                    raise _http_error(503)
                return {
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": json.dumps({"ok": True}),
                            }
                        }
                    ]
                }

            outcome = openrouter_free.chat_json(
                [{"role": "user", "content": "Grade"}],
                transport=transport,
            )
            self.assertEqual(
                attempted,
                [
                    "deepseek/deepseek-v4.1-flash-1214",
                    "openrouter/free",
                    "deepseek/deepseek-r1-0528:free",
                ],
            )
            self.assertEqual(outcome["model"], "deepseek/deepseek-r1-0528:free")

    def test_speaking_fallback_stt_uses_faster_whisper_when_configured_and_never_crashes_on_missing_keys(self):
        fake_path = Path("/tmp/sample.webm")
        with patch.dict(os.environ, {"STT_PROVIDER": "faster_whisper"}, clear=True), \
                patch("apps.core.assessment_local_stt.transcribe", return_value={
                    "text": "I enjoy studying computer science.",
                    "provider": "faster_whisper",
                    "model": "small.en",
                    "durationMs": 4200,
                    "segments": [],
                    "confidence": None,
                }) as local_stt:
            res = speaking_grading._transcribe_fallback_audio(fake_path, "audio/webm")
        local_stt.assert_called_once()
        self.assertEqual(res["provider"], "faster_whisper")
        self.assertEqual(res["text"], "I enjoy studying computer science.")

        # If local faster_whisper fails and GROQ_API_KEY is unset, raise SpeakingAIUnavailable cleanly.
        with patch.dict(os.environ, {"STT_PROVIDER": "faster_whisper"}, clear=True), \
                patch("apps.core.assessment_local_stt.transcribe", side_effect=RuntimeError("model missing")):
            with self.assertRaises(speaking_grading.SpeakingAIUnavailable):
                speaking_grading._transcribe_fallback_audio(fake_path, "audio/webm")

        # If local faster_whisper fails and GROQ_API_KEY is configured, fall back to Groq Whisper.
        with patch.dict(os.environ, {"STT_PROVIDER": "faster_whisper", "GROQ_API_KEY": "groq-key"}, clear=True), \
                patch("apps.core.assessment_local_stt.transcribe", side_effect=RuntimeError("model missing")), \
                patch.object(speaking_grading, "transcribe_with_groq", return_value={
                    "text": "Fallback groq transcript.",
                    "provider": "groq",
                    "model": "whisper-large-v3-turbo",
                    "durationMs": 3100,
                    "segments": [],
                    "confidence": None,
                }) as groq_stt:
            res = speaking_grading._transcribe_fallback_audio(fake_path, "audio/webm")
        groq_stt.assert_called_once()
        self.assertEqual(res["provider"], "groq")

    def test_deepseek_v41_flash_1214_is_in_paid_models_too(self):
        self.assertIn("deepseek/deepseek-v4.1-flash-1214", policy.PAID_MODELS)
        self.assertIn("deepseek/deepseek-v4.1-flash-1214", policy.APPROVED_PRIMARY_MODELS)
