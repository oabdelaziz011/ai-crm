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
import { buildRestaurantEmployeeBriefing, detectRestaurantContentLanguage } from "./restaurant-order-from-conversation.js";
import { collectRestaurantMenuReplyImages, customerRequestedRestaurantMenuImage } from "./restaurant-menu-images.js";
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
    address: "Nasr City",
    timezone: "Africa/Cairo",
    hours: {
      monday: { open: "09:00", close: "23:00", closed: false },
      tuesday: { open: "09:00", close: "23:00", closed: false },
      wednesday: { open: "09:00", close: "23:00", closed: false },
      thursday: { open: "09:00", close: "23:00", closed: false },
      friday: { open: "09:00", close: "23:00", closed: false },
      saturday: { open: "09:00", close: "23:00", closed: false },
      sunday: { open: "09:00", close: "23:00", closed: false },
    },
    cashEnabled: true,
    onlinePaymentEnabled: false,
    deliveryZones: [{ id: "zone-1", name: "Zone 1", fee: 25, coverageKind: "circle" }],
  },
  {
    id: "branch-maadi",
    name: "Maadi",
    pickupEnabled: true,
    deliveryEnabled: false,
    acceptingOrders: true,
    address: "Maadi",
    timezone: "Africa/Cairo",
    hours: {
      monday: { open: "10:00", close: "22:00", closed: false },
      tuesday: { open: "10:00", close: "22:00", closed: false },
      wednesday: { open: "10:00", close: "22:00", closed: false },
      thursday: { open: "10:00", close: "22:00", closed: false },
      friday: { open: "10:00", close: "22:00", closed: false },
      saturday: { open: "10:00", close: "22:00", closed: false },
      sunday: { open: "10:00", close: "22:00", closed: false },
    },
    cashEnabled: true,
    onlinePaymentEnabled: false,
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
  menuUnavailable?: boolean;
  branches?: RestaurantBranch[];
  now?: Date;
  menuImages?: Array<{ page: number; url: string; mimeType: string | null }> | null;
  menuItems?: Array<{ id: string; categoryId: string | null; name: string; sku?: string | null }>;
  geocode?: (address: string) => Promise<{ latitude: number; longitude: number; label: string } | null>;
  trustedCustomerId?: string | null;
  customerIdByConversation?: Record<string, string>;
  savedAddresses?: Array<Record<string, unknown>>;
  profileName?: string | null;
};

