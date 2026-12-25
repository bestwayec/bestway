"""Strict Mode v2 & Teacher Proctoring Engine (server-authoritative lock, coalescing, risk scoring, and live dashboard)."""
from __future__ import annotations

import logging
from datetime import timedelta
from uuid import uuid4

from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from apps.legacy_schema.models import Group, MockAnswer, MockAttempt, MockQuestion, Notification, User
from common.api.exceptions import ContractAPIException

from .classroom_roster import active_enrollments
from .live_exam_guard import resolve_attempt_supervision
from .models import ClassroomArchive, ProctorAttemptState, ProctorEvent, ProctorExamPolicy

logger = logging.getLogger(__name__)

VALID_EVENT_TYPES = {
    "FULLSCREEN_EXIT",
    "WINDOW_BLUR",
    "TAB_HIDDEN",
    "TAB_CLOSED",
    "SPLIT_SCREEN",
    "MULTI_MONITOR",
    "PASTE_ATTEMPT",
    "BURST_INPUT",
    "DEVTOOLS_ATTEMPT",
    "OFFLINE_GAP",
    "DUPLICATE_SESSION",
    "TEACHER_UNLOCK",
    "TEACHER_WARNING",
    "TEACHER_FORCE_SUBMIT",
    "TEACHER_INVALIDATE",
}

EVENT_ALIASES = {
    "fullscreen_exit": "FULLSCREEN_EXIT",
    "exit_fullscreen": "FULLSCREEN_EXIT",
    "fullscreen_exited": "FULLSCREEN_EXIT",
    "window_blur": "WINDOW_BLUR",
    "blur": "WINDOW_BLUR",
    "focus_lost": "WINDOW_BLUR",
    "window_focus_lost": "WINDOW_BLUR",
    "tab_hidden": "TAB_HIDDEN",
    "tab_switch": "TAB_HIDDEN",
    "page_hidden": "TAB_HIDDEN",
    "visibility_hidden": "TAB_HIDDEN",
    "tab_closed": "TAB_CLOSED",
    "page_unload": "TAB_CLOSED",
    "split_screen": "SPLIT_SCREEN",
    "multi_monitor": "MULTI_MONITOR",
    "paste_attempt": "PASTE_ATTEMPT",
    "paste_blocked": "PASTE_ATTEMPT",
    "burst_input": "BURST_INPUT",
    "devtools_attempt": "DEVTOOLS_ATTEMPT",
    "devtools_open": "DEVTOOLS_ATTEMPT",
    "devtools_opened": "DEVTOOLS_ATTEMPT",
    "offline_gap": "OFFLINE_GAP",
    "duplicate_session": "DUPLICATE_SESSION",
    "session_conflict": "DUPLICATE_SESSION",
    "teacher_unlock": "TEACHER_UNLOCK",
    "teacher_warning": "TEACHER_WARNING",
    "teacher_force_submit": "TEACHER_FORCE_SUBMIT",
    "teacher_invalidate": "TEACHER_INVALIDATE",
}

STUDENT_REPORTABLE_EVENTS = {
    "FULLSCREEN_EXIT",
    "WINDOW_BLUR",
    "TAB_HIDDEN",
    "TAB_CLOSED",
    "SPLIT_SCREEN",
    "MULTI_MONITOR",
    "PASTE_ATTEMPT",
    "BURST_INPUT",
    "DEVTOOLS_ATTEMPT",
    "OFFLINE_GAP",
    "DUPLICATE_SESSION",
}

BROWSER_EXIT_CLUSTER = {"FULLSCREEN_EXIT", "WINDOW_BLUR", "TAB_HIDDEN", "SPLIT_SCREEN"}
FOCUS_ONLY_EVENTS = {"WINDOW_BLUR", "TAB_HIDDEN"}
ALWAYS_STRIKE_EVENTS = {
    "FULLSCREEN_EXIT",
    "SPLIT_SCREEN",
    "PASTE_ATTEMPT",
    "BURST_INPUT",
    "TAB_CLOSED",
    "DUPLICATE_SESSION",
    "DEVTOOLS_ATTEMPT",
}

COALESCE_WINDOW_MS = 1500
BRIEF_BLUR_MS = 2000
SUSTAINED_AWAY_MS = 3000
AUTO_LOCK_AWAY_MS = 15000
OFFLINE_GAP_SECONDS = 20
SESSION_EXPIRE_SECONDS = 90
DEFAULT_MAX_STRIKES = 3

RISK_WEIGHTS = {
    "FULLSCREEN_EXIT": 25,
    "WINDOW_BLUR": 20,
    "TAB_HIDDEN": 20,
    "TAB_CLOSED": 30,
    "SPLIT_SCREEN": 25,
    "MULTI_MONITOR": 15,
    "PASTE_ATTEMPT": 30,
    "BURST_INPUT": 25,
    "DEVTOOLS_ATTEMPT": 25,
    "OFFLINE_GAP": 15,
    "DUPLICATE_SESSION": 40,
}


def normalize_event_type(raw: str) -> str:
    cleaned = (raw or "").strip()
    upper = cleaned.upper()
    if upper in VALID_EVENT_TYPES:
        return upper
    mapped = EVENT_ALIASES.get(cleaned.lower())
    if mapped:
        return mapped
    raise ContractAPIException("VALIDATION_ERROR", f"Unknown proctor event_type: {raw}", 400)


