import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renewalChargeAmount } from "./renewal-package-price";

describe("renewalChargeAmount", () => {
  it("uses the new package catalog price when the upgrade amount is blank", () => {
    assert.equal(
      renewalChargeAmount({
        planChanged: true,
        requiresAgreedAmount: false,
        quotePayable: 99,
        enteredAmount: "",
      }),
      99,
    );
  });

  it("uses a newly entered agreed price for a different package", () => {
    assert.equal(
      renewalChargeAmount({
        planChanged: true,
        requiresAgreedAmount: false,
        quotePayable: 99,
        enteredAmount: "120",
      }),
      120,
    );
  });

  it("keeps the current package payable when the package does not change", () => {
    assert.equal(
      renewalChargeAmount({
        planChanged: false,
        requiresAgreedAmount: false,
        quotePayable: 20,
        enteredAmount: "99",
      }),
      20,
    );
  });
});
