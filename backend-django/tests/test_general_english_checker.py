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

    def test_evaluate_exam_batches_30_translations_skips_blank_short_and_exact(self):
        from apps.core.general_english_checker import (
            GE_TRANSLATION_BATCH_SIZE,
            evaluate_general_english_exam,
        )

        writing = []
        answers = {}
        # 4 blank, 2 ultra-short/non-alpha, 4 exact matches, 20 paraphrased
        for i in range(1, 31):
            qid = f"wr-{i}"
            ref = f"The library closes at nine o'clock on day {i}."
            writing.append(
                {
                    "id": qid,
                    "direction": "uz_to_en",
                    "sourceText": f"Kutubxona {i}-kuni soat to'qqizda yopiladi.",
                    "referenceAnswers": [ref],
                }
            )
            if i <= 4:
                answers[qid] = "   "
            elif i == 5:
                answers[qid] = "a"
            elif i == 6:
                answers[qid] = "???"
            elif i <= 10:
                answers[qid] = ref
            else:
                answers[qid] = f"On day number {i}, reading room shuts down around 9pm."

        spec = {
            "title": "30 Translation Batch Test",
            "parts": {"grammar": [], "reading": {"questions": []}, "writing": writing},
        }
        batch_calls = []

        def fake_batch(chunk):
            batch_calls.append([item["id"] for item in chunk])
            return {
                item["id"]: {
                    "isCorrect": True,
                    "score": 1.0,
                    "corrected": item["references"][0],
                    "explanation": "Semantically accurate paraphrase.",
                    "source": "openrouter_ai",
                }
                for item in chunk
            }

        res = evaluate_general_english_exam(
            spec,
            answers,
            use_ai_fallback=True,
            ai_batch_caller=fake_batch,
            ai_budget_seconds=10.0,
            batch_size=10,
        )

        # 20 non-exact answers -> 2 batches (10 + 10), never 30 individual calls
        self.assertEqual(len(batch_calls), 2)
        self.assertLessEqual(max(len(c) for c in batch_calls), GE_TRANSLATION_BATCH_SIZE)
        sent_ids = {qid for c in batch_calls for qid in c}
        self.assertEqual(sent_ids, {f"wr-{i}" for i in range(11, 31)})
        for skipped in range(1, 11):
            self.assertNotIn(f"wr-{skipped}", sent_ids)

        items = {it["id"]: it for it in res["parts"]["writing"]["items"]}
        self.assertEqual(len(items), 30)
        self.assertEqual(items["wr-1"]["status"], "unanswered")
        self.assertEqual(items["wr-5"]["status"], "incorrect")
        self.assertEqual(items["wr-6"]["status"], "incorrect")
        self.assertEqual(items["wr-7"]["status"], "correct")
        self.assertEqual(items["wr-7"]["source"], "reference_match")
        self.assertEqual(items["wr-25"]["status"], "correct")
        self.assertEqual(items["wr-25"]["source"], "openrouter_ai")

    def test_evaluate_exam_budget_and_batch_failure_fallback_deterministically(self):
        from apps.core.general_english_checker import evaluate_general_english_exam

        writing = [
            {
                "id": f"wr-{i}",
                "direction": "uz_to_en",
                "sourceText": f"Bu sinov jumlasi {i}.",
                "referenceAnswers": [f"This is test sentence number {i}."],
            }
            for i in range(1, 16)
        ]
        answers = {f"wr-{i}": f"Different wording for sentence {i}." for i in range(1, 16)}
        spec = {
            "title": "Budget Fallback Test",
            "parts": {"grammar": [], "reading": {"questions": []}, "writing": writing},
        }

        called = []

        def exploding_batch(chunk):
            called.append(len(chunk))
            raise TimeoutError("simulated timeout")

        res = evaluate_general_english_exam(
            spec,
            answers,
            use_ai_fallback=True,
            ai_batch_caller=exploding_batch,
            ai_budget_seconds=5.0,
        )
        self.assertEqual(len(res["parts"]["writing"]["items"]), 15)
        self.assertTrue(all(it["source"] == "deterministic" for it in res["parts"]["writing"]["items"]))
        self.assertTrue(called)

        called.clear()
        res_zero = evaluate_general_english_exam(
            spec,
            answers,
            use_ai_fallback=True,
            ai_batch_caller=exploding_batch,
            ai_budget_seconds=0.0,
        )
        self.assertEqual(called, [])
        self.assertEqual(len(res_zero["parts"]["writing"]["items"]), 15)

    def test_assessment_worker_skips_threadpool_when_queue_empty(self):
        from unittest.mock import patch
        from apps.core import assessment_worker

        with patch.object(assessment_worker, "_has_due_assessment_jobs", return_value=False), \
                patch.object(assessment_worker, "_process_one") as proc:
            worked = assessment_worker.tick()
            self.assertFalse(worked)
            proc.assert_not_called()

    def test_ge_evaluate_view_idempotency_cache_prevents_duplicate_ai_eval(self):
        from unittest.mock import MagicMock, patch
        from django.core.cache import cache
        from rest_framework.test import APIRequestFactory, force_authenticate
        from apps.core import assessment_views

        cache.clear()
        rf = APIRequestFactory()
        fake_user = MagicMock(id="u-1", role="student")
        payload = {
            "answers": {"wr-1": "Hello world"},
            "violations": [],
            "useAiFallback": True,
            "examSpec": {
                "title": "Demo",
                "parts": {
                    "grammar": [],
                    "reading": {"questions": []},
                    "writing": [{"id": "wr-1", "direction": "uz_to_en", "sourceText": "Salom", "referenceAnswers": ["Hello world"]}],
                },
            },
        }
        fake_result = {
            "examTitle": "Demo",
            "totalScore": 1.0,
            "maxScore": 1.0,
            "percentage": 100,
            "cefrLevel": "C1",
            "ieltsReadiness": {"ready": True, "verdictCode": "ready_for_ielts", "label": "Ready", "weakestPart": "grammar", "summary": "ok"},
            "violationsCount": 0,
            "parts": {
                "grammar": {"score": 0, "maxScore": 0, "accuracy": 0, "items": []},
                "reading": {"score": 0, "maxScore": 0, "accuracy": 0, "items": []},
                "writing": {"score": 1, "maxScore": 1, "accuracy": 100, "items": []},
            },
        }

        with patch("apps.core.general_english_checker.evaluate_general_english_exam", return_value=fake_result) as eval_mock:
            req1 = rf.post("/v1/general-english/evaluate-exam", payload, format="json")
            force_authenticate(req1, user=fake_user)
            resp1 = assessment_views.general_english_evaluate_exam_view(req1)

            req2 = rf.post("/v1/general-english/evaluate-exam", payload, format="json")
            force_authenticate(req2, user=fake_user)
            resp2 = assessment_views.general_english_evaluate_exam_view(req2)

        self.assertEqual(resp1.status_code, 200)
        self.assertEqual(resp2.status_code, 200)
        self.assertEqual(eval_mock.call_count, 1)

    def test_extract_json_payload_handles_think_tags_and_prose_wrapper(self):
        from apps.core.general_english_checker import _extract_json_payload

        raw = (
            "<think>Let me carefully grade each sentence.</think>\n"
            "Here is the graded result:\n"
            '```json\n{"items":[{"id":"wr-1","isCorrect":true,"score":1,"corrected":"Hello","explanation":"Good"}]}\n```'
            "\nHope this helps!"
        )
        parsed = _extract_json_payload(raw)
        self.assertEqual(parsed["items"][0]["id"], "wr-1")
        self.assertTrue(parsed["items"][0]["isCorrect"])

    def test_evaluate_exam_does_not_block_past_deadline_on_hung_batch(self):
        import time
        from apps.core.general_english_checker import evaluate_general_english_exam

        writing = [
            {
                "id": f"wr-{i}",
                "direction": "uz_to_en",
                "sourceText": f"Jumlasi {i}.",
                "referenceAnswers": [f"Sentence number {i} in English."],
            }
            for i in range(1, 21)
        ]
        answers = {f"wr-{i}": f"Student paraphrase for sentence {i}." for i in range(1, 21)}
        spec = {
            "title": "Deadline Non-Blocking Test",
            "parts": {"grammar": [], "reading": {"questions": []}, "writing": writing},
        }

        def slow_batch(chunk):
            time.sleep(2.5)
            return {}

        t0 = time.monotonic()
        res = evaluate_general_english_exam(
            spec,
            answers,
            use_ai_fallback=True,
            ai_batch_caller=slow_batch,
            ai_budget_seconds=0.3,
            batch_size=10,
        )
        elapsed = time.monotonic() - t0
        self.assertLess(elapsed, 1.5)
        self.assertEqual(len(res["parts"]["writing"]["items"]), 20)
        self.assertTrue(all(it["source"] == "deterministic" for it in res["parts"]["writing"]["items"]))

    def test_fix1_graded_by_and_submission_fallback_summary(self):
        from apps.core.general_english_checker import evaluate_general_english_exam

        spec = {
            "title": "GradedBy Transparency Test",
            "parts": {
                "grammar": [],
                "reading": {"questions": []},
                "writing": [
                    {
                        "id": "wr-ai",
                        "direction": "uz_to_en",
                        "sourceText": "Odamlar ko'proq kitob o'qishi kerak.",
                        "referenceAnswers": ["People should read more books."],
                    },
                    {
                        "id": "wr-fb",
                        "direction": "uz_to_en",
                        "sourceText": "Shahar aholisi tez o'smoqda.",
                        "referenceAnswers": ["The urban population is growing rapidly."],
                    },
                    {
                        "id": "wr-exact",
                        "direction": "uz_to_en",
                        "sourceText": "Men har kuni ingliz tilini o'rganaman.",
                        "referenceAnswers": ["I study English every day."],
                    },
                ],
            },
        }
        answers = {
            "wr-ai": "Citizens ought to read a greater number of books.",
            "wr-fb": "City residents expand very quickly nowadays.",
            "wr-exact": "I study English every day.",
        }

        def partial_batch(chunk):
            # Return AI only for wr-ai; omit wr-fb so it falls back deterministically
            return {
                "wr-ai": {
                    "isCorrect": True,
                    "score": 0.96,
                    "corrected": "People should read more books.",
                    "explanation": "Natural equivalent paraphrase.",
                    "source": "openrouter_ai",
                }
            }

        res = evaluate_general_english_exam(
            spec,
            answers,
            use_ai_fallback=True,
            ai_batch_caller=partial_batch,
        )
        items = {it["id"]: it for it in res["parts"]["writing"]["items"]}
        self.assertEqual(items["wr-ai"]["gradedBy"], "ai")
        self.assertEqual(items["wr-fb"]["gradedBy"], "fallback")
        self.assertEqual(items["wr-exact"]["gradedBy"], "auto")
        self.assertEqual(res["fallbackItemCount"], 1)
        self.assertTrue(res["usedFallback"])

    def test_fix2_granular_numeric_scores_and_actionable_feedback(self):
        from apps.core.general_english_checker import check_translation

        near_correct = check_translation(
            "Governments should spent more money on improving public transport.",
            ["Governments should invest more money in improving public transport."],
            direction="uz_to_en",
            source_text="Hukumatlar jamoat transportini yaxshilashga ko'proq mablag' sarflashi kerak.",
            use_ai_fallback=False,
        )
        weak_partial = check_translation(
            "Governments need money for roads and buses.",
            ["Governments should invest more money in improving public transport."],
            direction="uz_to_en",
            source_text="Hukumatlar jamoat transportini yaxshilashga ko'proq mablag' sarflashi kerak.",
            use_ai_fallback=False,
        )
        wrong = check_translation(
            "The blue elephant danced on Monday.",
            ["Governments should invest more money in improving public transport."],
            direction="uz_to_en",
            source_text="Hukumatlar jamoat transportini yaxshilashga ko'proq mablag' sarflashi kerak.",
            use_ai_fallback=False,
        )

        self.assertEqual(near_correct["status"], "partial")
        self.assertGreaterEqual(near_correct["score"], 0.80)
        self.assertLess(near_correct["score"], 0.90)
        self.assertIn("should spend", near_correct["explanation"])
        self.assertGreater(near_correct["score"], weak_partial["score"] + 0.15)

        self.assertEqual(wrong["status"], "incorrect")
        self.assertEqual(wrong["score"], 0.0)
        self.assertTrue(wrong["explanation"].strip())

    def test_fix3_task1_numeric_percentage_fraction_and_year_verification(self):
        from apps.core.general_english_checker import check_translation

        # Equivalents accepted: 28% <-> 28 percent, a third <-> 1/3
        pct_ok = check_translation(
            "Electricity usage reached 28 percent in 2020.",
            ["Electricity usage reached 28% in 2020."],
            source_text="2020-yilda elektr energiyasi iste'moli 28 foizga yetdi.",
            use_ai_fallback=False,
        )
        self.assertEqual(pct_ok["status"], "correct")
        self.assertIsNone(pct_ok["numericMismatch"])

        frac_ok = check_translation(
            "Food spending accounted for 1/3 of the budget.",
            ["Food spending accounted for a third of the budget."],
            source_text="Oziq-ovqat xarajatlari byudjetning uchdan bir qismini tashkil etdi.",
            use_ai_fallback=False,
        )
        self.assertGreaterEqual(frac_ok["score"], 0.90)
        self.assertIsNone(frac_ok["numericMismatch"])

        # Contradictions caught & capped even if AI erroneously returns score=1.0
        def overly_generous_ai(*_args):
            return {
                "isCorrect": True,
                "score": 1.0,
                "corrected": "Electricity usage reached 28% in 2020.",
                "explanation": "Looks good.",
                "source": "openrouter_ai",
            }

        pct_bad = check_translation(
            "Electricity usage reached 25% in 2020.",
            ["Electricity usage reached 28% in 2020."],
            source_text="2020-yilda elektr energiyasi iste'moli 28 foizga yetdi.",
            use_ai_fallback=True,
            ai_caller=overly_generous_ai,
        )
        self.assertLessEqual(pct_bad["score"], 0.35)
        self.assertEqual(pct_bad["status"], "incorrect")
        self.assertIn("28%", pct_bad["explanation"])
        self.assertIn("25%", pct_bad["explanation"])

        frac_bad = check_translation(
            "Food spending accounted for 3/1 of the budget.",
            ["Food spending accounted for a third of the budget."],
            source_text="Oziq-ovqat xarajatlari byudjetning uchdan bir qismini tashkil etdi.",
            use_ai_fallback=False,
        )
        self.assertLessEqual(frac_bad["score"], 0.35)
        self.assertEqual(frac_bad["status"], "incorrect")
        self.assertIn("1/3", frac_bad["explanation"])
        self.assertIn("3/1", frac_bad["explanation"])

        year_bad = check_translation(
            "By 2020, urban population is projected to reach 70%.",
            ["By 2030, urban population is projected to reach 70%."],
            source_text="2030-yilga borib shahar aholisi 70 foizga yetishi kutilmoqda.",
            use_ai_fallback=False,
        )
        self.assertLessEqual(year_bad["score"], 0.35)
        self.assertIn("2030", year_bad["explanation"])

    def test_fix4_fallback_boilerplate_synonyms_omissions_and_future_tense(self):
        from apps.core.general_english_checker import check_translation

        # Boilerplate starter phrase alone must NEVER force Partial
        boilerplate_only = check_translation(
            "On the other hand, bananas swim quietly.",
            ["On the other hand, artificial intelligence could replace some traditional jobs."],
            source_text="Boshqa tomondan, sun'iy intellekt ba'zi an'anaviy ish o'rinlarini almashtirishi mumkin.",
            use_ai_fallback=False,
        )
        self.assertEqual(boilerplate_only["status"], "incorrect")
        self.assertEqual(boilerplate_only["score"], 0.0)

        # Curated synonyms: First of all <-> Firstly, disadvantages <-> drawbacks, get worse <-> deteriorate
        syn_ok = check_translation(
            "First of all, the main disadvantages of pollution may get worse around cities.",
            ["Firstly, the main drawbacks of pollution may deteriorate approximately in cities."],
            source_text="Birinchidan, ifloslanishning asosiy kamchiliklari shaharlar atrofida yomonlashishi mumkin.",
            use_ai_fallback=False,
        )
        self.assertGreaterEqual(syn_ok["score"], 0.80)

        # Omitted core location ('Italy') penalized and explained
        omitted_loc = check_translation(
            "Unlike in France, the number of tourists decreased gradually.",
            ["Unlike in France, the number of tourists in Italy decreased gradually."],
            source_text="Fransiyadan farqli o'laroq, Italiyada sayyohlar soni asta-sekin kamaydi.",
            use_ai_fallback=False,
        )
        self.assertLess(omitted_loc["score"], 0.90)
        self.assertIn("Italy", omitted_loc["explanation"])

        # Future projection translated as bare past tense penalized
        tense_bad = check_translation(
            "By 2030, the urban population reached 70%.",
            ["By 2030, the urban population is projected to reach 70%."],
            source_text="2030-yilga borib shahar aholisi 70 foizga yetishi kutilmoqda.",
            use_ai_fallback=False,
        )
        self.assertLess(tense_bad["score"], 0.75)
        self.assertIn("Tense mismatch", tense_bad["explanation"])

    def test_fix5_item_53_dangling_comparison_model_translation_corrected(self):
        from apps.core.general_english_checker import check_translation, normalize_known_reference_answers

        fixed_refs = normalize_known_reference_answers(
            ["Unlike France, the number of tourists in Italy decreased gradually."]
        )
        self.assertEqual(
            fixed_refs[0],
            "Unlike in France, the number of tourists in Italy decreased gradually.",
        )
        self.assertIn(
            "Unlike France, Italy saw a gradual decrease in the number of tourists.",
            fixed_refs,
        )

        # Both fixed primary and accepted alternative grade as 100% correct
        res_primary = check_translation(
            "Unlike in France, the number of tourists in Italy decreased gradually.",
            ["Unlike France, the number of tourists in Italy decreased gradually."],
            use_ai_fallback=False,
        )
        self.assertEqual(res_primary["status"], "correct")
        self.assertEqual(res_primary["score"], 1.0)
        self.assertEqual(
            res_primary["corrected"],
            "Unlike in France, the number of tourists in Italy decreased gradually.",
        )

        res_alt = check_translation(
            "Unlike France, Italy saw a gradual decrease in the number of tourists.",
            ["Unlike France, the number of tourists in Italy decreased gradually."],
            use_ai_fallback=False,
        )
        self.assertEqual(res_alt["status"], "correct")
        self.assertEqual(res_alt["score"], 1.0)
