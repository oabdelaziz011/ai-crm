import assert from "node:assert/strict";
import { createServer } from "node:http";
import { describe, it } from "node:test";
import express from "express";
import { createPublicRestaurantWebsiteRouter } from "./public-restaurant-website-router.js";
import { createPublicRestaurantWebsiteService } from "../services/public-restaurant-website/public-restaurant-website-service.js";
import type { RestaurantWebsiteStore, WebsiteCheckoutSession } from "../services/public-restaurant-website/restaurant-website-store.js";
import { hashRestaurantWebsiteToken } from "../services/public-restaurant-website/session-token.js";

const COMPANY_ID = "22222222-2222-4222-8222-222222222222";
const BRANCH_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_COMPANY = "99999999-9999-4999-8999-999999999999";
const ORIGIN = "http://localhost:5180";

function memoryStore(): RestaurantWebsiteStore & {
  cartCreates: Array<{ branchId: string; sessionId: string }>;
  itemAdds: Array<Record<string, unknown>>;
  trackCalls: Array<{ slug: string; orderRef: string; token: string }>;
  menuBranches: Array<string | null>;
} {
  const sessions = new Map<string, WebsiteCheckoutSession>();
  const tracking = new Set<string>();
  const cartCreates: Array<{ branchId: string; sessionId: string }> = [];
  const itemAdds: Array<Record<string, unknown>> = [];
  const trackCalls: Array<{ slug: string; orderRef: string; token: string }> = [];
  const menuBranches: Array<string | null> = [];
  let cartStatus = "open";

  const store: RestaurantWebsiteStore = {
    async serviceContext(slug) {
      if (slug !== "cafe") return null;
      return { companyId: COMPANY_ID, slug, cartTtlMinutes: 60, defaultLanguage: "en", currency: "USD" };
    },
    async menu(_slug, _language, branchId) {
      menuBranches.push(branchId);
      return { companyName: "Cafe", items: [] };
    },
    async insertSession(input) {
      sessions.set(input.tokenHash, {
        id: input.id,
        companyId: input.companyId,
        websiteSlug: input.websiteSlug,
        branchId: null,
        cartId: null,
        csrfSecret: input.csrfSecret,
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
        orderId: null,
      });
    },
    async findSessionByHash(tokenHash) {
      return sessions.get(tokenHash) ?? null;
    },
    async branchInCompany(companyId, branchId) {
      return companyId === COMPANY_ID && branchId === BRANCH_ID;
    },
    async holdingBranch(companyId) {
      if (companyId !== COMPANY_ID) throw new Error("branch_not_accepting");
      return BRANCH_ID;
    },
    async cartCreate(branchId, sessionId) {
      cartCreates.push({ branchId, sessionId });
      return { id: "55555555-5555-4555-8555-555555555555", companyId: COMPANY_ID, branchId, sessionKey: sessionId };
    },
    async bindCart(input) {
      const session = sessions.get(input.tokenHash);
      if (!session || session.cartId) return false;
      session.cartId = input.cartId;
      session.branchId = input.branchId;
      return true;
    },
    async rebindCart(input) {
      const session = sessions.get(input.tokenHash);
      if (!session) return false;
      session.cartId = input.cartId;
      session.branchId = input.branchId;
      return true;
    },
    async cartGet(cartId) {
      return {
        cart: {
          id: cartId,
          branch_id: BRANCH_ID,
          company_id: COMPANY_ID,
          session_key: "hidden",
          status: cartStatus,
          expires_at: "2026-01-01T01:00:00.000Z",
          currency: "USD",
          fulfillment_method: "pickup",
          guest_contact: { name: "Ada", phone: "555", email: "ada@example.com" },
        },
        items: [],
      };
    },
    async cartAddItem(input) {
      itemAdds.push(input);
    },
    async cartUpdateItem() {},
    async cartRemoveItem() {},
    async cartSetFulfillment() {},
    async cartRouteFulfillment(input) {
      return { cartId: input.cartId, branchId: BRANCH_ID };
    },
    async cartAssignFulfillment(input) {
      return { cartId: input.cartId, branchId: BRANCH_ID };
    },
    async cartSetGuest() {},
    async cartPrice() {
      return { total: 12, currency: "USD" };
    },
    async orderConfirmOnline() {
      throw new Error("payment_unavailable");
    },
    async branchOnlinePaymentEnabled() {
      return false;
    },
    async orderConfirm() {
      cartStatus = "confirmed";
      return {
        id: "66666666-6666-4666-8666-666666666666",
        order_number: "R-100",
        status: "pending",
        fulfillment_status: "pending",
        payment_status: "cod_pending",
        fulfillment_method: "pickup",
        branch_id: BRANCH_ID,
        currency: "USD",
        subtotal: 10,
        delivery_fee: 0,
        tax_amount: 0,
        total: 10,
        guest_contact: { name: "Ada", phone: "555", email: "ada@example.com" },
      };
    },
    async orderItems() {
      return [{ name: "Soup", quantity: 2 }];
    },
    async branchName() {
      return "Main";
    },
    async attachOrder(input) {
      const session = sessions.get(input.tokenHash);
      if (session) session.orderId = input.orderId;
    },
    async insertTrackingToken(input) {
      if (tracking.has(input.orderId)) return "exists";
      tracking.add(input.orderId);
      return "inserted";
    },
    async track(slug, orderRef, token) {
      trackCalls.push({ slug, orderRef, token });
      return {
        orderNumber: "R-100",
        kitchenProgress: "preparing",
        deliveryProgress: "assigned",
        items: [{ name: "Soup", quantity: 2 }],
      };
    },
  };

  return Object.assign(store, { cartCreates, itemAdds, trackCalls, menuBranches });
}

