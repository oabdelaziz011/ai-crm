import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergeRestaurantToolKeys } from "./restaurant-channel-tool-scope.js";

describe("restaurant channel tool scope", () => {
  it("adds restaurant tools without dropping existing channel tools", () => {
    const merged = mergeRestaurantToolKeys(["knowledge_search", "escalate_to_human"]);
    assert.ok(merged.includes("knowledge_search"));
    assert.ok(merged.includes("escalate_to_human"));
    assert.ok(merged.includes("restaurant_confirm_order"));
    assert.equal(merged.filter((key) => key === "restaurant_confirm_order").length, 1);
  });
});
