from __future__ import annotations

import hashlib
import json
import math
import re
import threading
from typing import Any

from django.db import transaction
from django.http import HttpResponse, StreamingHttpResponse
from rest_framework.decorators import api_view, permission_classes, renderer_classes
from rest_framework.renderers import BaseRenderer, JSONRenderer

from common.auth.permissions import Authenticated, roles

from . import assessment, mock_grading
from .content_media import storage_path
from .domain_contracts import invalid, js_length, payload
from .game_points_views import js_number
from .mock_attempt_views import success


def validate_review(data):
    actions=['ACCEPT','OVERRIDE','SAVE_DRAFT','CORRECT_TRANSCRIPT','EDIT_FEEDBACK','REGRADE','NEEDS_REVIEW']
    if data.get('action') not in actions:invalid('action must be one of the following values: '+', '.join(actions))
    version=js_number(data.get('expectedVersion'))
    if not version>=1:invalid('expectedVersion must not be less than 1')
    if not math.isfinite(version) or version!=int(version):invalid('expectedVersion must be an integer number')
    data['expectedVersion']=int(version)
    reason=data.get('reason')
    if not isinstance(reason,str) or js_length(reason)>2000:invalid('reason must be shorter than or equal to 2000 characters')
    if reason=='':invalid('reason should not be empty')
    if 'comment' in data and (not isinstance(data['comment'],str) or js_length(data['comment'])>2000):
        invalid('comment must be shorter than or equal to 2000 characters')
    if data.get('parts') is not None:
        if not isinstance(data['parts'],list) or len(data['parts'])>8:invalid('parts must contain no more than 8 elements')
        for part in data['parts']:
            if not isinstance(part,dict):invalid('each value in nested property parts must be either object or array')
            for k in part:
                if k not in ('id','rawScore','criteria','forCovered','againstCovered'):invalid('property '+k+' should not exist')
            identifier=part.get('id')
            if not isinstance(identifier,str) or js_length(identifier)>100:invalid('id must be shorter than or equal to 100 characters')
            if identifier=='':invalid('id should not be empty')
            if part.get('criteria') is not None and not isinstance(part['criteria'],dict):invalid('criteria must be an object')
    if data.get('feedback') is not None and not isinstance(data['feedback'],dict):invalid('feedback must be an object')
    if data['action'] == 'CORRECT_TRANSCRIPT':
        if not isinstance(data.get('questionId'), str) or not 0 < js_length(data['questionId']) <= 100:
            invalid('questionId must identify the Speaking response')
        if not isinstance(data.get('transcript'), str) or not data['transcript'].strip() or js_length(data['transcript']) > 100000:
            invalid('transcript must be nonempty and at most 100000 characters')
    return data

@api_view(['GET'])
@permission_classes([Authenticated])
def attempt(request,attempt_id):
    return success(assessment.for_attempt(request.user, attempt_id))


@api_view(['POST'])
@permission_classes([Authenticated])
def instant_evaluate_view(request):
    """Direct instant evaluation of student writing or speaking responses."""
    from . import instant_evaluator
    data = request.data or {}
    text = data.get('text', '')
    prompt = data.get('prompt', '')
    skill = data.get('skill', 'writing')
    task_type = data.get('task_type') or data.get('taskType') or 'task2'
    program = data.get('program', 'IELTS')

    if not isinstance(text, str) or not text.strip():
        from .domain_contracts import invalid
        invalid('text should not be empty')

    result = instant_evaluator.evaluate_text_instant(
        text=text,
        prompt=prompt,
        skill=skill,
        task_type=task_type,
        program=program,
    )
    return success(result)


@api_view(['POST'])
@permission_classes([Authenticated])
def general_english_check_gaps_view(request):
    """Rule-based gap-fill & grammar correctness checker returning green/red verdicts and explanations."""
    from . import general_english_checker
    data = request.data or {}
    items = data.get('items')
    if not isinstance(items, list) or not items:
        from .domain_contracts import invalid
        invalid('items must be a non-empty list')
    return success(general_english_checker.check_gap_fill(items))


