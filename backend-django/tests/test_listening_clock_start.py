"""The timed Listening countdown starts on "Start Listening Exam", not when the attempt opens.

The runner keeps the clock paused at the full section duration until the first part is started;
the server gives the pre-start time (bounded) back to every deadline so both clocks agree.
"""
from __future__ import annotations

from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import patch

from django.utils import timezone

from apps.core import ielts_listening
from apps.core.mock_attempts import iso


def attempt(started_at, *, mode='timed', skill='listening', overall=True):
    listening = started_at + timedelta(minutes=30)
    reading = listening + timedelta(minutes=60)
    return SimpleNamespace(
        id='attempt-1', mode=mode, current_skill=skill, started_at=started_at, media_state={},
        section_deadlines={'listening': iso(listening), 'reading': iso(reading)},
        overall_deadline_at=reading if overall else None, deadline_at=reading if overall else None,
    )


def run(row, now):
    with patch.object(ielts_listening.engine, 'fixed_close_of', return_value=None):
        return ielts_listening.begin_section_clock(row, now)


def test_pre_start_time_is_added_back_to_every_deadline():
    now = timezone.now()
    row = attempt(now - timedelta(minutes=4, seconds=1))
    fields = run(row, now)
    assert set(fields) == {'section_deadlines', 'overall_deadline_at', 'deadline_at'}
    # The Listening section now ends a full 30 minutes after the start, not 25:59.
    assert row.section_deadlines['listening'] == iso(now + timedelta(minutes=30))
    assert row.section_deadlines['reading'] == iso(now + timedelta(minutes=90))
    assert iso(row.overall_deadline_at) == iso(now + timedelta(minutes=90))


def test_pre_start_allowance_is_bounded():
    now = timezone.now()
    row = attempt(now - timedelta(hours=2))
    run(row, now)
    expected = now - timedelta(hours=2) + timedelta(minutes=30) + timedelta(seconds=ielts_listening.PRE_START_ALLOWANCE_SECONDS)
    assert row.section_deadlines['listening'] == iso(expected)


def test_practice_other_sections_and_fixed_close_keep_their_deadlines():
    now = timezone.now()
    for row in (attempt(now - timedelta(minutes=3), mode='practice'), attempt(now - timedelta(minutes=3), skill='reading')):
        before = dict(row.section_deadlines)
        assert run(row, now) == []
        assert row.section_deadlines == before
    fixed = attempt(now - timedelta(minutes=3))
    before = dict(fixed.section_deadlines)
    with patch.object(ielts_listening.engine, 'fixed_close_of', return_value=now + timedelta(hours=1)):
        assert ielts_listening.begin_section_clock(fixed, now) == []
    assert fixed.section_deadlines == before


def test_open_ended_full_test_shifts_only_the_section_deadlines():
    now = timezone.now()
    row = attempt(now - timedelta(minutes=2), overall=False)
    assert run(row, now) == ['section_deadlines']
    assert row.overall_deadline_at is None
