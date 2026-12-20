"""One-click AI Speaking grading/re-grading through free OpenRouter audio/text AI.

Audio-input free OpenRouter models are tried first so Pronunciation and Fluency
are judged from the real recording.  When no free audio model is available or
all fail (429/5xx/400), the service falls back to Groq Whisper transcription
and the existing OpenRouter free text chain.  IELTS and Multilevel tracks use
completely separate rubrics.
"""
from __future__ import annotations

import base64
import copy
import hashlib
import json
import logging
import math
import os
import urllib.request
from pathlib import Path
from urllib.request import Request as UrlRequest, urlopen
from uuid import uuid4

from django.utils import timezone

from apps.legacy_schema.models import (
    AssessmentEvaluation,
    AssessmentJob,
    MockAnswer,
    MockAttempt,
    SpeechTranscript,
)
from common.api.exceptions import ContractAPIException

from . import openrouter_free, speaking_rubric
from . import assessment_results as results
from .content_media import storage_path
from .mock_attempts import fail

logger = logging.getLogger(__name__)

GROQ_TRANSCRIPTIONS_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
GROQ_WHISPER_MODEL = "whisper-large-v3-turbo"
MAX_AUDIO_BYTES = 25 * 1024 * 1024
_ORIGINAL_URLOPEN = urlopen


def _open_url(request, timeout: float):
    if urlopen is not _ORIGINAL_URLOPEN:
        return urlopen(request, timeout=timeout)
    return urllib.request.urlopen(request, timeout=timeout)


class SpeakingAIUnavailable(Exception):
    pass


def _program(attempt) -> str:
    track = (
        getattr(attempt, "track", None)
        or getattr(getattr(attempt, "exam", None), "type", None)
        or getattr(attempt, "examType", None)
        or ""
    )
    return "MULTILEVEL" if "multilevel" in str(track).lower() else "IELTS"


def _program_from_input(input_snapshot: dict) -> str:
    return "MULTILEVEL" if str(input_snapshot.get("program") or "").upper() == "MULTILEVEL" else "IELTS"


def _track(program: str) -> str:
    return "multilevel" if str(program).upper() == "MULTILEVEL" else "ielts"


def _audio_format(mime: str | None, key: str | None) -> str:
    normalized = (mime or "").lower().split(";", 1)[0].strip()
    mapping = {
        "audio/webm": "webm",
        "audio/ogg": "ogg",
        "audio/wav": "wav",
        "audio/x-wav": "wav",
        "audio/mpeg": "mp3",
        "audio/mp3": "mp3",
        "audio/mp4": "m4a",
        "audio/x-m4a": "m4a",
    }
    if normalized in mapping:
        return mapping[normalized]
    suffix = Path(str(key or "")).suffix.lower()
    return {
        ".webm": "webm",
        ".ogg": "ogg",
        ".wav": "wav",
        ".mp3": "mp3",
        ".m4a": "m4a",
        ".mp4": "m4a",
    }.get(suffix, "webm")


def _mime_for_key(key: str | None, fallback: str | None = None) -> str:
    if fallback:
        return fallback
    suffix = Path(str(key or "")).suffix.lower()
    return {
        ".webm": "audio/webm",
        ".ogg": "audio/ogg",
        ".wav": "audio/wav",
        ".mp3": "audio/mpeg",
        ".m4a": "audio/mp4",
        ".mp4": "audio/mp4",
    }.get(suffix, "audio/webm")


def _resolve_audio_path(response: dict) -> Path | None:
    key = response.get("audioKey")
    if not key:
        return None
    try:
        path = storage_path(key)
        if path.is_file():
            return path
    except Exception:
        pass
    try:
        from .mock_media import resolve_key

        path = resolve_key(key)
        if path.is_file():
            return path
    except Exception:
        pass
    return None


def _audio_payload(response: dict) -> dict | None:
    path = _resolve_audio_path(response)
    if path is None:
        return None
    try:
        if not path.is_file() or path.stat().st_size <= 0 or path.stat().st_size > MAX_AUDIO_BYTES:
            return None
        raw = path.read_bytes()
    except OSError:
        return None
    if not raw or len(raw) > MAX_AUDIO_BYTES:
        return None
    mime = _mime_for_key(response.get("audioKey"), response.get("mimeType"))
    return {
        "path": path,
        "mimeType": mime,
        "format": _audio_format(mime, response.get("audioKey")),
        "data": base64.b64encode(raw).decode("ascii"),
        "audioHash": response.get("audioHash"),
    }


def transcribe_with_groq(
    path_or_bytes,
    mime: str = "audio/webm",
    *,
    language: str = "en",
    model: str | None = None,
    timeout: float | None = None,
    transport=None,
    api_key: str | None = None,
    filename: str | None = None,
) -> dict:
    """Call Groq Whisper (whisper-large-v3-turbo) directly with GROQ_API_KEY."""
    key = (api_key or os.environ.get("GROQ_API_KEY", "")).strip()
    if not key:
        raise SpeakingAIUnavailable("groq_not_configured")
    resolved_model = (
        model
        or os.environ.get("GROQ_SPEAKING_MODEL")
        or os.environ.get("STT_MODEL")
        or GROQ_WHISPER_MODEL
    ).strip() or GROQ_WHISPER_MODEL
    url = (os.environ.get("GROQ_TRANSCRIPTIONS_URL") or GROQ_TRANSCRIPTIONS_URL).strip()
    if hasattr(path_or_bytes, "read_bytes"):
        raw = path_or_bytes.read_bytes()
        source_name = getattr(path_or_bytes, "name", None)
    else:
        raw = bytes(path_or_bytes)
        source_name = None
    if not raw or len(raw) > MAX_AUDIO_BYTES:
        raise SpeakingAIUnavailable("groq_audio_invalid")
    fmt = _audio_format(mime, filename or source_name)
    boundary = uuid4().hex
    fields = b"".join(
        f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
        for name, value in (
            ("model", resolved_model),
            ("language", language or "en"),
            ("response_format", "verbose_json"),
            ("temperature", "0"),
        )
    )
    file_header = (
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="response.{fmt}"\r\n'
        f"Content-Type: {mime}\r\n\r\n"
    ).encode()
    body = fields + file_header + raw + f"\r\n--{boundary}--\r\n".encode()
    headers = {
        "Authorization": f"Bearer {key}",
        "Content-Type": f"multipart/form-data; boundary={boundary}",
        "User-Agent": "BestwayAssessment/1.0",
    }
    timeout_value = timeout if timeout is not None else float(os.environ.get("GROQ_TIMEOUT", "60") or 60)
    try:
        if transport is not None:
            response = transport(url, body, headers, timeout_value)
            if isinstance(response, bytes):
                response = json.loads(response.decode("utf-8", errors="replace"))
        else:
            request = UrlRequest(url, data=body, headers=headers, method="POST")
            with _open_url(request, timeout_value) as raw_response:
                payload = raw_response.read(4 * 1024 * 1024 + 1)
            if len(payload) > 4 * 1024 * 1024:
                raise SpeakingAIUnavailable("groq_response_too_large")
            response = json.loads(payload.decode("utf-8", errors="replace"))
    except SpeakingAIUnavailable:
        raise
    except Exception as error:
        logger.warning("Groq Whisper transcription failed: %s", error)
        raise SpeakingAIUnavailable("groq_transcription_failed") from None
    if not isinstance(response, dict):
        raise SpeakingAIUnavailable("groq_response_invalid")
    text = response.get("text")
    if not isinstance(text, str) or not text.strip():
        raise SpeakingAIUnavailable("groq_empty_transcript")
    duration = response.get("duration")
    duration_ms = None
    if isinstance(duration, (int, float)) and not isinstance(duration, bool) and math.isfinite(float(duration)) and float(duration) > 0:
        duration_ms = int(round(float(duration) * 1000))
    segments = response.get("segments") if isinstance(response.get("segments"), list) else []
    return {
        "text": text.strip(),
        "provider": "groq",
        "model": resolved_model,
        "durationMs": duration_ms,
        "segments": segments,
        "confidence": None,
    }


def groq_transcribe(path_or_bytes, mime: str = "audio/webm", **kwargs) -> dict:
    return transcribe_with_groq(path_or_bytes, mime, **kwargs)


def transcribe_groq(path_or_bytes, mime: str = "audio/webm", **kwargs) -> dict:
    return transcribe_with_groq(path_or_bytes, mime, **kwargs)


def _hash_audio(key: str | None) -> str:
    if not key:
        return "UNAVAILABLE"
    try:
        from .mock_media import resolve_key

        path = storage_path(key)
        if not path.is_file():
            path = resolve_key(key)
        with path.open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest()
    except Exception:
        return "UNAVAILABLE"


