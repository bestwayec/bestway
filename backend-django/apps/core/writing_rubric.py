"""Shared rubric rules for IELTS and Multilevel (CEFR) Writing grading.

All arithmetic is deterministic and lives on the server.  IELTS task bands are
the mean of the four criteria rounded to the nearest 0.5; the overall Writing
band weights Task 2 twice (Task 1 + 2 * Task 2) / 3 and rounds to 0.5.  A single
present task uses its own band.  Multilevel tasks are scored on four criteria
and converted from the /16 raw total with the platform's official conversion
table.
"""
from __future__ import annotations

import math
from typing import Any, Iterable, Mapping

IELTS_TASK1_CRITERIA = (
    "taskAchievement",
    "coherenceCohesion",
    "lexicalResource",
    "grammaticalRange",
)
IELTS_TASK2_CRITERIA = (
    "taskResponse",
    "coherenceCohesion",
    "lexicalResource",
    "grammaticalRange",
)
# Canonical storage keys used by the existing assessment ledger.
IELTS_CRITERIA_KEYS = ("ta", "cc", "lr", "gra")
MULTILEVEL_CRITERIA = ("content", "organization", "vocabulary", "grammar")
MULTILEVEL_CRITERIA_LABELS = {
    "content": "Content & Task Fulfilment",
    "organization": "Organization & Coherence",
    "vocabulary": "Vocabulary & Lexical Resource",
    "grammar": "Grammatical Accuracy & Range",
}
IELTS_CRITERIA_LABELS = {
    "ta": "Task Achievement / Task Response",
    "cc": "Coherence and Cohesion",
    "lr": "Lexical Resource",
    "gra": "Grammatical Range and Accuracy",
}
MULTILEVEL_TASK_IDS = {
    "informal_email": "Task 1.1",
    "formal_email": "Task 1.2",
    "publication": "Task 2",
}
MULTILEVEL_TASK_MAX = {"informal_email": 5, "formal_email": 5, "publication": 6}

_IELTS_ALIASES = {
    "ta": "ta",
    "taskachievement": "ta",
    "taskresponse": "ta",
    "tr": "ta",
    "cc": "cc",
    "coherencecohesion": "cc",
    "coherenceandcohesion": "cc",
    "cohesion": "cc",
    "organization": "cc",
    "organisation": "cc",
    "lr": "lr",
    "lexicalresource": "lr",
    "vocabulary": "lr",
    "gra": "gra",
    "grammaticalrange": "gra",
    "grammaticalrangeandaccuracy": "gra",
    "grammar": "gra",
}
_MULTILEVEL_ALIASES = {
    "content": "content",
    "taskcoverage": "content",
    "taskfulfilment": "content",
    "taskfulfillment": "content",
    "organization": "organization",
    "organisation": "organization",
    "cohesion": "organization",
    "coherence": "organization",
    "ideadevelopment": "organization",
    "vocabulary": "vocabulary",
    "lexicalresource": "vocabulary",
    "lexical": "vocabulary",
    "grammar": "grammar",
    "grammaticalaccuracy": "grammar",
    "grammaticalrange": "grammar",
    "grammaticalrangeandaccuracy": "grammar",
}


def _token(value: Any) -> str:
    return "".join(ch for ch in str(value or "").strip().lower() if ch.isalnum())


def js_round(value: float) -> int:
    return math.floor(value + 0.5)


def round_half(value: Any, *, maximum: float | None = None) -> float | None:
    """Round a finite score to the nearest 0.5 (half up, matching IELTS/JS)."""
    if isinstance(value, bool) or value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    if maximum is not None:
        number = max(0.0, min(float(maximum), number))
    return js_round(number * 2) / 2


def is_half_step(value: Any) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    number = float(value)
    return math.isfinite(number) and number * 2 == js_round(number * 2)


def _criteria_alias_map(criteria_keys: Iterable[str]) -> dict[str, str]:
    canonical = set(criteria_keys)
    if canonical <= set(MULTILEVEL_CRITERIA):
        return dict(_MULTILEVEL_ALIASES)
    return dict(_IELTS_ALIASES)


def _canonical_for(name: str, criteria_keys: Iterable[str]) -> str | None:
    alias = _criteria_alias_map(criteria_keys)
    token = _token(name)
    if token in alias and alias[token] in set(criteria_keys):
        return alias[token]
    # Support actual camelCase canonical keys (e.g. "coherenceCohesion").
    for key in criteria_keys:
        if _token(key) == token:
            return key
    return None


