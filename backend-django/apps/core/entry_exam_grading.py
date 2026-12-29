"""Semantic AI Translation Grading & Attempt Lifecycle for the 4-Part IELTS Entry Exam.

- Deterministic auto-grading for Part C (Grammar, incl. multi-gap + contraction/whitespace normalization)
  and Part D (Reading TRUE / FALSE / NOT GIVEN).
- Batched semantic UZ -> EN translation grading for Part A & Part B (0.0 to 2.0 marks in 0.5 steps)
  via OpenRouter (`OPENROUTER_MODEL=deepseek/deepseek-v4.1-flash-1214` with automatic fallback to
  `OPENROUTER_FREE_MODELS`), executed safely in `assessment-worker` so HTTP requests never time out.
- Safe offline fallback when OpenRouter is unconfigured or unavailable (zero crashes, zero pity marks).
- Teacher override per sentence with automatic recalculation of totalScore, percent, and passed.
"""
from __future__ import annotations

import logging
import math
import os
import re
from datetime import timedelta
from typing import Any
from uuid import uuid4

from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from apps.core.models import EntryExamAttempt
from apps.legacy_schema.models import Group, StudentProfile, Test
from common.api.exceptions import ContractAPIException

from . import entry_exam, general_english_checker, openrouter_free

logger = logging.getLogger(__name__)

DEFAULT_ENTRY_TRANSLATION_MODEL = "deepseek/deepseek-v4.1-flash-1214"
TRANSLATION_BATCH_SIZE = 15
ENTRY_LEASE_MINUTES = 10

_WS_RE = re.compile(r"\s+")
_PUNCT_RE = re.compile(r"[^a-z0-9'\s-]+")
_GIBBERISH_RE = re.compile(r"^[^a-zA-Z]*$|(.)\1{4,}")
_UZBEK_HINT_WORDS = {
    "va", "uchun", "bilan", "qiladi", "qildi", "edi", "kerak", "mumkin", "yilda",
    "soni", "oshdi", "kamaydi", "ushbu", "barcha", "hukumatlar", "talabalar",
    "mamlakatda", "bo'yicha", "o'rtacha", "haqida", "lekin", "biroq", "chunki",
}

# Synonym groups used ONLY in offline deterministic fallback (when AI is unavailable)
# so obvious IELTS Task 1/2 synonyms are recognized even completely offline.
_OFFLINE_SYNONYM_GROUPS: tuple[set[str], ...] = (
    {"show", "shows", "illustrate", "illustrates", "depict", "depicts", "present", "presents", "display", "displays"},
    {"rise", "rose", "increase", "increased", "grow", "grew", "climb", "climbed", "surge", "surged"},
    {"fall", "fell", "drop", "dropped", "decline", "declined", "decrease", "decreased"},
    {"sharply", "dramatically", "steeply", "rapidly", "markedly", "significantly", "considerably"},
    {"steadily", "gradually", "consistently"},
    {"graph", "chart", "diagram"},
    {"car", "cars", "vehicle", "vehicles", "automobile", "automobiles"},
    {"money", "funds", "budget", "resources"},
    {"should", "ought", "must", "need"},
    {"advantages", "benefits", "merits"},
    {"disadvantages", "drawbacks", "downsides"},
    {"children", "kids", "youth", "young"},
    {"people", "individuals", "citizens"},
    {"important", "crucial", "vital", "essential", "beneficial", "advantageous"},
    {"replace", "substitute"},
    {"completely", "fully", "entirely", "totally"},
    {"harm", "damage", "hurt", "negatively"},
    {"reduce", "decrease", "lower", "cut", "minimize"},
)

_OFFLINE_CANONICAL_SYNONYM: dict[str, str] = {}
for _idx, _group in enumerate(_OFFLINE_SYNONYM_GROUPS):
    _canon = f"syn{_idx}"
    for _word in _group:
        _OFFLINE_CANONICAL_SYNONYM[_word] = _canon


def entry_translation_models() -> list[str]:
    """Return ordered OpenRouter model chain: DeepSeek v4.1 Flash primary + OPENROUTER_FREE_MODELS fallback."""
    primary = (
        os.environ.get("OPENROUTER_EVAL_MODEL")
        or os.environ.get("OPENROUTER_MODEL")
        or DEFAULT_ENTRY_TRANSLATION_MODEL
    ).strip() or DEFAULT_ENTRY_TRANSLATION_MODEL
    chain = [primary]
    for model in openrouter_free.free_models():
        if model not in chain:
            chain.append(model)
    return chain


def snap_half(value: Any, *, maximum: float = 2.0) -> float:
    """Clamp a finite numeric score to [0.0, maximum] rounded to nearest 0.5."""
    try:
        num = float(value)
    except (TypeError, ValueError):
        return 0.0
    if not math.isfinite(num):
        return 0.0
    clamped = max(0.0, min(float(maximum), num))
    return math.floor(clamped * 2.0 + 0.5) / 2.0


def verdict_for_score(score: float, max_score: float = 2.0) -> str:
    if max_score <= 0:
        return "incorrect"
    ratio = score / max_score
    if ratio >= 0.75:
        return "correct"
    if ratio >= 0.25:
        return "partial"
    return "incorrect"


def _normalize_grammar_text(value: str) -> str:
    return general_english_checker._expand_contractions(value or "")


def _is_grammar_answer_correct(user_val: str, accepted: list[str]) -> bool:
    norm_u = general_english_checker._normalize_token(user_val)
    if not norm_u:
        return False
    exp_u = _normalize_grammar_text(user_val)
    for key in accepted:
        if norm_u == general_english_checker._normalize_token(key) or exp_u == _normalize_grammar_text(key):
            return True
    return False


def _extract_multi_gap_answers(item: dict[str, Any], answers: dict[str, Any]) -> list[str]:
    qid = str(item.get("id") or "")
    gaps = item.get("gaps") or []
    raw_direct = answers.get(qid)
    if isinstance(raw_direct, list):
        return [str(raw_direct[i] if i < len(raw_direct) else "").strip() for i in range(len(gaps))]
    if isinstance(raw_direct, dict):
        return [
            str(raw_direct.get(str(g.get("id") or "")) or raw_direct.get(str(idx)) or "").strip()
            for idx, g in enumerate(gaps)
        ]
    out: list[str] = []
    for idx, gap in enumerate(gaps):
        gid = str(gap.get("id") or f"{qid}-g{idx + 1}")
        val = (
            answers.get(gid)
            if answers.get(gid) is not None
            else answers.get(f"{qid}::{idx}")
            if answers.get(f"{qid}::{idx}") is not None
            else answers.get(f"{qid}__{idx}")
        )
        out.append(str(val or "").strip())
    if not any(out) and isinstance(raw_direct, str) and "|" in raw_direct:
        parts = [p.strip() for p in raw_direct.split("|")]
        return [parts[i] if i < len(parts) else "" for i in range(len(gaps))]
    return out


def grade_entry_part_c(items: list[dict[str, Any]], answers: dict[str, Any]) -> dict[str, Any]:
    """Deterministically grade Part C (Grammar) with multi-gap and contraction/whitespace normalization."""
    ans_map = answers if isinstance(answers, dict) else {}
    graded_items: list[dict[str, Any]] = []
    score_sum = 0.0
    max_sum = 0.0

    for idx, q in enumerate(items):
        qid = str(q.get("id") or f"pc-{idx + 1}")
        kind = str(q.get("kind") or "gap_fill").strip().lower()
        prompt = str(q.get("prompt") or "")
        subsection = str(q.get("subsection") or "tenses")
        subsection_label = str(
            q.get("subsectionLabel")
            or entry_exam.GRAMMAR_SUBSECTION_LABELS.get(subsection)
            or subsection.replace("_", " ").title()
        )
        explanation = str(q.get("explanation") or "")

        if kind == "multi_gap" and isinstance(q.get("gaps"), list) and q["gaps"]:
            gaps = q["gaps"]
            user_vals = _extract_multi_gap_answers(q, ans_map)
            gap_results: list[dict[str, Any]] = []
            item_score = 0.0
            canonical_list: list[str] = []
            for g_idx, gap in enumerate(gaps):
                accepted = entry_exam._split_answers(gap.get("correctAnswers") or gap.get("correctAnswer"))
                canonical = accepted[0] if accepted else ""
                canonical_list.append(canonical)
                u_val = user_vals[g_idx] if g_idx < len(user_vals) else ""
                ok = _is_grammar_answer_correct(u_val, accepted)
                if ok:
                    item_score += 1.0
                gap_results.append(
                    {
                        "id": str(gap.get("id") or f"{qid}-g{g_idx + 1}"),
                        "label": str(gap.get("label") or f"Gap {g_idx + 1}"),
                        "userAnswer": u_val,
                        "correctAnswer": canonical,
                        "isCorrect": ok,
                    }
                )
            item_max = float(len(gaps))
            score_sum += item_score
            max_sum += item_max
            graded_items.append(
                {
                    "id": qid,
                    "subsection": subsection,
                    "subsectionLabel": subsection_label,
                    "kind": "multi_gap",
                    "prompt": prompt,
                    "userAnswer": user_vals,
                    "correctAnswer": canonical_list,
                    "gaps": gap_results,
                    "isCorrect": item_score == item_max,
                    "score": item_score,
                    "maxScore": item_max,
                    "explanation": explanation,
                }
            )
            continue

        user_val = str(ans_map.get(qid) or "").strip()
        accepted = entry_exam._split_answers(q.get("correctAnswers") or q.get("correctAnswer"))
        canonical = accepted[0] if accepted else ""
        item_max = float(max(1, int(q.get("points", 1) or 1)))
        if kind == "error_correction":
            res = general_english_checker.check_sentence(user_val, accepted, use_ai_fallback=False)
            ok = bool(res["isCorrect"])
            item_explanation = explanation or str(res.get("explanation") or "")
        else:
            ok = _is_grammar_answer_correct(user_val, accepted)
            item_explanation = explanation or general_english_checker._infer_gap_explanation(prompt, user_val, canonical, ok)

        item_score = item_max if ok else 0.0
        score_sum += item_score
        max_sum += item_max
        graded_items.append(
            {
                "id": qid,
                "subsection": subsection,
                "subsectionLabel": subsection_label,
                "kind": kind,
                "prompt": prompt,
                "userAnswer": user_val,
                "correctAnswer": canonical,
                "acceptedAnswers": accepted,
                "isCorrect": ok,
                "score": item_score,
                "maxScore": item_max,
                "explanation": item_explanation,
            }
        )

    return {
        "score": round(score_sum, 2),
        "maxScore": round(max_sum, 2),
        "items": graded_items,
    }


