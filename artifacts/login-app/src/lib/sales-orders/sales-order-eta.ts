/**
 * ETA helpers for sales orders — business days exclude official holidays.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

function toUtcDateOnly(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function parseYmd(ymd: string): Date {
  const [y, m, day] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, day!));
}

function addUtcDays(ymd: string, days: number): string {
  const d = parseYmd(ymd);
  d.setUTCDate(d.getUTCDate() + days);
  return toUtcDateOnly(d);
}

/** Advance calendar by `businessDays` weekdays, skipping holiday YMD set. */
export function addBusinessDaysExcludingHolidays(input: {
  startYmd: string;
  businessDays: number;
  holidayYmds: Iterable<string>;
}): string {
  const holidays = new Set(
    [...input.holidayYmds].map((h) => String(h).trim()).filter(Boolean),
  );
  let cursor = input.startYmd;
  let remaining = Math.max(0, Math.floor(input.businessDays));
  while (remaining > 0) {
    cursor = addUtcDays(cursor, 1);
    const dow = parseYmd(cursor).getUTCDay();
    if (dow === 0 || dow === 6) continue;
    if (holidays.has(cursor)) continue;
    remaining -= 1;
  }
  return cursor;
}

export function computeEtaCalendarWindow(input: {
  etaMin: number;
  etaMax: number;
  etaUnit: "hours" | "days";
  from?: Date;
  holidayYmds?: Iterable<string>;
}): { etaTextHint: string | null; minYmd: string | null; maxYmd: string | null } {
  if (input.etaUnit !== "days") {
    return { etaTextHint: null, minYmd: null, maxYmd: null };
  }
  const start = toUtcDateOnly(input.from ?? new Date());
  const holidays = input.holidayYmds ?? [];
  const minYmd = addBusinessDaysExcludingHolidays({
    startYmd: start,
    businessDays: input.etaMin,
    holidayYmds: holidays,
  });
  const maxYmd = addBusinessDaysExcludingHolidays({
    startYmd: start,
    businessDays: input.etaMax,
    holidayYmds: holidays,
  });
  const hint = minYmd === maxYmd ? minYmd : `${minYmd} – ${maxYmd}`;
  return { etaTextHint: hint, minYmd, maxYmd };
}

/** Load company holiday dates (YYYY-MM-DD) from scheduling_holidays. */
export async function loadCompanyHolidayYmds(
  client: SupabaseClient,
  companyId: string,
  fromYmd?: string,
): Promise<string[]> {
  const start = fromYmd ?? toUtcDateOnly(new Date());
  const { data, error } = await client
    .from("scheduling_holidays")
    .select("holiday_date")
    .eq("company_id", companyId)
    .gte("holiday_date", start);
  if (error) return [];
  return (data ?? [])
    .map((r) => (r.holiday_date ? String(r.holiday_date).slice(0, 10) : ""))
    .filter(Boolean);
}
