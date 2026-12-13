"""Digital SAT structure constants, Math SPR numeric grading, 400-1600 scaling, and JSON template helpers."""
from __future__ import annotations

import math
import re
import unicodedata
from decimal import Decimal, InvalidOperation
from fractions import Fraction
from typing import Any

SAT_SCORE_VERSION = "DIGITAL_SAT_2026_V1"

SAT_RW_SKILLS: tuple[str, ...] = ("rw_module_1", "rw_module_2")
SAT_MATH_SKILLS: tuple[str, ...] = ("math_module_1", "math_module_2")
SAT_SKILLS: tuple[str, ...] = (*SAT_RW_SKILLS, *SAT_MATH_SKILLS)

SAT_MODULE_MINUTES: dict[str, int] = {
    "rw_module_1": 32,
    "rw_module_2": 32,
    "math_module_1": 35,
    "math_module_2": 35,
}

SAT_MODULE_LABELS: dict[str, str] = {
    "rw_module_1": "Reading & Writing — Module 1",
    "rw_module_2": "Reading & Writing — Module 2",
    "math_module_1": "Math — Module 1",
    "math_module_2": "Math — Module 2",
}

SAT_MODULE_QUESTION_TARGETS: dict[str, int] = {
    "rw_module_1": 27,
    "rw_module_2": 27,
    "math_module_1": 22,
    "math_module_2": 22,
}

SAT_SECTION_MIN = 200
SAT_SECTION_MAX = 800
SAT_SECTION_STEP = 10

_MINUS_TRANSLATION = str.maketrans({
    "\u2212": "-",  # minus sign
    "\u2013": "-",  # en dash
    "\u2014": "-",  # em dash
    "\u2015": "-",  # horizontal bar
    "\u2044": "/",  # fraction slash
    "\u2215": "/",  # division slash
    "\uff0f": "/",  # fullwidth slash
    "\uff0d": "-",  # fullwidth hyphen
    "\uff0b": "+",  # fullwidth plus
})

_MIXED_RE = re.compile(r"^([+-]?\d+)\s+(\d+)\s*/\s*(\d+)$")
_FRACTION_RE = re.compile(r"^([+-]?\d+(?:\.\d+)?)\s*/\s*([+-]?\d+(?:\.\d+)?)$")
_DECIMAL_RE = re.compile(r"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$")
_THOUSANDS_RE = re.compile(r"^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$")


def is_sat_skill(skill: str | None) -> bool:
    return skill in SAT_SKILLS


def sat_domain_for_skill(skill: str | None) -> str | None:
    if skill in SAT_RW_SKILLS:
        return "reading_writing"
    if skill in SAT_MATH_SKILLS:
        return "math"
    return None


def sat_allowed_question_types(skill: str | None) -> tuple[str, ...]:
    if skill in SAT_RW_SKILLS:
        return ("multiple_choice",)
    if skill in SAT_MATH_SKILLS:
        return ("multiple_choice", "math_spr")
    return ()


def _clean_spr_text(raw: Any) -> str:
    if isinstance(raw, bool) or raw is None:
        return ""
    if isinstance(raw, (int, float)):
        if isinstance(raw, float) and not math.isfinite(raw):
            return ""
        raw = str(raw)
    if not isinstance(raw, str):
        return ""
    text = unicodedata.normalize("NFKC", raw).translate(_MINUS_TRANSLATION)
    # Remove leading/trailing whitespace and internal spaces around signs or decimal points only when safe.
    text = re.sub(r"\s+", " ", text).strip()
    if _THOUSANDS_RE.fullmatch(text):
        text = text.replace(",", "")
    return text


