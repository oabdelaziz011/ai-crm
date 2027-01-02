import type { SupabaseClient } from "@supabase/supabase-js";
import type { RestaurantMerchantCredentials, RestaurantPaymentProviderCode } from "./restaurant-payment-provider.js";
import type {
  RestaurantPaymentAttempt,
  RestaurantPaymentOrder,
  RestaurantPaymentStore,
} from "./restaurant-payment-store.js";

type Row = Record<string, unknown>;

function asRow(value: unknown): Row | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Row;
}

function asRows(value: unknown): Row[] {
  if (Array.isArray(value)) return value.map(asRow).filter((row): row is Row => row !== null);
  const row = asRow(value);
  return row ? [row] : [];
}

function str(value: unknown): string {
  return value == null ? "" : String(value);
}

function num(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function rpc(client: SupabaseClient, name: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await client.rpc(name, args);
  if (error) throw new Error(error.message);
  return data;
}

function readAttempt(value: unknown): RestaurantPaymentAttempt {
  const row = asRows(value)[0];
  if (!row?.id) throw new Error("payment_attempt_missing");
  return {
    id: str(row.id),
    companyId: str(row.company_id),
    branchId: str(row.branch_id),
    orderId: str(row.order_id),
    provider: str(row.provider) as RestaurantPaymentProviderCode,
    status: str(row.status),
    amount: num(row.amount),
    currency: str(row.currency).trim(),
    checkoutUrl: row.checkout_url == null ? null : str(row.checkout_url),
    providerOrderRef: row.provider_order_ref == null ? null : str(row.provider_order_ref),
    expiresAt: str(row.expires_at),
  };
}

function readCredentials(value: unknown): RestaurantMerchantCredentials | null {
  const row = asRow(value);
  if (!row || typeof row.company_id !== "string") return null;
  const provider = str(row.provider);
  if (provider !== "paymob" && provider !== "sandbox" && provider !== "stripe") return null;
  const methods = Array.isArray(row.enabled_methods)
    ? row.enabled_methods.map((item) => String(item))
    : [];
  return {
    accountId: str(row.account_id),
    companyId: row.company_id,
    provider,
    mode: row.mode === "live" ? "live" : "test",
    connectionStatus: str(row.connection_status),
    enabledMethods: methods,
    publicConfig: asRow(row.public_config) ?? {},
    apiKey: typeof row.api_key === "string" && row.api_key ? row.api_key : null,
    hmacSecret: typeof row.hmac_secret === "string" && row.hmac_secret ? row.hmac_secret : null,
    webhookSecret: typeof row.webhook_secret === "string" && row.webhook_secret ? row.webhook_secret : null,
    updatedAt: row.updated_at == null ? null : String(row.updated_at),
    countryCode: row.country_code == null ? null : String(row.country_code),
    verifiedCurrency: row.verified_currency == null ? null : String(row.verified_currency).trim(),
  };
}

export function createSupabaseRestaurantPaymentStore(client: SupabaseClient): RestaurantPaymentStore {
  return {
    async credentials(companyId) {
      return readCredentials(await rpc(client, "restaurant_payment_credentials_for_provider", { p_company_id: companyId }));
    },
    async markVerified(companyId, ok, error) {
      await rpc(client, "restaurant_payment_account_mark_verified", {
        p_company_id: companyId,
        p_ok: ok,
        p_error: error,
        p_expected_updated_at: null,
      });
    },
    async createAttempt(input) {
      return readAttempt(
        await rpc(client, "restaurant_payment_attempt_create", {
          p_company_id: input.companyId,
          p_order_id: input.orderId,
          p_idempotency_key: input.idempotencyKey,
          p_currency: input.currency ?? null,
          p_expires_minutes: input.expiresMinutes ?? 30,
        }),
      );
    },
    async setCheckout(attemptId, providerOrderRef, checkoutUrl) {
      return readAttempt(
        await rpc(client, "restaurant_payment_attempt_set_checkout", {
          p_attempt_id: attemptId,
          p_provider_order_ref: providerOrderRef,
          p_checkout_url: checkoutUrl,
        }),
      );
    },
    async applyWebhook(input) {
      const result = asRow(
        await rpc(client, "restaurant_payment_apply_webhook", {
          p_company_id: input.companyId,
          p_provider: input.provider,
          p_provider_event_id: input.providerEventId,
          p_status: input.status,
          p_amount: input.amount,
          p_currency: input.currency,
          p_attempt_id: input.attemptId,
          p_order_id: input.orderId,
          p_provider_order_ref: input.providerOrderRef,
          p_provider_txn_ref: input.providerTxnRef,
          p_payload: input.payload,
        }),
      );
      return {
        applied: result?.applied === true,
        reason: typeof result?.reason === "string" ? result.reason : null,
      };
    },
    async loadOrder(companyId, orderId) {
      const { data, error } = await client
        .from("restaurant_orders")
        .select(
          "id, company_id, branch_id, order_number, display_number, total, currency, payment_status, payment_method, source_channel, guest_contact",
        )
        .eq("id", orderId)
        .eq("company_id", companyId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      const row = asRow(data);
      if (!row) return null;
      return {
        id: str(row.id),
        companyId: str(row.company_id),
        branchId: str(row.branch_id),
        orderNumber: str(row.order_number),
        displayNumber: row.display_number == null ? null : num(row.display_number),
        total: num(row.total),
        currency: str(row.currency).trim(),
        paymentStatus: str(row.payment_status),
        paymentMethod: row.payment_method == null ? null : str(row.payment_method),
        sourceChannel: str(row.source_channel),
        guestContact: asRow(row.guest_contact),
      } satisfies RestaurantPaymentOrder;
    },
    async loadAttempt(attemptId) {
      const { data, error } = await client
        .from("restaurant_payment_attempts")
        .select(
          "id, company_id, branch_id, order_id, provider, status, amount, currency, checkout_url, provider_order_ref, expires_at",
        )
        .eq("id", attemptId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ? readAttempt(data) : null;
    },
    async receiptText(orderId) {
      const { data, error } = await client
        .from("restaurant_orders")
        .select("order_number, display_number, total, currency, payment_status, payment_method")
        .eq("id", orderId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      const row = asRow(data);
      if (!row || str(row.payment_status) !== "paid") return null;
      const label = row.display_number == null ? str(row.order_number) : String(row.display_number);
      return `Receipt ${label}\nTotal ${num(row.total).toFixed(2)} ${str(row.currency).trim()}\nPayment paid`;
    },
    async findSocialConversation(orderId) {
      const { data, error } = await client
        .from("restaurant_social_order_contexts")
        .select("conversation_id, company_id, source_channel")
        .eq("last_order_id", orderId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      const row = asRow(data);
      if (!row) return null;
      return {
        conversationId: str(row.conversation_id),
        companyId: str(row.company_id),
        channel: str(row.source_channel),
      };
    },
    async findWebsiteChannel() {
      return null;
    },
    async completeRefund(refundId, ok, providerRefundRef, error) {
      await rpc(client, "restaurant_payment_refund_complete", {
        p_refund_id: refundId,
        p_success: ok,
        p_provider_refund_ref: providerRefundRef,
        p_error: error,
      });
    },
    async loadRefund(refundId) {
      const { data, error } = await client
        .from("restaurant_payment_refunds")
        .select("id, company_id, order_id, amount, status, attempt_id")
        .eq("id", refundId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      const row = asRow(data);
      if (!row) return null;
      let providerTxnRef: string | null = null;
      if (typeof row.attempt_id === "string") {
        const attempt = await client
          .from("restaurant_payment_attempts")
          .select("provider_txn_ref")
          .eq("id", row.attempt_id)
          .maybeSingle();
        if (attempt.error) throw new Error(attempt.error.message);
        const txn = asRow(attempt.data)?.provider_txn_ref;
        providerTxnRef = txn == null ? null : str(txn);
      }
      return {
        id: str(row.id),
        companyId: str(row.company_id),
        orderId: str(row.order_id),
        amount: num(row.amount),
        status: str(row.status),
        providerTxnRef,
      };
    },
  };
}
