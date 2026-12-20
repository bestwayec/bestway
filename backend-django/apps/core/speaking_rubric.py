"""Shared rubric rules for IELTS and Multilevel (CEFR) Speaking grading.

IELTS Speaking uses the four official criteria on 0.0-9.0 in half-band steps and
the overall Speaking band is the mean of the four criteria rounded to 0.5.
Multilevel Speaking keeps the platform's four parts (1.1, 1.2, 2, 3) on native
half-point scales (5, 5, 5, 6 -> 21 raw) with the platform's diagnostic criteria
and converts the raw total through the official /75 Speaking table.
"""
from __future__ import annotations

import math
from typing import Any, Iterable, Mapping

from . import writing_rubric

IELTS_SPEAKING_CRITERIA = (
    "fluencyCoherence",
    "lexicalResource",
    "grammaticalRange",
    "pronunciation",
)
IELTS_SPEAKING_KEYS = ("fluency", "lexical", "grammar", "pronunciation")
IELTS_DISPLAY_TO_KEY = {
    "fluencyCoherence": "fluency",
    "lexicalResource": "lexical",
    "grammaticalRange": "grammar",
    "pronunciation": "pronunciation",
}
IELTS_KEY_TO_DISPLAY = {value: key for key, value in IELTS_DISPLAY_TO_KEY.items()}
IELTS_SPEAKING_LABELS = {
    "fluencyCoherence": ("FC", "Fluency and Coherence"),
    "lexicalResource": ("LR", "Lexical Resource"),
    "grammaticalRange": ("GRA", "Grammatical Range and Accuracy"),
    "pronunciation": ("P", "Pronunciation"),
}

MULTILEVEL_SPEAKING_CRITERIA = (
    "taskCoverage",
    "grammar",
    "vocabulary",
    "cohesion",
    "ideaDevelopment",
)
MULTILEVEL_SPEAKING_LABELS = {
    "taskCoverage": "Task Coverage & Content",
    "grammar": "Grammatical Accuracy & Range",
    "vocabulary": "Lexical Resource & Vocabulary",
    "cohesion": "Coherence & Organization",
    "ideaDevelopment": "Idea Development & Relevance",
}
MULTILEVEL_SPEAKING_PART_IDS = ("1.1", "1.2", "2", "3")
MULTILEVEL_SPEAKING_PART_MAX = {"1.1": 5, "1.2": 5, "2": 5, "3": 6}
MULTILEVEL_SPEAKING_PART_LABELS = {
    "1.1": "Part 1.1",
    "1.2": "Part 1.2",
    "2": "Part 2",
    "3": "Part 3",
}
MULTILEVEL_SPEAKING_RAW_MAX = 21
MULTILEVEL_SPEAKING_RUBRIC_VERSION = "MULTILEVEL_SPEAKING_RUBRIC_V2"
IELTS_SPEAKING_RUBRIC_VERSION = "IELTS_SPEAKING_RUBRIC_V1"

_IELTS_ALIASES = {
    "fluencycoherence": "fluencyCoherence",
    "fluencyandcoherence": "fluencyCoherence",
    "fluency": "fluencyCoherence",
    "fc": "fluencyCoherence",
    "lexicalresource": "lexicalResource",
    "lexical": "lexicalResource",
    "vocabulary": "lexicalResource",
    "lr": "lexicalResource",
    "grammaticalrange": "grammaticalRange",
    "grammaticalrangeandaccuracy": "grammaticalRange",
    "grammar": "grammaticalRange",
    "gra": "grammaticalRange",
    "pronunciation": "pronunciation",
    "p": "pronunciation",
}
_MULTILEVEL_ALIASES = {
    "taskcoverage": "taskCoverage",
    "content": "taskCoverage",
    "taskfulfilment": "taskCoverage",
    "taskfulfillment": "taskCoverage",
    "grammar": "grammar",
    "grammaticalrange": "grammar",
    "grammaticalaccuracy": "grammar",
    "vocabulary": "vocabulary",
    "lexicalresource": "vocabulary",
    "lexical": "vocabulary",
    "cohesion": "cohesion",
    "coherence": "cohesion",
    "organization": "cohesion",
    "organisation": "cohesion",
    "fluencycohesion": "cohesion",
    "ideadevelopment": "ideaDevelopment",
    "development": "ideaDevelopment",
    "ideas": "ideaDevelopment",
    "relevance": "ideaDevelopment",
}


