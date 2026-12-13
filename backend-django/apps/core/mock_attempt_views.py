"""HTTP boundary for the migrated student attempt mutations."""
import json
from datetime import datetime

from django.db import transaction
from django.http import FileResponse
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from . import attempt_signature
from . import exam_session
from . import mock_attempts as engine
from .views import body, require_authenticated, require_role
from .views import success as envelope


def wire(value):
    # Prisma timestamps have no database timezone but represent UTC. Emit the
    # same UTC ISO strings as Nest instead of an ambiguous client-local time.
    if isinstance(value, datetime):
        return engine.iso(value)
    if isinstance(value, dict):
        return {key: wire(item) for key, item in value.items()}
    if isinstance(value, list):
        return [wire(item) for item in value]
    return value


def success(data, status=200):
    return envelope(wire(data), status)


def student(request):
    require_authenticated(request)
    require_role(request, 'student', 'super_admin', 'admin')


ANNOTATIONS_MAX_ITEMS = 1000
ANNOTATIONS_MAX_BYTES = 256 * 1024


def validate_answer(data):
    if not isinstance(data, dict):
        engine.fail('VALIDATION_ERROR', 'nested property answers must be either object or array')
    extra = next((k for k in data if k not in {'questionId', 'response', 'editedAt', 'baseRevision'}), None)
    if extra:
        engine.fail('VALIDATION_ERROR', f'property {extra} should not exist')
    if not isinstance(data.get('questionId'), str) or not data['questionId']:
        engine.fail('VALIDATION_ERROR', 'questionId should not be empty')
    if not isinstance(data.get('response'), str):
        engine.fail('VALIDATION_ERROR', 'response must be a string')
    if len(data['response']) > 10000:
        engine.fail('VALIDATION_ERROR', 'response must be shorter than or equal to 10000 characters')
    edited = data.get('editedAt')
    if edited is not None and (isinstance(edited, bool) or not isinstance(edited, (int, float)) or not 0 < edited <= 253402300799999):
        engine.fail('VALIDATION_ERROR', 'editedAt must be a valid timestamp in milliseconds')
    revision = data.get('baseRevision')
    if 'baseRevision' in data and (edited is None or (revision is not None and
        (not isinstance(revision, str) or len(revision) != 24))):
        engine.fail('VALIDATION_ERROR', 'baseRevision requires editedAt and must be null or a server revision')


@api_view(['POST'])
@permission_classes([AllowAny])
def start_view(request, exam_id=None):
    student(request)
    data = body(request, {'mode', 'flow', 'skills', 'skill', 'section', 'section_filter', 'examId', 'exam_id', 'retake', 'allow_retake', 'allowRetake', 'force', 'groupIds', 'timer', 'assignmentId'})
    target_exam_id = exam_id or data.get('examId') or data.get('exam_id') or request.query_params.get('examId') or request.query_params.get('exam_id')
    if not target_exam_id:
        engine.fail('VALIDATION_ERROR', 'examId should not be empty')

    # Support section / section_filter / skill from body or query params
    sec = (
        data.get('skill')
        or data.get('section')
        or data.get('section_filter')
        or request.query_params.get('skill')
        or request.query_params.get('section')
        or request.query_params.get('section_filter')
    )
    if sec:
        if not isinstance(sec, str):
            engine.fail('VALIDATION_ERROR', 'section_filter must be a string')
        sec_str = sec.strip().lower()
        if sec_str not in engine.ALL_SKILLS:
            engine.fail('VALIDATION_ERROR', f'section_filter must be one of: {", ".join(engine.ALL_SKILLS)}')
        data['skills'] = [sec_str]
        data['flow'] = 'single_skill'

    if not data.get('mode') and request.query_params.get('mode'):
        data['mode'] = request.query_params.get('mode')
    if not data.get('flow') and request.query_params.get('flow'):
        data['flow'] = request.query_params.get('flow')

    if data.get('mode') is not None and data['mode'] not in ('practice', 'timed'):
        engine.fail('VALIDATION_ERROR', 'mode must be one of the following values: practice, timed')
    if data.get('flow') is not None and not isinstance(data['flow'], str):
        engine.fail('VALIDATION_ERROR', 'flow must be a string')
    if 'skills' in data:
        skills = data['skills']
        if (not isinstance(skills, list) or not 1 <= len(skills) <= 4
                or any(skill not in engine.ALL_SKILLS for skill in skills)
                or len(set(skills)) != len(skills)):
            engine.fail('VALIDATION_ERROR', 'skills must contain unique skill selections')
        if data.get('flow') == 'full_test':
            engine.fail('VALIDATION_ERROR', 'Selected task practice requires flow other than full_test')
        if not data.get('flow'):
            data['flow'] = 'single_skill' if len(skills) == 1 else 'partial_practice'
    return success(engine.start(request.user, target_exam_id, data), 201)


