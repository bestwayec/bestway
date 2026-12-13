"""Comprehensive unit & contract tests for the Digital SAT exam track.

Covers:
1. SAT enum/model definitions, blueprint, and module timings (32m R&W, 35m Math).
2. Section-by-section authoring validation (single module vs full 4-module).
3. SAT JSON templates, shorthand JSON import, dry-run validation, and paste parsing.
4. Math SPR (Student-Produced Response / Grid-in) numeric normalization & equivalence.
5. Automatic 400-1600 scoring boundaries (0%, 50%, 100%), 10-point steps, and partial practice.
6. Student answer-key sanitization (never leaking correctAnswers before completion).
"""
from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import patch

import pytest

from apps.core import (
    exam_blueprint,
    exam_programs,
    exam_timing,
    mock_authoring,
    mock_catalog,
    mock_import_validate,
    mock_parse,
    mock_practice,
    mock_rules,
    mock_scoring,
    sat_scoring,
)
from apps.legacy_schema.models import ExamProgram, MockExamType, MockQuestionType, MockSkill
from common.api.exceptions import ContractAPIException


# ---------------------------------------------------------------------------
# 1. Enum definitions, exam programs, blueprint & module timings
# ---------------------------------------------------------------------------

def test_sat_enums_and_program_mapping():
    assert "SAT" in ExamProgram.values
    assert "IELTS" in ExamProgram.values
    assert "MULTILEVEL" in ExamProgram.values

    assert "sat" in MockExamType.values
    assert "ielts_academic" in MockExamType.values
    assert "multilevel" in MockExamType.values

    for mod in ("rw_module_1", "rw_module_2", "math_module_1", "math_module_2"):
        assert mod in MockSkill.values
    assert "math_spr" in MockQuestionType.values

    assert "SAT" in exam_programs.PROGRAMS
    assert mock_catalog.program_for_type("sat") == "SAT"
    assert mock_catalog.program_for_type("ielts_academic") == "IELTS"
    assert mock_catalog.program_for_type("multilevel") == "MULTILEVEL"
    assert mock_scoring.grading_system_for_exam("sat") == "sat"
    assert mock_scoring.grading_system_for_exam("ielts_academic") == "ielts"
    assert mock_scoring.grading_system_for_exam("multilevel") == "multilevel"


def test_sat_blueprint_and_module_timings():
    bp = exam_blueprint.blueprint("sat")
    assert bp is not None
    assert bp["family"] == "sat"
    assert bp["scale"]["min"] == 400
    assert bp["scale"]["max"] == 1600
    assert bp["scale"]["step"] == 10
    assert bp["scale"]["sectionMin"] == 200
    assert bp["scale"]["sectionMax"] == 800

    by_skill = {s["skill"]: s for s in bp["sections"]}
    assert set(by_skill) == {"rw_module_1", "rw_module_2", "math_module_1", "math_module_2"}
    assert by_skill["rw_module_1"]["durationSeconds"] == 32 * 60
    assert by_skill["rw_module_2"]["durationSeconds"] == 32 * 60
    assert by_skill["math_module_1"]["durationSeconds"] == 35 * 60
    assert by_skill["math_module_2"]["durationSeconds"] == 35 * 60

    assert exam_timing.default_section_minutes("sat", "rw_module_1") == 32
    assert exam_timing.default_section_minutes("sat", "rw_module_2") == 32
    assert exam_timing.default_section_minutes("sat", "math_module_1") == 35
    assert exam_timing.default_section_minutes("sat", "math_module_2") == 35
    assert exam_timing.section_duration_seconds("math_module_1", None, "sat") == 35 * 60
    assert exam_timing.section_duration_seconds("rw_module_2", {"durationMinutes": 25}, "sat") == 25 * 60


