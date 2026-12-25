/**
 * Conversational restaurant ordering on top of the Phase 4 cart and order RPCs.
 * Every price, total and order status in a result comes from the server.
 */
import { randomBytes } from "node:crypto";
import {
  RESTAURANT_ORDER_ERROR_REASONS,
  RestaurantOrderError,
  type RestaurantBranch,
  type RestaurantCart,
  type RestaurantChannelOrdering,
  type RestaurantContentLanguage,
  type RestaurantFulfillmentMethod,
  type RestaurantGuestContact,
  type RestaurantMenu,
  type RestaurantMenuItem,
  type RestaurantOrderContext,
  type RestaurantOrderContextUpsert,
  type RestaurantOrderSnapshot,
  type RestaurantOrderToolPorts,
  type RestaurantSourceChannel,
} from "./restaurant-order-ports.js";
import {
  RESTAURANT_CONTENT_LANGUAGES,
  RESTAURANT_MENU_BROWSE_LIMIT,
  RESTAURANT_ORDER_INSTRUCTION,
} from "./restaurant-order-tool-definitions.js";

export type RestaurantConversationRef = {
  companyId: string;
  conversationId: string;
  /** Server-loaded customer texts. Never copied from model arguments. */
  conversationTexts?: readonly string[];
};

/** Detect ar / en / de from the latest customer message. Egyptian Arabic uses Arabic script. */
export function detectRestaurantContentLanguage(
  texts: readonly string[] | undefined,
): RestaurantContentLanguage | null {
  const latest = [...(texts ?? [])].reverse().find((text) => text.trim().length > 0);
  if (!latest) return null;
  if (/[\u0600-\u06FF]/.test(latest)) return "ar";
  const lower = latest.toLowerCase();
  if (/[äöüß]/.test(lower) || /\b(und|bitte|ich|nicht|eine|der|die|das|bestellen)\b/.test(lower)) {
    return "de";
  }
  if (/[a-z]/.test(lower)) return "en";
  return null;
}
export type RestaurantToolResult = Record<string, unknown>;

type Session = RestaurantConversationRef & {
  sourceChannel: RestaurantSourceChannel;
  ordering: RestaurantChannelOrdering;
  context: RestaurantOrderContext;
};

type Failure = { success: false; code: string; reason: string } & Record<string, unknown>;

const LOCAL_REASONS: Readonly<Record<string, string>> = {
  restaurant_ordering_disabled: "Restaurant ordering is not enabled on this channel.",
  restaurant_branch_required: "The customer does not choose a branch. Ask for a precise delivery location when delivery is requested.",
  restaurant_branch_not_available: "That branch cannot take orders on this channel.",
  restaurant_branch_locked: "The customer does not choose or switch a branch.",
  restaurant_branch_change_requires_confirmation:
    "The dedicated branch for this channel changed. Continue with the channel branch. Do not ask the customer to choose a branch.",
  restaurant_branch_selection_disabled: "The customer does not choose a branch.",
  restaurant_precise_location_required:
    "Please share your location or drop a precise map pin. A typed address alone is not enough to assign a branch.",
  restaurant_out_of_coverage: "Sorry, your area is currently outside our delivery coverage.",
  restaurant_pickup_out_of_coverage: "Sorry, pickup is not available for your area.",
  restaurant_summary_required:
    "Present the complete order summary and ask the customer to confirm before creating the order.",
  restaurant_summary_changed:
    "The cart, branch, address, or total changed. Show the updated summary and ask the customer to confirm again.",
  restaurant_payment_method_required: "Ask whether the customer wants cash or online payment.",
  restaurant_menu_unavailable: "The menu is not available right now.",
  restaurant_item_unavailable: "That dish is not available at this branch.",
  restaurant_cart_missing: "There is no open cart yet.",
  restaurant_delivery_address_required: "Ask the customer for the delivery address.",
  restaurant_contact_required: "Provide at least a name, phone or email.",
  restaurant_language_unsupported: "Supported languages are Arabic, English and German.",
  restaurant_confirmation_required:
    "Show the server summary and get an explicit yes from the customer before confirming.",
  restaurant_payment_unavailable:
    "Online payment is not available for this restaurant. Offer cash when the branch allows it. Never claim the order is paid.",
  restaurant_tool_unavailable: "This restaurant action is not available for this employee.",
  invalid_status_transition: "This order can no longer be cancelled under the restaurant order rules.",
  order_not_found: "That restaurant order was not found for this conversation.",
};

function fail(code: string, extra: Record<string, unknown> = {}): Failure {
  return {
    success: false,
    code,
    reason:
      LOCAL_REASONS[code] ??
      RESTAURANT_ORDER_ERROR_REASONS[code] ??
      "The restaurant system rejected the request.",
    ...extra,
  };
}

function isFailure(value: object): value is Failure {
  return "success" in value && value.success === false;
}

/** Turns coded rejections into results and attaches the instruction to every result. */
async function respond(work: () => Promise<RestaurantToolResult>): Promise<RestaurantToolResult> {
  try {
    const payload = await work();
    if (payload.success === false) {
      console.warn("[restaurant-order] tool rejected", { code: payload.code });
    } else {
      console.info("[restaurant-order] tool executed");
    }
    return { ...payload, instruction: RESTAURANT_ORDER_INSTRUCTION };
  } catch (error) {
    if (!(error instanceof RestaurantOrderError)) throw error;
    console.warn("[restaurant-order] authorization or restaurant rejection", { code: error.code });
    return { ...fail(error.code), instruction: RESTAURANT_ORDER_INSTRUCTION };
  }
}

