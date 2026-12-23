import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  PUBLIC_RESTAURANT_WEBSITE_ROUTE_PREFIX,
  RESTAURANT_WEBSITE_SESSION_COOKIE,
} from "./public-restaurant-website-config.js";

/** SHA-256 hex. Matches internal.restaurant_website_token_hash for accepted tokens. */
export function hashRestaurantWebsiteToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function generateRestaurantWebsiteSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** Compares SHA-256 digests so unequal lengths do not throw or short-circuit. */
export function restaurantWebsiteSecretsMatch(left: string, right: string): boolean {
  const a = createHash("sha256").update(left, "utf8").digest();
  const b = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(a, b);
}

export function normalizeWebsiteSlug(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const slug = value.trim().toLowerCase();
  if (slug.length < 1 || slug.length > 48) return null;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return null;
  return slug;
}

export function cookieMaxAgeSeconds(expiresAt: string, nowMs = Date.now()): number {
  const end = Date.parse(expiresAt);
  if (!Number.isFinite(end)) return 0;
  return Math.max(0, Math.floor((end - nowMs) / 1000));
}

export function serializeRestaurantSessionCookie(token: string, maxAgeSeconds: number, secure: boolean): string {
  const parts = [
    `${RESTAURANT_WEBSITE_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    `Path=${PUBLIC_RESTAURANT_WEBSITE_ROUTE_PREFIX}`,
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearRestaurantSessionCookie(secure: boolean): string {
  return serializeRestaurantSessionCookie("", 0, secure);
}

export function readRequestCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) continue;
    const key = part.slice(0, separator).trim();
    if (key !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}
