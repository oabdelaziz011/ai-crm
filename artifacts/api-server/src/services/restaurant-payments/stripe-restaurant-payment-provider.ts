/**
 * Stripe Checkout for the company's own merchant account.
 * Test keys are required in test mode. Live keys are used only when the
 * connection is explicitly saved in live mode and later verified.
 * Card details stay on Stripe's hosted page.
 */
import { timingSafeEqual } from "node:crypto";
import {
  hmacHex,
  parseJsonObject,
  RestaurantPaymentProviderError,
  type RestaurantMerchantCredentials,
  type RestaurantPaymentProvider,
  type RestaurantProviderPaymentStatus,
} from "./restaurant-payment-provider.js";

const STRIPE_API = "https://api.stripe.com/v1";
const REQUEST_TIMEOUT_MS = 15_000;
const SIGNATURE_TOLERANCE_SECONDS = 300;
const TWO_DECIMAL_CURRENCIES = new Set(["EGP", "USD", "SAR", "AED", "EUR", "GBP"]);

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;
}

function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "");
}

function accountSecret(credentials: RestaurantMerchantCredentials): string {
  const key = String(credentials.apiKey ?? "").trim();
  const pattern = credentials.mode === "live" ? /^(sk|rk)_live_[A-Za-z0-9_]+$/ : /^(sk|rk)_test_[A-Za-z0-9_]+$/;
  if (!pattern.test(key)) {
    throw new RestaurantPaymentProviderError(credentials.mode === "live" ? "stripe_live_key_required" : "stripe_test_key_required");
  }
  return key;
}

function returnBaseUrl(): string {
  return String(process.env.VITE_APP_ORIGIN || process.env.PUBLIC_APP_ORIGIN || "http://localhost:5180")
    .trim()
    .replace(/\/+$/, "");
}

