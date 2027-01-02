import assert from "node:assert/strict";
import { describe, it } from "node:test";

/** Same earth-radius haversine used by internal.restaurant_geo_distance_m. */
function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(a));
}

function circleContains(
  coverage: { lat: number; lng: number; radius_m: number } | null,
  lat: number,
  lng: number,
): boolean {
  if (!coverage) return false;
  return distanceMeters(lat, lng, coverage.lat, coverage.lng) <= coverage.radius_m;
}

const nasrCityStoredCircle = {
  lat: 26.16705138539085,
  lng: 11.111656245704495,
  radius_m: 3000,
};

describe("restaurant zone coverage geometry", () => {
  it("does not claim coverage when a zone has no geometry", () => {
    assert.equal(circleContains(null, 30.07152, 31.33642), false);
  });

  it("matches only the stored circle and does not invent Nasr City coordinates", () => {
    assert.equal(circleContains(nasrCityStoredCircle, 26.16705138539085, 11.111656245704495), true);
    assert.equal(circleContains(nasrCityStoredCircle, 30.07152, 31.33642), false);
    assert.equal(circleContains(nasrCityStoredCircle, 30.0561, 31.33), false);
  });

  it("keeps a geographically inconsistent assignment from covering the assigned branch pin", () => {
    const cairoBranchPin = { lat: 30.07152, lng: 31.33642 };
    assert.equal(circleContains(nasrCityStoredCircle, cairoBranchPin.lat, cairoBranchPin.lng), false);
    assert.ok(distanceMeters(nasrCityStoredCircle.lat, nasrCityStoredCircle.lng, cairoBranchPin.lat, cairoBranchPin.lng) > 3000);
  });
});