def exam_max_strikes(exam_id: str) -> int:
    policy = ProctorExamPolicy.objects.filter(exam_id=exam_id).first()
    if policy and policy.max_strikes:
        return max(1, int(policy.max_strikes))
    return DEFAULT_MAX_STRIKES


def is_attempt_strict(attempt: MockAttempt) -> bool:
    """Server-authoritative strict proctoring flag derived from attempt mode, assignment link, and exam policy."""
    if attempt.mode == "timed":
        return True
    if (attempt.media_state or {}).get("homeworkAssignmentId"):
        return True
    group_id, supervisor_id = resolve_attempt_supervision(attempt)
    if supervisor_id or group_id:
        return True
    policy = ProctorExamPolicy.objects.filter(exam_id=attempt.exam_id).first()
    if policy and policy.strict_mode:
        return True
    return False


def get_or_init_state(attempt: MockAttempt, *, is_strict: bool | None = None, lock: bool = False) -> ProctorAttemptState:
    authoritative_strict = is_attempt_strict(attempt)
    # Never allow downgrading strict mode from True to False (server policy/mode is authoritative).
    effective_strict = authoritative_strict or (is_strict is True)
    qs = ProctorAttemptState.objects.select_for_update() if lock else ProctorAttemptState.objects
    state = qs.filter(attempt_id=attempt.id).first()
    if state is not None:
        if effective_strict and not state.is_strict:
            state.is_strict = True
            state.save(update_fields=["is_strict", "updated_at"])
        return state
    state, _ = ProctorAttemptState.objects.get_or_create(
        attempt_id=attempt.id,
        defaults={
            "is_strict": effective_strict,
            "max_strikes": exam_max_strikes(attempt.exam_id),
        },
    )
    if lock:
        state = ProctorAttemptState.objects.select_for_update().get(pk=state.pk)
    if effective_strict and not state.is_strict:
        state.is_strict = True
        state.save(update_fields=["is_strict", "updated_at"])
    return state


def assert_not_proctor_locked(attempt: MockAttempt) -> None:
    """Reject answer mutations with HTTP 423 PROCTOR_LOCKED while locked/invalidated on a strict attempt."""
    if not isinstance(attempt, MockAttempt):
        return
    state = ProctorAttemptState.objects.filter(attempt_id=attempt.id).first()
    if state is None:
        return
    if state.is_proctor_locked or state.integrity_status == "INVALIDATED":
        raise ContractAPIException(
            "PROCTOR_LOCKED",
            state.lock_reason or "Imtihon nazoratchi tomonidan bloklandi. O‘qituvchi ochishini kuting.",
            423,
            {
                "isLocked": True,
                "lockReason": state.lock_reason,
                "strikeCount": state.strike_count,
                "maxStrikes": state.max_strikes,
                "integrityStatus": state.integrity_status,
                "invalidated": state.integrity_status == "INVALIDATED",
            },
        )


def _derive_integrity_status(state: ProctorAttemptState) -> str:
    if state.integrity_status == "INVALIDATED":
        return "INVALIDATED"
    if state.is_proctor_locked:
        return "LOCKED"
    if state.risk_score >= 60 or state.strike_count >= 2:
        return "FLAGGED"
    if state.risk_score >= 20 or state.strike_count >= 1:
        return "REVIEW"
    return "CLEAN"


def _resolve_group_and_supervisor(attempt: MockAttempt) -> tuple[str | None, str | None]:
    group_id, supervisor_id = resolve_attempt_supervision(attempt)
    if group_id and supervisor_id:
        return group_id, supervisor_id
    # Fallback to student's active non-archived classroom group for visibility & alerts
    enr = (
        active_enrollments(student_id=attempt.student_id)
        .select_related("group")
        .exclude(group_id__in=ClassroomArchive.objects.values("group_id"))
        .order_by("-started_at")
        .first()
    )
    if enr and enr.group:
        return enr.group_id, enr.group.teacher_id
    return group_id, supervisor_id


def _should_coalesce(state: ProctorAttemptState, event_type: str, now) -> bool:
    if not state.last_strike_at:
        return False
    elapsed_ms = (now - state.last_strike_at).total_seconds() * 1000
    if elapsed_ms < 0 or elapsed_ms > COALESCE_WINDOW_MS:
        return False
    if event_type in BROWSER_EXIT_CLUSTER and state.last_strike_event_type in BROWSER_EXIT_CLUSTER:
        return True
    if event_type == state.last_strike_event_type:
        return True
    return False


def serialize_state(state: ProctorAttemptState | None) -> dict:
    if state is None:
        return {
            "isStrict": False,
            "isLocked": False,
            "lockReason": "",
            "strikeCount": 0,
            "maxStrikes": DEFAULT_MAX_STRIKES,
            "awayTotalMs": 0,
            "riskScore": 0,
            "integrityStatus": "CLEAN",
            "pendingWarning": "",
            "forceSubmit": False,
            "invalidated": False,
            "lastHeartbeatAt": None,
            "isAwayNow": False,
        }
    return {
        "isStrict": state.is_strict,
        "isLocked": state.is_proctor_locked,
        "lockReason": state.lock_reason,
        "strikeCount": state.strike_count,
        "maxStrikes": state.max_strikes,
        "awayTotalMs": state.away_total_ms,
        "riskScore": state.risk_score,
        "integrityStatus": state.integrity_status,
        "pendingWarning": state.pending_teacher_warning,
        "forceSubmit": state.force_submitted_by_teacher,
        "invalidated": state.integrity_status == "INVALIDATED",
        "lastHeartbeatAt": state.last_heartbeat_at,
        "lastSkill": state.last_skill,
        "lastQuestionRef": state.last_question_ref,
        "isAwayNow": state.is_away_now,
    }


