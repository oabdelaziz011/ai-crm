import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeReminderScheduledAt,
  resolveAppointmentReminderRoute,
  validateAppointmentReminderSettings,
  DEFAULT_APPOINTMENT_REMINDER_SETTINGS,
  isWithinQuietHours,
  renderAppointmentReminderTemplate,
  resolveAppointmentReminderLanguage,
  appointmentReminderTemplateForLanguage,
  classifyAppointmentReminderFailure,
  formatAppointmentReminderDateTime,
  metaAppointmentReminderLanguageCode,
  nextAppointmentReminderAttemptAt,
  appointmentReminderBodyParameters,
} from "./appointment-reminder-policy.js";

describe("appointment reminder policy", () => {
  it("does not treat a phone number as WhatsApp consent for website bookings", () => {
    const decision = resolveAppointmentReminderRoute({
      bookingSource: "public_booking",
      customerPhone: "+201000000000",
      customerEmail: "guest@example.com",
      whatsappConsent: false,
      emailConsent: true,
      smsConsent: false,
      primaryChannel: "whatsapp",
      fallbackChannel: "email",
    });
    assert.equal(decision.channel, "email");
    assert.match(decision.reason, /whatsapp_consent_missing/);
  });

  it("routes WhatsApp bookings to WhatsApp when consent and number exist", () => {
    const decision = resolveAppointmentReminderRoute({
      bookingSource: "whatsapp",
      customerPhone: "201000000000",
      customerEmail: null,
      whatsappConsent: true,
      emailConsent: false,
      smsConsent: false,
      primaryChannel: "whatsapp",
      fallbackChannel: "original",
    });
    assert.equal(decision.channel, "whatsapp");
  });

  it("does not send WhatsApp when the customer has no number", () => {
    const decision = resolveAppointmentReminderRoute({
      bookingSource: "public_booking",
      customerPhone: null,
      customerEmail: null,
      whatsappConsent: true,
      emailConsent: false,
      smsConsent: false,
      primaryChannel: "whatsapp",
      fallbackChannel: "original",
    });
    assert.equal(decision.channel, null);
  });

  it("rejects unsupported template variables and past reminder times", () => {
    const errors = validateAppointmentReminderSettings({
      ...DEFAULT_APPOINTMENT_REMINDER_SETTINGS,
      templateEn: "Hello {{secret_token}}",
    });
    assert.ok(errors.some((error) => error.includes("secret_token")));
    assert.equal(
      computeReminderScheduledAt("2020-01-01T00:00:00.000Z", { amount: 2, unit: "hours" }),
      null,
    );
  });

  it("renders English, Arabic, and German reminder templates", () => {
    const vars = {
      customer_name: "Omar",
      appointment_date: "2026-12-20",
      appointment_time: "10:30",
      company_name: "ValueOR",
      service_name: "Consultation",
      appointment_location: "Cairo",
      booking_reference: "BK-100",
    };
    assert.match(renderAppointmentReminderTemplate(DEFAULT_APPOINTMENT_REMINDER_SETTINGS.templateEn, vars), /Hello Omar/);
    assert.match(renderAppointmentReminderTemplate(DEFAULT_APPOINTMENT_REMINDER_SETTINGS.templateAr, vars), /تذكير/);
    assert.match(renderAppointmentReminderTemplate(DEFAULT_APPOINTMENT_REMINDER_SETTINGS.templateDe, vars), /Erinnerung/);
    assert.equal(validateAppointmentReminderSettings(DEFAULT_APPOINTMENT_REMINDER_SETTINGS).length, 0);
    assert.ok(
      validateAppointmentReminderSettings({
        ...DEFAULT_APPOINTMENT_REMINDER_SETTINGS,
        timezone: "+03:00",
      }).some((error) => error.includes("IANA")),
    );
  });

  it("uses the customer language before the administrator default and ignores unsupported languages", () => {
    assert.equal(resolveAppointmentReminderLanguage({ customerLanguage: "de-DE", settingsLanguage: "en" }), "de");
    assert.equal(resolveAppointmentReminderLanguage({ customerLanguage: "ar", settingsLanguage: "en" }), "ar");
    assert.equal(resolveAppointmentReminderLanguage({ customerLanguage: "en_US", settingsLanguage: "ar" }), "en");
    assert.equal(resolveAppointmentReminderLanguage({ customerLanguage: null, settingsLanguage: "de" }), "de");
    assert.equal(resolveAppointmentReminderLanguage({ customerLanguage: "fr", settingsLanguage: "ar" }), "ar");
    assert.equal(
      appointmentReminderTemplateForLanguage(DEFAULT_APPOINTMENT_REMINDER_SETTINGS, "de").whatsappTemplateName,
      "appointment_reminder_de",
    );
  });

  it("formats dates in the company timezone and keeps Arabic or German instead of English", () => {
    const formatted = formatAppointmentReminderDateTime("2026-12-20T08:30:00.000Z", "Africa/Cairo", "de");
    assert.equal(formatted.appointmentTime, "10:30");
    assert.equal(metaAppointmentReminderLanguageCode("en"), "en_US");
    assert.equal(metaAppointmentReminderLanguageCode("ar"), "ar");
    assert.equal(metaAppointmentReminderLanguageCode("de"), "de");
    assert.equal(resolveAppointmentReminderLanguage({ customerLanguage: "de", settingsLanguage: "en" }), "de");
    assert.equal(resolveAppointmentReminderLanguage({ customerLanguage: "ar", settingsLanguage: "de" }), "ar");
    const params = appointmentReminderBodyParameters({
      customer_name: "Omar",
      service_name: "Consultation",
      appointment_date: formatted.appointmentDate,
      appointment_time: formatted.appointmentTime,
      company_name: "ValueOR",
      appointment_location: "Cairo",
      booking_reference: "BK-000100",
    });
    assert.equal(params[4], "ValueOR");
    assert.equal(params[1], "Consultation");
    assert.equal(classifyAppointmentReminderFailure("rate limit", 429), "temporary");
    assert.equal(classifyAppointmentReminderFailure("template not found", 400), "permanent");
    assert.equal(
      nextAppointmentReminderAttemptAt({ attemptNo: 2, backoffMinutes: 15, nowMs: 0 }),
      new Date(30 * 60_000).toISOString(),
    );
  });

  it("applies daylight saving when formatting a reminder in Europe/Berlin", () => {
    const winter = formatAppointmentReminderDateTime("2026-01-15T10:00:00.000Z", "Europe/Berlin", "de");
    const summer = formatAppointmentReminderDateTime("2026-07-15T10:00:00.000Z", "Europe/Berlin", "de");
    assert.equal(winter.appointmentTime, "11:00");
    assert.equal(summer.appointmentTime, "12:00");
  });

  it("evaluates quiet hours in the company timezone", () => {
    const quiet = isWithinQuietHours({
      now: new Date("2026-12-16T20:30:00.000Z"),
      timezone: "Africa/Cairo",
      start: "22:00",
      end: "08:00",
    });
    assert.equal(quiet, true);
  });
});