@api_view(['POST'])
@permission_classes([Authenticated])
def general_english_check_sentence_view(request):
    """Sentence correctness checker: answer-key / rule-based first, OpenRouter free AI fallback for open-ended checks."""
    from . import general_english_checker
    data = request.data or {}
    sentence = data.get('sentence') or data.get('text') or ''
    if not isinstance(sentence, str) or not sentence.strip():
        from .domain_contracts import invalid
        invalid('sentence should not be empty')
    expected = data.get('expected') or data.get('correctAnswer') or data.get('correctAnswers')
    use_ai = bool(data.get('useAiFallback', True))
    return success(general_english_checker.check_sentence(sentence, expected, use_ai_fallback=use_ai))


@api_view(['GET'])
@permission_classes([roles('teacher', 'admin', 'super_admin')])
def general_english_template_view(request):
    """Return the sample 3-part General English JSON template (teacher/admin only)."""
    from . import general_english_checker
    return success(general_english_checker.general_english_template())


@api_view(['GET'])
@permission_classes([roles('teacher', 'admin', 'super_admin')])
def general_english_entry_template_view(request):
    """Return the ready-made 4-part IELTS Entry Exam (Fundamental -> IELTS) template."""
    from . import entry_exam
    return success(entry_exam.entry_exam_template())


@api_view(['POST'])
@permission_classes([roles('teacher', 'admin', 'super_admin')])
def general_english_validate_view(request):
    """Dry-run validate a 3-part General English JSON package for Exam Builder."""
    from . import general_english_checker
    data = request.data
    pkg = data.get('package') if isinstance(data, dict) and 'package' in data else data
    return success(general_english_checker.validate_general_english_report(pkg))


@api_view(['POST'])
@permission_classes([roles('teacher', 'admin', 'super_admin')])
def general_english_import_view(request):
    """Validate and import a 3-part General English exam (teacher/admin only)."""
    from . import general_english_checker
    return success(general_english_checker.import_general_english_exam(request.data, actor=request.user), 201)


@api_view(['GET'])
@permission_classes([Authenticated])
def general_english_exams_view(request):
    """List published General English exams (student-sanitized)."""
    from . import general_english_checker
    return success({"exams": general_english_checker.list_general_english_exams(request.user)})


@api_view(['GET', 'PATCH', 'DELETE'])
@permission_classes([Authenticated])
def general_english_exam_detail_view(request, exam_id: str):
    """Fetch a General English / Entry Exam (supporting PIN live-room Draft access), or update/delete as staff."""
    from . import general_english_checker
    if request.method == 'GET':
        room_id = str(request.query_params.get('room') or request.query_params.get('roomId') or '').strip() or None
        exam = general_english_checker.get_general_english_exam_for_actor(
            exam_id,
            actor=request.user,
            room_id=room_id,
        )
        return success({"exam": exam})
    if getattr(request.user, 'role', None) not in ('teacher', 'admin', 'super_admin'):
        assessment.fail("FORBIDDEN", "Permission denied", 403)
    if request.method == 'DELETE':
        return success(general_english_checker.delete_general_english_exam(exam_id, actor=request.user))
    return success(general_english_checker.update_general_english_exam(exam_id, request.data or {}, actor=request.user))


@api_view(['POST'])
@permission_classes([Authenticated])
def general_english_check_translation_view(request):
    """Check an EN<->UZ sentence translation (deterministic first + OpenRouter free AI fallback)."""
    from . import general_english_checker
    data = request.data or {}
    answer = data.get('answer') if data.get('answer') is not None else data.get('studentAnswer', '')
    refs = data.get('referenceAnswers') or data.get('correctAnswers') or data.get('expected') or []
    if not refs:
        from .domain_contracts import invalid
        invalid('referenceAnswers must be non-empty')
    direction = str(data.get('direction') or 'uz_to_en')
    source_text = str(data.get('sourceText') or '')
    use_ai = bool(data.get('useAiFallback', True))
    return success(
        general_english_checker.check_translation(
            str(answer),
            refs,
            direction=direction,
            source_text=source_text,
            use_ai_fallback=use_ai,
        )
    )


