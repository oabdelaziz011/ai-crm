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
  RESTAURANT_ORDER_INSTRUCTION,
} from "./restaurant-order-tool-definitions.js";
import {
  formatRestaurantMenuCustomerReply,
  formatRestaurantMenuItemCustomerReply,
  rememberRestaurantMenuPresentation,
  readRestaurantMenuPresentation,
  withWhatsAppMenuParts,
} from "./restaurant-menu-presentation.js";
import { isExplicitRestaurantOrderConfirmation } from "./restaurant-customer-intent.js";
import { formatRestaurantCartSummaryReply } from "./restaurant-menu-selection.js";
import { evaluateRestaurantHours, type RestaurantOpenEvaluation } from "./restaurant-hours.js";
import { classifyRestaurantCustomerIntent, restaurantIntentBriefing } from "./restaurant-customer-intent.js";
import { restaurantMenuImageBriefing } from "./restaurant-menu-images.js";
import {
  rememberRestaurantMenuItem,
  matchPublishedMenuItemFromSpeech,
  resolveRestaurantMenuItem,
  resolveRestaurantModifierIds,
  resolveRestaurantOptionId,
} from "./restaurant-menu-selection.js";

export type RestaurantConversationRef = {
  companyId: string;
  conversationId: string;
  /** Server-loaded customer texts. Never copied from model arguments. */
  conversationTexts?: readonly string[];
};

/** Detect ar / en / de from the latest customer message. Egyptian Arabic uses Arabic script. */
function languageFromCustomerText(text: string): RestaurantContentLanguage | null {
  if (/[\u0600-\u06FF]/.test(text)) return "ar";
  const lower = text.toLowerCase();
  if (/[äöüß]/.test(lower) || /\b(und|bitte|ich|nicht|eine|der|die|das|bestellen)\b/.test(lower)) {
    return "de";
  }
  if (/[a-z]/.test(lower)) return "en";
  return null;
}

/** A Latin dish name alone does not switch an Arabic conversation into English. */
function looksLikeLatinMenuNameOnly(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 48) return false;
  if (/[\u0600-\u06FF]/.test(trimmed)) return false;
  if (/\b(i|want|please|the|order|menu|show|can|need)\b/i.test(trimmed)) return false;
  return /^[a-z0-9][a-z0-9\s'-]*$/i.test(trimmed);
}

export function detectRestaurantContentLanguage(
  texts: readonly string[] | undefined,
): RestaurantContentLanguage | null {
  const cleaned = (texts ?? []).map((text) => text.trim()).filter(Boolean);
  const latest = cleaned.at(-1);
  if (!latest) return null;
  const latestLanguage = languageFromCustomerText(latest);
  if (latestLanguage === "ar" || latestLanguage === "de") return latestLanguage;
  if (latestLanguage === "en" && looksLikeLatinMenuNameOnly(latest)) {
    for (const text of [...cleaned].reverse().slice(1)) {
      const previous = languageFromCustomerText(text);
      if (previous) return previous;
    }
  }
  return latestLanguage;
}
export type RestaurantToolResult = Record<string, unknown>;

/**
 * set_language must survive later tools in the same customer turn. The next
 * customer message clears the lock so language detection can follow that message.
 */
const explicitLanguageByConversation = new Map<string, { latestText: string; language: RestaurantContentLanguage }>();

function latestConversationText(texts: readonly string[] | undefined): string {
  return [...(texts ?? [])].reverse().find((text) => text.trim().length > 0)?.trim() ?? "";
}

type Session = RestaurantConversationRef & {
  sourceChannel: RestaurantSourceChannel;
  ordering: RestaurantChannelOrdering;
  context: RestaurantOrderContext;
};

type Failure = { success: false; code: string; reason: string } & Record<string, unknown>;

const LOCAL_REASONS: Readonly<Record<string, string>> = {
  restaurant_ordering_disabled: "Restaurant ordering is not enabled on this channel.",
  restaurant_configuration_unavailable: "Restaurant information is temporarily unavailable.",
  restaurant_closed: "The restaurant is closed right now.",
  restaurant_schedule_unavailable: "Restaurant opening hours are temporarily unavailable.",
  restaurant_service_closed: "That service is not available right now.",
  restaurant_branch_required: "Ask the customer to choose an eligible pickup branch, or share a delivery location.",
  restaurant_branch_not_available: "That branch cannot take orders on this channel.",
  restaurant_branch_locked: "The selected branch can change only after the customer chooses another eligible pickup branch.",
  restaurant_branch_change_requires_confirmation:
    "The dedicated branch for this channel changed. Continue with the channel branch.",
  restaurant_branch_selection_disabled: "This channel uses one dedicated branch.",
  restaurant_pickup_branch_required: "Ask the customer to choose a pickup branch by name or number.",
  restaurant_pickup_selection_unavailable: "Pickup branch selection is not available until the pending database change is approved.",
  restaurant_precise_location_required:
    "Ask the customer to share their WhatsApp location. A written address alone is not enough to confirm delivery coverage.",
  restaurant_location_save_failed:
    "The location was received, but it was not saved. Ask the customer to share the WhatsApp location again.",
  restaurant_location_confirmation_required:
    "Ask the customer to confirm the received location before creating the order. A received pin is not confirmation.",
  restaurant_location_rejected:
    "The customer rejected that location. Ask for another WhatsApp pin or another supported address.",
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
  const latestText = latestConversationText(ref.conversationTexts);
  const locked = explicitLanguageByConversation.get(ref.conversationId);
  if (locked && locked.latestText === latestText) {
    if (context.contentLanguage !== locked.language) {
      context = await ports.upsertContext({ ...contextKeys(context), contentLanguage: locked.language });
    }
  } else {
    if (locked) explicitLanguageByConversation.delete(ref.conversationId);
    const detected = detectRestaurantContentLanguage(ref.conversationTexts);
    if (detected && detected !== context.contentLanguage) {
      context = await ports.upsertContext({ ...contextKeys(context), contentLanguage: detected });
    }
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
  const offered = await offeredBranches(ports, session);
  const holding = offered.find((branch) => branchCanServe(ports, branch)) ?? offered.find((branch) => branch.acceptingOrders);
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

async function missingCartFailure(
  ports: RestaurantOrderToolPorts,
  session: Session,
): Promise<RestaurantToolResult> {
  const cart = await loadContextCart(ports, session);
  if (cart && (cart.status !== "open" || Date.parse(cart.expiresAt) <= Date.now())) {
    return fail("cart_expired", { cartKept: false, cartExpired: true });
  }
  return fail("restaurant_cart_missing");
}

async function ensureOpenCart(
  ports: RestaurantOrderToolPorts,
  session: Session,
  branchId: string,
): Promise<{ cartId: string; previousCartExpired: boolean }> {
  const current = await loadContextCart(ports, session);
  // Read before the type guard below narrows `current` to null.
  const previousCartExpired = current !== null
    && current.status !== "confirmed"
    && (current.status !== "open" || Date.parse(current.expiresAt) <= Date.now());
  if (isOpenCart(current, branchId)) return { cartId: current.id, previousCartExpired: false };

  const { cartId } = await ports.cartCreate({
    companyId: session.companyId,
    branchId,
    sourceChannel: session.sourceChannel,
    sessionKey: session.context.sessionKey,
    contentLanguage: session.context.contentLanguage,
  });
  session.context = await ports.upsertContext({ ...contextKeys(session.context), cartId });
  await linkTrustedCustomerToCart(ports, session, cartId);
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
        addOnDetails: line.modifierNames.map((name, index) => ({
          name,
          price: line.modifierPrices?.[index],
        })),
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
      addOnDetails: line.modifierNames.map((name, index) => ({
        name,
        price: line.modifierPrices?.[index],
      })),
      unitPrice: line.unitPrice,
      lineTotal: line.lineSubtotal,
    })),
    kitchenStatus: order.kitchenStatus ?? null,
  };
}

