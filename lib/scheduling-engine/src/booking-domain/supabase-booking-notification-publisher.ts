import type { SupabaseClient } from "@supabase/supabase-js";
import type { BookingDomainEvent, BookingEventPublisher } from "./events.js";
import {
  computeReminderScheduledAt,
  reminderMinutesBefore,
  type AppointmentReminderRule,
} from "./appointment-reminder-policy.js";
import { resolveAppointmentSchedulingTimezone } from "./appointment-timezone.js";

const REMINDER_CHANNELS = ["whatsapp", "email"] as const;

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
    if (!item || typeof item !== "object") return [];
    const row = item as { amount?: unknown; unit?: unknown };
    const unit = row.unit === "minutes" || row.unit === "days" || row.unit === "hours" ? row.unit : null;
    const amount = Number(row.amount);
    if (!unit || !Number.isInteger(amount) || amount <= 0) return [];
    return [{ amount, unit }];
  });
}

function hashRecipient(value: string): string {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash << 5) - hash + value.charCodeAt(index);
    hash |= 0;
  }
  return `h${Math.abs(hash)}`;
}

/** Channel-agnostic booking event publisher for runtimes without the login-app communication platform. */
export class SupabaseBookingNotificationPublisher implements BookingEventPublisher {
  constructor(private readonly client: SupabaseClient) {}

  async publish(event: BookingDomainEvent): Promise<void> {
    if (event.type !== "BookingCreated" && event.type !== "BookingRescheduled") {
      if (event.type === "BookingCancelled") {
        try {
          await this.cancelBookingReminders(event.payload.booking.company_id, event.payload.booking.id);
        } catch (error) {
          console.warn(
            "[booking-reminders] cancel failed; booking update continues",
            error instanceof Error ? error.message : error,
          );
        }
      }
      return;
    }

    const booking =
      event.type === "BookingRescheduled" ? event.payload.booking : event.payload.booking;

    if (event.type === "BookingRescheduled") {
      try {
        await this.cancelBookingReminders(
          event.payload.previousBooking.company_id,
          event.payload.previousBooking.id,
        );
      } catch (error) {
        console.warn(
          "[booking-reminders] previous booking cancel failed; booking update continues",
          error instanceof Error ? error.message : error,
        );
      }
    }

    const { data: customer } = await this.client
      .from("customers")
      .select("name, email, phone")
      .eq("id", booking.customer_id)
      .eq("company_id", booking.company_id)
      .maybeSingle();

    const recipientKey = customer?.phone ?? customer?.email ?? booking.customer_id;
    const { error: auditError } = await this.client.from("communication_audit_log").insert({
      company_id: booking.company_id,
      channel: "system",
      template_key: event.type === "BookingCreated" ? "booking_created" : "booking_rescheduled",
      recipient_hash: hashRecipient(recipientKey),
      status: "queued",
      provider: "scheduling-engine",
      idempotency_key: `${event.type}:${booking.id}:${booking.updated_at}`,
      provider_response: {
        bookingId: booking.id,
        customerName: customer?.name ?? "Customer",
      },
    });
    if (auditError) {
      console.warn("[booking-notifications] audit insert failed:", auditError.message);
    }

    try {
      await this.cancelBookingReminders(booking.company_id, booking.id);
      await this.scheduleBookingReminders(booking.company_id, booking.id, booking.start_at, booking.timezone);
    } catch (error) {
      console.warn(
        "[booking-reminders] schedule failed; booking create continues",
        error instanceof Error ? error.message : error,
      );
    }
  }

  private async cancelBookingReminders(companyId: string, bookingId: string): Promise<void> {
    const { error } = await this.client
      .from("communication_reminder_schedules")
      .update({ status: "cancelled", updated_at: new Date().toISOString() })
      .eq("company_id", companyId)
      .eq("reference_type", "booking")
      .eq("reference_id", bookingId)
      .in("status", ["pending", "processing"]);

    if (error) throw new Error(error.message);
  }

  private async scheduleBookingReminders(
    companyId: string,
    bookingId: string,
    appointmentStartIso: string,
    timezone: string,
  ): Promise<void> {
    const { data: settings } = await this.client
      .from("appointment_reminder_settings")
      .select("enabled, reminders, timezone")
      .eq("company_id", companyId)
      .maybeSingle();
    // Missing or disabled settings must not create new reminder rows.
    if (!settings?.enabled) return;

    const rules = parseReminderRules(settings.reminders);
    const scheduleTimezone = resolveAppointmentSchedulingTimezone({
      bookingTimezone: timezone,
      companyTimezone: String(settings.timezone || "UTC"),
    });

    for (const rule of rules) {
      const scheduledAt = computeReminderScheduledAt(appointmentStartIso, rule);
      if (!scheduledAt) continue;

      for (const channel of REMINDER_CHANNELS) {
        const { error } = await this.client.from("communication_reminder_schedules").insert({
          company_id: companyId,
          template_key: "booking_reminder",
          offset_type: "custom",
          channel,
          enabled: true,
          reference_type: "booking",
          reference_id: bookingId,
          scheduled_at: scheduledAt,
          timezone: scheduleTimezone,
          payload: JSON.stringify({ bookingId, minutesBefore: reminderMinutesBefore(rule) }),
          status: "pending",
        });

        if (error && !/duplicate|unique/i.test(error.message)) throw new Error(error.message);
      }
    }
  }
}
