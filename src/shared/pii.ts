const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const CARD_PATTERN = /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g;
const PHONE_PATTERN =
  /(?<!\d)(?:\+?\d[\s-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2,4}(?!\d)/g;

/**
 * Masks common PII before text is persisted in YDB. This is deliberately
 * deterministic and local: the original text is still passed to the LLM,
 * only the stored history is redacted.
 */
export function maskPii(text: string): string {
  return text
    .replace(EMAIL_PATTERN, "[email]")
    .replace(CARD_PATTERN, "[card]")
    .replace(PHONE_PATTERN, "[phone]");
}
