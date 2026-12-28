export const RESTAURANT_FEATURE_CODE = "restaurants";
export const RESTAURANT_SETTINGS_VIEW = "restaurant.settings.view";
export const RESTAURANT_SETTINGS_MANAGE = "restaurant.settings.manage";

export const RESTAURANT_CONTENT_LANGUAGES = ["ar", "en", "de"] as const;
export type RestaurantContentLanguage = (typeof RESTAURANT_CONTENT_LANGUAGES)[number];

export const RESTAURANT_WEEKDAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

export type RestaurantWeekday = (typeof RESTAURANT_WEEKDAYS)[number];

export type RestaurantHourPeriod = {
  open: string;
  close: string;
};

export type RestaurantDayHours = {
  closed: boolean;
  open: string;
  close: string;
  periods?: RestaurantHourPeriod[];
};

export type RestaurantHours = Partial<Record<RestaurantWeekday, RestaurantDayHours>>;

export type RestaurantSettingsRow = {
  company_id: string;
  enabled: boolean;
  business_type: "restaurant" | "cafe";
  default_currency: string | null;
  default_content_language: RestaurantContentLanguage | null;
  tax_mode: "inclusive" | "exclusive" | null;
  tax_percent: number;
  tax_enabled: boolean;
  service_enabled: boolean;
  service_percent: number;
  discount_enabled?: boolean;
  discount_type?: "percent" | "amount";
  discount_value?: number;
  discount_pos_enabled?: boolean;
  cart_ttl_minutes: number | null;
  description: string | null;
  ordering_instructions: string | null;
  status: "active" | "disabled";
  customer_order_notifications_enabled?: boolean;
  driver_notifications_enabled?: boolean;
  customer_notification_config?: RestaurantCustomerNotificationConfig | null;
  driver_notification_config?: RestaurantDriverNotificationConfig | null;
};

export const RESTAURANT_CUSTOMER_NOTIFICATION_EVENTS = [
  "order_confirmed",
  "payment_confirmed",
  "payment_failed",
  "kitchen_preparing",
  "order_ready",
  "order_cancelled",
  "driver_assigned",
  "delivery_started",
  "delivery_delivered",
  "delivery_failed",
  "payment_partially_refunded",
  "payment_refunded",
  "delivery_returned",
] as const;

export type RestaurantCustomerNotificationEvent = (typeof RESTAURANT_CUSTOMER_NOTIFICATION_EVENTS)[number];

export type RestaurantCustomerNotificationConfig = {
  events?: Partial<Record<RestaurantCustomerNotificationEvent, boolean>>;
  templates?: Partial<Record<string, string>>;
};

const RESTAURANT_CUSTOMER_LEGACY_PURPOSES: Partial<Record<RestaurantCustomerNotificationEvent, string>> = {
  order_confirmed: "restaurant_order_confirmation",
  kitchen_preparing: "restaurant_customer_order_status",
  order_ready: "restaurant_customer_pickup_ready",
  order_cancelled: "restaurant_customer_order_status",
  driver_assigned: "restaurant_customer_delivery_update",
  delivery_started: "restaurant_customer_delivery_update",
  delivery_delivered: "restaurant_customer_delivery_update",
};

export function restaurantCustomerTemplateForEvent(
  eventKey: RestaurantCustomerNotificationEvent,
  storedPurpose?: string | null,
): string {
  const preferred = RESTAURANT_CUSTOMER_NOTIFICATION_PURPOSES[eventKey];
  const stored = String(storedPurpose ?? "").trim();
  if (!stored || stored === RESTAURANT_CUSTOMER_LEGACY_PURPOSES[eventKey]) return preferred;
  return stored;
}

