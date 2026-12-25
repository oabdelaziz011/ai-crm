import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  locationNeedsPreciseDetails,
  normalizeRestaurantDeliveryLocation,
  RESTAURANT_NEEDS_PRECISE_LOCATION_HANDOFF,
  RestaurantDeliveryLocationError,
} from "./location.js";

describe("normalizeRestaurantDeliveryLocation", () => {
  it("normalizes country, governorate code, and coordinates", () => {
    const location = normalizeRestaurantDeliveryLocation({
      country: "eg",
      governorate: "القاهرة",
      city: " Nasr City ",
      district: " الحي السابع ",
      address: " 12 Abbas El Akkad ",
      latitude: "30.0561",
      longitude: "31.3301",
    });
    assert.equal(location.country, "EG");
    assert.equal(location.governorateCode, "C");
    assert.equal(location.governorate, "Cairo");
    assert.equal(location.city, "Nasr City");
    assert.equal(location.district, "الحي السابع");
    assert.equal(location.address, "12 Abbas El Akkad");
    assert.equal(location.latitude, 30.0561);
    assert.equal(location.longitude, 31.3301);
    assert.equal(locationNeedsPreciseDetails(location), false);
  });

  it("requires both coordinates and does not invent them", () => {
    const location = normalizeRestaurantDeliveryLocation({
      country: "EG",
      governorateCode: "C",
      address: "Nasr City",
    });
    assert.equal(location.latitude, null);
    assert.equal(location.longitude, null);
    assert.equal(locationNeedsPreciseDetails(location), true);
    assert.equal(RESTAURANT_NEEDS_PRECISE_LOCATION_HANDOFF.geocodeTypedAddress, false);
    assert.equal(RESTAURANT_NEEDS_PRECISE_LOCATION_HANDOFF.assignBranch, false);
    assert.equal(RESTAURANT_NEEDS_PRECISE_LOCATION_HANDOFF.askCustomerToShareLocation, true);
    assert.match(RESTAURANT_NEEDS_PRECISE_LOCATION_HANDOFF.message, /precise map pin/);
  });

  it("rejects an unknown Egyptian governorate code", () => {
    assert.throws(
      () => normalizeRestaurantDeliveryLocation({ country: "EG", governorateCode: "ZZ" }),
      (error: unknown) => error instanceof RestaurantDeliveryLocationError && error.code === "invalid_governorate_code",
    );
  });

  it("rejects out-of-range coordinates", () => {
    assert.throws(
      () => normalizeRestaurantDeliveryLocation({ latitude: 120, longitude: 31 }),
      (error: unknown) => error instanceof RestaurantDeliveryLocationError && error.code === "invalid_coordinates",
    );
  });
});
