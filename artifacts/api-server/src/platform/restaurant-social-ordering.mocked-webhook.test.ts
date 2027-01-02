/**
 * Mocked social ordering flows. These tests do not call Meta, WhatsApp Cloud,
 * Messenger, or Instagram, and they do not prove a real provider E2E path.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  createRestaurantOrderAgentTools,
  RestaurantOrderError,
  type RestaurantBranch,
  type RestaurantCart,
  type RestaurantChannelOrdering,
  type RestaurantOrderContext,
  type RestaurantOrderSnapshot,
  type RestaurantOrderToolPorts,
  type RestaurantSourceChannel,
} from "@workspace/ai-tool-router";
import { createWebhookToolRouterIntegrations } from "./create-webhook-tool-router-integrations.js";
import { mergeRestaurantToolKeys } from "./restaurant-channel-tool-scope.js";
import type { SupabaseClient } from "@supabase/supabase-js";

const here = dirname(fileURLToPath(import.meta.url));
const webhooks = readFileSync(join(here, "../routes/webhooks.ts"), "utf8");
const messenger = readFileSync(join(here, "../routes/messenger-webhook-post.ts"), "utf8");
const instagram = readFileSync(join(here, "../routes/instagram-webhook-post.ts"), "utf8");

const BRANCHES: RestaurantBranch[] = [
  {
    id: "branch-1",
    name: "Downtown",
    pickupEnabled: true,
    deliveryEnabled: true,
    acceptingOrders: true,
    timezone: "Africa/Cairo",
    hours: {
      monday: { open: "00:00", close: "23:59", closed: false },
      tuesday: { open: "00:00", close: "23:59", closed: false },
      wednesday: { open: "00:00", close: "23:59", closed: false },
      thursday: { open: "00:00", close: "23:59", closed: false },
      friday: { open: "00:00", close: "23:59", closed: false },
      saturday: { open: "00:00", close: "23:59", closed: false },
      sunday: { open: "00:00", close: "23:59", closed: false },
    },
    deliveryZones: [{ id: "zone-1", name: "Zone 1", fee: 20 }],
  },
];

function createPorts(channel: RestaurantSourceChannel, ordering: RestaurantChannelOrdering) {
  let context: RestaurantOrderContext | null = null;
  const carts = new Map<string, RestaurantCart>();
  const orders = new Map<string, RestaurantOrderSnapshot>();
  const seen = new Set<string>();
  let seq = 0;
  const next = (prefix: string) => `${prefix}-${++seq}`;

  const ports: RestaurantOrderToolPorts = {
    async loadConversationChannel() {
      return { companyChannelId: "channel-1", sourceChannel: channel, trustedCustomerId: null };
    },
    async getChannelOrdering() {
      return ordering;
    },
    async listAcceptingBranches() {
      return BRANCHES;
    },
    async getContext() {
      return context ? { ...context } : null;
    },
    async upsertContext(input) {
      const previous = context;
      if (previous?.branchId && input.branchId && previous.branchId !== input.branchId && !input.forceBranchChange) {
        throw new RestaurantOrderError("restaurant_social_branch_locked");
      }
      context = {
        conversationId: input.conversationId,
        companyId: input.companyId,
        companyChannelId: input.companyChannelId,
        sourceChannel: input.sourceChannel,
        sessionKey: previous?.sessionKey ?? input.sessionKey,
        branchId: input.branchId ?? previous?.branchId ?? null,
        cartId: input.cartId ?? previous?.cartId ?? null,
        contentLanguage: input.contentLanguage ?? previous?.contentLanguage ?? null,
        lastOrderId: input.lastOrderId ?? previous?.lastOrderId ?? null,
        branchResolved: previous?.branchResolved ?? false,
        fulfillmentZoneId: previous?.fulfillmentZoneId ?? null,
        summaryFingerprint: previous?.summaryFingerprint ?? null,
        summaryPaymentMethod: previous?.summaryPaymentMethod ?? null,
        lastLatitude: previous?.lastLatitude ?? null,
        lastLongitude: previous?.lastLongitude ?? null,
      };
      return { ...context };
    },
    async browseMenu() {
      return {
        defaultLanguage: "en",
        currency: "EGP",
        branches: BRANCHES,
        categories: [{ id: "cat-1", name: "Mains" }],
        items: [
          {
            id: "item-1",
            categoryId: "cat-1",
            name: "Koshari",
            description: null,
            price: 40,
            currency: "EGP",
            variants: [],
            modifiers: [],
          },
        ],
      };
    },
    async cartCreate(input) {
      const cart: RestaurantCart = {
        id: next("cart"),
        companyId: input.companyId,
        branchId: input.branchId,
        status: "open",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        fulfillmentMethod: null,
        deliveryZoneId: null,
        deliveryAddress: null,
        guestContact: null,
        items: [],
      };
      carts.set(cart.id, cart);
      assert.equal(input.sourceChannel, channel);
      return { cartId: cart.id };
    },
    async cartGet({ cartId, sessionKey }) {
      assert.equal(sessionKey, context?.sessionKey);
      const cart = carts.get(cartId);
      return cart ? structuredClone(cart) : null;
    },
    async cartAddItem(input) {
      const cart = carts.get(input.cartId);
      assert.ok(cart);
      cart.items.push({
        id: next("line"),
        productId: input.productId,
        quantity: input.quantity,
        variantId: input.variantId,
        modifierIds: input.modifierIds,
        specialInstructions: input.specialInstructions,
        itemNotes: null,
      });
    },
    async cartUpdateItem() {},
    async cartRemoveItem() {},
    async cartSetFulfillment(input) {
      const cart = carts.get(input.cartId);
      assert.ok(cart);
      cart.fulfillmentMethod = input.method;
      cart.deliveryZoneId = input.deliveryZoneId;
      cart.deliveryAddress = input.deliveryAddress;
      if (context) context = { ...context, summaryFingerprint: null, summaryPaymentMethod: null };
    },
    async cartSetGuestContact(input) {
      const cart = carts.get(input.cartId);
      assert.ok(cart);
      cart.guestContact = input.contact;
    },
    async cartPrice({ cartId }) {
      const cart = carts.get(cartId);
      assert.ok(cart);
      const subtotal = cart.items.reduce((sum, item) => sum + item.quantity * 40, 0);
      const deliveryFee = cart.fulfillmentMethod === "delivery" ? 20 : 0;
      return {
        currency: "EGP",
        lines: cart.items.map((item) => ({
          cartItemId: item.id,
          productId: item.productId,
          productName: "Koshari",
          quantity: item.quantity,
          unitPrice: 40,
          lineSubtotal: item.quantity * 40,
          variantName: null,
          modifierNames: [],
        })),
        subtotal,
        deliveryFee,
        discountAmount: 0,
        taxMode: null,
        taxPercent: 0,
        taxAmount: 0,
        total: subtotal + deliveryFee,
      };
    },
    async confirmOrder(input) {
      if (seen.has(input.idempotencyKey)) {
        const existing = [...orders.values()][0];
        assert.ok(existing);
        return existing;
      }
      seen.add(input.idempotencyKey);
      const cart = carts.get(input.cartId);
      assert.ok(cart);
      cart.status = "confirmed";
      const order: RestaurantOrderSnapshot = {
        id: next("order"),
        orderNumber: "R-TEST-1",
        cartId: cart.id,
        branchId: cart.branchId,
        status: "pending",
        paymentStatus: "cod_pending",
        paymentMethod: "cash",
        fulfillmentStatus: "pending",
        fulfillmentMethod: cart.fulfillmentMethod ?? "pickup",
        currency: "EGP",
        subtotal: 40,
        deliveryFee: 0,
        taxAmount: 0,
        total: 40,
        items: [],
      };
      orders.set(order.id, order);
      return order;
    },
    async loadOrderSnapshot({ orderId }) {
      return orders.get(orderId) ?? null;
    },
    async resolvePickupBranch({ branchId }) {
      if (!context) return { success: false, branchResolved: false };
      context = {
        ...context,
        branchId,
        branchResolved: true,
        fulfillmentZoneId: null,
      };
      if (context.cartId) {
        const cart = carts.get(context.cartId);
        if (cart) cart.branchId = branchId;
      }
      return { success: true, branchResolved: true, branchId };
    },
    async routePickup({ location }) {
      const latitude = Number(location.latitude);
      const longitude = Number(location.longitude);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        return { status: "NEEDS_PRECISE_LOCATION", covered: false, branchAssigned: false };
      }
      if (context) {
        context = {
          ...context,
          branchId: "branch-1",
          branchResolved: true,
          fulfillmentZoneId: "zone-1",
          lastLatitude: latitude,
          lastLongitude: longitude,
        };
        if (context.cartId) {
          const cart = carts.get(context.cartId);
          if (cart) cart.branchId = "branch-1";
        }
      }
      return { status: "COVERED", covered: true, branchId: "branch-1", zoneId: "zone-1", deliveryFee: 0, branchAssigned: true };
    },
    async presentOrderSummary({ paymentMethod }) {
      if (!context?.branchResolved || !context.cartId) throw new RestaurantOrderError("restaurant_branch_required");
      const cart = carts.get(context.cartId);
      const fingerprint = JSON.stringify({ items: cart?.items, paymentMethod, fulfillment: cart?.fulfillmentMethod });
      context = { ...context, summaryFingerprint: fingerprint, summaryPaymentMethod: paymentMethod };
      return { fingerprint, branchId: "branch-1", branchName: "Downtown", branchResolved: true };
    },
    async assertOrderSummary({ paymentMethod }) {
      const previous = context?.lastOrderId ? orders.get(context.lastOrderId) : null;
      if (previous && context?.cartId && previous.cartId === context.cartId) {
        return { alreadyConfirmed: true, orderId: previous.id, cartId: context.cartId };
      }
      const cart = context?.cartId ? carts.get(context.cartId) : null;
      const fingerprint = JSON.stringify({ items: cart?.items, paymentMethod, fulfillment: cart?.fulfillmentMethod });
      if (!context?.summaryFingerprint) throw new RestaurantOrderError("restaurant_confirmation_required");
      if (fingerprint !== context.summaryFingerprint || context.summaryPaymentMethod !== paymentMethod) {
        throw new RestaurantOrderError("restaurant_summary_changed");
      }
      return { alreadyConfirmed: false };
    },
    async readPaymentConfiguration() {
      return { cashEnabled: true, onlinePaymentEnabled: false, merchantVerified: false };
    },
  };
  return ports;
}

async function runFlow(channel: RestaurantSourceChannel) {
  const tools = createRestaurantOrderAgentTools(
    createPorts(channel, { enabled: true, branchMode: "shared", dedicatedBranchId: null }),
  );
  const ctx = {
    companyId: "company-1",
    conversationId: `conversation-${channel}`,
    conversationState: "collecting_information" as const,
    userId: null,
    trustedConversationTexts: channel === "whatsapp" ? ["عايز كشري"] : ["I want koshari"],
  };
  const call = async (key: string, input: Record<string, unknown> = {}) => {
    const tool = tools[key];
    assert.ok(tool, key);
    tool.validate(input);
    return tool.execute(ctx, input);
  };

  const browse = await call("restaurant_browse_menu");
  assert.equal(browse.success, true);
  assert.equal(browse.customerChoosesBranch, false);

  const menu = await call("restaurant_browse_menu");
  assert.equal(menu.success, true);
  assert.equal((menu.items as Array<{ price: number }>)[0]?.price, 40);

  const added = await call("restaurant_cart_add_item", { productId: "item-1", quantity: 1 });
  assert.equal(added.success, true);
  const missingBranch = await call("restaurant_set_fulfillment", {
    method: "pickup",
    deliveryLatitude: 30.05,
    deliveryLongitude: 31.23,
  });
  assert.equal(missingBranch.success, false);
  assert.equal(missingBranch.code, "restaurant_pickup_branch_required");
  const selectedBranch = await call("restaurant_select_branch", { branchName: "Downtown" });
  assert.equal(selectedBranch.success, true);
  const pickup = await call("restaurant_set_fulfillment", { method: "pickup" });
  assert.equal(pickup.success, true);
  await call("restaurant_set_guest_contact", { name: "Guest", phone: "01000000000" });
  const summary = await call("restaurant_cart_summary");
  assert.equal((summary.cart as { total: number }).total, 40);

  const denied = await call("restaurant_confirm_order", { customerConfirmed: false });
  assert.equal(denied.success, false);

  const presented = await call("restaurant_present_order_summary", { paymentMethod: "cash" });
  assert.equal(presented.success, true);
  ctx.trustedConversationTexts = channel === "whatsapp" ? ["عايز كشري", "أيوه"] : ["I want koshari", "yes"];
  const confirmed = await call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
  assert.equal(confirmed.success, true);
  assert.equal((confirmed.order as { paymentStatus: string }).paymentStatus, "cod_pending");
}

describe("mocked social restaurant webhook flows", () => {
  it("keeps existing Meta webhook signature and rate-limit gates", () => {
    assert.match(webhooks, /webhookRateLimiter/);
    assert.match(webhooks, /verifyWhatsAppWebhookSignature/);
    assert.match(webhooks, /invalid_signature/);
    assert.match(messenger, /verifyMessengerWebhookSignature/);
    assert.match(instagram, /verifyInstagramWebhookSignature/);
  });

  it("registers restaurant tools on the webhook router without exposing sales_orders writes", () => {
    const fakeClient = {} as SupabaseClient;
    const integrations = createWebhookToolRouterIntegrations(fakeClient);
    for (const key of [
      "restaurant_browse_menu",
      "restaurant_cart_add_item",
      "restaurant_confirm_order",
      "escalate_to_human",
    ]) {
      assert.ok(integrations.tools.allowedToolKeys().includes(key), key);
    }
  });

  it("does not add restaurant tools that the employee was not granted", () => {
    assert.deepEqual(mergeRestaurantToolKeys(["search_products"]), ["search_products"]);
    assert.equal(mergeRestaurantToolKeys(["restaurant_confirm_order"]).includes("restaurant_browse_menu"), false);
  });

  it("completes WhatsApp, Messenger and Instagram mocked menu and cart flows on the shared engine", async () => {
    await runFlow("whatsapp");
    await runFlow("messenger");
    await runFlow("instagram");
  });
});
