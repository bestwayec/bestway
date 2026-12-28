"""General English interactive Gap-Fill & Sentence Correctness Checker.

Design:
- Rule-based and answer-key matching runs FIRST (deterministic, instant, zero cost).
- For open-ended written/edited sentences (no fixed answer key), optionally enriches
  diagnostics via BestWay's existing OpenRouter free-model chain (`openrouter_free`),
  gracefully falling back to the rule-based engine whenever offline or unconfigured.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, wait as futures_wait
import json
import logging
import os
import re
import time
from typing import Any, Callable
from urllib.request import Request, urlopen

from . import instant_evaluator, openrouter_free

logger = logging.getLogger(__name__)

GE_TRANSLATION_BATCH_SIZE = 10
GE_TRANSLATION_MAX_CONCURRENCY = 3
GE_TRANSLATION_CALL_TIMEOUT_SECONDS = 10.0
GE_TRANSLATION_BUDGET_SECONDS = 18.0
GE_TRANSLATION_MIN_AI_CHARS = 2
_ALPHA_CHAR_RE = re.compile(r"[a-zA-Z\u0400-\u04FF]")
_THINK_TAG_RE = re.compile(r"<think>.*?</think>", re.IGNORECASE | re.DOTALL)


def _extract_json_payload(raw_text: str) -> Any:
    """Robustly parse strict JSON, stripping reasoning tags, markdown fences, or prose wrappers."""
    cleaned = _THINK_TAG_RE.sub("", raw_text or "").strip()
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.IGNORECASE).strip()
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        pass
    # Fall back to the outermost JSON object or array if the model added prose.
    obj_start = cleaned.find("{")
    obj_end = cleaned.rfind("}")
    if obj_start != -1 and obj_end > obj_start:
        return json.loads(cleaned[obj_start : obj_end + 1])
    arr_start = cleaned.find("[")
    arr_end = cleaned.rfind("]")
    if arr_start != -1 and arr_end > arr_start:
        return json.loads(cleaned[arr_start : arr_end + 1])
    raise json.JSONDecodeError("No JSON object found", cleaned, 0)

BLANK_RE = re.compile(r"\[__\d+__\]|_{2,}|…+|\.{4,}")
WS_RE = re.compile(r"\s+")
PUNCT_EDGE_RE = re.compile(r"^[\s.,!?;:\"'()]+|[\s.,!?;:\"'()]+$")

CONTRACTION_MAP: dict[str, str] = {
    "don't": "do not",
    "doesn't": "does not",
    "didn't": "did not",
    "isn't": "is not",
    "aren't": "are not",
    "wasn't": "was not",
    "weren't": "were not",
    "haven't": "have not",
    "hasn't": "has not",
    "hadn't": "had not",
    "won't": "will not",
    "wouldn't": "would not",
    "can't": "cannot",
    "couldn't": "could not",
    "shouldn't": "should not",
    "i'm": "i am",
    "you're": "you are",
    "he's": "he is",
    "she's": "she is",
    "it's": "it is",
    "we're": "we are",
    "they're": "they are",
    "i've": "i have",
    "you've": "you have",
    "we've": "we have",
    "they've": "they have",
}


SENTENCE_RULES: list[dict[str, str]] = [
    {
        "pattern": r"\bI\s+am\s+agree\b",
        "replacement": "I agree",
        "category": "verb_form",
        "explanation": "'Agree' is a main verb, not an adjective; use 'I agree' instead of 'I am agree'.",
    },
    {
        "pattern": r"\b(he|she|it)\s+go\b",
        "replacement": r"\1 goes",
        "category": "subject_verb_agreement",
        "explanation": "Third-person singular subjects (he/she/it) require '-es' in the present simple: 'goes'.",
    },
    {
        "pattern": r"\b(he|she|it)\s+have\b",
        "replacement": r"\1 has",
        "category": "subject_verb_agreement",
        "explanation": "Use 'has' (not 'have') with third-person singular subjects (he/she/it).",
    },
    {
        "pattern": r"\b(he|she|it)\s+don't\b",
        "replacement": r"\1 doesn't",
        "category": "subject_verb_agreement",
        "explanation": "Third-person singular negative uses 'doesn't' instead of 'don't'.",
    },
    {
        "pattern": r"\b(he|she|it)\s+do\s+not\b",
        "replacement": r"\1 does not",
        "category": "subject_verb_agreement",
        "explanation": "Third-person singular negative uses 'does not' instead of 'do not'.",
    },
    {
        "pattern": r"\b(doesn't|does\s+not)\s+(goes|has|plays|works|studies|likes|wants)\b",
        "replacement": lambda m: f"{m.group(1)} " + {
            "goes": "go",
            "has": "have",
            "plays": "play",
            "works": "work",
            "studies": "study",
            "likes": "like",
            "wants": "want",
        }[m.group(2).lower()],  # type: ignore[dict-item]
        "category": "auxiliary_base_verb",
        "explanation": "After 'doesn't' / 'does not', always use the base form of the verb without '-s'.",
    },
    {
        "pattern": r"\b(didn't|did\s+not)\s+(went|ate|saw|took|came|bought|wrote|made|had|was|were)\b",
        "replacement": lambda m: f"{m.group(1)} " + {
            "went": "go",
            "ate": "eat",
            "saw": "see",
            "took": "take",
            "came": "come",
            "bought": "buy",
            "wrote": "write",
            "made": "make",
            "had": "have",
            "was": "be",
            "were": "be",
        }[m.group(2).lower()],  # type: ignore[dict-item]
        "category": "past_auxiliary",
        "explanation": "After 'didn't' / 'did not', use the base verb (e.g., 'didn't go', not 'didn't went').",
    },
    {
        "pattern": r"\b(can|could|should|must|will|would|may|might)\s+to\s+([a-z]+)\b",
        "replacement": r"\1 \2",
        "category": "modal_verb",
        "explanation": "Modal verbs (can, must, should, will, etc.) are followed directly by the bare infinitive without 'to'.",
    },
    {
        "pattern": r"\bmore\s+better\b",
        "replacement": "better",
        "category": "comparative",
        "explanation": "'Better' is already a comparative form; avoid double comparatives like 'more better'.",
    },
    {
        "pattern": r"\bmore\s+easier\b",
        "replacement": "easier",
        "category": "comparative",
        "explanation": "'Easier' is already a comparative form; omit 'more'.",
    },
    {
        "pattern": r"\bmost\s+easiest\b",
        "replacement": "easiest",
        "category": "superlative",
        "explanation": "'Easiest' is already a superlative form; omit 'most'.",
    },
    {
        "pattern": r"\blisten\s+music\b",
        "replacement": "listen to music",
        "category": "preposition",
        "explanation": "The verb 'listen' requires the preposition 'to' before an object ('listen to music').",
    },
    {
        "pattern": r"\bexplain\s+me\b",
        "replacement": "explain to me",
        "category": "preposition",
        "explanation": "Use 'explain [something] to me' rather than 'explain me'.",
    },
    {
        "pattern": r"\ba\s+(apple|orange|umbrella|hour|honest|idea|exam|email|interesting)\b",
        "replacement": r"an \1",
        "category": "article",
        "explanation": "Use 'an' before words that begin with a vowel sound (e.g., 'an apple', 'an hour').",
    },
    {
        "pattern": r"\ban\s+(university|useful|european|one-way|book|car|house|student)\b",
        "replacement": r"a \1",
        "category": "article",
        "explanation": "Use 'a' before words that begin with a consonant sound (e.g., 'a university', 'a book').",
    },
    {
        "pattern": r"\b(we|they|you)\s+was\b",
        "replacement": r"\1 were",
        "category": "subject_verb_agreement",
        "explanation": "Use 'were' with plural subjects (we, they) and with 'you'.",
    },
    {
        "pattern": r"\b(they|we|you)\s+is\b",
        "replacement": r"\1 are",
        "category": "subject_verb_agreement",
        "explanation": "Use 'are' with 'you', 'we', and 'they'.",
    },
    {
        "pattern": r"\b(furnitures|equipments|homeworks)\b",
        "replacement": lambda m: m.group(1)[:-1],  # type: ignore[dict-item]
        "category": "uncountable_noun",
        "explanation": "Uncountable nouns like 'furniture', 'equipment', and 'homework' do not take a plural '-s'.",
    },
]


def _normalize_token(value: str) -> str:
    cleaned = (value or "").replace("’", "'").replace("‘", "'").replace("`", "'")
    cleaned = WS_RE.sub(" ", cleaned.strip()).lower()
    return cleaned


def _expand_contractions(text: str) -> str:
    tokens = _normalize_token(text).split(" ")
    return " ".join(CONTRACTION_MAP.get(tok, tok) for tok in tokens)


def _normalize_sentence_for_key(text: str) -> str:
    base = _expand_contractions(text)
    return PUNCT_EDGE_RE.sub("", base)


def _split_accepted_answers(raw: Any) -> list[str]:
    if isinstance(raw, list):
        out: list[str] = []
        for item in raw:
            if isinstance(item, str):
                for part in item.split("|"):
                    cleaned = part.strip()
                    if cleaned and cleaned not in out:
                        out.append(cleaned)
        return out
    if isinstance(raw, str):
        return [part.strip() for part in raw.split("|") if part.strip()]
    return []


def _fill_blank(prompt: str, replacement: str) -> str:
    if not prompt:
        return replacement
    if BLANK_RE.search(prompt):
        return BLANK_RE.sub(replacement, prompt, count=1)
    return f"{prompt.rstrip()} {replacement}".strip()


def _infer_gap_explanation(prompt: str, user_answer: str, correct_answer: str, is_correct: bool) -> str:
    if is_correct:
        return f"Correct! '{correct_answer}' fits the grammar and meaning of the sentence."
    low_corr = correct_answer.lower()
    low_user = user_answer.lower().strip()
    if not low_user:
        return f"No answer entered. The correct form here is '{correct_answer}'."
    if low_corr in {"a", "an", "the"} or low_user in {"a", "an", "the"}:
        return f"Article usage: use '{correct_answer}' in this context (not '{user_answer}')."
    if low_corr in {"in", "on", "at", "to", "for", "of", "with", "from", "by", "about"}:
        return f"Preposition usage: this expression requires '{correct_answer}' rather than '{user_answer}'."
    if low_corr in {"is", "are", "was", "were", "has", "have", "do", "does", "did"} or low_user in {"is", "are", "was", "were", "has", "have", "do", "does"}:
        return f"Verb / agreement form: use '{correct_answer}' to match the subject and tense."
    if low_corr.endswith("s") and low_corr[:-1] == low_user:
        return f"Third-person singular / plural agreement requires '{correct_answer}'."
    if low_corr.endswith("es") and low_corr[:-2] == low_user:
        return f"Third-person singular / plural agreement requires '{correct_answer}'."
    if low_corr.endswith("ed") or low_user.endswith("ed"):
        return f"Tense / participle form: the sentence requires '{correct_answer}' instead of '{user_answer}'."
    return f"Expected '{correct_answer}' instead of '{user_answer}' to make the sentence grammatically accurate."


def check_gap_fill(items: list[dict[str, Any]]) -> dict[str, Any]:
    """Evaluate a list of General English gap-fill or grammar items with exact feedback."""
    results: list[dict[str, Any]] = []
    correct_count = 0

    for idx, item in enumerate(items):
        if not isinstance(item, dict):
            continue
        item_id = str(item.get("id") or f"gap-{idx + 1}")
        prompt = str(item.get("prompt") or item.get("sentence") or "").strip()
        user_answer = str(item.get("userAnswer") if item.get("userAnswer") is not None else item.get("answer") or "").strip()
        accepted = _split_accepted_answers(item.get("correctAnswers") or item.get("correctAnswer"))
        canonical = accepted[0] if accepted else ""
        explicit_explanation = str(item.get("explanation") or "").strip()

        norm_user = _normalize_token(user_answer)
        expanded_user = _expand_contractions(user_answer)
        is_correct = False
        if norm_user and accepted:
            for key in accepted:
                if norm_user == _normalize_token(key) or expanded_user == _expand_contractions(key):
                    is_correct = True
                    break

        if is_correct:
            correct_count += 1

        explanation = explicit_explanation or _infer_gap_explanation(prompt, user_answer, canonical, is_correct)
        filled = _fill_blank(prompt, user_answer or "___")
        corrected = _fill_blank(prompt, canonical or user_answer)

        results.append(
            {
                "id": item_id,
                "prompt": prompt,
                "userAnswer": user_answer,
                "correctAnswer": canonical,
                "acceptedAnswers": accepted,
                "isCorrect": is_correct,
                "status": "correct" if is_correct else "incorrect",
                "filledSentence": filled,
                "correctedSentence": corrected,
                "explanation": explanation,
            }
        )

    total = len(results)
    accuracy = round((correct_count / total) * 100) if total else 0
    return {
        "results": results,
        "correctCount": correct_count,
        "totalCount": total,
        "accuracy": accuracy,
    }


def _apply_rule_engine(sentence: str) -> tuple[str, list[dict[str, str]]]:
    """Run deterministic ESL grammar & usage rules over a written/edited sentence."""
    working = WS_RE.sub(" ", sentence.strip())
    issues: list[dict[str, str]] = []

    # 1. Existing curated patterns from instant_evaluator
    for entry in instant_evaluator.GRAMMAR_PATTERNS:
        pattern = re.compile(entry["pattern"], flags=re.IGNORECASE)
        match = pattern.search(working)
        if not match:
            continue
        matched_text = match.group(0)
        replacement = entry["corrected"].split("/")[0].strip()
        working = pattern.sub(replacement, working, count=1)
        issues.append(
            {
                "original": matched_text,
                "corrected": replacement,
                "category": "grammar",
                "explanation": entry["explanation"],
            }
        )

    # 2. Additional General English sentence rules
    for rule in SENTENCE_RULES:
        pattern = re.compile(rule["pattern"], flags=re.IGNORECASE)
        match = pattern.search(working)
        if not match:
            continue
        matched_text = match.group(0)
        repl = rule["replacement"]
        if callable(repl):
            fixed_chunk = repl(match)
        else:
            fixed_chunk = match.expand(repl)
        # Preserve leading capitalization if the match started with an uppercase letter
        if matched_text and matched_text[0].isupper() and fixed_chunk and fixed_chunk[0].islower():
            fixed_chunk = fixed_chunk[0].upper() + fixed_chunk[1:]
        working = working[: match.start()] + fixed_chunk + working[match.end() :]
        issues.append(
            {
                "original": matched_text,
                "corrected": fixed_chunk,
                "category": rule["category"],
                "explanation": rule["explanation"],
            }
        )

    # 3. Capitalize standalone lowercase 'i'
    if re.search(r"\bi\b", working):
        working = re.sub(r"\bi\b", "I", working)
        issues.append(
            {
                "original": "i",
                "corrected": "I",
                "category": "capitalization",
                "explanation": "The personal pronoun 'I' is always capitalized in English.",
            }
        )

    # 4. Capitalize first letter of sentence
    if working and working[0].isalpha() and working[0].islower():
        first_word = working.split(" ", 1)[0]
        cap_word = first_word[0].upper() + first_word[1:]
        working = working[0].upper() + working[1:]
        issues.append(
            {
                "original": first_word,
                "corrected": cap_word,
                "category": "capitalization",
                "explanation": "Start every English sentence with a capital letter.",
            }
        )

    # 5. Sentence-ending punctuation
    if working and working[-1] not in ".!?":
        working = f"{working}."
        issues.append(
            {
                "original": sentence.strip(),
                "corrected": working,
                "category": "punctuation",
                "explanation": "End a complete sentence with appropriate punctuation ('.', '?', or '!').",
            }
        )

    return working, issues


def _call_openrouter_sentence_check(sentence: str) -> dict[str, Any] | None:
    """Use BestWay's existing OpenRouter free model chain for open-ended sentence checks."""
    api_key = (os.environ.get("OPENROUTER_API_KEY") or "").strip()
    if not api_key:
        return None
    url = openrouter_free.openrouter_url()
    models = openrouter_free.free_models()[:3]
    prompt = (
        "You are an expert English grammar teacher. Check the following student sentence for grammar, "
        "spelling, word choice, and punctuation errors. Return ONLY valid JSON with keys: "
        '{"isCorrect": boolean, "corrected": string, "explanation": string, '
        '"issues": [{"original": string, "corrected": string, "explanation": string}]}.\n'
        f"Sentence: {sentence}"
    )
    for model in models:
        payload = json.dumps(
            {
                "model": model,
                "temperature": 0.1,
                "max_tokens": 350,
                "messages": [
                    {"role": "system", "content": "Return strict JSON only. No markdown fences."},
                    {"role": "user", "content": prompt},
                ],
            }
        ).encode("utf-8")
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "HTTP-Referer": os.environ.get("OPENROUTER_SITE_URL", "https://bestwayec.uz"),
            "X-Title": "BestWay General English Checker",
        }
        try:
            req = Request(url, data=payload, headers=headers, method="POST")
            with urlopen(req, timeout=12) as resp:
                body = json.loads(resp.read().decode("utf-8", errors="replace"))
            content = (
                ((body.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
            ).strip()
            # Strip optional ```json fences
            content = re.sub(r"^```(?:json)?\s*|\s*```$", "", content).strip()
            parsed = json.loads(content)
            if isinstance(parsed, dict) and isinstance(parsed.get("corrected"), str):
                raw_issues = parsed.get("issues") if isinstance(parsed.get("issues"), list) else []
                clean_issues = [
                    {
                        "original": str(i.get("original") or "").strip(),
                        "corrected": str(i.get("corrected") or "").strip(),
                        "category": str(i.get("category") or "grammar").strip(),
                        "explanation": str(i.get("explanation") or "").strip(),
                    }
                    for i in raw_issues
                    if isinstance(i, dict) and (i.get("original") or i.get("corrected"))
                ]
                return {
                    "isCorrect": bool(parsed.get("isCorrect", len(clean_issues) == 0)),
                    "corrected": parsed["corrected"].strip(),
                    "explanation": str(parsed.get("explanation") or "").strip(),
                    "issues": clean_issues,
                    "source": "openrouter_ai",
                    "model": model,
                }
        except Exception:
            continue
    return None


def check_sentence(
    sentence: str,
    expected: str | list[str] | None = None,
    *,
    use_ai_fallback: bool = True,
    ai_caller: Callable[[str], dict[str, Any] | None] | None = None,
) -> dict[str, Any]:
    """Check a written/edited English sentence:
    1. Answer-key matching first (when `expected` is supplied).
    2. Deterministic rule-based grammar/usage diagnostics.
    3. OpenRouter free AI fallback for open-ended sentences (when enabled & configured).
    """
    original = WS_RE.sub(" ", (sentence or "").strip())
    accepted = _split_accepted_answers(expected)

    if accepted:
        norm_in = _normalize_sentence_for_key(original)
        matched = any(norm_in == _normalize_sentence_for_key(key) for key in accepted)
        if matched:
            return {
                "isCorrect": True,
                "status": "correct",
                "original": original,
                "corrected": accepted[0],
                "explanation": "Great job! Your sentence matches the target grammar and meaning.",
                "issues": [],
                "source": "answer_key",
            }
        # Not an exact match: run rule engine to surface specific mistakes alongside the exact target
        _, rule_issues = _apply_rule_engine(original)
        explanation = (
            rule_issues[0]["explanation"]
            if rule_issues
            else f"Compare your sentence carefully with the model answer: '{accepted[0]}'."
        )
        return {
            "isCorrect": False,
            "status": "incorrect",
            "original": original,
            "corrected": accepted[0],
            "explanation": explanation,
            "issues": rule_issues or [
                {
                    "original": original,
                    "corrected": accepted[0],
                    "category": "sentence_structure",
                    "explanation": explanation,
                }
            ],
            "source": "answer_key",
        }

    # Open-ended sentence check: run rule engine first
    corrected, rule_issues = _apply_rule_engine(original)

    # Optionally enrich via OpenRouter free AI fallback when no rule issues caught everything or for nuanced checks
    if use_ai_fallback:
        caller = ai_caller or _call_openrouter_sentence_check
        ai_res = caller(original)
        if ai_res:
            is_ok = bool(ai_res.get("isCorrect")) and len(rule_issues) == 0
            merged_issues = ai_res.get("issues") or rule_issues
            final_corrected = ai_res.get("corrected") or corrected
            final_explanation = (
                ai_res.get("explanation")
                or (merged_issues[0]["explanation"] if merged_issues else "Your sentence looks grammatically correct.")
            )
            return {
                "isCorrect": is_ok,
                "status": "correct" if is_ok else "incorrect",
                "original": original,
                "corrected": final_corrected,
                "explanation": final_explanation,
                "issues": merged_issues,
                "source": ai_res.get("source", "openrouter_ai"),
            }

    is_correct = len(rule_issues) == 0
    return {
        "isCorrect": is_correct,
        "status": "correct" if is_correct else "incorrect",
        "original": original,
        "corrected": corrected,
        "explanation": (
            "Your sentence looks grammatically correct!"
            if is_correct
            else rule_issues[0]["explanation"]
        ),
        "issues": rule_issues,
        "source": "rule_based",
    }


# ---------------------------------------------------------------------------
# Phase 3: General English Proctored Exam (A1–C1 + IELTS Readiness)
#   - UZ <-> EN Sentence Translation (deterministic + OpenRouter free AI fallback)
#   - 3-Part Exam Scoring (Grammar, Reading, Writing) + CEFR + IELTS Verdict
#   - Teacher/Admin JSON Template & Importer (stored in Test + Question, 0 migrations)
# ---------------------------------------------------------------------------

UZBEK_APOSTROPHE_RE = re.compile(r"[‘’`´ʻʼ']")
TRANSLATION_WORD_RE = re.compile(r"[a-z0-9']+")
ALLOWED_GRAMMAR_KINDS = {"mcq", "gap_fill", "error_correction"}
ALLOWED_READING_KINDS = {"mcq", "multiple_choice", "short_answer", "gap_fill"}
ALLOWED_TRANSLATION_DIRECTIONS = {"uz_to_en", "en_to_uz"}
GE_EXAM_FORMAT_TAG = "general_english_exam_v1"


def _normalize_translation_text(text: str, direction: str = "uz_to_en") -> str:
    """Normalize EN or UZ sentence text for deterministic reference matching."""
    cleaned = UZBEK_APOSTROPHE_RE.sub("'", (text or "").strip().lower())
    cleaned = WS_RE.sub(" ", cleaned)
    if direction == "uz_to_en":
        cleaned = _expand_contractions(cleaned)
    else:
        # Normalize common Uzbek orthography variants (o', g')
        cleaned = cleaned.replace("o '", "o'").replace("g '", "g'")
    return PUNCT_EDGE_RE.sub("", cleaned).strip()


def _token_similarity(a: str, b: str) -> float:
    """Token F1 + prefix-tolerant similarity for sentence translations."""
    toks_a = TRANSLATION_WORD_RE.findall(a)
    toks_b = TRANSLATION_WORD_RE.findall(b)
    if not toks_a or not toks_b:
        return 0.0
    set_a = set(toks_a)
    set_b = set(toks_b)
    overlap = len(set_a & set_b)
    if overlap == 0:
        return 0.0
    precision = overlap / len(set_a)
    recall = overlap / len(set_b)
    return (2 * precision * recall) / (precision + recall)


def _is_too_short_for_ai(text: str) -> bool:
    """Skip AI calls for empty, punctuation-only, or ultra-short translation answers."""
    cleaned = WS_RE.sub(" ", (text or "").strip())
    if len(cleaned) < GE_TRANSLATION_MIN_AI_CHARS:
        return True
    if not _ALPHA_CHAR_RE.search(cleaned):
        return True
    return False


def _deterministic_translation_result(
    original: str,
    references: list[str],
    dir_norm: str,
    source_text: str,
    best_sim: float,
) -> dict[str, Any]:
    canonical = references[0] if references else ""
    partial_score = round(best_sim, 2) if best_sim >= 0.5 else 0.0
    return {
        "isCorrect": False,
        "score": partial_score,
        "status": "partial" if partial_score >= 0.5 else "incorrect",
        "direction": dir_norm,
        "sourceText": source_text,
        "userAnswer": original,
        "corrected": canonical,
        "referenceAnswers": references,
        "explanation": (
            "Close meaning — review grammar and wording carefully."
            if partial_score >= 0.5
            else ""
        ),
        "source": "deterministic",
    }


def _call_openrouter_translation_check(
    student_answer: str,
    source_text: str,
    references: list[str],
    direction: str,
    *,
    timeout: float = GE_TRANSLATION_CALL_TIMEOUT_SECONDS,
) -> dict[str, Any] | None:
    """Evaluate a single EN<->UZ sentence translation using OpenRouter models (safe offline fallback)."""
    api_key = (os.environ.get("OPENROUTER_API_KEY") or "").strip()
    if not api_key:
        return None
    url = openrouter_free.openrouter_url()
    models = openrouter_free.free_models()[:2]
    dir_label = "Uzbek to English" if direction == "uz_to_en" else "English to Uzbek"
    ref_preview = " | ".join(references[:3])
    prompt = (
        f"You are an expert bilingual English-Uzbek teacher grading a {dir_label} sentence translation.\n"
        f"Source sentence: {source_text}\n"
        f"Reference translation(s): {ref_preview}\n"
        f"Student translation: {student_answer}\n"
        "Accept semantically accurate, natural translations even when wording differs from the reference. "
        "Return ONLY valid JSON: "
        '{"isCorrect": boolean, "score": number_between_0_and_1, "corrected": string, "explanation": string}.'
    )
    for model in models:
        payload = json.dumps(
            {
                "model": model,
                "temperature": 0.1,
                "max_tokens": 280,
                "messages": [
                    {"role": "system", "content": "Return strict JSON only. No markdown fences."},
                    {"role": "user", "content": prompt},
                ],
            }
        ).encode("utf-8")
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "HTTP-Referer": os.environ.get("OPENROUTER_SITE_URL", "https://bestwayec.uz"),
            "X-Title": "BestWay General English Translation Checker",
        }
        try:
            req = Request(url, data=payload, headers=headers, method="POST")
            with urlopen(req, timeout=timeout) as resp:
                body = json.loads(resp.read().decode("utf-8", errors="replace"))
            content = (
                ((body.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
            ).strip()
            content = re.sub(r"^```(?:json)?\s*|\s*```$", "", content).strip()
            parsed = json.loads(content)
            if isinstance(parsed, dict) and "isCorrect" in parsed:
                raw_score = parsed.get("score")
                try:
                    score = max(0.0, min(1.0, float(raw_score))) if raw_score is not None else (1.0 if parsed["isCorrect"] else 0.0)
                except (TypeError, ValueError):
                    score = 1.0 if parsed["isCorrect"] else 0.0
                return {
                    "isCorrect": bool(parsed["isCorrect"]) or score >= 0.8,
                    "score": round(score, 2),
                    "corrected": str(parsed.get("corrected") or (references[0] if references else student_answer)).strip(),
                    "explanation": str(parsed.get("explanation") or "").strip(),
                    "source": "openrouter_ai",
                    "model": model,
                }
        except Exception:
            continue
    return None


def _call_openrouter_translation_batch(
    batch_items: list[dict[str, Any]],
    *,
    per_call_timeout: float = GE_TRANSLATION_CALL_TIMEOUT_SECONDS,
    deadline: float | None = None,
    models: list[str] | None = None,
    transport: Callable[[Request, float], bytes] | None = None,
) -> dict[str, dict[str, Any]]:
    """Evaluate up to GE_TRANSLATION_BATCH_SIZE translations in ONE JSON request.

    Respects `deadline` (time.monotonic() ceiling) and returns partial valid entries
    keyed by item `id`. Never raises; callers deterministically grade any missing IDs.
    """
    if not batch_items:
        return {}
    api_key = (os.environ.get("OPENROUTER_API_KEY") or "").strip()
    if not api_key and transport is None:
        return {}
    url = openrouter_free.openrouter_url()
    candidate_models = (models if models is not None else openrouter_free.free_models())[:2]
    prompt_items = [
        {
            "id": item["id"],
            "direction": "Uzbek to English" if item["direction"] == "uz_to_en" else "English to Uzbek",
            "source": item["sourceText"],
            "references": item["references"][:3],
            "studentAnswer": item["userAnswer"],
        }
        for item in batch_items
    ]
    user_content = (
        "Grade each EN<->UZ sentence translation below. Accept semantically accurate, natural "
        "translations even when wording differs from the reference. "
        "Keep every explanation concise (max 12 words). "
        "Return ONLY valid minified JSON of the form:\n"
        '{"items":[{"id":"...","isCorrect":true,"score":1,"corrected":"...","explanation":"short"}]}'
        f"\nItems:\n{json.dumps(prompt_items, ensure_ascii=False)}"
    )
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "HTTP-Referer": os.environ.get("OPENROUTER_SITE_URL", "https://bestwayec.uz"),
        "X-Title": "BestWay General English Batch Translation Checker",
    }
    valid_ids = {item["id"] for item in batch_items}
    ref_map = {item["id"]: item["references"] for item in batch_items}

    for model in candidate_models:
        call_timeout = float(per_call_timeout)
        if deadline is not None:
            remaining = deadline - time.monotonic()
            if remaining <= 1.0:
                break
            call_timeout = min(call_timeout, remaining)
        body_dict: dict[str, Any] = {
            "model": model,
            "temperature": 0.1,
            "max_tokens": min(3200, 180 * len(batch_items) + 200),
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": "Return compact strict JSON only. No markdown fences or reasoning text."},
                {"role": "user", "content": user_content},
            ],
        }
        # Avoid reasoning-only slowness when calling DeepSeek models
        if "deepseek" in model.lower():
            body_dict["reasoning"] = {"enabled": False}
        payload = json.dumps(body_dict).encode("utf-8")
        try:
            req = Request(url, data=payload, headers=headers, method="POST")
            if transport is not None:
                raw_bytes = transport(req, call_timeout)
            else:
                with urlopen(req, timeout=call_timeout) as resp:
                    raw_bytes = resp.read()
            body = json.loads(raw_bytes.decode("utf-8", errors="replace"))
            choice = (body.get("choices") or [{}])[0]
            finish_reason = choice.get("finish_reason")
            content = ((choice.get("message") or {}).get("content") or "").strip()
            try:
                parsed = _extract_json_payload(content)
            except json.JSONDecodeError:
                logger.warning(
                    "GE translation batch JSON parse failed on model %s (len=%d finish=%s)",
                    model,
                    len(content),
                    finish_reason,
                )
                continue
            raw_list = parsed.get("items") if isinstance(parsed, dict) else (parsed if isinstance(parsed, list) else None)
            if not isinstance(raw_list, list):
                continue
            out: dict[str, dict[str, Any]] = {}
            for entry in raw_list:
                if not isinstance(entry, dict):
                    continue
                item_id = str(entry.get("id") or "").strip()
                if item_id not in valid_ids or "isCorrect" not in entry:
                    continue
                raw_score = entry.get("score")
                try:
                    score = (
                        max(0.0, min(1.0, float(raw_score)))
                        if raw_score is not None
                        else (1.0 if entry["isCorrect"] else 0.0)
                    )
                except (TypeError, ValueError):
                    score = 1.0 if entry["isCorrect"] else 0.0
                refs = ref_map.get(item_id) or []
                out[item_id] = {
                    "isCorrect": bool(entry["isCorrect"]) or score >= 0.8,
                    "score": round(score, 2),
                    "corrected": str(entry.get("corrected") or (refs[0] if refs else "")).strip(),
                    "explanation": str(entry.get("explanation") or "").strip(),
                    "source": "openrouter_ai",
                    "model": model,
                }
            if out:
                return out
        except Exception as exc:
            logger.warning("GE translation batch failed on model %s (%s)", model, type(exc).__name__)
            continue
    return {}


def _apply_ai_translation_result(
    original: str,
    references: list[str],
    dir_norm: str,
    source_text: str,
    best_sim: float,
    ai_res: dict[str, Any],
) -> dict[str, Any]:
    canonical = references[0] if references else ""
    is_ok = bool(ai_res.get("isCorrect"))
    score = float(ai_res.get("score", 1.0 if is_ok else round(best_sim, 2)))
    resolved_corrected = ai_res.get("corrected") or canonical
    raw_expl = str(ai_res.get("explanation") or "").strip()
    clean_expl = _clean_translation_feedback(raw_expl, resolved_corrected)
    if not clean_expl and is_ok:
        clean_expl = "Accurate translation."
    return {
        "isCorrect": is_ok,
        "score": round(max(0.0, min(1.0, score)), 2),
        "status": "correct" if is_ok else ("partial" if score >= 0.5 else "incorrect"),
        "direction": dir_norm,
        "sourceText": source_text,
        "userAnswer": original,
        "corrected": resolved_corrected,
        "referenceAnswers": references,
        "explanation": clean_expl,
        "source": ai_res.get("source", "openrouter_ai"),
    }


_MODEL_PREFIX_RE = re.compile(
    r"(?:^|\s+)(?:compare\s+with\s+)?model\s+(?:answer|translation)\s*:\s*['\"“”]?.*$",
    re.IGNORECASE,
)


def _clean_translation_feedback(feedback: str, model_translation: str = "", *, is_blank: bool = False) -> str:
    """Ensure translation feedback never duplicates the model translation or creates double periods (`'.`)."""
    if is_blank:
        return "No translation entered."
    cleaned = WS_RE.sub(" ", (feedback or "").strip())
    if not cleaned:
        return ""
    # Strip redundant trailing "Model answer: '...'" / "Model translation: '...'" clauses
    stripped = _MODEL_PREFIX_RE.sub("", cleaned).strip()
    if stripped != cleaned:
        cleaned = stripped
    if not cleaned:
        return ""
    if model_translation:
        norm_fb = _normalize_translation_text(cleaned, "uz_to_en")
        norm_model = _normalize_translation_text(model_translation, "uz_to_en")
        if norm_model and (norm_fb == norm_model or (len(norm_model) >= 12 and norm_model in norm_fb)):
            return ""
    # Guard against accidental double period artifacts like `'.`
    cleaned = re.sub(r"\.(['\"])\.", r".\1", cleaned)
    return cleaned


def check_translation(
    student_answer: str,
    reference_answers: str | list[str],
    *,
    direction: str = "uz_to_en",
    source_text: str = "",
    use_ai_fallback: bool = True,
    ai_caller: Callable[[str, str, list[str], str], dict[str, Any] | None] | None = None,
) -> dict[str, Any]:
    """Grade a single UZ->EN or EN->UZ sentence translation.

    1. Deterministic normalized reference matching runs first (instant, exact).
    2. High-overlap deterministic tolerance accepts minor punctuation/article/synonym differences.
    3. Optional OpenRouter free AI fallback evaluates nuanced paraphrases; never crashes offline.
    """
    dir_norm = direction if direction in ALLOWED_TRANSLATION_DIRECTIONS else "uz_to_en"
    original = WS_RE.sub(" ", (student_answer or "").strip())
    references = _split_accepted_answers(reference_answers)
    canonical = references[0] if references else ""

    if not original:
        return {
            "isCorrect": False,
            "score": 0.0,
            "status": "unanswered",
            "direction": dir_norm,
            "sourceText": source_text,
            "userAnswer": "",
            "corrected": canonical,
            "referenceAnswers": references,
            "explanation": "No translation entered.",
            "source": "deterministic",
        }

    norm_student = _normalize_translation_text(original, dir_norm)
    best_sim = 0.0
    for ref in references:
        norm_ref = _normalize_translation_text(ref, dir_norm)
        if norm_ref and norm_student == norm_ref:
            return {
                "isCorrect": True,
                "score": 1.0,
                "status": "correct",
                "direction": dir_norm,
                "sourceText": source_text,
                "userAnswer": original,
                "corrected": ref,
                "referenceAnswers": references,
                "explanation": "Accurate translation matching the reference sentence.",
                "source": "reference_match",
            }
        best_sim = max(best_sim, _token_similarity(norm_student, norm_ref))

    if best_sim >= 0.85:
        return {
            "isCorrect": True,
            "score": 1.0,
            "status": "correct",
            "direction": dir_norm,
            "sourceText": source_text,
            "userAnswer": original,
            "corrected": canonical,
            "referenceAnswers": references,
            "explanation": "Accurate translation with equivalent meaning.",
            "source": "reference_match",
        }

    # Skip AI for ultra-short or non-alphabetic entries (instant deterministic score)
    if _is_too_short_for_ai(original):
        return _deterministic_translation_result(original, references, dir_norm, source_text, best_sim)

    # Try OpenRouter free AI fallback for semantic equivalence (never crashes offline)
    if use_ai_fallback and references:
        caller = ai_caller or _call_openrouter_translation_check
        try:
            ai_res = caller(original, source_text, references, dir_norm)
        except Exception:
            ai_res = None
        if ai_res:
            return _apply_ai_translation_result(original, references, dir_norm, source_text, best_sim, ai_res)

    # Deterministic fallback when AI is unavailable/offline
    return _deterministic_translation_result(original, references, dir_norm, source_text, best_sim)


def compute_cefr_and_ielts_readiness(
    grammar_pct: int,
    reading_pct: int,
    writing_pct: int,
    overall_pct: int,
) -> dict[str, Any]:
    """Map General English 3-part scores to CEFR (A1–C1) and IELTS Readiness verdict."""
    if overall_pct >= 85:
        cefr = "C1"
    elif overall_pct >= 70:
        cefr = "B2"
    elif overall_pct >= 55:
        cefr = "B1"
    elif overall_pct >= 38:
        cefr = "A2"
    else:
        cefr = "A1"

    part_scores = {"grammar": grammar_pct, "reading": reading_pct, "writing": writing_pct}
    weakest_part = min(part_scores, key=lambda k: part_scores[k])
    ready = overall_pct >= 68 and min(part_scores.values()) >= 50

    return {
        "cefrLevel": cefr,
        "ieltsReadiness": {
            "ready": ready,
            "verdictCode": "ready_for_ielts" if ready else "build_foundation",
            "label": "Ready for IELTS" if ready else "Build General English Foundation",
            "weakestPart": weakest_part,
            "summary": (
                f"Strong {cefr} General English foundation ({overall_pct}%). You are ready to start IELTS exam preparation."
                if ready
                else f"Current level is {cefr} ({overall_pct}%). Strengthen your {weakest_part} foundation before moving to full IELTS prep."
            ),
        },
    }


def evaluate_general_english_exam(
    exam_spec: dict[str, Any],
    answers: dict[str, Any],
    *,
    violations: list[dict[str, Any]] | list[str] | None = None,
    use_ai_fallback: bool = True,
    ai_caller: Callable[[str, str, list[str], str], dict[str, Any] | None] | None = None,
    ai_batch_caller: Callable[[list[dict[str, Any]]], dict[str, dict[str, Any]]] | None = None,
    ai_budget_seconds: float | None = None,
    batch_size: int = GE_TRANSLATION_BATCH_SIZE,
) -> dict[str, Any]:
    """Score a complete 3-part General English exam (Grammar, Reading, Writing EN<->UZ)."""
    parts = exam_spec.get("parts") or {}
    ans_map = answers if isinstance(answers, dict) else {}

    # 1. Grammar (MCQ / Gap-fill / Error Correction)
    grammar_raw = parts.get("grammar") or []
    grammar_items: list[dict[str, Any]] = []
    grammar_correct = 0
    for idx, q in enumerate(grammar_raw):
        qid = str(q.get("id") or f"gr-{idx + 1}")
        kind = str(q.get("kind") or "gap_fill").lower()
        prompt = str(q.get("prompt") or "")
        user_val = str(ans_map.get(qid) or "").strip()
        accepted = _split_accepted_answers(q.get("correctAnswers") or q.get("correctAnswer"))
        canonical = accepted[0] if accepted else ""
        if kind == "error_correction":
            res = check_sentence(user_val, accepted, use_ai_fallback=False)
            is_ok = bool(res["isCorrect"])
            explanation = str(q.get("explanation") or res["explanation"])
        else:
            norm_u = _normalize_token(user_val)
            exp_u = _expand_contractions(user_val)
            is_ok = bool(norm_u) and any(
                norm_u == _normalize_token(k) or exp_u == _expand_contractions(k)
                for k in accepted
            )
            explanation = str(q.get("explanation") or _infer_gap_explanation(prompt, user_val, canonical, is_ok))
        if is_ok:
            grammar_correct += 1
        grammar_items.append(
            {
                "id": qid,
                "kind": kind,
                "prompt": prompt,
                "userAnswer": user_val,
                "correctAnswer": canonical,
                "acceptedAnswers": accepted,
                "isCorrect": is_ok,
                "score": 1.0 if is_ok else 0.0,
                "maxScore": 1.0,
                "explanation": explanation,
            }
        )
    grammar_max = len(grammar_items)
    grammar_pct = round((grammar_correct / grammar_max) * 100) if grammar_max else 0

    # 2. Reading (Passage + MCQ / Short Answer)
    reading_block = parts.get("reading") or {}
    reading_raw = reading_block.get("questions") or []
    reading_items: list[dict[str, Any]] = []
    reading_correct = 0
    for idx, q in enumerate(reading_raw):
        qid = str(q.get("id") or f"rd-{idx + 1}")
        kind = str(q.get("kind") or "mcq").lower()
        prompt = str(q.get("prompt") or "")
        user_val = str(ans_map.get(qid) or "").strip()
        accepted = _split_accepted_answers(q.get("correctAnswers") or q.get("correctAnswer"))
        canonical = accepted[0] if accepted else ""
        norm_u = _normalize_token(user_val)
        exp_u = _expand_contractions(user_val)
        is_ok = bool(norm_u) and any(
            norm_u == _normalize_token(k) or exp_u == _expand_contractions(k)
            for k in accepted
        )
        if is_ok:
            reading_correct += 1
        reading_items.append(
            {
                "id": qid,
                "kind": kind,
                "prompt": prompt,
                "userAnswer": user_val,
                "correctAnswer": canonical,
                "acceptedAnswers": accepted,
                "isCorrect": is_ok,
                "score": 1.0 if is_ok else 0.0,
                "maxScore": 1.0,
                "explanation": str(q.get("explanation") or _infer_gap_explanation(prompt, user_val, canonical, is_ok)),
            }
        )
    reading_max = len(reading_items)
    reading_pct = round((reading_correct / reading_max) * 100) if reading_max else 0

    # 3. Writing (UZ -> EN & EN -> UZ Sentence Translation)
    # Run instant deterministic checks first; batch remaining answers with a strict time budget
    # so large exams (e.g. 30 translations) finish fast without starving Gunicorn workers.
    writing_raw = parts.get("writing") or []
    writing_resolved: dict[int, dict[str, Any]] = {}
    pending_ai: list[dict[str, Any]] = []
    meta_by_idx: list[dict[str, Any]] = []

    for idx, q in enumerate(writing_raw):
        qid = str(q.get("id") or f"wr-{idx + 1}")
        direction = str(q.get("direction") or "uz_to_en").lower()
        dir_norm = direction if direction in ALLOWED_TRANSLATION_DIRECTIONS else "uz_to_en"
        source_text = str(q.get("sourceText") or q.get("prompt") or "")
        user_val = WS_RE.sub(" ", str(ans_map.get(qid) or "").strip())
        refs = _split_accepted_answers(q.get("referenceAnswers") or q.get("correctAnswers") or q.get("correctAnswer"))
        meta_by_idx.append(
            {
                "idx": idx,
                "id": qid,
                "direction": dir_norm,
                "sourceText": source_text,
                "userAnswer": user_val,
                "references": refs,
            }
        )

        # Instant deterministic pass (no AI call)
        det_res = check_translation(
            user_val,
            refs,
            direction=dir_norm,
            source_text=source_text,
            use_ai_fallback=False,
        )
        if (
            not use_ai_fallback
            or not refs
            or not user_val
            or _is_too_short_for_ai(user_val)
            or det_res["source"] == "reference_match"
        ):
            writing_resolved[idx] = det_res
        else:
            norm_student = _normalize_translation_text(user_val, dir_norm)
            best_sim = max(
                (_token_similarity(norm_student, _normalize_translation_text(r, dir_norm)) for r in refs),
                default=0.0,
            )
            pending_ai.append(
                {
                    "idx": idx,
                    "id": qid,
                    "direction": dir_norm,
                    "sourceText": source_text,
                    "userAnswer": user_val,
                    "references": refs,
                    "bestSim": best_sim,
                }
            )

    if pending_ai:
        try:
            default_budget = float(
                os.environ.get("GE_TRANSLATION_BUDGET_SECONDS", str(GE_TRANSLATION_BUDGET_SECONDS))
                or GE_TRANSLATION_BUDGET_SECONDS
            )
        except ValueError:
            default_budget = GE_TRANSLATION_BUDGET_SECONDS
        budget_s = max(0.0, default_budget if ai_budget_seconds is None else float(ai_budget_seconds))
        deadline = time.monotonic() + budget_s

        ai_results_by_id: dict[str, dict[str, Any]] = {}
        if ai_caller is not None:
            for item in pending_ai:
                if time.monotonic() >= deadline:
                    break
                try:
                    single = ai_caller(
                        item["userAnswer"],
                        item["sourceText"],
                        item["references"],
                        item["direction"],
                    )
                except Exception:
                    single = None
                if single:
                    ai_results_by_id[item["id"]] = single
        elif ai_batch_caller is not None or (os.environ.get("OPENROUTER_API_KEY") or "").strip():
            safe_batch_size = max(1, int(batch_size or GE_TRANSLATION_BATCH_SIZE))
            chunks = [pending_ai[i : i + safe_batch_size] for i in range(0, len(pending_ai), safe_batch_size)]

            def _run_chunk(chunk: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
                if time.monotonic() >= deadline:
                    return {}
                if ai_batch_caller is not None:
                    return ai_batch_caller(chunk) or {}
                return _call_openrouter_translation_batch(
                    chunk,
                    per_call_timeout=GE_TRANSLATION_CALL_TIMEOUT_SECONDS,
                    deadline=deadline,
                )

            max_workers = min(GE_TRANSLATION_MAX_CONCURRENCY, len(chunks))
            if max_workers <= 1:
                for chunk in chunks:
                    try:
                        chunk_res = _run_chunk(chunk)
                        if isinstance(chunk_res, dict):
                            ai_results_by_id.update(chunk_res)
                    except Exception as exc:
                        logger.warning("GE translation batch error: %s", type(exc).__name__)
            else:
                pool = ThreadPoolExecutor(max_workers=max_workers)
                try:
                    futures = [pool.submit(_run_chunk, chunk) for chunk in chunks]
                    remaining = max(0.5, deadline - time.monotonic())
                    done_futs, not_done_futs = futures_wait(futures, timeout=remaining)
                    for fut in done_futs:
                        try:
                            chunk_res = fut.result()
                            if isinstance(chunk_res, dict):
                                ai_results_by_id.update(chunk_res)
                        except Exception as exc:
                            logger.warning("GE translation batch error: %s", type(exc).__name__)
                    if not_done_futs:
                        logger.warning(
                            "GE translation budget reached (%ss); falling back deterministically for %d pending batch(es)",
                            budget_s,
                            len(not_done_futs),
                        )
                finally:
                    # Never block the HTTP response waiting for a slow OpenRouter socket after the deadline.
                    pool.shutdown(wait=False, cancel_futures=True)

        for item in pending_ai:
            ai_res = ai_results_by_id.get(item["id"])
            if ai_res:
                writing_resolved[item["idx"]] = _apply_ai_translation_result(
                    item["userAnswer"],
                    item["references"],
                    item["direction"],
                    item["sourceText"],
                    item["bestSim"],
                    ai_res,
                )
            else:
                writing_resolved[item["idx"]] = _deterministic_translation_result(
                    item["userAnswer"],
                    item["references"],
                    item["direction"],
                    item["sourceText"],
                    item["bestSim"],
                )

    writing_items: list[dict[str, Any]] = []
    writing_score_sum = 0.0
    for meta in meta_by_idx:
        tr = writing_resolved[meta["idx"]]
        writing_score_sum += float(tr["score"])
        writing_items.append(
            {
                "id": meta["id"],
                "direction": tr["direction"],
                "sourceText": meta["sourceText"],
                "userAnswer": tr["userAnswer"],
                "correctAnswer": tr["corrected"],
                "isCorrect": tr["isCorrect"],
                "status": tr["status"],
                "score": tr["score"],
                "maxScore": 1.0,
                "explanation": tr["explanation"],
                "source": tr["source"],
            }
        )
    writing_max = len(writing_items)
    writing_pct = round((writing_score_sum / writing_max) * 100) if writing_max else 0

    total_score = round(grammar_correct + reading_correct + writing_score_sum, 2)
    total_max = grammar_max + reading_max + writing_max
    overall_pct = round((total_score / total_max) * 100) if total_max else 0

    readiness = compute_cefr_and_ielts_readiness(grammar_pct, reading_pct, writing_pct, overall_pct)
    violation_list = violations if isinstance(violations, list) else []

    return {
        "examTitle": str(exam_spec.get("title") or "General English Diagnostic Exam"),
        "totalScore": total_score,
        "maxScore": total_max,
        "percentage": overall_pct,
        "cefrLevel": readiness["cefrLevel"],
        "ieltsReadiness": readiness["ieltsReadiness"],
        "violationsCount": len(violation_list),
        "parts": {
            "grammar": {
                "score": grammar_correct,
                "maxScore": grammar_max,
                "accuracy": grammar_pct,
                "items": grammar_items,
            },
            "reading": {
                "score": reading_correct,
                "maxScore": reading_max,
                "accuracy": reading_pct,
                "items": reading_items,
            },
            "writing": {
                "score": round(writing_score_sum, 2),
                "maxScore": writing_max,
                "accuracy": writing_pct,
                "items": writing_items,
            },
        },
    }


def general_english_template() -> dict[str, Any]:
    """Return a clean, ready-to-import 3-part General English Exam JSON template."""
    return {
        "schemaVersion": "general-english-1.0",
        "title": "General English Diagnostic Exam (A1–C1)",
        "description": "3-part proctored General English assessment covering Grammar, Reading, and EN↔UZ Translation to determine CEFR level and IELTS readiness.",
        "targetLevel": "A1-C1",
        "durationMinutes": 45,
        "publish": False,
        "parts": {
            "grammar": [
                {
                    "id": "gr-1",
                    "kind": "mcq",
                    "prompt": "She _____ in Tashkent since 2021.",
                    "options": ["lives", "has lived", "is living", "lived"],
                    "correctAnswers": ["has lived"],
                    "explanation": "Use the present perfect ('has lived') with 'since' for actions continuing up to the present.",
                },
                {
                    "id": "gr-2",
                    "kind": "gap_fill",
                    "prompt": "If I _____ enough time tomorrow, I will review the reading passage again.",
                    "correctAnswers": ["have"],
                    "explanation": "First conditional uses present simple ('have') in the if-clause.",
                },
                {
                    "id": "gr-3",
                    "kind": "error_correction",
                    "prompt": "Correct the sentence: He don't goes to school on Sunday.",
                    "correctAnswers": ["He doesn't go to school on Sunday.", "He does not go to school on Sunday."],
                    "explanation": "Third-person singular negative uses 'doesn't' followed by the base verb 'go'.",
                },
            ],
            "reading": {
                "title": "How Daily Reading Builds Fluency",
                "level": "B1–B2",
                "passage": (
                    "Language learners who read for twenty minutes every day build vocabulary faster than those who only memorize isolated word lists. "
                    "Seeing words in authentic stories and articles shows how grammar, collocations, and tone work together in real communication.\n\n"
                    "Teachers recommend choosing texts where about 90 percent of the words are already familiar. "
                    "This balance keeps motivation high while allowing readers to infer new meanings from context."
                ),
                "questions": [
                    {
                        "id": "rd-1",
                        "kind": "mcq",
                        "prompt": "Why is daily reading more effective than memorizing isolated word lists?",
                        "options": [
                            "It eliminates the need for any grammar study.",
                            "It shows how vocabulary, grammar, and tone work in real context.",
                            "It takes less than five minutes a week.",
                            "It only works for native speakers.",
                        ],
                        "correctAnswers": ["It shows how vocabulary, grammar, and tone work in real context."],
                        "explanation": "Paragraph 1 explains that authentic texts show how grammar, collocations, and tone work together.",
                    },
                    {
                        "id": "rd-2",
                        "kind": "short_answer",
                        "prompt": "Approximately what percentage of words in a text should already be familiar? (Write a number)",
                        "correctAnswers": ["90", "90%", "ninety"],
                        "explanation": "Paragraph 2 recommends texts where about 90 percent of the words are already familiar.",
                    },
                ],
            },
            "writing": [
                {
                    "id": "wr-1",
                    "direction": "uz_to_en",
                    "sourceText": "Men har kuni ingliz tilini o‘rganaman.",
                    "referenceAnswers": [
                        "I study English every day.",
                        "I learn English every day.",
                    ],
                    "hint": "Use Present Simple for daily habits.",
                },
                {
                    "id": "wr-2",
                    "direction": "en_to_uz",
                    "sourceText": "She has already finished her homework.",
                    "referenceAnswers": [
                        "U uy vazifasini allaqachon tugatgan.",
                        "U uyga vazifasini allaqachon tugatdi.",
                        "U allaqachon uy vazifasini tugatdi.",
                    ],
                    "hint": "Translate 'already finished' naturally into Uzbek.",
                },
            ],
        },
    }


def validate_general_english_payload(payload: Any) -> dict[str, Any]:
    """Validate and normalize a General English exam import payload (raises 400 ContractAPIException)."""
    from common.api.exceptions import ContractAPIException

    def bad(msg: str) -> None:
        raise ContractAPIException("VALIDATION_ERROR", msg, 400)

    if not isinstance(payload, dict):
        bad("Import payload must be a JSON object.")

    title = str(payload.get("title") or "").strip()
    if len(title) < 3 or len(title) > 200:
        bad("title must be between 3 and 200 characters.")

    description = str(payload.get("description") or "").strip()[:1000]
    target_level = str(payload.get("targetLevel") or payload.get("level") or "A1-C1").strip()[:50]

    raw_dur = payload.get("durationMinutes", 45)
    try:
        duration_minutes = int(raw_dur)
    except (TypeError, ValueError):
        bad("durationMinutes must be an integer between 5 and 180.")
    if duration_minutes < 5 or duration_minutes > 180:
        bad("durationMinutes must be between 5 and 180.")

    parts = payload.get("parts")
    if not isinstance(parts, dict):
        bad("parts object is required with grammar, reading, and writing sections.")

    raw_grammar = parts.get("grammar")
    if not isinstance(raw_grammar, list) or not raw_grammar:
        bad("parts.grammar must be a non-empty list of questions.")

    norm_grammar: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_grammar):
        if not isinstance(item, dict):
            bad(f"parts.grammar[{idx}] must be an object.")
        kind = str(item.get("kind") or "gap_fill").strip().lower()
        if kind not in ALLOWED_GRAMMAR_KINDS:
            bad(f"parts.grammar[{idx}].kind must be one of: mcq, gap_fill, error_correction.")
        prompt = str(item.get("prompt") or "").strip()
        if not prompt:
            bad(f"parts.grammar[{idx}].prompt is required.")
        correct = _split_accepted_answers(item.get("correctAnswers") or item.get("correctAnswer"))
        if not correct:
            bad(f"parts.grammar[{idx}].correctAnswers must be non-empty.")
        options = item.get("options")
        if kind == "mcq":
            if not isinstance(options, list) or len([o for o in options if isinstance(o, str) and o.strip()]) < 2:
                bad(f"parts.grammar[{idx}].options must contain at least 2 choices for mcq.")
            clean_options = [o.strip() for o in options if isinstance(o, str) and o.strip()]
        else:
            clean_options = None
        norm_grammar.append(
            {
                "id": str(item.get("id") or f"gr-{idx + 1}").strip(),
                "kind": kind,
                "prompt": prompt,
                "options": clean_options,
                "correctAnswers": correct,
                "explanation": str(item.get("explanation") or "").strip(),
            }
        )

    raw_reading = parts.get("reading")
    if not isinstance(raw_reading, dict):
        bad("parts.reading must be an object with passage and questions.")
    passage = str(raw_reading.get("passage") or "").strip()
    if len(passage) < 20:
        bad("parts.reading.passage must be at least 20 characters.")
    raw_reading_qs = raw_reading.get("questions")
    if not isinstance(raw_reading_qs, list) or not raw_reading_qs:
        bad("parts.reading.questions must be a non-empty list.")
    norm_reading_qs: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_reading_qs):
        if not isinstance(item, dict):
            bad(f"parts.reading.questions[{idx}] must be an object.")
        kind = str(item.get("kind") or "mcq").strip().lower()
        if kind not in ALLOWED_READING_KINDS:
            bad(f"parts.reading.questions[{idx}].kind must be mcq or short_answer.")
        prompt = str(item.get("prompt") or "").strip()
        if not prompt:
            bad(f"parts.reading.questions[{idx}].prompt is required.")
        correct = _split_accepted_answers(item.get("correctAnswers") or item.get("correctAnswer"))
        if not correct:
            bad(f"parts.reading.questions[{idx}].correctAnswers must be non-empty.")
        options = item.get("options")
        if kind in {"mcq", "multiple_choice"}:
            if not isinstance(options, list) or len([o for o in options if isinstance(o, str) and o.strip()]) < 2:
                bad(f"parts.reading.questions[{idx}].options must contain at least 2 choices.")
            clean_options = [o.strip() for o in options if isinstance(o, str) and o.strip()]
        else:
            clean_options = None
        norm_reading_qs.append(
            {
                "id": str(item.get("id") or f"rd-{idx + 1}").strip(),
                "kind": "mcq" if kind == "multiple_choice" else kind,
                "prompt": prompt,
                "options": clean_options,
                "correctAnswers": correct,
                "explanation": str(item.get("explanation") or "").strip(),
            }
        )

    raw_writing = parts.get("writing")
    if not isinstance(raw_writing, list) or not raw_writing:
        bad("parts.writing must be a non-empty list of sentence translation items.")
    norm_writing: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_writing):
        if not isinstance(item, dict):
            bad(f"parts.writing[{idx}] must be an object.")
        direction = str(item.get("direction") or "").strip().lower()
        if direction not in ALLOWED_TRANSLATION_DIRECTIONS:
            bad(f"parts.writing[{idx}].direction must be uz_to_en or en_to_uz.")
        source_text = str(item.get("sourceText") or item.get("prompt") or "").strip()
        if not source_text:
            bad(f"parts.writing[{idx}].sourceText is required.")
        refs = _split_accepted_answers(item.get("referenceAnswers") or item.get("correctAnswers") or item.get("correctAnswer"))
        if not refs:
            bad(f"parts.writing[{idx}].referenceAnswers must be non-empty.")
        norm_writing.append(
            {
                "id": str(item.get("id") or f"wr-{idx + 1}").strip(),
                "direction": direction,
                "sourceText": source_text,
                "referenceAnswers": refs,
                "hint": str(item.get("hint") or "").strip(),
                "explanation": str(item.get("explanation") or "").strip(),
            }
        )

    return {
        "schemaVersion": "general-english-1.0",
        "title": title,
        "description": description,
        "targetLevel": target_level,
        "durationMinutes": duration_minutes,
        "publish": bool(payload.get("publish", True)),
        "parts": {
            "grammar": norm_grammar,
            "reading": {
                "title": str(raw_reading.get("title") or title).strip(),
                "level": str(raw_reading.get("level") or target_level).strip(),
                "passage": passage,
                "questions": norm_reading_qs,
            },
            "writing": norm_writing,
        },
    }


