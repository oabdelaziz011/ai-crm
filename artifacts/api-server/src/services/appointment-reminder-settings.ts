import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_APPOINTMENT_REMINDER_SETTINGS,
  validateAppointmentReminderSettings,
  normalizeAppointmentReminderLanguage,
  normalizeIanaTimeZone,
  type AppointmentReminderChannel,
  type AppointmentReminderRule,
  type AppointmentReminderSettings,
} from "@workspace/scheduling-engine";
import {
  recalculateCompanyReminderSchedules,
  resolveDetectionSource,
  resolveSavedTimezoneMode,
} from "./appointment-reminder-timezone.js";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asIsoTimestamp(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  return null;
}

function parseReminders(value: unknown): AppointmentReminderRule[] {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return DEFAULT_APPOINTMENT_REMINDER_SETTINGS.reminders;
    }
  }
  if (!Array.isArray(value)) return DEFAULT_APPOINTMENT_REMINDER_SETTINGS.reminders;
  return value.map((item) => {
    const row = asRecord(item);
    const unit = row.unit === "minutes" || row.unit === "days" ? row.unit : "hours";
    return { amount: Number(row.amount), unit };
  });
}

function parseChannel(value: unknown, fallback: AppointmentReminderChannel): AppointmentReminderChannel {
  if (value === "whatsapp" || value === "email" || value === "sms" || value === "original") return value;
  return fallback;
}

export function mapAppointmentReminderSettingsRow(row: Record<string, unknown> | null): AppointmentReminderSettings {
  if (!row) return { ...DEFAULT_APPOINTMENT_REMINDER_SETTINGS, reminders: [...DEFAULT_APPOINTMENT_REMINDER_SETTINGS.reminders] };
  return {
    enabled: Boolean(row.enabled),
    timezone: String(row.timezone || "UTC"),
    timezoneMode: resolveSavedTimezoneMode(row.timezone_mode, "manual"),
    timezoneDetectionSource: resolveDetectionSource(row.timezone_detection_source),
    timezoneDetectedAt: asIsoTimestamp(row.timezone_detected_at),
    language: normalizeAppointmentReminderLanguage(row.language) ?? "en",
    primaryChannel: parseChannel(row.primary_channel, "whatsapp"),
    fallbackChannel: row.fallback_channel == null ? null : parseChannel(row.fallback_channel, "original"),
    quietHoursStart: typeof row.quiet_hours_start === "string" ? row.quiet_hours_start : null,
    quietHoursEnd: typeof row.quiet_hours_end === "string" ? row.quiet_hours_end : null,
    retryMax: Number(row.retry_max ?? 3),
    retryBackoffMinutes: Number(row.retry_backoff_minutes ?? 15),
    cancelOnBookingCancel: row.cancel_on_booking_cancel !== false,
    reminders: parseReminders(row.reminders),
    templateEn: String(row.template_en || DEFAULT_APPOINTMENT_REMINDER_SETTINGS.templateEn),
    templateAr: String(row.template_ar || DEFAULT_APPOINTMENT_REMINDER_SETTINGS.templateAr),
    templateDe: String(row.template_de || DEFAULT_APPOINTMENT_REMINDER_SETTINGS.templateDe),
    whatsappTemplateName: String(row.whatsapp_template_name || "appointment_reminder"),
    whatsappTemplateNameAr: String(row.whatsapp_template_name_ar || "appointment_reminder_ar"),
    whatsappTemplateNameDe: String(row.whatsapp_template_name_de || "appointment_reminder_de"),
  };
}

