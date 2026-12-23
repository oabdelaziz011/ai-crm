import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isRestaurantContentLanguage,
  readRestaurantHours,
  restaurantHoursAreValid,
} from "./restaurant-settings.ts";

describe("restaurant settings phase 1", () => {
  it("accepts only ar, en, and de content languages", () => {
    assert.equal(isRestaurantContentLanguage("ar"), true);
    assert.equal(isRestaurantContentLanguage("en"), true);
    assert.equal(isRestaurantContentLanguage("de"), true);
    assert.equal(isRestaurantContentLanguage("fr"), false);
    assert.equal(isRestaurantContentLanguage(null), false);
  });

  it("keeps valid weekday hours and drops unknown days", () => {
    const hours = readRestaurantHours({
      monday: { closed: false, open: "09:00", close: "22:00" },
      holiday: { closed: false, open: "10:00", close: "12:00" },
      tuesday: { closed: true, open: "bad", close: "22:00" },
    });
    assert.deepEqual(hours.monday, { closed: false, open: "09:00", close: "22:00" });
    assert.equal(hours.holiday, undefined);
    assert.deepEqual(hours.tuesday, { closed: true, open: "", close: "22:00" });
  });

  it("rejects open days without valid hours", () => {
    assert.equal(restaurantHoursAreValid({}), true);
    assert.equal(
      restaurantHoursAreValid({ monday: { closed: false, open: "09:00", close: "22:00" } }),
      true,
    );
    assert.equal(
      restaurantHoursAreValid({ monday: { closed: false, open: "", close: "22:00" } }),
      false,
    );
  });
});
