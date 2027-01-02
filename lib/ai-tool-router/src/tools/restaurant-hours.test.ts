import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateRestaurantHours } from "./restaurant-hours.js";

const WEEK = {
  monday: { open: "09:00", close: "17:00", closed: false },
  tuesday: { open: "09:00", close: "17:00", closed: false },
  wednesday: { open: "09:00", close: "17:00", closed: false },
  thursday: { open: "09:00", close: "17:00", closed: false },
  friday: { open: "09:00", close: "17:00", closed: false },
  saturday: { open: "10:00", close: "14:00", closed: false },
  sunday: { closed: true },
};

describe("restaurant hours", () => {
  it("is open at the opening minute and closed at the closing minute", () => {
    const open = evaluateRestaurantHours({
      hours: WEEK,
      timezone: "Africa/Cairo",
      at: new Date("2027-01-04T07:00:00.000Z"),
    });
    const closed = evaluateRestaurantHours({
      hours: WEEK,
      timezone: "Africa/Cairo",
      at: new Date("2027-01-04T15:00:00.000Z"),
    });
    assert.equal(open.status, "open");
    assert.equal(open.localTime, "09:00");
    assert.equal(closed.status, "closed");
    assert.equal(closed.localTime, "17:00");
    assert.equal(closed.nextOpenWeekday, "tuesday");
    assert.equal(closed.nextOpenTime, "09:00");
  });

  it("uses the branch timezone instead of UTC", () => {
    const result = evaluateRestaurantHours({
      hours: WEEK,
      timezone: "Africa/Cairo",
      at: new Date("2027-01-04T06:30:00.000Z"),
    });
    assert.equal(result.status, "closed");
    assert.equal(result.localTime, "08:30");
  });

  it("keeps an overnight window open after midnight", () => {
    const hours = {
      friday: { open: "18:00", close: "02:00", closed: false },
      saturday: { open: "18:00", close: "02:00", closed: false },
    };
    const late = evaluateRestaurantHours({
      hours,
      timezone: "Africa/Cairo",
      at: new Date("2027-01-01T22:30:00.000Z"),
    });
    const afterMidnight = evaluateRestaurantHours({
      hours,
      timezone: "Africa/Cairo",
      at: new Date("2027-01-01T23:30:00.000Z"),
    });
    assert.equal(late.status, "open");
    assert.equal(afterMidnight.status, "open");
    assert.equal(afterMidnight.weekday, "saturday");
  });

  it("treats a closed day, a missing schedule, and an invalid timezone as not open", () => {
    const sunday = evaluateRestaurantHours({
      hours: WEEK,
      timezone: "Africa/Cairo",
      at: new Date("2027-01-03T12:00:00.000Z"),
    });
    const missing = evaluateRestaurantHours({
      hours: null,
      timezone: "Africa/Cairo",
      at: new Date("2027-01-04T12:00:00.000Z"),
    });
    const invalidZone = evaluateRestaurantHours({
      hours: WEEK,
      timezone: "Not/AZone",
      at: new Date("2027-01-04T12:00:00.000Z"),
    });
    assert.equal(sunday.status, "closed");
    assert.equal(missing.status, "schedule_unavailable");
    assert.equal(invalidZone.status, "schedule_unavailable");
  });

  it("does not treat an invalid daily window as open", () => {
    const result = evaluateRestaurantHours({
      hours: { monday: { open: "25:00", close: "17:00", closed: false } },
      timezone: "Africa/Cairo",
      at: new Date("2027-01-04T12:00:00.000Z"),
    });
    assert.equal(result.status, "schedule_unavailable");
  });

  it("closes the gap between split periods and reopens at the next period", () => {
    const hours = {
      monday: {
        open: "09:00",
        close: "14:00",
        closed: false,
        periods: [
          { open: "09:00", close: "14:00" },
          { open: "18:00", close: "22:00" },
        ],
      },
    };
    const lunch = evaluateRestaurantHours({
      hours,
      timezone: "Africa/Cairo",
      at: new Date("2027-01-04T10:00:00.000Z"),
    });
    const gap = evaluateRestaurantHours({
      hours,
      timezone: "Africa/Cairo",
      at: new Date("2027-01-04T13:00:00.000Z"),
    });
    const dinner = evaluateRestaurantHours({
      hours,
      timezone: "Africa/Cairo",
      at: new Date("2027-01-04T16:00:00.000Z"),
    });
    assert.equal(lunch.status, "open");
    assert.equal(lunch.localTime, "12:00");
    assert.equal(gap.status, "closed");
    assert.equal(gap.localTime, "15:00");
    assert.equal(gap.nextOpenWeekday, "monday");
    assert.equal(gap.nextOpenTime, "18:00");
    assert.equal(dinner.status, "open");
    assert.equal(dinner.localTime, "18:00");
  });

  it("uses weekday-specific hours and stays closed on a closed weekday", () => {
    const saturday = evaluateRestaurantHours({
      hours: WEEK,
      timezone: "Africa/Cairo",
      at: new Date("2027-01-02T09:00:00.000Z"),
    });
    const sunday = evaluateRestaurantHours({
      hours: WEEK,
      timezone: "Africa/Cairo",
      at: new Date("2027-01-03T10:00:00.000Z"),
    });
    assert.equal(saturday.status, "open");
    assert.equal(saturday.weekday, "saturday");
    assert.equal(sunday.status, "closed");
    assert.equal(sunday.nextOpenWeekday, "monday");
    assert.equal(sunday.nextOpenTime, "09:00");
  });

  it("keeps 23:59 open on an all-day window", () => {
    const hours = { friday: { open: "00:00", close: "23:59", closed: false } };
    const result = evaluateRestaurantHours({
      hours,
      timezone: "Africa/Cairo",
      at: new Date("2027-01-01T21:59:00.000Z"),
    });
    assert.equal(result.status, "open");
    assert.equal(result.localTime, "23:59");
  });
});
