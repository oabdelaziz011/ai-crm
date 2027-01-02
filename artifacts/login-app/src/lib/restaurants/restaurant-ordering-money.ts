/**
 * Decimal-safe restaurant money helpers.
 * Amounts are tracked as integer minor units (cents) to avoid IEEE-754 drift.
 * When restaurant_settings.cart_ttl_minutes is null, carts expire after
 * RESTAURANT_CART_DEFAULT_TTL_MINUTES (does not write back to settings).
 */

export const RESTAURANT_CART_DEFAULT_TTL_MINUTES = 60;
export const RESTAURANT_ORDERS_VIEW = "restaurant.orders.view";
export const RESTAURANT_ORDERS_MANAGE = "restaurant.orders.manage";

export type RestaurantMoneyMinor = number;

/** Parse a decimal money string/number into minor units. Rejects invalid input. */
export function restaurantMoneyToMinor(value: string | number | null | undefined): RestaurantMoneyMinor | null {
  if (value == null || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return Math.round(value * 100);
  }
  const normalized = value.trim().replace(/,/g, "");
  if (!/^-?\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const negative = normalized.startsWith("-");
  const [wholeRaw, fracRaw = ""] = (negative ? normalized.slice(1) : normalized).split(".");
  const whole = Number(wholeRaw);
  const frac = Number((fracRaw + "00").slice(0, 2));
  if (!Number.isFinite(whole) || !Number.isFinite(frac)) return null;
  const minor = whole * 100 + frac;
  return negative ? -minor : minor;
}

export function restaurantMoneyFromMinor(minor: RestaurantMoneyMinor): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(minor));
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  return `${sign}${whole}.${frac}`;
}

export function restaurantMoneyFromMinorNumber(minor: RestaurantMoneyMinor): number {
  return Number(restaurantMoneyFromMinor(minor));
}

export function addRestaurantMoney(...parts: RestaurantMoneyMinor[]): RestaurantMoneyMinor {
  return parts.reduce((sum, part) => sum + Math.trunc(part), 0);
}

export function multiplyRestaurantMoney(minor: RestaurantMoneyMinor, quantity: number): RestaurantMoneyMinor {
  const qty = Math.trunc(quantity);
  if (!Number.isFinite(qty) || qty < 0) return 0;
  return Math.trunc(minor) * qty;
}

export type RestaurantCartLineInput = {
  basePriceMinor: RestaurantMoneyMinor;
  variantDeltaMinor?: RestaurantMoneyMinor;
  modifierMinors?: readonly RestaurantMoneyMinor[];
  quantity: number;
};

export type RestaurantCartPricingInput = {
  lines: readonly RestaurantCartLineInput[];
  deliveryFeeMinor?: RestaurantMoneyMinor;
  taxMode?: "inclusive" | "exclusive" | null;
  taxPercent?: number | null;
};

export type RestaurantCartPricingBreakdown = {
  lines: Array<{
    unitMinor: RestaurantMoneyMinor;
    lineSubtotalMinor: RestaurantMoneyMinor;
    quantity: number;
  }>;
  subtotalMinor: RestaurantMoneyMinor;
  deliveryFeeMinor: RestaurantMoneyMinor;
  taxMinor: RestaurantMoneyMinor;
  totalMinor: RestaurantMoneyMinor;
  taxMode: "inclusive" | "exclusive" | null;
  taxPercent: number;
  currencyConsistent: true;
};

/**
 * Backend-authoritative pricing shape for unit tests and dashboard preview.
 * Tax: null mode with 0% → no tax added. Exclusive → tax on subtotal+delivery.
 * Inclusive → tax portion is informational only; total stays entered gross + delivery.
 */
export function priceRestaurantCart(input: RestaurantCartPricingInput): RestaurantCartPricingBreakdown {
  const lines = input.lines.map((line) => {
    const modifiers = (line.modifierMinors ?? []).reduce((sum, part) => sum + Math.trunc(part), 0);
    const unitMinor = Math.trunc(line.basePriceMinor) + Math.trunc(line.variantDeltaMinor ?? 0) + modifiers;
    const quantity = Math.max(0, Math.trunc(line.quantity));
    return {
      unitMinor,
      lineSubtotalMinor: unitMinor * quantity,
      quantity,
    };
  });
  const subtotalMinor = lines.reduce((sum, line) => sum + line.lineSubtotalMinor, 0);
  const deliveryFeeMinor = Math.max(0, Math.trunc(input.deliveryFeeMinor ?? 0));
  const taxPercent = Number.isFinite(input.taxPercent) ? Math.min(100, Math.max(0, Number(input.taxPercent))) : 0;
  const taxMode = input.taxMode === "inclusive" || input.taxMode === "exclusive" ? input.taxMode : null;

  let taxMinor = 0;
  let totalMinor = subtotalMinor + deliveryFeeMinor;
  if (taxPercent > 0 && taxMode === "exclusive") {
    taxMinor = Math.round(((subtotalMinor + deliveryFeeMinor) * taxPercent) / 100);
    totalMinor = subtotalMinor + deliveryFeeMinor + taxMinor;
  } else if (taxPercent > 0 && taxMode === "inclusive") {
    // Informational tax included in subtotal; delivery remains untaxed add-on unless exclusive.
    taxMinor = Math.round((subtotalMinor * taxPercent) / (100 + taxPercent));
    totalMinor = subtotalMinor + deliveryFeeMinor;
  }

  return {
    lines,
    subtotalMinor,
    deliveryFeeMinor,
    taxMinor,
    totalMinor,
    taxMode,
    taxPercent,
    currencyConsistent: true,
  };
}

/** Detect whether a repriced total differs from a previously shown total. */
export function restaurantPriceChanged(
  previousTotalMinor: RestaurantMoneyMinor,
  nextTotalMinor: RestaurantMoneyMinor,
): boolean {
  return Math.trunc(previousTotalMinor) !== Math.trunc(nextTotalMinor);
}

export const RESTAURANT_CART_MAX_TTL_MINUTES = 60;

export function resolveRestaurantCartTtlMinutes(settingsTtl: number | null | undefined): number {
  if (typeof settingsTtl === "number" && Number.isInteger(settingsTtl) && settingsTtl > 0) {
    return Math.min(settingsTtl, RESTAURANT_CART_MAX_TTL_MINUTES);
  }
  return RESTAURANT_CART_DEFAULT_TTL_MINUTES;
}
