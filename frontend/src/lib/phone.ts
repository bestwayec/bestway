/**
 * Canonical phone number formatting, normalization, and validation helpers.
 * Mirrors backend `apps/core/phone_utils.py` rules so staff/student forms and
 * login forms behave identically across client and server.
 */

const FORMAT_SEPARATORS_RE = /[\s().\-\u00a0\u2000-\u200b\u2010-\u2015\u2212]+/g;
const RAW_PHONE_CHARS_RE = /^[+0-9\s().\-\u00a0\u2000-\u200b\u2010-\u2015\u2212]+$/;
const CANONICAL_E164_RE = /^\+[1-9][0-9]{8,14}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_OR_ID_RE = /^[a-zA-Z0-9_.-]{3,64}$/;

export type PhoneValidationError =
  | "required"
  | "invalidCountryCode"
  | "invalidUzLength"
  | "invalid";

/**
 * Normalizes a phone input to canonical `+<digits>` (e.g. `"+998 97 157 52 05"` -> `"+998971575205"`).
 * Strips whitespace, hyphens, parentheses, and dots, converts `00...` to `+...`,
 * and prefixes 9-digit local Uzbekistan numbers with `+998`.
 */
export function normalizePhoneInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (!RAW_PHONE_CHARS_RE.test(trimmed)) return trimmed;

  const cleaned = trimmed.replace(FORMAT_SEPARATORS_RE, "");
  const plusCount = (cleaned.match(/\+/g) ?? []).length;
  if (plusCount > 1 || (plusCount === 1 && !cleaned.startsWith("+"))) {
    return cleaned;
  }

  let hasPlus = cleaned.startsWith("+");
  let digits = hasPlus ? cleaned.slice(1) : cleaned;
  if (!/^\d+$/.test(digits)) return cleaned;

  if (!hasPlus && digits.startsWith("00") && digits.length >= 11) {
    digits = digits.slice(2);
    hasPlus = true;
  }

  if (!hasPlus && digits.length === 9 && !digits.startsWith("0")) {
    digits = `998${digits}`;
  }

  return `+${digits}`;
}

/**
 * Validates a phone input string and returns a machine-readable error key or `null` when valid.
 */
export function validatePhoneInput(raw: string): PhoneValidationError | null {
  const trimmed = raw.trim();
  if (!trimmed) return "required";
  if (!RAW_PHONE_CHARS_RE.test(trimmed)) return "invalid";

  const cleaned = trimmed.replace(FORMAT_SEPARATORS_RE, "");
  const plusCount = (cleaned.match(/\+/g) ?? []).length;
  if (plusCount > 1 || (plusCount === 1 && !cleaned.startsWith("+"))) {
    return "invalid";
  }

  const normalized = normalizePhoneInput(trimmed);
  if (!normalized.startsWith("+")) return "invalid";

  const digits = normalized.slice(1);
  if (!/^\d+$/.test(digits)) return "invalid";

  // Reserved/unassigned country code +999 (common typo for Uzbekistan +998)
  if (digits.startsWith("999")) return "invalidCountryCode";

  // Uzbekistan numbers (+998) must have exactly 12 digits (+998 + 9 digits)
  if (digits.startsWith("998") && digits.length !== 12) {
    return "invalidUzLength";
  }

  if (!CANONICAL_E164_RE.test(normalized)) return "invalid";
  return null;
}

/**
 * Checks whether a login identifier is valid (formatted/unformatted phone, email, or username/ID).
 */
export function isValidLoginIdentifier(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (EMAIL_RE.test(trimmed)) return true;
  if (USERNAME_OR_ID_RE.test(trimmed)) return true;
  if (RAW_PHONE_CHARS_RE.test(trimmed)) {
    const cleaned = trimmed.replace(FORMAT_SEPARATORS_RE, "");
    const plusCount = (cleaned.match(/\+/g) ?? []).length;
    if (plusCount > 1 || (plusCount === 1 && !cleaned.startsWith("+"))) {
      return false;
    }
    const digits = cleaned.startsWith("+") ? cleaned.slice(1) : cleaned;
    return /^\d{9,15}$/.test(digits);
  }
  return false;
}

/**
 * Normalizes a login identifier cleanly before sending to `/api/auth/login`.
 * Leaves emails, usernames, and numeric Telegram IDs intact while normalizing formatted phone numbers.
 */
export function normalizeLoginIdentifier(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || EMAIL_RE.test(trimmed) || /[a-zA-Z_]/.test(trimmed)) {
    return trimmed;
  }
  if (!RAW_PHONE_CHARS_RE.test(trimmed)) {
    return trimmed;
  }
  const cleaned = trimmed.replace(FORMAT_SEPARATORS_RE, "");
  const plusCount = (cleaned.match(/\+/g) ?? []).length;
  if (plusCount > 1 || (plusCount === 1 && !cleaned.startsWith("+"))) {
    return trimmed;
  }
  const hasPlus = cleaned.startsWith("+");
  const digits = hasPlus ? cleaned.slice(1) : cleaned;
  if (!/^\d{9,15}$/.test(digits)) {
    return trimmed;
  }
  if (!hasPlus && digits.startsWith("00") && digits.length >= 11) {
    return `+${digits.slice(2)}`;
  }
  if (!hasPlus && digits.length === 9 && !digits.startsWith("0")) {
    return `+998${digits}`;
  }
  if (!hasPlus && digits.startsWith("998") && digits.length === 12) {
    return `+${digits}`;
  }
  return cleaned;
}
