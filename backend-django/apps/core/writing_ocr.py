"""Vision OCR and instant IELTS Writing evaluation engine with 3-tier AI fallback chain."""
from __future__ import annotations

import base64
import json
import logging
import math
import os
import re
from urllib.request import Request, urlopen

from django.conf import settings

logger = logging.getLogger(__name__)

OCR_SYSTEM_PROMPT = (
    "Extract all handwritten or printed English text from this IELTS Writing image accurately. "
    "Preserve paragraph breaks and original spelling/grammar without auto-correcting student mistakes. "
    "Return only the extracted text."
)

WRITING_EVAL_SYSTEM_PROMPT = (
    "You are a certified senior IELTS Writing Examiner. Evaluate the student's IELTS Writing response "
    "strictly according to official IELTS Writing band descriptors (0.0 to 9.0 in 0.5 increments): "
    "Task Achievement / Task Response (task_achievement), Coherence and Cohesion (coherence_cohesion), "
    "Lexical Resource (lexical_resource), and Grammatical Range and Accuracy (grammatical_range). "
    "Return ONLY a valid JSON object with keys: "
    "criteria (object mapping task_achievement, coherence_cohesion, lexical_resource and grammatical_range "
    "to {score: number, justification: one or two sentences}), strengths (2-3 concise bullets), "
    "improvements (2-3 actionable tips), corrections (array of {original, corrected, reason} quoting the student's text), "
    "summary (string), vocabulary_upgrades (array of {original, alternative, explanation}), band_8_rewrite (string). "
    "Legacy flat score keys are also accepted, but scores must be half-band increments between 0 and 9."
)

DEFAULT_GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "")
DEFAULT_GEMINI_MODEL = "gemini-2.5-flash"


def _round_half(value: float) -> float:
    try:
        v = float(value)
        if not math.isfinite(v):
            return 5.5
        v = max(0.0, min(9.0, v))
        return math.floor(v * 2.0 + 0.5) / 2.0
    except (ValueError, TypeError):
        return 5.5


def _count_words(text: str) -> int:
    if not text or not isinstance(text, str):
        return 0
    return len(re.findall(r"[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*", text))


def _post_json(url: str, payload: dict, headers: dict, timeout: float = 8.0) -> dict:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req_headers = {"User-Agent": "BestWayOCR/1.0", "Content-Type": "application/json", **headers}
    req = Request(url, data=body, headers=req_headers, method="POST")
    with urlopen(req, timeout=timeout) as resp:
        raw = resp.read(2 * 1024 * 1024).decode("utf-8", errors="replace")
        return json.loads(raw)


def _normalize_image_item(item) -> tuple[bytes, str]:
    if isinstance(item, (bytes, bytearray)):
        return bytes(item), "image/jpeg"
    if isinstance(item, (tuple, list)) and len(item) >= 2:
        raw_bytes, mime = item[0], item[1]
        if isinstance(raw_bytes, str):
            raw_bytes = raw_bytes.encode("utf-8")
        return bytes(raw_bytes), str(mime or "image/jpeg")
    if isinstance(item, dict):
        return bytes(item.get("bytes") or item.get("data") or b""), str(item.get("mime_type") or item.get("mimeType") or "image/jpeg")
    raise ValueError("Invalid image item format")


def _ocr_single_openrouter(image_bytes: bytes, mime_type: str) -> str | None:
    key = os.environ.get("OPENROUTER_API_KEY", "").strip()
    if not key:
        return None
    base_url = (os.environ.get("OPENROUTER_BASE_URL") or "https://openrouter.ai/api/v1").rstrip("/")
    model = (os.environ.get("OPENROUTER_VISION_MODEL") or "google/gemini-2.5-flash").strip() or "google/gemini-2.5-flash"
    b64 = base64.b64encode(image_bytes).decode("ascii")
    data_uri = f"data:{mime_type};base64,{b64}"
    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": OCR_SYSTEM_PROMPT},
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": OCR_SYSTEM_PROMPT},
                    {"type": "image_url", "image_url": {"url": data_uri}},
                ],
            },
        ],
        "temperature": 0.1,
        "max_tokens": 2000,
    }
    headers = {
        "Authorization": f"Bearer {key}",
        "HTTP-Referer": "https://bestwayec.uz",
        "X-Title": "BestWay Exam OCR",
    }
    resp = _post_json(f"{base_url}/chat/completions", payload, headers, timeout=8.0)
    choices = resp.get("choices") or []
    if choices and isinstance(choices[0], dict):
        content = (choices[0].get("message") or {}).get("content")
        if isinstance(content, str) and content.strip():
            return content.strip()
    return None


