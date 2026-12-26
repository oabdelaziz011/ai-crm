/**
 * Ports for conversational restaurant ordering (WhatsApp / Messenger / Instagram).
 * Carts, prices and orders belong to the Phase 4 restaurant RPCs. Sales orders are not involved.
 */

export type RestaurantSourceChannel = "whatsapp" | "messenger" | "instagram";
export type RestaurantContentLanguage = "ar" | "en" | "de";
export type RestaurantBranchMode = "dedicated" | "shared";
export type RestaurantFulfillmentMethod = "pickup" | "delivery";

export type RestaurantConversationChannel = {
  companyChannelId: string | null;
  sourceChannel: RestaurantSourceChannel | null;
  trustedCustomerId: string | null;
};

export type RestaurantChannelOrdering = {
  enabled: boolean;
  branchMode: RestaurantBranchMode;
  dedicatedBranchId: string | null;
};

export type RestaurantDeliveryZone = { id: string; name: string; fee: number };

export type RestaurantBranch = {
  id: string;
  name: string;
  pickupEnabled: boolean;
  deliveryEnabled: boolean;
  acceptingOrders: boolean;
  deliveryZones: RestaurantDeliveryZone[];
};

export type RestaurantOrderContext = {
  conversationId: string;
  companyId: string;
  companyChannelId: string;
  sourceChannel: RestaurantSourceChannel;
  /** Cart possession token. Never return it from a tool. */
  sessionKey: string;
  branchId: string | null;
  cartId: string | null;
  contentLanguage: RestaurantContentLanguage | null;
  lastOrderId: string | null;
  branchResolved?: boolean;
  fulfillmentZoneId?: string | null;
  summaryFingerprint?: string | null;
  summaryPaymentMethod?: "cash" | "online" | null;
  lastLatitude?: number | null;
  lastLongitude?: number | null;
};

/** Omitted fields keep the stored value. */
export type RestaurantOrderContextUpsert = {
  companyId: string;
  conversationId: string;
  companyChannelId: string;
  sourceChannel: RestaurantSourceChannel;
  sessionKey: string;
  branchId?: string | null;
  cartId?: string | null;
  contentLanguage?: RestaurantContentLanguage | null;
  lastOrderId?: string | null;
  forceBranchChange?: boolean;
};

export type RestaurantMenuVariantGroup = {
  id: string;
  name: string;
  required: boolean;
  minSelect: number;
  maxSelect: number;
  options: Array<{ id: string; name: string; priceDelta: number }>;
};

export type RestaurantMenuModifierGroup = {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  options: Array<{ id: string; name: string; price: number }>;
};

export type RestaurantMenuItem = {
  id: string;
  categoryId: string | null;
  name: string;
  description: string | null;
  price: number;
  currency: string;
  imageUrls?: string[];
  available?: boolean;
  sku?: string | null;
  variants: RestaurantMenuVariantGroup[];
  modifiers: RestaurantMenuModifierGroup[];
};

export type RestaurantMenu = {
  defaultLanguage: RestaurantContentLanguage | null;
  currency: string;
  branches: RestaurantBranch[];
  categories: Array<{ id: string; name: string }>;
  items: RestaurantMenuItem[];
};

export type RestaurantCartItem = {
  id: string;
  productId: string;
  quantity: number;
  variantId: string | null;
  modifierIds: string[];
  specialInstructions: string | null;
  itemNotes: string | null;
};

export type RestaurantGuestContact = {
  name: string | null;
  phone: string | null;
  email: string | null;
};

export type RestaurantCart = {
  id: string;
  companyId: string;
  branchId: string;
  status: "open" | "confirmed" | "expired" | "abandoned";
  expiresAt: string;
  fulfillmentMethod: RestaurantFulfillmentMethod | null;
  deliveryZoneId: string | null;
  deliveryAddress: Record<string, unknown> | null;
  guestContact: RestaurantGuestContact | null;
  items: RestaurantCartItem[];
};

export type RestaurantPricedLine = {
  cartItemId: string | null;
  productId: string | null;
  productName: string;
  quantity: number;
  unitPrice: number;
  lineSubtotal: number;
  variantName: string | null;
  modifierNames: string[];
};

export type RestaurantCartPrice = {
  currency: string;
  lines: RestaurantPricedLine[];
  subtotal: number;
  deliveryFee: number;
  discountAmount: number;
  taxMode: string | null;
  taxPercent: number;
  taxAmount: number;
  total: number;
};

export type RestaurantOrderSnapshot = {
  id: string;
  orderNumber: string;
  cartId: string;
  branchId: string;
  status: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  fulfillmentMethod: RestaurantFulfillmentMethod | "dine_in";
  currency: string;
  subtotal: number;
  deliveryFee: number;
  taxAmount: number;
  total: number;
  items: RestaurantPricedLine[];
  paymentMethod?: string | null;
};

