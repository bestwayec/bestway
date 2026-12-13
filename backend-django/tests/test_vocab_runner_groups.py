"""Phase 4 backend tests: Set-based Subway Vocab Runner, Group Assignments, RBAC & Exam Vocab."""
from datetime import timedelta
from uuid import uuid4

from django.core.cache import cache
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core import runner_game_service as runner_svc
from apps.core.models import (
    ClassroomEnrollment,
    HomeworkAssignment,
    HomeworkSubmission,
    RunnerGameSession,
    UserWeakWord,
    VocabularyActivityMode,
    VocabularyExamTrack,
    VocabularySet,
    VocabularyWord,
)
from apps.legacy_schema.models import Group, StudentProfile, User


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


class VocabRunnerGroupsAndExamTests(TestCase):
    def setUp(self):
        cache.clear()
        self.teacher_a = _make_user("teacher", "Teacher A")
        self.teacher_b = _make_user("teacher", "Teacher B")
        self.student_a = _make_user("student", "Student A")
        self.student_b = _make_user("student", "Student B")

        self.group_a1 = _make_group(self.teacher_a, "IELTS Morning A1")
        self.group_a2 = _make_group(self.teacher_a, "IELTS Evening A2")
        self.group_b1 = _make_group(self.teacher_b, "SAT Group B1")

        _enroll(self.group_a1, self.student_a)
        _enroll(self.group_b1, self.student_b)

        self.ielts_set = VocabularySet.objects.create(
            id=str(uuid4()),
            title="IELTS Academic Band 8",
            level="IELTS",
            exam_track=VocabularyExamTrack.IELTS,
            created_by=self.teacher_a,
            is_public=True,
        )
        self.words = [
            VocabularyWord.objects.create(
                set=self.ielts_set,
                english="mitigate",
                uzbek="yumshatmoq — make less severe",
                context_sentence="Policy reforms can mitigate climate risks.",
                synonyms=["alleviate", "lessen"],
                pronunciation="/ˈmɪt.ɪ.ɡeɪt/",
                audio_url="https://cdn.example.com/audio/mitigate.mp3",
            ),
            VocabularyWord.objects.create(
                set=self.ielts_set,
                english="sustainable",
                uzbek="barqaror",
                context_sentence="Solar power is a sustainable energy source.",
                synonyms=["viable"],
                pronunciation="/səˈsteɪ.nə.bəl/",
            ),
            VocabularyWord.objects.create(
                set=self.ielts_set,
                english="ubiquitous",
                uzbek="hamma joyda mavjud",
                context_sentence="Smartphones are ubiquitous in modern classrooms.",
                synonyms=["omnipresent"],
            ),
            VocabularyWord.objects.create(
                set=self.ielts_set,
                english="resilient",
                uzbek="chidamli",
                context_sentence="A resilient economy recovers rapidly from shocks.",
                synonyms=["tough"],
            ),
        ]

        self.sat_set = VocabularySet.objects.create(
            id=str(uuid4()),
            title="Digital SAT Precision Words",
            level="SAT",
            exam_track=VocabularyExamTrack.SAT,
            created_by=self.teacher_b,
            is_public=True,
        )
        VocabularyWord.objects.create(
            set=self.sat_set,
            english="corroborate",
            uzbek="tasdiqlamoq",
            context_sentence="Archival records corroborate the researcher's claim.",
            synonyms=["confirm"],
        )
        VocabularyWord.objects.create(
            set=self.sat_set,
            english="pragmatic",
            uzbek="amaliy",
            context_sentence="The committee took a pragmatic approach to budgeting.",
            synonyms=["practical"],
        )
        VocabularyWord.objects.create(
            set=self.sat_set,
            english="ambivalent",
            uzbek="ikkilangan",
            context_sentence="Voters remained ambivalent about the proposal.",
            synonyms=["uncertain"],
        )

    def _age_session(self, session_id: str, seconds: int = 30) -> None:
        key = runner_svc._session_key(session_id)
        sess = cache.get(key)
        self.assertIsNotNone(sess)
        sess["startedAt"] -= seconds
        cache.set(key, sess, runner_svc.RUNNER_SESSION_TTL)

    def test_rich_set_runner_questions_and_anti_spoiler_invariant(self):
        client = APIClient()
        client.force_authenticate(self.student_a)
        res = client.get(f"/v1/games/runner/questions?setId={self.ielts_set.id}&limit=10&session=1")
        self.assertEqual(res.status_code, 200)
        payload = res.json()["data"]
        self.assertTrue(payload["sessionId"])
        self.assertEqual(payload["meta"]["setId"], self.ielts_set.id)
        self.assertEqual(payload["meta"]["sourceMode"], "set")
        questions = payload["questions"]
        self.assertEqual(len(questions), 4)

        q_types = set()
        for q in questions:
            q_types.add(q["questionType"])
            self.assertEqual(len(q["options"]), 3)
            self.assertIn(q["correct"], q["options"])
            self.assertNotIn("—", q["correct"])
            # Critical anti-spoiler: fill_blank must never ship speak / audioUrl / pronunciation
            if q["questionType"] == "fill_blank":
                self.assertIsNone(q.get("speak"))
                self.assertIsNone(q.get("audioUrl"))
                self.assertIsNone(q.get("pronunciation"))
                self.assertIn("_____", q["prompt"])
        # Because the set has synonyms and context sentences, multiple rich question types are produced
        self.assertGreaterEqual(len(q_types), 2)

    def test_exam_track_filtering_on_catalog_and_runner(self):
        client = APIClient()
        client.force_authenticate(self.teacher_a)

        # Create a Multilevel set via API with explicit examTrack
        create_res = client.post("/v1/vocabulary/sets", {
            "title": "Multilevel B2 Core",
            "level": "B2",
            "examTrack": "multilevel",
            "words": [
                {"english": "enhance", "uzbek": "kuchaytirmoq"},
                {"english": "evaluate", "uzbek": "baholamoq"},
                {"english": "sufficient", "uzbek": "yetarli"},
            ],
        }, format="json")
        self.assertEqual(create_res.status_code, 201)
        self.assertEqual(create_res.json()["data"]["examTrack"], "multilevel")

        # Filter catalog by examTrack=ielts vs sat vs multilevel
        ielts_list = client.get("/v1/vocabulary/sets?examTrack=ielts").json()["data"]
        self.assertTrue(all(s["examTrack"] == "ielts" or s["level"] == "IELTS" for s in ielts_list))
        self.assertTrue(any(s["id"] == self.ielts_set.id for s in ielts_list))

        sat_list = client.get("/v1/vocabulary/sets?examTrack=sat").json()["data"]
        self.assertTrue(any(s["id"] == self.sat_set.id for s in sat_list))
        self.assertFalse(any(s["id"] == self.ielts_set.id for s in sat_list))

        # Runner exam track endpoint works for IELTS, Multilevel, and SAT
        for track in ("ielts", "multilevel", "sat"):
            r = client.get(f"/v1/games/runner/questions?track={track}&limit=6&session=1")
            self.assertEqual(r.status_code, 200)
            data = r.json()["data"]
            self.assertEqual(data["meta"]["sourceMode"], "track")
            self.assertEqual(data["meta"]["examTrack"], track)
            self.assertGreaterEqual(len(data["questions"]), 3)

    def test_teacher_multi_group_runner_assignment_and_strict_rbac(self):
        teacher_a_client = APIClient()
        teacher_a_client.force_authenticate(self.teacher_a)
        deadline = (timezone.now() + timedelta(days=4)).isoformat()

        # Teacher A assigns IELTS set in Runner mode to BOTH of Teacher A's groups in one call
        res = teacher_a_client.post("/v1/teacher/vocabulary/assign", {
            "vocabularySetId": self.ielts_set.id,
            "groupIds": [self.group_a1.id, self.group_a2.id],
            "activityMode": VocabularyActivityMode.RUNNER,
            "deadline": deadline,
            "minPassPercent": 75,
        }, format="json")
        self.assertEqual(res.status_code, 201)
        body = res.json()["data"]
        self.assertEqual(body["count"], 2)
        self.assertEqual(body["activityMode"], "runner")

        assignment_a1_id = body["assignments"][0]["id"]
        assignment = HomeworkAssignment.objects.get(id=assignment_a1_id)
        self.assertEqual(assignment.vocabulary_activity, VocabularyActivityMode.RUNNER)

        # Cross-teacher RBAC: Teacher A CANNOT assign to Teacher B's group (403)
        cross_group = teacher_a_client.post("/v1/teacher/vocabulary/assign", {
            "vocabularySetId": self.ielts_set.id,
            "groupIds": [self.group_b1.id],
            "activityMode": "runner",
            "deadline": deadline,
        }, format="json")
        self.assertIn(cross_group.status_code, (403, 404))

        # Cross-teacher RBAC: Teacher B CANNOT assign Teacher A's set (403)
        teacher_b_client = APIClient()
        teacher_b_client.force_authenticate(self.teacher_b)
        cross_set = teacher_b_client.post("/v1/teacher/vocabulary/assign", {
            "vocabularySetId": self.ielts_set.id,
            "groupIds": [self.group_b1.id],
            "activityMode": "runner",
            "deadline": deadline,
        }, format="json")
        self.assertIn(cross_set.status_code, (403, 404))

        # Student RBAC: Student B (not in group_a1) CANNOT start or view leaderboard for assignment_a1
        student_b_client = APIClient()
        student_b_client.force_authenticate(self.student_b)
        forbidden_start = student_b_client.get(
            f"/v1/games/runner/questions?assignmentId={assignment_a1_id}&session=1",
        )
        self.assertEqual(forbidden_start.status_code, 403)

        forbidden_lb = student_b_client.get(
            f"/v1/games/runner/leaderboard?assignmentId={assignment_a1_id}",
        )
        self.assertEqual(forbidden_lb.status_code, 403)

    def test_student_runner_assignment_completion_analytics_and_missed_word_retry(self):
        teacher_client = APIClient()
        teacher_client.force_authenticate(self.teacher_a)
        deadline = (timezone.now() + timedelta(days=5)).isoformat()

        assign_res = teacher_client.post(f"/v1/teacher/workspace/groups/{self.group_a1.id}/homework", {
            "type": "vocabulary",
            "vocabularySetId": self.ielts_set.id,
            "vocabularyActivity": "runner",
            "title": "IELTS Runner Sprint",
            "deadline": deadline,
            "minPassPercent": 70,
        }, format="json")
        self.assertEqual(assign_res.status_code, 201)
        assignment_id = assign_res.json()["data"]["id"]

        # Student A sees the assignment with runner mode & direct Runner href
        student_client = APIClient()
        student_client.force_authenticate(self.student_a)
        hw_list = student_client.get("/v1/student/homework").json()["data"]
        vocab_hw = next(item for item in hw_list if item["id"] == assignment_id)
        self.assertEqual(vocab_hw["vocabularyActivity"], "runner")
        self.assertEqual(vocab_hw["href"], f"/vocabulary/runner?assignmentId={assignment_id}")

        # Student A starts an assignment-scoped Runner session
        q_res = student_client.get(f"/v1/games/runner/questions?assignmentId={assignment_id}&session=1")
        self.assertEqual(q_res.status_code, 200)
        q_data = q_res.json()["data"]
        sid = q_data["sessionId"]
        questions = q_data["questions"]
        self.assertEqual(len(questions), 4)
        self.assertEqual(q_data["meta"]["assignmentId"], assignment_id)

        # Simulate realistic play time & submit 3 correct + 1 wrong (75% accuracy >= 70% pass!)
        self._age_session(sid, seconds=25)
        missed_q = questions[-1]
        wrong_opt = next(o for o in missed_q["options"] if o != missed_q["correct"])
        answers = [
            {"questionId": q["id"], "chosen": q["correct"]} for q in questions[:-1]
        ] + [{"questionId": missed_q["id"], "chosen": wrong_opt}]

        sub_res = student_client.post("/v1/games/runner/submit-score", {
            "sessionId": sid,
            "answers": answers,
            "distance_meters": 320,
        }, format="json")
        self.assertEqual(sub_res.status_code, 200)
        sub_data = sub_res.json()["data"]
        self.assertEqual(sub_data["correct_count"], 3)
        self.assertEqual(sub_data["accuracy_percent"], 75.0)
        self.assertEqual(sub_data["best_streak"], 3)
        self.assertTrue(sub_data["assignmentCompleted"])
        self.assertTrue(sub_data["assignmentPassed"])
        self.assertEqual(len(sub_data["missedWords"]), 1)
        self.assertTrue(sub_data["runnerSessionId"])

        # Persisted RunnerGameSession & HomeworkSubmission
        rs = RunnerGameSession.objects.get(id=sub_data["runnerSessionId"])
        self.assertEqual(rs.vocabulary_set_id, self.ielts_set.id)
        self.assertEqual(rs.assignment_id, assignment_id)
        self.assertEqual(rs.best_streak, 3)

        hw_sub = HomeworkSubmission.objects.get(assignment_id=assignment_id, student_id=self.student_a.id)
        self.assertEqual(hw_sub.source, "vocabulary_runner")
        self.assertEqual(hw_sub.score_percent, 75)
        self.assertTrue(hw_sub.is_passed)

        # Missed word automatically added to Student A's UserWeakWord bank
        self.assertTrue(UserWeakWord.objects.filter(student_id=self.student_a.id, word_id=missed_q["wordId"]).exists())

        # Student A launches one-click "Retry Missed Words" run
        retry_res = student_client.get(
            f"/v1/games/runner/questions?mode=missed&wordIds={missed_q['wordId']}&session=1",
        )
        self.assertEqual(retry_res.status_code, 200)
        retry_qs = retry_res.json()["data"]["questions"]
        self.assertEqual(len(retry_qs), 1)
        self.assertEqual(retry_qs[0]["wordId"], missed_q["wordId"])

        # Teacher A inspects VocabularyGroupReport (/v1/vocabulary/sets/<id>/report)
        set_report = teacher_client.get(f"/v1/vocabulary/sets/{self.ielts_set.id}/report").json()["data"]
        self.assertEqual(set_report["runnerSummary"]["totalRuns"], 1)
        self.assertEqual(set_report["runnerSummary"]["uniquePlayers"], 1)
        self.assertEqual(set_report["runnerRoster"][0]["studentId"], self.student_a.id)
        self.assertEqual(set_report["runnerRoster"][0]["accuracyPercent"], 75.0)
        self.assertGreaterEqual(len(set_report["hardestWords"]), 1)

        # Teacher A inspects Classroom vocabulary assignment results & leaderboard
        assign_report = teacher_client.get(
            f"/v1/groups/{self.group_a1.id}/assignments/{assignment_id}/vocabulary-results",
        ).json()["data"]
        self.assertEqual(assign_report["activityMode"], "runner")
        self.assertEqual(assign_report["completedCount"], 1)
        self.assertEqual(assign_report["students"][0]["completedVia"], "runner")
        self.assertEqual(assign_report["leaderboard"][0]["studentId"], self.student_a.id)
        self.assertGreaterEqual(len(assign_report["missedWords"]), 1)

        # Teacher A inspects workspace homework results
        ws_report = teacher_client.get(
            f"/v1/teacher/workspace/homework/vocabulary/{assignment_id}/results",
        ).json()["data"]
        self.assertEqual(ws_report["assignment"]["vocabularyActivity"], "runner")
        self.assertEqual(ws_report["students"][0]["runnerStats"]["bestStreak"], 3)
        self.assertGreaterEqual(len(ws_report["missedWords"]), 1)

        # Group/Assignment Runner leaderboard returns Student A
        lb_res = student_client.get(f"/v1/games/runner/leaderboard?assignmentId={assignment_id}")
        self.assertEqual(lb_res.status_code, 200)
        self.assertEqual(lb_res.json()["data"][0]["studentId"], self.student_a.id)

    def test_click_to_vocab_saved_words_launch_in_runner_and_srs(self):
        student_client = APIClient()
        student_client.force_authenticate(self.student_b)

        # Student B clicks and saves 2 words during a Mock Exam
        r1 = student_client.post("/v1/vocabulary/user-words/add", {
            "english": "ephemeral",
            "uzbek": "vaqtinchalik, o'tkinchi",
            "contextSentence": "Social media trends are often ephemeral.",
        }, format="json")
        self.assertEqual(r1.status_code, 201)
        r2 = student_client.post("/v1/vocabulary/user-words/add", {
            "english": "scrutinize",
            "uzbek": "sinchiklab tekshirmoq",
            "contextSentence": "Auditors scrutinize financial statements every year.",
        }, format="json")
        self.assertEqual(r2.status_code, 201)

        # SRS stats show saved words ready for SRS & Runner
        stats = student_client.get("/v1/vocabulary/srs/stats").json()["data"]
        self.assertEqual(stats["totalWeakWords"], 2)
        self.assertTrue(stats["canPlayRunner"])
        self.assertTrue(stats["personalSetId"])

        # Launch Subway Vocab Runner directly on saved/missed words
        runner_res = student_client.get("/v1/games/runner/questions?mode=missed&session=1")
        self.assertEqual(runner_res.status_code, 200)
        runner_data = runner_res.json()["data"]
        self.assertTrue(runner_data["sessionId"])
        self.assertEqual(runner_data["meta"]["sourceMode"], "missed")
        self.assertEqual(len(runner_data["questions"]), 2)
        for q in runner_data["questions"]:
            self.assertEqual(len(q["options"]), 3)
            self.assertIn(q["correct"], q["options"])