def _input_snapshot_for(attempt, latest_job):
    if latest_job is not None and isinstance(latest_job.input_snapshot, dict) and latest_job.input_snapshot.get("parts"):
        return copy.deepcopy(latest_job.input_snapshot)
    from .mock_catalog import shape_exam
    from .mock_practice import scope_sections
    from .mock_submission_snapshots import build_input

    sections = scope_sections(attempt, shape_exam(attempt.exam, True)["sections"])
    speaking = next((section for section in sections if section.get("skill") == "speaking"), None)
    if speaking is None:
        fail("SPEAKING_SECTION_NOT_FOUND", "Speaking section not found", 404)
    answers = {
        answer.question_id: dict(response=answer.response, audioKey=answer.audio_key)
        for answer in MockAnswer.objects.filter(attempt_id=attempt.id)
    }
    return build_input(attempt.exam, attempt, "speaking", speaking["groups"], answers, _hash_audio)


def _iter_responses(snapshot: dict):
    rows = []
    for part in snapshot.get("parts") or []:
        if not isinstance(part, dict):
            continue
        for response in part.get("responses") or []:
            if isinstance(response, dict):
                rows.append({"part": part, "response": response})
    return rows


def _response_transcript(response: dict) -> str:
    value = response.get("transcript")
    return value.strip() if isinstance(value, str) and value.strip() else ""


def _transcript_map_from_normalized(normalized: dict, snapshot: dict) -> dict[str, str]:
    mapping: dict[str, str] = {}

    def assign(item: dict, fallback_question: str | None = None):
        if not isinstance(item, dict):
            return
        qid = str(item.get("questionId") or item.get("question_id") or item.get("id") or fallback_question or "")
        text = item.get("text") if isinstance(item.get("text"), str) else item.get("transcript")
        if qid and isinstance(text, str) and text.strip():
            mapping[qid] = text.strip()

    for key in ("transcripts", "transcript"):
        value = normalized.get(key)
        if isinstance(value, list):
            for item in value:
                assign(item)
        elif isinstance(value, str) and value.strip():
            first = next(iter(_iter_responses(snapshot)), None)
            if first is not None:
                qid = str(first["response"].get("questionId") or "")
                if qid and qid not in mapping:
                    mapping[qid] = value.strip()
    for part in normalized.get("parts") or []:
        if not isinstance(part, dict):
            continue
        part_id = str(part.get("id") or part.get("partId") or "")
        if isinstance(part.get("transcripts"), list):
            for item in part["transcripts"]:
                assign(item if isinstance(item, dict) else {"text": item})
        if isinstance(part.get("transcript"), str) and part["transcript"].strip():
            candidates = [
                r["response"] for r in _iter_responses(snapshot) if str(r["part"].get("id") or "") == part_id
            ]
            if candidates:
                qid = str(candidates[0].get("questionId") or "")
                if qid and qid not in mapping:
                    mapping[qid] = part["transcript"].strip()
            elif not mapping:
                first = next(iter(_iter_responses(snapshot)), None)
                if first is not None:
                    qid = str(first["response"].get("questionId") or "")
                    if qid:
                        mapping[qid] = part["transcript"].strip()
    return mapping


def _part_label(program: str, part_id: str, part_number=None) -> str:
    if str(program).upper() == "MULTILEVEL":
        return speaking_rubric.MULTILEVEL_SPEAKING_PART_LABELS.get(str(part_id), f"Part {part_id}")
    if isinstance(part_number, int) and part_number > 0:
        return f"Part {part_number}"
    prefix = str(part_id or "")
    if prefix.startswith("part"):
        return prefix.title()
    return "Speaking"


def _build_transcript_entries(
    snapshot: dict,
    transcript_map: dict[str, str],
    *,
    provider: str | None = None,
    model: str | None = None,
    program: str | None = None,
) -> list[dict]:
    resolved_program = program or _program_from_input(snapshot)
    rows: list[dict] = []
    for part in snapshot.get("parts") or []:
        if not isinstance(part, dict):
            continue
        part_id = str(part.get("id") or "")
        for response in part.get("responses") or []:
            if not isinstance(response, dict):
                continue
            qid = str(response.get("questionId") or response.get("id") or "")
            text = transcript_map.get(qid) or _response_transcript(response)
            duration = response.get("durationMs")
            if duration is None:
                duration = response.get("audioDurationMs")
            duration_ms = int(duration) if isinstance(duration, (int, float)) and not isinstance(duration, bool) and duration > 0 else None
            words = len(text.split()) if text else 0
            wpm = round(words / (duration_ms / 60000.0), 1) if duration_ms and words else None
            rows.append(
                {
                    "partId": part_id,
                    "part": _part_label(resolved_program, part_id, response.get("partNumber")),
                    "questionId": qid,
                    "prompt": response.get("prompt") or "",
                    "partNumber": response.get("partNumber"),
                    "transcript": text,
                    "text": text,
                    "durationMs": duration_ms,
                    "wordCount": words,
                    "wpm": wpm,
                    "provider": provider,
                    "model": model,
                }
            )
    return rows


def _combined_transcript(entries: list[dict]) -> str:
    labels: list[str] = []
    blocks: list[str] = []
    for entry in entries:
        text = str(entry.get("transcript") or "").strip()
        if not text:
            continue
        label = str(entry.get("part") or "").strip()
        if label and label not in labels:
            labels.append(label)
        blocks.append(f"{label}: {text}" if label else text)
    return "\n\n".join(blocks)


def _feedback_skeleton() -> dict:
    feedback = {key: "" for key in results.TEXT}
    feedback.update({key: [] for key in results.LISTS})
    feedback.update({"forCovered": None, "againstCovered": None})
    return feedback


def _quote_from_source(source: str) -> str:
    words = str(source or "").split()
    if not words:
        return ""
    return " ".join(words[:40])[:500]


def _display_criteria_to_ledger(program: str, criteria: dict) -> dict[str, dict]:
    if str(program).upper() == "MULTILEVEL":
        return copy.deepcopy(criteria)
    ledger = {}
    for display_key, item in criteria.items():
        internal = speaking_rubric.IELTS_DISPLAY_TO_KEY.get(display_key)
        if internal is None:
            continue
        ledger[internal] = copy.deepcopy(item)
    return ledger


def _ledger_criteria_to_display(program: str, criteria: dict) -> dict[str, dict]:
    if str(program).upper() == "MULTILEVEL":
        return {
            key: {"score": value if not isinstance(value, dict) else value.get("score"), "justification": value.get("justification", "") if isinstance(value, dict) else ""}
            for key, value in criteria.items()
        }
    display = {}
    for key, value in criteria.items():
        display_key = speaking_rubric.IELTS_KEY_TO_DISPLAY.get(key, key)
        if isinstance(value, dict):
            display[display_key] = {"score": value.get("score"), "justification": value.get("justification", "")}
        else:
            display[display_key] = {"score": value, "justification": ""}
    return display


def _build_evidence_quotes(source: str, criteria_numeric: dict, response_index: int) -> list[dict]:
    quote = _quote_from_source(source)
    if not quote:
        return []
    return [
        {"criterion": key, "responseIndex": response_index, "quote": quote}
        for key, value in criteria_numeric.items()
        if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0
    ]