def import_general_english_exam(payload: Any, actor: Any = None) -> dict[str, Any]:
    """Validate and persist a General English or 4-part Entry Exam into Test + Question (zero migrations)."""
    from . import entry_exam

    if entry_exam.is_entry_exam_payload(payload):
        return entry_exam.import_entry_exam(payload, actor=actor)

    from django.db import transaction
    from django.utils import timezone
    from apps.legacy_schema.models import Question, Test
    from .mock_authoring import new_id

    spec = validate_general_english_payload(payload)
    now = timezone.now()
    test_id = new_id()
    grammar_qs = spec["parts"]["grammar"]
    reading_block = spec["parts"]["reading"]
    reading_qs = reading_block["questions"]
    writing_qs = spec["parts"]["writing"]

    meta = {
        "format": GE_EXAM_FORMAT_TAG,
        "examSpec": spec,
        "grammar": len(grammar_qs),
        "reading": len(reading_qs),
        "writing": len(writing_qs),
        "importedBy": getattr(actor, "id", None),
    }

    with transaction.atomic():
        test = Test.objects.create(
            id=test_id,
            type="ielts",
            title=spec["title"],
            level=spec["targetLevel"],
            is_demo=bool(payload.get("isDemo", False)),
            is_active=spec["publish"],
            duration_minutes=spec["durationMinutes"],
            section_question_counts=meta,
            created_at=now,
        )
        rows: list[Question] = []
        for g in grammar_qs:
            rows.append(
                Question(
                    id=new_id(),
                    test_id=test.id,
                    section="reading",
                    type="multiple_choice" if g["kind"] == "mcq" else "short_answer",
                    prompt=g["prompt"],
                    options=g["options"],
                    correct_answer="|".join(g["correctAnswers"]),
                    max_score=1,
                    audio_url=None,
                    passage_text=None,
                    instructions=json.dumps({"part": "grammar", "kind": g["kind"], "explanation": g["explanation"]}),
                    created_at=now,
                )
            )
        for r in reading_qs:
            rows.append(
                Question(
                    id=new_id(),
                    test_id=test.id,
                    section="reading",
                    type="multiple_choice" if r["kind"] == "mcq" else "short_answer",
                    prompt=r["prompt"],
                    options=r["options"],
                    correct_answer="|".join(r["correctAnswers"]),
                    max_score=1,
                    audio_url=None,
                    passage_text=reading_block["passage"],
                    instructions=json.dumps({"part": "reading", "title": reading_block["title"], "explanation": r["explanation"]}),
                    created_at=now,
                )
            )
        for w in writing_qs:
            rows.append(
                Question(
                    id=new_id(),
                    test_id=test.id,
                    section="writing",
                    type="short_answer",
                    prompt=w["sourceText"],
                    options=None,
                    correct_answer="|".join(w["referenceAnswers"]),
                    max_score=1,
                    audio_url=None,
                    passage_text=None,
                    instructions=json.dumps({"part": "writing", "direction": w["direction"], "hint": w["hint"]}),
                    created_at=now,
                )
            )
        for row in rows:
            row.save(force_insert=True)

    return {
        "id": test.id,
        "title": test.title,
        "description": spec["description"],
        "targetLevel": spec["targetLevel"],
        "durationMinutes": test.duration_minutes,
        "isPublished": test.is_active,
        "counts": {
            "grammar": len(grammar_qs),
            "reading": len(reading_qs),
            "writing": len(writing_qs),
            "total": len(grammar_qs) + len(reading_qs) + len(writing_qs),
        },
    }


