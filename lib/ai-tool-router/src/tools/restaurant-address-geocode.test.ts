import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { geocodeRestaurantDeliveryAddress } from "./restaurant-address-geocode.js";

describe("restaurant address geocode", () => {
  it("does not treat a bare area name as a verified point", async () => {
    assert.equal(await geocodeRestaurantDeliveryAddress("مدينة نصر"), null);
    assert.equal(await geocodeRestaurantDeliveryAddress("Nasr City"), null);
  });
});
