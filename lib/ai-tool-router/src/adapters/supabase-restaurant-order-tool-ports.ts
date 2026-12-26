/**
 * Supabase ports for conversational restaurant ordering. Requires the service role client.
 * Writes go through the restaurant RPCs; nothing here prices or inserts orders itself.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  RESTAURANT_ORDER_ERROR_REASONS,
  RestaurantOrderError,
  type RestaurantBranch,
  type RestaurantCart,
  type RestaurantContentLanguage,
  type RestaurantFulfillmentMethod,
  type RestaurantMenu,
  type RestaurantOrderContext,
  type RestaurantOrderSnapshot,
  type RestaurantOrderToolPorts,
  type RestaurantPricedLine,
  type RestaurantSourceChannel,
} from "../tools/restaurant-order-ports.js";
import { readTrustedCustomerIdFromConversation } from "../utils/resolve-trusted-channel-customer.js";

export type CreateSupabaseRestaurantOrderToolPortsOptions = {
  trySendWhatsAppOrderTemplate?: RestaurantOrderToolPorts["trySendWhatsAppOrderTemplate"];
  createOnlinePaymentLink?: RestaurantOrderToolPorts["createOnlinePaymentLink"];
  sendOnlinePaymentLink?: RestaurantOrderToolPorts["sendOnlinePaymentLink"];
};

type Row = Record<string, unknown>;

function asRow(value: unknown): Row | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : null;
}

function asRows(value: unknown): Row[] {
  return Array.isArray(value) ? value.map(asRow).filter((row): row is Row => row !== null) : [];
}

function str(value: unknown): string {
  return value == null ? "" : String(value);
}

function nullableStr(value: unknown): string | null {
  return str(value).trim() || null;
}

function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function sourceChannel(value: unknown): RestaurantSourceChannel | null {
  return value === "whatsapp" || value === "messenger" || value === "instagram" ? value : null;
}

function contentLanguage(value: unknown): RestaurantContentLanguage | null {
  return value === "ar" || value === "en" || value === "de" ? value : null;
}

function fulfillmentMethod(value: unknown): RestaurantFulfillmentMethod | null {
  return value === "pickup" || value === "delivery" ? value : null;
}

type PostgrestError = { message: string; code?: string };

function throwDbError(error: PostgrestError): never {
  const message = error.message.trim();
  if (Object.prototype.hasOwnProperty.call(RESTAURANT_ORDER_ERROR_REASONS, message)) {
    throw new RestaurantOrderError(message);
  }
  // 22P02: the model passed something that is not a UUID.
  if (error.code === "22P02") throw new RestaurantOrderError("invalid_id");
  throw new Error(error.message);
}

function toContext(value: unknown): RestaurantOrderContext | null {
  const row = asRow(value);
  const channel = sourceChannel(row?.source_channel);
  // A composite-returning RPC can answer with an all-null row.
  if (!row || !row.conversation_id || !channel) return null;
  return {
    conversationId: str(row.conversation_id),
    companyId: str(row.company_id),
    companyChannelId: str(row.company_channel_id),
    sourceChannel: channel,
    sessionKey: str(row.session_key),
    branchId: nullableStr(row.branch_id),
    cartId: nullableStr(row.cart_id),
    contentLanguage: contentLanguage(row.content_language),
    lastOrderId: nullableStr(row.last_order_id),
    branchResolved: row.branch_resolved === true,
    fulfillmentZoneId: nullableStr(row.fulfillment_zone_id),
    summaryFingerprint: nullableStr(row.summary_fingerprint),
    summaryPaymentMethod:
      row.summary_payment_method === "online" || row.summary_payment_method === "cash"
        ? row.summary_payment_method
        : null,
    lastLatitude: row.last_latitude == null ? null : num(row.last_latitude),
    lastLongitude: row.last_longitude == null ? null : num(row.last_longitude),
  };
}

function toBranch(row: Row): RestaurantBranch {
  return {
    id: str(row.id),
    name: str(row.name),
    pickupEnabled: row.pickupEnabled === true,
    deliveryEnabled: row.deliveryEnabled === true,
    acceptingOrders: row.acceptingOrders === true,
    deliveryZones: asRows(row.deliveryZones).map((zone) => ({
      id: str(zone.id),
      name: str(zone.name),
      fee: num(zone.fee),
    })),
  };
}

function toMenu(value: unknown): RestaurantMenu | null {
  const menu = asRow(value);
  if (!menu) return null;
  return {
    defaultLanguage: contentLanguage(menu.defaultLanguage),
    currency: str(menu.currency),
    branches: asRows(menu.branches).map(toBranch),
    categories: asRows(menu.categories).map((category) => ({
      id: str(category.id),
      name: str(category.name),
    })),
    items: asRows(menu.items).map((item) => ({
      id: str(item.id),
      categoryId: nullableStr(item.categoryId),
      name: str(item.name),
      description: nullableStr(item.description),
      price: num(item.price),
      currency: str(item.currency),
      imageUrls: Array.isArray(item.imageUrls) ? item.imageUrls.map(str).filter(Boolean) : [],
      available: item.availableAtBranch !== false,
      sku: nullableStr(item.sku),
      variants: asRows(item.variants).map((group) => ({
        id: str(group.id),
        name: str(group.name),
        required: group.required === true,
        minSelect: num(group.minSelect),
        maxSelect: num(group.maxSelect),
        options: asRows(group.options).map((option) => ({
          id: str(option.id),
          name: str(option.name),
          priceDelta: num(option.priceDelta),
        })),
      })),
      modifiers: asRows(item.modifiers).map((group) => ({
        id: str(group.id),
        name: str(group.name),
        minSelect: num(group.minSelect),
        maxSelect: num(group.maxSelect),
        options: asRows(group.options).map((option) => ({
          id: str(option.id),
          name: str(option.name),
          price: num(option.price),
        })),
      })),
    })),
  };
}

function toCart(value: unknown): RestaurantCart | null {
  const payload = asRow(value);
  const cart = asRow(payload?.cart);
  if (!payload || !cart) return null;
  const guest = asRow(cart.guest_contact);
  const status = str(cart.status);
  return {
    id: str(cart.id),
    companyId: str(cart.company_id),
    branchId: str(cart.branch_id),
    status:
      status === "open" || status === "confirmed" || status === "abandoned" ? status : "expired",
    expiresAt: str(cart.expires_at),
    fulfillmentMethod: fulfillmentMethod(cart.fulfillment_method),
    deliveryZoneId: nullableStr(cart.delivery_zone_id),
    deliveryAddress: asRow(cart.delivery_address),
    guestContact: guest
      ? {
          name: nullableStr(guest.name),
          phone: nullableStr(guest.phone),
          email: nullableStr(guest.email),
        }
      : null,
    items: asRows(payload.items).map((item) => ({
      id: str(item.id),
      productId: str(item.product_id),
      quantity: num(item.quantity),
      variantId: nullableStr(item.variant_id),
      modifierIds: Array.isArray(item.modifier_ids) ? item.modifier_ids.map(str) : [],
      specialInstructions: nullableStr(item.special_instructions),
      itemNotes: nullableStr(item.item_notes),
    })),
  };
}

/** Accepts both a price breakdown line and a restaurant_order_items row. */
function toLine(row: Row): RestaurantPricedLine {
  return {
    cartItemId: nullableStr(row.cart_item_id),
    productId: nullableStr(row.product_id),
    productName: str(row.product_name),
    quantity: num(row.quantity),
    unitPrice: num(row.unit_price),
    lineSubtotal: num(row.line_subtotal),
    variantName: nullableStr(asRow(row.variant_snapshot)?.name),
    modifierNames: asRows(row.modifiers_snapshot).map((modifier) => str(modifier.name)),
  };
}