async function retryOrderCustomerAttach(
  ports: RestaurantOrderToolPorts,
  session: Session,
  orderId: string,
): Promise<void> {
  if (!ports.attachOrderCustomer) return;
  await ports.attachOrderCustomer({
    companyId: session.companyId,
    conversationId: session.conversationId,
    orderId,
  });
}

function contextKeys(context: RestaurantOrderContext): RestaurantOrderContextUpsert {
  return {
    companyId: context.companyId,
    conversationId: context.conversationId,
    companyChannelId: context.companyChannelId,
    sourceChannel: context.sourceChannel,
    sessionKey: context.sessionKey,
  };
}

function dedicatedBranchId(ordering: RestaurantChannelOrdering): string | null {
  return ordering.branchMode === "dedicated" ? ordering.dedicatedBranchId : null;
}

async function openSession(
  ports: RestaurantOrderToolPorts,
  ref: RestaurantConversationRef,
): Promise<Session | Failure> {
  const ids = { companyId: ref.companyId, conversationId: ref.conversationId };
  const channel = await ports.loadConversationChannel(ids);
  const { sourceChannel, companyChannelId } = channel;
  if (!sourceChannel || !companyChannelId) return fail("restaurant_ordering_disabled");

  const ordering = await ports.getChannelOrdering({ companyId: ref.companyId, companyChannelId });
  if (!ordering?.enabled) return fail("restaurant_ordering_disabled");

  const dedicated = dedicatedBranchId(ordering);
  let context = await ports.getContext(ids);
  if (!context) {
    context = await ports.upsertContext({
      ...ids,
      companyChannelId,
      sourceChannel,
      sessionKey: randomBytes(32).toString("hex"),
      ...(dedicated ? { branchId: dedicated } : {}),
    });
  }
  if (dedicated && !context.branchId) {
    context = await ports.upsertContext({ ...contextKeys(context), branchId: dedicated });
  }
  const detected = detectRestaurantContentLanguage(ref.conversationTexts);
  if (detected && detected !== context.contentLanguage) {
    context = await ports.upsertContext({ ...contextKeys(context), contentLanguage: detected });
  }
  return { ...ids, sourceChannel, ordering, context };
}

/** Branches this channel may offer. A dedicated channel offers only its own. */
async function offeredBranches(
  ports: RestaurantOrderToolPorts,
  session: Session,
): Promise<RestaurantBranch[]> {
  const branches = await ports.listAcceptingBranches({ companyId: session.companyId });
  const dedicated = dedicatedBranchId(session.ordering);
  return dedicated ? branches.filter((branch) => branch.id === dedicated) : branches;
}

/** Internal cart branch only. The customer is never asked to choose it. */
async function requireBranch(
  ports: RestaurantOrderToolPorts,
  session: Session,
): Promise<string | Failure> {
  const dedicated = dedicatedBranchId(session.ordering);
  if (dedicated) {
    if (session.context.branchId !== dedicated) {
      session.context = await ports.upsertContext({
        ...contextKeys(session.context),
        branchId: dedicated,
        forceBranchChange: Boolean(session.context.branchId && session.context.branchId !== dedicated),
      });
    }
    return dedicated;
  }
  if (session.context.branchId) return session.context.branchId;
  const holding = (await offeredBranches(ports, session)).find((branch) => branch.acceptingOrders);
  if (!holding) return fail("restaurant_menu_unavailable");
  session.context = await ports.upsertContext({
    ...contextKeys(session.context),
    branchId: holding.id,
  });
  return holding.id;
}

async function openOrderingSession(
  ports: RestaurantOrderToolPorts,
  ref: RestaurantConversationRef,
): Promise<{ session: Session; branchId: string } | Failure> {
  const session = await openSession(ports, ref);
  if (isFailure(session)) return session;
  const branchId = await requireBranch(ports, session);
  return typeof branchId === "string" ? { session, branchId } : branchId;
}

function cartRef(session: Session, cartId: string) {
  return { companyId: session.companyId, cartId, sessionKey: session.context.sessionKey };
}

async function loadContextCart(
  ports: RestaurantOrderToolPorts,
  session: Session,
): Promise<RestaurantCart | null> {
  const { cartId } = session.context;
  return cartId ? ports.cartGet(cartRef(session, cartId)) : null;
}

function isOpenCart(cart: RestaurantCart | null, branchId: string | null): cart is RestaurantCart {
  return (
    cart !== null &&
    cart.status === "open" &&
    Date.parse(cart.expiresAt) > Date.now() &&
    cart.branchId === branchId
  );
}

async function loadOpenCart(
  ports: RestaurantOrderToolPorts,
  session: Session,
): Promise<RestaurantCart | null> {
  const cart = await loadContextCart(ports, session);
  return isOpenCart(cart, session.context.branchId) ? cart : null;
}

async function ensureOpenCart(
  ports: RestaurantOrderToolPorts,
  session: Session,
  branchId: string,
): Promise<{ cartId: string; previousCartExpired: boolean }> {
  const current = await loadContextCart(ports, session);
  // Read before the type guard below narrows `current` to null.
  const previousCartExpired = current !== null && current.status !== "confirmed";
  if (isOpenCart(current, branchId)) return { cartId: current.id, previousCartExpired: false };

  const { cartId } = await ports.cartCreate({
    companyId: session.companyId,
    branchId,
    sourceChannel: session.sourceChannel,
    sessionKey: session.context.sessionKey,
    contentLanguage: session.context.contentLanguage,
  });
  session.context = await ports.upsertContext({ ...contextKeys(session.context), cartId });
  return { cartId, previousCartExpired };
}