# ---------------------------------------------------------------------------
# 2. Math SPR (Grid-in) normalization and validation
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "student_response,keys",
    [
        ("0.5", ["1/2"]),
        (".5", ["1/2"]),
        ("0.50", ["1/2"]),
        ("1/2", ["0.5"]),
        (" 1 / 2 ", ["0.5"]),
        ("2/4", ["0.5"]),
        ("+0.5", ["1/2"]),
        ("-0.75", ["-3/4"]),
        ("-.75", ["-3/4"]),
        ("\u22120.75", ["-3/4"]),  # Unicode minus sign
        ("1 1/2", ["1.5"]),
        ("-1 1/2", ["-3/2"]),
        ("42", ["42.0"]),
        ("1,250", ["1250"]),
        ("0.667", ["2/3"]),
        (".666", ["2/3"]),
        ("0.6667", ["2/3"]),
        ("-0.333", ["-1/3"]),
        ("1.5/3", ["0.5"]),
    ],
)
def test_math_spr_equivalent_forms_match(student_response, keys):
    assert sat_scoring.spr_matches(student_response, keys) is True
    assert mock_scoring.correct("math_spr", student_response, keys) is True


@pytest.mark.parametrize(
    "student_response,keys",
    [
        ("", ["0.5"]),
        ("   ", ["0.5"]),
        ("1/0", ["0"]),
        ("abc", ["5"]),
        ("0.51", ["1/2"]),
        ("-0.5", ["0.5"]),
        ("0.66", ["2/3"]),  # Only 2 decimal digits for repeating fraction
        ("2+3", ["5"]),
        ("NaN", ["0"]),
        ("inf", ["0"]),
    ],
)
def test_math_spr_invalid_or_wrong_responses_rejected(student_response, keys):
    assert sat_scoring.spr_matches(student_response, keys) is False
    assert mock_scoring.correct("math_spr", student_response, keys) is False


def test_math_spr_accepted_variants_support_multiple_solutions():
    # e.g., x^2 - 5x + 6 = 0 has two valid grid-in answers: 2 or 3
    assert sat_scoring.spr_matches("2", ["2"], ["3"]) is True
    assert sat_scoring.spr_matches("3", ["2"], ["3"]) is True
    assert sat_scoring.spr_matches("6/2", ["2"], ["3"]) is True
    assert sat_scoring.spr_matches("4", ["2"], ["3"]) is False


def test_math_spr_authoring_rule_validation():
    valid_q = {
        "number": 1,
        "type": "math_spr",
        "prompt": "If 2x = 1, find x.",
        "options": [],
        "correctAnswers": ["1/2"],
        "acceptedVariants": ["0.5"],
    }
    assert mock_rules.objective_question_issues(valid_q, is_auto=True) == []

    bad_non_numeric = dict(valid_q, correctAnswers=["not-a-number"])
    assert any("valid number" in issue for issue in mock_rules.objective_question_issues(bad_non_numeric, is_auto=True))

    bad_div_zero = dict(valid_q, correctAnswers=["3/0"])
    assert any("valid number" in issue for issue in mock_rules.objective_question_issues(bad_div_zero, is_auto=True))

    bad_with_options = dict(valid_q, options=["0.5", "1"])
    assert any("must not contain options" in issue for issue in mock_rules.objective_question_issues(bad_with_options, is_auto=True))


# ---------------------------------------------------------------------------
# 3. Section-by-section authoring checks
# ---------------------------------------------------------------------------

def test_section_by_section_authoring_question_type_guards():
    # R&W allows multiple_choice, rejects math_spr
    rw_mcq = {
        "number": 1,
        "type": "multiple_choice",
        "prompt": "Which choice best summarizes the text?",
        "options": ["Option A", "Option B", "Option C", "Option D"],
        "correctAnswers": ["A"],
    }
    mock_authoring._assert_question(rw_mcq, is_auto=True, skill="rw_module_1")

    rw_spr = {
        "number": 2,
        "type": "math_spr",
        "prompt": "Enter a number",
        "options": [],
        "correctAnswers": ["5"],
    }
    with pytest.raises(ContractAPIException):
        mock_authoring._assert_question(rw_spr, is_auto=True, skill="rw_module_1")

    # Math allows both multiple_choice and math_spr, rejects essay_task1
    mock_authoring._assert_question(rw_spr, is_auto=True, skill="math_module_1")
    mock_authoring._assert_question(rw_mcq, is_auto=True, skill="math_module_2")

    math_essay = {
        "number": 3,
        "type": "essay_task1",
        "prompt": "Write an essay",
        "options": [],
        "correctAnswers": [],
    }
    with pytest.raises(ContractAPIException):
        mock_authoring._assert_question(math_essay, is_auto=True, skill="math_module_1")