def _token(value: Any) -> str:
    return writing_rubric._token(value)


def _aliases_for(keys: Iterable[str]) -> tuple[dict[str, str], dict[str, str]]:
    keys = tuple(keys)
    if set(keys) <= set(MULTILEVEL_SPEAKING_CRITERIA):
        alias = dict(_MULTILEVEL_ALIASES)
        display = {key: key for key in keys}
    else:
        alias = dict(_IELTS_ALIASES)
        display = dict(IELTS_KEY_TO_DISPLAY)
    # Canonical keys always map to themselves.
    for key in keys:
        alias.setdefault(_token(key), key)
    return alias, display


def _coerce_score(value: Any, maximum: float, *, round_to_half: bool = True) -> float:
    if isinstance(value, Mapping):
        value = value.get("score", value.get("band"))
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError("score must be a number")
    number = float(value)
    if not math.isfinite(number) or not 0 <= number <= float(maximum):
        raise ValueError("score outside the rubric scale")
    if round_to_half and not writing_rubric.is_half_step(number):
        number = float(writing_rubric.round_half(number, maximum=maximum) or 0.0)
    return number


def _justification(value: Any) -> str:
    if isinstance(value, Mapping):
        return str(
            value.get("justification")
            or value.get("comment")
            or value.get("feedback")
            or value.get("reason")
            or value.get("explanation")
            or ""
        ).strip()
    return ""


def extract_criteria_details(
    raw: Mapping[str, Any] | None,
    keys: Iterable[str],
    *,
    maximum: float,
    require_all: bool = True,
) -> dict[str, dict[str, Any]]:
    """Extract criterion scores and justifications from flat or nested provider JSON."""
    keys = tuple(keys)
    source = raw if isinstance(raw, Mapping) else {}
    nested = source.get("criteria") if isinstance(source.get("criteria"), Mapping) else {}
    aliases, _display = _aliases_for(keys)
    justification_maps = []
    for map_key in ("criteria_justifications", "criteriaJustifications", "justifications", "evidence"):
        for container in (nested, source):
            value = container.get(map_key) if isinstance(container, Mapping) else None
            if isinstance(value, Mapping):
                justification_maps.append(value)

    output: dict[str, dict[str, Any]] = {}
    for key in keys:
        wanted = {_token(key)} | {token for token, target in aliases.items() if target == key}
        found = False
        score_value: float | None = None
        justification = ""
        for container in (nested, source):
            if not isinstance(container, Mapping):
                continue
            for actual, value in container.items():
                if _token(actual) not in wanted:
                    continue
                try:
                    score_value = _coerce_score(value, maximum)
                except ValueError:
                    continue
                justification = _justification(value)
                found = True
                break
            if found:
                break
        if not found and not require_all:
            continue
        if not found:
            raise ValueError(f"missing criterion {key}")
        if not justification:
            for mapping in justification_maps:
                for actual, value in mapping.items():
                    if _token(actual) in wanted and isinstance(value, str) and value.strip():
                        justification = value.strip()
                        break
                if justification:
                    break
        if not justification:
            for suffix in ("_justification", "Justification", "_feedback", "_evidence"):
                for container in (nested, source):
                    if isinstance(container, Mapping):
                        candidate = container.get(key + suffix)
                        if isinstance(candidate, str) and candidate.strip():
                            justification = candidate.strip()
                            break
                if justification:
                    break
        output[key] = {"score": score_value, "justification": justification}
    return output