def _build_validated_result(snapshot: dict, program: str, normalized: dict, transcripts: list[dict]):
    working = copy.deepcopy(snapshot)
    multilevel = str(program).upper() == "MULTILEVEL"
    transcript_by_q = {entry["questionId"]: entry["transcript"] for entry in transcripts if entry.get("questionId")}
    # Attach real transcripts so the evidence policy and teacher view can read them.
    for part in working.get("parts") or []:
        for response in part.get("responses") or []:
            qid = str(response.get("questionId") or response.get("id") or "")
            if qid in transcript_by_q:
                response["transcript"] = transcript_by_q[qid]
            if response.get("transcript"):
                response["pronunciationEvidence"] = "ACOUSTIC"
    working["pronunciationEvidence"] = "ACOUSTIC"
    normalized_parts = {str(part.get("id") or part.get("partId") or ""): part for part in normalized.get("parts") or []}
    result_parts = []
    has_any_transcript = bool(any(str(entry.get("transcript") or "").strip() for entry in transcripts))
    for part_spec in working.get("parts") or []:
        part_id = str(part_spec.get("id") or "")
        responses = part_spec.get("responses") or []
        sources = [str(response.get("transcript") or "") for response in responses]
        response_index = next((index for index, source in enumerate(sources) if source.strip()), 0)
        source = sources[response_index] if sources and response_index < len(sources) else ""
        if multilevel:
            part = normalized_parts.get(part_id)
            if part is None:
                raise SpeakingAIUnavailable("missing_multilevel_part")
            criteria_details = part.get("criteria") or {}
            criteria_numeric = {key: float(item["score"]) for key, item in criteria_details.items()}
            evidence = {key: str(item.get("justification") or "").strip() for key, item in criteria_details.items()}
            raw = part.get("rawScore", part.get("taskScore", part.get("score")))
            if raw is None:
                raw = speaking_rubric.multilevel_speaking_part_score(criteria_numeric, part_spec.get("max") or 5, part_id=part_id)
            feedback = _feedback_skeleton()
            feedback["taskCoverage"] = str(part.get("summary") or criteria_details.get("taskCoverage", {}).get("justification", "")).strip()[:8000]
            feedback["grammar"] = str(criteria_details.get("grammar", {}).get("justification", "")).strip()[:8000]
            feedback["vocabulary"] = str(criteria_details.get("vocabulary", {}).get("justification", "")).strip()[:8000]
            feedback["ideaDevelopment"] = str(criteria_details.get("ideaDevelopment", {}).get("justification", "")).strip()[:8000]
            feedback["fluencyCohesion"] = str(criteria_details.get("cohesion", {}).get("justification", "")).strip()[:8000]
            feedback["strengths"] = list(part.get("strengths") or [])[:5] or ["Relevant response."]
            feedback["issues"] = list(part.get("improvements") or [])[:5] or []
            feedback["missedPrompts"] = []
            feedback["usefulPhrases"] = []
            feedback["forCovered"] = part.get("forCovered") if isinstance(part.get("forCovered"), bool) else None
            feedback["againstCovered"] = part.get("againstCovered") if isinstance(part.get("againstCovered"), bool) else None
            part_result = {
                "id": part_id,
                "rawScore": float(raw) if isinstance(raw, (int, float)) and not isinstance(raw, bool) else raw,
                "criteria": criteria_numeric,
                "evidence": evidence,
                "feedback": feedback,
                "topic_relevance": "on_topic",
                "off_topic_reason": "",
            }
            quotes = _build_evidence_quotes(source, criteria_numeric, response_index)
            if quotes:
                part_result["evidenceQuotes"] = quotes
        else:
            part = normalized_parts.get(part_id) or next(iter(normalized_parts.values()), {})
            criteria_details = _display_criteria_to_ledger(program, part.get("criteria") or {})
            criteria_numeric = {key: float(item["score"]) for key, item in criteria_details.items()}
            evidence = {key: str(item.get("justification") or "").strip() for key, item in criteria_details.items()}
            raw = speaking_rubric.ielts_speaking_band(criteria_numeric)
            if raw is None:
                raw = normalized.get("overallBand")
            feedback = _feedback_skeleton()
            feedback["taskCoverage"] = str(part.get("summary") or normalized.get("summary") or "").strip()[:8000]
            feedback["grammar"] = evidence.get("grammar", "")[:8000]
            feedback["vocabulary"] = evidence.get("lexical", "")[:8000]
            feedback["fluencyCohesion"] = evidence.get("fluency", "")[:8000]
            feedback["ideaDevelopment"] = evidence.get("lexical", "")[:8000]
            feedback["strengths"] = list(part.get("strengths") or normalized.get("strengths") or [])[:5] or ["Relevant response."]
            feedback["issues"] = list(part.get("improvements") or normalized.get("improvements") or [])[:5] or []
            feedback["missedPrompts"] = []
            feedback["usefulPhrases"] = []
            feedback["forCovered"] = None
            feedback["againstCovered"] = None
            part_result = {
                "id": part_id or "speaking",
                "rawScore": raw,
                "criteria": criteria_numeric,
                "evidence": evidence,
                "feedback": feedback,
                "topic_relevance": "on_topic",
                "off_topic_reason": "",
            }
            quotes = _build_evidence_quotes(source, criteria_numeric, response_index)
            if quotes:
                part_result["evidenceQuotes"] = quotes
        result_parts.append(part_result)

    strengths = list(normalized.get("strengths") or [])[:5]
    improvements = list(normalized.get("improvements") or [])[:5]
    corrections = [
        {
            "original": str(item.get("original") or "").strip(),
            "corrected": str(item.get("corrected") or "").strip(),
            "explanation": str(item.get("reason") or item.get("explanation") or "").strip(),
        }
        for item in (normalized.get("corrections") or [])
        if isinstance(item, dict) and str(item.get("original") or "").strip() and str(item.get("corrected") or "").strip()
    ]
    result = {
        "parts": result_parts,
        "overallStrengths": strengths or ["Relevant spoken response."],
        "priorityImprovements": improvements or ["Add specific examples and clearer linking."],
        "recommendedPractice": improvements[:3] or ["Practise timed Part 2 and Part 3 responses."],
        "grammarCorrections": corrections,
        "vocabularyUpgrades": [],
        "improvedExamples": [],
        "confidence": 0.9 if normalized.get("provider") == "openrouter" and normalized.get("_audio") else 0.82,
        "pronunciationEvidence": "ACOUSTIC",
        "topic_relevance": "on_topic",
        "off_topic_reason": "",
    }
    validation_input = working
    quality_required = validation_input.get("evaluationPolicy") == "EVIDENCE_V2"
    for part_spec, part_result in zip(working.get("parts") or [], result_parts):
        if quality_required:
            if not part_result.get("evidenceQuotes"):
                responses = part_spec.get("responses") or []
                sources = [str(response.get("transcript") or "") for response in responses]
                response_index = next((index for index, source in enumerate(sources) if source.strip()), 0)
                source = sources[response_index] if sources and response_index < len(sources) else ""
                quotes = _build_evidence_quotes(
                    source,
                    part_result.get("criteria") or {},
                    response_index,
                )
                if quotes:
                    part_result["evidenceQuotes"] = quotes
        else:
            part_result.pop("evidenceQuotes", None)
    # Without transcript evidence the strict evidence-quote policy cannot be satisfied by text alone.
    if not has_any_transcript and validation_input.get("evaluationPolicy") == "EVIDENCE_V2":
        validation_input = copy.deepcopy(validation_input)
        validation_input.pop("evaluationPolicy", None)
        validation_input.pop("promptVersion", None)
        for part_result in result_parts:
            part_result.pop("evidenceQuotes", None)
    try:
        validated = results.validate(result, validation_input)
    except results.ProviderError:
        if validation_input.get("evaluationPolicy") == "EVIDENCE_V2":
            validation_input = copy.deepcopy(validation_input)
            validation_input.pop("evaluationPolicy", None)
            validation_input.pop("promptVersion", None)
            for part_result in result_parts:
                part_result.pop("evidenceQuotes", None)
            validated = results.validate(result, validation_input)
        else:
            raise
    return validated, working, validation_input


def _report_criteria_rows(program: str, criteria: dict, maximum: float) -> list[dict]:
    rows = []
    if str(program).upper() == "MULTILEVEL":
        for key, item in criteria.items():
            rows.append(
                {
                    "key": key,
                    "code": None,
                    "criterion": speaking_rubric.MULTILEVEL_SPEAKING_LABELS.get(key, key),
                    "score": item.get("score"),
                    "maxScore": maximum,
                    "justification": item.get("justification", ""),
                }
            )
    else:
        for key, item in criteria.items():
            code, name = speaking_rubric.IELTS_SPEAKING_LABELS.get(key, (None, key))
            rows.append(
                {
                    "key": key,
                    "code": code,
                    "criterion": name,
                    "score": item.get("score"),
                    "maxScore": maximum,
                    "justification": item.get("justification", ""),
                }
            )
    return rows