async function cartView(
  ports: RestaurantOrderToolPorts,
  session: Session,
  cartId: string,
): Promise<RestaurantToolResult> {
  const cart = await ports.cartGet(cartRef(session, cartId));
  if (!cart) throw new RestaurantOrderError("cart_not_found");
  const details = {
    fulfillmentMethod: cart.fulfillmentMethod,
    deliveryZoneId: cart.deliveryZoneId,
    deliveryAddress: cart.deliveryAddress,
    guestContact: cart.guestContact,
  };
  const selections = (itemId: string | null) => {
    const item = cart.items.find((row) => row.id === itemId);
    return {
      variantId: item?.variantId ?? null,
      modifierIds: item?.modifierIds ?? [],
      specialInstructions: item?.specialInstructions ?? null,
    };
  };

  try {
    const price = await ports.cartPrice(cartRef(session, cartId));
    const fulfillmentChosen = cart.fulfillmentMethod !== null;
    return {
      ...details,
      lines: price.lines.map((line) => ({
        itemId: line.cartItemId,
        productId: line.productId,
        name: line.productName,
        quantity: line.quantity,
        variant: line.variantName,
        addOns: line.modifierNames,
        unitPrice: line.unitPrice,
        lineTotal: line.lineSubtotal,
        ...selections(line.cartItemId),
      })),
      currency: price.currency,
      subtotal: price.subtotal,
      // Without a fulfillment method the server has not priced delivery yet.
      deliveryFee: fulfillmentChosen ? price.deliveryFee : null,
      discountAmount: price.discountAmount,
      taxMode: price.taxMode,
      taxPercent: price.taxPercent,
      taxAmount: price.taxAmount,
      total: price.total,
      totalIsFinal: fulfillmentChosen,
    };
  } catch (error) {
    if (!(error instanceof RestaurantOrderError)) throw error;
    // Keep line ids visible so the customer can remove whatever blocks pricing.
    return {
      ...details,
      lines: cart.items.map((item) => ({
        itemId: item.id,
        productId: item.productId,
        quantity: item.quantity,
        ...selections(item.id),
      })),
      pricingError: fail(error.code),
      totalIsFinal: false,
    };
  }
}

function cashCollectionLabel(order: RestaurantOrderSnapshot): string | null {
  if (order.paymentMethod === "online" || order.paymentStatus !== "cod_pending") return null;
  return order.fulfillmentMethod === "delivery" ? "cash_on_delivery" : "cash_pending_collection";
}

function summaryBranchLabel(language: RestaurantContentLanguage | null): string {
  if (language === "ar") return "الفرع";
  if (language === "de") return "Filiale";
  return "Branch";
}

function orderView(order: RestaurantOrderSnapshot) {
  return {
    orderId: order.id,
    orderNumber: order.orderNumber,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod === "online" ? "online" : order.paymentMethod === "cash" || order.paymentStatus === "cod_pending" ? "cash" : null,
    cashCollection: cashCollectionLabel(order),
    paid: order.paymentStatus === "paid",
    fulfillmentStatus: order.fulfillmentStatus,
    fulfillmentMethod: order.fulfillmentMethod,
    currency: order.currency,
    subtotal: order.subtotal,
    deliveryFee: order.deliveryFee,
    taxAmount: order.taxAmount,
    total: order.total,
    lines: order.items.map((line) => ({
      name: line.productName,
      quantity: line.quantity,
      variant: line.variantName,
      addOns: line.modifierNames,
      unitPrice: line.unitPrice,
      lineTotal: line.lineSubtotal,
    })),
  };
}

async function loadMenu(
  ports: RestaurantOrderToolPorts,
  session: Session,
  branchId: string | null,
): Promise<RestaurantMenu> {
  const menu = await ports.browseMenu({
    companyId: session.companyId,
    branchId,
    language: session.context.contentLanguage,
  });
  if (!menu) throw new RestaurantOrderError("restaurant_menu_unavailable");
  return menu;
}

function searchText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f\u064b-\u065f\u0670\u0640]/g, "")
    .replace(/\u0649/g, "\u064a")
    .replace(/\u0629/g, "\u0647")
    .toLowerCase()
    .trim();
}

function menuItemSummary(item: RestaurantMenuItem) {
  return {
    productId: item.id,
    categoryId: item.categoryId,
    name: item.name,
    description: item.description,
    price: item.price,
    currency: item.currency,
    imageUrls: item.imageUrls ?? [],
    available: item.available !== false,
    hasVariants: item.variants.length > 0,
    requiresVariant: item.variants.some((group) => group.required || group.minSelect > 0),
    hasAddOns: item.modifiers.length > 0,
  };
}

