/**
 * Paymob Accept (hosted iframe) with the restaurant's own merchant account.
 * Auth token -> ecommerce order -> payment key -> iframe URL.
 * Credentials come only from the merchant record passed in; no environment keys.
 */
import {
  hexSignaturesMatch,
  hmacHex,
  parseJsonObject,
  RestaurantPaymentProviderError,
  type RestaurantMerchantCredentials,
  type RestaurantPaymentProvider,
  type RestaurantProviderPaymentStatus,
} from "./restaurant-payment-provider.js";
import { paymobApiBaseUrl } from "../company-payments/payment-provider-routing.js";

export const PAYMOB_BASE_URL = "https://accept.paymob.com/api";
const REQUEST_TIMEOUT_MS = 15_000;

/** Order of the transaction callback HMAC, as published by Paymob. */
export const PAYMOB_HMAC_FIELDS = [
  "amount_cents",
  "created_at",
  "currency",
  "error_occured",
  "has_parent_transaction",
  "id",
  "integration_id",
  "is_3d_secure",
  "is_auth",
  "is_capture",
  "is_refunded",
  "is_standalone_payment",
  "is_voided",
  "order.id",
  "owner",
  "pending",
  "source_data.pan",
  "source_data.sub_type",
  "source_data.type",
  "success",
] as const;

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;
}

function readPath(source: Json, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => asRecord(value)?.[key], source);
}

/** Null when a signed field is absent, so a partial payload never verifies. */
export function paymobHmacPayload(transaction: Json): string | null {
  let joined = "";
  for (const field of PAYMOB_HMAC_FIELDS) {
    const value = readPath(transaction, field);
    if (value === undefined || (value !== null && typeof value === "object")) return null;
    joined += value === null ? "" : String(value);
  }
  return joined;
}

function isTrue(value: unknown): boolean {
  return value === true || value === "true";
}

/** Failed refund child. Capture and void failures stay outside this path. */
function failedRefundOf(transaction: Json): { providerTxnRef: string; amount: number | null } | null {
  if (!isTrue(transaction.has_parent_transaction)) return null;
  if (isTrue(transaction.pending) || isTrue(transaction.success)) return null;
  if (isTrue(transaction.is_capture) || isTrue(transaction.is_voided) || isTrue(transaction.is_refunded)) return null;
  const transactionId = String(transaction.id ?? "").trim();
  if (!transactionId) return null;
  const cents = Number(transaction.amount_cents);
  return {
    providerTxnRef: transactionId,
    amount: Number.isInteger(cents) ? cents / 100 : null,
  };
}

/** Null when the transaction must not change the payment. */
function paymentStatusOf(transaction: Json): RestaurantProviderPaymentStatus | null {
  const child = isTrue(transaction.has_parent_transaction);
  const success = isTrue(transaction.success);
  if (child) {
    // A failed capture, void or refund never changes the original payment.
    if (!success || isTrue(transaction.pending)) return null;
    // Only is_refunded is covered by the Paymob HMAC. Unsigned is_refund must not change payment state.
    if (isTrue(transaction.is_refunded)) return "refunded";
    return isTrue(transaction.is_capture) ? "paid" : null;
  }
  // The original transaction is re-sent after a refund; the refund has its own callback.
  if (isTrue(transaction.is_refunded)) return null;
  if (isTrue(transaction.is_voided)) return "cancelled";
  if (isTrue(transaction.pending)) return "processing";
  if (!success) return "failed";
  // Authorization without capture has not taken the money yet.
  if (isTrue(transaction.is_auth) && !isTrue(transaction.is_capture)) return "processing";
  return "paid";
}

function configValue(config: Json, key: string): string {
  return String(config[key] ?? "").trim();
}

function integrationId(config: Json): number {
  const raw = configValue(config, "integration_id") || configValue(config, "integration_ids").split(",")[0]?.trim();
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw new RestaurantPaymentProviderError("paymob_integration_id_invalid");
  }
  return id;
}

function iframeId(config: Json): string {
  const id = configValue(config, "iframe_id");
  if (!/^[0-9]{1,18}$/.test(id)) throw new RestaurantPaymentProviderError("paymob_iframe_id_invalid");
  return id;
}

