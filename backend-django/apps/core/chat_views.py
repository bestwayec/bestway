"""HTTP endpoints for the In-App Messenger (Group chats, Teacher-Student DMs, Voice Notes & Telegram Forward)."""
from __future__ import annotations

from rest_framework.decorators import api_view, parser_classes, permission_classes
from rest_framework.parsers import FormParser, MultiPartParser

from common.auth.permissions import Authenticated

from . import chat_service as service
from .mock_attempt_audio import stream_audio
from .mock_attempt_views import success


@api_view(["GET"])
@permission_classes([Authenticated])
def threads_view(request):
    thread_type = request.query_params.get("type")
    if thread_type and thread_type not in ("group", "direct", "all"):
        service.fail("VALIDATION_ERROR", "type must be all, group, or direct", 400)
    search = request.query_params.get("search", "")
    items = service.list_threads(
        request.user,
        thread_type=None if thread_type in (None, "", "all") else thread_type,
        search=search,
    )
    return success({"threads": items})


@api_view(["POST"])
@permission_classes([Authenticated])
def direct_thread_view(request):
    data = request.data if isinstance(request.data, dict) else {}
    target_user_id = (
        data.get("targetUserId")
        or data.get("userId")
        or data.get("recipientId")
        or ""
    )
    thread = service.open_direct_thread(request.user, str(target_user_id))
    return success(thread, 200)


@api_view(["GET", "POST"])
@permission_classes([Authenticated])
def thread_messages_view(request, thread_id: str):
    if request.method == "GET":
        before = request.query_params.get("before") or None
        after = request.query_params.get("after") or None
        raw_limit = request.query_params.get("limit", "30")
        try:
            limit = int(raw_limit)
        except (TypeError, ValueError):
            service.fail("VALIDATION_ERROR", "limit must be an integer", 400)
        return success(
            service.list_messages(
                request.user,
                thread_id,
                before=before,
                after=after,
                limit=limit,
            )
        )

    data = request.data if isinstance(request.data, dict) else {}
    raw_body = data.get("body") if data.get("body") is not None else data.get("text", "")
    msg = service.send_message(
        request.user,
        thread_id,
        kind=data.get("kind", "text"),
        body=raw_body,
        metadata=data.get("metadata"),
    )
    return success(msg, 201)


@api_view(["POST"])
@permission_classes([Authenticated])
def thread_read_view(request, thread_id: str):
    return success(service.mark_read(request.user, thread_id))


@api_view(["POST"])
@permission_classes([Authenticated])
@parser_classes([MultiPartParser, FormParser])
def thread_voice_view(request, thread_id: str):
    audio_file = (
        request.FILES.get("audio")
        or request.FILES.get("file")
        or request.FILES.get("voice")
        or (list(request.FILES.values())[0] if request.FILES else None)
    )
    duration_sec = (
        request.data.get("durationSec")
        or request.data.get("duration_sec")
        or request.data.get("duration")
    )
    body = request.data.get("body", "")
    msg = service.upload_voice_note(
        request.user,
        thread_id,
        audio_file,
        duration_sec=duration_sec,
        body=body if isinstance(body, str) else "",
    )
    return success(msg, 201)


@api_view(["DELETE"])
@permission_classes([Authenticated])
def message_detail_view(request, message_id: str):
    return success(service.delete_message(request.user, message_id))


@api_view(["GET"])
@permission_classes([Authenticated])
def message_audio_view(request, message_id: str):
    path = service.get_voice_audio_path(request.user, message_id)
    return stream_audio(request, path)


@api_view(["POST"])
@permission_classes([Authenticated])
def forward_telegram_view(request, message_id: str):
    return success(service.forward_to_telegram(request.user, message_id))


@api_view(["GET"])
@permission_classes([Authenticated])
def unread_count_view(request):
    return success(service.get_unread_count(request.user))


@api_view(["GET"])
@permission_classes([Authenticated])
def contacts_view(request):
    search = request.query_params.get("search", "")
    return success({"contacts": service.list_contacts(request.user, search=search)})


@api_view(["GET"])
@permission_classes([Authenticated])
def shareables_view(request):
    thread_id = request.query_params.get("threadId") or None
    return success(service.list_shareables(request.user, thread_id=thread_id))
