"""Milestone 1 tests: JSON import key normalization, stale audio/transcript cleanup, and canonical Practice/Exam sync."""
from __future__ import annotations

import copy
from types import SimpleNamespace

from django.db import connection
from django.test import SimpleTestCase, TestCase
from django.utils import timezone

from apps.core.exam_import_service import (
    bulk_import_to_exam,
    get_listening_timestamps,
    save_listening_timestamps,
)
from apps.core.mock_attempts import detail as get_attempt
from apps.core.mock_import_validate import normalize_import_package, validate_package
from apps.core.mock_imports import commit_import
from apps.legacy_schema import models as legacy_models
from apps.legacy_schema.models import (
    MockAnswer,
    MockAttempt,
    MockExam,
    MockQuestion,
    MockQuestionGroup,
    MockSection,
)

TEACHER = SimpleNamespace(id="m1-teacher", role="teacher", is_authenticated=True)
STUDENT = SimpleNamespace(id="m1-student", role="student", is_authenticated=True)

TABLES = (
    "User",
    "StudentProfile",
    "MockExam",
    "MockExamImport",
    "MockImportSourceMap",
    "MockImportReviewIssue",
    "MockSection",
    "MockQuestionGroup",
    "MockQuestion",
    "MockStagedMedia",
    "MockAttempt",
    "MockAnswer",
    "MockCheatEvent",
    "AssessmentJob",
    "AssessmentEvaluation",
    "AuditLog",
)


def listening_package(*, script_key="audioScript", script_val="Welcome to the museum tour.", audio_key="audioRef", audio_val="part1_audio"):
    group = dict(
        key="g1",
        title="Part 1",
        instructions="Write ONE WORD AND/OR A NUMBER.",
        passageText="",
        contentHtml="",
        contentLayout="notes",
        partNumber=1,
        audioPlayLimit=1,
        questions=[
            dict(
                key="q1",
                sourceRef="Listening Part 1",
                number=1,
                type="note_completion",
                prompt="Opening hour: ____",
                options=[],
                correctAnswers=["9"],
                acceptedVariants=[],
                points=1,
                wordLimit=1,
            )
        ],
    )
    if script_key is not None:
        group[script_key] = script_val
    if audio_key is not None and audio_val is not None:
        group[audio_key] = audio_val

    media = (
        [dict(key="part1_audio", kind="audio", fileName="part1.mp3", requiredForPublish=False)]
        if audio_val in ("part1_audio", "part1.mp3")
        else []
    )
    return dict(
        schemaVersion="1.0",
        packageId="m1-listening-pkg",
        revision=1,
        profile="practice",
        source=dict(kind="original_practice", label="Milestone 1 Test"),
        exam=dict(
            type="ielts_academic",
            title="Listening Sync Test",
            description="",
            level="",
            isDemo=False,
            price=0,
            isFreeForApproved=False,
            sections=[
                dict(
                    key="listening",
                    skill="listening",
                    title="Listening",
                    instructions="",
                    durationMinutes=30,
                    groups=[group],
                )
            ],
        ),
        media=media,
        reviewIssues=[],
    )


