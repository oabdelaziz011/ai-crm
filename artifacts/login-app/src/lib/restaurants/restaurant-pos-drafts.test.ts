import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  configuredPosDiscountAmount,
  posDraftItemDisplay,
  priceLocalPosCart,
  readPosMenuRefs,
  remapPosSavedItems,
  type PosFeeSettings,
} from "./restaurant-pos-drafts.ts";

const menu = [{
  id: "live-burger",
  name: "Validation Burger",
  basePrice: 50,
  currency: "SAR",
  imageUrls: ["https://example.test/burger.png"],
  variants: [{ options: [{ id: "live-regular", name: "Regular", price: 0 }] }],
  modifiers: [],
}];

describe("POS draft menu refs", () => {
  it("maps archived cart ids onto the current published item name", () => {
    const refs = readPosMenuRefs({
      products: [{ from: "old-burger", id: "live-burger", name: "Validation Burger", imageUrl: "https://example.test/burger.png" }],
      variants: [{ from: "old-regular", id: "live-regular", name: "Regular" }],
      modifiers: [],
    });
    const items = remapPosSavedItems([{
      productId: "old-burger",
      quantity: 1,
      variantId: "old-regular",
      modifierIds: [],
    }], menu, refs);
    assert.equal(items[0]?.productId, "live-burger");
    assert.equal(items[0]?.variantId, "live-regular");
    assert.equal(posDraftItemDisplay({
      productId: "old-burger",
      quantity: 1,
      variantId: "old-regular",
      modifierIds: [],
    }, menu, refs).name, "Validation Burger");
  });
});

const fees = (patch: Partial<PosFeeSettings> = {}): PosFeeSettings => ({
  currency: "SAR",
  taxEnabled: false,
  taxMode: null,
  taxPercent: 0,
  serviceEnabled: false,
  servicePercent: 0,
  discountEnabled: true,
  discountType: "percent",
  discountValue: 10,
  discountPosEnabled: true,
  ...patch,
});

describe("configured POS discount", () => {
  it("applies the saved percent only after the cashier adds it", () => {
    assert.equal(configuredPosDiscountAmount(50, fees(), false), 0);
    assert.equal(configuredPosDiscountAmount(50, fees(), true), 5);
    assert.equal(configuredPosDiscountAmount(50, fees({ discountType: "amount", discountValue: 8 }), true), 8);
    assert.equal(configuredPosDiscountAmount(50, fees({ discountPosEnabled: false }), true), 0);
    const priced = priceLocalPosCart([{
      productId: "live-burger",
      quantity: 1,
      variantId: "live-regular",
      modifierIds: [],
    }], menu, true, null, "takeaway", fees());
    assert.equal(priced?.discount_amount, 5);
    assert.equal(priced?.total, 45);
  });
});
