/**
 * Restaurant merchant payments: the money a restaurant collects from its guests,
 * through that restaurant's own provider account. Unrelated to SaaS billing.
 *
 * Payment state is written only by the 539 RPCs. Nothing here treats a browser
 * redirect as payment; only a signature-verified webhook does.
 */
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "../../lib/logger.js";
import {
  RestaurantPaymentProviderError,
  type RestaurantMerchantCredentials,
  type RestaurantRefundResult,
  type RestaurantWebhookRequest,
} from "./restaurant-payment-provider.js";
import {
  createRestaurantPaymentProviderRegistry,
  resolveRestaurantPaymentPublicBaseUrl,
  type RestaurantPaymentProviderRegistry,
} from "./restaurant-payment-provider-registry.js";
import {
  createRestaurantReceiptSender,
  type RestaurantReceiptSender,
} from "./restaurant-payment-receipt.js";
import {
  PaymentRoutingError,
  paymentRoutingSettingsFromRow,
  selectEligibleAccount,
  type PaymentRoutingSettings,
} from "../company-payments/payment-provider-routing.js";
import {
  checkoutErrorCode,
  checkoutOutcomeUnknown,
  invalidateProviderCheckout,
  reconcileProviderCheckout,
} from "../company-payments/payment-checkout-safety.js";

export const RESTAURANT_PAYMENT_WEBHOOK_PREFIX = "/api/restaurant-payments/webhooks";
const ATTEMPT_MINUTES = 30;
const REFUND_SENT_MARKER = "provider_request_sent";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ERROR_STATUS: Record<string, number> = {
  amount_mismatch: 409,
  attempt_not_open: 409,
  branch_forbidden: 403,
  branch_not_found: 404,
  currency_mismatch: 409,
  currency_unsupported: 409,
  idempotency_key_reused: 409,
  invalid_idempotency_key: 400,
  invalid_refund_amount: 400,
  merchant_account_changed: 409,
  merchant_account_incomplete: 409,
  merchant_account_not_found: 404,
  nothing_to_pay: 409,
  order_already_paid: 409,
  order_cancelled: 409,
  order_not_found: 404,
  order_not_online_payment: 409,
  default_provider_unavailable: 409,
  payment_provider_unavailable: 502,
  payment_session_not_invalidated: 409,
  payment_reconciliation_required: 409,
  checkout_outcome_unknown: 409,
  payment_unavailable: 409,
  refund_exceeds_attempt: 409,
  refund_exceeds_captured: 409,
  restaurant_payments_forbidden: 403,
};

export class RestaurantPaymentError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(code: string, status = ERROR_STATUS[code] ?? 503) {
    super(code);
    this.name = "RestaurantPaymentError";
    this.code = code;
    this.status = status;
  }
}

export type RestaurantPaymentLink = {
  attemptId: string;
  checkoutUrl: string;
  amount: number;
  currency: string;
  expiresAt: string;
  reused: boolean;
};

export type RestaurantRefundView = {
  refundId: string;
  status: "pending" | "succeeded" | "failed";
  method: string;
  amount: number;
  currency: string;
};

export type RestaurantWebhookOutcome = { httpStatus: number; body: Record<string, unknown> };

export type RestaurantPaymentService = {
  verifyAccount(input: { companyId: string; accountId?: string | null }): Promise<{
    verified: boolean;
    account: unknown;
    webhookUrl: string;
    error: string | null;
  }>;
  createPaymentLink(input: { companyId: string; orderId: string; replace?: boolean }): Promise<RestaurantPaymentLink>;
  refundOrder(input: {
    companyId: string;
    orderId: string;
    amount: number;
    reason: string | null;
    idempotencyKey: string;
    /** Staff-scoped client, so the database enforces permission and branch scope. */
    staffDb: SupabaseClient;
  }): Promise<RestaurantRefundView>;
  handleWebhook(
    input: RestaurantWebhookRequest & { provider: string; companyId: string; accountId?: string | null },
  ): Promise<RestaurantWebhookOutcome>;
};

type Row = Record<string, unknown>;

function asRow(value: unknown): Row | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : null;
}

function str(value: unknown): string {
  return value == null ? "" : String(value);
}

function nullable(value: unknown): string | null {
  return str(value).trim() || null;
}

