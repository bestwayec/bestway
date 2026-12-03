"""BESTWAY CBT 3.2 — Standard IELTS timing, subtotal, schedule fit & Multilevel preservation tests."""
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

from django.test import SimpleTestCase

from apps.core import exam_timing, mock_attempts, mock_catalog

AT = datetime(2026, 12, 1, 9, 0, 0, tzinfo=UTC)


class ExamTiming32Tests(SimpleTestCase):
    def test_standard_ielts_deadlines_and_150_minute_subtotal(self):
        sections = [
            {"skill": "listening", "durationMinutes": 30, "groups": [{"partNumber": 1, "audioDurationSec": 360}]},
            {"skill": "reading", "durationMinutes": 60, "groups": []},
            {"skill": "writing", "durationMinutes": 60, "groups": []},
            {"skill": "speaking", "durationMinutes": None, "groups": []},
        ]
        exam = SimpleNamespace(type="ielts_academic")
        self.assertEqual(mock_catalog.section_durations(exam, sections), {
            "listening": 30,
            "reading": 60,
            "writing": 60,
            "speaking": None,
        })
        # Standard timed L + R + W subtotal is strictly 150 minutes (Speaking is NOT included)
        self.assertEqual(mock_catalog.total_duration(exam, sections), 150)

        deadlines, overall, last = mock_attempts.timing("ielts_academic", sections, "timed", "full_test", AT)
        self.assertEqual(deadlines["listening"], mock_attempts.iso(AT + timedelta(minutes=30)))
        self.assertEqual(deadlines["reading"], mock_attempts.iso(AT + timedelta(minutes=90)))
        self.assertEqual(deadlines["writing"], mock_attempts.iso(AT + timedelta(minutes=150)))
        self.assertNotIn("speaking", deadlines)
        self.assertIsNone(overall)
        self.assertEqual(last, AT + timedelta(minutes=150))

    def test_single_skill_standard_ielts_speaking_has_no_artificial_overall_deadline(self):
        sections = [{"skill": "speaking", "durationMinutes": None, "groups": []}]
        deadlines, overall, last = mock_attempts.timing("ielts_academic", sections, "timed", "single_skill", AT, ["speaking"])
        self.assertIsNone(deadlines)
        self.assertIsNone(overall)
        self.assertIsNone(last)

    def test_legacy_seeded_ielts_speaking_15m_still_has_no_overall_deadline(self):
        sections = [
            {"skill": "listening", "durationMinutes": 30, "groups": []},
            {"skill": "reading", "durationMinutes": 60, "groups": []},
            {"skill": "writing", "durationMinutes": 60, "groups": []},
            {"skill": "speaking", "durationMinutes": 15, "groups": []},
        ]
        exam = SimpleNamespace(type="ielts_academic")
        self.assertIsNone(mock_catalog.section_durations(exam, sections)["speaking"])
        self.assertEqual(mock_catalog.total_duration(exam, sections), 150)
        deadlines, _, _ = mock_attempts.timing("ielts_academic", sections, "timed", "full_test", AT)
        self.assertNotIn("speaking", deadlines)

    def test_listening_schedule_fit_rejects_overflow_and_deduplicates_continuation_groups(self):
        # 4 parts * 420s = 1680s audio + 4*30s preview (120s) + 120s review = 1920s (32 min) > 30 min (1800s)
        overflow_section = {
            "skill": "listening",
            "durationMinutes": 30,
            "groups": [
                {"partNumber": 1, "audioKey": "p1.mp3", "audioDurationSec": 420},
                {"partNumber": 1, "audioKey": "p1.mp3", "audioDurationSec": 420},  # continuation group: must NOT double-count!
                {"partNumber": 2, "audioKey": "p2.mp3", "audioDurationSec": 420},
                {"partNumber": 3, "audioKey": "p3.mp3", "audioDurationSec": 420},
                {"partNumber": 4, "audioKey": "p4.mp3", "audioDurationSec": 420},
            ],
        }
        self.assertEqual(exam_timing.listening_required_seconds(overflow_section["groups"], "ielts_academic"), 1920)
        err = exam_timing.validate_listening_schedule_fit(overflow_section, "ielts_academic")
        self.assertIsNotNone(err)
        self.assertIn("32 min", err)
        self.assertIn("30 min", err)

        # Raising custom duration to 35 min passes validation cleanly
        overflow_section["durationMinutes"] = 35
        self.assertIsNone(exam_timing.validate_listening_schedule_fit(overflow_section, "ielts_academic"))

        # Audio-derived mode (durationMinutes=None) fits automatically
        overflow_section["durationMinutes"] = None
        self.assertIsNone(exam_timing.validate_listening_schedule_fit(overflow_section, "ielts_academic"))

    def test_multilevel_timing_is_preserved_unchanged(self):
        sections = [{"skill": s, "durationMinutes": 99, "groups": []} for s in ("listening", "reading", "writing", "speaking")]
        exam = SimpleNamespace(type="multilevel")
        self.assertEqual(mock_catalog.section_durations(exam, sections), {
            "listening": 45,
            "reading": 60,
            "writing": 60,
            "speaking": 30,
        })
        self.assertEqual(mock_catalog.total_duration(exam, sections), 195)
