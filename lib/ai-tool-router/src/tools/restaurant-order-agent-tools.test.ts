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
import { detectRestaurantContentLanguage } from "./restaurant-order-from-conversation.js";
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
      discountAmount: 0,
      taxMode: "exclusive",
      taxPercent: 14,
      taxAmount: 7.77,
      total: subtotal + deliveryFee + 7.77,
    };
  }

  function clearSummary(conversationId: string) {
    const current = contexts.get(conversationId);
    if (current) contexts.set(conversationId, { ...current, summaryFingerprint: null, summaryPaymentMethod: null });
  }

  function routeFake(conversationId: string, location: Record<string, unknown>, method: "pickup" | "delivery") {
    const latitude = Number(location.latitude);
    const longitude = Number(location.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      return { status: "NEEDS_PRECISE_LOCATION", covered: false, branchAssigned: false };
    }
    const covered = latitude > 30 && latitude < 30.1 && longitude > 31 && longitude < 31.4;
    if (!covered) {
      return { status: "OUT_OF_COVERAGE", covered: false, branchAssigned: false, deliveryFee: method === "pickup" ? 0 : undefined };
    }
    const current = contexts.get(conversationId);
    if (current) {
      const branchChanged = current.branchId !== "branch-nasr" || current.fulfillmentZoneId !== "zone-1";
      contexts.set(conversationId, {
        ...current,
        branchId: "branch-nasr",
        branchResolved: true,
        fulfillmentZoneId: "zone-1",
        lastLatitude: latitude,
        lastLongitude: longitude,
        summaryFingerprint: branchChanged ? null : current.summaryFingerprint,
        summaryPaymentMethod: branchChanged ? null : current.summaryPaymentMethod,
      });
      if (current.cartId) {
        const cart = carts.get(current.cartId);
        if (cart) {
          cart.branchId = "branch-nasr";
          if (method === "delivery") cart.deliveryZoneId = "zone-1";
        }
      }
    }
    return {
      status: "COVERED",
      covered: true,
      branchId: "branch-nasr",
      zoneId: "zone-1",
      zoneName: "Zone 1",
      deliveryFee: method === "pickup" ? 0 : 25,
      currency: "EGP",
      branchAssigned: true,
      customerChoosesBranch: false,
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
      if (branchChanged && !input.forceBranchChange && current?.branchResolved) {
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
        branchResolved: current?.branchResolved ?? false,
        fulfillmentZoneId: current?.fulfillmentZoneId ?? null,
        summaryFingerprint:
          branchChanged || (input.cartId != null && input.cartId !== current?.cartId)
            ? null
            : (current?.summaryFingerprint ?? null),
        summaryPaymentMethod:
          branchChanged || (input.cartId != null && input.cartId !== current?.cartId)
            ? null
            : (current?.summaryPaymentMethod ?? null),
        lastLatitude: current?.lastLatitude ?? null,
        lastLongitude: current?.lastLongitude ?? null,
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
            modifiers: [
              {
                id: "spice",
                name: "Spice",
                minSelect: 1,
                maxSelect: 1,
                options: [{ id: "mild", name: "Mild", price: 0 }],
              },
            ],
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
    clearSummary(CONVERSATION);
  },
    async cartUpdateItem(input) {
      const item = cartOf(input.cartId, input.sessionKey).items.find((row) => row.id === input.itemId);
      assert.ok(item);
      item.quantity = input.quantity;
      item.variantId = input.variantId;
      item.modifierIds = input.modifierIds;
      item.specialInstructions = input.specialInstructions;
      clearSummary(CONVERSATION);
    },
    async cartRemoveItem(input) {
      const cart = cartOf(input.cartId, input.sessionKey);
      cart.items = cart.items.filter((row) => row.id !== input.itemId);
      clearSummary(CONVERSATION);
    },
    async cartSetFulfillment(input) {
      const cart = cartOf(input.cartId, input.sessionKey);
      cart.fulfillmentMethod = input.method;
      cart.deliveryZoneId = input.deliveryZoneId;
      cart.deliveryAddress = input.deliveryAddress;
      clearSummary(CONVERSATION);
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
        cartId: cart.id,
        branchId: cart.branchId,
        status: "placed",
        paymentStatus: "cod_pending",
        paymentMethod: "cash",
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
              cartId: cart.id,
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
    async attachOrderCustomer({ orderId }) {
      const order = orders.get(orderId);
      if (!order) return { linked: false, customerId: null, reason: "order_not_found" };
      return { linked: true, customerId: "customer-1", created: true };
    },
    async routeDelivery({ conversationId, location }) {
      return routeFake(conversationId, location, "delivery");
    },
    async routePickup({ conversationId, location }) {
      return routeFake(conversationId, location, "pickup");
    },
    async presentOrderSummary({ conversationId, paymentMethod }) {
      const current = contexts.get(conversationId);
      const cart = current?.cartId ? carts.get(current.cartId) : null;
      if (!current?.branchResolved || !cart) throw new RestaurantOrderError("restaurant_branch_required");
      const fingerprint = JSON.stringify({
        branchId: cart.branchId,
        fulfillment: cart.fulfillmentMethod,
        address: cart.deliveryAddress,
        items: cart.items,
        paymentMethod,
        total: priced(cart).total,
      });
      contexts.set(conversationId, {
        ...current,
        summaryFingerprint: fingerprint,
        summaryPaymentMethod: paymentMethod,
      });
      const branch = BRANCHES.find((row) => row.id === cart.branchId);
      return {
        fingerprint,
        paymentMethod,
        branchResolved: true,
        branchId: cart.branchId,
        branchName: branch?.name ?? "",
      };
    },
    async assertOrderSummary({ conversationId, paymentMethod }) {
      const current = contexts.get(conversationId);
      const confirmedCart = current?.cartId ? carts.get(current.cartId) : null;
      const previous = current?.lastOrderId ? orders.get(current.lastOrderId) : null;
      if (previous && confirmedCart && previous.cartId === confirmedCart.id) {
        return { alreadyConfirmed: true, orderId: previous.id, cartId: confirmedCart.id };
      }
      const cart = current?.cartId ? carts.get(current.cartId) : null;
      if (!current?.summaryFingerprint) throw new RestaurantOrderError("restaurant_confirmation_required");
      if (!cart || current.summaryPaymentMethod !== paymentMethod) {
        throw new RestaurantOrderError("restaurant_summary_changed");
      }
      const fingerprint = JSON.stringify({
        branchId: cart.branchId,
        fulfillment: cart.fulfillmentMethod,
        address: cart.deliveryAddress,
        items: cart.items,
        paymentMethod,
        total: priced(cart).total,
      });
      if (fingerprint !== current.summaryFingerprint) {
        contexts.set(conversationId, { ...current, summaryFingerprint: null, summaryPaymentMethod: null });
        throw new RestaurantOrderError("restaurant_summary_changed");
      }
      return { alreadyConfirmed: false, fingerprint };
    },
    async readPaymentConfiguration() {
      return {
        cashEnabled: true,
        onlinePaymentEnabled: options.onlinePayments === true,
        merchantVerified: options.onlinePayments === true,
      };
    },
    async readCustomerProfile() {
      return { found: true, customerId: "customer-1", name: "Mona", phone: "01000000000", email: null };
    },
    async getOrderStatus({ orderId }) {
      const order = orderId ? orders.get(orderId) : [...orders.values()][0];
      if (!order) return { found: false };
      return { found: true, orderId: order.id, orderNumber: order.orderNumber, status: order.status, currency: order.currency, total: order.total };
    },
    async findCustomerOrders() {
      return [...orders.values()].map((order) => ({ orderId: order.id, orderNumber: order.orderNumber, status: order.status }));
    },
    async cancelOrder({ orderId, customerConfirmed }) {
      const order = orders.get(orderId);
      if (!order || !customerConfirmed) return { cancelled: false };
      order.status = "cancelled";
      return { cancelled: true, orderId, status: "cancelled" };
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
    assert.equal(result.customerChoosesBranch, false);
    assert.equal(h.context()?.branchId, "branch-maadi");
    assert.match(h.context()!.sessionKey, /^[0-9a-f]{64}$/);

    const other = await h.call("restaurant_select_branch", {
      branchId: "branch-nasr",
      customerConfirmedSwitch: true,
    });
    assert.equal(other.code, "restaurant_branch_selection_disabled");
    assert.equal(h.context()?.branchId, "branch-maadi");
  });

  it("does not ask the customer to choose a branch on a shared channel", async () => {
    const h = harness();
    const menu = await h.call("restaurant_browse_menu", { query: "كشري" });
    assert.equal(menu.success, true);
    assert.equal(menu.customerChoosesBranch, false);
    assert.deepEqual(
      menu.items.map((item: Result) => item.productId),
      ["koshari"],
    );
    const added = await h.call("restaurant_cart_add_item", { productId: "koshari", modifierIds: ["mild"] });
    assert.equal(added.success, true);
    assert.equal(h.calls.cartCreate.length, 1);
  });

  it("rejects customer branch selection", async () => {
    const h = harness();
    await cartWithBurger(h);
    const cartId = h.context()!.cartId;
    const listed = await h.call("restaurant_list_branches");
    assert.equal(listed.customerChoosesBranch, false);
    assert.deepEqual(listed.branches, []);
    const locked = await h.call("restaurant_select_branch", { branchId: "branch-maadi" });
    assert.equal(locked.code, "restaurant_branch_selection_disabled");
    assert.equal(h.context()?.cartId, cartId);
  });

  it("moves a dedicated channel to its configured branch without asking the customer", async () => {
    const h = harness({ ordering: dedicated("branch-nasr") });
    await h.call("restaurant_cart_add_item", {
      productId: "burger",
      variantId: "large",
    });
    h.setOrdering(dedicated("branch-maadi"));

    const result = await h.call("restaurant_cart_add_item", {
      productId: "burger",
      variantId: "large",
    });
    assert.equal(result.success, true);
    assert.equal(h.context()?.branchId, "branch-maadi");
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
    const missingModifier = await h.call("restaurant_cart_add_item", { productId: "koshari" });
    assert.equal(missingModifier.code, "modifier_selection_invalid");
    await h.call("restaurant_cart_add_item", { productId: "koshari", modifierIds: ["mild"] });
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

  it("requires a precise location for delivery and hides the fee until then", async () => {
    const h = harness();
    const added = await cartWithBurger(h);
    assert.equal(added.cart.deliveryFee, null);
    assert.equal(added.cart.totalIsFinal, false);

    const noPin = await h.call("restaurant_set_fulfillment", { method: "delivery" });
    assert.equal(noPin.code, "restaurant_precise_location_required");
    assert.equal(noPin.status, "NEEDS_PRECISE_LOCATION");

    const outside = await h.call("restaurant_set_fulfillment", {
      method: "delivery",
      deliveryLatitude: 29.9,
      deliveryLongitude: 31.2,
      deliveryAddress: "Outside",
    });
    assert.equal(outside.code, "restaurant_out_of_coverage");
    assert.equal(outside.branchAssigned, false);

    const set = await h.call("restaurant_set_fulfillment", {
      method: "delivery",
      deliveryLatitude: 30.05,
      deliveryLongitude: 31.23,
      deliveryAddress: "12 Tahrir St",
      deliveryCity: "Cairo",
    });
    assert.equal(set.success, true);
    assert.equal(set.customerChoosesBranch, false);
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
    await h.call("restaurant_set_fulfillment", {
      method: "pickup",
      deliveryLatitude: 30.05,
      deliveryLongitude: 31.23,
    });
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

  it("does not create an order before the summary is presented and confirmed", async () => {
    const h = harness({ onlinePayments: true });
    await readyCart(h);
    const summary = await h.call("restaurant_cart_summary");
    assert.equal(summary.cart.lines[0].unitPrice, SERVER_UNIT_PRICE);
    assert.equal(summary.cart.total, SERVER_UNIT_PRICE * 2 + 7.77);
    assert.equal(summary.cart.discountAmount, 0);

    const premature = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(premature.success, false);
    assert.equal(premature.code, "restaurant_summary_required");
    assert.equal(h.orders.size, 0);

    const presented = await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    assert.equal(presented.success, true);
    assert.equal(presented.askToConfirm, true);
    assert.equal(presented.orderCreated, false);
    assert.equal(presented.cashCollection, "cash_pending_collection");
    assert.equal(presented.branchId, "branch-nasr");
    assert.equal(presented.branchName, "Nasr City");
    assert.equal(presented.branchLabel, "Branch");
    assert.equal(presented.customerSummary, "Branch: Nasr City");
    assert.equal(h.orders.size, 0);

    const result = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(result.success, true);
    assert.equal(result.order.paymentStatus, "cod_pending");
    assert.equal(result.order.cashCollection, "cash_pending_collection");
    assert.equal(result.order.paid, false);
    assert.equal(result.order.deliveryFee, 0);
    assert.equal(h.orders.size, 1);
    assert.equal(h.calls.paymentLinks.length, 0);
    assert.equal(h.calls.templates.length, 0);

    const duplicate = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(duplicate.success, true);
    assert.equal(duplicate.duplicateConfirmation, true);
    assert.equal(h.orders.size, 1);
  });

  it("includes the resolved branch in Arabic, English, and German summaries", async () => {
    const cases = [
      { language: "en", label: "Branch", text: "I want a burger" },
      { language: "ar", label: "الفرع", text: "من فضلك برجر" },
      { language: "de", label: "Filiale", text: "Ich möchte bitte einen Burger" },
    ];
    for (const sample of cases) {
      const h = harness();
      await h.call("restaurant_set_language", { language: sample.language });
      await readyCart(h);
      const presented = await h.call(
        "restaurant_present_order_summary",
        { paymentMethod: "cash" },
        { trustedConversationTexts: [sample.text] },
      );
      assert.equal(presented.success, true);
      assert.equal(presented.branchName, "Nasr City");
      assert.equal(presented.branchLabel, sample.label);
      assert.equal(presented.customerSummary, `${sample.label}: Nasr City`);
      assert.equal(presented.customerChoosesBranch, false);
    }
  });

  it("requires a new summary before confirming a later cart in the same conversation", async () => {
    const h = harness();
    await readyCart(h);
    await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    const first = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(first.success, true);
    const firstOrderId = first.order.orderId;

    await h.call("restaurant_cart_add_item", { productId: "burger", quantity: 1, variantId: "large" });
    await h.call("restaurant_set_fulfillment", {
      method: "pickup",
      deliveryLatitude: 30.05,
      deliveryLongitude: 31.23,
    });
    const premature = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(premature.success, false);
    assert.equal(premature.code, "restaurant_summary_required");
    assert.equal(h.orders.size, 1);

    const presented = await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    assert.equal(presented.success, true);
    assert.equal(presented.branchName, "Nasr City");
    const second = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(second.success, true);
    assert.notEqual(second.order.orderId, firstOrderId);
    assert.equal(h.orders.size, 2);

    const retry = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(retry.duplicateConfirmation, true);
    assert.equal(retry.order.orderId, second.order.orderId);
    assert.equal(h.orders.size, 2);
  });

  it("requires a new confirmation after the cart changes", async () => {
    const h = harness();
    await readyCart(h);
    await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    const lineId = [...h.carts.values()][0]!.items[0]!.id;
    await h.call("restaurant_cart_update_item", { itemId: lineId, quantity: 3 });
    const changed = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(changed.success, false);
    assert.equal(changed.code, "restaurant_summary_required");
    assert.equal(h.orders.size, 0);
  });

  it("creates an unpaid online order and a payment link without marking it paid", async () => {
    const h = harness({ onlinePayments: true });
    await readyCart(h);
    await h.call("restaurant_present_order_summary", { paymentMethod: "online" });
    const created = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "online" });
    assert.equal(created.success, true);
    assert.equal(created.order.paymentStatus, "pending");
    assert.equal(created.order.paid, false);
    const link = await h.call("restaurant_create_payment_link", { orderId: created.order.orderId });
    assert.equal(link.success, true);
    assert.equal(link.paid, false);
    assert.match(String(link.checkoutUrl), /^https:\/\/pay\.example/);
    const sent = await h.call("restaurant_send_payment_link", { orderId: created.order.orderId });
    assert.equal(sent.sent, true);
    const status = await h.call("restaurant_read_payment_status", { orderId: created.order.orderId });
    assert.equal(status.paid, false);
    assert.equal(status.inferredFromCustomerMessage, false);
  });

  it("keeps a cash delivery order unpaid as cash on delivery", async () => {
    const h = harness();
    await cartWithBurger(h);
    await h.call("restaurant_set_fulfillment", {
      method: "delivery",
      deliveryLatitude: 30.05,
      deliveryLongitude: 31.23,
      deliveryAddress: "12 Tahrir St",
    });
    const presented = await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    assert.equal(presented.cashCollection, "cash_on_delivery");
    assert.equal(presented.cart.deliveryFee, 25);
    const created = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(created.order.cashCollection, "cash_on_delivery");
    assert.equal(created.order.paymentStatus, "cod_pending");
    assert.equal(created.order.paid, false);
    assert.equal(created.order.deliveryFee, 25);
  });

  it("offers cash when the merchant account is missing", async () => {
    const h = harness({ onlinePayments: false });
    await readyCart(h);
    const config = await h.call("restaurant_read_payment_configuration");
    assert.equal(config.onlinePaymentEnabled, false);
    assert.equal(config.cashEnabled, true);
    const online = await h.call("restaurant_present_order_summary", { paymentMethod: "online" });
    assert.equal(online.code, "restaurant_payment_unavailable");
    assert.equal(h.orders.size, 0);
  });
});

describe("restaurant ordering tools: pickup and delivery routing", () => {
  it("requires a precise location for pickup and does not charge a delivery fee", async () => {
    const h = harness();
    await cartWithBurger(h);
    const missing = await h.call("restaurant_set_fulfillment", { method: "pickup" });
    assert.equal(missing.code, "restaurant_precise_location_required");
    const outside = await h.call("restaurant_resolve_fulfillment_branch", {
      method: "pickup",
      latitude: 29.9,
      longitude: 31.2,
    });
    assert.equal(outside.code, "restaurant_pickup_out_of_coverage");
    const set = await h.call("restaurant_set_fulfillment", {
      method: "pickup",
      deliveryLatitude: 30.05,
      deliveryLongitude: 31.23,
    });
    assert.equal(set.success, true);
    assert.equal(set.customerChoosesBranch, false);
    assert.equal(set.cart.deliveryFee, 0);
    assert.equal(h.context()?.branchId, "branch-nasr");
    assert.equal(h.context()?.branchResolved, true);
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

describe("restaurant online order scenarios", () => {
  it("detects Arabic dialects, English and German from the latest customer message", () => {
    assert.equal(detectRestaurantContentLanguage(["عايز بيتزا من فضلك"]), "ar");
    assert.equal(detectRestaurantContentLanguage(["I want a pizza"]), "en");
    assert.equal(detectRestaurantContentLanguage(["Ich möchte eine Pizza bestellen"]), "de");
    assert.equal(detectRestaurantContentLanguage(["I want pizza", "عايز ألغي الطلب"]), "ar");
  });

  it("routes delivery from a precise location and keeps the cart across messages", async () => {
    const h = harness();
    const outside = await h.call("restaurant_check_delivery_coverage", { latitude: 29.9, longitude: 31.2 });
    assert.equal(outside.success, false);
    assert.equal(outside.code, "restaurant_out_of_coverage");
    const inside = await h.call("restaurant_collect_location", { latitude: 30.05, longitude: 31.23 });
    assert.equal(inside.success, true);
    assert.equal(inside.status, "COVERED");
    assert.equal(inside.deliveryFee, 25);
    assert.equal(inside.customerChoosesBranch, false);

    const missingSize = await h.call("restaurant_cart_add_item", { productId: "burger", quantity: 1 });
    assert.equal(missingSize.code, "variant_required");
    await h.call("restaurant_cart_add_item", { productId: "burger", quantity: 1, variantId: "large" });
    const summary = await h.call("restaurant_cart_summary");
    assert.equal(summary.cart.lines.length, 1);
    const retry = await h.call("restaurant_cart_summary");
    assert.equal(retry.cart.lines.length, 1);
    assert.equal(h.calls.cartCreate.length, 1);

    const search = await h.call("restaurant_search_menu", { query: "Burger" });
    assert.equal(search.items[0].productId, "burger");
    const availability = await h.call("restaurant_check_item_availability", { productId: "missing" });
    assert.equal(availability.available, false);
    const profile = await h.call("restaurant_read_customer_profile");
    assert.equal(profile.found, true);
    assert.equal(profile.name, "Mona");

    const addressOnly = await h.call("restaurant_collect_location", { address: "12 Tahrir" });
    assert.equal(addressOnly.code, "restaurant_precise_location_required");
  });
});
