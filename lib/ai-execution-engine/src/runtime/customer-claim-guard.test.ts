import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { reconcileUnverifiedCustomerClaims } from "./customer-claim-guard.js";

describe("customer claim guard", () => {
  it("leaves an ordinary mention of quotes unchanged", () => {
    const result = reconcileUnverifiedCustomerClaims(
      "I can prepare a quote draft if you want one.",
      [],
    );
    assert.equal(result.adjusted, false);
    assert.match(result.text, /quote draft/);
  });

  it("removes a sent-quote claim when delivery state is not sent", () => {
    const result = reconcileUnverifiedCustomerClaims("I've sent the quote to your email.", [
      {
        toolKey: "request_send_quote",
        status: "completed",
        output: { success: true, sent: false, deliveryState: "pending_human_approval" },
      },
    ]);
    assert.equal(result.adjusted, true);
    assert.match(result.text, /could not confirm that a quote was sent/);
    assert.doesNotMatch(result.text, /I've sent the quote/);
  });

  it("keeps a booking confirmation when the demo tool persisted a booking and handoff", () => {
    const text = "Your demo is confirmed. A human representative will continue with you.";
    const result = reconcileUnverifiedCustomerClaims(text, [
      {
        toolKey: "create_demo_booking",
        status: "completed",
        output: { success: true, bookingId: "booking-1", handoffSucceeded: true },
      },
    ]);
    assert.equal(result.adjusted, false);
    assert.equal(result.text, text);
  });

  it("rejects a payment claim and a purchase claim when neither is persisted", () => {
    const result = reconcileUnverifiedCustomerClaims(
      "Your payment was received. The purchase is complete.",
      [],
    );
    assert.equal(result.adjusted, true);
    assert.match(result.text, /could not confirm that a payment was received/);
    assert.match(result.text, /could not confirm that a purchase was completed/);
  });

  it("keeps a negated sentence that mentions a quote was not sent", () => {
    const text = "لم يتم إرسال عرض السعر.";
    const result = reconcileUnverifiedCustomerClaims(text, []);
    assert.equal(result.adjusted, false);
    assert.equal(result.text, text);
  });

  it("hides internal not_listed wording and keeps an ordinary missing-feature sentence", () => {
    const leaked = reconcileUnverifiedCustomerClaims("Price: Not listed. The status was not_listed.", []);
    assert.equal(leaked.adjusted, true);
    assert.match(leaked.text, /price is not confirmed/i);
    assert.doesNotMatch(leaked.text, /not_listed|Not listed/i);
    const kept = reconcileUnverifiedCustomerClaims("Noise cancelling is not listed for Aurora Buds.", []);
    assert.equal(kept.text, "Noise cancelling is not listed for Aurora Buds.");
  });

  it("rejects restaurant pickup, branch, cart, and payment claims without a successful tool", () => {
    const pickup = reconcileUnverifiedCustomerClaims(
      "تمام، هنوفر لك خدمة الاستلام (Pickup) من فرع القاهرة.",
      [],
    );
    assert.equal(pickup.adjusted, true);
    assert.match(pickup.text, /could not confirm that pickup or delivery was set/);

    const cart = reconcileUnverifiedCustomerClaims("تم إضافة 2 Validation Burger للسلة.", []);
    assert.equal(cart.adjusted, true);
    assert.match(cart.text, /could not confirm that the cart was updated/);

    const payment = reconcileUnverifiedCustomerClaims("طريقة الدفع: كاش.", []);
    assert.equal(payment.adjusted, true);
    assert.match(payment.text, /could not confirm that a payment method was selected/);
  });

  it("keeps available payment methods phrased as information", () => {
    const result = reconcileUnverifiedCustomerClaims(
      "التوصيل والاستلام متاحين، والدفع كاش أو أونلاين.",
      [],
    );
    assert.equal(result.adjusted, false);
    assert.match(result.text, /الدفع كاش أو أونلاين/);
  });

  it("keeps restaurant mutation claims after the matching tool succeeds", () => {
    const pickup = reconcileUnverifiedCustomerClaims(
      "تم إعداد الطلب للاستلام (Pickup) من فرع القاهرة.",
      [{
        toolKey: "restaurant_set_fulfillment",
        status: "succeeded",
        output: { success: true, branchAssigned: true, currency: "EGP" },
      }],
    );
    assert.equal(pickup.adjusted, false);

    const cart = reconcileUnverifiedCustomerClaims("تم إضافة 2 Validation Burger للسلة.", [{
      toolKey: "restaurant_cart_add_item",
      status: "succeeded",
      output: { success: true, cart: { currency: "EGP" } },
    }]);
    assert.equal(cart.adjusted, false);

    const payment = reconcileUnverifiedCustomerClaims("طريقة الدفع: كاش.", [{
      toolKey: "restaurant_present_order_summary",
      status: "succeeded",
      output: { success: true, paymentMethod: "cash", currency: "EGP" },
    }]);
    assert.equal(payment.adjusted, false);
  });

  it("rewrites a mismatched menu currency to the tool currency", () => {
    const result = reconcileUnverifiedCustomerClaims(
      "Validation Burger سعره 50 ريال سعودي / SAR.",
      [{
        toolKey: "restaurant_browse_menu",
        status: "succeeded",
        output: { success: true, currency: "EGP", items: [{ name: "Validation Burger", price: 50, currency: "EGP" }] },
      }],
    );
    assert.equal(result.adjusted, true);
    assert.match(result.text, /EGP|جنيه مصري/);
    assert.doesNotMatch(result.text, /SAR|ريال/);
  });
});
