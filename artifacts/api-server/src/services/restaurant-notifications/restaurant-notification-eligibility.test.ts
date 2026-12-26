import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  restaurantCustomerNotificationEventEnabled,
  restaurantCustomerNotificationsEligible,
  restaurantDriverNotificationEventEnabled,
} from "./restaurant-notification-eligibility.js";

const NEW_COMPANY_EVENTS = {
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
};

describe("restaurant notification eligibility", () => {
  it("keeps missing customer keys on and explicit false off", () => {
    assert.equal(restaurantCustomerNotificationEventEnabled({}, "order_ready"), true);
    assert.equal(restaurantCustomerNotificationEventEnabled({ events: {} }, "order_ready"), true);
    assert.equal(restaurantCustomerNotificationEventEnabled({ events: { order_ready: false } }, "order_ready"), false);
    assert.equal(restaurantCustomerNotificationEventEnabled({ events: { order_ready: true } }, "order_ready"), true);
  });

  it("treats a present non-true customer value as disabled", () => {
    assert.equal(restaurantCustomerNotificationEventEnabled({ events: { order_ready: "false" } }, "order_ready"), false);
    assert.equal(restaurantCustomerNotificationEventEnabled({ events: { order_ready: 0 } }, "order_ready"), false);
    assert.equal(restaurantCustomerNotificationEventEnabled({}, "payment_refunded"), false);
    assert.equal(restaurantCustomerNotificationEventEnabled({ events: { payment_refunded: true } }, "payment_refunded"), true);
    assert.equal(restaurantCustomerNotificationEventEnabled({}, "delivery_returned"), false);
    assert.equal(restaurantCustomerNotificationEventEnabled({}, "payment_partially_refunded"), false);
    assert.equal(restaurantCustomerNotificationEventEnabled({ events: { payment_partially_refunded: true } }, "payment_partially_refunded"), true);
    assert.equal(restaurantCustomerNotificationEventEnabled({ events: { delivery_returned: false } }, "delivery_returned"), false);
  });

  it("keeps new-company customer events off even when the master switch is on", () => {
    for (const eventKey of Object.keys(NEW_COMPANY_EVENTS)) {
      assert.equal(
        restaurantCustomerNotificationsEligible(true, { events: NEW_COMPANY_EVENTS }, eventKey),
        false,
      );
    }
  });

  it("does not let the master switch override event preferences", () => {
    assert.equal(restaurantCustomerNotificationsEligible(false, {}, "order_confirmed"), false);
    assert.equal(restaurantCustomerNotificationsEligible(false, { events: { order_confirmed: true } }, "order_confirmed"), false);
    assert.equal(restaurantCustomerNotificationsEligible(true, {}, "order_confirmed"), true);
    assert.equal(restaurantCustomerNotificationsEligible(true, { events: { order_confirmed: false } }, "order_confirmed"), false);
    assert.equal(restaurantCustomerNotificationsEligible(true, { events: { order_confirmed: true } }, "order_confirmed"), true);
  });

  it("keeps existing-company missing keys eligible only when the master switch is on", () => {
    assert.equal(restaurantCustomerNotificationsEligible(true, {}, "payment_confirmed"), true);
    assert.equal(restaurantCustomerNotificationsEligible(true, { events: { order_ready: false } }, "payment_confirmed"), true);
    assert.equal(restaurantCustomerNotificationsEligible(true, { events: { order_ready: false } }, "order_ready"), false);
  });

  it("keeps driver events off unless explicitly enabled and independent of customer events", () => {
    assert.equal(restaurantDriverNotificationEventEnabled({}, "driver_assigned"), false);
    assert.equal(restaurantDriverNotificationEventEnabled({ driver_assigned: { enabled: false } }, "driver_assigned"), false);
    assert.equal(restaurantDriverNotificationEventEnabled({ driver_assigned: { enabled: true } }, "driver_assigned"), true);
    assert.equal(restaurantDriverNotificationEventEnabled({ driver_assigned: { enabled: true } }, "delivery_completed"), false);
    assert.equal(
      restaurantCustomerNotificationsEligible(true, { events: { order_confirmed: true } }, "order_confirmed"),
      true,
    );
    assert.equal(restaurantDriverNotificationEventEnabled({}, "driver_assigned"), false);
  });
});
