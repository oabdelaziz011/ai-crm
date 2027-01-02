import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hmacHex } from "./restaurant-payment-provider.js";
import { createStripeRestaurantPaymentProvider } from "./stripe-restaurant-payment-provider.js";

const credentials = {
  accountId: "acct",
  companyId: "company",
  provider: "stripe" as const,
  mode: "test" as const,
  connectionStatus: "verified",
  enabledMethods: ["card"],
  publicConfig: {},
  apiKey: "sk_test_1234567890",
  hmacSecret: null,
  webhookSecret: "whsec_test_secret",
  updatedAt: null,
  verifiedCurrency: "EGP",
};

describe("stripe company payment provider", () => {
  it("verifies a test key and reads the account currency", async () => {
    const provider = createStripeRestaurantPaymentProvider({
      fetchImpl: (async () => new Response(JSON.stringify({ id: "acct_test", default_currency: "egp" }), { status: 200 })) as typeof fetch,
    });
    assert.deepEqual(await provider.verifyAccount(credentials), { ok: true });
    assert.equal(await provider.readVerifiedCurrency?.(credentials), "EGP");
  });

  it("rejects a live secret key before calling Stripe", async () => {
    let called = false;
    const provider = createStripeRestaurantPaymentProvider({
      fetchImpl: (async () => {
        called = true;
        return new Response("{}", { status: 200 });
      }) as typeof fetch,
    });
    const result = await provider.verifyAccount({ ...credentials, apiKey: "sk_live_1234567890" });
    assert.equal(result.ok, false);
    assert.equal(called, false);
  });

  it("rejects an invalid Stripe credential before checkout", async () => {
    const provider = createStripeRestaurantPaymentProvider({
      fetchImpl: (async () => new Response("{}", { status: 401 })) as typeof fetch,
    });
    const result = await provider.verifyAccount({ ...credentials, apiKey: "sk_test_bad" });
    assert.equal(result.ok, false);
  });

  it("opens a hosted checkout session in the verified currency", async () => {
    const provider = createStripeRestaurantPaymentProvider({
      fetchImpl: (async (url) => {
        if (String(url).endsWith("/account")) {
          return new Response(JSON.stringify({ default_currency: "egp" }), { status: 200 });
        }
        return new Response(JSON.stringify({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" }), { status: 200 });
      }) as typeof fetch,
    });
    const checkout = await provider.createCheckout(credentials, {
      attemptId: "11111111-1111-4111-8111-111111111111",
      orderNumber: "S-1",
      amountCents: 1500,
      currency: "EGP",
      expiresInSeconds: 1800,
      customer: { name: "Ada", phone: "010", email: null },
    });
    assert.equal(checkout.providerOrderRef, "cs_test_1");
    assert.match(checkout.checkoutUrl, /checkout\.stripe\.com/);
  });

  it("accepts a signed paid checkout webhook and rejects a bad signature", () => {
    const provider = createStripeRestaurantPaymentProvider();
    const rawBody = Buffer.from(JSON.stringify({
      id: "evt_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_1",
          payment_status: "paid",
          amount_total: 1500,
          currency: "egp",
          client_reference_id: "11111111-1111-4111-8111-111111111111",
          payment_intent: "pi_test_1",
          metadata: { attempt_id: "11111111-1111-4111-8111-111111111111" },
        },
      },
    }));
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = hmacHex("sha256", credentials.webhookSecret, `${timestamp}.${rawBody.toString("utf8")}`);
    const verified = provider.verifyWebhook(credentials, {
      rawBody,
      headers: { "stripe-signature": `t=${timestamp},v1=${signature}` },
      query: {},
    });
    assert.equal(verified.ok, true);
    if (verified.ok) {
      assert.equal(verified.event?.status, "paid");
      assert.equal(verified.event?.amount, 15);
      assert.equal(verified.event?.currency, "EGP");
    }
    const rejected = provider.verifyWebhook(credentials, {
      rawBody,
      headers: { "stripe-signature": `t=${timestamp},v1=${"0".repeat(64)}` },
      query: {},
    });
    assert.equal(rejected.ok, false);
  });

  it("expires an unpaid checkout session and reconciles an open session by reference", async () => {
    const calls: string[] = [];
    const provider = createStripeRestaurantPaymentProvider({
      fetchImpl: (async (url, init) => {
        calls.push(`${init?.method ?? "GET"} ${String(url)}`);
        if (String(url).endsWith("/expire")) {
          return new Response(JSON.stringify({ id: "cs_test_1", status: "expired" }), { status: 200 });
        }
        return new Response(JSON.stringify({
          id: "cs_test_1",
          status: "open",
          payment_status: "unpaid",
          url: "https://checkout.stripe.com/c/pay/cs_test_1",
        }), { status: 200 });
      }) as typeof fetch,
    });
    const cancelled = await provider.cancelCheckout?.(credentials, {
      attemptId: "11111111-1111-4111-8111-111111111111",
      providerOrderRef: "cs_test_1",
      checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test_1",
    });
    const reconciled = await provider.reconcileCheckout?.(credentials, {
      attemptId: "11111111-1111-4111-8111-111111111111",
      providerOrderRef: "cs_test_1",
      checkoutUrl: null,
    });
    assert.equal(cancelled?.cancelled, true);
    assert.equal(reconciled?.outcome, "open");
    assert.equal(calls.some((call) => call.includes("/expire")), true);
  });
});
