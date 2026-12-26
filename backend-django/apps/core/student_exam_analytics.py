"""Lightweight zero-N+1 student exam mistake analytics across Mock and Entry Exams."""
from __future__ import annotations

from datetime import datetime, timezone as dt_timezone
from typing import Any

from apps.core.models import EntryExamAttempt
from apps.legacy_schema.models import MockAnswer

_GAP_FILL_TYPES = frozenset({
    "sentence_completion",
    "note_completion",
    "summary_completion",
    "table_completion",
    "short_answer",
})

_SAT_MATH_SKILLS = frozenset({"math_module_1", "math_module_2"})
_SAT_RW_SKILLS = frozenset({"rw_module_1", "rw_module_2"})

_TYPE_LABELS: dict[str, str] = {
    "true_false_notgiven": "TFNG",
    "yes_no_notgiven": "YNNG",
    "matching_headings": "Matching Headings",
    "matching": "Matching",
    "gap_fill": "Gap Fill",
    "multiple_choice": "Multiple Choice",
    "map_labelling": "Map Labelling",
    "sat_math": "SAT Math",
    "sat_reading_writing": "SAT Reading & Writing",
    "translation": "Translation",
}


def _classify_mock_question(exam_type: str | None, skill: str | None, q_type: str | None) -> tuple[str, str, str]:
    """Return (category_key, display_label, normalized_skill) for a MockAnswer row."""
    norm_exam = (exam_type or "").lower()
    norm_skill = (skill or "").lower()
    norm_type = (q_type or "").lower()

    if norm_exam == "sat" or norm_skill in _SAT_MATH_SKILLS or norm_skill in _SAT_RW_SKILLS:
        if norm_skill in _SAT_MATH_SKILLS or norm_type == "math_spr":
            return ("sat_math", _TYPE_LABELS["sat_math"], "math")
        return ("sat_reading_writing", _TYPE_LABELS["sat_reading_writing"], "reading")

    if norm_type == "true_false_notgiven":
        return ("true_false_notgiven", _TYPE_LABELS["true_false_notgiven"], norm_skill or "reading")
    if norm_type == "yes_no_notgiven":
        return ("yes_no_notgiven", _TYPE_LABELS["yes_no_notgiven"], norm_skill or "reading")
    if norm_type == "matching_headings":
        return ("matching_headings", _TYPE_LABELS["matching_headings"], norm_skill or "reading")
    if norm_type == "matching":
        return ("matching", _TYPE_LABELS["matching"], norm_skill or "reading")
    if norm_type in _GAP_FILL_TYPES:
        return ("gap_fill", _TYPE_LABELS["gap_fill"], norm_skill or "reading")
    if norm_type in ("multiple_choice", "multi_select"):
        return ("multiple_choice", _TYPE_LABELS["multiple_choice"], norm_skill or "reading")
    if norm_type == "map_labelling":
        return ("map_labelling", _TYPE_LABELS["map_labelling"], norm_skill or "listening")

    fallback_key = norm_type or norm_skill or "other"
    fallback_label = fallback_key.replace("_", " ").title()
    return (fallback_key, fallback_label, norm_skill or "general")


def _sort_timestamp(dt_val: datetime | None) -> float:
    if dt_val is None:
        return 0.0
    if dt_val.tzinfo is None:
        return dt_val.replace(tzinfo=dt_timezone.utc).timestamp()
    return dt_val.timestamp()