/** Paymob requires every billing field; unknown ones are sent as "NA". */
function billingData(customer: { name: string | null; phone: string | null; email: string | null }) {
  const [first, ...rest] = (customer.name ?? "").trim().split(/\s+/).filter(Boolean);
  return {
    first_name: first ?? "NA",
    last_name: rest.join(" ") || "NA",
    email: customer.email?.trim() || "NA",
    phone_number: customer.phone?.trim() || "NA",
    apartment: "NA",
    floor: "NA",
    street: "NA",
    building: "NA",
    shipping_method: "NA",
    postal_code: "NA",
    city: "NA",
    country: "NA",
    state: "NA",
  };
}

export function createPaymobRestaurantPaymentProvider(
  options: { fetchImpl?: typeof fetch } = {},
): RestaurantPaymentProvider {
  function baseUrl(credentials?: RestaurantMerchantCredentials): string {
    return credentials ? paymobApiBaseUrl(credentials.countryCode) : PAYMOB_BASE_URL;
  }

  async function post(
    path: string,
    body: Json,
    credentials?: RestaurantMerchantCredentials,
  ): Promise<{ status: number; body: Json }> {
    const fetchImpl = options.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl(credentials)}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new RestaurantPaymentProviderError("paymob_unreachable");
    }
    let parsed: Json = {};
    try {
      parsed = asRecord(await response.json()) ?? {};
    } catch {
      // Non-JSON answers are handled through the status code.
    }
    return { status: response.status, body: parsed };
  }

  async function postOk(
    path: string,
    body: Json,
    step: string,
    credentials?: RestaurantMerchantCredentials,
  ): Promise<Json> {
    const result = await post(path, body, credentials);
    if (result.status < 200 || result.status >= 300) {
      throw new RestaurantPaymentProviderError(`paymob_${step}_failed_${result.status}`);
    }
    return result.body;
  }

  async function getJson(
    path: string,
    credentials?: RestaurantMerchantCredentials,
  ): Promise<{ status: number; body: Json }> {
    const fetchImpl = options.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl(credentials)}${path}`, {
        method: "GET",
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new RestaurantPaymentProviderError("paymob_unreachable");
    }
    let parsed: Json = {};
    try {
      parsed = asRecord(await response.json()) ?? {};
    } catch {
      // Non-JSON answers are handled through the status code.
    }
    return { status: response.status, body: parsed };
  }

  /** Paymob payment keys must use the integration currency. Amounts are never converted. */
  async function integrationCurrency(
    token: string,
    integration: number,
    credentials: RestaurantMerchantCredentials,
  ): Promise<string> {
    const result = await getJson(
      `/ecommerce/integrations/${integration}?token=${encodeURIComponent(token)}`,
      credentials,
    );
    if (result.status < 200 || result.status >= 300) {
      throw new RestaurantPaymentProviderError("paymob_integration_lookup_failed");
    }
    const currency = String(result.body.currency ?? "").trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
      throw new RestaurantPaymentProviderError("paymob_integration_lookup_failed");
    }
    return currency;
  }

  async function authToken(credentials: RestaurantMerchantCredentials): Promise<string> {
    if (!credentials.apiKey) throw new RestaurantPaymentProviderError("paymob_api_key_missing");
    const body = await postOk("/auth/tokens", { api_key: credentials.apiKey }, "auth", credentials);
    if (typeof body.token !== "string" || !body.token) {
      throw new RestaurantPaymentProviderError("paymob_auth_failed");
    }
    return body.token;
  }

  return {
    key: "paymob",

    async verifyAccount(credentials) {
      try {
        if (credentials.mode !== "test" && credentials.mode !== "live") {
          return { ok: false, error: "paymob_mode_invalid" };
        }
        if (!credentials.enabledMethods.includes("card")) {
          return { ok: false, error: "paymob_card_method_required" };
        }
        if (!credentials.hmacSecret) return { ok: false, error: "paymob_hmac_secret_missing" };
        // Paymob Accept has no HMAC challenge API. This only proves the stored
        // secret can sign. A later signed callback is what proves the secret matches.
        const probe = hmacHex("sha512", credentials.hmacSecret, "valueor-paymob-hmac-probe");
        if (!/^[0-9a-f]{128}$/.test(probe)) return { ok: false, error: "paymob_hmac_secret_invalid" };
        const integration = integrationId(credentials.publicConfig);
        iframeId(credentials.publicConfig);
        const token = await authToken(credentials);
        await integrationCurrency(token, integration, credentials);
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof RestaurantPaymentProviderError ? error.code : "paymob_verification_failed",
        };
      }
    },

    async readVerifiedCurrency(credentials) {
      const integration = integrationId(credentials.publicConfig);
      const token = await authToken(credentials);
      return integrationCurrency(token, integration, credentials);
    },

    async cancelCheckout() {
      // Accept payment keys stay payable until their own expiration. There is no
      // reliable unpaid-session cancel, so replacement must wait or be refused.
      return { cancelled: false, reason: "paymob_unpaid_session_cancel_unsupported" };
    },

    async reconcileCheckout(credentials, request) {
      try {
        const token = await authToken(credentials);
        let order: Json | null = null;
        if (request.providerOrderRef) {
          const result = await getJson(
            `/ecommerce/orders/${encodeURIComponent(request.providerOrderRef)}?token=${encodeURIComponent(token)}`,
            credentials,
          );
          if (result.status === 404) {
            return { outcome: "none", providerOrderRef: request.providerOrderRef, checkoutUrl: null, providerTxnRef: null };
          }
          if (result.status < 200 || result.status >= 300) {
            return { outcome: "unknown", providerOrderRef: request.providerOrderRef, checkoutUrl: request.checkoutUrl, providerTxnRef: null };
          }
          order = result.body;
        } else {
          const inquiry = await post(
            "/ecommerce/orders/transaction_inquiry",
            { auth_token: token, merchant_order_id: request.attemptId },
            credentials,
          );
          if (inquiry.status === 404) {
            return { outcome: "none", providerOrderRef: null, checkoutUrl: null, providerTxnRef: null };
          }
          if (inquiry.status < 200 || inquiry.status >= 300) {
            return { outcome: "unknown", providerOrderRef: null, checkoutUrl: request.checkoutUrl, providerTxnRef: null };
          }
          order = inquiry.body;
        }
        const providerOrderRef = String(order.id ?? request.providerOrderRef ?? "").trim() || request.providerOrderRef;
        const paid = isTrue(order.paid_amount_cents) || Number(order.paid_amount_cents) > 0 || isTrue(order.is_payment_locked);
        const txn = asRecord(Array.isArray(order.transactions) ? order.transactions[0] : null);
        const providerTxnRef = txn ? String(txn.id ?? "").trim() || null : null;
        if (paid) {
          return { outcome: "paid", providerOrderRef, checkoutUrl: request.checkoutUrl, providerTxnRef };
        }
        if (providerOrderRef) {
          return { outcome: "open", providerOrderRef, checkoutUrl: request.checkoutUrl, providerTxnRef };
        }
        return { outcome: "none", providerOrderRef: null, checkoutUrl: null, providerTxnRef: null };
      } catch {
        return { outcome: "unknown", providerOrderRef: request.providerOrderRef, checkoutUrl: request.checkoutUrl, providerTxnRef: null };
      }
    },

    async createCheckout(credentials, request) {
      // Regional hosts follow the merchant country. The API key and integration id select the mode.
      if (credentials.mode !== "test" && credentials.mode !== "live") {
        throw new RestaurantPaymentProviderError("paymob_mode_invalid");
      }
      const integration = integrationId(credentials.publicConfig);
      const iframe = iframeId(credentials.publicConfig);
      const token = await authToken(credentials);
      const requestedCurrency = request.currency.trim().toUpperCase();
      const supportedCurrency = await integrationCurrency(token, integration, credentials);
      if (!/^[A-Z]{3}$/.test(requestedCurrency) || requestedCurrency !== supportedCurrency) {
        throw new RestaurantPaymentProviderError("paymob_currency_unsupported");
      }
      const amountCents = String(request.amountCents);

      const order = await postOk(
        "/ecommerce/orders",
        {
          auth_token: token,
          delivery_needed: "false",
          amount_cents: amountCents,
          currency: requestedCurrency,
          merchant_order_id: request.attemptId,
          items: [],
        },
        "order",
        credentials,
      );
      const providerOrderRef = String(order.id ?? "").trim();
      if (!providerOrderRef) throw new RestaurantPaymentProviderError("paymob_order_failed");

      // Legacy Accept payment_keys does not take notification_url or redirection_url.
      // The merchant registers the company webhook URL on the Paymob integration.
      const key = await postOk(
        "/acceptance/payment_keys",
        {
          auth_token: token,
          amount_cents: amountCents,
          expiration: request.expiresInSeconds,
          order_id: providerOrderRef,
          billing_data: billingData(request.customer),
          currency: requestedCurrency,
          integration_id: integration,
          lock_order_when_paid: "true",
        },
        "payment_key",
        credentials,
      );
      if (typeof key.token !== "string" || !key.token) {
        throw new RestaurantPaymentProviderError("paymob_payment_key_failed");
      }
      return {
        providerOrderRef,
        checkoutUrl: `${baseUrl(credentials)}/acceptance/iframes/${iframe}?payment_token=${encodeURIComponent(key.token)}`,
      };
    },

    verifyWebhook(credentials, request) {
      if (!credentials.hmacSecret) return { ok: false, reason: "missing_secret" };
      const body = parseJsonObject(request.rawBody);
      if (!body) return { ok: false, reason: "invalid_payload" };
      // Card-token callbacks use another signature and never change an order.
      if (typeof body.type === "string" && body.type !== "TRANSACTION") return { ok: true, event: null };

      const transaction = asRecord(body.obj);
      if (!transaction) return { ok: false, reason: "invalid_payload" };
      const received = typeof request.query.hmac === "string" ? request.query.hmac : body.hmac;
      const payload = paymobHmacPayload(transaction);
      if (payload === null || typeof received !== "string" || !received) {
        return { ok: false, reason: "invalid_signature" };
      }
      if (!hexSignaturesMatch(hmacHex("sha512", credentials.hmacSecret, payload), received)) {
        return { ok: false, reason: "invalid_signature" };
      }

      const configuredIntegration = (
        configValue(credentials.publicConfig, "integration_id") ||
        configValue(credentials.publicConfig, "integration_ids").split(",")[0]?.trim() ||
        ""
      );
      const callbackIntegration = String(transaction.integration_id ?? "").trim();
      if (!configuredIntegration || !callbackIntegration || configuredIntegration !== callbackIntegration) {
        return { ok: true, event: null };
      }

      const refundFailure = failedRefundOf(transaction);
      const status = paymentStatusOf(transaction);
      if (!status) return { ok: true, event: null, refundFailure };
      const transactionId = String(transaction.id);
      const cents = Number(transaction.amount_cents);
      return {
        ok: true,
        event: {
          // One Paymob transaction can be pending first and succeed later.
          eventId: `${transactionId}:${status}`,
          status,
          amount: Number.isInteger(cents) ? cents / 100 : null,
          currency: String(transaction.currency ?? "").trim() || null,
          attemptId: null,
          // order.id is covered by the signature; merchant_order_id is not.
          providerOrderRef: String(readPath(transaction, "order.id")),
          providerTxnRef: transactionId,
          payload: {
            provider: "paymob",
            transaction_id: transactionId,
            success: isTrue(transaction.success),
            pending: isTrue(transaction.pending),
          },
        },
      };
    },

    async refund(credentials, request) {
      let token: string;
      try {
        token = await authToken(credentials);
      } catch (error) {
        // Nothing was sent to the refund endpoint yet.
        return {
          outcome: "failed",
          error: error instanceof RestaurantPaymentProviderError ? error.code : "paymob_auth_failed",
        };
      }
      let result: { status: number; body: Json };
      try {
        result = await post("/acceptance/void_refund/refund", {
          auth_token: token,
          transaction_id: request.providerTxnRef,
          amount_cents: String(request.amountCents),
        }, credentials);
      } catch {
        return { outcome: "unknown" };
      }
      if (result.status >= 400 && result.status < 500) {
        return { outcome: "failed", error: `paymob_refund_failed_${result.status}` };
      }
      if (result.status < 200 || result.status >= 300 || isTrue(result.body.pending)) {
        return { outcome: "unknown" };
      }
      const reference = String(result.body.id ?? "").trim();
      if (isTrue(result.body.success) && reference) {
        return { outcome: "succeeded", providerRefundRef: reference };
      }
      if (result.body.success === false) return { outcome: "failed", error: "paymob_refund_declined" };
      return { outcome: "unknown" };
    },
  };
}
