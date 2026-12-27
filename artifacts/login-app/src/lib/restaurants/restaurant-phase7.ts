/**
 * Shared types and helpers for the restaurant POS, payments, kitchen, delivery
 * and reporting dashboard pages (migrations 539-542).
 */
import { restaurantMoneyFromMinor, restaurantMoneyToMinor } from "./restaurant-ordering-money.ts";

export const RESTAURANT_PAYMENTS_VIEW = "restaurant.payments.view";
export const RESTAURANT_PAYMENTS_MANAGE = "restaurant.payments.manage";
export const RESTAURANT_POS_MANAGE = "restaurant.pos.manage";
export const RESTAURANT_POS_ADJUST = "restaurant.pos.adjust";
export const RESTAURANT_TABLES_VIEW = "restaurant.tables.view";
export const RESTAURANT_TABLES_MANAGE = "restaurant.tables.manage";
export const RESTAURANT_KITCHEN_VIEW = "restaurant.kitchen.view";
export const RESTAURANT_KITCHEN_MANAGE = "restaurant.kitchen.manage";
export const RESTAURANT_RECEIPTS_PRINT = "restaurant.receipts.print";
export const RESTAURANT_DRIVERS_VIEW = "restaurant.drivers.view";
export const RESTAURANT_DRIVERS_MANAGE = "restaurant.drivers.manage";
export const RESTAURANT_DELIVERY_ASSIGN = "restaurant.delivery.assign";
export const RESTAURANT_REPORTS_VIEW = "restaurant.reports.view";

export const RESTAURANT_ORDER_TYPES = ["dine_in", "takeaway", "delivery"] as const;
export type RestaurantOrderType = (typeof RESTAURANT_ORDER_TYPES)[number];

export const RESTAURANT_PAYMENT_METHODS = ["cash", "online", "terminal"] as const;
export type RestaurantPaymentMethod = (typeof RESTAURANT_PAYMENT_METHODS)[number];

export const RESTAURANT_SOURCE_CHANNELS = [
  "internal",
  "pos",
  "website",
  "whatsapp",
  "messenger",
  "instagram",
  "api",
] as const;
export type RestaurantSourceChannel = (typeof RESTAURANT_SOURCE_CHANNELS)[number];

export const RESTAURANT_MERCHANT_PROVIDERS = ["paymob", "sandbox"] as const;
export type RestaurantMerchantProvider = (typeof RESTAURANT_MERCHANT_PROVIDERS)[number];
export const RESTAURANT_MERCHANT_METHODS = ["card", "wallet", "apple_pay", "kiosk"] as const;

export const RESTAURANT_ASSIGNMENT_STRATEGIES = ["manual", "round_robin", "quota"] as const;
export type RestaurantAssignmentStrategy = (typeof RESTAURANT_ASSIGNMENT_STRATEGIES)[number];

export type RestaurantMerchantAccount = {
  configured: boolean;
  id?: string;
  provider?: RestaurantMerchantProvider;
  mode?: "test" | "live";
  connection_status: "disconnected" | "pending" | "verified" | "failed";
  enabled_methods: string[];
  public_config: Record<string, unknown>;
  has_api_key: boolean;
  has_hmac_secret: boolean;
  has_webhook_secret: boolean;
  last_verified_at?: string | null;
  last_error?: string | null;
};

export type RestaurantTableRow = {
  id: string;
  branch_id: string;
  name: string;
  capacity: number;
  is_active: boolean;
  occupancy: "vacant" | "occupied";
};

export type RestaurantNamedSnapshot = { id?: string; name?: string } | null;

export type RestaurantKitchenItem = {
  order_item_id: string;
  product_name: string;
  quantity: number;
  variant: RestaurantNamedSnapshot;
  modifiers: RestaurantNamedSnapshot[] | null;
  special_instructions: string | null;
  item_notes: string | null;
};