def parse_sat_numeric(raw: Any) -> Fraction | None:
    """Parse a Digital SAT Student-Produced Response (SPR / grid-in) into an exact Fraction.

    Supports integers, decimals (including `.5`, `-.5`, `+0.50`), exact fractions (`1/2`, `-3/4`,
    `6/12`), decimal-in-fraction (`1.5/3`), mixed numbers (`1 1/2`), and trimmed whitespace.
    Rejects division by zero, NaN/Inf, expressions, and non-numeric strings.
    """
    text = _clean_spr_text(raw)
    if not text:
        return None

    mixed = _MIXED_RE.fullmatch(text)
    if mixed:
        whole = int(mixed.group(1))
        num = int(mixed.group(2))
        den = int(mixed.group(3))
        if den == 0:
            return None
        sign = -1 if mixed.group(1).startswith("-") else 1
        return Fraction(whole, 1) + sign * Fraction(num, den)

    # Collapse spaces around `/` for fractions like "1 / 2".
    compact = re.sub(r"\s*/\s*", "/", text)
    compact = re.sub(r"^([+-])\s+", r"\1", compact)

    frac = _FRACTION_RE.fullmatch(compact)
    if frac:
        try:
            num_dec = Decimal(frac.group(1))
            den_dec = Decimal(frac.group(2))
        except InvalidOperation:
            return None
        if den_dec == 0:
            return None
        return Fraction(num_dec) / Fraction(den_dec)

    if _DECIMAL_RE.fullmatch(compact):
        try:
            dec = Decimal(compact)
        except InvalidOperation:
            return None
        if not dec.is_finite():
            return None
        return Fraction(dec)

    return None


def _is_repeating_fraction(value: Fraction) -> bool:
    den = value.denominator
    while den % 2 == 0:
        den //= 2
    while den % 5 == 0:
        den //= 5
    return den != 1


def _decimal_places(raw: Any) -> int:
    text = _clean_spr_text(raw)
    text = re.sub(r"^([+-])\s+", r"\1", text)
    if "/" in text or "." not in text:
        return 0
    return len(text.split(".", 1)[1])


def spr_matches(response: Any, keys: list[Any] | None, accepted_variants: list[Any] | None = None) -> bool:
    """Return True if a student's Math SPR response equals any accepted key/variant."""
    resp_value = parse_sat_numeric(response)
    if resp_value is None:
        return False
    all_keys = [*(keys or []), *(accepted_variants or [])]
    if not all_keys:
        return False

    resp_decimals = _decimal_places(response)
    for key in all_keys:
        key_value = parse_sat_numeric(key)
        if key_value is None:
            continue
        if resp_value == key_value:
            return True
        # Digital SAT accepts truncated or rounded repeating decimals with at least 3 decimal digits
        # (e.g. 2/3 == 0.666 or 0.667 or .666 or .667).
        if _is_repeating_fraction(key_value) and resp_decimals >= 3:
            if abs(resp_value - key_value) <= Fraction(1, 1000):
                return True
    return False


def scale_sat_section(raw_correct: int | float, raw_max: int | float) -> int:
    """Convert raw section accuracy to a Digital SAT 200-800 scaled score in 10-point increments."""
    if not math.isfinite(raw_max) or raw_max <= 0:
        return SAT_SECTION_MIN
    if not math.isfinite(raw_correct) or raw_correct <= 0:
        return SAT_SECTION_MIN
    ratio = max(0.0, min(1.0, float(raw_correct) / float(raw_max)))
    raw_scaled = SAT_SECTION_MIN + ratio * (SAT_SECTION_MAX - SAT_SECTION_MIN)
    # Half-up rounding to the nearest 10-point increment.
    steps = math.floor((raw_scaled - SAT_SECTION_MIN) / SAT_SECTION_STEP + 0.5)
    scaled = SAT_SECTION_MIN + int(steps) * SAT_SECTION_STEP
    return max(SAT_SECTION_MIN, min(SAT_SECTION_MAX, scaled))


