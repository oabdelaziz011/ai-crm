import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertCurrencyMatch, readIsoCurrency, sameIsoCurrency } from "./module-currency.ts";

describe("module currency", () => {
  it("accepts only ISO codes and rejects a frontend mismatch", () => {
    assert.equal(readIsoCurrency(" egp "), "EGP");
    assert.equal(readIsoCurrency("US"), null);
    assert.equal(sameIsoCurrency("SAR", "sar"), true);
    assert.equal(assertCurrencyMatch("egp", "EGP"), "EGP");
    assert.throws(() => assertCurrencyMatch("SAR", "EGP"), /currency_mismatch/);
  });
});