export type RestaurantKitchenTicket = {
  ticket_id: string;
  sequence: number;
  status: string;
  order_id: string;
  order_number: string;
  display_number: number;
  display_date?: string | null;
  order_type: string;
  order_status?: string;
  delivery_status?: string | null;
  source_channel: string;
  table_name: string | null;
  created_at: string;
  age_minutes: number;
  target_minutes: number;
  overdue: boolean;
  items: RestaurantKitchenItem[];
};

export type RestaurantDriverRow = {
  id: string;
  name: string;
  phone: string;
  whatsapp_opt_in?: boolean;
  is_active: boolean;
  is_available: boolean;
  max_active_orders: number;
  max_orders_per_trip: number;
  quota: number | null;
  quota_used: number;
  branch_ids: string[];
  zone_ids: string[];
  active_orders: number;
  working_hours?: Record<string, unknown> | null;
};

export type RestaurantReceiptPayload = {
  restaurant: { name?: string | null; logo_path?: string | null } | null;
  branch: { name?: string | null; address?: string | null; phone?: string | null; timezone?: string | null } | null;
  order: {
    id: string;
    order_number: string;
    display_number: number | null;
    display_date?: string | null;
    order_type: string;
    source_channel: string;
    table_name: string | null;
    created_at: string;
    status: string;
  };
  customer: { name?: string; phone?: string; email?: string } | null;
  delivery_address: Record<string, unknown> | null;
  items: Array<{
    name: string;
    quantity: number;
    unit_price: number | string;
    line_subtotal: number | string;
    variant: RestaurantNamedSnapshot;
    modifiers: RestaurantNamedSnapshot[] | null;
    special_instructions: string | null;
    item_notes: string | null;
  }>;
  totals: {
    currency: string;
    subtotal: number | string;
    delivery_fee: number | string;
    tax_mode: string | null;
    tax_percent: number | string;
    tax_amount: number | string;
    discount_amount?: number | string;
    service_amount?: number | string;
    service_percent?: number | string;
    total: number | string;
  };
  payment: { method: string; status: string; transaction_ref: string | null };
};

export type RestaurantReportSummary = {
  from: string;
  to: string;
  currency: string;
  other_currency_orders: number;
  by_channel: Array<Record<string, unknown>>;
  by_branch: Array<Record<string, unknown>>;
  by_zone: Array<Record<string, unknown>>;
  by_order_type: Array<Record<string, unknown>>;
  by_payment_method: Array<Record<string, unknown>>;
  by_payment_status: Array<Record<string, unknown>>;
  by_status: Array<Record<string, unknown>>;
  daily: Array<Record<string, unknown>>;
} & Record<string, unknown>;

export const RESTAURANT_REPORT_COUNT_KPIS = [
  "total_orders",
  "active_orders",
  "completed_orders",
  "cancelled_orders",
  "whatsapp_orders",
  "messenger_orders",
  "instagram_orders",
] as const;

export const RESTAURANT_REPORT_MONEY_KPIS = [
  "total_sales",
  "average_order_value",
  "collected_revenue",
  "refunded_amount",
  "net_revenue",
  "outstanding_amount",
  "cash_collected",
  "cash_on_delivery_sales",
  "cash_pending_amount",
  "online_payment_sales",
  "terminal_sales",
  "unrefunded_duplicate_captures",
  "delivery_fees",
  "tax_amount",
] as const;

function known<T extends string>(list: readonly T[], value: string | null | undefined): value is T {
  return (list as readonly string[]).includes(value ?? "");
}

export function restaurantOrderTypeLabelKey(value: string | null | undefined): string | null {
  return known(RESTAURANT_ORDER_TYPES, value) ? `restaurantPos.orderTypes.${value}` : null;
}

export function restaurantSourceChannelLabelKey(value: string | null | undefined): string | null {
  return known(RESTAURANT_SOURCE_CHANNELS, value) ? `restaurantOps.channels.${value}` : null;
}

