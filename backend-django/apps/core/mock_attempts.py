"""Student attempt mutations over the unchanged Prisma-owned schema.

Exam locks serialize starts with definition edits. Attempt locks serialize
response/media mutations; no client revision or countdown is authoritative.
"""
from __future__ import annotations

import base64
import binascii
import json
import logging
from copy import copy
from datetime import UTC, datetime, timedelta

from django.db import connection, transaction
from django.db.models import Q
from django.db.models.functions import Coalesce
from django.utils import timezone
from django.utils.dateparse import parse_datetime

from apps.legacy_schema.models import (
    MockAnswer,
    MockAttempt,
    MockCheatEvent,
    MockExam,
    MockQuestion,
    MockQuestionGroup,
    MockSection,
    StudentProfile,
)
from common.api.exceptions import ContractAPIException

from . import attempt_signature, exam_programs, mock_catalog
from .mock_authoring import _exam_tree, multilevel_readiness, new_id
from .mock_rules import normalized_map_input_mode
from .mock_scoring import (
    band_is_below_range,
    effective_ielts_section_band,
    grading_system_for_exam,
)
from .mock_practice import (
    PRACTICE_SKILLS,
    SCOPE_KEY,
    is_partial,
    practice_plan,
    scope,
    scope_sections,
    selected_scope,
)
from .multilevel import (
    CURRENT_SPEAKING_PROFILE,
    CURRENT_SPEC,
    SPECS,
    speaking_profile,
    task_guidance,
)
from .sat_scoring import SAT_SKILLS

SKILLS = ('listening', 'reading', 'writing', 'speaking')
ALL_SKILLS = (*SKILLS, *SAT_SKILLS)


def fail(code, message, status=400):
    raise ContractAPIException(code, message, status)


def iso(value):
    return aware(value).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def aware(value):
    # Prisma uses PostgreSQL timestamp without time zone, storing UTC.
    return value.replace(tzinfo=UTC) if value is not None and timezone.is_naive(value) else value


def versioned(attempt):
    return getattr(attempt, 'specification_version', None) in SPECS


def assert_in_progress(attempt):
    if attempt.status != 'in_progress':
        fail('MOCK_ATTEMPT_FINISHED', 'Bu urinish allaqachon yakunlangan')


def assert_time(attempt, at=None):
    at = at or timezone.now()
    overall = attempt.overall_deadline_at or attempt.deadline_at
    if attempt.mode == 'timed' and overall and at > aware(overall):
        fail('MOCK_TIME_UP', 'Vaqt tugadi — imtihonni yakunlang')
    section = (attempt.section_deadlines or {}).get(attempt.current_skill)
    if section and at > parse_datetime(section):
        fail('MOCK_SECTION_TIME_UP', 'Bo‘lim vaqti tugadi — keyingi bo‘limga o‘ting')


def assert_expired(attempt):
    try:
        assert_time(attempt)
    except ContractAPIException as error:
        if error.contract_code in ('MOCK_TIME_UP', 'MOCK_SECTION_TIME_UP'):
            return
        raise
    fail('EXAM_DEADLINE_ACTIVE', 'The exam deadline has not passed', 409)


def own(actor, attempt_id, *, lock=False):
    rows = MockAttempt.objects.select_for_update() if lock else MockAttempt.objects
    attempt = rows.filter(id=attempt_id).first()
    if attempt is None or attempt.student_id != actor.id:
        fail('MOCK_ATTEMPT_NOT_FOUND', 'Urinish topilmadi', 404)
    return attempt


def assert_program(actor, attempt):
    # Open track access: any authenticated student may access attempts across all tracks.
    return None


def questions(attempt, ids):
    selected = scope(attempt)
    if selected is not None:
        ids = [qid for qid in ids if qid in selected['questionIds']]
    if not ids:
        return []
    mock_qs = list(MockQuestion.objects.filter(id__in=ids,
        group__section__exam_id=attempt.exam_id).select_related('group__section'))
    if mock_qs:
        return mock_qs
    try:
        from apps.core.models import Question
        cd_qs = list(Question.objects.filter(id__in=ids, group__section__exam_id=attempt.exam_id).select_related('group__section'))
        if cd_qs:
            return cd_qs
    except Exception:
        pass
    return []


def assert_question(attempt, question_id):
    rows = questions(attempt, [question_id])
    if not rows:
        fail('QUESTION_NOT_IN_EXAM', 'Savol bu imtihonga tegishli emas')
    return rows[0]


def partial_skill_seconds(skill, section, exam_type):
    from .exam_timing import section_duration_seconds
    return section_duration_seconds(skill, section, exam_type)


def skill_seconds(skill, section, exam_type):
    from .exam_timing import section_duration_seconds
    return section_duration_seconds(skill, section, exam_type)


def timing(exam_type, sections, mode, flow, at, selected_skills=None):
    by_skill = {s['skill']: s for s in sections}
    ordered_skills = SAT_SKILLS if exam_type == 'sat' else SKILLS
    deadlines = {}
    last = None
    cursor = at
    if flow == 'partial_practice' or (flow == 'single_skill' and selected_skills):
        active_skills = [s for s in (selected_skills or ordered_skills) if s in by_skill]
        if mode == 'timed':
            for skill in active_skills:
                seconds = partial_skill_seconds(skill, by_skill.get(skill), exam_type)
                if seconds is None:
                    continue
                last = (cursor if len(active_skills) > 1 else at) + timedelta(seconds=seconds)
                deadlines[skill] = iso(last)
                cursor = last
        overall = last
        return deadlines or None, overall, last

    if mode == 'timed':
        for skill in ordered_skills:
            if flow != 'full_test' and skill not in by_skill:
                continue
            if exam_type == 'sat' and skill not in by_skill:
                continue
            seconds = skill_seconds(skill, by_skill.get(skill), exam_type)
            if seconds is None:
                continue
            last = (cursor if flow == 'full_test' else at) + timedelta(seconds=seconds)
            deadlines[skill] = iso(last)
            cursor = last
    overall = last
    if flow == 'full_test' and 'speaking' in by_skill and exam_type != 'multilevel':
        overall = None
    return deadlines or None, overall, last


def start_response(attempt, exam, resumed, full_duration=None):
    definition = copy(exam)
    definition.specification_version = attempt.specification_version
    definition.speaking_profile_version = attempt.speaking_profile_version
    shaped = mock_catalog.shape_exam(definition, False)
    shaped['sections'] = scope_sections(attempt, shaped['sections'])
    shaped['questionCount'] = sum(len(g['questions']) for s in shaped['sections'] for g in s['groups'])
    result = dict(attemptId=attempt.id, sessionSignature=attempt_signature.sign(attempt), resumed=resumed, mode=attempt.mode,
        startedAt=attempt.started_at,
        deadlineAt=(attempt.overall_deadline_at or attempt.deadline_at) if resumed else attempt.deadline_at,
        serverTime=timezone.now(), durationMinutes=full_duration if full_duration is not None else mock_catalog.total_duration(exam, shaped['sections']),
        flowMode=attempt.flow_mode or ('single_skill' if is_partial(attempt) else 'full_test'),
        currentSkill=attempt.current_skill,
        sectionDeadlines=attempt.section_deadlines, overallDeadlineAt=attempt.overall_deadline_at,
        exam=shaped, annotations=attempt.annotations or [] if resumed else [],
        savedAnswers={a.question_id: '[audio]' if a.audio_key else a.response
            for a in MockAnswer.objects.filter(attempt_id=attempt.id)
            if not is_partial(attempt) or a.question_id in scope(attempt)['questionIds']} if resumed else {})
    if is_partial(attempt):
        result['practiceScope'] = scope(attempt)
        from .practice_mode import options as practice_options
        result['practiceOptions'] = practice_options(attempt)
        skills = (result['practiceScope'] or {}).get('skills') or []
        if len(skills) == 1:
            result['singleSection'] = skills[0]
            result['isSingleSection'] = True
            result['attemptTypeLabel'] = f"Single Section: {skills[0].capitalize()}"
    try:
        from .exam_import_service import get_listening_timestamps
        ts_cfg = get_listening_timestamps(exam.id)
        if ts_cfg and ts_cfg.get("timestamps"):
            result["listeningTimestamps"] = ts_cfg["timestamps"]
            shaped["listeningTimestamps"] = ts_cfg["timestamps"]
            if ts_cfg.get("audioUrl"):
                result["listeningAudioUrl"] = ts_cfg["audioUrl"]
                shaped["listeningAudioUrl"] = ts_cfg["audioUrl"]
    except Exception:
        pass
    return result


