import { randomUUID } from "node:crypto";
import { RESTAURANT_WEBSITE_DEFAULT_TTL_MINUTES, RESTAURANT_WEBSITE_TRACKING_TTL_MS } from "./public-restaurant-website-config.js";
import { RestaurantPaymentError } from "../restaurant-payments/restaurant-payment-service.js";
import { RestaurantWebsiteError } from "./restaurant-website-errors.js";
import type { RestaurantWebsiteStore, WebsiteCheckoutSession } from "./restaurant-website-store.js";
import {
  generateRestaurantWebsiteSecret,
  hashRestaurantWebsiteToken,
  normalizeWebsiteSlug,
  restaurantWebsiteSecretsMatch,
} from "./session-token.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RestaurantWebsiteProof = {
  slug: unknown;
  cookieToken: string | null;
  csrfToken: string | null;
};

export type RestaurantWebsiteService = {
  openSession(slug: unknown, nowMs?: number): Promise<{
    sessionId: string;
    csrfToken: string;
    expiresAt: string;
    cookieToken: string;
  }>;
  menu(slug: unknown, language: unknown, branchId: unknown): Promise<unknown>;
  createCart(proof: RestaurantWebsiteProof, branchId: unknown): Promise<{ cart: unknown }>;
  changeItems(proof: RestaurantWebsiteProof, body: Record<string, unknown>): Promise<{ cart: unknown }>;
  setFulfillment(proof: RestaurantWebsiteProof, body: Record<string, unknown>): Promise<{ cart: unknown }>;
  setGuest(proof: RestaurantWebsiteProof, body: Record<string, unknown>): Promise<{ cart: unknown }>;
  price(proof: RestaurantWebsiteProof): Promise<{ pricing: unknown }>;
  confirm(proof: RestaurantWebsiteProof, body: Record<string, unknown>, nowMs?: number): Promise<{
    order: unknown;
    trackingToken: string | null;
    checkoutUrl: string | null;
    paymentLinkUnavailable: boolean;
    paymentError: string | null;
  }>;
  track(slug: unknown, orderRef: unknown, token: unknown): Promise<unknown>;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function requireSlug(value: unknown): string {
  const slug = normalizeWebsiteSlug(value);
  if (!slug) throw new RestaurantWebsiteError(400, "invalid_slug");
  return slug;
}

function optionalUuid(value: unknown, code: string): string | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new RestaurantWebsiteError(400, code);
  }
  return value;
}

function requireUuid(value: unknown, code: string): string {
  const id = optionalUuid(value, code);
  if (!id) throw new RestaurantWebsiteError(400, code);
  return id;
}

function optionalText(value: unknown, max: number, code: string): string | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string") throw new RestaurantWebsiteError(400, code);
  const text = value.trim();
  if (!text) return null;
  if (text.length > max) throw new RestaurantWebsiteError(400, code);
  return text;
}

function readQuantity(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 99) {
    throw new RestaurantWebsiteError(400, "invalid_quantity");
  }
  return value;
}

function readModifierIds(value: unknown): string[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 20) {
    throw new RestaurantWebsiteError(400, "modifier_forbidden");
  }
  return [...new Set(value.map((entry) => requireUuid(entry, "modifier_forbidden")))];
}

function readLanguage(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string") return null;
  const language = value.trim().toLowerCase();
  return language === "ar" || language === "en" || language === "de" ? language : null;
}

function readGuest(value: unknown): { name: string | null; phone: string | null; email: string | null } {
  const record = asRecord(value);
  if (!record) throw new RestaurantWebsiteError(400, "invalid_guest_contact");
  const email = optionalText(record.email, 200, "invalid_guest_contact");
  if (email && !/^[^@\s]+@[^@\s]+$/.test(email)) {
    throw new RestaurantWebsiteError(400, "invalid_guest_contact");
  }
  return {
    name: optionalText(record.name, 120, "invalid_guest_contact"),
    phone: optionalText(record.phone, 30, "invalid_guest_contact"),
    email,
  };
}

