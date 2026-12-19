import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeEmployeeEmail, validateEmployeeEmail } from "./employee-email.ts";

describe("employee email", () => {
  it("normalizes and accepts a usable address", () => {
    assert.equal(normalizeEmployeeEmail("  Name@Example.COM "), "name@example.com");
    assert.equal(validateEmployeeEmail("name@example.com"), "ok");
  });

  it("rejects a missing or malformed address", () => {
    assert.equal(validateEmployeeEmail("  "), "email_required");
    assert.equal(validateEmployeeEmail("not-an-email"), "invalid_email");
  });
});
