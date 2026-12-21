"""General English interactive Gap-Fill & Sentence Correctness Checker.

Design:
- Rule-based and answer-key matching runs FIRST (deterministic, instant, zero cost).
- For open-ended written/edited sentences (no fixed answer key), optionally enriches
  diagnostics via BestWay's existing OpenRouter free-model chain (`openrouter_free`),
  gracefully falling back to the rule-based engine whenever offline or unconfigured.
"""
from __future__ import annotations

import json
import os
import re
from typing import Any, Callable
from urllib.request import Request, urlopen

from . import instant_evaluator, openrouter_free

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
