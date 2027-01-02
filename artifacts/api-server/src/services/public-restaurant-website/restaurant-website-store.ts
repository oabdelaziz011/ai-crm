export type RestaurantWebsiteContext = {
  companyId: string;
  slug: string;
  cartTtlMinutes: number;
  defaultLanguage: string | null;
  currency: string;
};

export type WebsiteCheckoutSession = {
  id: string;
  companyId: string;
  websiteSlug: string;
  branchId: string | null;
  cartId: string | null;
  csrfSecret: string;
  tokenHash: string;
  expiresAt: string;
  orderId: string | null;
};

export type CreatedWebsiteCart = {
  id: string;
  companyId: string;
  branchId: string;
  sessionKey: string | null;
};

export type RestaurantWebsiteStore = {
  serviceContext(slug: string): Promise<RestaurantWebsiteContext | null>;
  menu(slug: string, language: string | null, branchId: string | null): Promise<unknown>;
  insertSession(input: {
    id: string;
    companyId: string;
    websiteSlug: string;
    tokenHash: string;
    csrfSecret: string;
    expiresAt: string;
  }): Promise<void>;
  findSessionByHash(tokenHash: string): Promise<WebsiteCheckoutSession | null>;
  branchInCompany(companyId: string, branchId: string): Promise<boolean>;
  holdingBranch(companyId: string): Promise<string>;
  cartCreate(branchId: string, sessionId: string): Promise<CreatedWebsiteCart>;
  bindCart(input: {
    sessionId: string;
    companyId: string;
    tokenHash: string;
    branchId: string;
    cartId: string;
  }): Promise<boolean>;
  rebindCart(input: {
    sessionId: string;
    companyId: string;
    tokenHash: string;
    branchId: string;
    cartId: string;
  }): Promise<boolean>;
  cartGet(cartId: string, sessionKey: string): Promise<unknown>;
  cartAddItem(input: {
    cartId: string;
    sessionKey: string;
    productId: string;
    quantity: number;
    variantId: string | null;
    modifierIds: string[];
    specialInstructions: string | null;
    itemNotes: string | null;
  }): Promise<void>;
  cartUpdateItem(input: {
    cartId: string;
    itemId: string;
    sessionKey: string;
    quantity: number;
    variantId: string | null;
    modifierIds: string[];
    specialInstructions: string | null;
    itemNotes: string | null;
  }): Promise<void>;
  cartRemoveItem(cartId: string, itemId: string, sessionKey: string): Promise<void>;
  cartSetFulfillment(input: {
    cartId: string;
    sessionKey: string;
    method: "pickup" | "delivery";
    deliveryZoneId: string | null;
    deliveryAddress: Record<string, string | number | boolean> | null;
  }): Promise<void>;
  cartRouteFulfillment(input: {
    cartId: string;
    sessionKey: string;
    method: "pickup" | "delivery";
    deliveryAddress: Record<string, string | number | boolean>;
  }): Promise<{ cartId: string; branchId: string }>;
  cartAssignFulfillment(input: {
    cartId: string;
    sessionKey: string;
    method: "pickup" | "delivery";
    deliveryZoneId: string | null;
    deliveryAddress: Record<string, string | number | boolean> | null;
  }): Promise<{ cartId: string; branchId: string }>;
  cartSetGuest(cartId: string, sessionKey: string, guestContact: { name: string | null; phone: string | null; email: string | null }): Promise<void>;
  cartPrice(cartId: string, sessionKey: string): Promise<unknown>;
  orderConfirm(
    cartId: string,
    idempotencyKey: string,
    sessionKey: string,
    paymentMethod: "cash" | "online",
  ): Promise<Record<string, unknown>>;
  /** Payment facts for an order that the tracking token already unlocked. */
  orderPayment?(companyId: string, orderNumber: string): Promise<{ method: string; paidAt: string | null } | null>;
  orderConfirmOnline(cartId: string, idempotencyKey: string, sessionKey: string): Promise<Record<string, unknown>>;
  branchOnlinePaymentEnabled(branchId: string, companyId: string): Promise<boolean>;
  orderItems(orderId: string, companyId: string): Promise<Array<{ name: string; quantity: number }>>;
  branchName(branchId: string, companyId: string): Promise<string | null>;
  attachOrder(input: {
    sessionId: string;
    companyId: string;
    tokenHash: string;
    orderId: string;
    trackingTokenHash: string | null;
  }): Promise<void>;
  insertTrackingToken(input: {
    orderId: string;
    companyId: string;
    tokenHash: string;
    expiresAt: string;
  }): Promise<"inserted" | "exists">;
  track(slug: string, orderRef: string, token: string): Promise<unknown>;
};