export const RESTAURANT_CUSTOMER_NOTIFICATION_PURPOSES: Record<RestaurantCustomerNotificationEvent, string> = {
  order_confirmed: "restaurant_order_receipt",
  payment_confirmed: "restaurant_customer_payment_confirmed",
  payment_failed: "restaurant_customer_order_status",
  kitchen_preparing: "restaurant_order_preparing",
  order_ready: "restaurant_order_ready",
  order_cancelled: "restaurant_order_cancelled",
  driver_assigned: "restaurant_order_driver_assigned",
  delivery_started: "restaurant_order_out_for_delivery",
  delivery_delivered: "restaurant_order_delivered",
  delivery_failed: "restaurant_customer_delivery_update",
  payment_partially_refunded: "restaurant_customer_payment_partially_refunded",
  payment_refunded: "restaurant_customer_payment_refunded",
  delivery_returned: "restaurant_customer_delivery_returned",
};

export const RESTAURANT_CUSTOMER_NOTIFICATION_GROUPS = {
  orderConfirmation: ["order_confirmed"],
  paymentConfirmation: ["payment_confirmed", "payment_failed"],
  orderStatus: ["kitchen_preparing", "order_cancelled"],
  readyForPickup: ["order_ready"],
  outForDelivery: ["driver_assigned", "delivery_started"],
  deliveryCompleted: ["delivery_delivered", "delivery_failed"],
  refunds: ["payment_partially_refunded", "payment_refunded"],
  returned: ["delivery_returned"],
} as const;

/**
 * New restaurant_settings rows created after migration 587 store every customer
 * event as false. Enabling the master customer switch alone does not send those
 * events. Driver events remain a separate opt-in and default off.
 */
export const NEW_RESTAURANT_CUSTOMER_NOTIFICATION_EVENTS: NonNullable<RestaurantCustomerNotificationConfig["events"]> = {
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
  payment_partially_refunded: false,
  payment_refunded: false,
  delivery_returned: false,
};

export const NEW_RESTAURANT_CUSTOMER_NOTIFICATION_CONFIG: RestaurantCustomerNotificationConfig = {
  events: { ...NEW_RESTAURANT_CUSTOMER_NOTIFICATION_EVENTS },
};

export function isRestaurantNotificationsLocation(location: string): boolean {
  const path = location.split("?")[0]?.replace(/\/+$/, "") ?? "";
  return path === "/restaurant/notifications" || path.endsWith("/restaurant/notifications");
}

export function restaurantSettingsBasePath(location: string): string {
  return location.includes("/settings/restaurant") && !location.startsWith("/restaurant")
    ? "/settings/restaurant"
    : "/restaurant";
}

export function restaurantSettingsTabHref(location: string, tab: string): string {
  const base = restaurantSettingsBasePath(location);
  return tab === "notifications" ? `${base}/notifications` : base;
}

export function customerNotificationEventsForSave(
  stored: RestaurantCustomerNotificationConfig | null | undefined,
  current: Record<string, boolean>,
  loadedDisplayed: Record<string, boolean>,
): NonNullable<RestaurantCustomerNotificationConfig["events"]> {
  const next: NonNullable<RestaurantCustomerNotificationConfig["events"]> = { ...(stored?.events ?? {}) };
  for (const eventKey of RESTAURANT_CUSTOMER_NOTIFICATION_EVENTS) {
    if (current[eventKey] !== loadedDisplayed[eventKey]) {
      next[eventKey] = current[eventKey] === true;
    }
  }
  return next;
}

export function customerNotificationTemplatesForSave(
  stored: RestaurantCustomerNotificationConfig | null | undefined,
  current: Record<string, string>,
  loaded: Record<string, string>,
): NonNullable<RestaurantCustomerNotificationConfig["templates"]> {
  const next: NonNullable<RestaurantCustomerNotificationConfig["templates"]> = { ...(stored?.templates ?? {}) };
  for (const eventKey of RESTAURANT_CUSTOMER_NOTIFICATION_EVENTS) {
    if ((current[eventKey] ?? "") !== (loaded[eventKey] ?? "")) {
      const purpose = String(current[eventKey] ?? "").trim();
      if (purpose) next[eventKey] = purpose;
      else delete next[eventKey];
    }
  }
  return next;
}