export type RestaurantOrderTemplateResult =
  | { sent: true; messageId?: string | null }
  | { sent: false; reason: string };

/** Exception texts raised by the restaurant RPCs, with the explanation given to the model. */
export const RESTAURANT_ORDER_ERROR_REASONS: Readonly<Record<string, string>> = {
  branch_forbidden: "That branch is not available.",
  branch_not_accepting: "This branch is not accepting orders right now.",
  branch_not_found: "That branch does not exist.",
  branch_required: "A branch has to be selected first.",
  cart_empty: "The cart is empty.",
  cart_expired: "The cart expired. Add the items again.",
  cart_forbidden: "This cart cannot be used in this conversation.",
  cart_not_found: "The cart no longer exists.",
  cart_not_open: "The cart is already closed.",
  channel_forbidden: "This channel cannot be used for restaurant ordering.",
  conversation_forbidden: "This conversation cannot be used for restaurant ordering.",
  restaurant_branch_required: "The customer does not choose a branch. Resolve delivery from a precise location.",
  restaurant_confirmation_required: "Ask the customer to confirm before cancelling the order.",
  invalid_status_transition: "This order can no longer be cancelled under the restaurant order rules.",
  order_not_found: "That restaurant order was not found for this conversation.",
  restaurant_social_forbidden: "This restaurant action is not available.",
  currency_mismatch: "The dish cannot be priced in the restaurant currency.",
  delivery_disabled: "This branch does not deliver.",
  delivery_zone_inactive: "That delivery zone is not available.",
  delivery_zone_required: "Delivery needs a delivery zone.",
  delivery_area_uncovered: "This location is outside the branch delivery area.",
  delivery_location_required: "Delivery needs the customer's map location.",
  duplicate_modifier: "The same add-on was selected twice.",
  fulfillment_required: "Choose pickup or delivery first.",
  idempotency_key_reused: "This order request conflicts with an earlier order.",
  invalid_delivery_address: "The delivery address is not valid.",
  invalid_fulfillment_method: "Choose pickup or delivery.",
  invalid_guest_contact: "The contact details are not valid.",
  invalid_id: "That id is not valid. Use an id returned by the restaurant tools.",
  invalid_idempotency_key: "The order request could not be identified.",
  invalid_language: "That language is not supported.",
  invalid_price: "The server could not price this request.",
  invalid_quantity: "Quantity must be a whole number from 1 to 99.",
  invalid_source_channel: "This channel cannot be used for restaurant ordering.",
  item_not_found: "That cart line does not exist.",
  item_not_published: "That dish is not on the published menu.",
  item_unavailable: "That dish is not available.",
  item_unavailable_at_branch: "That dish is not available at this branch.",
  menu_not_published: "The menu is not published.",
  modifier_forbidden: "That add-on does not belong to this dish.",
  modifier_selection_invalid: "The number of selected add-ons does not match the dish rules.",
  modifier_unavailable: "That add-on is not available.",
  module_disabled: "Restaurant ordering is turned off for this company.",
  not_restaurant_menu: "That product is not a menu dish.",
  payment_unavailable: "This branch has no available payment method for this order.",
  restaurant_summary_changed:
    "The cart, branch, address, or total changed. Show the updated summary and ask the customer to confirm again.",
  restaurant_summary_required:
    "Present the complete order summary and ask the customer to confirm before creating the order.",
  pickup_disabled: "This branch does not offer pickup.",
  restaurant_social_branch_locked: "A different branch is already selected.",
  social_context_identity_immutable: "This conversation belongs to another channel.",
  source_channel_mismatch: "This conversation belongs to another channel.",
  unsupported_language: "That language is not supported.",
  variant_forbidden: "That option does not belong to this dish.",
  variant_required: "This dish needs an option to be chosen.",
  variant_selection_invalid: "That option selection does not match the dish rules.",
  variant_unavailable: "That option is not available.",
};

/** A rejection the restaurant database or an adapter reports with a stable code. */
export class RestaurantOrderError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "RestaurantOrderError";
    this.code = code;
  }
}

type CartRef = { companyId: string; cartId: string; sessionKey: string };