function timeOf(value: unknown): number {
  const time = value instanceof Date ? value.getTime() : Date.parse(str(value));
  return Number.isFinite(time) ? time : 0;
}

function cents(value: unknown): number {
  return Math.round(Number(value) * 100);
}

type DbResult = { data: unknown; error: { message: string } | null };

function checked(result: DbResult): unknown {
  if (!result.error) return result.data;
  const code = Object.keys(ERROR_STATUS)
    .sort((left, right) => right.length - left.length)
    .find((candidate) => result.error!.message.includes(candidate));
  if (code) throw new RestaurantPaymentError(code);
  throw new Error(result.error.message);
}

function toCredentials(value: unknown): RestaurantMerchantCredentials | null {
  const row = asRow(value);
  if (!row?.company_id || (row.provider !== "paymob" && row.provider !== "sandbox" && row.provider !== "stripe")) return null;
  return {
    accountId: str(row.account_id),
    companyId: str(row.company_id),
    provider: row.provider,
    mode: row.mode === "live" ? "live" : "test",
    connectionStatus: str(row.connection_status),
    enabledMethods: Array.isArray(row.enabled_methods)
      ? row.enabled_methods.map((item) => String(item))
      : ["card"],
    publicConfig: asRow(row.public_config) ?? {},
    apiKey: nullable(row.api_key),
    hmacSecret: nullable(row.hmac_secret),
    webhookSecret: nullable(row.webhook_secret),
    updatedAt: nullable(row.updated_at),
    countryCode: nullable(row.country_code),
    verifiedCurrency: nullable(row.verified_currency),
    priority: Number.isFinite(Number(row.priority)) ? Number(row.priority) : 100,
    companyCountry: nullable(row.company_country),
  };
}

function accountIdOf(value: unknown): string | null {
  const id = str(value).trim().toLowerCase();
  return UUID_PATTERN.test(id) ? id : null;
}

async function storeVerifiedCurrency(
  rpc: (name: string, args: Row) => Promise<unknown>,
  companyId: string,
  currency: string,
  accountId?: string | null,
): Promise<void> {
  try {
    await rpc("company_payment_account_store_verified_currency", {
      p_company_id: companyId,
      p_currency: currency,
      p_account_id: accountId ?? null,
    });
  } catch {
    // Checkout and verification still use the currency confirmed with the provider.
  }
}

function refundView(row: Row): RestaurantRefundView {
  return {
    refundId: str(row.id),
    status: row.status === "succeeded" || row.status === "failed" ? row.status : "pending",
    method: str(row.method),
    amount: Number(row.amount),
    currency: str(row.currency).trim(),
  };
}