@api_view(['POST', 'PUT'])
@permission_classes([AllowAny])
@exam_session.serialize
def answer_view(request, attempt_id):
    student(request)
    attempt_signature.verify_request(request, attempt_id)
    exam_session.guard(request, attempt_id)
    if isinstance(request.data, dict) and ('answers' in request.data or isinstance(request.data.get('data'), list)):
        items = request.data.get('answers') or request.data.get('data') or []
        for item in items:
            validate_answer(item)
        return success(engine.save_answers(request.user, attempt_id, items, bulk=True), 200 if request.method == 'PUT' else 201)
    data = body(request, {'questionId', 'question_id', 'response', 'answer', 'value'})
    if 'question_id' in data and 'questionId' not in data:
        data['questionId'] = data['question_id']
    if 'answer' in data and 'response' not in data:
        data['response'] = data['answer']
    elif 'value' in data and 'response' not in data:
        data['response'] = data['value']
    validate_answer(data)
    return success(engine.save_answers(request.user, attempt_id, [data]), 200 if request.method == 'PUT' else 201)


@api_view(['POST'])
@permission_classes([AllowAny])
@exam_session.serialize
def answers_view(request, attempt_id):
    student(request)
    attempt_signature.verify_request(request, attempt_id)
    exam_session.guard(request, attempt_id)
    data = body(request, {'answers'})
    items = data.get('answers')
    if not isinstance(items, list):
        engine.fail('VALIDATION_ERROR', 'answers must be an array')
    if not 1 <= len(items) <= 200:
        engine.fail('VALIDATION_ERROR', 'answers must contain at least 1 elements' if not items else 'answers must contain no more than 200 elements')
    for item in items:
        validate_answer(item)
    return success(engine.save_answers(request.user, attempt_id, items, bulk=True), 201)


@api_view(['POST'])
@permission_classes([AllowAny])
@exam_session.serialize
def submit_view(request, attempt_id):
    from .mock_submissions import submit
    student(request)
    attempt_signature.verify_request(request, attempt_id)
    exam_session.guard(request, attempt_id)
    data = body(request, {'skills', 'skill', 'section', 'section_filter', 'confirm', 'confirmed', 'force', 'reason', 'autoSubmit', 'timeUp', 'timeout', 'answers', 'requireExpired'})
    skills = data.get('skills')
    sec = (
        data.get('skill')
        or data.get('section')
        or data.get('section_filter')
        or request.query_params.get('skill')
        or request.query_params.get('section')
        or request.query_params.get('section_filter')
    )
    if not skills and sec and isinstance(sec, str):
        sec_str = sec.strip().lower()
        if sec_str in engine.ALL_SKILLS:
            skills = [sec_str]
    if skills is not None:
        if not isinstance(skills, list):
            engine.fail('VALIDATION_ERROR', 'skills must be an array')
        if any(skill not in engine.ALL_SKILLS for skill in skills):
            engine.fail('VALIDATION_ERROR', 'each value in skills must be a valid exam skill or SAT module')
    force = request.user.role in ('admin', 'super_admin') and bool(
        data.get('confirm')
        or data.get('confirmed')
        or data.get('force')
        or data.get('autoSubmit')
        or data.get('timeUp')
        or data.get('timeout')
        or request.query_params.get('force')
    )
    in_flight_answers = data.get('answers')
    if in_flight_answers is not None:
        if not isinstance(in_flight_answers, list) or len(in_flight_answers) > 200:
            engine.fail('VALIDATION_ERROR', 'answers must be an array of at most 200 entries')
        for item in in_flight_answers:
            validate_answer(item)
    return success(submit(request.user, attempt_id, skills, force=force, in_flight_answers=in_flight_answers,
                          require_expired=data.get('requireExpired') is True), 201)


