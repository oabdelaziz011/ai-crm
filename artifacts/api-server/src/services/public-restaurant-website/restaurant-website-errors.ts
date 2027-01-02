const ERROR_STATUS: Record<string, number> = {
  branch_not_accepting: 409,
  branch_not_found: 400,
  cart_branch_locked: 409,
  cart_empty: 409,
  cart_exists: 409,
  cart_expired: 409,
  cart_forbidden: 403,
  cart_not_found: 404,
  cart_not_open: 409,
  cart_required: 409,
  csrf_invalid: 403,
  currency_invalid: 400,
  currency_mismatch: 400,
  currency_unavailable: 409,
  delivery_disabled: 409,
  delivery_zone_inactive: 400,
  delivery_zone_required: 400,
  delivery_area_uncovered: 400,
  delivery_location_required: 400,
  duplicate_modifier: 400,
  fulfillment_required: 400,
  idempotency_key_reused: 409,
  invalid_branch: 400,
  invalid_delivery_address: 400,
  invalid_fulfillment_method: 400,
  invalid_guest_contact: 400,
  invalid_idempotency_key: 400,
  invalid_language: 400,
  invalid_payment_method: 400,
  invalid_price: 400,
  invalid_quantity: 400,
  invalid_request: 400,
  invalid_slug: 400,
  item_not_found: 404,
  item_not_published: 409,
  item_unavailable: 409,
  item_unavailable_at_branch: 409,
  menu_not_published: 409,
  modifier_forbidden: 400,
  modifier_selection_invalid: 400,
  modifier_unavailable: 409,
  module_disabled: 409,
  not_restaurant_menu: 400,
  order_forbidden: 403,
  order_not_found: 404,
  origin_rejected: 403,
  payment_unavailable: 409,
  pickup_disabled: 409,
  restaurant_closed: 409,
  restaurant_schedule_unavailable: 409,
  session_expired: 401,
  session_required: 401,
  session_slug_mismatch: 403,
  variant_forbidden: 400,
  variant_required: 400,
  variant_selection_invalid: 400,
  variant_unavailable: 409,
  website_unavailable: 404,
};

export class RestaurantWebsiteError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = "RestaurantWebsiteError";
    this.status = status;
    this.code = code;
  }
}

export function matchRestaurantWebsiteErrorCode(message: string): string | null {
  const trimmed = message.trim();
  if (ERROR_STATUS[trimmed]) return trimmed;
  const codes = Object.keys(ERROR_STATUS).sort((left, right) => right.length - left.length);
  return codes.find((code) => trimmed.includes(code)) ?? null;
}

export function restaurantWebsiteErrorFromMessage(message: string): RestaurantWebsiteError {
  const code = matchRestaurantWebsiteErrorCode(message);
  if (!code) return new RestaurantWebsiteError(503, "unavailable");
  return new RestaurantWebsiteError(ERROR_STATUS[code] ?? 400, code);
}
