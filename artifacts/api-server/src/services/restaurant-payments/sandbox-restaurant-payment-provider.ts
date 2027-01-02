/**
 * Local test provider. No external calls and no money.
 * The hosted URL is a plain informational page; only a signed webhook pays an order.
 */
import {
  hexSignaturesMatch,
  hmacHex,
  parseJsonObject,
  type RestaurantPaymentProvider,
  type RestaurantProviderPaymentStatus,
} from "./restaurant-payment-provider.js";

export const SANDBOX_SIGNATURE_HEADER = "x-sandbox-signature";
export const SANDBOX_CHECKOUT_PATH = "/api/public/restaurant-payments/sandbox";

const STATUSES: ReadonlySet<string> = new Set([
  "processing",
  "paid",
  "failed",
  "expired",
  "cancelled",
  "refunded",
  "partially_refunded",
]);

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function createSandboxRestaurantPaymentProvider(
  options: { publicBaseUrl?: string } = {},
): RestaurantPaymentProvider {
  const baseUrl = (options.publicBaseUrl ?? "").replace(/\/+$/, "");

  return {
    key: "sandbox",

    async verifyAccount(credentials) {
      if (credentials.mode !== "test") return { ok: false, error: "sandbox_live_not_allowed" };
      if (!credentials.webhookSecret) return { ok: false, error: "sandbox_webhook_secret_missing" };
      return { ok: true };
    },

    async createCheckout(_credentials, request) {
      return {
        providerOrderRef: `sandbox-order-${request.attemptId}`,
        checkoutUrl: `${baseUrl}${SANDBOX_CHECKOUT_PATH}/${request.attemptId}`,
      };
    },

    async cancelCheckout() {
      return { cancelled: true, reason: "sandbox_session_closed" };
    },

    async reconcileCheckout(_credentials, request) {
      if (request.checkoutUrl) {
        return {
          outcome: "open",
          providerOrderRef: request.providerOrderRef,
          checkoutUrl: request.checkoutUrl,
          providerTxnRef: null,
        };
      }
      return { outcome: "none", providerOrderRef: request.providerOrderRef, checkoutUrl: null, providerTxnRef: null };
    },

    verifyWebhook(credentials, request) {
      if (!credentials.webhookSecret) return { ok: false, reason: "missing_secret" };
      const header = request.headers[SANDBOX_SIGNATURE_HEADER];
      const signature = (Array.isArray(header) ? header[0] : header)?.replace(/^sha256=/i, "");
      const expected = hmacHex("sha256", credentials.webhookSecret, request.rawBody);
      if (!signature || !hexSignaturesMatch(expected, signature)) {
        return { ok: false, reason: "invalid_signature" };
      }

      const body = parseJsonObject(request.rawBody);
      const eventId = text(body?.eventId);
      const status = text(body?.status);
      const attemptId = text(body?.attemptId);
      if (!body || !eventId || !status || !STATUSES.has(status) || !attemptId) {
        return { ok: false, reason: "invalid_payload" };
      }
      const cents = body.amountCents;
      return {
        ok: true,
        event: {
          eventId,
          status: status as RestaurantProviderPaymentStatus,
          amount: typeof cents === "number" && Number.isInteger(cents) ? cents / 100 : null,
          currency: text(body.currency),
          attemptId,
          providerOrderRef: null,
          providerTxnRef: text(body.transactionId),
          payload: { provider: "sandbox", status },
        },
      };
    },

    async refund(_credentials, request) {
      return { outcome: "succeeded", providerRefundRef: `sandbox-refund-${request.refundId}` };
    },
  };
}
