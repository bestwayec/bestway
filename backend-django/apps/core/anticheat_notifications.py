"""Unified Anti-Cheat Teacher Notification Pipeline (in-app + throttled + fail-safe non-blocking Telegram).

Used by:
- Pinned / assigned / strict mock exams (`proctoring.py`, `live_exam_guard.py`)
- Proctored General English exams (`assessment_views.general_english_violation_view`)
- Teacher-assigned vocabulary homework (`vocabulary_homework.violation_view`)
"""
from __future__ import annotations

import logging
import os
import threading
from datetime import timedelta
from html import escape
from uuid import uuid4

from django.core.cache import cache
from django.utils import timezone

from apps.legacy_schema.models import Group, Notification, StudentProfile, User

from .classroom_roster import active_enrollments
from .models import ClassroomArchive, TelegramPreference

logger = logging.getLogger(__name__)

DEFAULT_DEDUPE_SECONDS = 15

VIOLATION_LABELS: dict[str, str] = {
    "tab_switch": "Tab switch",
    "tab_hidden": "Tab switch",
    "page_hidden": "Tab switch",
    "visibility_hidden": "Tab switch",
    "window_blur": "Window blur",
    "blur": "Window blur",
    "focus_lost": "Window blur",
    "window_focus_lost": "Window blur",
    "fullscreen_exit": "Fullscreen exit",
    "exit_fullscreen": "Fullscreen exit",
    "fullscreen_exited": "Fullscreen exit",
    "copy_blocked": "Copy/Paste attempt",
    "cut_blocked": "Copy/Paste attempt",
    "paste_blocked": "Copy/Paste attempt",
    "paste_attempt": "Copy/Paste attempt",
    "copy_paste": "Copy/Paste attempt",
    "clipboard_action_blocked": "Copy/Paste attempt",
    "clipboard_copy": "Copy/Paste attempt",
    "clipboard_cut": "Copy/Paste attempt",
    "clipboard_paste": "Copy/Paste attempt",
    "clipboard_contextmenu": "Right-click attempt",
    "contextmenu_blocked": "Right-click attempt",
    "devtools_open": "DevTools attempt",
    "devtools_opened": "DevTools attempt",
    "devtools_attempt": "DevTools attempt",
    "view_source_attempt": "View source attempt",
    "print_attempt": "Print attempt",
    "drag_blocked": "Drag attempt",
    "drop_blocked": "Drop attempt",
    "navigation_attempt": "Leave exam attempt",
    "max_violations_exceeded": "Max violations auto-submit",
    "auto_submit_violations": "Max violations auto-submit",
    "burst_input": "Burst paste/input",
    "split_screen": "Split screen",
    "multi_monitor": "Multi-monitor",
    "tab_closed": "Tab closed",
    "duplicate_session": "Duplicate session",
    "session_conflict": "Session conflict",
    "session_takeover": "Session takeover",
    "offline_gap": "Offline gap",
    "mouse_leave": "Pointer left window",
    "pointer_left_window": "Pointer left window",
}

SOURCE_LABELS: dict[str, str] = {
    "exam": "Exam",
    "general_english": "General English Exam",
    "vocabulary_homework": "Vocab Homework",
}


def humanize_violation_type(raw_event: str) -> str:
    key = (raw_event or "").strip().lower()
    if key in VIOLATION_LABELS:
        return VIOLATION_LABELS[key]
    return (raw_event or "Violation").replace("_", " ").strip().capitalize() or "Violation"


def _is_active_teacher(teacher_id: str | None) -> bool:
    if not teacher_id:
        return False
    return User.objects.filter(
        pk=teacher_id,
        role__in=("teacher", "admin", "super_admin"),
        is_active=True,
    ).exists()


def resolve_teacher_for_student(
    student_id: str,
    *,
    assignment=None,
    attempt=None,
) -> tuple[str | None, str | None]:
    """Resolve the (group_id, teacher_id) who should receive anti-cheat alerts for a student."""
    # 1. Explicit HomeworkAssignment (pinned/assigned exam or vocabulary homework)
    if assignment is not None:
        cohort = getattr(assignment, "cohort", None)
        classroom = getattr(cohort, "classroom", None) if cohort else None
        group_id = getattr(classroom, "id", None) if classroom else getattr(cohort, "classroom_id", None)
        teacher_id = None
        if classroom and getattr(classroom, "teacher_id", None):
            teacher_id = classroom.teacher_id
        elif group_id:
            teacher_id = Group.objects.filter(pk=group_id).values_list("teacher_id", flat=True).first()
        if not teacher_id and cohort and getattr(cohort, "teacher_id", None):
            teacher_id = cohort.teacher_id
        if _is_active_teacher(teacher_id):
            return group_id, teacher_id

    # 2. LiveExamSession / HomeworkAssignment attached to a MockAttempt
    if attempt is not None:
        try:
            from .live_exam_guard import resolve_attempt_supervision

            group_id, supervisor_id = resolve_attempt_supervision(attempt)
            if supervisor_id and _is_active_teacher(supervisor_id):
                return group_id, supervisor_id
        except Exception:
            logger.debug("resolve_attempt_supervision fallback failed", exc_info=True)

    # 3. Student's active non-archived ClassroomEnrollment
    enr = (
        active_enrollments(student_id=student_id)
        .select_related("group")
        .exclude(group_id__in=ClassroomArchive.objects.values("group_id"))
        .order_by("-started_at")
        .first()
    )
    if enr and enr.group and _is_active_teacher(enr.group.teacher_id):
        return enr.group_id, enr.group.teacher_id

    # 4. StudentProfile.group fallback (legacy/direct group assignment without ClassroomEnrollment row)
    profile = (
        StudentProfile.objects.select_related("group")
        .filter(user_id=student_id, group_id__isnull=False)
        .first()
    )
    if profile and profile.group and _is_active_teacher(profile.group.teacher_id):
        if not ClassroomArchive.objects.filter(group_id=profile.group_id).exists():
            return profile.group_id, profile.group.teacher_id

    return None, None