def _strip_exam_answers(spec: dict[str, Any]) -> dict[str, Any]:
    """Strip answer keys, explanations, and hints from a General English exam spec before returning to students."""
    parts = spec.get("parts") or {}
    return {
        "schemaVersion": spec.get("schemaVersion", "general-english-1.0"),
        "title": spec.get("title", ""),
        "description": spec.get("description", ""),
        "targetLevel": spec.get("targetLevel", "A1-C1"),
        "durationMinutes": spec.get("durationMinutes", 45),
        "parts": {
            "grammar": [
                {
                    "id": q["id"],
                    "kind": q["kind"],
                    "prompt": q["prompt"],
                    "options": q.get("options"),
                }
                for q in (parts.get("grammar") or [])
            ],
            "reading": {
                "title": (parts.get("reading") or {}).get("title", ""),
                "level": (parts.get("reading") or {}).get("level", ""),
                "passage": (parts.get("reading") or {}).get("passage", ""),
                "questions": [
                    {
                        "id": q["id"],
                        "kind": q["kind"],
                        "prompt": q["prompt"],
                        "options": q.get("options"),
                    }
                    for q in ((parts.get("reading") or {}).get("questions") or [])
                ],
            },
            "writing": [
                {
                    "id": q["id"],
                    "direction": q["direction"],
                    "sourceText": q["sourceText"],
                }
                for q in (parts.get("writing") or [])
            ],
        },
    }


