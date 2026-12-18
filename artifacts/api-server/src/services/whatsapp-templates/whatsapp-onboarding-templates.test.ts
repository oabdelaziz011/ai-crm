import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  REQUIRED_ONBOARDING_TEMPLATES,
  REQUIRED_REMINDER_TEMPLATES,
  WHATSAPP_MASTER_TEMPLATES,
} from "./whatsapp-master-template-library.js";
import {
  assertMasterLibraryValid,
  renderLocalTemplate,
  sanitizeRenderedMessage,
  validateLocalTemplateBody,
} from "./whatsapp-template-content.js";
import { compareListedTemplate } from "./whatsapp-onboarding-templates.js";
import {
  resolveAppointmentReminderRoute,
  SCHEDULING_BOOKING_SOURCES,
} from "@workspace/scheduling-engine";

describe("whatsapp master template library", () => {
  it("covers appointment and booking workflows in English, Arabic, and German", () => {
    const purposes = new Set(WHATSAPP_MASTER_TEMPLATES.map((row) => row.purposeKey.replace(/_(en|ar|de)$/, "")));
    assert.deepEqual(
      [...purposes].sort(),
      ["appointment_reminder", "booking_cancellation", "booking_confirmation", "booking_reschedule"],
    );
    for (const purpose of purposes) {
      for (const language of ["en_US", "ar", "de"]) {
        assert.ok(
          WHATSAPP_MASTER_TEMPLATES.some((row) => row.purposeKey.startsWith(purpose) && row.languageCode === language),
          `${purpose} ${language}`,
        );
      }
    }
    assert.equal(assertMasterLibraryValid(WHATSAPP_MASTER_TEMPLATES).length, 0);
    assert.equal(REQUIRED_REMINDER_TEMPLATES.length, 3);
    assert.equal(REQUIRED_ONBOARDING_TEMPLATES.length, 12);
    for (const name of [
      "booking_confirmation",
      "booking_confirmation_ar",
      "booking_confirmation_de",
      "booking_reschedule",
      "booking_reschedule_ar",
      "booking_reschedule_de",
      "booking_cancellation",
      "booking_cancellation_ar",
      "booking_cancellation_de",
    ]) {
      assert.ok(WHATSAPP_MASTER_TEMPLATES.some((row) => row.metaTemplateName === name), name);
    }
  });

  it("preserves the approved ValueOR Meta reminder bodies", () => {
    const english = WHATSAPP_MASTER_TEMPLATES.find((row) => row.metaTemplateName === "appointment_reminder");
    assert.equal(
      english?.metaBody,
      "Hello {{1}}, this is a reminder for {{2}} on {{3}} at {{4}} with {{5}}. Location: {{6}}. Reference {{7}}. Please arrive a few minutes early.",
    );
  });

  it("rejects tenant content that drops a required variable", () => {
    const errors = validateLocalTemplateBody("Hello {{customer_name}}.", REQUIRED_REMINDER_TEMPLATES[0]!.variableKeys);
    assert.ok(errors.some((item) => item.includes("service_name")));
  });

  it("renders Evolution content without leaking control characters", () => {
    const rendered = renderLocalTemplate(REQUIRED_REMINDER_TEMPLATES[0]!.localBody, {
      customer_name: "Amina\u0007",
      service_name: "Consultation",
      appointment_date: "2026-12-20",
      appointment_time: "10:00",
      company_name: "Clinic",
      appointment_location: "Main",
      booking_reference: "BK-1",
    });
    assert.match(rendered, /Amina/);
    assert.equal(rendered.includes("\u0007"), false);
    assert.equal(sanitizeRenderedMessage("ok\u0001").includes("\u0001"), false);
  });

  it("does not treat another WABA body as a match when the structure differs", () => {
    const master = REQUIRED_REMINDER_TEMPLATES[0]!;
    const compared = compareListedTemplate(master, {
      id: "1",
      name: master.metaTemplateName,
      language: master.languageCode,
      status: "APPROVED",
      category: "UTILITY",
      bodyText: "Different body {{1}} {{2}} {{3}} {{4}} {{5}} {{6}} {{7}}.",
    });
    assert.equal(compared.match, false);
    assert.equal(compared.reason, "structure");
  });

  it("reuses an existing approved template only when name, language, category, and body match", () => {
    const master = REQUIRED_REMINDER_TEMPLATES[0]!;
    const compared = compareListedTemplate(master, {
      id: "1",
      name: "appointment_reminder",
      language: "en_US",
      status: "APPROVED",
      category: "UTILITY",
      bodyText: master.metaBody,
    });
    assert.equal(compared.match, true);
  });
});

describe("appointment reminder booking and delivery routing", () => {
  const base = {
    customerPhone: "201000000000",
    customerEmail: "guest@example.com",
    whatsappConsent: true,
    emailConsent: true,
    smsConsent: true,
    primaryChannel: "whatsapp" as const,
    fallbackChannel: "email" as const,
  };

  for (const source of SCHEDULING_BOOKING_SOURCES) {
    it(`routes ${source} bookings through the configured WhatsApp channel when consent exists`, () => {
      const decision = resolveAppointmentReminderRoute({ ...base, bookingSource: source });
      assert.equal(decision.channel, "whatsapp");
    });
  }

  it("does not invent Instagram or Messenger booking sources", () => {
    assert.equal(SCHEDULING_BOOKING_SOURCES.includes("instagram" as never), false);
    assert.equal(SCHEDULING_BOOKING_SOURCES.includes("messenger" as never), false);
    assert.equal(SCHEDULING_BOOKING_SOURCES.includes("mobile" as never), false);
  });

  it("does not use WhatsApp when consent is missing", () => {
    const decision = resolveAppointmentReminderRoute({
      ...base,
      bookingSource: "public_booking",
      whatsappConsent: false,
    });
    assert.equal(decision.channel, "email");
    assert.match(decision.reason, /whatsapp_consent_missing/);
  });

  it("does not silently switch away from WhatsApp when fallback is not configured", () => {
    const decision = resolveAppointmentReminderRoute({
      ...base,
      bookingSource: "crm",
      whatsappConsent: false,
      fallbackChannel: null,
      emailConsent: true,
    });
    assert.equal(decision.channel, null);
  });

  it("uses email fallback only when that fallback is explicitly configured", () => {
    const decision = resolveAppointmentReminderRoute({
      ...base,
      bookingSource: "crm",
      whatsappConsent: false,
      fallbackChannel: "email",
      emailConsent: true,
    });
    assert.equal(decision.channel, "email");
  });
});
