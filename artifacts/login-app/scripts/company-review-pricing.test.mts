import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveReviewPricingDecision } from "../src/lib/companies/company-review-pricing.ts";

describe("company review pricing", () => {
  it("keeps the package list price when the reviewer does not change it", () => {
    assert.deepEqual(
      resolveReviewPricingDecision({
        path: "package",
        billingCycle: "yearly",
        listAmount: 1200,
        agreedPrice: 1200,
      }),
      {
        pricingSource: "list",
        customPriceMonthly: null,
        customPriceYearly: null,
        payableAmount: 1200,
      },
    );
  });

  it("stores an edited package price as the company checkout price", () => {
    assert.deepEqual(
      resolveReviewPricingDecision({
        path: "package",
        billingCycle: "monthly",
        listAmount: 200,
        agreedPrice: 150,
      }),
      {
        pricingSource: "custom",
        customPriceMonthly: 150,
        customPriceYearly: null,
        payableAmount: 150,
      },
    );
  });

  it("requires the customized package price for the selected cycle", () => {
    assert.deepEqual(
      resolveReviewPricingDecision({
        path: "custom",
        billingCycle: "yearly",
        listAmount: 1200,
        agreedPrice: 900,
      }),
      {
        pricingSource: "custom",
        customPriceMonthly: null,
        customPriceYearly: 900,
        payableAmount: 900,
      },
    );
  });
});