def _serialize_stored_ge_exam(test: Any, *, is_staff: bool) -> dict[str, Any] | None:
    """Serialize a stored General English or IELTS Entry Exam (student-sanitized for non-staff)."""
    from . import entry_exam

    meta = test.section_question_counts
    if not isinstance(meta, dict) or meta.get("format") != GE_EXAM_FORMAT_TAG:
        return None
    spec = meta.get("examSpec")
    if not isinstance(spec, dict):
        return None
    is_entry = entry_exam.is_entry_exam_payload(spec) or meta.get("subtype") == entry_exam.ENTRY_EXAM_SUBTYPE
    counts: dict[str, Any] = {
        "grammar": meta.get("grammar", 0),
        "reading": meta.get("reading", 0),
        "writing": meta.get("writing", 0),
        "total": meta.get("grammar", 0) + meta.get("reading", 0) + meta.get("writing", 0),
    }
    if is_entry:
        max_scores = meta.get("maxScores") or entry_exam.compute_entry_exam_max_scores(spec)
        counts.update(
            {
                "partA": meta.get("partA", len((spec.get("parts") or {}).get("partA") or [])),
                "partB": meta.get("partB", len((spec.get("parts") or {}).get("partB") or [])),
                "partC": meta.get("partC", len((spec.get("parts") or {}).get("partC") or [])),
                "partD": meta.get("partD", len(((spec.get("parts") or {}).get("partD") or {}).get("questions") or [])),
                "maxScore": max_scores.get("total", 105),
            }
        )
        sanitized_spec = spec if is_staff else entry_exam.strip_entry_exam_answers(spec)
    else:
        max_scores = None
        sanitized_spec = spec if is_staff else _strip_exam_answers(spec)
    return {
        "id": test.id,
        "title": test.title,
        "description": spec.get("description", ""),
        "targetLevel": test.level or spec.get("targetLevel", "A1-C1"),
        "durationMinutes": test.duration_minutes or spec.get("durationMinutes", 45),
        "isPublished": test.is_active,
        "examSubtype": entry_exam.ENTRY_EXAM_SUBTYPE if is_entry else "general_english",
        "passingScorePercent": spec.get("passingScorePercent", meta.get("passingScorePercent", 70)) if is_entry else None,
        "strictProctoring": bool(spec.get("strictProctoring", meta.get("strictProctoring", True))) if is_entry else False,
        "maxScores": max_scores,
        "counts": counts,
        "examSpec": sanitized_spec,
    }