function readAddress(value: unknown): Record<string, string | number | boolean> | null {
  if (value == null) return null;
  const record = asRecord(value);
  if (!record) throw new RestaurantWebsiteError(400, "invalid_delivery_address");
  const address: Record<string, string | number | boolean> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (key === "companyId" || key === "company_id" || key === "price" || key === "total") continue;
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/.test(key)) {
      throw new RestaurantWebsiteError(400, "invalid_delivery_address");
    }
    if (typeof entry === "string") {
      if (entry.length > 300) throw new RestaurantWebsiteError(400, "invalid_delivery_address");
      address[key] = entry;
    } else if (typeof entry === "number" && Number.isFinite(entry)) {
      address[key] = entry;
    } else if (typeof entry === "boolean") {
      address[key] = entry;
    } else if (entry != null) {
      throw new RestaurantWebsiteError(400, "invalid_delivery_address");
    }
  }
  if (Object.keys(address).length > 12) throw new RestaurantWebsiteError(400, "invalid_delivery_address");
  return Object.keys(address).length > 0 ? address : null;
}

function readCoordinate(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

function readFulfillment(body: Record<string, unknown>): {
  method: "pickup" | "delivery";
  deliveryZoneId: string | null;
  deliveryAddress: Record<string, string | number | boolean>;
} {
  const source = asRecord(body.fulfillment) ?? body;
  const method = source.method;
  if (method !== "pickup" && method !== "delivery") {
    throw new RestaurantWebsiteError(400, "invalid_fulfillment_method");
  }
  const deliveryAddress = readAddress(source.deliveryAddress ?? source.delivery_address);
  const latitude = readCoordinate(deliveryAddress?.latitude);
  const longitude = readCoordinate(deliveryAddress?.longitude);
  const deliveryZoneId = optionalUuid(source.deliveryZoneId ?? source.delivery_zone_id, "delivery_zone_required");
  if (method === "delivery") {
    if (!deliveryZoneId) throw new RestaurantWebsiteError(400, "delivery_zone_required");
    if (!deliveryAddress || typeof deliveryAddress.line1 !== "string" || !deliveryAddress.line1.trim()) {
      throw new RestaurantWebsiteError(400, "invalid_delivery_address");
    }
  }
  const address = deliveryAddress
    ? {
      ...deliveryAddress,
      ...(latitude != null ? { latitude } : {}),
      ...(longitude != null ? { longitude } : {}),
    }
    : null;
  return {
    method,
    deliveryZoneId: method === "delivery" ? deliveryZoneId : null,
    deliveryAddress: address ?? {},
  };
}

function readIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || !/^[\x21-\x7E]{8,200}$/.test(value)) {
    throw new RestaurantWebsiteError(400, "invalid_idempotency_key");
  }
  return value;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function asIso(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  return null;
}

function publicCart(payload: unknown): Record<string, unknown> {
  const body = asRecord(payload);
  const cart = asRecord(body?.cart);
  if (!cart || typeof cart.id !== "string") throw new RestaurantWebsiteError(503, "unavailable");
  const items = Array.isArray(body?.items) ? body.items : [];
  return {
    id: cart.id,
    branchId: cart.branch_id ?? null,
    status: cart.status ?? null,
    expiresAt: asIso(cart.expires_at),
    currency: typeof cart.currency === "string" ? cart.currency.trim() : null,
    fulfillmentMethod: cart.fulfillment_method ?? null,
    deliveryZoneId: cart.delivery_zone_id ?? null,
    deliveryAddress: cart.delivery_address ?? null,
    contentLanguage: cart.content_language ?? null,
    guestContact: cart.guest_contact ?? null,
    items: items.map((entry) => {
      const item = asRecord(entry) ?? {};
      return {
        id: item.id ?? null,
        productId: item.product_id ?? null,
        quantity: asNumber(item.quantity),
        variantId: item.variant_id ?? null,
        modifierIds: Array.isArray(item.modifier_ids) ? item.modifier_ids : [],
        specialInstructions: item.special_instructions ?? null,
        itemNotes: item.item_notes ?? null,
      };
    }),
  };
}

function ttlMinutes(value: number): number {
  if (!Number.isInteger(value) || value <= 0) return RESTAURANT_WEBSITE_DEFAULT_TTL_MINUTES;
  return Math.min(value, 7 * 24 * 60);
}

