"""OpenRouter free-model chain and strict IELTS Writing/Speaking JSON parsing.

The primary free model is ``openrouter/free``. When OpenRouter answers with a
429, a 5xx, or a timeout, the next model in the free chain is tried
automatically. The chain can be overridden with ``OPENROUTER_FREE_MODELS`` as a
comma-separated list or a JSON array.
"""
from __future__ import annotations

import json
import logging
import math
import os
import re
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

logger = logging.getLogger(__name__)

DEFAULT_FREE_MODELS = [
    "openrouter/free",
    "deepseek/deepseek-r1-0528:free",
    "meta-llama/llama-3.3-70b-instruct:free",
    "qwen/qwen3-235b-a22b:free",
    "google/gemma-3-27b-it:free",
]
PRIMARY_MODEL = DEFAULT_FREE_MODELS[0]
DEFAULT_BASE_URL = "https://openrouter.ai/api/v1"
TRANSIENT_HTTP_STATUSES = {408, 429}
FREE_AUDIO_MODEL_CACHE_SECONDS = 6 * 60 * 60
_FREE_AUDIO_MODEL_CACHE: dict[str, tuple[float, tuple[str, ...]]] = {}


class OpenRouterUnavailable(Exception):
    def __init__(self, reason: str = "providers_unavailable", *, model: str | None = None, status: int | None = None):
        self.reason = reason
        self.model = model
        self.status = status
        super().__init__(reason)


def _parse_models(raw: str | None) -> list[str]:
    if not raw or not raw.strip():
        return []
    value = raw.strip()
    if value.startswith("["):
        try:
            parsed = json.loads(value)
        except ValueError:
            parsed = []
        if isinstance(parsed, list):
            value = ",".join(str(item) for item in parsed)
    models: list[str] = []
    for item in value.replace("\n", ",").split(","):
        candidate = item.strip()
        if candidate and candidate not in models:
            models.append(candidate)
    return models


APPROVED_PRIMARY_MODELS = {"deepseek/deepseek-v4.1-flash-1214"}


def free_models() -> list[str]:
    """The ordered OpenRouter model chain (approved primary if configured, followed by the free chain)."""
    configured = _parse_models(os.environ.get("OPENROUTER_FREE_MODELS"))
    base = configured or list(DEFAULT_FREE_MODELS)
    primary = (os.environ.get("OPENROUTER_EVAL_MODEL") or os.environ.get("OPENROUTER_MODEL") or "").strip()
    if primary in APPROVED_PRIMARY_MODELS:
        return [primary, *[m for m in base if m != primary]]
    return base


def openrouter_url() -> str:
    base = (os.environ.get("OPENROUTER_BASE_URL") or DEFAULT_BASE_URL).strip().rstrip("/")
    if base.endswith("/chat/completions"):
        return base
    return f"{base}/chat/completions"


def openrouter_models_url() -> str:
    base = (os.environ.get("OPENROUTER_BASE_URL") or DEFAULT_BASE_URL).strip().rstrip("/")
    if base.endswith("/chat/completions"):
        base = base[: -len("/chat/completions")]
    return f"{base}/models"


def clear_free_audio_model_cache() -> None:
    _FREE_AUDIO_MODEL_CACHE.clear()


def _zero_price(value) -> bool:
    if value is None:
        return True
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return math.isfinite(float(value)) and float(value) == 0.0
    if isinstance(value, str):
        cleaned = value.strip().lower().replace("$", "").replace("usd", "").strip()
        if not cleaned:
            return True
        try:
            return float(cleaned) == 0.0
        except ValueError:
            return False
    return False


def _is_free_catalog_model(item: dict) -> bool:
    identifier = str(item.get("id") or item.get("model") or "").strip().lower()
    if identifier.endswith(":free"):
        return True
    pricing = item.get("pricing")
    if isinstance(pricing, dict) and pricing:
        prices = []
        for key in ("prompt", "completion", "request", "image", "input", "output"):
            if key in pricing and pricing.get(key) not in (None, ""):
                prices.append(pricing[key])
        if prices and all(_zero_price(value) for value in prices):
            return True
        if all(_zero_price(value) for value in pricing.values()):
            return True
    return False


def _model_supports_audio_input(item: dict) -> bool:
    candidates = []
    architecture = item.get("architecture")
    if isinstance(architecture, dict):
        candidates.extend(
            [
                architecture.get("input_modalities"),
                architecture.get("modalities"),
                architecture.get("inputModalities"),
            ]
        )
    candidates.extend(
        [
            item.get("input_modalities"),
            item.get("inputModalities"),
            item.get("modalities"),
        ]
    )
    for value in candidates:
        if isinstance(value, dict):
            value = value.get("input") or value.get("inputs")
        if isinstance(value, str):
            value = [value]
        if isinstance(value, (list, tuple)) and any(str(entry).strip().lower() == "audio" for entry in value):
            return True
    return False