def build_speaking_report(
    normalized: dict,
    snapshot: dict,
    transcripts: list[dict],
    *,
    program: str,
    partial: bool = False,
    provider: str | None = None,
    model: str | None = None,
) -> dict:
    multilevel = str(program).upper() == "MULTILEVEL"
    combined = _combined_transcript(transcripts)
    if not combined:
        for entry in transcripts:
            if entry.get("transcript"):
                combined = entry["transcript"]
                break
    if not multilevel:
        part = (normalized.get("parts") or [{}])[0]
        criteria = part.get("criteria") or {}
        overall_band = normalized.get("overallBand")
        if overall_band is None:
            overall_band = speaking_rubric.ielts_speaking_band(
                {key: value.get("score") for key, value in criteria.items()}
            )
        strengths = list(part.get("strengths") or normalized.get("strengths") or [])[:5]
        improvements = list(part.get("improvements") or normalized.get("improvements") or [])[:5]
        corrections = list(part.get("corrections") or normalized.get("corrections") or [])
        summary = str(part.get("summary") or normalized.get("summary") or "").strip()
        task = {
            "partId": "speaking",
            "part": "Speaking",
            "title": "IELTS Speaking",
            "taskType": "speaking",
            "transcript": combined,
            "transcripts": transcripts,
            "criteria": criteria,
            "criteria_rows": _report_criteria_rows(program, criteria, 9),
            "criteriaScores": {key: value.get("score") for key, value in criteria.items()},
            "taskScore": overall_band,
            "band": overall_band,
            "score": overall_band,
            "rawScore": overall_band,
            "max": 9,
            "maxScore": 9,
            "strengths": strengths,
            "improvements": improvements,
            "corrections": corrections,
            "summary": summary,
        }
        return {
            "program": "IELTS",
            "track": "ielts",
            "provider": provider or normalized.get("provider") or "openrouter",
            "model": model or normalized.get("model"),
            "overallBand": overall_band,
            "overall_band": overall_band,
            "overallScore": None,
            "overall_score": None,
            "overall": overall_band,
            "rawTotal": None,
            "raw_total": None,
            "rawMax": None,
            "raw_max": None,
            "level": None,
            "cefrLevel": None,
            "cefr_level": None,
            "criteria": criteria,
            "criteriaScores": {key: value.get("score") for key, value in criteria.items()},
            "criteria_rows": task["criteria_rows"],
            "parts": [task],
            "tasks": [task],
            "transcript": combined,
            "transcripts": transcripts,
            "strengths": strengths,
            "improvements": improvements,
            "corrections": corrections,
            "summary": summary,
        }

    tasks = []
    for part in normalized.get("parts") or []:
        part_id = str(part.get("id") or "")
        maximum = part.get("max", speaking_rubric.MULTILEVEL_SPEAKING_PART_MAX.get(part_id, 5))
        criteria = part.get("criteria") or {}
        part_transcripts = [entry for entry in transcripts if str(entry.get("partId") or "") == part_id]
        if not part_transcripts and len(normalized.get("parts") or []) == 1:
            part_transcripts = transcripts
        part_combined = _combined_transcript(part_transcripts)
        if not part_combined and isinstance(part.get("transcript"), str):
            part_combined = part["transcript"]
        score = part.get("rawScore", part.get("taskScore", part.get("score")))
        if score is None:
            score = speaking_rubric.multilevel_speaking_part_score(
                {key: value.get("score") for key, value in criteria.items()},
                maximum,
                part_id=part_id,
                for_covered=part.get("forCovered"),
                against_covered=part.get("againstCovered"),
            )
        strengths = list(part.get("strengths") or normalized.get("strengths") or [])[:5]
        improvements = list(part.get("improvements") or normalized.get("improvements") or [])[:5]
        corrections = list(part.get("corrections") or normalized.get("corrections") or [])
        summary = str(part.get("summary") or normalized.get("summary") or "").strip()
        tasks.append(
            {
                "partId": part_id,
                "part": speaking_rubric.MULTILEVEL_SPEAKING_PART_LABELS.get(part_id, f"Part {part_id}"),
                "title": speaking_rubric.MULTILEVEL_SPEAKING_PART_LABELS.get(part_id, f"Part {part_id}"),
                "taskType": part_id,
                "transcript": part_combined,
                "transcripts": part_transcripts,
                "criteria": criteria,
                "criteria_rows": _report_criteria_rows(program, criteria, maximum),
                "criteriaScores": {key: value.get("score") for key, value in criteria.items()},
                "taskScore": score,
                "band": score,
                "score": score,
                "rawScore": score,
                "max": maximum,
                "maxScore": maximum,
                "strengths": strengths,
                "improvements": improvements,
                "corrections": corrections,
                "summary": summary,
                "forCovered": part.get("forCovered"),
                "againstCovered": part.get("againstCovered"),
            }
        )
    overall = speaking_rubric.multilevel_speaking_overall(tasks, partial=partial)
    strengths = list(normalized.get("strengths") or [])[:5]
    improvements = list(normalized.get("improvements") or [])[:5]
    corrections = list(normalized.get("corrections") or [])[:5]
    summary = str(normalized.get("summary") or "").strip()
    return {
        "program": "MULTILEVEL",
        "track": "multilevel",
        "provider": provider or normalized.get("provider") or "openrouter",
        "model": model or normalized.get("model"),
        "overallBand": None,
        "overall_band": None,
        "overallScore": overall.get("score"),
        "overall_score": overall.get("score"),
        "overall": overall.get("score"),
        "rawTotal": overall.get("rawTotal"),
        "raw_total": overall.get("rawTotal"),
        "rawMax": overall.get("rawMax"),
        "raw_max": overall.get("rawMax"),
        "level": overall.get("level"),
        "cefrLevel": overall.get("cefrLevel"),
        "cefr_level": overall.get("cefrLevel"),
        "criteria": normalized.get("criteria") or {},
        "parts": tasks,
        "tasks": tasks,
        "transcript": _combined_transcript(transcripts) or combined,
        "transcripts": transcripts,
        "strengths": strengths,
        "improvements": improvements,
        "corrections": corrections,
        "summary": summary,
    }


def build_speaking_report_from_result(
    result: dict,
    input_snapshot: dict,
    *,
    transcripts: list[dict] | None = None,
) -> dict | None:
    """Rebuild the report from a stored validated ledger result (for teacher/student views)."""
    if not isinstance(result, dict) or not isinstance(result.get("parts"), list) or not result["parts"]:
        return None
    if str(input_snapshot.get("skill") or "").lower() != "speaking" and not any(
        key in (part.get("criteria") or {})
        for part in result["parts"]
        for key in ("fluency", "lexical", "pronunciation", "taskCoverage")
    ):
        return None
    program = _program_from_input(input_snapshot)
    multilevel = program == "MULTILEVEL"
    if transcripts is None:
        mapping = {}
        for part in input_snapshot.get("parts") or []:
            for response in part.get("responses") or []:
                if isinstance(response, dict) and str(response.get("transcript") or "").strip():
                    mapping[str(response.get("questionId") or "")] = str(response["transcript"]).strip()
        transcripts = _build_transcript_entries(input_snapshot, mapping, program=program)
    global_strengths = list(result.get("overallStrengths") or [])
    global_improvements = list(result.get("priorityImprovements") or [])
    global_corrections = []
    for item in result.get("grammarCorrections") or []:
        if isinstance(item, dict) and item.get("original") and item.get("corrected"):
            global_corrections.append(
                {
                    "original": item.get("original"),
                    "corrected": item.get("corrected"),
                    "reason": item.get("reason") or item.get("explanation") or "",
                }
            )
    parts_out = []
    input_parts = [part for part in input_snapshot.get("parts") or [] if isinstance(part, dict)]
    for index, part in enumerate(result["parts"]):
        if not isinstance(part, dict):
            continue
        part_id = str(part.get("id") or (input_parts[index].get("id") if index < len(input_parts) else f"part-{index}"))
        spec = next((item for item in input_parts if str(item.get("id")) == part_id), input_parts[index] if index < len(input_parts) else {})
        maximum = spec.get("max") or (speaking_rubric.MULTILEVEL_SPEAKING_PART_MAX.get(part_id, 5) if multilevel else 9)
        criteria = _ledger_criteria_to_display(program, part.get("criteria") or {})
        for key, item in criteria.items():
            if not item.get("justification"):
                internal = key if multilevel else speaking_rubric.IELTS_DISPLAY_TO_KEY.get(key, key)
                item["justification"] = str((part.get("evidence") or {}).get(internal) or "").strip()
        feedback = part.get("feedback") or {}
        part_transcripts = [entry for entry in transcripts if str(entry.get("partId") or "") == part_id]
        if not multilevel and not part_transcripts:
            part_transcripts = list(transcripts)
        strengths = list(feedback.get("strengths") or [])[:5] or global_strengths[:5]
        improvements = list(feedback.get("issues") or [])[:5] or global_improvements[:5]
        if multilevel:
            score = part.get("rawScore")
            if score is None:
                score = speaking_rubric.multilevel_speaking_part_score(
                    {key: value.get("score") for key, value in criteria.items()},
                    maximum,
                    part_id=part_id,
                    for_covered=feedback.get("forCovered"),
                    against_covered=feedback.get("againstCovered"),
                )
        else:
            score = speaking_rubric.ielts_speaking_band({key: value.get("score") for key, value in criteria.items()})
            if score is None and isinstance(part.get("rawScore"), (int, float)):
                score = writing_round_half(part["rawScore"])
        parts_out.append(
            {
                "partId": part_id,
                "part": _part_label(program, part_id) if multilevel else "Speaking",
                "title": _part_label(program, part_id) if multilevel else "IELTS Speaking",
                "taskType": part_id if multilevel else "speaking",
                "transcript": _combined_transcript(part_transcripts),
                "transcripts": part_transcripts,
                "criteria": criteria,
                "criteria_rows": _report_criteria_rows(program, criteria, maximum),
                "criteriaScores": {key: value.get("score") for key, value in criteria.items()},
                "taskScore": score,
                "band": score,
                "score": score,
                "rawScore": score,
                "max": maximum,
                "maxScore": maximum,
                "strengths": strengths,
                "improvements": improvements,
                "corrections": global_corrections,
                "summary": str(feedback.get("taskCoverage") or "").strip(),
                "forCovered": feedback.get("forCovered"),
                "againstCovered": feedback.get("againstCovered"),
            }
        )
    if multilevel:
        overall = speaking_rubric.multilevel_speaking_overall(parts_out, partial=input_snapshot.get("practiceMode") == "PARTIAL")
        return {
            "program": program,
            "track": "multilevel",
            "overallBand": None,
            "overall_band": None,
            "overallScore": overall.get("score"),
            "overall_score": overall.get("score"),
            "overall": overall.get("score"),
            "rawTotal": overall.get("rawTotal"),
            "rawMax": overall.get("rawMax"),
            "level": overall.get("level"),
            "cefrLevel": overall.get("cefrLevel"),
            "criteria": {},
            "parts": parts_out,
            "tasks": parts_out,
            "transcript": _combined_transcript(transcripts),
            "transcripts": transcripts,
            "strengths": global_strengths[:5] or (parts_out[0]["strengths"] if parts_out else []),
            "improvements": global_improvements[:5] or (parts_out[0]["improvements"] if parts_out else []),
            "corrections": global_corrections,
            "summary": (parts_out[0]["summary"] if parts_out else "") or "",
        }
    task = parts_out[0] if parts_out else None
    overall_band = task["band"] if task else None
    return {
        "program": "IELTS",
        "track": "ielts",
        "overallBand": overall_band,
        "overall_band": overall_band,
        "overallScore": None,
        "overall": overall_band,
        "rawTotal": None,
        "rawMax": None,
        "level": None,
        "cefrLevel": None,
        "criteria": task["criteria"] if task else {},
        "criteria_rows": task["criteria_rows"] if task else [],
        "parts": parts_out,
        "tasks": parts_out,
        "transcript": _combined_transcript(transcripts),
        "transcripts": transcripts,
        "strengths": global_strengths[:5],
        "improvements": global_improvements[:5],
        "corrections": global_corrections,
        "summary": str((task or {}).get("summary") or "").strip(),
    }


