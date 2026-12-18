import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  bookingUsesCompanyTimeZone,
  describeTimeZone,
  detectTimeZoneFromLocation,
  groupTimeZonesByRegion,
  isSupportedIanaTimeZone,
  listSupportedTimeZones,
  reconcileDetectedTimeZones,
  reinterpretLocalInstant,
  resolveAppointmentSchedulingTimezone,
  resolveLocalDateTime,
  searchTimeZones,
} from "./appointment-timezone.js";

describe("appointment timezone", () => {
  it("lists the supported IANA database including the required examples", () => {
    const zones = listSupportedTimeZones();
    assert.ok(zones.length > 100);
    for (const zone of [
      "Africa/Cairo",
      "Asia/Riyadh",
      "Asia/Dubai",
      "Europe/London",
      "Europe/Berlin",
      "America/New_York",
      "America/Los_Angeles",
      "Asia/Tokyo",
      "UTC",
    ]) {
      assert.equal(zones.includes(zone), true, zone);
      assert.equal(isSupportedIanaTimeZone(zone), true, zone);
    }
    assert.equal(isSupportedIanaTimeZone("Not/A_Zone"), false);
    assert.equal(isSupportedIanaTimeZone("+03:00"), false);
  });

  it("groups and searches by city, country, and IANA identifier", () => {
    const groups = groupTimeZonesByRegion();
    assert.equal(groups.some((group) => group.region === "Africa" && group.zones.includes("Africa/Cairo")), true);
    assert.equal(searchTimeZones("Cairo").includes("Africa/Cairo"), true);
    assert.equal(searchTimeZones("Egypt").includes("Africa/Cairo"), true);
    assert.equal(searchTimeZones("Asia/Riyadh").includes("Asia/Riyadh"), true);
    assert.equal(searchTimeZones("United States").includes("America/New_York"), true);
  });

  it("detects browser and company location without overwriting a conflict", () => {
    const location = detectTimeZoneFromLocation({
      branchTimezone: "Africa/Cairo",
      branchCity: "Cairo",
      branchCountry: "Egypt",
    });
    assert.equal(location.timezone, "Africa/Cairo");
    assert.equal(location.reliable, true);

    const agreed = reconcileDetectedTimeZones({
      browserTimezone: "Africa/Cairo",
      locationTimezone: "Africa/Cairo",
    });
    assert.equal(agreed.timezone, "Africa/Cairo");
    assert.equal(agreed.source, "browser_and_location");
    assert.equal(agreed.conflict, false);

    const conflict = reconcileDetectedTimeZones({
      browserTimezone: "Europe/Berlin",
      locationTimezone: "Africa/Cairo",
    });
    assert.equal(conflict.conflict, true);
    assert.equal(conflict.timezone, null);
    assert.equal(conflict.browserTimezone, "Europe/Berlin");
    assert.equal(conflict.locationTimezone, "Africa/Cairo");

    const unavailable = reconcileDetectedTimeZones({});
    assert.equal(unavailable.source, "unavailable");
    assert.equal(detectTimeZoneFromLocation({ billingAddress: "200 DEMO Pro Avenue" }).reliable, false);
  });

  it("converts Cairo and Riyadh wall times to UTC", () => {
    const cairo = resolveLocalDateTime("2026-12-20", "10:00", "Africa/Cairo");
    const riyadh = resolveLocalDateTime("2026-12-20", "10:00", "Asia/Riyadh");
    assert.equal(cairo.resolution, "exact");
    assert.equal(riyadh.resolution, "exact");
    assert.equal(cairo.instantIso, "2026-12-20T08:00:00.000Z");
    assert.equal(riyadh.instantIso, "2026-12-20T07:00:00.000Z");
    assert.equal(describeTimeZone("Africa/Cairo", new Date("2026-12-20T08:00:00.000Z")).localTime, "2026-12-20 10:00");
  });

  it("handles London, Berlin, and New York daylight-saving gaps and repeats", () => {
    const londonGap = resolveLocalDateTime("2026-03-29", "01:30", "Europe/London");
    assert.equal(londonGap.resolution, "gap");
    assert.equal(londonGap.localTime, "02:00");

    const berlinGap = resolveLocalDateTime("2026-03-29", "02:30", "Europe/Berlin");
    assert.equal(berlinGap.resolution, "gap");
    assert.equal(berlinGap.localTime, "03:00");

    const newYorkGap = resolveLocalDateTime("2026-03-08", "02:30", "America/New_York");
    assert.equal(newYorkGap.resolution, "gap");
    assert.equal(newYorkGap.localTime, "03:00");

    const newYorkRepeat = resolveLocalDateTime("2026-11-01", "01:30", "America/New_York");
    assert.equal(newYorkRepeat.resolution, "ambiguous");
    assert.equal(newYorkRepeat.instantIso, "2026-11-01T05:30:00.000Z");

    const londonRepeat = resolveLocalDateTime("2026-10-25", "01:30", "Europe/London");
    assert.equal(londonRepeat.resolution, "ambiguous");
    assert.equal(londonRepeat.instantIso, "2026-10-25T00:30:00.000Z");

    const berlinRepeat = resolveLocalDateTime("2026-10-25", "02:30", "Europe/Berlin");
    assert.equal(berlinRepeat.resolution, "ambiguous");
    assert.equal(berlinRepeat.instantIso, "2026-10-25T00:30:00.000Z");
  });

  it("preserves intended local time when the company zone changes and keeps explicit booking zones", () => {
    const moved = reinterpretLocalInstant("2026-12-20T08:00:00.000Z", "Africa/Cairo", "Asia/Riyadh");
    assert.equal(moved.instantIso, "2026-12-20T07:00:00.000Z");
    assert.equal(bookingUsesCompanyTimeZone("UTC", "Africa/Cairo"), true);
    assert.equal(bookingUsesCompanyTimeZone("Africa/Cairo", "Africa/Cairo"), true);
    assert.equal(bookingUsesCompanyTimeZone("America/New_York", "Africa/Cairo"), false);
    assert.equal(
      resolveAppointmentSchedulingTimezone({ bookingTimezone: "UTC", companyTimezone: "Africa/Cairo" }),
      "Africa/Cairo",
    );
    assert.equal(
      resolveAppointmentSchedulingTimezone({
        bookingTimezone: "America/New_York",
        companyTimezone: "Africa/Cairo",
      }),
      "America/New_York",
    );
  });
});
