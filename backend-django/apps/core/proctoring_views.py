"""HTTP endpoints for Strict Proctoring v2 (student event/beacon, heartbeat, and teacher controls)."""
from __future__ import annotations

import hmac
import json

from django.views.decorators.csrf import csrf_exempt
from rest_framework.decorators import api_view, parser_classes, permission_classes
from rest_framework.parsers import BaseParser, JSONParser
from rest_framework.permissions import AllowAny

from apps.legacy_schema.models import MockAttempt
from common.api.exceptions import ContractAPIException
from common.auth.permissions import Authenticated, roles

from . import attempt_signature
from . import mock_attempts as engine
from . import proctoring
from .mock_attempt_views import success
from .models import ProctorAttemptState


class PlainTextJSONParser(BaseParser):
    """Accept text/plain JSON payloads sent by navigator.sendBeacon."""

    media_type = "text/plain"

    def parse(self, stream, media_type=None, parser_context=None):
        raw = stream.read()
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8", errors="ignore")
        raw = (raw or "").strip()
        if not raw:
            return {}
        try:
            parsed = json.loads(raw)
        except Exception:
            raise ContractAPIException("VALIDATION_ERROR", "Invalid JSON payload", 400)
        if not isinstance(parsed, dict):
            raise ContractAPIException("VALIDATION_ERROR", "Payload must be a JSON object", 400)
        return parsed


def _parse_json_or_beacon_body(request) -> dict:
    """Safely parse standard DRF JSON body OR navigator.sendBeacon text/plain JSON body."""
    if isinstance(getattr(request, "data", None), dict) and request.data:
        return dict(request.data)
    raw = request.body
    if not raw:
        return {}
    if isinstance(raw, bytes):
        raw = raw.decode("utf-8", errors="ignore")
    raw = raw.strip()
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except Exception:
        raise ContractAPIException("VALIDATION_ERROR", "Invalid JSON payload", 400)
    if not isinstance(parsed, dict):
        raise ContractAPIException("VALIDATION_ERROR", "Payload must be a JSON object", 400)
    return parsed


def _resolve_student_attempt_for_event(request, attempt_id: str, data: dict) -> tuple[MockAttempt, str]:
    """Authenticate student via JWT OR via tamper-evident attempt signature / active session token for sendBeacon."""
    user = getattr(request, "user", None)
    if user is not None and getattr(user, "is_authenticated", False):
        if user.role not in ("student", "admin", "super_admin"):
            raise ContractAPIException("FORBIDDEN", "Ruxsat berilmagan", 403)
        attempt = engine.own(user, attempt_id)
        return attempt, user.id

    # Unauthenticated sendBeacon path (pagehide/beforeunload): require HMAC sessionSignature or matching active sessionToken
    attempt = MockAttempt.objects.select_related("exam").filter(id=attempt_id).first()
    if attempt is None:
        raise ContractAPIException("UNAUTHORIZED", "Token yaroqsiz yoki muddati tugagan", 401)

    sig = str(data.get("sessionSignature") or request.META.get(attempt_signature.HEADER, "") or "").strip()
    token = str(data.get("sessionToken") or "").strip()

    sig_valid = bool(sig) and hmac.compare_digest(sig, attempt_signature.sign(attempt))
    token_valid = False
    if not sig_valid and token:
        state = ProctorAttemptState.objects.filter(attempt_id=attempt.id).first()
        if state and state.active_session_token and hmac.compare_digest(token, state.active_session_token):
            token_valid = True

    if not (sig_valid or token_valid):
        raise ContractAPIException("UNAUTHORIZED", "Token yaroqsiz yoki muddati tugagan", 401)

    return attempt, attempt.student_id