def _get_catalog_json(url: str, headers: dict[str, str], timeout: float, transport=None) -> dict:
    if transport is not None:
        return transport(url, headers, timeout)
    request = Request(url, headers={"User-Agent": "BestWayAI/1.0", **headers}, method="GET")
    with _open_url(request, timeout) as response:
        raw = response.read(2 * 1024 * 1024 + 1)
        if len(raw) > 2 * 1024 * 1024:
            raise ValueError("models catalog is too large")
        parsed = json.loads(raw.decode("utf-8", errors="replace"))
        if not isinstance(parsed, dict):
            raise ValueError("models catalog is invalid")
        return parsed


def discover_free_audio_models(
    *,
    transport=None,
    force_refresh: bool = False,
    ttl: float | None = None,
) -> list[str]:
    """Return free OpenRouter models that accept audio input, cached for 6 hours."""
    base = (os.environ.get("OPENROUTER_BASE_URL") or DEFAULT_BASE_URL).strip().rstrip("/")
    if base.endswith("/chat/completions"):
        base = base[: -len("/chat/completions")]
    now = time.time()
    cache_ttl = ttl
    if cache_ttl is None:
        try:
            cache_ttl = float(os.environ.get("OPENROUTER_AUDIO_MODELS_TTL", str(FREE_AUDIO_MODEL_CACHE_SECONDS)) or FREE_AUDIO_MODEL_CACHE_SECONDS)
        except ValueError:
            cache_ttl = FREE_AUDIO_MODEL_CACHE_SECONDS
    cached = _FREE_AUDIO_MODEL_CACHE.get(base)
    if not force_refresh and cached is not None and cached[0] > now:
        return list(cached[1])
    key = os.environ.get("OPENROUTER_API_KEY", "").strip()
    headers = {"Authorization": f"Bearer {key}"} if key else {}
    try:
        payload = _get_catalog_json(openrouter_models_url(), headers, 10.0, transport=transport)
    except Exception as error:
        logger.warning("OpenRouter model discovery failed: %s", error)
        return []
    items = payload.get("data") if isinstance(payload.get("data"), list) else payload.get("models")
    models: list[str] = []
    if isinstance(items, list):
        for item in items:
            if not isinstance(item, dict):
                continue
            identifier = str(item.get("id") or item.get("model") or "").strip()
            if not identifier or identifier in models:
                continue
            if _is_free_catalog_model(item) and _model_supports_audio_input(item):
                models.append(identifier)
    _FREE_AUDIO_MODEL_CACHE[base] = (now + max(0.0, cache_ttl), tuple(models))
    return list(models)


def free_audio_models(*, force_refresh: bool = False, transport=None, ttl: float | None = None) -> list[str]:
    return discover_free_audio_models(force_refresh=force_refresh, transport=transport, ttl=ttl)


def list_free_audio_models(*, force_refresh: bool = False, transport=None, ttl: float | None = None) -> list[str]:
    return discover_free_audio_models(force_refresh=force_refresh, transport=transport, ttl=ttl)


def get_free_audio_models(*, force_refresh: bool = False, transport=None, ttl: float | None = None) -> list[str]:
    return discover_free_audio_models(force_refresh=force_refresh, transport=transport, ttl=ttl)


def free_audio_input_models(*, force_refresh: bool = False, transport=None, ttl: float | None = None) -> list[str]:
    return discover_free_audio_models(force_refresh=force_refresh, transport=transport, ttl=ttl)


def openrouter_headers(key: str, title: str = "BestWay AI Evaluator") -> dict[str, str]:
    return {
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        "HTTP-Referer": "https://bestwayec.uz",
        "X-Title": title,
    }


_ORIGINAL_URLOPEN = urlopen


def _open_url(request, timeout: float):
    # Tests and deployments may patch either ``urllib.request.urlopen`` or the
    # module-level name; support both without duplicating transport code.
    if urlopen is not _ORIGINAL_URLOPEN:
        return urlopen(request, timeout=timeout)
    import urllib.request

    return urllib.request.urlopen(request, timeout=timeout)


def _post_json(url: str, payload: dict, headers: dict, timeout: float = 8.0) -> dict:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = Request(url, data=body, headers={"User-Agent": "BestWayAI/1.0", **headers}, method="POST")
    with _open_url(req, timeout) as response:
        raw = response.read(2 * 1024 * 1024).decode("utf-8", errors="replace")
        return json.loads(raw)


def _is_retryable(error: Exception) -> bool:
    if isinstance(error, HTTPError):
        return error.code in TRANSIENT_HTTP_STATUSES or error.code >= 500
    if isinstance(error, (TimeoutError, URLError, ConnectionError, OSError)):
        return True
    # A provider whose body is malformed or missing criteria can still be
    # skipped so the next free model gets a chance to answer cleanly.
    return isinstance(error, (ValueError, RuntimeError, OpenRouterUnavailable))


def parse_json_object(text: str) -> dict | None:
    if not isinstance(text, str) or not text.strip():
        return None
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    try:
        parsed = json.loads(cleaned)
        return parsed if isinstance(parsed, dict) else None
    except ValueError:
        match = re.search(r"\{[\s\S]*\}", cleaned)
        if not match:
            return None
        try:
            parsed = json.loads(match.group(0))
            return parsed if isinstance(parsed, dict) else None
        except ValueError:
            return None