def serialize_event(ev: ProctorEvent) -> dict:
    return {
        "id": ev.id,
        "attemptId": ev.attempt_id,
        "studentId": ev.student_id,
        "examId": ev.exam_id,
        "groupId": ev.group_id,
        "actorId": ev.actor_id,
        "eventType": ev.event_type,
        "severity": ev.severity,
        "skill": ev.skill,
        "questionRef": ev.question_ref,
        "awayDurationMs": ev.away_duration_ms,
        "strikeDelta": ev.strike_delta,
        "riskDelta": ev.risk_delta,
        "coalescedIntoId": ev.coalesced_into_id,
        "metadata": ev.metadata or {},
        "createdAt": ev.created_at,
    }


def _dispatch_high_severity_alert(
    attempt: MockAttempt,
    state: ProctorAttemptState,
    event: ProctorEvent,
    group_id: str | None,
    supervisor_id: str | None,
    now,
) -> None:
    """Hook for real-time teacher Telegram alert dispatch (async & rate-limited)."""
    if event.severity not in ("HIGH", "CRITICAL"):
        return
    if event.event_type.startswith("TEACHER_"):
        return
    try:
        from . import proctoring_alerts

        proctoring_alerts.dispatch_proctor_telegram_alert(
            attempt=attempt,
            state=state,
            event=event,
            group_id=group_id,
            supervisor_id=supervisor_id,
            now=now,
        )
    except ImportError:
        # Milestone 3 attaches proctoring_alerts module; safe no-op before then.
        pass
    except Exception as exc:
        logger.warning("Proctor Telegram alert dispatch failed: %s", exc)