export async function getAppointmentReminderSettings(
  client: SupabaseClient,
  companyId: string,
): Promise<AppointmentReminderSettings & { persisted: boolean }> {
  const { data, error } = await client
    .from("appointment_reminder_settings")
    .select("*")
    .eq("company_id", companyId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return { ...mapAppointmentReminderSettingsRow(data ? asRecord(data) : null), persisted: Boolean(data) };
}

export async function saveAppointmentReminderSettings(
  client: SupabaseClient,
  companyId: string,
  input: AppointmentReminderSettings & {
    returnToAutomatic?: boolean;
    confirmedTimezone?: string | null;
    browserTimezone?: string | null;
  },
  updatedBy: string | null,
): Promise<AppointmentReminderSettings> {
  const previous = await getAppointmentReminderSettings(client, companyId);
  const requestedMode = resolveSavedTimezoneMode(
    input.returnToAutomatic ? "automatic" : input.timezoneMode,
    previous.persisted ? (previous.timezoneMode ?? "manual") : "manual",
  );

  // Existing manual selections stay manual unless the administrator explicitly returns to automatic.
  if (previous.persisted && previous.timezoneMode === "manual" && requestedMode === "automatic" && !input.returnToAutomatic) {
    input.timezoneMode = "manual";
  }

  const timezoneMode = previous.persisted && previous.timezoneMode === "manual" && !input.returnToAutomatic
    ? "manual"
    : requestedMode;

  const timezone = normalizeIanaTimeZone(input.confirmedTimezone || input.timezone);
  if (!timezone) {
    throw Object.assign(new Error("Time zone must be a supported IANA identifier."), {
      statusCode: 400,
      code: "REMINDER_TIMEZONE_INVALID",
    });
  }

  const next: AppointmentReminderSettings = {
    ...input,
    timezone,
    timezoneMode,
    timezoneDetectionSource: timezoneMode === "manual"
      ? "manual"
      : (resolveDetectionSource(input.timezoneDetectionSource) ?? previous.timezoneDetectionSource ?? "unavailable"),
    timezoneDetectedAt: timezoneMode === "automatic"
      ? (input.timezoneDetectedAt || new Date().toISOString())
      : (previous.timezoneDetectedAt ?? null),
  };

  const errors = validateAppointmentReminderSettings(next);
  if (errors.length) {
    throw Object.assign(new Error(errors[0]), { statusCode: 400, code: "REMINDER_SETTINGS_INVALID", errors });
  }

  const { error } = await client.from("appointment_reminder_settings").upsert({
    company_id: companyId,
    enabled: next.enabled,
    timezone: next.timezone,
    timezone_mode: next.timezoneMode,
    timezone_detection_source: next.timezoneDetectionSource,
    timezone_detected_at: next.timezoneDetectedAt,
    language: normalizeAppointmentReminderLanguage(next.language) ?? "en",
    primary_channel: next.primaryChannel,
    fallback_channel: next.fallbackChannel,
    quiet_hours_start: next.quietHoursStart,
    quiet_hours_end: next.quietHoursEnd,
    retry_max: next.retryMax,
    retry_backoff_minutes: next.retryBackoffMinutes,
    cancel_on_booking_cancel: next.cancelOnBookingCancel,
    reminders: JSON.stringify(next.reminders),
    template_en: next.templateEn,
    template_ar: next.templateAr,
    template_de: next.templateDe,
    whatsapp_template_name: next.whatsappTemplateName,
    whatsapp_template_name_ar: next.whatsappTemplateNameAr,
    whatsapp_template_name_de: next.whatsappTemplateNameDe,
    updated_at: new Date().toISOString(),
    updated_by: updatedBy,
  }, { onConflict: "company_id" });
  if (error) throw new Error(error.message);

  if (previous.timezone !== next.timezone) {
    await recalculateCompanyReminderSchedules(client, {
      companyId,
      previousTimezone: previous.timezone,
      nextTimezone: next.timezone,
    });
  }

  const { error: auditError } = await client.from("communication_audit_log").insert({
    company_id: companyId,
    channel: "system",
    template_key: "appointment_reminder_settings",
    recipient_hash: "settings",
    status: "updated",
    provider: "scheduling",
    idempotency_key: `reminder-settings:${companyId}:${Date.now()}`,
    provider_response: JSON.stringify({
      enabled: next.enabled,
      reminderCount: next.reminders.length,
      timezone: next.timezone,
      timezoneMode: next.timezoneMode,
    }),
  });
  if (auditError) console.warn("[appointment-reminders] audit skipped:", auditError.message);

  return getAppointmentReminderSettings(client, companyId);
}