_GE_EVAL_CACHE_TTL_SECONDS = 20
_GE_EVAL_INFLIGHT_LOCK = threading.Lock()
_GE_EVAL_INFLIGHT_EVENTS: dict[str, threading.Event] = {}


def _ge_eval_cache_key(user_id: Any, exam_id: str, room_ref: str, answers: dict, violations: list, use_ai: bool) -> str:
    payload = json.dumps(
        {
            "u": str(user_id or ""),
            "e": exam_id,
            "r": room_ref,
            "a": answers,
            "v": violations,
            "ai": bool(use_ai),
        },
        sort_keys=True,
        ensure_ascii=False,
        default=str,
    )
    digest = hashlib.sha256(payload.encode("utf-8")).hexdigest()
    return f"ge_eval_idemp:{digest}"


@api_view(['POST'])
@permission_classes([Authenticated])
def general_english_evaluate_exam_view(request):
    """Evaluate a 3-part General English exam and compute CEFR level (A1–C1) + IELTS Readiness."""
    from django.core.cache import cache
    from apps.legacy_schema.models import Test
    from . import entry_exam_grading, general_english_checker, live_exam_service

    data = request.data or {}
    exam_id = str(data.get('examId') or '').strip()
    room_id = str(data.get('roomId') or data.get('room') or request.query_params.get('room') or '').strip() or None
    is_staff = getattr(request.user, 'role', None) in ('teacher', 'admin', 'super_admin')
    exam_spec = None
    stored_test = None
    if exam_id:
        test = Test.objects.filter(id=exam_id).first()
        if (
            test is None
            or not isinstance(test.section_question_counts, dict)
            or test.section_question_counts.get('format') != general_english_checker.GE_EXAM_FORMAT_TAG
        ):
            assessment.fail("TEST_NOT_FOUND", "General English exam not found", 404)
        if not test.is_active and not is_staff:
            actor_id = getattr(request.user, 'id', None)
            if not room_id or not live_exam_service.has_active_live_room_access(actor_id, exam_id, room_id=room_id):
                if room_id and live_exam_service.is_participant_in_closed_room(actor_id, exam_id, room_id):
                    assessment.fail("LIVE_ROOM_CLOSED", "This live exam room has been closed.", 404)
                assessment.fail("TEST_NOT_FOUND", "General English exam not found", 404)
        exam_spec = test.section_question_counts.get('examSpec')
        stored_test = test
    if exam_spec is None:
        raw_spec = data.get('examSpec')
        if isinstance(raw_spec, dict) and isinstance(raw_spec.get('parts'), dict):
            exam_spec = raw_spec
        elif not exam_id:
            exam_spec = general_english_checker.general_english_template()
        else:
            assessment.fail("TEST_NOT_FOUND", "General English exam not found", 404)
    answers = data.get('answers')
    if not isinstance(answers, dict):
        from .domain_contracts import invalid
        invalid('answers must be an object')
    violations = data.get('violations') if isinstance(data.get('violations'), list) else []
    use_ai = bool(data.get('useAiFallback', True))
    room_pin = str(data.get('roomPin') or '').strip()
    room_ref = str(room_id or room_pin or '').strip()

    # Short idempotency + single-flight guard prevents duplicate AI calls on rapid double-submits.
    cache_key = _ge_eval_cache_key(getattr(request.user, 'id', None), exam_id, room_ref, answers, violations, use_ai)
    cached_result = None
    try:
        cached_result = cache.get(cache_key)
    except Exception:
        cached_result = None
    if isinstance(cached_result, dict) and cached_result.get('cefrLevel'):
        return success(cached_result)

    owner = False
    event = None
    with _GE_EVAL_INFLIGHT_LOCK:
        existing_event = _GE_EVAL_INFLIGHT_EVENTS.get(cache_key)
        if existing_event is None:
            event = threading.Event()
            _GE_EVAL_INFLIGHT_EVENTS[cache_key] = event
            owner = True
        else:
            event = existing_event

    if not owner and event is not None:
        event.wait(timeout=22.0)
        try:
            cached_result = cache.get(cache_key)
        except Exception:
            cached_result = None
        if isinstance(cached_result, dict) and cached_result.get('cefrLevel'):
            return success(cached_result)

    try:
        result = general_english_checker.evaluate_general_english_exam(
            exam_spec,
            answers,
            violations=violations,
            use_ai_fallback=use_ai,
        )
        if stored_test is not None and getattr(request.user, 'id', None):
            resolved_pin = room_pin
            if not resolved_pin and room_id:
                try:
                    resolved_pin = live_exam_service.get_live_room_pin_for_id(room_id)
                except Exception:
                    pass
            try:
                attempt = entry_exam_grading.persist_general_english_attempt(
                    request.user,
                    stored_test,
                    answers,
                    result,
                    violations=violations,
                    room_pin=resolved_pin,
                    explicit_group_id=str(data.get('groupId') or '').strip() or None,
                )
                result = dict(result)
                result.update(
                    {
                        "attemptId": attempt.id,
                        "examId": stored_test.id,
                        "reviewStatus": attempt.review_status,
                        "pendingAppealsCount": attempt.pending_appeals_count,
                        "finalizedAt": None,
                        "finalizedBy": None,
                        "roomPin": attempt.room_pin,
                    }
                )
            except Exception:
                # Never break evaluation response if persistence fails in mock/non-DB test harness
                pass
        try:
            cache.set(cache_key, result, timeout=_GE_EVAL_CACHE_TTL_SECONDS)
        except Exception:
            pass
    finally:
        if owner and event is not None:
            with _GE_EVAL_INFLIGHT_LOCK:
                _GE_EVAL_INFLIGHT_EVENTS.pop(cache_key, None)
            event.set()

    if room_ref:
        try:
            answered_cnt = len([v for v in answers.values() if isinstance(v, str) and v.strip()])
            live_exam_service.update_progress(
                request.user,
                room_ref,
                {
                    "status": "completed",
                    "answeredCount": answered_cnt,
                    "antiCheatCount": len(violations),
                    "rawScore": result.get("totalScore"),
                    "cefrLevel": result.get("cefrLevel"),
                },
            )
        except Exception:
            pass
    return success(result)


