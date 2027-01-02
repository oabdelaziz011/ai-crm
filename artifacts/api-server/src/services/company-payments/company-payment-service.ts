/**
 * Company payment gateway. A company can keep several verified provider accounts.
 * Restaurant, products, and reservations use the eligible account chosen by priority.
 * Credentials stay on the server. A browser redirect never marks a payment paid.
 */
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "../../lib/logger.js";
import {
  RestaurantPaymentProviderError,
  type RestaurantMerchantCredentials,
  type RestaurantWebhookRequest,
} from "../restaurant-payments/restaurant-payment-provider.js";
import {
  createRestaurantPaymentProviderRegistry,
  resolveRestaurantPaymentPublicBaseUrl,
  type RestaurantPaymentProviderRegistry,
} from "../restaurant-payments/restaurant-payment-provider-registry.js";
import {
  PaymentRoutingError,
  paymentRoutingSettingsFromRow,
  selectEligibleAccount,
  type PaymentRoutingSettings,
} from "./payment-provider-routing.js";
import {
  checkoutOutcomeUnknown,
  invalidateProviderCheckout,
  reconcileProviderCheckout,
} from "./payment-checkout-safety.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ATTEMPT_MINUTES = 30;

const ERROR_STATUS: Record<string, number> = {
  amount_mismatch: 409,
  booking_not_found: 404,
  company_payments_forbidden: 403,
  currency_mismatch: 409,
  currency_unsupported: 409,
  default_provider_unavailable: 409,
  invalid_idempotency_key: 400,
  merchant_account_changed: 409,
  merchant_account_not_found: 404,
  nothing_to_pay: 409,
  order_cancelled: 409,
  order_not_found: 404,
  order_not_online_payment: 409,
  payment_provider_unavailable: 502,
  payment_session_not_invalidated: 409,
  payment_reconciliation_required: 409,
  checkout_outcome_unknown: 409,
  attempt_not_open: 409,
  payment_unavailable: 409,
  provider_unavailable_for_country: 409,
  refund_exceeds_captured: 409,
};

export class CompanyPaymentError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(code: string, status = ERROR_STATUS[code] ?? 503) {
    super(code);
    this.name = "CompanyPaymentError";
    this.code = code;
    this.status = status;
  }
}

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
function cents(value: unknown): number {
  return Math.round(Number(value) * 100);
}

function checked(result: { data: unknown; error: { message: string } | null }): unknown {
  if (!result.error) return result.data;
  const code = Object.keys(ERROR_STATUS)
    .sort((left, right) => right.length - left.length)
    .find((candidate) => result.error!.message.includes(candidate));
  if (code) throw new CompanyPaymentError(code);
  throw new Error(result.error.message);
}