export function getRestaurantOrderingContext(
  ports: RestaurantOrderToolPorts,
  ref: RestaurantConversationRef,
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, ref);
    if (isFailure(session)) return { ...session, orderingEnabled: false };
    const { context } = session;
    const cart = await loadOpenCart(ports, session);
    const lastOrder = context.lastOrderId
      ? await ports.loadOrderSnapshot({ companyId: ref.companyId, orderId: context.lastOrderId })
      : null;
    return {
      success: true,
      orderingEnabled: true,
      channel: session.sourceChannel,
      customerChoosesBranch: false,
      branchSelectionRequired: false,
      contentLanguage: context.contentLanguage,
      supportedLanguages: [...RESTAURANT_CONTENT_LANGUAGES],
      cart: cart && cart.items.length > 0 ? await cartView(ports, session, cart.id) : null,
      lastOrder: lastOrder ? orderView(lastOrder) : null,
      orderConfirmationAvailable: false,
    };
  });
}

export function listRestaurantBranches(
  ports: RestaurantOrderToolPorts,
  ref: RestaurantConversationRef,
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, ref);
    if (isFailure(session)) return session;
    return {
      success: true,
      customerChoosesBranch: false,
      branches: [],
      message: "The customer does not choose a branch.",
    };
  });
}

export function selectRestaurantBranch(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { branchId: string; customerConfirmedSwitch: boolean },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    return fail("restaurant_branch_selection_disabled");
  });
}

export function browseRestaurantMenu(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { categoryId: string | null; query: string | null },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    const branchId = dedicatedBranchId(session.ordering);
    const menu = await loadMenu(ports, session, branchId);
    const words = searchText(input.query ?? "").split(/\s+/).filter(Boolean);
    const matches = menu.items.filter((item) => {
      if (input.categoryId && item.categoryId !== input.categoryId) return false;
      const haystack = searchText(`${item.name} ${item.description ?? ""} ${item.sku ?? ""}`);
      return words.every((word) => haystack.includes(word));
    });
    return {
      success: true,
      customerChoosesBranch: false,
      acceptingOrders: true,
      contentLanguage: session.context.contentLanguage ?? menu.defaultLanguage,
      currency: menu.currency,
      categories: menu.categories.map((category) => ({
        categoryId: category.id,
        name: category.name,
      })),
      items: matches.slice(0, RESTAURANT_MENU_BROWSE_LIMIT).map(menuItemSummary),
      totalMatched: matches.length,
      truncated: matches.length > RESTAURANT_MENU_BROWSE_LIMIT,
    };
  });
}

export function getRestaurantMenuItem(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { productId: string },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    const menu = await loadMenu(ports, session, dedicatedBranchId(session.ordering));
    const item = menu.items.find((row) => row.id === input.productId);
    if (!item) return fail("restaurant_item_unavailable");
    return {
      success: true,
      item: {
        ...menuItemSummary(item),
        variantGroups: item.variants,
        addOnGroups: item.modifiers,
      },
    };
  });
}

export function addRestaurantCartItem(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & {
    productId: string;
    quantity: number;
    variantId: string | null;
    modifierIds: string[];
    specialInstructions: string | null;
  },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const opened = await openOrderingSession(ports, input);
    if (isFailure(opened)) return opened;
    const { session, branchId } = opened;
    const menu = await loadMenu(ports, session, dedicatedBranchId(session.ordering));
    const item = menu.items.find((row) => row.id === input.productId);
    if (!item || item.available === false) return fail("restaurant_item_unavailable");
    const requiredVariant = item.variants.find((group) => group.required || group.minSelect > 0);
    if (requiredVariant && !input.variantId) {
      return fail("variant_required", {
        askFor: requiredVariant.name,
        options: requiredVariant.options,
      });
    }
    const requiredModifier = item.modifiers.find((group) => group.minSelect > 0);
    if (requiredModifier && input.modifierIds.length < requiredModifier.minSelect) {
      return fail("modifier_selection_invalid", {
        askFor: requiredModifier.name,
        options: requiredModifier.options,
      });
    }
    const { cartId, previousCartExpired } = await ensureOpenCart(ports, session, branchId);
    await ports.cartAddItem({
      ...cartRef(session, cartId),
      productId: input.productId,
      quantity: input.quantity,
      variantId: input.variantId,
      modifierIds: input.modifierIds,
      specialInstructions: input.specialInstructions,
    });
    return { success: true, previousCartExpired, cart: await cartView(ports, session, cartId) };
  });
}

/** `undefined` keeps the stored value; `null` or an empty list clears it. */
export function updateRestaurantCartItem(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & {
    itemId: string;
    quantity?: number;
    variantId?: string | null;
    modifierIds?: string[];
    specialInstructions?: string | null;
  },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const opened = await openOrderingSession(ports, input);
    if (isFailure(opened)) return opened;
    const { session } = opened;
    const cart = await loadOpenCart(ports, session);
    if (!cart) return fail("restaurant_cart_missing");
    const item = cart.items.find((row) => row.id === input.itemId);
    if (!item) return fail("item_not_found");
    await ports.cartUpdateItem({
      ...cartRef(session, cart.id),
      itemId: item.id,
      quantity: input.quantity ?? item.quantity,
      variantId: input.variantId === undefined ? item.variantId : input.variantId,
      modifierIds: input.modifierIds ?? item.modifierIds,
      specialInstructions:
        input.specialInstructions === undefined
          ? item.specialInstructions
          : input.specialInstructions,
      itemNotes: item.itemNotes,
    });
    return { success: true, cart: await cartView(ports, session, cart.id) };
  });
}

