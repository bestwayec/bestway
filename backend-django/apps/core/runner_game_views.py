from __future__ import annotations

from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.request import Request
from rest_framework.response import Response

from .views import success
from . import runner_game_service as service


def _bounded_int(value, default, upper=100):
    try:
        return max(1, min(int(value or default), upper))
    except (TypeError, ValueError):
        return default


@api_view(["GET"])
@permission_classes([AllowAny])
def runner_questions_view(request: Request) -> Response:
    """Return a randomized batch of vocabulary runner questions (set, assignment, exam track, missed words, or mix)."""
    limit = _bounded_int(request.query_params.get("limit"), 40)
    category = request.query_params.get("category")
    set_id = (
        request.query_params.get("setId")
        or request.query_params.get("set_id")
        or request.query_params.get("collectionId")
        or request.query_params.get("collection_id")
    )
    assignment_id = request.query_params.get("assignmentId") or request.query_params.get("assignment_id")
    track = request.query_params.get("track") or request.query_params.get("examTrack")
    mode = request.query_params.get("mode")
    raw_word_ids = request.query_params.get("wordIds") or request.query_params.get("word_ids") or ""
    word_ids = [w.strip() for w in raw_word_ids.split(",") if w.strip()] if raw_word_ids else None

    user = getattr(request, "user", None)
    raw_questions, meta = service.get_runner_questions_bundle(
        limit=limit,
        category=category,
        set_id=set_id,
        assignment_id=assignment_id,
        track=track,
        mode=mode,
        word_ids=word_ids,
        user=user,
    )
    public_questions = service._strip_internal_fields(raw_questions)
    if request.query_params.get("session") == "1":
        # A scored game: the server keeps the issued answers and the start time.
        session_id = (
            service.start_runner_session(
                user,
                raw_questions,
                set_id=meta.get("setId"),
                assignment_id=meta.get("assignmentId"),
                source_mode=meta.get("sourceMode") or "mix",
                exam_track=meta.get("examTrack") or "",
            )
            if user is not None and getattr(user, "is_authenticated", False) and raw_questions
            else None
        )
        return success({"sessionId": session_id, "questions": public_questions, "meta": meta})
    return success(public_questions)


@api_view(["POST"])
@permission_classes([AllowAny])
def runner_submit_score_view(request: Request) -> Response:
    """Validate score, award XP, update student total XP, and log mistakes."""
    data = request.data or {}
    user = getattr(request, "user", None)
    res = service.submit_runner_score(user, data)
    return success(res)


@api_view(["GET"])
@permission_classes([AllowAny])
def runner_leaderboard_view(request: Request) -> Response:
    """Return top runner scores and leaderboard entries (global or scoped to group/assignment/set)."""
    limit = _bounded_int(request.query_params.get("limit"), 10)
    group_id = request.query_params.get("groupId") or request.query_params.get("group_id")
    assignment_id = request.query_params.get("assignmentId") or request.query_params.get("assignment_id")
    set_id = request.query_params.get("setId") or request.query_params.get("set_id")
    actor = getattr(request, "user", None)
    leaderboard = service.get_runner_leaderboard(
        limit=limit,
        group_id=group_id,
        assignment_id=assignment_id,
        set_id=set_id,
        actor=actor,
    )
    return success(leaderboard)
