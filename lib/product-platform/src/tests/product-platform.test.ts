import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { GENERIC_PRODUCT_TYPES, PRODUCT_PERMISSIONS, PRODUCT_TYPES } from "../constants.js";
import { createSupabaseProductRepository } from "../repositories/supabase-product-repositories.js";
import { computeLineAmounts, computeMarginPercent, resolveEffectivePrice } from "../types.js";

describe("product-platform foundation", () => {
  it("exposes permissions and product types", () => {
    assert.equal(PRODUCT_PERMISSIONS.pricing, "products.pricing");
    assert.deepEqual(
      [...PRODUCT_TYPES],
      ["product", "service", "subscription", "bundle", "addon", "real_estate", "restaurant_menu"],
    );
    assert.equal((GENERIC_PRODUCT_TYPES as readonly string[]).includes("restaurant_menu"), false);
  });

  it("keeps restaurant menu rows out of generic catalog lists", async () => {
    const calls: unknown[][] = [];
    const query: Record<string, unknown> = {
      then: (resolve: (value: unknown) => unknown) => resolve({ data: [], error: null, count: 0 }),
    };
    for (const method of ["select", "eq", "neq", "is", "or", "order", "range"]) {
      query[method] = (...args: unknown[]) => {
        calls.push([method, ...args]);
        return query;
      };
    }
    const repository = createSupabaseProductRepository({ from: () => query } as unknown as SupabaseClient);
    const excluded = ["neq", "product_type", "restaurant_menu"];
    const has = (expected: unknown[]) => calls.some((call) => JSON.stringify(call) === JSON.stringify(expected));

    await repository.listProducts({ companyId: "c", limit: 10, offset: 0 });
    assert.equal(has(excluded), true);

    calls.length = 0;
    await repository.listProducts({ companyId: "c", limit: 10, offset: 0, productType: "restaurant_menu" });
    assert.equal(has(excluded), false);
    assert.equal(has(["eq", "product_type", "restaurant_menu"]), true);

    calls.length = 0;
    await repository.listCategories("c");
    assert.equal(
      has(["or", "metadata->>restaurant_menu.is.null,metadata->>restaurant_menu.neq.true"]),
      true,
    );
  });

  it("computes line amounts with discount and tax", () => {
    const amounts = computeLineAmounts({
      quantity: 2,
      unitPrice: 100,
      discountPercent: 10,
      taxPercent: 15,
    });
    assert.equal(amounts.subtotal, 180);
    assert.equal(amounts.taxAmount, 27);
    assert.equal(amounts.total, 207);
  });

  it("computes margin", () => {
    assert.equal(computeMarginPercent(100, 40), 60);
    assert.equal(computeMarginPercent(100, null), null);
  });

  it("resolves regional price over global", () => {
    const priced = resolveEffectivePrice({
      basePrice: 100,
      currency: "USD",
      country: "SA",
      regionalPrices: [
        {
          id: "1",
          companyId: "c",
          productId: "p",
          country: "SA",
          market: null,
          region: null,
          localPrice: 375,
          currencyOverride: "SAR",
          isActive: true,
          createdAt: "",
          updatedAt: "",
        },
      ],
    });
    assert.equal(priced.source, "regional");
    assert.equal(priced.unitPrice, 375);
    assert.equal(priced.currency, "SAR");
  });
});
