import type { SupabaseClient } from "@supabase/supabase-js";
import {
  bookingUsesCompanyTimeZone,
  computeReminderScheduledAt,
  describeTimeZone,
  detectTimeZoneFromLocation,
  listSupportedTimeZones,
  normalizeIanaTimeZone,
  reconcileDetectedTimeZones,
  reminderMinutesBefore,
  reinterpretLocalInstant,
  resolveAppointmentSchedulingTimezone,
  type AppointmentReminderRule,
  type AppointmentTimezoneDetectionSource,
  type AppointmentTimezoneMode,
} from "@workspace/scheduling-engine";

const REMINDER_CHANNELS = ["whatsapp", "email"] as const;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseReminderRules(value: unknown): AppointmentReminderRule[] {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = asRecord(item);
    const unit = row.unit === "minutes" || row.unit === "days" || row.unit === "hours" ? row.unit : null;
    const amount = Number(row.amount);
    if (!unit || !Number.isInteger(amount) || amount <= 0) return [];
    return [{ amount, unit }];
  });
}

export async function detectCompanyLocationTimeZone(
  client: SupabaseClient,
  companyId: string,
): Promise<{ timezone: string | null; reliable: boolean; detail: string }> {
  const [{ data: branch }, { data: rules }, { data: billing }] = await Promise.all([
    client
      .from("branches")
      .select("timezone, city, country")
      .eq("company_id", companyId)
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
    client
      .from("scheduling_booking_rules")
      .select("timezone")
      .eq("company_id", companyId)
      .maybeSingle(),
    client
      .from("company_billing_profiles")
      .select("address")
      .eq("company_id", companyId)
      .maybeSingle(),
  ]);

  return detectTimeZoneFromLocation({
    branchTimezone: typeof branch?.timezone === "string" ? branch.timezone : null,
    branchCity: typeof branch?.city === "string" ? branch.city : null,
    branchCountry: typeof branch?.country === "string" ? branch.country : null,
    bookingRulesTimezone: typeof rules?.timezone === "string" ? rules.timezone : null,
    billingAddress: typeof billing?.address === "string" ? billing.address : null,
  });
}

export async function buildAppointmentTimezoneDetection(
  client: SupabaseClient,
  companyId: string,
  browserTimezone: string | null,
) {
  const location = await detectCompanyLocationTimeZone(client, companyId);
  const reconciled = reconcileDetectedTimeZones({
    browserTimezone,
    locationTimezone: location.reliable ? location.timezone : null,
  });
  const selected = reconciled.timezone ?? reconciled.browserTimezone ?? reconciled.locationTimezone;
  return {
    ...reconciled,
    locationDetail: location.detail,
    locationReliable: location.reliable,
    description: selected ? describeTimeZone(selected) : null,
    supportedCount: listSupportedTimeZones().length,
    detectedAt: new Date().toISOString(),
  };
}

async function cancelCompanyPendingReminders(client: SupabaseClient, companyId: string): Promise<void> {
  const { error } = await client
    .from("communication_reminder_schedules")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("company_id", companyId)
    .eq("reference_type", "booking")
    .in("status", ["pending", "processing"]);
  if (error) throw new Error(error.message);
}

async function scheduleBookingReminders(
  client: SupabaseClient,
  input: {
    companyId: string;
    bookingId: string;
    startAt: string;
    bookingTimezone: string;
    companyTimezone: string;
    rules: AppointmentReminderRule[];
  },
): Promise<number> {
  const scheduleTimezone = resolveAppointmentSchedulingTimezone({
    bookingTimezone: input.bookingTimezone,
    companyTimezone: input.companyTimezone,
  });
  let created = 0;
  for (const rule of input.rules) {
    const scheduledAt = computeReminderScheduledAt(input.startAt, rule);
    if (!scheduledAt) continue;
    for (const channel of REMINDER_CHANNELS) {
      const { error } = await client.from("communication_reminder_schedules").insert({
        company_id: input.companyId,
        template_key: "booking_reminder",
        offset_type: "custom",
        channel,
        enabled: true,
        reference_type: "booking",
        reference_id: input.bookingId,
        scheduled_at: scheduledAt,
        timezone: scheduleTimezone,
        payload: JSON.stringify({ bookingId: input.bookingId, minutesBefore: reminderMinutesBefore(rule) }),
        status: "pending",
      });
      if (error && !/duplicate|unique/i.test(error.message)) throw new Error(error.message);
      if (!error) created += 1;
    }
  }
  return created;
}

export async function recalculateCompanyReminderSchedules(
  client: SupabaseClient,
  input: {
    companyId: string;
    previousTimezone: string;
    nextTimezone: string;
  },
): Promise<{ bookingsUpdated: number; remindersCreated: number }> {
  const previous = normalizeIanaTimeZone(input.previousTimezone) ?? "UTC";
  const next = normalizeIanaTimeZone(input.nextTimezone);
  if (!next) throw Object.assign(new Error("Time zone must be a supported IANA identifier."), { statusCode: 400 });
  if (previous === next) return { bookingsUpdated: 0, remindersCreated: 0 };

  const { data: settings } = await client
    .from("appointment_reminder_settings")
    .select("enabled, reminders")
    .eq("company_id", input.companyId)
    .maybeSingle();
  const rules = parseReminderRules(settings?.reminders);
  const nowIso = new Date().toISOString();

  const { data: bookings, error } = await client
    .from("scheduling_bookings")
    .select("id, start_at, end_at, timezone, status")
    .eq("company_id", input.companyId)
    .is("deleted_at", null)
    .gt("start_at", nowIso)
    .in("status", ["pending", "confirmed"]);
  if (error) throw new Error(error.message);

  await cancelCompanyPendingReminders(client, input.companyId);

  let bookingsUpdated = 0;
  let remindersCreated = 0;
  for (const booking of bookings ?? []) {
    let startAt = String(booking.start_at);
    let endAt = String(booking.end_at);
    let timezone = String(booking.timezone || previous);
    if (bookingUsesCompanyTimeZone(timezone, previous)) {
      const nextStart = reinterpretLocalInstant(startAt, previous, next);
      const durationMs = Math.max(60_000, new Date(endAt).getTime() - new Date(startAt).getTime());
      startAt = nextStart.instantIso;
      endAt = new Date(new Date(startAt).getTime() + durationMs).toISOString();
      timezone = next;
      const { error: updateError } = await client
        .from("scheduling_bookings")
        .update({
          start_at: startAt,
          end_at: endAt,
          timezone,
          updated_at: new Date().toISOString(),
        })
        .eq("id", booking.id)
        .eq("company_id", input.companyId);
      if (updateError) throw new Error(updateError.message);
      bookingsUpdated += 1;
    }

    if (settings?.enabled && rules.length) {
      remindersCreated += await scheduleBookingReminders(client, {
        companyId: input.companyId,
        bookingId: String(booking.id),
        startAt,
        bookingTimezone: timezone,
        companyTimezone: next,
        rules,
      });
    }
  }

  return { bookingsUpdated, remindersCreated };
}

export function resolveSavedTimezoneMode(value: unknown, fallback: AppointmentTimezoneMode): AppointmentTimezoneMode {
  return value === "automatic" || value === "manual" ? value : fallback;
}

export function resolveDetectionSource(value: unknown): AppointmentTimezoneDetectionSource | null {
  if (
    value === "browser"
    || value === "company_location"
    || value === "browser_and_location"
    || value === "manual"
    || value === "unavailable"
  ) {
    return value;
  }
  return null;
}
