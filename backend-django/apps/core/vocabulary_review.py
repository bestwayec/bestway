"""Deterministic SM-2 spaced repetition scheduling, mastery classification, and daily stats."""
from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from django.db.models import F, Q
from django.utils import timezone
from django.utils.crypto import salted_hmac

from .models import UserWeakWord, VocabularyExamTrack, VocabularyReviewEvent, VocabularyWord


INTERVALS = (1, 6, 14, 30)  # Legacy reference constants
MIN_EASE_FACTOR = 1.3
DEFAULT_EASE_FACTOR = 2.5
MAX_EASE_FACTOR = 3.5
MAX_INTERVAL_DAYS = 365
DEFAULT_DAILY_GOAL = 20

VALID_RATINGS = ("again", "hard", "good", "easy")
VALID_MASTERY_STATES = ("new", "learning", "review", "mastered")


@dataclass(frozen=True)
class Sm2Outcome:
    rating: str
    correct: bool
    ease_factor: float
    interval_days: int
    delay: timedelta
    correct_streak: int
    lapses: int
    is_mastered: bool
    mastery_state: str
    interval_label: str


def normalize_track(raw_track: str | None, level: str | None = None) -> str:
    """Normalize track into canonical API values: ielts, multilevel, sat, general_english."""
    raw = (raw_track or "").strip().lower()
    if raw in ("ielts", "multilevel", "sat"):
        return raw
    if raw in ("general", "general_english", "general-english", "cefr"):
        return "general_english"
    lvl = (level or "").strip().upper()
    if lvl == "IELTS":
        return "ielts"
    if lvl == "MULTILEVEL":
        return "multilevel"
    if lvl == "SAT":
        return "sat"
    return "general_english"


def track_db_filter(raw_track: str | None) -> tuple[str, str] | None:
    """Return (exam_track_db_value, level_match) or None for 'all'/empty."""
    raw = (raw_track or "").strip().lower()
    if not raw or raw == "all":
        return None
    if raw in ("general_english", "general-english", "general"):
        return (VocabularyExamTrack.GENERAL, "GENERAL")
    if raw == "ielts":
        return (VocabularyExamTrack.IELTS, "IELTS")
    if raw == "multilevel":
        return (VocabularyExamTrack.MULTILEVEL, "MULTILEVEL")
    if raw == "sat":
        return (VocabularyExamTrack.SAT, "SAT")
    return (raw, raw.upper())


