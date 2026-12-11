import { ValidationError } from "./errors";

/**
 * Returns a trimmed, non-empty string or throws `ValidationError`.
 */
export function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ValidationError(`Field "${field}" is required`);
  }
  return value.trim();
}