def normalize_criteria(
    raw: Mapping[str, Any] | None,
    keys: Iterable[str],
    *,
    maximum: float = 9,
    require_all: bool = False,
) -> dict[str, float]:
    details = extract_criteria_details(raw, keys, maximum=maximum, require_all=require_all)
    return {key: float(item["score"]) for key, item in details.items()}


def normalize_ielts_speaking_criteria(
    raw: Mapping[str, Any] | None,
    *,
    maximum: float = 9,
) -> dict[str, float]:
    return normalize_criteria(raw, IELTS_SPEAKING_CRITERIA, maximum=maximum, require_all=True)


def ielts_speaking_band(criteria: Mapping[str, Any] | None) -> float | None:
    """Mean of the four IELTS Speaking criteria rounded to the nearest 0.5."""
    try:
        scores = normalize_ielts_speaking_criteria(criteria, maximum=9)
    except ValueError:
        # Also accept a raw provider object that carries nested criteria.
        try:
            scores = normalize_criteria(criteria, IELTS_SPEAKING_CRITERIA, maximum=9, require_all=True)
        except ValueError:
            return None
    if any(key not in scores for key in IELTS_SPEAKING_CRITERIA):
        return None
    return writing_rubric.round_half(sum(scores.values()) / 4.0, maximum=9)


def multilevel_speaking_part_score(
    criteria: Mapping[str, Any] | None,
    maximum: float,
    *,
    part_id: str | None = None,
    raw_score: Any = None,
    for_covered: Any = None,
    against_covered: Any = None,
) -> float | None:
    """Derive one Multilevel Speaking part score (native /5, /5, /5 or /6)."""
    max_score = float(maximum)
    derived = None
    try:
        details = extract_criteria_details(
            {"criteria": criteria} if isinstance(criteria, Mapping) and "criteria" not in criteria and any(
                _token(key) in _IELTS_ALIASES or _token(key) in _MULTILEVEL_ALIASES for key in criteria
            ) else criteria,
            MULTILEVEL_SPEAKING_CRITERIA,
            maximum=max_score,
            require_all=True,
        )
        derived = float(writing_rubric.round_half(
            sum(float(item["score"]) for item in details.values()) / len(MULTILEVEL_SPEAKING_CRITERIA),
            maximum=max_score,
        ) or 0.0)
    except ValueError:
        derived = None
    explicit = raw_score
    if explicit is not None:
        try:
            score = _coerce_score(explicit, max_score)
        except ValueError:
            if derived is None:
                return None
            score = derived
    elif derived is not None:
        score = derived
    else:
        return None
    if str(part_id or "") == "3" and score >= 6.0 and not (for_covered is True and against_covered is True):
        score = min(score, 5.5)
    return float(score)


def _part_value(item: Any) -> tuple[str | None, float | None, float | None, dict[str, Any] | None]:
    if not isinstance(item, Mapping):
        return None, None, None, None
    identifier = str(item.get("id") or item.get("partId") or item.get("part") or "") or None
    maximum = item.get("max", item.get("maxScore"))
    if maximum is None and identifier in MULTILEVEL_SPEAKING_PART_MAX:
        maximum = MULTILEVEL_SPEAKING_PART_MAX[identifier]
    maximum = float(maximum) if isinstance(maximum, (int, float)) and not isinstance(maximum, bool) else None
    criteria = item.get("criteria") if isinstance(item.get("criteria"), Mapping) else None
    explicit = item.get("rawScore")
    if explicit is None:
        explicit = item.get("taskScore", item.get("band", item.get("score")))
    score = None
    if maximum is not None:
        if criteria is not None:
            score = multilevel_speaking_part_score(
                criteria,
                maximum,
                part_id=identifier,
                raw_score=explicit,
                for_covered=item.get("forCovered", item.get("for_covered")),
                against_covered=item.get("againstCovered", item.get("against_covered")),
            )
        elif explicit is not None:
            try:
                score = _coerce_score(explicit, maximum)
            except ValueError:
                score = None
    return identifier, score, maximum, criteria