def grade_entry_part_d(part_d: dict[str, Any], answers: dict[str, Any]) -> dict[str, Any]:
    """Deterministically grade Part D (Reading Comprehension: TFNG / MCQ / Short Answer)."""
    ans_map = answers if isinstance(answers, dict) else {}
    questions = (part_d.get("questions") or []) if isinstance(part_d, dict) else []
    graded_items: list[dict[str, Any]] = []
    score_sum = 0.0

    for idx, q in enumerate(questions):
        qid = str(q.get("id") or f"pd-{idx + 1}")
        kind = str(q.get("kind") or "tfng").strip().lower()
        prompt = str(q.get("prompt") or "")
        raw_user = str(ans_map.get(qid) or "").strip()
        accepted = entry_exam._split_answers(q.get("correctAnswers") or q.get("correctAnswer"))
        canonical = accepted[0] if accepted else ""

        if kind in {"tfng", "true_false_notgiven"}:
            norm_user = entry_exam._normalize_tfng_answer(raw_user) if raw_user else ""
            norm_accepted = [entry_exam._normalize_tfng_answer(a) for a in accepted]
            canonical = norm_accepted[0] if norm_accepted else canonical
            ok = bool(norm_user) and norm_user in norm_accepted
            display_user = norm_user
            accepted_out = norm_accepted
        else:
            ok = _is_grammar_answer_correct(raw_user, accepted)
            display_user = raw_user
            accepted_out = accepted

        item_score = 1.0 if ok else 0.0
        score_sum += item_score
        graded_items.append(
            {
                "id": qid,
                "kind": "tfng" if kind in {"tfng", "true_false_notgiven"} else kind,
                "prompt": prompt,
                "userAnswer": display_user,
                "correctAnswer": canonical,
                "acceptedAnswers": accepted_out,
                "isCorrect": ok,
                "score": item_score,
                "maxScore": 1.0,
                "explanation": str(q.get("explanation") or ""),
            }
        )

    return {
        "score": round(score_sum, 2),
        "maxScore": float(len(graded_items)),
        "items": graded_items,
    }


def _looks_untranslated_or_gibberish(student_text: str, source_text: str) -> tuple[bool, str]:
    cleaned = _WS_RE.sub(" ", (student_text or "").strip())
    if not cleaned:
        return True, "No translation entered."
    if len(cleaned) < 2 or _GIBBERISH_RE.search(cleaned):
        return True, "Answer is gibberish or contains no valid English words."
    norm_student = general_english_checker._normalize_translation_text(cleaned, "uz_to_en")
    norm_source = general_english_checker._normalize_translation_text(source_text, "en_to_uz")
    if norm_source and norm_student == norm_source:
        return True, "Sentence was copied in Uzbek without translating into English."
    tokens = [t for t in _PUNCT_RE.sub(" ", cleaned.lower()).split() if t]
    if not tokens:
        return True, "No recognizable English words."
    uz_hits = sum(1 for tok in tokens if tok in _UZBEK_HINT_WORDS)
    if len(tokens) >= 3 and (uz_hits / len(tokens)) >= 0.45:
        return True, "Response remains primarily in Uzbek rather than English."
    return False, ""


def _offline_grade_translation_item(
    item: dict[str, Any],
    student_answer: str,
    part_key: str,
) -> dict[str, Any]:
    """Deterministic synonym-aware offline fallback (never crashes, never awards pity marks)."""
    qid = str(item.get("id") or "")
    source_text = str(item.get("sourceText") or "")
    refs = general_english_checker.normalize_known_reference_answers(
        entry_exam._split_answers(item.get("referenceAnswers") or item.get("correctAnswers"))
    )
    model_translation = refs[0] if refs else ""
    max_score = float(item.get("maxScore", 2) or 2)
    cleaned = _WS_RE.sub(" ", (student_answer or "").strip())

    invalid_flag, invalid_reason = _looks_untranslated_or_gibberish(cleaned, source_text)
    if invalid_flag:
        return {
            "id": qid,
            "part": part_key,
            "sourceText": source_text,
            "userAnswer": cleaned,
            "score": 0.0,
            "scorePercent": 0,
            "maxScore": max_score,
            "verdict": "unanswered" if not cleaned else "incorrect",
            "modelTranslation": model_translation,
            "feedback": invalid_reason,
            "errorHighlights": [],
            "source": "offline_deterministic",
            "gradedBy": "auto",
            "numericMismatch": None,
        }

    norm_student = general_english_checker._normalize_translation_text(cleaned, "uz_to_en")
    for ref in refs:
        if norm_student == general_english_checker._normalize_translation_text(ref, "uz_to_en"):
            return {
                "id": qid,
                "part": part_key,
                "sourceText": source_text,
                "userAnswer": cleaned,
                "score": max_score,
                "scorePercent": 100,
                "maxScore": max_score,
                "verdict": "correct",
                "modelTranslation": ref,
                "feedback": "Accurate and natural English translation.",
                "errorHighlights": [],
                "source": "offline_deterministic",
                "gradedBy": "auto",
                "numericMismatch": None,
            }

    det = general_english_checker._evaluate_deterministic_translation(
        cleaned,
        refs,
        "uz_to_en",
        source_text,
        graded_by="fallback",
    )
    ratio = float(det.get("score") or 0.0)
    if det.get("numericMismatch"):
        score = min(snap_half(max_score * ratio, maximum=max_score), snap_half(max_score * 0.25, maximum=max_score))
    elif ratio >= 0.90:
        score = max_score
    elif ratio >= 0.72:
        score = snap_half(max_score * 0.75, maximum=max_score)
    elif ratio >= 0.45:
        score = snap_half(max_score * 0.5, maximum=max_score)
    elif ratio >= 0.28:
        score = snap_half(max_score * 0.25, maximum=max_score)
    else:
        score = 0.0

    _, rule_issues = general_english_checker._apply_rule_engine(cleaned)
    highlights = [
        {
            "original": str(i.get("original") or ""),
            "corrected": str(i.get("corrected") or ""),
            "reason": str(i.get("explanation") or ""),
        }
        for i in rule_issues
        if i.get("category") not in {"capitalization", "punctuation"}
    ]
    verdict = "incorrect" if det.get("numericMismatch") else verdict_for_score(score, max_score)
    return {
        "id": qid,
        "part": part_key,
        "sourceText": source_text,
        "userAnswer": cleaned,
        "score": score,
        "scorePercent": round((score / max_score) * 100) if max_score > 0 else 0,
        "maxScore": max_score,
        "verdict": verdict,
        "modelTranslation": model_translation,
        "feedback": str(det.get("explanation") or "Review translation accuracy and grammar."),
        "errorHighlights": highlights,
        "source": "offline_deterministic",
        "gradedBy": "fallback",
        "numericMismatch": det.get("numericMismatch"),
    }


TRANSLATION_GRADER_SYSTEM_PROMPT = """You are a strict, fair, certified bilingual Uzbek-to-English IELTS Writing Examiner grading an IELTS Entry Exam translation section.

CRITICAL GRADING RULES:
1. SYNONYMS & PARAPHRASES ARE FULLY ACCEPTED:
   - Accept ALL valid English synonyms, natural paraphrases, and equivalent grammar structures (e.g. "sharply" = "dramatically" = "steeply", "shows" = "illustrates" = "depicts", "rose" = "increased" = "grew", "in contrast" = "by contrast", "should" = "ought to").
   - NEVER penalize a student just because their wording differs from the reference translation when the meaning is accurate and the English is natural and grammatical.
2. STRICT, HONEST 0.5-STEP SCORING (0.0 to 2.0 marks per sentence):
   - 2.0: Accurate meaning + natural, grammatically correct English (all valid synonyms fully accepted).
   - 1.5: Accurate meaning with 1 minor slip (article, preposition, spelling, or minor punctuation).
   - 1.0: Understandable meaning but noticeable grammar, tense, or lexical error.
   - 0.5: Partially conveys meaning with major grammar or meaning errors, OR factual number/percentage/fraction/year error.
   - 0.0: Wrong meaning, opposite meaning, untranslated Uzbek, gibberish, or blank. NEVER award pity marks.
3. OUTPUT FORMAT — return ONLY valid JSON:
{
  "items": [
    {
      "id": "<item id>",
      "score": 0.0 | 0.5 | 1.0 | 1.5 | 2.0,
      "maxScore": 2,
      "verdict": "correct" | "partial" | "incorrect",
      "modelTranslation": "<natural IELTS-grade English translation>",
      "feedback": "<concise 1-sentence justification>",
      "errorHighlights": [
        { "original": "<wrong phrase from student>", "corrected": "<corrected phrase>", "reason": "<brief grammar/meaning reason>" }
      ]
    }
  ]
}
Every submitted item id MUST appear exactly once in "items". Use an empty array [] for errorHighlights when score is 2.0."""