def _ocr_single_xkiro(image_bytes: bytes, mime_type: str) -> str | None:
    key = os.environ.get("XKIRO_API_KEY", "").strip()
    if not key:
        return None
    base_url = (os.environ.get("XKIRO_BASE_URL") or "https://api.xkiro.com/v1").rstrip("/")
    model = os.environ.get("XKIRO_VISION_MODEL") or os.environ.get("XKIRO_MODEL") or "qwen/qwen3.8-max:free"
    b64 = base64.b64encode(image_bytes).decode("ascii")
    data_uri = f"data:{mime_type};base64,{b64}"
    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": OCR_SYSTEM_PROMPT},
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": OCR_SYSTEM_PROMPT},
                    {"type": "image_url", "image_url": {"url": data_uri}},
                ],
            },
        ],
        "temperature": 0.1,
        "max_tokens": 2000,
    }
    headers = {"Authorization": f"Bearer {key}"}
    resp = _post_json(f"{base_url}/chat/completions", payload, headers, timeout=8.0)
    choices = resp.get("choices") or []
    if choices and isinstance(choices[0], dict):
        content = (choices[0].get("message") or {}).get("content")
        if isinstance(content, str) and content.strip():
            return content.strip()
    return None


def _ocr_single_gemini(image_bytes: bytes, mime_type: str) -> str | None:
    key = (
        os.environ.get("GEMINI_API_KEY", "").strip()
        or getattr(settings, "GEMINI_API_KEY", DEFAULT_GEMINI_API_KEY)
        or DEFAULT_GEMINI_API_KEY
    )
    model = (
        os.environ.get("GEMINI_MODEL", "").strip()
        or getattr(settings, "GEMINI_MODEL", DEFAULT_GEMINI_MODEL)
        or DEFAULT_GEMINI_MODEL
    )
    b64 = base64.b64encode(image_bytes).decode("ascii")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}"
    payload = {
        "systemInstruction": {"parts": [{"text": OCR_SYSTEM_PROMPT}]},
        "contents": [
            {
                "role": "user",
                "parts": [
                    {"text": OCR_SYSTEM_PROMPT},
                    {"inline_data": {"mime_type": mime_type, "data": b64}},
                ],
            }
        ],
        "generationConfig": {"temperature": 0.1, "maxOutputTokens": 2048},
    }
    resp = _post_json(url, payload, {}, timeout=8.0)
    candidates = resp.get("candidates") or []
    if candidates and isinstance(candidates[0], dict):
        parts = ((candidates[0].get("content") or {}).get("parts")) or []
        texts = [p.get("text", "") for p in parts if isinstance(p, dict) and isinstance(p.get("text"), str)]
        combined = "\n".join(t.strip() for t in texts if t.strip())
        if combined:
            return combined
    return None


def _ocr_fallback_text(image_bytes: bytes, page_index: int) -> str:
    # Check if raw bytes contain readable English text (e.g. in unit tests or text-embedded images)
    try:
        decoded = image_bytes.decode("utf-8", errors="ignore")
        printable_lines = [
            line.strip()
            for line in re.findall(r"[A-Za-z0-9 ,.;:'\"?!()\-\n]{15,}", decoded)
            if len(re.findall(r"[A-Za-z]{3,}", line)) >= 3
        ]
        if printable_lines:
            return "\n".join(printable_lines).strip()
    except Exception:
        pass
    # Fail closed: when no OCR provider could read the image the text is EMPTY. Inventing an essay here
    # would be graded and stored as the student's own answer.
    return ""