@transaction.atomic
def record_proctor_event(
    attempt: MockAttempt,
    *,
    event_type: str,
    skill: str = "",
    question_ref: str = "",
    away_duration_ms: int = 0,
    metadata: dict | None = None,
    actor_id: str | None = None,
    is_strict: bool | None = None,
    now=None,
) -> dict:
    """Record a forensic proctoring event, apply coalescing & false-positive shield, update risk & auto-lock."""
    now = now or timezone.now()
    canonical_type = normalize_event_type(event_type)
    clean_meta = dict(metadata or {})
    clean_skill = str(skill or attempt.current_skill or "")[:24]
    clean_qref = str(question_ref or "")[:120]
    try:
        away_ms = max(0, int(away_duration_ms or 0))
    except (TypeError, ValueError):
        away_ms = 0

    state = get_or_init_state(attempt, is_strict=is_strict, lock=True)
    group_id, supervisor_id = _resolve_group_and_supervisor(attempt)

    if clean_skill:
        state.last_skill = clean_skill
    if clean_qref:
        state.last_question_ref = clean_qref

    phase = str(clean_meta.get("phase") or "").lower()
    strike_delta = 0
    risk_delta = 0
    coalesced_into_id = None
    severity = "LOW"
    should_lock = False
    lock_reason = ""
    add_away_ms = away_ms

    if canonical_type in FOCUS_ONLY_EVENTS:
        if phase == "leave":
            state.is_away_now = True
            state.away_since = now
            severity = "LOW"
            add_away_ms = 0
        elif away_ms < BRIEF_BLUR_MS:
            # Brief accidental focus glitch (<2000ms without fullscreen exit):
            # LOW telemetry only — logged in timeline, NO strike, NO risk bump, NO Telegram spam.
            state.is_away_now = False
            state.away_since = None
            severity = "LOW"
            strike_delta = 0
            risk_delta = 0
        elif away_ms < SUSTAINED_AWAY_MS:
            # 2000ms..2999ms: medium telemetry, no strike yet
            state.is_away_now = False
            state.away_since = None
            severity = "MEDIUM"
            strike_delta = 0
            risk_delta = 5
        else:
            # Sustained absence >= 3000ms: escalate to strike
            state.is_away_now = False
            state.away_since = None
            if _should_coalesce(state, canonical_type, now):
                coalesced_into_id = state.last_strike_event_id
                clean_meta["coalesced"] = True
                strike_delta = 0
                risk_delta = 0
                severity = "MEDIUM"
            else:
                strike_delta = 1
                risk_delta = 35 if away_ms > AUTO_LOCK_AWAY_MS else RISK_WEIGHTS.get(canonical_type, 20)
                severity = "CRITICAL" if away_ms > AUTO_LOCK_AWAY_MS else "MEDIUM"
            if away_ms > AUTO_LOCK_AWAY_MS:
                should_lock = True
                lock_reason = f"Single absence exceeded 15s ({away_ms / 1000:.1f}s)"
    elif canonical_type in ALWAYS_STRIKE_EVENTS:
        if canonical_type == "FULLSCREEN_EXIT" and phase == "leave":
            state.is_away_now = True
            state.away_since = now
        elif away_ms > 0:
            state.is_away_now = False
            state.away_since = None

        if _should_coalesce(state, canonical_type, now):
            coalesced_into_id = state.last_strike_event_id
            clean_meta["coalesced"] = True
            strike_delta = 0
            risk_delta = 0
            severity = "MEDIUM"
        else:
            strike_delta = 1
            risk_delta = RISK_WEIGHTS.get(canonical_type, 25)
            if canonical_type in ("DUPLICATE_SESSION", "TAB_CLOSED"):
                severity = "CRITICAL"
            elif canonical_type in ("PASTE_ATTEMPT", "BURST_INPUT", "DEVTOOLS_ATTEMPT", "FULLSCREEN_EXIT"):
                severity = "HIGH"
            else:
                severity = "MEDIUM"

        if canonical_type == "DUPLICATE_SESSION":
            should_lock = True
            lock_reason = "Duplicate active session detected"
        if away_ms > AUTO_LOCK_AWAY_MS:
            should_lock = True
            lock_reason = f"Single absence exceeded 15s ({away_ms / 1000:.1f}s)"
    elif canonical_type == "MULTI_MONITOR":
        severity = "MEDIUM"
        risk_delta = RISK_WEIGHTS["MULTI_MONITOR"]
    elif canonical_type == "OFFLINE_GAP":
        severity = "HIGH" if away_ms >= 60000 else "MEDIUM"
        risk_delta = RISK_WEIGHTS["OFFLINE_GAP"]
    else:
        severity = "LOW"

    event_id = str(uuid4())

    if strike_delta > 0:
        state.strike_count += strike_delta
        state.last_strike_at = now
        state.last_strike_event_id = event_id
        state.last_strike_event_type = canonical_type
        if state.strike_count >= 2 and severity in ("LOW", "MEDIUM"):
            severity = "HIGH"

    if add_away_ms > 0 and not coalesced_into_id:
        state.away_total_ms += add_away_ms

    if risk_delta > 0:
        state.risk_score = min(100, state.risk_score + risk_delta)

    # Check strike threshold auto-lock
    if state.is_strict and state.strike_count >= state.max_strikes:
        should_lock = True
        if not lock_reason:
            lock_reason = f"Strike limit reached ({state.strike_count}/{state.max_strikes})"

    if should_lock and state.is_strict and state.integrity_status != "INVALIDATED":
        state.is_proctor_locked = True
        state.lock_reason = lock_reason
        if not state.locked_at:
            state.locked_at = now
        severity = "CRITICAL"

    state.integrity_status = _derive_integrity_status(state)
    state.save()

    event = ProctorEvent.objects.create(
        id=event_id,
        attempt_id=attempt.id,
        student_id=attempt.student_id,
        exam_id=attempt.exam_id,
        group_id=group_id,
        actor_id=actor_id or attempt.student_id,
        event_type=canonical_type,
        severity=severity,
        skill=clean_skill,
        question_ref=clean_qref,
        away_duration_ms=away_ms,
        strike_delta=strike_delta,
        risk_delta=risk_delta,
        coalesced_into_id=coalesced_into_id,
        metadata=clean_meta,
    )

    if strike_delta > 0:
        MockAttempt.objects.filter(pk=attempt.id).update(anti_cheat_count=state.strike_count)

    # In-app notification for teacher (throttled/deduplicated) on meaningful violations
    if (
        supervisor_id
        and not coalesced_into_id
        and not canonical_type.startswith("TEACHER_")
        and (strike_delta > 0 or severity in ("MEDIUM", "HIGH", "CRITICAL"))
    ):
        from .anticheat_notifications import notify_teacher_anticheat_violation

        exam_title = attempt.exam.title if getattr(attempt, "exam", None) else "Mock Exam"
        notify_teacher_anticheat_violation(
            student_id=attempt.student_id,
            teacher_id=supervisor_id,
            group_id=group_id,
            title=exam_title,
            violation_type=canonical_type,
            total_count=max(state.strike_count, int(attempt.anti_cheat_count or 0), 1),
            source="exam",
            context_id=attempt.id,
            force=bool(state.is_proctor_locked),
            now=now,
            skip_telegram=severity in ("HIGH", "CRITICAL"),
        )

    if severity in ("HIGH", "CRITICAL") and not coalesced_into_id:
        transaction.on_commit(
            lambda: _dispatch_high_severity_alert(attempt, state, event, group_id, supervisor_id, now),
            robust=True,
        )

    return {
        "event": serialize_event(event),
        "coalesced": bool(coalesced_into_id),
        "state": serialize_state(state),
        "serverTime": now,
    }