def list_general_english_exams(actor: Any = None) -> list[dict[str, Any]]:
    """Return General English and Entry Exams (Drafts hidden from non-staff)."""
    from apps.legacy_schema.models import Test

    is_staff = getattr(actor, "role", None) in ("teacher", "admin", "super_admin")
    qs = Test.objects.all().order_by("-created_at")
    if not is_staff:
        qs = qs.filter(is_active=True)

    exams: list[dict[str, Any]] = []
    for test in qs:
        serialized = _serialize_stored_ge_exam(test, is_staff=is_staff)
        if serialized is not None:
            exams.append(serialized)
    return exams


def get_general_english_exam_for_actor(
    exam_id: str,
    actor: Any = None,
    *,
    room_id: str | None = None,
) -> dict[str, Any]:
    """Fetch a single General English or Entry Exam for an authenticated actor.

    - Staff (`teacher`/`admin`/`super_admin`) may fetch both Published and Draft exams.
    - Students may fetch Published exams, or a Draft exam ONLY when they supply a valid
      `room_id` where they are an active joined participant in a non-closed Live Exam Room
      for that exact exam. Always returns student-sanitized specs (zero answer/hint leaks).
    """
    from apps.legacy_schema.models import Test
    from common.api.exceptions import ContractAPIException
    from . import live_exam_service

    test = Test.objects.filter(id=exam_id).first()
    if test is None:
        raise ContractAPIException("TEST_NOT_FOUND", "General English exam not found.", 404)

    is_staff = getattr(actor, "role", None) in ("teacher", "admin", "super_admin")
    serialized = _serialize_stored_ge_exam(test, is_staff=is_staff)
    if serialized is None:
        raise ContractAPIException("TEST_NOT_FOUND", "General English exam not found.", 404)

    if not test.is_active and not is_staff:
        clean_room = (room_id or "").strip()
        actor_id = getattr(actor, "id", None)
        if not clean_room or not live_exam_service.has_active_live_room_access(
            actor_id,
            test.id,
            room_id=clean_room,
        ):
            if clean_room and live_exam_service.is_participant_in_closed_room(actor_id, test.id, clean_room):
                raise ContractAPIException("LIVE_ROOM_CLOSED", "This live exam room has been closed.", 404)
            raise ContractAPIException("TEST_NOT_FOUND", "General English exam not found.", 404)

    return serialized


