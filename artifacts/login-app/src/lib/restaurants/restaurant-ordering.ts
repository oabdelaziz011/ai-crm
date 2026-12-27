import { restaurantMoneyToMinor, restaurantPriceChanged } from "./restaurant-ordering-money.ts";

export type RestaurantOrderStatus =
  | "pending"
  | "confirmed"
  | "preparing"
  | "ready"
  | "out_for_delivery"
  | "completed"
  | "cancelled";

export type RestaurantFulfillmentStatus =
  | "pending"
  | "preparing"
  | "ready_for_pickup"
  | "out_for_delivery"
  | "delivered"
  | "cancelled";

export type RestaurantPaymentStatus =
  | "unpaid"
  | "cod_pending"
  | "pending"
  | "processing"
  | "paid"
  | "failed"
  | "expired"
  | "cancelled"
  | "refunded"
  | "partially_refunded";

export type RestaurantFulfillmentMethod = "pickup" | "delivery" | "dine_in";

export type RestaurantGuestContact = {
  name?: string;
  phone?: string;
  email?: string;
};

export type RestaurantOrderRow = {
  id: string;
  company_id: string;
  branch_id: string;
  order_number: string;
  cart_id: string | null;
  customer_id: string | null;
  guest_contact: RestaurantGuestContact | null;
  source_channel: string;
  fulfillment_method: RestaurantFulfillmentMethod;
  delivery_zone_id: string | null;
  delivery_address_snapshot: Record<string, unknown> | null;
  currency: string;
  subtotal: number | string;
  delivery_fee: number | string;
  tax_amount: number | string;
  total: number | string;
  tax_mode: "inclusive" | "exclusive" | null;
  tax_percent: number | string;
  pricing_breakdown: Record<string, unknown>;
  status: RestaurantOrderStatus;
  payment_status: RestaurantPaymentStatus;
  fulfillment_status: RestaurantFulfillmentStatus;
  idempotency_key: string;
  confirmed_at: string | null;
  created_at: string;
  updated_at: string;
  order_type?: "dine_in" | "takeaway" | "delivery" | null;
  display_number?: number | null;
  display_date?: string | null;
  table_id?: string | null;
  table_name?: string | null;
  table_released_at?: string | null;
  kitchen_status?: string | null;
  delivery_status?: string | null;
  payment_method?: "cash" | "online" | "terminal" | null;
};

export type RestaurantOrderItemSnapshot = {
  id?: string;
  name?: string;
  price_delta?: number | string;
  price?: number | string;
};

export type RestaurantOrderItemRow = {
  id: string;
  order_id: string;
  product_id: string | null;
  product_name: string;
  product_description: string | null;
  quantity: number;
  unit_price: number | string;
  line_subtotal: number | string;
  currency: string;
  variant_snapshot: RestaurantOrderItemSnapshot | null;
  modifiers_snapshot: RestaurantOrderItemSnapshot[];
  special_instructions: string | null;
  item_notes: string | null;
  sort_order: number;
};

export type RestaurantOrderDetail = {
  order: RestaurantOrderRow;
  items: RestaurantOrderItemRow[];
};

export type RestaurantDeliveryZoneRow = {
  id: string;
  company_id: string;
  branch_id: string;
  name: string;
  delivery_fee: number | string;
  is_active: boolean;
  sort_order: number;
  coverage_priority?: number | null;
};

