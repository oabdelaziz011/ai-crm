/**
 * MOCKED payment-link replacement, unknown checkout, and fallback guards.
 * These tests do not call a real provider and do not create a charge.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createRestaurantPaymentProviderRegistry } from "../restaurant-payments/restaurant-payment-provider-registry.js";
import { createRestaurantPaymentService } from "../restaurant-payments/restaurant-payment-service.js";
import { createCompanyPaymentService } from "./company-payment-service.js";

const COMPANY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ORDER = "11111111-1111-4111-8111-111111111111";
const BOOKING = "22222222-2222-4222-8222-222222222222";
const ATTEMPT = "33333333-3333-4333-8333-333333333333";
const NEXT = "44444444-4444-4444-8444-444444444444";

type Row = Record<string, unknown>;

function sandboxAccount(companyId: string) {
  return {
    account_id: "acct-sandbox",
    company_id: companyId,
    provider: "sandbox",
    mode: "test",
    connection_status: "verified",
    enabled_methods: ["card"],
    public_config: { supported_currencies: ["USD"] },
    api_key: "sandbox-key",
    hmac_secret: "sandbox-hmac",
    webhook_secret: "sandbox-secret",
    updated_at: "2026-12-22T00:00:00.000Z",
    country_code: "US",
    verified_currency: "USD",
    priority: 2,
  };
}

function stripeAccount(companyId: string) {
  return {
    ...sandboxAccount(companyId),
    account_id: "acct-stripe",
    provider: "stripe",
    api_key: "sk_test_1234567890",
    webhook_secret: "whsec_test",
    verified_currency: "USD",
    priority: 1,
  };
}

describe("payment link safety (mocked)", () => {
  it("reuses a valid restaurant link on normal generation and replaces it only after the old session is closed", async () => {
    const attempts: Row[] = [{
      id: ATTEMPT,
      company_id: COMPANY,
      order_id: ORDER,
      status: "pending",
      amount: 40,
      currency: "USD",
      provider: "sandbox",
      account_id: "acct-sandbox",
      checkout_url: "http://127.0.0.1:3000/api/public/restaurant-payments/sandbox/" + ATTEMPT,
      expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
      provider_order_ref: `sandbox-order-${ATTEMPT}`,
    }];
    const history = [...attempts];
    const db = {
      async rpc(name: string, args: Row) {
        if (name === "restaurant_payment_credentials_list" || name === "restaurant_payment_credentials_resolve") {
          if (args.p_company_id !== COMPANY) return { data: name.endsWith("list") ? [] : null, error: null };
          return { data: name.endsWith("list") ? [sandboxAccount(COMPANY)] : sandboxAccount(COMPANY), error: null };
        }
        if (name === "payment_attempt_set_checkout_state") {
          const row = attempts.find((attempt) => attempt.id === args.p_attempt_id);
          if (row) row.status = args.p_status;
          return { data: { attempt_id: args.p_attempt_id, status: args.p_status }, error: null };
        }
        if (name === "restaurant_payment_attempt_create") {
          const created = {
            id: NEXT,
            company_id: COMPANY,
            order_id: ORDER,
            status: "pending",
            amount: 40,
            currency: "USD",
            provider: "sandbox",
            account_id: "acct-sandbox",
            checkout_url: null,
            expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
          };
          attempts.push(created);
          history.push(created);
          return { data: created, error: null };
        }
        if (name === "restaurant_payment_attempt_set_checkout") {
          const row = attempts.find((attempt) => attempt.id === args.p_attempt_id);
          if (row) row.checkout_url = args.p_checkout_url;
          return { data: { id: args.p_attempt_id }, error: null };
        }
        return { data: null, error: { message: `unexpected ${name}` } };
      },
      from(table: string) {
        const query = {
          select() { return query; },
          eq() { return query; },
          order() { return Promise.resolve({ data: table === "restaurant_payment_attempts" ? attempts : [], error: null }); },
          async maybeSingle() {
            return {
              data: {
                id: ORDER,
                company_id: COMPANY,
                order_number: "R-1",
                status: "pending",
                payment_status: "pending",
                payment_method: "online",
                total: 40,
                currency: "USD",
                guest_contact: { name: "Ada" },
              },
              error: null,
            };
          },
        };
        return query;
      },
    };
    const service = createRestaurantPaymentService({
      db: db as unknown as SupabaseClient,
      registry: createRestaurantPaymentProviderRegistry({ publicBaseUrl: "http://127.0.0.1:3000" }),
      publicBaseUrl: "http://127.0.0.1:3000",
    });
    const reused = await service.createPaymentLink({ companyId: COMPANY, orderId: ORDER });
    assert.equal(reused.reused, true);
    assert.equal(reused.checkoutUrl, attempts[0]?.checkout_url);
    const replaced = await service.createPaymentLink({ companyId: COMPANY, orderId: ORDER, replace: true });
    assert.equal(replaced.reused, false);
    assert.notEqual(replaced.checkoutUrl, reused.checkoutUrl);
    assert.equal(history.length, 2);
    assert.equal(history[0]?.status, "cancelled");
  });

  it("refuses a Paymob replacement while the unpaid session cannot be invalidated", async () => {
    const paymob = {
      account_id: "acct-paymob",
      company_id: COMPANY,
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
    const db = {
      async rpc(name: string, args: Row) {
        if (name === "restaurant_payment_credentials_list" || name === "restaurant_payment_credentials_resolve") {
          return { data: name.endsWith("list") ? [paymob] : paymob, error: null };
        }
        return { data: null, error: { message: `unexpected ${name}` } };
      },
      from(table: string) {
        const query = {
          select() { return query; },
          eq() { return query; },
          order() {
            return Promise.resolve({
              data: table === "restaurant_payment_attempts" ? [{
                id: ATTEMPT,
                status: "pending",
                amount: 25,
                currency: "EGP",
                provider: "paymob",
                account_id: "acct-paymob",
                checkout_url: "https://accept.paymob.com/api/acceptance/iframes/22?payment_token=old",
                expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
                provider_order_ref: "77",
              }] : [],
              error: null,
            });
          },
          async maybeSingle() {
            return {
              data: {
                id: ORDER,
                company_id: COMPANY,
                order_number: "R-2",
                status: "pending",
                payment_status: "pending",
                payment_method: "online",
                total: 25,
                currency: "EGP",
                guest_contact: null,
              },
              error: null,
            };
          },
        };
        return query;
      },
    };
    const service = createRestaurantPaymentService({
      db: db as unknown as SupabaseClient,
      registry: createRestaurantPaymentProviderRegistry({
        fetchImpl: (async () => new Response("{}", { status: 500 })) as typeof fetch,
      }),
    });
    await assert.rejects(
      service.createPaymentLink({ companyId: COMPANY, orderId: ORDER, replace: true }),
      /payment_session_not_invalidated/,
    );
  });

  it("marks a timed-out checkout unknown and does not fall back to another provider", async () => {
    const created: string[] = [];
    const statuses: string[] = [];
    const db = {
      async rpc(name: string, args: Row) {
        if (name === "company_payment_credentials_list") return { data: [stripeAccount(COMPANY), sandboxAccount(COMPANY)], error: null };
        if (name === "company_payment_credentials_resolve") {
          const account = args.p_account_id === "acct-sandbox" ? sandboxAccount(COMPANY) : stripeAccount(COMPANY);
          return { data: account, error: null };
        }
        if (name === "company_payment_attempt_create") {
          created.push(String(args.p_account_id));
          return {
            data: {
              id: ATTEMPT,
              status: "pending",
              amount: 25,
              currency: "USD",
              checkout_url: null,
              expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
            },
            error: null,
          };
        }
        if (name === "payment_attempt_set_checkout_state") {
          statuses.push(String(args.p_status));
          return { data: { status: args.p_status }, error: null };
        }
        return { data: null, error: { message: `unexpected ${name}` } };
      },
      from(table: string) {
        const query = {
          select() { return query; },
          eq() { return query; },
          is() { return query; },
          order() { return Promise.resolve({ data: [], error: null }); },
          async maybeSingle() {
            if (table === "sales_orders") {
              return {
                data: {
                  id: ORDER,
                  company_id: COMPANY,
                  order_number: "S-1",
                  status: "pending_approval",
                  payment_method: "online",
                  payment_status: "pending",
                  currency: "USD",
                  customer_name: "Ada",
                  customer_phone: "01000000000",
                  customer_email: null,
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
    const registry = createRestaurantPaymentProviderRegistry({
      publicBaseUrl: "http://127.0.0.1:3000",
      fetchImpl: (async () => {
        throw new Error("timeout");
      }) as typeof fetch,
    });
    const service = createCompanyPaymentService({ db: db as unknown as SupabaseClient, registry });
    await assert.rejects(
      service.createStaffCheckout({ companyId: COMPANY, module: "products", targetId: ORDER }),
      /checkout_outcome_unknown/,
    );
    assert.deepEqual(created, ["acct-stripe"]);
    assert.equal(statuses.includes("unknown"), true);
    assert.equal(created.includes("acct-sandbox"), false);
  });

  it("replaces a reservations sandbox link only after closing the previous session", async () => {
    const attempts: Row[] = [{
      id: ATTEMPT,
      company_id: COMPANY,
      booking_id: BOOKING,
      status: "pending",
      amount: 25,
      currency: "USD",
      provider: "sandbox",
      account_id: "acct-sandbox",
      checkout_url: "http://127.0.0.1:3000/api/public/restaurant-payments/sandbox/" + ATTEMPT,
      expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
      provider_order_ref: `sandbox-order-${ATTEMPT}`,
    }];
    const db = {
      async rpc(name: string, args: Row) {
        if (name === "company_payment_credentials_list" || name === "company_payment_credentials_resolve") {
          return { data: name.endsWith("list") ? [sandboxAccount(COMPANY)] : sandboxAccount(COMPANY), error: null };
        }
        if (name === "payment_attempt_set_checkout_state") {
          const row = attempts.find((attempt) => attempt.id === args.p_attempt_id);
          if (row) row.status = args.p_status;
          return { data: { status: args.p_status }, error: null };
        }
        if (name === "company_payment_attempt_create") {
          const created = {
            id: NEXT,
            status: "pending",
            amount: 25,
            currency: "USD",
            checkout_url: null,
            expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
          };
          attempts.push(created);
          return { data: created, error: null };
        }
        if (name === "company_payment_attempt_set_checkout") return { data: { id: args.p_attempt_id }, error: null };
        return { data: null, error: { message: `unexpected ${name}` } };
      },
      from(table: string) {
        const query = {
          select() { return query; },
          eq() { return query; },
          is() { return query; },
          order() { return Promise.resolve({ data: table === "company_payment_attempts" ? attempts : [], error: null }); },
          async maybeSingle() {
            if (table === "scheduling_bookings") {
              return {
                data: {
                  id: BOOKING,
                  company_id: COMPANY,
                  status: "pending",
                  payment_status: "pending",
                  currency: "USD",
                  confirmation_number: "B-1",
                  customer_id: null,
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
    const service = createCompanyPaymentService({
      db: db as unknown as SupabaseClient,
      registry: createRestaurantPaymentProviderRegistry({ publicBaseUrl: "http://127.0.0.1:3000" }),
      publicBaseUrl: "http://127.0.0.1:3000",
    });
    const reused = await service.createStaffCheckout({ companyId: COMPANY, module: "reservations", targetId: BOOKING });
    assert.equal(reused.reused, true);
    const replaced = await service.createStaffCheckout({ companyId: COMPANY, module: "reservations", targetId: BOOKING, replace: true });
    assert.equal(replaced.reused, false);
    assert.notEqual(replaced.checkoutUrl, reused.checkoutUrl);
    assert.equal(attempts[0]?.status, "cancelled");
    assert.equal(attempts.length, 2);
  });

  it("allows a new products checkout only after reconciliation confirms the first session was not created", async () => {
    let creates = 0;
    const db = {
      async rpc(name: string, args: Row) {
        if (name === "company_payment_credentials_list" || name === "company_payment_credentials_resolve") {
          return { data: name.endsWith("list") ? [sandboxAccount(COMPANY)] : sandboxAccount(COMPANY), error: null };
        }
        if (name === "payment_attempt_set_checkout_state") return { data: { status: args.p_status }, error: null };
        if (name === "company_payment_attempt_create") {
          creates += 1;
          return {
            data: {
              id: creates === 1 ? ATTEMPT : NEXT,
              status: "pending",
              amount: 25,
              currency: "USD",
              checkout_url: null,
              expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
            },
            error: null,
          };
        }
        if (name === "company_payment_attempt_set_checkout") return { data: { id: args.p_attempt_id }, error: null };
        return { data: null, error: { message: `unexpected ${name}` } };
      },
      from(table: string) {
        const query = {
          select() { return query; },
          eq() { return query; },
          order() {
            return Promise.resolve({
              data: creates === 0 ? [{
                id: ATTEMPT,
                status: "unknown",
                amount: 25,
                currency: "USD",
                provider: "sandbox",
                account_id: "acct-sandbox",
                checkout_url: null,
                expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
                provider_order_ref: null,
                sales_order_id: ORDER,
              }] : [],
              error: null,
            });
          },
          async maybeSingle() {
            return {
              data: {
                id: ORDER,
                company_id: COMPANY,
                order_number: "S-2",
                status: "pending_approval",
                payment_method: "online",
                payment_status: "pending",
                currency: "USD",
                customer_name: "Ada",
                customer_phone: "01000000000",
                customer_email: null,
              },
              error: null,
            };
          },
        };
        return query;
      },
    };
    const service = createCompanyPaymentService({
      db: db as unknown as SupabaseClient,
      registry: createRestaurantPaymentProviderRegistry({ publicBaseUrl: "http://127.0.0.1:3000" }),
      publicBaseUrl: "http://127.0.0.1:3000",
    });
    const link = await service.createStaffCheckout({ companyId: COMPANY, module: "products", targetId: ORDER });
    assert.match(link.checkoutUrl, /sandbox/);
    assert.equal(creates, 1);
  });

  it("does not open a reservations checkout for another company", async () => {
    const db = {
      async rpc() {
        return { data: null, error: { message: "unexpected" } };
      },
      from() {
        const query = {
          select() { return query; },
          eq() { return query; },
          is() { return query; },
          async maybeSingle() { return { data: null, error: null }; },
        };
        return query;
      },
    };
    const service = createCompanyPaymentService({ db: db as unknown as SupabaseClient });
    await assert.rejects(
      service.createStaffCheckout({ companyId: OTHER, module: "reservations", targetId: BOOKING }),
      /booking_not_found/,
    );
  });
});