export function removeRestaurantCartItem(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { itemId: string },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const opened = await openOrderingSession(ports, input);
    if (isFailure(opened)) return opened;
    const { session } = opened;
    const cart = await loadOpenCart(ports, session);
    if (!cart) return fail("restaurant_cart_missing");
    await ports.cartRemoveItem({ ...cartRef(session, cart.id), itemId: input.itemId });
    return { success: true, cart: await cartView(ports, session, cart.id) };
  });
}

export function summarizeRestaurantCart(
  ports: RestaurantOrderToolPorts,
  ref: RestaurantConversationRef,
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const opened = await openOrderingSession(ports, ref);
    if (isFailure(opened)) return opened;
    const { session } = opened;
    const cart = await loadOpenCart(ports, session);
    if (!cart || cart.items.length === 0) return { success: true, cartEmpty: true, cart: null };
    return { success: true, cartEmpty: false, cart: await cartView(ports, session, cart.id) };
  });
}

export function setRestaurantFulfillment(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & {
    method: RestaurantFulfillmentMethod;
    deliveryZoneId: string | null;
    deliveryAddress: string | null;
    deliveryCity: string | null;
    deliveryLatitude?: number | null;
    deliveryLongitude?: number | null;
  },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const opened = await openOrderingSession(ports, input);
    if (isFailure(opened)) return opened;
    const { session } = opened;
    const delivery = input.method === "delivery";
    const hasPoint = input.deliveryLatitude != null && input.deliveryLongitude != null;
    const storedPoint =
      session.context.lastLatitude != null && session.context.lastLongitude != null
        ? { latitude: session.context.lastLatitude, longitude: session.context.lastLongitude }
        : null;
    let deliveryZoneId: string | null = null;
    if (!hasPoint && !storedPoint) {
      return fail("restaurant_precise_location_required", {
        status: "NEEDS_PRECISE_LOCATION",
        askedFor: "location_or_map_pin",
      });
    }
    const routed = await routeCustomerFulfillment(ports, session, input.method, {
      latitude: hasPoint ? input.deliveryLatitude : storedPoint?.latitude,
      longitude: hasPoint ? input.deliveryLongitude : storedPoint?.longitude,
      ...(input.deliveryAddress ? { address: input.deliveryAddress } : {}),
    });
    if (routed.success === false) return routed;
    deliveryZoneId = typeof routed.zoneId === "string" ? routed.zoneId : null;
    if (!deliveryZoneId || session.context.branchResolved !== true) {
      return fail(delivery ? "restaurant_out_of_coverage" : "restaurant_pickup_out_of_coverage", {
        status: "OUT_OF_COVERAGE",
        branchAssigned: false,
      });
    }
    const branchId = session.context.branchId;
    if (!branchId) return fail("restaurant_branch_required");
    const { cartId, previousCartExpired } = await ensureOpenCart(ports, session, branchId);
    await ports.cartSetFulfillment({
      ...cartRef(session, cartId),
      method: input.method,
      deliveryZoneId: delivery ? deliveryZoneId : null,
      deliveryAddress:
        delivery && (input.deliveryAddress || hasPoint || storedPoint)
          ? {
              line1: input.deliveryAddress ?? "map_pin",
              ...(input.deliveryCity ? { city: input.deliveryCity } : {}),
              latitude: String(hasPoint ? input.deliveryLatitude : storedPoint?.latitude),
              longitude: String(hasPoint ? input.deliveryLongitude : storedPoint?.longitude),
            }
          : null,
    });
    return {
      success: true,
      previousCartExpired,
      customerChoosesBranch: false,
      branchAssigned: true,
      deliveryFee: delivery ? routed.deliveryFee : 0,
      cart: await cartView(ports, session, cartId),
    };
  });
}

export function setRestaurantGuestContact(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & RestaurantGuestContact,
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const opened = await openOrderingSession(ports, input);
    if (isFailure(opened)) return opened;
    const { session, branchId } = opened;
    const { name, phone, email } = input;
    if (!name && !phone && !email) return fail("restaurant_contact_required");
    if ((name?.length ?? 0) > 120 || (phone?.length ?? 0) > 30 || (email?.length ?? 0) > 200) {
      return fail("invalid_guest_contact");
    }

    const { cartId, previousCartExpired } = await ensureOpenCart(ports, session, branchId);
    const stored = (await ports.cartGet(cartRef(session, cartId)))?.guestContact;
    const contact: RestaurantGuestContact = {
      name: name ?? stored?.name ?? null,
      phone: phone ?? stored?.phone ?? null,
      email: email ?? stored?.email ?? null,
    };
    await ports.cartSetGuestContact({ ...cartRef(session, cartId), contact });
    return { success: true, previousCartExpired, guestContact: contact };
  });
}

function parseLanguage(value: string): RestaurantContentLanguage | null {
  const normalized = value.trim().toLowerCase();
  return RESTAURANT_CONTENT_LANGUAGES.find((language) => language === normalized) ?? null;
}

export function setRestaurantLanguage(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { language: string },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    const language = parseLanguage(input.language);
    if (!language) return fail("restaurant_language_unsupported");
    await ports.upsertContext({ ...contextKeys(session.context), contentLanguage: language });
    return {
      success: true,
      contentLanguage: language,
      cartKept: true,
      message: "Menu results now use this language. Items already in the cart are kept.",
    };
  });
}