class JsonImportAliasAndPairingValidationTests(SimpleTestCase):
    def test_normalizes_transcript_and_script_aliases_and_audio_aliases(self):
        for script_alias in ("transcript", "script"):
            for audio_alias, audio_val in (("audioUrl", "part1.mp3"), ("audio", "part1_audio"), ("mediaUrl", "https://cdn.example/p1.mp3")):
                with self.subTest(script_alias=script_alias, audio_alias=audio_alias):
                    pkg = listening_package(
                        script_key=script_alias,
                        script_val="Speaker: Welcome to the library.",
                        audio_key=audio_alias,
                        audio_val=audio_val,
                    )
                    normalized = normalize_import_package(pkg)
                    grp = normalized["exam"]["sections"][0]["groups"][0]
                    self.assertEqual(grp["audioScript"], "Speaker: Welcome to the library.")
                    self.assertNotIn(script_alias, grp)
                    report = validate_package(pkg)
                    self.assertTrue(report["canImport"], report["issues"])
                    self.assertEqual(report["warnings"], [])

    def test_warns_when_listening_has_audio_without_script_or_script_without_audio(self):
        audio_only = listening_package(script_key="audioScript", script_val="", audio_key="audioRef", audio_val="part1_audio")
        r1 = validate_package(audio_only)
        self.assertTrue(r1["canImport"])
        self.assertIn("LISTENING_AUDIO_WITHOUT_SCRIPT", [w["code"] for w in r1["warnings"]])

        script_only = listening_package(script_key="transcript", script_val="Full transcript here", audio_key=None, audio_val=None)
        r2 = validate_package(script_only)
        self.assertTrue(r2["canImport"])
        self.assertIn("LISTENING_SCRIPT_WITHOUT_AUDIO", [w["code"] for w in r2["warnings"]])