def _record_item(
    buckets: dict[str, dict[str, Any]],
    *,
    key: str,
    label: str,
    skill: str,
    is_correct: bool,
    attempt_id: str,
    exam_id: str,
    exam_title: str,
    attempt_ts: float,
    review_url: str,
    retry_url: str,
) -> None:
    entry = buckets.get(key)
    if entry is None:
        entry = {
            "key": key,
            "label": label,
            "skill": skill,
            "totalAnswered": 0,
            "correctCount": 0,
            "incorrectCount": 0,
            "latestAttemptId": attempt_id,
            "latestExamId": exam_id,
            "latestExamTitle": exam_title,
            "reviewUrl": review_url,
            "retryUrl": retry_url,
            "_latestTs": -1.0,
            "_latestWrongTs": -1.0,
        }
        buckets[key] = entry

    entry["totalAnswered"] += 1
    if is_correct:
        entry["correctCount"] += 1
    else:
        entry["incorrectCount"] += 1

    # Prefer linking to the most recent attempt where the student actually made a mistake in this category.
    if not is_correct and attempt_ts >= entry["_latestWrongTs"]:
        entry["_latestWrongTs"] = attempt_ts
        entry["latestAttemptId"] = attempt_id
        entry["latestExamId"] = exam_id
        entry["latestExamTitle"] = exam_title
        entry["reviewUrl"] = review_url
        entry["retryUrl"] = retry_url
    elif entry["_latestWrongTs"] < 0 and attempt_ts >= entry["_latestTs"]:
        entry["_latestTs"] = attempt_ts
        entry["latestAttemptId"] = attempt_id
        entry["latestExamId"] = exam_id
        entry["latestExamTitle"] = exam_title
        entry["reviewUrl"] = review_url
        entry["retryUrl"] = retry_url


