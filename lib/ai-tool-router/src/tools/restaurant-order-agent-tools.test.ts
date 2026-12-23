import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseRestaurantOrderToolPorts } from "../adapters/supabase-restaurant-order-tool-ports.js";
import { TOOL_REGISTRY } from "../llm-tool-catalog.js";
import { buildToolHandlers } from "../tool-handler-registry.js";
import { createRestaurantOrderAgentTools } from "./restaurant-order-agent-tools.js";
import {
  RestaurantOrderError,
  type RestaurantBranch,
  type RestaurantCart,
  type RestaurantChannelOrdering,
  type RestaurantContentLanguage,
  type RestaurantOrderContext,
  type RestaurantOrderSnapshot,
  type RestaurantOrderToolPorts,
  type RestaurantSourceChannel,
} from "./restaurant-order-ports.js";
import { RESTAURANT_ORDER_TOOL_KEYS } from "./restaurant-order-tool-definitions.js";
import type { ToolExecutionContext } from "./tool-contract.js";

const COMPANY = "company-1";
const CONVERSATION = "conversation-1";

const BRANCHES: RestaurantBranch[] = [
  {
    id: "branch-nasr",
    name: "Nasr City",
    pickupEnabled: true,
    deliveryEnabled: true,
    acceptingOrders: true,
    deliveryZones: [{ id: "zone-1", name: "Zone 1", fee: 25 }],
  },
  {
    id: "branch-maadi",
    name: "Maadi",
    pickupEnabled: true,
    deliveryEnabled: false,
    acceptingOrders: true,
    deliveryZones: [],
  },
];

/** Deliberately unrelated to the menu prices, so a locally computed total would be caught. */
const SERVER_UNIT_PRICE = 111.11;

type FakeOptions = {
  ordering?: RestaurantChannelOrdering | null;
  channel?: RestaurantSourceChannel | null;
  unavailableProducts?: string[];
  templateApproved?: boolean;
  onlinePayments?: boolean;
  paymentLinkFails?: boolean;
};