@transaction.atomic
def record_heartbeat(
    attempt: MockAttempt,
    *,
    session_token: str = "",
    skill: str = "",
    question_ref: str = "",
    is_away: bool | None = None,
    ack_warning: bool = False,
    is_strict: bool | None = None,
    now=None,
) -> dict:
    """Validate active session token, detect >20s offline gaps, and return authoritative lock/command state."""
    now = now or timezone.now()
    state = get_or_init_state(attempt, is_strict=is_strict, lock=True)
    clean_token = str(session_token or "").strip()[:128]
    clean_skill = str(skill or attempt.current_skill or "")[:24]
    clean_qref = str(question_ref or "")[:120]

    duplicate_detected = False
    offline_gap_ms = 0

    if clean_skill:
        state.last_skill = clean_skill
    if clean_qref:
        state.last_question_ref = clean_qref

    if is_away is not None:
        state.is_away_now = bool(is_away)
        state.away_since = now if is_away else None

    # Validate active session token
    if clean_token:
        if not state.active_session_token:
            state.active_session_token = clean_token
        elif state.active_session_token != clean_token:
            recently_active = (
                state.last_heartbeat_at is not None
                and (now - state.last_heartbeat_at) <= timedelta(seconds=SESSION_EXPIRE_SECONDS)
            )
            if recently_active or state.last_heartbeat_at is None:
                duplicate_detected = True
            else:
                # Old tab timed out cleanly; adopt new session token
                state.active_session_token = clean_token

    # Detect offline gap > 20s while attempt is in_progress and not already locked
    if (
        not duplicate_detected
        and attempt.status == "in_progress"
        and state.last_heartbeat_at is not None
        and not state.is_proctor_locked
    ):
        gap_seconds = (now - state.last_heartbeat_at).total_seconds()
        if gap_seconds > OFFLINE_GAP_SECONDS:
            offline_gap_ms = int(gap_seconds * 1000)

    state.last_heartbeat_at = now
    warning_to_return = state.pending_teacher_warning
    if ack_warning and state.pending_teacher_warning:
        state.pending_teacher_warning = ""
        warning_to_return = ""
    state.save()

    if duplicate_detected:
        record_proctor_event(
            attempt,
            event_type="DUPLICATE_SESSION",
            skill=clean_skill,
            question_ref=clean_qref,
            metadata={"incomingTokenPrefix": clean_token[:8]},
            is_strict=state.is_strict,
            now=now,
        )
        state.refresh_from_db()
    elif offline_gap_ms > 0:
        record_proctor_event(
            attempt,
            event_type="OFFLINE_GAP",
            skill=clean_skill,
            question_ref=clean_qref,
            away_duration_ms=offline_gap_ms,
            metadata={"gapSeconds": round(offline_gap_ms / 1000.0, 1)},
            is_strict=state.is_strict,
            now=now,
        )
        state.refresh_from_db()

    return {
        "isLocked": state.is_proctor_locked,
        "lockReason": state.lock_reason,
        "strikeCount": state.strike_count,
        "maxStrikes": state.max_strikes,
        "riskScore": state.risk_score,
        "integrityStatus": state.integrity_status,
        "awayTotalMs": state.away_total_ms,
        "pendingWarning": warning_to_return,
        "forceSubmit": bool(state.force_submitted_by_teacher or attempt.status != "in_progress"),
        "invalidated": state.integrity_status == "INVALIDATED",
        "offlineGapDetected": offline_gap_ms > 0,
        "duplicateSessionDetected": duplicate_detected,
        "serverTime": now,
    }


def assert_can_proctor_attempt(actor, attempt: MockAttempt) -> None:
    """Strictly verify teacher/admin permission over the target attempt."""
    if actor.role in ("admin", "super_admin"):
        return
    if actor.role != "teacher":
        raise ContractAPIException("FORBIDDEN", "Faqat o‘qituvchi yoki admin boshqara oladi", 403)

    from .classroom_results import explicit_teacher_access

    if explicit_teacher_access(actor, attempt, grade=True):
        return

    # Also allow if attempt has no competing supervisor and student is in teacher's active classroom
    _, supervisor_id = resolve_attempt_supervision(attempt)
    if supervisor_id and supervisor_id != actor.id:
        raise ContractAPIException("FORBIDDEN", "Bu imtihon boshqa o‘qituvchi nazoratida", 403)

    teaches_student = (
        active_enrollments(student_id=attempt.student_id)
        .filter(group__teacher_id=actor.id)
        .exclude(group_id__in=ClassroomArchive.objects.values("group_id"))
        .exists()
    )
    if teaches_student:
        return

    raise ContractAPIException("FORBIDDEN", "Bu o‘quvchining imtihonini boshqarish huquqingiz yo‘q", 403)


def _record_teacher_action_event(
    actor,
    attempt: MockAttempt,
    state: ProctorAttemptState,
    *,
    event_type: str,
    severity: str = "LOW",
    metadata: dict | None = None,
) -> ProctorEvent:
    group_id, _ = _resolve_group_and_supervisor(attempt)
    return ProctorEvent.objects.create(
        id=str(uuid4()),
        attempt_id=attempt.id,
        student_id=attempt.student_id,
        exam_id=attempt.exam_id,
        group_id=group_id,
        actor_id=actor.id,
        event_type=event_type,
        severity=severity,
        skill=state.last_skill or attempt.current_skill or "",
        question_ref=state.last_question_ref or "",
        away_duration_ms=0,
        strike_delta=0,
        risk_delta=0,
        metadata={**(metadata or {}), "teacherName": getattr(actor, "name", "")},
    )