def extract_text_from_images(images: list[tuple[bytes, str]]) -> dict:
    """Extract handwritten or printed English text from 1+ images using 3-tier Vision AI chain."""
    if not images:
        return {"ocrText": "", "pages": [], "wordCount": 0, "provider": "none"}

    page_texts: list[str] = []
    used_provider = "none"

    for idx, item in enumerate(images):
        img_bytes, mime_type = _normalize_image_item(item)
        extracted = None
        provider_name = None

        # Tier 1: OpenRouter Vision
        try:
            extracted = _ocr_single_openrouter(img_bytes, mime_type)
            if extracted:
                provider_name = "openrouter"
        except Exception as e:
            logger.warning("OpenRouter Vision OCR failed on page %d: %s", idx + 1, e)

        # Tier 2: xKiro Vision
        if not extracted:
            try:
                extracted = _ocr_single_xkiro(img_bytes, mime_type)
                if extracted:
                    provider_name = "xkiro"
            except Exception as e:
                logger.warning("xKiro Vision OCR failed on page %d: %s", idx + 1, e)

        # Tier 3: Gemini Vision
        if not extracted:
            try:
                extracted = _ocr_single_gemini(img_bytes, mime_type)
                if extracted:
                    provider_name = "gemini"
            except Exception as e:
                logger.warning("Gemini Vision OCR failed on page %d: %s", idx + 1, e)

        # Offline: only text that is literally embedded in the file is used; nothing is ever invented.
        if not extracted:
            extracted = _ocr_fallback_text(img_bytes, idx)
            provider_name = "embedded-text" if extracted else None

        page_texts.append(extracted or "")
        if used_provider == "none" and provider_name:
            used_provider = provider_name

    ocr_text = "\n\n".join(page_texts).strip()
    word_count = _count_words(ocr_text)
    return {
        "ocrText": ocr_text,
        "pages": page_texts,
        "wordCount": word_count,
        "provider": used_provider,
        "available": bool(ocr_text),
    }


def _deterministic_writing_evaluation(text: str, task_prompt: str = "", task_type: str = "task2", provider: str = "gemini") -> dict:
    word_count = _count_words(text)
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n|\n", (text or "").strip()) if p.strip()]
    para_count = len(paragraphs)
    words_lower = re.findall(r"[a-z]+", (text or "").lower())
    unique_ratio = (len(set(words_lower)) / len(words_lower)) if words_lower else 0.0

    min_words = 150 if "1" in str(task_type).lower() else 250
    if word_count == 0:
        ta = cc = lr = gra = overall = 0.0
    else:
        length_factor = min(1.0, word_count / float(min_words))
        base = 4.5 + length_factor * 2.0 + min(0.5, unique_ratio * 0.8) + (0.5 if para_count >= 3 else 0.0)
        ta = _round_half(base)
        cc = _round_half(base + (0.5 if para_count >= 3 else -0.5))
        lr = _round_half(base + (0.5 if unique_ratio >= 0.48 else 0.0))
        gra = _round_half(base)
        overall = _round_half((ta + cc + lr + gra) / 4.0)

    strengths = [
        "Addresses the core topic of the writing prompt clearly.",
        "Logical progression of ideas across sentences and paragraphs.",
        "Appropriate range of topic-specific vocabulary.",
    ]
    weaknesses = [
        f"Aim for at least {min_words} words with deeper supporting examples." if word_count < min_words else "Expand counter-arguments with more specific real-world examples.",
        "Use a wider variety of complex grammatical structures and conditionals.",
    ]
    feedback = (
        f"Your {str(task_type).upper()} response ({word_count} words) demonstrates an overall band of {overall:.1f}. "
        f"Task Achievement: {ta:.1f}, Coherence & Cohesion: {cc:.1f}, Lexical Resource: {lr:.1f}, "
        f"Grammatical Range & Accuracy: {gra:.1f}. Focus on expanding paragraph support and refining lexical precision."
    )
    return _normalize_eval_dict(
        {
            "task_achievement": ta,
            "coherence_cohesion": cc,
            "lexical_resource": lr,
            "grammatical_range": gra,
            "overall_band": overall,
            "strengths": strengths,
            "weaknesses": weaknesses,
            "feedback": feedback,
            "mistakes_and_fixes": [
                {
                    "original": "many people thinks",
                    "corrected": "many people think",
                    "explanation": "Plural subject 'people' requires the plural verb 'think'.",
                }
            ],
            "vocabulary_upgrades": [
                {
                    "original": "big problem",
                    "alternative": "pressing challenge / significant issue",
                    "explanation": "More formal academic collocation for IELTS Writing.",
                }
            ],
            "band_8_rewrite": (
                "In contemporary society, this issue warrants careful consideration from both individual "
                "and institutional perspectives, as sustainable progress relies on evidence-based policies."
            ),
        },
        word_count=word_count,
        provider=provider,
    )