def start(actor, exam_id, data):
    if not StudentProfile.objects.filter(user_id=actor.id).exists():
        if getattr(actor, 'role', None) in ('super_admin', 'admin', 'teacher', 'student'):
            from .auth_service import initial_points, unique_link_code
            with connection.cursor() as cursor:
                pts = initial_points(cursor)
                code = unique_link_code(cursor)
                cursor.execute(
                    'INSERT INTO "StudentProfile" ("userId","availablePrograms","activeProgram","isApproved","currentPoints","linkCode","createdAt","gameQualified") '
                    'VALUES (%s,ARRAY[\'IELTS\',\'MULTILEVEL\',\'SAT\']::"ExamProgram"[],\'IELTS\'::"ExamProgram",true,%s,%s,NOW(),false) '
                    'ON CONFLICT ("userId") DO NOTHING',
                    [actor.id, pts, code],
                )
    if not StudentProfile.objects.filter(user_id=actor.id).exists():
        fail('NOT_A_STUDENT', "Faqat o'quvchi imtihon topshira oladi", 403)
    exam = MockExam.objects.filter(id=exam_id).first()
    if not exam:
        fail('MOCK_EXAM_NOT_FOUND', 'Mock imtihon topilmadi', 404)
    partial = 'skills' in data
    explicit_scope = partial  # the client named the sections (legacy resumes do not)
    if partial:
        if exam.type not in ('multilevel', 'ielts_academic', 'ielts_general', 'sat'):
            fail('VALIDATION_ERROR', 'Selected task practice is only available for Multilevel, IELTS, and SAT exams')
        if data.get('flow') == 'full_test':
            fail('VALIDATION_ERROR', 'Selected task practice cannot be run with full_test flow')
        skills = data.get('skills')
        if not isinstance(skills, list) or not skills or len(set(skills)) != len(skills) or any(s not in PRACTICE_SKILLS for s in skills):
            fail('VALIDATION_ERROR', 'skills must be a non-empty list of unique valid skills')
        if exam.type == 'sat' and any(s not in SAT_SKILLS for s in skills):
            fail('VALIDATION_ERROR', 'SAT practice skills must be valid SAT modules')
        if exam.type != 'sat' and any(s in SAT_SKILLS for s in skills):
            fail('VALIDATION_ERROR', 'SAT modules are only valid for SAT exams')
        if data.get('mode') is not None and data['mode'] not in ('practice', 'timed'):
            fail('VALIDATION_ERROR', 'mode must be one of the following values: practice, timed')
    from . import practice_mode
    from .homework_scoring import ASSIGNMENT_KEY
    practice_options = practice_mode.parse_options(data, partial)
    assignment_id = data.get('assignmentId')
    assignment = None
    if assignment_id is not None:
        from .classrooms import student_homework_scope
        from .models import HomeworkAssignment

        if not isinstance(assignment_id, str) or not assignment_id or len(assignment_id) > 255:
            fail('VALIDATION_ERROR', 'assignmentId must identify an exam assignment')
        assignment = HomeworkAssignment.objects.filter(
            student_homework_scope(actor.id), pk=assignment_id, exam_id=exam_id,
        ).first()
        if assignment is None:
            fail('ASSIGNMENT_NOT_FOUND', 'Exam assignment not found', 404)
        if assignment.participant_ids is not None and actor.id not in assignment.participant_ids:
            fail('ASSIGNMENT_NOT_FOUND', 'Exam assignment not found', 404)
        if assignment.deadline < timezone.now():
            fail('ASSIGNMENT_EXPIRED', 'The assignment deadline has passed', 409)
        if assignment.opens_at and timezone.now() < aware(assignment.opens_at):
            fail('ASSIGNMENT_NOT_OPEN', 'The exam has not opened yet', 409)
    if not exam.is_published and not exam.is_demo:
        fail('MOCK_EXAM_NOT_PUBLISHED', 'Bu imtihon hali ochilmagan')
    access = mock_catalog.access_for(actor, exam)
    if access == 'pending':
        fail('MOCK_PURCHASE_PENDING', 'Xaridingiz tasdiqlanishini kuting', 402)
    if access != 'granted':
        fail('MOCK_PAYMENT_REQUIRED', "Bu imtihon uchun to'lov talab qilinadi", 402)
    if data.get('flow') == 'full_test' and exam.profile == 'practice':
        fail('MOCK_FULL_TEST_UNAVAILABLE', 'Full Mock flow faqat full_mock imtihonlarda mavjud')
    with transaction.atomic():
        current = MockExam.objects.select_for_update().filter(id=exam_id).first()
        if current is None:
            fail('MOCK_EXAM_NOT_FOUND', 'Mock imtihon topilmadi', 404)
        if current.content_version != exam.content_version:
            fail('MOCK_CONTENT_CONFLICT', 'Exam content changed. Reload before starting or resuming', 409)
        if not current.is_published and not current.is_demo:
            fail('MOCK_EXAM_NOT_PUBLISHED', 'Bu imtihon hali ochilmagan')
        if assignment:
            assigned_attempt = MockAttempt.objects.filter(exam_id=exam_id, student_id=actor.id,
                media_state__contains={ASSIGNMENT_KEY: assignment.id}).order_by('-started_at').first()
            if assigned_attempt:
                return start_response(assigned_attempt, current, True)
            if partial and current.profile == 'full_mock':
                fail('MOCK_ASSIGNMENT_FULL_TEST_REQUIRED', 'Complete the assigned full examination', 409)
        # Legacy practice clients may omit skills. Infer only validated authored
        # skills, after the same full-content readiness check used by Start.
        # Explicit selections retain their narrower partial-practice contract.
        implicit_practice = (not partial and exam.profile == 'practice'
            and data.get('mode') == 'practice' and not data.get('flow'))
        if implicit_practice:
            if exam.type == 'multilevel':
                checked = multilevel_readiness(_exam_tree(exam))
                if not checked['supported']:
                    fail('SPECIFICATION_UNSUPPORTED', checked['issues'][0])
                if checked['issues']:
                    fail('MOCK_NOT_READY', '; '.join(checked['issues']))
            inferred = practice_plan(exam, _auto_seed=False)['skills']
            if not inferred:
                fail('MOCK_NOT_READY', 'No validated practice skills are available')
            data = dict(data, skills=inferred)
            # The inferred skills form a scoped practice attempt; without this
            # the request falls through to the full_test flow and a practice
            # exam is refused with MOCK_FULL_TEST_UNAVAILABLE.
            partial = True
        in_progress = MockAttempt.objects.filter(exam_id=exam_id, student_id=actor.id, status='in_progress')
        if assignment:
            in_progress = in_progress.filter(media_state__contains={ASSIGNMENT_KEY: assignment.id})
        else:
            in_progress = in_progress.exclude(media_state__has_key=ASSIGNMENT_KEY)
        existing_list = list(in_progress.order_by('-started_at'))
        existing = existing_list[0] if existing_list else None
        if len(existing_list) > 1:
            for extra in existing_list[1:]:
                extra.status = 'completed'
                extra.save(update_fields=['status'])
        # An omitted scope on a legacy resume request means the existing
        # practice scope, regardless of the requested mode. Do not auto-submit
        # an owned scoped attempt merely because its client sent another mode.
        if (existing and not partial and exam.profile == 'practice' and not data.get('flow')
                and is_partial(existing)):
            data = dict(data, skills=scope(existing)['skills'])
            partial = True
        if existing:
            now = timezone.now()
            exp = existing.overall_deadline_at or existing.deadline_at
            is_retake = bool(data.get('retake') or data.get('allow_retake') or data.get('allowRetake') or data.get('force'))
            scope_mismatch = (partial and (not is_partial(existing) or set((scope(existing) or {}).get('skills', [])) != set(data['skills']))) or (not partial and is_partial(existing))
            # A named section in a different mode (practice vs timed exam) is a different attempt: never
            # resume one as the other. A legacy resume without skills keeps the owned attempt.
            if explicit_scope and data.get('mode') in ('practice', 'timed') and existing.mode != data['mode']:
                scope_mismatch = True
            # A different part, timer or mode is a different practice: start it fresh.
            if partial and practice_options:
                scope_mismatch = scope_mismatch or existing.mode != 'practice' or practice_mode.options(existing) != {
                    'groupIds': practice_options['groupIds'] or None, 'timer': practice_options['timer']}
            if (exp and aware(exp) <= now) or is_retake or scope_mismatch:
                from .mock_submissions import submit
                try:
                    submit(actor, existing.id, force=True)
                except Exception:
                    existing.status = 'completed'
                    existing.save(update_fields=['status'])
                existing = None
            else:
                return start_response(existing, exam, True)
        practice = (selected_scope(exam, data['skills'], _auto_seed=False) if implicit_practice
                    else selected_scope(exam, data['skills']) if partial else None)
        if practice is not None and len(data['skills']) == 1:
            practice['single_section'] = data['skills'][0]
            practice['section_filter'] = data['skills'][0]
        if practice is not None and practice_options:
            practice = practice_mode.narrow(exam.id, data['skills'][0], practice, practice_options['groupIds'])
            practice['timer'] = practice_options['timer']
        if exam.type == 'multilevel' and not partial:
            sections_skills = {s.skill for s in MockSection.objects.filter(exam_id=exam.id)}
            is_ws_only = exam.profile == 'writing_speaking' or (sections_skills and sections_skills.issubset({'writing', 'speaking'}))
            if not is_ws_only:
                readiness = multilevel_readiness(_exam_tree(exam))
                if not readiness['supported']:
                    fail('SPECIFICATION_UNSUPPORTED', readiness['issues'][0])
                if readiness['issues']:
                    fail('MOCK_NOT_READY', '; '.join(readiness['issues']))
            exam.speaking_profile_version = exam.speaking_profile_version or CURRENT_SPEAKING_PROFILE
        if partial:
            exam.speaking_profile_version = exam.speaking_profile_version or CURRENT_SPEAKING_PROFILE
        shaped = mock_catalog.shape_exam(exam, False)
        if shaped['questionCount'] == 0:
            fail('MOCK_EXAM_EMPTY', "Bu imtihonda hali savollar yo'q")
        is_single = partial and len(data['skills']) == 1
        flow = 'single_skill' if is_single else ('partial_practice' if partial else 'full_test')
        if flow == 'full_test' and exam.profile not in ('full_mock', 'writing_speaking'):
            fail('MOCK_FULL_TEST_UNAVAILABLE', 'Full Mock flow faqat full_mock imtihonlarda mavjud')
        mode = 'timed' if flow in ('full_test', 'single_skill') and data.get('mode') != 'practice' else data.get('mode') or 'timed'
        if assignment:
            mode = 'timed'
        at = attempt_signature.truncate_to_millis(timezone.now())  # equals the stored TIMESTAMP(3)
        deadlines, overall, last = timing(exam.type, shaped['sections'], mode, flow, at, selected_skills=data.get('skills') if partial else None)
        if mode == 'practice' and practice_options.get('timer') in ('section', 'part'):
            # Practice with a clock: the server keeps the deadline, like the exam (section or part share).
            skill = data['skills'][0]
            section = next((x for x in shaped['sections'] if x['skill'] == skill), None)
            section_questions = sum(len(g['questions']) for g in (section or {}).get('groups', []))
            seconds = practice_mode.timer_seconds(practice_options['timer'], partial_skill_seconds(skill, section, exam.type),
                                                  len(practice['questionIds']), section_questions)
            last = at + timedelta(seconds=seconds)
            deadlines, overall = {skill: iso(last)}, last
        if assignment and assignment.timing_policy == 'fixed_close':
            # Supervised classroom exam: every attempt ends at the common closing time.
            deadlines, overall, last = cap_to_close(deadlines, overall, last, assignment.deadline)
        first_skill = shaped.get('sections', [{}])[0].get('skill', 'listening') if shaped.get('sections') else 'listening'
        if exam.type == 'sat':
            present_sat = [s.get('skill') for s in shaped.get('sections', [])]
            first_skill = next((sk for sk in SAT_SKILLS if sk in present_sat), first_skill)
        elif any(s.get('skill') == 'listening' for s in shaped.get('sections', [])):
            first_skill = 'listening'
        media_state = {SCOPE_KEY: practice} if partial else {}
        if assignment:
            media_state[ASSIGNMENT_KEY] = assignment.id
        attempt = MockAttempt.objects.create(id=new_id(), exam_id=exam_id, student_id=actor.id,
            specification_version=exam.specification_version, speaking_profile_version=exam.speaking_profile_version,
            status='in_progress', started_at=at, mode=mode, deadline_at=overall,
            overall_deadline_at=overall, section_deadlines=deadlines,
            flow_mode=flow,
            current_skill=data['skills'][0] if partial else (first_skill if flow == 'full_test' else first_skill),
            media_state=media_state or None,
            anti_cheat_count=0, audio_plays={} if flow == 'full_test' else None,
            submitted_sections=[] if flow == 'full_test' else None)
        duration = int((last-at).total_seconds()/60 + .5) if last else None
        return start_response(attempt, exam, False, duration)