function toCredentials(value: unknown): RestaurantMerchantCredentials | null {
  const row = asRow(value);
  if (!row?.company_id) return null;
  const provider = str(row.provider);
  if (provider !== "paymob" && provider !== "sandbox" && provider !== "stripe") return null;
  return {
    accountId: str(row.account_id),
    companyId: str(row.company_id),
    provider,
    mode: row.mode === "live" ? "live" : "test",
    connectionStatus: str(row.connection_status),
    enabledMethods: Array.isArray(row.enabled_methods) ? row.enabled_methods.map((item) => String(item)) : ["card"],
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

export type CompanyCheckoutLink = {
  attemptId: string;
  checkoutUrl: string;
  amount: number;
  currency: string;
  reused: boolean;
};

export type CompanyPaymentService = {
  verifyAccount(input: { companyId: string; accountId?: string | null }): Promise<{ verified: boolean; account: unknown; error: string | null }>;
  createPublicCheckout(input: {
    slug: string;
    module: "products" | "reservations";
    targetId: string;
    phone: string;
  }): Promise<CompanyCheckoutLink>;
  createStaffCheckout(input: {
    companyId: string;
    module: "products" | "reservations";
    targetId: string;
    replace?: boolean;
  }): Promise<CompanyCheckoutLink>;
  refundAttempt(input: {
    companyId: string;
    attemptId: string;
    amount: number;
    reason: string | null;
    idempotencyKey: string;
  }): Promise<{ refundId: string; status: string; amount: number; currency: string }>;
  handleWebhook(input: RestaurantWebhookRequest & { provider: string; companyId: string; accountId?: string | null }): Promise<{
    httpStatus: number;
    body: Record<string, unknown>;
  }>;
};

export function createCompanyPaymentService(options: {
  db: SupabaseClient;
  registry?: RestaurantPaymentProviderRegistry;
  publicBaseUrl?: string;
  applyRestaurantWebhook?: (
    input: RestaurantWebhookRequest & { provider: string; companyId: string; accountId?: string | null },
  ) => Promise<{ httpStatus: number; body: Record<string, unknown> }>;
}): CompanyPaymentService {
  const { db } = options;
  const publicBaseUrl = options.publicBaseUrl ?? resolveRestaurantPaymentPublicBaseUrl();
  const registry = options.registry ?? createRestaurantPaymentProviderRegistry({ publicBaseUrl });

  async function rpc(name: string, args: Row): Promise<unknown> {
    return checked(await db.rpc(name, args));
  }

  async function loadCredentials(
    companyId: string,
    accountId?: string | null,
    provider?: string | null,
  ): Promise<RestaurantMerchantCredentials | null> {
    const credentials = toCredentials(await rpc("company_payment_credentials_resolve", {
      p_company_id: companyId,
      p_account_id: accountIdOf(accountId),
      p_provider: provider ?? null,
    }));
    if (credentials && credentials.companyId !== companyId) throw new CompanyPaymentError("company_payments_forbidden");
    return credentials;
  }

  async function listCredentials(companyId: string): Promise<RestaurantMerchantCredentials[]> {
    const listed = await rpc("company_payment_credentials_list", { p_company_id: companyId });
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

  async function openCheckout(input: {
    companyId: string;
    module: "products" | "reservations";
    targetId: string;
    orderNumber: string;
    customer: { name: string | null; phone: string | null; email: string | null };
    currency: string;
    replace?: boolean;
  }): Promise<CompanyCheckoutLink> {
    const settings = await loadRoutingSettings(input.companyId);
    const expiresMinutes = settings.linkExpiryMinutes ?? ATTEMPT_MINUTES;
    let credentials: RestaurantMerchantCredentials;
    try {
      credentials = await selectEligibleAccount({
        accounts: await listCredentials(input.companyId),
        currency: input.currency,
        providerFor: (key) => registry.get(key),
        storeVerifiedCurrency: async (account, verified) => {
          try {
            await rpc("company_payment_account_store_verified_currency", {
              p_company_id: input.companyId,
              p_currency: verified,
              p_account_id: account.accountId,
            });
          } catch {
            // Checkout still uses the currency confirmed with the provider.
          }
        },
        settings,
      });
    } catch (error) {
      if (error instanceof PaymentRoutingError) throw new CompanyPaymentError(error.code);
      throw error;
    }
    const provider = registry.get(credentials.provider);
    if (!provider || credentials.connectionStatus !== "verified") {
      throw new CompanyPaymentError("payment_unavailable");
    }
    if (!credentials.enabledMethods.includes("card")) throw new CompanyPaymentError("payment_unavailable");

    const listed = checked(
      await db
        .from("company_payment_attempts")
        .select("id, status, amount, currency, provider, account_id, checkout_url, expires_at, provider_order_ref, checkout_outcome, sales_order_id, booking_id")
        .eq("company_id", input.companyId)
        .eq(input.module === "products" ? "sales_order_id" : "booking_id", input.targetId)
        .order("created_at", { ascending: false }),
    );
    const attempts = Array.isArray(listed) ? (listed as Row[]) : [];
    const unknown = attempts.find((attempt) => attempt.status === "unknown");
    if (unknown) {
      const unknownCredentials = await loadCredentials(input.companyId, nullable(unknown.account_id), nullable(unknown.provider));
      const unknownProvider = unknownCredentials ? registry.get(unknownCredentials.provider) : null;
      if (!unknownCredentials || !unknownProvider) throw new CompanyPaymentError("checkout_outcome_unknown");
      const reconciled = await reconcileProviderCheckout(unknownProvider, unknownCredentials, {
        attemptId: str(unknown.id),
        providerOrderRef: nullable(unknown.provider_order_ref),
        checkoutUrl: nullable(unknown.checkout_url),
      });
      if (reconciled.outcome === "paid") throw new CompanyPaymentError("payment_reconciliation_required");
      if (reconciled.outcome === "unknown") throw new CompanyPaymentError("checkout_outcome_unknown");
      if (reconciled.outcome === "open") {
        if (reconciled.checkoutUrl) {
          await rpc("company_payment_attempt_set_checkout", {
            p_attempt_id: unknown.id,
            p_provider_order_ref: reconciled.providerOrderRef,
            p_checkout_url: reconciled.checkoutUrl,
          });
        }
        if (!input.replace && reconciled.checkoutUrl) {
          return {
            attemptId: str(unknown.id),
            checkoutUrl: reconciled.checkoutUrl,
            amount: Number(unknown.amount),
            currency: str(unknown.currency).trim(),
            reused: true,
          };
        }
        if (!input.replace) throw new CompanyPaymentError("checkout_outcome_unknown");
      } else {
        await rpc("payment_attempt_set_checkout_state", {
          p_company_id: input.companyId,
          p_attempt_id: unknown.id,
          p_scope: "company",
          p_status: "failed",
          p_checkout_outcome: "none",
        });
      }
    }

    const now = Date.now();
    const usable = (attempt: Row) => {
      const expiresAt = Date.parse(str(attempt.expires_at));
      return (attempt.status === "pending" || attempt.status === "processing")
        && (!Number.isFinite(expiresAt) || expiresAt > now);
    };
    const open = attempts.find((attempt) => usable(attempt) && nullable(attempt.checkout_url));
    if (open && !input.replace) {
      return {
        attemptId: str(open.id),
        checkoutUrl: str(open.checkout_url),
        amount: Number(open.amount),
        currency: str(open.currency).trim(),
        reused: true,
      };
    }
    if (input.replace) {
      for (const attempt of attempts.filter((row) => usable(row) || row.status === "unknown")) {
        const attemptCredentials = await loadCredentials(input.companyId, nullable(attempt.account_id), nullable(attempt.provider));
        const attemptProvider = attemptCredentials ? registry.get(attemptCredentials.provider) : null;
        if (!attemptCredentials || !attemptProvider) throw new CompanyPaymentError("payment_session_not_invalidated");
        const expiresAt = Date.parse(str(attempt.expires_at));
        const closed = await invalidateProviderCheckout(
          attemptProvider,
          attemptCredentials,
          {
            attemptId: str(attempt.id),
            providerOrderRef: nullable(attempt.provider_order_ref),
            checkoutUrl: nullable(attempt.checkout_url),
          },
          Number.isFinite(expiresAt) ? expiresAt : 0,
          now,
        );
        if (!closed.cancelled) throw new CompanyPaymentError("payment_session_not_invalidated");
        await rpc("payment_attempt_set_checkout_state", {
          p_company_id: input.companyId,
          p_attempt_id: attempt.id,
          p_scope: "company",
          p_status: Number.isFinite(expiresAt) && expiresAt <= now ? "expired" : "cancelled",
          p_checkout_outcome: "none",
        });
      }
    }

    const key = input.replace
      ? `checkout:${input.module}:${input.targetId}:replace:${randomUUID()}`
      : `checkout:${input.module}:${input.targetId}`;
    let attempt = asRow(await rpc("company_payment_attempt_create", {
      p_company_id: input.companyId,
      p_module: input.module,
      p_target_id: input.targetId,
      p_idempotency_key: key,
      p_expires_minutes: expiresMinutes,
      p_account_id: credentials.accountId,
    }));
    if (!attempt?.id) throw new Error("Company payment attempt was not returned.");
    const expiresAt = Date.parse(str(attempt.expires_at));
    const createdOpen = (attempt.status === "pending" || attempt.status === "processing")
      && (!Number.isFinite(expiresAt) || expiresAt > Date.now());
    if (nullable(attempt.checkout_url) && createdOpen && !input.replace) {
      return {
        attemptId: str(attempt.id),
        checkoutUrl: str(attempt.checkout_url),
        amount: Number(attempt.amount),
        currency: str(attempt.currency).trim(),
        reused: true,
      };
    }
    if (!createdOpen) {
      attempt = asRow(await rpc("company_payment_attempt_create", {
        p_company_id: input.companyId,
        p_module: input.module,
        p_target_id: input.targetId,
        p_idempotency_key: `${key}:${randomUUID()}`,
        p_expires_minutes: expiresMinutes,
        p_account_id: credentials.accountId,
      }));
      if (!attempt?.id) throw new Error("Company payment attempt was not returned.");
    }

    const attemptCurrency = str(attempt.currency).trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(attemptCurrency)) throw new CompanyPaymentError("currency_mismatch");
    let checkout;
    try {
      checkout = await provider.createCheckout(credentials, {
        attemptId: str(attempt.id),
        orderNumber: input.orderNumber,
        amountCents: cents(attempt.amount),
        currency: attemptCurrency,
        expiresInSeconds: expiresMinutes * 60,
        customer: input.customer,
      });
    } catch (error) {
      if (!(error instanceof RestaurantPaymentProviderError)) throw error;
      logger.warn({ companyPayments: true, companyId: input.companyId, code: error.code }, "company checkout could not be opened");
      const unknownOutcome = checkoutOutcomeUnknown(error.code);
      try {
        await rpc("payment_attempt_set_checkout_state", {
          p_company_id: input.companyId,
          p_attempt_id: attempt.id,
          p_scope: "company",
          p_status: unknownOutcome ? "unknown" : "failed",
          p_checkout_outcome: unknownOutcome ? "unknown" : "none",
        });
      } catch {
        // The attempt stays pending only if the safety write itself fails.
      }
      if (unknownOutcome) {
        const reconciled = await reconcileProviderCheckout(provider, credentials, {
          attemptId: str(attempt.id),
          providerOrderRef: null,
          checkoutUrl: null,
        });
        if (reconciled.outcome === "open" && reconciled.checkoutUrl) {
          await rpc("company_payment_attempt_set_checkout", {
            p_attempt_id: attempt.id,
            p_provider_order_ref: reconciled.providerOrderRef,
            p_checkout_url: reconciled.checkoutUrl,
          });
          return {
            attemptId: str(attempt.id),
            checkoutUrl: reconciled.checkoutUrl,
            amount: Number(attempt.amount),
            currency: attemptCurrency,
            reused: true,
          };
        }
        if (reconciled.outcome === "none") {
          try {
            await rpc("payment_attempt_set_checkout_state", {
              p_company_id: input.companyId,
              p_attempt_id: attempt.id,
              p_scope: "company",
              p_status: "failed",
              p_checkout_outcome: "none",
            });
          } catch {
            // Keep the unknown mark if the attempt can no longer be closed.
          }
        }
        throw new CompanyPaymentError(reconciled.outcome === "paid" ? "payment_reconciliation_required" : "checkout_outcome_unknown");
      }
      try {
        await rpc("company_payment_notify_result", {
          p_company_id: input.companyId,
          p_module: input.module,
          p_reference: input.orderNumber || input.targetId,
          p_amount: attempt.amount,
          p_currency: attemptCurrency,
          p_status: "failed",
          p_idempotency_key: `company-checkout:${str(attempt.id)}:failed`,
        });
      } catch {
        // The guest still sees the checkout error if the dashboard notice cannot be written.
      }
      if (error.code === "paymob_currency_unsupported" || error.code === "stripe_currency_unsupported") {
        throw new CompanyPaymentError("currency_unsupported");
      }
      throw new CompanyPaymentError("payment_provider_unavailable");
    }
    await rpc("company_payment_attempt_set_checkout", {
      p_attempt_id: attempt.id,
      p_provider_order_ref: checkout.providerOrderRef,
      p_checkout_url: checkout.checkoutUrl,
    });
    return {
      attemptId: str(attempt.id),
      checkoutUrl: checkout.checkoutUrl,
      amount: Number(attempt.amount),
      currency: str(attempt.currency).trim(),
      reused: false,
    };
  }

  return {
    async verifyAccount({ companyId, accountId }) {
      const credentials = await loadCredentials(companyId, accountId);
      const provider = credentials ? registry.get(credentials.provider) : null;
      if (!credentials || !provider) throw new CompanyPaymentError("merchant_account_not_found");
      const verified = await provider.verifyAccount(credentials);
      const account = await rpc("company_payment_account_mark_verified", {
        p_company_id: companyId,
        p_ok: verified.ok,
        p_error: verified.ok ? null : verified.error,
        p_expected_updated_at: credentials.updatedAt,
        p_account_id: credentials.accountId,
      });
      if (verified.ok && provider.readVerifiedCurrency) {
        try {
          const verifiedCurrency = await provider.readVerifiedCurrency(credentials);
          if (verifiedCurrency) {
            await rpc("company_payment_account_store_verified_currency", {
              p_company_id: companyId,
              p_currency: verifiedCurrency,
              p_account_id: credentials.accountId,
            });
          }
        } catch {
          // Verification already succeeded. Routing will look the currency up again before checkout.
        }
      }
      return { verified: verified.ok, account, error: verified.ok ? null : verified.error };
    },

    async createStaffCheckout(input) {
      if (!UUID_PATTERN.test(input.targetId) || !UUID_PATTERN.test(input.companyId)) {
        throw new CompanyPaymentError(input.module === "products" ? "order_not_found" : "booking_not_found");
      }
      if (input.module === "products") {
        const loaded = await db
          .from("sales_orders")
          .select("id, company_id, order_number, status, payment_method, payment_status, currency, customer_name, customer_phone, customer_email")
          .eq("id", input.targetId)
          .eq("company_id", input.companyId)
          .maybeSingle();
        if (loaded.error) throw new Error(loaded.error.message);
        const order = asRow(loaded.data);
        if (!order) throw new CompanyPaymentError("order_not_found");
        if (str(order.status) === "cancelled") throw new CompanyPaymentError("order_cancelled");
        if (str(order.payment_method) !== "online") throw new CompanyPaymentError("order_not_online_payment");
        if (str(order.payment_status) === "paid") throw new CompanyPaymentError("nothing_to_pay");
        const currency = str(order.currency).trim().toUpperCase();
        if (!/^[A-Z]{3}$/.test(currency)) throw new CompanyPaymentError("currency_mismatch");
        return openCheckout({
          companyId: input.companyId,
          module: "products",
          targetId: input.targetId,
          orderNumber: str(order.order_number) || input.targetId.slice(0, 8),
          currency,
          replace: input.replace === true,
          customer: {
            name: nullable(order.customer_name),
            phone: nullable(order.customer_phone),
            email: nullable(order.customer_email),
          },
        });
      }
      const loaded = await db
        .from("scheduling_bookings")
        .select("id, company_id, status, payment_status, currency, confirmation_number, customer_id")
        .eq("id", input.targetId)
        .eq("company_id", input.companyId)
        .is("deleted_at", null)
        .maybeSingle();
      if (loaded.error) throw new Error(loaded.error.message);
      const booking = asRow(loaded.data);
      if (!booking) throw new CompanyPaymentError("booking_not_found");
      if (str(booking.status) === "cancelled") throw new CompanyPaymentError("order_cancelled");
      if (str(booking.payment_status) === "paid") throw new CompanyPaymentError("nothing_to_pay");
      const currency = str(booking.currency).trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) throw new CompanyPaymentError("currency_mismatch");
      let customerName: string | null = null;
      let customerPhone: string | null = null;
      const customerId = str(booking.customer_id);
      if (UUID_PATTERN.test(customerId)) {
        const customer = await db
          .from("customers")
          .select("name, phone")
          .eq("id", customerId)
          .eq("company_id", input.companyId)
          .maybeSingle();
        if (customer.error) throw new Error(customer.error.message);
        customerName = nullable(asRow(customer.data)?.name);
        customerPhone = nullable(asRow(customer.data)?.phone);
      }
      return openCheckout({
        companyId: input.companyId,
        module: "reservations",
        targetId: input.targetId,
        orderNumber: str(booking.confirmation_number) || input.targetId.slice(0, 8),
        currency,
        replace: input.replace === true,
        customer: { name: customerName, phone: customerPhone, email: null },
      });
    },

    async createPublicCheckout(input) {
      if (!UUID_PATTERN.test(input.targetId)) throw new CompanyPaymentError(input.module === "products" ? "order_not_found" : "booking_not_found");
      const target = asRow(await rpc(
        input.module === "products" ? "website_public_shop_payment_target" : "website_public_booking_payment_target",
        input.module === "products"
          ? { p_slug: input.slug, p_order_id: input.targetId, p_phone: input.phone }
          : { p_slug: input.slug, p_booking_id: input.targetId, p_phone: input.phone },
      ));
      if (!target?.companyId) throw new CompanyPaymentError("payment_unavailable");
      if (str(target.paymentStatus) === "paid") throw new CompanyPaymentError("nothing_to_pay");
      const currency = str(target.currency).trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) throw new CompanyPaymentError("currency_mismatch");
      return openCheckout({
        companyId: str(target.companyId),
        module: input.module,
        targetId: input.targetId,
        orderNumber: str(target.orderNumber) || input.targetId.slice(0, 8),
        currency,
        customer: {
          name: nullable(target.customerName),
          phone: nullable(target.customerPhone) ?? input.phone,
          email: null,
        },
      });
    },

    async refundAttempt(input) {
      const refund = asRow(await rpc("company_payment_refund_create", {
        p_company_id: input.companyId,
        p_attempt_id: input.attemptId,
        p_amount: input.amount,
        p_idempotency_key: input.idempotencyKey,
        p_reason: input.reason,
      }));
      if (!refund?.id) throw new Error("Company refund was not returned.");
      if (refund.status === "succeeded" || refund.status === "failed") {
        return { refundId: str(refund.id), status: str(refund.status), amount: Number(refund.amount), currency: str(refund.currency).trim() };
      }
      const attempt = asRow(checked(await db.from("company_payment_attempts").select("provider, provider_txn_ref, company_id, account_id").eq("id", input.attemptId).eq("company_id", input.companyId).maybeSingle()));
      const credentials = await loadCredentials(input.companyId, nullable(attempt?.account_id));
      const provider = credentials ? registry.get(credentials.provider) : null;
      const txn = nullable(attempt?.provider_txn_ref);
      if (!credentials || !provider || !txn || attempt?.provider !== credentials.provider || attempt.company_id !== input.companyId || attempt.account_id !== credentials.accountId) {
        const failed = asRow(await rpc("company_payment_refund_complete", { p_refund_id: refund.id, p_success: false, p_provider_refund_ref: null, p_error: "provider_account_unavailable" }));
        return { refundId: str(failed?.id), status: str(failed?.status), amount: Number(failed?.amount), currency: str(failed?.currency).trim() };
      }
      let result;
      try {
        result = await provider.refund(credentials, {
          refundId: str(refund.id),
          providerTxnRef: txn,
          amountCents: cents(refund.amount),
          currency: str(refund.currency).trim(),
        });
      } catch {
        result = { outcome: "unknown" as const };
      }
      if (result.outcome === "unknown") {
        return { refundId: str(refund.id), status: "pending", amount: Number(refund.amount), currency: str(refund.currency).trim() };
      }
      const done = asRow(await rpc("company_payment_refund_complete", {
        p_refund_id: refund.id,
        p_success: result.outcome === "succeeded",
        p_provider_refund_ref: result.outcome === "succeeded" ? result.providerRefundRef : null,
        p_error: result.outcome === "failed" ? result.error : null,
      }));
      return { refundId: str(done?.id), status: str(done?.status), amount: Number(done?.amount), currency: str(done?.currency).trim() };
    },

    async handleWebhook({ provider: providerKey, companyId, accountId, rawBody, headers, query }) {
      const provider = registry.get(providerKey);
      if (!provider || !UUID_PATTERN.test(companyId)) return { httpStatus: 404, body: { error: "not_found" } };
      if (accountId && !UUID_PATTERN.test(accountId)) return { httpStatus: 404, body: { error: "not_found" } };
      if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) return { httpStatus: 400, body: { error: "invalid_payload" } };
      const credentials = await loadCredentials(companyId.toLowerCase(), accountId, provider.key);
      if (!credentials || credentials.provider !== provider.key) return { httpStatus: 401, body: { error: "invalid_signature" } };
      const verified = provider.verifyWebhook(credentials, { rawBody, headers, query });
      if (!verified.ok) {
        return verified.reason === "invalid_payload"
          ? { httpStatus: 400, body: { error: "invalid_payload" } }
          : { httpStatus: 401, body: { error: "invalid_signature" } };
      }
      const event = verified.event;
      if (!event) return { httpStatus: 200, body: { received: true, applied: false, reason: "ignored" } };
      const applied = asRow(await rpc("company_payment_apply_webhook", {
        p_company_id: credentials.companyId,
        p_provider: provider.key,
        p_provider_event_id: `${credentials.companyId}:${event.eventId}`,
        p_status: event.status,
        p_amount: event.amount,
        p_currency: event.currency,
        p_attempt_id: event.attemptId,
        p_provider_order_ref: event.providerOrderRef,
        p_provider_txn_ref: event.providerTxnRef,
        p_payload: { ...(event.payload ?? {}), account_id: credentials.accountId },
      }));
      if (applied?.reason === "restaurant") {
        if (!options.applyRestaurantWebhook) {
          return { httpStatus: 200, body: { received: true, applied: false, reason: "restaurant" } };
        }
        return options.applyRestaurantWebhook({
          provider: provider.key,
          companyId: credentials.companyId,
          accountId: credentials.accountId,
          rawBody,
          headers,
          query,
        });
      }
      return { httpStatus: 200, body: { received: true, applied: applied?.applied === true, reason: str(applied?.reason) } };
    },
  };
}