@api_view(['POST'])
@permission_classes([AllowAny])
@exam_session.serialize
def switch_section_view(request, attempt_id):
    student(request)
    exam_session.guard(request, attempt_id)
    data = request.data or {}
    skill = data.get('skill') or request.query_params.get('skill')
    if not skill:
        from common.api.exceptions import ContractAPIException
        raise ContractAPIException('TARGET_SKILL_REQUIRED', 'target skill is required', 400)
    return success(engine.switch_section(request.user, attempt_id, skill), 200)


@api_view(['POST'])
@permission_classes([AllowAny])
@exam_session.serialize
def advance_view(request, attempt_id):
    student(request)
    attempt_signature.verify_request(request, attempt_id)
    exam_session.guard(request, attempt_id)
    data = body(request, {'expectedSkill', 'requireExpired'})
    expected_skill = data.get('expectedSkill')
    if expected_skill is not None and expected_skill not in engine.ALL_SKILLS:
        engine.fail('VALIDATION_ERROR', 'expectedSkill must be an exam skill')
    return success(engine.advance(request.user, attempt_id, expected_skill, require_expired=data.get('requireExpired') is True), 201)


@api_view(['POST'])
@permission_classes([AllowAny])
@exam_session.serialize
def prepare_view(request, attempt_id, group_id):
    student(request)
    exam_session.guard(request, attempt_id)
    return success(engine.media_phase(request.user, attempt_id, group_id, 'listening'), 201)


@api_view(['POST'])
@permission_classes([AllowAny])
@exam_session.serialize
def play_view(request, attempt_id, group_id):
    student(request)
    exam_session.guard(request, attempt_id)
    return success(engine.media_phase(request.user, attempt_id, group_id, 'listening', True), 201)


@api_view(['POST'])
@permission_classes([AllowAny])
@exam_session.serialize
def listening_start_view(request, attempt_id, group_id):
    """IELTS timed Listening: record when this part starts (reading time, then the recording)."""
    from . import ielts_listening
    student(request)
    exam_session.guard(request, attempt_id)
    return success(ielts_listening.start(request.user, attempt_id, group_id), 201)


@api_view(['POST'])
@permission_classes([AllowAny])
@exam_session.serialize
def speaking_start_view(request, attempt_id, question_id):
    student(request)
    exam_session.guard(request, attempt_id)
    return success(engine.media_phase(request.user, attempt_id, question_id, 'speaking'), 201)


@api_view(['POST'])
@permission_classes([AllowAny])
@exam_session.serialize
def cheat_view(request, attempt_id):
    student(request)
    exam_session.guard_observation(request, attempt_id)
    allowed = {
        'event', 'reason', 'type', 'anomaly', 'details', 'timestamp', 'time',
        'description', 'detail', 'meta', 'payload', 'window', 'count',
        'app_version', 'version', 'source', 'platform'
    }
    data = body(request, allowed)
    event = data.get('event') or data.get('anomaly') or data.get('reason') or data.get('type') or data.get('details')
    if not isinstance(event, str):
        engine.fail('VALIDATION_ERROR', 'event must be a string')
    event = event.strip()
    if not event:
        engine.fail('VALIDATION_ERROR', 'event should not be empty')
    if len(event) > 50:
        engine.fail('VALIDATION_ERROR', 'event must be shorter than or equal to 50 characters')
    return success(engine.flag_cheat(request.user, attempt_id, event), 201)


@api_view(['POST'])
@permission_classes([AllowAny])
def telemetry_view(request, attempt_id):
    student(request)
    allowed = {'event', 'timestamp', 'time', 'blurCount', 'blur_count', 'metadata', 'meta', 'details'}
    data = body(request, allowed)
    result = engine.record_telemetry(request.user, attempt_id, data)
    return Response({
        'success': True,
        'antiCheatCount': result['antiCheatCount'],
        'recorded': True,
        'data': result,
    }, status=200)