function normalizeCurrencyCode(value: string | null | undefined): string | null {
  const code = String(value ?? "").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

/** Keep each stored item currency. The menu header stays the branch operational currency. */
function withAuthoritativeMenuCurrency(menu: RestaurantMenu): RestaurantMenu {
  const header = normalizeCurrencyCode(menu.currency);
  return {
    ...menu,
    ...(header ? { currency: header } : {}),
    items: menu.items.map((item) => {
      const currency = normalizeCurrencyCode(item.currency) ?? header;
      return currency ? { ...item, currency } : item;
    }),
  };
}

/**
 * Branch whose operational currency should price the published menu.
 * Shared channels load an unscoped menu whose currency can differ from the
 * serving branch. The customer still does not choose that branch.
 */
async function pricingBranchId(
  ports: RestaurantOrderToolPorts,
  session: Session,
): Promise<string | null> {
  const dedicated = dedicatedBranchId(session.ordering);
  if (dedicated) return dedicated;
  if (session.context.branchId) return session.context.branchId;
  const offered = await offeredBranches(ports, session);
  const holding = offered.find((branch) => branchCanServe(ports, branch)) ?? offered.find((branch) => branch.acceptingOrders);
  return holding?.id ?? null;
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
  return withAuthoritativeMenuCurrency(menu);
}

async function loadPricedMenu(
  ports: RestaurantOrderToolPorts,
  session: Session,
): Promise<RestaurantMenu> {
  return loadMenu(ports, session, await pricingBranchId(ports, session));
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

const MENU_BROWSE_STOPWORDS = new Set([
  "ممكن",
  "اشوف",
  "أشوف",
  "عايز",
  "عاوز",
  "وريني",
  "اعرض",
  "المنيو",
  "منيو",
  "القائمه",
  "القائمة",
  "menu",
  "the",
  "a",
  "please",
  "show",
  "see",
  "can",
  "i",
  "me",
  "speisekarte",
  "die",
  "لو",
  "سمحت",
  "من",
  "فضلك",
  "واحد",
  "واحدة",
  "واحده",
  "اضافة",
  "إضافه",
  "اضافه",
  "إضافة",
  "تشيز",
  "صوص",
  "جبنه",
  "جبنة",
  "cheese",
  "sauce",
  "one",
  "two",
]);

function menuBrowseWords(query: string): string[] {
  return searchText(query)
    .split(/\s+/)
    .map((word) => word.replace(/[؟?!.،,]/g, ""))
    .filter((word) => word && !MENU_BROWSE_STOPWORDS.has(word));
}

function optionalPageInt(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

/** "برجر" matches category "البرجر" even when a dish name does not contain that word. */
function categoryNameMatchesQuery(categoryName: string, query: string): boolean {
  const category = searchText(categoryName).replace(/^ال/, "");
  const needle = searchText(query).replace(/^ال/, "");
  if (category.length < 2 || needle.length < 2) return false;
  return category === needle || category.includes(needle) || needle.includes(category);
}

function menuItemSummary(item: RestaurantMenuItem, operationalCurrency?: string | null) {
  return {
    productId: item.id,
    categoryId: item.categoryId,
    name: item.name,
    description: item.description,
    price: item.price,
    originalPrice: item.offerEnabled === true && typeof item.originalPrice === "number" ? item.originalPrice : null,
    offerEnabled: item.offerEnabled === true,
    currency: normalizeCurrencyCode(operationalCurrency) ?? item.currency,
    imageUrls: item.imageUrls ?? [],
    available: item.available !== false,
    hasVariants: item.variants.length > 0,
    requiresVariant: item.variants.some((group) => group.required || group.minSelect > 0),
    hasAddOns: item.modifiers.length > 0,
    itemNumber: customerItemNumber(item),
  };
}

function customerItemNumber(item: RestaurantMenuItem): string | null {
  const sku = item.sku?.trim() ?? "";
  if (/^\d{1,4}$/.test(sku)) return sku;
  const named = item.name.trim().match(/^(\d{1,4})(?:\s|[.\-:]|$)/);
  return named?.[1] ?? null;
}

function clockNow(ports: RestaurantOrderToolPorts): Date {
  return ports.now ? ports.now() : new Date();
}

function branchOpenState(ports: RestaurantOrderToolPorts, branch: RestaurantBranch): RestaurantOpenEvaluation {
  return evaluateRestaurantHours({
    hours: branch.hours,
    timezone: branch.timezone,
    at: clockNow(ports),
  });
}

function branchCanServe(
  ports: RestaurantOrderToolPorts,
  branch: RestaurantBranch,
  method?: RestaurantFulfillmentMethod | null,
): boolean {
  if (branch.acceptingOrders !== true) return false;
  if (branchOpenState(ports, branch).status !== "open") return false;
  if (method === "pickup") return branch.pickupEnabled;
  if (method === "delivery") return branch.deliveryEnabled;
  return branch.pickupEnabled || branch.deliveryEnabled;
}

async function assertImmediateOrderingOpen(
  ports: RestaurantOrderToolPorts,
  session: Session,
  branchId: string,
  method?: RestaurantFulfillmentMethod | null,
): Promise<Failure | null> {
  const menu = await loadServiceMenu(ports, session);
  const branch = menu?.branches.find((row) => row.id === branchId) ?? null;
  if (!branch) return fail("restaurant_configuration_unavailable");
  if (branch.acceptingOrders !== true) return fail("branch_not_accepting");
  const state = branchOpenState(ports, branch);
  if (state.status === "schedule_unavailable") {
    return fail("restaurant_schedule_unavailable", { scheduleStatus: state.status });
  }
  if (state.status !== "open") {
    return fail("restaurant_closed", {
      scheduleStatus: state.status,
      open: state.open,
      close: state.close,
      nextOpenWeekday: state.nextOpenWeekday,
      nextOpenTime: state.nextOpenTime,
      timezone: state.timezone,
    });
  }
  if (method === "pickup" && !branch.pickupEnabled) return fail("restaurant_service_closed", { service: "pickup" });
  if (method === "delivery" && !branch.deliveryEnabled) return fail("restaurant_service_closed", { service: "delivery" });
  return null;
}

const HOURS_DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;

function publicHours(
  value: unknown,
): Record<string, { closed: boolean; open: string | null; close: string | null; periods?: Array<{ open: string | null; close: string | null }> }> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const hours: Record<string, { closed: boolean; open: string | null; close: string | null; periods?: Array<{ open: string | null; close: string | null }> }> = {};
  for (const day of HOURS_DAYS) {
    const item = row[day];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const dayRow = item as Record<string, unknown>;
    const periods = Array.isArray(dayRow.periods)
      ? dayRow.periods.flatMap((period) => {
          if (!period || typeof period !== "object" || Array.isArray(period)) return [];
          const periodRow = period as Record<string, unknown>;
          return [{
            open: typeof periodRow.open === "string" ? periodRow.open : null,
            close: typeof periodRow.close === "string" ? periodRow.close : null,
          }];
        })
      : [];
    hours[day] = {
      closed: dayRow.closed === true,
      open: typeof dayRow.open === "string" ? dayRow.open : null,
      close: typeof dayRow.close === "string" ? dayRow.close : null,
      ...(periods.length > 0 ? { periods } : {}),
    };
  }
  return Object.keys(hours).length > 0 ? hours : null;
}

function branchServiceView(branch: RestaurantBranch, open: RestaurantOpenEvaluation) {
  const hours = publicHours(branch.hours);
  const accepting = branch.acceptingOrders === true;
  const openNow = accepting && open.status === "open";
  return {
    name: branch.name,
    address: branch.address ?? null,
    acceptingOrders: accepting,
    pickup: accepting && branch.pickupEnabled,
    delivery: accepting && branch.deliveryEnabled,
    openNow,
    scheduleStatus: open.status,
    timezone: open.timezone,
    localTime: open.localTime,
    nextOpenWeekday: open.nextOpenWeekday,
    nextOpenTime: open.nextOpenTime,
    hours,
    hoursConfigured: hours !== null,
    cash: typeof branch.cashEnabled === "boolean" ? accepting && branch.cashEnabled : null,
    onlinePayment: typeof branch.onlinePaymentEnabled === "boolean" ? accepting && branch.onlinePaymentEnabled : null,
    deliveryZones: branch.deliveryEnabled
      ? branch.deliveryZones
        .filter((zone) => zone.coverageKind !== null)
        .map((zone) => ({ name: zone.name, configuredFee: zone.fee, coverageVerified: Boolean(zone.coverageKind) }))
      : [],
  };
}

async function loadServiceMenu(
  ports: RestaurantOrderToolPorts,
  session: Session,
): Promise<RestaurantMenu | null> {
  try {
    const menu = await ports.browseMenu({
      companyId: session.companyId,
      branchId: dedicatedBranchId(session.ordering),
      language: session.context.contentLanguage,
    });
    return menu ? withAuthoritativeMenuCurrency(menu) : null;
  } catch (error) {
    if (error instanceof RestaurantOrderError) throw error;
    console.warn("[restaurant-order] service configuration unavailable");
    return null;
  }
}

function scopedBranches(menu: RestaurantMenu, session: Session): RestaurantBranch[] {
  const dedicated = dedicatedBranchId(session.ordering);
  return dedicated ? menu.branches.filter((branch) => branch.id === dedicated) : menu.branches;
}

function serviceSummary(ports: RestaurantOrderToolPorts, branches: RestaurantBranch[]) {
  const views = branches.map((branch) => branchServiceView(branch, branchOpenState(ports, branch)));
  const paymentKnown = views.length === 0 || views.every((branch) => branch.cash !== null && branch.onlinePayment !== null);
  return {
    views,
    paymentKnown,
    services: {
      pickup: views.some((branch) => branch.pickup),
      delivery: views.some((branch) => branch.delivery),
      dineIn: false,
      cash: paymentKnown ? views.some((branch) => branch.cash === true) : null,
      onlinePayment: paymentKnown ? views.some((branch) => branch.onlinePayment === true) : null,
    },
  };
}

export function getRestaurantOrderingContext(
  ports: RestaurantOrderToolPorts,
  ref: RestaurantConversationRef,
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, ref);
    if (isFailure(session)) return { ...session, orderingEnabled: false, configurationLoaded: false };
    const { context } = session;
    const menu = await loadServiceMenu(ports, session);
    if (!menu) {
      return fail("restaurant_configuration_unavailable", {
        orderingEnabled: true,
        configurationLoaded: false,
      });
    }
    const pricedMenu = await loadPricedMenu(ports, session).catch(() => menu);
    const cart = await loadOpenCart(ports, session);
    if (cart) await linkTrustedCustomerToCart(ports, session, cart.id);
    const returningCustomer = await loadReturningCustomer(ports, session);
    const lastOrder = context.lastOrderId
      ? await ports.loadOrderSnapshot({ companyId: ref.companyId, orderId: context.lastOrderId })
      : null;
    const scoped = scopedBranches(menu, session);
    const summary = serviceSummary(ports, scoped);
    const openBranches = summary.views.filter((branch) => branch.openNow);
    const clockBranch = scoped[0] ? branchOpenState(ports, scoped[0]) : null;
    const images = ports.listPublishedMenuImages
      ? await ports.listPublishedMenuImages({ companyId: ref.companyId }).catch(() => null)
      : null;
    return {
      success: true,
      orderingEnabled: true,
      configurationLoaded: true,
      companyId: ref.companyId,
      restaurantName: menu.companyName ?? null,
      branchMode: session.ordering.branchMode,
      localTime: clockBranch?.localTime ?? null,
      timezone: clockBranch?.timezone ?? null,
      publishedMenu: {
        available: menu.items.length > 0,
        itemCount: menu.items.length,
        categoryCount: menu.categories.length,
      },
      menuImagesAvailable: Array.isArray(images) ? images.length > 0 : false,
      menuImagePageCount: Array.isArray(images) ? images.length : 0,
      openNow: openBranches.length > 0,
      scheduleStatus: openBranches.length > 0
        ? "open"
        : summary.views.some((branch) => branch.scheduleStatus === "closed")
          ? "closed"
          : "schedule_unavailable",
      channel: session.sourceChannel,
      channelPhone: (await ports.loadConversationChannel({
        companyId: session.companyId,
        conversationId: session.conversationId,
      })).channelPhone ?? null,
      customerChoosesBranch: session.ordering.branchMode !== "dedicated",
      branchSelectionRequired: session.ordering.branchMode !== "dedicated",
      currency: pricedMenu.currency,
      contentLanguage: context.contentLanguage,
      supportedLanguages: [...RESTAURANT_CONTENT_LANGUAGES],
      services: summary.services,
      paymentConfigurationLoaded: summary.paymentKnown,
      branches: summary.views,
      cart: cart && cart.items.length > 0 ? await cartView(ports, session, cart.id) : null,
      returningCustomer,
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
    const menu = await loadServiceMenu(ports, session);
    if (!menu) return fail("restaurant_configuration_unavailable", { configurationLoaded: false });
    const dedicated = session.ordering.branchMode === "dedicated";
    const branches = scopedBranches(menu, session)
      .filter((branch) => dedicated || (branch.pickupEnabled && branch.acceptingOrders))
      .map((branch, index) => ({
        number: index + 1,
        ...branchServiceView(branch, branchOpenState(ports, branch)),
      }));
    if (!dedicated && branches.length === 0) {
      return fail("restaurant_pickup_unavailable", {
        customerChoosesBranch: true,
        branches: [],
        cartKept: true,
        message: "No eligible pickup branch is available.",
      });
    }
    return {
      success: true,
      configurationLoaded: true,
      customerChoosesBranch: !dedicated,
      branches,
      message: dedicated
        ? "This channel uses one dedicated branch."
        : "Show pickup branch number, name, address, hours, and availability. Ask the customer to choose one.",
    };
  });
}

