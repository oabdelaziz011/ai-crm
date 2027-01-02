// Run: pnpm exec tsx --tsconfig tsconfig.test.json src/components/quotes/quote-offer-pricing.test.tsx
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import "@/i18n";
import { OfferPriceText } from "@/components/products/product-offer-fields";
import {
  catalogCustomerOriginalPrice,
  catalogCustomerUnitPrice,
  catalogOfferDiscountPercent,
} from "@workspace/product-platform";

const offered = {
  basePrice: 300,
  offerEnabled: true,
  offerOriginalPrice: 300,
  offerPrice: 240,
  currency: "EGP",
};

const regular = {
  basePrice: 300,
  offerEnabled: false,
  offerOriginalPrice: null,
  offerPrice: null,
  currency: "EGP",
};

function money(amount: number, currency: string) {
  return `${amount.toFixed(2)} ${currency}`;
}

describe("quote product picker offer pricing", () => {
  it("shows offer price, original price, and discount without creating a quote", () => {
    const price = catalogCustomerUnitPrice(offered);
    const original = catalogCustomerOriginalPrice(offered);
    const percent = catalogOfferDiscountPercent(offered);
    assert.equal(price, 240);
    assert.equal(original, 300);
    assert.equal(percent, 20);
    const html = renderToStaticMarkup(
      createElement(OfferPriceText, {
        price,
        originalPrice: original,
        offerEnabled: offered.offerEnabled,
        format: (amount: number) => money(amount, offered.currency),
      }),
    );
    assert.match(html, /Offer/);
    assert.match(html, /line-through/);
    assert.match(html, /300\.00 EGP/);
    assert.match(html, /240\.00 EGP/);
    assert.match(html, /20%/);
  });

  it("keeps the selected catalog price after the same offer fields are read again", () => {
    assert.equal(catalogCustomerUnitPrice(offered), catalogCustomerUnitPrice({ ...offered }));
    assert.equal(catalogCustomerUnitPrice(regular), 300);
    const html = renderToStaticMarkup(
      createElement(OfferPriceText, {
        price: catalogCustomerUnitPrice(regular),
        originalPrice: catalogCustomerOriginalPrice(regular),
        offerEnabled: regular.offerEnabled,
        format: (amount: number) => money(amount, regular.currency),
      }),
    );
    assert.doesNotMatch(html, />Offer</);
    assert.match(html, /300\.00 EGP/);
  });
});
