"""General English interactive Gap-Fill & Sentence Correctness Checker.

Design:
- Rule-based and answer-key matching runs FIRST (deterministic, instant, zero cost).
- For open-ended written/edited sentences (no fixed answer key), optionally enriches
  diagnostics via BestWay's existing OpenRouter free-model chain (`openrouter_free`),
  gracefully falling back to the rule-based engine whenever offline or unconfigured.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, wait as futures_wait
from difflib import SequenceMatcher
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
        "pattern": (
            r"\b(can|could|should|must|will|would|may|might)\s+"
            r"(spent|went|did|had|made|took|came|saw|gave|got|became|began|brought|built|bought|chose|"
            r"found|knew|left|lost|met|paid|ran|said|sent|sold|spoke|stood|taught|thought|told|"
            r"understood|won|wrote|increased|decreased|dropped|grew|rose|fell)\b"
        ),
        "replacement": lambda m: f"{m.group(1)} " + {
            "spent": "spend",
            "went": "go",
            "did": "do",
            "had": "have",
            "made": "make",
            "took": "take",
            "came": "come",
            "saw": "see",
            "gave": "give",
            "got": "get",
            "became": "become",
            "began": "begin",
            "brought": "bring",
            "built": "build",
            "bought": "buy",
            "chose": "choose",
            "found": "find",
            "knew": "know",
            "left": "leave",
            "lost": "lose",
            "met": "meet",
            "paid": "pay",
            "ran": "run",
            "said": "say",
            "sent": "send",
            "sold": "sell",
            "spoke": "speak",
            "stood": "stand",
            "taught": "teach",
            "thought": "think",
            "told": "tell",
            "understood": "understand",
            "won": "win",
            "wrote": "write",
            "increased": "increase",
            "decreased": "decrease",
            "dropped": "drop",
            "grew": "grow",
            "rose": "rise",
            "fell": "fall",
        }[m.group(2).lower()],  # type: ignore[dict-item]
        "category": "modal_verb",
        "explanation": "After modal verbs (should, must, can, will, etc.), use the base verb form (e.g., 'should spend', not 'should spent').",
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
TRANSLATION_WORD_RE = re.compile(r"[a-z0-9_']+")
ALLOWED_GRAMMAR_KINDS = {"mcq", "gap_fill", "error_correction"}
ALLOWED_READING_KINDS = {"mcq", "multiple_choice", "short_answer", "gap_fill"}
ALLOWED_TRANSLATION_DIRECTIONS = {"uz_to_en", "en_to_uz"}
GE_EXAM_FORMAT_TAG = "general_english_exam_v1"

# Score thresholds (0.0-1.0 scale) shared across AI and deterministic graders
TRANSLATION_CORRECT_THRESHOLD = 0.90
TRANSLATION_PARTIAL_THRESHOLD = 0.40
NUMERIC_MISMATCH_SCORE_CAP = 0.35

_PROMPT_TAG_PREFIX_RE = re.compile(
    r"^(?:\[(?:C\d+\.\s*[^\]]+|Task\s*\d+(?:\s*[—–-]\s*\d+)?)\]\s*)+",
    re.IGNORECASE,
)
_TOPIC_TAG_RE = re.compile(r"^\[(C(\d+)\.\s*[^\]]+)\]", re.IGNORECASE)

# Fix #5: Known model-translation grammar fixes (e.g. dangling comparison on item #53)
_KNOWN_REFERENCE_CORRECTIONS: dict[str, list[str]] = {
    "unlike france, the number of tourists in italy decreased gradually": [
        "Unlike in France, the number of tourists in Italy decreased gradually.",
        "Unlike France, Italy saw a gradual decrease in the number of tourists.",
    ],
}

# Fix #4: Curated multi-word phrase canonicalizations (applied before tokenization)
_EN_BOILERPLATE_PHRASES: tuple[tuple[str, str], ...] = (
    ("as can be seen from the diagram", "bp_diagram"),
    ("as can be seen from the chart", "bp_diagram"),
    ("as can be seen from the graph", "bp_diagram"),
    ("as can be seen from the table", "bp_diagram"),
    ("as is shown in the diagram", "bp_diagram"),
    ("as is shown in the chart", "bp_diagram"),
    ("as is shown in the graph", "bp_diagram"),
    ("according to the diagram", "bp_diagram"),
    ("according to the chart", "bp_diagram"),
    ("according to the graph", "bp_diagram"),
    ("according to the table", "bp_diagram"),
    ("on the other hand", "bp_contrast"),
    ("on the one hand", "bp_contrast"),
    ("in my opinion", "bp_opinion"),
    ("in my view", "bp_opinion"),
    ("from my perspective", "bp_opinion"),
    ("for example", "bp_example"),
    ("for instance", "bp_example"),
    ("after that", "bp_sequence"),
    ("first of all", "bp_firstly"),
    ("to begin with", "bp_firstly"),
    ("to start with", "bp_firstly"),
    ("in the first place", "bp_firstly"),
    ("in conclusion", "bp_conclusion"),
    ("to conclude", "bp_conclusion"),
    ("in summary", "bp_conclusion"),
    ("in general", "bp_overall"),
    ("in addition to this", "bp_addition"),
    ("in addition", "bp_addition"),
    ("as a result", "bp_result"),
    ("as a consequence", "bp_result"),
    ("in contrast", "bp_contrast"),
    ("by contrast", "bp_contrast"),
    ("on the contrary", "bp_contrast"),
    ("it is clear that", "bp_clear"),
)

_EN_PHRASE_SYNONYMS: tuple[tuple[str, str], ...] = (
    ("getting worse", "deteriorate"),
    ("became worse", "deteriorate"),
    ("become worse", "deteriorate"),
    ("gets worse", "deteriorate"),
    ("got worse", "deteriorate"),
    ("get worse", "deteriorate"),
    ("public transportation", "public_transport"),
    ("public transport", "public_transport"),
    ("working from home", "remote_work"),
    ("remote work", "remote_work"),
    ("a large number of", "many"),
    ("a lot of", "many"),
    ("lots of", "many"),
    ("plenty of", "many"),
    ("ought to", "should"),
    ("need to", "should"),
    ("needs to", "should"),
    ("have to", "should"),
    ("has to", "should"),
    ("in order to", "to"),
    ("accounted for", "account_for"),
    ("accounts for", "account_for"),
    ("account for", "account_for"),
    ("made up", "account_for"),
    ("makes up", "account_for"),
    ("make up", "account_for"),
    ("reached a peak of", "peak_at"),
    ("hit a peak of", "peak_at"),
    ("peaked at", "peak_at"),
    ("remained unchanged", "remain_stable"),
    ("stayed unchanged", "remain_stable"),
    ("remained stable", "remain_stable"),
    ("stayed stable", "remain_stable"),
    ("remained constant", "remain_stable"),
    ("stayed constant", "remain_stable"),
    ("lead to", "cause"),
    ("leads to", "cause"),
    ("result in", "cause"),
    ("results in", "cause"),
    ("more than", "over"),
    ("less than", "under"),
    ("take care of", "care_for"),
    ("look after", "care_for"),
    ("air pollution", "air_pollution"),
    ("mental health", "mental_health"),
)

_UZ_BOILERPLATE_PHRASES: tuple[tuple[str, str], ...] = (
    ("diagrammadan ko'rinib turibdiki", "bp_diagram"),
    ("grafikdan ko'rinib turibdiki", "bp_diagram"),
    ("xulosa qilib aytganda", "bp_conclusion"),
    ("boshqa tomondan", "bp_contrast"),
    ("mening fikrimcha", "bp_opinion"),
    ("umuman olganda", "bp_overall"),
    ("bundan tashqari", "bp_addition"),
    ("shundan so'ng", "bp_sequence"),
    ("undan keyin", "bp_sequence"),
    ("shuning uchun", "bp_result"),
    ("birinchidan", "bp_firstly"),
    ("ikkinchidan", "bp_secondly"),
    ("natijada", "bp_result"),
    ("masalan", "bp_example"),
)

_BOILERPLATE_TOKENS = {
    "bp_diagram", "bp_contrast", "bp_opinion", "bp_example", "bp_sequence",
    "bp_firstly", "bp_secondly", "bp_conclusion", "bp_overall", "bp_addition",
    "bp_result", "bp_clear", "firstly", "secondly", "thirdly", "finally",
    "overall", "however", "furthermore", "moreover", "therefore", "consequently",
    "hence", "thus", "besides",
}

_FUNCTION_STOPWORDS = {
    "a", "an", "the", "of", "to", "is", "are", "was", "were", "be", "been",
    "being", "that", "this", "these", "those", "it", "its", "and", "or",
    "as", "at", "for", "with", "from", "by", "in", "on", "into", "of",
}

_CRITICAL_POLARITY_TOKENS = {
    "not", "never", "no", "cannot", "without", "unlike", "more", "less",
    "higher", "lower", "most", "least", "double", "doubled", "twice", "half",
}

_EN_SYNONYM_GROUPS: tuple[set[str], ...] = (
    {"bp_firstly", "firstly", "first"},
    {"slowly", "gradually", "steadily", "smoothly"},
    {"drawbacks", "drawback", "disadvantages", "disadvantage", "cons", "downsides", "downside", "negatives"},
    {"advantages", "advantage", "benefits", "benefit", "pros", "merits", "positives"},
    {"deteriorate", "deteriorates", "deteriorated", "deteriorating", "worsen", "worsens", "worsened", "worsening"},
    {"approximately", "around", "about", "roughly", "nearly", "almost"},
    {"transport", "transportation", "transit"},
    {"children", "child", "kids", "kid", "youth", "youngsters"},
    {"show", "shows", "illustrate", "illustrates", "depict", "depicts", "present", "presents", "display", "displays", "demonstrate", "demonstrates"},
    {"rise", "rises", "rose", "risen", "increase", "increases", "increased", "grow", "grows", "grew", "grown", "climb", "climbs", "climbed", "surge", "surges", "surged"},
    {"fall", "falls", "fell", "fallen", "drop", "drops", "dropped", "decline", "declines", "declined", "decrease", "decreases", "decreased", "dip", "dipped"},
    {"sharply", "dramatically", "steeply", "rapidly", "markedly", "significantly", "considerably", "substantially", "noticeably"},
    {"slightly", "modestly", "marginally", "minimally", "mildly"},
    {"graph", "chart", "diagram", "figure"},
    {"car", "cars", "vehicle", "vehicles", "automobile", "automobiles"},
    {"money", "funds", "funding", "budget", "resources", "finance", "finances"},
    {"spend", "spends", "spent", "invest", "invests", "invested", "allocate", "allocates", "allocated"},
    {"improve", "improves", "improved", "improving", "upgrade", "upgrades", "upgraded", "upgrading", "enhance", "enhances", "enhanced", "develop", "develops", "developed"},
    {"people", "individuals", "citizens", "residents", "inhabitants", "population"},
    {"important", "crucial", "vital", "essential", "key"},
    {"beneficial", "advantageous", "helpful", "useful", "valuable"},
    {"replace", "replaces", "replaced", "substitute", "substitutes", "substituted"},
    {"completely", "fully", "entirely", "totally", "wholly"},
    {"harm", "harms", "harmed", "harmful", "damage", "damages", "damaged", "hurt", "hurts", "negatively"},
    {"reduce", "reduces", "reduced", "lower", "lowers", "lowered", "cut", "cuts", "minimize", "minimizes", "minimized", "curb"},
    {"projected", "forecast", "forecasted", "predicted", "expected", "estimated"},
    {"tourists", "tourist", "visitors", "visitor", "travelers", "travellers"},
    {"country", "countries", "nation", "nations"},
    {"city", "cities", "town", "towns", "urban"},
    {"study", "studies", "studied", "learn", "learns", "learned", "learnt"},
    {"problem", "problems", "issue", "issues", "challenge", "challenges"},
    {"serious", "major", "severe", "grave"},
    {"enable", "enables", "allow", "allows", "permit", "permits"},
    {"employees", "workers", "staff"},
    {"health", "wellbeing"},
    {"strict", "stringent", "tough", "firm"},
    {"laws", "law", "regulations", "regulation", "rules", "rule"},
    {"many", "numerous", "several", "various"},
    {"should", "must"},
    {"cause", "causes", "caused", "trigger", "triggers"},
    {"account_for", "constitute", "constitutes", "constituted", "represent", "represents", "represented"},
    {"every", "each"},
    {"day", "daily"},
    {"sports", "sport", "athletics"},
    {"government", "governments", "authorities", "state"},
)

_EN_CANONICAL_SYNONYM: dict[str, str] = {}
for _s_idx, _s_group in enumerate(_EN_SYNONYM_GROUPS):
    _canon = f"syn{_s_idx}"
    for _w in _s_group:
        _EN_CANONICAL_SYNONYM[_w] = _canon

_IRREGULAR_LEMMA_MAP: dict[str, str] = {
    "spent": "spend",
    "went": "go",
    "gone": "go",
    "did": "do",
    "done": "do",
    "had": "have",
    "made": "make",
    "took": "take",
    "taken": "take",
    "came": "come",
    "saw": "see",
    "seen": "see",
    "gave": "give",
    "given": "give",
    "got": "get",
    "gotten": "get",
    "became": "become",
    "began": "begin",
    "brought": "bring",
    "built": "build",
    "bought": "buy",
    "found": "find",
    "knew": "know",
    "known": "know",
    "left": "leave",
    "lost": "lose",
    "paid": "pay",
    "ran": "run",
    "said": "say",
    "sent": "send",
    "sold": "sell",
    "spoke": "speak",
    "spoken": "speak",
    "taught": "teach",
    "thought": "think",
    "told": "tell",
    "understood": "understand",
    "won": "win",
    "wrote": "write",
    "written": "write",
    "rose": "rise",
    "risen": "rise",
    "fell": "fall",
    "fallen": "fall",
    "grew": "grow",
    "grown": "grow",
}

_CORE_DOMAIN_ENTITIES: tuple[str, ...] = (
    "public transport",
    "air pollution",
    "mental health",
    "climate change",
    "renewable energy",
    "social media",
    "remote work",
    "higher education",
    "traffic congestion",
    "plastic waste",
    "unemployment",
    "tourists",
    "sports",
    "education",
    "environment",
    "healthcare",
    "economy",
    "technology",
    "internet",
    "housing",
    "salaries",
    "budget",
    "electricity",
    "coal",
)

_FUTURE_SOURCE_CUE_RE = re.compile(
    r"\b(?:kutilmoqda|prognoz|bashorat|rejalashtirilmoqda|bo['’]ladi|yetishi|oshishi|kamayishi)\b"
    r"|\b(?:by\s+20(?:2[89]|[3-9]\d)|is\s+(?:projected|forecast|expected|predicted)\s+to|"
    r"are\s+(?:projected|forecast|expected|predicted)\s+to|will\s+[a-z]+|going\s+to\s+[a-z]+)\b",
    re.IGNORECASE,
)
_FUTURE_STUDENT_CUE_RE = re.compile(
    r"\b(?:will|won't|shall|going\s+to|projected|forecast|forecasted|expected|predicted|"
    r"estimated|likely\s+to|set\s+to|anticipated|planned|would|may|might|could)\b",
    re.IGNORECASE,
)
_BARE_PAST_VERB_RE = re.compile(
    r"\b(?:was|were|did|had|went|rose|fell|grew|increased|decreased|dropped|declined|"
    r"reached|peaked|doubled|tripled|expanded|shrank|remained|stayed|fluctuated|"
    r"became|spent|built|changed|improved|worsened|deteriorated)\b",
    re.IGNORECASE,
)

# Numeric / Percentage / Fraction / Year extractors (Fix #3)
_FRACTION_DIGIT_RE = re.compile(r"(?<!\d/)\b(\d+)\s*/\s*(\d+)\b(?!/\d)")
_PERCENT_DIGIT_RE = re.compile(
    r"\b(\d+(?:[.,]\d+)?)\s*(?:%|percent\b|per\s+cent\b|foiz[a-z']*\b)",
    re.IGNORECASE,
)
_YEAR_RE = re.compile(r"\b(19\d{2}|20\d{2})\b")
_SCALED_NUMBER_RE = re.compile(
    r"\b(\d+(?:[.,]\d+)?)\s*(million|mln|thousand|ming|billion|mlrd)\b",
    re.IGNORECASE,
)
_PLAIN_NUMBER_RE = re.compile(r"\b(\d+(?:[.,]\d+)?)\b")

_WORD_FRACTION_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(?:a|one)[\s-]+third\b|\buchdan\s+bir\b", re.IGNORECASE), "1/3"),
    (re.compile(r"\btwo[\s-]+thirds\b|\buchdan\s+ikki\b", re.IGNORECASE), "2/3"),
    (re.compile(r"\b(?:a|one)[\s-]+(?:quarter|fourth)\b|\bto['’`]?rtdan\s+bir\b|\bchorak\b", re.IGNORECASE), "1/4"),
    (re.compile(r"\bthree[\s-]+(?:quarters|fourths)\b|\bto['’`]?rtdan\s+uch\b", re.IGNORECASE), "3/4"),
    (re.compile(r"\b(?:a|one)[\s-]+half\b|\bhalf\b|\bikkidan\s+bir\b|\byarim\b|\byarmi\b", re.IGNORECASE), "1/2"),
    (re.compile(r"\b(?:a|one)[\s-]+fifth\b|\bbeshdan\s+bir\b", re.IGNORECASE), "1/5"),
    (re.compile(r"\btwo[\s-]+fifths\b|\bbeshdan\s+ikki\b", re.IGNORECASE), "2/5"),
    (re.compile(r"\bthree[\s-]+fifths\b|\bbeshdan\s+uch\b", re.IGNORECASE), "3/5"),
    (re.compile(r"\bfour[\s-]+fifths\b|\bbeshdan\s+to['’`]?rt\b", re.IGNORECASE), "4/5"),
    (re.compile(r"\b(?:a|one)[\s-]+tenth\b|\bo['’`]?ndan\s+bir\b", re.IGNORECASE), "1/10"),
)

_FRACTION_EQUIV_PERCENTS: dict[str, set[str]] = {
    "1/2": {"50%"},
    "1/4": {"25%"},
    "3/4": {"75%"},
    "1/3": {"33%", "33.3%", "33.33%"},
    "2/3": {"66%", "67%", "66.7%", "66.6%"},
    "1/5": {"20%"},
    "2/5": {"40%"},
    "3/5": {"60%"},
    "4/5": {"80%"},
    "1/10": {"10%"},
}

_NUMBER_WORDS: dict[str, int] = {
    "zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5,
    "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10,
    "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15,
    "sixteen": 16, "seventeen": 17, "eighteen": 18, "nineteen": 19,
    "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50,
    "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90,
    "bir": 1, "ikki": 2, "uch": 3, "to'rt": 4, "besh": 5,
    "olti": 6, "yetti": 7, "sakkiz": 8, "to'qqiz": 9, "o'n": 10,
    "yigirma": 20, "o'ttiz": 30, "qirq": 40, "ellik": 50,
    "oltmish": 60, "yetmish": 70, "sakson": 80, "to'qson": 90,
}

_SCALE_CANONICAL: dict[str, str] = {
    "million": "million",
    "mln": "million",
    "thousand": "thousand",
    "ming": "thousand",
    "billion": "billion",
    "mlrd": "billion",
}


def normalize_known_reference_answers(references: list[str]) -> list[str]:
    """Apply curated model-translation fixes (e.g. Fix #5 dangling comparison) non-destructively."""
    out: list[str] = []
    seen: set[str] = set()

    def _add(val: str) -> None:
        cleaned = WS_RE.sub(" ", (val or "").strip())
        if not cleaned:
            return
        key = cleaned.lower()
        if key not in seen:
            seen.add(key)
            out.append(cleaned)

    for ref in references:
        norm_key = _normalize_translation_text(ref, "uz_to_en")
        replacement = _KNOWN_REFERENCE_CORRECTIONS.get(norm_key)
        if replacement:
            for alt in replacement:
                _add(alt)
        else:
            _add(ref)
    return out


def _strip_prompt_tags(text: str) -> str:
    return _PROMPT_TAG_PREFIX_RE.sub("", (text or "").strip()).strip()


def _format_num_str(raw: str) -> str:
    cleaned = raw.replace(",", ".").strip()
    try:
        val = float(cleaned)
    except ValueError:
        return cleaned
    if val == int(val):
        return str(int(val))
    return f"{val:g}"


def _extract_word_percent_tokens(text: str) -> set[str]:
    found: set[str] = set()
    low = UZBEK_APOSTROPHE_RE.sub("'", text.lower())
    # Compound word percent: e.g. "twenty-eight percent", "seventy percent"
    compound_re = re.compile(
        r"\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[\s-]+(one|two|three|four|five|six|seven|eight|nine)\s*(?:%|percent\b|per\s+cent\b)",
        re.IGNORECASE,
    )
    for m in compound_re.finditer(low):
        total = _NUMBER_WORDS[m.group(1).lower()] + _NUMBER_WORDS[m.group(2).lower()]
        found.add(f"{total}%")
    single_re = re.compile(
        r"\b(" + "|".join(k for k in _NUMBER_WORDS if "'" not in k and k != "one") + r")\s*(?:%|percent\b|per\s+cent\b)",
        re.IGNORECASE,
    )
    for m in single_re.finditer(low):
        val = _NUMBER_WORDS[m.group(1).lower()]
        found.add(f"{val}%")
    return found


def _extract_numeric_facts(text: str) -> dict[str, set[str]]:
    """Extract canonical fractions, percentages, years, scaled quantities, and bare numbers."""
    clean = _strip_prompt_tags(text)
    norm_clean = UZBEK_APOSTROPHE_RE.sub("'", clean)
    fractions: set[str] = set()
    percents: set[str] = set()
    years: set[str] = set()
    scaled: set[str] = set()
    numbers: set[str] = set()
    word_numbers: set[str] = set()

    consumed_spans: list[tuple[int, int]] = []

    def _overlaps(start: int, end: int) -> bool:
        return any(not (end <= s or start >= e) for s, e in consumed_spans)

    # 1. Written digit fractions (e.g. 1/3, 3/1)
    for m in _FRACTION_DIGIT_RE.finditer(norm_clean):
        num = _format_num_str(m.group(1))
        den = _format_num_str(m.group(2))
        fractions.add(f"{num}/{den}")
        consumed_spans.append((m.start(), m.end()))

    # 2. Word fractions (a third, one-third, uchdan bir, half, quarter, etc.)
    for pat, frac_val in _WORD_FRACTION_PATTERNS:
        if pat.search(norm_clean):
            fractions.add(frac_val)

    # 3. Percentages (28%, 28 percent, 28 foiz, seventy percent)
    for m in _PERCENT_DIGIT_RE.finditer(norm_clean):
        if _overlaps(m.start(), m.end()):
            continue
        percents.add(f"{_format_num_str(m.group(1))}%")
        consumed_spans.append((m.start(), m.end()))
    percents.update(_extract_word_percent_tokens(norm_clean))

    # 4. Years (1900-2099)
    for m in _YEAR_RE.finditer(norm_clean):
        if _overlaps(m.start(), m.end()):
            continue
        years.add(m.group(1))
        consumed_spans.append((m.start(), m.end()))

    # 5. Scaled numbers (5 million, 10 thousand, five million)
    for m in _SCALED_NUMBER_RE.finditer(norm_clean):
        if _overlaps(m.start(), m.end()):
            continue
        scale = _SCALE_CANONICAL.get(m.group(2).lower(), m.group(2).lower())
        scaled.add(f"{_format_num_str(m.group(1))} {scale}")
        consumed_spans.append((m.start(), m.end()))

    word_scale_re = re.compile(
        r"\b(" + "|".join(re.escape(k) for k in _NUMBER_WORDS) + r")\s+(million|mln|thousand|ming|billion|mlrd)\b",
        re.IGNORECASE,
    )
    for m in word_scale_re.finditer(norm_clean.lower()):
        scale = _SCALE_CANONICAL.get(m.group(2).lower(), m.group(2).lower())
        scaled.add(f"{_NUMBER_WORDS[m.group(1).lower()]} {scale}")

    # 6. Remaining explicit plain digit numbers (excluding ordinals like 1-bosqich, 2-bosqich)
    for m in _PLAIN_NUMBER_RE.finditer(norm_clean):
        if _overlaps(m.start(), m.end()):
            continue
        after = norm_clean[m.end() : m.end() + 12].lower()
        if re.match(r"^(?:-?(?:st|nd|rd|th)\b|-(?:bosqich|qism|kuni|yillik)\b)", after):
            continue
        numbers.add(_format_num_str(m.group(1)))

    # Word numbers for matching spelled-out equivalents in student answers
    for tok in TRANSLATION_WORD_RE.findall(norm_clean.lower()):
        if tok in _NUMBER_WORDS and tok not in {"one", "bir"}:
            word_numbers.add(str(_NUMBER_WORDS[tok]))

    return {
        "fractions": fractions,
        "percents": percents,
        "years": years,
        "scaled": scaled,
        "numbers": numbers,
        "wordNumbers": word_numbers,
    }


def check_numeric_consistency(
    student_answer: str,
    source_text: str,
    references: list[str],
) -> dict[str, Any]:
    """Deterministically verify Task 1/2 numbers, percentages, years, and fractions (Fix #3)."""
    stu = _extract_numeric_facts(student_answer)
    ref_facts = [_extract_numeric_facts(r) for r in references if r]
    src = _extract_numeric_facts(source_text) if source_text else {
        "fractions": set(),
        "percents": set(),
        "years": set(),
        "scaled": set(),
        "numbers": set(),
        "wordNumbers": set(),
    }

    exp_fractions: set[str] = set()
    exp_percents: set[str] = set()
    exp_years: set[str] = set()
    exp_scaled: set[str] = set()
    exp_numbers: set[str] = set()

    if ref_facts:
        # Use primary reference + union across references for fractions/percents/years/scaled
        primary = ref_facts[0]
        exp_fractions = set(primary["fractions"])
        exp_percents = set(primary["percents"])
        exp_years = set(primary["years"])
        exp_scaled = set(primary["scaled"])
        exp_numbers = set(primary["numbers"])
        for rf in ref_facts[1:]:
            exp_fractions &= rf["fractions"] if exp_fractions else rf["fractions"]
            exp_percents |= rf["percents"]
            exp_years |= rf["years"]
            exp_scaled |= rf["scaled"]
        # Fill from source if reference didn't capture an explicit percentage/fraction/year
        if not exp_fractions and src["fractions"]:
            exp_fractions = set(src["fractions"])
        if not exp_percents and src["percents"]:
            exp_percents = set(src["percents"])
        if not exp_years and src["years"]:
            exp_years = set(src["years"])
        if not exp_scaled and src["scaled"]:
            exp_scaled = set(src["scaled"])
    else:
        exp_fractions = set(src["fractions"])
        exp_percents = set(src["percents"])
        exp_years = set(src["years"])
        exp_scaled = set(src["scaled"])
        exp_numbers = set(src["numbers"])

    reasons: list[str] = []

    # 1. Fractions (e.g. 1/3 vs 3/1, a third <-> 1/3)
    for f_exp in sorted(exp_fractions):
        if f_exp in stu["fractions"]:
            continue
        equiv_pcts = _FRACTION_EQUIV_PERCENTS.get(f_exp, set())
        if equiv_pcts and (stu["percents"] & equiv_pcts):
            continue
        unexpected_fracs = sorted(stu["fractions"] - exp_fractions)
        if unexpected_fracs:
            reasons.append(f"Fraction mismatch: expected {f_exp}, got {unexpected_fracs[0]}.")
        else:
            reasons.append(f"Missing key fraction: expected {f_exp}.")

    # Catch reversed/bogus fractions in student answer even if expected had a percent
    if not exp_fractions and stu["fractions"]:
        for f_got in sorted(stu["fractions"]):
            equiv_pcts = _FRACTION_EQUIV_PERCENTS.get(f_got, set())
            if not (equiv_pcts and (exp_percents & equiv_pcts)):
                reasons.append(f"Unexpected fraction '{f_got}' not matching the source data.")

    # 2. Percentages (e.g. 28% vs 25%, 28% <-> 28 percent <-> 28 foiz)
    for p_exp in sorted(exp_percents):
        if p_exp in stu["percents"]:
            continue
        # Accept equivalent fraction (e.g. 50% <-> half, 25% <-> quarter)
        matched_via_frac = any(
            p_exp in _FRACTION_EQUIV_PERCENTS.get(f_stu, set())
            for f_stu in stu["fractions"]
        )
        if matched_via_frac:
            continue
        unexpected_pcts = sorted(stu["percents"] - exp_percents)
        bare_val = p_exp.rstrip("%")
        if unexpected_pcts:
            reasons.append(f"Number mismatch: expected {p_exp}, got {unexpected_pcts[0]}.")
        elif bare_val in stu["numbers"]:
            # Student wrote bare number without % (still flag minor omission unless wrong number exists)
            unexpected_nums = sorted(stu["numbers"] - {bare_val} - exp_numbers)
            if unexpected_nums:
                reasons.append(f"Number mismatch: expected {p_exp}, got {unexpected_nums[0]}.")
            else:
                reasons.append(f"Percentage symbol/word missing: expected {p_exp}.")
        else:
            wrong_nums = sorted(stu["numbers"] - exp_numbers)
            if wrong_nums:
                reasons.append(f"Number mismatch: expected {p_exp}, got {wrong_nums[0]}.")
            else:
                reasons.append(f"Number mismatch: expected {p_exp}.")

    # 3. Years (e.g. 2030 vs 2020)
    for y_exp in sorted(exp_years):
        if y_exp in stu["years"]:
            continue
        unexpected_years = sorted(stu["years"] - exp_years)
        if unexpected_years:
            reasons.append(f"Year mismatch: expected {y_exp}, got {unexpected_years[0]}.")
        else:
            reasons.append(f"Missing key year: expected {y_exp}.")

    # 4. Scaled quantities (e.g. 5 million)
    for q_exp in sorted(exp_scaled):
        if q_exp in stu["scaled"]:
            continue
        unexpected_scaled = sorted(stu["scaled"] - exp_scaled)
        if unexpected_scaled:
            reasons.append(f"Number mismatch: expected {q_exp}, got {unexpected_scaled[0]}.")
        else:
            reasons.append(f"Missing key quantity: expected {q_exp}.")

    # 5. Plain explicit digit numbers from canonical reference
    stu_all_nums = stu["numbers"] | stu["wordNumbers"]
    for n_exp in sorted(exp_numbers):
        if n_exp in stu_all_nums or f"{n_exp}%" in stu["percents"]:
            continue
        unexpected_nums = sorted(stu["numbers"] - exp_numbers)
        if unexpected_nums:
            reasons.append(f"Number mismatch: expected {n_exp}, got {unexpected_nums[0]}.")
        else:
            reasons.append(f"Missing key number: expected {n_exp}.")

    deduped = list(dict.fromkeys(reasons))
    return {
        "hasMismatch": bool(deduped),
        "reasons": deduped,
        "scoreCap": NUMERIC_MISMATCH_SCORE_CAP if deduped else 1.0,
    }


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


def _apply_phrase_canonicalization(norm_text: str, direction: str) -> str:
    text = f" {norm_text} "
    text = text.replace("-", " ")
    text = WS_RE.sub(" ", text)
    if direction == "uz_to_en":
        # Canonicalize explicit numeric fractions & percents before splitting tokens
        text = _FRACTION_DIGIT_RE.sub(
            lambda m: f"frac_{_format_num_str(m.group(1))}_{_format_num_str(m.group(2))}",
            text,
        )
        for pat, frac_val in _WORD_FRACTION_PATTERNS:
            num, den = frac_val.split("/", 1)
            text = pat.sub(f"frac_{num}_{den}", text)
        text = _PERCENT_DIGIT_RE.sub(
            lambda m: f"pct_{_format_num_str(m.group(1)).replace('.', '_')}",
            text,
        )
        for phrase, token in _EN_BOILERPLATE_PHRASES:
            text = re.sub(rf"\b{re.escape(phrase)}\b", token, text)
        for phrase, token in _EN_PHRASE_SYNONYMS:
            text = re.sub(rf"\b{re.escape(phrase)}\b", token, text)
    else:
        for phrase, token in _UZ_BOILERPLATE_PHRASES:
            text = re.sub(rf"\b{re.escape(phrase)}\b", token, text)
    return text.strip()


def _light_lemma(token: str) -> str:
    if token in _IRREGULAR_LEMMA_MAP:
        return _IRREGULAR_LEMMA_MAP[token]
    if len(token) > 4 and token.endswith("ies"):
        return token[:-3] + "y"
    if len(token) > 4 and token.endswith("es") and token[-3] in {"s", "x", "z", "h"}:
        return token[:-2]
    if len(token) > 3 and token.endswith("s") and not token.endswith("ss"):
        return token[:-1]
    if len(token) > 5 and token.endswith("ing"):
        return token[:-3]
    if len(token) > 4 and token.endswith("ed"):
        return token[:-2]
    return token


def _canonical_token(token: str, direction: str) -> str:
    if direction != "uz_to_en":
        return token
    if token in _EN_CANONICAL_SYNONYM:
        return _EN_CANONICAL_SYNONYM[token]
    lemma = _light_lemma(token)
    if lemma in _EN_CANONICAL_SYNONYM:
        return _EN_CANONICAL_SYNONYM[lemma]
    return lemma


def _extract_proper_nouns(reference: str) -> list[str]:
    """Extract capitalized proper nouns/locations (non-sentence-initial) from a reference sentence."""
    clean = _strip_prompt_tags(reference)
    words = re.findall(r"[A-Za-z][A-Za-z'-]*", clean)
    proper: list[str] = []
    skip_caps = {"I", "Task", "Part", "English", "Uzbek", "IELTS"}
    for idx, word in enumerate(words):
        if idx == 0:
            continue
        if word[0].isupper() and word not in skip_caps and len(word) >= 3:
            if word not in proper:
                proper.append(word)
    return proper


def _token_weight(raw_tok: str, proper_lower: set[str]) -> float:
    if raw_tok in _BOILERPLATE_TOKENS or raw_tok.startswith("bp_"):
        return 0.15
    if raw_tok in _CRITICAL_POLARITY_TOKENS or raw_tok in proper_lower:
        return 1.5
    if raw_tok in _FUNCTION_STOPWORDS:
        return 0.20
    return 1.0


def _weighted_translation_similarity(
    student_raw: str,
    reference_raw: str,
    direction: str = "uz_to_en",
) -> dict[str, Any]:
    """Upgraded deterministic similarity with boilerplate de-weighting, synonyms, and typo tolerance."""
    norm_s = _apply_phrase_canonicalization(_normalize_translation_text(student_raw, direction), direction)
    norm_r = _apply_phrase_canonicalization(_normalize_translation_text(reference_raw, direction), direction)
    toks_s = [t for t in TRANSLATION_WORD_RE.findall(norm_s) if t]
    toks_r = [t for t in TRANSLATION_WORD_RE.findall(norm_r) if t]
    if not toks_s or not toks_r:
        return {"similarity": 0.0, "contentOverlap": 0.0, "spellingSlips": [], "fuzzyPenalty": 0.0}

    proper_lower = {p.lower() for p in _extract_proper_nouns(reference_raw)}

    # Build weighted multisets (deduplicated per canonical form with max weight)
    stu_entries = [(t, _canonical_token(t, direction), _token_weight(t, proper_lower)) for t in toks_s]
    ref_entries = [(t, _canonical_token(t, direction), _token_weight(t, proper_lower)) for t in toks_r]

    ref_used = [False] * len(ref_entries)
    stu_matched_weight = 0.0
    ref_matched_weight = 0.0
    content_overlap_weight = 0.0
    spelling_slips: list[tuple[str, str]] = []

    # Pass 1: exact or canonical synonym / lemma match
    unmatched_stu_indices: list[int] = []
    for s_idx, (s_raw, s_canon, s_w) in enumerate(stu_entries):
        best_r_idx = -1
        for r_idx, (r_raw, r_canon, r_w) in enumerate(ref_entries):
            if ref_used[r_idx]:
                continue
            if s_raw == r_raw or s_canon == r_canon:
                best_r_idx = r_idx
                break
        if best_r_idx >= 0:
            ref_used[best_r_idx] = True
            r_raw, _, r_w = ref_entries[best_r_idx]
            stu_matched_weight += s_w
            ref_matched_weight += r_w
            if r_w >= 1.0:
                content_overlap_weight += r_w
        else:
            unmatched_stu_indices.append(s_idx)

    # Pass 2: lightweight typo tolerance (SequenceMatcher) on alpha content words >= 4 chars
    for s_idx in unmatched_stu_indices:
        s_raw, _, s_w = stu_entries[s_idx]
        if len(s_raw) < 4 or not s_raw.isalpha() or s_raw in _CRITICAL_POLARITY_TOKENS:
            continue
        best_r_idx = -1
        best_ratio = 0.0
        for r_idx, (r_raw, _, r_w) in enumerate(ref_entries):
            if ref_used[r_idx] or len(r_raw) < 4 or not r_raw.isalpha():
                continue
            if r_raw in _CRITICAL_POLARITY_TOKENS:
                continue
            ratio = SequenceMatcher(None, s_raw, r_raw).ratio()
            threshold = 0.80 if max(len(s_raw), len(r_raw)) >= 6 else 0.78
            if ratio >= threshold and ratio > best_ratio:
                best_ratio = ratio
                best_r_idx = r_idx
        if best_r_idx >= 0:
            ref_used[best_r_idx] = True
            r_raw, _, r_w = ref_entries[best_r_idx]
            stu_matched_weight += s_w * 0.88
            ref_matched_weight += r_w * 0.88
            if r_w >= 1.0:
                content_overlap_weight += r_w * 0.88
            if s_raw != r_raw:
                spelling_slips.append((s_raw, r_raw))

    total_stu_weight = sum(w for _, _, w in stu_entries)
    total_ref_weight = sum(w for _, _, w in ref_entries)
    if total_stu_weight <= 0 or total_ref_weight <= 0 or content_overlap_weight <= 0:
        return {"similarity": 0.0, "contentOverlap": 0.0, "spellingSlips": [], "fuzzyPenalty": 0.0}

    precision = min(1.0, stu_matched_weight / total_stu_weight)
    recall = min(1.0, ref_matched_weight / total_ref_weight)
    f1 = (2 * precision * recall) / (precision + recall) if (precision + recall) > 0 else 0.0
    fuzzy_penalty = min(0.12, 0.04 * len(spelling_slips))
    return {
        "similarity": round(f1, 4),
        "contentOverlap": round(content_overlap_weight, 2),
        "spellingSlips": spelling_slips,
        "fuzzyPenalty": fuzzy_penalty,
    }


def _token_similarity(a: str, b: str) -> float:
    """Backward-compatible wrapper returning upgraded weighted similarity."""
    return float(_weighted_translation_similarity(a, b, "uz_to_en")["similarity"])


def _detect_omitted_core_details(
    student_answer: str,
    references: list[str],
    direction: str,
) -> list[str]:
    """Detect omitted proper nouns/locations (e.g. Italy, France) or key topic nouns."""
    if direction != "uz_to_en" or not references:
        return []
    primary = references[0]
    norm_stu = _apply_phrase_canonicalization(_normalize_translation_text(student_answer, "uz_to_en"), "uz_to_en")
    stu_tokens = set(TRANSLATION_WORD_RE.findall(norm_stu))
    stu_canons = {_canonical_token(t, "uz_to_en") for t in stu_tokens}
    missing: list[str] = []

    # 1. Capitalized proper nouns / locations (e.g., Italy, France)
    for prop in _extract_proper_nouns(primary):
        low = prop.lower()
        if low in stu_tokens:
            continue
        # Allow minor spelling slip for proper nouns
        if any(len(t) >= 4 and SequenceMatcher(None, t, low).ratio() >= 0.82 for t in stu_tokens):
            continue
        missing.append(prop)

    # 2. Core domain noun phrases present in ALL references
    norm_refs = [
        _apply_phrase_canonicalization(_normalize_translation_text(r, "uz_to_en"), "uz_to_en")
        for r in references
    ]
    for entity in _CORE_DOMAIN_ENTITIES:
        canon_ent = entity.replace(" ", "_")
        in_all = all(
            (canon_ent in nr or re.search(rf"\b{re.escape(entity)}\b", nr))
            for nr in norm_refs
        )
        if not in_all:
            continue
        ent_words = entity.split()
        if canon_ent in stu_tokens or re.search(rf"\b{re.escape(entity)}\b", norm_stu):
            continue
        if all(_canonical_token(w, "uz_to_en") in stu_canons for w in ent_words):
            continue
        if entity not in [m.lower() for m in missing]:
            missing.append(entity)

    return missing[:3]


def _detect_future_tense_mismatch(
    student_answer: str,
    source_text: str,
    references: list[str],
    direction: str,
) -> bool:
    """Catch future/projection prompts translated purely into bare past tense."""
    if direction != "uz_to_en":
        return False
    combined_expected = f"{source_text} {' '.join(references[:2])}"
    if not _FUTURE_SOURCE_CUE_RE.search(combined_expected):
        return False
    if _FUTURE_STUDENT_CUE_RE.search(student_answer):
        return False
    return bool(_BARE_PAST_VERB_RE.search(student_answer))


def _status_for_translation_score(score: float, *, is_blank: bool = False) -> str:
    if is_blank:
        return "unanswered"
    if score >= TRANSLATION_CORRECT_THRESHOLD:
        return "correct"
    if score >= TRANSLATION_PARTIAL_THRESHOLD:
        return "partial"
    return "incorrect"


def _build_actionable_translation_feedback(
    score: float,
    status: str,
    *,
    numeric_reasons: list[str],
    grammar_issues: list[dict[str, str]],
    tense_mismatch: bool,
    omitted_details: list[str],
    spelling_slips: list[tuple[str, str]],
    too_short: bool = False,
) -> str:
    if status == "unanswered":
        return "No translation entered."
    if too_short:
        return "Answer is too short to form a valid translation."

    parts: list[str] = []
    if numeric_reasons:
        parts.append(numeric_reasons[0])
    if grammar_issues:
        parts.append(grammar_issues[0]["explanation"])
    if tense_mismatch:
        parts.append("Tense mismatch: use a future/projection form (e.g., 'will' / 'is expected to') instead of past tense.")
    if omitted_details and len(parts) < 2:
        joined = ", ".join(f"'{d}'" for d in omitted_details[:2])
        parts.append(f"Missing key detail: {joined}.")
    if spelling_slips and len(parts) < 2:
        wrong, right = spelling_slips[0]
        parts.append(f"Check spelling: '{wrong}' -> '{right}'.")

    if parts:
        return " ".join(parts[:2])

    if status == "correct":
        return "Accurate translation with natural phrasing."
    if score >= 0.70:
        return "Very close translation — review minor wording or grammar details."
    if status == "partial":
        return "Partially captures the meaning, but key vocabulary or grammar needs revision."
    if score > 0.0:
        return "Only a small portion of the meaning matches; check the core subject, verb, and details."
    return "Translation does not match the meaning of the source sentence."


def _is_too_short_for_ai(text: str) -> bool:
    """Skip AI calls for empty, punctuation-only, or ultra-short translation answers."""
    cleaned = WS_RE.sub(" ", (text or "").strip())
    if len(cleaned) < GE_TRANSLATION_MIN_AI_CHARS:
        return True
    if not _ALPHA_CHAR_RE.search(cleaned):
        return True
    return False


def _evaluate_deterministic_translation(
    original: str,
    references: list[str],
    dir_norm: str,
    source_text: str,
    *,
    graded_by: str = "fallback",
) -> dict[str, Any]:
    """Upgraded deterministic translation grader with granular 0.0-1.0 scoring & actionable feedback."""
    canonical = references[0] if references else ""
    if not original:
        return {
            "isCorrect": False,
            "score": 0.0,
            "scorePercent": 0,
            "status": "unanswered",
            "direction": dir_norm,
            "sourceText": source_text,
            "userAnswer": "",
            "corrected": canonical,
            "referenceAnswers": references,
            "explanation": "No translation entered.",
            "source": "deterministic",
            "gradedBy": "auto",
            "numericMismatch": None,
        }

    too_short = _is_too_short_for_ai(original)
    if too_short:
        return {
            "isCorrect": False,
            "score": 0.0,
            "scorePercent": 0,
            "status": "incorrect",
            "direction": dir_norm,
            "sourceText": source_text,
            "userAnswer": original,
            "corrected": canonical,
            "referenceAnswers": references,
            "explanation": "Answer is too short to form a valid translation.",
            "source": "deterministic",
            "gradedBy": "auto",
            "numericMismatch": None,
        }

    # Pick best matching reference using upgraded weighted similarity
    best_match: dict[str, Any] = {"similarity": 0.0, "contentOverlap": 0.0, "spellingSlips": [], "fuzzyPenalty": 0.0}
    for ref in references:
        cand = _weighted_translation_similarity(original, ref, dir_norm)
        if cand["similarity"] > best_match["similarity"]:
            best_match = cand

    raw_score = float(best_match["similarity"])
    spelling_slips = list(best_match["spellingSlips"])
    numeric_check = check_numeric_consistency(original, source_text, references)
    omitted_details = _detect_omitted_core_details(original, references, dir_norm)
    tense_mismatch = _detect_future_tense_mismatch(original, source_text, references, dir_norm)

    grammar_issues: list[dict[str, str]] = []
    if dir_norm == "uz_to_en":
        _, all_issues = _apply_rule_engine(original)
        grammar_issues = [
            iss for iss in all_issues if iss.get("category") not in {"capitalization", "punctuation"}
        ]

    # Apply targeted deductions so near-correct answers (~0.85) stay distinct from weak answers (~0.45)
    if best_match["fuzzyPenalty"] > 0:
        raw_score -= float(best_match["fuzzyPenalty"])
        raw_score = min(raw_score, 0.88)

    if grammar_issues:
        raw_score -= min(0.24, 0.10 * len(grammar_issues))
        raw_score = min(raw_score, 0.86)

    if omitted_details:
        raw_score -= min(0.35, 0.14 * len(omitted_details))
        raw_score = min(raw_score, 0.78)

    if tense_mismatch:
        raw_score -= 0.18
        raw_score = min(raw_score, 0.72)

    if numeric_check["hasMismatch"]:
        raw_score = min(raw_score, float(numeric_check["scoreCap"]))

    # Prevent tiny accidental stopword overlap from getting spurious non-zero noise
    if raw_score < 0.15:
        raw_score = 0.0

    score = round(max(0.0, min(1.0, raw_score)), 2)
    status = _status_for_translation_score(score, is_blank=False)
    explanation = _build_actionable_translation_feedback(
        score,
        status,
        numeric_reasons=numeric_check["reasons"],
        grammar_issues=grammar_issues,
        tense_mismatch=tense_mismatch,
        omitted_details=omitted_details,
        spelling_slips=spelling_slips,
    )
    explanation = _clean_translation_feedback(explanation, canonical) or (
        "Translation does not match the meaning of the source sentence."
        if status == "incorrect"
        else "Partially captures the meaning; review grammar and wording."
    )

    return {
        "isCorrect": status == "correct",
        "score": score,
        "scorePercent": round(score * 100),
        "status": status,
        "direction": dir_norm,
        "sourceText": source_text,
        "userAnswer": original,
        "corrected": canonical,
        "referenceAnswers": references,
        "explanation": explanation,
        "source": "deterministic",
        "gradedBy": graded_by,
        "numericMismatch": numeric_check["reasons"][0] if numeric_check["hasMismatch"] else None,
    }


def _deterministic_translation_result(
    original: str,
    references: list[str],
    dir_norm: str,
    source_text: str,
    best_sim: float = 0.0,
) -> dict[str, Any]:
    del best_sim  # Recomputed accurately with upgraded weighted matcher
    return _evaluate_deterministic_translation(
        original,
        references,
        dir_norm,
        source_text,
        graded_by="fallback",
    )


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
        "Grading rules:\n"
        "- Accept accurate synonyms and natural paraphrases (0.90-1.00 = correct).\n"
        "- Give granular partial scores between 0.40 and 0.89 (e.g. 0.85 for 1 minor grammar/verb slip like 'should spent', 0.45 for weak partial).\n"
        "- Strictly verify numbers, percentages, years, and fractions; wrong data (e.g. 25% vs 28%, 3/1 vs 1/3) must score <= 0.35.\n"
        "- Always provide a concise, specific 1-sentence explanation for partial/incorrect items (never blank, never repeat the full reference).\n"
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
                    "isCorrect": bool(parsed["isCorrect"]) and score >= TRANSLATION_CORRECT_THRESHOLD,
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
        "Grade each EN<->UZ sentence translation below.\n"
        "- Accept semantically accurate, natural paraphrases (score 0.90-1.00 = correct).\n"
        "- Use granular partial scores 0.40-0.89 (e.g. 0.85 for 1 minor grammar/verb slip, 0.45 for weak partial).\n"
        "- Strictly verify numbers, percentages, years, and fractions; wrong data must score <= 0.35.\n"
        "- Give a concise, item-specific explanation (max 12 words) for every partial/incorrect answer (never empty).\n"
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
                    "isCorrect": bool(entry["isCorrect"]) and score >= TRANSLATION_CORRECT_THRESHOLD,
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
    raw_ai_ok = bool(ai_res.get("isCorrect"))
    raw_score = ai_res.get("score")
    try:
        score = float(raw_score) if raw_score is not None else (1.0 if raw_ai_ok else round(best_sim, 2))
    except (TypeError, ValueError):
        score = 1.0 if raw_ai_ok else round(best_sim, 2)
    score = max(0.0, min(1.0, score))

    # Deterministic Fix #3 guard: factual number/fraction/year contradictions ALWAYS cap AI score
    numeric_check = check_numeric_consistency(original, source_text, references)
    if numeric_check["hasMismatch"]:
        score = min(score, float(numeric_check["scoreCap"]))

    # Deterministic grammar check for glaring modal/agreement slips if AI mistakenly gave >= 0.90
    grammar_issues: list[dict[str, str]] = []
    if dir_norm == "uz_to_en":
        _, all_issues = _apply_rule_engine(original)
        grammar_issues = [
            iss for iss in all_issues if iss.get("category") not in {"capitalization", "punctuation"}
        ]
        if grammar_issues and score >= TRANSLATION_CORRECT_THRESHOLD:
            score = min(score, 0.85)

    score = round(score, 2)
    status = _status_for_translation_score(score, is_blank=False)
    is_ok = status == "correct"

    resolved_corrected = ai_res.get("corrected") or canonical
    raw_expl = str(ai_res.get("explanation") or "").strip()
    clean_expl = _clean_translation_feedback(raw_expl, resolved_corrected)

    if numeric_check["hasMismatch"]:
        mismatch_note = numeric_check["reasons"][0]
        if mismatch_note.lower() not in clean_expl.lower():
            clean_expl = f"{mismatch_note} {clean_expl}".strip() if clean_expl else mismatch_note
    elif grammar_issues and not clean_expl:
        clean_expl = grammar_issues[0]["explanation"]

    if not clean_expl:
        if is_ok:
            clean_expl = "Accurate translation."
        else:
            det_diag = _evaluate_deterministic_translation(
                original, references, dir_norm, source_text, graded_by="ai"
            )
            clean_expl = det_diag["explanation"]

    return {
        "isCorrect": is_ok,
        "score": score,
        "scorePercent": round(score * 100),
        "status": status,
        "direction": dir_norm,
        "sourceText": source_text,
        "userAnswer": original,
        "corrected": resolved_corrected,
        "referenceAnswers": references,
        "explanation": clean_expl,
        "source": ai_res.get("source", "openrouter_ai"),
        "gradedBy": "ai",
        "numericMismatch": numeric_check["reasons"][0] if numeric_check["hasMismatch"] else None,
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
    2. Task 1/2 numeric, percentage, year & fraction verification runs deterministically.
    3. Optional OpenRouter free AI evaluates semantic paraphrases with granular 0-1 scoring.
    4. Upgraded deterministic fallback (with gradedBy='fallback') grades cleanly offline/on timeout.
    """
    dir_norm = direction if direction in ALLOWED_TRANSLATION_DIRECTIONS else "uz_to_en"
    original = WS_RE.sub(" ", (student_answer or "").strip())
    references = normalize_known_reference_answers(_split_accepted_answers(reference_answers))
    canonical = references[0] if references else ""

    if not original:
        return {
            "isCorrect": False,
            "score": 0.0,
            "scorePercent": 0,
            "status": "unanswered",
            "direction": dir_norm,
            "sourceText": source_text,
            "userAnswer": "",
            "corrected": canonical,
            "referenceAnswers": references,
            "explanation": "No translation entered.",
            "source": "deterministic",
            "gradedBy": "auto",
            "numericMismatch": None,
        }

    norm_student = _normalize_translation_text(original, dir_norm)
    for ref in references:
        norm_ref = _normalize_translation_text(ref, dir_norm)
        if norm_ref and norm_student == norm_ref:
            return {
                "isCorrect": True,
                "score": 1.0,
                "scorePercent": 100,
                "status": "correct",
                "direction": dir_norm,
                "sourceText": source_text,
                "userAnswer": original,
                "corrected": ref,
                "referenceAnswers": references,
                "explanation": "Accurate translation matching the reference sentence.",
                "source": "reference_match",
                "gradedBy": "auto",
                "numericMismatch": None,
            }

    # Skip AI for ultra-short or non-alphabetic entries (instant deterministic score)
    if _is_too_short_for_ai(original):
        return _evaluate_deterministic_translation(original, references, dir_norm, source_text, graded_by="auto")

    # Check if upgraded deterministic match is cleanly equivalent (no numeric/grammar/tense/omission/typo errors)
    det_res = _evaluate_deterministic_translation(original, references, dir_norm, source_text, graded_by="fallback")
    if (
        det_res["score"] >= 0.94
        and not det_res.get("numericMismatch")
        and det_res["status"] == "correct"
    ):
        det_res["score"] = 1.0
        det_res["scorePercent"] = 100
        det_res["source"] = "reference_match"
        det_res["gradedBy"] = "auto"
        det_res["explanation"] = "Accurate translation with equivalent meaning."
        return det_res

    # Try OpenRouter free AI for semantic equivalence (never crashes offline)
    if use_ai_fallback and references:
        caller = ai_caller or _call_openrouter_translation_check
        try:
            ai_res = caller(original, source_text, references, dir_norm)
        except Exception:
            ai_res = None
        if ai_res:
            return _apply_ai_translation_result(original, references, dir_norm, source_text, det_res["score"], ai_res)

    # Deterministic fallback when AI is unavailable/offline
    return det_res


def compute_topic_accuracy(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Aggregate C1-C8 grammar topic accuracy server-side (mirrors ExamResultsReview.tsx)."""
    by_key: dict[str, dict[str, Any]] = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        prompt = str(item.get("prompt") or item.get("sourceText") or "").strip()
        match = _TOPIC_TAG_RE.match(prompt)
        if not match:
            continue
        order = int(match.group(2))
        label = WS_RE.sub(" ", match.group(1)).strip()
        key = f"c{order}"
        entry = by_key.setdefault(
            key,
            {"key": key, "order": order, "label": label, "correct": 0, "total": 0, "percent": 0},
        )
        entry["total"] += 1
        status = str(item.get("status") or "").lower()
        is_correct = bool(item.get("isCorrect")) or status == "correct"
        if is_correct:
            entry["correct"] += 1
        entry["percent"] = round((entry["correct"] / entry["total"]) * 100) if entry["total"] else 0
    return sorted(by_key.values(), key=lambda x: x["order"])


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
    grammar_correct = 0.0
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
            grammar_correct += 1.0
        item_status = "unanswered" if not user_val else ("correct" if is_ok else "incorrect")
        grammar_items.append(
            {
                "id": qid,
                "kind": kind,
                "prompt": prompt,
                "userAnswer": user_val,
                "correctAnswer": canonical,
                "acceptedAnswers": accepted,
                "isCorrect": is_ok,
                "status": item_status,
                "score": 1.0 if is_ok else 0.0,
                "scorePercent": 100 if is_ok else 0,
                "maxScore": 1.0,
                "explanation": explanation,
                "gradedBy": "auto",
            }
        )
    grammar_max = len(grammar_items)
    grammar_pct = round((grammar_correct / grammar_max) * 100) if grammar_max else 0

    # 2. Reading (Passage + MCQ / Short Answer)
    reading_block = parts.get("reading") or {}
    reading_raw = reading_block.get("questions") or []
    reading_items: list[dict[str, Any]] = []
    reading_correct = 0.0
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
            reading_correct += 1.0
        item_status = "unanswered" if not user_val else ("correct" if is_ok else "incorrect")
        reading_items.append(
            {
                "id": qid,
                "kind": kind,
                "prompt": prompt,
                "userAnswer": user_val,
                "correctAnswer": canonical,
                "acceptedAnswers": accepted,
                "isCorrect": is_ok,
                "status": item_status,
                "score": 1.0 if is_ok else 0.0,
                "scorePercent": 100 if is_ok else 0,
                "maxScore": 1.0,
                "explanation": str(q.get("explanation") or _infer_gap_explanation(prompt, user_val, canonical, is_ok)),
                "gradedBy": "auto",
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
        refs = normalize_known_reference_answers(
            _split_accepted_answers(q.get("referenceAnswers") or q.get("correctAnswers") or q.get("correctAnswer"))
        )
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
            pending_ai.append(
                {
                    "idx": idx,
                    "id": qid,
                    "direction": dir_norm,
                    "sourceText": source_text,
                    "userAnswer": user_val,
                    "references": refs,
                    "bestSim": det_res["score"],
                    "detResult": det_res,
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
                writing_resolved[item["idx"]] = item["detResult"]

    writing_items: list[dict[str, Any]] = []
    writing_score_sum = 0.0
    fallback_item_count = 0
    for meta in meta_by_idx:
        tr = writing_resolved[meta["idx"]]
        writing_score_sum += float(tr["score"])
        graded_by = str(tr.get("gradedBy") or ("ai" if tr.get("source") == "openrouter_ai" else "fallback"))
        if graded_by == "fallback":
            fallback_item_count += 1
        writing_items.append(
            {
                "id": meta["id"],
                "direction": tr["direction"],
                "sourceText": meta["sourceText"],
                "userAnswer": tr["userAnswer"],
                "correctAnswer": tr["corrected"],
                "acceptedAnswers": meta["references"],
                "isCorrect": tr["isCorrect"],
                "status": tr["status"],
                "score": tr["score"],
                "scorePercent": int(tr.get("scorePercent", round(float(tr["score"]) * 100))),
                "maxScore": 1.0,
                "explanation": tr["explanation"],
                "source": tr["source"],
                "gradedBy": graded_by,
                "numericMismatch": tr.get("numericMismatch"),
            }
        )
    writing_max = len(writing_items)
    writing_pct = round((writing_score_sum / writing_max) * 100) if writing_max else 0

    total_score = round(grammar_correct + reading_correct + writing_score_sum, 2)
    total_max = grammar_max + reading_max + writing_max
    overall_pct = round((total_score / total_max) * 100) if total_max else 0

    readiness = compute_cefr_and_ielts_readiness(grammar_pct, reading_pct, writing_pct, overall_pct)
    violation_list = violations if isinstance(violations, list) else []
    topic_accuracy = compute_topic_accuracy(grammar_items + reading_items + writing_items)

    return {
        "examTitle": str(exam_spec.get("title") or "General English Diagnostic Exam"),
        "totalScore": total_score,
        "maxScore": total_max,
        "percentage": overall_pct,
        "cefrLevel": readiness["cefrLevel"],
        "ieltsReadiness": readiness["ieltsReadiness"],
        "violationsCount": len(violation_list),
        "fallbackItemCount": fallback_item_count,
        "usedFallback": fallback_item_count > 0,
        "topicAccuracy": topic_accuracy,
        "parts": {
            "grammar": {
                "score": round(grammar_correct, 2),
                "maxScore": grammar_max,
                "accuracy": grammar_pct,
                "items": grammar_items,
            },
            "reading": {
                "score": round(reading_correct, 2),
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


