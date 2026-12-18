import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  bookingTemplateParametersResolved,
  renderWhatsAppFromRegistry,
  resolveWhatsAppNotificationLanguage,
} from "./whatsapp-template-registry.ts";

describe("whatsapp booking template registry", () => {
  it("selects confirmation, reschedule, and cancellation templates by language", () => {
    const params = {
      customerName: "Amina",
      service: "Consultation",
      companyName: "Clinic",
      date: "2026-12-20",
      time: "10:00",
      location: "Main",
      bookingReference: "BK-1",
    };
    const render = (key: string) => key;
    assert.equal(renderWhatsAppFromRegistry("appointment_created", params, "ar", render).templateId, "booking_confirmation_ar");
    assert.equal(renderWhatsAppFromRegistry("appointment_updated", params, "de", render).templateId, "booking_reschedule_de");
    assert.equal(renderWhatsAppFromRegistry("appointment_cancelled", params, "en", render).templateId, "booking_cancellation");
    assert.equal(renderWhatsAppFromRegistry("appointment_created", params, "en", render).languageCode, "en_US");
    assert.deepEqual(renderWhatsAppFromRegistry("appointment_created", params, "en", render).bodyParameters, [
      "Amina",
      "Consultation",
      "Clinic",
      "2026-12-20",
      "10:00",
      "Main",
      "BK-1",
    ]);
  });

  it("uses the customer language and falls back to the company language", () => {
    assert.equal(resolveWhatsAppNotificationLanguage({ customerLanguage: "de", companyLanguage: "ar" }), "de");
    assert.equal(resolveWhatsAppNotificationLanguage({ customerLanguage: null, companyLanguage: "ar" }), "ar");
  });

  it("rejects empty or unresolved booking placeholders", () => {
    assert.equal(bookingTemplateParametersResolved(["Amina", "Consult", "Clinic", "2026-12-20", "10:00", "Main", "BK-1"]), true);
    assert.equal(bookingTemplateParametersResolved(["Amina", "", "Clinic", "2026-12-20", "10:00", "Main", "BK-1"]), false);
    assert.equal(bookingTemplateParametersResolved(["Amina", "{{service}}", "Clinic", "2026-12-20", "10:00", "Main", "BK-1"]), false);
  });
});