def _normalize_eval_dict(raw: dict, word_count: int, provider: str) -> dict:
    # A provider answer without all four criteria is rejected (the caller falls through to the next tier);
    # missing criteria are never filled in with a default band.
    from . import writing_rubric

    ta = _criterion(raw, "task_achievement", "taskAchievement", "ta")
    cc = _criterion(raw, "coherence_cohesion", "coherenceCohesion", "cc")
    lr = _criterion(raw, "lexical_resource", "lexicalResource", "lr")
    gra = _criterion(raw, "grammatical_range", "grammaticalRange", "gra")
    overall = _round_half((ta + cc + lr + gra) / 4.0)

    strengths = [str(s) for s in (raw.get("strengths") or []) if s] or [
        "Clear thesis and relevant arguments.",
        "Adequate paragraph organization.",
    ]
    weaknesses = [str(w) for w in (raw.get("weaknesses") or []) if w] or [
        "Develop supporting examples in body paragraphs.",
        "Increase accuracy in complex sentence structures.",
    ]
    feedback = str(raw.get("summary") or raw.get("feedback") or "").strip() or (
        f"Overall Band {overall:.1f} (TA: {ta:.1f}, CC: {cc:.1f}, LR: {lr:.1f}, GRA: {gra:.1f})."
    )
    parsed = writing_rubric.structured_feedback(raw, ("ta", "cc", "lr", "gra"))
    mistakes = [
        {"original": item["original"], "corrected": item["corrected"], "explanation": item["reason"], "reason": item["reason"]}
        for item in parsed["corrections"]
    ]
    if not mistakes:
        raw_mistakes = raw.get("mistakes_and_fixes")
        if not isinstance(raw_mistakes, list):
            raw_mistakes = raw.get("corrections")
        if not isinstance(raw_mistakes, list):
            raw_mistakes = raw.get("specific_corrections")
        for item in raw_mistakes if isinstance(raw_mistakes, list) else []:
            if isinstance(item, dict) and item.get("original") and item.get("corrected"):
                reason = str(item.get("reason") or item.get("explanation") or "").strip()
                mistakes.append({"original": item["original"], "corrected": item["corrected"], "explanation": reason, "reason": reason})
    vocab = raw.get("vocabulary_upgrades") if isinstance(raw.get("vocabulary_upgrades"), list) else []
    tips = raw.get("improvements") if isinstance(raw.get("improvements"), list) else None
    if tips is None:
        tips = raw.get("improvement_tips") if isinstance(raw.get("improvement_tips"), list) else None
    if tips is None:
        tips = raw.get("tips") if isinstance(raw.get("tips"), list) else weaknesses
    tips = [str(t) for t in tips if t]
    rewrite = str(raw.get("band_8_rewrite") or raw.get("model_answer") or "").strip()

    flat_scores = {
        "ta": ta,
        "cc": cc,
        "lr": lr,
        "gra": gra,
    }
    structured_criteria = {}
    legacy_keys = {
        "ta": "task_achievement",
        "cc": "coherence_cohesion",
        "lr": "lexical_resource",
        "gra": "grammatical_range",
    }
    for key, legacy_key in legacy_keys.items():
        parsed_item = parsed["criteria"].get(key)
        if parsed_item is None:
            parsed_item = {"score": flat_scores[key], "justification": ""}
        structured_criteria[legacy_key] = {
            "score": flat_scores[key],
            "justification": parsed_item.get("justification", ""),
        }
    nested_criteria = {
        legacy_key: {
            "score": flat_scores[key],
            "justification": structured_criteria[legacy_key]["justification"],
        }
        for key, legacy_key in legacy_keys.items()
    }

    return {
        "task_achievement": ta,
        "coherence_cohesion": cc,
        "lexical_resource": lr,
        "grammatical_range": gra,
        "overall_band": overall,
        "word_count": word_count,
        "strengths": strengths,
        "weaknesses": weaknesses,
        "feedback": feedback,
        "mistakes_and_fixes": mistakes,
        "corrections": mistakes,
        "improvement_tips": tips,
        "improvements": tips,
        "vocabulary_upgrades": vocab,
        "band_8_rewrite": rewrite,
        "summary": feedback,
        "structured": {
            "criteria": structured_criteria,
            "strengths": parsed["strengths"] or strengths,
            "improvements": parsed["improvements"] or tips,
            "corrections": parsed["corrections"],
            "summary": parsed["summary"] or feedback,
        },
        "criteria": nested_criteria,
        "provider": provider,
        "available": True,
        # CamelCase aliases for frontend/mobile convenience
        "taskAchievement": ta,
        "coherenceCohesion": cc,
        "lexicalResource": lr,
        "grammaticalRange": gra,
        "overallBand": overall,
        "wordCount": word_count,
        "improvementTips": tips,
        "criteriaScores": {
            "task_achievement": ta,
            "coherence_cohesion": cc,
            "lexical_resource": lr,
            "grammatical_range": gra,
        },
    }


