function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * True for API Gateway / HTTP integrations, which carry `httpMethod`.
 */
export function isHttpEvent(event: unknown): boolean {
  return isRecord(event) && "httpMethod" in event;
}

/**
 * Extracts the request payload from a Cloud Function event: a plain object,
 * a JSON string, or an HTTP integration body that may be base64-encoded.
 * Falls back to the top-level event fields when the body is not valid JSON.
 */
export function readJsonBody(event: unknown): Record<string, unknown> {
  if (!event) {
    return {};
  }

  if (typeof event === "string") {
    try {
      const parsed: unknown = JSON.parse(event);
      return isRecord(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  if (!isRecord(event)) {
    return {};
  }

  if (typeof event.body === "string") {
    const raw =
      event.isBase64Encoded === true
        ? Buffer.from(event.body, "base64").toString("utf8")
        : event.body;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      // Not JSON: use the top-level event fields below.
    }
  }

  return event;
}

export function jsonResponse(statusCode: number, body: unknown) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}