@transaction.atomic
def teacher_unlock(actor, attempt_id: str, *, reason: str = "", reset_strikes: bool = False) -> dict:
    attempt = MockAttempt.objects.select_for_update().select_related("exam").filter(id=attempt_id).first()
    if attempt is None:
        raise ContractAPIException("MOCK_ATTEMPT_NOT_FOUND", "Urinish topilmadi", 404)
    assert_can_proctor_attempt(actor, attempt)

    now = timezone.now()
    state = get_or_init_state(attempt, is_strict=True, lock=True)
    if state.integrity_status == "INVALIDATED":
        raise ContractAPIException("ATTEMPT_INVALIDATED", "Bekor qilingan imtihonni ochib bo‘lmaydi", 409)

    clean_reason = str(reason or "").strip()[:500]
    state.is_proctor_locked = False
    state.lock_reason = ""
    state.unlocked_by_id = actor.id
    state.unlocked_at = now
    state.is_away_now = False
    state.away_since = None
    if reset_strikes:
        state.strike_count = 0
    elif state.strike_count >= state.max_strikes:
        # Preserve forensic strike count while granting one fresh strike allowance after teacher unlock
        state.max_strikes = state.strike_count + 1
    state.integrity_status = _derive_integrity_status(state)
    state.save()

    ev = _record_teacher_action_event(
        actor,
        attempt,
        state,
        event_type="TEACHER_UNLOCK",
        severity="LOW",
        metadata={"reason": clean_reason, "resetStrikes": bool(reset_strikes)},
    )
    return {"unlocked": True, "state": serialize_state(state), "event": serialize_event(ev)}


@transaction.atomic
def teacher_warn(actor, attempt_id: str, *, message: str) -> dict:
    clean_message = str(message or "").strip()[:500]
    if not clean_message:
        raise ContractAPIException("VALIDATION_ERROR", "Warning message is required", 400)

    attempt = MockAttempt.objects.select_for_update().select_related("exam").filter(id=attempt_id).first()
    if attempt is None:
        raise ContractAPIException("MOCK_ATTEMPT_NOT_FOUND", "Urinish topilmadi", 404)
    assert_can_proctor_attempt(actor, attempt)

    now = timezone.now()
    state = get_or_init_state(attempt, is_strict=True, lock=True)
    state.pending_teacher_warning = clean_message
    state.pending_warning_at = now
    state.pending_warning_by_id = actor.id
    state.save(update_fields=["pending_teacher_warning", "pending_warning_at", "pending_warning_by_id", "updated_at"])

    ev = _record_teacher_action_event(
        actor,
        attempt,
        state,
        event_type="TEACHER_WARNING",
        severity="MEDIUM",
        metadata={"message": clean_message},
    )
    return {"warned": True, "state": serialize_state(state), "event": serialize_event(ev)}


@transaction.atomic
def teacher_force_submit(actor, attempt_id: str, *, reason: str = "") -> dict:
    from .mock_submissions import submit

    attempt = MockAttempt.objects.select_for_update().select_related("exam").filter(id=attempt_id).first()
    if attempt is None:
        raise ContractAPIException("MOCK_ATTEMPT_NOT_FOUND", "Urinish topilmadi", 404)
    assert_can_proctor_attempt(actor, attempt)

    clean_reason = str(reason or "").strip()[:500]
    state = get_or_init_state(attempt, is_strict=True, lock=True)
    state.force_submitted_by_teacher = True
    state.is_proctor_locked = False
    state.lock_reason = ""
    state.is_away_now = False
    state.away_since = None
    state.integrity_status = _derive_integrity_status(state)
    state.save()

    ev = _record_teacher_action_event(
        actor,
        attempt,
        state,
        event_type="TEACHER_FORCE_SUBMIT",
        severity="HIGH",
        metadata={"reason": clean_reason},
    )

    submit_result = None
    if attempt.status == "in_progress":
        submit_result = submit(actor, attempt.id, force=True, proctor_authorized=True)

    return {
        "forceSubmitted": True,
        "state": serialize_state(state),
        "event": serialize_event(ev),
        "submission": submit_result,
    }


@transaction.atomic
def teacher_invalidate(actor, attempt_id: str, *, reason: str = "") -> dict:
    attempt = MockAttempt.objects.select_for_update().select_related("exam").filter(id=attempt_id).first()
    if attempt is None:
        raise ContractAPIException("MOCK_ATTEMPT_NOT_FOUND", "Urinish topilmadi", 404)
    assert_can_proctor_attempt(actor, attempt)

    now = timezone.now()
    clean_reason = str(reason or "Attempt invalidated due to proctoring violation").strip()[:500]
    state = get_or_init_state(attempt, is_strict=True, lock=True)
    state.integrity_status = "INVALIDATED"
    state.is_proctor_locked = True
    state.lock_reason = clean_reason
    state.invalidated_by_id = actor.id
    state.invalidated_reason = clean_reason
    state.invalidated_at = now
    state.is_away_now = False
    state.away_since = None
    state.save()

    if attempt.status == "in_progress":
        attempt.status = "completed"
        attempt.submitted_at = attempt.submitted_at or now
        attempt.finished_at = now
        attempt.save(update_fields=["status", "submitted_at", "finished_at"])

    ev = _record_teacher_action_event(
        actor,
        attempt,
        state,
        event_type="TEACHER_INVALIDATE",
        severity="CRITICAL",
        metadata={"reason": clean_reason},
    )
    return {"invalidated": True, "state": serialize_state(state), "event": serialize_event(ev)}


