import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ConfigError } from "../../src/shared/errors";
import { requireEnv } from "../../src/shared/env";

const NAME = "SHARED_TEST_REQUIRE_ENV";

describe("requireEnv", () => {
  beforeEach(() => {
    delete process.env[NAME];
  });

  afterEach(() => {
    delete process.env[NAME];
  });

  it("returns trimmed values", () => {
    process.env[NAME] = "  value  ";
    assert.equal(requireEnv(NAME), "value");
  });

  it("throws ConfigError when the variable is missing", () => {
    assert.throws(
      () => requireEnv(NAME),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.equal(error.name, "ConfigError");
        assert.match(error.message, /is required/);
        return true;
      },
    );
  });

  it("throws ConfigError for blank values", () => {
    process.env[NAME] = "   ";
    assert.throws(() => requireEnv(NAME), ConfigError);
  });

  it("reads from an explicit source object", () => {
    assert.equal(
      requireEnv(NAME, { [NAME]: "  from-source  " } as NodeJS.ProcessEnv),
      "from-source",
    );
    assert.throws(
      () => requireEnv(NAME, {} as NodeJS.ProcessEnv),
      ConfigError,
    );
  });
});