def calculate_sat(sections: list[dict], answers: dict[str, dict], *, full_test: bool = False) -> tuple[dict, dict]:
    """Deterministically grade a Digital SAT attempt (single module, single domain, or full 4-module mock)."""
    from .mock_scoring import correct as score_objective
    from .mock_scoring import trim

    aggregates: list[dict[str, Any]] = []
    projections: dict[str, dict[str, Any]] = {}

    for section in sections:
        skill = section["skill"]
        agg: dict[str, Any] = {
            "skill": skill,
            "domain": sat_domain_for_skill(skill),
            "score": 0,
            "max": 0,
            "answered": 0,
            "count": 0,
        }
        for group in section.get("groups") or []:
            for q in group.get("questions") or []:
                points = q.get("points", 1)
                agg["max"] += points
                agg["count"] += 1
                answer = answers.get(q["id"])
                response = (answer or {}).get("response", "")
                if answer and trim(str(response)):
                    agg["answered"] += 1
                qtype = q.get("type")
                keys = q.get("correctAnswers") or []
                variants = q.get("acceptedVariants") or []
                if qtype == "math_spr":
                    matches = bool(answer) and spr_matches(response, keys, variants)
                else:
                    matches = bool(answer) and score_objective(
                        qtype,
                        str(response),
                        keys,
                        word_limit=q.get("wordLimit"),
                        accepted_variants=variants,
                        answer_rule=q.get("answerRule"),
                        options=q.get("options"),
                    )
                score = points if matches else 0
                agg["score"] += score
                if answer:
                    projections[q["id"]] = {"isCorrect": matches, "score": score, "isGraded": True}
        aggregates.append(agg)

    raw_scores = {
        a["skill"]: {"score": a["score"], "max": a["max"], "answered": a["answered"]}
        for a in aggregates
    }
    modules_breakdown = {
        a["skill"]: {
            "domain": a["domain"],
            "rawScore": a["score"],
            "rawMax": a["max"],
            "answered": a["answered"],
            "accuracy": round(a["score"] / a["max"] * 100, 1) if a["max"] > 0 else 0.0,
        }
        for a in aggregates
    }

    rw_aggs = [a for a in aggregates if a["skill"] in SAT_RW_SKILLS and a["max"] > 0]
    math_aggs = [a for a in aggregates if a["skill"] in SAT_MATH_SKILLS and a["max"] > 0]

    rw_section = None
    if rw_aggs:
        rw_score = sum(a["score"] for a in rw_aggs)
        rw_max = sum(a["max"] for a in rw_aggs)
        rw_mods = [a["skill"] for a in rw_aggs]
        rw_section = {
            "scaledScore": scale_sat_section(rw_score, rw_max),
            "rawScore": rw_score,
            "rawMax": rw_max,
            "answered": sum(a["answered"] for a in rw_aggs),
            "accuracy": round(rw_score / rw_max * 100, 1) if rw_max > 0 else 0.0,
            "modules": rw_mods,
            "estimated": set(rw_mods) != set(SAT_RW_SKILLS),
        }

    math_section = None
    if math_aggs:
        math_score = sum(a["score"] for a in math_aggs)
        math_max = sum(a["max"] for a in math_aggs)
        math_mods = [a["skill"] for a in math_aggs]
        math_section = {
            "scaledScore": scale_sat_section(math_score, math_max),
            "rawScore": math_score,
            "rawMax": math_max,
            "answered": sum(a["answered"] for a in math_aggs),
            "accuracy": round(math_score / math_max * 100, 1) if math_max > 0 else 0.0,
            "modules": math_mods,
            "estimated": set(math_mods) != set(SAT_MATH_SKILLS),
        }

    is_full_sat = bool(rw_section and math_section)
    total_score = (rw_section["scaledScore"] + math_section["scaledScore"]) if is_full_sat else None

    sat_scores = {
        "totalScore": total_score,
        "readingWriting": rw_section,
        "math": math_section,
        "modules": modules_breakdown,
        "isFullSat": is_full_sat,
        "scoreVersion": SAT_SCORE_VERSION,
        "scaleMin": 400,
        "scaleMax": 1600,
    }

    result = {
        "status": "completed",
        "gradingSystem": "sat",
        "rawScores": raw_scores,
        "sectionBands": None,
        "overallBand": None,
        "cefrLevel": None,
        "standardScores": sat_scores,
        "satScores": sat_scores,
        "overallScore": total_score,
        "scoreMethod": "SAT_SCALED" if (full_test or is_full_sat) else "PRACTICE_PARTIAL",
        "scoreVersion": SAT_SCORE_VERSION,
        "isOfficial": False,
    }
    return result, projections