def _validate_batch_ai_response(parsed: dict[str, Any], expected_ids: set[str]) -> dict[str, dict[str, Any]]:
    raw_items = parsed.get("items")
    if not isinstance(raw_items, list):
        raise ValueError("missing items array")
    by_id: dict[str, dict[str, Any]] = {}
    for entry in raw_items:
        if not isinstance(entry, dict):
            continue
        item_id = str(entry.get("id") or "").strip()
        if item_id in expected_ids:
            by_id[item_id] = entry
    if len(by_id) < len(expected_ids):
        raise ValueError("incomplete translation grading batch")
    return by_id


def grade_translation_batch(
    items: list[dict[str, Any]],
    answers: dict[str, Any],
    *,
    part_key: str,
    transport=None,
    models: list[str] | None = None,
) -> dict[str, Any]:
    """Grade Part A or Part B UZ->EN translations in batched JSON calls via OpenRouter DeepSeek + free fallback."""
    ans_map = answers if isinstance(answers, dict) else {}
    results_by_id: dict[str, dict[str, Any]] = {}
    to_grade_ai: list[dict[str, Any]] = []
    models_used: list[str] = []

    for idx, item in enumerate(items):
        qid = str(item.get("id") or f"{part_key}-{idx + 1}")
        source_text = str(item.get("sourceText") or "")
        refs = general_english_checker.normalize_known_reference_answers(
            entry_exam._split_answers(item.get("referenceAnswers") or item.get("correctAnswers"))
        )
        max_score = float(item.get("maxScore", 2) or 2)
        cleaned = _WS_RE.sub(" ", str(ans_map.get(qid) or "").strip())

        invalid_flag, invalid_reason = _looks_untranslated_or_gibberish(cleaned, source_text)
        if invalid_flag:
            results_by_id[qid] = {
                "id": qid,
                "part": part_key,
                "sourceText": source_text,
                "userAnswer": cleaned,
                "score": 0.0,
                "scorePercent": 0,
                "maxScore": max_score,
                "verdict": "unanswered" if not cleaned else "incorrect",
                "modelTranslation": refs[0] if refs else "",
                "feedback": invalid_reason,
                "errorHighlights": [],
                "source": "deterministic_zero",
                "gradedBy": "auto",
                "numericMismatch": None,
            }
            continue

        to_grade_ai.append(
            {
                "id": qid,
                "sourceText": source_text,
                "referenceAnswers": refs,
                "studentAnswer": cleaned,
                "maxScore": max_score,
            }
        )

    chain = list(models) if models else entry_translation_models()
    timeout_s = float(os.environ.get("OPENROUTER_TRANSLATION_TIMEOUT", "25") or 25)

    for start in range(0, len(to_grade_ai), TRANSLATION_BATCH_SIZE):
        chunk = to_grade_ai[start : start + TRANSLATION_BATCH_SIZE]
        expected_ids = {c["id"] for c in chunk}
        user_payload = {
            "part": "Writing Task 1 Translation" if part_key == "partA" else "Writing Task 2 Translation",
            "items": [
                {
                    "id": c["id"],
                    "uzbekSource": c["sourceText"],
                    "referenceTranslations": c["referenceAnswers"][:3],
                    "studentTranslation": c["studentAnswer"],
                    "maxScore": c["maxScore"],
                }
                for c in chunk
            ],
        }
        messages = [
            {"role": "system", "content": TRANSLATION_GRADER_SYSTEM_PROMPT},
            {"role": "user", "content": openrouter_free.json.dumps(user_payload, ensure_ascii=False)},
        ]
        ai_by_id: dict[str, dict[str, Any]] | None = None
        model_used = ""
        try:
            outcome = openrouter_free.chat_json(
                messages,
                models=chain,
                max_tokens=3000,
                temperature=0.1,
                timeout=timeout_s,
                title="BestWay Entry Exam Translation Grader",
                transport=transport,
                validator=lambda raw, exp=expected_ids: _validate_batch_ai_response(raw, exp),
            )
            ai_by_id = outcome["result"]
            model_used = str(outcome.get("model") or "")
            if model_used and model_used not in models_used:
                models_used.append(model_used)
        except Exception as exc:
            logger.warning("Entry exam AI translation batch failed (%s); using offline deterministic fallback", exc)

        for c in chunk:
            qid = c["id"]
            max_score = float(c["maxScore"])
            if ai_by_id and qid in ai_by_id:
                raw_entry = ai_by_id[qid]
                score = snap_half(raw_entry.get("score", 0.0), maximum=max_score)
                numeric_check = general_english_checker.check_numeric_consistency(
                    c["studentAnswer"], c["sourceText"], c["referenceAnswers"]
                )
                if numeric_check["hasMismatch"]:
                    score = min(score, snap_half(max_score * 0.25, maximum=max_score))

                raw_verdict = str(raw_entry.get("verdict") or "").strip().lower()
                verdict = raw_verdict if raw_verdict in {"correct", "partial", "incorrect"} else verdict_for_score(score, max_score)
                if numeric_check["hasMismatch"] or score == 0.0:
                    verdict = "incorrect"
                elif score >= max_score:
                    verdict = "correct"
                elif score < max_score and verdict == "correct":
                    verdict = verdict_for_score(score, max_score)

                raw_highlights = raw_entry.get("errorHighlights") if isinstance(raw_entry.get("errorHighlights"), list) else []
                clean_highlights = [
                    {
                        "original": str(h.get("original") or "").strip(),
                        "corrected": str(h.get("corrected") or "").strip(),
                        "reason": str(h.get("reason") or h.get("explanation") or "").strip(),
                    }
                    for h in raw_highlights
                    if isinstance(h, dict) and (h.get("original") or h.get("corrected"))
                ]
                model_tr = str(raw_entry.get("modelTranslation") or (c["referenceAnswers"][0] if c["referenceAnswers"] else "")).strip()
                raw_feedback = str(raw_entry.get("feedback") or "").strip()
                feedback = general_english_checker._clean_translation_feedback(raw_feedback, model_tr)
                if numeric_check["hasMismatch"]:
                    note = numeric_check["reasons"][0]
                    if note.lower() not in feedback.lower():
                        feedback = f"{note} {feedback}".strip() if feedback else note
                if not feedback:
                    if verdict == "correct":
                        feedback = "Accurate translation."
                    elif verdict == "partial":
                        feedback = "Partially accurate translation; check grammar and wording."
                    else:
                        feedback = "Translation does not accurately convey the source meaning."
                results_by_id[qid] = {
                    "id": qid,
                    "part": part_key,
                    "sourceText": c["sourceText"],
                    "userAnswer": c["studentAnswer"],
                    "score": score,
                    "scorePercent": round((score / max_score) * 100) if max_score > 0 else 0,
                    "maxScore": max_score,
                    "verdict": verdict,
                    "modelTranslation": model_tr,
                    "feedback": feedback,
                    "errorHighlights": clean_highlights,
                    "source": "openrouter_ai",
                    "gradedBy": "ai",
                    "model": model_used,
                    "numericMismatch": numeric_check["reasons"][0] if numeric_check["hasMismatch"] else None,
                }
            else:
                orig_item = next(
                    (it for i, it in enumerate(items) if str(it.get("id") or f"{part_key}-{i + 1}") == qid),
                    {"id": qid, "sourceText": c["sourceText"], "referenceAnswers": c["referenceAnswers"], "maxScore": c["maxScore"]},
                )
                results_by_id[qid] = _offline_grade_translation_item(orig_item, c["studentAnswer"], part_key)

    ordered = [results_by_id[str(it.get("id") or f"{part_key}-{i + 1}")] for i, it in enumerate(items)]
    score_sum = round(sum(float(it["score"]) for it in ordered), 2)
    max_sum = round(sum(float(it["maxScore"]) for it in ordered), 2)
    return {
        "score": score_sum,
        "maxScore": max_sum,
        "items": ordered,
        "modelsUsed": models_used,
    }


def _is_ge_attempt(eval_data: dict[str, Any]) -> bool:
    if str(eval_data.get("examSubtype") or "").lower() == "general_english":
        return True
    parts = eval_data.get("parts") or {}
    return any(k in parts for k in ("grammar", "reading", "writing")) and "partA" not in parts


