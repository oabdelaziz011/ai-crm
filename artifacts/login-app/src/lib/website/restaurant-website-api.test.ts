import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  confirmRestaurantWebsiteCheckout,
  createRestaurantWebsiteCart,
  createRestaurantWebsiteSession,
  fetchRestaurantWebsiteMenu,
  trackRestaurantWebsiteOrder,
} from "./restaurant-website-api.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("restaurant website client", () => {
  it("keeps the session cookie on checkout calls and omits it for menu and tracking", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), init: init ?? {} });
      if (String(url).endsWith("/session")) {
        return jsonResponse({ csrfToken: "csrf", expiresAt: "2026-01-01T00:00:00.000Z", sessionId: "sess" }, 201);
      }
      if (String(url).includes("/menu?")) return jsonResponse({ menu: { companyName: "Cafe" } });
      if (String(url).endsWith("/order/track")) return jsonResponse({ order: { orderNumber: "R-1" } });
      if (String(url).endsWith("/cart/create")) return jsonResponse({ cart: { id: "cart" } });
      return jsonResponse({ order: { orderNumber: "R-1" }, trackingToken: "once" });
    };

    const session = await createRestaurantWebsiteSession({ apiBaseUrl: "https://api.example", slug: "cafe", fetchImpl });
    assert.equal(session.ok, true);
    const menu = await fetchRestaurantWebsiteMenu({ apiBaseUrl: "https://api.example/", slug: "cafe", lang: "ar", fetchImpl });
    assert.equal(menu.ok, true);
    if (menu.ok) assert.equal((menu.value as { companyName: string }).companyName, "Cafe");
    const cart = await createRestaurantWebsiteCart({
      apiBaseUrl: "https://api.example",
      slug: "cafe",
      csrfToken: "csrf",
      fetchImpl,
    });
    assert.equal(cart.ok, true);
    const tracked = await trackRestaurantWebsiteOrder({
      apiBaseUrl: "https://api.example",
      slug: "cafe",
      orderRef: "R-1",
      token: "once",
      fetchImpl,
    });
    assert.equal(tracked.ok, true);
    await confirmRestaurantWebsiteCheckout({
      apiBaseUrl: "https://api.example",
      slug: "cafe",
      csrfToken: "csrf",
      idempotencyKey: "idem-1234",
      fetchImpl,
    });

    assert.equal(calls[0]?.init.credentials, "include");
    assert.equal(calls[1]?.init.credentials, "omit");
    assert.match(String(calls[1]?.url), /lang=ar/);
    assert.equal(calls[2]?.init.credentials, "include");
    assert.equal(new Headers(calls[2]?.init.headers).get("x-csrf-token"), "csrf");
    assert.equal(JSON.parse(String(calls[2]?.init.body)).companyId, undefined);
    assert.equal(calls[3]?.init.credentials, "omit");
    assert.equal(calls[3]?.init.method, "POST");
    assert.equal(String(calls[3]?.url).includes("token="), false);
    assert.equal(JSON.parse(String(calls[3]?.init.body)).token, "once");
    assert.equal(calls[4]?.init.credentials, "include");
  });
});
