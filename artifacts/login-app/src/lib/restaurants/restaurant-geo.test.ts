import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  restaurantCoverageContains,
  readRestaurantCoverage,
  restaurantDistanceUnit,
  restaurantMetersFromDisplay,
  restaurantCountryCode,
  restaurantPlaceMatchesScope,
  restaurantScopedPlaceQuery,
  restaurantSearchLanguages,
} from "./restaurant-geo.ts";

describe("restaurant geo coverage", () => {
  it("uses imperial units only for countries that use them", () => {
    assert.equal(restaurantDistanceUnit("US"), "imperial");
    assert.equal(restaurantDistanceUnit("DE"), "metric");
    assert.equal(restaurantDistanceUnit("SA"), "metric");
    assert.equal(restaurantDistanceUnit("US", "metric"), "metric");
  });

  it("matches a point inside a circle and rejects a point outside", () => {
    const circle = { kind: "circle" as const, lat: 52.52, lng: 13.405, radius_m: 2000 };
    assert.equal(restaurantCoverageContains(circle, { lat: 52.521, lng: 13.406 }), true);
    assert.equal(restaurantCoverageContains(circle, { lat: 52.6, lng: 13.5 }), false);
  });

  it("does not treat a stored Nasr City circle as covering Cairo or a real Nasr City sample", () => {
    const stored = { kind: "circle" as const, lat: 26.16705138539085, lng: 11.111656245704495, radius_m: 3000 };
    assert.equal(restaurantCoverageContains(stored, { lat: 26.16705138539085, lng: 11.111656245704495 }), true);
    assert.equal(restaurantCoverageContains(stored, { lat: 30.07152, lng: 31.33642 }), false);
    assert.equal(restaurantCoverageContains(stored, { lat: 30.0561, lng: 31.33 }), false);
    assert.equal(readRestaurantCoverage(null, null), null);
  });

  it("matches a point inside a polygon", () => {
    const polygon = {
      kind: "polygon" as const,
      points: [
        { lat: 0, lng: 0 },
        { lat: 0, lng: 2 },
        { lat: 2, lng: 2 },
        { lat: 2, lng: 0 },
      ],
    };
    assert.equal(restaurantCoverageContains(polygon, { lat: 1, lng: 1 }), true);
    assert.equal(restaurantCoverageContains(polygon, { lat: 3, lng: 3 }), false);
  });

  it("converts displayed miles back to meters", () => {
    assert.equal(Math.round(restaurantMetersFromDisplay(1, "imperial")), 1609);
  });

  it("searches Arabic, English, and German and prefers the screen language", () => {
    assert.deepEqual(restaurantSearchLanguages("الشيخ زايد", "en"), ["en", "ar", "de"]);
    assert.deepEqual(restaurantSearchLanguages("Berlin", "ar"), ["ar", "en", "de"]);
    assert.deepEqual(restaurantSearchLanguages("München", "de"), ["de", "ar", "en"]);
  });

  it("keeps place search inside the selected country and city", () => {
    assert.equal(restaurantScopedPlaceQuery("مدينة نصر", { city: "القاهره" }), "مدينة نصر, القاهره");
    assert.equal(restaurantScopedPlaceQuery("مدينة نصر, القاهره", { city: "القاهره" }), "مدينة نصر, القاهره");
    assert.equal(restaurantPlaceMatchesScope(
      { label: "مدينة نصر، القاهرة، مصر", city: "القاهرة", country: "EG" },
      { country: "EG", city: "القاهره" },
    ), true);
    assert.equal(restaurantPlaceMatchesScope(
      { label: "مدينة نصر, القاهرة, مصر", city: "مدينة نصر", country: "EG" },
      { country: "EG", city: "القاهره" },
    ), true);
    assert.equal(restaurantPlaceMatchesScope(
      { label: "Nasr City, Cairo, Egypt", city: "Cairo", country: "EG" },
      { country: "EG", city: "القاهره" },
    ), true);
    assert.equal(restaurantPlaceMatchesScope(
      { label: "Alexandria, Egypt", city: "Alexandria", country: "EG" },
      { country: "EG", city: "Cairo" },
    ), false);
    assert.equal(restaurantPlaceMatchesScope(
      { label: "Alexandria, Egypt", city: "Alexandria", country: "EG" },
      { country: "EG", city: "القاهره" },
    ), false);
    assert.equal(restaurantPlaceMatchesScope(
      { label: "Cairo, Illinois", city: "Cairo", country: "US" },
      { country: "EG", city: "Cairo" },
    ), false);
    assert.equal(restaurantCountryCode("Egypt"), "EG");
    assert.equal(restaurantCountryCode("مصر"), "EG");
    assert.equal(restaurantCountryCode("EG"), "EG");
    assert.equal(restaurantPlaceMatchesScope(
      { label: "Cairo, Illinois", city: "Cairo", country: "US" },
      { country: "Egypt", city: "Cairo" },
    ), false);
  });
});
