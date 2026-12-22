"""Wave 2 — Phase 2 tests: In-App Messenger (group chats, DMs, RBAC, unread counts, voice notes, cards, Telegram forward)."""
from __future__ import annotations

import tempfile
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core.models import (
    ChatMessage,
    ChatThread,
    ClassroomArchive,
    ClassroomEnrollment,
    Cohort,
    HomeworkAssignment,
    TelegramClassroomBinding,
    TelegramOutbox,
    VocabularyActivityMode,
    VocabularySet,
)
from apps.legacy_schema.models import Group, MockAttempt, MockExam, MockExamType, StudentProfile, User


def _make_user(role: str, name: str) -> User:
    uid = str(uuid4())
    now = timezone.now()
    user = User.objects.create(
        id=uid,
        name=name,
        email=f"{uid[:8]}@example.com",
        phone=f"+99890{abs(hash(uid)) % 10_000_000:07d}",
        password_hash="hashed-password",
        role=role,
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    if role == "student":
        StudentProfile.objects.create(
            user=user,
            available_programs=["IELTS"],
            is_approved=True,
            link_code=f"LC{uid[:6].upper()}",
            current_points=0,
            game_qualified=False,
            created_at=now,
        )
    user.is_authenticated = True
    return user


def _make_group(teacher: User, name: str) -> Group:
    return Group.objects.create(
        id=str(uuid4()),
        name=name,
        teacher=teacher,
        created_at=timezone.now(),
    )


def _enroll(group: Group, student: User) -> None:
    ClassroomEnrollment.objects.create(
        group=group,
        student=student,
        started_at=timezone.now() - timedelta(days=1),
        ended_at=None,
        source="staff",
    )
    StudentProfile.objects.filter(user_id=student.id).update(group_id=group.id)


def _client_for(user: User) -> APIClient:
    client = APIClient()
    client.force_authenticate(user)
    return client


class ChatMessengerTests(TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.env_patch = patch.dict("os.environ", {"STORAGE_DIR": self.tmpdir.name})
        self.env_patch.start()

        self.teacher_a = _make_user("teacher", "Teacher A")
        self.teacher_b = _make_user("teacher", "Teacher B")
        self.student_a = _make_user("student", "Student A")
        self.student_b = _make_user("student", "Student B")
        self.admin = _make_user("admin", "Admin User")
        self.parent = _make_user("parent", "Parent User")

        self.group_a = _make_group(self.teacher_a, "IELTS Band 8 Morning")
        self.group_b = _make_group(self.teacher_b, "SAT Math Evening")
        self.group_archived = _make_group(self.teacher_a, "Old Archived Group")
        ClassroomArchive.objects.create(group_id=self.group_archived.id)

        _enroll(self.group_a, self.student_a)
        _enroll(self.group_b, self.student_b)

    def tearDown(self):
        self.env_patch.stop()
        self.tmpdir.cleanup()

    def test_auto_group_thread_creation_and_archived_exclusion(self):
        client_t = _client_for(self.teacher_a)
        res = client_t.get("/v1/chat/threads")
        self.assertEqual(res.status_code, 200)
        threads = res.json()["data"]["threads"]
        self.assertEqual(len(threads), 1)
        self.assertEqual(threads[0]["type"], "group")
        self.assertEqual(threads[0]["groupId"], self.group_a.id)
        self.assertEqual(threads[0]["title"], "IELTS Band 8 Morning")

        # Repeated calls are idempotent and student sees the exact same group thread
        client_s = _client_for(self.student_a)
        res_s = client_s.get("/v1/chat/threads")
        self.assertEqual(res_s.status_code, 200)
        threads_s = res_s.json()["data"]["threads"]
        self.assertEqual(len(threads_s), 1)
        self.assertEqual(threads_s[0]["id"], threads[0]["id"])
        self.assertEqual(ChatThread.objects.filter(type="group", group_id=self.group_a.id).count(), 1)
        self.assertFalse(ChatThread.objects.filter(group_id=self.group_archived.id).exists())

    def test_strict_cross_teacher_cross_student_and_parent_rbac(self):
        # Parent is forbidden
        self.assertEqual(_client_for(self.parent).get("/v1/chat/threads").status_code, 403)

        # Ensure group A thread exists
        group_a_thread_id = _client_for(self.teacher_a).get("/v1/chat/threads").json()["data"]["threads"][0]["id"]

        # Cross-teacher cannot read or post in group A
        client_tb = _client_for(self.teacher_b)
        self.assertEqual(client_tb.get(f"/v1/chat/threads/{group_a_thread_id}/messages").status_code, 403)
        self.assertEqual(
            client_tb.post(
                f"/v1/chat/threads/{group_a_thread_id}/messages",
                {"kind": "text", "body": "Intruder"},
                format="json",
            ).status_code,
            403,
        )

        # Cross-student cannot read or post in group A
        client_sb = _client_for(self.student_b)
        self.assertEqual(client_sb.get(f"/v1/chat/threads/{group_a_thread_id}/messages").status_code, 403)
        self.assertEqual(
            client_sb.post(
                f"/v1/chat/threads/{group_a_thread_id}/messages",
                {"kind": "text", "body": "Intruder"},
                format="json",
            ).status_code,
            403,
        )

        # DM RBAC: Teacher B cannot DM Student A; Student A cannot DM Student B or Teacher B
        self.assertEqual(
            client_tb.post("/v1/chat/threads/direct", {"targetUserId": self.student_a.id}, format="json").status_code,
            403,
        )
        client_sa = _client_for(self.student_a)
        self.assertEqual(
            client_sa.post("/v1/chat/threads/direct", {"targetUserId": self.student_b.id}, format="json").status_code,
            403,
        )
        self.assertEqual(
            client_sa.post("/v1/chat/threads/direct", {"targetUserId": self.teacher_b.id}, format="json").status_code,
            403,
        )

        # Teacher A <-> Student A DM succeeds and returns same thread from both sides
        dm_t = _client_for(self.teacher_a).post(
            "/v1/chat/threads/direct", {"targetUserId": self.student_a.id}, format="json",
        )
        self.assertEqual(dm_t.status_code, 200)
        dm_id = dm_t.json()["data"]["id"]

        dm_s = client_sa.post(
            "/v1/chat/threads/direct", {"targetUserId": self.teacher_a.id}, format="json",
        )
        self.assertEqual(dm_s.status_code, 200)
        self.assertEqual(dm_s.json()["data"]["id"], dm_id)

        # Unrelated teacher/student cannot access that DM
        self.assertEqual(client_tb.get(f"/v1/chat/threads/{dm_id}/messages").status_code, 403)
        self.assertEqual(client_sb.get(f"/v1/chat/threads/{dm_id}/messages").status_code, 403)

        # Admin has oversight access to both group and direct threads
        client_admin = _client_for(self.admin)
        self.assertEqual(client_admin.get(f"/v1/chat/threads/{group_a_thread_id}/messages").status_code, 200)
        self.assertEqual(client_admin.get(f"/v1/chat/threads/{dm_id}/messages").status_code, 200)

        # Unknown thread -> 404
        self.assertEqual(client_sa.get("/v1/chat/threads/does-not-exist/messages").status_code, 404)

    def test_unread_counts_mark_read_and_cursor_pagination(self):
        client_ta = _client_for(self.teacher_a)
        client_sa = _client_for(self.student_a)

        group_id = client_ta.get("/v1/chat/threads").json()["data"]["threads"][0]["id"]
        dm_id = client_ta.post(
            "/v1/chat/threads/direct", {"targetUserId": self.student_a.id}, format="json",
        ).json()["data"]["id"]

        # Teacher sends 2 messages in group and 1 in DM
        m1 = client_ta.post(f"/v1/chat/threads/{group_id}/messages", {"kind": "text", "body": "Welcome 1"}, format="json")
        m2 = client_ta.post(f"/v1/chat/threads/{group_id}/messages", {"kind": "text", "body": "Welcome 2"}, format="json")
        m3 = client_ta.post(f"/v1/chat/threads/{dm_id}/messages", {"kind": "text", "body": "Private feedback"}, format="json")
        self.assertEqual(m1.status_code, 201)
        self.assertEqual(m2.status_code, 201)
        self.assertEqual(m3.status_code, 201)

        # Sender has 0 unread
        self.assertEqual(
            client_ta.get("/v1/chat/unread-count").json()["data"],
            {"totalUnread": 0, "groupUnread": 0, "directUnread": 0},
        )

        # Student sees 2 group unread + 1 direct unread = 3 total
        unread_before = client_sa.get("/v1/chat/unread-count").json()["data"]
        self.assertEqual(unread_before, {"totalUnread": 3, "groupUnread": 2, "directUnread": 1})

        # Mark group thread read -> only 1 direct unread remains
        res_read = client_sa.post(f"/v1/chat/threads/{group_id}/read", {}, format="json")
        self.assertEqual(res_read.status_code, 200)
        self.assertEqual(res_read.json()["data"]["unreadCount"], 0)

        unread_after = client_sa.get("/v1/chat/unread-count").json()["data"]
        self.assertEqual(unread_after, {"totalUnread": 1, "groupUnread": 0, "directUnread": 1})

        # Cursor pagination (before & after)
        page1 = client_sa.get(f"/v1/chat/threads/{group_id}/messages?limit=1").json()["data"]
        self.assertEqual(len(page1["messages"]), 1)
        self.assertEqual(page1["messages"][0]["body"], "Welcome 2")
        self.assertTrue(page1["hasMore"])

        page2 = client_sa.get(
            f"/v1/chat/threads/{group_id}/messages?limit=1&before={page1['nextCursor']}",
        ).json()["data"]
        self.assertEqual(len(page2["messages"]), 1)
        self.assertEqual(page2["messages"][0]["body"], "Welcome 1")
        self.assertFalse(page2["hasMore"])

        inc = client_sa.get(
            f"/v1/chat/threads/{group_id}/messages?after={m1.json()['data']['id']}",
        ).json()["data"]
        self.assertEqual([m["body"] for m in inc["messages"]], ["Welcome 2"])

    def test_voice_note_upload_magic_bytes_seek0_limits_and_rbac_streaming(self):
        client_sa = _client_for(self.student_a)
        client_sb = _client_for(self.student_b)
        thread_id = client_sa.get("/v1/chat/threads").json()["data"]["threads"][0]["id"]

        # 1. Disguised HTML payload renamed to .mp3 must be rejected
        fake_mp3 = SimpleUploadedFile("evil.mp3", b"<html><script>alert(1)</script></html>", content_type="audio/mpeg")
        res_fake = client_sa.post(f"/v1/chat/threads/{thread_id}/voice", {"audio": fake_mp3, "durationSec": "5"})
        self.assertEqual(res_fake.status_code, 400)
        self.assertEqual(res_fake.json()["error"]["code"], "INVALID_AUDIO_FORMAT")

        # 2. Duration > 60s must be rejected
        valid_webm_bytes = b"\x1a\x45\xdf\xa3" + b"\x9f\x42\x86\x81\x01" + (b"\x00" * 64)
        too_long = SimpleUploadedFile("note.webm", valid_webm_bytes, content_type="audio/webm")
        res_long = client_sa.post(f"/v1/chat/threads/{thread_id}/voice", {"audio": too_long, "durationSec": "61"})
        self.assertEqual(res_long.status_code, 400)
        self.assertEqual(res_long.json()["error"]["code"], "VOICE_TOO_LONG")

        # 3. File > 5 MB must be rejected (413)
        oversized = SimpleUploadedFile("big.ogg", b"OggS" + (b"\x00" * (5 * 1024 * 1024 + 16)), content_type="audio/ogg")
        res_big = client_sa.post(f"/v1/chat/threads/{thread_id}/voice", {"audio": oversized, "durationSec": "30"})
        self.assertEqual(res_big.status_code, 413)

        # 4. Valid WebM uploads cleanly and preserves leading magic bytes (verifying seek(0))
        good_webm = SimpleUploadedFile("speaking.webm", valid_webm_bytes, content_type="audio/webm")
        res_ok = client_sa.post(
            f"/v1/chat/threads/{thread_id}/voice",
            {"audio": good_webm, "durationSec": "18", "body": "Speaking Part 2"},
        )
        self.assertEqual(res_ok.status_code, 201)
        data = res_ok.json()["data"]
        self.assertEqual(data["kind"], "voice")
        self.assertEqual(data["audioDurationSec"], 18)
        self.assertTrue(data["audioUrl"].endswith("/audio"))

        msg = ChatMessage.objects.get(id=data["id"])
        saved_path = Path(self.tmpdir.name) / msg.audio_key
        self.assertTrue(saved_path.is_file())
        self.assertEqual(saved_path.read_bytes(), valid_webm_bytes)

        # 5. Authenticated member can stream; cross-student gets 403
        stream_ok = client_sa.get(data["audioUrl"])
        self.assertEqual(stream_ok.status_code, 200)
        self.assertEqual(b"".join(stream_ok.streaming_content), valid_webm_bytes)
        self.assertEqual(client_sb.get(data["audioUrl"]).status_code, 403)

    def test_assignment_and_result_card_payloads_and_sanitization(self):
        client_ta = _client_for(self.teacher_a)
        client_sa = _client_for(self.student_a)
        client_tb = _client_for(self.teacher_b)
        thread_id = client_ta.get("/v1/chat/threads").json()["data"]["threads"][0]["id"]

        cohort = Cohort.objects.create(
            id=str(uuid4()),
            teacher=self.teacher_a,
            classroom_id=self.group_a.id,
            name=self.group_a.name,
            invite_code="BW-8811",
        )
        vset = VocabularySet.objects.create(
            id=str(uuid4()),
            title="Academic Collocations",
            created_by=self.teacher_a,
            is_public=True,
        )
        hw = HomeworkAssignment.objects.create(
            id=str(uuid4()),
            cohort=cohort,
            title="Unit 5 Vocab Runner",
            vocabulary_set=vset,
            vocabulary_activity=VocabularyActivityMode.RUNNER,
            deadline=timezone.now() + timedelta(days=3),
        )

        # Shareables & Contacts endpoints obey RBAC
        contacts_ta = client_ta.get("/v1/chat/contacts").json()["data"]["contacts"]
        self.assertEqual([c["id"] for c in contacts_ta], [self.student_a.id])
        contacts_sa = client_sa.get("/v1/chat/contacts").json()["data"]["contacts"]
        self.assertEqual([c["id"] for c in contacts_sa], [self.teacher_a.id])
        shareables_ta = client_ta.get(f"/v1/chat/shareables?threadId={thread_id}").json()["data"]
        self.assertEqual([a["assignmentId"] for a in shareables_ta["assignments"]], [hw.id])

        # Teacher A shares vocab assignment card; unsafe javascript: href is sanitized to runner URL
        res_card = client_ta.post(
            f"/v1/chat/threads/{thread_id}/messages",
            {
                "kind": "assignment_card",
                "body": "Complete before Friday",
                "metadata": {"assignmentId": hw.id, "href": "javascript:alert(1)"},
            },
            format="json",
        )
        self.assertEqual(res_card.status_code, 201)
        meta = res_card.json()["data"]["metadata"]
        self.assertEqual(meta["title"], "Unit 5 Vocab Runner")
        self.assertEqual(meta["href"], f"/vocabulary/runner?assignmentId={hw.id}")

        # Teacher B cannot reference Teacher A's assignment in Teacher B's own thread
        group_b_thread_id = client_tb.get("/v1/chat/threads").json()["data"]["threads"][0]["id"]
        res_leak = client_tb.post(
            f"/v1/chat/threads/{group_b_thread_id}/messages",
            {"kind": "assignment_card", "metadata": {"assignmentId": hw.id}},
            format="json",
        )
        self.assertEqual(res_leak.status_code, 403)

        # Student A shares their completed MockAttempt result card
        now = timezone.now()
        exam = MockExam.objects.create(
            id=str(uuid4()),
            title="IELTS Academic Mock #12",
            type=MockExamType.IELTS_ACADEMIC,
            is_published=True,
            is_demo=False,
            price=0,
            is_free_for_approved=True,
            created_by_id=self.teacher_a.id,
            profile="ielts",
            content_version=1,
            created_at=now,
            updated_at=now,
        )
        attempt = MockAttempt.objects.create(
            id=str(uuid4()),
            student_id=self.student_a.id,
            exam=exam,
            status="completed",
            mode="timed",
            overall_band=7.5,
            started_at=now - timedelta(hours=1),
            finished_at=now,
            anti_cheat_count=0,
        )
        res_result = client_sa.post(
            f"/v1/chat/threads/{thread_id}/messages",
            {"kind": "result_card", "metadata": {"attemptId": attempt.id}},
            format="json",
        )
        self.assertEqual(res_result.status_code, 201)
        rmeta = res_result.json()["data"]["metadata"]
        self.assertEqual(rmeta["title"], "IELTS Academic Mock #12")
        self.assertEqual(rmeta["scoreLabel"], "Band 7.5")
        self.assertEqual(rmeta["studentName"], "Student A")
        self.assertEqual(rmeta["href"], f"/mock/attempt/{attempt.id}")

        # Student B cannot share Student A's attempt
        res_other_result = _client_for(self.student_b).post(
            f"/v1/chat/threads/{group_b_thread_id}/messages",
            {"kind": "result_card", "metadata": {"attemptId": attempt.id}},
            format="json",
        )
        self.assertEqual(res_other_result.status_code, 403)

    def test_telegram_forward_rbac_escaping_and_idempotency(self):
        client_ta = _client_for(self.teacher_a)
        client_tb = _client_for(self.teacher_b)
        client_sa = _client_for(self.student_a)

        group_thread_id = client_ta.get("/v1/chat/threads").json()["data"]["threads"][0]["id"]
        dm_thread_id = client_ta.post(
            "/v1/chat/threads/direct", {"targetUserId": self.student_a.id}, format="json",
        ).json()["data"]["id"]

        msg_group = client_ta.post(
            f"/v1/chat/threads/{group_thread_id}/messages",
            {"kind": "text", "body": "Reminder: essay >= 250 words & <no plagiarism>!"},
            format="json",
        ).json()["data"]
        msg_dm = client_ta.post(
            f"/v1/chat/threads/{dm_thread_id}/messages",
            {"kind": "text", "body": "Private note"},
            format="json",
        ).json()["data"]

        # Student -> 403
        self.assertEqual(client_sa.post(f"/v1/chat/messages/{msg_group['id']}/forward-telegram").status_code, 403)
        # Cross-teacher -> 403
        self.assertEqual(client_tb.post(f"/v1/chat/messages/{msg_group['id']}/forward-telegram").status_code, 403)
        # DM message -> 400
        self.assertEqual(client_ta.post(f"/v1/chat/messages/{msg_dm['id']}/forward-telegram").status_code, 400)
        # Group without Telegram binding -> 409
        self.assertEqual(client_ta.post(f"/v1/chat/messages/{msg_group['id']}/forward-telegram").status_code, 409)

        # Bind Telegram classroom
        TelegramClassroomBinding.objects.create(
            group=self.group_a,
            chat_id="-1001234567890",
            chat_title="IELTS Band 8 TG",
            bound_by_id=self.teacher_a.id,
            verified_telegram_id="12345678",
            is_active=True,
            bot_can_post=True,
            verified_at=timezone.now(),
        )

        # First forward succeeds and HTML-escapes body
        fwd1 = client_ta.post(f"/v1/chat/messages/{msg_group['id']}/forward-telegram")
        self.assertEqual(fwd1.status_code, 200)
        d1 = fwd1.json()["data"]
        self.assertTrue(d1["forwarded"])
        self.assertFalse(d1["alreadyForwarded"])
        self.assertEqual(d1["chatTitle"], "IELTS Band 8 TG")

        outbox_rows = list(TelegramOutbox.objects.filter(group_id=self.group_a.id))
        self.assertEqual(len(outbox_rows), 1)
        self.assertIn("&lt;no plagiarism&gt;", outbox_rows[0].text)
        self.assertIn("&amp;", outbox_rows[0].text)
        self.assertNotIn("<no plagiarism>", outbox_rows[0].text)

        # Second forward is idempotent (no duplicate outbox row)
        fwd2 = client_ta.post(f"/v1/chat/messages/{msg_group['id']}/forward-telegram")
        self.assertEqual(fwd2.status_code, 200)
        d2 = fwd2.json()["data"]
        self.assertTrue(d2["forwarded"])
        self.assertTrue(d2["alreadyForwarded"])
        self.assertEqual(d2["outboxId"], d1["outboxId"])
        self.assertEqual(TelegramOutbox.objects.filter(group_id=self.group_a.id).count(), 1)

    def test_dm_shareables_never_leak_other_teachers_assignments_and_formats_sat_scores(self):
        # Student A is also enrolled in Teacher B's group B
        _enroll(self.group_b, self.student_a)

        cohort_a = Cohort.objects.create(
            id=str(uuid4()),
            teacher=self.teacher_a,
            classroom_id=self.group_a.id,
            name="Cohort A",
            invite_code="BW-A101",
        )
        cohort_b = Cohort.objects.create(
            id=str(uuid4()),
            teacher=self.teacher_b,
            classroom_id=self.group_b.id,
            name="Cohort B",
            invite_code="BW-B202",
        )
        hw_a = HomeworkAssignment.objects.create(
            id=str(uuid4()),
            cohort=cohort_a,
            title="Teacher A Homework",
            deadline=timezone.now() + timedelta(days=2),
        )
        hw_b = HomeworkAssignment.objects.create(
            id=str(uuid4()),
            cohort=cohort_b,
            title="Teacher B Private Homework",
            deadline=timezone.now() + timedelta(days=2),
        )

        client_ta = _client_for(self.teacher_a)
        dm_id = client_ta.post(
            "/v1/chat/threads/direct", {"targetUserId": self.student_a.id}, format="json",
        ).json()["data"]["id"]

        # Create a completed Digital SAT attempt for Student A
        now = timezone.now()
        sat_exam = MockExam.objects.create(
            id=str(uuid4()),
            title="Digital SAT Practice #1",
            type=MockExamType.SAT,
            is_published=True,
            is_demo=False,
            price=0,
            is_free_for_approved=True,
            created_by_id=self.teacher_a.id,
            profile="sat",
            content_version=1,
            created_at=now,
            updated_at=now,
        )
        sat_attempt = MockAttempt.objects.create(
            id=str(uuid4()),
            student_id=self.student_a.id,
            exam=sat_exam,
            status="completed",
            mode="timed",
            overall_band=None,
            overall_score=1420.0,
            started_at=now - timedelta(hours=2),
            finished_at=now,
            anti_cheat_count=0,
        )

        shareables = client_ta.get(f"/v1/chat/shareables?threadId={dm_id}").json()["data"]
        assignment_ids = [a["assignmentId"] for a in shareables["assignments"]]
        self.assertIn(hw_a.id, assignment_ids)
        self.assertNotIn(hw_b.id, assignment_ids)

        sat_items = [r for r in shareables["results"] if r["attemptId"] == sat_attempt.id]
        self.assertEqual(len(sat_items), 1)
        self.assertEqual(sat_items[0]["scoreLabel"], "1420 / 1600")

        res_sat_card = client_ta.post(
            f"/v1/chat/threads/{dm_id}/messages",
            {"kind": "result_card", "metadata": {"attemptId": sat_attempt.id}},
            format="json",
        )
        self.assertEqual(res_sat_card.status_code, 201)
        self.assertEqual(res_sat_card.json()["data"]["metadata"]["scoreLabel"], "1420 / 1600")

    def test_battle_create_rejects_invalid_question_count_with_400(self):
        client_ta = _client_for(self.teacher_a)
        for bad_count in ("abc", 0, -5, 99):
            res = client_ta.post(
                "/v1/vocabulary/battle/create",
                {"setId": "set-1", "questionCount": bad_count},
                format="json",
            )
            self.assertEqual(res.status_code, 400)
            self.assertEqual(res.json()["error"]["code"], "VALIDATION_ERROR")

    def test_legacy_jwt_user_send_messages_and_accurate_group_member_count(self):
        """Regression test: real JWT auth yields LegacyUser (dataclass, not ORM User).
        super_admin, teacher, and student must send messages to Group & DM threads without 500,
        and active groups must report accurate memberCount (never 0 members).
        """
        from common.auth.authentication import LegacyUser

        def _legacy_client(user: User) -> APIClient:
            client = APIClient()
            legacy = LegacyUser(
                id=user.id,
                name=user.name,
                phone=user.phone or "",
                role=user.role,
                is_active=user.is_active,
            )
            client.force_authenticate(legacy)
            return client

        super_admin = _make_user("super_admin", "Super Admin")
        # Create an active group with no teacher and no students yet (reproduces "IELTS 0 members")
        unassigned_group = Group.objects.create(
            id=str(uuid4()),
            name="IELTS",
            teacher=None,
            created_at=timezone.now(),
        )

        client_sa = _legacy_client(super_admin)
        client_t = _legacy_client(self.teacher_a)
        client_st = _legacy_client(self.student_a)

        # 1. Super Admin lists threads: IELTS group has joined super_admin -> memberCount >= 1 (never 0)
        sa_threads = client_sa.get("/v1/chat/threads?type=group").json()["data"]["threads"]
        by_group = {t["groupId"]: t for t in sa_threads}
        self.assertIn(unassigned_group.id, by_group)
        self.assertGreaterEqual(by_group[unassigned_group.id]["memberCount"], 1)
        # Group A has teacher_a + student_a + joined super_admin = 3 members
        self.assertEqual(by_group[self.group_a.id]["memberCount"], 3)

        ielts_thread_id = by_group[unassigned_group.id]["id"]
        group_a_thread_id = by_group[self.group_a.id]["id"]

        # 2. super_admin sends message to IELTS group (both `body` and `text` payload aliases)
        res_sa_group = client_sa.post(
            f"/v1/chat/threads/{ielts_thread_id}/messages",
            {"kind": "text", "body": "Hello IELTS group from super_admin"},
            format="json",
        )
        self.assertEqual(res_sa_group.status_code, 201, res_sa_group.content)
        self.assertEqual(res_sa_group.json()["data"]["senderName"], "Super Admin")
        self.assertEqual(res_sa_group.json()["data"]["senderRole"], "super_admin")

        res_sa_text_alias = client_sa.post(
            f"/v1/chat/threads/{group_a_thread_id}/messages",
            {"text": "Hello via text alias"},
            format="json",
        )
        self.assertEqual(res_sa_text_alias.status_code, 201, res_sa_text_alias.content)
        self.assertEqual(res_sa_text_alias.json()["data"]["body"], "Hello via text alias")

        # 3. teacher and student (via LegacyUser) send messages in Group A and in a DM thread
        res_t_group = client_t.post(
            f"/v1/chat/threads/{group_a_thread_id}/messages",
            {"kind": "text", "body": "Teacher message"},
            format="json",
        )
        self.assertEqual(res_t_group.status_code, 201, res_t_group.content)
        self.assertEqual(res_t_group.json()["data"]["senderName"], "Teacher A")

        res_st_group = client_st.post(
            f"/v1/chat/threads/{group_a_thread_id}/messages",
            {"kind": "text", "body": "Student message"},
            format="json",
        )
        self.assertEqual(res_st_group.status_code, 201, res_st_group.content)
        self.assertEqual(res_st_group.json()["data"]["senderName"], "Student A")

        # DM thread opened by super_admin -> teacher_a, both reply via LegacyUser
        dm_res = client_sa.post(
            "/v1/chat/threads/direct",
            {"targetUserId": self.teacher_a.id},
            format="json",
        )
        self.assertEqual(dm_res.status_code, 200)
        dm_id = dm_res.json()["data"]["id"]
        self.assertEqual(dm_res.json()["data"]["memberCount"], 2)

        res_dm_sa = client_sa.post(
            f"/v1/chat/threads/{dm_id}/messages",
            {"kind": "text", "body": "DM from super_admin"},
            format="json",
        )
        self.assertEqual(res_dm_sa.status_code, 201, res_dm_sa.content)

        res_dm_t = client_t.post(
            f"/v1/chat/threads/{dm_id}/messages",
            {"kind": "text", "body": "DM reply from teacher"},
            format="json",
        )
        self.assertEqual(res_dm_t.status_code, 201, res_dm_t.content)

        # Voice note upload via LegacyUser also succeeds without ValueError
        valid_webm = b"\x1a\x45\xdf\xa3" + b"\x9f\x42\x86\x81\x01" + (b"\x00" * 64)
        voice_file = SimpleUploadedFile("legacy.webm", valid_webm, content_type="audio/webm")
        res_voice = client_sa.post(
            f"/v1/chat/threads/{ielts_thread_id}/voice",
            {"audio": voice_file, "durationSec": "8"},
        )
        self.assertEqual(res_voice.status_code, 201, res_voice.content)
        self.assertEqual(res_voice.json()["data"]["senderName"], "Super Admin")

    def test_delete_message_permissions_and_thread_preview_updates(self):
        """Owner can delete own message, group teacher/admin can moderate, strangers & unauthorized users get 403."""
        student_a2 = _make_user("student", "Student A2")
        _enroll(self.group_a, student_a2)

        client_t_a = _client_for(self.teacher_a)
        client_t_b = _client_for(self.teacher_b)
        client_s_a = _client_for(self.student_a)
        client_s_a2 = _client_for(student_a2)
        client_s_b = _client_for(self.student_b)
        client_admin = _client_for(self.admin)
        client_parent = _client_for(self.parent)

        # Ensure group A thread exists
        group_a_thread_id = client_t_a.get("/v1/chat/threads").json()["data"]["threads"][0]["id"]

        # Seed three messages in Group A: m1 (teacher), m2 (student_a), m3 (student_a2)
        m1 = client_t_a.post(
            f"/v1/chat/threads/{group_a_thread_id}/messages",
            {"kind": "text", "body": "Welcome to IELTS Band 8"},
            format="json",
        ).json()["data"]
        m2 = client_s_a.post(
            f"/v1/chat/threads/{group_a_thread_id}/messages",
            {"kind": "text", "body": "My essay draft question"},
            format="json",
        ).json()["data"]
        m3 = client_s_a2.post(
            f"/v1/chat/threads/{group_a_thread_id}/messages",
            {"kind": "text", "body": "Off-topic spam message"},
            format="json",
        ).json()["data"]

        # Verify canDelete flags for student_a vs teacher_a
        msgs_for_student = client_s_a.get(f"/v1/chat/threads/{group_a_thread_id}/messages").json()["data"]["messages"]
        by_id_student = {m["id"]: m for m in msgs_for_student}
        self.assertFalse(by_id_student[m1["id"]]["canDelete"])
        self.assertTrue(by_id_student[m2["id"]]["canDelete"])
        self.assertFalse(by_id_student[m3["id"]]["canDelete"])

        msgs_for_teacher = client_t_a.get(f"/v1/chat/threads/{group_a_thread_id}/messages").json()["data"]["messages"]
        self.assertTrue(all(m["canDelete"] for m in msgs_for_teacher))

        # 1. Strangers and unauthorized actors receive 403
        self.assertEqual(client_s_b.delete(f"/v1/chat/messages/{m2['id']}").status_code, 403)
        self.assertEqual(client_t_b.delete(f"/v1/chat/messages/{m2['id']}").status_code, 403)
        self.assertEqual(client_parent.delete(f"/v1/chat/messages/{m2['id']}").status_code, 403)
        # Peer student in the same group cannot delete another student's or teacher's message
        self.assertEqual(client_s_a.delete(f"/v1/chat/messages/{m3['id']}").status_code, 403)
        self.assertEqual(client_s_a.delete(f"/v1/chat/messages/{m1['id']}").status_code, 403)

        # 2. Group teacher moderates (deletes) student_a2's latest message -> preview falls back to m2
        del_mod = client_t_a.delete(f"/v1/chat/messages/{m3['id']}")
        self.assertEqual(del_mod.status_code, 200, del_mod.content)
        mod_data = del_mod.json()["data"]
        self.assertTrue(mod_data["deleted"])
        self.assertEqual(mod_data["messageId"], m3["id"])
        self.assertEqual(mod_data["lastMessage"]["id"], m2["id"])
        self.assertEqual(mod_data["lastMessage"]["preview"], "My essay draft question")

        # Double delete returns 404
        self.assertEqual(client_t_a.delete(f"/v1/chat/messages/{m3['id']}").status_code, 404)

        # 3. Owner (student_a) deletes own message via /v1/messages/<id> alias -> preview falls back to m1
        del_own = client_s_a.delete(f"/v1/messages/{m2['id']}")
        self.assertEqual(del_own.status_code, 200, del_own.content)
        own_data = del_own.json()["data"]
        self.assertTrue(own_data["deleted"])
        self.assertEqual(own_data["lastMessage"]["id"], m1["id"])
        self.assertEqual(own_data["lastMessage"]["preview"], "Welcome to IELTS Band 8")

        # 4. Admin moderates remaining message -> thread preview & lastMessageAt cleanly reset to None
        del_admin = client_admin.delete(f"/v1/chat/messages/{m1['id']}")
        self.assertEqual(del_admin.status_code, 200, del_admin.content)
        admin_data = del_admin.json()["data"]
        self.assertIsNone(admin_data["lastMessage"])
        self.assertIsNone(admin_data["lastMessageAt"])

        # Thread list and messages render cleanly with 0 remaining messages
        threads_after = client_t_a.get("/v1/chat/threads").json()["data"]["threads"]
        self.assertIsNone(threads_after[0]["lastMessage"])
        self.assertIsNone(threads_after[0]["lastMessageAt"])
        msgs_after = client_t_a.get(f"/v1/chat/threads/{group_a_thread_id}/messages").json()["data"]["messages"]
        self.assertEqual(msgs_after, [])

    def test_delete_message_in_direct_thread_owner_only(self):
        """In a DM thread, sender can delete own message; peer teacher cannot delete student's DM message."""
        client_t_a = _client_for(self.teacher_a)
        client_s_a = _client_for(self.student_a)
        client_s_b = _client_for(self.student_b)

        dm_id = client_t_a.post(
            "/v1/chat/threads/direct",
            {"targetUserId": self.student_a.id},
            format="json",
        ).json()["data"]["id"]

        msg_s = client_s_a.post(
            f"/v1/chat/threads/{dm_id}/messages",
            {"kind": "text", "body": "Private student note"},
            format="json",
        ).json()["data"]

        # Stranger gets 403
        self.assertEqual(client_s_b.delete(f"/v1/chat/messages/{msg_s['id']}").status_code, 403)
        # Teacher is not a group moderator in a 1-on-1 DM, so cannot delete student's message
        self.assertEqual(client_t_a.delete(f"/v1/chat/messages/{msg_s['id']}").status_code, 403)
        # Student (sender) deletes their own DM message cleanly
        res = client_s_a.delete(f"/v1/chat/messages/{msg_s['id']}")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertIsNone(res.json()["data"]["lastMessage"])

