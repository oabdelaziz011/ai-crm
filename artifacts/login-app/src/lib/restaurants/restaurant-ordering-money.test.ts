import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  RESTAURANT_CART_DEFAULT_TTL_MINUTES,
  addRestaurantMoney,
  multiplyRestaurantMoney,
  priceRestaurantCart,
  resolveRestaurantCartTtlMinutes,
  restaurantMoneyFromMinor,
  restaurantMoneyToMinor,
  restaurantPriceChanged,
} from "./restaurant-ordering-money.ts";

describe("restaurant ordering money", () => {
  it("keeps cents exact for decimal strings and integer math", () => {
    assert.equal(restaurantMoneyToMinor("10.10"), 1010);
    assert.equal(restaurantMoneyToMinor("10.1"), 1010);
    assert.equal(restaurantMoneyToMinor("0.01"), 1);
    assert.equal(restaurantMoneyToMinor("19.99"), 1999);
    assert.equal(restaurantMoneyToMinor(19.99), 1999);
    assert.equal(restaurantMoneyFromMinor(1999), "19.99");
    assert.equal(restaurantMoneyFromMinor(10), "0.10");
    assert.equal(restaurantMoneyToMinor("-1.25"), -125);
    assert.equal(restaurantMoneyFromMinor(-125), "-1.25");
    assert.equal(restaurantMoneyToMinor(""), null);
    assert.equal(restaurantMoneyToMinor("10.999"), null);
    assert.equal(restaurantMoneyToMinor("abc"), null);
    assert.equal(addRestaurantMoney(1010, 200, 1), 1211);
    assert.equal(multiplyRestaurantMoney(1999, 3), 5997);
    assert.equal(multiplyRestaurantMoney(1999, -1), 0);
  });

  it("adds exclusive tax on subtotal plus delivery", () => {
    const priced = priceRestaurantCart({
      lines: [
        { basePriceMinor: 1000, variantDeltaMinor: 50, modifierMinors: [25, 25], quantity: 2 },
      ],
      deliveryFeeMinor: 300,
      taxMode: "exclusive",
      taxPercent: 10,
    });
    assert.equal(priced.lines[0]?.unitMinor, 1100);
    assert.equal(priced.lines[0]?.lineSubtotalMinor, 2200);
    assert.equal(priced.subtotalMinor, 2200);
    assert.equal(priced.deliveryFeeMinor, 300);
    assert.equal(priced.taxMinor, 250);
    assert.equal(priced.totalMinor, 2750);
    assert.equal(priced.taxMode, "exclusive");
    assert.equal(priced.currencyConsistent, true);
  });

  it("keeps inclusive tax informational and adds delivery outside the gross", () => {
    const priced = priceRestaurantCart({
      lines: [{ basePriceMinor: 1100, quantity: 1 }],
      deliveryFeeMinor: 200,
      taxMode: "inclusive",
      taxPercent: 10,
    });
    assert.equal(priced.taxMinor, 100);
    assert.equal(priced.totalMinor, 1300);
    assert.equal(priced.taxMode, "inclusive");

    const odd = priceRestaurantCart({
      lines: [{ basePriceMinor: 1000, quantity: 1 }],
      deliveryFeeMinor: 0,
      taxMode: "inclusive",
      taxPercent: 10,
    });
    assert.equal(odd.taxMinor, 91);
    assert.equal(odd.totalMinor, 1000);
  });

  it("adds no tax when the mode is null, even if a percent is present", () => {
    const priced = priceRestaurantCart({
      lines: [{ basePriceMinor: 500, quantity: 2 }],
      deliveryFeeMinor: 100,
      taxMode: null,
      taxPercent: 14,
    });
    assert.equal(priced.taxMinor, 0);
    assert.equal(priced.subtotalMinor, 1000);
    assert.equal(priced.deliveryFeeMinor, 100);
    assert.equal(priced.totalMinor, 1100);
    assert.equal(priced.taxMode, null);
    assert.equal(priced.taxPercent, 14);
  });

  it("drops a negative delivery fee and skips a zero tax percent", () => {
    const priced = priceRestaurantCart({
      lines: [{ basePriceMinor: 400, quantity: 1 }],
      deliveryFeeMinor: -50,
      taxMode: "exclusive",
      taxPercent: 0,
    });
    assert.equal(priced.deliveryFeeMinor, 0);
    assert.equal(priced.taxMinor, 0);
    assert.equal(priced.totalMinor, 400);
  });

  it("detects a changed price and defaults a missing cart TTL to 60 minutes", () => {
    assert.equal(restaurantPriceChanged(1000, 1000), false);
    assert.equal(restaurantPriceChanged(1000, 1100), true);
    assert.equal(restaurantPriceChanged(1000.9, 1000.1), false);
    assert.equal(RESTAURANT_CART_DEFAULT_TTL_MINUTES, 60);
    assert.equal(resolveRestaurantCartTtlMinutes(null), 60);
    assert.equal(resolveRestaurantCartTtlMinutes(undefined), 60);
    assert.equal(resolveRestaurantCartTtlMinutes(0), 60);
    assert.equal(resolveRestaurantCartTtlMinutes(-5), 60);
    assert.equal(resolveRestaurantCartTtlMinutes(15.5), 60);
    assert.equal(resolveRestaurantCartTtlMinutes(45), 45);
    assert.equal(resolveRestaurantCartTtlMinutes(60), 60);
    assert.equal(resolveRestaurantCartTtlMinutes(90), 60);
  });
});