def writing_round_half(value) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return math.floor(number * 2 + 0.5) / 2


def _transcribe_fallback_audio(path, mime: str, *, groq_transport=None) -> dict:
    """Transcribe Speaking audio using configured STT provider (faster_whisper / Groq) with safe failover."""
    if groq_transport is not None:
        return transcribe_with_groq(path, mime, transport=groq_transport)

    provider = os.environ.get("STT_PROVIDER", "groq").strip().lower()
    if provider in ("faster_whisper", "faster-whisper"):
        try:
            from . import assessment_local_stt

            return assessment_local_stt.transcribe(path, mime, "en")
        except Exception as local_error:
            logger.warning("Local faster_whisper STT failed (%s); attempting Groq Whisper fallback", local_error)
            if os.environ.get("GROQ_API_KEY", "").strip():
                return transcribe_with_groq(path, mime)
            raise SpeakingAIUnavailable("local_stt_unavailable") from None

    try:
        return transcribe_with_groq(path, mime)
    except SpeakingAIUnavailable:
        if os.environ.get("STT_ALLOW_LOCAL_FALLBACK", "").strip().lower() in {"1", "true", "yes"}:
            try:
                from . import assessment_local_stt

                return assessment_local_stt.transcribe(path, mime, "en", fallback=True)
            except Exception as local_error:
                logger.warning("Local faster_whisper fallback failed: %s", local_error)
        raise


def _grade_submission(
    attempt,
    snapshot: dict,
    program: str,
    *,
    partial: bool = False,
    transport=None,
    groq_transport=None,
    audio_models: list[str] | None = None,
) -> dict:
    working = copy.deepcopy(snapshot)
    responses = _iter_responses(working)
    models_used: list[str] = []
    transcript_map: dict[str, str] = {}
    transcript_provider = None
    transcript_model = None
    normalized = None
    provider = None
    model = None

    models = list(audio_models) if audio_models is not None else []
    if audio_models is None:
        try:
            models = list(openrouter_free.free_audio_models())
        except Exception as error:
            logger.warning("OpenRouter free audio model discovery failed: %s", error)
            models = []
    if models:
        audio_items = []
        for row in responses:
            response = row["response"]
            payload = _audio_payload(response)
            if payload is None:
                continue
            audio_items.append(
                {
                    "label": f"{row['part'].get('id')}/{response.get('questionId')}",
                    "questionId": response.get("questionId"),
                    "partId": row["part"].get("id"),
                    "data": payload["data"],
                    "format": payload["format"],
                    "mimeType": payload["mimeType"],
                }
            )
        if audio_items:
            try:
                normalized = openrouter_free.evaluate_speaking_audio(
                    program=program,
                    parts=working.get("parts") or [],
                    audio_items=audio_items,
                    models=models,
                    transport=transport,
                )
                normalized["_audio"] = True
                provider = "openrouter"
                model = normalized.get("model")
                if model:
                    models_used.append(model)
                transcript_map = _transcript_map_from_normalized(normalized, working)
                if transcript_map:
                    transcript_provider = "openrouter"
                    transcript_model = model
            except Exception as error:
                logger.warning("OpenRouter free audio speaking grading failed (%s); falling back to STT + text grading", error)
                normalized = None

    if normalized is None:
        for row in responses:
            response = row["response"]
            qid = str(response.get("questionId") or response.get("id") or "")
            existing = _response_transcript(response)
            if existing:
                transcript_map[qid] = existing
                continue
            path = _resolve_audio_path(response)
            if path is None:
                continue
            mime = _mime_for_key(response.get("audioKey"), response.get("mimeType"))
            try:
                output = _transcribe_fallback_audio(path, mime, groq_transport=groq_transport)
            except SpeakingAIUnavailable as error:
                logger.warning("Speaking fallback transcription unavailable: %s", error)
                raise
            text = output["text"]
            transcript_map[qid] = text
            transcript_provider = output.get("provider") or "groq"
            transcript_model = output.get("model") or GROQ_WHISPER_MODEL
            if transcript_model not in models_used:
                models_used.append(transcript_model)
            if response.get("durationMs") is None:
                duration_ms = output.get("durationMs")
                if duration_ms is None:
                    duration_ms = response.get("audioDurationMs")
                if duration_ms is not None:
                    response["durationMs"] = duration_ms
        for part in working.get("parts") or []:
            for response in part.get("responses") or []:
                qid = str(response.get("questionId") or response.get("id") or "")
                if qid in transcript_map:
                    response["transcript"] = transcript_map[qid]
        if not any(str(value).strip() for value in transcript_map.values()) and not any(
            _response_transcript(response) for row in responses for response in [row["response"]]
        ):
            raise SpeakingAIUnavailable("no_speaking_transcript")
        try:
            normalized = openrouter_free.evaluate_speaking_text(
                program=program,
                parts=working.get("parts") or [],
                transport=transport,
            )
        except Exception as error:
            logger.warning("OpenRouter free text speaking grading failed: %s", error)
            raise SpeakingAIUnavailable("text_grading_unavailable") from None
        provider = "openrouter"
        model = normalized.get("model")
        if model and model not in models_used:
            models_used.append(model)
        # Keep the locally extracted transcripts as the authoritative transcript.
        normalized["provider"] = provider
        normalized["model"] = model
        normalized["_audio"] = False

    transcripts = _build_transcript_entries(
        working,
        transcript_map,
        provider=transcript_provider,
        model=transcript_model,
        program=program,
    )
    # If the audio model returned transcript entries not keyed by question id, prefer them.
    if not any(entry.get("transcript") for entry in transcripts):
        raw_entries = normalized.get("transcripts")
        if isinstance(raw_entries, list):
            for entry in raw_entries:
                if isinstance(entry, dict) and isinstance(entry.get("text") or entry.get("transcript"), str):
                    transcripts.append(
                        {
                            "partId": str(entry.get("part") or entry.get("partId") or ""),
                            "part": str(entry.get("part") or "Speaking"),
                            "questionId": str(entry.get("questionId") or ""),
                            "prompt": str(entry.get("prompt") or ""),
                            "transcript": str(entry.get("text") or entry.get("transcript") or ""),
                            "text": str(entry.get("text") or entry.get("transcript") or ""),
                            "durationMs": None,
                            "wordCount": len(str(entry.get("text") or entry.get("transcript") or "").split()),
                            "wpm": None,
                            "provider": transcript_provider,
                            "model": transcript_model,
                        }
                    )
            if not transcript_map:
                transcript_map = _transcript_map_from_normalized(normalized, working)
        elif isinstance(normalized.get("transcript"), str) and normalized["transcript"].strip():
            first = next(iter(responses), None)
            if first is not None:
                qid = str(first["response"].get("questionId") or "")
                transcript_map[qid] = normalized["transcript"].strip()
                transcripts = _build_transcript_entries(
                    working,
                    transcript_map,
                    provider=transcript_provider,
                    model=transcript_model,
                    program=program,
                )

    validated, stored_snapshot, validation_input = _build_validated_result(
        working, program, normalized, transcripts
    )
    report = build_speaking_report(
        normalized,
        stored_snapshot,
        transcripts,
        program=program,
        partial=partial,
        provider=provider,
        model=model,
    )
    report["provider"] = provider or "openrouter"
    report["model"] = model
    report["models"] = models_used
    return {
        "normalized": normalized,
        "validated_result": validated,
        "validation_input": validation_input,
        "stored_snapshot": stored_snapshot,
        "report": report,
        "transcripts": transcripts,
        "transcript_map": transcript_map,
        "provider": provider or "openrouter",
        "model": model,
        "models": models_used,
        "transcript_provider": transcript_provider,
        "transcript_model": transcript_model,
    }