@api_view(['POST'])
@permission_classes([Authenticated])
def general_english_violation_view(request):
    """Record an anti-cheat violation during a proctored General English exam and notify the teacher."""
    from apps.legacy_schema.models import Test
    from .anticheat_notifications import (
        humanize_violation_type,
        notify_teacher_anticheat_violation,
        resolve_teacher_for_student,
    )
    from . import general_english_checker, live_exam_service

    data = request.data or {}
    raw_event = str(data.get('event') or data.get('eventType') or '').strip()
    if not raw_event:
        from .domain_contracts import invalid
        invalid('event should not be empty')

    exam_id = str(data.get('examId') or '').strip()
    exam_title = str(data.get('examTitle') or '').strip()
    room_id = str(data.get("roomId") or data.get("room") or "").strip() or None
    room_pin = str(data.get("roomPin") or "").strip() or None
    is_staff = getattr(request.user, 'role', None) in ('teacher', 'admin', 'super_admin')
    if not exam_title and exam_id:
        test = Test.objects.filter(id=exam_id).first()
        if test is not None and (
            test.is_active
            or is_staff
            or (room_id and live_exam_service.has_active_live_room_access(getattr(request.user, 'id', None), exam_id, room_id=room_id))
        ):
            spec = general_english_checker.get_general_english_exam_spec(exam_id)
            if spec:
                exam_title = str(spec.get('title') or '').strip()
    if not exam_title:
        exam_title = "General English Exam"

    try:
        total_count = max(1, int(data.get('count') or data.get('totalCount') or 1))
    except (TypeError, ValueError):
        total_count = 1

    auto_submitted = bool(data.get("autoSubmitted")) or raw_event.lower() in {
        "max_violations_exceeded",
        "auto_submit_violations",
    }

    live_room_recorded = live_exam_service.record_ge_violation_for_live_room(
        getattr(request.user, "id", None),
        exam_id or None,
        total_count,
        room_id=room_id,
        room_pin=room_pin,
        auto_submitted=auto_submitted,
    )

    group_id, teacher_id = resolve_teacher_for_student(request.user.id)
    notif = notify_teacher_anticheat_violation(
        student_id=request.user.id,
        teacher_id=teacher_id,
        group_id=group_id,
        title=exam_title,
        violation_type=raw_event,
        total_count=total_count,
        source="general_english",
        context_id=exam_id or exam_title,
        force=auto_submitted,
    )
    return success(
        {
            "recorded": True,
            "event": raw_event,
            "label": humanize_violation_type(raw_event),
            "count": total_count,
            "autoSubmitted": auto_submitted,
            "teacherNotified": notif["notified"],
            "throttled": notif["throttled"],
            "liveRoomUpdated": live_room_recorded,
        },
        201,
    )