function pickupBranchChoices(ports: RestaurantOrderToolPorts, session: Session, branches: RestaurantBranch[]) {
  return branches
    .filter((branch) => branch.pickupEnabled && branch.acceptingOrders)
    .map((branch, index) => ({
      number: index + 1,
      id: branch.id,
      name: branch.name,
      address: branch.address ?? null,
      openNow: branchOpenState(ports, branch).status === "open",
      hours: branch.hours ?? null,
    }));
}

export function selectRestaurantBranch(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & {
    branchId: string | null;
    branchName?: string | null;
    branchNumber?: number | null;
    customerConfirmedSwitch: boolean;
  },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    const dedicated = dedicatedBranchId(session.ordering);
    if (dedicated) return fail("restaurant_branch_selection_disabled");
    const menu = await loadServiceMenu(ports, session);
    if (!menu) return fail("restaurant_configuration_unavailable");
    const choices = pickupBranchChoices(ports, session, scopedBranches(menu, session));
    const requestedId = input.branchId?.trim() ?? "";
    const requestedName = input.branchName?.trim().toLowerCase() ?? "";
    const matched = choices.find((branch) =>
      (requestedId && branch.id === requestedId)
      || (input.branchNumber != null && branch.number === input.branchNumber)
      || (requestedName && branch.name.trim().toLowerCase() === requestedName),
    );
    if (!matched) {
      return fail("restaurant_branch_not_available", { cartKept: true, branches: choices.map(({ id: _id, ...branch }) => branch) });
    }
    const branch = menu.branches.find((row) => row.id === matched.id);
    if (!branch) return fail("restaurant_branch_not_available", { cartKept: true });
    const closed = await assertImmediateOrderingOpen(ports, session, branch.id, "pickup");
    if (closed) return { ...closed, cartKept: true, branches: choices.map(({ id: _id, ...row }) => row) };
    if (!ports.resolvePickupBranch) return fail("restaurant_pickup_selection_unavailable", { cartKept: true });

    const previousCart = await loadContextCart(ports, session);
    const previousItems = previousCart?.items ?? [];
    const previousCartId = previousCart?.id ?? null;
    const branchChanged = Boolean(
      (session.context.branchId && session.context.branchId !== branch.id)
      || (previousCart?.branchId && previousCart.branchId !== branch.id),
    );
    const resolved = await ports.resolvePickupBranch({
      conversationId: session.conversationId,
      branchId: branch.id,
    });
    if (resolved.branchResolved !== true && resolved.success !== true) {
      return fail("restaurant_pickup_selection_unavailable", { cartKept: true });
    }
    await refreshSessionContext(ports, session);
    if (session.context.branchId !== branch.id || session.context.branchResolved !== true) {
      return fail("restaurant_pickup_selection_unavailable", { cartKept: true });
    }
    const { cartId } = await ensureOpenCart(ports, session, branch.id);
    if (previousCartId && previousCartId !== cartId) {
      const abandoned = await ports.cartGet(cartRef(session, previousCartId));
      if (abandoned && abandoned.status === "open") {
        return fail("restaurant_pickup_selection_unavailable", { cartKept: true });
      }
    }
    if (branchChanged && previousItems.length > 0) {
      const current = await ports.cartGet(cartRef(session, cartId));
      if (!current || current.items.length === 0) {
        for (const item of previousItems) {
          await ports.cartAddItem({
            ...cartRef(session, cartId),
            productId: item.productId,
            quantity: item.quantity,
            variantId: item.variantId,
            modifierIds: item.modifierIds,
            specialInstructions: item.specialInstructions,
          });
        }
      }
    }
    await ports.cartSetFulfillment({
      ...cartRef(session, cartId),
      method: "pickup",
      deliveryZoneId: null,
      deliveryAddress: null,
    });
    const cart = await ports.cartGet(cartRef(session, cartId));
    if (!cart || cart.branchId !== branch.id || cart.status !== "open") {
      return fail("restaurant_branch_required", { cartKept: true });
    }
    return {
      success: true,
      customerChoosesBranch: true,
      branchAssigned: true,
      branchName: branch.name,
      branchAddress: branch.address ?? null,
      deliveryFee: 0,
      cart: await cartView(ports, session, cartId),
    };
  });
}

