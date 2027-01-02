import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createPaymobRestaurantPaymentProvider } from "../restaurant-payments/paymob-restaurant-payment-provider.js";
import type { RestaurantMerchantCredentials, RestaurantPaymentProvider } from "../restaurant-payments/restaurant-payment-provider.js";
import { createSandboxRestaurantPaymentProvider } from "../restaurant-payments/sandbox-restaurant-payment-provider.js";
import {
  assertCheckoutEligible,
  documentedPaymobCurrencies,
  paymobApiBaseUrl,
  PaymentRoutingError,
  selectEligibleAccount,
} from "./payment-provider-routing.js";

function credentials(over: Partial<RestaurantMerchantCredentials> = {}): RestaurantMerchantCredentials {
  return {
    accountId: "acct",
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    provider: "paymob",
    mode: "test",
    connectionStatus: "verified",
    enabledMethods: ["card"],
    publicConfig: { integration_id: "11", iframe_id: "22" },
    apiKey: "merchant-key",
    hmacSecret: "hmac",
    webhookSecret: null,
    updatedAt: null,
    countryCode: "EG",
    verifiedCurrency: "EGP",
    ...over,
  };
}

const sandbox = createSandboxRestaurantPaymentProvider({ publicBaseUrl: "http://127.0.0.1:3000" });
const paymob = createPaymobRestaurantPaymentProvider({
  fetchImpl: async () => new Response("{}", { status: 500 }),
});

