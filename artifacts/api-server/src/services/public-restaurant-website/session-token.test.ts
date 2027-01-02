import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchRestaurantWebsiteErrorCode } from "./restaurant-website-errors.js";
import {
  clearRestaurantSessionCookie,
  cookieMaxAgeSeconds,
  hashRestaurantWebsiteToken,
  restaurantWebsiteSecretsMatch,
  serializeRestaurantSessionCookie,
} from "./session-token.js";

describe("restaurant website session tokens", () => {
  it("hashes with the same SHA-256 hex as internal.restaurant_website_token_hash", () => {
    assert.equal(
      hashRestaurantWebsiteToken("restaurant-website-token-test-value"),
      "b71bdc70fe69e5fba4e5579f54de5566ef65c04d66f08d81a732a0f8c4fce8c3",
    );
  });

  it("compares CSRF secrets without throwing on length mismatch", () => {
    assert.equal(restaurantWebsiteSecretsMatch("csrf-secret-value", "csrf-secret-value"), true);
    assert.equal(restaurantWebsiteSecretsMatch("csrf-secret-value", "other"), false);
    assert.equal(restaurantWebsiteSecretsMatch("short", "much-longer-csrf-secret"), false);
  });

  it("builds an HttpOnly SameSite=Lax cookie scoped to the public prefix", () => {
    const now = Date.parse("2026-01-01T00:00:00.000Z");
    assert.equal(cookieMaxAgeSeconds("2026-01-01T01:00:00.000Z", now), 3600);
    const cookie = serializeRestaurantSessionCookie("raw-token", 3600, false);
    assert.match(cookie, /^vor_rw_sess=raw-token;/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    assert.match(cookie, /Path=\/api\/public\/restaurant-website/);
    assert.match(cookie, /Max-Age=3600/);
    assert.doesNotMatch(cookie, /Secure/);
    assert.match(serializeRestaurantSessionCookie("raw-token", 3600, true), /Secure/);
    assert.match(clearRestaurantSessionCookie(true), /Max-Age=0/);
    assert.match(clearRestaurantSessionCookie(true), /Secure/);
  });

  it("maps database exceptions without treating a longer code as its prefix", () => {
    assert.equal(matchRestaurantWebsiteErrorCode("branch_not_accepting"), "branch_not_accepting");
    assert.equal(matchRestaurantWebsiteErrorCode("ERROR: payment_unavailable"), "payment_unavailable");
    assert.equal(matchRestaurantWebsiteErrorCode("restaurant_closed"), "restaurant_closed");
    assert.equal(matchRestaurantWebsiteErrorCode("restaurant_schedule_unavailable"), "restaurant_schedule_unavailable");
    assert.equal(matchRestaurantWebsiteErrorCode("relation does not exist"), null);
  });
});