export function restaurantPaymentMethodLabelKey(value: string | null | undefined): string | null {
  return known(RESTAURANT_PAYMENT_METHODS, value) ? `restaurantOps.paymentMethods.${value}` : null;
}

/** Short counter number with its business date, or the order reference when a row has none. */
export function restaurantDisplayNumber(
  displayNumber: number | null | undefined,
  orderNumber: string,
  displayDate?: string | null,
): string {
  if (displayNumber == null) return orderNumber;
  const label = restaurantDisplayDateLabel(displayDate);
  return label ? `#${displayNumber} · ${label}` : `#${displayNumber}`;
}

/** Postgres dates can arrive as a calendar day or as local midnight in UTC. */
function restaurantDisplayDateLabel(displayDate: string | null | undefined): string | null {
  const value = displayDate?.trim() ?? "";
  const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (plain) return `${plain[3]}/${plain[2]}/${plain[1]}`;
  const parsed = new Date(value);
  if (!value || Number.isNaN(parsed.getTime())) return null;
  const day = String(parsed.getDate()).padStart(2, "0");
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  return `${day}/${month}/${parsed.getFullYear()}`;
}

export function formatRestaurantAmount(value: unknown, currency = ""): string {
  const minor = restaurantMoneyToMinor(value as number | string | null | undefined);
  if (minor == null) return "—";
  const amount = restaurantMoneyFromMinor(minor);
  return currency ? `${amount} ${currency}` : amount;
}

export function formatRestaurantDateTime(
  value: string,
  locale: string,
  timeZone?: string | null,
): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return date.toLocaleString(locale, timeZone ? { timeZone } : undefined);
  } catch {
    return date.toLocaleString(locale);
  }
}

export const RESTAURANT_KITCHEN_PAGE_SIZE = 8;

/** The kitchen queue RPC returns a jsonb array. Newest tickets come first. */
export function readRestaurantKitchenQueue(data: unknown): RestaurantKitchenTicket[] {
  if (!Array.isArray(data)) return [];
  return sortRestaurantKitchenTicketsNewestFirst(
    (data as RestaurantKitchenTicket[]).filter((ticket) => Boolean(ticket?.ticket_id)),
  );
}

export function sortRestaurantKitchenTicketsNewestFirst(
  tickets: RestaurantKitchenTicket[],
): RestaurantKitchenTicket[] {
  return [...tickets].sort((left, right) => {
    const byTime = Date.parse(right.created_at) - Date.parse(left.created_at);
    if (Number.isFinite(byTime) && byTime !== 0) return byTime;
    return (right.sequence ?? 0) - (left.sequence ?? 0);
  });
}

export function paginateRestaurantKitchenTickets(
  tickets: RestaurantKitchenTicket[],
  page: number,
  pageSize: number = RESTAURANT_KITCHEN_PAGE_SIZE,
): {
  pageCount: number;
  safePage: number;
  from: number;
  to: number;
  tickets: RestaurantKitchenTicket[];
} {
  const size = Math.max(1, pageSize);
  const pageCount = Math.max(1, Math.ceil(tickets.length / size));
  const safePage = Math.min(Math.max(1, page), pageCount);
  const start = (safePage - 1) * size;
  const pageTickets = tickets.slice(start, start + size);
  return {
    pageCount,
    safePage,
    from: tickets.length === 0 ? 0 : start + 1,
    to: Math.min(start + size, tickets.length),
    tickets: pageTickets,
  };
}

/** Ring only after the first successful queue snapshot, and only for a newly arrived new ticket. */
export function restaurantKitchenShouldRing(
  seenTicketIds: Set<string> | null,
  tickets: RestaurantKitchenTicket[],
): boolean {
  if (seenTicketIds == null) return false;
  return tickets.some((ticket) => ticket.status === "new" && !seenTicketIds.has(ticket.ticket_id));
}