export type RestaurantOrderToolPorts = {
  loadConversationChannel(input: {
    companyId: string;
    conversationId: string;
  }): Promise<RestaurantConversationChannel>;

  getChannelOrdering(input: {
    companyId: string;
    companyChannelId: string;
  }): Promise<RestaurantChannelOrdering | null>;

  listAcceptingBranches(input: { companyId: string }): Promise<RestaurantBranch[]>;

  getContext(input: {
    companyId: string;
    conversationId: string;
  }): Promise<RestaurantOrderContext | null>;

  upsertContext(input: RestaurantOrderContextUpsert): Promise<RestaurantOrderContext>;

  browseMenu(input: {
    companyId: string;
    branchId: string | null;
    language: RestaurantContentLanguage | null;
  }): Promise<RestaurantMenu | null>;

  cartCreate(input: {
    companyId: string;
    branchId: string;
    sourceChannel: RestaurantSourceChannel;
    sessionKey: string;
    contentLanguage: RestaurantContentLanguage | null;
  }): Promise<{ cartId: string }>;

  /** Null when the cart no longer exists for this company. */
  cartGet(input: CartRef): Promise<RestaurantCart | null>;

  cartAddItem(
    input: CartRef & {
      productId: string;
      quantity: number;
      variantId: string | null;
      modifierIds: string[];
      specialInstructions: string | null;
    },
  ): Promise<void>;

  /** Replaces every editable field of the line. */
  cartUpdateItem(
    input: CartRef & {
      itemId: string;
      quantity: number;
      variantId: string | null;
      modifierIds: string[];
      specialInstructions: string | null;
      itemNotes: string | null;
    },
  ): Promise<void>;

  cartRemoveItem(input: CartRef & { itemId: string }): Promise<void>;

  cartSetFulfillment(
    input: CartRef & {
      method: RestaurantFulfillmentMethod;
      deliveryZoneId: string | null;
      deliveryAddress: Record<string, string> | null;
    },
  ): Promise<void>;

  /** Contact snapshot only. Never links or merges a customer. */
  cartSetGuestContact(input: CartRef & { contact: RestaurantGuestContact }): Promise<void>;

  cartPrice(input: CartRef): Promise<RestaurantCartPrice>;

  confirmOrder(
    input: CartRef & { idempotencyKey: string },
  ): Promise<RestaurantOrderSnapshot>;

  /** Online checkout. The order stays unpaid until a verified provider webhook. */
  confirmOnlineOrder?(input: CartRef & { idempotencyKey: string }): Promise<RestaurantOrderSnapshot>;

  createOnlinePaymentLink?(input: {
    companyId: string;
    orderId: string;
    idempotencyKey: string;
  }): Promise<{ checkoutUrl: string; paymentStatus: string }>;

  /** Sends the hosted checkout link in the conversation that placed the order. */
  sendOnlinePaymentLink?(input: {
    companyId: string;
    conversationId: string;
    sourceChannel: RestaurantSourceChannel;
    checkoutUrl: string;
    language: RestaurantContentLanguage | null;
  }): Promise<{ sent: boolean }>;

  loadOrderSnapshot(input: {
    companyId: string;
    orderId: string;
  }): Promise<RestaurantOrderSnapshot | null>;

  /** Links a confirmed channel order to CRM using the trusted channel identity. */
  attachOrderCustomer?(input: {
    companyId: string;
    conversationId: string;
    orderId: string;
  }): Promise<{ linked: boolean; customerId: string | null; created?: boolean; reason?: string }>;

  routeDelivery?(input: {
    conversationId: string;
    location: Record<string, unknown>;
  }): Promise<Record<string, unknown>>;

  routePickup?(input: {
    conversationId: string;
    location: Record<string, unknown>;
  }): Promise<Record<string, unknown>>;

  presentOrderSummary?(input: {
    conversationId: string;
    paymentMethod: "cash" | "online";
  }): Promise<Record<string, unknown>>;

  assertOrderSummary?(input: {
    conversationId: string;
    paymentMethod: "cash" | "online";
  }): Promise<Record<string, unknown>>;

  readPaymentConfiguration?(input: {
    conversationId: string;
  }): Promise<Record<string, unknown>>;

  readCustomerProfile?(input: {
    conversationId: string;
  }): Promise<Record<string, unknown>>;

  checkDeliveryCoverage?(input: {
    conversationId: string;
    latitude: number;
    longitude: number;
  }): Promise<Record<string, unknown>>;

  getOrderStatus?(input: {
    conversationId: string;
    orderId: string | null;
  }): Promise<Record<string, unknown>>;

  findCustomerOrders?(input: { conversationId: string }): Promise<unknown>;

  cancelOrder?(input: {
    conversationId: string;
    orderId: string;
    customerConfirmed: boolean;
  }): Promise<Record<string, unknown>>;

  /** WhatsApp only. Sends an APPROVED template in exactly the requested language, or nothing. */
  trySendWhatsAppOrderTemplate?(input: {
    companyId: string;
    conversationId: string;
    language: RestaurantContentLanguage;
    order: RestaurantOrderSnapshot;
  }): Promise<RestaurantOrderTemplateResult>;
};
