import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyRestaurantTemplateSendStatus,
  restaurantTemplateStatusForLanguage,
} from "./restaurant-notification-template-status.js";
import { customerTemplatePurpose } from "../restaurant-order-notifications/restaurant-order-notification-worker.js";

describe("restaurant notification template status", () => {
  it("sends only approved templates and retries pending states", () => {
    assert.deepEqual(classifyRestaurantTemplateSendStatus("APPROVED"), { send: true, reason: null, retry: false });
    assert.equal(classifyRestaurantTemplateSendStatus("PENDING").retry, true);
    assert.equal(classifyRestaurantTemplateSendStatus("IN_APPEAL").reason, "template_pending");
    assert.equal(classifyRestaurantTemplateSendStatus("REJECTED").reason, "template_rejected");
    assert.equal(classifyRestaurantTemplateSendStatus("PAUSED").retry, false);
    assert.equal(classifyRestaurantTemplateSendStatus("DISABLED").reason, "template_disabled");
  });

  it("does not inherit approval from another language", () => {
    const status = restaurantTemplateStatusForLanguage(
      [
        { purposeKey: "restaurant_customer_payment_refunded", languageCode: "en_US", metaStatus: "APPROVED" },
        { purposeKey: "restaurant_customer_payment_refunded", languageCode: "ar", metaStatus: "PENDING" },
      ],
      "restaurant_customer_payment_refunded",
      "ar",
    );
    assert.equal(status, "PENDING");
  });

  it("maps refund and return events and leaves unknown events unmapped", () => {
    assert.equal(customerTemplatePurpose("payment_refunded", null), "restaurant_customer_payment_refunded");
    assert.equal(customerTemplatePurpose("payment_partially_refunded", null), "restaurant_customer_payment_partially_refunded");
    assert.equal(customerTemplatePurpose("delivery_returned:abc", null), "restaurant_customer_delivery_returned");
    assert.equal(customerTemplatePurpose("not_a_real_event", null), null);
    assert.equal(customerTemplatePurpose("order_ready", "invented_unmapped_template"), null);
  });
});
