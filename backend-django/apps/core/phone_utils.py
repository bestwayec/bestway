"""Canonical phone number normalization, validation, and legacy-safe lookup helpers."""
from __future__ import annotations

import re

from django.db import connection

from common.api.exceptions import ContractAPIException

# Separators commonly found in formatted phone numbers (spaces, NBSP, hyphens/dashes, parentheses, dots).
_FORMAT_SEP_RE = re.compile(r"[\s().\-\u00a0\u2000-\u200b\u2010-\u2015\u2212]+")
_RAW_PHONE_CHARS_RE = re.compile(r"^[+0-9\s().\-\u00a0\u2000-\u200b\u2010-\u2015\u2212]+$")
_CANONICAL_E164_RE = re.compile(r"^\+[1-9][0-9]{8,14}$")

INVALID_PHONE_MSG = "Telefon raqam formati noto'g'ri (masalan +998901234567)"
INVALID_UZ_LENGTH_MSG = (
    "O'zbekiston telefon raqami +998 dan keyin 9 ta raqamdan iborat bo'lishi kerak (masalan +998901234567)"
)
INVALID_COUNTRY_CODE_MSG = (
    "Telefon raqam kodi noto'g'ri (+999 mavjud emas; O'zbekiston uchun +998 dan foydalaning)"
)


def _strip_formatting(raw: str) -> str:
    return _FORMAT_SEP_RE.sub("", raw.strip())


def normalize_phone(raw: object) -> str:
    """Normalize and strictly validate a phone number to canonical ``+<digits>`` form.

    Examples:
      - ``"+998 97 157 52 05"`` -> ``"+998971575205"``
      - ``"+998 (97) 157-52-05"`` -> ``"+998971575205"``
      - ``"998971575205"`` -> ``"+998971575205"``
      - ``"97 157 52 05"`` -> ``"+998971575205"``
      - ``"00998 97 157 52 05"`` -> ``"+998971575205"``
      - ``"+1 (415) 555-2671"`` -> ``"+14155552671"``

    Raises ``ContractAPIException('VALIDATION_ERROR', ..., 400)`` on invalid input.
    """
    if not isinstance(raw, str):
        raise ContractAPIException("VALIDATION_ERROR", INVALID_PHONE_MSG, 400)
    trimmed = raw.strip()
    if not trimmed or not _RAW_PHONE_CHARS_RE.fullmatch(trimmed):
        raise ContractAPIException("VALIDATION_ERROR", INVALID_PHONE_MSG, 400)

    cleaned = _strip_formatting(trimmed)
    if cleaned.count("+") > 1 or ("+" in cleaned and not cleaned.startswith("+")):
        raise ContractAPIException("VALIDATION_ERROR", INVALID_PHONE_MSG, 400)

    has_plus = cleaned.startswith("+")
    digits = cleaned[1:] if has_plus else cleaned

    if not digits.isdigit():
        raise ContractAPIException("VALIDATION_ERROR", INVALID_PHONE_MSG, 400)

    # International dialing prefix 00 -> +
    if not has_plus and digits.startswith("00") and len(digits) >= 11:
        digits = digits[2:]
        has_plus = True

    # Uzbekistan local 9-digit number without country code (e.g. 97 157 52 05)
    if not has_plus and len(digits) == 9 and not digits.startswith("0"):
        digits = f"998{digits}"

    # Reject reserved / unassigned +999 country code (common typo for +998)
    if digits.startswith("999"):
        raise ContractAPIException("VALIDATION_ERROR", INVALID_COUNTRY_CODE_MSG, 400)

    # Uzbekistan (+998) must have exactly 12 digits (+998 + 9 subscriber digits)
    if digits.startswith("998") and len(digits) != 12:
        raise ContractAPIException("VALIDATION_ERROR", INVALID_UZ_LENGTH_MSG, 400)

    canonical = f"+{digits}"
    if not _CANONICAL_E164_RE.fullmatch(canonical):
        raise ContractAPIException("VALIDATION_ERROR", INVALID_PHONE_MSG, 400)
    return canonical


def phone_lookup_variants(raw: str | None) -> tuple[str | None, list[str]]:
    """Extract canonical phone and digit variants for flexible login/duplicate lookup.

    Never raises; returns ``(None, [])`` for non-phone identifiers such as emails,
    UUIDs, or ``tg_``/``g_`` synthetic usernames.
    """
    if not isinstance(raw, str):
        return None, []
    trimmed = raw.strip()
    if not trimmed or not _RAW_PHONE_CHARS_RE.fullmatch(trimmed):
        return None, []

    cleaned = _strip_formatting(trimmed)
    if cleaned.count("+") > 1 or ("+" in cleaned and not cleaned.startswith("+")):
        return None, []

    has_plus = cleaned.startswith("+")
    digits = cleaned[1:] if has_plus else cleaned
    if not digits.isdigit():
        return None, []

    if not has_plus and digits.startswith("00") and len(digits) >= 11:
        digits = digits[2:]
        has_plus = True

    if not 9 <= len(digits) <= 15:
        return None, []

    # 9-digit local UZ number without '+'
    if not has_plus and len(digits) == 9 and not digits.startswith("0"):
        full_digits = f"998{digits}"
        return f"+{full_digits}", [full_digits, digits]

    canonical = f"+{digits}"
    variants = [digits]
    if digits.startswith("998") and len(digits) == 12:
        variants.append(digits[3:])
    return canonical, variants


def phone_exists(phone: str, *, exclude_user_id: str | None = None, cursor=None) -> bool:
    """Return True if any User row already holds this phone (canonical or legacy formatted)."""
    canonical, digit_variants = phone_lookup_variants(phone)
    candidates_exact = [phone]
    if canonical and canonical not in candidates_exact:
        candidates_exact.append(canonical)

    def _run(cur) -> bool:
        clauses: list[str] = []
        params: list[object] = []

        exact_placeholders = ",".join(["%s"] * len(candidates_exact))
        clauses.append(f'"phone" IN ({exact_placeholders})')
        params.extend(candidates_exact)

        if digit_variants:
            digit_placeholders = ",".join(["%s"] * len(digit_variants))
            clauses.append(
                f'("phone" !~ \'[A-Za-z_@]\' AND regexp_replace("phone", \'[^0-9]+\', \'\', \'g\') IN ({digit_placeholders}))'
            )
            params.extend(digit_variants)

        where = "(" + " OR ".join(clauses) + ")"
        if exclude_user_id is not None:
            where += ' AND "id" <> %s'
            params.append(exclude_user_id)

        cur.execute(f'SELECT 1 FROM "User" WHERE {where} LIMIT 1', params)
        return cur.fetchone() is not None

    if cursor is not None:
        return _run(cursor)
    with connection.cursor() as cur:
        return _run(cur)
