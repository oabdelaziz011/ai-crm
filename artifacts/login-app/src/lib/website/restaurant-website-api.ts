const PREFIX = "/api/public/restaurant-website";

export type RestaurantWebsiteResult<T> =
  | { ok: true; value: T; status: number }
  | { ok: false; error: string; status: number };

export type RestaurantWebsiteSession = {
  csrfToken: string;
  expiresAt: string;
  sessionId: string;
};

function apiBase(raw: string): string {
  return raw.replace(/\/$/, "");
}

function endpoint(base: string, path: string): string {
  return `${apiBase(base)}${PREFIX}${path}`;
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const body = (await response.json().catch(() => ({}))) as unknown;
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

function failure(status: number, body: Record<string, unknown>): RestaurantWebsiteResult<never> {
  const error = typeof body.error === "string" && body.error ? body.error : "unavailable";
  return { ok: false, error, status };
}

async function send(input: {
  url: string;
  method: "GET" | "POST";
  credentials: RequestCredentials;
  csrfToken?: string | null;
  body?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
}): Promise<RestaurantWebsiteResult<Record<string, unknown>>> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const headers: Record<string, string> = { accept: "application/json" };
  if (input.body) headers["content-type"] = "application/json";
  if (input.csrfToken) headers["x-csrf-token"] = input.csrfToken;
  const response = await fetchImpl(input.url, {
    method: input.method,
    credentials: input.credentials,
    headers,
    body: input.body ? JSON.stringify(input.body) : undefined,
  });
  const body = await readJson(response);
  if (!response.ok) return failure(response.status, body);
  return { ok: true, value: body, status: response.status };
}

export async function createRestaurantWebsiteSession(input: {
  apiBaseUrl: string;
  slug: string;
  fetchImpl?: typeof fetch;
}): Promise<RestaurantWebsiteResult<RestaurantWebsiteSession>> {
  const result = await send({
    url: endpoint(input.apiBaseUrl, "/session"),
    method: "POST",
    credentials: "include",
    body: { slug: input.slug },
    fetchImpl: input.fetchImpl,
  });
  if (!result.ok) return result;
  const { csrfToken, expiresAt, sessionId } = result.value;
  if (typeof csrfToken !== "string" || typeof expiresAt !== "string" || typeof sessionId !== "string") {
    return { ok: false, error: "unavailable", status: result.status };
  }
  return { ok: true, status: result.status, value: { csrfToken, expiresAt, sessionId } };
}