def multilevel_speaking_overall(parts: Iterable[Any], *, partial: bool = False) -> dict[str, Any]:
    """Compute Multilevel Speaking raw total, /75 standard score and CEFR level."""
    from .mock_scoring import MULTILEVEL_BELOW_B1, convert_expert, multilevel_level

    rows = []
    raw_total = 0.0
    raw_max = 0.0
    known_max = True
    seen: set[str] = set()
    for item in parts:
        identifier, value, maximum, criteria = _part_value(item)
        if value is None:
            return {
                "score": None,
                "standardScore": None,
                "rawTotal": None,
                "rawMax": None,
                "level": None,
                "cefrLevel": None,
                "parts": rows,
            }
        if identifier:
            seen.add(str(identifier))
        raw_total += value
        if maximum is not None:
            raw_max += maximum
        else:
            known_max = False
        rows.append({"id": identifier, "score": value, "max": maximum, **({"criteria": criteria} if criteria else {})})
    raw_total = float(writing_rubric.round_half(raw_total, maximum=MULTILEVEL_SPEAKING_RAW_MAX) or 0.0)
    if not known_max:
        raw_max = float(MULTILEVEL_SPEAKING_RAW_MAX) if len(rows) == 4 else raw_total
    complete = not partial and set(MULTILEVEL_SPEAKING_PART_IDS) <= seen
    if not complete:
        return {
            "score": raw_total,
            "standardScore": None,
            "rawTotal": raw_total,
            "rawMax": raw_max,
            "level": None,
            "cefrLevel": None,
            "parts": rows,
        }
    capped = min(max(raw_total, 0.0), float(MULTILEVEL_SPEAKING_RAW_MAX))
    standard = convert_expert("speaking", capped)
    level = multilevel_level(standard)
    return {
        "score": standard,
        "standardScore": standard,
        "rawTotal": raw_total,
        "rawMax": raw_max,
        "level": level,
        "cefrLevel": "A2" if level == MULTILEVEL_BELOW_B1 else level,
        "parts": rows,
    }


def normalize_feedback(raw: Mapping[str, Any] | None) -> dict[str, Any]:
    source = raw if isinstance(raw, Mapping) else {}
    strengths_value = source.get("strengths") if source.get("strengths") is not None else source.get("overallStrengths")
    improvements_value = None
    for key in ("improvements", "improvement_tips", "improvementTips", "tips", "recommended_practice", "weaknesses", "issues"):
        if source.get(key) is not None:
            improvements_value = source.get(key)
            break
    summary_value = ""
    for key in ("summary", "feedback", "overall_comment", "overallComment"):
        candidate = source.get(key)
        if isinstance(candidate, str) and candidate.strip():
            summary_value = candidate.strip()
            break
    return {
        "strengths": writing_rubric._clean_strings(strengths_value, limit=5),
        "improvements": writing_rubric._clean_strings(improvements_value, limit=5),
        "corrections": writing_rubric._parse_corrections(source),
        "summary": summary_value,
    }


def _extract_transcript_entries(raw: Mapping[str, Any]) -> dict[str, Any]:
    entries = raw.get("transcripts") if isinstance(raw.get("transcripts"), list) else None
    if entries is None and isinstance(raw.get("transcript"), list):
        entries = raw.get("transcript")
    text = raw.get("transcript") if isinstance(raw.get("transcript"), str) else ""
    if not text and isinstance(entries, list):
        parts = []
        for item in entries:
            if isinstance(item, Mapping):
                spoken = str(item.get("text") or item.get("transcript") or "").strip()
                if spoken:
                    label = str(item.get("part") or item.get("partId") or item.get("questionId") or "").strip()
                    parts.append(f"{label}: {spoken}" if label else spoken)
            elif isinstance(item, str) and item.strip():
                parts.append(item.strip())
        text = "\n\n".join(parts)
    return {"transcript": text, "transcripts": list(entries or [])}


