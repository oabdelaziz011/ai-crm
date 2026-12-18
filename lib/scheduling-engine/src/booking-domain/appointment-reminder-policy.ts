/** Company-configurable appointment reminder policy. Timings are never hardcoded at send time. */

import { isSupportedIanaTimeZone } from "./appointment-timezone.js";

export const APPOINTMENT_REMINDER_VARIABLES = [
  "customer_name",
  "appointment_date",
  "appointment_time",
  "company_name",
  "service_name",
  "appointment_location",
  "booking_reference",
] as const;

export type AppointmentReminderUnit = "minutes" | "hours" | "days";
export type AppointmentReminderChannel = "whatsapp" | "email" | "sms" | "original";
export type AppointmentReminderLanguage = "en" | "ar" | "de";

export const APPOINTMENT_REMINDER_LANGUAGES: AppointmentReminderLanguage[] = ["en", "ar", "de"];

export type AppointmentReminderRule = {
  amount: number;
  unit: AppointmentReminderUnit;
};

export type AppointmentReminderSettings = {
  enabled: boolean;
  timezone: string;
  timezoneMode?: "automatic" | "manual";
  timezoneDetectionSource?: string | null;
  timezoneDetectedAt?: string | null;
  language: AppointmentReminderLanguage;
  primaryChannel: AppointmentReminderChannel;
  fallbackChannel: AppointmentReminderChannel | null;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  retryMax: number;
  retryBackoffMinutes: number;
  cancelOnBookingCancel: boolean;
  reminders: AppointmentReminderRule[];
  templateEn: string;
  templateAr: string;
  templateDe: string;
  whatsappTemplateName: string;
  whatsappTemplateNameAr: string;
  whatsappTemplateNameDe: string;
};

export const DEFAULT_APPOINTMENT_REMINDER_SETTINGS: AppointmentReminderSettings = {
  enabled: false,
  timezone: "UTC",
  timezoneMode: "manual",
  timezoneDetectionSource: null,
  timezoneDetectedAt: null,
  language: "en",
  primaryChannel: "whatsapp",
  fallbackChannel: "original",
  quietHoursStart: null,
  quietHoursEnd: null,
  retryMax: 3,
  retryBackoffMinutes: 15,
  cancelOnBookingCancel: true,
  reminders: [
    { amount: 24, unit: "hours" },
    { amount: 2, unit: "hours" },
  ],
  templateEn:
    "Hello {{customer_name}}, this is a reminder for {{service_name}} on {{appointment_date}} at {{appointment_time}} with {{company_name}}. Location: {{appointment_location}}. Reference {{booking_reference}}.",
  templateAr:
    "مرحباً {{customer_name}}، هذا تذكير بموعد {{service_name}} يوم {{appointment_date}} الساعة {{appointment_time}} لدى {{company_name}}. الموقع: {{appointment_location}}. المرجع {{booking_reference}}.",
  templateDe:
    "Hallo {{customer_name}}, dies ist eine Erinnerung an {{service_name}} am {{appointment_date}} um {{appointment_time}} bei {{company_name}}. Ort: {{appointment_location}}. Referenz {{booking_reference}}.",
  whatsappTemplateName: "appointment_reminder",
  whatsappTemplateNameAr: "appointment_reminder_ar",
  whatsappTemplateNameDe: "appointment_reminder_de",
};

export function normalizeAppointmentReminderLanguage(value: unknown): AppointmentReminderLanguage | null {
  const raw = String(value ?? "").trim().toLowerCase().replace("_", "-");
  if (!raw) return null;
  const prefix = raw.split("-")[0];
  if (prefix === "ar" || prefix === "de" || prefix === "en") return prefix;
  return null;
}

/**
 * Send language policy:
 * 1. Customer communication preference wins when it is en, ar, or de.
 * 2. Otherwise the company reminder setting chosen by the administrator is used.
 * 3. The dashboard UI language is never used as the send language.
 */
export function resolveAppointmentReminderLanguage(input: {
  customerLanguage?: string | null;
  settingsLanguage: AppointmentReminderLanguage;
}): AppointmentReminderLanguage {
  return normalizeAppointmentReminderLanguage(input.customerLanguage)
    ?? normalizeAppointmentReminderLanguage(input.settingsLanguage)
    ?? "en";
}

export function appointmentReminderTemplateForLanguage(
  settings: Pick<AppointmentReminderSettings, "templateEn" | "templateAr" | "templateDe" | "whatsappTemplateName" | "whatsappTemplateNameAr" | "whatsappTemplateNameDe">,
  language: AppointmentReminderLanguage,
): { template: string; whatsappTemplateName: string } {
  if (language === "ar") {
    return { template: settings.templateAr, whatsappTemplateName: settings.whatsappTemplateNameAr };
  }
  if (language === "de") {
    return { template: settings.templateDe, whatsappTemplateName: settings.whatsappTemplateNameDe };
  }
  return { template: settings.templateEn, whatsappTemplateName: settings.whatsappTemplateName };
}