export async function fetchRestaurantWebsiteMenu(input: {
  apiBaseUrl: string;
  slug: string;
  lang?: string | null;
  branchId?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<RestaurantWebsiteResult<unknown>> {
  const params = new URLSearchParams({ slug: input.slug });
  if (input.lang) params.set("lang", input.lang);
  if (input.branchId) params.set("branchId", input.branchId);
  const result = await send({
    url: `${endpoint(input.apiBaseUrl, "/menu")}?${params.toString()}`,
    method: "GET",
    credentials: "omit",
    fetchImpl: input.fetchImpl,
  });
  if (!result.ok) return result;
  return { ok: true, status: result.status, value: result.value.menu };
}

export async function createRestaurantWebsiteCart(input: {
  apiBaseUrl: string;
  slug: string;
  csrfToken: string;
  branchId?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<RestaurantWebsiteResult<unknown>> {
  const result = await send({
    url: endpoint(input.apiBaseUrl, "/cart/create"),
    method: "POST",
    credentials: "include",
    csrfToken: input.csrfToken,
    body: { slug: input.slug, branchId: input.branchId ?? null },
    fetchImpl: input.fetchImpl,
  });
  if (!result.ok) return result;
  return { ok: true, status: result.status, value: result.value.cart };
}

export async function mutateRestaurantWebsiteCart(input: {
  apiBaseUrl: string;
  slug: string;
  csrfToken: string;
  action: "add" | "update" | "remove";
  productId?: string;
  itemId?: string;
  quantity?: number;
  variantId?: string | null;
  modifierIds?: string[];
  specialInstructions?: string | null;
  itemNotes?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<RestaurantWebsiteResult<unknown>> {
  const result = await send({
    url: endpoint(input.apiBaseUrl, "/cart/items"),
    method: "POST",
    credentials: "include",
    csrfToken: input.csrfToken,
    body: {
      slug: input.slug,
      action: input.action,
      productId: input.productId,
      itemId: input.itemId,
      quantity: input.quantity,
      variantId: input.variantId,
      modifierIds: input.modifierIds,
      specialInstructions: input.specialInstructions,
      itemNotes: input.itemNotes,
    },
    fetchImpl: input.fetchImpl,
  });
  if (!result.ok) return result;
  return { ok: true, status: result.status, value: result.value.cart };
}

export async function setRestaurantWebsiteFulfillment(input: {
  apiBaseUrl: string;
  slug: string;
  csrfToken: string;
  method: "pickup" | "delivery";
  deliveryZoneId?: string | null;
  deliveryAddress?: Record<string, string | number | boolean> | null;
  fetchImpl?: typeof fetch;
}): Promise<RestaurantWebsiteResult<unknown>> {
  const result = await send({
    url: endpoint(input.apiBaseUrl, "/cart/fulfillment"),
    method: "POST",
    credentials: "include",
    csrfToken: input.csrfToken,
    body: {
      slug: input.slug,
      method: input.method,
      deliveryZoneId: input.deliveryZoneId ?? null,
      deliveryAddress: input.deliveryAddress ?? null,
    },
    fetchImpl: input.fetchImpl,
  });
  if (!result.ok) return result;
  return { ok: true, status: result.status, value: result.value.cart };
}

export async function setRestaurantWebsiteGuestContact(input: {
  apiBaseUrl: string;
  slug: string;
  csrfToken: string;
  guestContact: { name?: string | null; phone?: string | null; email?: string | null };
  fetchImpl?: typeof fetch;
}): Promise<RestaurantWebsiteResult<unknown>> {
  const result = await send({
    url: endpoint(input.apiBaseUrl, "/cart/guest-contact"),
    method: "POST",
    credentials: "include",
    csrfToken: input.csrfToken,
    body: { slug: input.slug, guestContact: input.guestContact },
    fetchImpl: input.fetchImpl,
  });
  if (!result.ok) return result;
  return { ok: true, status: result.status, value: result.value.cart };
}

export async function priceRestaurantWebsiteCart(input: {
  apiBaseUrl: string;
  slug: string;
  csrfToken: string;
  fetchImpl?: typeof fetch;
}): Promise<RestaurantWebsiteResult<unknown>> {
  const result = await send({
    url: endpoint(input.apiBaseUrl, "/cart/price"),
    method: "POST",
    credentials: "include",
    csrfToken: input.csrfToken,
    body: { slug: input.slug },
    fetchImpl: input.fetchImpl,
  });
  if (!result.ok) return result;
  return { ok: true, status: result.status, value: result.value.pricing };
}

export async function confirmRestaurantWebsiteCheckout(input: {
  apiBaseUrl: string;
  slug: string;
  csrfToken: string;
  idempotencyKey: string;
  guestContact?: { name?: string | null; phone?: string | null; email?: string | null };
  fulfillment?: {
    method: "pickup" | "delivery";
    deliveryZoneId?: string | null;
    deliveryAddress?: Record<string, string | number | boolean> | null;
  };
  paymentMethod?: "cash" | "online";
  returnUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<RestaurantWebsiteResult<{ order: unknown; trackingToken: string | null; checkoutUrl: string | null; paymentError: string | null }>> {
  const result = await send({
    url: endpoint(input.apiBaseUrl, "/checkout/confirm"),
    method: "POST",
    credentials: "include",
    csrfToken: input.csrfToken,
    body: {
      slug: input.slug,
      idempotencyKey: input.idempotencyKey,
      guestContact: input.guestContact,
      fulfillment: input.fulfillment,
      paymentMethod: input.paymentMethod ?? "cash",
      returnUrl: input.returnUrl,
    },
    fetchImpl: input.fetchImpl,
  });
  if (!result.ok) return result;
  const trackingToken = typeof result.value.trackingToken === "string" ? result.value.trackingToken : null;
  const checkoutUrl = typeof result.value.checkoutUrl === "string" ? result.value.checkoutUrl : null;
  const paymentError = typeof result.value.paymentError === "string" ? result.value.paymentError : null;
  return { ok: true, status: result.status, value: { order: result.value.order, trackingToken, checkoutUrl, paymentError } };
}

export async function trackRestaurantWebsiteOrder(input: {
  apiBaseUrl: string;
  slug: string;
  orderRef: string;
  token: string;
  fetchImpl?: typeof fetch;
}): Promise<RestaurantWebsiteResult<unknown>> {
  const result = await send({
    url: endpoint(input.apiBaseUrl, "/order/track"),
    method: "POST",
    credentials: "omit",
    body: { slug: input.slug, orderRef: input.orderRef, token: input.token },
    fetchImpl: input.fetchImpl,
  });
  if (!result.ok) return result;
  return { ok: true, status: result.status, value: result.value.order };
}