export function presentRestaurantOrderSummary(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { paymentMethod: "cash" | "online" | null },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    if (input.paymentMethod !== "cash" && input.paymentMethod !== "online") {
      return fail("restaurant_payment_method_required");
    }
    await refreshSessionContext(ports, session);
    if (session.context.branchResolved !== true || !session.context.branchId) {
      return fail("restaurant_precise_location_required", {
        status: "NEEDS_PRECISE_LOCATION",
        branchAssigned: false,
      });
    }
    const cart = await loadOpenCart(ports, session);
    if (!cart || cart.items.length === 0) return fail("restaurant_cart_missing");
    if (!cart.fulfillmentMethod) return fail("fulfillment_required");
    const config = ports.readPaymentConfiguration
      ? await ports.readPaymentConfiguration({ conversationId: session.conversationId })
      : { cashEnabled: true, onlinePaymentEnabled: Boolean(ports.confirmOnlineOrder) };
    if (input.paymentMethod === "online" && config.onlinePaymentEnabled !== true) {
      return fail("restaurant_payment_unavailable", {
        cashEnabled: config.cashEnabled === true,
        onlinePaymentEnabled: false,
      });
    }
    if (input.paymentMethod === "cash" && config.cashEnabled === false) {
      return fail("restaurant_payment_unavailable", {
        cashEnabled: false,
        onlinePaymentEnabled: config.onlinePaymentEnabled === true,
      });
    }
    if (!ports.presentOrderSummary) return fail("restaurant_tool_unavailable");
    const presented = await ports.presentOrderSummary({
      conversationId: session.conversationId,
      paymentMethod: input.paymentMethod,
    });
    await refreshSessionContext(ports, session);
    const branchId = typeof presented.branchId === "string" ? presented.branchId : null;
    const branchName = typeof presented.branchName === "string" ? presented.branchName.trim() : "";
    if (
      session.context.branchResolved !== true ||
      !branchId ||
      !branchName ||
      branchId !== session.context.branchId ||
      branchId !== cart.branchId
    ) {
      return fail("restaurant_branch_required");
    }
    const branchLabel = summaryBranchLabel(session.context.contentLanguage);
    const view = await cartView(ports, session, session.context.cartId ?? cart.id);
    return {
      success: true,
      askToConfirm: true,
      orderCreated: false,
      paymentMethod: input.paymentMethod,
      cashCollection:
        input.paymentMethod === "cash"
          ? cart.fulfillmentMethod === "delivery"
            ? "cash_on_delivery"
            : "cash_pending_collection"
          : null,
      summaryFingerprint: presented.fingerprint ?? session.context.summaryFingerprint ?? null,
      branchId,
      branchName,
      branchLabel,
      customerSummary: `${branchLabel}: ${branchName}`,
      cart: view,
      customerChoosesBranch: false,
    };
  });
}

export function confirmRestaurantOrder(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & {
    customerConfirmed: boolean;
    paymentMethod?: "cash" | "online" | null;
  },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    if (input.customerConfirmed !== true) return fail("restaurant_confirmation_required");
    await refreshSessionContext(ports, session);

    const currentCart = await loadContextCart(ports, session);
    if (session.context.lastOrderId) {
      const existing = await ports.loadOrderSnapshot({
        companyId: session.companyId,
        orderId: session.context.lastOrderId,
      });
      // Same cart and same conversation only. A later open cart is a new order.
      if (
        existing &&
        currentCart &&
        existing.cartId === currentCart.id &&
        existing.branchId === currentCart.branchId &&
        session.context.branchResolved === true
      ) {
        await retryOrderCustomerAttach(ports, session, existing.id);
        return { success: true, duplicateConfirmation: true, order: orderView(existing) };
      }
    }

    const paymentMethod = input.paymentMethod ?? session.context.summaryPaymentMethod ?? null;
    if (paymentMethod !== "cash" && paymentMethod !== "online") {
      return fail("restaurant_summary_required");
    }
    if (!ports.assertOrderSummary) return fail("restaurant_tool_unavailable");

    if (
      session.context.lastLatitude != null &&
      session.context.lastLongitude != null &&
      (await loadOpenCart(ports, session))?.fulfillmentMethod
    ) {
      const cart = await loadOpenCart(ports, session);
      const method = cart?.fulfillmentMethod === "pickup" ? "pickup" : "delivery";
      const routed = await routeCustomerFulfillment(ports, session, method, {
        latitude: session.context.lastLatitude,
        longitude: session.context.lastLongitude,
      });
      if (routed.success === false) return routed;
    }

    let asserted: Record<string, unknown>;
    try {
      asserted = await ports.assertOrderSummary({
        conversationId: session.conversationId,
        paymentMethod,
      });
    } catch (error) {
      if (!(error instanceof RestaurantOrderError)) throw error;
      if (error.code === "restaurant_summary_changed" || error.code === "restaurant_confirmation_required") {
        const cart = await loadOpenCart(ports, session);
        return fail(error.code === "restaurant_confirmation_required" ? "restaurant_summary_required" : error.code, {
          cart: cart ? await cartView(ports, session, cart.id) : null,
          askToConfirm: true,
          orderCreated: false,
        });
      }
      throw error;
    }

    if (asserted.alreadyConfirmed === true) {
      const orderId = typeof asserted.orderId === "string" ? asserted.orderId : null;
      const existing = orderId
        ? await ports.loadOrderSnapshot({ companyId: session.companyId, orderId })
        : null;
      const assertedCartId = typeof asserted.cartId === "string" ? asserted.cartId : session.context.cartId;
      if (existing && assertedCartId && existing.cartId === assertedCartId) {
        await retryOrderCustomerAttach(ports, session, existing.id);
        return { success: true, duplicateConfirmation: true, order: orderView(existing) };
      }
      return fail("restaurant_summary_required");
    }

    const cart = await loadOpenCart(ports, session);
    if (!cart) return fail("restaurant_cart_missing");
    const idempotencyKey = `social:${session.conversationId}:${cart.id}`;
    let order: RestaurantOrderSnapshot;
    try {
      order =
        paymentMethod === "online"
          ? await (ports.confirmOnlineOrder
              ? ports.confirmOnlineOrder({ ...cartRef(session, cart.id), idempotencyKey })
              : Promise.reject(new RestaurantOrderError("payment_unavailable")))
          : await ports.confirmOrder({ ...cartRef(session, cart.id), idempotencyKey });
    } catch (error) {
      if (error instanceof RestaurantOrderError && error.code === "payment_unavailable") {
        const config = ports.readPaymentConfiguration
          ? await ports.readPaymentConfiguration({ conversationId: session.conversationId })
          : null;
        return fail("restaurant_payment_unavailable", {
          cashEnabled: config?.cashEnabled === true,
          onlinePaymentEnabled: config?.onlinePaymentEnabled === true,
        });
      }
      if (
        error instanceof RestaurantOrderError &&
        (error.code === "item_unavailable" ||
          error.code === "item_unavailable_at_branch" ||
          error.code === "variant_unavailable" ||
          error.code === "modifier_unavailable")
      ) {
        return fail(error.code, { askToConfirm: true, orderCreated: false });
      }
      throw error;
    }

    const snapshot =
      (await ports.loadOrderSnapshot({ companyId: session.companyId, orderId: order.id })) ?? order;
    if (ports.attachOrderCustomer) {
      await ports.attachOrderCustomer({
        companyId: session.companyId,
        conversationId: session.conversationId,
        orderId: snapshot.id,
      });
    }
    session.context = await ports.upsertContext({
      ...contextKeys(session.context),
      lastOrderId: snapshot.id,
      branchId: snapshot.branchId,
    });
    return {
      success: true,
      orderCreated: true,
      duplicateConfirmation: false,
      order: orderView(snapshot),
      paymentLinkCreated: false,
      paid: snapshot.paymentStatus === "paid",
    };
  });
}