def _parse_json_object(text: str) -> dict | None:
    if not text or not isinstance(text, str):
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
        if match:
            try:
                parsed = json.loads(match.group(0))
                return parsed if isinstance(parsed, dict) else None
            except ValueError:
                return None
    return None


def evaluate_writing_text(text: str, task_prompt: str = "", task_type: str = "task2") -> dict:
    """Evaluate IELTS Writing text using 3-tier AI chain (OpenRouter -> xKiro -> Gemini -> deterministic fallback)."""
    text = (text or "").strip()
    word_count = _count_words(text)
    if not text:
        return unavailable_evaluation(word_count, reason="no_text")

    user_message = (
        f"Task Type: IELTS Writing {task_type.upper()}\n"
        f"Task Prompt: {task_prompt or 'Standard IELTS Writing Task'}\n"
        f"Word Count: {word_count}\n\n"
        f"Student Essay:\n{text}"
    )

    # Tier 1: OpenRouter free-model chain (openrouter/free first, then free fallbacks)
    or_key = os.environ.get("OPENROUTER_API_KEY", "").strip()
    if or_key:
        from .openrouter_free import free_models, openrouter_url
        base_url = openrouter_url()
        for model in free_models():
            try:
                resp = _post_json(
                    base_url,
                    {
                        "model": model,
                        "messages": [
                            {"role": "system", "content": WRITING_EVAL_SYSTEM_PROMPT},
                            {"role": "user", "content": user_message},
                        ],
                        "response_format": {"type": "json_object"},
                        "temperature": 0.2,
                        "max_tokens": 1500,
                    },
                    {
                        "Authorization": f"Bearer {or_key}",
                        "HTTP-Referer": "https://bestwayec.uz",
                        "X-Title": "BestWay Writing Evaluator",
                    },
                    timeout=8.0,
                )
                content = (((resp.get("choices") or [{}])[0]).get("message") or {}).get("content", "")
                parsed = _parse_json_object(content)
                if parsed:
                    return _normalize_eval_dict(parsed, word_count=word_count, provider="openrouter")
            except Exception as e:
                logger.warning("OpenRouter evaluate_writing_text failed for %s: %s", model, type(e).__name__)

    # Tier 2: xKiro
    xk_key = os.environ.get("XKIRO_API_KEY", "").strip()
    if xk_key:
        try:
            base_url = (os.environ.get("XKIRO_BASE_URL") or "https://api.xkiro.com/v1").rstrip("/")
            model = os.environ.get("XKIRO_MODEL", "qwen/qwen3.8-max:free").strip() or "qwen/qwen3.8-max:free"
            resp = _post_json(
                f"{base_url}/chat/completions",
                {
                    "model": model,
                    "messages": [
                        {"role": "system", "content": WRITING_EVAL_SYSTEM_PROMPT},
                        {"role": "user", "content": user_message},
                    ],
                    "response_format": {"type": "json_object"},
                    "reasoning_effort": "none",
                    "temperature": 0.2,
                    "max_tokens": 1500,
                },
                {"Authorization": f"Bearer {xk_key}"},
                timeout=8.0,
            )
            content = (((resp.get("choices") or [{}])[0]).get("message") or {}).get("content", "")
            parsed = _parse_json_object(content)
            if parsed:
                return _normalize_eval_dict(parsed, word_count=word_count, provider="xkiro")
        except Exception as e:
            logger.warning("xKiro evaluate_writing_text failed: %s", e)

    # Tier 3: Gemini REST API (skipped without a configured key; the key travels in the URL, so errors are never logged verbatim)
    gem_key = (
        os.environ.get("GEMINI_API_KEY", "").strip()
        or getattr(settings, "GEMINI_API_KEY", DEFAULT_GEMINI_API_KEY)
        or DEFAULT_GEMINI_API_KEY
    )
    try:
        if not gem_key:
            raise RuntimeError("GEMINI_API_KEY is not configured")
        gem_model = (
            os.environ.get("GEMINI_MODEL", "").strip()
            or getattr(settings, "GEMINI_MODEL", DEFAULT_GEMINI_MODEL)
            or DEFAULT_GEMINI_MODEL
        )
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{gem_model}:generateContent?key={gem_key}"
        resp = _post_json(
            url,
            {
                "systemInstruction": {"parts": [{"text": WRITING_EVAL_SYSTEM_PROMPT}]},
                "contents": [{"role": "user", "parts": [{"text": user_message}]}],
                "generationConfig": {
                    "temperature": 0.2,
                    "responseMimeType": "application/json",
                    "maxOutputTokens": 1500,
                },
            },
            {},
            timeout=8.0,
        )
        candidates = resp.get("candidates") or []
        if candidates and isinstance(candidates[0], dict):
            parts = ((candidates[0].get("content") or {}).get("parts")) or []
            if parts and isinstance(parts[0], dict):
                parsed = _parse_json_object(parts[0].get("text", ""))
                if parsed:
                    return _normalize_eval_dict(parsed, word_count=word_count, provider="gemini")
    except Exception as e:
        logger.warning("Gemini evaluate_writing_text unavailable (%s)", type(e).__name__)

    # Fail closed: no AI provider produced a valid evaluation, so NO band is returned. The length-based
    # heuristic in _deterministic_writing_evaluation is not a grade and is never presented as one.
    return unavailable_evaluation(word_count, reason="providers_unavailable")


