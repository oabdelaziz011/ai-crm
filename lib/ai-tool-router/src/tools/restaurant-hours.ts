/**
 * Branch opening hours evaluated in the branch timezone.
 * Opening time is inclusive. Closing time is exclusive, except 23:59 which stays open through that minute.
 * Overnight windows (close earlier than open) stay open across midnight.
 * When a day has `periods`, those windows are the schedule; a gap between periods is closed.
 */

export type RestaurantHourPeriod = {
  open?: string;
  close?: string;
};

export type RestaurantHourDay = {
  open?: string;
  close?: string;
  closed?: boolean;
  periods?: RestaurantHourPeriod[];
};

export type RestaurantHoursSchedule = Record<string, RestaurantHourDay>;

export type RestaurantOpenEvaluation = {
  status: "open" | "closed" | "schedule_unavailable";
  timezone: string | null;
  weekday: string | null;
  localTime: string | null;
  open: string | null;
  close: string | null;
  nextOpenWeekday: string | null;
  nextOpenTime: string | null;
};

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

function parseMinutes(value: string | undefined): number | null {
  if (!value || !TIME_PATTERN.test(value)) return null;
  const [hours, minutes] = value.split(":").map((part) => Number(part));
  return hours! * 60 + minutes!;
}

function zonedParts(at: Date, timeZone: string): { weekday: string; minutes: number; localTime: string } | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "long",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(at);
    const weekday = parts.find((part) => part.type === "weekday")?.value?.toLowerCase() ?? "";
    const hour = parts.find((part) => part.type === "hour")?.value ?? "";
    const minute = parts.find((part) => part.type === "minute")?.value ?? "";
    if (!WEEKDAYS.includes(weekday as (typeof WEEKDAYS)[number])) return null;
    const hourNumber = Number(hour);
    const minuteNumber = Number(minute);
    if (!Number.isInteger(hourNumber) || !Number.isInteger(minuteNumber)) return null;
    return {
      weekday,
      minutes: hourNumber * 60 + minuteNumber,
      localTime: `${String(hourNumber).padStart(2, "0")}:${String(minuteNumber).padStart(2, "0")}`,
    };
  } catch {
    return null;
  }
}

function dayWindow(schedule: RestaurantHoursSchedule, weekday: string): RestaurantHourDay | null {
  const day = schedule[weekday];
  if (!day || typeof day !== "object") return null;
  return day;
}

function dayPeriods(day: RestaurantHourDay): RestaurantHourPeriod[] {
  if (day.closed === true) return [];
  if (Array.isArray(day.periods) && day.periods.length > 0) return day.periods;
  return [{ open: day.open, close: day.close }];
}

function windowIsOpen(period: RestaurantHourPeriod, minutes: number): boolean | null {
  const open = parseMinutes(period.open);
  const close = parseMinutes(period.close);
  if (open == null || close == null) return null;
  if (open === close) return null;
  if (close > open) {
    if (period.close === "23:59") return minutes >= open && minutes <= close;
    return minutes >= open && minutes < close;
  }
  return minutes >= open || minutes < close;
}

function dayIsOpen(day: RestaurantHourDay, minutes: number): boolean | null {
  if (day.closed === true) return false;
  const periods = dayPeriods(day);
  if (periods.length === 0) return null;
  let sawValid = false;
  for (const period of periods) {
    const open = windowIsOpen(period, minutes);
    if (open == null) return null;
    sawValid = true;
    if (open) return true;
  }
  return sawValid ? false : null;
}

function previousWeekday(weekday: string): string {
  const index = WEEKDAYS.indexOf(weekday as (typeof WEEKDAYS)[number]);
  return WEEKDAYS[(index + 6) % 7]!;
}

function nextWeekday(weekday: string): string {
  const index = WEEKDAYS.indexOf(weekday as (typeof WEEKDAYS)[number]);
  return WEEKDAYS[(index + 1) % 7]!;
}

