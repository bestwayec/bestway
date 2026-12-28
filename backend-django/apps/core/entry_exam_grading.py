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
    refs = entry_exam._split_answers(item.get("referenceAnswers") or item.get("correctAnswers"))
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
            "maxScore": max_score,
            "verdict": "unanswered" if not cleaned else "incorrect",
            "modelTranslation": model_translation,
            "feedback": invalid_reason,
            "errorHighlights": [],
            "source": "offline_deterministic",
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
                "maxScore": max_score,
                "verdict": "correct",
                "modelTranslation": ref,
                "feedback": "Accurate and natural English translation.",
                "errorHighlights": [],
                "source": "offline_deterministic",
            }

    # Synonym-canonicalized token overlap for offline resilience
    stop = {"a", "an", "the", "of", "in", "on", "to", "at", "for", "and", "is", "are", "was", "were"}

    def _canon_tokens(text: str) -> set[str]:
        norm = general_english_checker._normalize_translation_text(text, "uz_to_en")
        raw_toks = [t for t in _PUNCT_RE.sub(" ", norm).split() if t and t not in stop]
        return {_OFFLINE_CANONICAL_SYNONYM.get(t, t) for t in raw_toks}

    stu_set = _canon_tokens(cleaned)
    best_f1 = 0.0
    for ref in refs:
        ref_set = _canon_tokens(ref)
        if not stu_set or not ref_set:
            continue
        overlap = len(stu_set & ref_set)
        if overlap:
            p = overlap / len(stu_set)
            r = overlap / len(ref_set)
            best_f1 = max(best_f1, (2 * p * r) / (p + r))

    _, rule_issues = general_english_checker._apply_rule_engine(cleaned)
    has_grammar_issue = any(i.get("category") not in {"capitalization", "punctuation"} for i in rule_issues)

    if best_f1 >= 0.88 and not has_grammar_issue:
        score = max_score
        feedback = "Accurate meaning with natural English phrasing (synonyms accepted)."
    elif best_f1 >= 0.75:
        score = snap_half(max_score * (0.75 if has_grammar_issue else 0.75), maximum=max_score)
        feedback = "Accurate meaning with minor wording or grammar slip."
    elif best_f1 >= 0.55:
        score = snap_half(max_score * 0.5, maximum=max_score)
        feedback = "Understandable meaning, but noticeable grammar or lexical differences from the model translation."
    elif best_f1 >= 0.35:
        score = snap_half(max_score * 0.25, maximum=max_score)
        feedback = "Partially conveys the meaning with major errors."
    else:
        score = 0.0
        feedback = "Incorrect meaning or does not accurately translate the Uzbek sentence."

    highlights = [
        {
            "original": str(i.get("original") or ""),
            "corrected": str(i.get("corrected") or ""),
            "reason": str(i.get("explanation") or ""),
        }
        for i in rule_issues
        if i.get("category") not in {"capitalization", "punctuation"}
    ]
    return {
        "id": qid,
        "part": part_key,
        "sourceText": source_text,
        "userAnswer": cleaned,
        "score": score,
        "maxScore": max_score,
        "verdict": verdict_for_score(score, max_score),
        "modelTranslation": model_translation,
        "feedback": feedback,
        "errorHighlights": highlights,
        "source": "offline_deterministic",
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
   - 0.5: Partially conveys meaning with major grammar or meaning errors.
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
        refs = entry_exam._split_answers(item.get("referenceAnswers") or item.get("correctAnswers"))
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
                "maxScore": max_score,
                "verdict": "unanswered" if not cleaned else "incorrect",
                "modelTranslation": refs[0] if refs else "",
                "feedback": invalid_reason,
                "errorHighlights": [],
                "source": "deterministic_zero",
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
                raw_verdict = str(raw_entry.get("verdict") or "").strip().lower()
                verdict = raw_verdict if raw_verdict in {"correct", "partial", "incorrect"} else verdict_for_score(score, max_score)
                # Ensure verdict stays honest with score
                if score == 0.0:
                    verdict = "incorrect"
                elif score >= max_score:
                    verdict = "correct"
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
                if not feedback and verdict == "correct":
                    feedback = "Accurate translation."
                results_by_id[qid] = {
                    "id": qid,
                    "part": part_key,
                    "sourceText": c["sourceText"],
                    "userAnswer": c["studentAnswer"],
                    "score": score,
                    "maxScore": max_score,
                    "verdict": verdict,
                    "modelTranslation": model_tr,
                    "feedback": feedback,
                    "errorHighlights": clean_highlights,
                    "source": "openrouter_ai",
                    "model": model_used,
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


def _recalculate_attempt_totals(attempt: EntryExamAttempt) -> None:
    eval_data = dict(attempt.evaluation_json or {})
    parts = eval_data.get("parts") or {}

    part_a_items = (parts.get("partA") or {}).get("items") or []
    part_b_items = (parts.get("partB") or {}).get("items") or []
    part_c_block = parts.get("partC") or {}
    part_d_block = parts.get("partD") or {}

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
    if "score" in part_c_block:
        attempt.part_c_score = round(float(part_c_block.get("score") or 0.0), 2)
        attempt.part_c_max = round(float(part_c_block.get("maxScore") or attempt.part_c_max or 40.0), 2)
    if "score" in part_d_block:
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


def serialize_entry_exam_attempt(attempt: EntryExamAttempt, *, exam_title: str = "") -> dict[str, Any]:
    eval_data = attempt.evaluation_json if isinstance(attempt.evaluation_json, dict) else {}
    parts = eval_data.get("parts") or {}
    return {
        "attemptId": attempt.id,
        "examId": attempt.exam_id,
        "examTitle": exam_title or str(eval_data.get("examTitle") or "IELTS Entry Exam"),
        "studentId": attempt.student_id,
        "groupId": attempt.group_id,
        "status": attempt.status,
        "gradingStatus": attempt.grading_status,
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
        "passed": attempt.passed,
        "violationsCount": attempt.violations_count,
        "aiModel": attempt.ai_model,
        "submittedAt": attempt.submitted_at.isoformat() if attempt.submitted_at else None,
        "gradedAt": attempt.graded_at.isoformat() if attempt.graded_at else None,
        "parts": {
            "partA": parts.get("partA") or {"score": attempt.part_a_score, "maxScore": attempt.part_a_max, "items": []},
            "partB": parts.get("partB") or {"score": attempt.part_b_score, "maxScore": attempt.part_b_max, "items": []},
            "partC": parts.get("partC") or {"score": attempt.part_c_score, "maxScore": attempt.part_c_max, "items": []},
            "partD": parts.get("partD") or {"score": attempt.part_d_score, "maxScore": attempt.part_d_max, "items": []},
        },
    }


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
    now = timezone.now()
    attempt = EntryExamAttempt.objects.create(
        id=str(uuid4()),
        exam_id=test.id,
        student_id=actor.id,
        group_id=group_id,
        status="grading",
        grading_status="PENDING",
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
                "percent",
                "passed",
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
    elif role == "teacher":
        if not attempt.group or attempt.group.teacher_id != actor.id:
            raise ContractAPIException("FORBIDDEN", "Not allowed to view another teacher's group attempt.", 403)
    return serialize_entry_exam_attempt(attempt)


@transaction.atomic
def override_entry_exam_attempt(
    actor: Any,
    exam_id: str,
    attempt_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """Allow teacher/admin to override any sentence score/feedback and auto-recalculate totals & Pass/Fail."""
    role = getattr(actor, "role", "")
    if role not in ("teacher", "admin", "super_admin"):
        raise ContractAPIException("FORBIDDEN", "Teacher or admin access required.", 403)

    attempt = (
        EntryExamAttempt.objects.select_for_update(of=("self",))
        .select_related("group")
        .filter(id=attempt_id, exam_id=exam_id)
        .first()
    )
    if attempt is None:
        raise ContractAPIException("ATTEMPT_NOT_FOUND", "Entry exam attempt not found.", 404)

    if role == "teacher" and (not attempt.group or attempt.group.teacher_id != actor.id):
        raise ContractAPIException("FORBIDDEN", "You can only override attempts in your own groups.", 403)

    raw_overrides = payload.get("overrides")
    if isinstance(raw_overrides, list) and raw_overrides:
        override_list = raw_overrides
    elif payload.get("itemId"):
        override_list = [payload]
    else:
        raise ContractAPIException("VALIDATION_ERROR", "Provide itemId or overrides list.", 400)

    eval_data = dict(attempt.evaluation_json or {})
    parts = dict(eval_data.get("parts") or {})
    now_iso = timezone.now().isoformat()
    actor_name = getattr(actor, "name", "") or getattr(actor, "id", "teacher")

    applied = 0
    for ov in override_list:
        if not isinstance(ov, dict):
            continue
        item_id = str(ov.get("itemId") or ov.get("id") or "").strip()
        target_part = str(ov.get("part") or "").strip()
        candidate_parts = [target_part] if target_part in ("partA", "partB") else ["partA", "partB"]
        matched = False
        for pk in candidate_parts:
            block = parts.get(pk) or {}
            items = list(block.get("items") or [])
            for item in items:
                if str(item.get("id")) == item_id:
                    max_s = float(item.get("maxScore") or 2.0)
                    if "score" in ov and ov["score"] is not None:
                        raw_s = ov["score"]
                        if isinstance(raw_s, bool) or (isinstance(raw_s, str) and not raw_s.strip()):
                            raise ContractAPIException("VALIDATION_ERROR", f"Invalid score for item '{item_id}'.", 400)
                        try:
                            num_s = float(raw_s)
                        except (TypeError, ValueError):
                            raise ContractAPIException("VALIDATION_ERROR", f"Invalid score for item '{item_id}'.", 400)
                        if not math.isfinite(num_s) or num_s < 0.0 or num_s > max_s:
                            raise ContractAPIException(
                                "VALIDATION_ERROR",
                                f"Score for item '{item_id}' must be between 0 and {max_s}.",
                                400,
                            )
                        new_score = snap_half(num_s, maximum=max_s)
                        item["score"] = new_score
                        item["verdict"] = verdict_for_score(new_score, max_s)
                    if "feedback" in ov and ov["feedback"] is not None:
                        item["feedback"] = str(ov["feedback"]).strip()[:1000]
                    item["overriddenBy"] = actor_name
                    item["overriddenAt"] = now_iso
                    item["source"] = "teacher_override"
                    matched = True
                    applied += 1
                    break
            if matched:
                block["items"] = items
                parts[pk] = block
                break
        if not matched:
            raise ContractAPIException("ITEM_NOT_FOUND", f"Translation item '{item_id}' not found.", 404)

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
            "total_score",
            "max_score",
            "percent",
            "passed",
            "status",
            "grading_status",
            "graded_at",
            "updated_at",
        ]
    )
    return serialize_entry_exam_attempt(attempt)
