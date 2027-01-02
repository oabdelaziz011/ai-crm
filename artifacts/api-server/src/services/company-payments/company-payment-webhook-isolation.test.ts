import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { hmacHex } from "../restaurant-payments/restaurant-payment-provider.js";
import { createRestaurantPaymentProviderRegistry } from "../restaurant-payments/restaurant-payment-provider-registry.js";
import { createCompanyPaymentService } from "./company-payment-service.js";

const COMPANY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PAYMOB_ACCOUNT = "11111111-1111-4111-8111-111111111111";
const STRIPE_ACCOUNT = "22222222-2222-4222-8222-222222222222";

function fakeDb(): SupabaseClient {
  const accounts = [
    {
      account_id: PAYMOB_ACCOUNT,
      company_id: COMPANY,
      provider: "paymob",
      mode: "test",
      connection_status: "verified",
      enabled_methods: ["card"],
      public_config: { integration_id: "11", iframe_id: "22" },
      api_key: "paymob-key",
      hmac_secret: "paymob-hmac",
      webhook_secret: null,
      updated_at: "2026-12-22T00:00:00.000Z",
      country_code: "EG",
      verified_currency: "EGP",
      priority: 1,
    },
    {
      account_id: STRIPE_ACCOUNT,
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
      verified_currency: "USD",
      priority: 2,
    },
  ];
  const db = {
    async rpc(name: string, args: Record<string, unknown>) {
      if (name === "company_payment_credentials_resolve") {
        const match = accounts.find((account) =>
          account.company_id === args.p_company_id
          && (!args.p_account_id || account.account_id === args.p_account_id)
          && (!args.p_provider || account.provider === args.p_provider),
        );
        return { data: match ?? null, error: null };
      }
      if (name === "company_payment_apply_webhook") {
        return { data: { applied: true, reason: "applied" }, error: null };
      }
      return { data: null, error: { message: `unexpected ${name}` } };
    },
  };
  return db as unknown as SupabaseClient;
}

describe("company payment webhook isolation", () => {
  it("rejects a Stripe webhook signed for the Paymob account and a bad Stripe signature", async () => {
    const service = createCompanyPaymentService({
      db: fakeDb(),
      registry: createRestaurantPaymentProviderRegistry({ publicBaseUrl: "http://127.0.0.1:3000" }),
      publicBaseUrl: "http://127.0.0.1:3000",
    });
    const rawBody = Buffer.from(JSON.stringify({
      id: "evt_cross",
      type: "checkout.session.completed",
      data: { object: { id: "cs_test", payment_status: "paid", amount_total: 1500, currency: "usd" } },
    }));
    const timestamp = String(Math.floor(Date.now() / 1000));
    const stripeSignature = hmacHex("sha256", "whsec_stripe", `${timestamp}.${rawBody.toString("utf8")}`);

    const crossed = await service.handleWebhook({
      provider: "stripe",
      companyId: COMPANY,
      accountId: PAYMOB_ACCOUNT,
      rawBody,
      headers: { "stripe-signature": `t=${timestamp},v1=${stripeSignature}` },
      query: {},
    });
    assert.equal(crossed.httpStatus, 401);

    const bad = await service.handleWebhook({
      provider: "stripe",
      companyId: COMPANY,
      accountId: STRIPE_ACCOUNT,
      rawBody,
      headers: { "stripe-signature": `t=${timestamp},v1=${"0".repeat(64)}` },
      query: {},
    });
    assert.equal(bad.httpStatus, 401);

    const accepted = await service.handleWebhook({
      provider: "stripe",
      companyId: COMPANY,
      accountId: STRIPE_ACCOUNT,
      rawBody,
      headers: { "stripe-signature": `t=${timestamp},v1=${stripeSignature}` },
      query: {},
    });
    assert.equal(accepted.httpStatus, 200);
  });

  it("forwards a verified company webhook to the restaurant payment lifecycle when no company attempt exists", async () => {
    const forwarded: string[] = [];
    const db = {
      async rpc(name: string, args: Record<string, unknown>) {
        if (name === "company_payment_credentials_resolve") {
          return {
            data: {
              account_id: STRIPE_ACCOUNT,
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
              verified_currency: "USD",
              priority: 2,
            },
            error: null,
          };
        }
        if (name === "company_payment_apply_webhook") {
          return { data: { applied: false, reason: "restaurant" }, error: null };
        }
        return { data: null, error: { message: `unexpected ${name} ${JSON.stringify(args)}` } };
      },
    };
    const service = createCompanyPaymentService({
      db: db as unknown as SupabaseClient,
      registry: createRestaurantPaymentProviderRegistry({ publicBaseUrl: "http://127.0.0.1:3000" }),
      publicBaseUrl: "http://127.0.0.1:3000",
      applyRestaurantWebhook: async (input) => {
        forwarded.push(`${input.provider}:${input.companyId}:${input.accountId}`);
        return { httpStatus: 200, body: { received: true, applied: true, reason: "applied" } };
      },
    });
    const rawBody = Buffer.from(JSON.stringify({
      id: "evt_restaurant",
      type: "checkout.session.completed",
      data: { object: { id: "cs_test", payment_status: "paid", amount_total: 1500, currency: "usd" } },
    }));
    const timestamp = String(Math.floor(Date.now() / 1000));
    const stripeSignature = hmacHex("sha256", "whsec_stripe", `${timestamp}.${rawBody.toString("utf8")}`);
    const outcome = await service.handleWebhook({
      provider: "stripe",
      companyId: COMPANY,
      accountId: STRIPE_ACCOUNT,
      rawBody,
      headers: { "stripe-signature": `t=${timestamp},v1=${stripeSignature}` },
      query: {},
    });
    assert.equal(outcome.body.applied, true);
    assert.deepEqual(forwarded, [`stripe:${COMPANY}:${STRIPE_ACCOUNT}`]);
  });
});
