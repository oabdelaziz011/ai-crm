import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addCalendarDays,
  getCalendarDayRange,
  getCalendarToday,
} from "@/lib/scheduling/operations/utilities/calendar-day-range";
import { resolveQueueDateRange } from "@/lib/universal-operations/operations-queue-date-range";

describe("getCalendarDayRange", () => {
  it("uses exclusive end for UTC+3 (Asia/Riyadh)", () => {
    assert.deepEqual(getCalendarDayRange("2026-08-05", "Asia/Riyadh"), {
      startUtc: "2026-08-04T21:00:00.000Z",
      endUtc: "2026-08-05T21:00:00.000Z",
    });
  });

  it("uses exclusive end for UTC", () => {
    assert.deepEqual(getCalendarDayRange("2026-08-05", "UTC"), {
      startUtc: "2026-08-05T00:00:00.000Z",
      endUtc: "2026-08-06T00:00:00.000Z",
    });
  });

  it("uses exclusive end for America/New_York in August (EDT = UTC-4)", () => {
    assert.deepEqual(getCalendarDayRange("2026-08-05", "America/New_York"), {
      startUtc: "2026-08-05T04:00:00.000Z",
      endUtc: "2026-08-06T04:00:00.000Z",
    });
  });
});

describe("resolveQueueDateRange presets", () => {
  it("resolves yesterday as previous calendar day in company TZ", () => {
    const today = getCalendarToday("Asia/Riyadh");
    const range = resolveQueueDateRange("yesterday", null, null, "Asia/Riyadh");
    assert.equal(range.datePreset, "yesterday");
    assert.equal(range.dateFrom, range.dateTo);
    assert.equal(range.dateFrom, addCalendarDays(today, -1));
  });

  it("resolves this_week as 7 inclusive calendar days Mon–Sun", () => {
    const range = resolveQueueDateRange("this_week", null, null, "UTC");
    assert.equal(addCalendarDays(range.dateFrom, 6), range.dateTo);
  });

  it("resolves custom range ordered ascending", () => {
    const range = resolveQueueDateRange("custom", "2026-08-10", "2026-08-05", "UTC");
    assert.deepEqual(range, {
      datePreset: "custom",
      dateFrom: "2026-08-05",
      dateTo: "2026-08-10",
    });
  });
});