async function withApp(
  run: (base: string, store: ReturnType<typeof memoryStore>) => Promise<void>,
  options: { online?: boolean; paymentLinkFails?: boolean } = {},
): Promise<void> {
  const store = memoryStore();
  if (options.online) {
    store.branchOnlinePaymentEnabled = async () => true;
    store.orderConfirm = async (_cartId, _key, _session, paymentMethod) => ({
      id: "66666666-6666-4666-8666-666666666666",
      order_number: "R-100",
      status: "pending",
      fulfillment_status: "pending",
      payment_status: paymentMethod === "online" ? "pending" : "cod_pending",
      fulfillment_method: "pickup",
      branch_id: BRANCH_ID,
      currency: "USD",
      subtotal: 10,
      delivery_fee: 0,
      tax_amount: 0,
      total: 10,
    });
  }
  const app = express();
  app.use("/api/public/restaurant-website", createPublicRestaurantWebsiteRouter({
    service: createPublicRestaurantWebsiteService(
      store,
      options.online
        ? {
            async createPaymentLink() {
              if (options.paymentLinkFails) throw new Error("payment_unavailable");
              return { checkoutUrl: "https://pay.example/hosted/r-100", paymentStatus: "pending" };
            },
          }
        : undefined,
    ),
    nodeEnv: "development",
    allowOrigin: (origin) => origin === ORIGIN,
    rateLimiter: (_req, _res, next) => next(),
  }));
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    await run(`http://127.0.0.1:${port}`, store);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

function setCookieHeader(response: Response): string {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie().join("\n");
  return headers.get("set-cookie") ?? "";
}

function cookieToken(header: string): string {
  const match = /vor_rw_sess=([^;]+)/.exec(header);
  assert.ok(match?.[1], header);
  return decodeURIComponent(match[1]);
}

describe("public restaurant website routes", () => {
  it("sets an HttpOnly session cookie and refuses client company or price fields", async () => {
    await withApp(async (base, store) => {
      const opened = await fetch(`${base}/api/public/restaurant-website/session`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ slug: "cafe", companyId: OTHER_COMPANY }),
      });
      const session = await opened.json() as { csrfToken: string; sessionId: string; companyId?: string; cookieToken?: string };
      const openedCookie = setCookieHeader(opened);
      const rawCookie = cookieToken(openedCookie);
      assert.equal(opened.status, 201);
      assert.equal(session.companyId, undefined);
      assert.equal(session.cookieToken, undefined);
      assert.notEqual(rawCookie, session.sessionId);
      assert.match(openedCookie, /HttpOnly/);
      assert.match(openedCookie, /SameSite=Lax/);
      assert.doesNotMatch(openedCookie, /Secure/);
      assert.equal(JSON.stringify(session).includes(rawCookie), false);

      const missingCsrf = await fetch(`${base}/api/public/restaurant-website/cart/create`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json", cookie: `vor_rw_sess=${encodeURIComponent(rawCookie)}` },
        body: JSON.stringify({ slug: "cafe" }),
      });
      assert.equal(missingCsrf.status, 403);

      const foreign = await fetch(`${base}/api/public/restaurant-website/cart/create`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          "x-csrf-token": session.csrfToken,
          cookie: `vor_rw_sess=${encodeURIComponent(rawCookie)}`,
        },
        body: JSON.stringify({ slug: "cafe", branchId: OTHER_COMPANY, companyId: OTHER_COMPANY, price: 1 }),
      });
      assert.equal(foreign.status, 400);
      assert.equal(store.cartCreates.length, 0);

      const owned = await fetch(`${base}/api/public/restaurant-website/cart/create`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          "x-csrf-token": session.csrfToken,
          cookie: `vor_rw_sess=${encodeURIComponent(rawCookie)}`,
        },
        body: JSON.stringify({ slug: "cafe", branchId: BRANCH_ID, companyId: OTHER_COMPANY, price: 1 }),
      });
      assert.equal(owned.status, 200);
      const created = owned;
      const cartBody = await created.json() as { cart: { id: string; company_id?: string } };
      assert.equal(cartBody.cart.company_id, undefined);
      assert.equal(store.cartCreates[0]?.branchId, BRANCH_ID);
      assert.equal(store.cartCreates[0]?.sessionId, session.sessionId);
      assert.notEqual(store.cartCreates[0]?.sessionId, OTHER_COMPANY);

      const added = await fetch(`${base}/api/public/restaurant-website/cart/items`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          "x-csrf-token": session.csrfToken,
          cookie: `vor_rw_sess=${encodeURIComponent(rawCookie)}`,
        },
        body: JSON.stringify({
          slug: "cafe",
          action: "add",
          productId: "77777777-7777-4777-8777-777777777777",
          quantity: 1,
          price: 99,
          companyId: OTHER_COMPANY,
        }),
      });
      assert.equal(added.status, 200);
      assert.equal(store.itemAdds[0]?.productId, "77777777-7777-4777-8777-777777777777");
      assert.equal(Object.hasOwn(store.itemAdds[0] ?? {}, "price"), false);
      assert.equal(Object.hasOwn(store.itemAdds[0] ?? {}, "companyId"), false);

      const menu = await fetch(`${base}/api/public/restaurant-website/menu?slug=cafe`, { headers: { origin: ORIGIN } });
      assert.equal(menu.status, 200);
      const menuBody = await menu.json() as { menu: { companyName: string } };
      assert.equal(menuBody.menu.companyName, "Cafe");
      assert.equal(store.menuBranches.at(-1), BRANCH_ID);

      const unpinnedPickup = await fetch(`${base}/api/public/restaurant-website/cart/fulfillment`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          "x-csrf-token": session.csrfToken,
          cookie: `vor_rw_sess=${encodeURIComponent(rawCookie)}`,
        },
        body: JSON.stringify({ slug: "cafe", method: "pickup" }),
      });
      assert.equal(unpinnedPickup.status, 400);
      assert.equal((await unpinnedPickup.json() as { error?: string }).error, "delivery_location_required");

      const confirmed = await fetch(`${base}/api/public/restaurant-website/checkout/confirm`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          "x-csrf-token": session.csrfToken,
          cookie: `vor_rw_sess=${encodeURIComponent(rawCookie)}`,
        },
        body: JSON.stringify({ slug: "cafe", idempotencyKey: "idem-123456", companyId: OTHER_COMPANY, total: 1 }),
      });
      const first = await confirmed.json() as { trackingToken: string | null; order: { orderNumber: string; phone?: string; guest_contact?: unknown } };
      assert.equal(confirmed.status, 200);
      assert.equal(first.order.orderNumber, "R-100");
      assert.equal(typeof first.trackingToken, "string");
      assert.equal(first.order.phone, undefined);
      assert.equal(first.order.guest_contact, undefined);
      assert.match(setCookieHeader(confirmed), /Max-Age=0/);

      const sessionRow = await store.findSessionByHash(hashRestaurantWebsiteToken(rawCookie));
      assert.equal(sessionRow?.companyId, COMPANY_ID);
      assert.notEqual(sessionRow?.companyId, OTHER_COMPANY);

      const replay = await fetch(`${base}/api/public/restaurant-website/checkout/confirm`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          "x-csrf-token": session.csrfToken,
          cookie: `vor_rw_sess=${encodeURIComponent(rawCookie)}`,
        },
        body: JSON.stringify({ slug: "cafe", idempotencyKey: "idem-123456" }),
      });
      const second = await replay.json() as { trackingToken: string | null };
      assert.equal(replay.status, 200);
      assert.equal(second.trackingToken, null);

      const rejected = await fetch(`${base}/api/public/restaurant-website/session`, {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/json" },
        body: JSON.stringify({ slug: "cafe" }),
      });
      assert.equal(rejected.status, 403);
    });
  });

  it("returns a hosted checkout URL for online payment and does not mark the order paid", async () => {
    await withApp(async (base) => {
      const opened = await fetch(`${base}/api/public/restaurant-website/session`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ slug: "cafe" }),
      });
      const session = await opened.json() as { csrfToken: string };
      const rawCookie = cookieToken(setCookieHeader(opened));
      const created = await fetch(`${base}/api/public/restaurant-website/cart/create`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          "x-csrf-token": session.csrfToken,
          cookie: `vor_rw_sess=${encodeURIComponent(rawCookie)}`,
        },
        body: JSON.stringify({ slug: "cafe", branchId: BRANCH_ID }),
      });
      assert.equal(created.status, 200);
      const confirmed = await fetch(`${base}/api/public/restaurant-website/checkout/confirm`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          "x-csrf-token": session.csrfToken,
          cookie: `vor_rw_sess=${encodeURIComponent(rawCookie)}`,
        },
        body: JSON.stringify({ slug: "cafe", idempotencyKey: "idem-online-1", paymentMethod: "online" }),
      });
      const body = await confirmed.json() as {
        checkoutUrl: string | null;
        order: { paymentStatus: string };
      };
      assert.equal(confirmed.status, 200);
      assert.equal(body.checkoutUrl, "https://pay.example/hosted/r-100");
      assert.equal(body.order.paymentStatus, "pending");
    }, { online: true });
  });

  it("keeps the placed order and tracking token when the payment link cannot be created", async () => {
    await withApp(async (base) => {
      const opened = await fetch(`${base}/api/public/restaurant-website/session`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ slug: "cafe" }),
      });
      const session = await opened.json() as { csrfToken: string };
      const rawCookie = cookieToken(setCookieHeader(opened));
      const created = await fetch(`${base}/api/public/restaurant-website/cart/create`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          "x-csrf-token": session.csrfToken,
          cookie: `vor_rw_sess=${encodeURIComponent(rawCookie)}`,
        },
        body: JSON.stringify({ slug: "cafe", branchId: BRANCH_ID }),
      });
      assert.equal(created.status, 200);
      const confirmed = await fetch(`${base}/api/public/restaurant-website/checkout/confirm`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          "x-csrf-token": session.csrfToken,
          cookie: `vor_rw_sess=${encodeURIComponent(rawCookie)}`,
        },
        body: JSON.stringify({ slug: "cafe", idempotencyKey: "idem-online-fail", paymentMethod: "online" }),
      });
      const body = await confirmed.json() as {
        checkoutUrl: string | null;
        trackingToken: string | null;
        paymentLinkUnavailable: boolean;
        order: { orderNumber: string; paymentStatus: string };
      };
      assert.equal(confirmed.status, 200);
      assert.equal(body.order.orderNumber, "R-100");
      assert.equal(body.order.paymentStatus, "pending");
      assert.equal(body.checkoutUrl, null);
      assert.equal(body.paymentLinkUnavailable, true);
      assert.equal(typeof body.trackingToken, "string");
    }, { online: true, paymentLinkFails: true });
  });

  it("tracks an order from a POST body and keeps GET compatible", async () => {
    await withApp(async (base, store) => {
      const token = "t".repeat(32);
      const posted = await fetch(`${base}/api/public/restaurant-website/order/track`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ slug: "cafe", orderRef: "R-100", token }),
      });
      const postedBody = await posted.json() as { order: { orderNumber: string; kitchenProgress: string; guestPhone?: string } };
      assert.equal(posted.status, 200);
      assert.equal(postedBody.order.orderNumber, "R-100");
      assert.equal(postedBody.order.kitchenProgress, "preparing");
      assert.equal(postedBody.order.guestPhone, undefined);
      assert.deepEqual(store.trackCalls[0], { slug: "cafe", orderRef: "R-100", token });

      const queried = await fetch(`${base}/api/public/restaurant-website/order/track?slug=cafe&orderRef=R-100&token=${token}`, {
        headers: { origin: ORIGIN },
      });
      assert.equal(queried.status, 200);
      assert.equal(store.trackCalls[1]?.token, token);
    });
  });
});
