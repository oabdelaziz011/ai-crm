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
  type RestaurantOrderTemplateResult,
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
  restaurant_branch_required: "Ask the customer which branch they want, then call restaurant_select_branch.",
  restaurant_branch_not_available: "That branch cannot take orders on this channel.",
  restaurant_branch_locked:
    "Another branch is already selected. Switching empties the cart. Ask the customer, then call restaurant_select_branch with customerConfirmedSwitch=true.",
  restaurant_branch_change_requires_confirmation:
    "This channel now orders from a different branch. Ask the customer before switching with restaurant_select_branch and customerConfirmedSwitch=true.",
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
    return { ...(await work()), instruction: RESTAURANT_ORDER_INSTRUCTION };
  } catch (error) {
    if (!(error instanceof RestaurantOrderError)) throw error;
    return { ...fail(error.code), instruction: RESTAURANT_ORDER_INSTRUCTION };
  }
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

function branchView(branch: RestaurantBranch) {
  return {
    branchId: branch.id,
    name: branch.name,
    pickupEnabled: branch.pickupEnabled,
    deliveryEnabled: branch.deliveryEnabled,
    acceptingOrders: branch.acceptingOrders,
    deliveryZones: branch.deliveryZones.map((zone) => ({
      zoneId: zone.id,
      name: zone.name,
      fee: zone.fee,
    })),
  };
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

function needsSwitchConfirmation(session: Session): boolean {
  const dedicated = dedicatedBranchId(session.ordering);
  return Boolean(dedicated && session.context.branchId && session.context.branchId !== dedicated);
}

async function requireBranch(
  ports: RestaurantOrderToolPorts,
  session: Session,
): Promise<string | Failure> {
  const { branchId } = session.context;
  if (branchId && !needsSwitchConfirmation(session)) return branchId;
  const branches = (await offeredBranches(ports, session)).map(branchView);
  return branchId
    ? fail("restaurant_branch_change_requires_confirmation", { currentBranchId: branchId, branches })
    : fail("restaurant_branch_required", { branches });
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

function orderView(order: RestaurantOrderSnapshot) {
  return {
    orderId: order.id,
    orderNumber: order.orderNumber,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentMethod:
      order.paymentMethod === "online"
        ? "online"
        : order.paymentStatus === "cod_pending"
          ? "cash_on_delivery"
          : null,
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
  branchId: string,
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
    const branches = await offeredBranches(ports, session);
    const cart = await loadOpenCart(ports, session);
    const lastOrder = context.lastOrderId
      ? await ports.loadOrderSnapshot({ companyId: ref.companyId, orderId: context.lastOrderId })
      : null;
    return {
      success: true,
      orderingEnabled: true,
      channel: session.sourceChannel,
      branchMode: session.ordering.branchMode,
      selectedBranchId: context.branchId,
      branchSelectionRequired: !context.branchId,
      branchChangeRequiresConfirmation: needsSwitchConfirmation(session),
      branches: branches.map(branchView),
      contentLanguage: context.contentLanguage,
      supportedLanguages: [...RESTAURANT_CONTENT_LANGUAGES],
      cart: cart && cart.items.length > 0 ? await cartView(ports, session, cart.id) : null,
      lastOrder: lastOrder ? orderView(lastOrder) : null,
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
      branchMode: session.ordering.branchMode,
      selectedBranchId: session.context.branchId,
      branches: (await offeredBranches(ports, session)).map(branchView),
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
    const branches = await offeredBranches(ports, session);
    const branch = branches.find((row) => row.id === input.branchId);
    if (!branch) {
      return fail("restaurant_branch_not_available", { branches: branches.map(branchView) });
    }

    const current = session.context.branchId;
    if (current === branch.id) {
      return { success: true, alreadySelected: true, branch: branchView(branch), cartCleared: false };
    }
    if (current && !input.customerConfirmedSwitch) {
      return fail("restaurant_branch_locked", {
        currentBranchId: current,
        requestedBranchId: branch.id,
      });
    }
    const cartCleared = Boolean(current && session.context.cartId);
    await ports.upsertContext({
      ...contextKeys(session.context),
      branchId: branch.id,
      forceBranchChange: Boolean(current),
    });
    return { success: true, alreadySelected: false, branch: branchView(branch), cartCleared };
  });
}

export function browseRestaurantMenu(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { categoryId: string | null; query: string | null },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const opened = await openOrderingSession(ports, input);
    if (isFailure(opened)) return opened;
    const { session, branchId } = opened;
    const menu = await loadMenu(ports, session, branchId);
    const words = searchText(input.query ?? "").split(/\s+/).filter(Boolean);
    const matches = menu.items.filter((item) => {
      if (input.categoryId && item.categoryId !== input.categoryId) return false;
      const haystack = searchText(`${item.name} ${item.description ?? ""}`);
      return words.every((word) => haystack.includes(word));
    });
    return {
      success: true,
      branchId,
      acceptingOrders: menu.branches.find((row) => row.id === branchId)?.acceptingOrders ?? false,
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
    const opened = await openOrderingSession(ports, input);
    if (isFailure(opened)) return opened;
    const menu = await loadMenu(ports, opened.session, opened.branchId);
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
  },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const opened = await openOrderingSession(ports, input);
    if (isFailure(opened)) return opened;
    const { session, branchId } = opened;
    const delivery = input.method === "delivery";
    if (delivery && !input.deliveryZoneId) {
      const branch = (await offeredBranches(ports, session)).find((row) => row.id === branchId);
      return fail("delivery_zone_required", {
        deliveryZones: branch ? branchView(branch).deliveryZones : [],
      });
    }
    if (delivery && !input.deliveryAddress) return fail("restaurant_delivery_address_required");

    const { cartId, previousCartExpired } = await ensureOpenCart(ports, session, branchId);
    await ports.cartSetFulfillment({
      ...cartRef(session, cartId),
      method: input.method,
      deliveryZoneId: delivery ? input.deliveryZoneId : null,
      deliveryAddress:
        delivery && input.deliveryAddress
          ? {
              line1: input.deliveryAddress,
              ...(input.deliveryCity ? { city: input.deliveryCity } : {}),
            }
          : null,
    });
    return { success: true, previousCartExpired, cart: await cartView(ports, session, cartId) };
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

async function sendOrderTemplate(
  ports: RestaurantOrderToolPorts,
  session: Session,
  order: RestaurantOrderSnapshot,
): Promise<RestaurantOrderTemplateResult | null> {
  const send = ports.trySendWhatsAppOrderTemplate;
  if (session.sourceChannel !== "whatsapp" || !send) return null;
  try {
    const language =
      session.context.contentLanguage ??
      (await loadMenu(ports, session, order.branchId)).defaultLanguage;
    if (!language) return { sent: false, reason: "language_unknown" };
    return await send({
      companyId: session.companyId,
      conversationId: session.conversationId,
      language,
      order,
    });
  } catch {
    return { sent: false, reason: "send_failed" };
  }
}

export function confirmRestaurantOrder(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { customerConfirmed: boolean; paymentMethod?: "cash" | "online" },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    if (input.customerConfirmed !== true) return fail("restaurant_confirmation_required");

    const cart = await loadContextCart(ports, session);
    if (!cart) return fail("restaurant_cart_missing");
    const alreadyPlaced = cart.status === "confirmed";
    if (!alreadyPlaced) {
      if (cart.status !== "open") return fail("cart_expired");
      const branchId = await requireBranch(ports, session);
      if (typeof branchId !== "string") return branchId;
    }

    const paymentMethod = input.paymentMethod === "online" ? "online" : "cash";
    if (paymentMethod === "online" && (!ports.confirmOnlineOrder || !ports.createOnlinePaymentLink)) {
      return fail("restaurant_payment_unavailable");
    }

    // One key per conversation cart: a repeated confirm returns the same order.
    const confirmed = paymentMethod === "online" && ports.confirmOnlineOrder
      ? await ports.confirmOnlineOrder({
          ...cartRef(session, cart.id),
          idempotencyKey: `social:${session.conversationId}:${cart.id}`,
        })
      : await ports.confirmOrder({
          ...cartRef(session, cart.id),
          idempotencyKey: `social:${session.conversationId}:${cart.id}`,
        });

    // The order exists from here on, so follow-up failures must not report a failed order.
    try {
      await ports.upsertContext({ ...contextKeys(session.context), lastOrderId: confirmed.id });
    } catch (error) {
      console.error("[restaurant-order] could not store last order on the conversation", error);
    }
    let order = confirmed;
    try {
      order =
        (await ports.loadOrderSnapshot({ companyId: input.companyId, orderId: confirmed.id })) ??
        confirmed;
    } catch (error) {
      console.error("[restaurant-order] could not load the confirmed order", error);
    }
    const whatsappTemplate = alreadyPlaced || paymentMethod === "online" ? null : await sendOrderTemplate(ports, session, order);
    let paymentLink: string | null = null;
    let paymentLinkSent = false;
    if (paymentMethod === "online" && ports.createOnlinePaymentLink) {
      try {
        const link = await ports.createOnlinePaymentLink({
          companyId: input.companyId,
          orderId: order.id,
          idempotencyKey: `social-pay:${session.conversationId}:${order.id}`,
        });
        paymentLink = link.checkoutUrl;
        if (ports.sendOnlinePaymentLink) {
          try {
            const sent = await ports.sendOnlinePaymentLink({
              companyId: input.companyId,
              conversationId: session.conversationId,
              sourceChannel: session.sourceChannel,
              checkoutUrl: link.checkoutUrl,
              language: session.context.contentLanguage,
            });
            paymentLinkSent = sent.sent === true;
          } catch (error) {
            console.error("[restaurant-order] could not send the payment link", error);
          }
        }
      } catch (error) {
        console.error("[restaurant-order] could not create the payment link", error);
      }
    }

    return {
      success: true,
      alreadyPlaced,
      orderId: order.id,
      orderNumber: order.orderNumber,
      order: orderView(order),
      paymentMethod,
      paymentStatus: order.paymentStatus,
      ...(paymentLinkSent
        ? {
            paymentLinkSent: true,
            paymentInstruction: "The payment link was sent in this conversation. The order is not paid until the provider webhook confirms it.",
          }
        : paymentLink
          ? { paymentLink, paymentInstruction: "Send this payment link in the same conversation. The order is not paid until the provider webhook confirms it." }
          : paymentMethod === "online"
            ? {
                paymentLinkUnavailable: true,
                paymentInstruction: "The order is placed and remains unpaid. The payment link is unavailable.",
              }
            : {}),
      ...(whatsappTemplate ? { whatsappTemplate } : {}),
    };
  });
}