def format_interval_label(delay: timedelta, interval_days: int) -> str:
    """Compact human-readable interval label (e.g. '10m', '12h', '1d', '6d', '1mo')."""
    total_minutes = max(1, int(delay.total_seconds() // 60))
    if interval_days == 0 and total_minutes < 60:
        return f"{total_minutes}m"
    if delay < timedelta(days=1):
        hours = max(1, int(delay.total_seconds() // 3600))
        return f"{hours}h"
    days = max(1, interval_days)
    if days >= 30 and days % 30 == 0:
        months = days // 30
        return f"{months}mo"
    if days >= 30:
        return f"{round(days / 30, 1)}mo"
    return f"{days}d"


def classify_mastery_state(row: Any | None) -> str:
    """Classify a word review record into: new, learning, review, or mastered."""
    if row is None:
        return "new"
    review_count = int(getattr(row, "review_count", 0) or 0)
    mistake_count = int(getattr(row, "mistake_count", 0) or 0)
    correct_streak = int(getattr(row, "correct_streak", 0) or 0)
    interval_days = int(getattr(row, "interval_days", 0) or 0)
    is_mastered = bool(getattr(row, "is_mastered", False))

    if is_mastered or (correct_streak >= 3 and interval_days >= 14):
        return "mastered"
    if review_count == 0 and mistake_count == 0 and correct_streak == 0:
        return "new"
    if correct_streak >= 1 and interval_days >= 1:
        return "review"
    return "learning"


def is_weak_word(row: Any | None) -> bool:
    """True when a word has lapses, mistakes, low ease factor, or is currently unmastered in learning."""
    if row is None:
        return False
    if bool(getattr(row, "is_mastered", False)):
        return False
    lapses = int(getattr(row, "lapses", 0) or 0)
    mistakes = int(getattr(row, "mistake_count", 0) or 0)
    ef = float(getattr(row, "ease_factor", DEFAULT_EASE_FACTOR) or DEFAULT_EASE_FACTOR)
    streak = int(getattr(row, "correct_streak", 0) or 0)
    return lapses > 0 or mistakes > 0 or ef < 2.2 or streak == 0


def is_due_word(row: Any | None, now: datetime) -> bool:
    if row is None:
        return False
    next_review = getattr(row, "next_review_at", None)
    if next_review is not None:
        return next_review <= now
    return not bool(getattr(row, "is_mastered", False))


def compute_sm2(
    *,
    interval_days: int,
    ease_factor: float,
    correct_streak: int,
    lapses: int,
    rating: str,
) -> Sm2Outcome:
    """Pure SM-2 scheduler supporting again / hard / good / easy with strict monotonicity."""
    clean_rating = (rating or "").strip().lower()
    if clean_rating not in VALID_RATINGS:
        raise ValueError(f"Unsupported SM-2 rating: {rating!r}")

    ef = max(MIN_EASE_FACTOR, min(MAX_EASE_FACTOR, float(ease_factor or DEFAULT_EASE_FACTOR)))
    cur_interval = max(0, int(interval_days or 0))
    cur_streak = max(0, int(correct_streak or 0))
    cur_lapses = max(0, int(lapses or 0))

    if clean_rating == "again":
        new_ef = round(max(MIN_EASE_FACTOR, ef - 0.20), 2)
        new_streak = 0
        new_interval = 0
        delay = timedelta(minutes=10)
        new_lapses = cur_lapses + 1
        is_mastered = False
        correct = False
    elif clean_rating == "hard":
        new_ef = round(max(MIN_EASE_FACTOR, ef - 0.15), 2)
        new_streak = cur_streak + 1
        if cur_streak == 0 or cur_interval == 0:
            new_interval = 1
            delay = timedelta(hours=12)
        elif cur_streak == 1:
            new_interval = max(2, round(cur_interval * 1.2))
            delay = timedelta(days=new_interval)
        else:
            new_interval = min(MAX_INTERVAL_DAYS, max(cur_interval + 1, round(cur_interval * 1.2)))
            delay = timedelta(days=new_interval)
        new_lapses = cur_lapses
        is_mastered = new_streak >= 3 and new_interval >= 14
        correct = True
    elif clean_rating == "good":
        new_ef = round(ef, 2)
        new_streak = cur_streak + 1
        if cur_streak == 0 or cur_interval == 0:
            new_interval = 1
        elif cur_streak == 1:
            new_interval = 6
        else:
            hard_floor = max(cur_interval + 1, round(cur_interval * 1.2))
            new_interval = min(MAX_INTERVAL_DAYS, max(hard_floor + 1, round(cur_interval * new_ef)))
        delay = timedelta(days=new_interval)
        new_lapses = cur_lapses
        is_mastered = new_streak >= 3 and new_interval >= 14
        correct = True
    else:  # easy
        new_ef = round(min(MAX_EASE_FACTOR, ef + 0.15), 2)
        new_streak = cur_streak + 1
        if cur_streak == 0 or cur_interval == 0:
            new_interval = 4
        elif cur_streak == 1:
            new_interval = max(8, round(6 * 1.35))
        else:
            good_floor = max(max(cur_interval + 1, round(cur_interval * 1.2)) + 1, round(cur_interval * ef))
            new_interval = min(MAX_INTERVAL_DAYS, max(good_floor + 1, round(cur_interval * new_ef * 1.3)))
        delay = timedelta(days=new_interval)
        new_lapses = cur_lapses
        is_mastered = (new_streak >= 3 and new_interval >= 14) or (new_streak >= 2 and new_interval >= 8)
        correct = True

    if is_mastered:
        mastery_state = "mastered"
    elif new_streak >= 1 and new_interval >= 1:
        mastery_state = "review"
    else:
        mastery_state = "learning"

    return Sm2Outcome(
        rating=clean_rating,
        correct=correct,
        ease_factor=new_ef,
        interval_days=new_interval,
        delay=delay,
        correct_streak=new_streak,
        lapses=new_lapses,
        is_mastered=is_mastered,
        mastery_state=mastery_state,
        interval_label=format_interval_label(delay, new_interval),
    )


def preview_intervals(row: Any | None) -> dict[str, str]:
    """Return next-review interval previews for all 4 SM-2 rating buttons."""
    interval_days = int(getattr(row, "interval_days", 0) or 0) if row is not None else 0
    ease_factor = float(getattr(row, "ease_factor", DEFAULT_EASE_FACTOR) or DEFAULT_EASE_FACTOR) if row is not None else DEFAULT_EASE_FACTOR
    correct_streak = int(getattr(row, "correct_streak", 0) or 0) if row is not None else 0
    lapses = int(getattr(row, "lapses", 0) or 0) if row is not None else 0
    return {
        rating: compute_sm2(
            interval_days=interval_days,
            ease_factor=ease_factor,
            correct_streak=correct_streak,
            lapses=lapses,
            rating=rating,
        ).interval_label
        for rating in VALID_RATINGS
    }


def word_revision(word: VocabularyWord) -> str:
    return salted_hmac("bestway-review-word", json.dumps([word.english, word.uzbek]), algorithm="sha256").hexdigest()


def due(student_id: str, now: datetime):
    return UserWeakWord.objects.filter(student_id=student_id).filter(
        Q(next_review_at__lte=now) | Q(next_review_at__isnull=True, is_mastered=False)
    )


def due_ordered(student_id: str, now: datetime):
    return (
        due(student_id, now)
        .filter(word__is_archived=False)
        .select_related("word", "word__set")
        .order_by(F("next_review_at").asc(nulls_first=True), "-lapses", "-mistake_count", "word_id")
    )


def weak_ordered(student_id: str):
    return (
        UserWeakWord.objects.filter(
            student_id=student_id,
            word__is_archived=False,
            is_mastered=False,
        )
        .filter(Q(lapses__gt=0) | Q(mistake_count__gt=0) | Q(ease_factor__lt=2.2) | Q(correct_streak=0))
        .select_related("word", "word__set")
        .order_by("-lapses", "-mistake_count", "ease_factor", "-last_reviewed", "word_id")
    )


def record_sm2_review(student_id: str, word: VocabularyWord, rating: str, now: datetime | None = None) -> tuple[UserWeakWord, Sm2Outcome, bool]:
    """Upsert UserWeakWord and apply SM-2 rating atomically. Returns (row, outcome, newly_mastered)."""
    now = now or timezone.now()
    row, _ = UserWeakWord.objects.select_for_update().get_or_create(
        student_id=student_id,
        word=word,
        defaults={
            "mistake_count": 0,
            "correct_streak": 0,
            "is_mastered": False,
            "ease_factor": DEFAULT_EASE_FACTOR,
        },
    )
    was_mastered = bool(row.is_mastered)
    outcome = update_sm2_review(row, rating, now)
    newly_mastered = (not was_mastered) and outcome.is_mastered
    return row, outcome, newly_mastered


def update_sm2_review(row: UserWeakWord, rating: str, now: datetime) -> Sm2Outcome:
    """Apply an explicit SM-2 rating (again/hard/good/easy) to a UserWeakWord row and log event."""
    outcome = compute_sm2(
        interval_days=getattr(row, "interval_days", 0) or 0,
        ease_factor=getattr(row, "ease_factor", DEFAULT_EASE_FACTOR) or DEFAULT_EASE_FACTOR,
        correct_streak=getattr(row, "correct_streak", 0) or 0,
        lapses=getattr(row, "lapses", 0) or 0,
        rating=rating,
    )
    row.review_count += 1
    if not outcome.correct:
        row.mistake_count += 1
    row.correct_streak = outcome.correct_streak
    row.is_mastered = outcome.is_mastered
    row.interval_days = outcome.interval_days
    row.ease_factor = outcome.ease_factor
    row.lapses = outcome.lapses
    row.next_review_at = now + outcome.delay
    row.save(update_fields=[
        "review_count",
        "correct_streak",
        "is_mastered",
        "interval_days",
        "ease_factor",
        "mistake_count",
        "lapses",
        "next_review_at",
        "last_reviewed",
    ])
    VocabularyReviewEvent.objects.create(
        review=row,
        reviewed_at=now,
        next_review_at=row.next_review_at,
        correct=outcome.correct,
        interval_days=row.interval_days,
        mastered=row.is_mastered,
        rating=outcome.rating,
        ease_factor=row.ease_factor,
    )
    return outcome


def record_answer(student_id: str, word: VocabularyWord, correct: bool, now: datetime) -> UserWeakWord:
    """Binary quiz/homework answer hook routed through SM-2 (good/again)."""
    row, _ = UserWeakWord.objects.select_for_update().get_or_create(
        student_id=student_id,
        word=word,
        defaults={
            "mistake_count": 0,
            "correct_streak": 0,
            "is_mastered": False,
            "ease_factor": DEFAULT_EASE_FACTOR,
        },
    )
    update_review(row, correct, now)
    return row


def update_review(row: UserWeakWord, correct: bool, now: datetime) -> Sm2Outcome:
    """Backward-compatible binary review updater backed by SM-2."""
    rating = "good" if correct else "again"
    return update_sm2_review(row, rating, now)


def serialize_rich_word(
    word: Any,
    review: Any | None = None,
    *,
    now: datetime | None = None,
    vocab_set: Any | None = None,
) -> dict[str, Any]:
    """Build unified rich word payload with both modern camelCase and legacy keys."""
    now = now or timezone.now()
    vset = vocab_set or getattr(word, "set", None)
    raw_exam_track = getattr(vset, "exam_track", VocabularyExamTrack.GENERAL) if vset is not None else VocabularyExamTrack.GENERAL
    set_level = getattr(vset, "level", "") if vset is not None else ""
    word_level = getattr(word, "level", "") or set_level or "B1"
    track = normalize_track(raw_exam_track, word_level)

    english = getattr(word, "english", "") or ""
    uzbek = getattr(word, "uzbek", "") or ""
    definition = getattr(word, "definition", "") or ""
    phonetic = getattr(word, "pronunciation", "") or ""
    pos = getattr(word, "part_of_speech", "") or ""
    example = getattr(word, "context_sentence", "") or ""
    raw_collocations = getattr(word, "collocations", None)
    collocations = [c.strip() for c in raw_collocations if isinstance(c, str) and c.strip()] if isinstance(raw_collocations, list) else []
    raw_synonyms = getattr(word, "synonyms", None)
    synonyms = [s.strip() for s in raw_synonyms if isinstance(s, str) and s.strip()] if isinstance(raw_synonyms, list) else []
    audio_url = getattr(word, "audio_url", "") or ""

    mastery_state = classify_mastery_state(review)
    previews = preview_intervals(review)
    last_reviewed = getattr(review, "last_reviewed", None) if review is not None else None
    next_review = getattr(review, "next_review_at", None) if review is not None else None

    srs_data = {
        "easeFactor": round(float(getattr(review, "ease_factor", DEFAULT_EASE_FACTOR) or DEFAULT_EASE_FACTOR), 2) if review is not None else DEFAULT_EASE_FACTOR,
        "intervalDays": int(getattr(review, "interval_days", 0) or 0) if review is not None else 0,
        "correctStreak": int(getattr(review, "correct_streak", 0) or 0) if review is not None else 0,
        "lapses": int(getattr(review, "lapses", 0) or 0) if review is not None else 0,
        "mistakeCount": int(getattr(review, "mistake_count", 0) or 0) if review is not None else 0,
        "reviewCount": int(getattr(review, "review_count", 0) or 0) if review is not None else 0,
        "isMastered": bool(getattr(review, "is_mastered", False)) if review is not None else False,
        "isDue": is_due_word(review, now),
        "isWeak": is_weak_word(review),
        "nextReviewAt": next_review.isoformat() if next_review else None,
        "lastReviewed": last_reviewed.isoformat() if last_reviewed else None,
        "intervalPreviews": previews,
    }

    return {
        "id": word.id,
        "wordId": word.id,
        "setId": getattr(word, "set_id", None) or (getattr(vset, "id", None) if vset is not None else None),
        "setTitle": getattr(vset, "title", "") if vset is not None else "",
        "deckTitle": getattr(vset, "title", "") if vset is not None else "",
        # Rich canonical keys
        "word": english,
        "translationUz": uzbek,
        "definitionEn": definition,
        "phonetic": phonetic,
        "partOfSpeech": pos,
        "exampleSentence": example,
        "collocations": collocations,
        "synonyms": synonyms,
        "track": track,
        "examTrack": raw_exam_track,
        "level": word_level,
        "audioUrl": audio_url,
        "masteryState": mastery_state,
        "srs": srs_data,
        # Backward-compatible aliases
        "english": english,
        "uzbek": uzbek,
        "definition": definition,
        "pronunciation": phonetic,
        "contextSentence": example,
    }


def compute_daily_stats(
    student_id: str,
    weak_records: list[Any],
    *,
    now: datetime | None = None,
    daily_goal: int = DEFAULT_DAILY_GOAL,
) -> dict[str, Any]:
    """Compute daily reviewed count, daily goal progress, streak, accuracy %, and mastery breakdown."""
    now = now or timezone.now()
    today = now.date()

    # Mastery breakdown from user's tracked words
    breakdown = {"new": 0, "learning": 0, "review": 0, "mastered": 0}
    track_counts = {"ielts": 0, "multilevel": 0, "sat": 0, "general_english": 0}
    for row in weak_records:
        state = classify_mastery_state(row)
        breakdown[state] = breakdown.get(state, 0) + 1
        word = getattr(row, "word", None)
        vset = getattr(word, "set", None) if word is not None else None
        track = normalize_track(
            getattr(vset, "exam_track", None) if vset is not None else None,
            getattr(word, "level", None) or (getattr(vset, "level", None) if vset is not None else None),
        )
        track_counts[track] = track_counts.get(track, 0) + 1

    total_tracked = len(weak_records)
    mastered_pct = round(100.0 * breakdown["mastered"] / total_tracked, 1) if total_tracked > 0 else 0.0

    # Single query for review events in the last 90 days
    daily_reviewed = 0
    today_correct = 0
    total_events = 0
    total_correct = 0
    active_dates: set[Any] = set()

    try:
        window_start = now - timedelta(days=90)
        events = list(
            VocabularyReviewEvent.objects.filter(
                review__student_id=student_id,
                reviewed_at__gte=window_start,
            ).values_list("reviewed_at", "correct")
        )
        for reviewed_at, correct in events:
            if reviewed_at is None:
                continue
            ev_date = reviewed_at.date()
            active_dates.add(ev_date)
            total_events += 1
            if correct:
                total_correct += 1
            if ev_date == today:
                daily_reviewed += 1
                if correct:
                    today_correct += 1
    except Exception:
        # Allows unit tests without a DB connection to degrade cleanly.
        pass

    # Compute consecutive day streak (includes today, or yesterday if today not started yet)
    current_streak = 0
    cursor = today if today in active_dates else (today - timedelta(days=1))
    while cursor in active_dates:
        current_streak += 1
        cursor -= timedelta(days=1)

    accuracy_percent = round(100.0 * total_correct / total_events, 1) if total_events > 0 else 0.0
    today_accuracy_percent = round(100.0 * today_correct / daily_reviewed, 1) if daily_reviewed > 0 else 0.0
    daily_goal_progress = min(100, round(100 * daily_reviewed / max(1, daily_goal)))

    return {
        "dailyReviewedCount": daily_reviewed,
        "dailyGoal": daily_goal,
        "dailyGoalProgress": daily_goal_progress,
        "currentStreak": current_streak,
        "accuracyPercent": accuracy_percent,
        "todayAccuracyPercent": today_accuracy_percent,
        "recentReviewCount": total_events,
        "masteryBreakdown": {
            **breakdown,
            "total": total_tracked,
            "masteredPercent": mastered_pct,
        },
        "trackBreakdown": track_counts,
    }