class ListeningImportSyncAndCanonicalAttemptTests(TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._created = []
        existing = set(connection.introspection.table_names())
        for name in TABLES:
            model = getattr(legacy_models, name)
            if model._meta.db_table not in existing:
                with connection.schema_editor() as editor:
                    editor.create_model(model)
                cls._created.append(model)

    @classmethod
    def tearDownClass(cls):
        for model in reversed(cls._created):
            with connection.schema_editor() as editor:
                editor.delete_model(model)
        super().tearDownClass()

    def test_replace_import_clears_stale_listening_config_and_template_script(self):
        stamp = timezone.now()
        exam = MockExam.objects.create(
            id="m1-exam-1",
            type="ielts_academic",
            title="Template Exam",
            is_published=False,
            is_demo=False,
            price=0,
            is_free_for_approved=False,
            created_by_id=TEACHER.id,
            profile="practice",
            content_version=1,
            created_at=stamp,
            updated_at=stamp,
        )
        sec = MockSection.objects.create(
            id="m1-sec-1",
            exam_id=exam.id,
            skill="listening",
            title="Listening",
            sort_order=0,
            duration_minutes=30,
        )
        old_group = MockQuestionGroup.objects.create(
            id="m1-old-grp",
            section_id=sec.id,
            sort_order=0,
            title="Old Demo Part 1",
            audio_script="REPLACE — Transcript of Listening Part 1 (staff only).",
            audio_key="mock/audio/old-demo.mp3",
            part_number=1,
            audio_play_limit=1,
            created_at=stamp,
        )
        save_listening_timestamps(
            TEACHER,
            exam.id,
            [{"partNumber": 1, "groupId": old_group.id, "startSec": 0, "endSec": 120}],
            audio_key="mock/audio/old-demo.mp3",
            audio_url=f"/v1/mock/groups/{old_group.id}/audio",
        )
        self.assertEqual(get_listening_timestamps(exam.id)["audioKey"], "mock/audio/old-demo.mp3")

        pkg = listening_package(
            script_key="transcript",
            script_val="New canonical transcript for Part 1.",
            audio_key="audioRef",
            audio_val="part1_audio",
        )
        pkg["packageId"] = "m1-replace-pkg"
        report = validate_package(pkg)
        self.assertTrue(report["canImport"], report["issues"])

        commit_import(TEACHER, pkg, {}, report["checksum"], target_id=exam.id, replace=True)

        # Stale MockListeningConfig referencing old deleted group must be cleared
        ts_after = get_listening_timestamps(exam.id)
        self.assertIsNone(ts_after["audioUrl"])
        self.assertEqual(ts_after["timestamps"], [])

        groups = list(MockQuestionGroup.objects.filter(section_id=sec.id))
        self.assertEqual(len(groups), 1)
        self.assertEqual(groups[0].audio_script, "New canonical transcript for Part 1.")
        self.assertNotIn("REPLACE", groups[0].audio_script)

    def test_bulk_import_overwrites_stale_scripts_and_warns_on_missing_audio(self):
        stamp = timezone.now()
        exam = MockExam.objects.create(
            id="m1-exam-2",
            type="ielts_academic",
            title="Bulk Import Test",
            is_published=False,
            is_demo=False,
            price=0,
            is_free_for_approved=False,
            created_by_id=TEACHER.id,
            profile="practice",
            content_version=1,
            created_at=stamp,
            updated_at=stamp,
        )
        sec = MockSection.objects.create(
            id="m1-sec-2",
            exam_id=exam.id,
            skill="listening",
            title="Listening",
            sort_order=0,
            duration_minutes=30,
        )
        grp = MockQuestionGroup.objects.create(
            id="m1-grp-2",
            section_id=sec.id,
            sort_order=0,
            title="Part 1",
            audio_script="REPLACE — Old template text",
            part_number=1,
            audio_play_limit=1,
            created_at=stamp,
        )
        res = bulk_import_to_exam(
            TEACHER,
            exam.id,
            "listening",
            {
                "replaceExisting": True,
                "parts": [
                    {
                        "partNumber": 1,
                        "title": "Part 1 — Hotel Booking",
                        "transcript": "Receptionist: Good morning, Grand Hotel.",
                        "questions": [
                            {"number": 1, "type": "note_completion", "prompt": "Hotel: ____", "correctAnswers": ["Grand"]}
                        ],
                    }
                ],
            },
        )
        grp.refresh_from_db()
        self.assertEqual(grp.audio_script, "Receptionist: Good morning, Grand Hotel.")
        self.assertEqual(res["imported"], 1)
        self.assertIn("LISTENING_SCRIPT_WITHOUT_AUDIO", [w["code"] for w in res["warnings"]])

    def test_practice_and_exam_review_resolve_identical_canonical_listening_script(self):
        stamp = timezone.now()
        legacy_models.User.objects.create(
            id=STUDENT.id,
            name="Test Student",
            phone="+998901234567",
            password_hash="x",
            role="student",
            is_active=True,
            created_at=stamp,
            updated_at=stamp,
        )
        legacy_models.StudentProfile.objects.create(
            user_id=STUDENT.id,
            available_programs=["IELTS"],
            active_program="IELTS",
            is_approved=True,
            current_points=0,
            link_code="M1TEST",
            game_qualified=False,
            created_at=stamp,
        )
        exam = MockExam.objects.create(
            id="m1-exam-3",
            type="ielts_academic",
            title="Canonical Sync Exam",
            is_published=True,
            is_demo=True,
            price=0,
            is_free_for_approved=True,
            created_by_id=TEACHER.id,
            profile="practice",
            content_version=1,
            created_at=stamp,
            updated_at=stamp,
        )
        sec = MockSection.objects.create(
            id="m1-sec-3",
            exam_id=exam.id,
            skill="listening",
            title="Listening",
            sort_order=0,
            duration_minutes=30,
        )
        # Multi-group Part 1: group A owns the audio & transcript, group B is a continuation of Part 1
        g_a = MockQuestionGroup.objects.create(
            id="m1-ga",
            section_id=sec.id,
            sort_order=0,
            title="Part 1 — Q1-5",
            audio_key="mock/audio/part1.mp3",
            audio_script="Canonical Part 1 transcript shared across all sub-groups.",
            part_number=1,
            audio_play_limit=1,
            created_at=stamp,
        )
        g_b = MockQuestionGroup.objects.create(
            id="m1-gb",
            section_id=sec.id,
            sort_order=1,
            title="Part 1 — Q6-10",
            audio_key=None,
            audio_script=None,
            part_number=1,
            audio_play_limit=1,
            created_at=stamp,
        )
        MockQuestion.objects.create(
            id="m1-qa", group_id=g_a.id, number=1, sort_order=0, type="short_answer",
            prompt="Q1", options=[], correct_answers=["yes"], accepted_variants=[], points=1, created_at=stamp,
        )
        MockQuestion.objects.create(
            id="m1-qb", group_id=g_b.id, number=6, sort_order=0, type="short_answer",
            prompt="Q6", options=[], correct_answers=["no"], accepted_variants=[], points=1, created_at=stamp,
        )

        practice_attempt = MockAttempt.objects.create(
            id="m1-att-practice",
            exam_id=exam.id,
            student_id=STUDENT.id,
            mode="practice",
            flow_mode="single_skill",
            status="in_progress",
            started_at=stamp,
            anti_cheat_count=0,
            media_state={},
        )
        exam_review_attempt = MockAttempt.objects.create(
            id="m1-att-review",
            exam_id=exam.id,
            student_id=STUDENT.id,
            mode="timed",
            flow_mode="single_skill",
            status="completed",
            started_at=stamp,
            submitted_at=stamp,
            anti_cheat_count=0,
            media_state={},
        )

        practice_detail = get_attempt(STUDENT, practice_attempt.id)
        review_detail = get_attempt(STUDENT, exam_review_attempt.id)

        practice_scripts = {g["id"]: g.get("audioScript") for g in practice_detail["sections"][0]["groups"]}
        review_scripts = {g["id"]: g.get("audioScript") for g in review_detail["sections"][0]["groups"]}

        self.assertEqual(practice_scripts["m1-ga"], "Canonical Part 1 transcript shared across all sub-groups.")
        self.assertEqual(practice_scripts["m1-gb"], "Canonical Part 1 transcript shared across all sub-groups.")
        self.assertEqual(practice_scripts, review_scripts)

    def test_single_audio_with_part_timestamps_validates_for_ielts_academic_general_and_multilevel(self):
        # 1. IELTS Academic & IELTS General: single shared audioRef + audioStartSeconds/audioEndSeconds across 4 parts
        #    with Part 1 split into two question groups (Q1-4, Q5-10).
        for exam_type in ("ielts_academic", "ielts_general"):
            with self.subTest(exam_type=exam_type):
                groups = [
                    dict(
                        key="p1_a", title="Questions 1-4", instructions="Complete notes", passageText="",
                        contentHtml="", contentLayout="notes", audioScript="Part 1 script", partNumber=1,
                        audioPlayLimit=1, audioStartSeconds=0, audioEndSeconds=300,
                        questions=[dict(key=f"q{i}", sourceRef="P1", number=i, type="short_answer", prompt=f"Q{i}",
                                        options=[], correctAnswers=["ans"], acceptedVariants=[], points=1, wordLimit=2) for i in range(1, 5)],
                    ),
                    dict(
                        key="p1_b", title="Questions 5-10", instructions="Complete notes", passageText="",
                        contentHtml="", contentLayout="notes", audioScript="", partNumber=1,
                        audioPlayLimit=1, audioStartSeconds=0, audioEndSeconds=300,
                        questions=[dict(key=f"q{i}", sourceRef="P1", number=i, type="short_answer", prompt=f"Q{i}",
                                        options=[], correctAnswers=["ans"], acceptedVariants=[], points=1, wordLimit=2) for i in range(5, 11)],
                    ),
                    dict(
                        key="p2", title="Part 2", instructions="Complete notes", passageText="",
                        contentHtml="", contentLayout="notes", audioScript="Part 2 script", partNumber=2,
                        audioPlayLimit=1, audioStartSeconds=300, audioEndSeconds=600,
                        questions=[dict(key=f"q{i}", sourceRef="P2", number=i, type="short_answer", prompt=f"Q{i}",
                                        options=[], correctAnswers=["ans"], acceptedVariants=[], points=1, wordLimit=2) for i in range(11, 21)],
                    ),
                    dict(
                        key="p3", title="Part 3", instructions="Complete notes", passageText="",
                        contentHtml="", contentLayout="notes", audioScript="Part 3 script", partNumber=3,
                        audioPlayLimit=1, audioStartSeconds=600, audioEndSeconds=900,
                        questions=[dict(key=f"q{i}", sourceRef="P3", number=i, type="short_answer", prompt=f"Q{i}",
                                        options=[], correctAnswers=["ans"], acceptedVariants=[], points=1, wordLimit=2) for i in range(21, 31)],
                    ),
                    dict(
                        key="p4", title="Part 4", instructions="Complete notes", passageText="",
                        contentHtml="", contentLayout="notes", audioScript="Part 4 script", partNumber=4,
                        audioPlayLimit=1, audioStartSeconds=900, audioEndSeconds=1200,
                        questions=[dict(key=f"q{i}", sourceRef="P4", number=i, type="short_answer", prompt=f"Q{i}",
                                        options=[], correctAnswers=["ans"], acceptedVariants=[], points=1, wordLimit=2) for i in range(31, 41)],
                    ),
                ]
                pkg = dict(
                    schemaVersion="1.0",
                    packageId=f"single-audio-{exam_type.replace('_', '-')}",
                    revision=1,
                    profile="practice",
                    source=dict(kind="original_practice", label="Single Audio QA"),
                    exam=dict(
                        type=exam_type,
                        title=f"Single Audio {exam_type}",
                        description="",
                        level="",
                        isDemo=False,
                        price=0,
                        isFreeForApproved=False,
                        sections=[
                            dict(
                                key="listening",
                                skill="listening",
                                title="Listening",
                                instructions="",
                                durationMinutes=30,
                                audioRef="full_listening",
                                audioDurationSec=1200,
                                groups=groups,
                            )
                        ],
                    ),
                    media=[dict(key="full_listening", kind="audio", fileName="full.mp3", requiredForPublish=False)],
                    reviewIssues=[],
                )
                report = validate_package(pkg)
                self.assertTrue(report["canImport"], report["issues"])
                self.assertTrue(report["canPublish"], report["issues"])
                codes = {i["code"] for i in report["issues"]}
                self.assertNotIn("UNKNOWN_FIELD", codes)
                self.assertNotIn("PART_AUDIO", codes)

        # 2. Multilevel (6 parts) single shared audio + timestamps + overlap rejection
        ml_groups = []
        for p in range(1, 7):
            ml_groups.append(
                dict(
                    key=f"ml_p{p}", title=f"Part {p}", instructions="Listen and answer", passageText="",
                    contentHtml="", contentLayout="notes", audioScript=f"Part {p} transcript", partNumber=p,
                    audioPlayLimit=2, audioStartSeconds=(p - 1) * 180, audioEndSeconds=p * 180,
                    questions=[dict(key=f"ml_q{p}", sourceRef=f"P{p}", number=p, type="short_answer", prompt=f"Q{p}",
                                    options=[], correctAnswers=["word"], acceptedVariants=[], points=1, wordLimit=1)],
                )
            )
        ml_pkg = dict(
            schemaVersion="1.0",
            packageId="single-audio-multilevel",
            revision=1,
            profile="practice",
            source=dict(kind="original_practice", label="Single Audio Multilevel QA"),
            exam=dict(
                type="multilevel",
                title="Single Audio Multilevel",
                description="",
                level="",
                isDemo=False,
                price=0,
                isFreeForApproved=False,
                sections=[
                    dict(
                        key="listening", skill="listening", title="Listening", instructions="",
                        durationMinutes=45, audioRef="ml_full_audio", audioDurationSec=1080, groups=ml_groups,
                    )
                ],
            ),
            media=[dict(key="ml_full_audio", kind="audio", fileName="ml_full.mp3", requiredForPublish=False)],
            reviewIssues=[],
        )
        ml_report = validate_package(ml_pkg)
        self.assertTrue(ml_report["canImport"], ml_report["issues"])
        self.assertTrue(ml_report["canPublish"], ml_report["issues"])

        # Overlapping timestamps must be rejected
        bad_ml = copy.deepcopy(ml_pkg)
        bad_ml["exam"]["sections"][0]["groups"][1]["audioStartSeconds"] = 100  # overlaps Part 1 end (180)
        bad_report = validate_package(bad_ml)
        self.assertFalse(bad_report["canImport"])
        self.assertIn("AUDIO_TIMESTAMP_OVERLAP", {i["code"] for i in bad_report["issues"]})

    def test_save_listening_timestamps_maps_to_parts_and_passes_publish_readiness(self):
        import tempfile
        from pathlib import Path
        from django.test import override_settings
        from apps.core.mock_authoring import readiness
        from common.api.exceptions import ContractAPIException

        with tempfile.TemporaryDirectory() as tmpdir:
            audio_rel = "mock/audio/shared-full.mp3"
            full_path = Path(tmpdir) / audio_rel
            full_path.parent.mkdir(parents=True, exist_ok=True)
            full_path.write_bytes(b"ID3\x03\x00" + b"\x00" * 128)

            with override_settings(MEDIA_ROOT=tmpdir):
                stamp = timezone.now()
                # IELTS exam with Part 1 split across two question groups + Parts 2..4
                exam = MockExam.objects.create(
                    id="m1-single-audio-ielts", type="ielts_academic", title="IELTS Single Audio Publish",
                    is_published=False, is_demo=False, price=0, is_free_for_approved=False,
                    created_by_id=TEACHER.id, profile="practice", content_version=1, created_at=stamp, updated_at=stamp,
                )
                sec = MockSection.objects.create(
                    id="m1-sa-sec", exam_id=exam.id, skill="listening", title="Listening", sort_order=0, duration_minutes=30,
                )
                g1a = MockQuestionGroup.objects.create(
                    id="m1-sa-g1a", section_id=sec.id, sort_order=0, title="Q1-4", part_number=1, audio_play_limit=1, created_at=stamp,
                )
                g1b = MockQuestionGroup.objects.create(
                    id="m1-sa-g1b", section_id=sec.id, sort_order=1, title="Q5-10", part_number=1, audio_play_limit=1, created_at=stamp,
                )
                g2 = MockQuestionGroup.objects.create(
                    id="m1-sa-g2", section_id=sec.id, sort_order=2, title="Part 2", part_number=2, audio_play_limit=1, created_at=stamp,
                )
                for idx, grp in enumerate((g1a, g1b, g2), 1):
                    MockQuestion.objects.create(
                        id=f"m1-sa-q{idx}", group_id=grp.id, number=idx, sort_order=0, type="short_answer",
                        prompt=f"Q{idx}", options=[], correct_answers=["ok"], accepted_variants=[], points=1, created_at=stamp,
                    )

                # Invalid overlap must raise 400 VALIDATION_ERROR
                with self.assertRaises(ContractAPIException):
                    save_listening_timestamps(
                        TEACHER,
                        exam.id,
                        [
                            {"partNumber": 1, "audioStartSeconds": 0, "audioEndSeconds": 300},
                            {"partNumber": 2, "audioStartSeconds": 250, "audioEndSeconds": 600},
                        ],
                        audio_key=audio_rel,
                        duration_sec=600,
                    )

                # Valid part timestamps assign shared audio_key consistently across all Part 1 groups + Part 2
                saved = save_listening_timestamps(
                    TEACHER,
                    exam.id,
                    [
                        {"partNumber": 1, "audioStartSeconds": 0, "audioEndSeconds": 300},
                        {"partNumber": 2, "audioStartSeconds": 300, "audioEndSeconds": 600},
                    ],
                    audio_key=audio_rel,
                    duration_sec=600,
                )
                self.assertEqual(len(saved["timestamps"]), 2)
                self.assertEqual(saved["timestamps"][0]["audioStartSeconds"], 0.0)
                self.assertEqual(saved["timestamps"][0]["audioEndSeconds"], 300.0)
                for grp in (g1a, g1b, g2):
                    grp.refresh_from_db()
                    self.assertEqual(grp.audio_key, audio_rel)
                    self.assertEqual(grp.audio_duration_sec, 300)

                report = readiness(TEACHER, exam.id)
                self.assertTrue(report["ready"], [i for i in report["items"] if not i["ok"]])