async function stripeRequest(
  credentials: RestaurantMerchantCredentials,
  path: string,
  init: { method: "GET" | "POST"; body?: URLSearchParams; idempotencyKey?: string },
  fetchImpl: typeof fetch,
): Promise<Json> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${STRIPE_API}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${accountSecret(credentials)}`,
        ...(init.body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        ...(init.idempotencyKey ? { "Idempotency-Key": init.idempotencyKey } : {}),
      },
      body: init.body,
      signal: controller.signal,
    });
    const payload = asRecord(await response.json().catch(() => null));
    if (!response.ok || !payload) {
      throw new RestaurantPaymentProviderError(response.status === 401 ? "stripe_auth_failed" : "stripe_request_failed");
    }
    return payload;
  } catch (error) {
    if (error instanceof RestaurantPaymentProviderError) throw error;
    throw new RestaurantPaymentProviderError("stripe_request_failed");
  } finally {
    clearTimeout(timer);
  }
}

function signaturesMatch(expected: string, received: string): boolean {
  const left = Buffer.from(expected, "utf8");
  const right = Buffer.from(received, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function stripeStatus(eventType: string, object: Json): RestaurantProviderPaymentStatus | null {
  if (eventType === "checkout.session.completed" || eventType === "checkout.session.async_payment_succeeded") {
    return object.payment_status === "paid" ? "paid" : null;
  }
  if (eventType === "checkout.session.expired") return "expired";
  if (eventType === "checkout.session.async_payment_failed") return "failed";
  if (eventType === "charge.refunded") {
    const amount = Number(object.amount);
    const refunded = Number(object.amount_refunded);
    if (!Number.isFinite(amount) || !Number.isFinite(refunded) || refunded <= 0) return null;
    return refunded >= amount ? "refunded" : "partially_refunded";
  }
  return null;
}

export function createStripeRestaurantPaymentProvider(
  options: { fetchImpl?: typeof fetch } = {},
): RestaurantPaymentProvider {
  const fetchImpl = options.fetchImpl ?? fetch;

  async function accountCurrency(credentials: RestaurantMerchantCredentials): Promise<string> {
    const account = await stripeRequest(credentials, "/account", { method: "GET" }, fetchImpl);
    const currency = String(account.default_currency ?? "").trim().toUpperCase();
    if (!TWO_DECIMAL_CURRENCIES.has(currency)) {
      throw new RestaurantPaymentProviderError("stripe_currency_unsupported");
    }
    return currency;
  }

  return {
    key: "stripe",

    async verifyAccount(credentials) {
      try {
        if (credentials.mode !== "test" && credentials.mode !== "live") return { ok: false, error: "stripe_mode_invalid" };
        if (!credentials.enabledMethods.includes("card")) return { ok: false, error: "stripe_card_method_required" };
        if (!credentials.webhookSecret?.trim()) return { ok: false, error: "stripe_webhook_secret_missing" };
        await accountCurrency(credentials);
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof RestaurantPaymentProviderError ? error.code : "stripe_verification_failed",
        };
      }
    },

    async readVerifiedCurrency(credentials) {
      return accountCurrency(credentials);
    },

    async cancelCheckout(credentials, request) {
      const sessionId = String(request.providerOrderRef ?? "").trim();
      if (!sessionId) return { cancelled: false, reason: "stripe_session_reference_missing" };
      try {
        const session = await stripeRequest(
          credentials,
          `/checkout/sessions/${encodeURIComponent(sessionId)}/expire`,
          { method: "POST" },
          fetchImpl,
        );
        const status = String(session.status ?? "");
        if (status === "expired") return { cancelled: true, reason: "stripe_session_expired" };
        if (String(session.payment_status ?? "") === "paid" || status === "complete") {
          return { cancelled: false, reason: "stripe_session_already_paid" };
        }
        return { cancelled: false, reason: "stripe_session_not_expired" };
      } catch {
        try {
          const current = await stripeRequest(
            credentials,
            `/checkout/sessions/${encodeURIComponent(sessionId)}`,
            { method: "GET" },
            fetchImpl,
          );
          if (String(current.status ?? "") === "expired") {
            return { cancelled: true, reason: "stripe_session_expired" };
          }
        } catch {
          // The original expire failure is reported below.
        }
        return { cancelled: false, reason: "stripe_session_expire_failed" };
      }
    },

    async reconcileCheckout(credentials, request) {
      const sessionId = String(request.providerOrderRef ?? "").trim();
      if (!sessionId) {
        return { outcome: "unknown", providerOrderRef: null, checkoutUrl: request.checkoutUrl, providerTxnRef: null };
      }
      try {
        const session = await stripeRequest(
          credentials,
          `/checkout/sessions/${encodeURIComponent(sessionId)}`,
          { method: "GET" },
          fetchImpl,
        );
        const status = String(session.status ?? "");
        const paymentStatus = String(session.payment_status ?? "");
        const checkoutUrl = typeof session.url === "string" ? session.url : request.checkoutUrl;
        const providerTxnRef = typeof session.payment_intent === "string" ? session.payment_intent : null;
        if (paymentStatus === "paid" || status === "complete") {
          return { outcome: "paid", providerOrderRef: sessionId, checkoutUrl, providerTxnRef };
        }
        if (status === "open") {
          return { outcome: "open", providerOrderRef: sessionId, checkoutUrl, providerTxnRef };
        }
        return { outcome: "none", providerOrderRef: sessionId, checkoutUrl: null, providerTxnRef };
      } catch {
        return { outcome: "unknown", providerOrderRef: sessionId, checkoutUrl: request.checkoutUrl, providerTxnRef: null };
      }
    },

    async createCheckout(credentials, request) {
      if (credentials.mode !== "test" && credentials.mode !== "live") {
        throw new RestaurantPaymentProviderError("stripe_mode_invalid");
      }
      const currency = request.currency.trim().toUpperCase();
      const supported = await accountCurrency(credentials);
      if (!TWO_DECIMAL_CURRENCIES.has(currency) || currency !== supported) {
        throw new RestaurantPaymentProviderError("stripe_currency_unsupported");
      }
      if (!Number.isInteger(request.amountCents) || request.amountCents <= 0) {
        throw new RestaurantPaymentProviderError("stripe_amount_invalid");
      }
      const base = returnBaseUrl();
      const body = new URLSearchParams();
      body.set("mode", "payment");
      body.set("success_url", `${base}/payment-return?status=success&session_id={CHECKOUT_SESSION_ID}`);
      body.set("cancel_url", `${base}/payment-return?status=cancel`);
      body.set("client_reference_id", request.attemptId);
      body.set("metadata[attempt_id]", request.attemptId);
      body.set("payment_intent_data[metadata][attempt_id]", request.attemptId);
      body.set("payment_method_types[0]", "card");
      body.set("line_items[0][quantity]", "1");
      body.set("line_items[0][price_data][currency]", currency.toLowerCase());
      body.set("line_items[0][price_data][unit_amount]", String(request.amountCents));
      body.set("line_items[0][price_data][product_data][name]", request.orderNumber || "ValueOR payment");
      body.set("expires_at", String(Math.floor(Date.now() / 1000) + Math.max(1800, request.expiresInSeconds)));
      if (request.customer.email) body.set("customer_email", request.customer.email);

      const session = await stripeRequest(
        credentials,
        "/checkout/sessions",
        { method: "POST", body, idempotencyKey: request.attemptId },
        fetchImpl,
      );
      const checkoutUrl = typeof session.url === "string" ? session.url : "";
      const providerOrderRef = typeof session.id === "string" ? session.id : "";
      if (!checkoutUrl || !providerOrderRef) throw new RestaurantPaymentProviderError("stripe_checkout_failed");
      return { providerOrderRef, checkoutUrl };
    },

    verifyWebhook(credentials, request) {
      const secret = credentials.webhookSecret?.trim() ?? "";
      if (!secret) return { ok: false, reason: "missing_secret" };
      const signatureHeader = headerValue(request.headers, "stripe-signature");
      const parts = signatureHeader.split(",").map((part) => part.trim());
      const timestamp = parts.find((part) => part.startsWith("t="))?.slice(2) ?? "";
      const signatures = parts.filter((part) => part.startsWith("v1=")).map((part) => part.slice(3));
      const age = Math.abs(Date.now() / 1000 - Number(timestamp));
      if (!timestamp || signatures.length === 0 || !Number.isFinite(age) || age > SIGNATURE_TOLERANCE_SECONDS) {
        return { ok: false, reason: "invalid_signature" };
      }
      const expected = hmacHex("sha256", secret, `${timestamp}.${request.rawBody.toString("utf8")}`);
      if (!signatures.some((signature) => signaturesMatch(expected, signature))) {
        return { ok: false, reason: "invalid_signature" };
      }
      const body = parseJsonObject(request.rawBody);
      if (!body) return { ok: false, reason: "invalid_payload" };
      const eventType = String(body.type ?? "");
      const object = asRecord(asRecord(body.data)?.object);
      if (!object) return { ok: false, reason: "invalid_payload" };
      const status = stripeStatus(eventType, object);
      if (!status) return { ok: true, event: null };
      const metadata = asRecord(object.metadata) ?? {};
      const amountMinor = Number(object.amount_total ?? object.amount);
      const currency = String(object.currency ?? "").trim().toUpperCase();
      return {
        ok: true,
        event: {
          eventId: String(body.id ?? ""),
          status,
          amount: Number.isFinite(amountMinor) ? amountMinor / 100 : null,
          currency: /^[A-Z]{3}$/.test(currency) ? currency : null,
          attemptId: String(object.client_reference_id ?? metadata.attempt_id ?? "").trim() || null,
          providerOrderRef: String(object.id ?? "").trim() || null,
          providerTxnRef: String(object.payment_intent ?? object.id ?? "").trim() || null,
          payload: {
            type: eventType,
            status,
            currency: currency || null,
          },
        },
      };
    },

    async refund(credentials, request) {
      const reference = request.providerTxnRef.trim();
      if (!reference) return { outcome: "failed", error: "stripe_refund_reference_missing" };
      const body = new URLSearchParams();
      if (reference.startsWith("pi_")) body.set("payment_intent", reference);
      else body.set("charge", reference);
      body.set("amount", String(request.amountCents));
      try {
        const refund = await stripeRequest(
          credentials,
          "/refunds",
          { method: "POST", body, idempotencyKey: request.refundId },
          fetchImpl,
        );
        const id = String(refund.id ?? "").trim();
        const status = String(refund.status ?? "");
        if (id && (status === "succeeded" || status === "pending")) {
          return status === "succeeded"
            ? { outcome: "succeeded", providerRefundRef: id }
            : { outcome: "unknown" };
        }
        return { outcome: "failed", error: "stripe_refund_declined" };
      } catch {
        return { outcome: "unknown" };
      }
    },
  };
}
