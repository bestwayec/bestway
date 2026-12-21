"""Targeted backend regression tests for SM-2 SRS scheduling, weak-word ordering, daily stats, and zero N+1 queries."""
from __future__ import annotations

from datetime import timedelta
from uuid import uuid4

from django.db import connection
from django.test import SimpleTestCase, TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core import vocabulary_review as srs
from apps.core.models import (
    ClassroomEnrollment,
    UserWeakWord,
    VocabularyExamTrack,
    VocabularyReviewEvent,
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
        phone=f"+99891{abs(hash(uid)) % 10_000_000:07d}",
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
            link_code=f"SM{uid[:6].upper()}",
            current_points=0,
            game_qualified=False,
            created_at=now,
        )
    user.is_authenticated = True
    return user


class Sm2SchedulingUnitTests(SimpleTestCase):
    def test_sm2_strict_monotonicity_across_ratings_for_new_and_mature_cards(self):
        # Brand new card (streak=0, interval=0, ef=2.5)
        new_outcomes = {
            r: srs.compute_sm2(interval_days=0, ease_factor=2.5, correct_streak=0, lapses=0, rating=r)
            for r in srs.VALID_RATINGS
        }
        self.assertLess(new_outcomes["again"].delay, new_outcomes["hard"].delay)
        self.assertLess(new_outcomes["hard"].delay, new_outcomes["good"].delay)
        self.assertLess(new_outcomes["good"].delay, new_outcomes["easy"].delay)
        self.assertEqual(new_outcomes["again"].lapses, 1)
        self.assertEqual(new_outcomes["again"].correct_streak, 0)
        self.assertEqual(new_outcomes["again"].mastery_state, "learning")
        self.assertEqual(new_outcomes["good"].interval_days, 1)
        self.assertEqual(new_outcomes["easy"].interval_days, 4)

        # Mature card (streak=2, interval=6, ef=2.5)
        mature_outcomes = {
            r: srs.compute_sm2(interval_days=6, ease_factor=2.5, correct_streak=2, lapses=0, rating=r)
            for r in srs.VALID_RATINGS
        }
        self.assertLess(mature_outcomes["again"].delay, mature_outcomes["hard"].delay)
        self.assertLess(mature_outcomes["hard"].delay, mature_outcomes["good"].delay)
        self.assertLess(mature_outcomes["good"].delay, mature_outcomes["easy"].delay)
        self.assertGreater(mature_outcomes["easy"].ease_factor, mature_outcomes["good"].ease_factor)
        self.assertLess(mature_outcomes["hard"].ease_factor, mature_outcomes["good"].ease_factor)
        self.assertLess(mature_outcomes["again"].ease_factor, mature_outcomes["hard"].ease_factor)
        # 3rd consecutive good (interval >= 14) transitions to mastered
        self.assertTrue(mature_outcomes["good"].is_mastered)
        self.assertEqual(mature_outcomes["good"].mastery_state, "mastered")

    def test_ease_factor_floor_and_mastery_classification(self):
        ef = 1.35
        res = srs.compute_sm2(interval_days=3, ease_factor=ef, correct_streak=1, lapses=2, rating="again")
        self.assertEqual(res.ease_factor, srs.MIN_EASE_FACTOR)
        self.assertEqual(res.lapses, 3)
        self.assertFalse(res.is_mastered)
        self.assertEqual(res.mastery_state, "learning")
        self.assertEqual(srs.classify_mastery_state(None), "new")


