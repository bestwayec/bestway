"""Single authoritative timing resolver & Listening duration validator (BESTWAY CBT 3.2).

Standard IELTS CBT timing profile:
- Listening: 30 minutes total (covering Parts 1-4; or audio-derived when durationMinutes is None)
- Reading: 60 minutes total (shared across Passages 1-3)
- Writing: 60 minutes total (shared across Task 1 & Task 2; 20m/40m are recommendations only)
- Speaking: no mandatory overall section timer (None; task-level recording timers & classroom close caps still apply)
- Timed subtotal (L + R + W): 150 minutes (unspecified Speaking is never added).

Multilevel exams keep their versioned specification durations (45/60/60/30 min).
"""
from __future__ import annotations

import math
from typing import Any

from .multilevel import CURRENT_SPEC, SPECS
from .sat_scoring import SAT_MODULE_MINUTES, is_sat_skill

IELTS_TYPES = frozenset({"ielts_academic", "ielts_general"})
IELTS_STANDARD_MINUTES: dict[str, int | None] = {
    "listening": 30,
    "reading": 60,
    "writing": 60,
    "speaking": None,
}
LISTENING_REVIEW_SEC = 120
IELTS_LISTENING_PREVIEW_SEC = 30
FALLBACK_LISTENING_SEC = 30 * 60


def is_ielts(exam_type: str | None) -> bool:
    return exam_type in IELTS_TYPES


def default_section_minutes(exam_type: str | None, skill: str) -> int | None:
    if exam_type == "sat" or is_sat_skill(skill):
        return SAT_MODULE_MINUTES.get(skill, 32)
    if exam_type == "multilevel":
        return SPECS[CURRENT_SPEC][skill]["duration"]
    if is_ielts(exam_type):
        return IELTS_STANDARD_MINUTES.get(skill)
    return 60 if skill in {"reading", "writing"} else 30 if skill == "listening" else None


def _get(obj: Any, *keys: str):
    if isinstance(obj, dict):
        for k in keys:
            if k in obj:
                return obj[k]
        return None
    for k in keys:
        if hasattr(obj, k):
            return getattr(obj, k)
    return None


def _finite_number(val: Any) -> float | None:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        return None
    f = float(val)
    return f if math.isfinite(f) else None


def unique_listening_audio_parts(groups: list[Any]) -> list[int]:
    """Returns per-Part positive audio durations in seconds without double-counting
    continuation groups in the same Listening Part (even when serialized with per-group
    audioUrl endpoints) or shared single-audio timestamp slices."""
    seen: set[tuple[Any, ...]] = set()
    parts: list[tuple[float | None, float | None, float | None]] = []
    for idx, g in enumerate(groups or []):
        start_sec = _finite_number(_get(g, "audioStartSeconds", "audio_start_seconds", "startSec", "start_sec"))
        if start_sec is not None and start_sec < 0:
            start_sec = None
        end_sec = _finite_number(_get(g, "audioEndSeconds", "audio_end_seconds", "endSec", "end_sec"))
        if end_sec is not None and end_sec <= 0:
            end_sec = None
        raw_dur = _finite_number(_get(g, "audioDurationSec", "audio_duration_sec"))
        has_slice = start_sec is not None and end_sec is not None and end_sec > start_sec
        has_pos_dur = raw_dur is not None and raw_dur > 0
        if not has_slice and not has_pos_dur and start_sec is None:
            continue

        part_no = _get(g, "partNumber", "part_number", "unitIndex", "unit_index")
        audio_id = _get(g, "audioKey", "audio_key", "audioUrl") or ""
        if part_no is not None:
            dedupe_key: tuple[Any, ...] = ("part", part_no)
        elif audio_id and (start_sec is not None or end_sec is not None):
            dedupe_key = ("seg", audio_id, start_sec, end_sec)
        else:
            dedupe_key = ("idx", idx, audio_id)

        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)
        parts.append((start_sec, end_sec, raw_dur if has_pos_dur else None))

    positive_raw_durs = [d for (_, _, d) in parts if d is not None and d > 0]
    shared_full_dur = (
        positive_raw_durs[0]
        if (
            len(parts) > 1
            and all(s is not None for (s, _, _) in parts)
            and positive_raw_durs
            and all(d == positive_raw_durs[0] for d in positive_raw_durs)
        )
        else None
    )
    sorted_starts = sorted(s for (s, _, _) in parts if s is not None)

    durations: list[int] = []
    for start_sec, end_sec, raw_dur in parts:
        sec: int | None = None
        if start_sec is not None and end_sec is not None and end_sec > start_sec:
            sec = int(math.ceil(end_sec - start_sec))
        elif start_sec is not None and shared_full_dur is not None:
            next_start = next((s for s in sorted_starts if s > start_sec), None)
            if next_start is not None:
                sec = int(math.ceil(next_start - start_sec))
            elif shared_full_dur > start_sec:
                sec = int(math.ceil(shared_full_dur - start_sec))
        if sec is None and raw_dur is not None and raw_dur > 0:
            sec = int(round(raw_dur))
        if sec is not None and sec > 0:
            durations.append(sec)
    return durations