function createFakeServer(options: FakeOptions = {}) {
  const contexts = new Map<string, RestaurantOrderContext>();
  const carts = new Map<string, RestaurantCart>();
  const orders = new Map<string, RestaurantOrderSnapshot>();
  const ordersByKey = new Map<string, string>();
  const savedAddresses = [...(options.savedAddresses ?? [])];
  const cartCustomers = new Map<string, string>();
  const calls = {
    cartCreate: [] as Array<Parameters<RestaurantOrderToolPorts["cartCreate"]>[0]>,
    upsert: [] as Array<Parameters<RestaurantOrderToolPorts["upsertContext"]>[0]>,
    menuLanguages: [] as Array<RestaurantContentLanguage | null>,
    idempotencyKeys: [] as string[],
    templates: [] as string[],
    paymentLinks: [] as Array<{ conversationId: string; checkoutUrl: string }>,
  };
  const customers = new Map<string, {
    deliveryLat: number | null;
    deliveryLng: number | null;
    deliveryAddress: string | null;
    defaultAddress: { street: string; building: string; floor: string; apartment: string; landmark: string; latitude: number | null; longitude: number | null };
  }>();
  let ordering: RestaurantChannelOrdering | null =
    options.ordering === undefined
      ? { enabled: true, branchMode: "shared", dedicatedBranchId: null }
      : options.ordering;
  let branches = (options.branches ?? BRANCHES).map((branch) => ({
    ...branch,
    onlinePaymentEnabled: options.onlinePayments === true ? true : branch.onlinePaymentEnabled === true,
  }));
  let clock = options.now ?? new Date("2027-01-04T10:00:00.000Z");
  let sequence = 0;
  const nextId = (prefix: string) => `${prefix}-${++sequence}`;

  function cartOf(cartId: string, sessionKey: string): RestaurantCart {
    const cart = carts.get(cartId);
    if (!cart) throw new RestaurantOrderError("cart_not_found");
    assert.equal([...contexts.values()].some((context) => context.sessionKey === sessionKey), true);
    if (cart.status !== "open") throw new RestaurantOrderError(cart.status === "confirmed" ? "cart_not_open" : "cart_not_open");
    if (Date.parse(cart.expiresAt) <= Date.now()) throw new RestaurantOrderError("cart_expired");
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
      modifierPrices: item.modifierIds.map(() => 10),
      variantId: item.variantId,
      modifierIds: item.modifierIds,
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
    async loadConversationChannel({ conversationId }) {
      return {
        companyChannelId: "channel-1",
        sourceChannel: options.channel === undefined ? "whatsapp" : options.channel,
        trustedCustomerId: options.customerIdByConversation?.[conversationId] ?? options.trustedCustomerId ?? null,
      };
    },
    async getChannelOrdering() {
      return ordering;
    },
    async listAcceptingBranches() {
      return branches.filter((branch) => branch.acceptingOrders && (branch.pickupEnabled || branch.deliveryEnabled));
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
    now() {
      return clock;
    },
    async listPublishedMenuImages() {
      return options.menuImages === undefined ? [] : options.menuImages;
    },
    async browseMenu({ language, branchId }) {
      calls.menuLanguages.push(language);
      if (options.menuUnavailable) return null;
      return {
        companyName: "ValueOR Kitchen",
        defaultLanguage: "ar",
        currency: "EGP",
        branches: branchId ? branches.filter((branch) => branch.id === branchId) : branches,
        categories: [{ id: "cat-1", name: "Grill" }],
        items: options.menuItems
          ? options.menuItems.map((item) => ({
              id: item.id,
              categoryId: item.categoryId,
              name: item.name,
              sku: item.sku ?? null,
              description: null,
              price: 10,
              currency: "EGP",
              variants: [],
              modifiers: [],
            }))
          : [
          {
            id: "burger",
            categoryId: "cat-1",
            name: "Burger",
            sku: "5",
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
      const cart = cartOf(input.cartId, input.sessionKey);
      const sameModifiers = (left: string[], right: string[]) =>
        left.length === right.length && [...left].sort().every((id, index) => id === [...right].sort()[index]);
      const matches = cart.items.filter((row) =>
        row.productId === input.productId
        && row.variantId === input.variantId
        && (row.specialInstructions ?? null) === (input.specialInstructions ?? null)
        && sameModifiers(row.modifierIds ?? [], input.modifierIds ?? []),
      );
      if (matches.length > 0) {
        const merged = matches.reduce((sum, row) => sum + row.quantity, 0) + input.quantity;
        if (merged > 99) throw new RestaurantOrderError("invalid_quantity");
        matches[0]!.quantity = merged;
        const extraIds = new Set(matches.slice(1).map((row) => row.id));
        cart.items = cart.items.filter((row) => !extraIds.has(row.id));
        clearSummary(CONVERSATION);
        return;
      }
      cart.items.push({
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
    async cartSetDeliveryAddress(input) {
      cartOf(input.cartId, input.sessionKey).deliveryAddress = input.deliveryAddress;
    },
    async saveConversationDeliveryPoint(input) {
      const current = contexts.get(input.conversationId);
      if (!current || current.companyId !== input.companyId) throw new RestaurantOrderError("conversation_forbidden");
      contexts.set(input.conversationId, {
        ...current,
        lastLatitude: input.latitude,
        lastLongitude: input.longitude,
      });
    },
    async saveCustomerDeliveryCoordinates(input) {
      const customerId = options.customerIdByConversation?.[input.conversationId] ?? options.trustedCustomerId ?? null;
      if (!customerId) return { saved: false, customerId: null, addressBookUpdated: false };
      const current = customers.get(customerId) ?? {
        deliveryLat: null,
        deliveryLng: null,
        deliveryAddress: "12 Old Street",
        defaultAddress: {
          street: "Old Street",
          building: "9",
          floor: "1",
          apartment: "2",
          landmark: "Mosque",
          latitude: null,
          longitude: null,
        },
      };
      customers.set(customerId, {
        ...current,
        deliveryLat: input.latitude,
        deliveryLng: input.longitude,
      });
      if (input.addressId) {
        const row = savedAddresses.find((item) => item.addressId === input.addressId && (item.customerId == null || item.customerId === customerId));
        if (row) {
          row.latitude = input.latitude;
          row.longitude = input.longitude;
          return { saved: true, customerId, addressBookUpdated: true };
        }
        return { saved: true, customerId, addressBookUpdated: false };
      }
      return { saved: true, customerId, addressBookUpdated: false };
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
            return {
              checkoutUrl: "https://pay.example/checkout/order-2",
              paymentStatus: "pending",
              amount: 111.11,
              currency: "EGP",
            };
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
    async resolvePickupBranch({ conversationId, branchId }) {
      const branch = branches.find((row) => row.id === branchId && row.pickupEnabled && row.acceptingOrders);
      if (!branch) return { success: false, branchResolved: false };
      const current = contexts.get(conversationId);
      if (current) {
        const cart = current.cartId ? carts.get(current.cartId) : null;
        if (cart && cart.branchId !== branch.id) {
          cart.status = "abandoned";
          current.cartId = null;
        } else if (cart) {
          cart.branchId = branch.id;
          cart.fulfillmentMethod = "pickup";
          cart.deliveryZoneId = null;
        }
        contexts.set(conversationId, {
          ...current,
          branchId: branch.id,
          branchResolved: true,
          fulfillmentZoneId: null,
          cartId: current.cartId,
        });
      }
      return { success: true, branchResolved: true, branchId: branch.id, branchName: branch.name, zoneId: null };
    },
    async presentOrderSummary({ conversationId, paymentMethod }) {
      const current = contexts.get(conversationId);
      const cart = current?.cartId ? carts.get(current.cartId) : null;
      if (!current?.branchResolved || !cart) throw new RestaurantOrderError("restaurant_branch_required");
      if (cart.status !== "open") throw new RestaurantOrderError("cart_not_open");
      if (cart.branchId !== current.branchId) throw new RestaurantOrderError("restaurant_branch_required");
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
      if (cart && cart.status !== "open") throw new RestaurantOrderError("cart_not_open");
      if (cart && current?.branchId && cart.branchId !== current.branchId) {
        throw new RestaurantOrderError("restaurant_branch_required");
      }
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
      const branchId = contexts.get(CONVERSATION)?.branchId;
      const branch = branches.find((item) => item.id === branchId);
      return {
        cashEnabled: branch ? branch.cashEnabled === true : false,
        onlinePaymentEnabled: branch ? branch.onlinePaymentEnabled === true && options.onlinePayments === true : false,
        merchantVerified: options.onlinePayments === true,
      };
    },
    async readCustomerProfile({ conversationId }) {
      const customerId = options.customerIdByConversation?.[conversationId] ?? options.trustedCustomerId ?? null;
      if (!customerId) return { found: false };
      return {
        found: true,
        customerId,
        name: options.profileName === undefined ? "Mona" : options.profileName,
        phone: "01000000000",
        email: null,
        savedAddresses: savedAddresses.filter((row) => row.customerId == null || row.customerId === customerId),
      };
    },
    async listSavedAddresses({ conversationId }) {
      const customerId = options.customerIdByConversation?.[conversationId] ?? options.trustedCustomerId ?? null;
      if (!customerId) return [];
      return savedAddresses.filter((row) => row.customerId == null || row.customerId === customerId);
    },
    async saveSavedAddress({ address, makeDefault }) {
      const customerId = options.trustedCustomerId ?? "customer-1";
      const duplicate = savedAddresses.find((row) =>
        (row.customerId == null || row.customerId === customerId) &&
        row.street === address.street &&
        row.buildingNumber === address.buildingNumber &&
        row.floor === address.floor &&
        row.latitude === address.latitude &&
        row.longitude === address.longitude,
      );
      if (duplicate?.addressId) return { saved: true, addressId: String(duplicate.addressId) };
      const addressId = `address-${savedAddresses.length + 1}`;
      if (makeDefault) {
        for (const row of savedAddresses) row.isDefault = false;
      }
      savedAddresses.push({ ...address, addressId, isDefault: makeDefault, customerId: options.trustedCustomerId ?? "customer-1" });
      return { saved: true, addressId };
    },
    async updateSavedAddress({ addressId, address }) {
      const row = savedAddresses.find((item) => item.addressId === addressId);
      if (!row) return { saved: false };
      Object.assign(row, address);
      return { saved: true };
    },
    async setDefaultSavedAddress({ addressId }) {
      const row = savedAddresses.find((item) => item.addressId === addressId);
      if (!row) return { saved: false };
      for (const item of savedAddresses) item.isDefault = item.addressId === addressId;
      return { saved: true };
    },
    async linkCartCustomer({ cartId, customerId }) {
      if (!cartCustomers.has(cartId)) cartCustomers.set(cartId, customerId);
    },
    async getOrderStatus({ orderId }) {
      const order = orderId ? orders.get(orderId) : [...orders.values()][0];
      if (!order) return { found: false };
      return {
        found: true,
        orderId: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        paymentStatus: order.paymentStatus,
        paymentMethod: order.paymentMethod,
        currency: order.currency,
        total: order.total,
      };
    },
    async conversationOwnsOrder({ orderId }) {
      return orders.has(orderId);
    },
    async findCustomerOrders() {
      return [...orders.values()].map((order) => ({
        orderId: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        paymentStatus: order.paymentStatus,
        currency: order.currency,
        total: order.total,
        fulfillmentMethod: order.fulfillmentMethod,
        items: order.items.map((line) => ({
          productId: line.productId,
          name: line.productName,
          quantity: line.quantity,
          variantId: line.variantId ?? line.variantName,
          modifierIds: line.modifierIds ?? line.modifierNames,
        })),
      }));
    },
    async cancelOrder({ orderId, customerConfirmed }) {
      const order = orders.get(orderId);
      if (!order || !customerConfirmed) return { cancelled: false };
      order.status = "cancelled";
      return { cancelled: true, orderId, status: "cancelled" };
    },
    ...(options.geocode
      ? {
          async geocodeAddress({ address }: { address: string }) {
            return options.geocode!(address);
          },
        }
      : {}),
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
    context: (conversationId = CONVERSATION) => contexts.get(conversationId),
    customers,
    savedAddresses,
    cartCustomers,
    setOrdering(next: RestaurantChannelOrdering | null) {
      ordering = next;
    },
    setBranches(next: RestaurantBranch[]) {
      branches = next.map((branch) => ({ ...branch }));
    },
    setNow(next: Date) {
      clock = next;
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

  it("returns every matching published item instead of silently truncating the browse list", async () => {
    const h = harness({
      menuItems: Array.from({ length: 36 }, (_, index) => ({
        id: `item-${index + 1}`,
        categoryId: `cat-${(index % 8) + 1}`,
        name: `Dish ${index + 1}`,
      })),
    });
    h.ports.browseMenu = async () => ({
      companyName: "ValueOR Kitchen",
      defaultLanguage: "ar",
      currency: "EGP",
      branches: BRANCHES,
      categories: Array.from({ length: 8 }, (_, index) => ({ id: `cat-${index + 1}`, name: `Category ${index + 1}` })),
      items: Array.from({ length: 36 }, (_, index) => ({
        id: `item-${index + 1}`,
        categoryId: `cat-${(index % 8) + 1}`,
        name: `Dish ${index + 1}`,
        sku: null,
        description: `Description ${index + 1}`,
        price: 10 + index,
        currency: "EGP",
        imageUrls: [],
        available: index !== 35,
        variants: [],
        modifiers: [],
      })),
    });
    const result = await h.call("restaurant_browse_menu");
    assert.equal(result.success, true);
    assert.equal(result.truncated, false);
    assert.equal(result.complete, true);
    assert.equal(result.totalMatched, 36);
    assert.equal(result.returnedCount, 36);
    assert.equal(Array.isArray(result.items) ? result.items.length : 0, 36);
    assert.equal(Array.isArray(result.categories) ? result.categories.length : 0, 8);
    assert.equal(result.currency, "EGP");
    const names = (result.items as Array<{ name: string }>).map((item) => item.name);
    assert.deepEqual(names, Array.from({ length: 36 }, (_, index) => `Dish ${index + 1}`));
    assert.match(String(result.customerReply), /Dish 1/);
    assert.match(String(result.customerReply), /Dish 36/);
    assert.match(String(result.customerReply), /Description 1/);
    assert.match(String(result.customerReply), /EGP/);
    assert.match(String(result.customerReply), /غير متاح|Unavailable/);
  });

  it("pages a long published menu without losing items", async () => {
    const h = harness();
    h.ports.browseMenu = async () => ({
      companyName: "ValueOR Kitchen",
      defaultLanguage: "en",
      currency: "EGP",
      branches: BRANCHES,
      categories: Array.from({ length: 8 }, (_, index) => ({ id: `cat-${index + 1}`, name: `Category ${index + 1}` })),
      items: Array.from({ length: 36 }, (_, index) => ({
        id: `item-${index + 1}`,
        categoryId: `cat-${(index % 8) + 1}`,
        name: `Dish ${index + 1}`,
        sku: null,
        description: null,
        price: 20,
        currency: "EGP",
        imageUrls: [],
        available: true,
        variants: [],
        modifiers: [],
      })),
    });
    const collected: string[] = [];
    let offset = 0;
    for (let page = 0; page < 10; page += 1) {
      const result = await h.call("restaurant_browse_menu", { offset, limit: 10 });
      collected.push(...(result.items as Array<{ name: string }>).map((item) => item.name));
      if (result.nextOffset == null) break;
      offset = Number(result.nextOffset);
    }
    assert.deepEqual(collected, Array.from({ length: 36 }, (_, index) => `Dish ${index + 1}`));
  });

  it("treats a generic menu question as an unfiltered published browse", async () => {
    const h = harness({
      menuItems: Array.from({ length: 36 }, (_, index) => ({
        id: `item-${index + 1}`,
        categoryId: "cat-1",
        name: `Dish ${index + 1}`,
      })),
    });
    const result = await h.call("restaurant_browse_menu", { query: "ممكن أشوف المنيو؟" });
    assert.equal(result.totalMatched, 36);
    assert.equal((result.items as unknown[]).length, 36);
  });

  it("returns every published item in a category when the query is the category name", async () => {
    const h = harness();
    h.ports.browseMenu = async () => ({
      companyName: "ValueOR Kitchen",
      defaultLanguage: "ar",
      currency: "SAR",
      branches: BRANCHES,
      categories: [
        { id: "cat-burger", name: "البرجر" },
        { id: "cat-pizza", name: "البيتزا" },
      ],
      items: [
        {
          id: "validation-burger",
          categoryId: "cat-burger",
          name: "Validation Burger",
          sku: null,
          description: null,
          price: 50,
          currency: "SAR",
          imageUrls: [],
          available: true,
          variants: [],
          modifiers: [],
        },
        {
          id: "grill-burger",
          categoryId: "cat-burger",
          name: "تشكن جريل برجر",
          sku: null,
          description: null,
          price: 24,
          currency: "SAR",
          imageUrls: [],
          available: true,
          variants: [],
          modifiers: [],
        },
        {
          id: "pizza",
          categoryId: "cat-pizza",
          name: "بيتزا خضار",
          sku: null,
          description: null,
          price: 28,
          currency: "SAR",
          imageUrls: [],
          available: true,
          variants: [],
          modifiers: [],
        },
      ],
    });
    const result = await h.call("restaurant_browse_menu", { query: "برجر" });
    assert.equal(result.success, true);
    assert.equal(result.truncated, false);
    assert.equal(result.totalMatched, 2);
    assert.deepEqual(
      (result.items as Array<{ name: string; price: number }>).map((item) => [item.name, item.price]),
      [
        ["Validation Burger", 50],
        ["تشكن جريل برجر", 24],
      ],
    );
  });

  it("keeps an active offer on browse and item details without inventing one", async () => {
    const h = harness();
    h.ports.browseMenu = async () => ({
      companyName: "ValueOR Kitchen",
      defaultLanguage: "en",
      currency: "SAR",
      branches: BRANCHES,
      categories: [{ id: "cat-burger", name: "Burgers" }],
      items: [
        {
          id: "validation-burger",
          categoryId: "cat-burger",
          name: "Validation Burger",
          sku: null,
          description: null,
          price: 40,
          originalPrice: 50,
          offerEnabled: true,
          currency: "SAR",
          imageUrls: [],
          available: true,
          variants: [{ id: "size", name: "Size", required: true, minSelect: 1, maxSelect: 1, options: [{ id: "regular", name: "Regular", priceDelta: 0 }] }],
          modifiers: [{ id: "extras", name: "Extras", minSelect: 0, maxSelect: 1, options: [{ id: "cheese", name: "Cheese", price: 10 }] }],
        },
        {
          id: "grill-burger",
          categoryId: "cat-burger",
          name: "Grill Burger",
          sku: null,
          description: null,
          price: 24,
          originalPrice: null,
          offerEnabled: false,
          currency: "SAR",
          imageUrls: [],
          available: true,
          variants: [],
          modifiers: [],
        },
      ],
    });
    const browsed = await h.call("restaurant_browse_menu");
    assert.equal(browsed.success, true);
    const offered = (browsed.items as Array<{ name: string; price: number; originalPrice: number | null; offerEnabled: boolean }>)
      .find((item) => item.name === "Validation Burger");
    const regular = (browsed.items as Array<{ name: string; offerEnabled: boolean; originalPrice: number | null }>)
      .find((item) => item.name === "Grill Burger");
    assert.equal(offered?.price, 40);
    assert.equal(offered?.originalPrice, 50);
    assert.equal(offered?.offerEnabled, true);
    assert.match(String(browsed.customerReply), /Price: 40\.00 SAR/);
    assert.match(String(browsed.customerReply), /Was: 50\.00 SAR/);
    assert.equal(regular?.offerEnabled, false);
    assert.equal(regular?.originalPrice, null);
    assert.doesNotMatch(String(browsed.customerReply), /Grill Burger[^\n]*Offer/);

    const details = await h.call("restaurant_get_menu_item", { productId: "validation-burger" });
    const detail = details.item as { price?: number; originalPrice?: number | null; offerEnabled?: boolean };
    assert.equal(details.success, true);
    assert.equal(detail.price, 40);
    assert.equal(detail.originalPrice, 50);
    assert.equal(detail.offerEnabled, true);
    assert.match(String(details.customerReply), /Price: 40\.00 SAR/);
    assert.match(String(details.customerReply), /Was: 50\.00 SAR/);
    assert.match(String(details.customerReply), /Regular/);
    assert.match(String(details.customerReply), /Cheese/);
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
    const again = await h.call("restaurant_cart_add_item", { productId: "koshari", quantity: 2, modifierIds: ["mild"] });
    assert.equal(again.success, true);
    assert.equal(again.cart.lines.length, 1);
    assert.equal(again.cart.lines[0].quantity, 3);
  });

  it("rejects customer branch selection", async () => {
    const h = harness();
    await cartWithBurger(h);
    const cartId = h.context()!.cartId;
    const listed = await h.call("restaurant_list_branches");
    assert.equal(listed.customerChoosesBranch, true);
    assert.deepEqual(
      listed.branches.map((branch: Result) => branch.name),
      ["Nasr City", "Maadi"],
    );
    assert.equal(listed.branches[0].number, 1);
    assert.equal(listed.branches[1].address, "Maadi");
    assert.equal(listed.branches[0].hoursConfigured, true);
    assert.equal(listed.branches[0].openNow, true);
    assert.equal(JSON.stringify(listed.branches).includes("branch-"), false);
    const selected = await h.call("restaurant_select_branch", { branchName: "Maadi", customerConfirmedSwitch: true });
    assert.equal(selected.success, true);
    assert.equal(selected.branchName, "Maadi");
    assert.equal(h.context()?.branchId, "branch-maadi");
    assert.equal(h.context()?.branchResolved, true);
    assert.equal(selected.cart.lines.length, 1);
    assert.equal(h.context()?.cartId === cartId, false);
    assert.equal(h.carts.get(h.context()!.cartId!)?.branchId, "branch-maadi");
    assert.equal(h.context()?.fulfillmentZoneId, null);
    assert.equal(h.carts.get(h.context()!.cartId!)?.deliveryZoneId ?? null, null);
    assert.equal(h.carts.get(cartId!)?.status, "abandoned");
    await h.call("restaurant_set_guest_contact", { name: "Mona", phone: "01000000000" });
    const presented = await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    assert.equal(presented.success, true);
    const confirmed = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(confirmed.success, true);
    assert.equal(h.orders.size, 1);
    const again = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(again.duplicateConfirmation, true);
    assert.equal(h.orders.size, 1);
    assert.equal([...h.carts.values()].filter((cart) => cart.status === "open").length, 0);
  });

  it("does not confirm the previous cart after a pickup branch change", async () => {
    const h = harness();
    await cartWithBurger(h);
    const previousCartId = h.context()!.cartId;
    const selected = await h.call("restaurant_select_branch", { branchName: "Maadi", customerConfirmedSwitch: true });
    assert.equal(selected.success, true);
    assert.equal(h.carts.get(previousCartId!)?.status, "abandoned");
    assert.notEqual(h.context()?.cartId, previousCartId);
    assert.equal(h.context()?.fulfillmentZoneId, null);
    h.context()!.cartId = previousCartId;
    h.context()!.summaryFingerprint = "stale";
    h.context()!.summaryPaymentMethod = "cash";
    const confirmed = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(confirmed.success, false);
    assert.equal(confirmed.code, "cart_not_open");
    assert.equal(h.orders.size, 0);
    assert.equal([...h.carts.values()].filter((cart) => cart.status === "open").length, 1);
    assert.equal(h.carts.get(previousCartId!)?.status, "abandoned");
  });

  it("tells the customer when no eligible pickup branch exists", async () => {
    const h = harness({
      branches: BRANCHES.map((branch) => ({ ...branch, pickupEnabled: false })),
    });
    await cartWithBurger(h);
    const listed = await h.call("restaurant_list_branches");
    assert.equal(listed.success, false);
    assert.equal(listed.code, "restaurant_pickup_unavailable");
    const pickup = await h.call("restaurant_set_fulfillment", { method: "pickup" });
    assert.equal(pickup.success, false);
    assert.equal(pickup.code, "restaurant_pickup_unavailable");
    assert.equal(pickup.cartKept, true);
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

  it("keeps an explicit menu language for the rest of the same customer message", async () => {
    const h = harness();
    await cartWithBurger(h);
    const englishTurn = { trustedConversationTexts: ["Please show the menu in German"] };
    const changed = await h.call("restaurant_set_language", { language: "de" }, englishTurn);
    assert.equal(changed.success, true);
    const browsed = await h.call("restaurant_browse_menu", {}, englishTurn);
    assert.equal(browsed.success, true);
    assert.equal(browsed.contentLanguage, "de");
    assert.equal(h.context()?.contentLanguage, "de");
    assert.equal(h.calls.menuLanguages.at(-1), "de");

    const nextTurn = await h.call(
      "restaurant_browse_menu",
      {},
      { trustedConversationTexts: ["Please show the menu in German", "من فضلك القائمة"] },
    );
    assert.equal(nextTurn.success, true);
    assert.equal(h.context()?.contentLanguage, "ar");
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
    assert.equal(outside.cartKept, true);
    assert.deepEqual(outside.allowedAreas, ["Zone 1"]);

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
    assert.deepEqual(set.cart.lines[0].addOnDetails, [{ name: "cheese", price: 10 }]);
  });

  it("does not infer delivery coverage from a typed address or a geocoded guess", async () => {
    const h = harness({
      geocode: async () => ({ latitude: 30.05, longitude: 31.23, label: "Nasr" }),
    });
    await cartWithBurger(h);
    const typedOnly = await h.call("restaurant_set_fulfillment", {
      method: "delivery",
      deliveryAddress: "12 Abbas El Akkad Street Nasr City building 4 floor 2",
    });
    assert.equal(typedOnly.success, false);
    assert.equal(typedOnly.code, "restaurant_precise_location_required");
    assert.equal(h.context()?.lastLatitude ?? null, null);

    const unverified = harness({
      branches: BRANCHES.map((branch) =>
        branch.id === "branch-nasr"
          ? { ...branch, deliveryZones: [...branch.deliveryZones, { id: "zone-downtown", name: "Downtown", fee: 12, coverageKind: null }] }
          : branch,
      ),
    });
    await cartWithBurger(unverified);
    const blocked = await unverified.call("restaurant_set_fulfillment", {
      method: "delivery",
      deliveryLatitude: 29.9,
      deliveryLongitude: 31.2,
      deliveryAddress: "12 Some Street Giza building 4 floor 2",
    });
    assert.equal(blocked.code, "restaurant_out_of_coverage");
    assert.equal(blocked.cartKept, true);
    assert.deepEqual(blocked.allowedAreas, ["Zone 1"]);
  });

  it("reports an expired cart without restoring its items", async () => {
    const h = harness();
    await cartWithBurger(h);
    const cartId = h.context()?.cartId;
    assert.ok(cartId);
    const cart = h.carts.get(cartId!);
    assert.ok(cart);
    cart!.expiresAt = new Date(Date.now() - 60_000).toISOString();
    const summary = await h.call("restaurant_cart_summary");
    assert.equal(summary.cartEmpty, true);
    assert.equal(summary.cartExpired, true);
    assert.match(String(summary.customerReply), /expired|انتهت/);
    const update = await h.call("restaurant_cart_update_item", { itemId: "missing", quantity: 1 });
    assert.equal(update.success, false);
    assert.equal(update.code, "cart_expired");
    const presented = await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    assert.equal(presented.success, false);
    assert.equal(presented.code, "cart_expired");
    const confirm = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(confirm.success, false);
    assert.equal(confirm.code, "cart_expired");
    assert.equal(h.orders.size, 0);
    const restarted = await h.call("restaurant_cart_add_item", {
      productId: "burger",
      quantity: 1,
      variantId: "large",
    });
    assert.equal(restarted.success, true);
    assert.equal(restarted.previousCartExpired, true);
    assert.match(String(restarted.customerReply), /expired|انتهت/);
    assert.equal(restarted.cart.lines.length, 1);
  });

  it("requires a selected pickup branch before confirmation", async () => {
    const h = harness();
    await cartWithBurger(h);
    const presented = await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    assert.equal(presented.success, false);
    assert.equal(h.context()?.branchResolved, false);
    assert.equal(h.orders.size, 0);
  });

  it("keeps the cart when the chosen pickup branch is unavailable", async () => {
    const h = harness();
    await cartWithBurger(h);
    const rejected = await h.call("restaurant_select_branch", { branchName: "Unknown Branch" });
    assert.equal(rejected.success, false);
    assert.equal(rejected.cartKept, true);
    const summary = await h.call("restaurant_cart_summary");
    assert.equal(summary.cart.lines.length, 1);
  });

  it("merges guest contact details across turns", async () => {
    const h = harness();
    await cartWithBurger(h);
    await h.call("restaurant_set_guest_contact", { name: "Mona" });
    const result = await h.call("restaurant_set_guest_contact", { phone: "01000000000" });
    assert.deepEqual(result.guestContact, { name: "Mona", phone: "01000000000", email: null });
    const addressed = await h.call("restaurant_set_guest_contact", { deliveryAddress: "16 شارع الامام، عمارة 3، الدور 2" });
    assert.equal(addressed.deliveryAddress, "16 شارع الامام، عمارة 3، الدور 2");
    assert.deepEqual(addressed.guestContact, { name: "Mona", phone: "01000000000", email: null });
    const stored = await h.call("restaurant_cart_summary");
    assert.equal((stored.cart.deliveryAddress as { line1?: string } | null)?.line1, "16 شارع الامام، عمارة 3، الدور 2");
    const rejectedName = await h.call("restaurant_set_guest_contact", { name: "عايز اعمل اوردر" });
    assert.equal(rejectedName.guestContact.name, "Mona");

    const empty = await h.call("restaurant_set_guest_contact", {});
    assert.equal(empty.code, "restaurant_contact_required");
  });
});

describe("restaurant ordering tools: confirmation", () => {
  async function readyCart(h: ReturnType<typeof harness>) {
    await cartWithBurger(h);
    await h.call("restaurant_select_branch", { branchNumber: 1 });
    await h.call("restaurant_set_fulfillment", { method: "pickup" });
    await h.call("restaurant_set_guest_contact", { name: "Mona", phone: "01000000000" });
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
      assert.equal(presented.customerChoosesBranch, true);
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
    await h.call("restaurant_select_branch", { branchNumber: 1 });
    await h.call("restaurant_set_fulfillment", { method: "pickup" });
    await h.call("restaurant_set_guest_contact", { name: "Mona", phone: "01000000000" });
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

  it("does not create an order when the latest customer message is not an explicit confirmation", async () => {
    const h = harness();
    await readyCart(h);
    await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    const refused = await h.call(
      "restaurant_confirm_order",
      { customerConfirmed: true, paymentMethod: "cash" },
      { trustedConversationTexts: ["كاش"] },
    );
    assert.equal(refused.success, false);
    assert.equal(refused.code, "restaurant_confirmation_required");
    assert.equal(h.orders.size, 0);

    const ambiguous = await h.call(
      "restaurant_confirm_order",
      { customerConfirmed: true, paymentMethod: "cash" },
      { trustedConversationTexts: ["تمام"] },
    );
    assert.equal(ambiguous.success, false);
    assert.equal(h.orders.size, 0);

    const negative = await h.call(
      "restaurant_confirm_order",
      { customerConfirmed: true, paymentMethod: "cash" },
      { trustedConversationTexts: ["لا"] },
    );
    assert.equal(negative.success, false);
    assert.equal(h.orders.size, 0);

    const arabic = await h.call(
      "restaurant_confirm_order",
      { customerConfirmed: true, paymentMethod: "cash" },
      { trustedConversationTexts: ["أيوه"] },
    );
    assert.equal(arabic.success, true);
    assert.equal(h.orders.size, 1);
    const retry = await h.call(
      "restaurant_confirm_order",
      { customerConfirmed: true, paymentMethod: "cash" },
      { trustedConversationTexts: ["أيوه"] },
    );
    assert.equal(retry.duplicateConfirmation, true);
    assert.equal(h.orders.size, 1);
  });

  it("accepts an explicit English confirmation and rejects confirmation after the cart changes", async () => {
    const h = harness();
    await readyCart(h);
    await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    const lineId = [...h.carts.values()][0]!.items[0]!.id;
    await h.call("restaurant_cart_update_item", { itemId: lineId, quantity: 3 });
    const changed = await h.call(
      "restaurant_confirm_order",
      { customerConfirmed: true, paymentMethod: "cash" },
      { trustedConversationTexts: ["Yes"] },
    );
    assert.equal(changed.success, false);
    assert.equal(h.orders.size, 0);
    await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    const created = await h.call(
      "restaurant_confirm_order",
      { customerConfirmed: true, paymentMethod: "cash" },
      { trustedConversationTexts: ["Confirm"] },
    );
    assert.equal(created.success, true);
    assert.equal(h.orders.size, 1);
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
    assert.equal(created.paymentLinkCreated, true);
    assert.equal(created.paymentLinkSent, true);
    assert.equal(created.paid, false);
    assert.match(String(created.checkoutUrl), /^https:\/\/pay\.example/);
    const link = await h.call("restaurant_create_payment_link", { orderId: created.order.orderId });
    assert.equal(link.success, true);
    assert.equal(link.paid, false);
    assert.match(String(link.checkoutUrl), /^https:\/\/pay\.example/);
    const sent = await h.call("restaurant_send_payment_link", { orderId: created.order.orderId });
    assert.equal(sent.sent, true);
    const status = await h.call("restaurant_read_payment_status", { orderId: created.order.orderId });
    assert.equal(status.paid, false);
    assert.equal(status.inferredFromCustomerMessage, false);
    const again = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "online" });
    assert.equal(again.duplicateConfirmation, true);
    assert.equal(h.orders.size, 1);
    assert.equal(again.paid, false);
  });

  it("refuses a payment link for an order from another conversation", async () => {
    const h = harness({ onlinePayments: true });
    await readyCart(h);
    await h.call("restaurant_present_order_summary", { paymentMethod: "online" });
    const created = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "online" });
    h.ports.conversationOwnsOrder = async () => false;
    const foreign = await h.call("restaurant_create_payment_link", { orderId: created.order.orderId });
    assert.equal(foreign.success, false);
    assert.equal(foreign.code, "order_not_found");
    const status = await h.call("restaurant_read_payment_status", { orderId: created.order.orderId });
    assert.equal(status.success, false);
    assert.equal(status.code, "order_not_found");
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
    await h.call("restaurant_set_guest_contact", { name: "Mona", phone: "01000000000" });
    const unconfirmed = await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    assert.equal(unconfirmed.code, "restaurant_location_confirmation_required");
    const confirmedLocation = await h.call("restaurant_collect_location", { confirmLocation: true });
    assert.equal(confirmedLocation.locationConfirmed, true);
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
  it("requires an explicit pickup branch and does not charge a delivery fee", async () => {
    const h = harness();
    await cartWithBurger(h);
    const missing = await h.call("restaurant_set_fulfillment", { method: "pickup" });
    assert.equal(missing.code, "restaurant_pickup_branch_required");
    assert.equal(missing.cartKept, true);
    const chosen = await h.call("restaurant_select_branch", { branchNumber: 1 });
    assert.equal(chosen.success, true);
    const pickup = await h.call("restaurant_set_fulfillment", { method: "pickup" });
    assert.equal(pickup.success, true);
    assert.equal(pickup.cart.deliveryFee, 0);
    assert.equal(pickup.cart.deliveryZoneId ?? null, null);
    const cartId = h.context()?.cartId;
    assert.ok(cartId);
    assert.equal(h.carts.get(cartId!)?.branchId, "branch-nasr");
    const outside = await h.call("restaurant_resolve_fulfillment_branch", {
      method: "pickup",
      latitude: 29.9,
      longitude: 31.2,
    });
    assert.equal(outside.code, "restaurant_pickup_branch_required");
    const set = await h.call("restaurant_set_fulfillment", {
      method: "pickup",
      deliveryLatitude: 30.05,
      deliveryLongitude: 31.23,
    });
    assert.equal(set.success, true);
    assert.equal(set.customerChoosesBranch, true);
    assert.equal(set.cart.deliveryFee, 0);
    assert.equal(h.context()?.branchId, "branch-nasr");
    assert.equal(h.context()?.branchResolved, true);
    assert.equal(h.context()?.fulfillmentZoneId, null);
  });

  it("does not claim coverage when routing returns no zone assignment", async () => {
    const h = harness();
    await cartWithBurger(h);
    h.ports.routeDelivery = async () => ({
      status: "COVERED",
      covered: true,
      branchAssigned: true,
      branchId: "branch-nasr",
    });
    const missingZone = await h.call("restaurant_set_fulfillment", {
      method: "delivery",
      deliveryLatitude: 30.05,
      deliveryLongitude: 31.23,
      deliveryAddress: "Unassigned zone",
    });
    assert.equal(missingZone.success, false);
    assert.equal(missingZone.code, "restaurant_out_of_coverage");
    assert.equal(missingZone.branchAssigned, false);

    h.ports.routePickup = async () => ({
      status: "COVERED",
      covered: true,
      branchAssigned: false,
      zoneId: "zone-1",
    });
    const unresolved = await h.call("restaurant_set_fulfillment", {
      method: "pickup",
      deliveryLatitude: 30.05,
      deliveryLongitude: 31.23,
    });
    assert.equal(unresolved.success, false);
    assert.equal(unresolved.code, "restaurant_pickup_branch_required");
    assert.equal(h.context()?.fulfillmentZoneId ?? null, null);
    assert.notEqual(h.context()?.branchResolved, true);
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
    const closed = clientWith(() => ({ data: null, error: { message: "restaurant_closed" } }));
    await assert.rejects(
      closed.ports.confirmOrder({ ...ref, idempotencyKey: "social:a:b" }),
      (error) => error instanceof RestaurantOrderError && error.code === "restaurant_closed",
    );
  });

  it("keeps the stored item currency when the menu header uses the branch currency", async () => {
    const query = {
      select() { return query; },
      eq() { return query; },
      is() { return query; },
      in() { return query; },
      limit() { return query; },
      maybeSingle: async () => ({ data: null, error: null }),
      then(resolve: (value: { data: unknown; error: null }) => unknown) {
        return Promise.resolve({ data: [], error: null }).then(resolve);
      },
    };
    const client = {
      async rpc(name: string) {
        if (name !== "restaurant_social_menu") return { data: null, error: null };
        return {
          data: {
            companyName: "ValueOR Kitchen",
            defaultLanguage: "ar",
            currency: "EGP",
            branches: [],
            categories: [],
            items: [{
              id: "validation-burger",
              name: "Validation Burger",
              price: 50,
              currency: "SAR",
              variants: [{ id: "size", name: "Size", options: [{ id: "large", name: "Large", priceDelta: 15 }] }],
              modifiers: [{ id: "extras", name: "Extras", options: [{ id: "cheese", name: "Cheese", price: 10 }] }],
            }],
          },
          error: null,
        };
      },
      from() {
        return query;
      },
    } as unknown as SupabaseClient;
    const menu = await createSupabaseRestaurantOrderToolPorts(client).browseMenu({
      companyId: COMPANY,
      branchId: "branch-nasr",
      language: "ar",
    });
    assert.equal(menu?.currency, "EGP");
    assert.equal(menu?.items[0]?.currency, "SAR");
    assert.equal(menu?.items[0]?.price, 50);
    assert.equal(menu?.items[0]?.variants[0]?.options[0]?.priceDelta, 15);
    assert.equal(menu?.items[0]?.modifiers[0]?.options[0]?.price, 10);
  });
});

describe("restaurant online order scenarios", () => {
  it("detects Arabic dialects, English and German from the latest customer message", () => {
    assert.equal(detectRestaurantContentLanguage(["عايز بيتزا من فضلك"]), "ar");
    assert.equal(detectRestaurantContentLanguage(["I want a pizza"]), "en");
    assert.equal(detectRestaurantContentLanguage(["Ich möchte eine Pizza bestellen"]), "de");
    assert.equal(detectRestaurantContentLanguage(["I want pizza", "عايز ألغي الطلب"]), "ar");
    assert.equal(detectRestaurantContentLanguage(["ممكن المنيو", "Validation burger"]), "ar");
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
    assert.equal(inside.locationSaved, true);
    assert.equal(h.context()?.lastLatitude, 30.05);
    assert.equal(h.context()?.lastLongitude, 31.23);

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
    const known = harness({ trustedCustomerId: "customer-a" });
    const profile = await known.call("restaurant_read_customer_profile");
    assert.equal(profile.found, true);
    assert.equal(profile.name, "Mona");
    const anonymous = await h.call("restaurant_read_customer_profile");
    assert.equal(anonymous.found, false);

    const addressOnly = await h.call("restaurant_collect_location", { address: "12 Tahrir" });
    assert.equal(addressOnly.code, "restaurant_precise_location_required");
  });
});

describe("restaurant delivery location persistence", () => {
  it("saves numeric coordinates on the conversation, open cart, and CRM customer", async () => {
    const h = harness({ trustedCustomerId: "customer-a" });
    await cartWithBurger(h);
    await h.call("restaurant_set_guest_contact", {
      name: "Mona",
      phone: "01000000000",
      deliveryAddress: "16 شارع الامام، عمارة 3، الدور 2",
    });
    const saved = await h.call("restaurant_collect_location", {
      latitude: 30.037214279174805,
      longitude: 31.346052169799805,
    });
    assert.equal(saved.success, true);
    assert.equal(saved.locationSaved, true);
    assert.equal(saved.cartSaved, true);
    assert.equal(saved.customerSaved, true);
    assert.equal(h.context()?.lastLatitude, 30.037214279174805);
    assert.equal(h.context()?.lastLongitude, 31.346052169799805);
    const cart = h.carts.get(h.context()!.cartId!)!;
    assert.equal(cart.deliveryAddress?.latitude, 30.037214279174805);
    assert.equal(cart.deliveryAddress?.longitude, 31.346052169799805);
    assert.equal(cart.deliveryAddress?.line1, "16 شارع الامام، عمارة 3، الدور 2");
    assert.equal(h.customers.get("customer-a")?.deliveryLat, 30.037214279174805);
    assert.equal(h.customers.get("customer-a")?.defaultAddress.street, "Old Street");
    assert.equal(h.customers.get("customer-a")?.defaultAddress.building, "9");
    assert.equal(h.customers.get("customer-a")?.defaultAddress.latitude, null);
    assert.equal(saved.locationReceived, true);
    assert.equal(saved.locationConfirmed, false);
  });

  it("keeps a location sent before the written address and after the name and phone", async () => {
    const h = harness({ trustedCustomerId: "customer-a" });
    await cartWithBurger(h);
    const beforeAddress = await h.call("restaurant_collect_location", {
      latitude: 30.05,
      longitude: 31.23,
    });
    assert.equal(beforeAddress.locationSaved, true);
    await h.call("restaurant_set_guest_contact", {
      name: "Mona",
      phone: "01000000000",
      deliveryAddress: "12 Tahrir، عمارة 4، الدور 2",
    });
    const cart = h.carts.get(h.context()!.cartId!)!;
    assert.equal(cart.deliveryAddress?.line1, "12 Tahrir، عمارة 4، الدور 2");
    assert.equal(cart.deliveryAddress?.latitude, 30.05);
    assert.equal(cart.deliveryAddress?.longitude, 31.23);
  });

  it("does not treat a phone number, quantity, or typed address as coordinates", async () => {
    const h = harness();
    await cartWithBurger(h);
    const phone = await h.call("restaurant_collect_location", {}, {
      trustedConversationTexts: ["201011404109"],
    });
    assert.equal(phone.code, "restaurant_precise_location_required");
    const quantity = await h.call("restaurant_collect_location", {}, {
      trustedConversationTexts: ["2"],
    });
    assert.equal(quantity.code, "restaurant_precise_location_required");
    const address = await h.call("restaurant_collect_location", { address: "16 شارع النصر مدينة نصر" });
    assert.equal(address.code, "restaurant_precise_location_required");
    const invalid = await h.call("restaurant_collect_location", { latitude: 120, longitude: 31.2 });
    assert.equal(invalid.code, "restaurant_precise_location_required");
    assert.equal(h.context()?.lastLatitude ?? null, null);
  });

  it("does not attach a location to an expired cart", async () => {
    const h = harness({ trustedCustomerId: "customer-a" });
    await cartWithBurger(h);
    const cartId = h.context()!.cartId!;
    h.carts.get(cartId)!.expiresAt = new Date(Date.now() - 60_000).toISOString();
    const expired = await h.call("restaurant_collect_location", { latitude: 30.05, longitude: 31.23 });
    assert.equal(expired.success, false);
    assert.equal(expired.code, "cart_expired");
    assert.equal(expired.locationSaved, false);
    assert.equal(h.carts.get(cartId)!.deliveryAddress, null);
    assert.equal(h.context()?.lastLatitude ?? null, null);
    assert.equal(h.customers.get("customer-a")?.deliveryLat ?? null, null);
  });

  it("does not leak a shared location into another conversation or customer", async () => {
    const h = harness({
      customerIdByConversation: {
        "conversation-1": "customer-a",
        "conversation-2": "customer-b",
      },
    });
    await cartWithBurger(h);
    const other = await h.call("restaurant_cart_add_item", {
      productId: "burger",
      quantity: 1,
      variantId: "large",
    }, { conversationId: "conversation-2" });
    assert.equal(other.success, true);
    const saved = await h.call("restaurant_collect_location", { latitude: 30.05, longitude: 31.23 });
    assert.equal(saved.locationSaved, true);
    assert.equal(h.context("conversation-1")?.lastLatitude, 30.05);
    assert.equal(h.context("conversation-2")?.lastLatitude ?? null, null);
    assert.equal(h.customers.get("customer-a")?.deliveryLat, 30.05);
    assert.equal(h.customers.get("customer-b")?.deliveryLat ?? null, null);
    const otherCartId = h.context("conversation-2")!.cartId!;
    assert.equal(h.carts.get(otherCartId)!.deliveryAddress, null);
  });

  it("routes coverage from the saved coordinates and keeps an outside pin saved", async () => {
    const h = harness({ trustedCustomerId: "customer-a" });
    await cartWithBurger(h);
    const outside = await h.call("restaurant_collect_location", { latitude: 29.9, longitude: 31.2 });
    assert.equal(outside.success, false);
    assert.equal(outside.code, "restaurant_out_of_coverage");
    assert.equal(outside.locationSaved, true);
    assert.equal(h.context()?.lastLatitude, 29.9);
    assert.equal(h.context()?.branchResolved, false);
    const inside = await h.call("restaurant_set_fulfillment", {
      method: "delivery",
      deliveryAddress: "12 Tahrir St",
    });
    assert.equal(inside.success, false);
    assert.equal(inside.code, "restaurant_out_of_coverage");
    const covered = await h.call("restaurant_collect_location", { latitude: 30.05, longitude: 31.23 });
    assert.equal(covered.success, true);
    assert.equal(covered.status, "COVERED");
    assert.equal(h.context()?.fulfillmentZoneId, "zone-1");
  });
});

describe("restaurant service discovery", () => {
  it("returns enabled pickup, delivery, cash, hours, and branch names without ids", async () => {
    const h = harness();
    const result = await h.call("restaurant_get_ordering_context");
    assert.equal(result.success, true);
    assert.equal(result.configurationLoaded, true);
    assert.equal(result.restaurantName, "ValueOR Kitchen");
    assert.equal(result.services.pickup, true);
    assert.equal(result.services.delivery, true);
    assert.equal(result.services.dineIn, false);
    assert.equal(result.services.cash, true);
    assert.equal(result.services.onlinePayment, false);
    assert.equal(result.customerChoosesBranch, true);
    assert.deepEqual(
      result.branches.map((branch: Result) => branch.name),
      ["Nasr City", "Maadi"],
    );
    assert.equal(result.branches[0].hours.monday.open, "09:00");
    assert.equal(result.branches[1].delivery, false);
    assert.equal(JSON.stringify(result).includes("branch-nasr"), false);
    assert.equal(JSON.stringify(result).includes("branch-maadi"), false);
    assert.match(String(result.instruction), /restaurant_get_ordering_context/);
    assert.match(String(result.instruction), /list every enabled service/);
  });

  it("reports cash and online payment before a branch is assigned", async () => {
    const h = harness({ onlinePayments: true });
    const config = await h.call("restaurant_read_payment_configuration");
    assert.equal(config.success, true);
    assert.equal(config.cashEnabled, true);
    assert.equal(config.onlinePaymentEnabled, true);
    assert.equal(config.branchAssigned, false);
    assert.equal(h.context()?.branchId ?? null, null);
  });

  it("says delivery is unavailable when no accepting branch delivers", async () => {
    const h = harness({
      branches: BRANCHES.map((branch) => ({ ...branch, deliveryEnabled: false, deliveryZones: [] })),
    });
    const result = await h.call("restaurant_get_ordering_context");
    assert.equal(result.services.delivery, false);
    assert.equal(result.services.pickup, true);
  });

  it("limits a dedicated channel to its configured branch", async () => {
    const h = harness({ ordering: dedicated("branch-maadi") });
    const result = await h.call("restaurant_get_ordering_context");
    assert.deepEqual(
      result.branches.map((branch: Result) => branch.name),
      ["Maadi"],
    );
    assert.equal(result.services.delivery, false);
    assert.equal(result.services.pickup, true);
  });

  it("does not invent services when the channel cannot order", async () => {
    const h = harness({ ordering: { enabled: false, branchMode: "shared", dedicatedBranchId: null } });
    const result = await h.call("restaurant_get_ordering_context");
    assert.equal(result.success, false);
    assert.equal(result.orderingEnabled, false);
    assert.equal(result.services, undefined);
    assert.equal(result.code, "restaurant_ordering_disabled");
  });

  it("says restaurant information is temporarily unavailable when the menu cannot load", async () => {
    const h = harness({ menuUnavailable: true });
    const result = await h.call("restaurant_get_ordering_context");
    assert.equal(result.success, false);
    assert.equal(result.code, "restaurant_configuration_unavailable");
    assert.equal(result.configurationLoaded, false);
    assert.match(String(result.reason), /temporarily unavailable/);
    assert.equal(result.services, undefined);
  });

  it("returns no enabled services when no branch is accepting orders", async () => {
    const h = harness({
      branches: BRANCHES.map((branch) => ({ ...branch, acceptingOrders: false })),
    });
    const result = await h.call("restaurant_get_ordering_context");
    assert.equal(result.success, true);
    assert.equal(result.services.pickup, false);
    assert.equal(result.services.delivery, false);
    assert.equal(result.services.cash, false);
    assert.equal(result.branches.every((branch: Result) => branch.acceptingOrders === false), true);
  });

  it("reloads service configuration on the next context call", async () => {
    const h = harness();
    const before = await h.call("restaurant_get_ordering_context");
    assert.equal(before.services.delivery, true);
    h.setBranches(BRANCHES.map((branch) => ({ ...branch, deliveryEnabled: false, deliveryZones: [] })));
    const after = await h.call("restaurant_get_ordering_context");
    assert.equal(after.services.delivery, false);
    assert.equal(after.services.pickup, true);
  });

  it("does not report payment methods when branch payment flags are missing", async () => {
    const h = harness({
      branches: BRANCHES.map(({ cashEnabled, onlinePaymentEnabled, ...branch }) => branch),
    });
    const result = await h.call("restaurant_get_ordering_context");
    assert.equal(result.paymentConfigurationLoaded, false);
    assert.equal(result.services.cash, null);
    assert.equal(result.services.onlinePayment, null);
    assert.equal(result.services.pickup, true);
  });
});

describe("restaurant employee scenarios", () => {
  it("resolves the assigned restaurant and reports open status from branch hours", async () => {
    const h = harness();
    const result = await h.call("restaurant_get_ordering_context");
    assert.equal(result.restaurantName, "ValueOR Kitchen");
    assert.equal(result.openNow, true);
    assert.equal(result.scheduleStatus, "open");
    assert.equal(result.branches[0].timezone, "Africa/Cairo");
    const briefing = await buildRestaurantEmployeeBriefing(
      h.ports,
      { companyId: COMPANY, conversationId: CONVERSATION },
      "إيه الخدمات اللي عندكم؟",
    );
    assert.match(briefing, /ValueOR Kitchen/);
    assert.match(briefing, /pickup=true/);
    assert.match(briefing, /delivery=true/);
    assert.doesNotMatch(briefing, /branch-nasr/);
  });

  it("marks the restaurant closed outside configured hours", async () => {
    const h = harness({ now: new Date("2027-01-04T05:00:00.000Z") });
    const result = await h.call("restaurant_get_ordering_context");
    assert.equal(result.openNow, false);
    assert.equal(result.scheduleStatus, "closed");
    assert.equal(result.branches[0].nextOpenTime, "09:00");
  });

  it("rejects adding an item and confirming an order while the branch is closed", async () => {
    const closed = harness({ now: new Date("2027-01-04T05:00:00.000Z") });
    const rejected = await cartWithBurger(closed);
    assert.equal(rejected.success, false);
    assert.equal(rejected.code, "restaurant_closed");
    assert.equal(closed.carts.size, 0);

    const h = harness();
    await cartWithBurger(h);
    await h.call("restaurant_select_branch", { branchNumber: 1 });
    await h.call("restaurant_set_fulfillment", { method: "pickup" });
    await h.call("restaurant_set_guest_contact", { name: "Mona", phone: "01000000000" });
    await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    h.setNow(new Date("2027-01-04T21:30:00.000Z"));
    const confirm = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(confirm.success, false);
    assert.equal(confirm.code, "restaurant_closed");
    assert.equal(h.orders.size, 0);
  });

  it("does not treat a disabled pickup flag as available when delivery stays enabled", async () => {
    const h = harness({
      ordering: dedicated("branch-nasr"),
      branches: BRANCHES.map((branch) =>
        branch.id === "branch-nasr" ? { ...branch, pickupEnabled: false } : branch,
      ),
    });
    const result = await h.call("restaurant_get_ordering_context");
    assert.equal(result.services.pickup, false);
    assert.equal(result.services.delivery, true);
  });

  it("returns only the published menu images prepared for this restaurant", async () => {
    const h = harness({
      menuImages: [{ page: 1, url: "https://cdn.example/menu-page-1.jpg", mimeType: "image/jpeg" }],
    });
    const result = await h.call("restaurant_get_menu_images");
    assert.equal(result.imagesAvailable, true);
    assert.equal(result.imageDelivered, false);
    assert.equal(result.pageCount, 1);
    assert.equal(result.images[0].page, 1);
    assert.equal(result.images[0].url, undefined);
    assert.equal(JSON.stringify(result).includes("cdn.example"), false);
    assert.equal(JSON.stringify(result).includes("entity-files"), false);
    assert.equal(customerRequestedRestaurantMenuImage("ابعتلي صورة المنيو"), true);
    assert.equal(customerRequestedRestaurantMenuImage("ممكن أشوف المنيو؟"), false);
    assert.equal(customerRequestedRestaurantMenuImage("ابعتلي صورة المنيو"), true);
    assert.deepEqual(
      collectRestaurantMenuReplyImages("ابعتلي صورة المنيو", [
        { page: 1, url: "https://cdn.example/menu-page-1.jpg", caption: "Menu page 1" },
      ]),
      [{ url: "https://cdn.example/menu-page-1.jpg", caption: "Menu page 1" }],
    );
    assert.deepEqual(collectRestaurantMenuReplyImages("عايز أعمل أوردر", [
      { page: 1, url: "https://cdn.example/menu-page-1.jpg", caption: "Menu page 1" },
    ]), []);
  });

  it("does not invent a menu image when none is published", async () => {
    const h = harness({ menuImages: [] });
    const result = await h.call("restaurant_get_menu_images");
    assert.equal(result.imagesAvailable, false);
    assert.deepEqual(result.images, []);
  });

  it("resolves a published item number and asks when the number is missing", async () => {
    const h = harness();
    const found = await h.call("restaurant_search_menu", { query: "5" });
    assert.equal(found.items.length, 1);
    assert.equal(found.items[0].name, "Burger");
    assert.equal(found.items[0].itemNumber, "5");
    const missing = await h.call("restaurant_search_menu", { query: "99" });
    assert.equal(missing.itemNumberResolved, false);
    assert.equal(missing.items.length, 0);
  });

  it("asks the image port only for the conversation company", async () => {
    const seen: string[] = [];
    const h = harness({
      menuImages: [{ page: 1, url: "https://cdn.example/published.jpg", mimeType: "image/jpeg" }],
    });
    const original = h.ports.listPublishedMenuImages!.bind(h.ports);
    h.ports.listPublishedMenuImages = async ({ companyId }) => {
      seen.push(companyId);
      return companyId === COMPANY ? original({ companyId }) : [];
    };
    const own = await h.call("restaurant_get_menu_images");
    const other = await h.call("restaurant_get_menu_images", {}, { companyId: "company-2" });
    assert.equal(own.imagesAvailable, true);
    assert.equal(own.images[0].page, 1);
    assert.equal(own.images[0].url, undefined);
    assert.deepEqual(other.images, []);
    assert.deepEqual(seen, [COMPANY, "company-2"]);
  });

  it("asks for clarification when the same item number appears twice", async () => {
    const h = harness();
    h.ports.browseMenu = async () => ({
      companyName: "ValueOR Kitchen",
      defaultLanguage: "ar",
      currency: "EGP",
      branches: BRANCHES,
      categories: [
        { id: "cat-1", name: "Grill" },
        { id: "cat-2", name: "Pizza" },
      ],
      items: [
        {
          id: "burger",
          categoryId: "cat-1",
          name: "Burger",
          sku: "5",
          description: null,
          price: 10,
          currency: "EGP",
          imageUrls: [],
          available: true,
          variants: [],
          modifiers: [],
        },
        {
          id: "pizza",
          categoryId: "cat-2",
          name: "Pizza",
          sku: "5",
          description: null,
          price: 12,
          currency: "EGP",
          imageUrls: [],
          available: true,
          variants: [],
          modifiers: [],
        },
      ],
    });
    const result = await h.call("restaurant_search_menu", { query: "5" });
    assert.equal(result.itemNumberResolved, false);
    assert.equal(result.needsClarification, true);
    assert.equal(result.items.length, 2);
  });

  it("blocks every immediate cart mutation while closed and still allows cart inspection", async () => {
    const h = harness();
    const added = await cartWithBurger(h);
    assert.equal(added.success, true);
    const itemId = added.cart.lines[0].itemId as string;
    await h.call("restaurant_select_branch", { branchNumber: 1 });
    h.setNow(new Date("2027-01-04T05:00:00.000Z"));

    const summary = await h.call("restaurant_cart_summary");
    assert.equal(summary.success, true);
    assert.equal(summary.cartEmpty, false);

    const update = await h.call("restaurant_cart_update_item", { itemId, quantity: 3 });
    const remove = await h.call("restaurant_cart_remove_item", { itemId });
    const fulfillment = await h.call("restaurant_set_fulfillment", { method: "pickup" });
    const add = await cartWithBurger(h);
    assert.equal(update.code, "restaurant_closed");
    assert.equal(remove.code, "restaurant_closed");
    assert.equal(fulfillment.code, "restaurant_closed");
    assert.equal(add.code, "restaurant_closed");
    assert.equal(update.nextOpenTime, "09:00");
  });

  it("answers an existing order-status request while the restaurant is closed", async () => {
    const h = harness();
    await cartWithBurger(h);
    await h.call("restaurant_select_branch", { branchNumber: 1 });
    await h.call("restaurant_set_fulfillment", { method: "pickup" });
    await h.call("restaurant_set_guest_contact", { name: "Mona", phone: "01000000000" });
    await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    const confirmed = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(confirmed.success, true);
    h.setNow(new Date("2027-01-04T05:00:00.000Z"));
    const status = await h.call("restaurant_get_order_status", { orderId: confirmed.order.orderId });
    assert.equal(status.success, true);
    assert.equal(status.found, true);
  });

  it("fails safely when the branch schedule is missing or invalid", async () => {
    const missing = harness({
      branches: BRANCHES.map((branch) => ({ ...branch, hours: null })),
    });
    const invalid = harness({
      branches: BRANCHES.map((branch) => ({
        ...branch,
        hours: { monday: { open: "25:00", close: "17:00", closed: false } },
      })),
    });
    const missingAdd = await cartWithBurger(missing);
    const invalidAdd = await cartWithBurger(invalid);
    assert.equal(missingAdd.code, "restaurant_schedule_unavailable");
    assert.equal(invalidAdd.code, "restaurant_schedule_unavailable");
  });

  it("keeps pickup and delivery flags separate from opening hours", async () => {
    const h = harness({
      ordering: dedicated("branch-nasr"),
      branches: BRANCHES.map((branch) =>
        branch.id === "branch-nasr" ? { ...branch, pickupEnabled: false, deliveryEnabled: true } : branch,
      ),
    });
    await cartWithBurger(h);
    const pickup = await h.call("restaurant_set_fulfillment", { method: "pickup" });
    assert.equal(pickup.code, "restaurant_service_closed");
    assert.equal(pickup.service, "pickup");
  });

  it("rebuilds restaurant context with identity, hours, menu, and image availability", async () => {
    const h = harness({
      menuImages: [{ page: 1, url: "https://cdn.example/menu-page-1.jpg", mimeType: "image/jpeg" }],
    });
    const first = await h.call("restaurant_get_ordering_context");
    const second = await h.call("restaurant_get_ordering_context");
    assert.equal(first.companyId, COMPANY);
    assert.equal(first.channel, "whatsapp");
    assert.equal(first.branchMode, "shared");
    assert.equal(first.localTime, "12:00");
    assert.equal(first.timezone, "Africa/Cairo");
    assert.equal(first.publishedMenu.itemCount > 0, true);
    assert.equal(first.menuImagesAvailable, true);
    assert.equal(second.restaurantName, first.restaurantName);
    const briefing = await buildRestaurantEmployeeBriefing(
      h.ports,
      { companyId: COMPANY, conversationId: CONVERSATION },
      "السلام عليكم",
    );
    assert.match(briefing, /Local time: 12:00/);
    assert.match(briefing, /Channel: whatsapp/);
    assert.match(briefing, /Branch mode: shared/);
    assert.match(briefing, /Safe menu images available: true/);
    assert.match(briefing, /Egyptian Arabic/);
    assert.match(briefing, /greeting/);
    assert.match(briefing, /Authoritative currency: EGP/);
    assert.match(briefing, /customer chooses an eligible branch/);
    assert.match(briefing, /Do not require a pin for pickup/);
    assert.doesNotMatch(briefing, /cdn.example/);
  });

  it("keeps stored item currency on shared-channel menu tools", async () => {
    const h = harness();
    h.ports.browseMenu = async ({ branchId }) => ({
      companyName: "ValueOR Kitchen",
      defaultLanguage: "ar",
      currency: branchId ? "EGP" : "SAR",
      branches: BRANCHES,
      categories: [{ id: "cat-burger", name: "البرجر" }],
      items: [
        {
          id: "validation-burger",
          categoryId: "cat-burger",
          name: "Validation Burger",
          sku: null,
          description: null,
          price: 50,
          currency: "SAR",
          imageUrls: [],
          available: true,
          variants: [
            {
              id: "size",
              name: "Size",
              required: true,
              minSelect: 1,
              maxSelect: 1,
              options: [
                { id: "large", name: "Large", priceDelta: 15 },
                { id: "triple", name: "تربل", priceDelta: 40 },
                { id: "double", name: "دابل", priceDelta: 25 },
              ],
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
      ],
    });

    const browse = await h.call("restaurant_browse_menu", { query: "Validation Burger" });
    assert.equal(browse.success, true);
    assert.equal(browse.currency, "EGP");
    assert.equal((browse.items as Array<{ currency: string; price: number }>)[0]?.currency, "EGP");
    assert.equal((browse.items as Array<{ currency: string; price: number }>)[0]?.price, 50);
    assert.match(String(browse.customerReply), /50\.00 EGP/);
    assert.doesNotMatch(String(browse.customerReply), /SAR/);

    const search = await h.call("restaurant_search_menu", { query: "Validation Burger" });
    assert.equal(search.currency, "EGP");
    assert.equal((search.items as Array<{ currency: string }>)[0]?.currency, "EGP");

    const item = await h.call("restaurant_get_menu_item", { productId: "validation-burger" });
    assert.equal(item.currency, "EGP");
    assert.equal((item.item as { currency: string; price: number }).currency, "EGP");
    assert.equal((item.item as { currency: string; price: number }).price, 50);
    assert.match(String(item.customerReply), /EGP/);
    assert.doesNotMatch(String(item.customerReply), /SAR/);

    const context = await h.call("restaurant_get_ordering_context");
    assert.equal(context.currency, "EGP");
    assert.equal(context.customerChoosesBranch, true);

    const added = await h.call("restaurant_cart_add_item", {
      productId: "validation-burger",
      quantity: 1,
      variantId: "large",
      modifierIds: ["cheese"],
    });
    assert.equal(added.success, true);
    assert.equal(added.cart.currency, "EGP");

    const spoken = await h.call("restaurant_cart_add_item", {
      productId: "Validation Burger",
      quantity: 1,
      variantId: "تربل",
      modifierIds: ["جبنه"],
    });
    assert.equal(spoken.success, true);
    assert.match(String(added.instruction), /Never infer SAR, EGP/);
    assert.match(String(added.instruction), /matching restaurant tool returned success/);
  });

  it("prices a dedicated SAR branch without converting stored amounts", async () => {
    const h = harness({ ordering: dedicated("branch-maadi") });
    h.ports.browseMenu = async ({ branchId }) => ({
      companyName: "ValueOR Kitchen",
      defaultLanguage: "ar",
      currency: branchId === "branch-maadi" ? "SAR" : "EGP",
      branches: BRANCHES,
      categories: [{ id: "cat-burger", name: "البرجر" }],
      items: [
        {
          id: "validation-burger",
          categoryId: "cat-burger",
          name: "Validation Burger",
          sku: null,
          description: null,
          price: 50,
          currency: "EGP",
          imageUrls: [],
          available: true,
          variants: [],
          modifiers: [],
        },
      ],
    });

    const browse = await h.call("restaurant_browse_menu", { query: "Validation Burger" });
    assert.equal(browse.success, true);
    assert.equal(browse.currency, "SAR");
    assert.equal((browse.items as Array<{ currency: string; price: number }>)[0]?.currency, "SAR");
    assert.equal((browse.items as Array<{ currency: string; price: number }>)[0]?.price, 50);
    assert.match(String(browse.customerReply), /50\.00 SAR/);
    assert.doesNotMatch(String(browse.customerReply), /EGP/);
  });

  it("returns every Validation Burger size and add-on from the published item result", async () => {
    const h = harness();
    h.ports.browseMenu = async () => ({
      companyName: "ValueOR Kitchen",
      defaultLanguage: "ar",
      currency: "EGP",
      branches: BRANCHES,
      categories: [{ id: "cat-burger", name: "البرجر" }],
      items: [{
        id: "validation-burger",
        categoryId: "cat-burger",
        name: "Validation Burger",
        sku: null,
        description: "Browser validation item",
        price: 50,
        currency: "EGP",
        imageUrls: [],
        available: true,
        variants: [{
          id: "size",
          name: "Size",
          required: true,
          minSelect: 1,
          maxSelect: 1,
          options: [
            { id: "regular", name: "Regular", priceDelta: 0 },
            { id: "large", name: "Large", priceDelta: 15 },
            { id: "double", name: "Double", priceDelta: 25 },
            { id: "triple", name: "Triple", priceDelta: 40 },
          ],
        }],
        modifiers: [{
          id: "extras",
          name: "Extras",
          minSelect: 0,
          maxSelect: 2,
          options: [
            { id: "cheese", name: "Cheese", price: 10 },
            { id: "sauce", name: "Sauce", price: 3 },
          ],
        }],
      }],
    });
    const item = await h.call("restaurant_get_menu_item", { productId: "validation-burger" });
    assert.equal(item.success, true);
    assert.equal(item.currency, "EGP");
    const detail = item.item as {
      variantGroups: Array<{ required: boolean; options: Array<{ name: string; priceDelta: number }> }>;
      addOnGroups: Array<{ minSelect: number; maxSelect: number; options: Array<{ name: string; price: number }> }>;
    };
    assert.deepEqual(detail.variantGroups[0]?.options.map((option) => [option.name, option.priceDelta]), [
      ["Regular", 0],
      ["Large", 15],
      ["Double", 25],
      ["Triple", 40],
    ]);
    assert.equal(detail.variantGroups[0]?.required, true);
    assert.deepEqual(detail.addOnGroups[0]?.options.map((option) => [option.name, option.price]), [
      ["Cheese", 10],
      ["Sauce", 3],
    ]);
    assert.match(String(item.customerReply), /Regular/);
    assert.match(String(item.customerReply), /Large/);
    assert.match(String(item.customerReply), /15\.00 EGP/);
    assert.match(String(item.customerReply), /25\.00 EGP/);
    assert.match(String(item.customerReply), /40\.00 EGP/);
    assert.match(String(item.customerReply), /Cheese: \+10\.00 EGP/);
    assert.match(String(item.customerReply), /Sauce: \+3\.00 EGP/);
    assert.match(String(item.customerReply), /مطلوب|required/);
    assert.match(String(item.customerReply), /اختار الحجم المطلوب|choose the required size/);
    const briefing = await buildRestaurantEmployeeBriefing(
      h.ports,
      { companyId: COMPANY, conversationId: CONVERSATION },
      "إيه أحجام Validation Burger والإضافات؟",
    );
    assert.match(briefing, /Last published menu or item result/);
    assert.match(briefing, /Triple/);
    assert.match(briefing, /Sauce/);
  });

  it("does not return a draft-only dish that is absent from the published menu", async () => {
    const h = harness();
    const browse = await h.call("restaurant_browse_menu");
    const names = (browse.items as Array<{ name: string }>).map((item) => item.name);
    assert.equal(names.includes("Pumpkin Soup"), false);
    const missing = await h.call("restaurant_get_menu_item", { productId: "pumpkin-soup-draft" });
    assert.equal(missing.success, false);
    assert.equal(missing.code, "restaurant_item_unavailable");
  });

  it("reuses a returning customer, saved addresses, and a new cart without copying the previous order", async () => {
    const h = harness({
      trustedCustomerId: "customer-a",
      profileName: "Omar",
      savedAddresses: [
        {
          addressId: "addr-home",
          customerId: "customer-a",
          label: "Home",
          isDefault: true,
          street: "Tahrir",
          buildingNumber: "3",
          floor: "2",
          latitude: 30.05,
          longitude: 31.23,
        },
        {
          addressId: "addr-work",
          customerId: "customer-a",
          label: "Work",
          isDefault: false,
          street: "Abbas",
          buildingNumber: "8",
          floor: "4",
          latitude: null,
          longitude: null,
        },
      ],
    });
    const context = await h.call("restaurant_get_ordering_context");
    assert.equal(context.returningCustomer?.known, true);
    assert.equal(context.returningCustomer?.name, "Omar");
    assert.equal(context.returningCustomer?.savedAddressCount, 2);
    const listed = await h.call("restaurant_list_saved_addresses");
    assert.equal(listed.addresses.length, 2);
    assert.equal(listed.autoSelected, false);
    await cartWithBurger(h);
    assert.equal(h.cartCustomers.get(h.context()!.cartId!), "customer-a");
    const missingCoords = await h.call("restaurant_select_saved_address", { addressId: "addr-work" });
    assert.equal(missingCoords.coverageVerified, false);
    assert.equal(missingCoords.askedFor, "whatsapp_location");
    const selected = await h.call("restaurant_select_saved_address", { addressId: "addr-home" });
    assert.equal(selected.addressSelected, true);
    assert.equal(selected.lat, 30.05);
    assert.equal(h.carts.get(h.context()!.cartId!)?.deliveryAddress?.addressId, "addr-home");
    assert.equal(h.carts.get(h.context()!.cartId!)?.deliveryAddress?.lat, 30.05);
    assert.equal(h.carts.get(h.context()!.cartId!)?.deliveryAddress?.lng, 31.23);
    const foreign = await h.call("restaurant_select_saved_address", { addressId: "addr-other-company" });
    assert.equal(foreign.success, false);
    const saved = await h.call("restaurant_save_customer_address", {
      saveForFuture: true,
      street: "New Street",
      buildingNumber: "12",
      floor: "1",
      label: "New",
      latitude: 30.06,
      longitude: 31.24,
    });
    assert.equal(saved.saved, true);
    assert.equal(h.savedAddresses.length, 3);
    assert.equal(h.savedAddresses[0]?.street, "Tahrir");
    assert.equal(h.savedAddresses[0]?.isDefault, true);
    await h.call("restaurant_set_guest_contact", { name: "Omar", phone: "01000000000" });
    const delivered = await h.call("restaurant_set_fulfillment", {
      method: "delivery",
      deliveryAddress: "Tahrir, 3, 2",
      deliveryLatitude: 30.05,
      deliveryLongitude: 31.23,
    });
    assert.equal(delivered.success, true);
    assert.equal(delivered.lat, 30.05);
    const blockedSummary = await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    assert.equal(blockedSummary.code, "restaurant_location_confirmation_required");
    const confirmedLocation = await h.call("restaurant_collect_location", { confirmLocation: true, latitude: 30.05, longitude: 31.23 });
    assert.equal(confirmedLocation.locationConfirmed, true);
    const summary = await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    assert.equal(summary.success, true);
    const confirmed = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(confirmed.success, true);
    const firstOrderId = [...h.orders.keys()][0]!;
    const firstTotal = h.orders.get(firstOrderId)!.total;
    const history = await h.call("restaurant_find_customer_orders");
    assert.equal(history.orders[0].items[0].productId, "burger");
    const active = await cartWithBurger(h);
    assert.equal(active.success, true);
    const blocked = await h.call("restaurant_reorder_previous_order", {});
    assert.equal(blocked.code, "restaurant_cart_already_active");
    const reordered = await h.call("restaurant_reorder_previous_order", { replaceCartConfirmed: true });
    assert.equal(reordered.success, true);
    assert.equal(reordered.orderCreated, false);
    assert.equal(reordered.copiedHistoricalPrices, false);
    assert.equal(h.orders.get(firstOrderId)!.total, firstTotal);
    assert.equal(h.orders.size, 1);
    const secondCart = h.carts.get(h.context()!.cartId!)!;
    assert.equal(secondCart.fulfillmentMethod, null);
    assert.equal(secondCart.items[0]?.productId, "burger");
  });

  it("does not restore an expired cart when a returning customer selects an address", async () => {
    const h = harness({
      trustedCustomerId: "customer-a",
      savedAddresses: [{
        addressId: "addr-home",
        customerId: "customer-a",
        label: "Home",
        street: "Tahrir",
        latitude: 30.05,
        longitude: 31.23,
      }],
    });
    await cartWithBurger(h);
    const cartId = h.context()!.cartId!;
    h.carts.get(cartId)!.expiresAt = new Date(Date.now() - 60_000).toISOString();
    const expired = await h.call("restaurant_select_saved_address", { addressId: "addr-home" });
    assert.equal(expired.code, "cart_expired");
    assert.equal(h.carts.get(cartId)!.deliveryAddress, null);
  });

  it("keeps a received location unconfirmed until the customer approves that exact pin", async () => {
    const h = harness({ trustedCustomerId: "customer-a" });
    await cartWithBurger(h);
    await h.call("restaurant_set_guest_contact", { name: "Omar", phone: "01000000000", deliveryAddress: "12 Tahrir" });
    const received = await h.call("restaurant_set_fulfillment", {
      method: "delivery",
      deliveryLatitude: 30.05,
      deliveryLongitude: 31.23,
      deliveryAddress: "12 Tahrir",
    });
    assert.equal(received.locationReceived, true);
    assert.equal(received.locationConfirmed, false);
    const cart = h.carts.get(h.context()!.cartId!)!;
    assert.equal(cart.deliveryAddress?.locationConfirmed, false);
    const blocked = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(blocked.code, "restaurant_location_confirmation_required");
    assert.equal(h.orders.size, 0);
    const confirmed = await h.call("restaurant_collect_location", { confirmLocation: true, latitude: 30.05, longitude: 31.23 });
    assert.equal(confirmed.locationConfirmed, true);
    assert.equal(cart.deliveryAddress?.confirmedLatitude, 30.05);
    assert.equal(cart.deliveryAddress?.lat, 30.05);
    assert.equal(cart.deliveryAddress?.lng, 31.23);
  });

  it("rejects a location and does not reuse an old confirmation for a new pin", async () => {
    const h = harness({ trustedCustomerId: "customer-a" });
    await cartWithBurger(h);
    await h.call("restaurant_set_guest_contact", { name: "Omar", phone: "01000000000", deliveryAddress: "12 Tahrir" });
    await h.call("restaurant_collect_location", { latitude: 30.05, longitude: 31.23 });
    await h.call("restaurant_set_fulfillment", {
      method: "delivery",
      deliveryAddress: "12 Tahrir",
      deliveryLatitude: 30.05,
      deliveryLongitude: 31.23,
    });
    await h.call("restaurant_collect_location", { confirmLocation: true });
    const replaced = await h.call("restaurant_collect_location", { latitude: 30.06, longitude: 31.24 });
    assert.equal(replaced.locationConfirmed, false);
    const cart = h.carts.get(h.context()!.cartId!)!;
    assert.equal(cart.deliveryAddress?.locationConfirmed, false);
    assert.equal(cart.deliveryAddress?.latitude, 30.06);
    const stale = await h.call("restaurant_collect_location", { confirmLocation: true, latitude: 30.05, longitude: 31.23 });
    assert.equal(stale.success, false);
    assert.equal(stale.locationConfirmed, false);
    const rejected = await h.call("restaurant_collect_location", { rejectLocation: true });
    assert.equal(rejected.code, "restaurant_location_rejected");
    await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    const blocked = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(blocked.code, "restaurant_location_rejected");
    assert.equal(h.orders.size, 0);
  });

  it("does not confirm a location on an expired cart", async () => {
    const h = harness({ trustedCustomerId: "customer-a" });
    await cartWithBurger(h);
    await h.call("restaurant_collect_location", { latitude: 30.05, longitude: 31.23 });
    const cartId = h.context()!.cartId!;
    h.carts.get(cartId)!.expiresAt = new Date(Date.now() - 60_000).toISOString();
    const expired = await h.call("restaurant_collect_location", { confirmLocation: true });
    assert.equal(expired.code, "cart_expired");
    assert.equal(h.carts.get(cartId)!.deliveryAddress?.locationConfirmed, false);
    const receiveExpired = harness({ trustedCustomerId: "customer-a" });
    await cartWithBurger(receiveExpired);
    const expiredCartId = receiveExpired.context()!.cartId!;
    receiveExpired.carts.get(expiredCartId)!.expiresAt = new Date(Date.now() - 60_000).toISOString();
    const refused = await receiveExpired.call("restaurant_collect_location", { latitude: 30.05, longitude: 31.23 });
    assert.equal(refused.code, "cart_expired");
    assert.equal(receiveExpired.carts.get(expiredCartId)!.deliveryAddress, null);
  });

  it("checks delivery coverage from the confirmed selected coordinates", async () => {
    const h = harness({
      trustedCustomerId: "customer-a",
      savedAddresses: [
        { addressId: "addr-work", customerId: "customer-a", label: "Work", street: "Abbas", buildingNumber: "8", floor: "4", latitude: 30.05, longitude: 31.23, isDefault: false },
        { addressId: "addr-home", customerId: "customer-a", label: "Home", street: "Tahrir", buildingNumber: "3", floor: "2", latitude: 29.9, longitude: 31.2, isDefault: true },
      ],
    });
    await cartWithBurger(h);
    const selected = await h.call("restaurant_select_saved_address", { addressId: "addr-work" });
    assert.equal(selected.addressSelected, true);
    assert.equal(selected.locationConfirmed, false);
    const beforeConfirm = await h.call("restaurant_check_delivery_coverage", { latitude: 29.9, longitude: 31.2 });
    assert.equal(beforeConfirm.code, "restaurant_location_confirmation_required");
    const confirmed = await h.call("restaurant_collect_location", { confirmLocation: true, latitude: 30.05, longitude: 31.23 });
    assert.equal(confirmed.locationConfirmed, true);
    const mismatched = await h.call("restaurant_check_delivery_coverage", { latitude: 29.9, longitude: 31.2 });
    assert.equal(mismatched.code, "restaurant_location_confirmation_required");
    const covered = await h.call("restaurant_check_delivery_coverage", { latitude: 30.05, longitude: 31.23 });
    assert.equal(covered.success, true);
    assert.equal(covered.status, "COVERED");
    assert.equal(h.savedAddresses.find((row) => row.addressId === "addr-home")?.latitude, 29.9);
    assert.equal(h.savedAddresses.find((row) => row.addressId === "addr-work")?.latitude, 30.05);
    await h.call("restaurant_set_fulfillment", {
      method: "delivery",
      deliveryAddress: "Abbas, 8, 4",
      deliveryLatitude: 30.05,
      deliveryLongitude: 31.23,
    });
    await h.call("restaurant_collect_location", { confirmLocation: true, latitude: 30.05, longitude: 31.23 });
    await h.call("restaurant_set_guest_contact", { name: "Omar", phone: "01000000000" });
    await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
    const order = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(order.success, true);
    const snapshot = h.carts.get(h.context()!.cartId!)!.deliveryAddress;
    assert.equal(snapshot?.locationConfirmed, true);
    assert.equal(snapshot?.lat, 30.05);
    assert.equal(snapshot?.lng, 31.23);
    assert.equal(snapshot?.confirmedLatitude, 30.05);
    assert.equal(snapshot?.confirmedLongitude, 31.23);
  });

  it("keeps the same CRM customer across separate WhatsApp conversations", async () => {
    const h = harness({
      trustedCustomerId: "customer-a",
      customerIdByConversation: { "conversation-1": "customer-a", "conversation-2": "customer-a" },
      profileName: "Omar",
    });
    await cartWithBurger(h);
    const first = await h.call("restaurant_get_ordering_context");
    const second = await h.call("restaurant_get_ordering_context", {}, { conversationId: "conversation-2" });
    assert.equal(first.returningCustomer?.known, true);
    assert.equal(second.returningCustomer?.known, true);
    assert.equal(first.returningCustomer?.name, "Omar");
    assert.equal(second.returningCustomer?.name, "Omar");
    await h.call("restaurant_cart_add_item", { productId: "burger", quantity: 1, variantId: "large" }, { conversationId: "conversation-2" });
    assert.equal(h.cartCustomers.get(h.context()!.cartId!), "customer-a");
    assert.equal(h.cartCustomers.get(h.context("conversation-2")!.cartId!), "customer-a");
    assert.notEqual(h.context()!.cartId, h.context("conversation-2")!.cartId);
  });

  it("keeps another saved address unchanged when one address is selected", async () => {
    const h = harness({
      trustedCustomerId: "customer-a",
      customerIdByConversation: { "conversation-1": "customer-a", "conversation-2": "customer-b" },
      savedAddresses: [
        { addressId: "addr-home", customerId: "customer-a", label: "Home", street: "Tahrir", buildingNumber: "3", floor: "2", latitude: 30.05, longitude: 31.23, isDefault: true },
        { addressId: "addr-work", customerId: "customer-a", label: "Work", street: "Abbas", buildingNumber: "8", floor: "4", latitude: 30.07, longitude: 31.25, isDefault: false },
        { addressId: "addr-other", customerId: "customer-b", label: "Other", street: "Other", latitude: 29.9, longitude: 31.1, isDefault: true },
      ],
    });
    await cartWithBurger(h);
    const selected = await h.call("restaurant_select_saved_address", { addressId: "addr-work" });
    assert.equal(selected.addressSelected, true);
    assert.equal(h.carts.get(h.context()!.cartId!)?.deliveryAddress?.latitude, 30.07);
    assert.equal(h.savedAddresses.find((row) => row.addressId === "addr-home")?.latitude, 30.05);
    assert.equal(h.savedAddresses.find((row) => row.addressId === "addr-other")?.latitude, 29.9);
    const foreign = await h.call("restaurant_select_saved_address", { addressId: "addr-other" });
    assert.equal(foreign.success, false);
    const again = await h.call("restaurant_save_customer_address", {
      saveForFuture: true,
      street: "Abbas",
      buildingNumber: "8",
      floor: "4",
      latitude: 30.07,
      longitude: 31.25,
    });
    assert.equal(again.addressId, "addr-work");
    assert.equal(h.savedAddresses.filter((row) => row.customerId === "customer-a").length, 2);
  });

  it("places a second and third order on the same CRM customer without changing the first order", async () => {
    const h = harness({ trustedCustomerId: "customer-a", profileName: "Omar" });
    const place = async () => {
      await cartWithBurger(h);
      assert.equal(h.cartCustomers.get(h.context()!.cartId!), "customer-a");
      await h.call("restaurant_select_branch", { branchNumber: 1 });
      await h.call("restaurant_set_fulfillment", { method: "pickup" });
      await h.call("restaurant_set_guest_contact", { name: "Omar", phone: "01000000000" });
      await h.call("restaurant_present_order_summary", { paymentMethod: "cash" });
      return h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    };
    const first = await place();
    const firstTotal = h.orders.get(first.order.orderId)!.total;
    const second = await place();
    const third = await place();
    assert.equal(h.orders.size, 3);
    assert.notEqual(second.order.orderId, first.order.orderId);
    assert.notEqual(third.order.orderId, second.order.orderId);
    assert.equal(h.orders.get(first.order.orderId)!.total, firstTotal);
    const retry = await h.call("restaurant_confirm_order", { customerConfirmed: true, paymentMethod: "cash" });
    assert.equal(retry.duplicateConfirmation, true);
    assert.equal(h.orders.size, 3);
  });

  it("returns a temporary unavailability briefing when restaurant configuration cannot load", async () => {
    const h = harness({ menuUnavailable: true });
    const briefing = await buildRestaurantEmployeeBriefing(
      h.ports,
      { companyId: COMPANY, conversationId: CONVERSATION },
      "إيه الخدمات اللي عندكم؟",
    );
    assert.match(briefing, /temporarily unavailable/);
    assert.doesNotMatch(briefing, /pickup=true/);
  });
});
