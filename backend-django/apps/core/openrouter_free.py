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


def free_models() -> list[str]:
    """The ordered OpenRouter free-model chain."""
    configured = _parse_models(os.environ.get("OPENROUTER_FREE_MODELS"))
    return configured or list(DEFAULT_FREE_MODELS)


def openrouter_url() -> str:
    base = (os.environ.get("OPENROUTER_BASE_URL") or DEFAULT_BASE_URL).strip().rstrip("/")
    if base.endswith("/chat/completions"):
        return base
    return f"{base}/chat/completions"


def openrouter_headers(key: str, title: str = "BestWay AI Evaluator") -> dict[str, str]:
    return {
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        "HTTP-Referer": "https://bestwayec.uz",
        "X-Title": title,
    }


def _post_json(url: str, payload: dict, headers: dict, timeout: float = 8.0) -> dict:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = Request(url, data=body, headers={"User-Agent": "BestWayAI/1.0", **headers}, method="POST")
    with urlopen(req, timeout=timeout) as response:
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
            if _is_retryable(error) or (status in TRANSIENT_HTTP_STATUSES or status >= 500):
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
    for name in names:
        if name in raw:
            value = raw[name]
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
    items = raw.get("corrections")
    if not isinstance(items, list):
        items = raw.get("mistakes_and_fixes")
    if not isinstance(items, list):
        items = raw.get("specific_corrections")
    if not isinstance(items, list):
        return []
    cleaned: list[dict[str, str]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        original = str(item.get("original") or item.get("mistake") or "").strip()
        corrected = str(item.get("corrected") or item.get("fix") or item.get("correction") or "").strip()
        explanation = str(item.get("explanation") or item.get("reason") or "").strip()
        if original and corrected:
            cleaned.append({"original": original, "corrected": corrected, "explanation": explanation})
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
    for key in ("improvement_tips", "tips", "recommended_practice", "next_actions"):
        tips = _string_list(raw.get(key))
        if tips:
            return tips
    return weaknesses[:4]


def writing_system_prompt(task_type: str = "task2") -> str:
    task_label = "Task 1" if "1" in str(task_type).lower() else "Task 2"
    return (
        "You are a certified senior IELTS Writing Examiner. Evaluate the student's IELTS Writing "
        f"{task_label} response strictly with the four official IELTS band descriptors (0.0 to 9.0 in 0.5 increments): "
        "task_achievement (Task Achievement / Task Response), coherence_cohesion (Coherence and Cohesion), "
        "lexical_resource (Lexical Resource), grammatical_range (Grammatical Range and Accuracy). "
        "Return ONLY a valid JSON object with keys: task_achievement (number), coherence_cohesion (number), "
        "lexical_resource (number), grammatical_range (number), strengths (array of strings), "
        "weaknesses (array of strings), corrections (array of {original, corrected, explanation}), "
        "improvement_tips (array of strings), vocabulary_upgrades (array of {original, alternative, explanation}), "
        "model_answer (string). Scores must be half-band increments between 0 and 9."
    )


def speaking_system_prompt() -> str:
    return (
        "You are a certified senior IELTS Speaking Examiner. Evaluate the candidate's IELTS Speaking response "
        "(Parts 1-3) strictly with the four official IELTS band descriptors (0.0 to 9.0 in 0.5 increments): "
        "fluency_coherence (Fluency and Coherence), lexical_resource (Lexical Resource), "
        "grammatical_range (Grammatical Range and Accuracy), pronunciation (Pronunciation). "
        "Return ONLY a valid JSON object with keys: fluency_coherence (number), lexical_resource (number), "
        "grammatical_range (number), pronunciation (number), strengths (array of strings), "
        "weaknesses (array of strings), corrections (array of {original, corrected, explanation}), "
        "improvement_tips (array of strings). Scores must be half-band increments between 0 and 9. "
        "Base every comment on the supplied response and never invent content that was not spoken."
    )


def normalize_ielts_result(raw: dict, *, skill: str, word_count: int = 0, model: str = PRIMARY_MODEL) -> dict:
    if not isinstance(raw, dict):
        raise ValueError("evaluation must be an object")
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
    feedback = str(raw.get("feedback") or raw.get("summary") or "").strip()
    if not feedback:
        feedback = f"Overall Band {overall:.1f}. " + (
            f"Strengths: {'; '.join(strengths[:2])}." if strengths else "Focus on the weakest criteria and specific corrections."
        )
    result = {
        "available": True,
        "provider": "openrouter",
        "model": model,
        "skill": normalized_skill,
        "overall_band": overall,
        "overallBand": overall,
        "criteria": criteria,
        "criteriaScores": criteria,
        "strengths": strengths or ["Clear response with relevant ideas."],
        "weaknesses": weaknesses,
        "corrections": corrections,
        "mistakes_and_fixes": corrections,
        "improvement_tips": tips,
        "improvementTips": tips,
        "vocabulary_upgrades": vocabulary,
        "vocabularyUpgrades": vocabulary,
        "feedback": feedback,
        "summary": feedback,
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