def _coerce_score(value: Any, maximum: float, *, round_to_half: bool = True) -> float:
    if isinstance(value, Mapping):
        value = value.get("score", value.get("band"))
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError("score must be a number")
    number = float(value)
    if not math.isfinite(number) or not 0 <= number <= float(maximum):
        raise ValueError("score outside the rubric scale")
    if round_to_half and not is_half_step(number):
        number = round_half(number, maximum=maximum)  # type: ignore[assignment]
    return number


def normalize_criteria(
    raw: Mapping[str, Any] | None,
    criteria_keys: Iterable[str],
    *,
    maximum: float = 9,
    require_all: bool = False,
    round_to_half: bool = True,
) -> dict[str, float]:
    """Return canonical criterion scores from flat or nested provider/rubric data."""
    keys = tuple(criteria_keys)
    source = raw if isinstance(raw, Mapping) else {}
    nested = source.get("criteria") if isinstance(source.get("criteria"), Mapping) else None
    output: dict[str, float] = {}
    for key in keys:
        matched = False
        for container in (nested, source):
            if not isinstance(container, Mapping):
                continue
            # Exact canonical key first, then aliases.
            candidates = [key] + [name for name, target in _criteria_alias_map(keys).items() if target == key]
            for candidate in candidates:
                for actual, value in container.items():
                    if actual == candidate or _token(actual) == _token(candidate):
                        output[key] = _coerce_score(value, maximum, round_to_half=round_to_half)
                        matched = True
                        break
                if matched:
                    break
            if matched:
                break
        if not matched and not require_all:
            continue
        if not matched and require_all:
            raise ValueError(f"missing criterion {key}")
    return output


def ielts_task_band(criteria: Mapping[str, Any] | None, task_type: str = "task1") -> float | None:
    """Mean of the four IELTS criteria rounded to the nearest half band."""
    scores = normalize_criteria(criteria, IELTS_CRITERIA_KEYS, maximum=9)
    if any(key not in scores for key in IELTS_CRITERIA_KEYS):
        return None
    return round_half(sum(scores[key] for key in IELTS_CRITERIA_KEYS) / 4.0, maximum=9)


def ielts_overall_writing_band(task1_band: Any, task2_band: Any = None) -> float | None:
    """Official IELTS Writing weighting: (Task 1 + 2 * Task 2) / 3 rounded to 0.5.

    When only one task is present, that task's band is used.
    """
    first = None if task1_band is None or isinstance(task1_band, bool) else float(task1_band)
    second = None if task2_band is None or isinstance(task2_band, bool) else float(task2_band)
    if first is None and second is None:
        return None
    if first is None:
        return round_half(second, maximum=9)
    if second is None:
        return round_half(first, maximum=9)
    return round_half((first + 2.0 * second) / 3.0, maximum=9)


def multilevel_task_score(criteria: Mapping[str, Any] | None, max_score: float) -> float | None:
    """Mean of the four Multilevel writing criteria rounded to 0.5 within the task maximum."""
    scores = normalize_criteria(criteria, MULTILEVEL_CRITERIA, maximum=max_score)
    if any(key not in scores for key in MULTILEVEL_CRITERIA):
        return None
    return round_half(sum(scores[key] for key in MULTILEVEL_CRITERIA) / 4.0, maximum=max_score)


def multilevel_cefr(standard_score: float) -> str:
    """Display CEFR level of a Multilevel Writing standard score (0-75): A2/B1/B2/C1."""
    from .mock_scoring import MULTILEVEL_BELOW_B1, multilevel_level

    level = multilevel_level(float(standard_score))
    return "A2" if level == MULTILEVEL_BELOW_B1 else level