@api_view(['PUT'])
@permission_classes([AllowAny])
@exam_session.serialize
def annotations_view(request, attempt_id):
    student(request)
    exam_session.guard(request, attempt_id)
    data = body(request, {'annotations'})
    if data.get('annotations') is not None and not isinstance(data['annotations'], list):
        engine.fail('VALIDATION_ERROR', 'annotations must be an array')
    # Highlights, notes and review flags of one attempt: bounded so one client cannot
    # store an unlimited document on the attempt row.
    values = data.get('annotations') or []
    if len(values) > ANNOTATIONS_MAX_ITEMS:
        engine.fail('VALIDATION_ERROR', f'annotations must contain no more than {ANNOTATIONS_MAX_ITEMS} elements')
    if len(json.dumps(values, ensure_ascii=False, default=str).encode()) > ANNOTATIONS_MAX_BYTES:
        engine.fail('VALIDATION_ERROR', 'annotations are too large')
    return success(engine.annotations(request.user, attempt_id, data.get('annotations')))


@api_view(['POST'])
@permission_classes([AllowAny])
def session_view(request, attempt_id):
    """Claim (or with ``takeover`` move) the attempt for this tab; also the 30 s heartbeat."""
    student(request)
    data = body(request, {'sessionId', 'takeover'})
    state = exam_session.claim(request.user, attempt_id, data.get('sessionId'), bool(data.get('takeover')))
    if not state['active']:
        from common.api.exceptions import ContractAPIException
        raise ContractAPIException('EXAM_SESSION_ELSEWHERE', 'This exam is open in another tab or on another device.', 409,
                                   details={'claimedAt': state['claimedAt']})
    return success(state)


@api_view(['POST'])
@permission_classes([AllowAny])
def session_release_view(request, attempt_id):
    student(request)
    data = body(request, {'sessionId'})
    return success(exam_session.release(request.user, attempt_id, data.get('sessionId')))


@api_view(['GET'])
@permission_classes([AllowAny])
def mine_view(request):
    student(request)
    allowed = {'page', 'limit', 'cursor', 'status', 'examId', 'studentId', 'program'}
    query = dict(request.query_params.items())
    extra = next((k for k in query if k not in allowed), None)
    if extra:
        engine.fail('VALIDATION_ERROR', f'property {extra} should not exist')
    if 'cursor' in query and 'page' in query:
        engine.fail('VALIDATION_ERROR', 'cursor and page cannot be used together')
    for key, default, maximum in [('page', 1, None), ('limit', 20, 100)]:
        try:
            numeric = float(query.get(key, default))
            value = int(numeric)
            if numeric != value or value < 1 or maximum and value > maximum:
                raise ValueError
        except (ValueError, OverflowError):
            engine.fail('VALIDATION_ERROR', f'{key} must be an integer number')
        query[key] = value
    if query.get('status') is not None and query['status'] not in ('in_progress', 'grading', 'completed'):
        engine.fail('VALIDATION_ERROR', 'status must be one of the following values: in_progress, grading, completed')
    if query.get('program') is not None and query['program'] not in ('IELTS', 'MULTILEVEL', 'SAT'):
        engine.fail('VALIDATION_ERROR', 'program must be one of the following values: IELTS, MULTILEVEL, SAT')
    data, meta = engine.my_attempts(request.user, query)
    return Response(dict(success=True, data=wire(data), meta=meta))


@api_view(['POST'])
@permission_classes([AllowAny])
def reveal_view(request, attempt_id):
    """Practice only: show one Listening/Reading answer (recorded on the attempt)."""
    student(request)
    data = body(request, {'questionId'})
    from .practice_mode import reveal
    return success(reveal(request.user, attempt_id, data.get('questionId')))


@api_view(['GET'])
@permission_classes([AllowAny])
def type_accuracy_view(request):
    """The student's accuracy per question type over their latest released results."""
    student(request)
    query = dict(request.query_params.items())
    extra = next((k for k in query if k not in {'program', 'limit'}), None)
    if extra:
        engine.fail('VALIDATION_ERROR', f'property {extra} should not exist')
    program = query.get('program')
    if program is not None and program not in ('IELTS', 'MULTILEVEL', 'SAT'):
        engine.fail('VALIDATION_ERROR', 'program must be one of the following values: IELTS, MULTILEVEL, SAT')
    try:
        limit = int(query.get('limit', 10))
        if not 1 <= limit <= 30:
            raise ValueError
    except ValueError:
        engine.fail('VALIDATION_ERROR', 'limit must be an integer from 1 to 30')
    from .type_accuracy import type_accuracy
    return success(wire(type_accuracy(request.user.id, program, limit)))