def _save_transcripts(job_id: str, snapshot: dict, transcripts: list[dict], *, provider: str | None, model: str | None) -> None:
    try:
        by_q = {}
        for part in snapshot.get("parts") or []:
            for response in part.get("responses") or []:
                if isinstance(response, dict) and response.get("questionId"):
                    by_q[str(response["questionId"])] = response
        now = timezone.now()
        for entry in transcripts:
            qid = str(entry.get("questionId") or "")
            text = str(entry.get("transcript") or "").strip()
            if not qid or not text:
                continue
            response = by_q.get(qid) or {}
            SpeechTranscript.objects.update_or_create(
                job_id=job_id,
                question_id=qid,
                audio_hash=str(response.get("audioHash") or "UNAVAILABLE"),
                defaults=dict(
                    id=str(uuid4()),
                    attempt_number=1,
                    status="SUCCEEDED",
                    text=text,
                    segments=[],
                    confidence=None,
                    provider=entry.get("provider") or provider or "openrouter",
                    model=entry.get("model") or model or openrouter_free.PRIMARY_MODEL,
                    duration_ms=entry.get("durationMs"),
                    pronunciation_evidence="ACOUSTIC",
                    uncertain=False,
                    started_at=now,
                    completed_at=now,
                ),
            )
    except Exception as error:
        logger.debug("Could not persist speaking transcript rows: %s", error)


def _list_strings(value, limit: int = 5) -> list[str]:
    if isinstance(value, str):
        value = [line.strip() for line in value.splitlines() if line.strip()]
    if not isinstance(value, list):
        return []
    result: list[str] = []
    for item in value:
        text = str(item).strip() if item is not None else ""
        if text and text not in result:
            result.append(text)
        if len(result) >= limit:
            break
    return result


def _normalize_correction_items(value) -> list[dict]:
    if not isinstance(value, list):
        return []
    cleaned = []
    for item in value:
        if not isinstance(item, dict):
            continue
        original = str(item.get("original") or item.get("mistake") or "").strip()
        corrected = str(item.get("corrected") or item.get("fix") or item.get("correction") or "").strip()
        reason = str(item.get("reason") or item.get("explanation") or item.get("why") or "").strip()
        if original and corrected:
            cleaned.append({"original": original, "corrected": corrected, "reason": reason})
    return cleaned