export function createRestaurantPaymentService(options: {
  /** Service-role client. */
  db: SupabaseClient;
  registry?: RestaurantPaymentProviderRegistry;
  sendReceipt?: RestaurantReceiptSender;
  sendPaymentUpdate?: RestaurantReceiptSender;
  publicBaseUrl?: string;
  now?: () => number;
}): RestaurantPaymentService {
  const { db } = options;
  const publicBaseUrl = options.publicBaseUrl ?? resolveRestaurantPaymentPublicBaseUrl();
  const registry = options.registry ?? createRestaurantPaymentProviderRegistry({ publicBaseUrl });
  const sendReceipt = options.sendReceipt ?? createRestaurantReceiptSender({ db });
  const sendPaymentUpdate = options.sendPaymentUpdate;
  const now = options.now ?? Date.now;
  const openingLinks = new Map<string, Promise<RestaurantPaymentLink>>();

  async function rpc(name: string, args: Row): Promise<unknown> {
    return checked(await db.rpc(name, args));
  }

  /** Always keyed by the company that owns the record being acted on. */
  async function loadCredentials(
    companyId: string,
    accountId?: string | null,
    provider?: string | null,
  ): Promise<RestaurantMerchantCredentials | null> {
    const credentials = toCredentials(
      await rpc("restaurant_payment_credentials_resolve", {
        p_company_id: companyId,
        p_account_id: accountIdOf(accountId),
        p_provider: provider ?? null,
      }),
    );
    if (credentials && credentials.companyId !== companyId) {
      throw new RestaurantPaymentError("restaurant_payments_forbidden");
    }
    return credentials;
  }

  async function listCredentials(companyId: string): Promise<RestaurantMerchantCredentials[]> {
    const listed = await rpc("restaurant_payment_credentials_list", { p_company_id: companyId });
    const rows = Array.isArray(listed) ? listed : [];
    return rows
      .map((row) => toCredentials(row))
      .filter((row): row is RestaurantMerchantCredentials => row != null && row.companyId === companyId);
  }

  async function loadRoutingSettings(companyId: string): Promise<PaymentRoutingSettings> {
    try {
      return paymentRoutingSettingsFromRow(await rpc("company_payment_routing_settings_for_company", { p_company_id: companyId }));
    } catch {
      return paymentRoutingSettingsFromRow(null);
    }
  }

  async function loadOrder(companyId: string, orderId: string): Promise<Row> {
    const order = asRow(
      checked(
        await db
          .from("restaurant_orders")
          .select("id, order_number, status, payment_status, payment_method, total, currency, guest_contact")
          .eq("company_id", companyId)
          .eq("id", orderId)
          .maybeSingle(),
      ),
    );
    if (!order) throw new RestaurantPaymentError("order_not_found");
    return order;
  }

  async function createAttempt(
    companyId: string,
    orderId: string,
    key: string,
    currency: string,
    accountId: string,
    expiresMinutes: number,
  ): Promise<Row> {
    const attempt = asRow(
      await rpc("restaurant_payment_attempt_create", {
        p_company_id: companyId,
        p_order_id: orderId,
        p_idempotency_key: key,
        p_currency: currency,
        p_expires_minutes: expiresMinutes,
        p_account_id: accountId,
      }),
    );
    if (!attempt?.id) throw new Error("Restaurant payment attempt was not returned.");
    return attempt;
  }

  function isUsable(attempt: Row): boolean {
    return (attempt.status === "pending" || attempt.status === "processing") && timeOf(attempt.expires_at) > now();
  }

  function linkOf(attempt: Row, checkoutUrl: string, reused: boolean): RestaurantPaymentLink {
    return {
      attemptId: str(attempt.id),
      checkoutUrl,
      amount: Number(attempt.amount),
      currency: str(attempt.currency).trim(),
      expiresAt: new Date(timeOf(attempt.expires_at)).toISOString(),
      reused,
    };
  }

  async function setCheckoutState(
    companyId: string,
    attemptId: string,
    status: "unknown" | "cancelled" | "failed" | "expired",
    outcome: "confirmed" | "unknown" | "none" | null,
  ): Promise<void> {
    await rpc("payment_attempt_set_checkout_state", {
      p_company_id: companyId,
      p_attempt_id: attemptId,
      p_scope: "restaurant",
      p_status: status,
      p_checkout_outcome: outcome,
    });
  }

  async function openPaymentLink(companyId: string, orderId: string, replace = false): Promise<RestaurantPaymentLink> {
    const order = await loadOrder(companyId, orderId);
    if (order.status === "cancelled") throw new RestaurantPaymentError("order_cancelled");
    if (order.payment_method !== "online") throw new RestaurantPaymentError("order_not_online_payment");
    if (["paid", "refunded", "partially_refunded"].includes(str(order.payment_status))) {
      throw new RestaurantPaymentError("order_already_paid");
    }
    const currency = str(order.currency).trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw new RestaurantPaymentError("currency_mismatch");
    const settings = await loadRoutingSettings(companyId);
    const expiresMinutes = settings.linkExpiryMinutes ?? ATTEMPT_MINUTES;
    let credentials: RestaurantMerchantCredentials;
    try {
      credentials = await selectEligibleAccount({
        accounts: await listCredentials(companyId),
        currency,
        providerFor: (key) => registry.get(key),
        storeVerifiedCurrency: (account, verified) => storeVerifiedCurrency(rpc, companyId, verified, account.accountId),
        settings,
      });
    } catch (error) {
      if (error instanceof PaymentRoutingError) throw new RestaurantPaymentError(error.code);
      throw error;
    }
    const provider = registry.get(credentials.provider);
    if (!provider || credentials.connectionStatus !== "verified") {
      throw new RestaurantPaymentError("payment_unavailable");
    }
    // Hosted checkout is the merchant card integration. Visa and Mastercard are
    // available only when that restaurant enabled card payments on its own account.
    if (!credentials.enabledMethods.includes("card")) {
      throw new RestaurantPaymentError("payment_unavailable");
    }

    const listed = checked(
      await db
        .from("restaurant_payment_attempts")
        .select("id, status, amount, currency, provider, account_id, checkout_url, expires_at, provider_order_ref, checkout_outcome")
        .eq("company_id", companyId)
        .eq("order_id", orderId)
        .order("created_at", { ascending: false }),
    );
    const attempts = Array.isArray(listed) ? (listed as Row[]) : [];
    const unknown = attempts.find((attempt) => attempt.status === "unknown");
    if (unknown) {
      const unknownCredentials = await loadCredentials(companyId, nullable(unknown.account_id), nullable(unknown.provider));
      const unknownProvider = unknownCredentials ? registry.get(unknownCredentials.provider) : null;
      if (!unknownCredentials || !unknownProvider) throw new RestaurantPaymentError("checkout_outcome_unknown");
      const reconciled = await reconcileProviderCheckout(unknownProvider, unknownCredentials, {
        attemptId: str(unknown.id),
        providerOrderRef: nullable(unknown.provider_order_ref),
        checkoutUrl: nullable(unknown.checkout_url),
      });
      if (reconciled.outcome === "paid") throw new RestaurantPaymentError("payment_reconciliation_required");
      if (reconciled.outcome === "unknown") throw new RestaurantPaymentError("checkout_outcome_unknown");
      if (reconciled.outcome === "open") {
        if (reconciled.checkoutUrl) {
          await rpc("restaurant_payment_attempt_set_checkout", {
            p_attempt_id: unknown.id,
            p_provider_order_ref: reconciled.providerOrderRef,
            p_checkout_url: reconciled.checkoutUrl,
          });
        }
        if (!replace && reconciled.checkoutUrl) return linkOf(unknown, reconciled.checkoutUrl, true);
        if (!replace) throw new RestaurantPaymentError("checkout_outcome_unknown");
      }
      await setCheckoutState(companyId, str(unknown.id), "failed", "none");
    }
    const open = attempts.find(
      (attempt) =>
        isUsable(attempt) &&
        nullable(attempt.checkout_url) &&
        attempt.provider === credentials.provider &&
        attempt.account_id === credentials.accountId &&
        cents(attempt.amount) === cents(order.total),
    );
    if (open && !replace) return linkOf(open, str(open.checkout_url), true);
    if (replace) {
      for (const attempt of attempts.filter((row) => isUsable(row) || row.status === "unknown")) {
        const attemptCredentials = await loadCredentials(companyId, nullable(attempt.account_id), nullable(attempt.provider));
        const attemptProvider = attemptCredentials ? registry.get(attemptCredentials.provider) : null;
        if (!attemptCredentials || !attemptProvider) throw new RestaurantPaymentError("payment_session_not_invalidated");
        const closed = await invalidateProviderCheckout(
          attemptProvider,
          attemptCredentials,
          {
            attemptId: str(attempt.id),
            providerOrderRef: nullable(attempt.provider_order_ref),
            checkoutUrl: nullable(attempt.checkout_url),
          },
          timeOf(attempt.expires_at),
          now(),
        );
        if (!closed.cancelled) throw new RestaurantPaymentError("payment_session_not_invalidated");
        await setCheckoutState(companyId, str(attempt.id), timeOf(attempt.expires_at) <= now() ? "expired" : "cancelled", "none");
      }
    }

    const key = `checkout:${orderId}:${attempts.length}`;
    let attempt = await createAttempt(companyId, orderId, key, currency, credentials.accountId, expiresMinutes);
    // A replayed key can name an attempt that has since expired or closed.
    if (!isUsable(attempt)) {
      attempt = await createAttempt(companyId, orderId, `${key}:${randomUUID()}`, currency, credentials.accountId, expiresMinutes);
    }
    if (cents(attempt.amount) !== cents(order.total) || str(attempt.currency).trim() !== currency) {
      throw new RestaurantPaymentError("amount_mismatch");
    }

    const guest = asRow(order.guest_contact);
    let checkout;
    try {
      checkout = await provider.createCheckout(credentials, {
        attemptId: str(attempt.id),
        orderNumber: str(order.order_number),
        amountCents: cents(attempt.amount),
        currency,
        expiresInSeconds: Math.max(60, Math.floor((timeOf(attempt.expires_at) - now()) / 1000)),
        customer: {
          name: nullable(guest?.name),
          phone: nullable(guest?.phone),
          email: nullable(guest?.email),
        },
      });
    } catch (error) {
      if (!(error instanceof RestaurantPaymentProviderError)) throw error;
      logger.warn(
        { restaurantPayments: true, companyId, orderId, provider: credentials.provider, code: error.code },
        "restaurant checkout could not be opened",
      );
      const unknown = checkoutOutcomeUnknown(error.code);
      try {
        await setCheckoutState(companyId, str(attempt.id), unknown ? "unknown" : "failed", unknown ? "unknown" : "none");
      } catch {
        // The attempt stays pending only if the safety write itself fails.
      }
      if (unknown) {
        const reconciled = await reconcileProviderCheckout(provider, credentials, {
          attemptId: str(attempt.id),
          providerOrderRef: null,
          checkoutUrl: null,
        });
        if (reconciled.outcome === "open" && reconciled.checkoutUrl) {
          await rpc("restaurant_payment_attempt_set_checkout", {
            p_attempt_id: attempt.id,
            p_provider_order_ref: reconciled.providerOrderRef,
            p_checkout_url: reconciled.checkoutUrl,
          });
          return linkOf(attempt, reconciled.checkoutUrl, true);
        }
        if (reconciled.outcome === "none") {
          try {
            await setCheckoutState(companyId, str(attempt.id), "failed", "none");
          } catch {
            // Keep the unknown mark if the attempt can no longer be closed.
          }
        }
        throw new RestaurantPaymentError(reconciled.outcome === "paid" ? "payment_reconciliation_required" : "checkout_outcome_unknown");
      }
      try {
        await rpc("company_payment_notify_result", {
          p_company_id: companyId,
          p_module: "restaurant",
          p_reference: str(order.order_number) || orderId,
          p_amount: attempt.amount,
          p_currency: currency,
          p_status: "failed",
          p_idempotency_key: `restaurant-checkout:${str(attempt.id)}:failed`,
        });
      } catch {
        // The guest still sees the checkout error if the dashboard notice cannot be written.
      }
      if (error.code === "paymob_currency_unsupported" || error.code === "stripe_currency_unsupported") {
        throw new RestaurantPaymentError("currency_unsupported");
      }
      throw new RestaurantPaymentError(checkoutErrorCode(error) === "payment_unavailable" ? "payment_unavailable" : "payment_provider_unavailable");
    }
    const checkoutUrl = checkout.checkoutUrl.trim();
    const sandboxHttp = credentials.provider === "sandbox" && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(checkoutUrl);
    if (!/^https:\/\//i.test(checkoutUrl) && !sandboxHttp) {
      throw new RestaurantPaymentError("payment_provider_unavailable");
    }
    await rpc("restaurant_payment_attempt_set_checkout", {
      p_attempt_id: attempt.id,
      p_provider_order_ref: checkout.providerOrderRef,
      p_checkout_url: checkout.checkoutUrl,
    });
    return linkOf(attempt, checkout.checkoutUrl, false);
  }

  async function completeRefund(
    refundId: string,
    success: boolean,
    reference: string | null,
    errorCode: string | null,
  ): Promise<RestaurantRefundView> {
    const row = asRow(
      await rpc("restaurant_payment_refund_complete", {
        p_refund_id: refundId,
        p_success: success,
        p_provider_refund_ref: reference,
        p_error: errorCode,
      }),
    );
    if (!row) throw new Error("Restaurant refund was not returned.");
    return refundView(row);
  }

  return {
    async verifyAccount({ companyId, accountId }) {
      const credentials = await loadCredentials(companyId, accountId);
      if (!credentials) throw new RestaurantPaymentError("merchant_account_not_found");
      if (credentials.connectionStatus === "disconnected") {
        throw new RestaurantPaymentError("merchant_account_incomplete");
      }
      const provider = registry.get(credentials.provider);
      if (!provider) throw new RestaurantPaymentError("payment_unavailable");
      let result: { ok: true } | { ok: false; error: string };
      try {
        result = await provider.verifyAccount(credentials);
      } catch {
        result = { ok: false, error: "verification_failed" };
      }
      const account = await rpc("restaurant_payment_account_mark_verified", {
        p_company_id: companyId,
        p_ok: result.ok,
        p_error: result.ok ? null : result.error,
        p_expected_updated_at: credentials.updatedAt,
        p_account_id: credentials.accountId,
      });
      if (result.ok && provider.readVerifiedCurrency) {
        try {
          const verifiedCurrency = await provider.readVerifiedCurrency(credentials);
          if (verifiedCurrency) await storeVerifiedCurrency(rpc, companyId, verifiedCurrency, credentials.accountId);
        } catch {
          // Verification already succeeded. Routing will look the currency up again before checkout.
        }
      }
      return {
        verified: result.ok,
        account,
        webhookUrl: `${publicBaseUrl}${RESTAURANT_PAYMENT_WEBHOOK_PREFIX}/${credentials.provider}/${companyId}/${credentials.accountId}`,
        error: result.ok ? null : result.error,
      };
    },

    createPaymentLink({ companyId, orderId, replace }) {
      const flightKey = `${companyId}:${orderId}:${replace ? "replace" : "open"}`;
      const running = openingLinks.get(flightKey);
      if (running) return running;
      const opening = openPaymentLink(companyId, orderId, replace === true).finally(() => openingLinks.delete(flightKey));
      openingLinks.set(flightKey, opening);
      return opening;
    },

    async refundOrder({ companyId, orderId, amount, reason, idempotencyKey, staffDb }) {
      await loadOrder(companyId, orderId);
      const row = asRow(
        checked(
          await staffDb.rpc("restaurant_payment_refund", {
            p_order_id: orderId,
            p_amount: amount,
            p_reason: reason,
            p_idempotency_key: idempotencyKey,
          }),
        ),
      );
      if (!row?.id) throw new Error("Restaurant refund was not returned.");
      if (str(row.company_id) !== companyId) throw new RestaurantPaymentError("restaurant_payments_forbidden");
      if (row.method !== "online" || row.status !== "pending") return refundView(row);

      // Claim the pending row so a repeated request never asks the provider twice.
      const claimed = checked(
        await db
          .from("restaurant_payment_refunds")
          .update({ error_message: REFUND_SENT_MARKER })
          .eq("id", row.id)
          .eq("company_id", companyId)
          .eq("status", "pending")
          .is("error_message", null)
          .select("id"),
      );
      if (!Array.isArray(claimed) || claimed.length === 0) return refundView(row);

      const attempt = asRow(
        checked(
          await db
            .from("restaurant_payment_attempts")
            .select("provider, provider_txn_ref, account_id")
            .eq("company_id", companyId)
            .eq("id", row.attempt_id)
            .maybeSingle(),
        ),
      );
      const credentials = await loadCredentials(companyId, nullable(attempt?.account_id));
      const provider = credentials ? registry.get(credentials.provider) : null;
      const txn = nullable(attempt?.provider_txn_ref);
      if (!credentials || !provider || !txn || attempt?.provider !== credentials.provider || attempt?.account_id !== credentials.accountId) {
        return completeRefund(str(row.id), false, null, "provider_account_unavailable");
      }

      let result: RestaurantRefundResult;
      try {
        result = await provider.refund(credentials, {
          refundId: str(row.id),
          providerTxnRef: txn,
          amountCents: cents(row.amount),
          currency: str(row.currency).trim(),
        });
      } catch {
        result = { outcome: "unknown" };
      }
      if (result.outcome === "succeeded") {
        return completeRefund(str(row.id), true, result.providerRefundRef, null);
      }
      if (result.outcome === "failed") return completeRefund(str(row.id), false, null, result.error);
      // Money may have moved. The refund webhook settles it.
      return refundView(row);
    },

    async handleWebhook({ provider: providerKey, companyId, accountId, rawBody, headers, query }) {
      const provider = registry.get(providerKey);
      if (!provider || !UUID_PATTERN.test(companyId)) {
        return { httpStatus: 404, body: { error: "not_found" } };
      }
      if (accountId && !UUID_PATTERN.test(accountId)) {
        return { httpStatus: 404, body: { error: "not_found" } };
      }
      if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
        return { httpStatus: 400, body: { error: "invalid_payload" } };
      }
      const credentials = await loadCredentials(companyId.toLowerCase(), accountId, provider.key);
      // Unknown merchants answer like a bad signature.
      if (!credentials || credentials.provider !== provider.key) {
        return { httpStatus: 401, body: { error: "invalid_signature" } };
      }
      const verified = provider.verifyWebhook(credentials, { rawBody, headers, query });
      if (!verified.ok) {
        logger.warn(
          { restaurantPayments: true, companyId, provider: provider.key, reason: verified.reason },
          "restaurant payment webhook rejected",
        );
        return verified.reason === "invalid_payload"
          ? { httpStatus: 400, body: { error: "invalid_payload" } }
          : { httpStatus: 401, body: { error: "invalid_signature" } };
      }
      const event = verified.event;
      if (!event && verified.refundFailure) {
        const pending = checked(
          await db
            .from("restaurant_payment_refunds")
            .select("id, amount, provider_refund_ref, status, company_id")
            .eq("company_id", credentials.companyId)
            .eq("status", "pending"),
        );
        const rows = Array.isArray(pending) ? (pending as Row[]) : [];
        const match =
          rows.find((row) => nullable(row.provider_refund_ref) === verified.refundFailure?.providerTxnRef) ??
          rows.find((row) => verified.refundFailure?.amount != null && cents(row.amount) === cents(verified.refundFailure.amount));
        if (!match) return { httpStatus: 200, body: { received: true, applied: false, reason: "ignored" } };
        await completeRefund(str(match.id), false, verified.refundFailure.providerTxnRef, "paymob_refund_declined");
        return { httpStatus: 200, body: { received: true, applied: true, reason: "refund_failed" } };
      }
      if (!event) return { httpStatus: 200, body: { received: true, applied: false, reason: "ignored" } };
      if (event.attemptId && !UUID_PATTERN.test(event.attemptId)) {
        return { httpStatus: 400, body: { error: "invalid_payload" } };
      }

      const applied = asRow(
        await rpc("restaurant_payment_apply_webhook", {
          p_company_id: credentials.companyId,
          p_provider: provider.key,
          // Event ids are unique per merchant only; one merchant must not be able to mask another's.
          p_provider_event_id: `${credentials.companyId}:${event.eventId}`,
          p_status: event.status,
          p_amount: event.amount,
          p_currency: event.currency,
          p_attempt_id: event.attemptId,
          p_order_id: null,
          p_provider_order_ref: event.providerOrderRef,
          p_provider_txn_ref: event.providerTxnRef,
          p_payload: { ...(event.payload ?? {}), account_id: credentials.accountId },
        }),
      );
      if (!applied) throw new Error("Restaurant payment webhook result was not returned.");

      if (
        event.status === "paid" &&
        applied.applied === true &&
        ["applied", "late_payment", "paid_on_cancelled_order"].includes(str(applied.reason)) &&
        applied.order_payment_status === "paid"
      ) {
        const orderId = str(applied.order_id);
        // Not awaited: a slow channel must not make the provider retry the webhook.
        void sendReceipt({ companyId: credentials.companyId, orderId }).catch((error) => {
          logger.warn(
            { restaurantPayments: true, companyId, orderId, errorName: error instanceof Error ? error.name : typeof error },
            "restaurant payment receipt was not sent",
          );
        });
      } else if (
        sendPaymentUpdate &&
        applied.applied === true &&
        ["failed", "expired", "cancelled"].includes(event.status) &&
        applied.order_payment_status !== "paid"
      ) {
        const orderId = str(applied.order_id);
        void sendPaymentUpdate({ companyId: credentials.companyId, orderId }).catch((error) => {
          logger.warn(
            { restaurantPayments: true, companyId, orderId, errorName: error instanceof Error ? error.name : typeof error },
            "restaurant payment status message was not sent",
          );
        });
      }
      return {
        httpStatus: 200,
        body: { received: true, applied: applied.applied === true, reason: str(applied.reason) },
      };
    },
  };
}