def normalize_provider_speaking(
    raw: Mapping[str, Any] | None,
    *,
    program: str = "IELTS",
    part_specs: Iterable[Mapping[str, Any]] | None = None,
    model: str = "pending",
) -> dict[str, Any]:
    """Validate and normalise an IELTS or Multilevel Speaking provider response."""
    if not isinstance(raw, Mapping):
        raise ValueError("speaking evaluation must be an object")
    multilevel = str(program).upper() == "MULTILEVEL"
    specs = [dict(spec) for spec in (part_specs or []) if isinstance(spec, Mapping)]
    if not specs:
        if multilevel:
            specs = [
                {"id": part_id, "max": MULTILEVEL_SPEAKING_PART_MAX[part_id]}
                for part_id in MULTILEVEL_SPEAKING_PART_IDS
            ]
        else:
            specs = [{"id": "speaking", "max": 9}]
    top_feedback = normalize_feedback(raw)
    transcript_payload = _extract_transcript_entries(raw)
    parts_out: list[dict[str, Any]] = []

    if not multilevel:
        details = extract_criteria_details(
            raw,
            IELTS_SPEAKING_CRITERIA,
            maximum=9,
            require_all=True,
        )
        flat = {key: float(value["score"]) for key, value in details.items()}
        overall = float(writing_rubric.round_half(sum(flat.values()) / 4.0, maximum=9) or 0.0)
        raw_part = next(
            (
                part for part in (raw.get("parts") if isinstance(raw.get("parts"), list) else [])
                if isinstance(part, Mapping)
            ),
            {},
        )
        part_feedback = normalize_feedback(raw_part)
        feedback = {
            "strengths": part_feedback["strengths"] or top_feedback["strengths"],
            "improvements": part_feedback["improvements"] or top_feedback["improvements"],
            "corrections": part_feedback["corrections"] or top_feedback["corrections"],
            "summary": part_feedback["summary"] or top_feedback["summary"],
        }
        part = dict(
            specs[0],
            id=str(specs[0].get("id") or "speaking"),
            max=9,
            maxScore=9,
            score=overall,
            band=overall,
            taskScore=overall,
            rawScore=overall,
            criteria=details,
            **feedback,
        )
        parts_out.append(part)
        return {
            "program": "IELTS",
            "provider": "openrouter",
            "model": model,
            "overall_band": overall,
            "overallBand": overall,
            "overall_score": None,
            "overallScore": None,
            "raw_total": None,
            "rawTotal": None,
            "raw_max": None,
            "rawMax": None,
            "level": None,
            "cefr_level": None,
            "cefrLevel": None,
            "criteria": details,
            "parts": parts_out,
            "strengths": top_feedback["strengths"] or feedback["strengths"],
            "improvements": top_feedback["improvements"] or feedback["improvements"],
            "corrections": top_feedback["corrections"] or feedback["corrections"],
            "summary": top_feedback["summary"] or feedback["summary"],
            **transcript_payload,
        }

    raw_parts = raw.get("parts") if isinstance(raw.get("parts"), list) else []
    raw_by_id = {}
    for index, item in enumerate(raw_parts):
        if not isinstance(item, Mapping):
            continue
        key = str(item.get("id") or item.get("partId") or item.get("part") or "")
        if key:
            raw_by_id[key] = item
        raw_by_id.setdefault(f"__index_{index}", item)
    for spec_index, spec in enumerate(specs):
        part_id = str(spec.get("id") or MULTILEVEL_SPEAKING_PART_IDS[spec_index])
        maximum = float(spec.get("max") or MULTILEVEL_SPEAKING_PART_MAX.get(part_id, 5))
        part_raw = raw_by_id.get(part_id)
        if part_raw is None and len(specs) == 1 and not raw_parts:
            part_raw = raw
        if part_raw is None and raw_parts and part_id not in raw_by_id:
            # Tolerate provider ordering without explicit ids only when exact count matches.
            if len(raw_parts) == len(specs) and spec_index < len(raw_parts) and isinstance(raw_parts[spec_index], Mapping):
                part_raw = raw_parts[spec_index]
        if not isinstance(part_raw, Mapping):
            raise ValueError(f"missing speaking part {part_id}")
        details = extract_criteria_details(
            part_raw,
            MULTILEVEL_SPEAKING_CRITERIA,
            maximum=maximum,
            require_all=True,
        )
        criteria_scores = {key: float(value["score"]) for key, value in details.items()}
        explicit_raw = part_raw.get("rawScore")
        if explicit_raw is None:
            explicit_raw = part_raw.get("taskScore", part_raw.get("band", part_raw.get("score")))
        for_covered = part_raw.get("forCovered", part_raw.get("for_covered"))
        against_covered = part_raw.get("againstCovered", part_raw.get("against_covered"))
        score = multilevel_speaking_part_score(
            criteria_scores,
            maximum,
            part_id=part_id,
            raw_score=explicit_raw,
            for_covered=for_covered,
            against_covered=against_covered,
        )
        if score is None:
            raise ValueError(f"unable to score speaking part {part_id}")
        part_feedback = normalize_feedback(part_raw)
        part_transcript = _extract_transcript_entries(part_raw)
        part = {
            "id": part_id,
            "max": maximum,
            "maxScore": maximum,
            "score": score,
            "band": score,
            "taskScore": score,
            "rawScore": score,
            "criteria": details,
            "criteriaScores": criteria_scores,
            "strengths": part_feedback["strengths"] or top_feedback["strengths"],
            "improvements": part_feedback["improvements"] or top_feedback["improvements"],
            "corrections": part_feedback["corrections"] or top_feedback["corrections"],
            "summary": part_feedback["summary"] or top_feedback["summary"],
            "forCovered": for_covered if isinstance(for_covered, bool) else None,
            "againstCovered": against_covered if isinstance(against_covered, bool) else None,
        }
        if part_transcript["transcript"]:
            part["transcript"] = part_transcript["transcript"]
        if part_transcript["transcripts"]:
            part["transcripts"] = part_transcript["transcripts"]
        parts_out.append(part)

    overall = multilevel_speaking_overall(parts_out)
    if overall["score"] is None:
        raise ValueError("incomplete multilevel speaking result")
    # Aggregate criterion averages for convenient display.
    aggregate_criteria = {}
    for key in MULTILEVEL_SPEAKING_CRITERIA:
        values = [float(part["criteria"][key]["score"]) for part in parts_out if key in part["criteria"]]
        maximums = [float(part["max"]) for part in parts_out if key in part["criteria"]]
        if values:
            aggregate_criteria[key] = {
                "score": float(writing_rubric.round_half(sum(values) / len(values)) or 0.0),
                "justification": " ".join(
                    part["criteria"][key]["justification"]
                    for part in parts_out
                    if part["criteria"][key]["justification"]
                ).strip()[:800],
            }
    return {
        "program": "MULTILEVEL",
        "provider": "openrouter",
        "model": model,
        "overall_band": None,
        "overallBand": None,
        "overall_score": overall["score"],
        "overallScore": overall["score"],
        "raw_total": overall["rawTotal"],
        "rawTotal": overall["rawTotal"],
        "raw_max": overall["rawMax"],
        "rawMax": overall["rawMax"],
        "level": overall["level"],
        "cefr_level": overall["cefrLevel"],
        "cefrLevel": overall["cefrLevel"],
        "criteria": aggregate_criteria,
        "parts": parts_out,
        "strengths": top_feedback["strengths"],
        "improvements": top_feedback["improvements"],
        "corrections": top_feedback["corrections"],
        "summary": top_feedback["summary"],
        **transcript_payload,
    }
