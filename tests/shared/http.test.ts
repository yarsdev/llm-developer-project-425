import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isHttpEvent,
  jsonResponse,
  readJsonBody,
} from "../../src/shared/http";

describe("isHttpEvent", () => {
  it("detects API Gateway events", () => {
    assert.equal(isHttpEvent({ httpMethod: "POST" }), true);
    assert.equal(isHttpEvent({ httpMethod: undefined }), true);
  });

  it("rejects non-HTTP payloads", () => {
    assert.equal(isHttpEvent({ action: "list-my-tickets" }), false);
    assert.equal(isHttpEvent(null), false);
    assert.equal(isHttpEvent("payload"), false);
    assert.equal(isHttpEvent(42), false);
  });
});

describe("readJsonBody", () => {
  it("returns plain objects as-is", () => {
    const event = { user_id: "user@example.com" };
    assert.deepEqual(readJsonBody(event), event);
  });

  it("parses a JSON string payload", () => {
    assert.deepEqual(readJsonBody('{"user_id":"user@example.com"}'), {
      user_id: "user@example.com",
    });
  });

  it("parses an HTTP body", () => {
    assert.deepEqual(
      readJsonBody({ httpMethod: "POST", body: '{"subject":"digest"}' }),
      { subject: "digest" },
    );
  });

  it("decodes base64 HTTP bodies", () => {
    const body = Buffer.from(JSON.stringify({ text: "hello" })).toString(
      "base64",
    );
    assert.deepEqual(
      readJsonBody({ httpMethod: "POST", body, isBase64Encoded: true }),
      { text: "hello" },
    );
  });

  it("falls back to top-level fields when the body is not JSON", () => {
    assert.deepEqual(readJsonBody({ action: "list-my-tickets", body: "nope" }), {
      action: "list-my-tickets",
      body: "nope",
    });
  });

  it("returns an empty object for unusable payloads", () => {
    for (const event of [
      undefined,
      null,
      42,
      [],
      "not-json",
      { body: "not-json" },
    ]) {
      const result = readJsonBody(event);
      if (event && typeof event === "object" && !Array.isArray(event)) {
        assert.deepEqual(result, event);
      } else {
        assert.deepEqual(result, {});
      }
    }
  });
});

describe("jsonResponse", () => {
  it("serializes the body and sets the JSON content type", () => {
    const response = jsonResponse(400, { error: "bad request" });
    assert.equal(response.statusCode, 400);
    assert.equal(response.headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(response.body), { error: "bad request" });
  });
});
