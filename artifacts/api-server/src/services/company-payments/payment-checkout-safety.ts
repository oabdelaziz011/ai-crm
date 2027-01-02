/**
 * Shared checkout safety for restaurant, products, and reservations.
 * Uses the existing provider adapters. Does not open a second payable session
 * while a previous checkout is still usable or its outcome is unknown.
 */
import {
  RestaurantPaymentProviderError,
  type RestaurantCheckoutReconcileResult,
  type RestaurantMerchantCredentials,
  type RestaurantPaymentProvider,
} from "../restaurant-payments/restaurant-payment-provider.js";

const UNKNOWN_CODES = new Set([
  "paymob_unreachable",
  "stripe_request_failed",
  "stripe_checkout_failed",
  "paymob_order_failed",
  "paymob_payment_key_failed",
]);

export function checkoutOutcomeUnknown(code: string): boolean {
  if (UNKNOWN_CODES.has(code)) return true;
  return /_(?:failed|lookup_failed)_5\d\d$/.test(code) || code.endsWith("_unreachable");
}

export function checkoutErrorCode(error: unknown): string | null {
  return error instanceof RestaurantPaymentProviderError ? error.code : null;
}

export async function reconcileProviderCheckout(
  provider: RestaurantPaymentProvider,
  credentials: RestaurantMerchantCredentials,
  request: { attemptId: string; providerOrderRef: string | null; checkoutUrl: string | null },
): Promise<RestaurantCheckoutReconcileResult> {
  if (!provider.reconcileCheckout) {
    return {
      outcome: request.checkoutUrl || request.providerOrderRef ? "unknown" : "none",
      providerOrderRef: request.providerOrderRef,
      checkoutUrl: request.checkoutUrl,
      providerTxnRef: null,
    };
  }
  try {
    return await provider.reconcileCheckout(credentials, request);
  } catch {
    return {
      outcome: "unknown",
      providerOrderRef: request.providerOrderRef,
      checkoutUrl: request.checkoutUrl,
      providerTxnRef: null,
    };
  }
}

export async function invalidateProviderCheckout(
  provider: RestaurantPaymentProvider,
  credentials: RestaurantMerchantCredentials,
  request: { attemptId: string; providerOrderRef: string | null; checkoutUrl: string | null },
  expiresAtMs: number,
  now: number,
): Promise<{ cancelled: boolean; reason: string }> {
  if (expiresAtMs > 0 && expiresAtMs <= now) {
    return { cancelled: true, reason: "checkout_already_expired" };
  }
  if (!provider.cancelCheckout) {
    return { cancelled: false, reason: "provider_cancel_unsupported" };
  }
  try {
    return await provider.cancelCheckout(credentials, request);
  } catch {
    return { cancelled: false, reason: "provider_cancel_failed" };
  }
}
