import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { restaurantPaymentLinkText } from "./webhook-restaurant-order-ports.js";

describe("restaurant WhatsApp payment link message", () => {
  it("includes the order number, amount, currency, and HTTPS checkout URL", () => {
    const text = restaurantPaymentLinkText({
      language: "en",
      orderNumber: "R-1001",
      amount: 125,
      currency: "SAR",
      checkoutUrl: "https://accept.paymob.com/api/acceptance/iframes/1?payment_token=abc",
    });
    assert.match(text, /Your order has been created successfully/);
    assert.match(text, /Order: R-1001/);
    assert.match(text, /Amount: 125\.00 SAR/);
    assert.match(text, /https:\/\/accept\.paymob\.com/);
    assert.match(text, /confirmed once payment is successfully verified/);
    assert.doesNotMatch(text, /api[_-]?key|hmac|secret/i);
  });
});
