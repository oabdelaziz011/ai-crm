import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { maskPhoneNumber } from "./appointment-reminder-test-send.js";
import { extractWhatsAppDeliveryStatuses } from "./appointment-reminder-delivery-webhook.js";
import {
  computeReminderScheduledAt,
  appointmentReminderBodyParameters,
  formatAppointmentReminderDateTime,
  metaAppointmentReminderLanguageCode,
} from "@workspace/scheduling-engine";

describe("appointment reminder controlled test-send", () => {
  it("masks test recipients and never exposes full numbers in helpers", () => {
    assert.equal(maskPhoneNumber("+201012345678"), "+20******678");
    assert.match(maskPhoneNumber("+4915123456789"), /^\+49\*+\d{3}$/);
  });

  it("builds non-empty Meta body parameters for Arabic, English, and German test data", () => {
    for (const language of ["en", "ar", "de"] as const) {
      const when = formatAppointmentReminderDateTime(
        "2026-12-20T10:00:00.000Z",
        "Africa/Cairo",
        language,
      );
      const params = appointmentReminderBodyParameters({
        customer_name: language === "ar" ? "مستلم اختبار" : "ValueOR Test Recipient",
        service_name: "Consultation",
        appointment_date: when.appointmentDate,
        appointment_time: when.appointmentTime,
        company_name: "ValueOR",
        appointment_location: "Cairo",
        booking_reference: "TEST-12345678",
      });
      assert.equal(params.length, 7);
      assert.equal(params.every((value) => value.trim().length > 0 && value !== "-"), true);
      assert.equal(metaAppointmentReminderLanguageCode(language), language === "en" ? "en_US" : language);
    }
  });

  it("schedules 60-minute and 15-minute reminders in the future only", () => {
    const start = "2026-12-20T12:00:00.000Z";
    const now = Date.parse("2026-12-20T10:00:00.000Z");
    assert.equal(
      computeReminderScheduledAt(start, { amount: 60, unit: "minutes" }, now),
      "2026-12-20T11:00:00.000Z",
    );
    assert.equal(
      computeReminderScheduledAt(start, { amount: 15, unit: "minutes" }, now),
      "2026-12-20T11:45:00.000Z",
    );
    assert.equal(
      computeReminderScheduledAt(start, { amount: 60, unit: "minutes" }, Date.parse("2026-12-20T11:30:00.000Z")),
      null,
    );
  });

  it("extracts Meta delivery statuses without requiring secrets", () => {
    const statuses = extractWhatsAppDeliveryStatuses({
      entry: [
        {
          changes: [
            {
              value: {
                statuses: [
                  { id: "wamid.test-1", status: "delivered" },
                  { id: "wamid.test-2", status: "failed", errors: [{ message: "undeliverable" }] },
                ],
              },
            },
          ],
        },
      ],
    });
    assert.equal(statuses.length, 2);
    assert.equal(statuses[0]?.status, "delivered");
    assert.equal(statuses[1]?.errorMessage, "undeliverable");
  });

  it("exposes a dedicated test-send route that does not require production allow-send", () => {
    const route = readFileSync(new URL("../routes/appointment-reminders.ts", import.meta.url), "utf8");
    const service = readFileSync(new URL("./appointment-reminder-test-send.ts", import.meta.url), "utf8");
    assert.match(route, /test-send/);
    assert.match(service, /Production reminders remain disabled/i);
    assert.match(service, /test_recipient_customer/);
    assert.match(service, /FEATURE_NOT_ENTITLED/);
    assert.match(service, /whatsapp_channel/);
    const worker = readFileSync(new URL("./appointment-reminder-worker.ts", import.meta.url), "utf8");
    const entitlement = worker.indexOf('isCompanyFeatureEnabled(companyId, "whatsapp_channel")');
    const send = worker.indexOf("await resolveCompanyWhatsAppConnection");
    assert.ok(entitlement > 0 && send > entitlement);
    assert.doesNotMatch(service, /VALUEOR_COMPANY_ID/);
    assert.doesNotMatch(service, /test_send_company_forbidden/);
    assert.doesNotMatch(service, /APPOINTMENT_REMINDER_ALLOW_SEND\s*=\s*true/);
  });
});
