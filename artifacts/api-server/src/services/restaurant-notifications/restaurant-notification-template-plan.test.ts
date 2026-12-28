import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  RESTAURANT_TEMPLATE_LANGUAGE_CODES,
  requiredRestaurantNotificationPurposes,
  restaurantTemplateAlreadyTracked,
  restaurantTemplateIdempotencyKey,
  restaurantTemplateSubmissionEligible,
} from "./restaurant-notification-template-plan.js";

describe("restaurant notification template plan", () => {
  it("provisions only enabled customer event purposes and keeps missing keys enabled", () => {
    const purposes = requiredRestaurantNotificationPurposes({
      customerEnabled: true,
      driverEnabled: false,
      customerConfig: { events: { payment_failed: false, order_ready: false } },
    });
    assert.equal(purposes.includes("restaurant_order_receipt"), true);
    assert.equal(purposes.includes("restaurant_order_confirmation"), true);
    assert.equal(purposes.includes("restaurant_customer_payment_confirmed"), true);
    assert.equal(purposes.includes("restaurant_customer_pickup_ready"), false);
    assert.equal(purposes.includes("restaurant_driver_assigned"), false);
    assert.equal(purposes.includes("restaurant_customer_payment_refunded"), false);
  });

  it("provisions a refund purpose only when that event is explicitly enabled", () => {
    const purposes = requiredRestaurantNotificationPurposes({
      customerEnabled: true,
      driverEnabled: false,
      customerConfig: { events: { payment_refunded: true, order_confirmed: false, payment_confirmed: false, payment_failed: false, kitchen_preparing: false, order_ready: false, order_cancelled: false, driver_assigned: false, delivery_started: false, delivery_delivered: false, delivery_failed: false } },
    });
    assert.deepEqual(purposes, ["restaurant_customer_payment_refunded"]);
  });

  it("provisions only explicitly enabled driver events", () => {
    const purposes = requiredRestaurantNotificationPurposes({
      customerEnabled: false,
      driverEnabled: true,
      driverConfig: {
        driver_assigned: { enabled: true, purpose: "restaurant_driver_assigned" },
        delivery_completed: { enabled: false },
      },
    });
    assert.deepEqual(purposes, ["restaurant_driver_assigned", "restaurant_driver_assignment_cancelled"]);
  });

  it("does not provision new-company customer events when every stored event is false", () => {
    assert.deepEqual(requiredRestaurantNotificationPurposes({
      customerEnabled: true,
      driverEnabled: false,
      customerConfig: {
        events: {
          order_confirmed: false,
          payment_confirmed: false,
          payment_failed: false,
          kitchen_preparing: false,
          order_ready: false,
          order_cancelled: false,
          driver_assigned: false,
          delivery_started: false,
          delivery_delivered: false,
          delivery_failed: false,
        },
      },
    }), []);
  });

  it("does not provision anything when both categories are off", () => {
    assert.deepEqual(requiredRestaurantNotificationPurposes({
      customerEnabled: false,
      driverEnabled: false,
      customerConfig: {},
    }), []);
  });

  it("submits each required language independently and does not treat rejected as eligible", () => {
    assert.deepEqual([...RESTAURANT_TEMPLATE_LANGUAGE_CODES], ["en_US", "ar", "de"]);
    assert.equal(restaurantTemplateSubmissionEligible("REJECTED"), false);
    assert.equal(restaurantTemplateAlreadyTracked("IN_APPEAL"), true);
  });

  it("keeps approved and pending templates out of resubmission", () => {
    assert.equal(restaurantTemplateAlreadyTracked("APPROVED"), true);
    assert.equal(restaurantTemplateAlreadyTracked("PENDING"), true);
    assert.equal(restaurantTemplateSubmissionEligible("NOT_CREATED"), true);
    assert.equal(restaurantTemplateSubmissionEligible("REJECTED"), false);
    assert.equal(
      restaurantTemplateIdempotencyKey({
        companyId: "company-a",
        wabaId: "waba-1",
        purpose: "restaurant_order_confirmation",
        languageCode: "ar",
      }),
      "company-a:waba-1:restaurant_order_confirmation:ar",
    );
  });
});