def sat_json_template(scope: str = "full") -> dict[str, Any]:
    """Return a clean, schema-1.0-compatible Digital SAT JSON template for instant authoring."""
    rw_m1 = {
        "key": "rw-m1",
        "skill": "rw_module_1",
        "title": SAT_MODULE_LABELS["rw_module_1"],
        "instructions": "Choose the best answer for each Reading and Writing question.",
        "durationMinutes": 32,
        "groups": [
            {
                "key": "rw-m1-g1",
                "title": "Module 1 Questions",
                "instructions": "Read the passage carefully and select the best choice.",
                "passageText": "In 2024, researchers studying urban microclimates found that tree canopies lowered afternoon street temperatures by up to 4 degrees Celsius compared with adjacent unshaded avenues.",
                "contentHtml": "",
                "contentLayout": "document",
                "audioScript": "",
                "questions": [
                    {
                        "key": "rw-m1-q1",
                        "number": 1,
                        "type": "multiple_choice",
                        "prompt": "Which choice best states the main finding of the study?",
                        "options": [
                            "Urban tree canopies significantly reduced afternoon street heat.",
                            "Street temperatures rose faster in parks than on avenues.",
                            "Researchers planted trees along every avenue in 2024.",
                            "Afternoon clouds had no effect on urban microclimates.",
                        ],
                        "correctAnswers": ["A"],
                        "acceptedVariants": [],
                        "points": 1,
                        "sourceRef": "rw-m1-q1",
                        "reviewExplanation": "The passage directly reports that tree canopies lowered afternoon street temperatures by up to 4 degrees Celsius.",
                    }
                ],
            }
        ],
    }
    rw_m2 = {
        "key": "rw-m2",
        "skill": "rw_module_2",
        "title": SAT_MODULE_LABELS["rw_module_2"],
        "instructions": "Choose the best answer for each Reading and Writing question.",
        "durationMinutes": 32,
        "groups": [
            {
                "key": "rw-m2-g1",
                "title": "Module 2 Questions",
                "instructions": "Choose the choice that conforms to the conventions of Standard English.",
                "passageText": "Although the manuscript was damaged by water, historians _____ able to reconstruct nearly every paragraph using multispectral imaging.",
                "contentHtml": "",
                "contentLayout": "document",
                "audioScript": "",
                "questions": [
                    {
                        "key": "rw-m2-q1",
                        "number": 1,
                        "type": "multiple_choice",
                        "prompt": "Which choice completes the text so that it conforms to the conventions of Standard English?",
                        "options": ["was", "were", "is", "has been"],
                        "correctAnswers": ["B"],
                        "acceptedVariants": [],
                        "points": 1,
                        "sourceRef": "rw-m2-q1",
                    }
                ],
            }
        ],
    }
    math_m1 = {
        "key": "math-m1",
        "skill": "math_module_1",
        "title": SAT_MODULE_LABELS["math_module_1"],
        "instructions": "Solve each problem. For student-produced response questions, enter a single number, decimal, or fraction.",
        "durationMinutes": 35,
        "groups": [
            {
                "key": "math-m1-g1",
                "title": "Module 1 Questions",
                "instructions": "Calculator allowed.",
                "passageText": "",
                "contentHtml": "",
                "contentLayout": "document",
                "audioScript": "",
                "questions": [
                    {
                        "key": "math-m1-q1",
                        "number": 1,
                        "type": "multiple_choice",
                        "prompt": "If 3x + 7 = 22, what is the value of x?",
                        "options": ["3", "5", "7", "15"],
                        "correctAnswers": ["B"],
                        "acceptedVariants": [],
                        "points": 1,
                        "sourceRef": "math-m1-q1",
                    },
                    {
                        "key": "math-m1-q2",
                        "number": 2,
                        "type": "math_spr",
                        "prompt": "If 4t = 2, what is the value of t? (Enter a decimal or fraction.)",
                        "options": [],
                        "correctAnswers": ["1/2"],
                        "acceptedVariants": ["0.5"],
                        "points": 1,
                        "sourceRef": "math-m1-q2",
                        "reviewExplanation": "Divide both sides by 4 to get t = 2/4 = 1/2 = 0.5.",
                    },
                ],
            }
        ],
    }
    math_m2 = {
        "key": "math-m2",
        "skill": "math_module_2",
        "title": SAT_MODULE_LABELS["math_module_2"],
        "instructions": "Solve each problem. For student-produced response questions, enter a single number, decimal, or fraction.",
        "durationMinutes": 35,
        "groups": [
            {
                "key": "math-m2-g1",
                "title": "Module 2 Questions",
                "instructions": "Calculator allowed.",
                "passageText": "",
                "contentHtml": "",
                "contentLayout": "document",
                "audioScript": "",
                "questions": [
                    {
                        "key": "math-m2-q1",
                        "number": 1,
                        "type": "multiple_choice",
                        "prompt": "A line has slope 2 and passes through (0, -3). What is its y-intercept?",
                        "options": ["-3", "-2", "2", "3"],
                        "correctAnswers": ["A"],
                        "acceptedVariants": [],
                        "points": 1,
                        "sourceRef": "math-m2-q1",
                    },
                    {
                        "key": "math-m2-q2",
                        "number": 2,
                        "type": "math_spr",
                        "prompt": "What is the positive solution to x^2 - 9 = 0?",
                        "options": [],
                        "correctAnswers": ["3"],
                        "acceptedVariants": [],
                        "points": 1,
                        "sourceRef": "math-m2-q2",
                    },
                ],
            }
        ],
    }

    by_scope = {
        "rw_module_1": ("practice", [rw_m1], "Digital SAT — Reading & Writing Module 1"),
        "rw_module_2": ("practice", [rw_m2], "Digital SAT — Reading & Writing Module 2"),
        "math_module_1": ("practice", [math_m1], "Digital SAT — Math Module 1"),
        "math_module_2": ("practice", [math_m2], "Digital SAT — Math Module 2"),
        "reading_writing": ("practice", [rw_m1, rw_m2], "Digital SAT — Reading & Writing Practice"),
        "math": ("practice", [math_m1, math_m2], "Digital SAT — Math Practice"),
        "full": ("full_mock", [rw_m1, rw_m2, math_m1, math_m2], "Digital SAT Practice Test 1"),
    }
    profile, sections, title = by_scope.get(scope, by_scope["full"])
    slug = scope.replace("_", "-")
    return {
        "schemaVersion": "1.0",
        "packageId": f"digital-sat-{slug}-template",
        "revision": 1,
        "profile": profile,
        "source": {
            "kind": "original_practice",
            "label": "Digital SAT Template",
            "notes": "Replace sample questions with your SAT content before publishing.",
        },
        "exam": {
            "type": "sat",
            "title": title,
            "description": "Digital SAT practice exam with automatic 400–1600 scoring.",
            "level": "Digital SAT",
            "isDemo": False,
            "price": 0,
            "isFreeForApproved": True,
            "sections": sections,
        },
        "media": [],
        "reviewIssues": [],
    }


