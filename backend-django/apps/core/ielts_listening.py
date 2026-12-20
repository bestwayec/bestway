"""Server schedule of one IELTS Listening part in the timed exam (recordings play once).

Pressing Play records when the part started: first the reading time for the questions, then
the recording. The schedule is stored once on the attempt (``media_state['listening:<group>']``)
and never restarted, so a reload or a lost connection resumes the recording at the point the
server clock has reached instead of replaying it or locking it. While that window is open the
audio can be fetched again (the device may have lost its copy); after it closes, never again.
Older clients that never call start keep the previous play-count rule.
"""
from __future__ import annotations

from datetime import timedelta

from django.db import transaction
from django.utils import timezone
from django.utils.dateparse import parse_datetime

from . import mock_attempts as engine
from .exam_blueprint import blueprint
from apps.legacy_schema.models import MockQuestionGroup

KEY_PREFIX = 'listening:'
# A recording may start a little late (buffering): keep the audio reachable this long after its end.
GRACE_SECONDS = 120
# Time before "Start Listening Exam" (instructions, device check) given back to the countdown, at most.
# Mirrors LISTENING_PRE_START_ALLOWANCE_MS in frontend/src/lib/listening-exam-machine.ts.
PRE_START_ALLOWANCE_SECONDS = 15 * 60


def reading_seconds(exam_type: str) -> int:
    section = next((s for s in (blueprint(exam_type) or {}).get('sections', []) if s['skill'] == 'listening'), {})
    return int(section.get('previewSeconds') or 0)


def state_key(group_id: str) -> str:
    return KEY_PREFIX + group_id


def started_parts(attempt) -> dict:
    """Schedules already recorded on the attempt, by group id (for the runner on reload)."""
    state = attempt.media_state if isinstance(attempt.media_state, dict) else {}
    return {key[len(KEY_PREFIX):]: value for key, value in state.items() if key.startswith(KEY_PREFIX) and isinstance(value, dict)}


def _recording_groups(group):
    return MockQuestionGroup.objects.filter(
        section_id=group.section_id, part_number=group.part_number, audio_key=group.audio_key,
    )


def _recording_schedule(attempt, group):
    started = started_parts(attempt)
    if group.id in started:
        return started[group.id]
    if started and group.part_number and group.audio_key:
        ids = _recording_groups(group).filter(id__in=started).values_list('id', flat=True)
        return min((started[group_id] for group_id in ids), key=lambda value: value['startedAt'], default=None)
    return None


def _recording_owner(exam_id, group):
    if not group.part_number:
        return group
    siblings = list(_recording_groups(group).order_by('sort_order', 'id')[:2])
    if len(siblings) < 2:
        return group
    from .exam_import_service import get_listening_timestamps

    for timestamp in get_listening_timestamps(exam_id)['timestamps']:
        if timestamp.get('partNumber') == group.part_number:
            return _recording_groups(group).filter(id=timestamp.get('groupId')).first() or siblings[0]
    return siblings[0]


def start(actor, attempt_id: str, group_id: str) -> dict:
    with transaction.atomic():
        attempt = engine.own(actor, attempt_id, lock=True)
        engine.assert_in_progress(attempt)
        engine.assert_time(attempt)
        if attempt.mode != 'timed' or engine.versioned(attempt):
            engine.fail('LISTENING_SCHEDULE_NOT_USED', 'Only the timed IELTS exam uses the Listening schedule', 400)
        group = MockQuestionGroup.objects.select_related('section').filter(id=group_id).first()
        if group is None or group.section.exam_id != attempt.exam_id or group.section.skill != 'listening' or not group.audio_key:
            engine.fail('QUESTION_NOT_IN_EXAM', 'Listening part not in this exam', 403)
        if attempt.flow_mode == 'full_test' and attempt.current_skill != 'listening':
            engine.fail('SECTION_LOCKED', 'Listening section is locked', 403)
        schedule = _recording_schedule(attempt, group)
        if schedule is None:
            owner = _recording_owner(attempt.exam_id, group)
            now = timezone.now()
            fields = ['media_state']
            if not started_parts(attempt):
                fields += begin_section_clock(attempt, now)
            reading = reading_seconds(attempt.exam.type)
            schedule = dict(startedAt=engine.iso(now), readingEndsAt=engine.iso(now + timedelta(seconds=reading)),
                            readingSeconds=reading, durationSec=owner.audio_duration_sec)
            attempt.media_state = {**(attempt.media_state or {}), state_key(owner.id): schedule}
            attempt.save(update_fields=fields)
        return dict(schedule, serverTime=engine.iso(timezone.now()),
                    sectionDeadlines=attempt.section_deadlines,
                    overallDeadlineAt=engine.iso(engine.aware(attempt.overall_deadline_at)) if attempt.overall_deadline_at else None)


def begin_section_clock(attempt, now) -> list[str]:
    """Starts the Listening countdown when the student presses "Start Listening Exam".

    The attempt's deadlines are written when the attempt opens, but the timed Listening runner keeps
    its countdown paused (at the full section duration) until the first part is started. The time
    spent before that (instructions, device check) is added back to every deadline, bounded by
    ``PRE_START_ALLOWANCE_SECONDS`` so the questions cannot be studied indefinitely. A supervised
    fixed-close exam keeps its common closing time. Returns the changed fields.
    """
    if attempt.mode != 'timed' or attempt.current_skill != 'listening' or not attempt.started_at:
        return []
    if engine.fixed_close_of(attempt) is not None:
        return []
    idle = (now - engine.aware(attempt.started_at)).total_seconds()
    shift = timedelta(seconds=max(0.0, min(float(PRE_START_ALLOWANCE_SECONDS), idle)))
    if shift.total_seconds() < 1:
        return []
    fields = []
    if attempt.section_deadlines:
        attempt.section_deadlines = {
            skill: engine.iso(engine.aware(parse_datetime(value)) + shift) if value else value
            for skill, value in attempt.section_deadlines.items()
        }
        fields.append('section_deadlines')
    if attempt.overall_deadline_at:
        attempt.overall_deadline_at = engine.aware(attempt.overall_deadline_at) + shift
        fields.append('overall_deadline_at')
    if attempt.deadline_at:
        attempt.deadline_at = engine.aware(attempt.deadline_at) + shift
        fields.append('deadline_at')
    return fields


def access_window_open(attempt, group) -> bool | None:
    """True/False when the part was started with the schedule; None for clients that never started it."""
    schedule = _recording_schedule(attempt, group)
    if schedule is None:
        return None
    reading_end = engine.aware(parse_datetime(schedule['readingEndsAt']))
    duration = schedule.get('durationSec') or group.audio_duration_sec
    if duration:
        closes = reading_end + timedelta(seconds=duration + GRACE_SECONDS)
    else:  # length unknown: until the Listening time is over
        raw = (attempt.section_deadlines or {}).get('listening')
        closes = engine.aware(parse_datetime(raw)) if raw else engine.aware(attempt.overall_deadline_at or attempt.deadline_at)
    return closes is None or timezone.now() <= closes