function overnightCarryOpen(schedule: RestaurantHoursSchedule, weekday: string, minutes: number): boolean {
  const previous = dayWindow(schedule, previousWeekday(weekday));
  if (!previous || previous.closed === true) return false;
  return dayPeriods(previous).some((period) => {
    const open = parseMinutes(period.open);
    const close = parseMinutes(period.close);
    return open != null && close != null && close < open && minutes < close;
  });
}

function firstOpenTime(day: RestaurantHourDay): string | null {
  const opens = dayPeriods(day)
    .map((period) => period.open)
    .filter((value): value is string => parseMinutes(value) != null)
    .sort();
  return opens[0] ?? null;
}

function findNextOpen(
  schedule: RestaurantHoursSchedule,
  weekday: string,
  minutes: number,
): { weekday: string; time: string } | null {
  let cursor = weekday;
  for (let offset = 0; offset < 8; offset += 1) {
    const day = dayWindow(schedule, cursor);
    if (day && day.closed !== true) {
      const laterToday = dayPeriods(day)
        .map((period) => period.open)
        .filter((value): value is string => {
          const open = parseMinutes(value);
          return open != null && (offset > 0 || open > minutes);
        })
        .sort();
      if (laterToday[0]) return { weekday: cursor, time: laterToday[0] };
      if (offset > 0) {
        const first = firstOpenTime(day);
        if (first) return { weekday: cursor, time: first };
      }
    }
    cursor = nextWeekday(cursor);
  }
  return null;
}

function displayWindow(day: RestaurantHourDay | null): { open: string | null; close: string | null } {
  if (!day || day.closed === true) return { open: null, close: null };
  const periods = dayPeriods(day);
  return {
    open: periods[0]?.open ?? day.open ?? null,
    close: periods[periods.length - 1]?.close ?? day.close ?? null,
  };
}

export function evaluateRestaurantHours(input: {
  hours: RestaurantHoursSchedule | null | undefined;
  timezone: string | null | undefined;
  at: Date;
}): RestaurantOpenEvaluation {
  const timezone = input.timezone?.trim() || null;
  if (!timezone) {
    return {
      status: "schedule_unavailable",
      timezone: null,
      weekday: null,
      localTime: null,
      open: null,
      close: null,
      nextOpenWeekday: null,
      nextOpenTime: null,
    };
  }
  const zoned = zonedParts(input.at, timezone);
  if (!zoned) {
    return {
      status: "schedule_unavailable",
      timezone,
      weekday: null,
      localTime: null,
      open: null,
      close: null,
      nextOpenWeekday: null,
      nextOpenTime: null,
    };
  }
  const schedule = input.hours && typeof input.hours === "object" ? input.hours : null;
  if (!schedule || Object.keys(schedule).length === 0) {
    return {
      status: "schedule_unavailable",
      timezone,
      weekday: zoned.weekday,
      localTime: zoned.localTime,
      open: null,
      close: null,
      nextOpenWeekday: null,
      nextOpenTime: null,
    };
  }

  const today = dayWindow(schedule, zoned.weekday);
  const todayOpen = today ? dayIsOpen(today, zoned.minutes) : false;
  const display = displayWindow(today);
  if (todayOpen == null) {
    return {
      status: "schedule_unavailable",
      timezone,
      weekday: zoned.weekday,
      localTime: zoned.localTime,
      open: display.open,
      close: display.close,
      nextOpenWeekday: null,
      nextOpenTime: null,
    };
  }
  const openNow = todayOpen || overnightCarryOpen(schedule, zoned.weekday, zoned.minutes);
  const next = openNow ? null : findNextOpen(schedule, zoned.weekday, zoned.minutes);
  return {
    status: openNow ? "open" : "closed",
    timezone,
    weekday: zoned.weekday,
    localTime: zoned.localTime,
    open: display.open,
    close: display.close,
    nextOpenWeekday: next?.weekday ?? null,
    nextOpenTime: next?.time ?? null,
  };
}