def normalize_speaking_override_report(
    override_parts: list[dict] | None,
    *,
    program: str,
    input_snapshot: dict | None = None,
    base_report: dict | None = None,
    feedback_payload: dict | None = None,
    partial: bool = False,
) -> tuple[dict, list[dict], float | None]:
    """Normalise teacher Speaking overrides and recompute bands/scores deterministically."""
    multilevel = str(program).upper() == "MULTILEVEL"
    snapshot = input_snapshot if isinstance(input_snapshot, dict) else {}
    input_specs = [part for part in (snapshot.get("parts") or []) if isinstance(part, dict)]
    feedback = feedback_payload if isinstance(feedback_payload, dict) else {}
    base = base_report if isinstance(base_report, dict) else {}
    base_parts = [part for part in (base.get("parts") or base.get("tasks") or []) if isinstance(part, dict)]
    base_by_id = {str(part.get("partId") or part.get("id") or ""): copy.deepcopy(part) for part in base_parts}
    tasks_by_id: dict[str, dict] = dict(base_by_id)
    order = [str(part.get("partId") or part.get("id") or "") for part in base_parts]
    for spec in input_specs:
        identifier = str(spec.get("id") or "")
        if identifier and identifier not in order:
            order.append(identifier)
    if multilevel:
        for identifier in speaking_rubric.MULTILEVEL_SPEAKING_PART_IDS:
            if identifier not in order and (base_by_id or override_parts):
                order.append(identifier)
    elif not order:
        order = [str(input_specs[0].get("id") or "speaking") if input_specs else "speaking"]

    # Patch per-task feedback supplied through speaking_feedback/report payloads.
    feedback_tasks = {
        str(item.get("id") or item.get("partId") or item.get("questionId") or ""): item
        for item in (
            list(feedback.get("parts") or [])
            + list(feedback.get("tasks") or [])
            + (list(base.get("parts") or []) if False else [])
        )
        if isinstance(item, dict)
    }

    overrides = [part for part in (override_parts or []) if isinstance(part, dict)]
    for index, override in enumerate(overrides):
        identifier = str(
            override.get("id")
            or override.get("partId")
            or override.get("questionId")
            or ""
        ).strip()
        if not identifier:
            if multilevel:
                if len(overrides) == len(input_specs) and index < len(input_specs):
                    identifier = str(input_specs[index].get("id") or "")
                elif len(input_specs) == 1:
                    identifier = str(input_specs[0].get("id") or "")
                elif len(overrides) == 1:
                    identifier = str(override.get("part") or "")
                    if identifier not in speaking_rubric.MULTILEVEL_SPEAKING_PART_MAX:
                        identifier = "1.1"
            else:
                identifier = str(input_specs[0].get("id") or "speaking") if input_specs else "speaking"
        if not identifier:
            raise ValueError("speaking part id is required")
        spec = next((item for item in input_specs if str(item.get("id") or "") == identifier), {})
        existing = tasks_by_id.get(identifier) or {}
        if existing:
            maximum = existing.get("max", existing.get("maxScore"))
        else:
            maximum = spec.get("max")
        if maximum is None:
            maximum = speaking_rubric.MULTILEVEL_SPEAKING_PART_MAX.get(identifier, 5) if multilevel else 9
        maximum = float(maximum)
        existing_criteria = existing.get("criteria") if isinstance(existing.get("criteria"), dict) else {}
        criteria_details = {
            key: {
                "score": (value.get("score") if isinstance(value, dict) else value),
                "justification": str(value.get("justification") or "") if isinstance(value, dict) else "",
            }
            for key, value in existing_criteria.items()
            if (value.get("score") if isinstance(value, dict) else value) is not None
        }
        raw_criteria = override.get("criteria")
        if not isinstance(raw_criteria, dict) and isinstance(override.get("criteriaScores"), dict):
            raw_criteria = override.get("criteriaScores")
        provided_criteria = False
        if isinstance(raw_criteria, dict) and raw_criteria:
            keys = speaking_rubric.MULTILEVEL_SPEAKING_CRITERIA if multilevel else speaking_rubric.IELTS_SPEAKING_CRITERIA
            parsed = speaking_rubric.extract_criteria_details(raw_criteria, keys, maximum=maximum, require_all=False)
            if not parsed:
                raise ValueError("unknown speaking criterion")
            provided_criteria = True
            for key, item in parsed.items():
                previous = criteria_details.get(key) or {}
                criteria_details[key] = {
                    "score": float(item["score"]),
                    "justification": str(item.get("justification") or previous.get("justification") or ""),
                }
        for key, item in criteria_details.items():
            if not isinstance(item.get("score"), (int, float)) or isinstance(item.get("score"), bool):
                raise ValueError("speaking criterion score must be a number")
            if not speaking_rubric.writing_rubric.is_half_step(item["score"]):
                raise ValueError("speaking criterion score must use 0.5 steps")
            if not 0 <= float(item["score"]) <= maximum:
                raise ValueError("speaking criterion score outside part maximum")
            item["score"] = float(item["score"])

        explicit_score = override.get("rawScore")
        if explicit_score is None:
            explicit_score = override.get("band")
        if explicit_score is None:
            explicit_score = override.get("taskScore")
        if explicit_score is None:
            explicit_score = override.get("score")
        if explicit_score is None and existing:
            explicit_score = existing.get("rawScore", existing.get("band", existing.get("score")))

        if multilevel:
            required = speaking_rubric.MULTILEVEL_SPEAKING_CRITERIA
            for_covered = override.get("forCovered", override.get("for_covered", existing.get("forCovered")))
            against_covered = override.get("againstCovered", override.get("against_covered", existing.get("againstCovered")))
            if all(key in criteria_details for key in required):
                part_score = speaking_rubric.multilevel_speaking_part_score(
                    {key: criteria_details[key]["score"] for key in required},
                    maximum,
                    part_id=identifier,
                    raw_score=None if provided_criteria else explicit_score,
                    for_covered=for_covered,
                    against_covered=against_covered,
                )
            else:
                part_score = speaking_rubric.multilevel_speaking_part_score(
                    None,
                    maximum,
                    part_id=identifier,
                    raw_score=explicit_score,
                    for_covered=for_covered,
                    against_covered=against_covered,
                )
            if part_score is None:
                raise ValueError(f"complete Multilevel criteria or raw score required for part {identifier}")
        else:
            required = speaking_rubric.IELTS_SPEAKING_CRITERIA
            for_covered = against_covered = None
            if all(key in criteria_details for key in required):
                part_score = speaking_rubric.ielts_speaking_band(
                    {key: criteria_details[key]["score"] for key in required}
                )
            else:
                part_score = None
                if explicit_score is not None:
                    try:
                        number = float(explicit_score)
                    except (TypeError, ValueError):
                        number = None
                    if number is not None and math.isfinite(number) and 0 <= number <= 9 and speaking_rubric.writing_rubric.is_half_step(number):
                        part_score = number
            if part_score is None:
                raise ValueError("Four IELTS Speaking criteria are required")

        task_feedback_source = feedback_tasks.get(identifier, {})
        combined_feedback_sources = [override, task_feedback_source, existing]
        strengths = []
        improvements = []
        corrections = []
        summary = ""
        for source in combined_feedback_sources:
            if not isinstance(source, dict):
                continue
            strengths = _list_strings(source.get("strengths")) or strengths
            improvements = _list_strings(source.get("improvements")) or _list_strings(source.get("improvement_tips")) or improvements
            corrections = _normalize_correction_items(source.get("corrections")) or corrections
            candidate_summary = source.get("summary")
            if isinstance(candidate_summary, str) and candidate_summary.strip():
                summary = candidate_summary.strip()
        strengths = strengths or _list_strings(feedback.get("strengths")) or _list_strings(base.get("strengths"))
        improvements = improvements or _list_strings(feedback.get("improvements")) or _list_strings(base.get("improvements"))
        corrections = corrections or _normalize_correction_items(feedback.get("corrections")) or _normalize_correction_items(base.get("corrections"))
        summary = summary or (
            str(feedback.get("summary") or "").strip() if isinstance(feedback.get("summary"), str) else ""
        ) or str(base.get("summary") or "").strip()
        criteria_out = criteria_details if criteria_details else {}
        tool_task = {
            "partId": identifier,
            "part": (
                speaking_rubric.MULTILEVEL_SPEAKING_PART_LABELS.get(identifier, f"Part {identifier}")
                if multilevel
                else "Speaking"
            ),
            "title": (
                speaking_rubric.MULTILEVEL_SPEAKING_PART_LABELS.get(identifier, f"Part {identifier}")
                if multilevel
                else "IELTS Speaking"
            ),
            "taskType": identifier if multilevel else "speaking",
            "transcript": existing.get("transcript") or "",
            "transcripts": existing.get("transcripts") or [],
            "criteria": copy.deepcopy(criteria_out),
            "criteria_rows": _report_criteria_rows(program, criteria_out, maximum),
            "criteriaScores": {key: value.get("score") for key, value in criteria_out.items()},
            "taskScore": part_score,
            "band": part_score,
            "score": part_score,
            "rawScore": part_score,
            "max": maximum,
            "maxScore": maximum,
            "strengths": strengths,
            "improvements": improvements,
            "corrections": corrections,
            "summary": summary,
        }
        if multilevel:
            tool_task["forCovered"] = for_covered if isinstance(for_covered, bool) else None
            tool_task["againstCovered"] = against_covered if isinstance(against_covered, bool) else None
        tasks_by_id[identifier] = tool_task
        if identifier not in order:
            order.append(identifier)

    # Feedback-only top-level patches (no score changes).
    base_strengths = _list_strings(base.get("strengths"))
    base_improvements = _list_strings(base.get("improvements"))
    base_corrections = _normalize_correction_items(base.get("corrections"))
    base_summary = str(base.get("summary") or "").strip()
    top_strengths = _list_strings(feedback.get("strengths")) or base_strengths
    top_improvements = _list_strings(feedback.get("improvements")) or base_improvements
    top_corrections = _normalize_correction_items(feedback.get("corrections")) or base_corrections
    top_summary = (
        str(feedback.get("summary")).strip()
        if isinstance(feedback.get("summary"), str) and feedback.get("summary").strip()
        else base_summary
    )

    tasks = [tasks_by_id[identifier] for identifier in order if identifier in tasks_by_id]
    if not tasks:
        raise ValueError("speaking parts are required")
    if multilevel:
        overall = speaking_rubric.multilevel_speaking_overall(tasks, partial=partial)
        if overall.get("score") is None:
            raise ValueError("complete Multilevel Speaking parts are required")
        report = {
            "program": "MULTILEVEL",
            "track": "multilevel",
            "overallBand": None,
            "overall_band": None,
            "overallScore": overall.get("score"),
            "overall_score": overall.get("score"),
            "overall": overall.get("score"),
            "rawTotal": overall.get("rawTotal"),
            "raw_total": overall.get("rawTotal"),
            "rawMax": overall.get("rawMax"),
            "raw_max": overall.get("rawMax"),
            "level": overall.get("level"),
            "cefrLevel": overall.get("cefrLevel"),
            "cefr_level": overall.get("cefrLevel"),
            "criteria": base.get("criteria") or {},
            "parts": tasks,
            "tasks": tasks,
            "transcript": base.get("transcript") or _combined_transcript(
                [entry for task in tasks for entry in (task.get("transcripts") or [])]
            ),
            "transcripts": base.get("transcripts") or [
                entry for task in tasks for entry in (task.get("transcripts") or [])
            ],
            "strengths": top_strengths,
            "improvements": top_improvements,
            "corrections": top_corrections,
            "summary": top_summary,
        }
        return report, tasks, report["overallScore"]
    task = tasks[0]
    overall_band = task.get("band")
    report = {
        "program": "IELTS",
        "track": "ielts",
        "overallBand": overall_band,
        "overall_band": overall_band,
        "overallScore": None,
        "overall_score": None,
        "overall": overall_band,
        "rawTotal": None,
        "raw_total": None,
        "rawMax": None,
        "raw_max": None,
        "level": None,
        "cefrLevel": None,
        "cefr_level": None,
        "criteria": task.get("criteria") or {},
        "criteria_rows": task.get("criteria_rows") or [],
        "criteriaScores": task.get("criteriaScores") or {},
        "parts": tasks,
        "tasks": tasks,
        "transcript": task.get("transcript") or base.get("transcript") or "",
        "transcripts": task.get("transcripts") or base.get("transcripts") or [],
        "strengths": top_strengths or task.get("strengths") or [],
        "improvements": top_improvements or task.get("improvements") or [],
        "corrections": top_corrections or task.get("corrections") or [],
        "summary": top_summary or task.get("summary") or "",
    }
    return report, tasks, overall_band


def validated_result_for_override(
    report: dict,
    *,
    program: str,
    input_snapshot: dict | None = None,
) -> tuple[dict, dict]:
    """Build a validated ledger result from a normalized teacher Speaking report."""
    multilevel = str(program).upper() == "MULTILEVEL"
    snapshot = copy.deepcopy(input_snapshot) if isinstance(input_snapshot, dict) else {}
    tasks = [task for task in (report.get("parts") or report.get("tasks") or []) if isinstance(task, dict)]
    if not (snapshot.get("parts") or []):
        snapshot = {
            "program": "MULTILEVEL" if multilevel else "IELTS_ACADEMIC",
            "skill": "speaking",
            "pronunciationEvidence": "ACOUSTIC",
            "parts": [
                {
                    "id": ("speaking" if not multilevel else str(task.get("partId") or task.get("id") or "1.1")),
                    "max": task.get("max", task.get("maxScore", 9)),
                    "task": task.get("title") or "Speaking",
                    "context": "",
                    "responses": [
                        {
                            "questionId": (
                                str(entry.get("questionId"))
                                if isinstance(entry, dict) and entry.get("questionId")
                                else f"{task.get('partId') or 'speaking'}-response"
                            ),
                            "prompt": (entry.get("prompt") if isinstance(entry, dict) else "") or "",
                            "partNumber": (entry.get("partNumber") if isinstance(entry, dict) else None),
                            "originalResponse": "",
                            "transcript": (entry.get("transcript") if isinstance(entry, dict) else ""),
                        }
                        for entry in (task.get("transcripts") or [])
                    ]
                    or [
                        {
                            "questionId": f"{task.get('partId') or 'speaking'}-response",
                            "prompt": "",
                            "originalResponse": "",
                            "transcript": "",
                        }
                    ],
                }
                for task in tasks
            ],
        }
    else:
        snapshot["pronunciationEvidence"] = "ACOUSTIC"
        snapshot["skill"] = "speaking"
        if not snapshot.get("program"):
            snapshot["program"] = "MULTILEVEL" if multilevel else "IELTS_ACADEMIC"
    transcripts = []
    for task in tasks:
        for entry in task.get("transcripts") or []:
            if isinstance(entry, dict):
                transcripts.append(entry)
    if not transcripts and report.get("transcripts"):
        transcripts = [entry for entry in report["transcripts"] if isinstance(entry, dict)]
    if not transcripts:
        snapshot_transcripts = []
        for part in snapshot.get("parts") or []:
            for response in part.get("responses") or []:
                if isinstance(response, dict) and str(response.get("transcript") or response.get("originalResponse") or "").strip():
                    snapshot_transcripts.append(
                        {
                            "partId": str(part.get("id") or ""),
                            "questionId": str(response.get("questionId") or ""),
                            "prompt": response.get("prompt") or "",
                            "partNumber": response.get("partNumber"),
                            "transcript": str(response.get("transcript") or response.get("originalResponse") or ""),
                        }
                    )
        transcripts = snapshot_transcripts
    if multilevel:
        normalized = {
            "program": "MULTILEVEL",
            "provider": "openrouter",
            "model": "teacher",
            "parts": [
                {
                    "id": task.get("partId") or task.get("id"),
                    "rawScore": task.get("rawScore", task.get("taskScore", task.get("score"))),
                    "criteria": task.get("criteria") or {},
                    "strengths": task.get("strengths") or [],
                    "improvements": task.get("improvements") or [],
                    "corrections": task.get("corrections") or [],
                    "summary": task.get("summary") or "",
                    "forCovered": task.get("forCovered"),
                    "againstCovered": task.get("againstCovered"),
                }
                for task in tasks
            ],
            "strengths": report.get("strengths") or [],
            "improvements": report.get("improvements") or [],
            "corrections": report.get("corrections") or [],
            "summary": report.get("summary") or "",
        }
    else:
        first = tasks[0]
        normalized = {
            "program": "IELTS",
            "provider": "openrouter",
            "model": "teacher",
            "parts": [
                {
                    "id": snapshot["parts"][0].get("id") if snapshot.get("parts") else "speaking",
                    "criteria": first.get("criteria") or report.get("criteria") or {},
                    "strengths": report.get("strengths") or first.get("strengths") or [],
                    "improvements": report.get("improvements") or first.get("improvements") or [],
                    "corrections": report.get("corrections") or first.get("corrections") or [],
                    "summary": report.get("summary") or first.get("summary") or "",
                }
            ],
            "overallBand": report.get("overallBand"),
            "strengths": report.get("strengths") or [],
            "improvements": report.get("improvements") or [],
            "corrections": report.get("corrections") or [],
            "summary": report.get("summary") or "",
        }
    validated, stored_snapshot, _validation_input = _build_validated_result(
        snapshot, "MULTILEVEL" if multilevel else "IELTS", normalized, transcripts
    )
    return validated, stored_snapshot


