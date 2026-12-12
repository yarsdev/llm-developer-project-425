import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getMetadataIamToken } from "../../src/shared/iam";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("getMetadataIamToken", () => {
  it("validates metadata responses, then caches the fetched token", async (t) => {
    let calls = 0;
    let response = () => jsonResponse({ error: "unavailable" }, 503);
    t.mock.method(globalThis, "fetch", async () => {
      calls += 1;
      return response();
    });

    await assert.rejects(
      getMetadataIamToken(),
      /Failed to fetch metadata IAM token: 503/,
    );

    response = () => jsonResponse({});
    await assert.rejects(
      getMetadataIamToken(),
      /Metadata response does not contain access_token/,
    );

    response = () => jsonResponse({ access_token: "token-1", expires_in: 3600 });
    assert.equal(await getMetadataIamToken(), "token-1");
    assert.equal(await getMetadataIamToken(), "token-1");

    assert.equal(calls, 3);
  });
});
