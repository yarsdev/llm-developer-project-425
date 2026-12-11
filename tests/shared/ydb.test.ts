import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Types, TypedValues } from "ydb-sdk";
import { toOptionalUtf8 } from "../../src/shared/ydb";

describe("toOptionalUtf8", () => {
  it("encodes null as an optional Utf8 NULL", () => {
    assert.deepEqual(toOptionalUtf8(null), TypedValues.optionalNull(Types.UTF8));
  });

  it("encodes strings as optional Utf8 values", () => {
    assert.deepEqual(
      toOptionalUtf8("model-name"),
      TypedValues.optional(TypedValues.utf8("model-name")),
    );
  });
});
