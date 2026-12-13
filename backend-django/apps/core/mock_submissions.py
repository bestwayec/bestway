from uuid import uuid4
"""Atomic submission boundary; deterministic scoring only, no grading workers."""
import json

from django.db import transaction
from django.utils import timezone
from django.utils.dateparse import parse_datetime

from apps.legacy_schema.models import MockAnswer, Setting
from common.api.exceptions import ContractAPIException

from . import mock_attempts as attempts
from . import mock_catalog
from . import mock_scoring as scoring
from .mock_practice import is_partial, scope_sections
from .sat_scoring import SAT_SKILLS


def _exam_type(attempt):
    exam = getattr(attempt, 'exam', None)
    if exam is not None:
        return getattr(exam, 'type', None)
    if (
        getattr(attempt, 'specification_version', None)
        or getattr(attempt, 'overall_score', None) is not None
        or getattr(attempt, 'standard_scores', None)
    ):
        return 'multilevel'
    return 'ielts_academic'


def saved_result(attempt):
    exam_type = _exam_type(attempt)
    grading_system = scoring.grading_system_for_exam(exam_type)
    is_ielts = grading_system == 'ielts'
    is_sat = grading_system == 'sat'
    res = dict(status=attempt.status, gradingSystem=grading_system,
        rawScores=attempt.raw_scores or {},
        sectionBands=attempt.section_bands, overallBand=attempt.overall_band,
        cefrLevel=None if (is_ielts or is_sat) else attempt.cefr_level, standardScores=attempt.standard_scores,
        overallScore=attempt.overall_score, specificationVersion=attempt.specification_version,
        scoreMethod=attempt.score_method, scoreVersion=attempt.score_version, isOfficial=False)
    if is_sat:
        res['satScores'] = attempt.standard_scores
    return res


def has_evidence(response, audio_key=None, rubric_scores=None) -> bool:
    """Any student work at all: text, a recording, or uploaded handwriting pages."""
    if audio_key or (response or '').strip():
        return True
    return bool(isinstance(rubric_scores, dict) and (rubric_scores.get('imageKeys') or rubric_scores.get('imageUrls')))


def without_level(result):
    """An attempt nobody answered carries raw zeros but no level, band or standard score."""
    return dict(result, sectionBands=None, overallBand=None, cefrLevel=None,
        **({'standardScores': None, 'overallScore': None} if 'standardScores' in result else {}))


def assert_complete(attempt, sections, answers, now):
    """Graceful completion check: students can submit at any time, even with partial
    or 0 answers. Unanswered questions gracefully receive 0 score.
    """
    return


def band_tables():
    result = {}
    for key, name in [('listening','ieltsBandListening'), ('readingAcademic','ieltsBandReadingAcademic'), ('readingGeneral','ieltsBandReadingGeneral')]:
        row = Setting.objects.filter(key=name).first()
        if row:
            try:
                value = json.loads(row.value) if isinstance(row.value, str) else row.value
                result[key] = scoring.parse_band_table(value)
            except (ValueError, TypeError):
                pass
    return result