class SrsQueueOrderingStatsAndZeroNPlusOneTests(TestCase):
    def setUp(self):
        self.teacher = _make_user("teacher", "Ms. Teacher")
        self.student = _make_user("student", "Alisher Student")
        self.group = Group.objects.create(
            id=str(uuid4()),
            name="IELTS Band 8",
            teacher=self.teacher,
            created_at=timezone.now(),
        )
        ClassroomEnrollment.objects.create(
            group=self.group,
            student=self.student,
            started_at=timezone.now() - timedelta(days=5),
            ended_at=None,
            source="staff",
        )
        StudentProfile.objects.filter(user_id=self.student.id).update(group_id=self.group.id)

        self.ielts_set = VocabularySet.objects.create(
            id=str(uuid4()),
            title="IELTS Academic Core",
            level="IELTS",
            exam_track=VocabularyExamTrack.IELTS,
            created_by=self.teacher,
            is_public=True,
        )
        self.general_set = VocabularySet.objects.create(
            id=str(uuid4()),
            title="General English Everyday",
            level="B1",
            exam_track=VocabularyExamTrack.GENERAL,
            created_by=self.teacher,
            is_public=True,
        )

        self.client = APIClient()
        self.client.force_authenticate(user=self.student)

    def _create_word(self, vocab_set: VocabularySet, idx: int) -> VocabularyWord:
        return VocabularyWord.objects.create(
            id=str(uuid4()),
            set=vocab_set,
            english=f"word{idx}",
            uzbek=f"tarjima{idx}",
            definition=f"Definition for word{idx}",
            pronunciation=f"/wɜːd{idx}/",
            part_of_speech="noun",
            context_sentence=f"Using word{idx} in an academic sentence.",
            collocations=[f"strong word{idx}", f"make word{idx}"],
            synonyms=[f"syn{idx}"],
            level=vocab_set.level,
        )

    def test_sm2_review_endpoint_updates_interval_ease_streak_lapses_and_mastery(self):
        word = self._create_word(self.ielts_set, 1)

        # 1st review: good -> interval 1d, review state
        res1 = self.client.post("/v1/vocabulary/srs/review", {"wordId": word.id, "rating": "good"}, format="json")
        self.assertEqual(res1.status_code, 200)
        d1 = res1.data["data"]
        self.assertEqual(d1["intervalDays"], 1)
        self.assertEqual(d1["correctStreak"], 1)
        self.assertEqual(d1["lapses"], 0)
        self.assertEqual(d1["masteryState"], "review")
        self.assertFalse(d1["isMastered"])
        self.assertEqual(d1["word"]["word"], "word1")
        self.assertEqual(d1["word"]["translationUz"], "tarjima1")
        self.assertEqual(d1["word"]["phonetic"], "/wɜːd1/")
        self.assertEqual(d1["word"]["collocations"], ["strong word1", "make word1"])
        self.assertEqual(d1["word"]["track"], "ielts")

        # 2nd review: easy -> interval >= 8d, streak=2, ease increased, mastered!
        res2 = self.client.post("/v1/vocabulary/srs/review", {"wordId": word.id, "rating": "easy"}, format="json")
        self.assertEqual(res2.status_code, 200)
        d2 = res2.data["data"]
        self.assertGreaterEqual(d2["intervalDays"], 8)
        self.assertGreater(d2["easeFactor"], 2.5)
        self.assertTrue(d2["isMastered"])
        self.assertTrue(d2["newlyMastered"])
        self.assertEqual(d2["masteryState"], "mastered")

        # 3rd review: again -> resets streak, increments lapses & mistakes, drops ease
        res3 = self.client.post("/v1/vocabulary/srs/review", {"wordId": word.id, "rating": "again"}, format="json")
        self.assertEqual(res3.status_code, 200)
        d3 = res3.data["data"]
        self.assertEqual(d3["intervalDays"], 0)
        self.assertEqual(d3["correctStreak"], 0)
        self.assertEqual(d3["lapses"], 1)
        self.assertEqual(d3["mistakeCount"], 1)
        self.assertFalse(d3["isMastered"])
        self.assertEqual(d3["masteryState"], "learning")

    def test_weak_word_queue_ordering_and_track_filters(self):
        now = timezone.now()
        w_high_lapse = self._create_word(self.ielts_set, 10)
        w_mid_lapse = self._create_word(self.ielts_set, 11)
        w_general_weak = self._create_word(self.general_set, 12)
        w_mastered = self._create_word(self.ielts_set, 13)

        UserWeakWord.objects.create(
            student=self.student, word=w_high_lapse,
            mistake_count=5, lapses=4, ease_factor=1.6, correct_streak=0, is_mastered=False,
            next_review_at=now - timedelta(hours=1), review_count=6, interval_days=0,
        )
        UserWeakWord.objects.create(
            student=self.student, word=w_mid_lapse,
            mistake_count=2, lapses=1, ease_factor=2.1, correct_streak=0, is_mastered=False,
            next_review_at=now - timedelta(hours=3), review_count=3, interval_days=0,
        )
        UserWeakWord.objects.create(
            student=self.student, word=w_general_weak,
            mistake_count=3, lapses=2, ease_factor=1.9, correct_streak=0, is_mastered=False,
            next_review_at=now + timedelta(hours=5), review_count=4, interval_days=0,
        )
        UserWeakWord.objects.create(
            student=self.student, word=w_mastered,
            mistake_count=0, lapses=0, ease_factor=2.65, correct_streak=4, is_mastered=True,
            next_review_at=now + timedelta(days=20), review_count=4, interval_days=20,
        )

        # Weak words queue orders by lapses desc -> w_high_lapse (4) > w_general_weak (2) > w_mid_lapse (1)
        weak_res = self.client.get("/v1/vocabulary/srs/queue?queue=weak")
        self.assertEqual(weak_res.status_code, 200)
        weak_ids = [item["id"] for item in weak_res.data["data"]["items"]]
        self.assertEqual(weak_ids, [w_high_lapse.id, w_general_weak.id, w_mid_lapse.id])

        # Track filter: general_english returns only w_general_weak
        gen_res = self.client.get("/v1/vocabulary/srs/queue?queue=weak&track=general_english")
        self.assertEqual(gen_res.status_code, 200)
        self.assertEqual([i["id"] for i in gen_res.data["data"]["items"]], [w_general_weak.id])
        self.assertEqual(gen_res.data["data"]["items"][0]["track"], "general_english")

        # Due queue orders most-overdue first (w_mid_lapse -3h before w_high_lapse -1h) and excludes future-due words
        due_res = self.client.get("/v1/vocabulary/srs/queue?queue=due")
        self.assertEqual(due_res.status_code, 200)
        due_ids = [item["id"] for item in due_res.data["data"]["items"]]
        self.assertEqual(due_ids, [w_mid_lapse.id, w_high_lapse.id])

    def test_zero_n_plus_one_queries_for_queue_sets_and_stats(self):
        now = timezone.now()

        def _seed_words(start: int, count: int) -> None:
            for idx in range(start, start + count):
                vset = self.ielts_set if idx % 2 == 0 else self.general_set
                w = self._create_word(vset, idx)
                UserWeakWord.objects.create(
                    student=self.student,
                    word=w,
                    mistake_count=(idx % 4) + 1,
                    lapses=idx % 3,
                    ease_factor=2.1,
                    correct_streak=0,
                    is_mastered=False,
                    next_review_at=now - timedelta(minutes=idx + 1),
                    review_count=2,
                    interval_days=0,
                )

        # Seed small batch (4 words)
        _seed_words(100, 4)
        with CaptureQueriesContext(connection) as q_due_small:
            res = self.client.get("/v1/vocabulary/srs/queue?queue=due&limit=50")
            self.assertEqual(res.status_code, 200)
        with CaptureQueriesContext(connection) as q_weak_small:
            res = self.client.get("/v1/vocabulary/srs/queue?queue=weak&limit=50")
            self.assertEqual(res.status_code, 200)
        with CaptureQueriesContext(connection) as q_sets_small:
            res = self.client.get("/v1/vocabulary/sets")
            self.assertEqual(res.status_code, 200)
        with CaptureQueriesContext(connection) as q_stats_small:
            res = self.client.get("/v1/vocabulary/srs/stats")
            self.assertEqual(res.status_code, 200)

        # Add 16 more words (5x larger dataset) -> query counts must NOT grow (O(1), zero N+1)
        _seed_words(200, 16)
        with CaptureQueriesContext(connection) as q_due_large:
            res = self.client.get("/v1/vocabulary/srs/queue?queue=due&limit=50")
            self.assertEqual(res.status_code, 200)
            self.assertEqual(len(res.data["data"]["items"]), 20)
        with CaptureQueriesContext(connection) as q_weak_large:
            res = self.client.get("/v1/vocabulary/srs/queue?queue=weak&limit=50")
            self.assertEqual(res.status_code, 200)
            self.assertEqual(len(res.data["data"]["items"]), 20)
        with CaptureQueriesContext(connection) as q_sets_large:
            res = self.client.get("/v1/vocabulary/sets")
            self.assertEqual(res.status_code, 200)
        with CaptureQueriesContext(connection) as q_stats_large:
            res = self.client.get("/v1/vocabulary/srs/stats")
            self.assertEqual(res.status_code, 200)

        self.assertLessEqual(len(q_due_large), len(q_due_small))
        self.assertLessEqual(len(q_weak_large), len(q_weak_small))
        self.assertEqual(len(q_sets_large), len(q_sets_small))
        self.assertEqual(len(q_stats_large), len(q_stats_small))

    def test_daily_goal_streak_accuracy_and_mastery_breakdown_in_stats(self):
        now = timezone.now()
        w1 = self._create_word(self.ielts_set, 301)
        w2 = self._create_word(self.ielts_set, 302)

        r1 = UserWeakWord.objects.create(
            student=self.student, word=w1,
            mistake_count=0, lapses=0, ease_factor=2.65, correct_streak=3,
            is_mastered=True, review_count=3, interval_days=15, next_review_at=now + timedelta(days=15),
        )
        r2 = UserWeakWord.objects.create(
            student=self.student, word=w2,
            mistake_count=2, lapses=1, ease_factor=2.1, correct_streak=0,
            is_mastered=False, review_count=2, interval_days=0, next_review_at=now - timedelta(minutes=5),
        )

        # 3-day consecutive review streak (today, yesterday, 2 days ago)
        VocabularyReviewEvent.objects.create(
            review=r1, reviewed_at=now, next_review_at=now + timedelta(days=15),
            correct=True, interval_days=15, mastered=True, rating="good", ease_factor=2.65,
        )
        VocabularyReviewEvent.objects.create(
            review=r2, reviewed_at=now, next_review_at=now + timedelta(minutes=10),
            correct=False, interval_days=0, mastered=False, rating="again", ease_factor=2.1,
        )
        VocabularyReviewEvent.objects.create(
            review=r1, reviewed_at=now - timedelta(days=1), next_review_at=now + timedelta(days=5),
            correct=True, interval_days=6, mastered=False, rating="good", ease_factor=2.5,
        )
        VocabularyReviewEvent.objects.create(
            review=r1, reviewed_at=now - timedelta(days=2), next_review_at=now - timedelta(days=1),
            correct=True, interval_days=1, mastered=False, rating="good", ease_factor=2.5,
        )

        res = self.client.get("/v1/vocabulary/srs/stats")
        self.assertEqual(res.status_code, 200)
        data = res.data["data"]
        self.assertEqual(data["dailyReviewedCount"], 2)
        self.assertEqual(data["dailyGoal"], 20)
        self.assertEqual(data["dailyGoalProgress"], 10)
        self.assertEqual(data["currentStreak"], 3)
        self.assertEqual(data["accuracyPercent"], 75.0)
        self.assertEqual(data["todayAccuracyPercent"], 50.0)
        self.assertEqual(data["masteryBreakdown"]["mastered"], 1)
        self.assertEqual(data["masteryBreakdown"]["learning"], 1)
        self.assertEqual(data["masteryBreakdown"]["masteredPercent"], 50.0)

    def test_collection_detail_roundtrip_patch_accepts_rich_word_payloads(self):
        self._create_word(self.ielts_set, 401)
        self._create_word(self.ielts_set, 402)
        teacher_client = APIClient()
        teacher_client.force_authenticate(user=self.teacher)

        detail = teacher_client.get(f"/v1/vocabulary/sets/{self.ielts_set.id}").data["data"]
        revised = [{**w} for w in detail["words"]]
        revised[0]["definition"] = "Updated academic definition"
        patch_res = teacher_client.patch(
            f"/v1/vocabulary/sets/{self.ielts_set.id}",
            {"revision": detail["revision"], "words": revised},
            format="json",
        )
        self.assertEqual(patch_res.status_code, 200)
        self.assertEqual(patch_res.data["data"]["revision"], detail["revision"] + 1)