def get_student_exam_analytics(actor: Any) -> dict[str, Any]:
    """Aggregate completed Mock and Entry Exam performance by question type / skill in 2 SQL queries (zero N+1)."""
    student_id = getattr(actor, "id", None)
    if not student_id:
        return {
            "totalAnswered": 0,
            "correctCount": 0,
            "overallAccuracy": 0,
            "analyzedAttempts": 0,
            "weakestAreas": [],
            "allAreas": [],
        }

    buckets: dict[str, dict[str, Any]] = {}
    seen_attempts: set[str] = set()
    total_answered = 0
    total_correct = 0

    # Query 1: Single joined values_list across all graded objective MockAnswers for completed/grading attempts.
    mock_rows = (
        MockAnswer.objects.filter(
            attempt__student_id=student_id,
            attempt__status__in=("completed", "grading"),
            is_correct__isnull=False,
        )
        .values_list(
            "attempt_id",
            "attempt__exam_id",
            "attempt__exam__type",
            "attempt__exam__title",
            "attempt__finished_at",
            "attempt__submitted_at",
            "attempt__started_at",
            "question__type",
            "question__group__section__skill",
            "is_correct",
        )
    )
    for (
        attempt_id,
        exam_id,
        exam_type,
        exam_title,
        finished_at,
        submitted_at,
        started_at,
        q_type,
        skill,
        is_correct,
    ) in mock_rows:
        seen_attempts.add(f"mock:{attempt_id}")
        key, label, norm_skill = _classify_mock_question(exam_type, skill, q_type)
        ok = bool(is_correct)
        total_answered += 1
        if ok:
            total_correct += 1
        ts = _sort_timestamp(finished_at or submitted_at or started_at)
        _record_item(
            buckets,
            key=key,
            label=label,
            skill=norm_skill,
            is_correct=ok,
            attempt_id=attempt_id,
            exam_id=exam_id,
            exam_title=exam_title or "Mock Exam",
            attempt_ts=ts,
            review_url=f"/mock/attempt/{attempt_id}?review=mistakes",
            retry_url=f"/mock/{exam_id}",
        )

    # Query 2: Single query across student's submitted/completed EntryExamAttempts.
    entry_rows = (
        EntryExamAttempt.objects.filter(
            student_id=student_id,
            status__in=("completed", "grading"),
        )
        .only("id", "exam_id", "evaluation_json", "submitted_at", "started_at")
    )
    for attempt in entry_rows:
        eval_data = attempt.evaluation_json if isinstance(attempt.evaluation_json, dict) else {}
        parts = eval_data.get("parts") if isinstance(eval_data.get("parts"), dict) else {}
        if not parts:
            continue
        seen_attempts.add(f"entry:{attempt.id}")
        exam_title = str(eval_data.get("examTitle") or "IELTS Entry Exam")
        ts = _sort_timestamp(attempt.submitted_at or attempt.started_at)
        entry_url = f"/mock/general-english/{attempt.exam_id}"

        # Part A & B: Translation items (only count graded items, skip pending)
        for pk in ("partA", "partB"):
            part_items = (parts.get(pk) or {}).get("items") or []
            for item in part_items:
                if not isinstance(item, dict):
                    continue
                verdict = str(item.get("verdict") or "").lower()
                if verdict == "pending":
                    continue
                max_s = float(item.get("maxScore") or 2.0)
                score = float(item.get("score") or 0.0)
                ok = verdict == "correct" or (max_s > 0 and (score / max_s) >= 0.75)
                total_answered += 1
                if ok:
                    total_correct += 1
                _record_item(
                    buckets,
                    key="translation",
                    label=_TYPE_LABELS["translation"],
                    skill="writing",
                    is_correct=ok,
                    attempt_id=attempt.id,
                    exam_id=attempt.exam_id,
                    exam_title=exam_title,
                    attempt_ts=ts,
                    review_url=entry_url,
                    retry_url=entry_url,
                )

        # Part C: Grammar grouped by subsection (e.g., Grammar Tenses, Grammar Articles)
        part_c_items = (parts.get("partC") or {}).get("items") or []
        for item in part_c_items:
            if not isinstance(item, dict):
                continue
            sub = str(item.get("subsection") or "grammar").strip().lower()
            sub_label = str(item.get("subsectionLabel") or sub.replace("_", " ").title()).strip()
            label = sub_label if sub_label.lower().startswith("grammar") else f"Grammar {sub_label}"
            ok = bool(item.get("isCorrect"))
            total_answered += 1
            if ok:
                total_correct += 1
            _record_item(
                buckets,
                key=f"grammar_{sub}",
                label=label,
                skill="grammar",
                is_correct=ok,
                attempt_id=attempt.id,
                exam_id=attempt.exam_id,
                exam_title=exam_title,
                attempt_ts=ts,
                review_url=entry_url,
                retry_url=entry_url,
            )

        # Part D: Reading TFNG
        part_d_items = (parts.get("partD") or {}).get("items") or []
        for item in part_d_items:
            if not isinstance(item, dict):
                continue
            ok = bool(item.get("isCorrect"))
            total_answered += 1
            if ok:
                total_correct += 1
            _record_item(
                buckets,
                key="true_false_notgiven",
                label=_TYPE_LABELS["true_false_notgiven"],
                skill="reading",
                is_correct=ok,
                attempt_id=attempt.id,
                exam_id=attempt.exam_id,
                exam_title=exam_title,
                attempt_ts=ts,
                review_url=entry_url,
                retry_url=entry_url,
            )

    all_areas: list[dict[str, Any]] = []
    for entry in buckets.values():
        total = entry["totalAnswered"]
        accuracy = round((entry["correctCount"] / total) * 100) if total > 0 else 0
        all_areas.append({
            "key": entry["key"],
            "label": entry["label"],
            "skill": entry["skill"],
            "totalAnswered": total,
            "correctCount": entry["correctCount"],
            "incorrectCount": entry["incorrectCount"],
            "accuracy": accuracy,
            "latestAttemptId": entry["latestAttemptId"],
            "latestExamId": entry["latestExamId"],
            "latestExamTitle": entry["latestExamTitle"],
            "reviewUrl": entry["reviewUrl"],
            "retryUrl": entry["retryUrl"],
        })

    # Weakest first: lowest accuracy, then most mistakes, then highest question volume.
    all_areas.sort(key=lambda item: (item["accuracy"], -item["incorrectCount"], -item["totalAnswered"], item["label"]))
    with_mistakes = [item for item in all_areas if item["incorrectCount"] > 0]
    weakest_areas = (with_mistakes if with_mistakes else all_areas)[:3]
    overall_accuracy = round((total_correct / total_answered) * 100) if total_answered > 0 else 0

    return {
        "totalAnswered": total_answered,
        "correctCount": total_correct,
        "overallAccuracy": overall_accuracy,
        "analyzedAttempts": len(seen_attempts),
        "weakestAreas": weakest_areas,
        "allAreas": all_areas,
    }
