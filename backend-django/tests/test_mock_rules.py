from django.test import SimpleTestCase

from apps.core.mock_authoring import multilevel_readiness
from apps.core.mock_authoring import readiness as authoring_readiness
from apps.core.mock_import_validate import validate_package
from apps.core.mock_rules import (
    normalized_map_input_mode,
    objective_group_issues,
    objective_question_issues,
    respects_answer_rule,
)
from apps.core.multilevel import CURRENT_SPEC
from tests.mock27_fixtures import listening_package


class QuestionRuleParityTests(SimpleTestCase):
    def test_choice_keys_accept_letters_and_reject_multi_choice_answers(self):
        question = {"type": "multiple_choice", "prompt": "Choose", "options": ["One", "Two"], "correctAnswers": ["b"]}
        self.assertEqual(objective_question_issues(question, True), [])
        question["correctAnswers"] = ["a", "b"]
        self.assertIn("single-choice question maps to several options", objective_question_issues(question, True))

    def test_manual_content_cannot_smuggle_objective_answer_key(self):
        question = {"type": "essay_task1", "prompt": "Write", "correctAnswers": ["A"]}
        self.assertIn("manual tasks cannot contain objective keys or options", objective_question_issues(question, False))

    def test_answer_rule_accepts_word_or_number_only_contract(self):
        self.assertTrue(respects_answer_rule("17", "ONE_WORD_AND_OR_NUMBER"))
        self.assertTrue(respects_answer_rule("green 17", "ONE_WORD_AND_OR_NUMBER"))
        self.assertFalse(respects_answer_rule("green blue", "ONE_WORD_AND_OR_NUMBER"))

    def test_one_use_matching_detects_duplicate_mapping(self):
        group = {"optionsReusable": False, "questions": [
            {"type": "matching", "prompt": "1", "options": ["A", "B"], "correctAnswers": ["A"]},
            {"type": "matching", "prompt": "2", "options": ["A", "B"], "correctAnswers": ["A"]},
        ]}
        self.assertIn("one-use option bank has repeated answer mappings", objective_group_issues(group, True))