def _all_attempt_items(parts: dict[str, Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for pk in ("grammar", "reading", "writing", "partA", "partB", "partC", "partD"):
        block = parts.get(pk)
        if isinstance(block, dict) and isinstance(block.get("items"), list):
            for it in block["items"]:
                if isinstance(it, dict):
                    out.append(it)
    return out


def _count_appeals_and_fallbacks(parts: dict[str, Any]) -> tuple[int, int, int]:
    pending_appeals = 0
    resolved_appeals = 0
    fallback_items = 0
    for it in _all_attempt_items(parts):
        a_status = str(it.get("appealStatus") or "none").lower()
        if a_status == "pending":
            pending_appeals += 1
        elif a_status in ("accepted", "rejected"):
            resolved_appeals += 1
        graded_by = str(it.get("gradedBy") or "").lower()
        orig_graded_by = str(it.get("originalGradedBy") or "").lower()
        if graded_by == "fallback" or (graded_by != "teacher" and orig_graded_by == "fallback"):
            fallback_items += 1
    return pending_appeals, resolved_appeals, fallback_items


def _recalculate_attempt_totals(attempt: EntryExamAttempt) -> None:
    eval_data = dict(attempt.evaluation_json or {})
    parts = dict(eval_data.get("parts") or {})

    if _is_ge_attempt(eval_data):
        grammar_block = dict(parts.get("grammar") or {})
        reading_block = dict(parts.get("reading") or {})
        writing_block = dict(parts.get("writing") or {})
        grammar_items = list(grammar_block.get("items") or [])
        reading_items = list(reading_block.get("items") or [])
        writing_items = list(writing_block.get("items") or [])

        g_score = round(sum(float(i.get("score") or 0.0) for i in grammar_items), 2)
        g_max = round(sum(float(i.get("maxScore") or 1.0) for i in grammar_items), 2)
        r_score = round(sum(float(i.get("score") or 0.0) for i in reading_items), 2)
        r_max = round(sum(float(i.get("maxScore") or 1.0) for i in reading_items), 2)
        w_score = round(sum(float(i.get("score") or 0.0) for i in writing_items), 2)
        w_max = round(sum(float(i.get("maxScore") or 1.0) for i in writing_items), 2)

        g_pct = round((g_score / g_max) * 100) if g_max > 0 else 0
        r_pct = round((r_score / r_max) * 100) if r_max > 0 else 0
        w_pct = round((w_score / w_max) * 100) if w_max > 0 else 0

        grammar_block.update({"score": g_score, "maxScore": g_max, "accuracy": g_pct, "items": grammar_items})
        reading_block.update({"score": r_score, "maxScore": r_max, "accuracy": r_pct, "items": reading_items})
        writing_block.update({"score": w_score, "maxScore": w_max, "accuracy": w_pct, "items": writing_items})
        parts["grammar"] = grammar_block
        parts["reading"] = reading_block
        parts["writing"] = writing_block

        attempt.part_a_score = w_score
        attempt.part_a_max = w_max
        attempt.part_b_score = 0.0
        attempt.part_b_max = 0.0
        attempt.part_c_score = g_score
        attempt.part_c_max = g_max
        attempt.part_d_score = r_score
        attempt.part_d_max = r_max
        attempt.total_score = round(g_score + r_score + w_score, 2)
        attempt.max_score = round(g_max + r_max + w_max, 2)
        overall_pct_int = round((attempt.total_score / attempt.max_score) * 100) if attempt.max_score > 0 else 0
        attempt.percent = round((attempt.total_score / attempt.max_score) * 100.0, 1) if attempt.max_score > 0 else 0.0
        readiness = general_english_checker.compute_cefr_and_ielts_readiness(g_pct, r_pct, w_pct, overall_pct_int)
        attempt.passed = bool(readiness["ieltsReadiness"]["ready"])
        eval_data["totalScore"] = attempt.total_score
        eval_data["maxScore"] = attempt.max_score
        eval_data["percentage"] = overall_pct_int
        eval_data["cefrLevel"] = readiness["cefrLevel"]
        eval_data["ieltsReadiness"] = readiness["ieltsReadiness"]
        eval_data["topicAccuracy"] = general_english_checker.compute_topic_accuracy(
            grammar_items + reading_items + writing_items
        )
    else:
        part_a_items = (parts.get("partA") or {}).get("items") or []
        part_b_items = (parts.get("partB") or {}).get("items") or []
        part_c_block = dict(parts.get("partC") or {})
        part_d_block = dict(parts.get("partD") or {})
        part_c_items = list(part_c_block.get("items") or [])
        part_d_items = list(part_d_block.get("items") or [])

        if part_a_items:
            attempt.part_a_score = round(sum(float(i.get("score") or 0.0) for i in part_a_items), 2)
            attempt.part_a_max = round(sum(float(i.get("maxScore") or 2.0) for i in part_a_items), 2)
            parts["partA"]["score"] = attempt.part_a_score
            parts["partA"]["maxScore"] = attempt.part_a_max
        if part_b_items:
            attempt.part_b_score = round(sum(float(i.get("score") or 0.0) for i in part_b_items), 2)
            attempt.part_b_max = round(sum(float(i.get("maxScore") or 2.0) for i in part_b_items), 2)
            parts["partB"]["score"] = attempt.part_b_score
            parts["partB"]["maxScore"] = attempt.part_b_max
        if part_c_items:
            attempt.part_c_score = round(sum(float(i.get("score") or 0.0) for i in part_c_items), 2)
            attempt.part_c_max = round(sum(float(i.get("maxScore") or 1.0) for i in part_c_items), 2)
            part_c_block["score"] = attempt.part_c_score
            part_c_block["maxScore"] = attempt.part_c_max
            parts["partC"] = part_c_block
        elif "score" in part_c_block:
            attempt.part_c_score = round(float(part_c_block.get("score") or 0.0), 2)
            attempt.part_c_max = round(float(part_c_block.get("maxScore") or attempt.part_c_max or 40.0), 2)
        if part_d_items:
            attempt.part_d_score = round(sum(float(i.get("score") or 0.0) for i in part_d_items), 2)
            attempt.part_d_max = round(sum(float(i.get("maxScore") or 1.0) for i in part_d_items), 2)
            part_d_block["score"] = attempt.part_d_score
            part_d_block["maxScore"] = attempt.part_d_max
            parts["partD"] = part_d_block
        elif "score" in part_d_block:
            attempt.part_d_score = round(float(part_d_block.get("score") or 0.0), 2)
            attempt.part_d_max = round(float(part_d_block.get("maxScore") or attempt.part_d_max or 5.0), 2)

        attempt.total_score = round(
            float(attempt.part_a_score) + float(attempt.part_b_score) + float(attempt.part_c_score) + float(attempt.part_d_score),
            2,
        )
        attempt.max_score = round(
            float(attempt.part_a_max) + float(attempt.part_b_max) + float(attempt.part_c_max) + float(attempt.part_d_max),
            2,
        )
        attempt.percent = round((attempt.total_score / attempt.max_score) * 100.0, 1) if attempt.max_score > 0 else 0.0
        attempt.passed = attempt.percent >= float(attempt.passing_score_percent or 70.0)
        eval_data["topicAccuracy"] = general_english_checker.compute_topic_accuracy(
            list(part_c_items) + list(part_d_items) + list(part_a_items) + list(part_b_items)
        )

    pending_appeals, resolved_appeals, fallback_items = _count_appeals_and_fallbacks(parts)
    attempt.pending_appeals_count = pending_appeals
    attempt.fallback_item_count = fallback_items
    if attempt.original_total_score is None:
        attempt.original_total_score = attempt.total_score
    if attempt.review_status != "finalized":
        attempt.review_status = "appeal_pending" if pending_appeals > 0 else "auto_graded"

    eval_data["fallbackItemCount"] = fallback_items
    eval_data["usedFallback"] = fallback_items > 0
    eval_data["pendingAppealsCount"] = pending_appeals
    eval_data["resolvedAppealsCount"] = resolved_appeals
    eval_data["originalTotalScore"] = attempt.original_total_score
    eval_data["parts"] = parts
    attempt.evaluation_json = eval_data


def _resolve_student_group_id(student_id: str, explicit_group_id: str | None = None) -> str | None:
    from .classroom_roster import student_group_ids

    member_group_ids = set(student_group_ids(student_id))
    if explicit_group_id and explicit_group_id in member_group_ids:
        return explicit_group_id
    profile = StudentProfile.objects.filter(user_id=student_id).only("group_id").first()
    if profile and profile.group_id:
        return profile.group_id
    if member_group_ids:
        return sorted(member_group_ids)[0]
    try:
        from .anticheat_notifications import resolve_teacher_for_student
        group_id, _ = resolve_teacher_for_student(student_id)
        return group_id
    except Exception:
        return None


def _teacher_owns_exam_or_room(teacher_id: str, exam_id: str, room_pin: str = "") -> bool:
    test = Test.objects.filter(id=exam_id).only("section_question_counts").first()
    if test and isinstance(test.section_question_counts, dict):
        imported_by = test.section_question_counts.get("importedBy")
        if imported_by and str(imported_by) == str(teacher_id):
            return True
    if room_pin:
        try:
            from . import live_exam_service

            if live_exam_service.teacher_hosts_live_room(teacher_id, exam_id, room_pin):
                return True
        except Exception:
            pass
    return False


def _authorize_staff_for_attempt(actor: Any, attempt: EntryExamAttempt, *, action_label: str = "access") -> None:
    role = getattr(actor, "role", "")
    if role not in ("teacher", "admin", "super_admin"):
        raise ContractAPIException("FORBIDDEN", "Teacher or admin access required.", 403)
    if role == "teacher":
        if attempt.group is not None:
            if attempt.group.teacher_id != actor.id:
                # Still allow if this teacher hosted the exact Live Room where the student took the exam
                from . import live_exam_service

                if not (
                    attempt.room_pin
                    and live_exam_service.teacher_hosts_live_room(actor.id, attempt.exam_id, attempt.room_pin)
                ):
                    raise ContractAPIException("FORBIDDEN", f"Not allowed to {action_label} another teacher's group attempt.", 403)
        else:
            if not _teacher_owns_exam_or_room(actor.id, attempt.exam_id, attempt.room_pin or ""):
                raise ContractAPIException("FORBIDDEN", f"Not allowed to {action_label} this attempt.", 403)


def serialize_entry_exam_attempt(attempt: EntryExamAttempt, *, exam_title: str = "") -> dict[str, Any]:
    eval_data = attempt.evaluation_json if isinstance(attempt.evaluation_json, dict) else {}
    parts = eval_data.get("parts") or {}
    is_ge = _is_ge_attempt(eval_data)
    pending_appeals, resolved_appeals, fallback_items = _count_appeals_and_fallbacks(parts)
    orig_total = attempt.original_total_score if attempt.original_total_score is not None else attempt.total_score
    score_delta = round(float(attempt.total_score or 0.0) - float(orig_total or 0.0), 2)
    student_name = ""
    try:
        student_name = getattr(attempt.student, "name", "") or ""
    except Exception:
        student_name = ""
    group_name = ""
    try:
        group_name = getattr(attempt.group, "name", "") or ""
    except Exception:
        group_name = ""

    payload: dict[str, Any] = {
        "attemptId": attempt.id,
        "examId": attempt.exam_id,
        "examSubtype": "general_english" if is_ge else entry_exam.ENTRY_EXAM_SUBTYPE,
        "examTitle": exam_title or str(eval_data.get("examTitle") or ("General English Exam" if is_ge else "IELTS Entry Exam")),
        "studentId": attempt.student_id,
        "studentName": student_name or attempt.student_id,
        "groupId": attempt.group_id,
        "groupName": group_name,
        "roomPin": attempt.room_pin or str(eval_data.get("roomPin") or ""),
        "status": attempt.status,
        "gradingStatus": attempt.grading_status,
        "reviewStatus": attempt.review_status or "auto_graded",
        "finalizedAt": attempt.finalized_at.isoformat() if attempt.finalized_at else None,
        "finalizedBy": attempt.finalized_by_name or None,
        "pendingAppealsCount": pending_appeals,
        "resolvedAppealsCount": resolved_appeals,
        "fallbackItemCount": fallback_items,
        "usedFallback": fallback_items > 0,
        "originalTotalScore": round(float(orig_total or 0.0), 2),
        "scoreDelta": score_delta,
        "passingScorePercent": attempt.passing_score_percent,
        "partAScore": attempt.part_a_score,
        "partAMax": attempt.part_a_max,
        "partBScore": attempt.part_b_score,
        "partBMax": attempt.part_b_max,
        "partCScore": attempt.part_c_score,
        "partCMax": attempt.part_c_max,
        "partDScore": attempt.part_d_score,
        "partDMax": attempt.part_d_max,
        "totalScore": attempt.total_score,
        "maxScore": attempt.max_score,
        "percent": attempt.percent,
        "percentage": round(float(attempt.percent or 0.0)),
        "passed": attempt.passed,
        "violationsCount": attempt.violations_count,
        "aiModel": attempt.ai_model,
        "topicAccuracy": eval_data.get("topicAccuracy") or [],
        "submittedAt": attempt.submitted_at.isoformat() if attempt.submitted_at else None,
        "gradedAt": attempt.graded_at.isoformat() if attempt.graded_at else None,
    }
    if is_ge:
        payload["cefrLevel"] = eval_data.get("cefrLevel") or "A1"
        payload["ieltsReadiness"] = eval_data.get("ieltsReadiness")
        payload["parts"] = {
            "grammar": parts.get("grammar") or {"score": attempt.part_c_score, "maxScore": attempt.part_c_max, "accuracy": 0, "items": []},
            "reading": parts.get("reading") or {"score": attempt.part_d_score, "maxScore": attempt.part_d_max, "accuracy": 0, "items": []},
            "writing": parts.get("writing") or {"score": attempt.part_a_score, "maxScore": attempt.part_a_max, "accuracy": 0, "items": []},
        }
    else:
        payload["parts"] = {
            "partA": parts.get("partA") or {"score": attempt.part_a_score, "maxScore": attempt.part_a_max, "items": []},
            "partB": parts.get("partB") or {"score": attempt.part_b_score, "maxScore": attempt.part_b_max, "items": []},
            "partC": parts.get("partC") or {"score": attempt.part_c_score, "maxScore": attempt.part_c_max, "items": []},
            "partD": parts.get("partD") or {"score": attempt.part_d_score, "maxScore": attempt.part_d_max, "items": []},
        }
    return payload


def _load_entry_exam_spec(exam_id: str) -> tuple[Test, dict[str, Any]]:
    test = Test.objects.filter(id=exam_id).first()
    if test is None or not isinstance(test.section_question_counts, dict):
        raise ContractAPIException("TEST_NOT_FOUND", "Entry exam not found.", 404)
    spec = test.section_question_counts.get("examSpec")
    if not entry_exam.is_entry_exam_payload(spec):
        raise ContractAPIException("INVALID_EXAM_TYPE", "Exam is not a 4-part IELTS Entry Exam.", 400)
    return test, spec


def submit_entry_exam_attempt(
    actor: Any,
    exam_id: str,
    payload: dict[str, Any],
    *,
    sync: bool = False,
    transport=None,
    models: list[str] | None = None,
) -> dict[str, Any]:
    """Submit a 4-part Entry Exam attempt:
    - Instantly auto-grades Part C (Grammar) & Part D (Reading TFNG).
    - Persists EntryExamAttempt with grading_status='PENDING' for assessment-worker.
    - When sync=True, grades Part A & Part B immediately in-process.
    """
    test, spec = _load_entry_exam_spec(exam_id)
    is_staff = getattr(actor, "role", None) in ("teacher", "admin", "super_admin")
    room_id = str(payload.get("roomId") or payload.get("room") or "").strip() or None
    if not test.is_active and not is_staff:
        from . import live_exam_service

        actor_id = getattr(actor, "id", None)
        if not room_id or not live_exam_service.has_active_live_room_access(
            actor_id,
            test.id,
            room_id=room_id,
        ):
            if room_id and live_exam_service.is_participant_in_closed_room(actor_id, test.id, room_id):
                raise ContractAPIException("LIVE_ROOM_CLOSED", "This live exam room has been closed.", 404)
            raise ContractAPIException("TEST_NOT_FOUND", "Entry exam not found.", 404)
    answers = payload.get("answers")
    if not isinstance(answers, dict):
        raise ContractAPIException("VALIDATION_ERROR", "answers must be an object.", 400)
    violations = payload.get("violations") if isinstance(payload.get("violations"), list) else []
    explicit_group_id = str(payload.get("groupId") or "").strip() or None
    group_id = _resolve_student_group_id(actor.id, explicit_group_id)

    parts = spec.get("parts") or {}
    part_a_spec = parts.get("partA") or []
    part_b_spec = parts.get("partB") or []
    part_c_res = grade_entry_part_c(parts.get("partC") or [], answers)
    part_d_res = grade_entry_part_d(parts.get("partD") or {}, answers)
    max_scores = entry_exam.compute_entry_exam_max_scores(spec)

    pending_part_a = {
        "score": 0.0,
        "maxScore": max_scores["partA"],
        "items": [
            {
                "id": q["id"],
                "part": "partA",
                "sourceText": q["sourceText"],
                "userAnswer": str(answers.get(q["id"]) or "").strip(),
                "score": 0.0,
                "maxScore": float(q.get("maxScore", 2) or 2),
                "verdict": "pending",
                "modelTranslation": "",
                "feedback": "",
                "errorHighlights": [],
            }
            for q in part_a_spec
        ],
    }
    pending_part_b = {
        "score": 0.0,
        "maxScore": max_scores["partB"],
        "items": [
            {
                "id": q["id"],
                "part": "partB",
                "sourceText": q["sourceText"],
                "userAnswer": str(answers.get(q["id"]) or "").strip(),
                "score": 0.0,
                "maxScore": float(q.get("maxScore", 2) or 2),
                "verdict": "pending",
                "modelTranslation": "",
                "feedback": "",
                "errorHighlights": [],
            }
            for q in part_b_spec
        ],
    }

    passing_pct = float(spec.get("passingScorePercent", entry_exam.DEFAULT_PASSING_SCORE_PERCENT) or 70.0)
    room_pin = str(payload.get("roomPin") or "").strip()[:32]
    if not room_pin and room_id:
        try:
            from . import live_exam_service

            room_pin = live_exam_service.get_live_room_pin_for_id(room_id)[:32]
        except Exception:
            pass
    now = timezone.now()
    attempt = EntryExamAttempt.objects.create(
        id=str(uuid4()),
        exam_id=test.id,
        student_id=actor.id,
        group_id=group_id,
        room_pin=room_pin,
        status="grading",
        grading_status="PENDING",
        review_status="auto_graded",
        passing_score_percent=passing_pct,
        part_a_score=0.0,
        part_a_max=max_scores["partA"],
        part_b_score=0.0,
        part_b_max=max_scores["partB"],
        part_c_score=part_c_res["score"],
        part_c_max=part_c_res["maxScore"],
        part_d_score=part_d_res["score"],
        part_d_max=part_d_res["maxScore"],
        total_score=round(part_c_res["score"] + part_d_res["score"], 2),
        max_score=max_scores["total"],
        percent=round(((part_c_res["score"] + part_d_res["score"]) / max_scores["total"]) * 100.0, 1) if max_scores["total"] else 0.0,
        passed=False,
        violations_count=len(violations),
        violations_json=violations,
        answers_json=answers,
        evaluation_json={
            "examTitle": test.title,
            "examSubtype": entry_exam.ENTRY_EXAM_SUBTYPE,
            "roomPin": room_pin,
            "parts": {
                "partA": pending_part_a,
                "partB": pending_part_b,
                "partC": part_c_res,
                "partD": part_d_res,
            },
        },
        submitted_at=now,
    )

    if sync:
        attempt = grade_entry_exam_attempt(attempt.id, transport=transport, models=models)

    room_ref = str(payload.get("roomId") or payload.get("roomPin") or "").strip()
    if room_ref:
        try:
            from . import live_exam_service

            answered_cnt = len([v for v in answers.values() if isinstance(v, str) and v.strip()])
            live_exam_service.update_progress(
                actor,
                room_ref,
                {
                    "status": "completed" if attempt.status == "completed" else "grading",
                    "answeredCount": answered_cnt,
                    "antiCheatCount": len(violations),
                    "rawScore": attempt.total_score,
                },
            )
        except Exception:
            pass

    return serialize_entry_exam_attempt(attempt, exam_title=test.title)


MAX_ENTRY_GRADING_ATTEMPTS = 3


def grade_entry_exam_attempt(
    attempt_id: str,
    *,
    transport=None,
    models: list[str] | None = None,
    expected_lease_token: str | None = None,
) -> EntryExamAttempt:
    """Run semantic AI translation grading for Part A & Part B and finalize totals/pass-fail."""
    attempt = EntryExamAttempt.objects.filter(id=attempt_id).first()
    if attempt is None:
        raise ContractAPIException("ATTEMPT_NOT_FOUND", "Entry exam attempt not found.", 404)

    test, spec = _load_entry_exam_spec(attempt.exam_id)
    parts_spec = spec.get("parts") or {}
    answers = attempt.answers_json if isinstance(attempt.answers_json, dict) else {}

    part_a_res = grade_translation_batch(
        parts_spec.get("partA") or [],
        answers,
        part_key="partA",
        transport=transport,
        models=models,
    )
    part_b_res = grade_translation_batch(
        parts_spec.get("partB") or [],
        answers,
        part_key="partB",
        transport=transport,
        models=models,
    )

    used_models: list[str] = []
    for m in (part_a_res.get("modelsUsed") or []) + (part_b_res.get("modelsUsed") or []):
        if m and m not in used_models:
            used_models.append(m)

    with transaction.atomic():
        locked = EntryExamAttempt.objects.select_for_update().filter(id=attempt_id).first()
        if locked is None:
            raise ContractAPIException("ATTEMPT_NOT_FOUND", "Entry exam attempt not found.", 404)
        if expected_lease_token is not None and (
            locked.grading_status != "PROCESSING" or locked.lease_token != expected_lease_token
        ):
            logger.info(
                "Skipping stale entry exam grading write for attempt %s (status=%s)",
                attempt_id,
                locked.grading_status,
            )
            return locked

        eval_data = dict(locked.evaluation_json or {})
        existing_parts = dict(eval_data.get("parts") or {})
        part_c_res = existing_parts.get("partC") or grade_entry_part_c(parts_spec.get("partC") or [], answers)
        part_d_res = existing_parts.get("partD") or grade_entry_part_d(parts_spec.get("partD") or {}, answers)

        # Preserve any teacher_override items written while the AI worker was in flight.
        def _merge_overrides(part_key: str, fresh_block: dict[str, Any]) -> dict[str, Any]:
            prev_items = {
                str(it.get("id")): it
                for it in ((existing_parts.get(part_key) or {}).get("items") or [])
                if isinstance(it, dict) and it.get("source") == "teacher_override"
            }
            if not prev_items:
                return {"score": fresh_block["score"], "maxScore": fresh_block["maxScore"], "items": fresh_block["items"]}
            merged_items = [
                prev_items.get(str(it.get("id")), it) for it in fresh_block["items"]
            ]
            return {
                "score": round(sum(float(i.get("score") or 0.0) for i in merged_items), 2),
                "maxScore": round(sum(float(i.get("maxScore") or 2.0) for i in merged_items), 2),
                "items": merged_items,
            }

        eval_data["examTitle"] = test.title
        eval_data["parts"] = {
            "partA": _merge_overrides("partA", part_a_res),
            "partB": _merge_overrides("partB", part_b_res),
            "partC": part_c_res,
            "partD": part_d_res,
        }
        locked.evaluation_json = eval_data
        _recalculate_attempt_totals(locked)
        locked.ai_model = ",".join(used_models) if used_models else "offline_deterministic"
        locked.status = "completed"
        locked.grading_status = "COMPLETED"
        locked.lease_token = ""
        locked.lease_expires_at = None
        locked.last_error = ""
        locked.graded_at = timezone.now()
        locked.save(
            update_fields=[
                "evaluation_json",
                "part_a_score",
                "part_a_max",
                "part_b_score",
                "part_b_max",
                "part_c_score",
                "part_c_max",
                "part_d_score",
                "part_d_max",
                "total_score",
                "max_score",
                "original_total_score",
                "percent",
                "passed",
                "review_status",
                "pending_appeals_count",
                "fallback_item_count",
                "ai_model",
                "status",
                "grading_status",
                "lease_token",
                "lease_expires_at",
                "last_error",
                "graded_at",
                "updated_at",
            ]
        )
        return locked


def _claim_next_entry_exam_attempt() -> EntryExamAttempt | None:
    now = timezone.now()
    lease_token = str(uuid4())
    lease_until = now + timedelta(minutes=ENTRY_LEASE_MINUTES)
    with transaction.atomic():
        # Mark poison-pill attempts that exceeded max retries as FAILED so they cannot loop forever.
        EntryExamAttempt.objects.filter(
            Q(grading_status="PENDING")
            | Q(grading_status="PROCESSING", lease_expires_at__lte=now)
            | Q(grading_status="PROCESSING", lease_expires_at__isnull=True),
            grading_attempts__gte=MAX_ENTRY_GRADING_ATTEMPTS,
        ).update(
            grading_status="FAILED",
            last_error="Exceeded maximum background grading attempts.",
            lease_token="",
            lease_expires_at=None,
            updated_at=now,
        )

        candidate = (
            EntryExamAttempt.objects.select_for_update(skip_locked=True)
            .filter(
                Q(grading_status="PENDING")
                | Q(grading_status="PROCESSING", lease_expires_at__lte=now)
                | Q(grading_status="PROCESSING", lease_expires_at__isnull=True),
                grading_attempts__lt=MAX_ENTRY_GRADING_ATTEMPTS,
            )
            .order_by("submitted_at", "started_at")
            .first()
        )
        if candidate is None:
            return None
        candidate.grading_status = "PROCESSING"
        candidate.lease_token = lease_token
        candidate.lease_expires_at = lease_until
        candidate.grading_attempts = (candidate.grading_attempts or 0) + 1
        candidate.save(update_fields=["grading_status", "lease_token", "lease_expires_at", "grading_attempts", "updated_at"])
        return candidate


def process_pending_entry_exam_attempts(limit: int = 4, *, transport=None) -> int:
    """Claim and grade pending EntryExamAttempts safely inside assessment-worker."""
    processed = 0
    for _ in range(max(1, limit)):
        attempt = _claim_next_entry_exam_attempt()
        if attempt is None:
            break
        try:
            grade_entry_exam_attempt(
                attempt.id,
                transport=transport,
                expected_lease_token=attempt.lease_token,
            )
            processed += 1
        except Exception as exc:
            logger.exception("Entry exam background grading failed for attempt %s", attempt.id)
            next_status = "FAILED" if (attempt.grading_attempts or 0) >= MAX_ENTRY_GRADING_ATTEMPTS else "PENDING"
            EntryExamAttempt.objects.filter(id=attempt.id, lease_token=attempt.lease_token).update(
                grading_status=next_status,
                last_error=str(exc)[:1000],
                lease_token="",
                lease_expires_at=None,
                updated_at=timezone.now(),
            )
    return processed


def persist_general_english_attempt(
    actor: Any,
    test: Test,
    answers: dict[str, Any],
    evaluation: dict[str, Any],
    *,
    violations: list[Any] | None = None,
    room_pin: str = "",
    explicit_group_id: str | None = None,
) -> EntryExamAttempt:
    """Persist a completed 3-part General English exam submission into EntryExamAttempt for appeals, overrides & export."""
    now = timezone.now()
    group_id = _resolve_student_group_id(actor.id, explicit_group_id)
    parts = evaluation.get("parts") or {}
    g_block = parts.get("grammar") or {}
    r_block = parts.get("reading") or {}
    w_block = parts.get("writing") or {}
    g_score = round(float(g_block.get("score") or 0.0), 2)
    g_max = round(float(g_block.get("maxScore") or 0.0), 2)
    r_score = round(float(r_block.get("score") or 0.0), 2)
    r_max = round(float(r_block.get("maxScore") or 0.0), 2)
    w_score = round(float(w_block.get("score") or 0.0), 2)
    w_max = round(float(w_block.get("maxScore") or 0.0), 2)
    total_score = round(float(evaluation.get("totalScore") or (g_score + r_score + w_score)), 2)
    max_score = round(float(evaluation.get("maxScore") or (g_max + r_max + w_max)), 2)
    percent = round((total_score / max_score) * 100.0, 1) if max_score > 0 else 0.0
    readiness = evaluation.get("ieltsReadiness") if isinstance(evaluation.get("ieltsReadiness"), dict) else {}
    passed = bool(readiness.get("ready", percent >= 68.0))
    fallback_count = int(evaluation.get("fallbackItemCount") or 0)
    clean_room_pin = str(room_pin or "").strip()[:32]

    eval_payload = dict(evaluation)
    eval_payload["examTitle"] = str(evaluation.get("examTitle") or test.title)
    eval_payload["examSubtype"] = "general_english"
    eval_payload["roomPin"] = clean_room_pin
    eval_payload["originalTotalScore"] = total_score

    attempt = EntryExamAttempt.objects.create(
        id=str(uuid4()),
        exam_id=test.id,
        student_id=actor.id,
        group_id=group_id,
        room_pin=clean_room_pin,
        status="completed",
        grading_status="COMPLETED",
        review_status="auto_graded",
        pending_appeals_count=0,
        fallback_item_count=fallback_count,
        original_total_score=total_score,
        passing_score_percent=68.0,
        part_a_score=w_score,
        part_a_max=w_max,
        part_b_score=0.0,
        part_b_max=0.0,
        part_c_score=g_score,
        part_c_max=g_max,
        part_d_score=r_score,
        part_d_max=r_max,
        total_score=total_score,
        max_score=max_score,
        percent=percent,
        passed=passed,
        violations_count=len(violations) if isinstance(violations, list) else int(evaluation.get("violationsCount") or 0),
        violations_json=violations if isinstance(violations, list) else [],
        answers_json=answers if isinstance(answers, dict) else {},
        evaluation_json=eval_payload,
        ai_model="fallback" if fallback_count > 0 else "openrouter_ai",
        submitted_at=now,
        graded_at=now,
    )
    return attempt


def get_entry_exam_attempt(actor: Any, exam_id: str, attempt_id: str) -> dict[str, Any]:
    """Fetch a single EntryExamAttempt (student owns it, or teacher/admin authorized)."""
    attempt = (
        EntryExamAttempt.objects.select_related("student", "group")
        .filter(id=attempt_id, exam_id=exam_id)
        .first()
    )
    if attempt is None:
        raise ContractAPIException("ATTEMPT_NOT_FOUND", "Entry exam attempt not found.", 404)
    role = getattr(actor, "role", "")
    if role not in ("teacher", "admin", "super_admin"):
        if attempt.student_id != getattr(actor, "id", None):
            raise ContractAPIException("FORBIDDEN", "Not allowed to view this attempt.", 403)
    else:
        _authorize_staff_for_attempt(actor, attempt, action_label="view")
    return serialize_entry_exam_attempt(attempt)


_APPEAL_RATE_LIMIT_MAX = 30
_APPEAL_RATE_LIMIT_WINDOW_SECONDS = 60


@transaction.atomic
def submit_item_appeal(
    actor: Any,
    exam_id: str,
    attempt_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """Allow the owning student to raise or update an appeal on a non-finalized item."""
    from django.core.cache import cache

    attempt = (
        EntryExamAttempt.objects.select_for_update(of=("self",))
        .select_related("student", "group")
        .filter(id=attempt_id, exam_id=exam_id)
        .first()
    )
    if attempt is None:
        raise ContractAPIException("ATTEMPT_NOT_FOUND", "Exam attempt not found.", 404)

    actor_id = getattr(actor, "id", None)
    if str(attempt.student_id) != str(actor_id):
        raise ContractAPIException("FORBIDDEN", "You can only appeal items on your own exam submission.", 403)

    if str(attempt.review_status or "").lower() == "finalized":
        raise ContractAPIException(
            "REVIEW_FINALIZED",
            "This exam review has been finalized by a teacher and can no longer be appealed.",
            409,
        )

    # Lightweight per-user/attempt rate limit (30 appeals per minute)
    rl_key = f"ge_appeal_rl:{actor_id}:{attempt_id}"
    try:
        hits = int(cache.get(rl_key) or 0)
        if hits >= _APPEAL_RATE_LIMIT_MAX:
            raise ContractAPIException("RATE_LIMITED", "Too many appeal requests. Please try again shortly.", 429)
        cache.set(rl_key, hits + 1, timeout=_APPEAL_RATE_LIMIT_WINDOW_SECONDS)
    except ContractAPIException:
        raise
    except Exception:
        pass

    item_id = str(payload.get("itemId") or payload.get("id") or "").strip()
    if not item_id:
        raise ContractAPIException("VALIDATION_ERROR", "itemId is required.", 400)

    raw_note = payload.get("note") if payload.get("note") is not None else payload.get("appealNote")
    if raw_note is not None and not isinstance(raw_note, str):
        raise ContractAPIException("VALIDATION_ERROR", "Appeal note must be plain text.", 400)
    clean_note = _WS_RE.sub(" ", str(raw_note or "").strip())
    if len(clean_note) > 500:
        raise ContractAPIException("VALIDATION_ERROR", "Appeal note must be 500 characters or fewer.", 400)

    eval_data = dict(attempt.evaluation_json or {})
    parts = dict(eval_data.get("parts") or {})
    target_part = str(payload.get("part") or "").strip()
    all_part_keys = ["writing", "grammar", "reading", "partA", "partB", "partC", "partD"]
    candidate_parts = [target_part] if target_part in all_part_keys else [pk for pk in all_part_keys if pk in parts]

    now_iso = timezone.now().isoformat()
    matched = False
    for pk in candidate_parts:
        block = dict(parts.get(pk) or {})
        items = list(block.get("items") or [])
        for idx, item in enumerate(items):
            if isinstance(item, dict) and str(item.get("id")) == item_id:
                updated = dict(item)
                updated["appealStatus"] = "pending"
                updated["appealNote"] = clean_note
                updated["appealedAt"] = now_iso
                updated["appealedBy"] = str(actor_id)
                items[idx] = updated
                block["items"] = items
                parts[pk] = block
                matched = True
                break
        if matched:
            break

    if not matched:
        raise ContractAPIException("ITEM_NOT_FOUND", f"Exam item '{item_id}' not found.", 404)

    eval_data["parts"] = parts
    attempt.evaluation_json = eval_data
    _recalculate_attempt_totals(attempt)
    attempt.save(
        update_fields=[
            "evaluation_json",
            "review_status",
            "pending_appeals_count",
            "updated_at",
        ]
    )
    return serialize_entry_exam_attempt(attempt)


@transaction.atomic
def override_entry_exam_attempt(
    actor: Any,
    exam_id: str,
    attempt_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """Allow teacher/admin to override any item score/status/comment and auto-recalculate totals server-side."""
    attempt = (
        EntryExamAttempt.objects.select_for_update(of=("self",))
        .select_related("student", "group")
        .filter(id=attempt_id, exam_id=exam_id)
        .first()
    )
    if attempt is None:
        raise ContractAPIException("ATTEMPT_NOT_FOUND", "Entry exam attempt not found.", 404)

    _authorize_staff_for_attempt(actor, attempt, action_label="override")

    raw_overrides = payload.get("overrides")
    if isinstance(raw_overrides, list) and raw_overrides:
        override_list = raw_overrides
    elif payload.get("itemId") or payload.get("id"):
        override_list = [payload]
    else:
        raise ContractAPIException("VALIDATION_ERROR", "Provide itemId or overrides list.", 400)

    eval_data = dict(attempt.evaluation_json or {})
    parts = dict(eval_data.get("parts") or {})
    is_ge = _is_ge_attempt(eval_data)
    now_iso = timezone.now().isoformat()
    actor_name = getattr(actor, "name", "") or getattr(actor, "id", "teacher")
    actor_id = str(getattr(actor, "id", ""))
    all_part_keys = ["writing", "grammar", "reading", "partA", "partB", "partC", "partD"]

    applied = 0
    for ov in override_list:
        if not isinstance(ov, dict):
            continue
        item_id = str(ov.get("itemId") or ov.get("id") or "").strip()
        target_part = str(ov.get("part") or "").strip()
        candidate_parts = [target_part] if target_part in all_part_keys else [pk for pk in all_part_keys if pk in parts]
        matched = False
        for pk in candidate_parts:
            block = dict(parts.get(pk) or {})
            items = list(block.get("items") or [])
            for idx, raw_item in enumerate(items):
                if not isinstance(raw_item, dict) or str(raw_item.get("id")) != item_id:
                    continue
                item = dict(raw_item)
                max_s = float(item.get("maxScore") or (1.0 if is_ge or pk in ("partC", "partD") else 2.0))
                prev_score = float(item.get("score") or 0.0)
                prev_status = str(item.get("status") or item.get("verdict") or ("correct" if item.get("isCorrect") else "incorrect")).lower()

                # Capture immutable original audit snapshot on first teacher override
                if "originalScore" not in item:
                    item["originalScore"] = prev_score
                if "originalStatus" not in item:
                    item["originalStatus"] = prev_status
                if "originalGradedBy" not in item:
                    item["originalGradedBy"] = str(
                        item.get("gradedBy")
                        or ("ai" if item.get("source") == "openrouter_ai" else ("fallback" if item.get("source") in ("deterministic", "offline_deterministic") else "auto"))
                    )

                raw_override_status = str(ov.get("overrideStatus") or ov.get("status") or "").strip().lower()
                if raw_override_status and raw_override_status not in ("correct", "partial", "incorrect"):
                    raise ContractAPIException(
                        "VALIDATION_ERROR",
                        f"overrideStatus for item '{item_id}' must be correct, partial, or incorrect.",
                        400,
                    )

                score_provided = False
                new_score = prev_score
                raw_score_val = ov.get("overrideScore") if "overrideScore" in ov else ov.get("score")
                if raw_score_val is not None:
                    if isinstance(raw_score_val, bool) or (isinstance(raw_score_val, str) and not raw_score_val.strip()):
                        raise ContractAPIException("VALIDATION_ERROR", f"Invalid score for item '{item_id}'.", 400)
                    try:
                        num_s = float(raw_score_val)
                    except (TypeError, ValueError):
                        raise ContractAPIException("VALIDATION_ERROR", f"Invalid score for item '{item_id}'.", 400)
                    if not math.isfinite(num_s) or num_s < 0.0 or num_s > max_s:
                        raise ContractAPIException(
                            "VALIDATION_ERROR",
                            f"Score for item '{item_id}' must be between 0 and {max_s}.",
                            400,
                        )
                    new_score = round(num_s, 2) if (is_ge or max_s <= 1.0) else snap_half(num_s, maximum=max_s)
                    score_provided = True
                elif "scorePercent" in ov and ov["scorePercent"] is not None:
                    raw_pct = ov["scorePercent"]
                    if isinstance(raw_pct, bool):
                        raise ContractAPIException("VALIDATION_ERROR", f"Invalid scorePercent for item '{item_id}'.", 400)
                    try:
                        pct_num = float(raw_pct)
                    except (TypeError, ValueError):
                        raise ContractAPIException("VALIDATION_ERROR", f"Invalid scorePercent for item '{item_id}'.", 400)
                    if not math.isfinite(pct_num) or pct_num < 0.0 or pct_num > 100.0:
                        raise ContractAPIException(
                            "VALIDATION_ERROR",
                            f"scorePercent for item '{item_id}' must be between 0 and 100.",
                            400,
                        )
                    scaled = (pct_num / 100.0) * max_s
                    new_score = round(scaled, 2) if (is_ge or max_s <= 1.0) else snap_half(scaled, maximum=max_s)
                    score_provided = True
                elif raw_override_status:
                    if raw_override_status == "correct":
                        new_score = max_s
                    elif raw_override_status == "partial":
                        new_score = round(max_s * 0.5, 2)
                    else:
                        new_score = 0.0
                    score_provided = True

                if score_provided:
                    item["score"] = new_score
                    item["overrideScore"] = new_score
                    item["scorePercent"] = round((new_score / max_s) * 100) if max_s > 0 else 0

                if raw_override_status:
                    resolved_status = raw_override_status
                elif score_provided:
                    if is_ge or max_s <= 1.0:
                        resolved_status = general_english_checker._status_for_translation_score(
                            new_score / max_s if max_s > 0 else 0.0,
                            is_blank=False,
                        )
                    else:
                        resolved_status = verdict_for_score(new_score, max_s)
                else:
                    resolved_status = prev_status

                item["status"] = resolved_status
                item["verdict"] = resolved_status
                item["overrideStatus"] = resolved_status
                item["isCorrect"] = resolved_status == "correct"

                raw_comment = (
                    ov.get("teacherComment")
                    if "teacherComment" in ov
                    else (ov.get("feedback") if "feedback" in ov else None)
                )
                if raw_comment is not None:
                    clean_comment = str(raw_comment).strip()[:1000]
                    item["teacherComment"] = clean_comment
                    if clean_comment:
                        item["feedback"] = clean_comment

                raw_resolution = str(ov.get("appealResolution") or "").strip().lower()
                if raw_resolution:
                    if raw_resolution not in ("accepted", "rejected"):
                        raise ContractAPIException(
                            "VALIDATION_ERROR",
                            "appealResolution must be 'accepted' or 'rejected'.",
                            400,
                        )
                    item["appealStatus"] = raw_resolution
                elif str(item.get("appealStatus") or "").lower() == "pending":
                    # Auto-resolve pending appeal based on whether score/status improved
                    improved = (score_provided and new_score > prev_score) or (
                        resolved_status == "correct" and prev_status != "correct"
                    )
                    item["appealStatus"] = "accepted" if improved else "rejected"

                item["gradedBy"] = "teacher"
                item["overriddenBy"] = actor_name
                item["overriddenById"] = actor_id
                item["overriddenAt"] = now_iso
                item["source"] = "teacher_override"
                items[idx] = item
                matched = True
                applied += 1
                break
            if matched:
                block["items"] = items
                parts[pk] = block
                break
        if not matched:
            raise ContractAPIException("ITEM_NOT_FOUND", f"Exam item '{item_id}' not found.", 404)

    if applied == 0:
        raise ContractAPIException("VALIDATION_ERROR", "No valid overrides provided.", 400)

    eval_data["parts"] = parts
    attempt.evaluation_json = eval_data
    _recalculate_attempt_totals(attempt)
    has_pending_items = any(
        isinstance(item, dict) and str(item.get("verdict") or "").lower() == "pending"
        for pk in ("partA", "partB")
        for item in ((parts.get(pk) or {}).get("items") or [])
    )
    if attempt.grading_status != "COMPLETED" and not has_pending_items:
        attempt.status = "completed"
        attempt.grading_status = "COMPLETED"
        attempt.graded_at = timezone.now()
    attempt.save(
        update_fields=[
            "evaluation_json",
            "part_a_score",
            "part_a_max",
            "part_b_score",
            "part_b_max",
            "part_c_score",
            "part_c_max",
            "part_d_score",
            "part_d_max",
            "total_score",
            "max_score",
            "original_total_score",
            "percent",
            "passed",
            "review_status",
            "pending_appeals_count",
            "fallback_item_count",
            "status",
            "grading_status",
            "graded_at",
            "updated_at",
        ]
    )
    return serialize_entry_exam_attempt(attempt)


@transaction.atomic
def finalize_exam_attempt(
    actor: Any,
    exam_id: str,
    attempt_id: str,
    payload: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Finalize (or reopen) a single exam attempt review, locking further student appeals."""
    data = payload if isinstance(payload, dict) else {}
    attempt = (
        EntryExamAttempt.objects.select_for_update(of=("self",))
        .select_related("student", "group")
        .filter(id=attempt_id, exam_id=exam_id)
        .first()
    )
    if attempt is None:
        raise ContractAPIException("ATTEMPT_NOT_FOUND", "Exam attempt not found.", 404)

    _authorize_staff_for_attempt(actor, attempt, action_label="finalize")

    reopen = bool(data.get("reopen", False))
    if reopen:
        attempt.review_status = "appeal_pending" if (attempt.pending_appeals_count or 0) > 0 else "auto_graded"
        attempt.finalized_at = None
        attempt.finalized_by_id = ""
        attempt.finalized_by_name = ""
    else:
        _recalculate_attempt_totals(attempt)
        attempt.review_status = "finalized"
        attempt.finalized_at = timezone.now()
        attempt.finalized_by_id = str(getattr(actor, "id", ""))
        attempt.finalized_by_name = getattr(actor, "name", "") or str(getattr(actor, "id", "staff"))

    attempt.save(
        update_fields=[
            "evaluation_json",
            "part_a_score",
            "part_a_max",
            "part_b_score",
            "part_b_max",
            "part_c_score",
            "part_c_max",
            "part_d_score",
            "part_d_max",
            "total_score",
            "max_score",
            "percent",
            "passed",
            "review_status",
            "finalized_at",
            "finalized_by_id",
            "finalized_by_name",
            "pending_appeals_count",
            "fallback_item_count",
            "original_total_score",
            "updated_at",
        ]
    )
    return serialize_entry_exam_attempt(attempt)


@transaction.atomic
def bulk_finalize_exam_attempts(
    actor: Any,
    exam_id: str,
    payload: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Finalize all reviewed/completed attempts for an exam (scoped by teacher RBAC & optional group/room/attemptIds)."""
    from . import live_exam_service

    role = getattr(actor, "role", "")
    if role not in ("teacher", "admin", "super_admin"):
        raise ContractAPIException("FORBIDDEN", "Teacher or admin access required.", 403)

    data = payload if isinstance(payload, dict) else {}
    group_id = str(data.get("groupId") or data.get("group_id") or "").strip() or None
    room_id = str(data.get("roomId") or data.get("room") or data.get("room_id") or "").strip() or None
    raw_ids = data.get("attemptIds")
    attempt_ids = [str(x).strip() for x in raw_ids if str(x).strip()] if isinstance(raw_ids, list) else []

    resolved_room = None
    if room_id:
        resolved_room = live_exam_service.resolve_authorized_room_for_exam(actor, exam_id, room_id)

    qs = EntryExamAttempt.objects.select_for_update(of=("self",)).select_related("group").filter(
        exam_id=exam_id,
        submitted_at__isnull=False,
    )
    if resolved_room is not None:
        qs = qs.filter(room_pin=resolved_room["pin"])
    if group_id:
        grp = Group.objects.filter(id=group_id).first()
        if grp is None:
            raise ContractAPIException("GROUP_NOT_FOUND", "Group not found.", 404)
        if role == "teacher" and grp.teacher_id != actor.id:
            raise ContractAPIException("FORBIDDEN", "You do not have access to this group.", 403)
        qs = qs.filter(group_id=group_id)
    elif role == "teacher" and resolved_room is None:
        owned_group_ids = list(Group.objects.filter(teacher_id=actor.id).values_list("id", flat=True))
        owns_exam = _teacher_owns_exam_or_room(actor.id, exam_id)
        hosted_pins = live_exam_service.hosted_live_room_pins(actor.id, exam_id)
        q_filter = Q()
        has_scope = False
        if owned_group_ids:
            q_filter |= Q(group_id__in=owned_group_ids)
            has_scope = True
        if owns_exam:
            q_filter |= Q(group_id__isnull=True)
            has_scope = True
        if hosted_pins:
            q_filter |= Q(room_pin__in=hosted_pins)
            has_scope = True
        qs = qs.filter(q_filter) if has_scope else qs.none()

    if attempt_ids:
        qs = qs.filter(id__in=attempt_ids)

    now = timezone.now()
    actor_id = str(getattr(actor, "id", ""))
    actor_name = getattr(actor, "name", "") or actor_id
    finalized_ids: list[str] = []

    for att in qs:
        if str(att.grading_status or "").upper() in ("PENDING", "PROCESSING"):
            continue
        _recalculate_attempt_totals(att)
        att.review_status = "finalized"
        att.finalized_at = now
        att.finalized_by_id = actor_id
        att.finalized_by_name = actor_name
        att.save(
            update_fields=[
                "evaluation_json",
                "part_a_score",
                "part_a_max",
                "part_b_score",
                "part_b_max",
                "part_c_score",
                "part_c_max",
                "part_d_score",
                "part_d_max",
                "total_score",
                "max_score",
                "percent",
                "passed",
                "review_status",
                "finalized_at",
                "finalized_by_id",
                "finalized_by_name",
                "pending_appeals_count",
                "fallback_item_count",
                "original_total_score",
                "updated_at",
            ]
        )
        finalized_ids.append(att.id)

    return {
        "examId": exam_id,
        "roomId": resolved_room["id"] if resolved_room else None,
        "roomPin": resolved_room["pin"] if resolved_room else None,
        "finalizedCount": len(finalized_ids),
        "attemptIds": finalized_ids,
        "finalizedAt": now.isoformat(),
        "finalizedBy": actor_name,
    }

