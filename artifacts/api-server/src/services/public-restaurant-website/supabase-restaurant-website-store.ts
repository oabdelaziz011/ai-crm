import { restaurantWebsiteErrorFromMessage } from "./restaurant-website-errors.js";
import type {
  CreatedWebsiteCart,
  RestaurantWebsiteContext,
  RestaurantWebsiteStore,
  WebsiteCheckoutSession,
} from "./restaurant-website-store.js";

type QueryResult = { data: unknown; error: { message: string } | null };

type TableQuery = {
  select(columns?: string): TableQuery;
  insert(values: Record<string, unknown>): TableQuery;
  update(values: Record<string, unknown>): TableQuery;
  eq(column: string, value: unknown): TableQuery;
  is(column: string, value: unknown): TableQuery;
  order(column: string, options?: { ascending?: boolean }): TableQuery;
  maybeSingle(): Promise<QueryResult>;
  then<TResult1 = QueryResult, TResult2 = never>(
    onfulfilled?: ((value: QueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2>;
};

export type RestaurantWebsiteDb = {
  rpc(name: string, args?: Record<string, unknown>): Promise<QueryResult>;
  from(table: string): TableQuery;
};

async function attachWebsiteOrderCustomer(client: RestaurantWebsiteDb, orderId: string): Promise<void> {
  try {
    const result = asRecord(await rpc(client, "restaurant_website_attach_customer", { p_order_id: orderId }));
    if (result?.linked === true || result?.linked === false) return;
  } catch {
    // Checkout already succeeded. Record the miss so retry can pick it up.
  }
  try {
    await rpc(client, "restaurant_website_crm_attach_mark_failed", {
      p_order_id: orderId,
      p_reason: "attach_unavailable",
    });
  } catch (error) {
    console.error("[restaurant-website] CRM attach failure was not recorded", {
      orderId,
      recorded: false,
      errorName: error instanceof Error ? error.name : "unknown",
    });
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function rowsOf(data: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(data)) return data.filter((row) => asRecord(row)).map((row) => asRecord(row)!);
  const row = asRecord(data);
  return row ? [row] : [];
}

function asIso(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  return null;
}

function checked(result: QueryResult): unknown {
  if (result.error) throw restaurantWebsiteErrorFromMessage(result.error.message);
  return result.data;
}

async function rpc(client: RestaurantWebsiteDb, name: string, args: Record<string, unknown>): Promise<unknown> {
  return checked(await client.rpc(name, args));
}

function readContext(data: unknown): RestaurantWebsiteContext | null {
  const row = asRecord(data);
  if (!row || typeof row.companyId !== "string" || typeof row.slug !== "string") return null;
  const minutes = typeof row.cartTtlMinutes === "number" ? row.cartTtlMinutes : Number(row.cartTtlMinutes);
  return {
    companyId: row.companyId,
    slug: row.slug,
    cartTtlMinutes: Number.isFinite(minutes) ? minutes : 60,
    defaultLanguage: typeof row.defaultLanguage === "string" ? row.defaultLanguage : null,
    currency: typeof row.currency === "string" && /^[A-Z]{3}$/.test(row.currency.trim().toUpperCase())
      ? row.currency.trim().toUpperCase()
      : "",
  };
}

function readSession(data: unknown): WebsiteCheckoutSession | null {
  const row = asRecord(data);
  if (!row || typeof row.id !== "string" || typeof row.company_id !== "string") return null;
  const expiresAt = asIso(row.expires_at);
  if (!expiresAt || typeof row.csrf_secret !== "string" || typeof row.session_token_hash !== "string") return null;
  if (typeof row.website_slug !== "string") return null;
  return {
    id: row.id,
    companyId: row.company_id,
    websiteSlug: row.website_slug,
    branchId: typeof row.branch_id === "string" ? row.branch_id : null,
    cartId: typeof row.cart_id === "string" ? row.cart_id : null,
    csrfSecret: row.csrf_secret,
    tokenHash: row.session_token_hash,
    expiresAt,
    orderId: typeof row.order_id === "string" ? row.order_id : null,
  };
}

function readCreatedCart(data: unknown): CreatedWebsiteCart {
  const row = asRecord(data);
  if (!row || typeof row.id !== "string" || typeof row.company_id !== "string" || typeof row.branch_id !== "string") {
    throw restaurantWebsiteErrorFromMessage("unavailable");
  }
  return {
    id: row.id,
    companyId: row.company_id,
    branchId: row.branch_id,
    sessionKey: typeof row.session_key === "string" ? row.session_key : null,
  };
}

export function createSupabaseRestaurantWebsiteStore(client: RestaurantWebsiteDb): RestaurantWebsiteStore {
  return {
    async serviceContext(slug) {
      return readContext(await rpc(client, "restaurant_website_service_context", { p_slug: slug }));
    },

    async menu(slug, language, branchId) {
      return rpc(client, "website_public_restaurant_menu", {
        p_slug: slug,
        p_language: language,
        p_branch_id: branchId,
      });
    },

    async insertSession(input) {
      checked(await client.from("restaurant_website_checkout_sessions").insert({
        id: input.id,
        company_id: input.companyId,
        website_slug: input.websiteSlug,
        session_token_hash: input.tokenHash,
        csrf_secret: input.csrfSecret,
        expires_at: input.expiresAt,
      }));
    },

    async findSessionByHash(tokenHash) {
      const result = await client
        .from("restaurant_website_checkout_sessions")
        .select("id, company_id, website_slug, branch_id, cart_id, csrf_secret, session_token_hash, expires_at, order_id")
        .eq("session_token_hash", tokenHash)
        .maybeSingle();
      return readSession(checked(result));
    },

    async holdingBranch(companyId) {
      const branchId = await rpc(client, "restaurant_website_holding_branch", { p_company_id: companyId });
      if (typeof branchId !== "string" || !branchId) {
        throw restaurantWebsiteErrorFromMessage("branch_not_accepting");
      }
      return branchId;
    },

    async branchInCompany(companyId, branchId) {
      const result = await client
        .from("branches")
        .select("id")
        .eq("id", branchId)
        .eq("company_id", companyId)
        .is("deleted_at", null)
        .maybeSingle();
      const row = asRecord(checked(result));
      return Boolean(row?.id);
    },

    async cartCreate(branchId, sessionId) {
      return readCreatedCart(await rpc(client, "restaurant_cart_create", {
        p_branch_id: branchId,
        p_source_channel: "website",
        p_session_key: sessionId,
        p_content_language: null,
      }));
    },

    async bindCart(input) {
      const result = await client
        .from("restaurant_website_checkout_sessions")
        .update({ branch_id: input.branchId, cart_id: input.cartId, updated_at: new Date().toISOString() })
        .eq("id", input.sessionId)
        .eq("company_id", input.companyId)
        .eq("session_token_hash", input.tokenHash)
        .is("cart_id", null);
      return rowsOf(checked(result)).length > 0;
    },

    async rebindCart(input) {
      const result = await client
        .from("restaurant_website_checkout_sessions")
        .update({ branch_id: input.branchId, cart_id: input.cartId, updated_at: new Date().toISOString() })
        .eq("id", input.sessionId)
        .eq("company_id", input.companyId)
        .eq("session_token_hash", input.tokenHash);
      return rowsOf(checked(result)).length > 0;
    },

    async cartGet(cartId, sessionKey) {
      return rpc(client, "restaurant_cart_get", { p_cart_id: cartId, p_session_key: sessionKey });
    },

    async cartAddItem(input) {
      await rpc(client, "restaurant_cart_add_item", {
        p_cart_id: input.cartId,
        p_product_id: input.productId,
        p_quantity: input.quantity,
        p_variant_id: input.variantId,
        p_modifier_ids: input.modifierIds,
        p_special_instructions: input.specialInstructions,
        p_item_notes: input.itemNotes,
        p_session_key: input.sessionKey,
      });
    },

    async cartUpdateItem(input) {
      await rpc(client, "restaurant_cart_update_item", {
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

    async cartRemoveItem(cartId, itemId, sessionKey) {
      await rpc(client, "restaurant_cart_remove_item", {
        p_cart_id: cartId,
        p_item_id: itemId,
        p_session_key: sessionKey,
      });
    },

    async cartSetFulfillment(input) {
      await rpc(client, "restaurant_cart_set_fulfillment", {
        p_cart_id: input.cartId,
        p_method: input.method,
        p_delivery_zone_id: input.deliveryZoneId,
        p_delivery_address: input.deliveryAddress,
        p_session_key: input.sessionKey,
      });
    },

    async cartRouteFulfillment(input) {
      const routed = asRecord(await rpc(client, "restaurant_website_route_fulfillment", {
        p_cart_id: input.cartId,
        p_session_key: input.sessionKey,
        p_method: input.method,
        p_delivery_address: input.deliveryAddress,
      }));
      const cartId = typeof routed?.cartId === "string" ? routed.cartId : typeof routed?.cart_id === "string" ? routed.cart_id : null;
      const branchId = typeof routed?.branchId === "string" ? routed.branchId : typeof routed?.branch_id === "string" ? routed.branch_id : null;
      if (!cartId || !branchId) throw restaurantWebsiteErrorFromMessage("unavailable");
      return { cartId, branchId };
    },

    async cartAssignFulfillment(input) {
      const assigned = asRecord(await rpc(client, "restaurant_website_assign_fulfillment", {
        p_cart_id: input.cartId,
        p_session_key: input.sessionKey,
        p_method: input.method,
        p_delivery_zone_id: input.deliveryZoneId,
        p_delivery_address: input.deliveryAddress,
      }));
      const cartId = typeof assigned?.cartId === "string" ? assigned.cartId : typeof assigned?.cart_id === "string" ? assigned.cart_id : null;
      const branchId = typeof assigned?.branchId === "string" ? assigned.branchId : typeof assigned?.branch_id === "string" ? assigned.branch_id : null;
      if (!cartId || !branchId) throw restaurantWebsiteErrorFromMessage("unavailable");
      return { cartId, branchId };
    },

    async cartSetGuest(cartId, sessionKey, guestContact) {
      await rpc(client, "restaurant_cart_set_guest_contact", {
        p_cart_id: cartId,
        p_guest_contact: guestContact,
        p_session_key: sessionKey,
      });
    },

    async cartPrice(cartId, sessionKey) {
      return rpc(client, "restaurant_cart_price", { p_cart_id: cartId, p_session_key: sessionKey });
    },

    async orderConfirm(cartId, idempotencyKey, sessionKey, paymentMethod) {
      const fn = paymentMethod === "online" ? "restaurant_order_confirm_online" : "restaurant_order_confirm";
      const row = asRecord(await rpc(client, fn, {
        p_cart_id: cartId,
        p_idempotency_key: idempotencyKey,
        p_session_key: sessionKey,
      }));
      if (!row) throw restaurantWebsiteErrorFromMessage("unavailable");
      const orderId = typeof row.id === "string" ? row.id : null;
      if (orderId) await attachWebsiteOrderCustomer(client, orderId);
      return row;
    },

    async orderPayment(companyId, orderNumber) {
      const order = asRecord(checked(await client
        .from("restaurant_orders")
        .select("id, payment_method")
        .eq("company_id", companyId)
        .eq("order_number", orderNumber)
        .maybeSingle()));
      if (!order) return null;
      const paid = rowsOf(checked(await client
        .from("restaurant_payment_attempts")
        .select("paid_at")
        .eq("company_id", companyId)
        .eq("order_id", order.id)
        .eq("status", "paid")
        .order("paid_at", { ascending: true })));
      return {
        method: typeof order.payment_method === "string" ? order.payment_method : "cash",
        paidAt: asIso(paid[0]?.paid_at),
      };
    },

    async orderConfirmOnline(cartId, idempotencyKey, sessionKey) {
      const row = asRecord(await rpc(client, "restaurant_order_confirm_online", {
        p_cart_id: cartId,
        p_idempotency_key: idempotencyKey,
        p_session_key: sessionKey,
      }));
      if (!row) throw restaurantWebsiteErrorFromMessage("unavailable");
      const orderId = typeof row.id === "string" ? row.id : null;
      if (orderId) await attachWebsiteOrderCustomer(client, orderId);
      return row;
    },

    async branchOnlinePaymentEnabled(branchId, companyId) {
      const result = await client
        .from("restaurant_branch_settings")
        .select("online_payment_enabled")
        .eq("branch_id", branchId)
        .eq("company_id", companyId)
        .maybeSingle();
      if (result.error) throw restaurantWebsiteErrorFromMessage("unavailable");
      return asRecord(result.data)?.online_payment_enabled === true;
    },

    async orderItems(orderId, companyId) {
      const result = await client
        .from("restaurant_order_items")
        .select("product_name, quantity, sort_order")
        .eq("order_id", orderId)
        .eq("company_id", companyId)
        .order("sort_order", { ascending: true });
      return rowsOf(checked(result)).map((row) => ({
        name: typeof row.product_name === "string" ? row.product_name : "",
        quantity: typeof row.quantity === "number" ? row.quantity : Number(row.quantity),
      }));
    },

    async branchName(branchId, companyId) {
      const result = await client
        .from("branches")
        .select("name")
        .eq("id", branchId)
        .eq("company_id", companyId)
        .maybeSingle();
      const row = asRecord(checked(result));
      return typeof row?.name === "string" ? row.name : null;
    },

    async attachOrder(input) {
      const patch: Record<string, unknown> = {
        order_id: input.orderId,
        updated_at: new Date().toISOString(),
      };
      if (input.trackingTokenHash) patch.tracking_token_hash = input.trackingTokenHash;
      checked(await client
        .from("restaurant_website_checkout_sessions")
        .update(patch)
        .eq("id", input.sessionId)
        .eq("company_id", input.companyId)
        .eq("session_token_hash", input.tokenHash));
    },

    async insertTrackingToken(input) {
      const result = await client.from("restaurant_order_tracking_tokens").insert({
        order_id: input.orderId,
        company_id: input.companyId,
        token_hash: input.tokenHash,
        expires_at: input.expiresAt,
      });
      if (result.error) {
        if (/duplicate key|unique constraint/i.test(result.error.message)) return "exists";
        throw restaurantWebsiteErrorFromMessage(result.error.message);
      }
      return "inserted";
    },

    async track(slug, orderRef, token) {
      return rpc(client, "website_public_restaurant_order_track", {
        p_slug: slug,
        p_order_ref: orderRef,
        p_tracking_token: token,
      });
    },
  };
}
