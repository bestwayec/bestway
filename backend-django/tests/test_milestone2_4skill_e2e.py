"""Milestone 2 E2E tests: full 4-skill IELTS student exam flow (Listening, Reading, Writing, Speaking) + teacher audio playback."""
from __future__ import annotations

import io
import struct
import tempfile
import wave
from types import SimpleNamespace
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core import mock_attempts, mock_submissions
from apps.legacy_schema import models as legacy_models
from apps.legacy_schema.models import (
    Group,
    MockAnswer,
    MockAttempt,
    MockExam,
    MockQuestion,
    MockQuestionGroup,
    MockSection,
    StudentProfile,
    User,
)

TABLES = (
    "User",
    "Group",
    "StudentProfile",
    "MockExam",
    "MockSection",
    "MockQuestionGroup",
    "MockQuestion",
    "MockAttempt",
    "MockAnswer",
    "MockCheatEvent",
    "MockPurchase",
    "Setting",
    "AssessmentJob",
    "AssessmentEvaluation",
    "SubmissionHandoff",
    "AuditLog",
)


def make_valid_wav(duration_sec: float = 1.0, sample_rate: int = 8000) -> bytes:
    """Generate a valid PCM WAV buffer (> 1 KB) that passes validate_audio_container and inspect_audio."""
    buf = io.BytesIO()
    n_frames = int(sample_rate * duration_sec)
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(struct.pack("<" + "h" * n_frames, *([300] * n_frames)))
    return buf.getvalue()