@api_view(['GET','DELETE'])
@permission_classes([AllowAny])
def detail_view(request, attempt_id):
    require_authenticated(request)
    if request.method=='DELETE':
        require_role(request,'admin','super_admin')
        from .mock_support import delete
        return success(delete(request.user,attempt_id))
    return success(engine.detail(request.user, attempt_id))


@api_view(['POST'])
@permission_classes([AllowAny])
@exam_session.serialize
def speaking_upload_view(request, attempt_id, question_id):
    student(request)
    exam_session.guard(request, attempt_id)
    audio_file = (
        request.FILES.get('audio')
        or request.FILES.get('file')
        or request.FILES.get('recording')
        or (list(request.FILES.values())[0] if request.FILES else None)
    )
    if not audio_file:
        engine.fail('NO_FILE', 'Audio fayl yuklanmadi')
    return success(engine.upload_speaking(request.user, attempt_id, question_id, audio_file), 201)


@api_view(['GET'])
@permission_classes([AllowAny])
def speaking_audio_view(request, attempt_id, question_id):
    require_authenticated(request)
    from apps.legacy_schema.models import MockAnswer, MockAttempt

    from .mock_attempt_audio import stream_audio
    from .mock_media import resolve_key
    attempt = MockAttempt.objects.filter(id=attempt_id).first()
    if attempt is None:
        engine.fail('MOCK_ATTEMPT_NOT_FOUND', 'Urinish topilmadi', 404)
    from .classroom_results import assert_attempt_access

    assert_attempt_access(request.user, attempt)
    answer = MockAnswer.objects.filter(attempt_id=attempt_id, question_id=question_id).first()
    path = resolve_key(answer.audio_key) if answer and answer.audio_key else None
    if path is None or not path.is_file() or not path.stat().st_size:
        engine.fail('FILE_NOT_FOUND', 'Audio topilmadi', 404)
    return stream_audio(request, path)


def _extract_uploaded_images(request, max_size=10 * 1024 * 1024):
    import base64
    from pathlib import Path


    allowed_exts = {'.jpg', '.jpeg', '.png', '.webp'}
    allowed_mimes = {'image/jpeg', 'image/jpg', 'image/png', 'image/webp'}
    extracted = []

    files = []
    if hasattr(request, 'FILES') and request.FILES:
        for key in ('images', 'image', 'files', 'file'):
            if key in request.FILES:
                files.extend(request.FILES.getlist(key))
        if not files:
            for key in request.FILES:
                files.extend(request.FILES.getlist(key))

    for upload in files:
        ext = Path(getattr(upload, 'name', '') or 'page.jpg').suffix.lower() or '.jpg'
        mime = (getattr(upload, 'content_type', '') or 'image/jpeg').lower().split(';')[0].strip()
        if ext not in allowed_exts and mime not in allowed_mimes:
            engine.fail('INVALID_FILE_TYPE', 'Rasm formati faqat JPG, PNG yoki WEBP bo‘lishi kerak', 400)
        if getattr(upload, 'size', 0) > max_size:
            engine.fail('FILE_TOO_LARGE', 'Har bir rasm hajmi 10 MB dan oshmasligi kerak', 400)
        upload.seek(0)
        raw_bytes = upload.read()
        if len(raw_bytes) > max_size:
            engine.fail('FILE_TOO_LARGE', 'Har bir rasm hajmi 10 MB dan oshmasligi kerak', 400)
        if not raw_bytes:
            engine.fail('INVALID_FILE', 'Yuklangan rasm bo‘sh', 400)
        if ext not in allowed_exts:
            ext = {
                'image/png': '.png',
                'image/webp': '.webp',
            }.get(mime, '.jpg')
        if mime not in allowed_mimes:
            mime = {
                '.png': 'image/png',
                '.webp': 'image/webp',
            }.get(ext, 'image/jpeg')
        from .file_signatures import matches_image_signature
        if not matches_image_signature(raw_bytes[:32], ext):
            engine.fail('INVALID_FILE_TYPE', 'Rasm formati faqat JPG, PNG yoki WEBP bo‘lishi kerak', 400)
        extracted.append((raw_bytes, mime, ext))

    if not extracted and isinstance(getattr(request, 'data', None), dict):
        raw_list = request.data.get('images') or (
            [request.data['image']] if request.data.get('image') else []
        )
        if isinstance(raw_list, list):
            for item in raw_list:
                if not isinstance(item, str) or not item.strip():
                    continue
                mime = 'image/jpeg'
                ext = '.jpg'
                b64_part = item.strip()
                if b64_part.startswith('data:'):
                    header, _, b64_part = b64_part.partition(',')
                    if 'image/png' in header:
                        mime, ext = 'image/png', '.png'
                    elif 'image/webp' in header:
                        mime, ext = 'image/webp', '.webp'
                    elif 'image/jpeg' in header or 'image/jpg' in header:
                        mime, ext = 'image/jpeg', '.jpg'
                    else:
                        engine.fail('INVALID_FILE_TYPE', 'Rasm formati faqat JPG, PNG yoki WEBP bo‘lishi kerak', 400)
                try:
                    raw_bytes = base64.b64decode(b64_part)
                except Exception:
                    engine.fail('INVALID_FILE_TYPE', 'Base64 rasm formati noto‘g‘ri', 400)
                if len(raw_bytes) > max_size:
                    engine.fail('FILE_TOO_LARGE', 'Har bir rasm hajmi 10 MB dan oshmasligi kerak', 400)
                from .file_signatures import matches_image_signature
                if not matches_image_signature(raw_bytes[:32], ext):
                    engine.fail('INVALID_FILE_TYPE', 'Rasm formati faqat JPG, PNG yoki WEBP bo‘lishi kerak', 400)
                extracted.append((raw_bytes, mime, ext))

    if not extracted:
        engine.fail('NO_FILE', 'Kamida bitta rasm yuklang (JPG, PNG, WEBP)', 400)
    return extracted


