import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createPaymobRestaurantPaymentProvider, paymobHmacPayload } from "./paymob-restaurant-payment-provider.js";
import { hmacHex, type RestaurantMerchantCredentials } from "./restaurant-payment-provider.js";
import { createSandboxRestaurantPaymentProvider, SANDBOX_SIGNATURE_HEADER } from "./sandbox-restaurant-payment-provider.js";

const credentials = (secret: string): RestaurantMerchantCredentials => ({
  accountId: "acct",
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  provider: "paymob",
  mode: "test",
  connectionStatus: "verified",
  enabledMethods: ["card"],
  publicConfig: { integration_id: "11", iframe_id: "22" },
  apiKey: "merchant-key",
  hmacSecret: secret,
  webhookSecret: null,
  updatedAt: null,
});

function sampleTxn() {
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
    order: { id: 77, merchant_order_id: "22222222-2222-4222-8222-222222222222" },
    owner: 5,
    pending: false,
    source_data: { pan: "2346", sub_type: "MasterCard", type: "card" },
    success: true,
  };
}

describe("restaurant payment providers (mocked)", () => {
  it("accepts the official Paymob HMAC and rejects another merchant secret", () => {
    const provider = createPaymobRestaurantPaymentProvider({
      fetchImpl: async () => new Response("{}", { status: 500 }),
    });
    const txn = sampleTxn();
    const payload = paymobHmacPayload(txn);
    assert.ok(payload);
    const rawBody = Buffer.from(JSON.stringify({ obj: txn }));
    const signature = hmacHex("sha512", "merchant-a", payload!);
    const ok = provider.verifyWebhook(credentials("merchant-a"), {
      rawBody,
      headers: {},
      query: { hmac: signature },
    });
    const bad = provider.verifyWebhook(credentials("merchant-b"), {
      rawBody,
      headers: {},
      query: { hmac: signature },
    });
    assert.equal(ok.ok, true);
    assert.equal(bad.ok, false);
  });

  it("creates a hosted Paymob checkout with merchant credentials and no card data", async () => {
    const bodies: string[] = [];
    const provider = createPaymobRestaurantPaymentProvider({
      fetchImpl: async (url, init) => {
        bodies.push(String(init?.body ?? ""));
        if (String(url).endsWith("/auth/tokens")) return Response.json({ token: "auth" });
        if (String(url).includes("/ecommerce/integrations/")) return Response.json({ currency: "EGP" });
        if (String(url).endsWith("/ecommerce/orders")) return Response.json({ id: 77 });
        if (String(url).endsWith("/acceptance/payment_keys")) return Response.json({ token: "pay-token" });
        return new Response("no", { status: 404 });
      },
    });
    const checkout = await provider.createCheckout(credentials("hmac"), {
      attemptId: "22222222-2222-4222-8222-222222222222",
      orderNumber: "R-1",
      amountCents: 2500,
      currency: "EGP",
      expiresInSeconds: 1800,
      customer: { name: "Ada", phone: "+201000000000", email: "a@example.com" },
    });
    assert.match(checkout.checkoutUrl, /iframes\/22/);
    assert.equal(checkout.providerOrderRef, "77");
    assert.equal(bodies.some((body) => body.includes("merchant-key")), true);
    assert.equal(bodies.some((body) => /card_number|cvv/i.test(body)), false);
    assert.equal(bodies.some((body) => /notification_url|redirection_url|returnUrl/i.test(body)), false);
  });

  it("refuses an unsupported Paymob currency before creating an order", async () => {
    const urls: string[] = [];
    const provider = createPaymobRestaurantPaymentProvider({
      fetchImpl: async (url) => {
        urls.push(String(url));
        if (String(url).endsWith("/auth/tokens")) return Response.json({ token: "auth" });
        if (String(url).includes("/ecommerce/integrations/")) return Response.json({ currency: "EGP" });
        return new Response("no", { status: 404 });
      },
    });
    await assert.rejects(
      () => provider.createCheckout(credentials("hmac"), {
        attemptId: "22222222-2222-4222-8222-222222222222",
        orderNumber: "R-1",
        amountCents: 2500,
        currency: "SAR",
        expiresInSeconds: 1800,
        customer: { name: "Ada", phone: "+201000000000", email: "a@example.com" },
      }),
      (error: unknown) => error instanceof Error && error.message === "paymob_currency_unsupported",
    );
    assert.equal(urls.some((url) => url.endsWith("/ecommerce/orders")), false);
    assert.equal(urls.some((url) => url.endsWith("/acceptance/payment_keys")), false);
  });

  it("uses the Saudi Paymob host and keeps the original SAR amount", async () => {
    const urls: string[] = [];
    const provider = createPaymobRestaurantPaymentProvider({
      fetchImpl: async (url, init) => {
        urls.push(String(url));
        if (String(url).endsWith("/auth/tokens")) return Response.json({ token: "auth" });
        if (String(url).includes("/ecommerce/integrations/")) return Response.json({ currency: "SAR" });
        if (String(url).endsWith("/ecommerce/orders")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as { amount_cents?: string; currency?: string };
          assert.equal(body.amount_cents, "2500");
          assert.equal(body.currency, "SAR");
          return Response.json({ id: 77 });
        }
        if (String(url).endsWith("/acceptance/payment_keys")) return Response.json({ token: "pay-token" });
        return new Response("no", { status: 404 });
      },
    });
    const checkout = await provider.createCheckout(
      { ...credentials("hmac"), countryCode: "SA", verifiedCurrency: "SAR" },
      {
        attemptId: "22222222-2222-4222-8222-222222222222",
        orderNumber: "R-1",
        amountCents: 2500,
        currency: "SAR",
        expiresInSeconds: 1800,
        customer: { name: "Ada", phone: "+966500000000", email: "a@example.com" },
      },
    );
    assert.equal(urls.every((url) => url.startsWith("https://ksa.paymob.com/api")), true);
    assert.match(checkout.checkoutUrl, /^https:\/\/ksa\.paymob\.com\/api\/acceptance\/iframes\/22/);
  });

  it("refuses Paymob verification when the card method or HMAC secret is missing", async () => {
    const provider = createPaymobRestaurantPaymentProvider({
      fetchImpl: async () => Response.json({ token: "auth" }),
    });
    assert.deepEqual(
      await provider.verifyAccount({ ...credentials("hmac"), hmacSecret: null }),
      { ok: false, error: "paymob_hmac_secret_missing" },
    );
    assert.deepEqual(
      await provider.verifyAccount({ ...credentials("hmac"), enabledMethods: ["wallet"] }),
      { ok: false, error: "paymob_card_method_required" },
    );
  });

  it("reports a signed failed refund child without changing the capture", () => {
    const provider = createPaymobRestaurantPaymentProvider({
      fetchImpl: async () => new Response("{}", { status: 500 }),
    });
    const failedRefund = {
      ...sampleTxn(),
      id: 501,
      has_parent_transaction: true,
      success: false,
      is_refunded: false,
      is_capture: false,
    };
    const payload = paymobHmacPayload(failedRefund);
    assert.ok(payload);
    const result = provider.verifyWebhook(credentials("merchant-a"), {
      rawBody: Buffer.from(JSON.stringify({ obj: failedRefund })),
      headers: {},
      query: { hmac: hmacHex("sha512", "merchant-a", payload!) },
    });
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.event, null);
    assert.equal(result.ok && result.refundFailure?.providerTxnRef, "501");
  });

  it("ignores unsigned is_refund and a callback for another integration", () => {
    const provider = createPaymobRestaurantPaymentProvider({
      fetchImpl: async () => new Response("{}", { status: 500 }),
    });
    const refundShaped = {
      ...sampleTxn(),
      has_parent_transaction: true,
      is_capture: false,
      is_refund: true,
      is_refunded: false,
    };
    const refundPayload = paymobHmacPayload(refundShaped);
    assert.ok(refundPayload);
    const refundBody = Buffer.from(JSON.stringify({ obj: refundShaped }));
    const refundResult = provider.verifyWebhook(credentials("merchant-a"), {
      rawBody: refundBody,
      headers: {},
      query: { hmac: hmacHex("sha512", "merchant-a", refundPayload!) },
    });
    assert.equal(refundResult.ok, true);
    assert.equal(refundResult.ok && refundResult.event, null);

    const otherIntegration = { ...sampleTxn(), integration_id: 99 };
    const otherPayload = paymobHmacPayload(otherIntegration);
    assert.ok(otherPayload);
    const otherResult = provider.verifyWebhook(credentials("merchant-a"), {
      rawBody: Buffer.from(JSON.stringify({ obj: otherIntegration })),
      headers: {},
      query: { hmac: hmacHex("sha512", "merchant-a", otherPayload!) },
    });
    assert.equal(otherResult.ok, true);
    assert.equal(otherResult.ok && otherResult.event, null);
  });

  it("rejects an invalid sandbox signature", () => {
    const provider = createSandboxRestaurantPaymentProvider({ publicBaseUrl: "http://127.0.0.1:3000" });
    const rawBody = Buffer.from(JSON.stringify({
      eventId: "evt-1",
      status: "paid",
      attemptId: "22222222-2222-4222-8222-222222222222",
      amountCents: 1000,
      currency: "USD",
      transactionId: "txn-1",
    }));
    const sandbox = { ...credentials("unused"), provider: "sandbox" as const, webhookSecret: "sandbox-secret", hmacSecret: null, apiKey: null };
    const bad = provider.verifyWebhook(sandbox, { rawBody, headers: { [SANDBOX_SIGNATURE_HEADER]: "00" }, query: {} });
    const good = provider.verifyWebhook(sandbox, {
      rawBody,
      headers: { [SANDBOX_SIGNATURE_HEADER]: hmacHex("sha256", "sandbox-secret", rawBody) },
      query: {},
    });
    assert.equal(bad.ok, false);
    assert.equal(good.ok, true);
  });

  it("does not claim an unpaid Paymob session was cancelled", async () => {
    const provider = createPaymobRestaurantPaymentProvider({
      fetchImpl: async () => new Response("{}", { status: 500 }),
    });
    const cancelled = await provider.cancelCheckout?.(credentials("merchant-a"), {
      attemptId: "22222222-2222-4222-8222-222222222222",
      providerOrderRef: "77",
      checkoutUrl: "https://accept.paymob.com/api/acceptance/iframes/22?payment_token=old",
    });
    assert.equal(cancelled?.cancelled, false);
    assert.equal(cancelled?.reason, "paymob_unpaid_session_cancel_unsupported");
  });
});
