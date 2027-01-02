import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createRestaurantPaymentProviderRegistry } from "../restaurant-payments/restaurant-payment-provider-registry.js";
import { createCompanyPaymentService } from "./company-payment-service.js";

const COMPANY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORDER = "11111111-1111-4111-8111-111111111111";
const BOOKING = "22222222-2222-4222-8222-222222222222";

function fakeDb(options: {
  currency: string;
  module: "products" | "reservations";
  attempts: { count: number };
}): SupabaseClient {
  const db = {
    async rpc(name: string, args: Record<string, unknown>) {
      if (name === "website_public_shop_payment_target" || name === "website_public_booking_payment_target") {
        return {
          data: {
            companyId: COMPANY,
            orderNumber: "S-1",
            paymentStatus: "pending",
            currency: options.currency,
            customerName: "Ada",
            customerPhone: "01000000000",
          },
          error: null,
        };
      }
      if (name === "company_payment_credentials_list" || name === "company_payment_credentials_for_provider" || name === "company_payment_credentials_resolve") {
        const account = {
          account_id: "acct",
          company_id: COMPANY,
          provider: "sandbox",
          mode: "test",
          connection_status: "verified",
          enabled_methods: ["card"],
          public_config: { supported_currencies: ["SAR", "USD", "EUR"] },
          api_key: "sandbox-key",
          hmac_secret: "sandbox-hmac",
          webhook_secret: "sandbox-secret",
          updated_at: "2026-12-22T00:00:00.000Z",
          country_code: "EG",
          verified_currency: options.currency === "GBP" ? "USD" : options.currency,
          priority: 1,
        };
        return { data: name === "company_payment_credentials_list" ? [account] : account, error: null };
      }
      if (name === "company_payment_attempt_create") {
        options.attempts.count += 1;
        return {
          data: {
            id: "33333333-3333-4333-8333-333333333333",
            status: "pending",
            amount: 25,
            currency: options.currency,
            checkout_url: null,
          },
          error: null,
        };
      }
      if (name === "company_payment_attempt_set_checkout") {
        return { data: { id: args.p_attempt_id }, error: null };
      }
      return { data: null, error: { message: `unexpected ${name}` } };
    },
    from() {
      const query = {
        select() { return query; },
        eq() { return query; },
        order() { return Promise.resolve({ data: [], error: null }); },
      };
      return query;
    },
  };
  return db as unknown as SupabaseClient;
}

describe("company payment service routing (mocked)", () => {
  it("opens products and reservations checkout for recorded sandbox currencies", async () => {
    for (const module of ["products", "reservations"] as const) {
      for (const currency of ["SAR", "USD", "EUR"]) {
        const attempts = { count: 0 };
        const service = createCompanyPaymentService({
          db: fakeDb({ currency, module, attempts }),
          registry: createRestaurantPaymentProviderRegistry({ publicBaseUrl: "http://127.0.0.1:3000" }),
          publicBaseUrl: "http://127.0.0.1:3000",
        });
        const link = await service.createPublicCheckout({
          slug: "valueor",
          module,
          targetId: module === "products" ? ORDER : BOOKING,
          phone: "01000000000",
        });
        assert.match(link.checkoutUrl, /sandbox/);
        assert.equal(link.currency, currency);
        assert.equal(attempts.count, 1);
      }
    }
  });

  it("does not create a products or reservations attempt for an unsupported currency", async () => {
    for (const module of ["products", "reservations"] as const) {
      const attempts = { count: 0 };
      const service = createCompanyPaymentService({
        db: fakeDb({ currency: "GBP", module, attempts }),
        registry: createRestaurantPaymentProviderRegistry({ publicBaseUrl: "http://127.0.0.1:3000" }),
        publicBaseUrl: "http://127.0.0.1:3000",
      });
      await assert.rejects(
        service.createPublicCheckout({
          slug: "valueor",
          module,
          targetId: module === "products" ? ORDER : BOOKING,
          phone: "01000000000",
        }),
        /currency_unsupported/,
      );
      assert.equal(attempts.count, 0);
    }
  });
});
