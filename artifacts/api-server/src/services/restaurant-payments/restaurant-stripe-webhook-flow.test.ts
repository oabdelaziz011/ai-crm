/**
 * MOCKED Stripe restaurant checkout and webhook settlement.
 * These tests do not call Stripe and do not execute a real payment.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { hmacHex } from "./restaurant-payment-provider.js";
import { createRestaurantPaymentProviderRegistry } from "./restaurant-payment-provider-registry.js";
import { createRestaurantPaymentService } from "./restaurant-payment-service.js";

const COMPANY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORDER = "11111111-1111-4111-8111-111111111111";
const ATTEMPT = "22222222-2222-4222-8222-222222222222";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";

type Row = Record<string, unknown>;

function fakeDb(rpcs: Record<string, (args: Row) => unknown>, tables: Record<string, Row[]> = {}) {
  const calls: Array<{ name: string; args: Row }> = [];
  const db = {
    async rpc(name: string, args: Row = {}) {
      calls.push({ name, args });
      const handler = rpcs[name];
      return handler ? { data: handler(args), error: null } : { data: null, error: { message: `unexpected ${name}` } };
    },
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      const matching = () =>
        (tables[table] ?? []).filter((row) => filters.every(([column, value]) => (row[column] ?? null) === value));
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => (filters.push([column, value]), query),
        order: () => query,
        maybeSingle: async () => ({ data: matching()[0] ?? null, error: null }),
        then(resolve: (value: { data: Row[]; error: null }) => unknown) {
          return Promise.resolve(resolve({ data: matching(), error: null }));
        },
      };
      return query;
    },
  };
  return { db: db as unknown as SupabaseClient, calls };
}

const credentials = {
  account_id: ACCOUNT,
  company_id: COMPANY,
  provider: "stripe",
  mode: "test",
  connection_status: "verified",
  enabled_methods: ["card"],
  public_config: {},
  api_key: "sk_test_1234567890",
  hmac_secret: null,
  webhook_secret: "whsec_stripe",
  updated_at: "2026-12-22T00:00:00.000Z",
  country_code: "US",
  verified_currency: "EGP",
  priority: 1,
};

function signedCheckout(over: Row = {}) {
  const rawBody = Buffer.from(JSON.stringify({
    id: "evt_paid",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_test_1",
        payment_status: "paid",
        amount_total: 2500,
        currency: "egp",
        client_reference_id: ATTEMPT,
        payment_intent: "pi_test_1",
        metadata: { attempt_id: ATTEMPT },
        ...over,
      },
    },
  }));
  const timestamp = String(Math.floor(Date.now() / 1000));
  return {
    rawBody,
    headers: { "stripe-signature": `t=${timestamp},v1=${hmacHex("sha256", "whsec_stripe", `${timestamp}.${rawBody.toString("utf8")}`)}` },
    query: {},
  };
}

describe("restaurant Stripe payment flow (mocked)", () => {
  it("opens a Stripe test checkout URL and does not mark the order paid", async () => {
    const { db } = fakeDb(
      {
        restaurant_payment_credentials_resolve: () => credentials,
        restaurant_payment_credentials_list: () => [credentials],
        restaurant_payment_attempt_create: () => ({
          id: ATTEMPT,
          status: "pending",
          amount: "25.00",
          currency: "EGP",
          expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
        }),
        restaurant_payment_attempt_set_checkout: () => ({ id: ATTEMPT }),
      },
      {
        restaurant_orders: [{
          id: ORDER,
          company_id: COMPANY,
          order_number: "R-1",
          status: "pending",
          payment_status: "pending",
          payment_method: "online",
          total: "25.00",
          currency: "EGP",
          guest_contact: null,
        }],
        restaurant_payment_attempts: [],
      },
    );
    const service = createRestaurantPaymentService({
      db,
      registry: createRestaurantPaymentProviderRegistry({
        publicBaseUrl: "https://127.0.0.1:3012",
        fetchImpl: (async (url) => {
          if (String(url).includes("/account")) {
            return new Response(JSON.stringify({ id: "acct_test", default_currency: "egp" }), { status: 200 });
          }
          return new Response(JSON.stringify({
            id: "cs_test_1",
            url: "https://checkout.stripe.com/c/pay/cs_test_1",
          }), { status: 200 });
        }) as typeof fetch,
      }),
    });
    const link = await service.createPaymentLink({ companyId: COMPANY, orderId: ORDER });
    assert.match(link.checkoutUrl, /^https:\/\/checkout\.stripe\.com\//);
    assert.equal(link.amount, 25);
    assert.equal(link.currency, "EGP");
  });

  it("applies a signed Stripe paid webhook and rejects a bad signature", async () => {
    const receipts: string[] = [];
    const { db, calls } = fakeDb({
      restaurant_payment_credentials_resolve: () => credentials,
      restaurant_payment_credentials_list: () => [credentials],
      restaurant_payment_apply_webhook: () => ({
        applied: true,
        reason: "applied",
        order_id: ORDER,
        order_payment_status: "paid",
      }),
    });
    const service = createRestaurantPaymentService({
      db,
      sendReceipt: async ({ orderId }) => (receipts.push(orderId), { sent: true }),
    });
    const paid = await service.handleWebhook({
      provider: "stripe",
      companyId: COMPANY,
      accountId: ACCOUNT,
      ...signedCheckout(),
    });
    assert.equal(paid.httpStatus, 200);
    assert.equal(paid.body.applied, true);
    assert.deepEqual(receipts, [ORDER]);
    assert.equal(calls.find((call) => call.name === "restaurant_payment_apply_webhook")?.args.p_provider, "stripe");

    const bad = await service.handleWebhook({
      provider: "stripe",
      companyId: COMPANY,
      accountId: ACCOUNT,
      rawBody: signedCheckout().rawBody,
      headers: { "stripe-signature": `t=${Math.floor(Date.now() / 1000)},v1=${"0".repeat(64)}` },
      query: {},
    });
    assert.equal(bad.httpStatus, 401);
  });

  it("applies a signed Stripe failed payment without sending a paid receipt", async () => {
    const receipts: string[] = [];
    const updates: string[] = [];
    const { db } = fakeDb({
      restaurant_payment_credentials_resolve: () => credentials,
      restaurant_payment_credentials_list: () => [credentials],
      restaurant_payment_apply_webhook: () => ({
        applied: true,
        reason: "applied",
        order_id: ORDER,
        order_payment_status: "failed",
      }),
    });
    const service = createRestaurantPaymentService({
      db,
      sendReceipt: async ({ orderId }) => (receipts.push(orderId), { sent: true }),
      sendPaymentUpdate: async ({ orderId }) => (updates.push(orderId), { sent: true }),
    });
    const rawBody = Buffer.from(JSON.stringify({
      id: "evt_failed",
      type: "checkout.session.async_payment_failed",
      data: {
        object: {
          id: "cs_test_1",
          payment_status: "unpaid",
          amount_total: 2500,
          currency: "egp",
          client_reference_id: ATTEMPT,
          payment_intent: "pi_test_1",
          metadata: { attempt_id: ATTEMPT },
        },
      },
    }));
    const timestamp = String(Math.floor(Date.now() / 1000));
    const outcome = await service.handleWebhook({
      provider: "stripe",
      companyId: COMPANY,
      accountId: ACCOUNT,
      rawBody,
      headers: { "stripe-signature": `t=${timestamp},v1=${hmacHex("sha256", "whsec_stripe", `${timestamp}.${rawBody.toString("utf8")}`)}` },
      query: {},
    });
    assert.equal(outcome.body.applied, true);
    assert.deepEqual(receipts, []);
    assert.deepEqual(updates, [ORDER]);
  });

  it("does not apply a duplicate Stripe event twice", async () => {
    const receipts: string[] = [];
    const { db } = fakeDb({
      restaurant_payment_credentials_resolve: () => credentials,
      restaurant_payment_credentials_list: () => [credentials],
      restaurant_payment_apply_webhook: () => ({ applied: false, reason: "duplicate_event" }),
    });
    const service = createRestaurantPaymentService({
      db,
      sendReceipt: async ({ orderId }) => (receipts.push(orderId), { sent: true }),
    });
    const outcome = await service.handleWebhook({
      provider: "stripe",
      companyId: COMPANY,
      accountId: ACCOUNT,
      ...signedCheckout(),
    });
    assert.equal(outcome.body.reason, "duplicate_event");
    assert.deepEqual(receipts, []);
  });
});