export function createPublicRestaurantWebsiteService(
  store: RestaurantWebsiteStore,
  payments?: {
    createPaymentLink(input: {
      companyId: string;
      orderId: string;
    }): Promise<{ checkoutUrl: string; paymentStatus: string }>;
  },
): RestaurantWebsiteService {
  async function requireSession(proof: RestaurantWebsiteProof): Promise<WebsiteCheckoutSession> {
    const slug = requireSlug(proof.slug);
    const cookie = proof.cookieToken;
    if (!cookie || cookie.length < 32 || cookie.length > 256 || /\s/.test(cookie)) {
      throw new RestaurantWebsiteError(401, "session_required");
    }
    const session = await store.findSessionByHash(hashRestaurantWebsiteToken(cookie));
    if (!session) throw new RestaurantWebsiteError(401, "session_required");
    if (Date.parse(session.expiresAt) <= Date.now()) throw new RestaurantWebsiteError(401, "session_expired");
    if (session.websiteSlug !== slug) throw new RestaurantWebsiteError(403, "session_slug_mismatch");
    if (!proof.csrfToken || !restaurantWebsiteSecretsMatch(proof.csrfToken, session.csrfSecret)) {
      throw new RestaurantWebsiteError(403, "csrf_invalid");
    }
    const live = await store.serviceContext(session.websiteSlug);
    if (!live || live.companyId !== session.companyId) {
      throw new RestaurantWebsiteError(404, "website_unavailable");
    }
    return session;
  }

  async function requireCart(session: WebsiteCheckoutSession): Promise<string> {
    if (!session.cartId) throw new RestaurantWebsiteError(409, "cart_required");
    return session.cartId;
  }

  async function cartView(session: WebsiteCheckoutSession): Promise<{ cart: unknown }> {
    const cartId = await requireCart(session);
    return { cart: publicCart(await store.cartGet(cartId, session.id)) };
  }

  async function applyWebsiteFulfillment(
    session: WebsiteCheckoutSession,
    fulfillment: ReturnType<typeof readFulfillment>,
  ): Promise<void> {
    const cartId = await requireCart(session);
    const latitude = readCoordinate(fulfillment.deliveryAddress.latitude);
    const longitude = readCoordinate(fulfillment.deliveryAddress.longitude);
    if (latitude == null || longitude == null) {
      throw new RestaurantWebsiteError(400, "delivery_location_required");
    }
    const routed = fulfillment.method === "delivery" && fulfillment.deliveryZoneId
      ? await store.cartAssignFulfillment({
        cartId,
        sessionKey: session.id,
        method: fulfillment.method,
        deliveryZoneId: fulfillment.deliveryZoneId,
        deliveryAddress: fulfillment.deliveryAddress,
      })
      : await store.cartRouteFulfillment({
        cartId,
        sessionKey: session.id,
        method: fulfillment.method,
        deliveryAddress: fulfillment.deliveryAddress,
      });
    if (routed.cartId !== session.cartId || routed.branchId !== session.branchId) {
      const rebound = await store.rebindCart({
        sessionId: session.id,
        companyId: session.companyId,
        tokenHash: session.tokenHash,
        branchId: routed.branchId,
        cartId: routed.cartId,
      });
      if (!rebound) throw new RestaurantWebsiteError(409, "cart_exists");
      session.cartId = routed.cartId;
      session.branchId = routed.branchId;
    }
  }

  return {
    async openSession(slugValue, nowMs = Date.now()) {
      const slug = requireSlug(slugValue);
      const context = await store.serviceContext(slug);
      if (!context || context.slug !== slug) throw new RestaurantWebsiteError(404, "website_unavailable");
      const minutes = ttlMinutes(context.cartTtlMinutes);
      const expiresAt = new Date(nowMs + minutes * 60_000).toISOString();
      const id = randomUUID();
      const cookieToken = generateRestaurantWebsiteSecret();
      const csrfToken = generateRestaurantWebsiteSecret();
      await store.insertSession({
        id,
        companyId: context.companyId,
        websiteSlug: context.slug,
        tokenHash: hashRestaurantWebsiteToken(cookieToken),
        csrfSecret: csrfToken,
        expiresAt,
      });
      return { sessionId: id, csrfToken, expiresAt, cookieToken };
    },

    async menu(slugValue, language, branchValue) {
      const slug = requireSlug(slugValue);
      const requested = optionalUuid(branchValue, "invalid_branch");
      let branchId = requested;
      if (!branchId) {
        const context = await store.serviceContext(slug);
        if (!context || context.slug !== slug) throw new RestaurantWebsiteError(404, "website_unavailable");
        try {
          branchId = await store.holdingBranch(context.companyId);
        } catch {
          branchId = null;
        }
      }
      const menu = await store.menu(slug, readLanguage(language), branchId);
      if (menu == null) throw new RestaurantWebsiteError(404, "website_unavailable");
      return menu;
    },

    async createCart(proof, branchValue) {
      const session = await requireSession(proof);
      if (session.cartId) return cartView(session);
      const requested = optionalUuid(branchValue, "invalid_branch");
      const branchId = requested ?? await store.holdingBranch(session.companyId);
      const owned = await store.branchInCompany(session.companyId, branchId);
      if (!owned) throw new RestaurantWebsiteError(400, "branch_not_found");
      const created = await store.cartCreate(branchId, session.id);
      if (created.companyId !== session.companyId || created.branchId !== branchId || created.sessionKey !== session.id) {
        throw new RestaurantWebsiteError(403, "cart_forbidden");
      }
      const bound = await store.bindCart({
        sessionId: session.id,
        companyId: session.companyId,
        tokenHash: session.tokenHash,
        branchId,
        cartId: created.id,
      });
      if (!bound) throw new RestaurantWebsiteError(409, "cart_exists");
      session.cartId = created.id;
      session.branchId = branchId;
      return cartView(session);
    },

    async changeItems(proof, body) {
      const session = await requireSession(proof);
      const cartId = await requireCart(session);
      const action = body.action;
      if (action === "add") {
        await store.cartAddItem({
          cartId,
          sessionKey: session.id,
          productId: requireUuid(body.productId, "not_restaurant_menu"),
          quantity: readQuantity(body.quantity),
          variantId: optionalUuid(body.variantId, "variant_forbidden"),
          modifierIds: readModifierIds(body.modifierIds),
          specialInstructions: optionalText(body.specialInstructions, 500, "invalid_request"),
          itemNotes: optionalText(body.itemNotes, 500, "invalid_request"),
        });
      } else if (action === "update") {
        await store.cartUpdateItem({
          cartId,
          itemId: requireUuid(body.itemId, "item_not_found"),
          sessionKey: session.id,
          quantity: readQuantity(body.quantity),
          variantId: optionalUuid(body.variantId, "variant_forbidden"),
          modifierIds: readModifierIds(body.modifierIds),
          specialInstructions: optionalText(body.specialInstructions, 500, "invalid_request"),
          itemNotes: optionalText(body.itemNotes, 500, "invalid_request"),
        });
      } else if (action === "remove") {
        await store.cartRemoveItem(cartId, requireUuid(body.itemId, "item_not_found"), session.id);
      } else {
        throw new RestaurantWebsiteError(400, "invalid_request");
      }
      return cartView(session);
    },

    async setFulfillment(proof, body) {
      const session = await requireSession(proof);
      await applyWebsiteFulfillment(session, readFulfillment(body));
      return cartView(session);
    },

    async setGuest(proof, body) {
      const session = await requireSession(proof);
      const cartId = await requireCart(session);
      await store.cartSetGuest(cartId, session.id, readGuest(body.guestContact ?? body));
      return cartView(session);
    },

    async price(proof) {
      const session = await requireSession(proof);
      const cartId = await requireCart(session);
      return { pricing: await store.cartPrice(cartId, session.id) };
    },

    async confirm(proof, body, nowMs = Date.now()) {
      const session = await requireSession(proof);
      const cartId = await requireCart(session);
      const idempotencyKey = readIdempotencyKey(body.idempotencyKey);
      const paymentMethod = body.paymentMethod === "online" ? "online" : "cash";
      if (paymentMethod === "online" && !payments) {
        throw new RestaurantWebsiteError(409, "payment_unavailable");
      }
      let raw = await store.cartGet(cartId, session.id);
      const status = asRecord(asRecord(raw)?.cart)?.status;
      if (status === "open") {
        if (body.fulfillment != null || body.method != null) {
          await applyWebsiteFulfillment(session, readFulfillment(body));
        }
        const liveCartId = await requireCart(session);
        if (body.guestContact != null) {
          await store.cartSetGuest(liveCartId, session.id, readGuest(body.guestContact));
        }
        raw = await store.cartGet(liveCartId, session.id);
      }
      if (paymentMethod === "online") {
        const cartBranch = asRecord(asRecord(raw)?.cart)?.branch_id;
        const branchIdForPay = typeof cartBranch === "string" ? cartBranch : session.branchId;
        if (!branchIdForPay || !(await store.branchOnlinePaymentEnabled(branchIdForPay, session.companyId))) {
          throw new RestaurantWebsiteError(409, "payment_unavailable");
        }
      }
      const order = await store.orderConfirm(await requireCart(session), idempotencyKey, session.id, paymentMethod);
      const orderId = typeof order.id === "string" ? order.id : null;
      if (!orderId) throw new RestaurantWebsiteError(503, "unavailable");
      const trackingToken = generateRestaurantWebsiteSecret();
      const trackingHash = hashRestaurantWebsiteToken(trackingToken);
      const minted = await store.insertTrackingToken({
        orderId,
        companyId: session.companyId,
        tokenHash: trackingHash,
        expiresAt: new Date(nowMs + RESTAURANT_WEBSITE_TRACKING_TTL_MS).toISOString(),
      });
      await store.attachOrder({
        sessionId: session.id,
        companyId: session.companyId,
        tokenHash: session.tokenHash,
        orderId,
        trackingTokenHash: minted === "inserted" ? trackingHash : null,
      });
      const branchId = typeof order.branch_id === "string" ? order.branch_id : session.branchId;
      const [items, branchName] = await Promise.all([
        store.orderItems(orderId, session.companyId),
        branchId ? store.branchName(branchId, session.companyId) : Promise.resolve(null),
      ]);
      const confirmed = {
        order: {
          orderNumber: order.order_number ?? null,
          status: order.status ?? null,
          fulfillmentStatus: order.fulfillment_status ?? null,
          paymentStatus: order.payment_status ?? null,
          fulfillmentMethod: order.fulfillment_method ?? null,
          branchName,
          currency: typeof order.currency === "string" ? order.currency.trim() : null,
          subtotal: asNumber(order.subtotal),
          deliveryFee: asNumber(order.delivery_fee),
          taxAmount: asNumber(order.tax_amount),
          total: asNumber(order.total),
          items,
        },
        trackingToken: minted === "inserted" ? trackingToken : null,
        checkoutUrl: null as string | null,
        paymentLinkUnavailable: false,
        paymentError: null as string | null,
      };
      if (paymentMethod === "online") {
        if (!payments) {
          confirmed.paymentLinkUnavailable = true;
        } else {
          try {
            const link = await payments.createPaymentLink({
              companyId: session.companyId,
              orderId,
            });
            confirmed.checkoutUrl = link.checkoutUrl;
            confirmed.order.paymentStatus = link.paymentStatus;
          } catch (error) {
            confirmed.checkoutUrl = null;
            confirmed.paymentLinkUnavailable = true;
            if (error instanceof RestaurantPaymentError && error.code === "currency_unsupported") {
              confirmed.paymentError = "currency_unsupported";
            }
          }
        }
      }
      return confirmed;
    },

    async track(slugValue, orderRef, token) {
      const slug = requireSlug(slugValue);
      if (typeof orderRef !== "string" || !orderRef.trim() || orderRef.trim().length > 80) {
        throw new RestaurantWebsiteError(404, "order_not_found");
      }
      if (typeof token !== "string" || token.length < 32 || token.length > 256) {
        throw new RestaurantWebsiteError(404, "order_not_found");
      }
      const order = await store.track(slug, orderRef.trim(), token);
      if (order == null) throw new RestaurantWebsiteError(404, "order_not_found");
      const tracked = asRecord(order);
      if (!tracked || !store.orderPayment) return order;
      const context = await store.serviceContext(slug);
      const facts = context ? await store.orderPayment(context.companyId, orderRef.trim()) : null;
      if (!facts) return order;
      return {
        ...tracked,
        payment: {
          method: facts.method,
          status: tracked.paymentStatus ?? null,
          paidAt: tracked.paymentStatus === "paid" ? facts.paidAt : null,
          receiptAvailable: tracked.paymentStatus === "paid",
        },
      };
    },
  };
}
