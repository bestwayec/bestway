"""Milestone 5 backend tests: Runner questions from Vocabulary Sets."""
from django.test import TestCase
from rest_framework.test import APIClient

from apps.core.models import VocabularySet, VocabularyWord


class Milestone5RunnerVocabSetTests(TestCase):
    def setUp(self):
        self.vset = VocabularySet.objects.create(
            id="m5-runner-set",
            title="IELTS Academic Core",
            level="B2",
            created_by_id="m5-teacher",
        )
        words = [
            ("sustainable", "barqaror — able to be maintained"),
            ("mitigate", "yumshatmoq — make less severe"),
            ("ubiquitous", "hamma joyda mavjud"),
            ("resilient", "chidamli"),
        ]
        for idx, (eng, uzb) in enumerate(words, 1):
            VocabularyWord.objects.create(
                id=f"m5-w-{idx}",
                set=self.vset,
                english=eng,
                uzbek=uzb,
                part_of_speech="adj",
            )

    def test_runner_questions_endpoint_supports_vocabulary_set_id(self):
        client = APIClient()
        res = client.get(f"/v1/games/runner/questions?setId={self.vset.id}&limit=10")
        self.assertEqual(res.status_code, 200)
        items = res.json()["data"]
        self.assertEqual(len(items), 4)
        for item in items:
            self.assertEqual(item["category"], "IELTS Academic Core")
            self.assertEqual(len(item["options"]), 3)
            self.assertIn(item["correct"], item["options"])
            # Primary Uzbek meaning stripped cleanly without long trailing gloss
            self.assertNotIn("—", item["correct"])