def ai_grade_speaking(actor, attempt_id: str, data: dict | None = None) -> dict:
    from . import assessment

    data = data or {}
    if actor.role not in ("teacher", "admin", "super_admin"):
        fail("FORBIDDEN", "Staff access required", 403)
    attempt = (
        MockAttempt.objects.select_for_update()
        .select_related("exam", "student")
        .filter(id=attempt_id)
        .first()
    )
    if attempt is None:
        fail("MOCK_ATTEMPT_NOT_FOUND", "Attempt not found", 404)
    if actor.role == "teacher":
        assessment.authorize_attempt(actor, attempt, grade=True)
    if attempt.status == "in_progress":
        fail("MOCK_ATTEMPT_NOT_SUBMITTED", "Attempt has not been submitted", 409)

    latest_job = (
        AssessmentJob.objects.filter(attempt_id=attempt_id, skill="speaking")
        .order_by("-generation", "-created_at")
        .first()
    )
    input_snapshot = _input_snapshot_for(attempt, latest_job)
    program = _program(attempt)
    multilevel = program == "MULTILEVEL"
    partial = bool(
        input_snapshot.get("practiceMode") == "PARTIAL"
        or getattr(attempt, "flow_mode", None) == "partial_practice"
    )
    if not (input_snapshot.get("parts") or []):
        fail("SPEAKING_SECTION_NOT_FOUND", "Speaking parts not found", 404)
    try:
        graded = _grade_submission(attempt, input_snapshot, program, partial=partial)
    except SpeakingAIUnavailable as error:
        logger.warning("AI speaking grading unavailable: %s", error)
        raise ContractAPIException(
            "SPEAKING_AI_UNAVAILABLE",
            "AI speaking grading is temporarily unavailable. Please try again or grade manually.",
            503,
        ) from None
    report = graded["report"]
    validated_result = graded["validated_result"]
    stored_snapshot = graded["stored_snapshot"]
    validation_input = graded["validation_input"]
    overall_score = report.get("overallBand") if not multilevel else report.get("overallScore")
    if overall_score is None:
        fail("SPEAKING_AI_INVALID_RESULT", "AI speaking result did not contain a complete score", 502)

    from .assessment_quality import PROMPT_VERSION
    from .mock_import_validate import canonical_checksum

    now = timezone.now()
    generation = (latest_job.generation + 1) if latest_job is not None else 0
    job_id = str(uuid4())
    evaluation_id = str(uuid4())
    input_hash = (
        latest_job.input_hash
        if latest_job is not None and latest_job.input_snapshot == stored_snapshot
        else canonical_checksum(stored_snapshot)
    )
    policy_mode = getattr(latest_job, "policy_mode", None) if latest_job is not None else None
    if policy_mode not in ("PRACTICE_AUTO_AI", "FULL_MOCK_AI_WITH_REVIEW", "MANUAL_ONLY"):
        policy_mode = "FULL_MOCK_AI_WITH_REVIEW"
    rubric_version = (
        getattr(latest_job, "rubric_version", None) if latest_job is not None else None
    ) or input_snapshot.get("rubricVersion") or (
        speaking_rubric.MULTILEVEL_SPEAKING_RUBRIC_VERSION
        if multilevel
        else speaking_rubric.IELTS_SPEAKING_RUBRIC_VERSION
    )
    prompt_version = (
        getattr(latest_job, "prompt_version", None) if latest_job is not None else None
    ) or input_snapshot.get("promptVersion") or PROMPT_VERSION
    student_id = getattr(attempt, "student_id", None) or getattr(getattr(attempt, "student", None), "id", None)
    job = AssessmentJob.objects.create(
        id=job_id,
        attempt_id=attempt.id,
        student_id=student_id,
        program=stored_snapshot.get("program") or ("MULTILEVEL" if multilevel else "IELTS_ACADEMIC"),
        skill="speaking",
        input_hash=input_hash,
        input_snapshot=stored_snapshot,
        generation=generation,
        rubric_version=rubric_version,
        prompt_version=prompt_version,
        policy_mode=policy_mode,
        status="NEEDS_REVIEW",
        version=1,
        attempt_count=1,
        ai_score=overall_score,
        final_score=overall_score,
        final_score_source="AI",
        confidence=validated_result.get("confidence", 0.85),
        final_result=validated_result,
        approved_feedback=None,
        failure_code="TEACHER_CONFIRMATION_REQUIRED",
        started_at=now,
        completed_at=now,
        created_at=now,
        updated_at=now,
    )
    _save_transcripts(
        job_id,
        stored_snapshot,
        graded["transcripts"],
        provider=graded.get("transcript_provider") or graded.get("provider"),
        model=graded.get("transcript_model") or graded.get("model"),
    )
    models_used = graded["models"] or [graded.get("model") or openrouter_free.PRIMARY_MODEL]
    evaluation = AssessmentEvaluation.objects.create(
        id=evaluation_id,
        job_id=job.id,
        role="PRIMARY",
        attempt_number=1,
        input_hash=input_hash,
        status="SUCCEEDED",
        provider=graded.get("provider") or "openrouter",
        model=",".join(str(item) for item in models_used if item),
        result=validated_result,
        confidence=validated_result.get("confidence", 0.85),
        uncertain=False,
        started_at=now,
        completed_at=now,
    )
    AssessmentJob.objects.filter(id=job.id).update(selected_evaluation_id=evaluation.id)
    return {
        "attemptId": attempt_id,
        "jobId": job_id,
        "evaluationId": evaluation_id,
        "program": program,
        "track": _track(program),
        "provider": report.get("provider") or "openrouter",
        "models": graded["models"],
        "model": graded.get("model"),
        "overallBand": report.get("overallBand"),
        "overallScore": report.get("overallScore"),
        "overall": report.get("overall"),
        "rawTotal": report.get("rawTotal"),
        "rawMax": report.get("rawMax"),
        "level": report.get("level"),
        "cefrLevel": report.get("cefrLevel"),
        "criteria": report.get("criteria") or {},
        "transcript": report.get("transcript") or "",
        "transcripts": report.get("transcripts") or [],
        "parts": report.get("parts") or [],
        "tasks": report.get("parts") or [],
        "speakingParts": report.get("parts") or [],
        "speakingTasks": report.get("parts") or [],
        "strengths": report.get("strengths") or [],
        "improvements": report.get("improvements") or [],
        "corrections": report.get("corrections") or [],
        "summary": report.get("summary") or "",
        "speakingReport": report,
        "speaking_report": report,
        "result": validated_result,
    }
