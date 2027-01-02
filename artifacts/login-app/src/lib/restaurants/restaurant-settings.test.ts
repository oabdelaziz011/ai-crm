import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  customerNotificationConfigForDisplay,
  customerNotificationEventEnabled,
  customerNotificationEventsForSave,
  customerNotificationTemplatesForSave,
  restaurantCustomerTemplateForEvent,
  driverNotificationEventEnabled,
  NEW_RESTAURANT_CUSTOMER_NOTIFICATION_CONFIG,
  RESTAURANT_CUSTOMER_NOTIFICATION_EVENTS,
  isRestaurantNotificationsLocation,
  metaNotificationTemplateActivatable,
  restaurantSettingsTabHref,
  isRestaurantContentLanguage,
  editableRestaurantHours,
  readRestaurantHours,
  restaurantHoursAreValid,
  restaurantBranchStepStatus,
  restaurantMenuWritingLanguage,
} from "./restaurant-settings.ts";
import { readFileSync } from "node:fs";

describe("restaurant settings phase 1", () => {
  it("accepts only ar, en, and de content languages", () => {
    assert.equal(isRestaurantContentLanguage("ar"), true);
    assert.equal(isRestaurantContentLanguage("en"), true);
    assert.equal(isRestaurantContentLanguage("de"), true);
    assert.equal(isRestaurantContentLanguage("fr"), false);
    assert.equal(isRestaurantContentLanguage(null), false);
  });

  it("keeps valid weekday hours and drops unknown days", () => {
    const hours = readRestaurantHours({
      monday: { closed: false, open: "09:00", close: "22:00" },
      holiday: { closed: false, open: "10:00", close: "12:00" },
      tuesday: { closed: true, open: "bad", close: "22:00" },
    });
    assert.deepEqual(hours.monday, { closed: false, open: "09:00", close: "22:00" });
    assert.equal(hours.holiday, undefined);
    assert.deepEqual(hours.tuesday, { closed: true, open: "", close: "22:00" });
  });

  it("fills editable times when the saved schedule is empty or incomplete", () => {
    const empty = editableRestaurantHours({});
    assert.deepEqual(empty.monday, { closed: false, open: "09:00", close: "22:00" });
    const stored = editableRestaurantHours({
      monday: { closed: false, open: "00:00", close: "23:59" },
      tuesday: { closed: true, open: "", close: "" },
    });
    assert.deepEqual(stored.monday, { closed: false, open: "00:00", close: "23:59" });
    assert.deepEqual(stored.tuesday, { closed: true, open: "09:00", close: "22:00" });
    assert.equal(stored.wednesday?.closed, true);
    assert.equal(stored.wednesday?.open, "09:00");
  });

  it("rejects open days without valid hours", () => {
    assert.equal(restaurantHoursAreValid({}), true);
    assert.equal(
      restaurantHoursAreValid({ monday: { closed: false, open: "09:00", close: "22:00" } }),
      true,
    );
    assert.equal(
      restaurantHoursAreValid({ monday: { closed: false, open: "", close: "22:00" } }),
      false,
    );
  });

  it("keeps missing customer events on and driver events off", () => {
    assert.equal(customerNotificationEventEnabled({}, "order_ready"), true);
    assert.equal(customerNotificationEventEnabled({ events: { order_ready: false } }, "order_ready"), false);
    assert.equal(driverNotificationEventEnabled({}, "driver_assigned"), false);
    assert.equal(driverNotificationEventEnabled({ driver_assigned: { enabled: true } }, "driver_assigned"), true);
    assert.equal(driverNotificationEventEnabled({ driver_assigned: { enabled: true } }, "delivery_trip_started"), false);
    assert.equal(driverNotificationEventEnabled({}, "delivery_completed"), false);
  });

  it("keeps new-company customer events off and existing missing keys on", () => {
    for (const eventKey of RESTAURANT_CUSTOMER_NOTIFICATION_EVENTS) {
      assert.equal(customerNotificationEventEnabled(NEW_RESTAURANT_CUSTOMER_NOTIFICATION_CONFIG, eventKey), false);
      const legacyMissingEnabled = eventKey !== "payment_refunded"
        && eventKey !== "payment_partially_refunded"
        && eventKey !== "delivery_returned";
      assert.equal(customerNotificationEventEnabled({}, eventKey), legacyMissingEnabled);
    }
    assert.deepEqual(
      customerNotificationConfigForDisplay(null).events,
      NEW_RESTAURANT_CUSTOMER_NOTIFICATION_CONFIG.events,
    );
    assert.deepEqual(customerNotificationConfigForDisplay({ customer_notification_config: {} }), {});
    assert.equal(
      customerNotificationEventEnabled(customerNotificationConfigForDisplay({ customer_notification_config: {} }), "order_ready"),
      true,
    );
  });

  it("does not let the master switch rewrite stored customer event preferences", () => {
    const storedNewCompany = NEW_RESTAURANT_CUSTOMER_NOTIFICATION_CONFIG;
    const displayed = Object.fromEntries(
      RESTAURANT_CUSTOMER_NOTIFICATION_EVENTS.map((eventKey) => [
        eventKey,
        customerNotificationEventEnabled(storedNewCompany, eventKey),
      ]),
    );
    assert.deepEqual(customerNotificationEventsForSave(storedNewCompany, displayed, displayed), storedNewCompany.events);
    assert.deepEqual(
      customerNotificationEventsForSave(
        storedNewCompany,
        { ...displayed, order_ready: true },
        displayed,
      ),
      { ...storedNewCompany.events, order_ready: true },
    );
  });

  it("keeps customer and driver notification switches independent", () => {
    assert.equal(customerNotificationEventEnabled({ events: { order_confirmed: true } }, "order_confirmed"), true);
    assert.equal(driverNotificationEventEnabled({ driver_assigned: { enabled: false } }, "driver_assigned"), false);
  });

  it("opens the notifications tab from the nested restaurant settings URL", () => {
    assert.equal(isRestaurantNotificationsLocation("/restaurant/notifications"), true);
    assert.equal(isRestaurantNotificationsLocation("/settings/restaurant/notifications"), true);
    assert.equal(isRestaurantNotificationsLocation("/restaurant"), false);
    assert.equal(restaurantSettingsTabHref("/restaurant", "notifications"), "/restaurant/notifications");
    assert.equal(restaurantSettingsTabHref("/restaurant/notifications", "activity"), "/restaurant");
  });

  it("replaces the old template for each status with the new template for that same status", () => {
    assert.equal(restaurantCustomerTemplateForEvent("order_confirmed", "restaurant_order_confirmation"), "restaurant_order_receipt");
    assert.equal(restaurantCustomerTemplateForEvent("kitchen_preparing", ""), "restaurant_order_preparing");
    assert.equal(restaurantCustomerTemplateForEvent("order_ready", "restaurant_customer_pickup_ready"), "restaurant_order_ready");
    assert.equal(restaurantCustomerTemplateForEvent("delivery_delivered", "restaurant_customer_delivery_update"), "restaurant_order_delivered");
    assert.equal(restaurantCustomerTemplateForEvent("payment_confirmed", ""), "restaurant_customer_payment_confirmed");
  });

  it("does not rewrite missing customer event keys on an unchanged save", () => {
    const stored = { events: { order_ready: false }, templates: { order_confirmed: "restaurant_order_confirmation" } };
    const displayed = { order_confirmed: true, order_ready: false, payment_confirmed: true };
    assert.deepEqual(
      customerNotificationEventsForSave(stored, displayed, displayed),
      { order_ready: false },
    );
    assert.deepEqual(
      customerNotificationEventsForSave(stored, { ...displayed, payment_confirmed: false }, displayed),
      { order_ready: false, payment_confirmed: false },
    );
    assert.deepEqual(
      customerNotificationTemplatesForSave(
        stored,
        { order_confirmed: "restaurant_order_confirmation", order_ready: "" },
        { order_confirmed: "restaurant_order_confirmation", order_ready: "" },
      ),
      { order_confirmed: "restaurant_order_confirmation" },
    );
  });

  it("activates Meta notification templates only when a company row is APPROVED", () => {
    assert.equal(metaNotificationTemplateActivatable([{ purpose_key: "restaurant_driver_assigned", meta_status: "PENDING" }], "restaurant_driver_assigned"), false);
    assert.equal(metaNotificationTemplateActivatable([{ purpose_key: "restaurant_driver_assigned", meta_status: "REJECTED" }], "restaurant_driver_assigned"), false);
    assert.equal(metaNotificationTemplateActivatable([{ purpose_key: "restaurant_driver_assigned", meta_status: "APPROVED" }], "restaurant_driver_assigned"), true);
  });

  it("uses the UI language for a new menu item when the restaurant language is unset", () => {
    assert.equal(restaurantMenuWritingLanguage(null, null, "ar"), "ar");
    assert.equal(restaurantMenuWritingLanguage(null, "de", "ar"), "de");
    assert.equal(restaurantMenuWritingLanguage("en", "ar", "ar"), "en");
  });

  it("marks incomplete branch setup steps instead of treating them as complete", () => {
    const incomplete = {
      name: "القاهره",
      country: "",
      city: "",
      address: "",
      hasLocation: false,
      currency: "",
      hoursValid: true,
      deliveryEnabled: false,
      driverCount: 0,
      zoneCount: 0,
      dispatchReady: true,
    };
    assert.equal(restaurantBranchStepStatus("details", incomplete), "review");
    assert.equal(restaurantBranchStepStatus("hours", incomplete), "complete");
    assert.equal(restaurantBranchStepStatus("drivers", incomplete), "complete");
    assert.equal(restaurantBranchStepStatus("review", incomplete), "review");
    assert.equal(restaurantBranchStepStatus("drivers", { ...incomplete, deliveryEnabled: true }), "review");
    assert.equal(restaurantBranchStepStatus("details", {
      ...incomplete,
      country: "EG",
      city: "Cairo",
      address: "16B",
      hasLocation: true,
      currency: "EGP",
    }), "complete");
    assert.equal(restaurantBranchStepStatus("details", {
      ...incomplete,
      country: "EG",
      city: "Cairo",
      address: "16B",
      hasLocation: true,
    }), "review");
  });

  it("translates refund and return notification labels", () => {
    for (const locale of ["ar", "en", "de"] as const) {
      const messages = JSON.parse(readFileSync(new URL(`../../locales/${locale}/common.json`, import.meta.url), "utf8")) as {
        restaurantSettings: { customerEvents: Record<string, string> };
        restaurantNotifications: { groups: Record<string, string>; customerEventHints: Record<string, string> };
      };
      for (const key of ["payment_partially_refunded", "payment_refunded", "delivery_returned"]) {
        assert.equal(typeof messages.restaurantSettings.customerEvents[key], "string");
        assert.notEqual(messages.restaurantSettings.customerEvents[key], `restaurantSettings.customerEvents.${key}`);
        assert.equal(typeof messages.restaurantNotifications.customerEventHints[key], "string");
      }
      assert.equal(typeof messages.restaurantNotifications.groups.refunds, "string");
      assert.equal(typeof messages.restaurantNotifications.groups.returned, "string");
    }
  });
});