def test_sat_blueprint_conformity_single_module_practice_vs_full_mock():
    rw_only = [
        {
            "skill": "rw_module_1",
            "duration_minutes": 32,
            "groups": [{"questions": [{"type": "multiple_choice"}]}],
        }
    ]
    # Single module practice conforms with zero issues
    practice_check = exam_blueprint.conformity("sat", "practice", rw_only)
    assert practice_check["checked"] is True
    assert practice_check["issues"] == []

    # Full mock missing 3 modules reports them
    full_check = exam_blueprint.conformity("sat", "full_mock", rw_only)
    assert len(full_check["issues"]) == 3
    assert any("rw_module_2" in issue for issue in full_check["issues"])
    assert any("math_module_1" in issue for issue in full_check["issues"])
    assert any("math_module_2" in issue for issue in full_check["issues"])

    # Full 4-module SAT conforms
    all_four = [
        {"skill": "rw_module_1", "duration_minutes": 32, "groups": [{"questions": [{"type": "multiple_choice"}]}]},
        {"skill": "rw_module_2", "duration_minutes": 32, "groups": [{"questions": [{"type": "multiple_choice"}]}]},
        {"skill": "math_module_1", "duration_minutes": 35, "groups": [{"questions": [{"type": "multiple_choice"}, {"type": "math_spr"}]}]},
        {"skill": "math_module_2", "duration_minutes": 35, "groups": [{"questions": [{"type": "math_spr"}]}]},
    ]
    assert exam_blueprint.conformity("sat", "full_mock", all_four)["issues"] == []


# ---------------------------------------------------------------------------
# 4. SAT JSON Templates, Shorthand Import, Dry-Run Validation & Bulk Paste
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("scope", ["full", "rw_module_1", "rw_module_2", "math_module_1", "math_module_2", "reading_writing", "math"])
def test_sat_json_templates_pass_dry_run_validator(scope):
    tpl = sat_scoring.sat_json_template(scope)
    report = mock_import_validate.validate_package(tpl)
    assert report["issues"] == []
    assert report["canImport"] is True
    assert report["canPublish"] is True
    assert len(report["checksum"]) == 64


def test_sat_shorthand_json_import_expands_and_validates():
    shorthand = {
        "title": "Digital SAT Quick Module Import",
        "modules": [
            {
                "skill": "rw_module_1",
                "durationMinutes": 32,
                "questions": [
                    {
                        "passageText": "A brief historical note about printing presses.",
                        "prompt": "What is the main topic?",
                        "options": ["Printing presses", "Steam engines", "Solar panels", "Railroads"],
                        "answer": "A",
                    }
                ],
            },
            {
                "skill": "math_module_1",
                "durationMinutes": 35,
                "questions": [
                    {
                        "type": "math_spr",
                        "prompt": "Solve 2x = 1.",
                        "answer": "1/2",
                        "acceptedVariants": ["0.5"],
                    }
                ],
            },
        ],
    }
    report = mock_import_validate.validate_package(shorthand)
    assert report["issues"] == []
    assert report["canImport"] is True
    assert report["canPublish"] is True
    assert report["counts"]["sections"] == 2
    assert report["counts"]["questions"] == 2


def test_sat_import_rejects_invalid_spr_and_mismatched_skills():
    bad_pkg = sat_scoring.sat_json_template("math_module_1")
    bad_pkg["exam"]["sections"][0]["groups"][0]["questions"][1]["correctAnswers"] = ["invalid-num"]
    report = mock_import_validate.validate_package(bad_pkg)
    assert report["canImport"] is False
    assert any(i["code"] == "CORRECT_VALUE" for i in report["issues"])

    mixed_pkg = sat_scoring.sat_json_template("rw_module_1")
    mixed_pkg["exam"]["sections"][0]["skill"] = "listening"
    report2 = mock_import_validate.validate_package(mixed_pkg)
    assert report2["canImport"] is False
    assert any(i["code"] == "ENUM_INVALID" and i["path"].endswith("/skill") for i in report2["issues"])