export function restaurantKitchenNextStatuses(status: string, orderType?: string | null): string[] {
  if (status === "new") return ["preparing"];
  if (status === "preparing") return ["ready"];
  if (status === "ready" && orderType === "delivery") return ["out_for_delivery"];
  if (status === "ready") return orderType === "dine_in" ? ["served", "completed"] : ["completed"];
  if (status === "served") return ["completed"];
  if (status === "out_for_delivery") return ["completed"];
  return [];
}

export function restaurantKitchenColumn(ticket: { status: string; order_status?: string; delivery_status?: string | null }): string {
  if (ticket.status === "out_for_delivery" || ticket.order_status === "out_for_delivery" || ticket.delivery_status === "out_for_delivery") {
    return "out_for_delivery";
  }
  if (ticket.status === "served") return "ready";
  return ticket.status;
}

export function restaurantDeliveryNextStatuses(status: string | null | undefined): string[] {
  if (status === "assigned") return ["picked_up", "failed", "cancelled"];
  if (status === "picked_up") return ["out_for_delivery", "failed", "returned"];
  if (status === "out_for_delivery") return ["delivered", "failed", "returned"];
  if (status === "failed") return ["returned"];
  return [];
}

export function restaurantDeliveryIsActive(status: string | null | undefined): boolean {
  return status === "assigned" || status === "picked_up" || status === "out_for_delivery";
}

const ERROR_KEYS: ReadonlyArray<readonly [string, string]> = [
  ["feature_not_entitled", "featureNotEntitled"],
  ["module_disabled", "moduleDisabled"],
  ["branch_not_accepting", "branchNotAccepting"],
  ["branch_settings_required", "branchSettingsRequired"],
  ["branch_forbidden", "branchForbidden"],
  ["duplicate_table_name", "duplicateTable"],
  ["table_required", "tableRequired"],
  ["table_occupied", "tableOccupied"],
  ["table_has_unpaid_order", "tableUnpaid"],
  ["invalid_capacity", "invalidCapacity"],
  ["invalid_name", "invalidName"],
  ["invalid_phone", "invalidPhone"],
  ["customer_name_required", "customerNameRequired"],
  ["customer_phone_required", "customerPhoneRequired"],
  ["customer_address_required", "customerAddressRequired"],
  ["customer_phone_taken", "customerPhoneTaken"],
  ["invalid_max_active_orders", "invalidNumber"],
  ["invalid_max_orders_per_trip", "invalidNumber"],
  ["invalid_trip_settings", "invalidNumber"],
  ["branch_required", "branchRequired"],
  ["invalid_discount", "invalidDiscount"],
  ["invalid_quota", "invalidNumber"],
  ["invalid_quantity", "invalidNumber"],
  ["invalid_kitchen_target", "invalidNumber"],
  ["pickup_disabled", "pickupDisabled"],
  ["delivery_disabled", "deliveryDisabled"],
  ["delivery_zone_required", "zoneRequired"],
  ["delivery_zone_inactive", "zoneInactive"],
  ["delivery_area_uncovered", "areaUncovered"],
  ["delivery_location_required", "locationRequired"],
  ["invalid_coverage", "invalidCoverage"],
  ["currency_mismatch", "currencyMismatch"],
  ["merchant_account_not_verified", "merchantNotVerified"],
  ["merchant_account_incomplete", "merchantIncomplete"],
  ["public_config_contains_secret", "publicConfigRejected"],
  ["sandbox_live_not_allowed", "sandboxLive"],
  ["paymob_hmac_secret_missing", "paymobHmacMissing"],
  ["paymob_hmac_secret_invalid", "paymobHmacInvalid"],
  ["paymob_card_method_required", "paymobCardRequired"],
  ["paymob_mode_invalid", "paymobModeInvalid"],
  ["paymob_api_key_missing", "paymobApiKeyMissing"],
  ["paymob_auth_failed", "paymobAuthFailed"],
  ["paymob_verification_failed", "paymobVerifyFailed"],
  ["invalid_payment_methods", "invalidMethods"],
  ["payment_unavailable", "paymentUnavailable"],
  ["payment_required", "paymentRequired"],
  ["order_already_paid", "alreadyPaid"],
  ["online_payment_in_progress", "paymentInProgress"],
  ["nothing_to_pay", "nothingToPay"],
  ["invalid_reference", "invalidReference"],
  ["cart_expired", "cartExpired"],
  ["cart_not_open", "cartNotOpen"],
  ["cart_empty", "cartEmpty"],
  ["item_unavailable", "itemUnavailable"],
  ["item_not_published", "itemUnavailable"],
  ["menu_not_published", "menuNotPublished"],
  ["variant_", "optionSelection"],
  ["modifier_", "optionSelection"],
  ["invalid_kitchen_transition", "invalidTransition"],
  ["invalid_delivery_transition", "invalidTransition"],
  ["driver_required", "driverRequired"],
  ["driver_inactive", "driverUnavailable"],
  ["driver_unavailable", "driverUnavailable"],
  ["driver_off_shift", "driverUnavailable"],
  ["driver_at_capacity", "driverAtCapacity"],
  ["driver_branch_mismatch", "driverMismatch"],
  ["driver_zone_mismatch", "driverMismatch"],
  ["driver_unchanged", "driverUnchanged"],
  ["delivery_already_assigned", "alreadyAssigned"],
  ["no_active_assignment", "noAssignment"],
  ["reassign_reason_required", "reasonRequired"],
  ["order_not_ready", "orderNotReady"],
  ["delivery_assignment_required", "assignmentRequired"],
  ["delivery_not_out", "deliveryNotOut"],
  ["delivery_not_delivered", "deliveryNotDelivered"],
  ["order_already_delivered", "orderClosed"],
  ["order_closed", "orderClosed"],
  ["order_cancelled", "orderClosed"],
  ["order_not_found", "orderNotFound"],
  ["settings_required", "settingsRequired"],
  ["invalid_date_range", "invalidDateRange"],
  ["company_required", "companyRequired"],
  ["_forbidden", "forbidden"],
];

