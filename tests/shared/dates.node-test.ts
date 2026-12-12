import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toIsoString } from "../../src/shared/dates";

describe("toIsoString", () => {
  it("converts Date instances", () => {
    assert.equal(
      toIsoString(new Date("2026-01-02T03:04:05.000Z")),
      "2026-01-02T03:04:05.000Z",
    );
  });

  it("converts epoch milliseconds", () => {
    assert.equal(toIsoString(0), "1970-01-01T00:00:00.000Z");
  });

  it("converts parseable date strings", () => {
    assert.equal(
      toIsoString("2026-01-02T03:04:05Z"),
      "2026-01-02T03:04:05.000Z",
    );
  });

  it("returns unparseable values unchanged", () => {
    assert.equal(toIsoString("not-a-date"), "not-a-date");
  });
});