export function browseRestaurantMenu(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & {
    categoryId: string | null;
    query: string | null;
    offset?: number | null;
    limit?: number | null;
  },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    const menu = await loadPricedMenu(ports, session);
    const query = (input.query ?? "").trim();
    const itemNumberQuery = /^\d{1,4}$/.test(query) ? query : null;
    const words = itemNumberQuery ? [] : menuBrowseWords(query);
    const categoryNameById = new Map(menu.categories.map((category) => [category.id, category.name]));
    const matchedCategoryIds = new Set(
      query && !itemNumberQuery
        ? menu.categories.filter((category) => categoryNameMatchesQuery(category.name, query) || words.some((word) => categoryNameMatchesQuery(category.name, word))).map((category) => category.id)
        : [],
    );
    const speechMatches = query && !itemNumberQuery
      ? menu.items.filter((item) => matchPublishedMenuItemFromSpeech(query, [{ productId: item.id, name: item.name }]))
      : [];
    const matches = speechMatches.length > 0
      ? speechMatches.filter((item) => !input.categoryId || item.categoryId === input.categoryId)
      : menu.items.filter((item) => {
      if (input.categoryId && item.categoryId !== input.categoryId) return false;
      if (itemNumberQuery) return customerItemNumber(item) === itemNumberQuery;
      if (item.categoryId && matchedCategoryIds.has(item.categoryId)) return true;
      const categoryName = item.categoryId ? categoryNameById.get(item.categoryId) ?? "" : "";
      const haystack = searchText(`${item.name} ${item.description ?? ""} ${item.sku ?? ""} ${categoryName}`);
      if (!query || words.length === 0) return true;
      return words.every((word) => haystack.includes(word));
    });
    if (itemNumberQuery && matches.length === 0) {
      return {
        success: true,
        itemNumberResolved: false,
        itemNumbersAvailable: menu.items.some((item) => customerItemNumber(item) != null),
        message: "That item number is not on the published menu. Ask for the dish name.",
        categories: menu.categories.map((category) => ({ categoryId: category.id, name: category.name })),
        items: [],
        totalMatched: 0,
        returnedCount: 0,
        truncated: false,
      };
    }
    if (itemNumberQuery && matches.length > 1) {
      return {
        success: true,
        itemNumberResolved: false,
        needsClarification: true,
        message: "That item number matches more than one published dish. Ask which category or dish name.",
        items: matches.map((item) => menuItemSummary(item, menu.currency)),
        totalMatched: matches.length,
        returnedCount: matches.length,
        truncated: false,
      };
    }
    const offered = scopedBranches(menu, session);
    const offset = optionalPageInt(input.offset) ?? 0;
    const requestedLimit = optionalPageInt(input.limit);
    const page = requestedLimit == null ? matches.slice(offset) : matches.slice(offset, offset + Math.max(1, requestedLimit));
    const truncated = offset > 0 || page.length < matches.length;
    const nextOffset = truncated && offset + page.length < matches.length ? offset + page.length : null;
    const contentLanguage = session.context.contentLanguage ?? menu.defaultLanguage;
    const categories = menu.categories.map((category) => ({
      categoryId: category.id,
      name: category.name,
    }));
    const items = page.map((item) => menuItemSummary(item, menu.currency));
    const emptyReply =
      matches.length === 0 && query
        ? contentLanguage === "en"
          ? "I could not match that dish on the published menu. Tell me the dish name, or ask for the menu."
          : contentLanguage === "de"
            ? "Dieses Gericht steht nicht auf der veröffentlichten Speisekarte. Nennen Sie den Gerichtnamen oder fragen Sie nach der Speisekarte."
            : "ملقيتش الصنف ده في المنيو المنشور. قول اسم الطبق، أو اطلب المنيو."
        : null;
    const presentation = withWhatsAppMenuParts(
      emptyReply ??
        formatRestaurantMenuCustomerReply({
          language: contentLanguage,
          currency: menu.currency,
          categories,
          items,
          totalMatched: matches.length,
          truncated,
          nextOffset,
        }),
      contentLanguage,
    );
    rememberRestaurantMenuPresentation(session.conversationId, presentation.customerReply);
    return {
      success: true,
      customerChoosesBranch: false,
      acceptingOrders: offered.some((branch) => branchCanServe(ports, branch)),
      contentLanguage,
      currency: menu.currency,
      categories,
      items,
      totalMatched: matches.length,
      returnedCount: items.length,
      offset,
      nextOffset,
      truncated,
      complete: !truncated && items.length === matches.length,
      customerReply: presentation.customerReply,
      whatsappParts: presentation.whatsappParts,
      ...(truncated
        ? {
            message: `Showing ${items.length} of ${matches.length} published items from offset ${offset}. Request nextOffset to continue. Do not omit the remaining published items.`,
          }
        : {}),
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
    const menu = await loadPricedMenu(ports, session);
    const item = resolveRestaurantMenuItem(menu, input.productId, input.conversationId);
    if (!item) return fail("restaurant_item_unavailable");
    rememberRestaurantMenuItem(input.conversationId, item.id);
    const contentLanguage = session.context.contentLanguage ?? menu.defaultLanguage;
    const detail = {
      ...menuItemSummary(item, menu.currency),
      variantGroups: item.variants,
      addOnGroups: item.modifiers,
    };
    const presentation = withWhatsAppMenuParts(
      formatRestaurantMenuItemCustomerReply({
        language: contentLanguage,
        currency: menu.currency,
        item: detail,
      }),
      contentLanguage,
    );
    rememberRestaurantMenuPresentation(session.conversationId, presentation.customerReply);
    return {
      success: true,
      currency: menu.currency,
      contentLanguage,
      item: detail,
      customerReply: presentation.customerReply,
      whatsappParts: presentation.whatsappParts,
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
    const closed = await assertImmediateOrderingOpen(ports, session, branchId);
    if (closed) return closed;
    const menu = await loadPricedMenu(ports, session);
    const item = resolveRestaurantMenuItem(menu, input.productId, input.conversationId);
    if (!item || item.available === false) return fail("restaurant_item_unavailable");
    rememberRestaurantMenuItem(input.conversationId, item.id);
    const requiredVariant = item.variants.find((group) => group.required || group.minSelect > 0);
    const variantOptions = item.variants.flatMap((group) => group.options);
    const variantId = input.variantId
      ? resolveRestaurantOptionId(variantOptions, input.variantId, "size")
      : null;
    if (requiredVariant && !variantId) {
      return fail("variant_required", {
        askFor: requiredVariant.name,
        options: requiredVariant.options,
      });
    }
    const modifierIds = resolveRestaurantModifierIds(item, input.modifierIds);
    if (input.modifierIds.length > 0 && !modifierIds) {
      return fail("modifier_selection_invalid", {
        askFor: item.modifiers[0]?.name ?? "add-ons",
        options: item.modifiers.flatMap((group) => group.options),
      });
    }
    const requiredModifier = item.modifiers.find((group) => group.minSelect > 0);
    if (requiredModifier && (modifierIds?.length ?? 0) < requiredModifier.minSelect) {
      return fail("modifier_selection_invalid", {
        askFor: requiredModifier.name,
        options: requiredModifier.options,
      });
    }
    const { cartId, previousCartExpired } = await ensureOpenCart(ports, session, branchId);
    await ports.cartAddItem({
      ...cartRef(session, cartId),
      productId: item.id,
      quantity: input.quantity,
      variantId,
      modifierIds: modifierIds ?? [],
      specialInstructions: input.specialInstructions,
    });
    const cart = await cartView(ports, session, cartId);
    const language = session.context.contentLanguage ?? "ar";
    return {
      success: true,
      previousCartExpired,
      cart,
      ...(previousCartExpired
        ? {
            cartExpired: true,
            customerReply: language === "en"
              ? "The previous cart expired. A new cart was started with this item."
              : language === "de"
                ? "Der vorherige Warenkorb ist abgelaufen. Ein neuer Warenkorb wurde mit diesem Artikel begonnen."
                : "السلة السابقة انتهت. بدأنا سلة جديدة وأضفنا الصنف ده.",
          }
        : {}),
    };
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
    if (!cart) return missingCartFailure(ports, session);
    const closed = await assertImmediateOrderingOpen(
      ports,
      session,
      cart.branchId,
      cart.fulfillmentMethod === "pickup" || cart.fulfillmentMethod === "delivery" ? cart.fulfillmentMethod : null,
    );
    if (closed) return closed;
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
    if (!cart) return missingCartFailure(ports, session);
    const closed = await assertImmediateOrderingOpen(
      ports,
      session,
      cart.branchId,
      cart.fulfillmentMethod === "pickup" || cart.fulfillmentMethod === "delivery" ? cart.fulfillmentMethod : null,
    );
    if (closed) return closed;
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
    const contentLanguage = session.context.contentLanguage ?? "ar";
    if (!cart || cart.items.length === 0) {
      const previous = await loadContextCart(ports, session);
      const expired = Boolean(previous && Date.parse(previous.expiresAt) <= Date.now());
      const customerReply = expired
        ? contentLanguage === "en"
          ? "The previous cart expired after a period of inactivity. We can start a new cart."
          : contentLanguage === "de"
            ? "Der vorherige Warenkorb ist nach einer Zeit ohne Aktivität abgelaufen. Wir können einen neuen Warenkorb beginnen."
            : "السلة السابقة انتهت بعد فترة من غير نشاط. نقدر نبدأ سلة جديدة."
        : formatRestaurantCartSummaryReply({ language: contentLanguage, cartEmpty: true, cart: null });
      return { success: true, cartEmpty: true, cartExpired: expired, cart: null, customerReply };
    }
    const cartResult = await cartView(ports, session, cart.id);
    return {
      success: true,
      cartEmpty: false,
      cart: cartResult,
      customerReply: formatRestaurantCartSummaryReply({
        language: contentLanguage,
        cartEmpty: false,
        cart: cartResult,
      }),
    };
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
    if (!delivery) {
      const dedicated = dedicatedBranchId(session.ordering);
      const selectedBranchId = dedicated
        ?? (session.context.branchResolved === true ? session.context.branchId : null);
      if (selectedBranchId) {
        const closed = await assertImmediateOrderingOpen(ports, session, selectedBranchId, "pickup");
        if (closed) return { ...closed, cartKept: true };
        const { cartId, previousCartExpired } = await ensureOpenCart(ports, session, selectedBranchId);
        await ports.cartSetFulfillment({
          ...cartRef(session, cartId),
          method: "pickup",
          deliveryZoneId: null,
          deliveryAddress: null,
        });
        return {
          success: true,
          previousCartExpired,
          customerChoosesBranch: !dedicated,
          branchAssigned: true,
          deliveryFee: 0,
          cart: await cartView(ports, session, cartId),
        };
      }
      const menu = await loadServiceMenu(ports, session);
      const choices = menu ? pickupBranchChoices(ports, session, scopedBranches(menu, session)) : [];
      if (choices.length === 0) {
        return fail("restaurant_pickup_unavailable", {
          customerChoosesBranch: true,
          branches: [],
          cartKept: true,
        });
      }
      return fail("restaurant_pickup_branch_required", {
        customerChoosesBranch: true,
        branches: choices.map(({ id: _id, ...branch }) => branch),
        cartKept: true,
      });
    }
    const requestedPoint = validDeliveryPoint(input.deliveryLatitude, input.deliveryLongitude);
    const storedPoint = validDeliveryPoint(session.context.lastLatitude, session.context.lastLongitude);
    const point = requestedPoint ?? storedPoint;
    if (!point) {
      return fail("restaurant_precise_location_required", {
        status: "NEEDS_PRECISE_LOCATION",
        askedFor: "whatsapp_location",
      });
    }
    const expired = await expiredContextCartFailure(ports, session);
    if (expired) return expired;
    const saved = await persistDeliveryPoint(ports, session, point, input.deliveryAddress);
    if (!saved.locationSaved) {
      return fail("restaurant_location_save_failed", { locationSaved: false, cartKept: true });
    }
    let deliveryZoneId: string | null = null;
    const latitude = point.latitude;
    const longitude = point.longitude;
    const routed = await routeCustomerFulfillment(ports, session, input.method, {
      latitude,
      longitude,
      ...(input.deliveryAddress ? { address: input.deliveryAddress } : {}),
    });
    if (routed.success === false) {
      if (routed.code === "restaurant_out_of_coverage" || routed.code === "restaurant_pickup_out_of_coverage") {
        const areas = (await offeredBranches(ports, session)).flatMap((branch) =>
          branch.deliveryEnabled
            ? branch.deliveryZones.filter((zone) => Boolean(zone.coverageKind)).map((zone) => zone.name)
            : [],
        );
        return { ...routed, allowedAreas: [...new Set(areas)], cartKept: true, locationSaved: saved.locationSaved };
      }
      return routed;
    }
    deliveryZoneId = typeof routed.zoneId === "string" ? routed.zoneId : null;
    if (!deliveryZoneId || session.context.branchResolved !== true) {
      const areas = (await offeredBranches(ports, session)).flatMap((branch) =>
        branch.deliveryEnabled
          ? branch.deliveryZones.filter((zone) => Boolean(zone.coverageKind)).map((zone) => zone.name)
          : [],
      );
      return fail(delivery ? "restaurant_out_of_coverage" : "restaurant_pickup_out_of_coverage", {
        status: "OUT_OF_COVERAGE",
        branchAssigned: false,
        allowedAreas: [...new Set(areas)],
        cartKept: true,
      });
    }
    const branchId = session.context.branchId;
    if (!branchId) return fail("restaurant_branch_required");
    const closed = await assertImmediateOrderingOpen(ports, session, branchId, input.method);
    if (closed) return closed;
    const existingCart = await loadContextCart(ports, session);
    if (!existingCart || existingCart.items.length === 0) {
      return fail("restaurant_cart_missing", { cartKept: false, locationSaved: saved.locationSaved });
    }
    const { cartId, previousCartExpired } = await ensureOpenCart(ports, session, branchId);
    if (previousCartExpired) {
      return fail("cart_expired", { cartKept: false, cartExpired: true, locationSaved: saved.locationSaved });
    }
    const existingAddress = (await ports.cartGet(cartRef(session, cartId)))?.deliveryAddress ?? {};
    await ports.cartSetFulfillment({
      ...cartRef(session, cartId),
      method: input.method,
      deliveryZoneId: delivery ? deliveryZoneId : null,
      deliveryAddress:
        delivery
          ? {
              ...existingAddress,
              line1: input.deliveryAddress ?? (typeof existingAddress.line1 === "string" ? existingAddress.line1 : "map_pin"),
              ...(input.deliveryCity ? { city: input.deliveryCity } : {}),
              ...receivedLocationFields(point, existingAddress),
            }
          : null,
    });
    return {
      success: true,
      previousCartExpired,
      customerChoosesBranch: false,
      branchAssigned: true,
      deliveryFee: delivery ? routed.deliveryFee : 0,
      locationSaved: saved.locationSaved,
      locationReceived: true,
      locationConfirmed: false,
      askToConfirmLocation: true,
      latitude,
      longitude,
      lat: latitude,
      lng: longitude,
      cart: await cartView(ports, session, cartId),
    };
  });
}

