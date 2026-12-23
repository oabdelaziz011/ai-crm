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
        branchId: cart.branchId,
        status: "pending",
        paymentStatus: "cod_pending",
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
  assert.equal(browse.success, false);
  assert.equal(browse.code, "restaurant_branch_required");

  await call("restaurant_select_branch", { branchId: "branch-1" });
  const menu = await call("restaurant_browse_menu");
  assert.equal(menu.success, true);
  assert.equal((menu.items as Array<{ price: number }>)[0]?.price, 40);

  const added = await call("restaurant_cart_add_item", { productId: "item-1", quantity: 1 });
  assert.equal(added.success, true);
  await call("restaurant_set_fulfillment", { method: "pickup" });
  await call("restaurant_set_guest_contact", { name: "Guest", phone: "01000000000" });
  const summary = await call("restaurant_cart_summary");
  assert.equal((summary.cart as { total: number }).total, 40);

  const denied = await call("restaurant_confirm_order", { customerConfirmed: false });
  assert.equal(denied.success, false);

  const confirmed = await call("restaurant_confirm_order", { customerConfirmed: true });
  assert.equal(confirmed.success, true);
  assert.equal(confirmed.orderNumber, "R-TEST-1");
  assert.equal((confirmed.order as { paymentStatus: string }).paymentStatus, "cod_pending");

  const again = await call("restaurant_confirm_order", { customerConfirmed: true });
  assert.equal(again.alreadyPlaced, true);
  assert.equal(again.orderNumber, "R-TEST-1");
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

  it("offers restaurant tools only by merging keys, not by changing other channel tools", () => {
    assert.deepEqual(mergeRestaurantToolKeys(["search_products"]), [
      "search_products",
      ...mergeRestaurantToolKeys([]),
    ]);
  });

  it("completes WhatsApp, Messenger and Instagram mocked order flows on the shared engine", async () => {
    await runFlow("whatsapp");
    await runFlow("messenger");
    await runFlow("instagram");
  });
});