def writable_handwriting(actor, attempt_id, question_id, *, lock=False):
    attempt = engine.own(actor, attempt_id, lock=lock)
    engine.assert_in_progress(attempt)
    engine.assert_time(attempt)
    engine.assert_program(actor, attempt)
    question = engine.assert_question(attempt, question_id)
    if question.group.section.skill != 'writing' or (
        attempt.current_skill and attempt.current_skill != 'writing'
    ):
        engine.fail('QUESTION_NOT_IN_EXAM', 'Bu savol yozish bo‘limiga tegishli emas')
    return attempt


@api_view(['GET'])
def writing_page_view(request, attempt_id, question_id, page):
    from apps.legacy_schema.models import MockAnswer, MockAttempt
    from .handwriting import page_file

    require_authenticated(request)
    attempt = MockAttempt.objects.filter(id=attempt_id).first()
    if attempt is None:
        engine.fail('MOCK_ATTEMPT_NOT_FOUND', 'Urinish topilmadi', 404)
    from .classroom_results import assert_attempt_access

    assert_attempt_access(request.user, attempt)
    scope = engine.scope(attempt)
    if scope and question_id not in scope['questionIds']:
        engine.fail('FILE_NOT_FOUND', 'Rasm topilmadi', 404)
    answer = MockAnswer.objects.filter(
        attempt_id=attempt_id, question_id=question_id,
        question__group__section__exam_id=attempt.exam_id,
        question__group__section__skill='writing',
    ).first()
    rubric = answer.rubric_scores if answer and isinstance(answer.rubric_scores, dict) else {}
    keys = rubric.get('imageKeys')
    file = page_file(attempt_id, keys[page]) if isinstance(keys, list) and page < len(keys) else None
    if file is None:
        engine.fail('FILE_NOT_FOUND', 'Rasm topilmadi', 404)
    path, content_type = file
    response = FileResponse(path.open('rb'), content_type=content_type)
    response['Cache-Control'] = 'private, no-store'
    response['X-Content-Type-Options'] = 'nosniff'
    return response