@csrf_exempt
@api_view(["POST"])
@permission_classes([AllowAny])
@parser_classes([JSONParser, PlainTextJSONParser])
def proctor_event_view(request, attempt_id: str):
    data = _parse_json_or_beacon_body(request)
    attempt, actor_id = _resolve_student_attempt_for_event(request, attempt_id, data)

    raw_event = data.get("eventType") or data.get("event_type") or data.get("event")
    if not isinstance(raw_event, str) or not raw_event.strip():
        raise ContractAPIException("VALIDATION_ERROR", "eventType is required", 400)

    canonical = proctoring.normalize_event_type(raw_event)
    if canonical not in proctoring.STUDENT_REPORTABLE_EVENTS:
        raise ContractAPIException("FORBIDDEN", "Student cannot submit teacher proctor events", 403)

    skill = str(data.get("skill") or attempt.current_skill or "")[:24]
    question_ref = str(data.get("questionRef") or data.get("question_ref") or "")[:120]
    away_ms = data.get("awayDurationMs")
    if away_ms is None:
        away_ms = data.get("away_duration_ms", 0)
    metadata = data.get("metadata")
    if metadata is not None and not isinstance(metadata, dict):
        raise ContractAPIException("VALIDATION_ERROR", "metadata must be an object", 400)
    is_strict = data.get("isStrict", data.get("is_strict", attempt.mode == "timed"))

    result = proctoring.record_proctor_event(
        attempt,
        event_type=canonical,
        skill=skill,
        question_ref=question_ref,
        away_duration_ms=away_ms,
        metadata=metadata,
        actor_id=actor_id,
        is_strict=bool(is_strict),
    )
    return success(result, 201)


@api_view(["POST"])
@permission_classes([Authenticated])
def proctor_heartbeat_view(request, attempt_id: str):
    if request.user.role not in ("student", "admin", "super_admin"):
        raise ContractAPIException("FORBIDDEN", "Ruxsat berilmagan", 403)
    attempt = engine.own(request.user, attempt_id)
    data = request.data if isinstance(request.data, dict) else {}

    session_token = str(
        data.get("sessionToken")
        or data.get("session_token")
        or request.META.get("HTTP_X_EXAM_SESSION", "")
        or ""
    ).strip()
    skill = str(data.get("skill") or attempt.current_skill or "")[:24]
    question_ref = str(data.get("questionRef") or data.get("question_ref") or "")[:120]
    is_away = data.get("isAway", data.get("is_away"))
    if is_away is not None:
        is_away = bool(is_away)
    ack_warning = bool(data.get("ackWarning") or data.get("ack_warning"))
    is_strict = bool(data.get("isStrict", data.get("is_strict", attempt.mode == "timed")))

    result = proctoring.record_heartbeat(
        attempt,
        session_token=session_token,
        skill=skill,
        question_ref=question_ref,
        is_away=is_away,
        ack_warning=ack_warning,
        is_strict=is_strict,
    )
    return success(result, 200)


@api_view(["POST"])
@permission_classes([roles("teacher", "admin", "super_admin")])
def proctor_unlock_view(request, attempt_id: str):
    data = request.data if isinstance(request.data, dict) else {}
    reason = str(data.get("reason") or "")
    reset_strikes = bool(data.get("resetStrikes") or data.get("reset_strikes"))
    return success(proctoring.teacher_unlock(request.user, attempt_id, reason=reason, reset_strikes=reset_strikes))


@api_view(["POST"])
@permission_classes([roles("teacher", "admin", "super_admin")])
def proctor_warn_view(request, attempt_id: str):
    data = request.data if isinstance(request.data, dict) else {}
    message = str(data.get("message") or data.get("warning") or "")
    return success(proctoring.teacher_warn(request.user, attempt_id, message=message))


@api_view(["POST"])
@permission_classes([roles("teacher", "admin", "super_admin")])
def proctor_force_submit_view(request, attempt_id: str):
    data = request.data if isinstance(request.data, dict) else {}
    reason = str(data.get("reason") or "")
    return success(proctoring.teacher_force_submit(request.user, attempt_id, reason=reason))


@api_view(["POST"])
@permission_classes([roles("teacher", "admin", "super_admin")])
def proctor_invalidate_view(request, attempt_id: str):
    data = request.data if isinstance(request.data, dict) else {}
    reason = str(data.get("reason") or "")
    return success(proctoring.teacher_invalidate(request.user, attempt_id, reason=reason))


@api_view(["GET"])
@permission_classes([roles("teacher", "admin", "super_admin")])
def proctor_timeline_view(request, attempt_id: str):
    return success(proctoring.get_proctor_timeline(request.user, attempt_id))


@api_view(["GET"])
@permission_classes([roles("teacher", "admin", "super_admin")])
def proctor_live_view(request):
    group_id = str(request.query_params.get("groupId") or request.query_params.get("group_id") or "").strip()
    try:
        recent_min = int(request.query_params.get("recentMinutes", 120))
    except (TypeError, ValueError):
        recent_min = 120
    return success(proctoring.get_live_proctor_dashboard(request.user, group_id=group_id, include_recent_minutes=recent_min))