@api_view(['POST'])
@permission_classes([Authenticated])
def entry_exam_submit_view(request, exam_id: str):
    """Submit a 4-part IELTS Entry Exam: grades Part C & D immediately, queues Part A & B to assessment-worker."""
    from . import entry_exam_grading

    data = dict(request.data or {})
    query_room = str(request.query_params.get("room") or request.query_params.get("roomId") or "").strip()
    if query_room and not data.get("roomId") and not data.get("room"):
        data["roomId"] = query_room
    sync_flag = bool(data.get("sync", False))
    return success(
        entry_exam_grading.submit_entry_exam_attempt(
            request.user,
            exam_id,
            data,
            sync=sync_flag,
        ),
        201,
    )


@api_view(['GET'])
@permission_classes([Authenticated])
def entry_exam_attempt_detail_view(request, exam_id: str, attempt_id: str):
    """Fetch or poll a submitted Entry Exam attempt (student owner or authorized teacher/admin)."""
    from . import entry_exam_grading

    return success(entry_exam_grading.get_entry_exam_attempt(request.user, exam_id, attempt_id))


@api_view(['PATCH', 'POST'])
@permission_classes([roles('teacher', 'admin', 'super_admin')])
def entry_exam_override_view(request, exam_id: str, attempt_id: str):
    """Teacher/Admin override for any GE / Entry Exam item score/status/comment with server-side recalculation."""
    from . import entry_exam_grading

    return success(
        entry_exam_grading.override_entry_exam_attempt(
            request.user,
            exam_id,
            attempt_id,
            request.data or {},
        )
    )


@api_view(['POST'])
@permission_classes([Authenticated])
def exam_attempt_appeal_view(request, exam_id: str, attempt_id: str):
    """Student endpoint to raise or update an appeal on their own non-finalized exam item."""
    from . import entry_exam_grading

    return success(
        entry_exam_grading.submit_item_appeal(
            request.user,
            exam_id,
            attempt_id,
            request.data or {},
        )
    )


@api_view(['POST'])
@permission_classes([roles('teacher', 'admin', 'super_admin')])
def exam_attempt_finalize_view(request, exam_id: str, attempt_id: str):
    """Teacher/Admin endpoint to finalize (or reopen) a single student's exam review."""
    from . import entry_exam_grading

    return success(
        entry_exam_grading.finalize_exam_attempt(
            request.user,
            exam_id,
            attempt_id,
            request.data or {},
        )
    )


@api_view(['POST'])
@permission_classes([roles('teacher', 'admin', 'super_admin')])
def exam_results_bulk_finalize_view(request, exam_id: str):
    """Teacher/Admin endpoint to finalize all reviewed attempts for an exam/room."""
    from . import entry_exam_grading

    return success(
        entry_exam_grading.bulk_finalize_exam_attempts(
            request.user,
            exam_id,
            request.data or {},
        )
    )


@api_view(['GET'])
@permission_classes([Authenticated])
def student_exam_analytics_view(request):
    """Aggregate student accuracy by question type / skill and top 3 weakest areas (zero N+1)."""
    from . import student_exam_analytics

    return success(student_exam_analytics.get_student_exam_analytics(request.user))