def test_sat_bulk_paste_parser_preserves_math_spr_fractions():
    raw_text = """
1. If 3x = 15, what is x?
A) 3
B) 5
C) 10
D) 15

2. If 4y = 2, what is y?
"""
    parsed = mock_parse.parse_questions(raw_text, exam_type="sat", skill="math_module_1")
    assert len(parsed["questions"]) == 2
    assert parsed["questions"][0]["type"] == "multiple_choice"
    assert parsed["questions"][1]["type"] == "math_spr"
    # Critical: fraction "1/2" must NOT be split into ["1", "2"]!
    assert mock_parse.build_correct_answers("math_spr", [], "1/2") == ["1/2"]
    assert mock_parse.build_correct_answers("math_spr", [], "1/2; 0.5") == ["1/2", "0.5"]


# ---------------------------------------------------------------------------
# 5. Automatic 400-1600 SAT Scoring Boundaries & Single-Module Practice
# ---------------------------------------------------------------------------

def _build_full_sat_sections(per_module: int = 10):
    sections = []
    for skill in sat_scoring.SAT_SKILLS:
        qs = []
        for idx in range(1, per_module + 1):
            is_spr = skill in sat_scoring.SAT_MATH_SKILLS and idx > per_module // 2
            if is_spr:
                qs.append({
                    "id": f"{skill}-q{idx}",
                    "number": idx,
                    "type": "math_spr",
                    "prompt": f"Solve {idx}",
                    "options": [],
                    "correctAnswers": ["1/2"],
                    "acceptedVariants": [],
                    "points": 1,
                })
            else:
                qs.append({
                    "id": f"{skill}-q{idx}",
                    "number": idx,
                    "type": "multiple_choice",
                    "prompt": f"Question {idx}",
                    "options": ["Alpha", "Beta", "Gamma", "Delta"],
                    "correctAnswers": ["A"],
                    "acceptedVariants": [],
                    "points": 1,
                })
        sections.append({"skill": skill, "groups": [{"id": f"{skill}-g1", "questions": qs}]})
    return sections


def test_sat_scoring_boundaries_0_50_100_percent():
    # Direct scaler checks
    assert sat_scoring.scale_sat_section(0, 54) == 200
    assert sat_scoring.scale_sat_section(27, 54) == 500
    assert sat_scoring.scale_sat_section(54, 54) == 800
    assert sat_scoring.scale_sat_section(0, 44) == 200
    assert sat_scoring.scale_sat_section(22, 44) == 500
    assert sat_scoring.scale_sat_section(44, 44) == 800
    for correct_n in range(0, 55):
        scaled = sat_scoring.scale_sat_section(correct_n, 54)
        assert 200 <= scaled <= 800
        assert scaled % 10 == 0

    sections = _build_full_sat_sections(per_module=10)

    # 0% correct -> 200 + 200 = 400
    wrong_answers = {}
    for s in sections:
        for q in s["groups"][0]["questions"]:
            wrong_answers[q["id"]] = {"response": "999" if q["type"] == "math_spr" else "D"}
    res_0, _ = mock_scoring.calculate("sat", sections, wrong_answers, full_test=True)
    assert res_0["status"] == "completed"
    assert res_0["gradingSystem"] == "sat"
    assert res_0["overallScore"] == 400
    assert res_0["satScores"]["totalScore"] == 400
    assert res_0["satScores"]["readingWriting"]["scaledScore"] == 200
    assert res_0["satScores"]["math"]["scaledScore"] == 200
    assert res_0["satScores"]["isFullSat"] is True

    # 50% correct -> 500 + 500 = 1000
    half_answers = {}
    for s in sections:
        qs = s["groups"][0]["questions"]
        for i, q in enumerate(qs):
            is_right = i < len(qs) // 2
            if q["type"] == "math_spr":
                half_answers[q["id"]] = {"response": "0.5" if is_right else "99"}
            else:
                half_answers[q["id"]] = {"response": "A" if is_right else "C"}
    res_50, _ = mock_scoring.calculate("sat", sections, half_answers, full_test=True)
    assert res_50["overallScore"] == 1000
    assert res_50["satScores"]["readingWriting"]["scaledScore"] == 500
    assert res_50["satScores"]["math"]["scaledScore"] == 500

    # 100% correct (including SPR equivalent forms like ".5" for key "1/2") -> 800 + 800 = 1600
    perfect_answers = {}
    for s in sections:
        for q in s["groups"][0]["questions"]:
            perfect_answers[q["id"]] = {"response": ".5" if q["type"] == "math_spr" else "A"}
    res_100, projections = mock_scoring.calculate("sat", sections, perfect_answers, full_test=True)
    assert res_100["overallScore"] == 1600
    assert res_100["satScores"]["readingWriting"]["scaledScore"] == 800
    assert res_100["satScores"]["math"]["scaledScore"] == 800
    assert all(p["isCorrect"] is True and p["isGraded"] is True for p in projections.values())
    assert res_100["satScores"]["modules"]["math_module_1"]["accuracy"] == 100.0


