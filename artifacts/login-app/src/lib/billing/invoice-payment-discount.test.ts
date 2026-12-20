import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveInvoicePaymentDiscount } from "./invoice-payment-discount.ts";

describe("resolveInvoicePaymentDiscount", () => {
  it("applies an amount discount", () => {
    const result = resolveInvoicePaymentDiscount(100, { kind: "amount", value: "15" });
    assert.equal(result.discountAmount, 15);
    assert.equal(result.netAmount, 85);
    assert.equal(result.error, null);
  });

  it("applies a percent discount", () => {
    const result = resolveInvoicePaymentDiscount(200, { kind: "percent", value: "10" });
    assert.equal(result.discountAmount, 20);
    assert.equal(result.netAmount, 180);
    assert.equal(result.discountPercent, 10);
  });

  it("rejects a discount larger than the amount due", () => {
    const result = resolveInvoicePaymentDiscount(50, { kind: "amount", value: "60" });
    assert.equal(result.error, "exceeds");
  });
});
