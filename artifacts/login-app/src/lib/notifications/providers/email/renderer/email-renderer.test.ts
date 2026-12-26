import assert from "node:assert/strict";
import { describe, it, before } from "node:test";
import i18n from "../../../../../i18n.ts";
import { EmailRenderer } from "./email-renderer.ts";

describe("notification email renderer", () => {
  before(async () => {
    await i18n.changeLanguage("en");
  });

  it("wraps English invoice mail and hides raw invoice UUIDs", () => {
    const renderer = EmailRenderer.fromI18next(i18n);
    const rendered = renderer.renderEvent("invoice_created", {
      language: "en",
      name: "<Admin>",
      invoiceId: "2d27f7fb-c15e-4d60-84e9-1793f36f2172",
      amount: "120.00",
      currency: "EGP",
    });
    assert.equal(rendered.subject, "Your invoice is ready");
    assert.match(rendered.html, /<!DOCTYPE html>/);
    assert.match(rendered.html, /dir="ltr"/);
    assert.match(rendered.html, /VALUEOR/);
    assert.match(rendered.text, /The amount is 120.00 EGP/);
    assert.doesNotMatch(rendered.html, /2d27f7fb-c15e-4d60-84e9-1793f36f2172/);
    assert.doesNotMatch(rendered.html, /<Admin>/);
    assert.match(rendered.html, /&lt;Admin&gt;/);
  });

  it("renders Arabic payment mail in RTL without inventing a missing amount", () => {
    const renderer = EmailRenderer.fromI18next(i18n);
    const rendered = renderer.renderEvent("payment_received", {
      language: "ar",
      name: "أحمد",
    });
    assert.match(rendered.subject, /تم استلام دفعتك/);
    assert.match(rendered.html, /dir="rtl"/);
    assert.match(rendered.text, /استلمنا دفعتك/);
    assert.doesNotMatch(rendered.text, /We received your payment/);
    assert.doesNotMatch(rendered.text, /payment of $/);
    assert.doesNotMatch(rendered.html, /\{\{amount\}\}/);
  });

  it("renders a dedicated appointment reminder instead of a generic notice", () => {
    const renderer = EmailRenderer.fromI18next(i18n);
    const rendered = renderer.renderEvent("appointment_reminder", {
      language: "en",
      name: "Sam",
      startsAt: "2026-12-20T09:30:00.000Z",
    });
    assert.equal(rendered.subject, "Reminder: your upcoming appointment");
    assert.match(rendered.text, /upcoming appointment/);
    assert.match(rendered.html, /VALUEOR/);
    assert.doesNotMatch(rendered.subject, /Update from ValueOR/);
  });

  it("uses a verified invoice number when one is supplied", () => {
    const renderer = EmailRenderer.fromI18next(i18n);
    const rendered = renderer.renderEvent("invoice_created", {
      language: "en",
      invoiceId: "2d27f7fb-c15e-4d60-84e9-1793f36f2172",
      invoiceNumber: "INV-1001",
    });
    assert.equal(rendered.subject, "Invoice INV-1001 is ready");
    assert.match(rendered.text, /invoice INV-1001/);
    assert.doesNotMatch(rendered.text, /2d27f7fb-c15e-4d60-84e9-1793f36f2172/);
  });
});