export function setRestaurantGuestContact(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & RestaurantGuestContact & { deliveryAddress?: string | null },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const opened = await openOrderingSession(ports, input);
    if (isFailure(opened)) return opened;
    const { session, branchId } = opened;
    const { name, phone, email } = input;
    const deliveryAddress = input.deliveryAddress?.trim() || null;
    if (!name && !phone && !email && !deliveryAddress) return fail("restaurant_contact_required");
    if ((name?.length ?? 0) > 120 || (phone?.length ?? 0) > 30 || (email?.length ?? 0) > 200 || (deliveryAddress?.length ?? 0) > 500) {
      return fail("invalid_guest_contact");
    }

    const { cartId, previousCartExpired } = await ensureOpenCart(ports, session, branchId);
    const stored = (await ports.cartGet(cartRef(session, cartId)))?.guestContact;
    const usableName = name && !/(?:اوردر|أوردر|order|عايز اعمل|كاش|فيزا|visa)/iu.test(name) ? name : null;
    const contact: RestaurantGuestContact = {
      name: usableName ?? stored?.name ?? null,
      phone: phone ?? stored?.phone ?? null,
      email: email ?? stored?.email ?? null,
    };
    if (usableName || phone || email) {
      await ports.cartSetGuestContact({ ...cartRef(session, cartId), contact });
    }
    if (deliveryAddress && ports.cartSetDeliveryAddress) {
      const existing = (await ports.cartGet(cartRef(session, cartId)))?.deliveryAddress ?? {};
      await ports.cartSetDeliveryAddress({
        ...cartRef(session, cartId),
        deliveryAddress: { ...existing, line1: deliveryAddress },
      });
    }
    const saved = ports.saveCustomerRestaurantDetails
      ? await ports.saveCustomerRestaurantDetails({
          companyId: session.companyId,
          conversationId: session.conversationId,
          name: contact.name,
          phone: contact.phone,
          deliveryAddress,
        })
      : { saved: false, customerId: null };
    return {
      success: true,
      previousCartExpired,
      guestContact: contact,
      deliveryAddress,
      customerId: saved.customerId,
      customerSaved: saved.saved,
    };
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
    explicitLanguageByConversation.set(input.conversationId, {
      latestText: latestConversationText(input.conversationTexts),
      language,
    });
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
    const openBeforeBranch = await loadOpenCart(ports, session);
    if (!openBeforeBranch) {
      const missing = await missingCartFailure(ports, session);
      if (missing.code === "cart_expired") return missing;
    }
    if (session.context.branchResolved !== true || !session.context.branchId) {
      const pending = openBeforeBranch;
      if (pending?.fulfillmentMethod === "pickup" || !pending?.fulfillmentMethod) {
        return fail("restaurant_pickup_branch_required", {
          customerChoosesBranch: true,
          branchAssigned: false,
          cartKept: true,
        });
      }
      return fail("restaurant_precise_location_required", {
        status: "NEEDS_PRECISE_LOCATION",
        branchAssigned: false,
      });
    }
    const cart = await loadOpenCart(ports, session);
    if (!cart) return missingCartFailure(ports, session);
    if (cart.items.length === 0) return fail("restaurant_cart_missing");
    if (!cart.fulfillmentMethod) return fail("fulfillment_required");
    if (!cart.guestContact?.phone?.trim()) {
      return fail("restaurant_contact_required", { askedFor: "mobile_number" });
    }
    if (cart.fulfillmentMethod === "delivery") {
      const line1 = typeof cart.deliveryAddress?.line1 === "string" ? cart.deliveryAddress.line1.trim() : "";
      if (!line1 || line1 === "map_pin") {
        return fail("restaurant_delivery_address_required", { askedFor: "delivery_address" });
      }
      const unconfirmed = deliveryLocationConfirmationFailure(cart);
      if (unconfirmed) return unconfirmed;
    }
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
      customerChoosesBranch: cart.fulfillmentMethod === "pickup" && session.ordering.branchMode !== "dedicated",
    };
  });
}

async function conversationOwnsOrder(
  ports: RestaurantOrderToolPorts,
  session: Session,
  orderId: string,
): Promise<boolean> {
  if (ports.conversationOwnsOrder) {
    return ports.conversationOwnsOrder({
      companyId: session.companyId,
      conversationId: session.conversationId,
      orderId,
    });
  }
  if (!ports.getOrderStatus) return session.context.lastOrderId === orderId;
  const status = await ports.getOrderStatus({
    conversationId: session.conversationId,
    orderId,
  });
  return status.found === true;
}

async function issueOnlinePaymentLink(
  ports: RestaurantOrderToolPorts,
  session: Session,
  order: RestaurantOrderSnapshot,
): Promise<Record<string, unknown>> {
  if (order.paymentMethod !== "online") {
    return { paymentLinkCreated: false, paid: order.paymentStatus === "paid" };
  }
  if (order.paymentStatus === "paid") {
    return { paymentLinkCreated: false, paid: true, paymentStatus: "paid", checkoutUrl: null };
  }
  if (!(await conversationOwnsOrder(ports, session, order.id))) {
    return { paymentLinkCreated: false, paid: false, paymentLinkError: "order_not_found" };
  }
  if (!ports.createOnlinePaymentLink) {
    return { paymentLinkCreated: false, paid: false, paymentLinkError: "restaurant_payment_unavailable" };
  }
  try {
    const link = await ports.createOnlinePaymentLink({
      companyId: session.companyId,
      orderId: order.id,
      idempotencyKey: `social-pay:${order.id}`,
    });
    const checkoutUrl = typeof link.checkoutUrl === "string" ? link.checkoutUrl : "";
    if (!/^https:\/\//i.test(checkoutUrl)) {
      return { paymentLinkCreated: false, paid: false, paymentLinkError: "restaurant_payment_unavailable" };
    }
    let sent = false;
    let sendReason: string | undefined;
    if (ports.sendOnlinePaymentLink) {
      try {
        const delivery = await ports.sendOnlinePaymentLink({
          companyId: session.companyId,
          conversationId: session.conversationId,
          sourceChannel: session.sourceChannel,
          checkoutUrl,
          language: session.context.contentLanguage,
          orderNumber: order.orderNumber,
          amount: typeof link.amount === "number" ? link.amount : order.total,
          currency: typeof link.currency === "string" && link.currency ? link.currency : order.currency,
        });
        sent = delivery.sent === true;
        sendReason = delivery.reason;
      } catch {
        sent = false;
        sendReason = "send_failed";
      }
    }
    return {
      paymentLinkCreated: true,
      paid: false,
      paymentStatus: link.paymentStatus || order.paymentStatus,
      checkoutUrl,
      expiresAt: link.expiresAt ?? null,
      paymentLinkSent: sent,
      ...(sendReason ? { paymentLinkSendReason: sendReason } : {}),
    };
  } catch (error) {
    if (error instanceof RestaurantOrderError) {
      return { paymentLinkCreated: false, paid: false, paymentLinkError: error.code };
    }
    return { paymentLinkCreated: false, paid: false, paymentLinkError: "restaurant_payment_unavailable" };
  }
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
    const latestCustomerText = latestConversationText(input.conversationTexts);
    if (latestCustomerText && !isExplicitRestaurantOrderConfirmation(latestCustomerText)) {
      return fail("restaurant_confirmation_required", { askToConfirm: true, orderCreated: false });
    }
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
        const link = existing.paymentMethod === "online"
          ? await issueOnlinePaymentLink(ports, session, existing)
          : { paymentLinkCreated: false, paid: existing.paymentStatus === "paid" };
        return { success: true, duplicateConfirmation: true, order: orderView(existing), ...link };
      }
    }

    if (currentCart && currentCart.status !== "confirmed" && Date.parse(currentCart.expiresAt) <= Date.now()) {
      return fail("cart_expired", { cartExpired: true, orderCreated: false });
    }
    if (currentCart && currentCart.status !== "open" && currentCart.status !== "confirmed") {
      return fail("cart_not_open", { orderCreated: false, cartKept: false });
    }
    if (currentCart && session.context.branchId && currentCart.branchId !== session.context.branchId) {
      return fail("restaurant_branch_required", { orderCreated: false, cartKept: true });
    }

    const cartBeforeConfirm = await loadOpenCart(ports, session) ?? await loadContextCart(ports, session);
    if (cartBeforeConfirm?.fulfillmentMethod === "delivery" || cartBeforeConfirm?.deliveryAddress?.locationReceived === true) {
      const unconfirmed = deliveryLocationConfirmationFailure({
        ...cartBeforeConfirm,
        fulfillmentMethod: "delivery",
      });
      if (unconfirmed) return unconfirmed;
      const confirmed = confirmedDeliveryPoint(cartBeforeConfirm.deliveryAddress);
      if (confirmed) {
        const routed = await routeCustomerFulfillment(ports, session, "delivery", {
          latitude: confirmed.latitude,
          longitude: confirmed.longitude,
        });
        if (routed.success === false) return routed;
      }
    }

    const paymentMethod = input.paymentMethod ?? session.context.summaryPaymentMethod ?? null;
    if (paymentMethod !== "cash" && paymentMethod !== "online") {
      return fail("restaurant_summary_required");
    }
    const openCart = await loadOpenCart(ports, session);
    if (openCart) {
      const closed = await assertImmediateOrderingOpen(
        ports,
        session,
        openCart.branchId,
        openCart.fulfillmentMethod === "pickup" || openCart.fulfillmentMethod === "delivery"
          ? openCart.fulfillmentMethod
          : null,
      );
      if (closed) return closed;
    }
    if (!ports.assertOrderSummary) return fail("restaurant_tool_unavailable");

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
        const link = existing.paymentMethod === "online"
          ? await issueOnlinePaymentLink(ports, session, existing)
          : { paymentLinkCreated: false, paid: existing.paymentStatus === "paid" };
        return { success: true, duplicateConfirmation: true, order: orderView(existing), ...link };
      }
      return fail("restaurant_summary_required");
    }

    const cart = await loadOpenCart(ports, session);
    if (!cart) return missingCartFailure(ports, session);
    const closed = await assertImmediateOrderingOpen(
      ports,
      session,
      cart.branchId,
      cart.fulfillmentMethod === "pickup" || cart.fulfillmentMethod === "delivery" ? cart.fulfillmentMethod : null,
    );
    if (closed) return closed;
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
      if (
        error instanceof RestaurantOrderError &&
        (error.code === "restaurant_closed" ||
          error.code === "restaurant_schedule_unavailable" ||
          error.code === "branch_not_accepting" ||
          error.code === "pickup_disabled" ||
          error.code === "delivery_disabled" ||
          error.code === "module_disabled")
      ) {
        const closed = cart
          ? await assertImmediateOrderingOpen(
              ports,
              session,
              cart.branchId,
              cart.fulfillmentMethod === "pickup" || cart.fulfillmentMethod === "delivery"
                ? cart.fulfillmentMethod
                : null,
            )
          : null;
        return closed ?? fail(error.code, { orderCreated: false });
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
    const link = paymentMethod === "online"
      ? await issueOnlinePaymentLink(ports, session, snapshot)
      : { paymentLinkCreated: false, paid: snapshot.paymentStatus === "paid" };
    return {
      success: true,
      orderCreated: true,
      duplicateConfirmation: false,
      order: orderView(snapshot),
      ...link,
      paid: snapshot.paymentStatus === "paid",
    };
  });
}

function deliveryCoordinateFields(latitude: number, longitude: number) {
  return {
    latitude,
    longitude,
    lat: latitude,
    lng: longitude,
    locationUrl: `https://maps.google.com/?q=${latitude},${longitude}`,
  };
}

function sameDeliveryPoint(
  left: { latitude: number; longitude: number } | null,
  right: { latitude: number; longitude: number } | null,
): boolean {
  return Boolean(
    left &&
    right &&
    Math.abs(left.latitude - right.latitude) < 1e-7 &&
    Math.abs(left.longitude - right.longitude) < 1e-7,
  );
}