function locationFromConversation(texts: readonly string[] | undefined): {
  latitude: number;
  longitude: number;
} | null {
  const latest = [...(texts ?? [])].reverse().find((text) => text.trim().length > 0);
  if (!latest) return null;
  const match = latest.match(/(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/);
  if (!match) return null;
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}

async function refreshSessionContext(
  ports: RestaurantOrderToolPorts,
  session: Session,
): Promise<void> {
  const next = await ports.getContext({
    companyId: session.companyId,
    conversationId: session.conversationId,
  });
  if (next) session.context = next;
}

async function routeCustomerFulfillment(
  ports: RestaurantOrderToolPorts,
  session: Session,
  method: RestaurantFulfillmentMethod,
  location: Record<string, unknown>,
): Promise<RestaurantToolResult> {
  const route = method === "pickup" ? ports.routePickup : ports.routeDelivery;
  if (!route) return fail("restaurant_tool_unavailable");
  const result = await route({
    conversationId: session.conversationId,
    location,
  });
  await refreshSessionContext(ports, session);
  const status = String(result.status ?? "");
  if (status === "NEEDS_PRECISE_LOCATION") {
    return fail("restaurant_precise_location_required", {
      status,
      customerChoosesBranch: false,
      branchAssigned: false,
    });
  }
  if (status === "OUT_OF_COVERAGE" || result.covered === false) {
    return fail(method === "pickup" ? "restaurant_pickup_out_of_coverage" : "restaurant_out_of_coverage", {
      status: status || "OUT_OF_COVERAGE",
      customerChoosesBranch: false,
      branchAssigned: false,
    });
  }
  return {
    success: true,
    ...result,
    customerChoosesBranch: false,
    status: status || "COVERED",
    deliveryFee: method === "pickup" ? 0 : result.deliveryFee,
  };
}

async function routeCustomerDelivery(
  ports: RestaurantOrderToolPorts,
  session: Session,
  location: Record<string, unknown>,
): Promise<RestaurantToolResult> {
  return routeCustomerFulfillment(ports, session, "delivery", location);
}

export function collectRestaurantLocation(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & {
    latitude: number | null;
    longitude: number | null;
    address: string | null;
    method?: RestaurantFulfillmentMethod | null;
  },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    const fromText = locationFromConversation(input.conversationTexts);
    const latitude = input.latitude ?? fromText?.latitude ?? null;
    const longitude = input.longitude ?? fromText?.longitude ?? null;
    if (latitude == null || longitude == null) {
      return fail("restaurant_precise_location_required", {
        status: "NEEDS_PRECISE_LOCATION",
        askedFor: "location_or_map_pin",
        addressAccepted: false,
      });
    }
    const cart = await loadOpenCart(ports, session);
    const method = input.method ?? (cart?.fulfillmentMethod === "pickup" ? "pickup" : "delivery");
    return routeCustomerFulfillment(ports, session, method, {
      latitude,
      longitude,
      ...(input.address ? { address: input.address } : {}),
    });
  });
}

export function resolveRestaurantFulfillmentBranch(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & {
    method: RestaurantFulfillmentMethod;
    latitude: number | null;
    longitude: number | null;
  },
): Promise<RestaurantToolResult> {
  return collectRestaurantLocation(ports, { ...input, address: null, method: input.method });
}