def get_general_english_exam_spec(exam_id: str) -> dict[str, Any] | None:
    """Fetch full server-side General English / Entry Exam spec (with answer keys) by test ID."""
    from apps.legacy_schema.models import Test

    test = Test.objects.filter(id=exam_id).first()
    if test is None or not isinstance(test.section_question_counts, dict):
        return None
    if test.section_question_counts.get("format") != GE_EXAM_FORMAT_TAG:
        return None
    spec = test.section_question_counts.get("examSpec")
    return spec if isinstance(spec, dict) else None


def validate_general_english_report(payload: Any) -> dict[str, Any]:
    """Dry-run validate a General English or 4-part Entry Exam JSON payload."""
    import hashlib
    from common.api.exceptions import ContractAPIException
    from . import entry_exam

    if entry_exam.is_entry_exam_payload(payload):
        return entry_exam.validate_entry_exam_report(payload)

    issues: list[dict[str, Any]] = []
    spec: dict[str, Any] | None = None
    try:
        spec = validate_general_english_payload(payload)
    except ContractAPIException as exc:
        issues.append(
            {
                "code": getattr(exc, "error_code", None) or getattr(exc, "code", None) or "VALIDATION_ERROR",
                "path": "/parts",
                "message": getattr(exc, "message", None) or str(exc),
                "blocks": ["import"],
            }
        )

    if spec is not None:
        g_count = len(spec["parts"]["grammar"])
        r_count = len(spec["parts"]["reading"]["questions"])
        w_count = len(spec["parts"]["writing"])
        total = g_count + r_count + w_count
        canonical = json.dumps(spec, sort_keys=True, ensure_ascii=False).encode("utf-8")
        checksum = hashlib.sha256(canonical).hexdigest()[:16]
        return {
            "checksum": checksum,
            "issues": [],
            "counts": {
                "sections": 3,
                "skills": 3,
                "groups": 3,
                "questions": total,
                "media": 0,
                "grammar": g_count,
                "reading": r_count,
                "writing": w_count,
            },
            "canImport": True,
            "canPublish": True,
            "sanitizerNotes": [],
            "truncated": False,
            "totalIssues": 0,
        }

    return {
        "checksum": "",
        "issues": issues,
        "counts": {
            "sections": 0,
            "skills": 0,
            "groups": 0,
            "questions": 0,
            "media": 0,
            "grammar": 0,
            "reading": 0,
            "writing": 0,
        },
        "canImport": False,
        "canPublish": False,
        "sanitizerNotes": [],
        "truncated": False,
        "totalIssues": len(issues),
    }


