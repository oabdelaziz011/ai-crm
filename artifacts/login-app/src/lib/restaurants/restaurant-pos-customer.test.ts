import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyDetailedAddressSplit,
  branchCountryIso,
  decidePosDeliveryCoverage,
  matchDeliveryZone,
  readPosCustomer,
  splitDetailedAddress,
} from "./restaurant-pos-customer.ts";

const zones = [
  { id: "zone-a", name: "Nasr City", is_active: true, fee: "25", coverageKind: null },
  { id: "zone-b", name: "Nasr City Extension", is_active: true, fee: "40", coverageKind: null },
];

describe("POS customer delivery", () => {
  it("loads saved phones and addresses after a customer match", () => {
    const customer = readPosCustomer({
      id: "cust-1",
      name: "Mona",
      phone: "+201011404109",
      phone_e164: "+201011404109",
      secondary_phone: "+201000000001",
      addresses: [{
        id: "addr-1",
        is_default: true,
        governorate: "Cairo",
        district: "Nasr City",
        street: "Abbas",
        building_number: "12",
        address_line: "Abbas",
        latitude: 30.05,
        longitude: 31.34,
      }],
    });
    assert.equal(customer?.phone, "+201011404109");
    assert.equal(customer?.secondaryPhone, "+201000000001");
    assert.equal(customer?.addresses.length, 1);
    assert.match(customer?.address ?? "", /Abbas/);
    assert.equal(customer?.latitude, 30.05);
  });

  it("uses the selected branch zone fee and does not match a similar zone name", () => {
    const decision = decidePosDeliveryCoverage({
      zones,
      selectedZoneId: "zone-b",
      mapped: false,
      point: null,
      resolvedZoneId: null,
    });
    assert.deepEqual(decision, { status: "covered", zoneId: "zone-b", fee: "40" });
  });

  it("matches the customer area to the branch zone name", () => {
    assert.equal(matchDeliveryZone(zones, {
      governorate: "Cairo",
      cityArea: "مدينة نصر",
      address: "شارع عباس العقاد",
      notes: "",
    })?.id, "zone-a");
    assert.equal(matchDeliveryZone(zones, {
      governorate: "Cairo",
      cityArea: "Nasr City Extension",
      address: "",
      notes: "",
    })?.id, "zone-b");
    assert.equal(matchDeliveryZone(zones, {
      governorate: "Cairo",
      cityArea: "Downtown",
      address: "Nasr City",
      notes: "",
    }), null);
  });

  it("asks for a zone instead of guessing from the city name", () => {
    const decision = decidePosDeliveryCoverage({
      zones,
      selectedZoneId: "",
      mapped: false,
      point: null,
      resolvedZoneId: null,
    });
    assert.equal(decision.status, "needs_zone");
  });

  it("blocks delivery when the selected branch has no active zone", () => {
    const decision = decidePosDeliveryCoverage({
      zones: [{ id: "zone-off", name: "Temp", is_active: false, fee: "11", coverageKind: "circle" }],
      selectedZoneId: "",
      mapped: false,
      point: null,
      resolvedZoneId: null,
    });
    assert.equal(decision.status, "outside");
  });

  it("rejects a zone that is not active on the selected branch", () => {
    const decision = decidePosDeliveryCoverage({
      zones,
      selectedZoneId: "other-branch-zone",
      mapped: false,
      point: null,
      resolvedZoneId: null,
    });
    assert.equal(decision.status, "outside");
  });

  it("requires a location when the branch zones are drawn on the map", () => {
    const decision = decidePosDeliveryCoverage({
      zones: [{ id: "zone-a", name: "Nasr City", is_active: true, fee: "25", coverageKind: "polygon" }],
      selectedZoneId: "zone-a",
      mapped: true,
      point: null,
      resolvedZoneId: null,
    });
    assert.equal(decision.status, "needs_location");
  });

  it("uses the mapped zone fee from coordinates and blocks a point outside coverage", () => {
    const mappedZones = [{ id: "zone-a", name: "Nasr City", is_active: true, fee: "25", coverageKind: "circle" }];
    assert.deepEqual(decidePosDeliveryCoverage({
      zones: mappedZones,
      selectedZoneId: "zone-b",
      mapped: true,
      point: { lat: 30.05, lng: 31.34 },
      resolvedZoneId: "zone-a",
    }), { status: "covered", zoneId: "zone-a", fee: "25" });
    assert.equal(decidePosDeliveryCoverage({
      zones: mappedZones,
      selectedZoneId: "zone-a",
      mapped: true,
      point: { lat: 29.9, lng: 31.2 },
      resolvedZoneId: null,
    }).status, "outside");
  });

  it("maps branch country names to the phone country code", () => {
    assert.equal(branchCountryIso("EG"), "EG");
    assert.equal(branchCountryIso("Saudi Arabia"), "SA");
    assert.equal(branchCountryIso("Germany"), "DE");
    assert.equal(branchCountryIso("مصر"), "EG");
    assert.equal(branchCountryIso("Egypt"), "EG");
    assert.equal(branchCountryIso(""), null);
  });

  it("splits a detailed address into street, building, floor, and apartment", () => {
    assert.deepEqual(splitDetailedAddress("شقة 7 الدور 3 عمارة 18 شارع عباس العقاد مدينة نصر بجوار سيتي ستارز"), {
      street: "عباس العقاد",
      buildingNumber: "18",
      floor: "3",
      apartment: "7",
      landmark: "سيتي ستارز",
      cityArea: "مدينة نصر",
      governorate: "",
    });
    assert.deepEqual(splitDetailedAddress("Apt 7, Floor 3, Building 18, Mostafa El Nahas Street, Nasr City, near City Stars"), {
      street: "Mostafa El Nahas",
      buildingNumber: "18",
      floor: "3",
      apartment: "7",
      landmark: "City Stars",
      cityArea: "Nasr City",
      governorate: "",
    });
    assert.deepEqual(splitDetailedAddress("شارع الامام محمد عبده الدور 5 شقة 14 عمارة 16 مدينة نصر"), {
      street: "الامام محمد عبده",
      buildingNumber: "16",
      floor: "5",
      apartment: "14",
      landmark: "",
      cityArea: "مدينة نصر",
      governorate: "",
    });
  });

  it("fills empty address fields from the detailed address and keeps a manual edit", () => {
    const filled = applyDetailedAddressSplit({
      address: "",
      street: "",
      buildingNumber: "",
      floor: "",
      apartment: "",
      landmark: "",
      cityArea: "",
      governorate: "",
    }, "شقة 7 الدور 3 عمارة 18 شارع عباس العقاد");
    assert.equal(filled.apartment, "7");
    assert.equal(filled.street, "عباس العقاد");
    const kept = applyDetailedAddressSplit({
      address: "شقة 7 الدور 3 عمارة 18 شارع عباس العقاد",
      street: "شارع آخر",
      buildingNumber: "18",
      floor: "3",
      apartment: "7",
      landmark: "",
      cityArea: "",
      governorate: "",
    }, "شقة 9 الدور 3 عمارة 18 شارع عباس العقاد");
    assert.equal(kept.street, "شارع آخر");
    assert.equal(kept.apartment, "9");
  });
});
