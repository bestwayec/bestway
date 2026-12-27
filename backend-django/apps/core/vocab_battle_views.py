"""Vocab Battle REST API Views."""
from django.http import HttpResponse
from rest_framework.decorators import api_view, permission_classes, renderer_classes
from rest_framework.permissions import AllowAny
from rest_framework.renderers import JSONRenderer
from .assessment_views import _XlsxRenderer
from .views import require_authenticated, require_role, success
from apps.core.vocab_battle import (
    build_battle_results_xlsx,
    create_battle_session,
    finish_battle_and_award_points,
    get_battle_state,
    join_battle,
    next_battle_step,
    record_battle_violation,
    submit_battle_answer,
)
from apps.core.models import VocabBattleSession
from common.api.exceptions import ContractAPIException


@api_view(["POST"])
@permission_classes([AllowAny])
def battle_create_view(request):
    """Host creates a live battle session from a VocabularySet."""
    user = require_authenticated(request)
    require_role(request, "teacher", "admin", "super_admin")

    data = request.data if isinstance(request.data, dict) else {}
    set_id = data.get("setId")
    raw_count = data.get("questionCount", 10)
    if raw_count is None or raw_count == "":
        question_count = 10
    else:
        try:
            question_count = int(raw_count)
        except (TypeError, ValueError):
            raise ContractAPIException("VALIDATION_ERROR", "questionCount must be a positive integer", 400)
    if question_count < 1 or question_count > 50:
        raise ContractAPIException("VALIDATION_ERROR", "questionCount must be between 1 and 50", 400)
    if not set_id:
        raise ContractAPIException("SET_ID_REQUIRED", "Lug'at to'plami tanlanmadi", 400)

    result = create_battle_session(user, set_id, question_count=question_count)
    return success(result, status=201)


@api_view(["POST"])
@permission_classes([AllowAny])
def battle_join_view(request):
    """Student joins a live battle by 6-digit PIN."""
    user = require_authenticated(request)
    data = request.data or {}
    pin = (data.get("pin") or "").strip()
    if not pin:
        raise ContractAPIException("PIN_REQUIRED", "PIN-kod kiritilmadi", 400)

    result = join_battle(pin, user)
    return success(result)


@api_view(["GET"])
@permission_classes([AllowAny])
def battle_state_view(request, pin):
    """Poll live state of battle session."""
    user = require_authenticated(request)
    result = get_battle_state(pin, current_user=user)
    return success(result)


@api_view(["POST"])
@permission_classes([AllowAny])
def battle_next_view(request, pin):
    """Host advances battle to next step (QUESTION / LEADERBOARD / FINISHED)."""
    user = require_authenticated(request)
    require_role(request, "teacher", "admin", "super_admin")

    result = next_battle_step(pin, host_user=user)
    return success(result)


@api_view(["POST"])
@permission_classes([AllowAny])
def battle_answer_view(request, pin):
    """Participant submits answer to current question."""
    user = require_authenticated(request)
    data = request.data if isinstance(request.data, dict) else {}
    try:
        q_index = int(data.get("questionIndex", 0))
        sel_index = int(data.get("selectedIndex", 0))
    except (TypeError, ValueError):
        raise ContractAPIException("VALIDATION_ERROR", "Javob ma'lumotlari yaroqsiz", 400)
    elapsed = data.get("elapsedSec", 0.0)  # ignored when the server has the start time

    result = submit_battle_answer(pin, user, q_index, sel_index, elapsed_sec=elapsed)
    return success(result)


@api_view(["POST"])
@permission_classes([AllowAny])
def battle_finish_view(request, pin):
    """Host concludes battle and triggers leaderboard points distribution."""
    user = require_authenticated(request)
    require_role(request, "teacher", "admin", "super_admin")

    session = VocabBattleSession.objects.filter(pin=pin).first()
    if not session:
        raise ContractAPIException("BATTLE_NOT_FOUND", "Bellashuv topilmadi", 404)
    if str(session.host_id) != str(user.id):
        raise ContractAPIException("NOT_HOST", "Faqat mezbon o'qituvchi yakunlay oladi", 403)

    winners = finish_battle_and_award_points(session)
    return success({
        "status": "FINISHED",
        "winners": winners,
    })


@api_view(["POST"])
@permission_classes([AllowAny])
def battle_violation_view(request, pin):
    """Player reports an anti-cheat violation (fullscreen exit, tab switch, blur, copy, etc.)."""
    user = require_authenticated(request)
    data = request.data if isinstance(request.data, dict) else {}
    event_type = data.get("event_type") or data.get("eventType") or ""
    raw_q_index = data.get("question_index")
    if raw_q_index is None:
        raw_q_index = data.get("questionIndex")
    detail = data.get("detail") or ""

    result = record_battle_violation(
        pin,
        user=user,
        event_type=event_type,
        question_index=raw_q_index,
        detail=detail,
    )
    status_code = 201 if result.get("recorded") else 200
    return success(result, status=status_code)


@api_view(["GET"])
@permission_classes([AllowAny])
@renderer_classes([JSONRenderer, _XlsxRenderer])
def battle_export_xlsx_view(request, pin):
    """Host teacher or admin downloads battle results as a styled Excel (.xlsx) workbook."""
    user = require_authenticated(request)
    require_role(request, "teacher", "admin", "super_admin")

    xlsx_bytes, filename = build_battle_results_xlsx(pin, actor=user)
    response = HttpResponse(
        xlsx_bytes,
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    response["Content-Disposition"] = f'attachment; filename="{filename}"'
    response["Cache-Control"] = "private, no-store"
    return response
