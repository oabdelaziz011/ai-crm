/**
 * MOCKED: fetch and database RPCs are fakes. These tests do not prove the SQL
 * rules or real provider behaviour. The one REAL Paymob sandbox check at the end
 * is skipped unless a restaurant test key is supplied.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createPaymobRestaurantPaymentProvider, paymobHmacPayload } from "./paymob-restaurant-payment-provider.js";
import { hmacHex, type RestaurantMerchantCredentials } from "./restaurant-payment-provider.js";
import { createRestaurantPaymentProviderRegistry } from "./restaurant-payment-provider-registry.js";
import { createRestaurantReceiptSender, type RestaurantReceiptMessage } from "./restaurant-payment-receipt.js";
import { createRestaurantPaymentService } from "./restaurant-payment-service.js";
import { SANDBOX_SIGNATURE_HEADER } from "./sandbox-restaurant-payment-provider.js";

const COMPANY_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const COMPANY_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ORDER = "11111111-1111-4111-8111-111111111111";
const ATTEMPT = "22222222-2222-4222-8222-222222222222";
const CONVERSATION = "33333333-3333-4333-8333-333333333333";
const CART = "44444444-4444-4444-8444-444444444444";

type Row = Record<string, unknown>;
type Call = { name: string; args: Row };

/** Rows per table; `eq` filters are honoured so cross-company reads return nothing. */
function fakeDb(rpcs: Record<string, (args: Row) => unknown>, tables: Record<string, Row[]> = {}) {
  const calls: Call[] = [];
  const db = {
    async rpc(name: string, args: Row = {}) {
      calls.push({ name, args });
      const handler = rpcs[name];
      return handler ? { data: handler(args), error: null } : { data: null, error: { message: `unexpected ${name}` } };
    },
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      let patch: Row | null = null;
      const matching = () =>
        (tables[table] ?? []).filter((row) => filters.every(([column, value]) => (row[column] ?? null) === value));
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => (filters.push([column, value]), query),
        is: (column: string, value: unknown) => (filters.push([column, value]), query),
        order: () => query,
        limit: () => query,
        update: (values: Row) => ((patch = values), query),
        maybeSingle: async () => ({ data: matching()[0] ?? null, error: null }),
        then(resolve: (value: { data: Row[]; error: null }) => unknown) {
          const rows = matching();
          if (patch) rows.forEach((row) => Object.assign(row, patch));
          return Promise.resolve({ data: rows, error: null }).then(resolve);
        },
      };
      return query;
    },
  };
  return { db: db as unknown as SupabaseClient, calls };
}

function credentialsRow(companyId: string, over: Row = {}): Row {
  return {
    account_id: `account-${companyId}`,
    company_id: companyId,
    provider: "paymob",
    mode: "test",
    connection_status: "verified",
    enabled_methods: ["card"],
    public_config: { integration_id: "11", iframe_id: "22" },
    api_key: `key-${companyId}`,
    hmac_secret: `hmac-${companyId}`,
    webhook_secret: null,
    updated_at: "2026-12-22T00:00:00.123456+00:00",
    ...over,
  };
}

const credentialsRpc = (args: Row) =>
  args.p_company_id === COMPANY_A || args.p_company_id === COMPANY_B
    ? credentialsRow(String(args.p_company_id))
    : null;

const credentialsListRpc = (args: Row) => {
  const row = credentialsRpc(args);
  return row ? [row] : [];
};

function orderRow(companyId: string, over: Row = {}): Row {
  return {
    id: ORDER,
    company_id: companyId,
    order_number: "R-1",
    status: "pending",
    payment_status: "pending",
    payment_method: "online",
    total: "25.00",
    currency: "EGP",
    guest_contact: null,
    ...over,
  };
}

function attemptRow(args: Row, over: Row = {}): Row {
  return {
    id: ATTEMPT,
    company_id: args.p_company_id,
    order_id: ORDER,
    status: "pending",
    amount: "25.00",
    currency: "EGP",
    checkout_url: null,
    expires_at: new Date(Date.now() + 30 * 60_000),
    ...over,
  };
}