function receivedLocationFields(
  point: { latitude: number; longitude: number },
  existing: Record<string, unknown>,
) {
  const previous = validDeliveryPoint(existing.receivedLatitude ?? existing.latitude, existing.receivedLongitude ?? existing.longitude);
  const keepConfirmation = existing.locationConfirmed === true && sameDeliveryPoint(previous, point);
  return {
    ...deliveryCoordinateFields(point.latitude, point.longitude),
    locationReceived: true,
    receivedLatitude: point.latitude,
    receivedLongitude: point.longitude,
    locationRejected: false,
    locationConfirmed: keepConfirmation,
    confirmedLatitude: keepConfirmation ? point.latitude : null,
    confirmedLongitude: keepConfirmation ? point.longitude : null,
  };
}

function confirmedDeliveryPoint(address: Record<string, unknown> | null | undefined) {
  if (!address || address.locationConfirmed !== true || address.locationRejected === true) return null;
  const confirmed = validDeliveryPoint(address.confirmedLatitude, address.confirmedLongitude);
  const current = validDeliveryPoint(address.latitude ?? address.lat, address.longitude ?? address.lng);
  return confirmed && sameDeliveryPoint(confirmed, current) ? confirmed : null;
}

function deliveryLocationConfirmationFailure(cart: RestaurantCart | null): Failure | null {
  if (!cart || cart.fulfillmentMethod !== "delivery") return null;
  if (confirmedDeliveryPoint(cart.deliveryAddress)) return null;
  if (cart.deliveryAddress?.locationRejected === true) {
    return fail("restaurant_location_rejected", { locationConfirmed: false, askedFor: "whatsapp_location" });
  }
  return fail("restaurant_location_confirmation_required", {
    locationReceived: cart.deliveryAddress?.locationReceived === true,
    locationConfirmed: false,
    askedFor: "location_confirmation",
  });
}

function usableCustomerName(value: unknown): string | null {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > 80) return null;
  if (/^\+?\d[\d\s-]{6,}$/.test(name)) return null;
  if (/^(customer|guest|whatsapp|unknown|عميل)$/i.test(name)) return null;
  return name;
}

async function linkTrustedCustomerToCart(
  ports: RestaurantOrderToolPorts,
  session: Session,
  cartId: string,
): Promise<void> {
  if (!ports.linkCartCustomer) return;
  const channel = await ports.loadConversationChannel({
    companyId: session.companyId,
    conversationId: session.conversationId,
  });
  if (!channel.trustedCustomerId) return;
  await ports.linkCartCustomer({
    companyId: session.companyId,
    cartId,
    customerId: channel.trustedCustomerId,
  });
}

async function loadReturningCustomer(
  ports: RestaurantOrderToolPorts,
  session: Session,
): Promise<Record<string, unknown> | null> {
  if (!ports.readCustomerProfile) return null;
  const profile = await ports.readCustomerProfile({ conversationId: session.conversationId }).catch(() => null);
  if (!profile || profile.found !== true) return { known: false };
  const addresses = Array.isArray(profile.savedAddresses) ? profile.savedAddresses : [];
  return {
    known: true,
    name: usableCustomerName(profile.name),
    phoneVerified: Boolean(typeof profile.phone === "string" && profile.phone.trim()),
    savedAddressCount: addresses.length,
    savedAddresses: addresses.map((row) => savedAddressView(row)),
  };
}

function savedAddressView(row: unknown): Record<string, unknown> {
  const address = row && typeof row === "object" ? row as Record<string, unknown> : {};
  const point = validDeliveryPoint(address.latitude, address.longitude);
  return {
    addressId: typeof address.addressId === "string" ? address.addressId : null,
    label: typeof address.label === "string" ? address.label : null,
    isDefault: address.isDefault === true,
    summary: [address.label, address.street, address.buildingNumber, address.floor, address.apartment, address.area, address.city, address.addressLine]
      .map((part) => (typeof part === "string" ? part.trim() : ""))
      .filter(Boolean)
      .join(", "),
    country: address.country ?? null,
    city: address.city ?? null,
    area: address.area ?? null,
    street: address.street ?? null,
    buildingNumber: address.buildingNumber ?? null,
    floor: address.floor ?? null,
    apartment: address.apartment ?? null,
    landmark: address.landmark ?? null,
    addressLine: address.addressLine ?? null,
    hasCoordinates: Boolean(point),
    latitude: point?.latitude ?? null,
    longitude: point?.longitude ?? null,
  };
}

function validDeliveryPoint(latitude: unknown, longitude: unknown): { latitude: number; longitude: number } | null {
  if (latitude == null || longitude == null || latitude === "" || longitude === "") return null;
  const lat = typeof latitude === "number" ? latitude : Number(latitude);
  const lng = typeof longitude === "number" ? longitude : Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { latitude: lat, longitude: lng };
}

function locationFromConversation(texts: readonly string[] | undefined): {
  latitude: number;
  longitude: number;
} | null {
  const latest = [...(texts ?? [])].reverse().find((text) => text.trim().length > 0);
  if (!latest) return null;
  const match = latest.match(/(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/);
  if (!match) return null;
  return validDeliveryPoint(Number(match[1]), Number(match[2]));
}

async function expiredContextCartFailure(
  ports: RestaurantOrderToolPorts,
  session: Session,
): Promise<Failure | null> {
  const cart = await loadContextCart(ports, session);
  if (cart && (cart.status !== "open" || Date.parse(cart.expiresAt) <= Date.now())) {
    return fail("cart_expired", { cartKept: false, cartExpired: true, locationSaved: false });
  }
  return null;
}

async function persistDeliveryPoint(
  ports: RestaurantOrderToolPorts,
  session: Session,
  point: { latitude: number; longitude: number },
  address: string | null,
): Promise<{
  locationSaved: boolean;
  conversationSaved: boolean;
  cartSaved: boolean;
  customerSaved: boolean;
}> {
  let conversationSaved = false;
  let cartSaved = false;
  let customerSaved = false;
  try {
    if (ports.saveConversationDeliveryPoint) {
      await ports.saveConversationDeliveryPoint({
        companyId: session.companyId,
        conversationId: session.conversationId,
        latitude: point.latitude,
        longitude: point.longitude,
      });
      conversationSaved = true;
      await refreshSessionContext(ports, session);
    }
    const cart = await loadContextCart(ports, session);
    if (
      cart &&
      cart.status === "open" &&
      Date.parse(cart.expiresAt) > Date.now() &&
      ports.cartSetDeliveryAddress
    ) {
      const existing = cart.deliveryAddress ?? {};
      await ports.cartSetDeliveryAddress({
        ...cartRef(session, cart.id),
        deliveryAddress: {
          ...existing,
          ...(address?.trim() ? { line1: address.trim() } : {}),
          ...receivedLocationFields(point, existing),
        },
      });
      cartSaved = true;
    }
    if (ports.saveCustomerDeliveryCoordinates) {
      const saved = await ports.saveCustomerDeliveryCoordinates({
        companyId: session.companyId,
        conversationId: session.conversationId,
        latitude: point.latitude,
        longitude: point.longitude,
        addressId: null,
      });
      customerSaved = saved.saved;
    }
  } catch {
    return { locationSaved: false, conversationSaved, cartSaved, customerSaved };
  }
  return {
    locationSaved: conversationSaved || cartSaved || customerSaved || !ports.saveConversationDeliveryPoint,
    conversationSaved,
    cartSaved,
    customerSaved,
  };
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
    confirmLocation?: boolean;
    rejectLocation?: boolean;
  },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    if (input.confirmLocation === true || input.rejectLocation === true) {
      return settleDeliveryLocationConfirmation(ports, session, input);
    }
    const fromText = locationFromConversation(input.conversationTexts);
    const point = validDeliveryPoint(input.latitude, input.longitude) ?? fromText;
    if (!point) {
      return fail("restaurant_precise_location_required", {
        status: "NEEDS_PRECISE_LOCATION",
        askedFor: "whatsapp_location",
        addressAccepted: Boolean(input.address),
      });
    }
    const expired = await expiredContextCartFailure(ports, session);
    if (expired) return expired;
    const saved = await persistDeliveryPoint(ports, session, point, input.address);
    if (!saved.locationSaved) {
      return fail("restaurant_location_save_failed", { locationSaved: false, cartKept: true });
    }
    const cart = await loadContextCart(ports, session);
    const method = input.method ?? (cart?.fulfillmentMethod === "pickup" ? "pickup" : "delivery");
    if (method === "pickup") {
      const menu = await loadServiceMenu(ports, session);
      const choices = menu ? pickupBranchChoices(ports, session, scopedBranches(menu, session)) : [];
      if (choices.length === 0) {
        return fail("restaurant_pickup_unavailable", { customerChoosesBranch: true, branches: [], cartKept: true });
      }
      return fail("restaurant_pickup_branch_required", {
        customerChoosesBranch: true,
        branches: choices.map(({ id: _id, ...branch }) => branch),
        cartKept: true,
      });
    }
    const routed = await routeCustomerFulfillment(ports, session, "delivery", {
      latitude: point.latitude,
      longitude: point.longitude,
      ...(input.address ? { address: input.address } : {}),
    });
    return {
      ...routed,
      locationSaved: saved.locationSaved,
      conversationSaved: saved.conversationSaved,
      cartSaved: saved.cartSaved,
      customerSaved: saved.customerSaved,
      locationReceived: true,
      locationConfirmed: false,
      askToConfirmLocation: true,
      latitude: point.latitude,
      longitude: point.longitude,
      lat: point.latitude,
      lng: point.longitude,
    };
  });
}