@api_view(['POST'])
@permission_classes([AllowAny])
def writing_ocr_view(request, attempt_id, question_id=None):
    from uuid import uuid4
    from django.utils import timezone
    from apps.legacy_schema.models import MockAnswer
    from . import writing_ocr
    from .content_media import storage_path
    from .handwriting import page_urls

    require_authenticated(request)
    if request.user.role not in ('student', 'teacher', 'admin', 'super_admin'):
        engine.fail('FORBIDDEN', 'Ruxsat berilmagan', 403)

    question_id = (
        question_id or request.data.get('questionId') or request.data.get('question_id')
        or request.query_params.get('questionId') or request.query_params.get('question_id')
    )
    if not isinstance(question_id, str) or not question_id:
        engine.fail('VALIDATION_ERROR', 'questionId should not be empty')
    writable_handwriting(request.user, attempt_id, question_id)
    attempt_signature.verify_request(request, attempt_id)
    exam_session.guard(request, attempt_id)

    uploaded_items = _extract_uploaded_images(request)
    ocr_result = writing_ocr.extract_text_from_images([(raw, mime) for raw, mime, _ in uploaded_items])
    ocr_text = ocr_result.get('ocrText', '')
    # Fail closed: text the OCR did not actually read is never invented or stored. The photographed pages are still
    # saved privately for teacher review and the student's existing answer text is left untouched.
    ocr_available = bool(ocr_text.strip())
    append = str(request.data.get('append') or request.query_params.get('append', '')).lower() in ('1', 'true', 'yes')
    written = []
    try:
        with transaction.atomic():
            writable_handwriting(request.user, attempt_id, question_id, lock=True)
            # OCR may take longer than a lease or overlap an explicit takeover.
            exam_session.guard(request, attempt_id)
            existing = MockAnswer.objects.filter(attempt_id=attempt_id, question_id=question_id).first()
            rubric = dict(existing.rubric_scores) if existing and isinstance(existing.rubric_scores, dict) else {}
            keys = list(rubric.get('imageKeys') or [])
            for raw, _, ext in uploaded_items:
                key = f"private/writing-ocr/{attempt_id}/{uuid4()}{ext}"
                target = storage_path(key)
                target.parent.mkdir(parents=True, exist_ok=True)
                written.append(target)
                target.write_bytes(raw)
                keys.append(key)
            prior = existing.response.strip() if existing and existing.response else ''
            final_text = (f"{prior}\n\n{ocr_text}".strip() if append and prior else ocr_text) if ocr_available else prior
            word_count = writing_ocr._count_words(final_text)
            rubric.update(imageKeys=keys, ocrText=final_text, wordCount=word_count, ocrAvailable=ocr_available)
            urls = page_urls(attempt_id, question_id, keys)
            MockAnswer.objects.update_or_create(
                attempt_id=attempt_id, question_id=question_id,
                defaults=dict(response=final_text, rubric_scores=rubric, updated_at=timezone.now()),
                create_defaults=dict(id=str(uuid4()), response=final_text, rubric_scores=rubric,
                                     is_graded=False, updated_at=timezone.now()),
            )
    except Exception:
        for path in written:
            path.unlink(missing_ok=True)
        raise

    return success(dict(
        ocrText=final_text, pages=ocr_result.get('pages', []), imageKeys=keys,
        imageUrls=urls, wordCount=word_count, questionId=question_id,
        provider=ocr_result.get('provider', 'gemini'), ocrAvailable=ocr_available,
    ))



@api_view(['POST'])
@permission_classes([AllowAny])
def standalone_writing_ocr_view(request):
    from . import writing_ocr

    require_authenticated(request)
    uploaded_items = _extract_uploaded_images(request)
    ocr_inputs = [(raw_bytes, mime) for raw_bytes, mime, _ext in uploaded_items]

    evaluate_flag = False
    task_prompt = ''
    task_type = 'task2'
    if isinstance(getattr(request, 'data', None), dict):
        evaluate_flag = str(request.data.get('evaluate', '')).lower() in ('1', 'true', 'yes')
        task_prompt = str(request.data.get('prompt') or request.data.get('taskPrompt') or '')
        task_type = str(request.data.get('taskType') or request.data.get('task_type') or 'task2')
    if not evaluate_flag:
        evaluate_flag = str(request.query_params.get('evaluate', '')).lower() in ('1', 'true', 'yes')

    if evaluate_flag:
        result = writing_ocr.extract_and_evaluate_images(ocr_inputs, task_prompt=task_prompt, task_type=task_type)
        return success(result, 200)

    ocr_result = writing_ocr.extract_text_from_images(ocr_inputs)
    return success(ocr_result, 200)