/** Empty input means 0. Rejects negatives and non-integers. Lower numbers win. */
export function parseRestaurantZonePriority(value: string): number | null {
  const text = value.trim();
  if (text === "") return 0;
  if (!/^\d+$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export type RestaurantCartRow = {
  id: string;
  company_id: string;
  branch_id: string;
  status: string;
  currency: string;
  session_key: string | null;
  fulfillment_method: RestaurantFulfillmentMethod | null;
  delivery_zone_id: string | null;
  expires_at: string;
  order_type?: "dine_in" | "takeaway" | "delivery" | null;
  table_id?: string | null;
  source_channel?: string;
};

export type RestaurantCartPriceLine = {
  product_name?: string;
  quantity?: number;
  unit_price?: number | string;
  line_subtotal?: number | string;
  currency?: string;
};

export type RestaurantCartPriceSnapshot = {
  currency: string;
  items: RestaurantCartPriceLine[];
  subtotal: number | string;
  discount_amount?: number | string;
  service_percent?: number | string;
  service_amount?: number | string;
  delivery_fee: number | string;
  tax_mode: "inclusive" | "exclusive" | null;
  tax_percent: number | string;
  tax_amount: number | string;
  total: number | string;
};

export type RestaurantBranchOption = {
  id: string;
  name: string;
  latitude?: number | null;
  longitude?: number | null;
  timezone?: string | null;
  country?: string | null;
  city?: string | null;
};

const ORDER_STATUS_NEXT: Record<RestaurantOrderStatus, readonly RestaurantOrderStatus[]> = {
  pending: ["confirmed", "cancelled"],
  confirmed: ["preparing", "cancelled"],
  preparing: ["ready", "cancelled"],
  ready: ["out_for_delivery", "completed", "cancelled"],
  out_for_delivery: ["completed", "cancelled"],
  completed: [],
  cancelled: [],
};

const FULFILLMENT_STATUS_NEXT: Record<RestaurantFulfillmentStatus, readonly RestaurantFulfillmentStatus[]> = {
  pending: ["preparing", "cancelled"],
  preparing: ["ready_for_pickup", "out_for_delivery", "cancelled"],
  ready_for_pickup: ["delivered", "cancelled"],
  out_for_delivery: ["delivered", "cancelled"],
  delivered: [],
  cancelled: [],
};

const ORDER_STATUSES = new Set<string>(Object.keys(ORDER_STATUS_NEXT));
const FULFILLMENT_STATUSES = new Set<string>(Object.keys(FULFILLMENT_STATUS_NEXT));
const PAYMENT_STATUSES = new Set<string>([
  "unpaid",
  "cod_pending",
  "pending",
  "processing",
  "paid",
  "failed",
  "expired",
  "cancelled",
  "refunded",
  "partially_refunded",
]);

export function isRestaurantOrderStatus(value: string): value is RestaurantOrderStatus {
  return ORDER_STATUSES.has(value);
}

export function isRestaurantFulfillmentStatus(value: string): value is RestaurantFulfillmentStatus {
  return FULFILLMENT_STATUSES.has(value);
}

export function isRestaurantPaymentStatus(value: string): value is RestaurantPaymentStatus {
  return PAYMENT_STATUSES.has(value);
}

/** Next order statuses allowed by the ordering engine. Terminal statuses return none. */
export function restaurantOrderStatusTransitions(from: string): RestaurantOrderStatus[] {
  if (!isRestaurantOrderStatus(from)) return [];
  return [...ORDER_STATUS_NEXT[from]];
}

export function restaurantOrderCanTransition(from: string, to: string): boolean {
  return restaurantOrderStatusTransitions(from).includes(to as RestaurantOrderStatus);
}

/**
 * Next fulfillment statuses. Only delivery can move to out_for_delivery.
 * Only pickup and dine_in can move to ready_for_pickup.
 */
export function restaurantFulfillmentStatusTransitions(
  from: string,
  method: string | null | undefined,
): RestaurantFulfillmentStatus[] {
  if (!isRestaurantFulfillmentStatus(from)) return [];
  return FULFILLMENT_STATUS_NEXT[from].filter((next) => {
    if (next === "out_for_delivery" && method !== "delivery") return false;
    if (next === "ready_for_pickup" && method !== "pickup" && method !== "dine_in") return false;
    return true;
  });
}

export function restaurantFulfillmentCanTransition(
  from: string,
  to: string,
  method: string | null | undefined,
): boolean {
  return restaurantFulfillmentStatusTransitions(from, method).includes(to as RestaurantFulfillmentStatus);
}

export function restaurantOrderStatusLabelKey(status: string): string | null {
  return isRestaurantOrderStatus(status) ? `restaurantOrders.statuses.${status}` : null;
}

export function restaurantFulfillmentStatusLabelKey(status: string): string | null {
  return isRestaurantFulfillmentStatus(status) ? `restaurantOrders.statuses.${status}` : null;
}

export function restaurantPaymentStatusLabelKey(status: string): string | null {
  return isRestaurantPaymentStatus(status) ? `restaurantOrders.payments.${status}` : null;
}

export function restaurantPaymentDisplayKey(order: {
  payment_status: string;
  payment_method?: string | null;
  order_type?: string | null;
  fulfillment_method?: string | null;
}): string | null {
  if (order.payment_status === "cod_pending" && (order.payment_method ?? "cash") === "cash") {
    const delivery = order.order_type === "delivery" || order.fulfillment_method === "delivery";
    return delivery ? "restaurantOrders.payments.cod_pending" : "restaurantOrders.payments.cash_pending";
  }
  return restaurantPaymentStatusLabelKey(order.payment_status);
}

export function restaurantFulfillmentMethodLabelKey(method: string | null | undefined): string | null {
  if (method === "pickup" || method === "delivery" || method === "dine_in") {
    return `restaurantOrders.methods.${method}`;
  }
  return null;
}

export function restaurantTaxModeLabelKey(mode: string | null | undefined): string {
  if (mode === "inclusive" || mode === "exclusive") return `restaurantOrders.taxModes.${mode}`;
  return "restaurantOrders.taxModes.none";
}

const ERROR_KEYS: ReadonlyArray<readonly [string, string]> = [
  ["module_disabled", "moduleDisabled"],
  ["restaurant_orders_forbidden", "forbidden"],
  ["duplicate_zone_name", "duplicateZone"],
  ["invalid_fee", "invalidFee"],
  ["invalid_name", "invalidName"],
  ["invalid_sort", "invalidSort"],
  ["branch_not_accepting", "branchNotAccepting"],
  ["branch_not_found", "branchNotFound"],
  ["invalid_currency", "invalidCurrency"],
  ["currency_mismatch", "currencyMismatch"],
  ["invalid_fulfillment_transition", "invalidFulfillmentTransition"],
  ["invalid_fulfillment_method", "invalidFulfillment"],
  ["fulfillment_method_mismatch", "fulfillmentMismatch"],
  ["fulfillment_required", "fulfillmentRequired"],
  ["pickup_disabled", "pickupDisabled"],
  ["delivery_disabled", "deliveryDisabled"],
  ["delivery_zone_required", "zoneRequired"],
  ["delivery_zone_inactive", "zoneInactive"],
  ["delivery_area_uncovered", "areaUncovered"],
  ["delivery_location_required", "locationRequired"],
  ["invalid_coverage", "invalidCoverage"],
  ["invalid_delivery_address", "invalidAddress"],
  ["cart_not_open", "cartNotOpen"],
  ["cart_expired", "cartExpired"],
  ["cart_not_found", "cartNotFound"],
  ["cart_empty", "cartEmpty"],
  ["item_unavailable_at_branch", "itemUnavailable"],
  ["item_unavailable", "itemUnavailable"],
  ["item_not_published", "menuNotPublished"],
  ["menu_not_published", "menuNotPublished"],
  ["item_not_found", "itemNotFound"],
  ["invalid_quantity", "invalidQuantity"],
  ["invalid_price", "invalidPrice"],
  ["payment_unavailable", "paymentUnavailable"],
  ["payment_not_cod_pending", "notCod"],
  ["order_not_found", "orderNotFound"],
  ["invalid_status_transition", "invalidStatus"],
  ["delivery_assignment_required", "assignmentRequired"],
  ["delivery_not_delivered", "deliveryNotDelivered"],
  ["delivery_not_out", "deliveryNotOut"],
  ["variant_required", "variantRequired"],
  ["company_required", "companyRequired"],
  ["_forbidden", "forbidden"],
];

/** Translation key for a known ordering RPC error, or null when the raw message should be shown. */
export function restaurantOrderingErrorKey(message: string): string | null {
  const match = ERROR_KEYS.find(([code]) => message.includes(code));
  return match ? `restaurantOrders.errors.${match[1]}` : null;
}

export function restaurantOrderingAccessDenied(message: string): boolean {
  return message.includes("restaurant_orders_forbidden");
}

export function parseRestaurantOrderDetail(data: unknown): RestaurantOrderDetail | null {
  if (!data || typeof data !== "object") return null;
  const body = data as { order?: unknown; items?: unknown };
  if (!body.order || typeof body.order !== "object") return null;
  const order = body.order as RestaurantOrderRow;
  if (!order.id) return null;
  return {
    order,
    items: Array.isArray(body.items) ? (body.items as RestaurantOrderItemRow[]) : [],
  };
}

export function parseRestaurantCartPrice(data: unknown): RestaurantCartPriceSnapshot | null {
  if (!data || typeof data !== "object") return null;
  const body = data as Partial<RestaurantCartPriceSnapshot>;
  if (body.total == null || body.subtotal == null) return null;
  return {
    currency: typeof body.currency === "string" ? body.currency : "",
    items: Array.isArray(body.items) ? body.items : [],
    subtotal: body.subtotal,
    discount_amount: body.discount_amount ?? 0,
    service_percent: body.service_percent ?? 0,
    service_amount: body.service_amount ?? 0,
    delivery_fee: body.delivery_fee ?? 0,
    tax_mode: body.tax_mode === "inclusive" || body.tax_mode === "exclusive" ? body.tax_mode : null,
    tax_percent: body.tax_percent ?? 0,
    tax_amount: body.tax_amount ?? 0,
    total: body.total,
  };
}

/** True when a new server total differs from the last preview. Missing amounts are not a change. */
export function restaurantDisplayedPriceChanged(
  previousTotal: number | string | null | undefined,
  nextTotal: number | string | null | undefined,
): boolean {
  const previous = restaurantMoneyToMinor(previousTotal ?? null);
  const next = restaurantMoneyToMinor(nextTotal ?? null);
  if (previous == null || next == null) return false;
  return restaurantPriceChanged(previous, next);
}

export function restaurantAddressText(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const parts = Object.values(value).filter((part): part is string => typeof part === "string" && part.trim() !== "");
  return parts.length > 0 ? parts.join(", ") : null;
}
