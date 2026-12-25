import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergeRestaurantToolKeys } from "./restaurant-channel-tool-scope.js";

describe("restaurant channel tool scope", () => {
  it("does not grant restaurant tools the employee was not given", () => {
    const merged = mergeRestaurantToolKeys(["knowledge_search", "escalate_to_human"]);
    assert.deepEqual(merged, ["knowledge_search", "escalate_to_human"]);
    assert.equal(merged.includes("restaurant_confirm_order"), false);
  });

  it("keeps a restaurant tool that was explicitly granted", () => {
    const merged = mergeRestaurantToolKeys(["restaurant_browse_menu", "restaurant_browse_menu"]);
    assert.deepEqual(merged, ["restaurant_browse_menu"]);
  });

  it("does not add cart, location, or pricing tools that were left disabled", () => {
    const merged = mergeRestaurantToolKeys(["restaurant_browse_menu"]);
    assert.equal(merged.includes("restaurant_cart_add_item"), false);
    assert.equal(merged.includes("restaurant_collect_location"), false);
    assert.equal(merged.includes("restaurant_cart_summary"), false);
    assert.equal(merged.includes("restaurant_read_customer_profile"), false);
    assert.equal(merged.includes("restaurant_confirm_order"), false);
    assert.equal(merged.includes("restaurant_create_payment_link"), false);
    assert.equal(merged.includes("restaurant_present_order_summary"), false);
  });
});
