import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  restaurantCoverageContains,
  restaurantDistanceUnit,
  restaurantMetersFromDisplay,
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
});