describe("payment provider routing", () => {
  it("selects Paymob regional hosts from merchant country and leaves Pakistan unverified", () => {
    assert.equal(paymobApiBaseUrl("EG"), "https://accept.paymob.com/api");
    assert.equal(paymobApiBaseUrl("SA"), "https://ksa.paymob.com/api");
    assert.equal(paymobApiBaseUrl("AE"), "https://uae.paymob.com/api");
    assert.equal(paymobApiBaseUrl("OM"), "https://oman.paymob.com/api");
    assert.equal(paymobApiBaseUrl("PK"), "https://accept.paymob.com/api");
    assert.deepEqual(documentedPaymobCurrencies("EG"), ["EGP"]);
    assert.deepEqual(documentedPaymobCurrencies("SA"), ["SAR"]);
    assert.deepEqual(documentedPaymobCurrencies("PK"), []);
  });

  it("allows an EGP checkout against a verified Egypt Paymob account", async () => {
    const routed = await assertCheckoutEligible({
      credentials: credentials(),
      currency: "egp",
      provider: paymob,
    });
    assert.deepEqual(routed, { provider: "paymob", currency: "EGP" });
  });

  it("rejects SAR against an Egypt Paymob account without converting the amount", async () => {
    await assert.rejects(
      () => assertCheckoutEligible({ credentials: credentials(), currency: "SAR", provider: paymob }),
      (error: unknown) => error instanceof PaymentRoutingError && error.code === "currency_unsupported",
    );
  });

  it("allows SAR, USD, and EUR only through a sandbox fixture that recorded those currencies", async () => {
    for (const currency of ["SAR", "USD", "EUR"]) {
      const routed = await assertCheckoutEligible({
        credentials: credentials({
          provider: "sandbox",
          verifiedCurrency: currency,
          publicConfig: { supported_currencies: ["SAR", "USD", "EUR"] },
          apiKey: null,
          hmacSecret: null,
          webhookSecret: "sandbox-secret",
        }),
        currency,
        provider: sandbox,
      });
      assert.equal(routed.currency, currency);
      assert.equal(routed.provider, "sandbox");
    }
  });

  it("rejects a sandbox currency that was not recorded on the account", async () => {
    await assert.rejects(
      () => assertCheckoutEligible({
        credentials: credentials({
          provider: "sandbox",
          verifiedCurrency: "USD",
          publicConfig: { supported_currencies: ["USD"] },
          webhookSecret: "sandbox-secret",
        }),
        currency: "SAR",
        provider: sandbox,
      }),
      (error: unknown) => error instanceof PaymentRoutingError && error.code === "currency_unsupported",
    );
  });

  it("rejects Pakistan Paymob even when a currency is present on the account", async () => {
    await assert.rejects(
      () => assertCheckoutEligible({
        credentials: credentials({ countryCode: "PK", verifiedCurrency: "PKR" }),
        currency: "PKR",
        provider: paymob,
      }),
      (error: unknown) => error instanceof PaymentRoutingError && error.code === "currency_unsupported",
    );
  });

  it("allows Stripe only for the verified account currency", async () => {
    const stripe = {
      key: "stripe" as const,
      verifyAccount: async () => ({ ok: true as const }),
      readVerifiedCurrency: async () => "USD",
      createCheckout: async () => ({ providerOrderRef: "cs", checkoutUrl: "https://checkout.stripe.com" }),
      verifyWebhook: () => ({ ok: true as const, event: null }),
      refund: async () => ({ outcome: "failed" as const, error: "unused" }),
    };
    const account = credentials({
      provider: "stripe",
      mode: "test",
      countryCode: "US",
      verifiedCurrency: "USD",
      apiKey: "sk_test_123",
      webhookSecret: "whsec",
    });
    assert.deepEqual(await assertCheckoutEligible({ credentials: account, currency: "USD", provider: stripe }), {
      provider: "stripe",
      currency: "USD",
    });
    await assert.rejects(
      () => assertCheckoutEligible({ credentials: account, currency: "SAR", provider: stripe }),
      /currency_unsupported/,
    );
    await assert.rejects(
      () => assertCheckoutEligible({
        credentials: credentials({
          provider: "stripe",
          mode: "test",
          countryCode: "EG",
          verifiedCurrency: "EGP",
          apiKey: "sk_test_123",
          webhookSecret: "whsec",
        }),
        currency: "EGP",
        provider: stripe,
      }),
      (error: unknown) => error instanceof PaymentRoutingError && error.code === "payment_unavailable",
    );
  });

  it("rejects sandbox live mode and an unverified connection", async () => {
    await assert.rejects(
      () => assertCheckoutEligible({
        credentials: credentials({ provider: "sandbox", mode: "live", webhookSecret: "sandbox-secret" }),
        currency: "USD",
        provider: sandbox,
      }),
      (error: unknown) => error instanceof PaymentRoutingError && error.code === "currency_unsupported",
    );
    await assert.rejects(
      () => assertCheckoutEligible({
        credentials: credentials({ connectionStatus: "pending" }),
        currency: "EGP",
        provider: paymob,
      }),
      (error: unknown) => error instanceof PaymentRoutingError && error.code === "payment_unavailable",
    );
  });

  it("looks up a missing Paymob integration currency and stores it without converting", async () => {
    const stored: string[] = [];
    const lookup: RestaurantPaymentProvider = {
      ...paymob,
      async readVerifiedCurrency() {
        return "EGP";
      },
    };
    const routed = await assertCheckoutEligible({
      credentials: credentials({ verifiedCurrency: null }),
      currency: "EGP",
      provider: lookup,
      storeVerifiedCurrency: async (currency) => {
        stored.push(currency);
      },
    });
    assert.equal(routed.currency, "EGP");
    assert.deepEqual(stored, ["EGP"]);
  });

  it("selects the eligible provider by priority and never converts an unsupported currency", async () => {
    const stripe = {
      key: "stripe" as const,
      verifyAccount: async () => ({ ok: true as const }),
      readVerifiedCurrency: async () => "USD",
      createCheckout: async () => ({ providerOrderRef: "cs", checkoutUrl: "https://checkout.stripe.com" }),
      verifyWebhook: () => ({ ok: true as const, event: null }),
      refund: async () => ({ outcome: "failed" as const, error: "unused" }),
    };
    const paymobAccount = credentials({ priority: 2, verifiedCurrency: "EGP" });
    const stripeAccount = credentials({
      accountId: "stripe-acct",
      provider: "stripe",
      priority: 1,
      countryCode: "US",
      verifiedCurrency: "USD",
      apiKey: "sk_test_123",
      webhookSecret: "whsec",
    });
    const usd = await selectEligibleAccount({
      accounts: [paymobAccount, stripeAccount],
      currency: "USD",
      providerFor: (key) => (key === "stripe" ? stripe : paymob),
    });
    assert.equal(usd.provider, "stripe");
    const egp = await selectEligibleAccount({
      accounts: [paymobAccount, stripeAccount],
      currency: "EGP",
      providerFor: (key) => (key === "stripe" ? stripe : paymob),
    });
    assert.equal(egp.provider, "paymob");
    await assert.rejects(
      () => selectEligibleAccount({
        accounts: [paymobAccount, stripeAccount],
        currency: "GBP",
        providerFor: (key) => (key === "stripe" ? stripe : paymob),
      }),
      (error: unknown) => error instanceof PaymentRoutingError && error.code === "currency_unsupported",
    );
  });

  it("uses the default provider, then falls back only when fallback is enabled", async () => {
    const stripe = {
      key: "stripe" as const,
      verifyAccount: async () => ({ ok: true as const }),
      readVerifiedCurrency: async () => "USD",
      createCheckout: async () => ({ providerOrderRef: "cs", checkoutUrl: "https://checkout.stripe.com" }),
      verifyWebhook: () => ({ ok: true as const, event: null }),
      refund: async () => ({ outcome: "failed" as const, error: "unused" }),
    };
    const paymobAccount = credentials({ priority: 2, verifiedCurrency: "EGP" });
    const stripeAccount = credentials({
      accountId: "stripe-acct",
      provider: "stripe",
      priority: 1,
      countryCode: "US",
      verifiedCurrency: "USD",
      apiKey: "sk_test_123",
      webhookSecret: "whsec",
    });
    const preferred = await selectEligibleAccount({
      accounts: [paymobAccount, stripeAccount],
      currency: "USD",
      providerFor: (key) => (key === "stripe" ? stripe : paymob),
      settings: { defaultProvider: "stripe", automaticFallback: true },
    });
    assert.equal(preferred.provider, "stripe");
    const fallback = await selectEligibleAccount({
      accounts: [paymobAccount, stripeAccount],
      currency: "EGP",
      providerFor: (key) => (key === "stripe" ? stripe : paymob),
      settings: { defaultProvider: "stripe", automaticFallback: true },
    });
    assert.equal(fallback.provider, "paymob");
    await assert.rejects(
      () => selectEligibleAccount({
        accounts: [paymobAccount, stripeAccount],
        currency: "EGP",
        providerFor: (key) => (key === "stripe" ? stripe : paymob),
        settings: { defaultProvider: "stripe", automaticFallback: false },
      }),
      (error: unknown) => error instanceof PaymentRoutingError && error.code === "default_provider_unavailable",
    );
    await assert.rejects(
      () => selectEligibleAccount({
        accounts: [paymobAccount, stripeAccount],
        currency: "EGP",
        providerFor: (key) => (key === "stripe" ? stripe : paymob),
        settings: { enabledProviders: ["stripe"], automaticFallback: true },
      }),
      (error: unknown) => error instanceof PaymentRoutingError && error.code === "currency_unsupported",
    );
    await assert.rejects(
      () => selectEligibleAccount({
        accounts: [paymobAccount, stripeAccount],
        currency: "EGP",
        providerFor: (key) => (key === "stripe" ? stripe : paymob),
        settings: { enabledProviders: ["sandbox"], automaticFallback: true },
      }),
      (error: unknown) => error instanceof PaymentRoutingError && error.code === "payment_unavailable",
    );
  });

  it("treats a failed Paymob currency lookup as provider unavailable", async () => {
    const lookup: RestaurantPaymentProvider = {
      ...paymob,
      async readVerifiedCurrency() {
        throw new Error("paymob_auth_failed");
      },
    };
    await assert.rejects(
      () => assertCheckoutEligible({
        credentials: credentials({ verifiedCurrency: null }),
        currency: "EGP",
        provider: lookup,
      }),
      (error: unknown) => error instanceof PaymentRoutingError && error.code === "payment_provider_unavailable",
    );
  });
});
