export type HomeDateRangeKey =
  | "today"
  | "yesterday"
  | "7d"
  | "30d"
  | "90d"
  | "this_month"
  | "last_month"
  | "this_quarter"
  | "this_year";

export type HomeDateWindow = {
  from: Date;
  to: Date;
  previousFrom: Date;
  previousTo: Date;
  key: HomeDateRangeKey;
};

function startOfDay(d: Date): Date {
  const copy = new Date(d);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function endOfDay(d: Date): Date {
  const copy = new Date(d);
  copy.setHours(23, 59, 59, 999);
  return copy;
}

function addDays(d: Date, days: number): Date {
  const copy = new Date(d);
  copy.setDate(copy.getDate() + days);
  return copy;
}

export function resolveHomeDateWindow(
  key: HomeDateRangeKey,
  now = new Date(),
): HomeDateWindow {
  const todayStart = startOfDay(now);
  const todayEnd = endOfDay(now);

  if (key === "today") {
    return {
      key,
      from: todayStart,
      to: todayEnd,
      previousFrom: startOfDay(addDays(now, -1)),
      previousTo: endOfDay(addDays(now, -1)),
    };
  }
  if (key === "yesterday") {
    const y = addDays(now, -1);
    return {
      key,
      from: startOfDay(y),
      to: endOfDay(y),
      previousFrom: startOfDay(addDays(now, -2)),
      previousTo: endOfDay(addDays(now, -2)),
    };
  }
  if (key === "7d" || key === "30d" || key === "90d") {
    const days = key === "7d" ? 7 : key === "30d" ? 30 : 90;
    const from = startOfDay(addDays(now, -(days - 1)));
    return {
      key,
      from,
      to: todayEnd,
      previousFrom: startOfDay(addDays(from, -days)),
      previousTo: endOfDay(addDays(from, -1)),
    };
  }
  if (key === "this_month") {
    const from = new Date(now.getFullYear(), now.getMonth(), 1);
    const previousFrom = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const previousTo = endOfDay(new Date(now.getFullYear(), now.getMonth(), 0));
    return { key, from: startOfDay(from), to: todayEnd, previousFrom: startOfDay(previousFrom), previousTo };
  }
  if (key === "last_month") {
    const from = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const to = endOfDay(new Date(now.getFullYear(), now.getMonth(), 0));
    const previousFrom = new Date(now.getFullYear(), now.getMonth() - 2, 1);
    const previousTo = endOfDay(new Date(now.getFullYear(), now.getMonth() - 1, 0));
    return { key, from: startOfDay(from), to, previousFrom: startOfDay(previousFrom), previousTo };
  }
  if (key === "this_quarter") {
    const q = Math.floor(now.getMonth() / 3);
    const from = new Date(now.getFullYear(), q * 3, 1);
    const previousFrom = new Date(now.getFullYear(), q * 3 - 3, 1);
    const previousTo = endOfDay(new Date(now.getFullYear(), q * 3, 0));
    return { key, from: startOfDay(from), to: todayEnd, previousFrom: startOfDay(previousFrom), previousTo };
  }
  // this_year
  const from = new Date(now.getFullYear(), 0, 1);
  const previousFrom = new Date(now.getFullYear() - 1, 0, 1);
  const previousTo = endOfDay(new Date(now.getFullYear() - 1, 11, 31));
  return { key, from: startOfDay(from), to: todayEnd, previousFrom: startOfDay(previousFrom), previousTo };
}

/** Primary filter order matching the dashboard brief (today → year). */
export const HOME_DATE_RANGE_OPTIONS: readonly HomeDateRangeKey[] = [
  "today",
  "7d",
  "30d",
  "90d",
  "this_month",
  "last_month",
  "this_year",
  "this_quarter",
  "yesterday",
];