export const RESTAURANT_DRIVER_NOTIFICATION_EVENTS = [
  "driver_assigned",
  "order_ready_for_pickup",
  "delivery_trip_started",
  "delivery_completed",
  "assignment_cancelled",
] as const;

export type RestaurantDriverNotificationEvent = (typeof RESTAURANT_DRIVER_NOTIFICATION_EVENTS)[number];

export const RESTAURANT_DRIVER_NOTIFICATION_PURPOSES: Record<RestaurantDriverNotificationEvent, string> = {
  driver_assigned: "restaurant_driver_assigned",
  order_ready_for_pickup: "restaurant_driver_ready_for_pickup",
  delivery_trip_started: "restaurant_driver_trip_started",
  delivery_completed: "restaurant_driver_delivery_completed",
  assignment_cancelled: "restaurant_driver_assignment_cancelled",
};

export type RestaurantDriverNotificationConfig = Partial<
  Record<RestaurantDriverNotificationEvent, { enabled?: boolean; purpose?: string }>
>;

/**
 * Customer event fallback:
 * - A missing key keeps the pre-587 all-events behavior for existing companies.
 * - Explicit false stays disabled.
 * - A present value enables the event only when it is strictly true, matching
 *   internal.restaurant_customer_notification_event_enabled.
 * The master switch gates sending and never rewrites these event preferences.
 */
export function customerNotificationEventEnabled(
  config: RestaurantCustomerNotificationConfig | null | undefined,
  eventKey: RestaurantCustomerNotificationEvent,
): boolean {
  const value = config?.events?.[eventKey];
  if (value == null) {
    if (eventKey === "payment_refunded" || eventKey === "payment_partially_refunded" || eventKey === "delivery_returned") {
      return false;
    }
    return true;
  }
  return value === true;
}

/**
 * UI display source. A missing restaurant_settings row is a new company and uses
 * the post-587 all-off defaults. An existing row with `{}` or missing keys keeps
 * the legacy customer-event fallback.
 */
export function customerNotificationConfigForDisplay(
  row: Pick<RestaurantSettingsRow, "customer_notification_config"> | null | undefined,
): RestaurantCustomerNotificationConfig {
  if (!row) return { events: { ...NEW_RESTAURANT_CUSTOMER_NOTIFICATION_EVENTS } };
  return (row.customer_notification_config ?? {}) as RestaurantCustomerNotificationConfig;
}

export function driverNotificationEventEnabled(
  config: RestaurantDriverNotificationConfig | null | undefined,
  eventKey: RestaurantDriverNotificationEvent,
): boolean {
  return config?.[eventKey]?.enabled === true;
}

export function metaNotificationTemplateActivatable(
  rows: Array<{ purpose_key: string; meta_status: string }> | null | undefined,
  purpose: string,
): boolean {
  return Boolean(rows?.some((row) => row.purpose_key === purpose && String(row.meta_status).toUpperCase() === "APPROVED"));
}