async function settleDeliveryLocationConfirmation(
  ports: RestaurantOrderToolPorts,
  session: Session,
  input: RestaurantConversationRef & {
    latitude: number | null;
    longitude: number | null;
    confirmLocation?: boolean;
    rejectLocation?: boolean;
  },
): Promise<RestaurantToolResult> {
  const expired = await expiredContextCartFailure(ports, session);
  if (expired) return expired;
  const cart = await loadOpenCart(ports, session);
  if (!cart || !ports.cartSetDeliveryAddress) return fail("restaurant_cart_missing");
  const existing = cart.deliveryAddress ?? {};
  const received = validDeliveryPoint(existing.receivedLatitude ?? existing.latitude, existing.receivedLongitude ?? existing.longitude);
  if (!received) return fail("restaurant_precise_location_required", { locationReceived: false, locationConfirmed: false });
  const requested = validDeliveryPoint(input.latitude, input.longitude);
  if (requested && !sameDeliveryPoint(requested, received)) {
    return fail("restaurant_location_confirmation_required", {
      locationConfirmed: false,
      reason: "confirmation_does_not_match_received_location",
    });
  }
  if (input.rejectLocation === true) {
    await ports.cartSetDeliveryAddress({
      ...cartRef(session, cart.id),
      deliveryAddress: {
        ...existing,
        locationConfirmed: false,
        locationRejected: true,
        confirmedLatitude: null,
        confirmedLongitude: null,
      },
    });
    return fail("restaurant_location_rejected", {
      locationReceived: true,
      locationConfirmed: false,
      locationRejected: true,
      askedFor: "whatsapp_location",
    });
  }
  if (existing.locationRejected === true) {
    return fail("restaurant_location_rejected", { locationConfirmed: false, askedFor: "whatsapp_location" });
  }
  await ports.cartSetDeliveryAddress({
    ...cartRef(session, cart.id),
    deliveryAddress: {
      ...existing,
      ...deliveryCoordinateFields(received.latitude, received.longitude),
      locationReceived: true,
      receivedLatitude: received.latitude,
      receivedLongitude: received.longitude,
      locationConfirmed: true,
      locationRejected: false,
      confirmedLatitude: received.latitude,
      confirmedLongitude: received.longitude,
    },
  });
  const addressId = typeof existing.addressId === "string" ? existing.addressId : null;
  if (addressId && ports.saveCustomerDeliveryCoordinates) {
    await ports.saveCustomerDeliveryCoordinates({
      companyId: session.companyId,
      conversationId: session.conversationId,
      latitude: received.latitude,
      longitude: received.longitude,
      addressId,
    });
  }
  const routed = await routeCustomerFulfillment(ports, session, "delivery", {
    latitude: received.latitude,
    longitude: received.longitude,
  });
  return {
    ...routed,
    locationReceived: true,
    locationConfirmed: routed.success === true,
    confirmedLatitude: received.latitude,
    confirmedLongitude: received.longitude,
    latitude: received.latitude,
    longitude: received.longitude,
    lat: received.latitude,
    lng: received.longitude,
  };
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
    const cart = await loadContextCart(ports, session);
    const confirmed = confirmedDeliveryPoint(cart?.deliveryAddress);
    const requested = validDeliveryPoint(input.latitude, input.longitude);
    if (cart && (cart.fulfillmentMethod === "delivery" || cart.deliveryAddress?.locationReceived === true)) {
      const unconfirmed = deliveryLocationConfirmationFailure({
        ...cart,
        fulfillmentMethod: "delivery",
      });
      if (unconfirmed) return unconfirmed;
    }
    const point = confirmed ?? requested;
    if (!point) {
      return fail("restaurant_precise_location_required", {
        status: "NEEDS_PRECISE_LOCATION",
        askedFor: "whatsapp_location",
      });
    }
    if (confirmed && requested && !sameDeliveryPoint(confirmed, requested)) {
      return fail("restaurant_location_confirmation_required", {
        locationConfirmed: false,
        reason: "coverage_requires_confirmed_location",
      });
    }
    return routeCustomerDelivery(ports, session, {
      latitude: point.latitude,
      longitude: point.longitude,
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
    const menu = await loadPricedMenu(ports, session);
    const item = resolveRestaurantMenuItem(menu, input.productId, input.conversationId);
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
      originalPrice: item.offerEnabled === true && typeof item.originalPrice === "number" ? item.originalPrice : null,
      offerEnabled: item.offerEnabled === true,
      currency: normalizeCurrencyCode(menu.currency) ?? item.currency,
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
    if (session.context.branchId) return { success: true, ...config };
    const menu = await loadServiceMenu(ports, session);
    if (!menu) return { success: true, ...config, paymentConfigurationLoaded: false };
    const summary = serviceSummary(ports, scopedBranches(menu, session));
    if (!summary.paymentKnown) return { success: true, ...config, paymentConfigurationLoaded: false };
    return {
      success: true,
      cashEnabled: summary.services.cash === true,
      onlinePaymentEnabled: summary.services.onlinePayment === true,
      merchantVerified: config.merchantVerified === true,
      paymentConfigurationLoaded: true,
      branchAssigned: false,
    };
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
    if (!(await conversationOwnsOrder(ports, session, order.id))) return fail("order_not_found");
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
      const checkoutUrl = typeof link.checkoutUrl === "string" ? link.checkoutUrl : "";
      if (!/^https:\/\//i.test(checkoutUrl)) return fail("restaurant_payment_unavailable");
      return {
        success: true,
        paid: false,
        paymentStatus: link.paymentStatus || order.paymentStatus,
        checkoutUrl,
        orderId: order.id,
        orderNumber: order.orderNumber,
        amount: typeof link.amount === "number" ? link.amount : order.total,
        currency: typeof link.currency === "string" && link.currency ? link.currency : order.currency,
        expiresAt: link.expiresAt ?? null,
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
      orderNumber: typeof created.orderNumber === "string" ? created.orderNumber : undefined,
      amount: typeof created.amount === "number" ? created.amount : undefined,
      currency: typeof created.currency === "string" ? created.currency : undefined,
    });
    return {
      ...created,
      sent: sent.sent === true,
      ...(sent.reason ? { sendReason: sent.reason } : {}),
      paid: false,
    };
  });
}

export function readRestaurantPaymentStatus(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { orderId: string | null },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    const orderId = input.orderId ?? session.context.lastOrderId;
    if (orderId && !(await conversationOwnsOrder(ports, session, orderId))) {
      return fail("order_not_found");
    }
    const status = await getRestaurantOrderStatus(ports, { ...input, orderId });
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

export function listRestaurantSavedAddresses(
  ports: RestaurantOrderToolPorts,
  ref: RestaurantConversationRef,
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, ref);
    if (isFailure(session)) return session;
    if (!ports.listSavedAddresses) return fail("restaurant_tool_unavailable");
    const addresses = await ports.listSavedAddresses({
      companyId: session.companyId,
      conversationId: session.conversationId,
    });
    return {
      success: true,
      addresses: addresses.map((row) => savedAddressView(row)),
      selectionRequired: addresses.length > 0,
      autoSelected: false,
    };
  });
}

export function selectRestaurantSavedAddress(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { addressId: string },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    if (!ports.listSavedAddresses || !ports.cartSetDeliveryAddress) return fail("restaurant_tool_unavailable");
    const cart = await loadOpenCart(ports, session);
    if (!cart) {
      const contextCart = await loadContextCart(ports, session);
      if (contextCart && (contextCart.status !== "open" || Date.parse(contextCart.expiresAt) <= Date.now())) {
        return fail("cart_expired", { cartKept: false, cartExpired: true });
      }
      return fail("restaurant_cart_missing");
    }
    await linkTrustedCustomerToCart(ports, session, cart.id);
    const addresses = await ports.listSavedAddresses({
      companyId: session.companyId,
      conversationId: session.conversationId,
    });
    const selected = addresses.find((row) => row.addressId === input.addressId);
    if (!selected) return fail("restaurant_address_not_found", { addressSelected: false });
    const view = savedAddressView(selected);
    const point = validDeliveryPoint(view.latitude, view.longitude);
    const line1 = typeof view.summary === "string" && view.summary ? view.summary : "saved_address";
    await ports.cartSetDeliveryAddress({
      ...cartRef(session, cart.id),
      deliveryAddress: {
        addressId: view.addressId,
        label: view.label,
        line1,
        country: view.country,
        city: view.city,
        area: view.area,
        street: view.street,
        buildingNumber: view.buildingNumber,
        floor: view.floor,
        apartment: view.apartment,
        landmark: view.landmark,
        ...(point ? receivedLocationFields(point, {}) : { locationReceived: false, locationConfirmed: false }),
      },
    });
    if (!point) {
      return {
        success: true,
        addressSelected: true,
        addressId: view.addressId,
        coverageVerified: false,
        askedFor: "whatsapp_location",
        code: "restaurant_precise_location_required",
        cart: await cartView(ports, session, cart.id),
      };
    }
    const routed = await routeCustomerFulfillment(ports, session, "delivery", {
      latitude: point.latitude,
      longitude: point.longitude,
      address: line1,
    });
    return {
      ...routed,
      addressSelected: true,
      addressId: view.addressId,
      coverageVerified: routed.success === true,
      locationReceived: true,
      locationConfirmed: false,
      askToConfirmLocation: true,
      latitude: point.latitude,
      longitude: point.longitude,
      lat: point.latitude,
      lng: point.longitude,
    };
  });
}

export function saveRestaurantCustomerAddress(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & {
    address: Record<string, unknown>;
    saveForFuture: boolean;
    makeDefault: boolean;
    customerConfirmedDefault: boolean;
  },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    const cart = await loadOpenCart(ports, session);
    if (!cart) {
      const contextCart = await loadContextCart(ports, session);
      if (contextCart && (contextCart.status !== "open" || Date.parse(contextCart.expiresAt) <= Date.now())) {
        return fail("cart_expired", { cartKept: false, cartExpired: true });
      }
    }
    const point = validDeliveryPoint(input.address.latitude, input.address.longitude);
    if (input.makeDefault && input.customerConfirmedDefault !== true) {
      return fail("restaurant_confirmation_required", { saved: false });
    }
    if (!input.saveForFuture) {
      return { success: true, saved: false, savedForFuture: false };
    }
    if (!ports.saveSavedAddress) return fail("restaurant_tool_unavailable");
    const saved = await ports.saveSavedAddress({
      companyId: session.companyId,
      conversationId: session.conversationId,
      address: {
        ...input.address,
        latitude: point?.latitude ?? null,
        longitude: point?.longitude ?? null,
      },
      makeDefault: input.makeDefault && input.customerConfirmedDefault === true,
    });
    if (!saved.saved) return fail("restaurant_address_save_failed", { saved: false });
    return { success: true, saved: true, addressId: saved.addressId, savedForFuture: true };
  });
}

export function updateRestaurantCustomerAddress(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { addressId: string; address: Record<string, unknown> },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    if (!ports.updateSavedAddress) return fail("restaurant_tool_unavailable");
    const point = validDeliveryPoint(input.address.latitude, input.address.longitude);
    const saved = await ports.updateSavedAddress({
      companyId: session.companyId,
      conversationId: session.conversationId,
      addressId: input.addressId,
      address: {
        ...input.address,
        latitude: point?.latitude ?? input.address.latitude ?? null,
        longitude: point?.longitude ?? input.address.longitude ?? null,
      },
    });
    if (!saved.saved) return fail("restaurant_address_not_found", { saved: false });
    return { success: true, saved: true, addressId: input.addressId, historicalOrdersUnchanged: true };
  });
}

