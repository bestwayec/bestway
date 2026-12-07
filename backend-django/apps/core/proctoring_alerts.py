"""Real-time Telegram Bot alerts for HIGH / CRITICAL Strict Proctoring v2 incidents (async, non-blocking & rate-limited)."""
from __future__ import annotations

import json
import logging
import os
import threading
from datetime import timedelta
from html import escape
from urllib.request import Request, urlopen

from django.utils import timezone

from apps.legacy_schema.models import Group, MockAttempt, User

from .models import ProctorAttemptState, ProctorEvent

logger = logging.getLogger(__name__)

ALERT_COOLDOWN_SECONDS = 20
TELEGRAM_HTTP_TIMEOUT_SECONDS = 5

INSTANT_ALERT_EVENTS = {
    "PASTE_ATTEMPT",
    "DUPLICATE_SESSION",
    "TAB_CLOSED",
}


def should_send_telegram_alert(state: ProctorAttemptState, event: ProctorEvent, now=None) -> bool:
    """Trigger instant Telegram alerts ONLY on HIGH/CRITICAL incidents with per-attempt rate limiting."""
    if event.event_type.startswith("TEACHER_"):
        return False
    if event.severity not in ("HIGH", "CRITICAL"):
        return False

    qualifies = (
        state.strike_count >= 2
        or state.is_proctor_locked
        or event.away_duration_ms > 15000
        or event.event_type in INSTANT_ALERT_EVENTS
    )
    if not qualifies:
        return False

    # Per-attempt rate limit (CRITICAL auto-lock / duplicate / tab-closed bypass cooldown)
    now = now or timezone.now()
    if state.last_telegram_alert_at and event.severity != "CRITICAL":
        if (now - state.last_telegram_alert_at) < timedelta(seconds=ALERT_COOLDOWN_SECONDS):
            return False

    return True


def format_away_duration(ms: int) -> str:
    if not ms or ms <= 0:
        return ""
    seconds = round(ms / 1000)
    if seconds < 60:
        return f"{seconds}s"
    minutes, rem = divmod(seconds, 60)
    return f"{minutes}m {rem}s" if rem else f"{minutes}m"


def format_proctor_alert_message(
    *,
    student_name: str,
    group_name: str,
    exam_title: str,
    event: ProctorEvent,
    state: ProctorAttemptState,
    live_url: str,
) -> str:
    badge = "🚨" if event.severity == "CRITICAL" or state.is_proctor_locked else "⚠️"
    status_line = "LOCKED (Frozen)" if state.is_proctor_locked else event.severity
    location = event.question_ref or (event.skill.capitalize() if event.skill else "Exam")
    away_str = format_away_duration(event.away_duration_ms)

    lines = [
        f"{badge} <b>PROCTORING ALERT — {escape(status_line)}</b>",
        "",
        f"<b>Student:</b> {escape(student_name)}",
        f"<b>Group:</b> {escape(group_name or 'Unassigned')}",
        f"<b>Exam:</b> {escape(exam_title)}",
        f"<b>Event:</b> {escape(event.event_type)} (Strike {state.strike_count}/{state.max_strikes})",
        f"<b>Location:</b> {escape(location)}",
    ]
    if away_str:
        lines.append(f"<b>Away duration:</b> {escape(away_str)}")
    if state.lock_reason and state.is_proctor_locked:
        lines.append(f"<b>Lock reason:</b> {escape(state.lock_reason)}")
    lines.append(f"\n🔗 <a href=\"{escape(live_url)}\">Open Live Proctoring</a>")
    return "\n".join(lines)


def resolve_telegram_chat_ids(supervisor_id: str | None) -> list[str]:
    chat_ids: list[str] = []
    if supervisor_id:
        sup_chat = (
            User.objects.filter(id=supervisor_id, is_active=True)
            .values_list("telegram_chat_id", flat=True)
            .first()
        )
        if sup_chat:
            chat_ids.append(str(sup_chat))

    fallback = (
        os.environ.get("PROCTOR_TELEGRAM_CHAT_ID")
        or os.environ.get("TELEGRAM_PROCTOR_CHAT_ID")
        or ""
    ).strip()
    if fallback and fallback not in chat_ids:
        chat_ids.append(fallback)
    return chat_ids


def _post_telegram_message(token: str, chat_id: str, text: str, live_url: str) -> bool:
    payload = {
        "chat_id": chat_id,
        "text": text,
        "parse_mode": "HTML",
        "disable_web_page_preview": True,
        "reply_markup": {
            "inline_keyboard": [[{"text": "👁 Live Proctor Dashboard", "url": live_url}]]
        },
    }
    req = Request(
        f"https://api.telegram.org/bot{token}/sendMessage",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urlopen(req, timeout=TELEGRAM_HTTP_TIMEOUT_SECONDS) as resp:
            body = json.loads(resp.read() or b"{}")
            return bool(body.get("ok"))
    except Exception:
        # Never log bot token or URLs containing it
        logger.warning("Proctor Telegram alert delivery failed for chat_id=%s", chat_id)
        return False


def dispatch_proctor_telegram_alert(
    *,
    attempt: MockAttempt,
    state: ProctorAttemptState,
    event: ProctorEvent,
    group_id: str | None,
    supervisor_id: str | None,
    now=None,
    sync: bool = False,
    sender=None,
) -> bool:
    """Safely dispatch an async Telegram alert for a HIGH/CRITICAL proctor event.

    Returns True if dispatched, False if skipped/unconfigured/rate-limited.
    """
    now = now or timezone.now()
    if not should_send_telegram_alert(state, event, now=now):
        return False

    token = (os.environ.get("TELEGRAM_BOT_TOKEN") or "").strip()
    chat_ids = resolve_telegram_chat_ids(supervisor_id)
    if not token or not chat_ids:
        logger.info(
            "Proctor Telegram alert skipped (unconfigured bot token or chat_id) for attempt=%s event=%s",
            attempt.id,
            event.event_type,
        )
        return False

    from .teacher_workspace import site_url

    student_name = (
        User.objects.filter(id=attempt.student_id).values_list("name", flat=True).first()
        or "Student"
    )
    group_name = Group.objects.filter(id=group_id).values_list("name", flat=True).first() if group_id else ""
    exam_title = attempt.exam.title if getattr(attempt, "exam", None) else "Mock Exam"
    live_url = site_url(f"/teacher/results?tab=proctor&attempt={attempt.id}")

    text = format_proctor_alert_message(
        student_name=student_name,
        group_name=group_name or "",
        exam_title=exam_title,
        event=event,
        state=state,
        live_url=live_url,
    )

    # Record rate-limit timestamp before spawning delivery thread
    ProctorAttemptState.objects.filter(attempt_id=attempt.id).update(last_telegram_alert_at=now)
    state.last_telegram_alert_at = now

    send_fn = sender or _post_telegram_message

    def _deliver():
        for cid in chat_ids:
            try:
                send_fn(token, cid, text, live_url)
            except Exception:
                logger.warning("Proctor Telegram delivery exception for attempt=%s", attempt.id)

    if sync:
        _deliver()
    else:
        thread = threading.Thread(target=_deliver, name=f"proctor-tg-{attempt.id[:8]}", daemon=True)
        thread.start()
    return True
