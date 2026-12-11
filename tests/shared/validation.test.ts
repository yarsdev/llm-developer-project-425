import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ValidationError } from "../../src/shared/errors";
import { requireString } from "../../src/shared/validation";

describe("requireString", () => {
  it("returns trimmed non-empty strings", () => {
    assert.equal(requireString("  hello  ", "field"), "hello");
  });

  it("rejects non-string values", () => {
    for (const value of [undefined, null, 42, {}, []]) {
      assert.throws(
        () => requireString(value, "field"),
        (error: unknown) => {
          assert.ok(error instanceof ValidationError);
          assert.equal(error.name, "ValidationError");
          assert.match(error.message, /Field "field" is required/);
          return true;
        },
      );
    }
  });

  it("rejects empty and whitespace-only strings", () => {
    for (const value of ["", "   "]) {
      assert.throws(() => requireString(value, "field"), ValidationError);
    }
  });
});