export type RestaurantBranchSettingsRow = {
  branch_id: string;
  company_id: string;
  accepting_orders: boolean;
  hours: RestaurantHours;
  delivery_enabled: boolean;
  pickup_enabled: boolean;
  cod_enabled: boolean;
  online_payment_enabled: boolean;
  assignment_strategy: "manual" | "round_robin" | "quota";
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isRestaurantContentLanguage(value: string | null | undefined): value is RestaurantContentLanguage {
  return value === "ar" || value === "en" || value === "de";
}

export function restaurantMenuWritingLanguage(
  itemLanguage: string | null | undefined,
  defaultLanguage: string | null | undefined,
  uiLanguage: string | null | undefined,
): RestaurantContentLanguage {
  if (isRestaurantContentLanguage(itemLanguage)) return itemLanguage;
  if (isRestaurantContentLanguage(defaultLanguage)) return defaultLanguage;
  const ui = (uiLanguage ?? "").split("-")[0] ?? "";
  return isRestaurantContentLanguage(ui) ? ui : "en";
}

export type RestaurantBranchStep = "details" | "hours" | "drivers" | "zones" | "dispatch" | "review";
export type RestaurantBranchStepStatus = "complete" | "review" | "incomplete";

export function restaurantBranchStepStatus(
  step: RestaurantBranchStep,
  input: {
    name: string;
    country: string;
    city: string;
    address: string;
    hasLocation: boolean;
    currency: string;
    hoursValid: boolean;
    deliveryEnabled: boolean;
    driverCount: number;
    zoneCount: number;
    dispatchReady: boolean;
  },
): RestaurantBranchStepStatus {
  const detailsComplete = Boolean(
    input.name.trim() && input.country.trim() && input.city.trim() && input.address.trim() && input.hasLocation && input.currency.trim(),
  );
  if (step === "details") return detailsComplete ? "complete" : input.name.trim() ? "review" : "incomplete";
  if (step === "hours") return input.hoursValid ? "complete" : "review";
  if (step === "drivers") return !input.deliveryEnabled || input.driverCount > 0 ? "complete" : "review";
  if (step === "zones") return !input.deliveryEnabled || input.zoneCount > 0 ? "complete" : "review";
  if (step === "dispatch") return input.dispatchReady ? "complete" : "review";
  const earlier: RestaurantBranchStep[] = ["details", "hours", "drivers", "zones", "dispatch"];
  return earlier.every((item) => restaurantBranchStepStatus(item, input) === "complete") ? "complete" : "review";
}

export function readRestaurantHours(value: unknown): RestaurantHours {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  const hours: RestaurantHours = {};
  for (const day of RESTAURANT_WEEKDAYS) {
    const raw = source[day];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    const open = typeof row.open === "string" ? row.open : "";
    const close = typeof row.close === "string" ? row.close : "";
    const periods = Array.isArray(row.periods)
      ? row.periods.flatMap((period) => {
          if (!period || typeof period !== "object" || Array.isArray(period)) return [];
          const item = period as Record<string, unknown>;
          const periodOpen = typeof item.open === "string" ? item.open : "";
          const periodClose = typeof item.close === "string" ? item.close : "";
          return TIME.test(periodOpen) && TIME.test(periodClose) ? [{ open: periodOpen, close: periodClose }] : [];
        })
      : [];
    hours[day] = {
      closed: row.closed === true,
      open: TIME.test(open) ? open : periods[0]?.open ?? "",
      close: TIME.test(close) ? close : periods[0]?.close ?? "",
      ...(periods.length > 0 ? { periods } : {}),
    };
  }
  return hours;
}

export function emptyRestaurantDay(): RestaurantDayHours {
  return { closed: true, open: "", close: "" };
}

export function editableRestaurantHours(value: unknown): RestaurantHours {
  const read = readRestaurantHours(value);
  const hours: RestaurantHours = {};
  const missingSchedule = RESTAURANT_WEEKDAYS.every((day) => !read[day]);
  for (const day of RESTAURANT_WEEKDAYS) {
    const current = read[day];
    if (!current) {
      hours[day] = {
        closed: !missingSchedule,
        open: "09:00",
        close: "22:00",
      };
      continue;
    }
    hours[day] = {
      ...current,
      open: current.open || "09:00",
      close: current.close || "22:00",
    };
  }
  return hours;
}

export function restaurantHoursAreValid(hours: RestaurantHours): boolean {
  for (const day of RESTAURANT_WEEKDAYS) {
    const value = hours[day];
    if (!value) continue;
    if (value.closed) {
      if (value.open && !TIME.test(value.open)) return false;
      if (value.close && !TIME.test(value.close)) return false;
      continue;
    }
    const periods = value.periods?.length ? value.periods : [{ open: value.open, close: value.close }];
    if (periods.some((period) => !TIME.test(period.open) || !TIME.test(period.close))) return false;
  }
  return true;
}
