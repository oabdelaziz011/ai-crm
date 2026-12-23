export const PUBLIC_RESTAURANT_WEBSITE_ROUTE_PREFIX = "/api/public/restaurant-website";
export const RESTAURANT_WEBSITE_SESSION_COOKIE = "vor_rw_sess";
export const RESTAURANT_WEBSITE_CSRF_HEADER = "x-csrf-token";
/** Used when restaurant_settings.cart_ttl_minutes is null. Matches internal.restaurant_cart_default_ttl_minutes. */
export const RESTAURANT_WEBSITE_DEFAULT_TTL_MINUTES = 60;
/** Raw tracking token is returned once. The database stores only its hash. */
export const RESTAURANT_WEBSITE_TRACKING_TTL_MS = 14 * 24 * 60 * 60 * 1000;