def listening_required_seconds(groups: list[Any], exam_type: str | None) -> int:
    """Computes total required playback seconds for configured Listening media:
    unique part audio durations + per-part preview time (IELTS) + 2-minute final review.
    Returns 0 when no positive audio duration is configured yet."""
    part_durations = unique_listening_audio_parts(groups)
    if not part_durations:
        return 0
    audio_sum = sum(part_durations)
    preview = IELTS_LISTENING_PREVIEW_SEC * len(part_durations) if is_ielts(exam_type) else 0
    return audio_sum + preview + LISTENING_REVIEW_SEC


def section_duration_seconds(skill: str, section: dict | None, exam_type: str | None) -> int | None:
    """Authoritative server deadline duration in seconds for one skill."""
    if exam_type == "sat" or is_sat_skill(skill):
        minutes = (section or {}).get("durationMinutes")
        if minutes is None and section is not None:
            minutes = section.get("duration_minutes")
        if isinstance(minutes, int) and minutes > 0:
            return minutes * 60
        return SAT_MODULE_MINUTES.get(skill, 32) * 60

    if exam_type == "multilevel":
        return SPECS[CURRENT_SPEC][skill]["duration"] * 60 if section is not None else None

    minutes = (section or {}).get("durationMinutes")
    if minutes is None and section is not None:
        minutes = section.get("duration_minutes")

    if skill == "speaking":
        # Standard IELTS Speaking has no mandatory overall section timer (task-level recording limits
        # and fixed classroom close caps via overall_deadline_at still apply). Legacy seeded IELTS
        # exams with duration_minutes=15 must not emit an artificial overall Speaking countdown.
        return None

    if skill == "listening":
        # Honor explicit configured durationMinutes (e.g., standard IELTS 30 min = 1800s or custom timed).
        if isinstance(minutes, int) and minutes > 0:
            return minutes * 60
        # Audio-derived mode (durationMinutes is None): audio length (or 30m fallback) + 2m review.
        part_durations = unique_listening_audio_parts((section or {}).get("groups", []))
        audio_sec = sum(part_durations)
        return (audio_sec if audio_sec > 0 else FALLBACK_LISTENING_SEC) + LISTENING_REVIEW_SEC

    # Reading & Writing: configured durationMinutes or standard 60 minutes.
    if isinstance(minutes, int) and minutes > 0:
        return minutes * 60
    return 60 * 60


def section_display_minutes(exam_type: str | None, section: dict) -> int | None:
    """Display duration in minutes for catalog, overview, and builder summary."""
    skill = section["skill"]
    if exam_type == "sat" or is_sat_skill(skill):
        minutes = section.get("durationMinutes")
        if minutes is None:
            minutes = section.get("duration_minutes")
        return minutes if isinstance(minutes, int) and minutes > 0 else SAT_MODULE_MINUTES.get(skill, 32)

    if exam_type == "multilevel":
        return SPECS[CURRENT_SPEC][skill]["duration"]

    minutes = section.get("durationMinutes")
    if minutes is None:
        minutes = section.get("duration_minutes")

    if skill == "speaking":
        return None

    if skill == "listening":
        if isinstance(minutes, int) and minutes > 0:
            return minutes
        part_durations = unique_listening_audio_parts(section.get("groups", []))
        audio_sec = sum(part_durations)
        return math.ceil((audio_sec + LISTENING_REVIEW_SEC) / 60) if audio_sec > 0 else 30

    return minutes if isinstance(minutes, int) and minutes > 0 else 60


def validate_listening_schedule_fit(section: dict | None, exam_type: str | None) -> str | None:
    """Validates that a configured IELTS Listening duration can accommodate its full audio schedule
    (unique part audio + preview + 2-minute review) without truncating required playback."""
    if not section or not is_ielts(exam_type):
        return None
    minutes = section.get("durationMinutes")
    if minutes is None:
        minutes = section.get("duration_minutes")
    if not isinstance(minutes, int) or minutes <= 0:
        return None  # Audio-derived mode stretches automatically to fit the media
    required = listening_required_seconds(section.get("groups", []), exam_type)
    if required <= 0:
        return None
    allowed = minutes * 60
    if required > allowed:
        required_min = math.ceil(required / 60)
        return (
            f"Listening schedule requires {required_min} min ({required}s including preview and 2 min review), "
            f"exceeding configured {minutes} min ({allowed}s). Trim media, increase custom duration to at least "
            f"{required_min} min, or switch to audio-derived timing."
        )
    return None