@transaction.atomic
def submit(actor, attempt_id, skills=None, *, force=False, in_flight_answers=None, require_expired=False, proctor_authorized=False):
    """Lock shared with response/media writers; a timeout uses this same route.

    Only the deterministic result is computed while the attempt row is locked. The
    assessment snapshots, AI/teacher jobs and notifications are recorded as one
    `SubmissionHandoff` row and run after the response (mock_submission_handoff).
    A repeated Finish returns the stored state at once and never makes a second job.
    """
    from . import mock_submission_handoff as handoff
    if force:
        if proctor_authorized:
            from apps.legacy_schema.models import MockAttempt
            attempt = MockAttempt.objects.select_for_update().filter(id=attempt_id).first()
            if attempt is None:
                attempts.fail('MOCK_ATTEMPT_NOT_FOUND', 'Urinish topilmadi', 404)
        else:
            from .mock_support import locked
            attempt = locked(actor, attempt_id)
    else:
        attempt = attempts.own(actor, attempt_id, lock=True)
    versioned = attempts.versioned(attempt)
    if attempt.status != 'in_progress':
        if handoff.pending(attempt.id):
            # The first request's background run never finished (process restarted):
            # the retry is a cue to try again. SKIP LOCKED keeps it to one runner.
            transaction.on_commit(lambda: handoff.schedule(attempt.id))
        return saved_result(attempt)
    attempts.assert_in_progress(attempt)
    if require_expired:
        attempts.assert_expired(attempt)
    if in_flight_answers:
        try:
            saved = attempts.save_answers(actor, attempt_id, in_flight_answers, bulk=True)
        except ContractAPIException as error:
            # After expiry, hand in only the responses already on the server.
            if error.contract_code not in ('MOCK_TIME_UP', 'MOCK_SECTION_TIME_UP'):
                raise
        else:
            if any(receipt['status'] == 'conflict' for receipt in saved.get('receipts', {}).values()):
                attempts.fail('ANSWER_CONFLICT', 'Review conflicting answers before submitting', 409)
    if versioned and not force:
        try:
            attempts.assert_program(actor, attempt)
        except Exception:
            pass
    exam = attempt.exam
    sections = mock_catalog.shape_exam(exam, True)['sections']
    sections = scope_sections(attempt, sections)
    if is_partial(attempt) and not sections:
        all_sections = mock_catalog.shape_exam(exam, True)['sections']
        curr = getattr(attempt, 'current_skill', None)
        sections = [s for s in all_sections if s['skill'] == curr] if curr else all_sections
    rows = list(MockAnswer.objects.filter(attempt_id=attempt.id))
    answers = {a.question_id: dict(response=a.response, audioKey=a.audio_key,
        isGraded=a.is_graded, score=a.score,
        hasImages=bool(isinstance(a.rubric_scores, dict) and (a.rubric_scores.get('imageKeys') or a.rubric_scores.get('imageUrls')))) for a in rows}
    now = timezone.now()
    existing_q_ids = {a.question_id for a in rows}
    missing, blank = [], []
    for section in sections:
        auto = section.get('skill') in ('listening', 'reading', *SAT_SKILLS)
        for group in section.get('groups', []):
            for q in group.get('questions', []):
                qid = q['id']
                if qid not in existing_q_ids:
                    # A Writing/Speaking task nobody answered is a final 0, like an unanswered
                    # question: nothing to send to the AI or a teacher, so it must not leave the
                    # attempt waiting for a grade that can never come.
                    missing.append(MockAnswer(
                        id=str(uuid4()),
                        attempt_id=attempt.id,
                        question_id=qid,
                        response='',
                        is_correct=False if auto else None,
                        score=0.0,
                        is_graded=True,
                        updated_at=now,
                    ))
                    existing_q_ids.add(qid)
                    answers[qid] = dict(response='', audioKey=None, isGraded=True, score=0.0, hasImages=False)
                elif not auto and not answers[qid].get('isGraded') and not answers[qid].get('hasImages')                         and not has_evidence(answers[qid].get('response'), answers[qid].get('audioKey')):
                    # An answer row exists but is blank (typed then deleted, autosaved empty).
                    blank.append(qid)
                    answers[qid] = dict(answers[qid], isGraded=True, score=0.0)
    if missing:
        MockAnswer.objects.bulk_create(missing)
        rows.extend(missing)
    if blank:
        MockAnswer.objects.filter(attempt_id=attempt.id, question_id__in=blank).update(
            score=0.0, is_graded=True, updated_at=now)
    if versioned and not force:
        assert_complete(attempt, sections, answers, now)
    if skills:
        filtered = [s for s in sections if s['skill'] in skills]
        if filtered:
            sections = filtered
    result, projections = scoring.calculate(exam.type, sections, answers,
        versioned=versioned, full_test=attempt.flow_mode == 'full_test', tables=band_tables())
    if is_partial(attempt):
        result = scoring.partial_result(result)
    scoped_ids = {q['id'] for section in sections for group in section.get('groups', []) for q in group.get('questions', [])}
    if not any(has_evidence(a.response, a.audio_key, a.rubric_scores) for a in rows if a.question_id in scoped_ids):
        result = without_level(result)
    projected = []
    for answer in rows:
        if answer.question_id in projections:
            projection = projections[answer.question_id]
            answer.is_correct, answer.score, answer.is_graded, answer.updated_at = (
                projection['isCorrect'], projection['score'], True, now)
            projected.append(answer)
    if projected:
        # One statement instead of one UPDATE per answer (a full mock has ~80).
        MockAnswer.objects.bulk_update(projected, ['is_correct', 'score', 'is_graded', 'updated_at'], batch_size=500)
    fields = dict(status='status', raw_scores='rawScores', section_bands='sectionBands',
        overall_band='overallBand', cefr_level='cefrLevel')
    if versioned or exam.type == 'sat':
        fields.update(standard_scores='standardScores', overall_score='overallScore',
            score_method='scoreMethod', score_version='scoreVersion')
        if versioned:
            result['specificationVersion'] = attempt.specification_version
    for field, key in fields.items():
        setattr(attempt, field, result[key])
    attempt.submitted_at = now
    attempt.finished_at = now if result['status'] == 'completed' else None
    attempt.save(update_fields=[*fields, 'submitted_at', 'finished_at'])
    if force:
        try:
            from .mock_authoring import audit_event
            audit_event(actor,'mock.attempt.force_submit','mockAttempt',attempt.id,new=dict(status=result['status']))
        except Exception:
            pass
    handoff.record(attempt.id, skills)
    if scoring.grading_system_for_exam(exam.type) == 'ielts':
        return dict(result, cefrLevel=None)
    return result