function paymobFetch(requests: Array<{ url: string; body: Row }>): typeof fetch {
  return (async (url: unknown, init?: RequestInit) => {
    const target = String(url);
    requests.push({ url: target, body: JSON.parse(String(init?.body ?? "{}")) as Row });
    if (target.includes("/ecommerce/integrations/")) return Response.json({ currency: "EGP" });
    if (target.endsWith("/auth/tokens")) return Response.json({ token: "auth" });
    if (target.endsWith("/ecommerce/orders")) return Response.json({ id: 77 });
    if (target.endsWith("/acceptance/payment_keys")) return Response.json({ token: "pay" });
    if (target.endsWith("/void_refund/refund")) return Response.json({ id: 501, success: true, pending: false });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
}

function transaction(over: Row = {}): Row {
  return {
    amount_cents: 2500,
    created_at: "2026-12-22T01:00:00",
    currency: "EGP",
    error_occured: false,
    has_parent_transaction: false,
    id: 99,
    integration_id: 11,
    is_3d_secure: true,
    is_auth: false,
    is_capture: false,
    is_refunded: false,
    is_standalone_payment: true,
    is_voided: false,
    order: { id: 77 },
    owner: 5,
    pending: false,
    source_data: { pan: "2346", sub_type: "MasterCard", type: "card" },
    success: true,
    ...over,
  };
}

function signed(txn: Row, secret: string) {
  return {
    rawBody: Buffer.from(JSON.stringify({ type: "TRANSACTION", obj: txn })),
    headers: {},
    query: { hmac: hmacHex("sha512", secret, paymobHmacPayload(txn)!) },
  };
}

describe("restaurant payment flows (mocked)", () => {
  it("opens checkout with the order company's own key and the order total in cents", async () => {
    const requests: Array<{ url: string; body: Row }> = [];
    const { db, calls } = fakeDb(
      {
        restaurant_payment_credentials_for_provider: credentialsRpc,
        restaurant_payment_credentials_resolve: credentialsRpc,
        restaurant_payment_credentials_list: credentialsListRpc,
        restaurant_payment_attempt_create: (args) => attemptRow(args),
        restaurant_payment_attempt_set_checkout: () => ({ id: ATTEMPT }),
      },
      { restaurant_orders: [orderRow(COMPANY_B)] },
    );
    const service = createRestaurantPaymentService({
      db,
      registry: createRestaurantPaymentProviderRegistry({ fetchImpl: paymobFetch(requests) }),
    });
    await service.createPaymentLink({ companyId: COMPANY_B, orderId: ORDER });

    assert.equal(requests[0]?.body.api_key, `key-${COMPANY_B}`);
    assert.equal(JSON.stringify(requests).includes(`key-${COMPANY_A}`), false);
    assert.equal(requests.find((request) => request.url.endsWith("/ecommerce/orders"))?.body.amount_cents, "2500");
    assert.ok(calls.every((call) => call.args.p_company_id === undefined || call.args.p_company_id === COMPANY_B));
    await assert.rejects(service.createPaymentLink({ companyId: COMPANY_A, orderId: ORDER }), /order_not_found/);
  });

  it("does not hand out an expired attempt and creates a new one", async () => {
    const keys: string[] = [];
    const { db } = fakeDb(
      {
        restaurant_payment_credentials_for_provider: credentialsRpc,
        restaurant_payment_credentials_resolve: credentialsRpc,
        restaurant_payment_credentials_list: credentialsListRpc,
        restaurant_payment_attempt_create: (args) => {
          keys.push(String(args.p_idempotency_key));
          return keys.length === 1
            ? attemptRow(args, { status: "expired", expires_at: new Date(Date.now() - 1000) })
            : attemptRow(args);
        },
        restaurant_payment_attempt_set_checkout: () => ({ id: ATTEMPT }),
      },
      {
        restaurant_orders: [orderRow(COMPANY_A)],
        restaurant_payment_attempts: [
          attemptRow({ p_company_id: COMPANY_A }, {
            checkout_url: "https://old.example/pay",
            provider: "paymob",
            account_id: `account-${COMPANY_A}`,
            expires_at: new Date(Date.now() - 1000),
          }),
        ],
      },
    );
    const service = createRestaurantPaymentService({
      db,
      registry: createRestaurantPaymentProviderRegistry({ fetchImpl: paymobFetch([]) }),
    });
    const link = await service.createPaymentLink({ companyId: COMPANY_A, orderId: ORDER });
    assert.equal(link.reused, false);
    assert.notEqual(link.checkoutUrl, "https://old.example/pay");
    assert.equal(keys.length, 2);
    assert.notEqual(keys[0], keys[1]);
  });

  it("forwards a wrong amount to the database and sends no receipt when rejected", async () => {
    const receipts: string[] = [];
    const { db, calls } = fakeDb({
      restaurant_payment_credentials_for_provider: credentialsRpc,
        restaurant_payment_credentials_resolve: credentialsRpc,
        restaurant_payment_credentials_list: credentialsListRpc,
      restaurant_payment_apply_webhook: () => ({ applied: false, reason: "amount_mismatch" }),
    });
    const service = createRestaurantPaymentService({
      db,
      sendReceipt: async ({ orderId }) => (receipts.push(orderId), { sent: true }),
    });
    const outcome = await service.handleWebhook({
      provider: "paymob",
      companyId: COMPANY_A,
      ...signed(transaction({ amount_cents: 100 }), `hmac-${COMPANY_A}`),
    });
    assert.equal(outcome.body.reason, "amount_mismatch");
    const apply = calls.find((call) => call.name === "restaurant_payment_apply_webhook");
    assert.equal(apply?.args.p_amount, 1);
    assert.equal(apply?.args.p_provider_order_ref, "77");
    assert.equal(apply?.args.p_provider_event_id, `${COMPANY_A}:99:paid`);
    assert.deepEqual(receipts, []);
  });

  it("refuses a Paymob webhook tampered after signing or signed by another merchant", async () => {
    const { db, calls } = fakeDb({
      restaurant_payment_credentials_for_provider: credentialsRpc,
      restaurant_payment_credentials_resolve: credentialsRpc,
      restaurant_payment_credentials_list: credentialsListRpc,
    });
    const service = createRestaurantPaymentService({ db });
    const genuine = signed(transaction(), `hmac-${COMPANY_A}`);
    const tampered = {
      ...genuine,
      rawBody: Buffer.from(JSON.stringify({ type: "TRANSACTION", obj: transaction({ amount_cents: 1 }) })),
    };
    const forged = await service.handleWebhook({ provider: "paymob", companyId: COMPANY_A, ...tampered });
    const crossed = await service.handleWebhook({ provider: "paymob", companyId: COMPANY_B, ...genuine });
    assert.equal(forged.httpStatus, 401);
    assert.equal(crossed.httpStatus, 401);
    assert.equal(calls.some((call) => call.name === "restaurant_payment_apply_webhook"), false);
  });

  it("rejects a sandbox signature for a company whose account uses Paymob", async () => {
    const { db } = fakeDb({
      restaurant_payment_credentials_for_provider: credentialsRpc,
      restaurant_payment_credentials_resolve: credentialsRpc,
      restaurant_payment_credentials_list: credentialsListRpc,
    });
    const rawBody = Buffer.from(JSON.stringify({ eventId: "e", status: "paid", attemptId: ATTEMPT }));
    const outcome = await createRestaurantPaymentService({ db }).handleWebhook({
      provider: "sandbox",
      companyId: COMPANY_A,
      rawBody,
      headers: { [SANDBOX_SIGNATURE_HEADER]: hmacHex("sha256", "guess", rawBody) },
      query: {},
    });
    assert.equal(outcome.httpStatus, 401);
  });

  it("marks a failed Paymob verification as not verified", async () => {
    const { db, calls } = fakeDb({
      restaurant_payment_credentials_for_provider: credentialsRpc,
        restaurant_payment_credentials_resolve: credentialsRpc,
        restaurant_payment_credentials_list: credentialsListRpc,
      restaurant_payment_account_mark_verified: () => ({ connection_status: "failed" }),
    });
    const service = createRestaurantPaymentService({
      db,
      registry: createRestaurantPaymentProviderRegistry({
        fetchImpl: (async () => new Response("{}", { status: 401 })) as typeof fetch,
      }),
    });
    const result = await service.verifyAccount({ companyId: COMPANY_A });
    assert.equal(result.verified, false);
    assert.equal(typeof result.error, "string");
    assert.equal(result.error?.includes(`key-${COMPANY_A}`), false);
    const mark = calls.find((call) => call.name === "restaurant_payment_account_mark_verified");
    assert.equal(mark?.args.p_ok, false);
    assert.equal(mark?.args.p_expected_updated_at, "2026-12-22T00:00:00.123456+00:00");
    assert.equal(JSON.stringify(result).includes(`key-${COMPANY_A}`), false);
  });

  it("asks the provider for an online refund only once", async () => {
    const requests: Array<{ url: string; body: Row }> = [];
    const refund: Row = {
      id: "55555555-5555-4555-8555-555555555555",
      company_id: COMPANY_A,
      attempt_id: ATTEMPT,
      method: "online",
      status: "pending",
      amount: "10.00",
      currency: "EGP",
      error_message: null,
    };
    const { db } = fakeDb(
      {
        restaurant_payment_credentials_for_provider: credentialsRpc,
        restaurant_payment_credentials_resolve: credentialsRpc,
        restaurant_payment_credentials_list: credentialsListRpc,
        restaurant_payment_refund_complete: (args) => ({ ...refund, status: args.p_success ? "succeeded" : "failed" }),
      },
      {
        restaurant_orders: [orderRow(COMPANY_A, { payment_status: "paid" })],
        restaurant_payment_refunds: [refund],
        restaurant_payment_attempts: [
          { id: ATTEMPT, company_id: COMPANY_A, provider: "paymob", provider_txn_ref: "99", account_id: `account-${COMPANY_A}` },
        ],
      },
    );
    const staff = fakeDb({ restaurant_payment_refund: () => ({ ...refund }) });
    const service = createRestaurantPaymentService({
      db,
      registry: createRestaurantPaymentProviderRegistry({ fetchImpl: paymobFetch(requests) }),
    });
    const input = {
      companyId: COMPANY_A,
      orderId: ORDER,
      amount: 10,
      reason: null,
      idempotencyKey: "refund-key-1",
      staffDb: staff.db,
    };
    assert.equal((await service.refundOrder(input)).status, "succeeded");
    await service.refundOrder(input);
    const sent = requests.filter((request) => request.url.endsWith("/void_refund/refund"));
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.body.amount_cents, "1000");
  });

  it("fails a pending refund when Paymob sends a signed failed refund callback", async () => {
    const refund: Row = {
      id: "55555555-5555-4555-8555-555555555555",
      company_id: COMPANY_A,
      attempt_id: ATTEMPT,
      method: "online",
      status: "pending",
      amount: "10.00",
      currency: "EGP",
      provider_refund_ref: null,
    };
    const { db, calls } = fakeDb(
      {
        restaurant_payment_credentials_for_provider: credentialsRpc,
        restaurant_payment_credentials_resolve: credentialsRpc,
        restaurant_payment_credentials_list: credentialsListRpc,
        restaurant_payment_refund_complete: (args) => ({ ...refund, status: args.p_success ? "succeeded" : "failed" }),
      },
      { restaurant_payment_refunds: [refund] },
    );
    const service = createRestaurantPaymentService({ db });
    const outcome = await service.handleWebhook({
      provider: "paymob",
      companyId: COMPANY_A,
      ...signed(transaction({
        id: 501,
        amount_cents: 1000,
        has_parent_transaction: true,
        success: false,
        is_refunded: false,
        is_capture: false,
      }), `hmac-${COMPANY_A}`),
    });
    assert.equal(outcome.httpStatus, 200);
    assert.equal(outcome.body.reason, "refund_failed");
    const complete = calls.find((call) => call.name === "restaurant_payment_refund_complete");
    assert.equal(complete?.args.p_success, false);
    assert.equal(complete?.args.p_refund_id, refund.id);
  });

  it("sends a receipt only to the conversation that placed that order", async () => {
    const tables = (orderOver: Row, contextOver: Row = {}) => ({
      restaurant_orders: [
        orderRow(COMPANY_A, {
          payment_status: "paid",
          source_channel: "whatsapp",
          cart_id: CART,
          idempotency_key: `social:${CONVERSATION}:${CART}`,
          ...orderOver,
        }),
      ],
      restaurant_social_order_contexts: [
        {
          company_id: COMPANY_A,
          conversation_id: CONVERSATION,
          company_channel_id: "channel-1",
          source_channel: "whatsapp",
          session_key: "session-own",
          content_language: "en",
          ...contextOver,
        },
      ],
      restaurant_carts: [{ id: CART, company_id: COMPANY_A, session_key: "session-own" }],
      conversations: [{ id: CONVERSATION, company_id: COMPANY_A, deleted_at: null }],
      restaurant_settings: [{ company_id: COMPANY_A, customer_order_notifications_enabled: true }],
      channel_sessions: [
        {
          company_id: COMPANY_A,
          conversation_id: CONVERSATION,
          channel_key: "whatsapp",
          company_channel_id: "channel-1",
          external_thread_id: "customer-thread",
          last_inbound_at: new Date().toISOString(),
        },
      ],
    });
    const sent: RestaurantReceiptMessage[] = [];
    const claimed = new Set<string>();
    const run = (rows: Record<string, Row[]>, companyId = COMPANY_A) =>
      createRestaurantReceiptSender({
        db: fakeDb({
          restaurant_payment_receipt_claim: () => {
            const key = `${companyId}:${ORDER}`;
            if (claimed.has(key) && rows.restaurant_orders?.[0]?.source_channel === "whatsapp" && companyId === COMPANY_A) {
              return { claimed: false, reason: "already_sent" };
            }
            claimed.add(key);
            return { claimed: true, id: "note-1" };
          },
          restaurant_order_customer_notification_mark: () => null,
        }, rows).db,
        dispatch: async (message) => void sent.push(message),
      })({ companyId, orderId: ORDER });

    assert.deepEqual(await run(tables({})), { sent: true });
    assert.equal(sent[0]?.externalThreadId, "customer-thread");
    // A website visitor who copies another conversation's key shape gets nothing.
    assert.equal((await run(tables({ source_channel: "website" }))).sent, false);
    assert.equal((await run(tables({}, { session_key: "someone-else" }))).sent, false);
    assert.equal((await run(tables({ payment_status: "pending" }))).sent, false);
    assert.equal((await run(tables({}), COMPANY_B)).sent, false);
    assert.equal(sent.length, 1);
    assert.deepEqual(await run(tables({})), { sent: false, reason: "already_sent" });
    assert.equal(sent.length, 1);
  });

  it("notifies a failed payment without marking the order paid or sending a receipt", async () => {
    const receipts: string[] = [];
    const updates: string[] = [];
    const { db } = fakeDb({
      restaurant_payment_credentials_for_provider: credentialsRpc,
      restaurant_payment_credentials_resolve: credentialsRpc,
      restaurant_payment_credentials_list: credentialsListRpc,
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
    const outcome = await service.handleWebhook({
      provider: "paymob",
      companyId: COMPANY_A,
      ...signed(transaction({ success: false }), `hmac-${COMPANY_A}`),
    });
    assert.equal(outcome.body.applied, true);
    assert.deepEqual(receipts, []);
    assert.deepEqual(updates, [ORDER]);
  });

  it("keeps a paid order paid when the WhatsApp receipt cannot be delivered", async () => {
    const { db } = fakeDb({
      restaurant_payment_credentials_for_provider: credentialsRpc,
      restaurant_payment_credentials_resolve: credentialsRpc,
      restaurant_payment_credentials_list: credentialsListRpc,
      restaurant_payment_apply_webhook: () => ({
        applied: true,
        reason: "applied",
        order_id: ORDER,
        order_payment_status: "paid",
      }),
    });
    const service = createRestaurantPaymentService({
      db,
      sendReceipt: async () => {
        throw new Error("whatsapp_unavailable");
      },
    });
    const outcome = await service.handleWebhook({
      provider: "paymob",
      companyId: COMPANY_A,
      ...signed(transaction(), `hmac-${COMPANY_A}`),
    });
    assert.equal(outcome.httpStatus, 200);
    assert.equal(outcome.body.applied, true);
  });

  it("never reads platform billing credentials", () => {
    const folder = fileURLToPath(new URL(".", import.meta.url));
    for (const file of readdirSync(folder).filter((name) => !name.endsWith(".test.ts"))) {
      const source = readFileSync(`${folder}/${file}`, "utf8");
      assert.doesNotMatch(source, /env(\.|\[["'])(PAYMOB|STRIPE)_/, file);
      assert.doesNotMatch(source, /billing_checkout|payment_intents"/, file);
    }
  });
});

const liveKey = process.env.RESTAURANT_PAYMOB_TEST_API_KEY?.trim();

describe("Paymob sandbox (REAL network)", () => {
  it(
    "authenticates a restaurant test merchant",
    { skip: liveKey ? false : "set RESTAURANT_PAYMOB_TEST_API_KEY to run against Paymob" },
    async () => {
      const credentials: RestaurantMerchantCredentials = {
        accountId: "live-check",
        companyId: COMPANY_A,
        provider: "paymob",
        mode: "test",
        connectionStatus: "pending",
        enabledMethods: ["card"],
        publicConfig: {
          integration_id: process.env.RESTAURANT_PAYMOB_TEST_INTEGRATION_ID ?? "1",
          iframe_id: process.env.RESTAURANT_PAYMOB_TEST_IFRAME_ID ?? "1",
        },
        apiKey: liveKey ?? null,
        hmacSecret: "not-used-by-authentication",
        webhookSecret: null,
        updatedAt: null,
      };
      assert.deepEqual(await createPaymobRestaurantPaymentProvider().verifyAccount(credentials), { ok: true });
    },
  );
});