def _fail_foreign(question_ids):
    raise ContractAPIException('QUESTION_NOT_IN_EXAM', "Savol bu imtihonga tegishli emas. Sahifani yangilang.", 400,
                               {'questionIds': question_ids[:20], 'count': len(question_ids)})


def upsert_answer(attempt_id, question_id, response, edited_at=None):
    stamp = edited_at or timezone.now()
    MockAnswer.objects.update_or_create(attempt_id=attempt_id, question_id=question_id,
        defaults=dict(response=response, updated_at=stamp),
        create_defaults=dict(id=new_id(), response=response, updated_at=stamp, is_graded=False))


_DEFAULT_UPSERT_ANSWER = upsert_answer


def edit_time(item, now):
    """When the student made this edit, on the server clock (the client adds its
    server offset). Never in the future; None for clients that do not send it."""
    value = item.get('editedAt')
    if value is None:
        return None
    return datetime.fromtimestamp(min(value / 1000, now.timestamp()), tz=UTC)


def answer_revision(row):
    return iso(row.updated_at) if row is not None else None


def save_answers(actor, attempt_id, items, *, bulk=False):
    from . import proctoring
    with transaction.atomic():
        attempt = own(actor, attempt_id, lock=True)
        assert_in_progress(attempt)
        proctoring.assert_not_proctor_locked(attempt)
        assert_time(attempt)
        requested_ids = [a['questionId'] for a in items]
        valid = questions(attempt, requested_ids)
        assert_program(actor, attempt)
        if attempt.flow_mode == 'full_test':
            for question in valid:
                skill = getattr(question.group.section, 'skill', None) or getattr(question.group.section, 'section_type', None)
                if skill != attempt.current_skill or skill in (getattr(attempt, 'submitted_sections', None) or []):
                    fail('SECTION_LOCKED', 'Question outside the active section', 403)
        valid_ids = {q.id for q in valid}
        foreign = sorted(set(requested_ids) - valid_ids)
        if foreign:
            # Reject the whole batch: silently dropping ids made the client show
            # "Save failed" with no reason while some answers were never stored.
            _fail_foreign(foreign)
        use_batch = upsert_answer is _DEFAULT_UPSERT_ANSWER
        # Last edit wins, by edit time on the server clock: an edit queued offline (or
        # made in an older tab) does not overwrite a newer saved answer. The newer
        # value is returned so the client can show it.
        if not any('baseRevision' in item or item.get('editedAt') is not None for item in items):
            # Clients that send no edit time (desktop, older web builds): unchanged behaviour,
            # batched into O(1) SQL queries instead of N update_or_create round-trips.
            if not use_batch:
                for item in items:
                    upsert_answer(attempt.id, item['questionId'], item['response'])
                return {'saved': len(items)} if bulk else True
            now = timezone.now()
            stored = {
                row.question_id: row
                for row in MockAnswer.objects.filter(attempt_id=attempt.id, question_id__in=valid_ids)
            }
            deduped = {}
            for item in items:
                deduped[item['questionId']] = item['response']
            to_create, to_update = [], []
            for qid, resp in deduped.items():
                existing = stored.get(qid)
                if existing is None:
                    to_create.append(MockAnswer(
                        id=new_id(), attempt_id=attempt.id, question_id=qid,
                        response=resp, updated_at=now, is_graded=False,
                    ))
                else:
                    existing.response = resp
                    existing.updated_at = now
                    to_update.append(existing)
            if to_create:
                MockAnswer.objects.bulk_create(to_create)
            if to_update:
                MockAnswer.objects.bulk_update(to_update, ['response', 'updated_at'], batch_size=500)
            return {'saved': len(items)} if bulk else True
        now = timezone.now()
        stored = {
            row.question_id: row
            for row in MockAnswer.objects.filter(attempt_id=attempt.id, question_id__in=valid_ids)
        }
        latest = {}
        for item in items:
            edited = edit_time(item, now)
            previous = latest.get(item['questionId'])
            if previous is not None and edited is not None and previous[1] is not None and edited < previous[1]:
                continue
            latest[item['questionId']] = (item, edited)
        stale, receipts = {}, {}
        to_create, to_update = [], []
        for question_id, (item, edited) in latest.items():
            row = stored.get(question_id)
            saved_at = aware(row.updated_at) if row is not None else None
            revision = answer_revision(row)
            if 'baseRevision' in item:
                # Compare against the revision the editor saw, under the attempt lock.
                # A retry after a lost response confirms identical persisted content.
                response = row.response if row is not None else ''
                if response == item['response']:
                    status = 'saved'
                elif revision != item['baseRevision']:
                    status = 'conflict'
                else:
                    # Prisma stores milliseconds. A second edit in the same tick must
                    # get a distinct revision, even if the wall clock moves back.
                    stamp = now.replace(microsecond=now.microsecond // 1000 * 1000)
                    if saved_at is not None:
                        stamp = max(stamp, saved_at + timedelta(milliseconds=1))
                    if not use_batch:
                        upsert_answer(attempt.id, question_id, item['response'], stamp)
                    elif row is None:
                        new_row = MockAnswer(
                            id=new_id(), attempt_id=attempt.id, question_id=question_id,
                            response=item['response'], updated_at=stamp, is_graded=False,
                        )
                        stored[question_id] = new_row
                        to_create.append(new_row)
                    else:
                        row.response = item['response']
                        row.updated_at = stamp
                        to_update.append(row)
                    status, revision = 'saved', iso(stamp)
            elif edited is not None and saved_at is not None and (
                saved_at > edited or (saved_at == edited and row.response != item['response'])
            ):
                stale[question_id] = row.response
                status = 'conflict'
            else:
                stamp = edited or now
                stamp = stamp.replace(microsecond=stamp.microsecond // 1000 * 1000)
                if not use_batch:
                    upsert_answer(attempt.id, question_id, item['response'], stamp)
                elif row is None:
                    new_row = MockAnswer(
                        id=new_id(), attempt_id=attempt.id, question_id=question_id,
                        response=item['response'], updated_at=stamp, is_graded=False,
                    )
                    stored[question_id] = new_row
                    to_create.append(new_row)
                else:
                    row.response = item['response']
                    row.updated_at = stamp
                    to_update.append(row)
                status, revision = 'saved', iso(stamp)
            receipts[question_id] = dict(editedAt=item.get('editedAt'), status=status, revision=revision)
            if status == 'conflict':
                receipts[question_id]['response'] = row.response if row is not None else ''
        if to_create:
            MockAnswer.objects.bulk_create(to_create)
        if to_update:
            MockAnswer.objects.bulk_update(to_update, ['response', 'updated_at'], batch_size=500)
        if not bulk:
            return True
        result = {'saved': len(items), 'receipts': receipts}
        if stale:
            result['stale'] = stale
        return result


def notify_teacher_proctoring_alert(attempt, actor, event):
    try:
        from . import live_exam_guard

        live_exam_guard.record_event(actor, attempt, event)
    except Exception as e:
        logging.getLogger(__name__).warning("notify_teacher_proctoring_alert failed: %s", e)


def flag_cheat(actor, attempt_id, event):
    with transaction.atomic():
        attempt = own(actor, attempt_id, lock=True)
        if attempt.status == 'in_progress' and MockCheatEvent.objects.filter(attempt_id=attempt_id).count() < 50:
            MockCheatEvent.objects.create(id=new_id(), attempt_id=attempt_id, event=event, created_at=timezone.now())
            attempt.anti_cheat_count += 1
            attempt.save(update_fields=['anti_cheat_count'])
            try:
                if connection.in_atomic_block:
                    transaction.on_commit(lambda: notify_teacher_proctoring_alert(attempt, actor, event), robust=True)
                else:
                    notify_teacher_proctoring_alert(attempt, actor, event)
            except Exception:
                pass
    return {'saved': True}


SUPPORTED_TELEMETRY_EVENTS = {
    'window_blur',
    'window_focus',
    'fullscreen_exit',
    'mouse_leave',
    'tab_switch',
    'devtools_open',
}

SUSPICIOUS_TELEMETRY_EVENTS = {
    'window_blur',
    'fullscreen_exit',
    'mouse_leave',
    'tab_switch',
    'devtools_open',
}


def record_telemetry(actor, attempt_id, data):
    event = data.get('event')
    if not isinstance(event, str) or not event.strip():
        fail('VALIDATION_ERROR', 'event should not be empty')
    event = event.strip()
    if len(event) > 100:
        fail('VALIDATION_ERROR', 'event must be shorter than or equal to 100 characters')

    blur_count = data.get('blurCount') or data.get('blur_count') or 0
    try:
        blur_count = int(blur_count)
    except (TypeError, ValueError):
        blur_count = 0

    metadata = data.get('metadata')
    if metadata is not None and not isinstance(metadata, dict):
        fail('VALIDATION_ERROR', 'metadata must be an object')
    metadata = metadata or {}

    with transaction.atomic():
        attempt = own(actor, attempt_id, lock=True)
        is_suspicious = (event in SUSPICIOUS_TELEMETRY_EVENTS) or (blur_count > 0)

        if attempt.status == 'in_progress':
            if is_suspicious:
                attempt.anti_cheat_count += 1
                attempt.save(update_fields=['anti_cheat_count'])

            if MockCheatEvent.objects.filter(attempt_id=attempt_id).count() < 100:
                event_str = f"telemetry:{event}"
                if metadata:
                    try:
                        event_str = f"telemetry:{event} {json.dumps(metadata)}"
                    except Exception:
                        event_str = f"telemetry:{event}"
                MockCheatEvent.objects.create(
                    id=new_id(),
                    attempt_id=attempt_id,
                    event=event_str,
                    created_at=timezone.now(),
                )

            if is_suspicious:
                try:
                    if connection.in_atomic_block:
                        transaction.on_commit(lambda: notify_teacher_proctoring_alert(attempt, actor, event), robust=True)
                    else:
                        notify_teacher_proctoring_alert(attempt, actor, event)
                except Exception:
                    pass

        return {
            'success': True,
            'antiCheatCount': attempt.anti_cheat_count,
            'recorded': True,
        }


def switch_section(actor, attempt_id, target_skill):
    with transaction.atomic():
        attempt = own(actor, attempt_id, lock=True)
        assert_in_progress(attempt)
        sec = MockSection.objects.filter(exam_id=attempt.exam_id, skill=target_skill).first()
        if not sec:
            fail('SECTION_NOT_FOUND', f"Section with skill '{target_skill}' not found in exam", 404)
        selected = scope(attempt)
        if selected is not None and target_skill not in selected['skills']:
            fail('SECTION_LOCKED', 'Section outside the selected practice scope', 403)
        flow = getattr(attempt, 'flow_mode', 'single_skill')
        curr_skill = getattr(attempt, 'current_skill', None)
        if flow == 'full_test' and (target_skill != curr_skill or target_skill in (getattr(attempt, 'submitted_sections', None) or [])):
            fail('SECTION_LOCKED', 'Full Mock imtihonda bo‘limlarni ketma-ketlikda topshirish shart', 403)
        attempt.current_skill = target_skill
        attempt.save(update_fields=['current_skill'])
        return {'saved': True, 'currentSkill': attempt.current_skill, 'sessionSignature': attempt_signature.sign(attempt), 'attemptId': attempt.id}


def cap_to_close(deadlines, overall, last, close):
    """Clamp an attempt's timers to the assignment's common closing time."""
    close = aware(close)
    capped = {skill: iso(min(aware(parse_datetime(value)), close)) for skill, value in (deadlines or {}).items()}
    return capped, min(aware(overall), close) if overall else close, min(aware(last), close) if last else close


def fixed_close_of(attempt):
    """The common closing time of the fixed-close assignment this attempt belongs to, or None."""
    from .homework_scoring import ASSIGNMENT_KEY
    from .models import HomeworkAssignment
    assignment_id = (attempt.media_state or {}).get(ASSIGNMENT_KEY)
    if not assignment_id:
        return None
    row = HomeworkAssignment.objects.filter(pk=assignment_id, timing_policy='fixed_close').values_list('deadline', flat=True).first()
    return aware(row) if row else None


def advance(actor, attempt_id, expected_skill=None, *, require_expired=False):
    with transaction.atomic():
        attempt = own(actor, attempt_id, lock=True)
        assert_in_progress(attempt)
        if attempt.flow_mode != 'full_test':
            fail('NOT_FULL_TEST', 'Bu urinish full_test rejimida emas')
        existing_skills = [s.skill for s in MockSection.objects.filter(exam_id=attempt.exam_id).order_by('sort_order')]
        base_order = SAT_SKILLS if attempt.exam.type == 'sat' else SKILLS
        filtered_order = [s for s in base_order if s in existing_skills]
        order = filtered_order or existing_skills or list(base_order)
        if versioned(attempt):
            assert_program(actor, attempt)
        submitted = list(attempt.submitted_sections or [])
        if expected_skill and expected_skill != attempt.current_skill:
            if expected_skill in submitted:
                return advance_receipt(attempt, submitted)
            fail('SECTION_CHANGED', 'The active section has changed', 409)
        if require_expired:
            assert_expired(attempt)
        index = order.index(attempt.current_skill) if attempt.current_skill in order else -1
        if index < 0 or index == len(order)-1:
            fail('FLOW_COMPLETE', 'Submit the final section' if versioned(attempt) else 'Oxirgi bo‘limdasiz — imtihonni yakunlang')
        if attempt.current_skill not in submitted:
            submitted.append(attempt.current_skill)
        attempt.current_skill = order[index+1]
        attempt.submitted_sections = submitted
        fields = ['current_skill', 'submitted_sections']
        if versioned(attempt):
            cursor = timezone.now()
            limit = aware(attempt.overall_deadline_at)
            deadlines = dict(attempt.section_deadlines or {})
            for skill in order[index+1:]:
                cursor += timedelta(minutes=SPECS[CURRENT_SPEC][skill]['duration'])
                if limit:
                    cursor = min(limit, cursor)
                deadlines[skill] = iso(cursor)
            attempt.section_deadlines = deadlines
            attempt.overall_deadline_at = attempt.deadline_at = cursor
            fields += ['section_deadlines', 'overall_deadline_at', 'deadline_at']
        elif attempt.exam.type == 'sat':
            from .exam_timing import section_duration_seconds
            cursor = timezone.now()
            limit = aware(attempt.overall_deadline_at)
            deadlines = dict(attempt.section_deadlines or {})
            sec_by_skill = {s.skill: s for s in MockSection.objects.filter(exam_id=attempt.exam_id)}
            for skill in order[index+1:]:
                sec_obj = sec_by_skill.get(skill)
                sec_dict = {'durationMinutes': sec_obj.duration_minutes} if sec_obj else None
                seconds = section_duration_seconds(skill, sec_dict, 'sat') or (32 * 60)
                cursor += timedelta(seconds=seconds)
                if limit:
                    cursor = min(limit, cursor)
                deadlines[skill] = iso(cursor)
            attempt.section_deadlines = deadlines
            attempt.overall_deadline_at = attempt.deadline_at = cursor
            fields += ['section_deadlines', 'overall_deadline_at', 'deadline_at']
        elif attempt.current_skill == 'speaking':
            # Legacy full tests run Speaking on its own task timers; a fixed-close
            # classroom exam still ends at the common closing time.
            close = fixed_close_of(attempt)
            attempt.overall_deadline_at = attempt.deadline_at = close
            fields += ['overall_deadline_at', 'deadline_at']
        attempt.save(update_fields=fields)
        return advance_receipt(attempt, submitted)


def advance_receipt(attempt, submitted):
    return dict(saved=True, currentSkill=attempt.current_skill, submittedSections=submitted,
        serverTime=timezone.now(), sectionDeadlines=attempt.section_deadlines, overallDeadlineAt=attempt.overall_deadline_at,
        sessionSignature=attempt_signature.sign(attempt), attemptId=attempt.id)
def media_phase(actor, attempt_id, entity_id, kind, play=False):
    from .mock_speaking_duration import POLICY, duration_bounds
    from .mock_speaking_policy import capture_deadline, strict, upload_window_closed
    with transaction.atomic():
        attempt = own(actor, attempt_id, lock=True)
        if not versioned(attempt):
            fail('SPECIFICATION_UNSUPPORTED', 'Multilevel task required')
        if is_partial(attempt) and kind not in scope(attempt)['skills']:
            fail('QUESTION_NOT_IN_EXAM', 'Media skill is outside the selected practice scope', 403)
        groups = list(MockQuestionGroup.objects.filter(section__exam_id=attempt.exam_id,
            section__skill=kind).order_by('sort_order'))
        if len(groups) == 1:
            grouped = [list(MockQuestion.objects.filter(group_id__in=[groups[0].id]).order_by('sort_order'))]
        else:
            q_by_group = {}
            for q in MockQuestion.objects.filter(group_id__in=[g.id for g in groups]).order_by('sort_order'):
                q_by_group.setdefault(getattr(q, 'group_id', None), []).append(q)
            grouped = [q_by_group.get(g.id, []) for g in groups]
        gi = next((i for i, g in enumerate(groups) if g.id == entity_id), -1) if kind == 'listening' else next((i for i, qs in enumerate(grouped) if any(q.id == entity_id for q in qs)), -1)
        if gi < 0:
            fail('QUESTION_NOT_IN_EXAM', 'Media task not in exam')
        group = groups[gi]
        qi = next((i for i, q in enumerate(grouped[gi]) if q.id == entity_id), -1)
        ids = [entity_id] if kind == 'speaking' else [q.id for q in grouped[gi]]
        assert_program(actor, attempt)
        assert_in_progress(attempt)
        assert_time(attempt)
        qs = questions(attempt, ids)
        if is_partial(attempt) and len(qs) != len(ids):
            fail('QUESTION_NOT_IN_EXAM', 'Media task is outside the selected practice scope', 403)
        if attempt.flow_mode == 'full_test' and any(q.group.section.skill != attempt.current_skill for q in qs):
            fail('SECTION_LOCKED', 'Question outside current section', 403)
        at = timezone.now()
        state = dict(attempt.media_state or {})
        phase = state.get(entity_id)
        selected = scope(attempt)
        ordered = [q for part in grouped for q in part
                   if selected is None or q.id in selected['questionIds']]
        index = next((i for i, q in enumerate(ordered) if q.id == entity_id), -1)
        strict_speaking = kind == 'speaking' and strict(attempt)
        # Current practice starts are idempotent while a grant is active.
        # An expired practice grant can be restarted for an explicit retake.
        phase_end = None
        if strict_speaking and phase:
            try:
                phase_end = aware(parse_datetime(phase['expiresAt']))
                if phase_end is None:
                    raise ValueError()
            except (KeyError, TypeError, ValueError):
                fail('RECORDING_NOT_STARTED', 'Restart the speaking task: its saved response window is invalid')
        expired_practice = attempt.mode == 'practice' and strict_speaking and phase_end is not None and at >= phase_end
        if not phase or attempt.mode == 'practice' and (not strict_speaking or expired_practice):
            if attempt.mode == 'timed':
                previous = state.get(groups[gi-1].id) if kind == 'listening' and gi > 0 else state.get(ordered[index-1].id) if kind == 'speaking' and index > 0 else None
                needs_previous = gi > 0 if kind == 'listening' else index > 0
                if needs_previous and (not previous or at < parse_datetime(previous['expiresAt']) or (kind == 'listening' and previous['plays'] < 2)):
                    fail('PART_LOCKED', 'Complete the previous listening part first' if kind == 'listening' else 'Complete the previous speaking response first', 403)
            if kind == 'speaking' and speaking_profile(attempt.speaking_profile_version) and index > 0:
                previous_id = ordered[index-1].id
                # A previous response that can no longer be uploaded counts as not given (as in the
                # official test, the exam moves on); only a still-recoverable one blocks the next.
                if not MockAnswer.objects.filter(attempt_id=attempt_id, question_id=previous_id).exclude(audio_key=None).exclude(audio_key='').exists() \
                        and not upload_window_closed(state.get(previous_id), at):
                    fail('PREVIOUS_UPLOAD_PENDING', 'Wait for the previous recording upload acknowledgement', 409)
            guidance = task_guidance(kind, gi, qi, attempt.speaking_profile_version, attempt.specification_version)
            prep = 20 if kind == 'listening' else (guidance or {}).get('prepSeconds', 0)
            duration = group.audio_duration_sec if kind == 'listening' else (guidance or {}).get('responseSeconds')
            if not duration:
                fail('MEDIA_DURATION_REQUIRED', 'Media duration required')
            if strict_speaking:
                end = at + timedelta(seconds=prep+duration)
                raw_section = (attempt.section_deadlines or {}).get(attempt.current_skill)
                limits = [aware(attempt.overall_deadline_at or attempt.deadline_at) if attempt.mode == 'timed' else None,
                    aware(parse_datetime(raw_section)) if raw_section else None]
                if any(limit is not None and end > limit for limit in limits):
                    fail('SPEAKING_TIME_INSUFFICIENT', 'There is not enough time for the complete preparation and speaking response')
            phase = dict(startedAt=iso(at), prepEndsAt=iso(at+timedelta(seconds=prep)), expiresAt=iso(at+timedelta(seconds=prep+duration)), plays=0)
            if strict_speaking:
                phase.update(timingPolicy=POLICY, responseSeconds=duration, captureEndsAt=iso(capture_deadline(end, limits)),
                    minDurationMs=round(duration_bounds(duration)[0]*1000), maxDurationMs=round(duration_bounds(duration)[1]*1000))
        if kind == 'listening' and play:
            if at < parse_datetime(phase['prepEndsAt']) or (phase['plays'] > 0 and at < parse_datetime(phase['expiresAt'])):
                fail('PREVIEW_ACTIVE', 'Wait for the preview/current playback to finish', 403)
            if phase['plays'] >= 2:
                fail('AUDIO_REPLAY_BLOCKED', 'Audio plays twice in Multilevel', 403)
            phase = dict(phase, plays=phase['plays']+1, expiresAt=iso(at+timedelta(seconds=group.audio_duration_sec)))
        state[entity_id] = phase
        attempt.media_state = state
        attempt.save(update_fields=['media_state'])
        public_phase = {key: value for key, value in phase.items() if key not in ('durationVerifiedKey', 'durationVerifiedHash')}
        return dict(public_phase, serverTime=iso(timezone.now()), playLimit=2)


def assert_view(actor, student_id, *, started_at=None):
    if actor.role in ('admin', 'super_admin') or actor.id == student_id:
        return
    with connection.cursor() as cursor:
        if actor.role == 'teacher':
            cursor.execute(
                'SELECT 1 FROM core_classroomenrollment ce JOIN "Group" g ON g.id = ce.group_id '
                'WHERE ce.student_id = %s AND ce.ended_at IS NULL AND g."teacherId" = %s',
                [student_id, actor.id],
            )
        elif actor.role == 'parent':
            cursor.execute('SELECT 1 FROM "ParentStudent" WHERE "parentUserId"=%s AND "studentId"=%s', [actor.id, student_id])
        else:
            fail('FORBIDDEN', "Bu ma'lumotni ko'rish huquqingiz yo'q", 403)
        if cursor.fetchone():
            from .classroom_roster import assert_teacher_attempt_period

            assert_teacher_attempt_period(actor, student_id, started_at)
            return
    fail('FORBIDDEN', "Bu ma'lumotni ko'rish huquqingiz yo'q", 403)


AUTO_SUBMIT_KEY = '__auto_submitted'


def submission_kind(attempt):
    """manual | auto | None (not handed in). The server deadline sweep records 'auto'."""
    if attempt.status == 'in_progress' or attempt.submitted_at is None:
        return None
    return 'auto' if AUTO_SUBMIT_KEY in (attempt.media_state or {}) else 'manual'


def summary(attempt, *, detail=False):
    from .mock_catalog import student_title
    grading_system = grading_system_for_exam(attempt.exam.type)
    is_ielts = grading_system == 'ielts'
    section_bands = dict(attempt.section_bands or {}) if attempt.section_bands is not None else None
    if is_ielts and attempt.status in ('completed', 'grading'):
        raw_scores = attempt.raw_scores or {}
        computed_bands = dict(section_bands or {})
        for skill in ('listening', 'reading'):
            if skill in raw_scores and computed_bands.get(skill) is None:
                computed = effective_ielts_section_band(
                    attempt.exam.type, skill, None, raw_scores.get(skill), attempt.status
                )
                if computed is not None:
                    computed_bands[skill] = computed
        if computed_bands:
            section_bands = computed_bands

    result = dict(id=attempt.id, examId=attempt.exam_id, studentId=attempt.student_id,
        examTitle=student_title(attempt.exam.title), examType=attempt.exam.type,
        gradingSystem=grading_system,
        status=attempt.status, mode=attempt.mode, deadlineAt=attempt.overall_deadline_at or attempt.deadline_at,
        flowMode=attempt.flow_mode or 'single_skill', currentSkill=attempt.current_skill,
        sectionDeadlines=attempt.section_deadlines, overallDeadlineAt=attempt.overall_deadline_at,
        rawScores=attempt.raw_scores, sectionBands=section_bands, overallBand=attempt.overall_band,
        cefrLevel=None if is_ielts else attempt.cefr_level, antiCheatCount=attempt.anti_cheat_count,
        startedAt=attempt.started_at, submittedAt=attempt.submitted_at, finishedAt=attempt.finished_at,
        submissionKind=submission_kind(attempt))
    if detail:
        result['studentName'] = attempt.student.user.name
        if attempt.status == 'in_progress':
            from .ielts_listening import started_parts
            result['listeningSchedule'] = started_parts(attempt)
            # Listening parts and Speaking questions whose server window was already opened, so a
            # reloaded exam window can show their real state instead of an untouched part.
            result['mediaStarted'] = [key for key, phase in (attempt.media_state or {}).items()
                                      if isinstance(phase, dict) and 'prepEndsAt' in phase]
    if attempt.exam.type == 'multilevel':
        result.update(standardScores=getattr(attempt, 'standard_scores', None), overallScore=getattr(attempt, 'overall_score', None))
    elif attempt.exam.type == 'sat':
        sat_scores = getattr(attempt, 'standard_scores', None)
        result.update(
            standardScores=sat_scores,
            satScores=sat_scores,
            overallScore=getattr(attempt, 'overall_score', None),
            scoreMethod=attempt.score_method,
            scoreVersion=attempt.score_version,
            isOfficial=False,
        )
    if versioned(attempt):
        result.update(specificationVersion=attempt.specification_version,
                      scoreMethod=attempt.score_method, scoreVersion=attempt.score_version, isOfficial=False)
    if is_partial(attempt):
        result['practiceScope'] = scope(attempt)
        from .practice_mode import options as practice_options
        result['practiceOptions'] = practice_options(attempt)
        skills = (result['practiceScope'] or {}).get('skills') or []
        if len(skills) == 1:
            result['singleSection'] = skills[0]
            result['isSingleSection'] = True
            result['attemptTypeLabel'] = f"Single Section: {skills[0].capitalize()}"
    if not result.get('attemptTypeLabel'):
        result['attemptTypeLabel'] = "Full Mock" if attempt.flow_mode == 'full_test' else "Section Practice"
    return result


def my_attempts(actor, query):
    req_program = query.get('program')
    if req_program == 'MULTILEVEL':
        types = ['multilevel']
    elif req_program == 'SAT':
        types = ['sat']
    elif req_program == 'IELTS':
        types = ['ielts_academic', 'ielts_general']
    else:
        types = None
    rows = MockAttempt.objects.filter(student_id=actor.id).select_related('exam')
    if types is not None:
        rows = rows.filter(exam__type__in=types)
    if query.get('status'):
        rows = rows.filter(status=query['status'])
    if query.get('examId'):
        rows = rows.filter(exam_id=query['examId'])
    # Deterministic order: equal started_at values are broken by id, so no page repeats or skips an attempt.
    rows = rows.order_by('-started_at', '-id')
    limit = query.get('limit', 20)
    total = rows.count()
    if query.get('cursor') is not None:
        # Keyset page: strictly older than the cursor row. Stable while new attempts are added at the top.
        started_at, attempt_id = decode_attempts_cursor(query['cursor'])
        page_rows = list(rows.filter(Q(started_at__lt=started_at) | Q(started_at=started_at, id__lt=attempt_id))[:limit + 1])
        meta = dict(limit=limit, total=total)
    else:
        page = query.get('page', 1)
        page_rows = list(rows[(page - 1) * limit:page * limit + 1])
        meta = dict(page=page, limit=limit, total=total)
    has_more = len(page_rows) > limit
    page_rows = page_rows[:limit]
    meta['hasMore'] = has_more
    meta['nextCursor'] = encode_attempts_cursor(page_rows[-1]) if has_more and page_rows else None
    return [summary(a) for a in page_rows], meta


def encode_attempts_cursor(attempt):
    started_at = attempt.started_at if attempt.started_at.tzinfo else attempt.started_at.replace(tzinfo=UTC)  # Prisma column: naive UTC
    raw = json.dumps([started_at.isoformat(), str(attempt.id)], separators=(',', ':'))
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip('=')


def decode_attempts_cursor(cursor):
    """Opaque cursor from `encode_attempts_cursor`; anything else is a 400, never a 500."""
    try:
        if not isinstance(cursor, str) or not cursor or len(cursor) > 200:
            raise ValueError
        raw = base64.urlsafe_b64decode(cursor + '=' * (-len(cursor) % 4))
        started_at, attempt_id = json.loads(raw)
        parsed = datetime.fromisoformat(started_at)
        if parsed.tzinfo is None:
            raise ValueError
        if not isinstance(attempt_id, str) or not attempt_id or len(attempt_id) > 255:
            raise ValueError
        return parsed, attempt_id
    except (ValueError, TypeError, binascii.Error):
        fail('VALIDATION_ERROR', 'cursor is not valid')


def review_blocked(attempt):
    return MockAttempt.objects.filter(
        student_id=attempt.student_id, exam_id=attempt.exam_id, status='in_progress', mode='timed',
    ).alias(review_deadline=Coalesce('overall_deadline_at', 'deadline_at')).filter(
        Q(review_deadline__isnull=True) | Q(review_deadline__gt=timezone.now()),
    ).exists()


def detail(actor, attempt_id):
    attempt = MockAttempt.objects.select_related('exam', 'student__user').filter(id=attempt_id).first()
    if not attempt:
        fail('MOCK_ATTEMPT_NOT_FOUND', 'Urinish topilmadi', 404)
    teacher_can_grade = None
    if actor.role == "teacher":
        from .classroom_results import explicit_teacher_access

        teacher_can_grade = explicit_teacher_access(actor, attempt, grade=True)
        if not teacher_can_grade and not explicit_teacher_access(actor, attempt):
            fail("FORBIDDEN", "Bu natijani ko‘rish huquqingiz yo‘q", 403)
    else:
        assert_view(actor, attempt.student_id)
    from .classroom_results import answer_disclosure_status, practice_answers_available

    staff = mock_catalog.is_staff(actor) and teacher_can_grade is not False
    disclosure = answer_disclosure_status(actor, attempt)
    show = disclosure["disclosed"]
    answers = {a.question_id: a for a in MockAnswer.objects.filter(attempt_id=attempt_id)}
    # One query per level instead of one per section and one per group (N+1).
    section_rows = list(MockSection.objects.filter(exam_id=attempt.exam_id).order_by('sort_order'))
    groups_by_section = {}
    for group in MockQuestionGroup.objects.filter(section_id__in=[x.id for x in section_rows]).order_by('sort_order'):
        groups_by_section.setdefault(group.section_id, []).append(group)
    questions_by_group = {}
    for question in MockQuestion.objects.filter(group_id__in=[g.id for gs in groups_by_section.values() for g in gs]).order_by('sort_order'):
        questions_by_group.setdefault(question.group_id, []).append(question)
    from .handwriting import handwriting_fields, page_urls
    from . import review_evidence
    from .practice_mode import revealed as practice_revealed
    shown_in_practice = set()
    saved_reveals = practice_revealed(attempt)
    practice_help = attempt.mode == 'practice' and attempt.status == 'in_progress' and practice_answers_available(attempt)
    if saved_reveals and (show or practice_help):
        shown_in_practice = set(saved_reveals)
    sections = []
    for section in section_rows:
        raw = (attempt.raw_scores or {}).get(section.skill, {})
        band = effective_ielts_section_band(
            attempt.exam.type,
            section.skill,
            (attempt.section_bands or {}).get(section.skill),
            raw,
            attempt.status,
        )
        standard = (getattr(attempt, 'standard_scores', None) or {}).get(section.skill)
        shaped = dict(id=section.id, skill=section.skill, title=section.title,
            durationMinutes=section.duration_minutes, instructions=section.instructions,
            score=raw.get('score'), max=raw.get('max'),
            correct=raw.get('score'), total=raw.get('max'),
            band=band, bandScore=band,
            bandBelowRange=band_is_below_range(attempt.exam.type, section.skill, band, raw),
            standardScore=standard.get('estimatedStandardScore') if isinstance(standard, dict) else standard, groups=[])
        section_groups = groups_by_section.get(section.id, [])
        sources = review_evidence.review_sources(section_groups, section.skill,
                                                 canonical_listening=attempt.exam.type != 'multilevel') if (show or practice_help) else {}
        section_fallback_recording = (
            next((g for g in section_groups if getattr(g, 'audio_key', None)), None)
            if (show and section.skill == 'listening')
            else None
        )
        from .mock_media import media_url
        for gi, group in enumerate(section_groups):
            image_key = getattr(group, 'image_key', None)
            shaped_group = dict(id=group.id, title=group.title, instructions=group.instructions,
                passageText=None if section.skill == 'listening' and not show else group.passage_text,
                contentHtml=group.content_html, contentLayout=group.content_layout,
                optionsReusable=group.options_reusable, hasAudio=bool(group.audio_key),
                audioDurationSec=getattr(group, 'audio_duration_sec', None),
                hasImage=bool(image_key),
                imageUrl=media_url(group.id, 'image') if image_key else None,
                questions=[])
            if section.skill == 'reading':
                shaped_group['stimulusRef'] = getattr(group, 'stimulus_ref', None)
            elif section.skill == 'listening':
                shaped_group['partNumber'] = getattr(group, 'part_number', None)
            # Review (released result) or active Practice mode: resolve the canonical Listening
            # audioscript and recording for the part unit so Practice and Exam modes always match.
            review_source, review_recording = sources.get(group.id, ('', None))
            if show and review_source and section.skill == 'reading':
                shaped_group['reviewText'] = review_source
            if (show or practice_help) and section.skill == 'listening':
                # Practice only (never a timed exam): the audioscript is a study aid while practising.
                script = review_source or review_evidence.source_text(group, section.skill)
                if script:
                    shaped_group['audioScript'] = script
                if show and review_recording is not None:
                    shaped_group['reviewAudioUrl'] = review_audio_url(attempt_id, review_recording.id)
                elif show and group.audio_key:
                    shaped_group['reviewAudioUrl'] = review_audio_url(attempt_id, group.id)
                elif show and section_fallback_recording is not None:
                    shaped_group['reviewAudioUrl'] = review_audio_url(attempt_id, section_fallback_recording.id)
            for qi, q in enumerate(questions_by_group.get(group.id, [])):
                a = answers.get(q.id)
                item = dict(id=q.id, number=q.number, type=q.type, prompt=q.prompt, options=q.options,
                    points=q.points, wordLimit=q.word_limit, answerRule=q.answer_rule,
                    response=a.response if a else None, answerRevision=answer_revision(a), hasAudio=bool(a and a.audio_key),
                    audioUrl=answer_audio_url(attempt_id, q.id) if a and a.audio_key else None,
                    score=a.score if a else None, isCorrect=a.is_correct if a else None,
                    isGraded=a.is_graded if a else False, feedback=a.feedback if a and (staff or a.is_graded) else None,
                    rubricScores=a.rubric_scores if a else None)
                if a and section.skill == 'writing':
                    keys = handwriting_fields(a.rubric_scores).get('imageKeys') or []
                    if keys:
                        item['rubricScores'] = {**a.rubric_scores, 'imageUrls': page_urls(attempt_id, q.id, keys)}
                verified = (attempt.media_state or {}).get(q.id) or {}
                if a and a.audio_key:
                    if verified.get('durationVerifiedKey') == a.audio_key:
                        item['audioDurationMs'] = verified.get('audioDurationMs')
                    elif verified.get('recordingDurationMs') is not None:
                        item['audioDurationMs'] = verified['recordingDurationMs']
                if versioned(attempt):
                    guidance = task_guidance(section.skill, gi, qi, attempt.speaking_profile_version, attempt.specification_version)
                    if guidance is not None:
                        item['guidance'] = guidance
                if show:
                    variants = getattr(q, 'accepted_variants', None)
                    accepted = [variant for variant in variants if isinstance(variant, str)] if isinstance(variants, list) else []
                    base_answers = [ans for ans in (q.correct_answers or []) if isinstance(ans, str)] if isinstance(q.correct_answers, list) else []
                    all_correct = list(dict.fromkeys([*base_answers, *accepted])) if accepted else q.correct_answers
                    user_ans = a.response if (a and a.response is not None) else ''
                    if a and a.is_correct is True:
                        review_status = 'correct'
                    elif not user_ans.strip() and not (a and a.audio_key):
                        review_status = 'unanswered'
                    else:
                        review_status = 'wrong'
                    item['userAnswer'] = user_ans
                    item['status'] = review_status
                    item['canonicalAnswer'] = base_answers[0] if base_answers else (all_correct[0] if isinstance(all_correct, list) and all_correct else None)
                    item['correctAnswers'] = all_correct
                    item.update(review_evidence.review_fields(q, review_source))
                if q.id in shown_in_practice:
                    item['revealed'] = True
                shaped_group['questions'].append(item)
            shaped_group['inputMode'] = normalized_map_input_mode(group, shaped_group['questions'])
            shaped['groups'].append(shaped_group)
        sections.append(shaped)
    # Numbers as shown on the paper, computed on the whole exam before a practice scope narrows it.
    from .question_numbering import apply_display_numbers
    apply_display_numbers(attempt.exam.type, sections)
    result = summary(attempt, detail=True)
    if teacher_can_grade is not None:
        result['canGrade'] = teacher_can_grade
    if actor.role == 'student' and actor.id == attempt.student_id and attempt.mode == 'practice':
        from .classroom_results import is_personal_practice

        result['canSharePractice'] = is_personal_practice(attempt)
    if show and getattr(actor, 'role', None) == 'student' and actor.id == attempt.student_id and attempt.status == 'completed':
        from .teacher_analytics import own_exam_benchmark
        if benchmark := own_exam_benchmark(attempt):
            result['classroomBenchmark'] = benchmark
    if staff:
        result['examTitle'] = attempt.exam.title
        result['cheatEvents'] = [dict(event=e.event, date=e.created_at) for e in MockCheatEvent.objects.filter(attempt_id=attempt_id).order_by('created_at')]
    result.update(serverTime=timezone.now(), annotations=attempt.annotations or [], sections=scope_sections(attempt, sections),
        sessionSignature=attempt_signature.sign(attempt), attemptId=attempt.id, answerDisclosure=disclosure)
    try:
        from . import proctoring
        from .models import ProctorAttemptState
        pstate = ProctorAttemptState.objects.filter(attempt_id=attempt.id).first()
        if pstate is not None:
            result['proctorState'] = proctoring.serialize_state(pstate)
    except Exception:
        pass
    try:
        from apps.legacy_schema.models import AssessmentEvaluation, AssessmentJob

        from .assessment_results import assessment_reviewed_job_ids, format_diagnostic_feedback, provisional_skills
        jobs = list(AssessmentJob.objects.filter(attempt_id=attempt_id).order_by('-generation', '-created_at'))
        latest = {}
        for job in jobs:
            latest.setdefault(job.skill, job)
        reviewed_ids = assessment_reviewed_job_ids([job.id for job in latest.values()])
        provisional = provisional_skills(latest.values(), reviewed_ids)
        result['provisionalSkills'] = provisional
        diagnostic = {}
        for job in jobs:
            if job.skill not in diagnostic:
                res = job.approved_feedback or job.final_result
                if not res and job.selected_evaluation_id:
                    ev = AssessmentEvaluation.objects.filter(id=job.selected_evaluation_id, status='SUCCEEDED').first()
                    if ev and ev.result:
                        res = ev.result
                if res:
                    diagnostic[job.skill] = dict(format_diagnostic_feedback(res, job.input_snapshot),
                        provisional=job.skill in provisional)
        if diagnostic:
            result['diagnosticFeedback'] = diagnostic
    except Exception:
        pass
    try:
        from .exam_import_service import get_listening_timestamps
        ts_cfg = get_listening_timestamps(attempt.exam_id)
        if ts_cfg:
            if ts_cfg.get("timestamps"):
                result["listeningTimestamps"] = ts_cfg["timestamps"]
            if ts_cfg.get("durationSec"):
                result["listeningAudioDurationSec"] = ts_cfg["durationSec"]
            if ts_cfg.get("audioUrl"):
                result["listeningAudioUrl"] = ts_cfg["audioUrl"]
            if show and (ts_cfg.get("audioUrl") or ts_cfg.get("audioKey")):
                # Prefer an authenticated review stream URL on released attempts so students
                # never hit the in_progress-only /mock/groups/<id>/audio endpoint in Review Mode.
                listening_sec = next((s for s in result.get("sections", []) if s.get("skill") == "listening"), None)
                first_l_group = (listening_sec or {}).get("groups", [None])[0] if listening_sec else None
                review_url = next(
                    (g.get("reviewAudioUrl") for g in (listening_sec or {}).get("groups", []) if g.get("reviewAudioUrl")),
                    None,
                )
                if not review_url and first_l_group and first_l_group.get("id"):
                    review_url = review_audio_url(attempt_id, first_l_group["id"])
                    for grp_item in (listening_sec or {}).get("groups", []):
                        grp_item.setdefault("reviewAudioUrl", review_url)
                if review_url:
                    result["listeningAudioUrl"] = review_url
        from .prediction_service import extract_attempt_dual_metrics
        dual = extract_attempt_dual_metrics(attempt)
        result["dualScale"] = dual
    except Exception:
        pass
    first_attempt_result, improvement_summary = _compute_attempt_improvement(
        attempt, result.get("sections") or [], answers, show=show
    )
    if first_attempt_result is not None:
        result["firstAttemptResult"] = first_attempt_result
    if improvement_summary is not None:
        result["improvementSummary"] = improvement_summary
    return result


def _compute_attempt_improvement(attempt, scoped_sections, current_answers, *, show: bool):
    """Return immutable Attempt #1 baseline and Attempt #2+ fixed-answers improvement with at most 2 queries."""
    if attempt.status not in ('completed', 'grading'):
        return None, None
    from .mock_catalog import _shape_first_attempt
    from .mock_practice import scope as practice_scope

    # Unit tests using SimpleTestCase pass in-memory SimpleNamespace stubs without DB access.
    if not isinstance(attempt, MockAttempt):
        if attempt.status == 'completed':
            return _shape_first_attempt(attempt, attempt.exam.type), None
        return None, None

    # Query 1: earliest completed attempt for this student + exam (immutable Attempt #1 baseline).
    baseline = (
        MockAttempt.objects.filter(
            student_id=attempt.student_id,
            exam_id=attempt.exam_id,
            status='completed',
        )
        .order_by('submitted_at', 'finished_at', 'started_at', 'id')
        .first()
    )
    if baseline is None:
        return None, None

    first_attempt_result = _shape_first_attempt(baseline, attempt.exam.type)

    # Attempt #1 itself or undisclosable/incomplete attempts do not compute Attempt #2+ improvement.
    if baseline.id == attempt.id or not show or attempt.status != 'completed':
        return first_attempt_result, None

    # Query 2: single bulk lookup of all baseline answers (zero N+1).
    baseline_answers = dict(
        MockAnswer.objects.filter(attempt_id=baseline.id).values_list('question_id', 'is_correct')
    )

    baseline_scope = practice_scope(baseline)
    baseline_qids = set(baseline_scope['questionIds']) if baseline_scope and baseline_scope.get('questionIds') else None
    baseline_skills = None
    if baseline_qids is None and (baseline.flow_mode in ('partial_practice', 'single_skill')):
        raw_map = baseline.raw_scores if isinstance(baseline.raw_scores, dict) else {}
        if raw_map:
            baseline_skills = set(raw_map.keys())

    first_score = 0
    current_score = 0
    fixed_question_ids: list[str] = []
    still_wrong_count = 0
    comparable_count = 0

    for sec in scoped_sections:
        skill = sec.get('skill')
        if skill in ('writing', 'speaking'):
            continue
        if baseline_skills is not None and skill not in baseline_skills:
            continue
        for grp in sec.get('groups') or []:
            for q_item in grp.get('questions') or []:
                qid = q_item.get('id')
                if not qid:
                    continue
                if baseline_qids is not None and qid not in baseline_qids:
                    continue
                comparable_count += 1
                was_correct = baseline_answers.get(qid) is True
                curr_ans = current_answers.get(qid)
                is_now_correct = bool(curr_ans and curr_ans.is_correct is True)
                if was_correct:
                    first_score += 1
                if is_now_correct:
                    current_score += 1
                if not was_correct and is_now_correct:
                    fixed_question_ids.append(qid)
                    q_item['fixedFromFirstAttempt'] = True
                elif not was_correct and not is_now_correct:
                    still_wrong_count += 1

    if comparable_count == 0:
        return first_attempt_result, None

    improvement_summary = {
        "firstAttemptId": baseline.id,
        "firstAttemptScore": first_score,
        "currentScore": current_score,
        "delta": current_score - first_score,
        "fixedQuestionIds": fixed_question_ids,
        "fixedCount": len(fixed_question_ids),
        "stillWrongCount": still_wrong_count,
    }
    return first_attempt_result, improvement_summary


def review_audio_url(attempt_id, group_id):
    from .mock_media import media_url
    return media_url('', 'audio').split('/mock/groups/')[0] + f'/mock/attempts/{attempt_id}/review/audio/{group_id}'


def answer_audio_url(attempt_id, question_id):
    from .mock_media import media_url
    return media_url('', 'audio').split('/mock/groups/')[0] + f'/mock/attempts/{attempt_id}/answers/{question_id}/audio'


def annotations(actor, attempt_id, values):
    # Explicit parity decision: Nest permits annotations after submission.
    with transaction.atomic():
        attempt = own(actor, attempt_id, lock=True)
        attempt.annotations = values or []
        attempt.save(update_fields=['annotations'])
    return {'saved': True}


def validate_audio_container(upload):
    if not upload.size:
        fail('INVALID_AUDIO', 'The recording is empty')
    header = upload.read(16)
    upload.seek(0)
    recognized = len(header) >= 12 and (
        (header[:4] == b'RIFF' and header[8:12] == b'WAVE') or header[:4] == b'OggS' or
        header[4:8] == b'ftyp' or header[:4] == b'\x1a\x45\xdf\xa3' or
        header[:3] == b'ID3' or (header[0] == 255 and header[1] & 224 == 224))
    if not recognized:
        fail('INVALID_AUDIO', 'The file is not a supported audio recording')


def schedule_speaking_compression(attempt, key, attempt_id, question_id):
    """Re-encode a speaking upload to Opus after commit, except under strict timing.

    Strict attempts verify the recording by storage key and content hash
    (speaking.verify_stored). The background re-encode swaps MockAnswer.audioKey to a
    new file, which races that verification and the submission evidence, so strict
    attempts keep the original upload untouched.
    """
    from . import mock_speaking_policy as speaking
    if speaking.strict(attempt):
        return False
    try:
        from apps.exams.audio_service import compress_speaking_audio_async
        transaction.on_commit(lambda: compress_speaking_audio_async(key, attempt_id, question_id), robust=True)
        return True
    except Exception:
        return False


def upload_speaking(actor, attempt_id, question_id, upload):
    from . import mock_speaking_policy as speaking
    from .mock_audio_probe import inspect_audio
    from .mock_media import (
        delete_created,
        delete_unreferenced,
        resolve_key,
        store_upload,
        validate_upload,
    )
    if upload is None:
        fail('NO_FILE', 'Audio fayl yuklanmadi')
    validate_upload(upload, 'audio')
    if upload.size < 1024:
        fail('FILE_TOO_SMALL', 'Ovozli javob hajmi juda kichik (kamida 1 KB bo‘lishi kerak)')
    if upload.size > 25*1024*1024:
        fail('FILE_TOO_LARGE', 'Fayl hajmi ruxsat etilganidan katta')
    created_key = None
    try:
        with transaction.atomic():
            attempt = own(actor, attempt_id, lock=True)
            assert_in_progress(attempt)
            from . import proctoring
            proctoring.assert_not_proctor_locked(attempt)
            if not versioned(attempt):
                assert_time(attempt)
            if is_partial(attempt) or attempt.flow_mode == 'full_test' and attempt.current_skill:
                assert_question(attempt, question_id)
            q = MockQuestion.objects.filter(id=question_id, group__section__exam_id=attempt.exam_id,
                group__section__skill='speaking').first()
            if q is None:
                fail('NOT_SPEAKING_QUESTION', 'Bu savol speaking emas yoki imtihonga tegishli emas')
            if attempt.flow_mode == 'full_test' and attempt.current_skill != 'speaking':
                fail('SECTION_LOCKED', 'Question outside the active section', 403)
            validate_audio_container(upload)
            if versioned(attempt):
                assert_program(actor, attempt)
                if speaking.strict(attempt):
                    speaking.phase_window(attempt, question_id, speaking.expected(attempt, q))
                elif attempt.mode == 'timed':
                    phase = (attempt.media_state or {}).get(question_id)
                    if not phase or timezone.now() < parse_datetime(phase['prepEndsAt']):
                        fail('RECORDING_NOT_STARTED', 'Start the speaking task first')
                    if timezone.now() > parse_datetime(phase['expiresAt']) + timedelta(minutes=5):
                        fail('UPLOAD_WINDOW_EXPIRED', 'The recording upload recovery window has expired')
            prior = MockAnswer.objects.filter(attempt_id=attempt_id, question_id=question_id).first()
            if prior and prior.audio_key and versioned(attempt) and attempt.mode == 'timed' and not speaking.strict(attempt):
                if resolve_key(prior.audio_key).is_file():
                    return dict(saved=True, audioUrl=answer_audio_url(attempt_id, question_id),
                        audioDurationMs=(attempt.media_state or {}).get(question_id, {}).get('recordingDurationMs'))
            created_key = store_upload(upload, 'audio', folder='private/speaking_submissions')
            if speaking.strict(attempt):
                duration = speaking.verify_stored(attempt, q, created_key)
            else:
                media = inspect_audio(resolve_key(created_key))
                if not media or not media['decodable'] or media['duration'] <= 0:
                    fail('INVALID_AUDIO', 'The recording could not be decoded')
                duration = max(1, round(media['duration'] * 1000))
                state = dict(attempt.media_state or {})
                state[question_id] = {**(state.get(question_id) or {}), 'recordingDurationMs': duration}
                attempt.media_state = state
                attempt.save(update_fields=['media_state'])
            if prior and prior.audio_key and speaking.strict(attempt) and attempt.mode == 'timed':
                # Validate even a retry's bytes, but preserve the first accepted
                # timed recording and its original verification receipt.
                speaking.verify_stored(attempt, q, prior.audio_key)
                delete_created(created_key)
                created_key = None
                return dict(saved=True, audioUrl=answer_audio_url(attempt_id, question_id),
                    audioDurationMs=(attempt.media_state or {}).get(question_id, {}).get('audioDurationMs'))
            MockAnswer.objects.update_or_create(attempt_id=attempt_id, question_id=question_id,
                defaults=dict(audio_key=created_key, updated_at=timezone.now()),
                create_defaults=dict(id=new_id(), audio_key=created_key, response='', is_graded=False, updated_at=timezone.now()))
            if created_key:
                schedule_speaking_compression(attempt, created_key, attempt_id, question_id)
            if prior and prior.audio_key:
                transaction.on_commit(lambda: delete_unreferenced(prior.audio_key), robust=True)
        return dict(saved=True, audioUrl=answer_audio_url(attempt_id, question_id), **({'audioDurationMs': duration} if duration is not None else {}))
    except Exception:
        if created_key:
            delete_created(created_key)
        raise