def get_proctor_timeline(actor, attempt_id: str) -> dict:
    attempt = MockAttempt.objects.select_related("exam", "student__user").filter(id=attempt_id).first()
    if attempt is None:
        raise ContractAPIException("MOCK_ATTEMPT_NOT_FOUND", "Urinish topilmadi", 404)
    assert_can_proctor_attempt(actor, attempt)

    state = ProctorAttemptState.objects.filter(attempt_id=attempt.id).first()
    events = list(ProctorEvent.objects.filter(attempt_id=attempt.id).order_by("created_at"))
    group_id, _ = _resolve_group_and_supervisor(attempt)
    group_name = Group.objects.filter(id=group_id).values_list("name", flat=True).first() if group_id else None

    return {
        "attemptId": attempt.id,
        "studentId": attempt.student_id,
        "studentName": (attempt.student.user.name if attempt.student and attempt.student.user else "") or "Student",
        "examId": attempt.exam_id,
        "examTitle": attempt.exam.title if attempt.exam else "",
        "groupId": group_id,
        "groupName": group_name,
        "attemptStatus": attempt.status,
        "mode": attempt.mode,
        "startedAt": attempt.started_at,
        "submittedAt": attempt.submitted_at,
        "state": serialize_state(state),
        "events": [serialize_event(ev) for ev in events],
        "serverTime": timezone.now(),
    }


def _other_live_supervised_attempt_ids(teacher_id: str) -> set[str]:
    """Return attempt IDs from live exam sessions supervised by a DIFFERENT teacher."""
    from django.db import connection

    with connection.cursor() as cursor:
        cursor.execute("SELECT to_regclass(%s) IS NOT NULL", ['"LiveExamParticipant"'])
        if not cursor.fetchone()[0]:
            return set()
        cursor.execute(
            '''SELECT p.attempt_id
               FROM "LiveExamParticipant" p
               JOIN "LiveExamSession" s ON s.id = p.session_id
               WHERE s.teacher_id <> %s AND p.attempt_id IS NOT NULL''',
            [teacher_id],
        )
        return {row[0] for row in cursor.fetchall() if row[0]}


def _authorized_attempt_queryset(actor, *, group_id: str = ""):
    qs = MockAttempt.objects.select_related("exam", "student__user")
    if actor.role == "teacher":
        from .classroom_results import assignment_attempts
        from .homework_scoring import ASSIGNMENT_KEY
        from .models import HomeworkSubmission
        from .teacher_gradebook import _live_supervised_attempt_ids

        teacher_groups = list(
            Group.objects.filter(teacher_id=actor.id)
            .exclude(id__in=ClassroomArchive.objects.values("group_id"))
            .values_list("id", flat=True)
        )
        if group_id and group_id not in teacher_groups:
            return qs.none()
        enrolled_students = list(
            active_enrollments(group_id__in=teacher_groups).values_list("student_id", flat=True)
        ) if teacher_groups else []
        assigned_ids = set(assignment_attempts(qs, teacher_id=actor.id, include_practice_shares=False).values_list("id", flat=True))
        live_ids = _live_supervised_attempt_ids(actor.id)
        direct_ids = assigned_ids | live_ids

        excluded_ids = set()
        if enrolled_students:
            enrolled_qs = qs.filter(student_id__in=enrolled_students).exclude(id__in=direct_ids)
            sub_attempt_ids = set(
                HomeworkSubmission.objects.filter(
                    student_id__in=enrolled_students,
                    source="exam_attempt",
                    attempt_id__isnull=False,
                ).values_list("attempt_id", flat=True)
            )
            other_live_ids = _other_live_supervised_attempt_ids(actor.id)
            potentially_supervised = enrolled_qs.filter(
                Q(media_state__has_key=ASSIGNMENT_KEY)
                | Q(id__in=sub_attempt_ids)
                | Q(id__in=other_live_ids)
            )
            for candidate in potentially_supervised:
                _, supervisor_id = resolve_attempt_supervision(candidate)
                if supervisor_id and supervisor_id != actor.id:
                    excluded_ids.add(candidate.id)

        enrolled_filter = Q(student_id__in=enrolled_students)
        if excluded_ids:
            enrolled_filter &= ~Q(id__in=excluded_ids)
        qs = qs.filter(Q(id__in=direct_ids) | enrolled_filter)
    if group_id:
        student_ids = list(active_enrollments(group_id=group_id).values_list("student_id", flat=True))
        qs = qs.filter(student_id__in=student_ids)
    return qs


def _candidate_live_pill(attempt: MockAttempt, state: ProctorAttemptState | None, now) -> str:
    if state and state.integrity_status == "INVALIDATED":
        return "INVALIDATED"
    if state and state.is_proctor_locked:
        return "LOCKED"
    if attempt.status != "in_progress":
        return "SUBMITTED"
    if state and state.is_away_now:
        return "AWAY_NOW"
    if state and state.last_heartbeat_at and (now - state.last_heartbeat_at) > timedelta(seconds=OFFLINE_GAP_SECONDS):
        return "AWAY_NOW"
    if state and (state.strike_count >= 1 or state.risk_score >= 20 or state.pending_teacher_warning):
        return "WARNING"
    return "ONLINE_CLEAN"