def expand_shorthand_sat_package(pkg: Any) -> Any:
    """Allow teachers to paste a concise SAT JSON payload and normalize it into schema-1.0.

    Accepted shorthand shape:
    {
      "title": "SAT Mock 1",
      "profile": "full_mock" | "practice",   # optional; inferred from 4 modules vs <4
      "modules": [
        {
          "skill": "rw_module_1" | "rw_module_2" | "math_module_1" | "math_module_2",
          "durationMinutes": 32,             # optional; defaults to 32 / 35
          "title": "...",                    # optional
          "questions": [
            {
              "number": 1,                   # optional; auto-numbered 1..N
              "type": "multiple_choice" | "math_spr",
              "passageText": "...",          # optional; creates/groups stimulus
              "prompt": "...",
              "options": ["...", ...],       # required for MCQ, omitted/[] for math_spr
              "correctAnswers": ["A"] | ["0.5"],  # or singular "answer": "A" / "0.5"
              "acceptedVariants": [],
              "reviewExplanation": "..."
            }
          ]
        }
      ]
    }
    """
    if not isinstance(pkg, dict) or "schemaVersion" in pkg or not isinstance(pkg.get("modules"), list):
        return pkg

    raw_modules = pkg["modules"]
    title = str(pkg.get("title") or "Digital SAT Practice").strip()
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:50] or "sat-import"
    if not slug[0].isalpha():
        slug = f"sat-{slug}"

    sections = []
    present_skills = set()
    for mi, mod in enumerate(raw_modules):
        if not isinstance(mod, dict):
            continue
        skill = mod.get("skill")
        if skill in SAT_SKILLS:
            present_skills.add(skill)
        sec_key = f"sat-sec-{mi + 1}"
        duration = mod.get("durationMinutes", SAT_MODULE_MINUTES.get(skill, 32))
        sec_title = mod.get("title") or SAT_MODULE_LABELS.get(skill, f"Module {mi + 1}")
        sec_instr = mod.get("instructions") or ""

        groups = []
        raw_groups = mod.get("groups")
        if isinstance(raw_groups, list):
            for gi, grp in enumerate(raw_groups):
                if not isinstance(grp, dict):
                    continue
                g_key = grp.get("key") or f"{sec_key}-g{gi + 1}"
                qs = []
                for qi, q in enumerate(grp.get("questions") or []):
                    if not isinstance(q, dict):
                        continue
                    qs.append(_normalize_shorthand_question(q, f"{g_key}-q{qi + 1}", qi + 1))
                groups.append({
                    "key": g_key,
                    "title": grp.get("title") or f"{sec_title} — Set {gi + 1}",
                    "instructions": grp.get("instructions") or "",
                    "passageText": grp.get("passageText") or "",
                    "contentHtml": grp.get("contentHtml") or "",
                    "contentLayout": grp.get("contentLayout") or "document",
                    "audioScript": "",
                    "questions": qs,
                })
        else:
            raw_qs = mod.get("questions") or []
            # Group questions that share no passage into one group, or separate per-question passages cleanly.
            for qi, q in enumerate(raw_qs):
                if not isinstance(q, dict):
                    continue
                passage = q.get("passageText") or ""
                norm_q = _normalize_shorthand_question(q, f"{sec_key}-q{qi + 1}", qi + 1)
                if passage or not groups or groups[-1]["passageText"]:
                    groups.append({
                        "key": f"{sec_key}-g{len(groups) + 1}",
                        "title": q.get("groupTitle") or (f"Question {norm_q['number']}" if passage else f"{sec_title} Questions"),
                        "instructions": q.get("instructions") or "",
                        "passageText": passage,
                        "contentHtml": "",
                        "contentLayout": "document",
                        "audioScript": "",
                        "questions": [norm_q],
                    })
                else:
                    groups[-1]["questions"].append(norm_q)

        sections.append({
            "key": mod.get("key") or sec_key,
            "skill": skill,
            "title": sec_title,
            "instructions": sec_instr,
            "durationMinutes": duration,
            "groups": groups,
        })

    inferred_profile = "full_mock" if set(SAT_SKILLS).issubset(present_skills) else "practice"
    profile = pkg.get("profile") if pkg.get("profile") in ("practice", "full_mock") else inferred_profile

    return {
        "schemaVersion": "1.0",
        "packageId": pkg.get("packageId") or slug,
        "revision": pkg.get("revision") if isinstance(pkg.get("revision"), int) and pkg["revision"] >= 1 else 1,
        "profile": profile,
        "source": pkg.get("source") if isinstance(pkg.get("source"), dict) else {
            "kind": "original_practice",
            "label": "SAT JSON Import",
        },
        "exam": {
            "type": "sat",
            "title": title,
            "description": str(pkg.get("description") or ""),
            "level": str(pkg.get("level") or "Digital SAT"),
            "isDemo": bool(pkg.get("isDemo", False)),
            "price": pkg.get("price", 0),
            "isFreeForApproved": bool(pkg.get("isFreeForApproved", True)),
            "sections": sections,
        },
        "media": pkg.get("media") if isinstance(pkg.get("media"), list) else [],
        "reviewIssues": pkg.get("reviewIssues") if isinstance(pkg.get("reviewIssues"), list) else [],
    }