def _telegram_alerts_enabled(teacher_id: str) -> bool:
    pref = TelegramPreference.objects.filter(user_id=teacher_id).first()
    if pref is None:
        return True
    if not pref.notify_enabled:
        return False
    muted = pref.muted_kinds or []
    return "anticheat" not in muted and "teacher" not in muted


def _send_telegram_alert_safe(chat_id: str, text: str, sender=None) -> bool:
    try:
        if sender is not None:
            return bool(sender(chat_id, text))
        from . import telegram_delivery

        return bool(telegram_delivery.send(chat_id, text))
    except Exception:
        logger.warning("Non-blocking anti-cheat Telegram alert failed for chat_id=%s", chat_id)
        return False


def notify_teacher_anticheat_violation(
    *,
    student_id: str,
    teacher_id: str | None,
    title: str,
    violation_type: str,
    total_count: int,
    group_id: str | None = None,
    source: str = "exam",
    context_id: str = "",
    dedupe_seconds: int = DEFAULT_DEDUPE_SECONDS,
    force: bool = False,
    now=None,
    sync_telegram: bool = False,
    skip_telegram: bool = False,
    telegram_sender=None,
) -> dict:
    """Create a throttled in-app Notification for the assigning/group teacher + non-blocking Telegram alert.

    Fail-safe: Telegram errors or cache errors never propagate or break the HTTP response.
    """
    now = now or timezone.now()
    if not teacher_id:
        return {"notified": False, "throttled": False, "telegramQueued": False, "notificationId": None}

    student_name = (
        User.objects.filter(pk=student_id).values_list("name", flat=True).first()
        or "Student"
    )
    clean_title = (title or "Assessment").strip()[:120]
    label = humanize_violation_type(violation_type)
    source_tag = SOURCE_LABELS.get(source, "Exam")
    safe_count = max(1, int(total_count or 1))
    count_word = "violation" if safe_count == 1 else "violations"

    # Smart throttling / deduplication: prevent rapid blur + visibilitychange bursts from spamming duplicates
    throttle_scope = f"{teacher_id}:{source}:{context_id or clean_title}:{student_id}"
    cache_key = f"anticheat_notif:{throttle_scope}"
    if not force and dedupe_seconds > 0:
        throttled = False
        try:
            if cache.get(cache_key):
                throttled = True
        except Exception:
            pass
        if not throttled:
            # DB-backed dedup guard in case cache backend is DummyCache or cleared across workers
            cutoff = now - timedelta(seconds=dedupe_seconds)
            prefix = f"Anti-Cheat Alert [{source_tag}]: {student_name} — {clean_title}"
            if Notification.objects.filter(
                user_id=teacher_id,
                created_at__gte=cutoff,
                text__startswith=prefix,
            ).exists():
                throttled = True
        if throttled:
            return {"notified": False, "throttled": True, "telegramQueued": False, "notificationId": None}

    text = f"Anti-Cheat Alert [{source_tag}]: {student_name} — {clean_title} · {label} ({safe_count} {count_word})"
    notif_id = str(uuid4())
    Notification.objects.create(
        id=notif_id,
        user_id=teacher_id,
        type="announcement",
        text=text,
        read=False,
        created_at=now,
    )

    if dedupe_seconds > 0:
        try:
            cache.set(cache_key, notif_id, timeout=dedupe_seconds)
        except Exception:
            pass

    telegram_queued = False
    if not skip_telegram:
        try:
            token = (os.environ.get("TELEGRAM_BOT_TOKEN") or "").strip()
            if (token or telegram_sender is not None) and _telegram_alerts_enabled(teacher_id):
                chat_id = (
                    User.objects.filter(pk=teacher_id, is_active=True)
                    .values_list("telegram_chat_id", flat=True)
                    .first()
                )
                if chat_id:
                    group_name = (
                        Group.objects.filter(pk=group_id).values_list("name", flat=True).first()
                        if group_id
                        else ""
                    )
                    tg_lines = [
                        f"⚠️ <b>ANTI-CHEAT ALERT ({escape(source_tag)})</b>",
                        "",
                        f"<b>Student:</b> {escape(student_name)}",
                    ]
                    if group_name:
                        tg_lines.append(f"<b>Group:</b> {escape(group_name)}")
                    tg_lines.extend(
                        [
                            f"<b>Assessment:</b> {escape(clean_title)}",
                            f"<b>Violation:</b> {escape(label)}",
                            f"<b>Total:</b> {safe_count} {count_word}",
                        ]
                    )
                    tg_text = "\n".join(tg_lines)
                    if sync_telegram:
                        _send_telegram_alert_safe(str(chat_id), tg_text, sender=telegram_sender)
                    else:
                        t = threading.Thread(
                            target=_send_telegram_alert_safe,
                            args=(str(chat_id), tg_text, telegram_sender),
                            name=f"anticheat-tg-{notif_id[:8]}",
                            daemon=True,
                        )
                        t.start()
                    telegram_queued = True
        except Exception:
            logger.warning("Failed to schedule anti-cheat Telegram alert for teacher=%s", teacher_id)

    return {
        "notified": True,
        "throttled": False,
        "telegramQueued": telegram_queued,
        "notificationId": notif_id,
    }