def _content_from_response(response: dict) -> str:
    choices = response.get("choices") if isinstance(response, dict) else None
    if not isinstance(choices, list) or not choices:
        raise OpenRouterUnavailable("empty_response")
    message = choices[0].get("message") if isinstance(choices[0], dict) else None
    content = message.get("content") if isinstance(message, dict) else None
    if not isinstance(content, str) or not content.strip():
        raise OpenRouterUnavailable("empty_response")
    return content


def chat_json(
    messages: list[dict[str, str]],
    *,
    models: list[str] | None = None,
    max_tokens: int = 1500,
    temperature: float = 0.2,
    timeout: float | None = None,
    title: str = "BestWay AI Evaluator",
    transport=None,
    validator=None,
    continue_on_client_error: bool = False,
) -> dict:
    """Call OpenRouter with the free-model fallback chain and parse JSON.

    ``transport`` accepts ``(url, payload, headers, timeout=...)`` and defaults
    to ``urllib``. ``validator`` may parse/validate the message content; a
    validation failure retries the next free model.
    """
    key = os.environ.get("OPENROUTER_API_KEY", "").strip()
    if not key:
        raise OpenRouterUnavailable("not_configured")
    send = transport or _post_json
    send_timeout = timeout if timeout is not None else float(os.environ.get("OPENROUTER_TIMEOUT", "8") or 8)
    url = openrouter_url()
    headers = openrouter_headers(key, title)
    chain = list(models) if models else free_models()
    last: Exception | None = None
    for model in chain:
        payload = {
            "model": model,
            "messages": messages,
            "response_format": {"type": "json_object"},
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        try:
            response = send(url, payload, headers, timeout=send_timeout)
            content = _content_from_response(response)
            parsed = parse_json_object(content)
            if parsed is None:
                raise ValueError("malformed_json")
            result = validator(parsed) if validator else parsed
            return {"model": model, "provider": "openrouter", "result": result, "raw": parsed}
        except HTTPError as error:
            status = error.code
            error.close()
            last = OpenRouterUnavailable("http_error", model=model, status=status)
            if (
                _is_retryable(error)
                or status in TRANSIENT_HTTP_STATUSES
                or status >= 500
                or (status in (402, 404) and model in APPROVED_PRIMARY_MODELS)
                or (continue_on_client_error and 400 <= status < 500)
            ):
                logger.warning("OpenRouter model %s unavailable (HTTP %s); trying next free model", model, status)
                continue
            raise last from None
        except Exception as error:
            last = error if isinstance(error, OpenRouterUnavailable) else OpenRouterUnavailable(str(error) or "error", model=model)
            logger.warning("OpenRouter model %s failed (%s); trying next free model", model, type(error).__name__)
            if _is_retryable(error):
                continue
            continue
    if isinstance(last, OpenRouterUnavailable):
        raise last
    raise OpenRouterUnavailable("providers_unavailable") from last


def round_half(value) -> float:
    v = float(value)
    if not math.isfinite(v):
        raise ValueError("band score must be finite")
    return math.floor(max(0.0, min(9.0, v)) * 2.0 + 0.5) / 2.0


def _criterion(raw: dict, names: tuple[str, ...]) -> float:
    nested = raw.get("criteria") if isinstance(raw.get("criteria"), dict) else {}
    for name in names:
        value = raw.get(name)
        if value is None and name in nested:
            value = nested[name]
        if value is None:
            continue
        if isinstance(value, dict):
            value = value.get("score", value.get("band"))
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(f"invalid {name}")
        number = float(value)
        if not math.isfinite(number) or not 0 <= number <= 9:
            raise ValueError(f"invalid {name}")
        return round_half(number)
    # New structured format stores camelCase criterion names in a nested map.
    from . import writing_rubric

    for name in names:
        token = writing_rubric._token(name)
        for key, value in (nested or raw).items():
            if writing_rubric._token(key) == token:
                if isinstance(value, dict):
                    value = value.get("score", value.get("band"))
                if isinstance(value, bool) or not isinstance(value, (int, float)):
                    raise ValueError(f"invalid {name}")
                number = float(value)
                if not math.isfinite(number) or not 0 <= number <= 9:
                    raise ValueError(f"invalid {name}")
                return round_half(number)
    raise ValueError(f"missing {names[0]}")


def _string_list(value) -> list[str]:
    if not isinstance(value, list):
        return []
    return [str(item).strip() for item in value if str(item).strip()]


def _corrections(raw: dict) -> list[dict[str, str]]:
    from . import writing_rubric

    cleaned: list[dict[str, str]] = []
    for item in writing_rubric._parse_corrections(raw):
        cleaned.append({
            "original": item["original"],
            "corrected": item["corrected"],
            "explanation": item["reason"],
            "reason": item["reason"],
        })
    return cleaned


def _vocabulary(raw: dict) -> list[dict[str, str]]:
    items = raw.get("vocabulary_upgrades")
    if not isinstance(items, list):
        return []
    cleaned: list[dict[str, str]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        original = str(item.get("original") or "").strip()
        alternative = str(item.get("alternative") or item.get("upgrade") or "").strip()
        explanation = str(item.get("explanation") or "").strip()
        if original and alternative:
            cleaned.append({"original": original, "alternative": alternative, "explanation": explanation})
    return cleaned


def _tips(raw: dict, weaknesses: list[str]) -> list[str]:
    for key in ("improvements", "improvement_tips", "improvementTips", "tips", "recommended_practice", "next_actions"):
        tips = _string_list(raw.get(key))
        if tips:
            return tips
    return weaknesses[:4]


def writing_system_prompt(task_type: str = "task2", *, program: str = "IELTS", max_score: float = 9) -> str:
    multilevel = str(program).upper() == "MULTILEVEL"
    task_label = "Task 1" if "1" in str(task_type).lower() else "Task 2"
    if multilevel:
        keys = "content, organization, vocabulary, grammar"
        scale = f"0.0 to {float(max_score):g} in 0.5 increments"
        return (
            "You are a senior Multilevel (CEFR) Writing Examiner. Evaluate the student's Multilevel writing task "
            f"({task_type or 'writing'}) using four equal criteria ({keys}) on a {scale} scale. "
            "Score the actual demonstrated performance against the task purpose, audience, register and word target. "
            "Return ONLY a valid JSON object with keys: criteria (object mapping each of content, organization, "
            "vocabulary, grammar to {score: number, justification: one or two concise sentences}), "
            "strengths (2-3 concise bullet strings), improvements (2-3 actionable tips), "
            "corrections (array of {original, corrected, reason} quoting the student's actual text), summary (string). "
            "Every criterion must have a score and justification."
        )
    return (
        "You are a certified senior IELTS Writing Examiner. Evaluate the student's IELTS Writing "
        f"{task_label} response strictly with the four official IELTS band descriptors (0.0 to 9.0 in 0.5 increments): "
        "task_achievement (Task Achievement / Task Response), coherence_cohesion (Coherence and Cohesion), "
        "lexical_resource (Lexical Resource), grammatical_range (Grammatical Range and Accuracy). "
        "Return ONLY a valid JSON object with keys: criteria (object mapping task_achievement, coherence_cohesion, "
        "lexical_resource, grammatical_range to {score: number, justification: one or two concise sentences}), "
        "topic_relevance ('on_topic' | 'partially_off_topic' | 'off_topic'), "
        "strengths (2-3 concise bullet strings), improvements (2-3 actionable tips), "
        "corrections (array of {original, corrected, reason, category} quoting the student's actual text where "
        "category is 'grammar', 'vocabulary', 'cohesion', or 'spelling'), "
        "upgradedVocabulary (array of 3-5 {original, upgraded, reason} Band 8+ lexical upgrades from the essay), "
        "summary (string). Scores must be half-band increments between 0 and 9."
    )


def speaking_system_prompt(program: str = "IELTS") -> str:
    if str(program).upper() == "MULTILEVEL":
        return (
            "You are a certified senior Multilevel (CEFR) Speaking Examiner. Evaluate the candidate's "
            "Multilevel Speaking test parts (Part 1.1, Part 1.2, Part 2, Part 3) on the platform's native "
            "scale in 0.5 increments: Part 1.1 /5 (three personal responses together), Part 1.2 /5 "
            "(picture comparison and two follow-ups together), Part 2 /5 (one connected topic response), "
            "Part 3 /6 (discussion of both supporting and opposing sides; both sides are required for top /6). "
            "Use the platform criteria for each part: taskCoverage, grammar, vocabulary, cohesion, ideaDevelopment. "
            "Return ONLY a valid JSON object with keys: transcript (array of {part, questionId, text} when available), "
            "parts (array of objects with id, rawScore, criteria mapping taskCoverage, grammar, vocabulary, cohesion, "
            "ideaDevelopment to {score: number, justification: one or two concise sentences}, strengths, improvements, "
            "corrections array of {original, corrected, reason}, summary, forCovered, againstCovered), "
            "strengths (array of strings), improvements (array of strings), corrections (array of {original, corrected, reason}), "
            "summary (string). Every criterion must have a score and justification. Base every comment on the supplied "
            "audio/transcript and never invent content that was not spoken."
        )
    return (
        "You are a certified senior IELTS Speaking Examiner. Evaluate the candidate's IELTS Speaking response "
        "(Parts 1-3) strictly with the four official IELTS band descriptors (0.0 to 9.0 in 0.5 increments): "
        "fluencyCoherence (Fluency and Coherence), lexicalResource (Lexical Resource), "
        "grammaticalRange (Grammatical Range and Accuracy), pronunciation (Pronunciation). "
        "Return ONLY a valid JSON object with keys: transcript (array of {part, questionId, text} when available), "
        "criteria (object mapping fluencyCoherence, lexicalResource, grammaticalRange, pronunciation to "
        "{score: number, justification: one or two concise sentences}), strengths (array of strings), "
        "improvements (array of strings), corrections (array of {original, corrected, reason}), summary (string). "
        "Scores must be half-band increments between 0 and 9. When audio is supplied, listen to the real speech "
        "for fluency and pronunciation evidence; base every comment on the supplied response and never invent content "
        "that was not spoken."
    )


def normalize_ielts_result(raw: dict, *, skill: str, word_count: int = 0, model: str = PRIMARY_MODEL) -> dict:
    if not isinstance(raw, dict):
        raise ValueError("evaluation must be an object")
    from . import writing_rubric

    normalized_skill = "speaking" if str(skill).lower() == "speaking" else "writing"
    if normalized_skill == "speaking":
        criteria = {
            "fluency_coherence": _criterion(raw, ("fluency_coherence", "fluencyCoherence", "fluency")),
            "lexical_resource": _criterion(raw, ("lexical_resource", "lexicalResource", "lexical", "vocabulary")),
            "grammatical_range": _criterion(raw, ("grammatical_range", "grammaticalRange", "grammar")),
            "pronunciation": _criterion(raw, ("pronunciation",)),
        }
    else:
        criteria = {
            "task_achievement": _criterion(raw, ("task_achievement", "taskAchievement", "task_response", "task_response_achievement", "ta")),
            "coherence_cohesion": _criterion(raw, ("coherence_cohesion", "coherenceCohesion", "coherence_and_cohesion", "cc")),
            "lexical_resource": _criterion(raw, ("lexical_resource", "lexicalResource", "lr")),
            "grammatical_range": _criterion(raw, ("grammatical_range", "grammaticalRange", "grammar", "gra")),
        }
    overall = round_half(sum(criteria.values()) / 4.0)
    strengths = _string_list(raw.get("strengths"))
    weaknesses = _string_list(raw.get("weaknesses")) or _string_list(raw.get("issues"))
    corrections = _corrections(raw)
    tips = _tips(raw, weaknesses)
    vocabulary = _vocabulary(raw)
    feedback = str(raw.get("summary") or raw.get("feedback") or "").strip()
    if not feedback:
        feedback = f"Overall Band {overall:.1f}. " + (
            f"Strengths: {'; '.join(strengths[:2])}." if strengths else "Focus on the weakest criteria and specific corrections."
        )
    if normalized_skill == "writing":
        canonical_keys = ("ta", "cc", "lr", "gra")
        legacy_keys = {
            "ta": "task_achievement",
            "cc": "coherence_cohesion",
            "lr": "lexical_resource",
            "gra": "grammatical_range",
        }
        criteria_aliases = {
            "ta": "task_achievement",
            "task_achievement": "task_achievement",
            "taskachievement": "task_achievement",
            "task_response": "task_achievement",
            "taskresponse": "task_achievement",
            "task_response_achievement": "task_achievement",
            "cc": "coherence_cohesion",
            "coherence_cohesion": "coherence_cohesion",
            "coherencecohesion": "coherence_cohesion",
            "coherence_and_cohesion": "coherence_cohesion",
            "lr": "lexical_resource",
            "lexical_resource": "lexical_resource",
            "lexicalresource": "lexical_resource",
            "vocabulary": "lexical_resource",
            "gra": "grammatical_range",
            "grammatical_range": "grammatical_range",
            "grammaticalrange": "grammatical_range",
            "grammar": "grammatical_range",
        }
    else:
        canonical_keys = ("fluency", "lexical", "grammar", "pronunciation")
        legacy_keys = {
            "fluency": "fluency_coherence",
            "lexical": "lexical_resource",
            "grammar": "grammatical_range",
            "pronunciation": "pronunciation",
        }
        criteria_aliases = {
            "fluency": "fluency_coherence",
            "fluency_coherence": "fluency_coherence",
            "fluencycoherence": "fluency_coherence",
            "lexical": "lexical_resource",
            "lexical_resource": "lexical_resource",
            "lexicalresource": "lexical_resource",
            "vocabulary": "lexical_resource",
            "grammar": "grammatical_range",
            "grammatical_range": "grammatical_range",
            "grammaticalrange": "grammatical_range",
            "pronunciation": "pronunciation",
        }
    scoped_raw = dict(raw)
    if isinstance(raw.get("criteria"), dict):
        # Preserve both nested (full/camelCase/short keys) and flat shapes for the structured parser.
        evidence_map = {}
        for k, v in raw["criteria"].items():
            if not isinstance(v, dict):
                continue
            norm_k = str(k).strip()
            mapped_key = (
                legacy_keys.get(norm_k)
                or criteria_aliases.get(norm_k.lower())
                or criteria_aliases.get(norm_k.lower().replace(" ", "_"))
                or norm_k
            )
            evidence_map[mapped_key] = v.get("justification", "")
        scoped_raw.setdefault("evidence", evidence_map)
    parsed = writing_rubric.structured_feedback(scoped_raw, canonical_keys)
    if parsed["improvements"]:
        tips = parsed["improvements"]
    structured_criteria = {}
    for key in canonical_keys:
        legacy_key = legacy_keys[key]
        value = parsed["criteria"].get(key)
        if value is None:
            score = criteria.get(legacy_key)
            if score is not None:
                value = {"score": score, "justification": ""}
        if value is not None:
            structured_criteria[legacy_key] = value
    sentence_corrections = parsed.get("sentenceCorrections") or []
    upgraded_vocab = parsed.get("upgradedVocabulary") or vocabulary
    structured = {
        "criteria": structured_criteria,
        "criteriaFeedback": structured_criteria,
        "strengths": parsed["strengths"] or strengths,
        "improvements": parsed["improvements"] or tips,
        "corrections": parsed["corrections"],
        "sentenceCorrections": sentence_corrections,
        "upgradedVocabulary": upgraded_vocab,
        "summary": parsed["summary"] or feedback,
    }
    result = {
        "available": True,
        "provider": "openrouter",
        "model": model,
        "skill": normalized_skill,
        "overall_band": overall,
        "overallBand": overall,
        "criteria": criteria,
        "criteriaScores": criteria,
        "criteriaFeedback": structured_criteria,
        "strengths": strengths or ["Clear response with relevant ideas."],
        "weaknesses": weaknesses,
        "corrections": corrections,
        "sentenceCorrections": sentence_corrections,
        "mistakes_and_fixes": corrections,
        "improvement_tips": tips,
        "improvementTips": tips,
        "improvements": tips,
        "vocabulary_upgrades": upgraded_vocab,
        "vocabularyUpgrades": upgraded_vocab,
        "upgradedVocabulary": upgraded_vocab,
        "feedback": feedback,
        "summary": feedback,
        "structured": structured,
    }
    if normalized_skill == "writing":
        result.update({
            **criteria,
            "taskAchievement": criteria["task_achievement"],
            "coherenceCohesion": criteria["coherence_cohesion"],
            "lexicalResource": criteria["lexical_resource"],
            "grammaticalRange": criteria["grammatical_range"],
            "word_count": word_count,
            "wordCount": word_count,
            "band_8_rewrite": str(raw.get("band_8_rewrite") or raw.get("model_answer") or "").strip(),
            "model_answer": str(raw.get("model_answer") or raw.get("band_8_rewrite") or "").strip(),
        })
    else:
        result.update({
            "fluencyCoherence": criteria["fluency_coherence"],
            "lexicalResource": criteria["lexical_resource"],
            "grammaticalRange": criteria["grammatical_range"],
        })
    return result


def writing_criterion_keys(*, program: str = "IELTS", task_type: str = "task2") -> tuple[str, ...]:
    if str(program).upper() == "MULTILEVEL":
        from .writing_rubric import MULTILEVEL_CRITERIA

        return tuple(MULTILEVEL_CRITERIA)
    from .writing_rubric import IELTS_TASK1_CRITERIA, IELTS_TASK2_CRITERIA

    task = str(task_type or "").lower()
    if "1" in task and "2" not in task:
        return tuple(IELTS_TASK1_CRITERIA)
    return tuple(IELTS_TASK2_CRITERIA)


def _writing_task_aliases(program: str, task_type: str) -> tuple[tuple[str, ...], dict[str, str]]:
    """Return canonical scoring keys and display-key -> canonical-key mapping."""
    if str(program).upper() == "MULTILEVEL":
        from .writing_rubric import MULTILEVEL_CRITERIA

        return tuple(MULTILEVEL_CRITERIA), {key: key for key in MULTILEVEL_CRITERIA}
    from .writing_rubric import IELTS_CRITERIA_KEYS

    display_keys = writing_criterion_keys(program=program, task_type=task_type)
    mapping = dict(zip(display_keys, IELTS_CRITERIA_KEYS))
    return IELTS_CRITERIA_KEYS, mapping


def _apply_ielts_honesty_guardrails(
    parsed_criteria: dict[str, dict],
    *,
    task_type: str,
    word_count: int,
    topic_relevance: str,
    improvements: list[str],
) -> tuple[bool, int]:
    """Enforce IELTS minimum word-count & off-topic caps on Task Achievement/Response (IELTS only)."""
    is_task1 = "1" in str(task_type or "").lower() and "2" not in str(task_type or "").lower()
    min_words = 150 if is_task1 else 250
    capped = False
    ta = parsed_criteria.get("ta")
    if ta is None:
        return False, min_words

    rel = str(topic_relevance or "on_topic").strip().lower()
    if rel in {"off_topic", "memorized_or_irrelevant"} and float(ta["score"]) > 3.0:
        ta["score"] = 3.0
        note = "Capped for off-topic or memorized content."
        ta["justification"] = f"{ta['justification']} {note}".strip()
        capped = True

    if word_count > 0 and word_count < min_words:
        ratio = word_count / float(min_words)
        cap = 4.5 if ratio < 0.4 else (5.5 if ratio < 0.7 else (6.5 if ratio < 0.9 else 9.0))
        if float(ta["score"]) > cap:
            ta["score"] = cap
            note = f"Under-length penalty applied ({word_count}/{min_words} minimum words)."
            ta["justification"] = f"{ta['justification']} {note}".strip()
            tip = f"Write at least {min_words} words for IELTS Writing {'Task 1' if is_task1 else 'Task 2'} (submitted: {word_count} words)."
            if tip not in improvements:
                improvements.insert(0, tip)
            capped = True
    return capped, min_words


def normalize_writing_task(
    raw: dict,
    *,
    program: str = "IELTS",
    task_type: str = "task2",
    max_score: float = 9,
    word_count: int = 0,
    model: str = PRIMARY_MODEL,
) -> dict:
    """Validate and normalise one OpenRouter writing task response into structured feedback."""
    if not isinstance(raw, dict):
        raise ValueError("evaluation must be an object")
    from . import writing_rubric

    multilevel = str(program).upper() == "MULTILEVEL"
    scale_max = float(max_score) if multilevel else 9.0
    canonical_keys, display_map = _writing_task_aliases(program, task_type)
    parsed = writing_rubric.structured_feedback(raw, canonical_keys, maximum=scale_max)
    missing = [key for key in canonical_keys if key not in parsed["criteria"]]
    if missing:
        raise ValueError(f"missing criteria: {', '.join(missing)}")

    strengths = list(parsed["strengths"] or ["Addresses the task with relevant ideas."])[:3]
    improvements = list(parsed["improvements"] or ["Add specific examples to support each main point."])
    topic_relevance = str(raw.get("topic_relevance") or raw.get("topicRelevance") or "on_topic").strip()
    word_penalty_applied = False
    min_words = None
    if not multilevel:
        word_penalty_applied, min_words = _apply_ielts_honesty_guardrails(
            parsed["criteria"],
            task_type=task_type,
            word_count=word_count,
            topic_relevance=topic_relevance,
            improvements=improvements,
        )
    improvements = improvements[:4]

    flat = {key: parsed["criteria"][key]["score"] for key in canonical_keys}
    if multilevel:
        task_score = writing_rubric.multilevel_task_score(flat, scale_max)
    else:
        task_score = writing_rubric.ielts_task_band(flat, task_type)
    if task_score is None:
        raise ValueError("unable to score writing task")
    criteria_display = {
        display: {
            "score": parsed["criteria"][canonical]["score"],
            "justification": parsed["criteria"][canonical]["justification"],
        }
        for display, canonical in display_map.items()
    }
    summary = parsed["summary"] or f"Task score {task_score:.1f}."
    return {
        "program": "MULTILEVEL" if multilevel else "IELTS",
        "task_type": str(task_type or ""),
        "provider": "openrouter",
        "model": model,
        "criteria": criteria_display,
        "criteriaFeedback": criteria_display,
        "criteria_scores": {display: item["score"] for display, item in criteria_display.items()},
        "task_score": task_score,
        "taskScore": task_score,
        "strengths": strengths,
        "improvements": improvements,
        "improvement_tips": improvements,
        "corrections": parsed["corrections"],
        "sentenceCorrections": parsed["sentenceCorrections"],
        "upgradedVocabulary": parsed["upgradedVocabulary"],
        "vocabularyUpgrades": parsed["upgradedVocabulary"],
        "summary": summary,
        "topic_relevance": topic_relevance,
        "word_count": word_count,
        "wordCount": word_count,
        "minWordCount": min_words,
        "wordCountPenaltyApplied": word_penalty_applied,
        "available": True,
    }


def evaluate_writing_task(
    *,
    program: str = "IELTS",
    task_type: str = "task2",
    max_score: float = 9,
    text: str,
    prompt: str = "",
    word_count: int = 0,
    models: list[str] | None = None,
    transport=None,
) -> dict:
    """Evaluate one IELTS or Multilevel writing task with structured OpenRouter output."""
    multilevel = str(program).upper() == "MULTILEVEL"
    scale_max = float(max_score) if multilevel else 9.0
    system = writing_system_prompt(task_type, program=program, max_score=scale_max)
    task_label = task_type or ("writing task" if multilevel else "task2")
    user = (
        f"Program: {'Multilevel (CEFR)' if multilevel else 'IELTS'}\n"
        f"Task: {task_label}\n"
        f"Task maximum: {scale_max:g}\n"
        f"Task Prompt: {prompt or 'Writing response'}\n"
        f"Word Count: {word_count or len(str(text).split())}\n\n"
        f"Candidate Response:\n{text}"
    )
    messages = [{"role": "system", "content": system}, {"role": "user", "content": user}]
    outcome = chat_json(
        messages,
        models=models,
        max_tokens=2200,
        title="BestWay Writing Evaluator",
        transport=transport,
        validator=lambda raw: normalize_writing_task(
            raw,
            program=program,
            task_type=task_type,
            max_score=scale_max,
            word_count=word_count or len(str(text).split()),
            model="pending",
        ),
    )
    result = outcome["result"]
    result["provider"] = outcome["provider"]
    result["model"] = outcome["model"]
    return result


def evaluate_ielts_response(
    *,
    skill: str,
    text: str,
    prompt: str = "",
    task_type: str = "task2",
    word_count: int = 0,
    models: list[str] | None = None,
    transport=None,
) -> dict:
    """Evaluate Writing (Task 1/2) or Speaking (Parts 1-3) with strict JSON."""
    normalized_skill = "speaking" if str(skill).lower() == "speaking" else "writing"
    system = speaking_system_prompt() if normalized_skill == "speaking" else writing_system_prompt(task_type)
    task_label = "Speaking Parts 1-3" if normalized_skill == "speaking" else f"Writing {str(task_type).upper()}"
    user = (
        f"Task Type: IELTS {task_label}\n"
        f"Task Prompt: {prompt or 'IELTS ' + normalized_skill.title() + ' response'}\n"
        f"Word Count: {word_count or len(str(text).split())}\n\n"
        f"Candidate Response:\n{text}"
    )
    messages = [{"role": "system", "content": system}, {"role": "user", "content": user}]
    outcome = chat_json(
        messages,
        models=models,
        max_tokens=1800 if normalized_skill == "writing" else 1500,
        title="BestWay Writing Evaluator" if normalized_skill == "writing" else "BestWay Speaking Evaluator",
        transport=transport,
        validator=lambda raw: normalize_ielts_result(
            raw,
            skill=normalized_skill,
            word_count=word_count or len(str(text).split()),
            model="pending",
        ),
    )
    result = outcome["result"]
    result["provider"] = outcome["provider"]
    result["model"] = outcome["model"]
    return result


def _speaking_part_specs(parts: list[dict]) -> list[dict]:
    specs = []
    for index, part in enumerate(parts):
        if not isinstance(part, dict):
            continue
        identifier = str(part.get("id") or part.get("partId") or index + 1)
        maximum = part.get("max", part.get("maxScore", 9))
        responses = part.get("responses") if isinstance(part.get("responses"), list) else []
        specs.append(
            {
                "id": identifier,
                "max": maximum,
                "task": part.get("task") or "",
                "context": part.get("context") or "",
                "responses": [
                    {
                        "questionId": str(response.get("questionId") or response.get("id") or f"q{qi}"),
                        "prompt": response.get("prompt") or "",
                        "partNumber": response.get("partNumber"),
                        "transcript": response.get("transcript") or "",
                    }
                    for qi, response in enumerate(responses)
                    if isinstance(response, dict)
                ],
            }
        )
    return specs


def _speaking_validator(program: str, specs: list[dict]):
    from . import speaking_rubric

    compact = [{"id": spec["id"], "max": spec["max"]} for spec in specs]

    def validate(raw):
        return speaking_rubric.normalize_provider_speaking(
            raw,
            program=program,
            part_specs=compact,
            model="pending",
        )

    return validate


def evaluate_speaking_text(
    *,
    program: str = "IELTS",
    parts: list[dict] | None = None,
    text: str | None = None,
    prompt: str = "",
    task_type: str = "speaking",
    models: list[str] | None = None,
    transport=None,
) -> dict:
    """Grade a Speaking submission from transcripts via the OpenRouter free text chain."""
    normalized_program = "MULTILEVEL" if str(program).upper() == "MULTILEVEL" else "IELTS"
    if not parts:
        maximum = 9 if normalized_program == "IELTS" else 5
        parts = [
            {
                "id": "speaking" if normalized_program == "IELTS" else "1.1",
                "max": maximum,
                "task": prompt or "Speaking response",
                "context": "",
                "responses": [
                    {
                        "questionId": "speaking",
                        "prompt": prompt or "",
                        "partNumber": 1,
                        "transcript": str(text or ""),
                    }
                ],
            }
        ]
    specs = _speaking_part_specs(parts)
    system = speaking_system_prompt(normalized_program)
    user_payload = {
        "program": normalized_program,
        "parts": specs,
    }
    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False, separators=(",", ":"))},
    ]
    outcome = chat_json(
        messages,
        models=models,
        max_tokens=2400,
        title="BestWay Speaking Evaluator",
        transport=transport,
        validator=_speaking_validator(normalized_program, specs),
    )
    result = outcome["result"]
    result["provider"] = outcome["provider"]
    result["model"] = outcome["model"]
    return result


