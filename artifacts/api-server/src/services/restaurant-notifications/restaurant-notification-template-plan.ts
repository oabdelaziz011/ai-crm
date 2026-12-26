/**
 * Resolves the restaurant WhatsApp template purposes required by enabled events.
 * Existing companies with a missing customer event key stay enabled.
 * New companies with explicit false events stay off until those events are enabled.
 * Driver events stay off unless explicitly enabled.
 * The master switches gate provisioning and never rewrite event preferences.
 */

import {
  restaurantCustomerNotificationEventEnabled,
  restaurantDriverNotificationEventEnabled,
} from "./restaurant-notification-eligibility.js";

export const RESTAURANT_TEMPLATE_LANGUAGE_CODES = ["en_US", "ar", "de"] as const;

export const RESTAURANT_CUSTOMER_EVENT_PURPOSES: Record<string, string> = {
  order_confirmed: "restaurant_order_confirmation",
  payment_confirmed: "restaurant_customer_payment_confirmed",
  payment_failed: "restaurant_customer_order_status",
  kitchen_preparing: "restaurant_customer_order_status",
  order_ready: "restaurant_customer_pickup_ready",
  order_cancelled: "restaurant_customer_order_status",
  driver_assigned: "restaurant_customer_delivery_update",
  delivery_started: "restaurant_customer_delivery_update",
  delivery_delivered: "restaurant_customer_delivery_update",
  delivery_failed: "restaurant_customer_delivery_update",
  payment_refunded: "restaurant_customer_payment_refunded",
  payment_partially_refunded: "restaurant_customer_payment_partially_refunded",
  delivery_returned: "restaurant_customer_delivery_returned",
};

const NEW_CUSTOMER_EVENTS_DEFAULT_OFF = new Set([
  "payment_refunded",
  "payment_partially_refunded",
  "delivery_returned",
]);

export const RESTAURANT_DRIVER_EVENT_PURPOSES: Record<string, string> = {
  driver_assigned: "restaurant_driver_assigned",
  order_ready_for_pickup: "restaurant_driver_ready_for_pickup",
  delivery_trip_started: "restaurant_driver_trip_started",
  delivery_completed: "restaurant_driver_delivery_completed",
};

const RESTAURANT_PURPOSES = new Set([
  ...Object.values(RESTAURANT_CUSTOMER_EVENT_PURPOSES),
  ...Object.values(RESTAURANT_DRIVER_EVENT_PURPOSES),
]);

export type RestaurantNotificationTemplateSettings = {
  customerEnabled: boolean;
  driverEnabled: boolean;
  customerConfig?: {
    events?: Record<string, unknown> | null;
    templates?: Record<string, unknown> | null;
  } | null;
  driverConfig?: Record<string, { enabled?: unknown; purpose?: unknown } | undefined> | null;
};

function customerEventEnabled(
  config: RestaurantNotificationTemplateSettings["customerConfig"],
  eventKey: string,
): boolean {
  const event = String(eventKey ?? "").split(":")[0] ?? "";
  if (NEW_CUSTOMER_EVENTS_DEFAULT_OFF.has(event) && config?.events?.[event] == null) return false;
  return restaurantCustomerNotificationEventEnabled(config, eventKey);
}

function selectedCustomerPurpose(
  config: RestaurantNotificationTemplateSettings["customerConfig"],
  eventKey: string,
): string {
  const selected = String(config?.templates?.[eventKey] ?? "").trim();
  if (selected && RESTAURANT_PURPOSES.has(selected)) return selected;
  return RESTAURANT_CUSTOMER_EVENT_PURPOSES[eventKey] ?? "";
}

export function requiredRestaurantNotificationPurposes(
  settings: RestaurantNotificationTemplateSettings,
): string[] {
  const purposes = new Set<string>();
  if (settings.customerEnabled) {
    for (const eventKey of Object.keys(RESTAURANT_CUSTOMER_EVENT_PURPOSES)) {
      if (!customerEventEnabled(settings.customerConfig, eventKey)) continue;
      const purpose = selectedCustomerPurpose(settings.customerConfig, eventKey);
      if (purpose) purposes.add(purpose);
    }
  }
  if (settings.driverEnabled) {
    for (const [eventKey, fallback] of Object.entries(RESTAURANT_DRIVER_EVENT_PURPOSES)) {
      const row = settings.driverConfig?.[eventKey];
      if (!restaurantDriverNotificationEventEnabled(settings.driverConfig, eventKey)) continue;
      const selected = String(row?.purpose ?? "").trim();
      purposes.add(selected && RESTAURANT_PURPOSES.has(selected) ? selected : fallback);
    }
  }
  return [...purposes];
}

export function restaurantTemplateIdempotencyKey(input: {
  companyId: string;
  wabaId: string;
  purpose: string;
  languageCode: string;
}): string {
  return [input.companyId, input.wabaId || "unbound", input.purpose, input.languageCode].join(":");
}

export function restaurantTemplateSubmissionEligible(status: string | null | undefined): boolean {
  const value = String(status ?? "NOT_CREATED").trim().toUpperCase();
  return value === "" || value === "NOT_CREATED" || value === "UNKNOWN" || value === "DELETED";
}

export function restaurantTemplateAlreadyTracked(status: string | null | undefined): boolean {
  const value = String(status ?? "").trim().toUpperCase();
  return value === "APPROVED" || value === "PENDING" || value === "IN_APPEAL";
}