class FullFourSkillStudentExamTests(TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._created = []
        existing = set(connection.introspection.table_names())
        for name in TABLES:
            model = getattr(legacy_models, name, None)
            if model is not None and model._meta.db_table not in existing:
                with connection.schema_editor() as editor:
                    editor.create_model(model)
                cls._created.append(model)

    @classmethod
    def tearDownClass(cls):
        for model in reversed(cls._created):
            with connection.schema_editor() as editor:
                editor.delete_model(model)
        super().tearDownClass()

    def setUp(self):
        self.stamp = timezone.now()
        self.teacher_row = User.objects.create(
            id="m2-teacher",
            name="Teacher One",
            phone="+998900000001",
            password_hash="x",
            role="teacher",
            is_active=True,
            created_at=self.stamp,
            updated_at=self.stamp,
        )
        self.student_row = User.objects.create(
            id="m2-student",
            name="Student FourSkill",
            phone="+998900000002",
            password_hash="x",
            role="student",
            is_active=True,
            created_at=self.stamp,
            updated_at=self.stamp,
        )
        self.group = Group.objects.create(
            id="m2-group",
            name="IELTS Morning",
            teacher_id=self.teacher_row.id,
            created_at=self.stamp,
        )
        StudentProfile.objects.create(
            user_id=self.student_row.id,
            group_id=self.group.id,
            available_programs=["IELTS"],
            active_program="IELTS",
            is_approved=True,
            current_points=0,
            link_code="M2FOUR",
            game_qualified=False,
            created_at=self.stamp,
        )
        self.teacher = SimpleNamespace(id=self.teacher_row.id, role="teacher", is_authenticated=True)
        self.student = SimpleNamespace(id=self.student_row.id, role="student", is_authenticated=True)

        self.exam = MockExam.objects.create(
            id="m2-exam-4skill",
            type="ielts_academic",
            title="Full 4-Skill IELTS Mock",
            is_published=True,
            is_demo=True,
            price=0,
            is_free_for_approved=True,
            created_by_id=self.teacher_row.id,
            profile="full_mock",
            content_version=1,
            created_at=self.stamp,
            updated_at=self.stamp,
        )

        # Listening section (completion + MCQ)
        s_l = MockSection.objects.create(
            id="m2-sec-l", exam_id=self.exam.id, skill="listening", title="Listening", sort_order=0, duration_minutes=30,
        )
        g_l = MockQuestionGroup.objects.create(
            id="m2-grp-l", section_id=s_l.id, sort_order=0, title="Part 1", part_number=1, audio_play_limit=1, created_at=self.stamp,
        )
        self.ql1 = MockQuestion.objects.create(
            id="m2-ql1", group_id=g_l.id, number=1, sort_order=0, type="note_completion",
            prompt="Library opens at ____", options=[], correct_answers=["9am"], accepted_variants=["9"], points=1, word_limit=1, created_at=self.stamp,
        )
        self.ql2 = MockQuestion.objects.create(
            id="m2-ql2", group_id=g_l.id, number=2, sort_order=1, type="multiple_choice",
            prompt="Which room is closed?", options=["Room A", "Room B", "Room C"], correct_answers=["B"], accepted_variants=[], points=1, created_at=self.stamp,
        )

        # Reading section (TFNG + short answer)
        s_r = MockSection.objects.create(
            id="m2-sec-r", exam_id=self.exam.id, skill="reading", title="Reading", sort_order=1, duration_minutes=60,
        )
        g_r = MockQuestionGroup.objects.create(
            id="m2-grp-r", section_id=s_r.id, sort_order=0, title="Passage 1", passage_text="Solar cells convert light into electricity.", audio_play_limit=1, created_at=self.stamp,
        )
        self.qr1 = MockQuestion.objects.create(
            id="m2-qr1", group_id=g_r.id, number=1, sort_order=0, type="true_false_notgiven",
            prompt="Solar cells produce electricity from light.", options=["TRUE", "FALSE", "NOT GIVEN"], correct_answers=["TRUE"], accepted_variants=[], points=1, created_at=self.stamp,
        )

        # Writing section (Task 1 & Task 2)
        s_w = MockSection.objects.create(
            id="m2-sec-w", exam_id=self.exam.id, skill="writing", title="Writing", sort_order=2, duration_minutes=60,
        )
        g_w1 = MockQuestionGroup.objects.create(
            id="m2-grp-w1", section_id=s_w.id, sort_order=0, title="Task 1", audio_play_limit=1, created_at=self.stamp,
        )
        g_w2 = MockQuestionGroup.objects.create(
            id="m2-grp-w2", section_id=s_w.id, sort_order=1, title="Task 2", audio_play_limit=1, created_at=self.stamp,
        )
        self.qw1 = MockQuestion.objects.create(
            id="m2-qw1", group_id=g_w1.id, number=1, sort_order=0, type="essay_task1",
            prompt="Summarise the chart.", options=[], correct_answers=[], accepted_variants=[], points=9, word_limit=150, created_at=self.stamp,
        )
        self.qw2 = MockQuestion.objects.create(
            id="m2-qw2", group_id=g_w2.id, number=2, sort_order=0, type="essay_task2",
            prompt="Discuss both views.", options=[], correct_answers=[], accepted_variants=[], points=9, word_limit=250, created_at=self.stamp,
        )

        # Speaking section (Parts 1, 2, 3)
        s_s = MockSection.objects.create(
            id="m2-sec-s", exam_id=self.exam.id, skill="speaking", title="Speaking", sort_order=3, duration_minutes=None,
        )
        self.speaking_qs = []
        for part in (1, 2, 3):
            gs = MockQuestionGroup.objects.create(
                id=f"m2-grp-s{part}", section_id=s_s.id, sort_order=part - 1,
                title=f"Part {part}", part_number=part, audio_play_limit=1, created_at=self.stamp,
            )
            qs = MockQuestion.objects.create(
                id=f"m2-qs{part}", group_id=gs.id, number=part, sort_order=0, type="speaking_task",
                prompt=f"Speaking Part {part} prompt", options=[], correct_answers=[], accepted_variants=[], points=9, created_at=self.stamp,
            )
            self.speaking_qs.append(qs)

    def test_full_4_skill_flow_with_reload_recovery_and_teacher_audio_playback(self):
        from datetime import timedelta
        from apps.core.models import ClassroomEnrollment, Cohort, CohortMembership, HomeworkAssignment

        ClassroomEnrollment.objects.create(
            group_id=self.group.id,
            student_id=self.student_row.id,
        )
        cohort = Cohort.objects.create(
            id="m2-cohort",
            name="IELTS Cohort",
            teacher_id=self.teacher_row.id,
            classroom_id=self.group.id,
            invite_code="M2INV1",
        )
        CohortMembership.objects.create(cohort=cohort, student_id=self.student_row.id)
        assignment = HomeworkAssignment.objects.create(
            id="m2-assign",
            cohort=cohort,
            title="Full 4-Skill Mock",
            exam_id=self.exam.id,
            deadline=self.stamp + timedelta(days=7),
        )
        with tempfile.TemporaryDirectory() as media_dir, override_settings(MEDIA_ROOT=media_dir), \
                patch("apps.core.mock_attempts.schedule_speaking_compression", return_value=False), \
                patch("apps.core.mock_submission_handoff.record", return_value=None):
            # 1. Start full 4-skill IELTS exam -> Listening
            started = mock_attempts.start(
                self.student,
                self.exam.id,
                {"mode": "timed", "flow": "full_test", "assignmentId": assignment.id},
            )
            attempt_id = started["attemptId"]
            self.assertEqual(started["currentSkill"], "listening")

            # Answer Listening questions + verify reload recovery preserves answers
            mock_attempts.save_answers(
                self.student,
                attempt_id,
                [
                    {"questionId": self.ql1.id, "response": "9am"},
                    {"questionId": self.ql2.id, "response": "B"},
                ],
                bulk=True,
            )
            resumed = mock_attempts.start(
                self.student,
                self.exam.id,
                {"mode": "timed", "flow": "full_test", "assignmentId": assignment.id},
            )
            self.assertTrue(resumed["resumed"])
            self.assertEqual(resumed["savedAnswers"][self.ql1.id], "9am")
            self.assertEqual(resumed["savedAnswers"][self.ql2.id], "B")

            # 2. Advance -> Reading & answer
            adv_r = mock_attempts.advance(self.student, attempt_id, expected_skill="listening")
            self.assertEqual(adv_r["currentSkill"], "reading")
            mock_attempts.save_answers(
                self.student,
                attempt_id,
                [{"questionId": self.qr1.id, "response": "TRUE"}],
                bulk=True,
            )

            # 3. Advance -> Writing & save both Task 1 (<150 words allowed!) and Task 2 (>=250 words)
            adv_w = mock_attempts.advance(self.student, attempt_id, expected_skill="reading")
            self.assertEqual(adv_w["currentSkill"], "writing")
            task1_essay = "The chart illustrates a steady rise in renewable energy production between 2010 and 2020."
            task2_essay = " ".join(["education"] * 260)
            mock_attempts.save_answers(
                self.student,
                attempt_id,
                [
                    {"questionId": self.qw1.id, "response": task1_essay},
                    {"questionId": self.qw2.id, "response": task2_essay},
                ],
                bulk=True,
            )

            # 4. Advance -> Speaking & upload audio for Parts 1, 2, 3
            adv_s = mock_attempts.advance(self.student, attempt_id, expected_skill="writing")
            self.assertEqual(adv_s["currentSkill"], "speaking")
            wav_bytes = make_valid_wav(1.0)
            for idx, sq in enumerate(self.speaking_qs, 1):
                upload = SimpleUploadedFile(f"part{idx}.wav", wav_bytes, content_type="audio/wav")
                res = mock_attempts.upload_speaking(self.student, attempt_id, sq.id, upload)
                self.assertTrue(res["saved"])
                self.assertIn(f"/answers/{sq.id}/audio", res["audioUrl"])

            # 5. Submit full 4-skill attempt
            submitted = mock_submissions.submit(self.student, attempt_id)
            self.assertEqual(submitted["status"], "grading")
            self.assertEqual(submitted["rawScores"]["listening"]["score"], 2)
            self.assertEqual(submitted["rawScores"]["reading"]["score"], 1)

            # 6. Teacher views attempt detail: both Writing essays + all 3 Speaking audio URLs present
            teacher_detail = mock_attempts.detail(self.teacher, attempt_id)
            by_skill = {s["skill"]: s for s in teacher_detail["sections"]}
            w_questions = [q for g in by_skill["writing"]["groups"] for q in g["questions"]]
            self.assertEqual({q["id"]: q["response"] for q in w_questions}, {
                self.qw1.id: task1_essay,
                self.qw2.id: task2_essay,
            })
            s_questions = [q for g in by_skill["speaking"]["groups"] for q in g["questions"]]
            self.assertEqual(len(s_questions), 3)
            for sq in s_questions:
                self.assertTrue(sq["hasAudio"])
                self.assertIsNotNone(sq["audioUrl"])

            # 7. Teacher can stream every Speaking audio recording cleanly over HTTP
            client = APIClient()
            client.force_authenticate(self.teacher)
            for sq in self.speaking_qs:
                resp = client.get(f"/v1/mock/attempts/{attempt_id}/answers/{sq.id}/audio")
                self.assertEqual(resp.status_code, 200)
                self.assertEqual(resp["Content-Type"], "audio/wav")
                body = b"".join(resp.streaming_content)
                self.assertEqual(len(body), len(wav_bytes))
