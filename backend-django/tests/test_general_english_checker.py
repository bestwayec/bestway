"""Tests for General English Gap-Fill & Sentence Correctness Checker (rule-based + AI fallback)."""
from __future__ import annotations

from django.test import SimpleTestCase

from apps.core.general_english_checker import check_gap_fill, check_sentence


class GeneralEnglishCheckerTests(SimpleTestCase):
    def test_gap_fill_marks_correct_and_incorrect_with_right_answer_and_explanation(self):
        result = check_gap_fill(
            [
                {
                    "id": "g1",
                    "prompt": "She ___ to school every day.",
                    "userAnswer": "goes",
                    "correctAnswers": ["goes"],
                    "explanation": "Third-person singular present simple takes '-es'.",
                },
                {
                    "id": "g2",
                    "prompt": "He is interested ___ history.",
                    "userAnswer": "for",
                    "correctAnswer": "in",
                },
                {
                    "id": "g3",
                    "prompt": "They ___ live here anymore.",
                    "userAnswer": "do not",
                    "correctAnswers": ["don't"],
                },
            ]
        )

        self.assertEqual(result["totalCount"], 3)
        self.assertEqual(result["correctCount"], 2)
        self.assertEqual(result["accuracy"], 67)

        r1, r2, r3 = result["results"]
        self.assertTrue(r1["isCorrect"])
        self.assertEqual(r1["status"], "correct")
        self.assertIn("Third-person", r1["explanation"])

        self.assertFalse(r2["isCorrect"])
        self.assertEqual(r2["status"], "incorrect")
        self.assertEqual(r2["correctAnswer"], "in")
        self.assertEqual(r2["correctedSentence"], "He is interested in history.")
        self.assertIn("in", r2["explanation"])

        # Contraction equivalence ("do not" == "don't")
        self.assertTrue(r3["isCorrect"])

    def test_sentence_checker_uses_answer_key_first(self):
        exact = check_sentence(
            "She does not have much information.",
            expected=["She doesn't have much information."],
            use_ai_fallback=False,
        )
        self.assertTrue(exact["isCorrect"])
        self.assertEqual(exact["source"], "answer_key")

        mismatch = check_sentence(
            "We didn't went to discuss about it.",
            expected=["We didn't go to discuss it."],
            use_ai_fallback=False,
        )
        self.assertFalse(mismatch["isCorrect"])
        self.assertEqual(mismatch["corrected"], "We didn't go to discuss it.")
        self.assertEqual(mismatch["source"], "answer_key")
        self.assertTrue(len(mismatch["issues"]) >= 1)

    def test_sentence_checker_rule_engine_detects_and_fixes_esl_errors(self):
        res = check_sentence(
            "she don't like informations about the trip",
            use_ai_fallback=False,
        )
        self.assertFalse(res["isCorrect"])
        self.assertEqual(res["source"], "rule_based")
        self.assertEqual(res["corrected"], "She doesn't like information about the trip.")
        self.assertGreaterEqual(len(res["issues"]), 2)

        ok = check_sentence("They studied together at the library.", use_ai_fallback=False)
        self.assertTrue(ok["isCorrect"])
        self.assertEqual(ok["issues"], [])

    def test_sentence_checker_uses_openrouter_ai_fallback_for_open_ended_sentences(self):
        def fake_ai(_sentence: str):
            return {
                "isCorrect": False,
                "corrected": "Although it was raining, we enjoyed the walk.",
                "explanation": "Use 'Although' without 'but' in the same clause.",
                "issues": [
                    {
                        "original": "Although it was raining, but we enjoyed",
                        "corrected": "Although it was raining, we enjoyed",
                        "category": "conjunction",
                        "explanation": "Do not pair 'although' and 'but' together.",
                    }
                ],
                "source": "openrouter_ai",
            }

        res = check_sentence(
            "Although it was raining, but we enjoyed the walk.",
            use_ai_fallback=True,
            ai_caller=fake_ai,
        )
        self.assertFalse(res["isCorrect"])
        self.assertEqual(res["source"], "openrouter_ai")
        self.assertEqual(res["corrected"], "Although it was raining, we enjoyed the walk.")
        self.assertIn("Although", res["explanation"])