const UNIT_MINUTES: Record<AppointmentReminderUnit, number> = {
  minutes: 1,
  hours: 60,
  days: 24 * 60,
};

export function reminderMinutesBefore(rule: AppointmentReminderRule): number {
  return rule.amount * UNIT_MINUTES[rule.unit];
}

export function validateAppointmentReminderTemplate(template: string): string[] {
  const errors: string[] = [];
  const matches = template.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g);
  for (const match of matches) {
    const name = match[1] ?? "";
    if (!APPOINTMENT_REMINDER_VARIABLES.includes(name as (typeof APPOINTMENT_REMINDER_VARIABLES)[number])) {
      errors.push(`Unsupported template variable {{${name}}}.`);
    }
  }
  if (/\{\{[^}]*$/.test(template) || /\{[^{]|[^}]\}/.test(template.replace(/\{\{[a-z_]+\}\}/g, ""))) {
    errors.push("Template variables must use the {{variable_name}} form.");
  }
  return errors;
}

export function validateAppointmentReminderSettings(
  input: AppointmentReminderSettings,
): string[] {
  const errors: string[] = [];
  if (!input.reminders.length) errors.push("At least one reminder is required.");
  if (input.reminders.length > 5) errors.push("A maximum of 5 reminders is allowed.");
  const seen = new Set<number>();
  for (const rule of input.reminders) {
    if (!Number.isInteger(rule.amount) || rule.amount <= 0) {
      errors.push("Reminder amount must be a positive integer.");
      continue;
    }
    if (!UNIT_MINUTES[rule.unit]) errors.push("Reminder unit must be minutes, hours, or days.");
    const minutes = reminderMinutesBefore(rule);
    if (minutes > 60 * 24 * 30) errors.push("Reminder cannot be more than 30 days before the appointment.");
    if (seen.has(minutes)) errors.push("Duplicate reminder timings are not allowed.");
    seen.add(minutes);
  }
  if (!isSupportedIanaTimeZone(input.timezone)) {
    errors.push("Time zone must be a supported IANA identifier.");
  }
  if (input.timezoneMode && input.timezoneMode !== "automatic" && input.timezoneMode !== "manual") {
    errors.push("Time zone mode must be automatic or manual.");
  }
  if (!APPOINTMENT_REMINDER_LANGUAGES.includes(input.language)) {
    errors.push("Reminder language must be English, Arabic, or German.");
  }
  errors.push(...validateAppointmentReminderTemplate(input.templateEn));
  errors.push(...validateAppointmentReminderTemplate(input.templateAr));
  errors.push(...validateAppointmentReminderTemplate(input.templateDe));
  return errors;
}

export function computeReminderScheduledAt(
  appointmentStartIso: string,
  rule: AppointmentReminderRule,
  nowMs = Date.now(),
): string | null {
  const startMs = new Date(appointmentStartIso).getTime();
  if (!Number.isFinite(startMs)) return null;
  const scheduled = new Date(startMs - reminderMinutesBefore(rule) * 60_000);
  if (scheduled.getTime() <= nowMs) return null;
  if (startMs <= nowMs) return null;
  return scheduled.toISOString();
}

export type ReminderRouteInput = {
  bookingSource: string;
  customerPhone: string | null;
  customerEmail: string | null;
  whatsappConsent: boolean;
  emailConsent: boolean;
  smsConsent: boolean;
  primaryChannel: AppointmentReminderChannel;
  fallbackChannel: AppointmentReminderChannel | null;
};

export type ReminderRouteDecision = {
  channel: "whatsapp" | "email" | "sms" | null;
  reason: string;
};

function hasPhone(phone: string | null): boolean {
  return Boolean(phone && phone.replace(/\D/g, "").length >= 8);
}

function canUseWhatsApp(input: ReminderRouteInput): boolean {
  return hasPhone(input.customerPhone) && input.whatsappConsent;
}

function originalChannel(source: string): "whatsapp" | "email" | "sms" | null {
  if (source === "whatsapp") return "whatsapp";
  if (source === "instagram" || source === "messenger") return null;
  if (source === "public_booking" || source === "crm" || source === "api" || source === "ai_assistant" || source === "call_center") {
    return null;
  }
  return null;
}