def test_sat_single_module_practice_scoring_preserves_estimated_section_score():
    math_m1_only = [_build_full_sat_sections(per_module=10)[2]]  # math_module_1
    answers = {}
    for i, q in enumerate(math_m1_only[0]["groups"][0]["questions"]):
        # 8 of 10 correct -> 200 + 0.8 * 600 = 680
        right = i < 8
        answers[q["id"]] = {"response": ("0.5" if right else "9") if q["type"] == "math_spr" else ("A" if right else "B")}

    res, _ = mock_scoring.calculate("sat", math_m1_only, answers, full_test=False)
    partial = mock_scoring.partial_result(res)
    assert partial["status"] == "completed"
    assert partial["gradingSystem"] == "sat"
    assert partial["overallScore"] is None
    assert partial["satScores"]["totalScore"] is None
    assert partial["satScores"]["isFullSat"] is False
    assert partial["satScores"]["readingWriting"] is None
    assert partial["satScores"]["math"]["scaledScore"] == 680
    assert partial["satScores"]["math"]["estimated"] is True
    assert partial["satScores"]["math"]["rawScore"] == 8
    assert partial["satScores"]["math"]["rawMax"] == 10
    assert partial["satScores"]["modules"]["math_module_1"]["accuracy"] == 80.0


def test_sat_practice_task_scope_supports_single_module():
    tree = {
        "type": "sat",
        "sections": [
            {
                "skill": "rw_module_1",
                "groups": [
                    {
                        "title": "Module 1",
                        "questions": [
                            {
                                "id": "q-rw-1",
                                "type": "multiple_choice",
                                "prompt": "Select the best transition.",
                                "options": ["However", "Therefore", "Moreover", "Finally"],
                                "correctAnswers": ["A"],
                                "points": 1,
                            }
                        ],
                    }
                ],
            }
        ],
    }
    plan = mock_practice.task_scope(tree, lambda _k: True)
    assert plan["skills"] == ["rw_module_1"]
    assert plan["questionIds"] == ["q-rw-1"]


# ---------------------------------------------------------------------------
# 6. Student answer-key sanitization (never leak correctAnswers before completion)
# ---------------------------------------------------------------------------

def test_student_payload_never_leaks_sat_correct_answers():
    mcq = SimpleNamespace(
        id="sat-q-1",
        number=1,
        sort_order=0,
        type="multiple_choice",
        prompt="Which choice best completes the text?",
        options=["Alpha", "Beta", "Gamma", "Delta"],
        correct_answers=["A"],
        accepted_variants=[],
        points=1,
        word_limit=None,
        answer_rule=None,
        evidence_text="Secret evidence",
        evidence_offset=0,
        review_explanation="Secret explanation",
        audio_start_sec=None,
    )
    spr = SimpleNamespace(
        id="sat-q-2",
        number=2,
        sort_order=1,
        type="math_spr",
        prompt="If 2x = 1, what is x?",
        options=[],
        correct_answers=["1/2"],
        accepted_variants=["0.5"],
        points=1,
        word_limit=None,
        answer_rule=None,
        evidence_text=None,
        evidence_offset=None,
        review_explanation="Divide by 2",
        audio_start_sec=None,
    )

    for q in (mcq, spr):
        student_shaped = mock_catalog.shape_question(q, answers=False)
        assert "correctAnswers" not in student_shaped
        assert "acceptedVariants" not in student_shaped
        assert "reviewExplanation" not in student_shaped
        assert "evidenceText" not in student_shaped

        student_payload = mock_authoring._student_question_payload(q, None)
        assert "correctAnswers" not in student_payload
        assert "acceptedVariants" not in student_payload

        staff_shaped = mock_catalog.shape_question(q, answers=True)
        assert staff_shaped["correctAnswers"] == q.correct_answers
        assert staff_shaped["acceptedVariants"] == q.accepted_variants
