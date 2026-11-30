import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ValidationError, isConfirmedProviderRejection } from "./errors.js";

describe("isConfirmedProviderRejection", () => {
  it("accepts ValidationError instances with metaErrorCode", () => {
    assert.equal(
      isConfirmedProviderRejection(new ValidationError("denied", { metaErrorCode: 131005 })),
      true,
    );
  });

  it("accepts duck-typed ValidationError copies from other bundles", () => {
    const foreign = Object.assign(new Error("(#131005) Access denied"), {
      name: "ValidationError",
      metaErrorCode: 131005,
    });
    assert.equal(isConfirmedProviderRejection(foreign), true);
  });

  it("rejects plain errors without metaErrorCode", () => {
    assert.equal(isConfirmedProviderRejection(new Error("timeout")), false);
    assert.equal(isConfirmedProviderRejection(new ValidationError("missing fields")), false);
  });
});