function createFakeServer(options: FakeOptions = {}) {
  const contexts = new Map<string, RestaurantOrderContext>();
  const carts = new Map<string, RestaurantCart>();
  const orders = new Map<string, RestaurantOrderSnapshot>();
  const ordersByKey = new Map<string, string>();
  const calls = {
    cartCreate: [] as Array<Parameters<RestaurantOrderToolPorts["cartCreate"]>[0]>,
    upsert: [] as Array<Parameters<RestaurantOrderToolPorts["upsertContext"]>[0]>,
    menuLanguages: [] as Array<RestaurantContentLanguage | null>,
    idempotencyKeys: [] as string[],
    templates: [] as string[],
    paymentLinks: [] as Array<{ conversationId: string; checkoutUrl: string }>,
  };
  let ordering: RestaurantChannelOrdering | null =
    options.ordering === undefined
      ? { enabled: true, branchMode: "shared", dedicatedBranchId: null }
      : options.ordering;
  let sequence = 0;
  const nextId = (prefix: string) => `${prefix}-${++sequence}`;

  function cartOf(cartId: string, sessionKey: string): RestaurantCart {
    const cart = carts.get(cartId);
    if (!cart) throw new RestaurantOrderError("cart_not_found");
    assert.equal(sessionKey, contexts.get(CONVERSATION)?.sessionKey);
    return cart;
  }

  function priced(cart: RestaurantCart) {
    const lines = cart.items.map((item) => ({
      cartItemId: item.id,
      productId: item.productId,
      productName: item.productId,
      quantity: item.quantity,
      unitPrice: SERVER_UNIT_PRICE,
      lineSubtotal: SERVER_UNIT_PRICE * item.quantity,
      variantName: item.variantId,
      modifierNames: item.modifierIds,
    }));
    const subtotal = lines.reduce((sum, line) => sum + line.lineSubtotal, 0);
    const deliveryFee = cart.fulfillmentMethod === "delivery" ? 25 : 0;
    return {
      currency: "EGP",
      lines,
      subtotal,
      deliveryFee,
      taxMode: "exclusive",
      taxPercent: 14,
      taxAmount: 7.77,
      total: subtotal + deliveryFee + 7.77,
    };
  }

  const ports: RestaurantOrderToolPorts = {
    async loadConversationChannel() {
      return {
        companyChannelId: "channel-1",
        sourceChannel: options.channel === undefined ? "whatsapp" : options.channel,
        trustedCustomerId: null,
      };
    },
    async getChannelOrdering() {
      return ordering;
    },
    async listAcceptingBranches() {
      return BRANCHES;
    },
    async getContext({ conversationId }) {
      const context = contexts.get(conversationId);
      return context ? { ...context } : null;
    },
    async upsertContext(input) {
      calls.upsert.push(input);
      const current = contexts.get(input.conversationId);
      const branchChanged = Boolean(
        current?.branchId && input.branchId && current.branchId !== input.branchId,
      );
      if (branchChanged && !input.forceBranchChange) {
        throw new RestaurantOrderError("restaurant_social_branch_locked");
      }
      const next: RestaurantOrderContext = {
        conversationId: input.conversationId,
        companyId: input.companyId,
        companyChannelId: input.companyChannelId,
        sourceChannel: input.sourceChannel,
        sessionKey: current?.sessionKey ?? input.sessionKey,
        branchId: input.branchId ?? current?.branchId ?? null,
        cartId: input.cartId ?? (branchChanged ? null : (current?.cartId ?? null)),
        contentLanguage: input.contentLanguage ?? current?.contentLanguage ?? null,
        lastOrderId: input.lastOrderId ?? current?.lastOrderId ?? null,
      };
      contexts.set(input.conversationId, next);
      return { ...next };
    },
    async browseMenu({ language }) {
      calls.menuLanguages.push(language);
      return {
        defaultLanguage: "ar",
        currency: "EGP",
        branches: BRANCHES,
        categories: [{ id: "cat-1", name: "Grill" }],
        items: [
          {
            id: "burger",
            categoryId: "cat-1",
            name: "Burger",
            description: "Beef",
            price: 90,
            currency: "EGP",
            variants: [
              {
                id: "size",
                name: "Size",
                required: true,
                minSelect: 1,
                maxSelect: 1,
                options: [{ id: "large", name: "Large", priceDelta: 20 }],
              },
            ],
            modifiers: [
              {
                id: "extras",
                name: "Extras",
                minSelect: 0,
                maxSelect: 2,
                options: [{ id: "cheese", name: "Cheese", price: 10 }],
              },
            ],
          },
          {
            id: "koshari",
            categoryId: "cat-1",
            name: "كُشَرِى",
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
      calls.cartCreate.push(input);
      const id = nextId("cart");
      carts.set(id, {
        id,
        companyId: input.companyId,
        branchId: input.branchId,
        status: "open",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        fulfillmentMethod: null,
        deliveryZoneId: null,
        deliveryAddress: null,
        guestContact: null,
        items: [],
      });
      return { cartId: id };
    },
    async cartGet({ cartId }) {
      const cart = carts.get(cartId);
      return cart ? structuredClone(cart) : null;
    },
    async cartAddItem(input) {
      if (options.unavailableProducts?.includes(input.productId)) {
        throw new RestaurantOrderError("item_unavailable_at_branch");
      }
      cartOf(input.cartId, input.sessionKey).items.push({
        id: nextId("line"),
        productId: input.productId,
        quantity: input.quantity,
        variantId: input.variantId,
        modifierIds: input.modifierIds,
        specialInstructions: input.specialInstructions,
        itemNotes: null,
      });
    },
    async cartUpdateItem(input) {
      const item = cartOf(input.cartId, input.sessionKey).items.find((row) => row.id === input.itemId);
      assert.ok(item);
      item.quantity = input.quantity;
      item.variantId = input.variantId;
      item.modifierIds = input.modifierIds;
      item.specialInstructions = input.specialInstructions;
    },
    async cartRemoveItem(input) {
      const cart = cartOf(input.cartId, input.sessionKey);
      cart.items = cart.items.filter((row) => row.id !== input.itemId);
    },
    async cartSetFulfillment(input) {
      const cart = cartOf(input.cartId, input.sessionKey);
      cart.fulfillmentMethod = input.method;
      cart.deliveryZoneId = input.deliveryZoneId;
      cart.deliveryAddress = input.deliveryAddress;
    },
    async cartSetGuestContact(input) {
      cartOf(input.cartId, input.sessionKey).guestContact = input.contact;
    },
    async cartPrice(input) {
      return priced(cartOf(input.cartId, input.sessionKey));
    },
    async confirmOrder(input) {
      calls.idempotencyKeys.push(input.idempotencyKey);
      const existing = ordersByKey.get(input.idempotencyKey);
      if (existing) return orders.get(existing)!;
      const cart = cartOf(input.cartId, input.sessionKey);
      if (!cart.fulfillmentMethod) throw new RestaurantOrderError("fulfillment_required");
      const price = priced(cart);
      const order: RestaurantOrderSnapshot = {
        id: nextId("order"),
        orderNumber: "R-0001",
        branchId: cart.branchId,
        status: "placed",
        paymentStatus: "cod_pending",
        fulfillmentStatus: "pending",
        fulfillmentMethod: cart.fulfillmentMethod,
        currency: price.currency,
        subtotal: price.subtotal,
        deliveryFee: price.deliveryFee,
        taxAmount: price.taxAmount,
        total: price.total,
        items: price.lines,
      };
      orders.set(order.id, order);
      ordersByKey.set(input.idempotencyKey, order.id);
      cart.status = "confirmed";
      return order;
    },
    ...(options.onlinePayments
      ? {
          async confirmOnlineOrder(input: { cartId: string; sessionKey: string; idempotencyKey: string; companyId: string }) {
            calls.idempotencyKeys.push(input.idempotencyKey);
            const existing = ordersByKey.get(input.idempotencyKey);
            if (existing) return orders.get(existing)!;
            const cart = cartOf(input.cartId, input.sessionKey);
            if (!cart.fulfillmentMethod) throw new RestaurantOrderError("fulfillment_required");
            const price = priced(cart);
            const order: RestaurantOrderSnapshot = {
              id: nextId("order"),
              orderNumber: "R-0002",
              branchId: cart.branchId,
              status: "placed",
              paymentStatus: "pending",
              paymentMethod: "online",
              fulfillmentStatus: "pending",
              fulfillmentMethod: cart.fulfillmentMethod,
              currency: price.currency,
              subtotal: price.subtotal,
              deliveryFee: price.deliveryFee,
              taxAmount: price.taxAmount,
              total: price.total,
              items: price.lines,
            };
            orders.set(order.id, order);
            ordersByKey.set(input.idempotencyKey, order.id);
            cart.status = "confirmed";
            return order;
          },
          async createOnlinePaymentLink() {
            if (options.paymentLinkFails) throw new Error("payment_unavailable");
            return { checkoutUrl: "https://pay.example/checkout/order-2", paymentStatus: "pending" };
          },
          async sendOnlinePaymentLink(input: { conversationId: string; checkoutUrl: string }) {
            calls.paymentLinks.push({ conversationId: input.conversationId, checkoutUrl: input.checkoutUrl });
            return { sent: true };
          },
        }
      : {}),
    async loadOrderSnapshot({ orderId }) {
      return orders.get(orderId) ?? null;
    },
    async trySendWhatsAppOrderTemplate({ language }) {
      calls.templates.push(language);
      return options.templateApproved === false
        ? { sent: false, reason: "template_not_approved" }
        : { sent: true, messageId: "wamid-1" };
    },
  };

  return {
    ports,
    calls,
    carts,
    orders,
    context: () => contexts.get(CONVERSATION),
    setOrdering(next: RestaurantChannelOrdering | null) {
      ordering = next;
    },
  };
}

type Result = Record<string, any>;

function harness(options: FakeOptions = {}) {
  const server = createFakeServer(options);
  const tools = createRestaurantOrderAgentTools(server.ports);
  async function call(
    key: string,
    input: Record<string, unknown> = {},
    context: Partial<ToolExecutionContext> = {},
  ): Promise<Result> {
    const tool = tools[key];
    assert.ok(tool, `missing tool ${key}`);
    tool.validate(input);
    const result: Result = await tool.execute(
      {
        companyId: COMPANY,
        conversationId: CONVERSATION,
        conversationState: "collecting_information",
        userId: null,
        ...context,
      },
      input,
    );
    assert.match(String(result.instruction), /Never invent/);
    assert.match(String(result.instruction), /escalate_to_human/);
    assert.doesNotMatch(JSON.stringify(result), /sessionKey|session_key/);
    return result;
  }
  return { ...server, tools, call };
}

const dedicated = (branchId: string): RestaurantChannelOrdering => ({
  enabled: true,
  branchMode: "dedicated",
  dedicatedBranchId: branchId,
});

async function cartWithBurger(h: ReturnType<typeof harness>): Promise<Result> {
  await h.call("restaurant_select_branch", { branchId: "branch-nasr" });
  return h.call("restaurant_cart_add_item", {
    productId: "burger",
    quantity: 2,
    variantId: "large",
    modifierIds: ["cheese"],
    specialInstructions: "no onions",
  });
}

describe("restaurant ordering tools: channel and branch", () => {
  it("rejects when ordering is not enabled, without creating a context", async () => {
    for (const options of [
      { ordering: null },
      { ordering: { enabled: false, branchMode: "shared", dedicatedBranchId: null } as const },
      { channel: null },
    ]) {
      const h = harness(options);
      const result = await h.call("restaurant_browse_menu");
      assert.equal(result.success, false);
      assert.equal(result.code, "restaurant_ordering_disabled");
      assert.equal(h.context(), undefined);
    }
  });

  it("auto-selects the dedicated branch without asking", async () => {
    const h = harness({ ordering: dedicated("branch-maadi") });
    const result = await h.call("restaurant_browse_menu");
    assert.equal(result.success, true);
    assert.equal(result.branchId, "branch-maadi");
    assert.equal(h.context()?.branchId, "branch-maadi");
    assert.match(h.context()!.sessionKey, /^[0-9a-f]{64}$/);

    const other = await h.call("restaurant_select_branch", {
      branchId: "branch-nasr",
      customerConfirmedSwitch: true,
    });
    assert.equal(other.code, "restaurant_branch_not_available");
    assert.equal(h.context()?.branchId, "branch-maadi");
  });

  it("requires a branch choice on a shared channel", async () => {
    const h = harness();
    const blocked = await h.call("restaurant_cart_add_item", { productId: "burger" });
    assert.equal(blocked.code, "restaurant_branch_required");
    assert.equal(blocked.branches.length, 2);
    assert.equal(h.calls.cartCreate.length, 0);

    const selected = await h.call("restaurant_select_branch", { branchId: "branch-nasr" });
    assert.equal(selected.success, true);
    const menu = await h.call("restaurant_browse_menu", { query: "كشري" });
    assert.deepEqual(
      menu.items.map((item: Result) => item.productId),
      ["koshari"],
    );
  });

  it("never switches branch silently", async () => {
    const h = harness();
    await cartWithBurger(h);
    const cartId = h.context()!.cartId;

    const locked = await h.call("restaurant_select_branch", { branchId: "branch-maadi" });
    assert.equal(locked.code, "restaurant_branch_locked");
    assert.equal(h.context()?.branchId, "branch-nasr");
    assert.equal(h.context()?.cartId, cartId);
    assert.ok(h.calls.upsert.every((call) => !call.forceBranchChange));

    const switched = await h.call("restaurant_select_branch", {
      branchId: "branch-maadi",
      customerConfirmedSwitch: true,
    });
    assert.equal(switched.success, true);
    assert.equal(switched.cartCleared, true);
    assert.equal(h.context()?.branchId, "branch-maadi");
    assert.equal(h.context()?.cartId, null);
  });

  it("asks before moving to a changed dedicated branch", async () => {
    const h = harness({ ordering: dedicated("branch-nasr") });
    await h.call("restaurant_cart_add_item", { productId: "burger" });
    h.setOrdering(dedicated("branch-maadi"));

    const result = await h.call("restaurant_cart_add_item", { productId: "burger" });
    assert.equal(result.code, "restaurant_branch_change_requires_confirmation");
    assert.equal(h.context()?.branchId, "branch-nasr");
  });
});

describe("restaurant ordering tools: cart and language", () => {
  it("keeps the cart when the language changes between Arabic, English and German", async () => {
    const h = harness();
    await cartWithBurger(h);
    const before = structuredClone(h.carts.get(h.context()!.cartId!)!);
    const sessionKey = h.context()!.sessionKey;

    for (const language of ["ar", "en", "de"]) {
      const changed = await h.call("restaurant_set_language", { language });
      assert.equal(changed.success, true);
      assert.equal(changed.cartKept, true);
      await h.call("restaurant_browse_menu");
      assert.equal(h.calls.menuLanguages.at(-1), language);
      assert.equal(h.context()?.cartId, before.id);
      assert.deepEqual(h.carts.get(before.id)!.items, before.items);
    }
    await h.call("restaurant_cart_add_item", { productId: "koshari" });
    assert.equal(h.calls.cartCreate.length, 1);
    assert.equal(h.carts.get(before.id)!.items.length, 2);
    assert.equal(h.context()?.sessionKey, sessionKey);

    const unsupported = await h.call("restaurant_set_language", { language: "fr" });
    assert.equal(unsupported.code, "restaurant_language_unsupported");
    assert.equal(h.context()?.contentLanguage, "de");
  });

  it("creates the cart with the conversation channel and language", async () => {
    const h = harness({ channel: "instagram" });
    await h.call("restaurant_set_language", { language: "en" });
    await cartWithBurger(h);
    assert.equal(h.calls.cartCreate[0]!.sourceChannel, "instagram");
    assert.equal(h.calls.cartCreate[0]!.contentLanguage, "en");
    assert.equal(h.calls.cartCreate[0]!.sessionKey, h.context()!.sessionKey);
  });

  it("passes variants and add-ons through add, update and remove", async () => {
    const h = harness();
    await h.call("restaurant_select_branch", { branchId: "branch-nasr" });
    const detail = await h.call("restaurant_get_menu_item", { productId: "burger" });
    assert.equal(detail.item.requiresVariant, true);
    assert.equal(detail.item.variantGroups[0].options[0].id, "large");
    assert.equal(detail.item.addOnGroups[0].options[0].id, "cheese");

    const added = await cartWithBurger(h);
    const line = added.cart.lines[0];
    assert.equal(line.variantId, "large");
    assert.deepEqual(line.modifierIds, ["cheese"]);
    assert.equal(line.specialInstructions, "no onions");

    const updated = await h.call("restaurant_cart_update_item", { itemId: line.itemId, quantity: 3 });
    assert.equal(updated.cart.lines[0].quantity, 3);
    assert.equal(updated.cart.lines[0].variantId, "large");
    assert.deepEqual(updated.cart.lines[0].modifierIds, ["cheese"]);
    assert.equal(updated.cart.lines[0].specialInstructions, "no onions");

    const cleared = await h.call("restaurant_cart_update_item", {
      itemId: line.itemId,
      modifierIds: [],
      specialInstructions: "",
    });
    assert.equal(cleared.cart.lines[0].quantity, 3);
    assert.deepEqual(cleared.cart.lines[0].modifierIds, []);
    assert.equal(cleared.cart.lines[0].specialInstructions, null);

    await h.call("restaurant_cart_remove_item", { itemId: line.itemId });
    const summary = await h.call("restaurant_cart_summary");
    assert.equal(summary.cartEmpty, true);
  });

  it("reports an unavailable dish without claiming it was added", async () => {
    const h = harness({ unavailableProducts: ["burger"] });
    const result = await cartWithBurger(h);
    assert.equal(result.success, false);
    assert.equal(result.code, "item_unavailable_at_branch");
    assert.equal(result.cart, undefined);

    const missing = await h.call("restaurant_get_menu_item", { productId: "nope" });
    assert.equal(missing.code, "restaurant_item_unavailable");
  });

  it("requires a zone and address for delivery, and hides the fee until then", async () => {
    const h = harness();
    const added = await cartWithBurger(h);
    assert.equal(added.cart.deliveryFee, null);
    assert.equal(added.cart.totalIsFinal, false);

    const noZone = await h.call("restaurant_set_fulfillment", { method: "delivery" });
    assert.equal(noZone.code, "delivery_zone_required");
    assert.equal(noZone.deliveryZones[0].zoneId, "zone-1");

    const noAddress = await h.call("restaurant_set_fulfillment", {
      method: "delivery",
      deliveryZoneId: "zone-1",
    });
    assert.equal(noAddress.code, "restaurant_delivery_address_required");

    const set = await h.call("restaurant_set_fulfillment", {
      method: "delivery",
      deliveryZoneId: "zone-1",
      deliveryAddress: "12 Tahrir St",
      deliveryCity: "Cairo",
    });
    assert.deepEqual(set.cart.deliveryAddress, { line1: "12 Tahrir St", city: "Cairo" });
    assert.equal(set.cart.deliveryFee, 25);
    assert.equal(set.cart.totalIsFinal, true);
  });

  it("merges guest contact details across turns", async () => {
    const h = harness();
    await cartWithBurger(h);
    await h.call("restaurant_set_guest_contact", { name: "Mona" });
    const result = await h.call("restaurant_set_guest_contact", { phone: "01000000000" });
    assert.deepEqual(result.guestContact, { name: "Mona", phone: "01000000000", email: null });

    const empty = await h.call("restaurant_set_guest_contact", {});
    assert.equal(empty.code, "restaurant_contact_required");
  });
});

describe("restaurant ordering tools: confirmation", () => {
  async function readyCart(h: ReturnType<typeof harness>) {
    await cartWithBurger(h);
    await h.call("restaurant_set_fulfillment", { method: "pickup" });
  }

  it("will not confirm without an explicit yes", async () => {
    const h = harness();
    await readyCart(h);
    assert.throws(() => h.tools.restaurant_confirm_order!.validate({}));
    assert.throws(() => h.tools.restaurant_confirm_order!.validate({ customerConfirmed: "yes" }));
    const result = await h.call("restaurant_confirm_order", { customerConfirmed: false });
    assert.equal(result.code, "restaurant_confirmation_required");
    assert.equal(h.orders.size, 0);
  });

  it("confirms a cash on delivery order with server totals", async () => {
    const h = harness();
    await readyCart(h);
    const summary = await h.call("restaurant_cart_summary");
    assert.equal(summary.cart.lines[0].unitPrice, SERVER_UNIT_PRICE);
    assert.equal(summary.cart.total, SERVER_UNIT_PRICE * 2 + 7.77);

    const cartId = h.context()!.cartId!;
    const result = await h.call("restaurant_confirm_order", { customerConfirmed: true });
    assert.equal(result.success, true);
    assert.equal(result.alreadyPlaced, false);
    assert.equal(result.orderNumber, "R-0001");
    assert.equal(result.order.paymentMethod, "cash_on_delivery");
    assert.equal(result.order.paymentStatus, "cod_pending");
    assert.equal(result.order.total, summary.cart.total);
    assert.deepEqual(h.calls.idempotencyKeys, [`social:${CONVERSATION}:${cartId}`]);
    assert.equal(h.context()?.lastOrderId, result.orderId);
    assert.deepEqual(result.whatsappTemplate, { sent: true, messageId: "wamid-1" });
    assert.deepEqual(h.calls.templates, ["ar"]);
  });

  it("returns the same order when confirmed twice", async () => {
    const h = harness();
    await readyCart(h);
    const first = await h.call("restaurant_confirm_order", { customerConfirmed: true });
    const second = await h.call("restaurant_confirm_order", { customerConfirmed: true });
    assert.equal(second.success, true);
    assert.equal(second.alreadyPlaced, true);
    assert.equal(second.orderId, first.orderId);
    assert.equal(h.orders.size, 1);
    assert.equal(h.calls.idempotencyKeys[0], h.calls.idempotencyKeys[1]);
    assert.equal(h.calls.templates.length, 1);
  });

  it("starts a new cart after an order was placed", async () => {
    const h = harness();
    await readyCart(h);
    await h.call("restaurant_confirm_order", { customerConfirmed: true });
    const result = await h.call("restaurant_cart_add_item", { productId: "koshari" });
    assert.equal(result.success, true);
    assert.equal(result.previousCartExpired, false);
    assert.equal(h.calls.cartCreate.length, 2);
  });

  it("keeps the order successful when the template is not approved in that language", async () => {
    const h = harness({ templateApproved: false });
    await h.call("restaurant_set_language", { language: "de" });
    await readyCart(h);
    const result = await h.call("restaurant_confirm_order", { customerConfirmed: true });
    assert.equal(result.success, true);
    assert.deepEqual(result.whatsappTemplate, { sent: false, reason: "template_not_approved" });
    assert.deepEqual(h.calls.templates, ["de"]);
  });

  it("sends no WhatsApp template on Messenger", async () => {
    const h = harness({ channel: "messenger" });
    await readyCart(h);
    const result = await h.call("restaurant_confirm_order", { customerConfirmed: true });
    assert.equal(result.success, true);
    assert.equal(result.whatsappTemplate, undefined);
    assert.equal(h.calls.templates.length, 0);
  });

  it("keeps an online order unpaid and sends the payment link in the same conversation", async () => {
    const blocked = harness();
    await readyCart(blocked);
    const unavailable = await blocked.call("restaurant_confirm_order", {
      customerConfirmed: true,
      paymentMethod: "online",
    });
    assert.equal(unavailable.success, false);
    assert.equal(unavailable.code, "restaurant_payment_unavailable");
    assert.equal(blocked.orders.size, 0);

    const h = harness({ onlinePayments: true });
    await readyCart(h);
    const result = await h.call("restaurant_confirm_order", {
      customerConfirmed: true,
      paymentMethod: "online",
    });
    assert.equal(result.success, true);
    assert.equal(result.paymentMethod, "online");
    assert.equal(result.paymentStatus, "pending");
    assert.equal(result.order.paymentStatus, "pending");
    assert.equal(result.paymentLink, undefined);
    assert.equal(result.paymentLinkSent, true);
    assert.match(String(result.paymentInstruction), /not paid until/);
    assert.equal(result.whatsappTemplate, undefined);
    assert.deepEqual(h.calls.paymentLinks, [{
      conversationId: CONVERSATION,
      checkoutUrl: "https://pay.example/checkout/order-2",
    }]);
    assert.equal(h.calls.templates.length, 0);

    const failedLink = harness({ onlinePayments: true, paymentLinkFails: true });
    await readyCart(failedLink);
    const placed = await failedLink.call("restaurant_confirm_order", {
      customerConfirmed: true,
      paymentMethod: "online",
    });
    assert.equal(placed.success, true);
    assert.equal(placed.paymentStatus, "pending");
    assert.equal(placed.paymentLinkUnavailable, true);
    assert.equal(placed.paymentLink, undefined);
    assert.equal(failedLink.orders.size, 1);
  });
});

describe("restaurant ordering tools: handoff, validation and wiring", () => {
  it("keeps working while the conversation is handed to a human", async () => {
    const h = harness();
    for (const tool of Object.values(h.tools)) {
      assert.equal(tool.supports("transferred_to_human"), true);
    }
    const result = await h.call("restaurant_list_branches", {}, {
      conversationState: "transferred_to_human",
    });
    assert.equal(result.success, true);
  });

  it("validates arguments and treats null as omitted", () => {
    const { tools } = harness();
    const add = tools.restaurant_cart_add_item!;
    assert.throws(() => add.validate({}));
    assert.throws(() => add.validate({ productId: "  " }));
    assert.throws(() => add.validate({ productId: "burger", quantity: 0 }));
    assert.throws(() => add.validate({ productId: "burger", quantity: 1.5 }));
    assert.throws(() => add.validate({ productId: "burger", quantity: 100 }));
    assert.throws(() => add.validate({ productId: "burger", modifierIds: [1] }));
    add.validate({ productId: "burger", quantity: null, variantId: null });
  });

  it("registers all tools in the handler registry and LLM catalog", () => {
    const h = harness();
    assert.deepEqual(Object.keys(h.tools).sort(), [...RESTAURANT_ORDER_TOOL_KEYS].sort());
    const handlers = buildToolHandlers({ restaurantOrderPorts: h.ports });
    for (const key of RESTAURANT_ORDER_TOOL_KEYS) {
      assert.ok(handlers[key], key);
      const entry = TOOL_REGISTRY.find((row) => row.key === key);
      assert.equal(entry?.handlerSource, "restaurant_order_agent");
      assert.equal(entry?.llmDefinition?.function.name, key);
    }
  });
});

describe("restaurant ordering Supabase adapter", () => {
  function clientWith(respond: (name: string) => { data: unknown; error: unknown }) {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const client = {
      async rpc(name: string, args: Record<string, unknown>) {
        calls.push({ name, args });
        return respond(name);
      },
    } as unknown as SupabaseClient;
    return { calls, ports: createSupabaseRestaurantOrderToolPorts(client) };
  }

  it("creates a guest cart with the session key and source channel", async () => {
    const { calls, ports } = clientWith(() => ({
      data: { id: "cart-9", company_id: COMPANY },
      error: null,
    }));
    await ports.cartCreate({
      companyId: COMPANY,
      branchId: "branch-nasr",
      sourceChannel: "messenger",
      sessionKey: "key",
      contentLanguage: "de",
    });
    assert.deepEqual(calls, [
      {
        name: "restaurant_cart_create",
        args: {
          p_branch_id: "branch-nasr",
          p_source_channel: "messenger",
          p_session_key: "key",
          p_content_language: "de",
        },
      },
    ]);
  });

  it("detects Arabic, English and German from the latest customer text without dropping the cart", async () => {
    const { detectRestaurantContentLanguage } = await import("./restaurant-order-from-conversation.js");
    assert.equal(detectRestaurantContentLanguage(["عايز كشري"]), "ar");
    assert.equal(detectRestaurantContentLanguage(["I want a burger"]), "en");
    assert.equal(detectRestaurantContentLanguage(["Ich möchte eine Bestellung"]), "de");

    const h = harness();
    await cartWithBurger(h);
    const cartId = h.context()?.cartId;
    const detected = await h.call("restaurant_browse_menu", {}, { trustedConversationTexts: ["من فضلك القائمة"] });
    assert.equal(detected.success, true);
    assert.equal(h.context()?.contentLanguage, "ar");
    assert.equal(h.context()?.cartId, cartId);
    assert.equal(h.calls.menuLanguages.at(-1), "ar");
  });

  it("maps known database rejections to codes and rethrows the rest", async () => {
    const ref = { companyId: COMPANY, cartId: "cart-9", sessionKey: "key" };
    const known = clientWith(() => ({ data: null, error: { message: "payment_unavailable" } }));
    await assert.rejects(
      known.ports.confirmOrder({ ...ref, idempotencyKey: "social:a:b" }),
      (error) => error instanceof RestaurantOrderError && error.code === "payment_unavailable",
    );
    const missing = clientWith(() => ({ data: null, error: { message: "cart_not_found" } }));
    assert.equal(await missing.ports.cartGet(ref), null);
    const unknown = clientWith(() => ({ data: null, error: { message: "connection reset" } }));
    await assert.rejects(
      unknown.ports.cartPrice(ref),
      (error) => !(error instanceof RestaurantOrderError),
    );
  });
});
