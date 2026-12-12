import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { maskPii } from "../../src/shared/pii";

describe("maskPii", () => {
  it("masks email addresses", () => {
    assert.equal(
      maskPii("Пишите на user.name+tag@example.com"),
      "Пишите на [email]",
    );
  });

  it("masks card-like numbers", () => {
    assert.equal(maskPii("Карта 4111 1111 1111 1111"), "Карта [card]");
  });

  it("masks phone numbers", () => {
    assert.equal(maskPii("Телефон +7 999 123-45-67"), "Телефон [phone]");
  });

  it("keeps text without PII unchanged", () => {
    assert.equal(maskPii("Принтер не печатает"), "Принтер не печатает");
  });
});