def _multilevel_task_value(item: Any) -> tuple[str | None, float | None, float | None, dict[str, float] | None]:
    if isinstance(item, Mapping):
        identifier = str(item.get("id") or "") or None
        maximum = item.get("max")
        if maximum is None:
            maximum = item.get("maxScore")
        if maximum is None and identifier in MULTILEVEL_TASK_MAX:
            maximum = MULTILEVEL_TASK_MAX[identifier]
        maximum = float(maximum) if isinstance(maximum, (int, float)) and not isinstance(maximum, bool) else None
        criteria = item.get("criteria") if isinstance(item.get("criteria"), Mapping) else None
        score = None
        normalised = None
        if criteria is not None and maximum is not None:
            try:
                normalised = normalize_criteria(criteria, MULTILEVEL_CRITERIA, maximum=maximum)
            except ValueError:
                normalised = None
            if normalised and all(key in normalised for key in MULTILEVEL_CRITERIA):
                score = round_half(sum(normalised[key] for key in MULTILEVEL_CRITERIA) / 4.0, maximum=maximum)
        if score is None and item.get("rawScore") is not None:
            raw = item.get("rawScore")
            if isinstance(raw, (int, float)) and not isinstance(raw, bool) and math.isfinite(float(raw)):
                score = round_half(float(raw), maximum=maximum)
        if score is None and item.get("taskScore") is not None:
            raw = item.get("taskScore")
            if isinstance(raw, (int, float)) and not isinstance(raw, bool) and math.isfinite(float(raw)):
                score = round_half(float(raw), maximum=maximum)
        return identifier, score, maximum, normalised
    if isinstance(item, (int, float)) and not isinstance(item, bool) and math.isfinite(float(item)):
        return None, round_half(float(item)), None, None
    return None, None, None, None


def multilevel_writing_overall(tasks: Iterable[Any], *, partial: bool = False) -> dict[str, Any]:
    """Compute the Multilevel Writing raw total, standard /75 score and CEFR level."""
    from .mock_scoring import MULTILEVEL_BELOW_B1, convert_expert, multilevel_level

    rows = []
    raw_total = 0.0
    raw_max = 0.0
    known_max = True
    for item in tasks:
        identifier, value, maximum, criteria = _multilevel_task_value(item)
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
        raw_total += value
        if maximum is not None:
            raw_max += maximum
        else:
            known_max = False
        rows.append({"id": identifier, "score": value, "max": maximum, **({"criteria": criteria} if criteria else {})})
    raw_total = round_half(raw_total, maximum=16.0) or 0.0
    if not known_max:
        raw_max = 16.0 if len(rows) == 3 else raw_total
    if partial:
        return {
            "score": raw_total,
            "standardScore": None,
            "rawTotal": raw_total,
            "rawMax": raw_max,
            "level": None,
            "cefrLevel": None,
            "parts": rows,
        }
    standard = convert_expert("writing", raw_total)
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


def _clean_strings(value: Any, limit: int = 3) -> list[str]:
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list):
        return []
    result: list[str] = []
    for item in value:
        text_value = str(item).strip() if item is not None else ""
        if text_value and text_value not in result:
            result.append(text_value)
        if len(result) >= limit:
            break
    return result


ALLOWED_CORRECTION_CATEGORIES = ("grammar", "lexical", "coherence", "task")


def _normalize_correction_category(raw: Any) -> str:
    val = str(raw or "").strip().lower()
    if val in ALLOWED_CORRECTION_CATEGORIES:
        return val
    if "lex" in val or "vocab" in val or "word" in val or "colloc" in val:
        return "lexical"
    if "coher" in val or "cohes" in val or "link" in val or "org" in val:
        return "coherence"
    if "task" in val or "content" in val or "topic" in val or "idea" in val:
        return "task"
    return "grammar"


def _parse_corrections(raw: Mapping[str, Any]) -> list[dict[str, str]]:
    items = None
    for key in (
        "sentenceCorrections",
        "sentence_corrections",
        "corrections",
        "grammarCorrections",
        "grammar_corrections",
        "mistakes_and_fixes",
        "specific_corrections",
    ):
        candidate = raw.get(key)
        if isinstance(candidate, list):
            items = candidate
            break
    if not isinstance(items, list):
        return []
    cleaned: list[dict[str, str]] = []
    for item in items:
        if not isinstance(item, Mapping):
            continue
        original = str(item.get("original") or item.get("mistake") or item.get("sentence") or "").strip()
        corrected = str(item.get("corrected") or item.get("fix") or item.get("correction") or "").strip()
        reason = str(
            item.get("reason") or item.get("explanation") or item.get("why") or item.get("comment") or ""
        ).strip()
        if original and corrected:
            entry: dict[str, str] = {"original": original, "corrected": corrected, "reason": reason}
            if item.get("category"):
                entry["category"] = _normalize_correction_category(item.get("category"))
            cleaned.append(entry)
    return cleaned


def _parse_sentence_corrections(raw: Mapping[str, Any]) -> list[dict[str, str]]:
    base = _parse_corrections(raw)
    return [
        {
            "original": item["original"],
            "corrected": item["corrected"],
            "reason": item["reason"],
            "category": _normalize_correction_category(item.get("category")),
        }
        for item in base
    ]