export function checkRestaurantDeliveryCoverage(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { latitude: number; longitude: number },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    return routeCustomerDelivery(ports, session, {
      latitude: input.latitude,
      longitude: input.longitude,
    });
  });
}

export function searchRestaurantMenu(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { query: string },
): Promise<RestaurantToolResult> {
  return browseRestaurantMenu(ports, { ...input, categoryId: null, query: input.query });
}

export function checkRestaurantItemAvailability(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { productId: string },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    const menu = await loadMenu(ports, session, dedicatedBranchId(session.ordering));
    const item = menu.items.find((row) => row.id === input.productId);
    if (!item) {
      return {
        success: true,
        productId: input.productId,
        available: false,
        reason: "not_on_published_menu",
      };
    }
    return {
      success: true,
      productId: item.id,
      name: item.name,
      available: item.available !== false,
      price: item.price,
      currency: item.currency,
    };
  });
}

export function readRestaurantCustomerProfile(
  ports: RestaurantOrderToolPorts,
  ref: RestaurantConversationRef,
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, ref);
    if (isFailure(session)) return session;
    if (!ports.readCustomerProfile) return fail("restaurant_tool_unavailable");
    const profile = await ports.readCustomerProfile({ conversationId: ref.conversationId });
    return { success: true, ...profile };
  });
}

export function getRestaurantOrderStatus(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { orderId: string | null },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    if (!ports.getOrderStatus) return fail("restaurant_tool_unavailable");
    const result = await ports.getOrderStatus({
      conversationId: input.conversationId,
      orderId: input.orderId,
    });
    return {
      success: true,
      ...result,
      paid: result.paymentStatus === "paid" || result.paid === true,
    };
  });
}

export function readRestaurantPaymentConfiguration(
  ports: RestaurantOrderToolPorts,
  ref: RestaurantConversationRef,
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, ref);
    if (isFailure(session)) return session;
    if (!ports.readPaymentConfiguration) return fail("restaurant_tool_unavailable");
    const config = await ports.readPaymentConfiguration({ conversationId: ref.conversationId });
    return { success: true, ...config };
  });
}

export function createRestaurantPaymentLink(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { orderId: string | null },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    const orderId = input.orderId ?? session.context.lastOrderId;
    if (!orderId) return fail("order_not_found");
    const order = await ports.loadOrderSnapshot({ companyId: session.companyId, orderId });
    if (!order) return fail("order_not_found");
    if (order.paymentMethod !== "online") return fail("restaurant_payment_unavailable");
    if (order.paymentStatus === "paid") {
      return { success: true, paid: true, paymentStatus: order.paymentStatus, checkoutUrl: null };
    }
    if (!ports.createOnlinePaymentLink) return fail("restaurant_payment_unavailable");
    try {
      const link = await ports.createOnlinePaymentLink({
        companyId: session.companyId,
        orderId: order.id,
        idempotencyKey: `social-pay:${order.id}`,
      });
      return {
        success: true,
        paid: false,
        paymentStatus: link.paymentStatus || order.paymentStatus,
        checkoutUrl: link.checkoutUrl,
        orderId: order.id,
      };
    } catch (error) {
      if (error instanceof RestaurantOrderError) throw error;
      return fail("restaurant_payment_unavailable");
    }
  });
}

export function sendRestaurantPaymentLink(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { orderId: string | null },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const created = await createRestaurantPaymentLink(ports, input);
    if (created.success === false) return created;
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    if (!ports.sendOnlinePaymentLink || typeof created.checkoutUrl !== "string") {
      return fail("restaurant_payment_unavailable");
    }
    const sent = await ports.sendOnlinePaymentLink({
      companyId: session.companyId,
      conversationId: session.conversationId,
      sourceChannel: session.sourceChannel,
      checkoutUrl: created.checkoutUrl,
      language: session.context.contentLanguage,
    });
    return { ...created, sent: sent.sent === true, paid: false };
  });
}

export function readRestaurantPaymentStatus(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { orderId: string | null },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const status = await getRestaurantOrderStatus(ports, input);
    if (status.success === false) return status;
    return {
      success: true,
      found: status.found === true,
      orderId: status.orderId ?? null,
      paymentStatus: status.paymentStatus ?? null,
      paymentMethod: status.paymentMethod ?? null,
      cashCollection: status.cashCollection ?? null,
      paid: status.paymentStatus === "paid",
      inferredFromCustomerMessage: false,
    };
  });
}

export function findRestaurantCustomerOrders(
  ports: RestaurantOrderToolPorts,
  ref: RestaurantConversationRef,
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, ref);
    if (isFailure(session)) return session;
    if (!ports.findCustomerOrders) return fail("restaurant_tool_unavailable");
    const orders = await ports.findCustomerOrders({ conversationId: ref.conversationId });
    return { success: true, orders: Array.isArray(orders) ? orders : [] };
  });
}

export function cancelRestaurantOrder(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { orderId: string; customerConfirmed: boolean },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    if (input.customerConfirmed !== true) return fail("restaurant_confirmation_required");
    if (!ports.cancelOrder) return fail("restaurant_tool_unavailable");
    const result = await ports.cancelOrder({
      conversationId: input.conversationId,
      orderId: input.orderId,
      customerConfirmed: true,
    });
    return { success: true, ...result };
  });
}