def get_live_proctor_dashboard(actor, *, group_id: str = "", include_recent_minutes: int = 120) -> dict:
    if actor.role not in ("teacher", "admin", "super_admin"):
        raise ContractAPIException("FORBIDDEN", "Ruxsat berilmagan", 403)

    now = timezone.now()
    cutoff = now - timedelta(minutes=max(5, min(1440, include_recent_minutes)))

    base_qs = _authorized_attempt_queryset(actor, group_id=group_id)
    attempts = list(
        base_qs.filter(
            Q(status="in_progress")
            | Q(proctor_state__is_proctor_locked=True)
            | Q(proctor_state__updated_at__gte=cutoff, mode="timed")
        )
        .distinct()
        .order_by("-started_at")[:100]
    )
    attempt_ids = [a.id for a in attempts]
    states = {s.attempt_id: s for s in ProctorAttemptState.objects.filter(attempt_id__in=attempt_ids)}

    answer_counts = {}
    total_q_by_exam = {}
    if attempt_ids:
        from django.db.models import Count

        answer_counts = dict(
            MockAnswer.objects.filter(attempt_id__in=attempt_ids)
            .exclude(response="", audio_key__isnull=True)
            .values("attempt_id")
            .annotate(n=Count("id"))
            .values_list("attempt_id", "n")
        )
        exam_ids = {a.exam_id for a in attempts}
        total_q_by_exam = dict(
            MockQuestion.objects.filter(group__section__exam_id__in=exam_ids)
            .values("group__section__exam_id")
            .annotate(n=Count("id"))
            .values_list("group__section__exam_id", "n")
        )

    # Resolve group names in bulk
    student_ids = {a.student_id for a in attempts}
    student_group_map = {}
    if student_ids:
        enr_qs = active_enrollments(student_id__in=student_ids).select_related("group")
        if actor.role == "teacher":
            enr_qs = enr_qs.filter(group__teacher_id=actor.id)
        for enr in enr_qs:
            if enr.student_id not in student_group_map and enr.group:
                student_group_map[enr.student_id] = (enr.group_id, enr.group.name)

    candidates = []
    for a in attempts:
        st = states.get(a.id)
        gid, gname = student_group_map.get(a.student_id, (None, None))
        pill = _candidate_live_pill(a, st, now)
        candidates.append({
            "attemptId": a.id,
            "studentId": a.student_id,
            "studentName": (a.student.user.name if a.student and a.student.user else "") or "Student",
            "groupId": gid,
            "groupName": gname or "—",
            "examId": a.exam_id,
            "examTitle": a.exam.title if a.exam else "",
            "attemptStatus": a.status,
            "mode": a.mode,
            "liveStatus": pill,
            "currentSkill": (st.last_skill if st and st.last_skill else a.current_skill) or "",
            "currentQuestionRef": st.last_question_ref if st else "",
            "answeredCount": answer_counts.get(a.id, 0),
            "totalQuestions": total_q_by_exam.get(a.exam_id, 0),
            "strikeCount": st.strike_count if st else 0,
            "maxStrikes": st.max_strikes if st else DEFAULT_MAX_STRIKES,
            "awayTotalMs": st.away_total_ms if st else 0,
            "riskScore": st.risk_score if st else 0,
            "integrityStatus": st.integrity_status if st else "CLEAN",
            "isLocked": st.is_proctor_locked if st else False,
            "lockReason": st.lock_reason if st else "",
            "pendingWarning": st.pending_teacher_warning if st else "",
            "lastHeartbeatAt": st.last_heartbeat_at if st else None,
            "startedAt": a.started_at,
        })

    # Sort priority: LOCKED -> AWAY_NOW -> WARNING -> ONLINE_CLEAN -> SUBMITTED -> INVALIDATED
    priority = {"LOCKED": 0, "AWAY_NOW": 1, "WARNING": 2, "ONLINE_CLEAN": 3, "SUBMITTED": 4, "INVALIDATED": 5}
    candidates.sort(key=lambda c: (priority.get(c["liveStatus"], 9), -c["riskScore"]))

    # Alerts feed (recent MEDIUM/HIGH/CRITICAL events across authorized attempts)
    alerts_qs = (
        ProctorEvent.objects.filter(
            attempt_id__in=attempt_ids,
            severity__in=("MEDIUM", "HIGH", "CRITICAL"),
        )
        .select_related("student", "exam", "group")
        .order_by("-created_at")[:50]
    )
    alerts = [
        {
            **serialize_event(ev),
            "studentName": ev.student.name if ev.student else "Student",
            "examTitle": ev.exam.title if ev.exam else "",
            "groupName": ev.group.name if ev.group else "—",
            "strikeCount": states[ev.attempt_id].strike_count if ev.attempt_id in states else 0,
            "maxStrikes": states[ev.attempt_id].max_strikes if ev.attempt_id in states else DEFAULT_MAX_STRIKES,
            "isLocked": states[ev.attempt_id].is_proctor_locked if ev.attempt_id in states else False,
            "integrityStatus": states[ev.attempt_id].integrity_status if ev.attempt_id in states else "CLEAN",
        }
        for ev in alerts_qs
    ]

    summary = {
        "totalActive": sum(1 for c in candidates if c["attemptStatus"] == "in_progress"),
        "lockedCount": sum(1 for c in candidates if c["isLocked"] and c["integrityStatus"] != "INVALIDATED"),
        "awayCount": sum(1 for c in candidates if c["liveStatus"] == "AWAY_NOW"),
        "warningCount": sum(1 for c in candidates if c["liveStatus"] == "WARNING"),
        "cleanCount": sum(1 for c in candidates if c["liveStatus"] == "ONLINE_CLEAN"),
        "criticalAlertsCount": sum(1 for a in alerts if a["severity"] in ("HIGH", "CRITICAL")),
    }

    return {
        "candidates": candidates,
        "alerts": alerts,
        "summary": summary,
        "serverTime": now,
    }
