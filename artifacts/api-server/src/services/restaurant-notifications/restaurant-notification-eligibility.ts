/**
 * Restaurant notification eligibility.
 *
 * Customer events:
 * - Master flag `customer_order_notifications_enabled` gates sending.
 * - A missing event key keeps the pre-587 all-events fallback for existing companies.
 * - Explicit false stays disabled.
 * - A present value enables the event only when it is strictly true.
 * - New restaurant_settings rows after migration 587 store every customer event
 *   as false, so turning the master switch on does not enqueue those events.
 * - The master switch never rewrites individual event preferences.
 *
 * Driver events:
 * - Master flag `driver_notifications_enabled` is independent of customer notifications.
 * - Events stay off unless `enabled === true`.
 */

export type RestaurantCustomerNotificationConfig = {
  events?: Record<string, unknown> | null;
} | null | undefined;

export type RestaurantDriverNotificationConfig = Record<
  string,
  { enabled?: unknown } | undefined
> | null | undefined;

export function restaurantCustomerNotificationEventKey(eventKey: string): string {
  return String(eventKey ?? "").split(":")[0] ?? "";
}

export function restaurantCustomerNotificationEventEnabled(
  config: RestaurantCustomerNotificationConfig,
  eventKey: string,
): boolean {
  const event = restaurantCustomerNotificationEventKey(eventKey);
  const value = config?.events?.[event];
  if (value == null) {
    // Refund and return events were added after the legacy all-on fallback.
    // A missing key must stay off until the company explicitly enables it.
    if (event === "payment_refunded" || event === "payment_partially_refunded" || event === "delivery_returned") {
      return false;
    }
    return true;
  }
  return value === true;
}

export function restaurantCustomerNotificationsEligible(
  masterEnabled: unknown,
  config: RestaurantCustomerNotificationConfig,
  eventKey: string,
): boolean {
  return masterEnabled === true && restaurantCustomerNotificationEventEnabled(config, eventKey);
}

export function restaurantDriverNotificationEventEnabled(
  config: RestaurantDriverNotificationConfig,
  eventKey: string,
): boolean {
  if (config?.[eventKey]?.enabled === true) return true;
  if (eventKey === "assignment_cancelled" && config?.assignment_cancelled?.enabled == null) {
    return config?.driver_assigned?.enabled === true;
  }
  return false;
}