export function setRestaurantDefaultAddress(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & { addressId: string; customerConfirmed: boolean },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    if (input.customerConfirmed !== true) return fail("restaurant_confirmation_required");
    if (!ports.setDefaultSavedAddress) return fail("restaurant_tool_unavailable");
    const saved = await ports.setDefaultSavedAddress({
      companyId: session.companyId,
      conversationId: session.conversationId,
      addressId: input.addressId,
    });
    if (!saved.saved) return fail("restaurant_address_not_found", { saved: false });
    return { success: true, saved: true, addressId: input.addressId, autoSelectedForOrder: false };
  });
}

export function reorderRestaurantPreviousOrder(
  ports: RestaurantOrderToolPorts,
  input: RestaurantConversationRef & {
    orderId: string | null;
    replaceCartConfirmed: boolean;
    keepAvailableOnly: boolean;
  },
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, input);
    if (isFailure(session)) return session;
    if (!ports.findCustomerOrders) return fail("restaurant_tool_unavailable");
    const orders = await ports.findCustomerOrders({ conversationId: input.conversationId });
    const rows = Array.isArray(orders) ? orders as Array<Record<string, unknown>> : [];
    if (rows.length === 0) return fail("restaurant_previous_order_missing", { orders: [] });
    const selected = input.orderId
      ? rows.find((row) => row.orderId === input.orderId)
      : rows[0];
    if (!selected || typeof selected.orderId !== "string") {
      return fail("restaurant_previous_order_missing");
    }
    const openCart = await loadOpenCart(ports, session);
    if (openCart && openCart.items.length > 0 && input.replaceCartConfirmed !== true) {
      return fail("restaurant_cart_already_active", {
        cartKept: true,
        askedFor: "replace_cart_confirmation",
        orderId: selected.orderId,
      });
    }
    const historical = await ports.loadOrderSnapshot({
      companyId: session.companyId,
      orderId: selected.orderId,
    });
    if (!historical) return fail("order_not_found");
    const menu = await loadPricedMenu(ports, session);
    const unavailable: Array<Record<string, unknown>> = [];
    const changed: Array<Record<string, unknown>> = [];
    const ready: Array<{ productId: string; quantity: number; variantId: string | null; modifierIds: string[] }> = [];
    for (const line of historical.items) {
      const item = menu.items.find((row) => row.id === line.productId);
      if (!line.productId || !item || item.available === false) {
        unavailable.push({ name: line.productName, productId: line.productId, quantity: line.quantity });
        continue;
      }
      const variantIds = item.variants.flatMap((group) => group.options.map((option) => option.id));
      const modifierIds = item.modifiers.flatMap((group) => group.options.map((option) => option.id));
      const variantId = line.variantId ?? null;
      const wantedModifiers = line.modifierIds ?? [];
      if ((variantId && !variantIds.includes(variantId)) || wantedModifiers.some((id) => !modifierIds.includes(id))) {
        changed.push({
          name: line.productName,
          productId: line.productId,
          variantId,
          modifierIds: wantedModifiers,
        });
        continue;
      }
      ready.push({
        productId: line.productId,
        quantity: line.quantity,
        variantId,
        modifierIds: wantedModifiers,
      });
    }
    if ((unavailable.length > 0 || changed.length > 0) && input.keepAvailableOnly !== true) {
      return {
        success: false,
        code: "restaurant_reorder_items_changed",
        historicalOrderUnchanged: true,
        orderCreated: false,
        unavailable,
        changed,
        available: ready,
        askedFor: "keep_available_or_replace",
      };
    }
    if (ready.length === 0) {
      return fail("restaurant_previous_order_unavailable", {
        historicalOrderUnchanged: true,
        unavailable,
        changed,
      });
    }
    const added = [];
    for (const line of ready) {
      const result = await addRestaurantCartItem(ports, {
        ...input,
        productId: line.productId,
        quantity: line.quantity,
        variantId: line.variantId,
        modifierIds: line.modifierIds,
        specialInstructions: null,
      });
      if (result.success !== true) {
        unavailable.push({ productId: line.productId, reason: result.code ?? "unavailable" });
        if (input.keepAvailableOnly !== true) {
          return {
            success: false,
            code: "restaurant_reorder_items_changed",
            historicalOrderUnchanged: true,
            orderCreated: false,
            unavailable,
            changed,
            askedFor: "keep_available_or_replace",
          };
        }
        continue;
      }
      added.push(line.productId);
    }
    const cart = await loadOpenCart(ports, session);
    return {
      success: true,
      historicalOrderUnchanged: true,
      orderCreated: false,
      copiedHistoricalPrices: false,
      copiedFulfillment: false,
      copiedPayment: false,
      sourceOrderId: selected.orderId,
      added,
      unavailable,
      changed,
      cart: cart ? await cartView(ports, session, cart.id) : null,
      askedFor: "cart_review_and_fulfillment",
    };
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

export function getRestaurantMenuImages(
  ports: RestaurantOrderToolPorts,
  ref: RestaurantConversationRef,
): Promise<RestaurantToolResult> {
  return respond(async () => {
    const session = await openSession(ports, ref);
    if (isFailure(session)) return session;
    if (!ports.listPublishedMenuImages) {
      return fail("restaurant_configuration_unavailable", { imagesAvailable: false, images: [] });
    }
    const images = await ports.listPublishedMenuImages({ companyId: ref.companyId });
    if (!images) {
      return fail("restaurant_configuration_unavailable", { imagesAvailable: false, images: [] });
    }
    return {
      success: true,
      imagesAvailable: images.length > 0,
      pageCount: images.length,
      images: images.map((image) => ({
        page: image.page,
        caption: `Menu page ${image.page}`,
      })),
      imageSendPrepared: images.length > 0,
      imageDelivered: false,
    };
  });
}

export async function buildRestaurantEmployeeBriefing(
  ports: RestaurantOrderToolPorts,
  ref: RestaurantConversationRef,
  latestCustomerText: string,
  welcomeMessage?: string | null,
): Promise<string> {
  const context = await getRestaurantOrderingContext(ports, ref);
  const images = ports.listPublishedMenuImages
    ? await ports.listPublishedMenuImages({ companyId: ref.companyId }).catch(() => null)
    : null;
  const imageLine = restaurantMenuImageBriefing(
    images
      ? images.map((image) => ({ page: image.page, url: image.url, caption: `Menu page ${image.page}` }))
      : null,
  );
  if (context.success === false || context.configurationLoaded !== true) {
    console.warn("[restaurant-order] restaurant context missing", {
      companyId: ref.companyId,
      conversationId: ref.conversationId,
      code: context.code ?? "restaurant_configuration_unavailable",
    });
    return [
      "RESTAURANT BRIEFING",
      "Restaurant configuration could not be loaded. Tell the customer the restaurant information is temporarily unavailable. Do not invent services, hours, menu items, or prices.",
      imageLine,
    ].join("\n");
  }
  const services = context.services as Record<string, unknown> | undefined;
  const branches = Array.isArray(context.branches) ? context.branches as Array<Record<string, unknown>> : [];
  const branchLines = branches.map((branch) => {
    const hours = branch.hours && typeof branch.hours === "object" ? JSON.stringify(branch.hours) : "hours unavailable";
    return `- ${String(branch.name ?? "branch")}: accepting=${branch.acceptingOrders === true}; openNow=${branch.openNow === true}; pickup=${branch.pickup === true}; delivery=${branch.delivery === true}; localTime=${String(branch.localTime ?? "")}; timezone=${String(branch.timezone ?? "")}; nextOpen=${String(branch.nextOpenWeekday ?? "")} ${String(branch.nextOpenTime ?? "")}; hours=${hours}`;
  });
  const intent = latestCustomerText.trim();
  const publishedMenu = context.publishedMenu as { available?: boolean; itemCount?: number; categoryCount?: number } | undefined;
  return [
    "RESTAURANT BRIEFING",
    `You represent ${String(context.restaurantName ?? "this restaurant")}. The customer is already talking to this restaurant. Do not ask which restaurant or which menu type.`,
    welcomeMessage?.trim()
      ? `Configured welcome message:\n${welcomeMessage.trim()}\nIf the customer asks which restaurant this is, answer with that welcome message. Do not replace the restaurant identity with the company legal name.`
      : "",
    `Company identity: this conversation belongs to the selected restaurant company. Channel: ${String(context.channel ?? "unknown")}. Branch mode: ${String(context.branchMode ?? "shared")}. For pickup, the customer chooses an eligible branch by name or number. Delivery routing stays automatic.`,
    `Services enabled: pickup=${services?.pickup === true}; delivery=${services?.delivery === true}; dineIn=${services?.dineIn === true}; cash=${services?.cash === true}; onlinePayment=${services?.onlinePayment === true}.`,
    `Local time: ${String(context.localTime ?? "unavailable")} ${String(context.timezone ?? "")}. Ordering open now: ${context.openNow === true}. Schedule status: ${String(context.scheduleStatus ?? "unknown")}.`,
    `Published menu: available=${publishedMenu?.available === true}; items=${String(publishedMenu?.itemCount ?? 0)}; categories=${String(publishedMenu?.categoryCount ?? 0)}. Safe menu images available: ${context.menuImagesAvailable === true}; pages=${String(context.menuImagePageCount ?? 0)}.`,
    `Authoritative currency: ${String(context.currency ?? "unavailable")}. Use only this currency and the currency returned by restaurant tools for menu prices, variants, add-ons, cart totals, and the order summary. Never infer a currency from memory or a catalog item label.`,
    "For pickup, list eligible branches with number, name, address, hours, and availability, then wait for the customer to choose. Do not require a pin for pickup branch selection. For delivery, collect the customer name, phone, detailed address, building, and floor. Location is optional. Do not say a typed address is not enough. Do not claim pickup, delivery, branch assignment, cart changes, or a payment method are set unless the matching restaurant tool returned success.",
    "Branches:",
    ...branchLines,
    "If the customer asks about services, list the enabled services from this briefing. Do not ask which service they want to know about before listing them.",
    "Do not ask the customer for the restaurant name, company, channel, branch, enabled services, hours, open/closed status, or whether a published menu image exists. Those facts are already in this briefing.",
    "If the customer wants to order or see the menu, offer the published menu. If ordering is closed, say the restaurant is closed and give the next opening time from this briefing. Do not start an immediate order while closed.",
    "Cart inspection and existing order-status questions stay available while the restaurant is closed.",
    "When the customer writes in Egyptian Arabic, reply in natural Egyptian Arabic. Never invent services, menu items, prices, or opening hours.",
    intent ? restaurantIntentBriefing(classifyRestaurantCustomerIntent(intent)) : "",
    intent ? `Latest customer message: ${intent}` : "",
    readRestaurantMenuPresentation(ref.conversationId)
      ? `Last published menu or item result:\n${readRestaurantMenuPresentation(ref.conversationId)}`
      : "",
    imageLine,
  ].filter(Boolean).join("\n");
}
