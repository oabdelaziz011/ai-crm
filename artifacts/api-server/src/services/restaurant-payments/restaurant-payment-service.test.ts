import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createRestaurantPaymentService } from "./restaurant-payment-service.js";
import { hmacHex } from "./restaurant-payment-provider.js";
import { createRestaurantPaymentProviderRegistry } from "./restaurant-payment-provider-registry.js";
import { SANDBOX_SIGNATURE_HEADER } from "./sandbox-restaurant-payment-provider.js";

const COMPANY_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const COMPANY_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ORDER_A = "11111111-1111-4111-8111-111111111111";
const ATTEMPT_A = "22222222-2222-4222-8222-222222222222";

function fakeDb(options: {
  companyId: string;
  secret: string;
  paymentStatus?: { value: string };
  appliedEvents?: string[];
  enabledMethods?: string[];
}): SupabaseClient {
  const appliedEvents = options.appliedEvents ?? [];
  const paymentStatus = options.paymentStatus ?? { value: "pending" };
  const db = {
    async rpc(name: string, args: Record<string, unknown>) {
      if (name === "restaurant_payment_credentials_for_provider" || name === "restaurant_payment_credentials_resolve" || name === "restaurant_payment_credentials_list") {
        if (args.p_company_id !== options.companyId) return { data: null, error: null };
        const account = {
          account_id: "acct",
          company_id: options.companyId,
          provider: "sandbox",
          mode: "test",
          connection_status: "verified",
          enabled_methods: options.enabledMethods ?? ["card"],
          public_config: {},
          api_key: null,
          hmac_secret: null,
          webhook_secret: options.secret,
          updated_at: "2026-12-22T00:00:00.000Z",
          priority: 1,
        };
        return { data: name === "restaurant_payment_credentials_list" ? [account] : account, error: null };
      }
      if (name === "restaurant_payment_attempt_create") {
        return {
          data: {
            id: ATTEMPT_A,
            company_id: options.companyId,
            order_id: ORDER_A,
            provider: "sandbox",
            status: "pending",
            amount: 40,
            currency: "USD",
            checkout_url: null,
            provider_order_ref: null,
            expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
          },
          error: null,
        };
      }
      if (name === "restaurant_payment_attempt_set_checkout") {
        return {
          data: {
            id: ATTEMPT_A,
            company_id: options.companyId,
            order_id: ORDER_A,
            provider: "sandbox",
            status: "pending",
            amount: 40,
            currency: "USD",
            checkout_url: args.p_checkout_url,
            provider_order_ref: args.p_provider_order_ref,
            expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
          },
          error: null,
        };
      }
      if (name === "restaurant_payment_apply_webhook") {
        const eventId = String(args.p_provider_event_id);
        if (appliedEvents.includes(eventId)) {
          return { data: { applied: false, reason: "duplicate_event", order_id: ORDER_A, order_payment_status: paymentStatus.value }, error: null };
        }
        if (args.p_amount !== 40 || args.p_currency !== "USD") {
          return { data: { applied: false, reason: "amount_mismatch", order_id: ORDER_A, order_payment_status: paymentStatus.value }, error: null };
        }
        appliedEvents.push(eventId);
        if (args.p_status === "paid") paymentStatus.value = "paid";
        return {
          data: {
            applied: true,
            reason: "applied",
            order_id: ORDER_A,
            order_payment_status: paymentStatus.value,
          },
          error: null,
        };
      }
      return { data: null, error: { message: `unexpected ${name}` } };
    },
    from(table: string) {
      const query = {
        select() { return query; },
        eq() { return query; },
        order() { return Promise.resolve({ data: [], error: null }); },
        async maybeSingle() {
          if (table === "restaurant_orders") {
            return {
              data: {
                id: ORDER_A,
                company_id: options.companyId,
                branch_id: "33333333-3333-4333-8333-333333333333",
                order_number: "R-1",
                total: 40,
                currency: "USD",
                payment_status: paymentStatus.value,
                payment_method: "online",
                status: "pending",
                guest_contact: { name: "Ada", phone: "0100", email: "ada@example.com" },
              },
              error: null,
            };
          }
          if (table === "restaurant_payment_attempts") {
            return {
              data: {
                id: ATTEMPT_A,
                company_id: options.companyId,
                order_id: ORDER_A,
                status: "pending",
                amount: 40,
                currency: "USD",
                checkout_url: null,
                expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
                provider_order_ref: null,
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
      };
      return query;
    },
  };
  return db as unknown as SupabaseClient;
}

describe("restaurant payment service (mocked)", () => {
  it("creates a sandbox payment link for the merchant company", async () => {
    const service = createRestaurantPaymentService({
      db: fakeDb({ companyId: COMPANY_A, secret: "secret-a" }),
      registry: createRestaurantPaymentProviderRegistry({ publicBaseUrl: "http://127.0.0.1:3000" }),
      publicBaseUrl: "http://127.0.0.1:3000",
      sendReceipt: async () => ({ sent: true }),
    });
    const link = await service.createPaymentLink({ companyId: COMPANY_A, orderId: ORDER_A });
    assert.match(link.checkoutUrl, /sandbox/);
    assert.equal(link.amount, 40);
  });

  it("rejects a webhook signed with another merchant secret", async () => {
    const service = createRestaurantPaymentService({
      db: fakeDb({ companyId: COMPANY_A, secret: "secret-a" }),
      sendReceipt: async () => ({ sent: true }),
    });
    const rawBody = Buffer.from(JSON.stringify({
      eventId: "evt-1",
      status: "paid",
      attemptId: ATTEMPT_A,
      amountCents: 4000,
      currency: "USD",
      transactionId: "txn-1",
    }));
    const outcome = await service.handleWebhook({
      provider: "sandbox",
      companyId: COMPANY_A,
      rawBody,
      headers: { [SANDBOX_SIGNATURE_HEADER]: hmacHex("sha256", "secret-b", rawBody) },
      query: {},
    });
    assert.equal(outcome.httpStatus, 401);
  });

  it("applies a verified paid webhook and ignores a duplicate event", async () => {
    const paymentStatus = { value: "pending" };
    const appliedEvents: string[] = [];
    const receipts: string[] = [];
    const service = createRestaurantPaymentService({
      db: fakeDb({ companyId: COMPANY_A, secret: "secret-a", paymentStatus, appliedEvents }),
      sendReceipt: async (input) => {
        receipts.push(input.orderId);
        return { sent: true };
      },
    });
    const rawBody = Buffer.from(JSON.stringify({
      eventId: "evt-paid",
      status: "paid",
      attemptId: ATTEMPT_A,
      amountCents: 4000,
      currency: "USD",
      transactionId: "txn-1",
    }));
    const signature = hmacHex("sha256", "secret-a", rawBody);
    const first = await service.handleWebhook({
      provider: "sandbox",
      companyId: COMPANY_A,
      rawBody,
      headers: { [SANDBOX_SIGNATURE_HEADER]: signature },
      query: {},
    });
    const second = await service.handleWebhook({
      provider: "sandbox",
      companyId: COMPANY_A,
      rawBody,
      headers: { [SANDBOX_SIGNATURE_HEADER]: signature },
      query: {},
    });
    assert.equal(first.httpStatus, 200);
    assert.equal(paymentStatus.value, "paid");
    assert.equal(second.body.applied, false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(receipts, [ORDER_A]);
  });

  it("does not mark an order paid or send a receipt when the amount does not match", async () => {
    const paymentStatus = { value: "pending" };
    const receipts: string[] = [];
    const service = createRestaurantPaymentService({
      db: fakeDb({ companyId: COMPANY_A, secret: "secret-a", paymentStatus }),
      sendReceipt: async (input) => {
        receipts.push(input.orderId);
        return { sent: true };
      },
    });
    const rawBody = Buffer.from(JSON.stringify({
      eventId: "evt-mismatch",
      status: "paid",
      attemptId: ATTEMPT_A,
      amountCents: 100,
      currency: "USD",
      transactionId: "txn-bad",
    }));
    const outcome = await service.handleWebhook({
      provider: "sandbox",
      companyId: COMPANY_A,
      rawBody,
      headers: { [SANDBOX_SIGNATURE_HEADER]: hmacHex("sha256", "secret-a", rawBody) },
      query: {},
    });
    assert.equal(outcome.httpStatus, 200);
    assert.equal(paymentStatus.value, "pending");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(receipts, []);
  });

  it("does not mark an order paid or send a receipt when the currency does not match", async () => {
    const paymentStatus = { value: "pending" };
    const receipts: string[] = [];
    const service = createRestaurantPaymentService({
      db: fakeDb({ companyId: COMPANY_A, secret: "secret-a", paymentStatus }),
      sendReceipt: async (input) => {
        receipts.push(input.orderId);
        return { sent: true };
      },
    });
    const rawBody = Buffer.from(JSON.stringify({
      eventId: "evt-currency",
      status: "paid",
      attemptId: ATTEMPT_A,
      amountCents: 4000,
      currency: "EUR",
      transactionId: "txn-currency",
    }));
    const outcome = await service.handleWebhook({
      provider: "sandbox",
      companyId: COMPANY_A,
      rawBody,
      headers: { [SANDBOX_SIGNATURE_HEADER]: hmacHex("sha256", "secret-a", rawBody) },
      query: {},
    });
    assert.equal(outcome.httpStatus, 200);
    assert.equal(paymentStatus.value, "pending");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(receipts, []);
  });

  it("does not create an attempt when the connected provider cannot take the order currency", async () => {
    let attempts = 0;
    const db = fakeDb({ companyId: COMPANY_A, secret: "secret-a" });
    const originalRpc = db.rpc.bind(db);
    db.rpc = (async (name: string, args: Record<string, unknown>) => {
      if (name === "restaurant_payment_credentials_list" || name === "restaurant_payment_credentials_resolve" || name === "restaurant_payment_credentials_for_provider") {
        const account = {
          account_id: "acct",
          company_id: COMPANY_A,
          provider: "paymob",
          mode: "test",
          connection_status: "verified",
          enabled_methods: ["card"],
          public_config: { integration_id: "11", iframe_id: "22" },
          api_key: "merchant-key",
          hmac_secret: "hmac",
          webhook_secret: null,
          updated_at: "2026-12-22T00:00:00.000Z",
          country_code: "EG",
          verified_currency: "EGP",
          priority: 1,
        };
        return { data: name === "restaurant_payment_credentials_list" ? [account] : account, error: null };
      }
      if (name === "restaurant_payment_attempt_create") attempts += 1;
      return originalRpc(name, args);
    }) as unknown as typeof db.rpc;
    const service = createRestaurantPaymentService({
      db,
      registry: createRestaurantPaymentProviderRegistry({ publicBaseUrl: "http://127.0.0.1:3000" }),
      publicBaseUrl: "http://127.0.0.1:3000",
      sendReceipt: async () => ({ sent: true }),
    });
    await assert.rejects(
      service.createPaymentLink({ companyId: COMPANY_A, orderId: ORDER_A }),
      /currency_unsupported/,
    );
    assert.equal(attempts, 0);
  });

  it("does not open card checkout when the merchant account has card payments disabled", async () => {
    const service = createRestaurantPaymentService({
      db: fakeDb({ companyId: COMPANY_A, secret: "secret-a", enabledMethods: ["wallet"] }),
      registry: createRestaurantPaymentProviderRegistry({ publicBaseUrl: "http://127.0.0.1:3000" }),
      publicBaseUrl: "http://127.0.0.1:3000",
      sendReceipt: async () => ({ sent: true }),
    });
    await assert.rejects(
      service.createPaymentLink({ companyId: COMPANY_A, orderId: ORDER_A }),
      /payment_unavailable/,
    );
  });

  it("does not load company B credentials for a company A webhook", async () => {
    const service = createRestaurantPaymentService({
      db: fakeDb({ companyId: COMPANY_B, secret: "secret-b" }),
      sendReceipt: async () => ({ sent: true }),
    });
    const rawBody = Buffer.from(JSON.stringify({
      eventId: "evt-1",
      status: "paid",
      attemptId: ATTEMPT_A,
      amountCents: 4000,
      currency: "USD",
      transactionId: "txn-1",
    }));
    const outcome = await service.handleWebhook({
      provider: "sandbox",
      companyId: COMPANY_A,
      rawBody,
      headers: { [SANDBOX_SIGNATURE_HEADER]: hmacHex("sha256", "secret-b", rawBody) },
      query: {},
    });
    assert.equal(outcome.httpStatus, 401);
  });

  it("keeps a verified payment when receipt delivery fails or is skipped", async () => {
    const paymentStatus = { value: "pending" };
    const service = createRestaurantPaymentService({
      db: fakeDb({ companyId: COMPANY_A, secret: "secret-a", paymentStatus }),
      sendReceipt: async () => {
        throw new Error("receipt_provider_down");
      },
    });
    const rawBody = Buffer.from(JSON.stringify({
      eventId: "evt-paid-receipt-fail",
      status: "paid",
      attemptId: ATTEMPT_A,
      amountCents: 4000,
      currency: "USD",
      transactionId: "txn-receipt-fail",
    }));
    const outcome = await service.handleWebhook({
      provider: "sandbox",
      companyId: COMPANY_A,
      rawBody,
      headers: { [SANDBOX_SIGNATURE_HEADER]: hmacHex("sha256", "secret-a", rawBody) },
      query: {},
    });
    assert.equal(outcome.httpStatus, 200);
    assert.equal(outcome.body.applied, true);
    assert.equal(paymentStatus.value, "paid");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(paymentStatus.value, "paid");
  });

  it("keeps a verified payment when notifications are disabled and the receipt is skipped", async () => {
    const paymentStatus = { value: "pending" };
    const receipts: string[] = [];
    const service = createRestaurantPaymentService({
      db: fakeDb({ companyId: COMPANY_A, secret: "secret-a", paymentStatus }),
      sendReceipt: async ({ orderId }) => {
        receipts.push(orderId);
        return { sent: false, reason: "notifications_disabled" };
      },
    });
    const rawBody = Buffer.from(JSON.stringify({
      eventId: "evt-paid-receipt-skip",
      status: "paid",
      attemptId: ATTEMPT_A,
      amountCents: 4000,
      currency: "USD",
      transactionId: "txn-receipt-skip",
    }));
    const outcome = await service.handleWebhook({
      provider: "sandbox",
      companyId: COMPANY_A,
      rawBody,
      headers: { [SANDBOX_SIGNATURE_HEADER]: hmacHex("sha256", "secret-a", rawBody) },
      query: {},
    });
    assert.equal(outcome.httpStatus, 200);
    assert.equal(paymentStatus.value, "paid");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(receipts, [ORDER_A]);
    assert.equal(paymentStatus.value, "paid");
  });
});