def _parse_upgraded_vocabulary(raw: Mapping[str, Any]) -> list[dict[str, str]]:
    items = None
    for key in ("upgradedVocabulary", "upgraded_vocabulary", "vocabularyUpgrades", "vocabulary_upgrades"):
        candidate = raw.get(key)
        if isinstance(candidate, list):
            items = candidate
            break
    if not isinstance(items, list):
        return []
    cleaned: list[dict[str, str]] = []
    for item in items:
        if not isinstance(item, Mapping):
            continue
        original = str(item.get("original") or item.get("basic") or item.get("word") or "").strip()
        upgraded = str(
            item.get("upgraded") or item.get("alternative") or item.get("upgrade") or item.get("suggestion") or ""
        ).strip()
        reason = str(item.get("reason") or item.get("explanation") or item.get("context") or "").strip()
        if original and upgraded:
            cleaned.append(
                {
                    "original": original,
                    "upgraded": upgraded,
                    "alternative": upgraded,
                    "reason": reason,
                    "explanation": reason,
                }
            )
    return cleaned


def structured_feedback(
    raw: Mapping[str, Any] | None,
    criteria_keys: Iterable[str] = IELTS_CRITERIA_KEYS,
    *,
    maximum: float = 9,
) -> dict[str, Any]:
    """Normalise provider/teacher writing feedback into the public structured JSON."""
    source = raw if isinstance(raw, Mapping) else {}
    keys = tuple(criteria_keys)
    nested = (
        source.get("criteria")
        if isinstance(source.get("criteria"), Mapping)
        else source.get("criteriaFeedback")
        if isinstance(source.get("criteriaFeedback"), Mapping)
        else None
    )
    justification_maps = []
    for key in ("criteria_justifications", "criteriaJustifications", "criteriaFeedback", "justifications", "evidence"):
        if isinstance(source.get(key), Mapping):
            justification_maps.append(source[key])

    criteria_out: dict[str, dict[str, Any]] = {}
    for key in keys:
        score = None
        justification = ""
        for container in (nested, source):
            if not isinstance(container, Mapping):
                continue
            candidates = [key] + [name for name, target in _criteria_alias_map(keys).items() if target == key]
            for candidate in candidates:
                for actual, value in container.items():
                    if actual == candidate or _token(actual) == _token(candidate):
                        if isinstance(value, Mapping):
                            score = round_half(value.get("score", value.get("band")), maximum=maximum)
                            justification = str(
                                value.get("justification")
                                or value.get("comment")
                                or value.get("feedback")
                                or value.get("reason")
                                or value.get("explanation")
                                or ""
                            ).strip()
                        elif isinstance(value, (int, float)) and not isinstance(value, bool):
                            score = round_half(value, maximum=maximum)
                        if score is not None:
                            break
                if score is not None:
                    break
            if score is not None:
                break
        if not justification:
            for mapping in justification_maps:
                for actual, value in mapping.items():
                    if _canonical_for(actual, keys) == key:
                        if isinstance(value, str):
                            justification = value.strip()
                            break
                        if isinstance(value, Mapping):
                            cand = str(value.get("justification") or value.get("feedback") or value.get("comment") or "").strip()
                            if cand:
                                justification = cand
                                break
                if justification:
                    break
        if not justification:
            for suffix in ("_justification", "Justification", "_feedback", "_evidence"):
                value = source.get(key + suffix)
                if isinstance(value, str) and value.strip():
                    justification = value.strip()
                    break
        if score is not None:
            criteria_out[key] = {"score": score, "justification": justification}

    strengths = _clean_strings(
        source.get("strengths") if source.get("strengths") is not None else source.get("overallStrengths"),
        limit=3,
    )
    improvements_value = None
    for key in ("improvements", "improvement_tips", "improvementTips", "tips", "recommended_practice", "weaknesses", "issues"):
        if source.get(key) is not None:
            improvements_value = source.get(key)
            break
    improvements = _clean_strings(improvements_value, limit=4)
    summary_value = ""
    for key in ("summary", "feedback", "overall_comment", "overallComment"):
        candidate = source.get(key)
        if isinstance(candidate, str) and candidate.strip():
            summary_value = candidate.strip()
            break
    return {
        "criteria": criteria_out,
        "criteriaFeedback": criteria_out,
        "strengths": strengths,
        "improvements": improvements,
        "corrections": _parse_corrections(source),
        "sentenceCorrections": _parse_sentence_corrections(source),
        "upgradedVocabulary": _parse_upgraded_vocabulary(source),
        "summary": summary_value,
    }
