/**
 * Normalizes YDB date/time values, which may arrive as `Date`, epoch millis
 * or strings, to an ISO 8601 string.
 */
export function toIsoString(value: Date | string | number): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "number") {
    return new Date(value).toISOString();
  }
  const date = new Date(value);
  if (!Number.isNaN(date.getTime())) {
    return date.toISOString();
  }
  return String(value);
}