function toOrder(order: Row, items: Row[]): RestaurantOrderSnapshot {
  return {
    id: str(order.id),
    orderNumber: str(order.order_number),
    cartId: str(order.cart_id),
    branchId: str(order.branch_id),
    status: str(order.status),
    paymentStatus: str(order.payment_status),
    fulfillmentStatus: str(order.fulfillment_status),
    fulfillmentMethod:
      order.fulfillment_method === "dine_in"
        ? "dine_in"
        : (fulfillmentMethod(order.fulfillment_method) ?? "pickup"),
    paymentMethod: nullableStr(order.payment_method),
    currency: str(order.currency).trim(),
    subtotal: num(order.subtotal),
    deliveryFee: num(order.delivery_fee),
    taxAmount: num(order.tax_amount),
    total: num(order.total),
    items: items.map(toLine),
  };
}

export function createSupabaseRestaurantOrderToolPorts(
  client: SupabaseClient,
  options: CreateSupabaseRestaurantOrderToolPortsOptions = {},
): RestaurantOrderToolPorts {
  async function rpc(name: string, args: Row): Promise<unknown> {
    const { data, error } = await client.rpc(name, args);
    if (error) throwDbError(error);
    return data;
  }

  async function fetchMenu(
    companyId: string,
    branchId: string | null,
    language: RestaurantContentLanguage | null,
  ): Promise<RestaurantMenu | null> {
    return toMenu(
      await rpc("restaurant_social_menu", {
        p_company_id: companyId,
        p_branch_id: branchId,
        p_language: language,
      }),
    );
  }

  const ports: RestaurantOrderToolPorts = {
    async loadConversationChannel({ companyId, conversationId }) {
      const { data, error } = await client
        .from("conversations")
        .select("channel_type, company_channel_id, customer_id, metadata")
        .eq("company_id", companyId)
        .eq("id", conversationId)
        .is("deleted_at", null)
        .maybeSingle();
      if (error) throwDbError(error);
      const channel = sourceChannel(data?.channel_type);
      let companyChannelId = nullableStr(data?.company_channel_id);
      if (channel && !companyChannelId) {
        const { data: session, error: sessionError } = await client
          .from("channel_sessions")
          .select("company_channel_id")
          .eq("company_id", companyId)
          .eq("conversation_id", conversationId)
          .eq("channel_key", channel)
          .order("updated_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (sessionError) throwDbError(sessionError);
        companyChannelId = nullableStr(session?.company_channel_id);
      }
      return {
        companyChannelId,
        sourceChannel: channel,
        trustedCustomerId: data
          ? readTrustedCustomerIdFromConversation({
              customerId: data.customer_id,
              metadata: data.metadata,
            })
          : null,
      };
    },

    async getChannelOrdering({ companyId, companyChannelId }) {
      const { data, error } = await client
        .from("restaurant_channel_ordering")
        .select("enabled, branch_mode, dedicated_branch_id")
        .eq("company_id", companyId)
        .eq("company_channel_id", companyChannelId)
        .maybeSingle();
      if (error) throwDbError(error);
      if (!data) return null;
      return {
        enabled: data.enabled === true,
        branchMode: data.branch_mode === "dedicated" ? "dedicated" : "shared",
        dedicatedBranchId: nullableStr(data.dedicated_branch_id),
      };
    },

    async listAcceptingBranches({ companyId }) {
      const menu = await fetchMenu(companyId, null, null);
      return (menu?.branches ?? []).filter(
        (branch) => branch.acceptingOrders && (branch.pickupEnabled || branch.deliveryEnabled),
      );
    },

    async getContext({ companyId, conversationId }) {
      const context = toContext(
        await rpc("restaurant_social_context_get", { p_conversation_id: conversationId }),
      );
      return context && context.companyId === companyId ? context : null;
    },

    async upsertContext(input) {
      const context = toContext(
        await rpc("restaurant_social_context_upsert", {
          p_conversation_id: input.conversationId,
          p_company_id: input.companyId,
          p_company_channel_id: input.companyChannelId,
          p_source_channel: input.sourceChannel,
          p_session_key: input.sessionKey,
          p_branch_id: input.branchId ?? null,
          p_cart_id: input.cartId ?? null,
          p_content_language: input.contentLanguage ?? null,
          p_last_order_id: input.lastOrderId ?? null,
          p_force_branch_change: input.forceBranchChange === true,
        }),
      );
      if (!context) throw new Error("Restaurant order context was not returned.");
      return context;
    },

    browseMenu({ companyId, branchId, language }) {
      return fetchMenu(companyId, branchId, language);
    },

    async cartCreate(input) {
      const cart = asRow(
        await rpc("restaurant_cart_create", {
          p_branch_id: input.branchId,
          p_source_channel: input.sourceChannel,
          p_session_key: input.sessionKey,
          p_content_language: input.contentLanguage,
        }),
      );
      // The RPC resolves the company from the branch, so verify it here.
      if (!cart?.id || str(cart.company_id) !== input.companyId) {
        throw new RestaurantOrderError("branch_forbidden");
      }
      return { cartId: str(cart.id) };
    },

    async cartGet({ companyId, cartId, sessionKey }) {
      let cart: RestaurantCart | null;
      try {
        cart = toCart(
          await rpc("restaurant_cart_get", { p_cart_id: cartId, p_session_key: sessionKey }),
        );
      } catch (error) {
        if (error instanceof RestaurantOrderError && error.code === "cart_not_found") return null;
        throw error;
      }
      return cart && cart.companyId === companyId ? cart : null;
    },

    async cartAddItem(input) {
      await rpc("restaurant_cart_add_item", {
        p_cart_id: input.cartId,
        p_product_id: input.productId,
        p_quantity: input.quantity,
        p_variant_id: input.variantId,
        p_modifier_ids: input.modifierIds,
        p_special_instructions: input.specialInstructions,
        p_item_notes: null,
        p_session_key: input.sessionKey,
      });
    },

    async cartUpdateItem(input) {
      await rpc("restaurant_cart_update_item", {
        p_cart_id: input.cartId,
        p_item_id: input.itemId,
        p_quantity: input.quantity,
        p_variant_id: input.variantId,
        p_modifier_ids: input.modifierIds,
        p_special_instructions: input.specialInstructions,
        p_item_notes: input.itemNotes,
        p_session_key: input.sessionKey,
      });
    },

    async cartRemoveItem(input) {
      await rpc("restaurant_cart_remove_item", {
        p_cart_id: input.cartId,
        p_item_id: input.itemId,
        p_session_key: input.sessionKey,
      });
    },

    async cartSetFulfillment(input) {
      await rpc("restaurant_cart_set_fulfillment", {
        p_cart_id: input.cartId,
        p_method: input.method,
        p_delivery_zone_id: input.deliveryZoneId,
        p_delivery_address: input.deliveryAddress,
        p_session_key: input.sessionKey,
      });
    },

    async cartSetGuestContact(input) {
      await rpc("restaurant_cart_set_guest_contact", {
        p_cart_id: input.cartId,
        p_guest_contact: input.contact,
        p_session_key: input.sessionKey,
      });
    },

    async cartPrice(input) {
      const price = asRow(
        await rpc("restaurant_cart_price", {
          p_cart_id: input.cartId,
          p_session_key: input.sessionKey,
        }),
      );
      if (!price) throw new Error("Restaurant cart price was not returned.");
      return {
        currency: str(price.currency).trim(),
        lines: asRows(price.items).map(toLine),
        subtotal: num(price.subtotal),
        deliveryFee: num(price.delivery_fee),
        discountAmount: num(price.discount_amount),
        taxMode: nullableStr(price.tax_mode),
        taxPercent: num(price.tax_percent),
        taxAmount: num(price.tax_amount),
        total: num(price.total),
      };
    },

    async confirmOrder(input) {
      const order = asRow(
        await rpc("restaurant_order_confirm", {
          p_cart_id: input.cartId,
          p_idempotency_key: input.idempotencyKey,
          p_session_key: input.sessionKey,
        }),
      );
      if (!order?.id || str(order.company_id) !== input.companyId) {
        throw new Error("Restaurant order was not returned.");
      }
      return toOrder(order, []);
    },

    async confirmOnlineOrder(input) {
      const order = asRow(
        await rpc("restaurant_order_confirm_online", {
          p_cart_id: input.cartId,
          p_idempotency_key: input.idempotencyKey,
          p_session_key: input.sessionKey,
        }),
      );
      if (!order?.id || str(order.company_id) !== input.companyId) {
        throw new Error("Restaurant order was not returned.");
      }
      return toOrder(order, []);
    },

    ...(options.createOnlinePaymentLink
      ? { createOnlinePaymentLink: options.createOnlinePaymentLink }
      : {}),
    ...(options.sendOnlinePaymentLink
      ? { sendOnlinePaymentLink: options.sendOnlinePaymentLink }
      : {}),

    async attachOrderCustomer({ conversationId, orderId }) {
      const result = asRow(await rpc("restaurant_social_attach_customer", {
        p_conversation_id: conversationId,
        p_order_id: orderId,
      }));
      return {
        linked: result?.linked === true,
        customerId: nullableStr(result?.customerId),
        created: result?.created === true,
        ...(nullableStr(result?.reason) ? { reason: nullableStr(result?.reason)! } : {}),
      };
    },

    async routeDelivery({ conversationId, location }) {
      return asRow(await rpc("restaurant_social_route_delivery", {
        p_conversation_id: conversationId,
        p_location: location,
      })) ?? { status: "NEEDS_PRECISE_LOCATION", covered: false, branchAssigned: false };
    },

    async routePickup({ conversationId, location }) {
      return asRow(await rpc("restaurant_social_route_pickup", {
        p_conversation_id: conversationId,
        p_location: location,
      })) ?? { status: "NEEDS_PRECISE_LOCATION", covered: false, branchAssigned: false, deliveryFee: 0 };
    },

    async presentOrderSummary({ conversationId, paymentMethod }) {
      return asRow(await rpc("restaurant_social_present_summary", {
        p_conversation_id: conversationId,
        p_payment_method: paymentMethod,
      })) ?? {};
    },

    async assertOrderSummary({ conversationId, paymentMethod }) {
      return asRow(await rpc("restaurant_social_assert_summary", {
        p_conversation_id: conversationId,
        p_payment_method: paymentMethod,
      })) ?? {};
    },

    async readPaymentConfiguration({ conversationId }) {
      return asRow(await rpc("restaurant_social_payment_configuration", {
        p_conversation_id: conversationId,
      })) ?? { cashEnabled: false, onlinePaymentEnabled: false, merchantVerified: false };
    },

    async readCustomerProfile({ conversationId }) {
      return asRow(await rpc("restaurant_social_read_customer_profile", {
        p_conversation_id: conversationId,
      })) ?? { found: false };
    },

    async checkDeliveryCoverage({ conversationId, latitude, longitude }) {
      return asRow(await rpc("restaurant_social_route_delivery", {
        p_conversation_id: conversationId,
        p_location: { latitude, longitude },
      })) ?? { covered: false, status: "NEEDS_PRECISE_LOCATION", branchAssigned: false };
    },

    async getOrderStatus({ conversationId, orderId }) {
      return asRow(await rpc("restaurant_social_order_status", {
        p_conversation_id: conversationId,
        p_order_id: orderId,
      })) ?? { found: false };
    },

    async findCustomerOrders({ conversationId }) {
      const data = await rpc("restaurant_social_customer_orders", { p_conversation_id: conversationId });
      return Array.isArray(data) ? data : [];
    },

    async cancelOrder({ conversationId, orderId, customerConfirmed }) {
      return asRow(await rpc("restaurant_social_cancel_order", {
        p_conversation_id: conversationId,
        p_order_id: orderId,
        p_customer_confirmed: customerConfirmed,
      })) ?? { cancelled: false };
    },

    async loadOrderSnapshot({ companyId, orderId }) {
      const { data: order, error } = await client
        .from("restaurant_orders")
        .select(
          "id, order_number, cart_id, branch_id, status, payment_status, payment_method, fulfillment_status, fulfillment_method, currency, subtotal, delivery_fee, tax_amount, total",
        )
        .eq("company_id", companyId)
        .eq("id", orderId)
        .maybeSingle();
      if (error) throwDbError(error);
      if (!order) return null;
      const { data: items, error: itemsError } = await client
        .from("restaurant_order_items")
        .select(
          "product_id, product_name, quantity, unit_price, line_subtotal, variant_snapshot, modifiers_snapshot",
        )
        .eq("company_id", companyId)
        .eq("order_id", orderId)
        .order("sort_order", { ascending: true });
      if (itemsError) throwDbError(itemsError);
      return toOrder(order as Row, asRows(items));
    },
  };

  if (options.trySendWhatsAppOrderTemplate) {
    ports.trySendWhatsAppOrderTemplate = options.trySendWhatsAppOrderTemplate;
  }
  return ports;
}