class MultilevelReadinessTests(SimpleTestCase):
    def test_unsupported_specification_is_never_ready(self):
        self.assertEqual(multilevel_readiness({"specification_version": "old", "sections": []}), {"supported": False, "issues": ["Unsupported Multilevel specification"]})

    def test_v2_listening_requires_media_and_authored_part_number(self):
        result = multilevel_readiness({"specification_version": CURRENT_SPEC, "profile": "practice", "sections": [{"skill": "listening", "groups": [{"sort_order": 0, "part_number": 4, "audio_key": None, "audio_duration_sec": 0, "questions": []}]}]})
        self.assertIn("listening: requires 6 parts", result["issues"])
        self.assertIn("listening 1: audio and matching part number required", result["issues"])

    def test_writing_requires_shared_durable_stimulus_relation(self):
        result = multilevel_readiness({"specification_version": CURRENT_SPEC, "sections": [{"skill": "writing", "groups": [{"sort_order": 0, "stimulus_ref": "a", "max_score": 5, "questions": []}, {"sort_order": 1, "stimulus_ref": "b", "max_score": 5, "questions": []}, {"sort_order": 2, "max_score": 6, "questions": []}]}]})
        self.assertIn("writing: informal and formal emails must share the same source stimulus", result["issues"])

    def test_canonical_readiness_sorts_by_sort_order_not_physical_order(self):
        result = multilevel_readiness({
            "specification_version": CURRENT_SPEC, "profile": "practice",
            "sections": [
                {"skill": "listening", "sort_order": 2, "groups": [
                    {"sort_order": 0, "part_number": 1, "audio_key": "key1", "audio_duration_sec": 30, "questions": [{"type": "multiple_choice", "points": 1, "options": ["A", "B", "C", "D"]}]},
                ]},
                {"skill": "listening", "sort_order": 1, "groups": [
                    {"sort_order": 2, "part_number": 2, "audio_key": "key2", "audio_duration_sec": 40, "questions": [{"type": "short_answer", "points": 1, "options": [], "word_limit": 1}]},
                ]},
            ],
        })
        self.assertIn("listening: requires 6 parts", result["issues"])
        joined = "; ".join(result["issues"])
        self.assertNotIn("listening 2: audio and matching part number required", joined)

    def test_canonical_readiness_used_by_authoring_not_catalog_only(self):
        self.assertIs(authoring_readiness, authoring_readiness)

    def test_map_group_requires_image_on_validation(self):
        missing = objective_group_issues(
            {
                "contentLayout": "map",
                "inputMode": "letter_select",
                "imageKey": None,
                "questions": [
                    {
                        "type": "map_labelling",
                        "prompt": "Entrance",
                        "options": ["A", "B", "C", "D"],
                        "correctAnswers": ["B"],
                    }
                ],
            },
            True,
        )
        self.assertIn("map/plan questions require an image", missing)

        diagram_missing = objective_group_issues(
            {
                "contentLayout": "diagram",
                "inputMode": "word_input",
                "imageKey": "",
                "questions": [
                    {
                        "type": "map_labelling",
                        "prompt": "Valve",
                        "options": [],
                        "wordLimit": 2,
                        "correctAnswers": ["intake valve"],
                    }
                ],
            },
            True,
        )
        self.assertIn("map/plan questions require an image", diagram_missing)

        present = objective_group_issues(
            {
                "contentLayout": "map",
                "inputMode": "letter_select",
                "imageKey": "mock/map.png",
                "questions": [
                    {
                        "type": "map_labelling",
                        "prompt": "Entrance",
                        "options": ["A", "B", "C", "D"],
                        "correctAnswers": ["B"],
                    }
                ],
            },
            True,
        )
        self.assertEqual(present, [])

    def test_map_letter_select_rejects_word_limit_and_answer_rule(self):
        q_issues = objective_question_issues(
            {
                "type": "map_labelling",
                "prompt": "Library",
                "options": ["A", "B", "C", "D"],
                "wordLimit": 2,
                "correctAnswers": ["C"],
            },
            True,
        )
        self.assertIn("word limit is only valid for text completion answers", q_issues)

        g_issues = objective_group_issues(
            {
                "contentLayout": "map",
                "inputMode": "letter_select",
                "imageKey": "mock/map.png",
                "questions": [
                    {
                        "type": "map_labelling",
                        "prompt": "Library",
                        "options": ["A", "B", "C", "D"],
                        "answerRule": "ONE_WORD",
                        "correctAnswers": ["C"],
                    }
                ],
            },
            True,
        )
        self.assertTrue(any("letter_select map questions cannot specify wordLimit or answerRule" in issue for issue in g_issues))

    def test_map_word_input_rejects_choice_options_and_mixed_modes(self):
        bad_word = objective_group_issues(
            {
                "contentLayout": "map",
                "inputMode": "word_input",
                "imageKey": "mock/map.png",
                "questions": [
                    {
                        "type": "map_labelling",
                        "prompt": "Pier",
                        "options": ["A", "B", "C"],
                        "correctAnswers": ["A"],
                    }
                ],
            },
            True,
        )
        self.assertIn("word_input map questions cannot specify choice options", bad_word)

        mixed = objective_group_issues(
            {
                "contentLayout": "map",
                "imageKey": "mock/map.png",
                "questions": [
                    {
                        "type": "map_labelling",
                        "prompt": "Entrance",
                        "options": ["A", "B", "C"],
                        "correctAnswers": ["A"],
                    },
                    {
                        "type": "map_labelling",
                        "prompt": "Tower",
                        "options": [],
                        "wordLimit": 2,
                        "correctAnswers": ["north tower"],
                    },
                ],
            },
            True,
        )
        self.assertIn("map/diagram questions in one group cannot mix letter_select and word_input modes", mixed)

    def test_normalized_map_input_mode_handles_legacy_groups(self):
        legacy_letters = {
            "contentLayout": "map",
            "questions": [{"type": "map_labelling", "options": ["A", "B", "C"]}],
        }
        legacy_words = {
            "contentLayout": "diagram",
            "questions": [{"type": "map_labelling", "options": [], "wordLimit": 2}],
        }
        explicit_group = {
            "contentLayout": "map",
            "inputMode": "word_input",
            "questions": [],
        }
        non_map = {
            "contentLayout": "notes",
            "questions": [{"type": "note_completion", "wordLimit": 1}],
        }
        self.assertEqual(normalized_map_input_mode(legacy_letters), "letter_select")
        self.assertEqual(normalized_map_input_mode(legacy_words), "word_input")
        self.assertEqual(normalized_map_input_mode(explicit_group), "word_input")
        self.assertIsNone(normalized_map_input_mode(non_map))

    def test_validate_package_allows_input_mode_and_catches_map_mismatches(self):
        package = listening_package()
        group = package["exam"]["sections"][0]["groups"][1]
        group["contentLayout"] = "map"
        group["inputMode"] = "letter_select"
        group["imageRef"] = "part2-map"
        package.setdefault("media", []).append(
            {
                "key": "part2-map",
                "kind": "image",
                "fileName": "map.png",
                "requiredForPublish": True,
            }
        )
        group["questions"] = [
            {
                "key": f"map-q-{i}",
                "number": 11 + i,
                "type": "map_labelling",
                "prompt": f"Location {i + 1}",
                "options": ["A", "B", "C", "D"],
                "correctAnswers": ["A"],
                "points": 1,
                "sourceRef": "Section 2 map",
            }
            for i in range(len(group["questions"]))
        ]
        valid_report = validate_package(package)
        self.assertEqual(
            [issue for issue in valid_report["issues"] if issue["code"] in {"INPUT_MODE", "WORD_LIMIT", "QUESTION_ENGINE"}],
            [],
        )

        # Adding wordLimit onto letter_select map question fails validation
        group["questions"][0]["wordLimit"] = 2
        bad_report = validate_package(package)
        self.assertFalse(bad_report["canImport"])
        self.assertTrue(
            any(issue["code"] in {"WORD_LIMIT", "QUESTION_ENGINE"} for issue in bad_report["issues"])
        )

        # Unknown inputMode fails validation cleanly
        group["questions"][0].pop("wordLimit", None)
        group["inputMode"] = "drag_drop_legacy"
        invalid_mode = validate_package(package)
        self.assertIn("INPUT_MODE", [issue["code"] for issue in invalid_mode["issues"]])
