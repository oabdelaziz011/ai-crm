import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  looksLikeRestaurantIdentityQuestion,
  restaurantWelcomeIdentityReply,
} from "./restaurant-welcome-reply.js";

const BRIEFING = [
  "RESTAURANT BRIEFING",
  "Configured welcome message:",
  "اهلا وسهلا بيك انا المساعد الذكي لمطاعم النور",
].join("\n");

describe("restaurant welcome identity reply", () => {
  it("answers which restaurant from the configured welcome message", () => {
    assert.equal(looksLikeRestaurantIdentityQuestion("مطاعم ايه ؟"), true);
    assert.equal(looksLikeRestaurantIdentityQuestion("مطعم ايه"), true);
    assert.equal(
      restaurantWelcomeIdentityReply(BRIEFING, "مطاعم ايه ؟"),
      "اهلا وسهلا بيك انا المساعد الذكي لمطاعم النور",
    );
  });

  it("does not replace an ordinary order question with the welcome", () => {
    assert.equal(looksLikeRestaurantIdentityQuestion("واحد تربل و واحد دبل"), false);
    assert.equal(restaurantWelcomeIdentityReply(BRIEFING, "ممكن المنيو"), null);
  });
});