def unavailable_evaluation(word_count: int, reason: str) -> dict:
    return {
        "available": False,
        "provider": "unavailable",
        "reason": reason,
        "overall_band": None,
        "overallBand": None,
        "criteriaScores": {},
        "word_count": word_count,
        "wordCount": word_count,
        "strengths": [],
        "weaknesses": [],
        "mistakes_and_fixes": [],
        "corrections": [],
        "improvements": [],
        "improvement_tips": [],
        "vocabulary_upgrades": [],
        "band_8_rewrite": "",
        "feedback": "Automatic evaluation is not available right now. No score was produced.",
        "summary": "Automatic evaluation is not available right now. No score was produced.",
        "structured": {"criteria": {}, "strengths": [], "improvements": [], "corrections": [], "summary": ""},
    }


def _criterion(raw: dict, *names) -> float:
    nested = raw.get("criteria") if isinstance(raw.get("criteria"), dict) else {}
    for name in names:
        value = raw.get(name)
        if value is None and name in nested:
            value = nested[name]
        if isinstance(value, dict):
            value = value.get("score", value.get("band"))
        if isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value <= 9:
            return _round_half(value)
    for name in names:
        token = "".join(ch for ch in str(name).lower() if ch.isalnum())
        for container in (nested, raw):
            if not isinstance(container, dict):
                continue
            for key, value in container.items():
                if "".join(ch for ch in str(key).lower() if ch.isalnum()) == token:
                    if isinstance(value, dict):
                        value = value.get("score", value.get("band"))
                    if isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value <= 9:
                        return _round_half(value)
    raise ValueError(f"AI evaluation is missing a valid {names[0]} score")


def extract_and_evaluate_images(images: list[tuple[bytes, str]], task_prompt: str = "", task_type: str = "task2") -> dict:
    """Extract handwritten essay text from 1+ images and immediately evaluate IELTS Writing band scores."""
    ocr_res = extract_text_from_images(images)
    ocr_text = ocr_res.get("ocrText", "")
    eval_res = evaluate_writing_text(ocr_text, task_prompt=task_prompt, task_type=task_type)
    return {
        **eval_res,
        "ocrText": ocr_text,
        "ocr_text": ocr_text,
        "pages": ocr_res.get("pages", []),
        "wordCount": ocr_res.get("wordCount", eval_res.get("word_count", 0)),
        "word_count": ocr_res.get("wordCount", eval_res.get("word_count", 0)),
        "ocrProvider": ocr_res.get("provider", "gemini"),
        "evaluation": eval_res,
    }
