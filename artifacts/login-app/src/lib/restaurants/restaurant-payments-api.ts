/**
 * Staff calls to the api-server routes that talk to a restaurant's own payment
 * provider. Merchant keys never pass through these requests or responses.
 */
import { resolveAuthenticatedApiBase } from "@/lib/api-server/normalize-api-base";
import { supabase } from "@/lib/supabase";

async function postRestaurantPayments<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const base = resolveAuthenticatedApiBase();
  if (!base) throw new Error("API_SERVER_NOT_CONFIGURED");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(`${base}/restaurant-payments${path}`, {
    method: "POST",
    headers,
    credentials: "include",
    body: JSON.stringify(body),
  });
  const payload = (await response.json().catch(() => ({}))) as T & {
    code?: string;
    error?: string;
    message?: string;
  };
  if (!response.ok) {
    throw new Error(payload.code ?? payload.error ?? payload.message ?? `request_failed_${response.status}`);
  }
  return payload;
}

export function verifyRestaurantMerchantAccount(companyId: string) {
  return postRestaurantPayments<{ verified: boolean; error: string | null }>("/account/verify", { companyId });
}

export function createRestaurantPaymentLink(companyId: string, orderId: string, replace = false) {
  return postRestaurantPayments<{ checkoutUrl: string; expiresAt: string }>(
    `/orders/${encodeURIComponent(orderId)}/payment-link`,
    {
      companyId,
      idempotencyKey: `staff:${orderId}:${crypto.randomUUID()}`,
      returnUrl: `${window.location.origin}/dashboard/restaurant-orders`,
      replace,
    },
  );
}

export function refundRestaurantOrder(companyId: string, orderId: string, amount: number, reason: string | null) {
  return postRestaurantPayments<{ refundId: string; status: string }>(
    `/orders/${encodeURIComponent(orderId)}/refunds`,
    {
      companyId,
      amount,
      reason,
      idempotencyKey: `refund:${orderId}:${crypto.randomUUID()}`,
    },
  );
}

/** Address the restaurant registers with its provider for payment notifications. */
export function restaurantPaymentWebhookUrl(companyId: string, provider: string): string | null {
  const base = resolveAuthenticatedApiBase();
  if (!base) return null;
  const absolute = base.startsWith("http") ? base : `${window.location.origin}${base}`;
  return `${absolute}/restaurant-payments/webhooks/${provider}/${companyId}`;
}
