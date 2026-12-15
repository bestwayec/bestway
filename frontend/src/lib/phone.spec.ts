import { describe, expect, it } from "vitest";
import {
  isValidLoginIdentifier,
  normalizeLoginIdentifier,
  normalizePhoneInput,
  validatePhoneInput,
} from "./phone";

describe("phone normalization and validation", () => {
  it("normalizes spaced, hyphenated, parenthesized, and 9-digit local UZ numbers", () => {
    expect(normalizePhoneInput("+998 97 157 52 05")).toBe("+998971575205");
    expect(normalizePhoneInput("  +998 (97) 157-52-05  ")).toBe("+998971575205");
    expect(normalizePhoneInput("998 97 157 52 05")).toBe("+998971575205");
    expect(normalizePhoneInput("97 157 52 05")).toBe("+998971575205");
    expect(normalizePhoneInput("00998-97-157-52-05")).toBe("+998971575205");
    expect(normalizePhoneInput("+1 (415) 555-2671")).toBe("+14155552671");
  });

  it("rejects empty, +999, wrong UZ length, and malformed phone numbers", () => {
    expect(validatePhoneInput("")).toBe("required");
    expect(validatePhoneInput("   ")).toBe("required");
    expect(validatePhoneInput("+999 97 157 52 05")).toBe("invalidCountryCode");
    expect(validatePhoneInput("+999971575205")).toBe("invalidCountryCode");
    expect(validatePhoneInput("+998 97 157 52")).toBe("invalidUzLength");
    expect(validatePhoneInput("+998 97 157 52 05 9")).toBe("invalidUzLength");
    expect(validatePhoneInput("12345")).toBe("invalid");
    expect(validatePhoneInput("+998abc123456")).toBe("invalid");
    expect(validatePhoneInput("+998 97 157 52 05")).toBeNull();
    expect(validatePhoneInput("97 157 52 05")).toBeNull();
    expect(validatePhoneInput("+1 (415) 555-2671")).toBeNull();
  });

  it("accepts and normalizes formatted phones on login without breaking emails or Telegram IDs", () => {
    expect(isValidLoginIdentifier("+998 97 157 52 05")).toBe(true);
    expect(isValidLoginIdentifier("+998 (97) 157-52-05")).toBe(true);
    expect(isValidLoginIdentifier("teacher@bestwayec.uz")).toBe(true);
    expect(isValidLoginIdentifier("5582178765")).toBe(true);
    expect(isValidLoginIdentifier("")).toBe(false);

    expect(normalizeLoginIdentifier("+998 97 157 52 05")).toBe("+998971575205");
    expect(normalizeLoginIdentifier("+998 (97) 157-52-05")).toBe("+998971575205");
    expect(normalizeLoginIdentifier("97 157 52 05")).toBe("+998971575205");
    expect(normalizeLoginIdentifier("teacher@bestwayec.uz")).toBe("teacher@bestwayec.uz");
    expect(normalizeLoginIdentifier("5582178765")).toBe("5582178765");
  });
});