def update_general_english_exam(exam_id: str, data: dict[str, Any], actor: Any = None) -> dict[str, Any]:
    """Toggle publish status or update metadata (including passingScorePercent) for a General English or Entry Exam."""
    from apps.legacy_schema.models import Test
    from common.api.exceptions import ContractAPIException
    from . import entry_exam

    test = Test.objects.filter(id=exam_id).first()
    if (
        test is None
        or not isinstance(test.section_question_counts, dict)
        or test.section_question_counts.get("format") != GE_EXAM_FORMAT_TAG
    ):
        raise ContractAPIException("TEST_NOT_FOUND", "General English exam not found", 404)

    meta = dict(test.section_question_counts)
    actor_role = getattr(actor, "role", None) if actor is not None else None
    imported_by = meta.get("importedBy")
    if actor_role == "teacher" and imported_by and str(imported_by) != str(getattr(actor, "id", "")):
        raise ContractAPIException("FORBIDDEN", "You can only update exams you created.", 403)
    spec = dict(meta.get("examSpec") or {})
    update_fields: list[str] = []

    if "isPublished" in data:
        is_pub = bool(data["isPublished"])
        test.is_active = is_pub
        spec["publish"] = is_pub
        update_fields.append("is_active")

    if "title" in data and isinstance(data["title"], str):
        title = data["title"].strip()
        if len(title) < 3 or len(title) > 200:
            raise ContractAPIException("VALIDATION_ERROR", "title must be between 3 and 200 characters.", 400)
        test.title = title
        spec["title"] = title
        update_fields.append("title")

    if "durationMinutes" in data:
        try:
            dur = int(data["durationMinutes"])
        except (TypeError, ValueError):
            raise ContractAPIException("VALIDATION_ERROR", "durationMinutes must be an integer between 5 and 240.", 400)
        if dur < 5 or dur > 240:
            raise ContractAPIException("VALIDATION_ERROR", "durationMinutes must be between 5 and 240.", 400)
        test.duration_minutes = dur
        spec["durationMinutes"] = dur
        update_fields.append("duration_minutes")

    if "passingScorePercent" in data and data["passingScorePercent"] is not None:
        try:
            passing_pct = round(float(data["passingScorePercent"]), 1)
        except (TypeError, ValueError):
            raise ContractAPIException("VALIDATION_ERROR", "passingScorePercent must be between 1 and 100.", 400)
        if passing_pct < 1 or passing_pct > 100:
            raise ContractAPIException("VALIDATION_ERROR", "passingScorePercent must be between 1 and 100.", 400)
        spec["passingScorePercent"] = passing_pct
        meta["passingScorePercent"] = passing_pct

    if "strictProctoring" in data:
        strict_flag = bool(data["strictProctoring"])
        spec["strictProctoring"] = strict_flag
        meta["strictProctoring"] = strict_flag

    meta["examSpec"] = spec
    test.section_question_counts = meta
    update_fields.append("section_question_counts")
    test.save(update_fields=list(dict.fromkeys(update_fields)))

    is_entry = entry_exam.is_entry_exam_payload(spec) or meta.get("subtype") == entry_exam.ENTRY_EXAM_SUBTYPE
    return {
        "id": test.id,
        "title": test.title,
        "description": spec.get("description", ""),
        "targetLevel": test.level or spec.get("targetLevel", "A1-C1"),
        "durationMinutes": test.duration_minutes or spec.get("durationMinutes", 45),
        "isPublished": test.is_active,
        "examSubtype": entry_exam.ENTRY_EXAM_SUBTYPE if is_entry else "general_english",
        "passingScorePercent": spec.get("passingScorePercent", meta.get("passingScorePercent", 70)) if is_entry else None,
        "strictProctoring": bool(spec.get("strictProctoring", meta.get("strictProctoring", True))) if is_entry else False,
        "counts": {
            "grammar": meta.get("grammar", 0),
            "reading": meta.get("reading", 0),
            "writing": meta.get("writing", 0),
            "total": meta.get("grammar", 0) + meta.get("reading", 0) + meta.get("writing", 0),
        },
    }


def delete_general_english_exam(exam_id: str, actor: Any = None) -> dict[str, Any]:
    """Permanently delete a General English exam, its questions, and any EntryExamAttempt rows."""
    from django.db import transaction
    from apps.core.models import EntryExamAttempt
    from apps.legacy_schema.models import Question, Test
    from common.api.exceptions import ContractAPIException

    test = Test.objects.filter(id=exam_id).first()
    if (
        test is None
        or not isinstance(test.section_question_counts, dict)
        or test.section_question_counts.get("format") != GE_EXAM_FORMAT_TAG
    ):
        raise ContractAPIException("TEST_NOT_FOUND", "General English exam not found", 404)

    actor_role = getattr(actor, "role", None) if actor is not None else None
    imported_by = test.section_question_counts.get("importedBy")
    if actor_role == "teacher" and imported_by and str(imported_by) != str(getattr(actor, "id", "")):
        raise ContractAPIException("FORBIDDEN", "You can only delete exams you created.", 403)

    with transaction.atomic():
        EntryExamAttempt.objects.filter(exam_id=test.id).delete()
        Question.objects.filter(test_id=test.id).delete()
        test.delete()

    return {"deleted": True, "id": exam_id}