def _normalize_shorthand_question(q: dict[str, Any], default_key: str, default_number: int) -> dict[str, Any]:
    qtype = q.get("type")
    options = q.get("options")
    if not qtype:
        qtype = "multiple_choice" if isinstance(options, list) and len(options) >= 2 else "math_spr"
    if qtype == "math_spr":
        options = []
    elif not isinstance(options, list):
        options = []

    raw_correct = q.get("correctAnswers")
    if raw_correct is None and "answer" in q:
        ans = q["answer"]
        raw_correct = ans if isinstance(ans, list) else [str(ans)]
    if isinstance(raw_correct, list):
        correct = [str(item) for item in raw_correct]
    elif raw_correct is not None:
        correct = [str(raw_correct)]
    else:
        correct = []

    variants = q.get("acceptedVariants")
    if isinstance(variants, list):
        variants = [str(item) for item in variants]
    else:
        variants = []

    out: dict[str, Any] = {
        "key": q.get("key") or default_key,
        "number": q.get("number") if isinstance(q.get("number"), int) else default_number,
        "type": qtype,
        "prompt": str(q.get("prompt") or ""),
        "options": options,
        "correctAnswers": correct,
        "acceptedVariants": variants,
        "points": q.get("points") if isinstance(q.get("points"), int) else 1,
        "sourceRef": str(q.get("sourceRef") or q.get("key") or default_key),
    }
    if q.get("reviewExplanation"):
        out["reviewExplanation"] = str(q["reviewExplanation"])
    if q.get("skillTags"):
        out["skillTags"] = q["skillTags"]
    return out