@api_view(['GET'])
@permission_classes([roles('teacher', 'admin', 'super_admin')])
def entry_exam_results_view(request, exam_id: str):
    """Return GE & Entry Exam results table data for Teacher/Admin (403 for students, zero N+1)."""
    from . import entry_exam_export

    data = entry_exam_export.get_entry_exam_results_data(
        request.user,
        exam_id,
        group_id=request.query_params.get('group_id'),
        room_id=request.query_params.get('room') or request.query_params.get('room_id'),
        status_filter=request.query_params.get('status'),
        attempt_scope=request.query_params.get('attempt_scope') or 'first',
        review_filter=request.query_params.get('review_filter') or request.query_params.get('review_status'),
    )
    return success(data)


class _BinaryExportRenderer(BaseRenderer):
    charset = None

    def render(self, data, accepted_media_type=None, renderer_context=None):
        if isinstance(data, (bytes, bytearray)):
            return bytes(data)
        return JSONRenderer().render(data, accepted_media_type="application/json", renderer_context=renderer_context)


class _XlsxRenderer(_BinaryExportRenderer):
    media_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    format = "xlsx"


class _PdfRenderer(_BinaryExportRenderer):
    media_type = "application/pdf"
    format = "pdf"


@api_view(['GET'])
@permission_classes([roles('teacher', 'admin', 'super_admin')])
@renderer_classes([JSONRenderer, _XlsxRenderer, _PdfRenderer])
def entry_exam_results_export_view(request, exam_id: str):
    """Export full Exam/Room results as styled Excel (.xlsx) or PDF (.pdf) for Teacher/Admin (403 for students)."""
    from common.api.exceptions import ContractAPIException
    from . import entry_exam_export

    fmt = (request.query_params.get('format') or 'xlsx').strip().lower()
    if fmt not in ('xlsx', 'pdf'):
        raise ContractAPIException('INVALID_EXPORT_FORMAT', 'format must be xlsx or pdf', 400)

    data = entry_exam_export.get_entry_exam_results_data(
        request.user,
        exam_id,
        group_id=request.query_params.get('group_id'),
        room_id=request.query_params.get('room') or request.query_params.get('room_id'),
        status_filter=request.query_params.get('status'),
        attempt_scope=request.query_params.get('attempt_scope') or 'first',
        review_filter=request.query_params.get('review_filter') or request.query_params.get('review_status'),
        include_details=True,
    )
    title = (data.get('exam') or {}).get('title') or 'entry_exam'
    filename = entry_exam_export.safe_export_filename(title, fmt)

    if fmt == 'pdf':
        payload_bytes = entry_exam_export.generate_entry_exam_pdf(data)
        response = HttpResponse(payload_bytes, content_type='application/pdf')
    else:
        payload_bytes = entry_exam_export.generate_entry_exam_excel(data)
        response = HttpResponse(
            payload_bytes,
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
    response['Content-Disposition'] = f'attachment; filename="{filename}"'
    response['Cache-Control'] = 'private, no-store'
    response['X-Content-Type-Options'] = 'nosniff'
    return response


@api_view(['GET'])
@permission_classes([Authenticated])
@renderer_classes([JSONRenderer, _XlsxRenderer, _PdfRenderer])
def exam_attempt_export_view(request, exam_id: str, attempt_id: str):
    """Export a single student's final report (.pdf or .xlsx). Staff can export any authorized student; students own finalized only."""
    from common.api.exceptions import ContractAPIException
    from . import entry_exam_export

    fmt = (request.query_params.get('format') or 'pdf').strip().lower()
    if fmt not in ('xlsx', 'pdf'):
        raise ContractAPIException('INVALID_EXPORT_FORMAT', 'format must be xlsx or pdf', 400)

    report = entry_exam_export.get_single_attempt_report_data(request.user, exam_id, attempt_id)
    student_slug = str(report.get("studentName") or "student")
    exam_title = str((report.get("exam") or {}).get("title") or "exam")
    filename = entry_exam_export.safe_export_filename(f"{exam_title}_{student_slug}", fmt)

    if fmt == 'pdf':
        payload_bytes = entry_exam_export.generate_single_attempt_pdf(report)
        response = HttpResponse(payload_bytes, content_type='application/pdf')
    else:
        payload_bytes = entry_exam_export.generate_single_attempt_excel(report)
        response = HttpResponse(
            payload_bytes,
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
    response['Content-Disposition'] = f'attachment; filename="{filename}"'
    response['Cache-Control'] = 'private, no-store'
    response['X-Content-Type-Options'] = 'nosniff'
    return response


@api_view(['POST'])
@permission_classes([roles('teacher', 'admin', 'super_admin')])
@transaction.atomic
def teacher_grade(request, attempt_id):
    from apps.legacy_schema.models import MockAttempt

    attempt = MockAttempt.objects.select_for_update().filter(pk=attempt_id).first()
    if attempt is None:
        assessment.fail("MOCK_ATTEMPT_NOT_FOUND", "Attempt not found", 404)
    assessment.authorize_attempt(request.user, attempt, grade=True)
    return success(assessment.teacher_grade_attempt(request.user, attempt_id, request.data or {}), 200)


@api_view(['POST'])
@permission_classes([roles('teacher', 'admin', 'super_admin')])
@transaction.atomic
def writing_ai_grade(request, attempt_id):
    """One-click synchronous AI grade / re-grade for the Writing tasks via OpenRouter free chain."""
    from . import writing_grading

    return success(writing_grading.ai_grade_writing(request.user, attempt_id, request.data or {}), 200)


@api_view(['POST'])
@permission_classes([roles('teacher', 'admin', 'super_admin')])
@transaction.atomic
def speaking_ai_grade(request, attempt_id):
    """One-click synchronous AI grade / re-grade for Speaking via free audio/text AI."""
    from . import speaking_grading

    return success(speaking_grading.ai_grade_speaking(request.user, attempt_id, request.data or {}), 200)

@api_view(['POST'])
@permission_classes([roles('teacher','admin','super_admin')])
def review(request,job_id):
    allowed = {'action','expectedVersion','reason','parts','feedback','questionId','transcript','comment'}
    return success(assessment.review(request.user,job_id,validate_review(payload(request,allowed))),201)

@api_view(['GET'])
@permission_classes([Authenticated])
def audio(request,job_id,question_id):
    key=assessment.audio(request.user,job_id,question_id);path=storage_path(key);size=path.stat().st_size;start=0;end=size-1;status=200
    mime={'.m4a':'audio/mp4','.mp4':'audio/mp4','.ogg':'audio/ogg','.wav':'audio/wav','.aac':'audio/aac','.webm':'audio/webm'}.get(path.suffix.lower(),'audio/mpeg')
    range_header = request.headers.get('Range')
    if range_header:
        match = re.fullmatch(r'bytes=([0-9]{0,19})-([0-9]{0,19})', range_header)
        if match and any(match.groups()):
            first, last = match.groups()
            if first:
                start, end = int(first), min(size - 1, int(last)) if last else size - 1
            else:
                start, end = max(0, size - int(last)), size - 1
        if not match or not any(match.groups()) or start >= size or start > end:
            response = HttpResponse(status=416)
            response['Content-Range'] = f'bytes */{size}'
            return response
        status = 206
    def chunks():
        with path.open('rb') as source:
            source.seek(start);left=end-start+1
            while left>0:
                chunk=source.read(min(left,65536))
                if not chunk:break
                left-=len(chunk);yield chunk
    response=StreamingHttpResponse(chunks(),status=status,content_type=mime);response['Content-Length']=end-start+1;response['Accept-Ranges']='bytes'
    response['Cache-Control'] = 'private, no-store'
    if status==206:response['Content-Range']=f'bytes {start}-{end}/{size}'
    return response

@api_view(['POST'])
@permission_classes([roles('teacher','admin','super_admin')])
def grade(request,attempt_id):
    data=payload(request,{'questionId','score','feedback','rubricScores'})
    if not data.get('questionId'):invalid('questionId should not be empty')
    if not isinstance(data['questionId'],str):invalid('questionId must be a string')
    if data.get('score') is not None:
        value=js_number(data['score'])
        if not value>=0:invalid('score must not be less than 0')
        if not math.isfinite(value):invalid('score must be a number conforming to the specified constraints')
        data['score']=value
    if data.get('feedback') is not None and (not isinstance(data['feedback'],str) or js_length(data['feedback'])>2000):invalid('feedback must be shorter than or equal to 2000 characters')
    if data.get('rubricScores') is not None and not isinstance(data['rubricScores'],dict):invalid('rubricScores must be an object')
    return success(mock_grading.grade(request.user,attempt_id,data),201)


@api_view(['GET'])
@permission_classes([roles('teacher', 'admin', 'super_admin')])
def live_monitoring(request, group_id):
    from datetime import timedelta

    from django.utils import timezone

    from apps.legacy_schema.models import (
        Group,
        MockCheatEvent,
    )
    from common.api.exceptions import ContractAPIException

    group = Group.objects.filter(id=group_id).first()
    if group is None:
        raise ContractAPIException('GROUP_NOT_FOUND', 'Guruh topilmadi', 404)
    if request.user.role == 'teacher' and group.teacher_id != request.user.id:
        raise ContractAPIException('FORBIDDEN', 'Bu guruh sizga biriktirilmagan', 403)

    from .classroom_roster import member_profiles

    students = list(member_profiles(group_id).select_related('user').order_by('user__name', 'user__id'))
    cutoff = timezone.now() - timedelta(hours=24)
    student_ids = [s.user_id for s in students]

    from .teacher_analytics import classroom_attempts as group_attempts
    active_by_student = {}
    recent_completed_by_student = {}
    if student_ids:
        from django.db.models import Q
        candidate_attempts = list(
            group_attempts(group_id)
            .filter(student_id__in=student_ids)
            .filter(
                Q(status__in=['in_progress', 'grading'])
                | Q(status='completed', finished_at__gte=cutoff)
            )
            .select_related('exam')
            .order_by('-started_at', '-finished_at')
        )
        for att in candidate_attempts:
            if att.status in ('in_progress', 'grading'):
                if att.student_id not in active_by_student:
                    active_by_student[att.student_id] = att
            elif att.student_id not in recent_completed_by_student:
                recent_completed_by_student[att.student_id] = att

    selected_attempts = {
        s.user_id: active_by_student.get(s.user_id) or recent_completed_by_student.get(s.user_id)
        for s in students
    }
    selected_attempt_ids = [att.id for att in selected_attempts.values() if att is not None]
    cheat_events_by_attempt = {}
    if selected_attempt_ids:
        for ev in MockCheatEvent.objects.filter(attempt_id__in=selected_attempt_ids).order_by('-created_at'):
            bucket = cheat_events_by_attempt.setdefault(ev.attempt_id, [])
            if len(bucket) < 10:
                bucket.append(ev)

    students_data = []
    for s in students:
        active = selected_attempts.get(s.user_id)
        active_attempt_data = None
        if active:
            cheat_events = cheat_events_by_attempt.get(active.id, [])
            recent_anomalies = [
                {
                    "id": e.id,
                    "event": e.event,
                    "createdAt": e.created_at,
                }
                for e in cheat_events
            ]
            is_flagged = bool(active.anti_cheat_count > 0 or recent_anomalies)
            active_attempt_data = {
                "attemptId": active.id,
                "examId": active.exam_id,
                "examTitle": active.exam.title if active.exam else "",
                "status": active.status,
                "mode": active.mode,
                "currentSkill": active.current_skill,
                "startedAt": active.started_at,
                "antiCheatCount": active.anti_cheat_count,
                "recentAnomalies": recent_anomalies,
                "isFlagged": is_flagged,
            }

        students_data.append({
            "studentId": s.user_id,
            "name": s.user.name if s.user else "",
            "phone": s.user.phone if s.user else "",
            "activeAttempt": active_attempt_data,
        })

    return success(dict(groupId=group_id, students=students_data))


@api_view(['GET'])
@permission_classes([Authenticated])
def assessment_overview_view(request):
    from . import assessment_overview_service
    user_id = getattr(request.user, 'id', None) or 'anonymous'
    cache_key = f"assessment_overview_{user_id}"
    try:
        from django.core.cache import cache
        cached = cache.get(cache_key)
        if cached is not None:
            return success(cached)
    except Exception:
        cached = None
    data = assessment_overview_service.get_assessment_overview(request.user)
    try:
        from django.core.cache import cache
        cache.set(cache_key, data, timeout=60)
    except Exception:
        pass
    return success(data)