/** Decide the delivery channel. A phone number alone is never treated as WhatsApp consent. */
export function resolveAppointmentReminderRoute(input: ReminderRouteInput): ReminderRouteDecision {
  const source = String(input.bookingSource || "").trim().toLowerCase();

  if (source === "whatsapp") {
    if (canUseWhatsApp(input)) return { channel: "whatsapp", reason: "whatsapp_booking_source" };
    return fallback(input, "whatsapp_booking_unavailable");
  }

  if (source === "instagram" || source === "messenger") {
    return fallback(input, `${source}_requires_eligible_fallback`);
  }

  // Website / CRM / API bookings: WhatsApp only with a number AND consent.
  if (input.primaryChannel === "whatsapp" || input.primaryChannel === "original") {
    if (canUseWhatsApp(input)) return { channel: "whatsapp", reason: "website_booking_whatsapp_consent" };
    return fallback(input, hasPhone(input.customerPhone) ? "whatsapp_consent_missing" : "whatsapp_number_missing");
  }

  if (input.primaryChannel === "email" && input.customerEmail && input.emailConsent) {
    return { channel: "email", reason: "configured_email" };
  }
  if (input.primaryChannel === "sms" && hasPhone(input.customerPhone) && input.smsConsent) {
    return { channel: "sms", reason: "configured_sms" };
  }
  return fallback(input, "primary_channel_unavailable");
}

function fallback(input: ReminderRouteInput, reason: string): ReminderRouteDecision {
  const channel = input.fallbackChannel;
  if (channel === "email" && input.customerEmail && input.emailConsent) {
    return { channel: "email", reason: `${reason}:fallback_email` };
  }
  if (channel === "sms" && hasPhone(input.customerPhone) && input.smsConsent) {
    return { channel: "sms", reason: `${reason}:fallback_sms` };
  }
  if (channel === "whatsapp" && canUseWhatsApp(input)) {
    return { channel: "whatsapp", reason: `${reason}:fallback_whatsapp` };
  }
  if (channel === "original" && input.customerEmail && input.emailConsent) {
    return { channel: "email", reason: `${reason}:fallback_original_email` };
  }
  const original = originalChannel(input.bookingSource);
  if (original === "whatsapp" && canUseWhatsApp(input)) {
    return { channel: "whatsapp", reason: `${reason}:original_whatsapp` };
  }
  return { channel: null, reason: `${reason}:unavailable` };
}

export function renderAppointmentReminderTemplate(
  template: string,
  variables: Record<string, string>,
): string {
  return template.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_all, name: string) => variables[name] ?? "");
}

export function metaAppointmentReminderLanguageCode(language: AppointmentReminderLanguage): "en_US" | "ar" | "de" {
  if (language === "ar") return "ar";
  if (language === "de") return "de";
  return "en_US";
}

export function formatAppointmentReminderDateTime(
  startAtIso: string,
  timezone: string,
  language: AppointmentReminderLanguage,
): { appointmentDate: string; appointmentTime: string } {
  const date = new Date(startAtIso);
  const zone = isSupportedIanaTimeZone(timezone) ? timezone : "UTC";
  const locale = language === "ar" ? "ar-EG-u-nu-latn" : language === "de" ? "de-DE" : "en-GB";
  if (!Number.isFinite(date.getTime())) return { appointmentDate: "", appointmentTime: "" };
  return {
    appointmentDate: new Intl.DateTimeFormat(locale, {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date),
    appointmentTime: new Intl.DateTimeFormat(locale, {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(date),
  };
}

export function appointmentReminderBodyParameters(variables: Record<string, string>): string[] {
  return [
    variables.customer_name || "Customer",
    variables.service_name || "Appointment",
    variables.appointment_date || "",
    variables.appointment_time || "",
    variables.company_name || "ValueOR",
    variables.appointment_location || variables.company_name || "ValueOR",
    variables.booking_reference || "",
  ].map((value) => value.slice(0, 60) || "-");
}

export type ReminderFailureClass = "temporary" | "permanent";

export function classifyAppointmentReminderFailure(message: string, statusCode?: number | null): ReminderFailureClass {
  const text = message.toLowerCase();
  if (statusCode === 429 || (statusCode != null && statusCode >= 500)) return "temporary";
  if (/timeout|temporar|rate limit|econnreset|503|502|504|try again/.test(text)) return "temporary";
  return "permanent";
}

export function nextAppointmentReminderAttemptAt(input: {
  attemptNo: number;
  backoffMinutes: number;
  nowMs?: number;
}): string {
  const exponent = Math.max(0, input.attemptNo - 1);
  const delayMinutes = Math.max(1, input.backoffMinutes) * 2 ** exponent;
  return new Date((input.nowMs ?? Date.now()) + delayMinutes * 60_000).toISOString();
}

export function isWithinQuietHours(input: {
  now: Date;
  timezone: string;
  start: string | null;
  end: string | null;
}): boolean {
  if (!input.start || !input.end) return false;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: isSupportedIanaTimeZone(input.timezone) ? input.timezone : "UTC",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(input.now);
  const hour = parts.find((part) => part.type === "hour")?.value ?? "00";
  const minute = parts.find((part) => part.type === "minute")?.value ?? "00";
  const current = `${hour}:${minute}`;
  const start = input.start.slice(0, 5);
  const end = input.end.slice(0, 5);
  if (start === end) return false;
  if (start < end) return current >= start && current < end;
  return current >= start || current < end;
}