def evaluate_speaking_audio(
    *,
    program: str = "IELTS",
    parts: list[dict] | None = None,
    audio_items: list[dict] | None = None,
    prompt: str = "",
    models: list[str] | None = None,
    transport=None,
) -> dict:
    """Grade Speaking directly from audio using free OpenRouter audio-input models."""
    normalized_program = "MULTILEVEL" if str(program).upper() == "MULTILEVEL" else "IELTS"
    chain = list(models) if models is not None else free_audio_models()
    if not chain:
        raise OpenRouterUnavailable("no_free_audio_model")
    parts = parts or []
    specs = _speaking_part_specs(parts)
    if not specs:
        specs = [
            {
                "id": "speaking" if normalized_program == "IELTS" else "1.1",
                "max": 9 if normalized_program == "IELTS" else 5,
                "task": prompt or "Speaking response",
                "responses": [],
            }
        ]
    system = speaking_system_prompt(normalized_program)
    user_payload = {
        "program": normalized_program,
        "parts": specs,
        "instruction": "Listen to the attached audio responses and return the structured JSON with transcript per question and rubric criteria.",
    }
    content: list[dict] = [
        {"type": "text", "text": json.dumps(user_payload, ensure_ascii=False, separators=(",", ":"))}
    ]
    for index, item in enumerate(audio_items or []):
        if not isinstance(item, dict) or not item.get("data"):
            continue
        label = str(item.get("label") or item.get("questionId") or f"Audio {index + 1}")
        content.append({"type": "text", "text": f"Audio response {index + 1}: {label}"})
        content.append(
            {
                "type": "input_audio",
                "input_audio": {
                    "data": str(item["data"]),
                    "format": str(item.get("format") or "webm"),
                },
            }
        )
    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": content},
    ]
    outcome = chat_json(
        messages,
        models=chain,
        max_tokens=2600,
        title="BestWay Speaking Evaluator",
        transport=transport,
        validator=_speaking_validator(normalized_program, specs),
        continue_on_client_error=True,
    )
    result = outcome["result"]
    result["provider"] = outcome["provider"]
    result["model"] = outcome["model"]
    return result
