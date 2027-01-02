// Run: pnpm exec tsx --tsconfig tsconfig.test.json src/pages/dashboard/restaurants/restaurant-pos-item-card.test.tsx
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import "@/i18n";
import { RestaurantPosItemCard, posSellingPrice, type PosCardItem } from "./restaurant-pos-item-card";

const offerItem: PosCardItem = {
  id: "burger",
  name: "Validation Burger",
  description: "Fixture only",
  basePrice: 40,
  originalPrice: 50,
  offerEnabled: true,
  currency: "SAR",
  imageUrls: [],
  variants: [{
    id: "sizes",
    name: "Sizes",
    minSelect: 1,
    maxSelect: 1,
    options: [
      { id: "regular", name: "Regular", price: 0 },
      { id: "large", name: "Large", price: 15 },
    ],
  }],
  modifiers: [{
    id: "extras",
    name: "Extras",
    minSelect: 0,
    maxSelect: 2,
    options: [{ id: "cheese", name: "Cheese", price: 10 }],
  }],
};

function render(item: PosCardItem, variantId = "regular") {
  return renderToStaticMarkup(
    createElement(RestaurantPosItemCard, {
      companyId: "fixture-company",
      category: "Burgers",
      item,
      variantId,
      modifierQty: {},
      quantity: 0,
      disabled: true,
      onVariant: () => undefined,
      onExtraQuantity: () => undefined,
      onIncrease: () => undefined,
      onDecrease: () => undefined,
    }),
  );
}

describe("restaurant POS offer card", () => {
  it("shows the offer badge, struck original price, offer price, and discount", () => {
    const html = render(offerItem);
    assert.match(html, /Offer/);
    assert.match(html, /line-through/);
    assert.match(html, /50\.00 SAR/);
    assert.match(html, /40\.00 SAR/);
    assert.match(html, /20%/);
  });

  it("keeps variant and add-on prices in the parent item currency", () => {
    const html = render(offerItem, "large");
    assert.equal(posSellingPrice(offerItem, "large"), 55);
    assert.match(html, /Large · 55\.00 SAR/);
    assert.match(html, /Cheese · 10\.00 SAR/);
    assert.doesNotMatch(html, /USD|EGP/);
  });

  it("leaves a regular item without an offer badge", () => {
    const html = render({ ...offerItem, offerEnabled: false, originalPrice: null, basePrice: 50 });
    assert.doesNotMatch(html, />Offer</);
    assert.match(html, /50\.00 SAR/);
  });
});