/** Translation key for a known RPC error, or null when the raw message should be shown. */
export function restaurantOpsErrorKey(message: string): string | null {
  const match = ERROR_KEYS.find(([code]) => message.includes(code));
  return match ? `restaurantOps.errors.${match[1]}` : null;
}

export type RestaurantRefundBalance = {
  orderId: string;
  currency: string;
  paymentStatus: string;
  captured: string;
  refunded: string;
  reserved: string;
  remaining: string;
};

function moneyText(value: unknown): string | null {
  const minor = restaurantMoneyToMinor(typeof value === "number" || typeof value === "string" ? value : null);
  return minor == null ? null : restaurantMoneyFromMinor(minor);
}

/** Authoritative refundable balance from restaurant_payment_refund_balance. */
export function parseRestaurantRefundBalance(data: unknown): RestaurantRefundBalance | null {
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== "object") return null;
  const body = row as Record<string, unknown>;
  const captured = moneyText(body.captured);
  const refunded = moneyText(body.refunded);
  const reserved = moneyText(body.reserved);
  const remaining = moneyText(body.remaining);
  if (!captured || !refunded || !reserved || !remaining) return null;
  if (typeof body.order_id !== "string" || typeof body.currency !== "string") return null;
  return {
    orderId: body.order_id,
    currency: body.currency,
    paymentStatus: typeof body.payment_status === "string" ? body.payment_status : "",
    captured,
    refunded,
    reserved,
    remaining,
  };
}

/** Null when the amount can be submitted. */
export function restaurantRefundAmountProblem(
  amount: string,
  remaining: string,
): "invalid_refund_amount" | "refund_exceeds_captured" | null {
  const value = restaurantMoneyToMinor(amount);
  const left = restaurantMoneyToMinor(remaining);
  if (value == null || value <= 0 || left == null) return "invalid_refund_amount";
  if (value > left) return "refund_exceeds_captured";
  return null;
}
