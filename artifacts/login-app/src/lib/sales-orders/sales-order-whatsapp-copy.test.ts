import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildBookingCompleteCustomerMessageLocalized,
  buildCustomerOrderStatusMessageLocalized,
  buildDeliveryWorkerDispatchMessageLocalized,
  formatEtaRangeLocalized,
  normalizeSalesOrderMessageLang,
} from "./sales-order-whatsapp-copy.js";
import {
  addBusinessDaysExcludingHolidays,
  computeEtaCalendarWindow,
} from "./sales-order-eta.js";

describe("sales-order-whatsapp-copy", () => {
  it("normalizes language codes", () => {
    assert.equal(normalizeSalesOrderMessageLang("ar-EG"), "ar");
    assert.equal(normalizeSalesOrderMessageLang("de_DE"), "de");
    assert.equal(normalizeSalesOrderMessageLang("en-US"), "en");
  });

  it("builds one-field-per-line customer status in ar/en/de", () => {
    const ar = buildCustomerOrderStatusMessageLocalized({
      orderNumber: "SO-1",
      status: "processing",
      customerName: "أحمد",
      language: "ar",
    });
    assert.match(ar, /\n/);
    assert.match(ar, /تم الاستلام وجاري التجهيز/);

    const en = buildCustomerOrderStatusMessageLocalized({
      orderNumber: "SO-1",
      status: "out_for_delivery",
      customerName: "Omar",
      language: "en",
    });
    assert.match(en, /Handed to delivery/);

    const de = buildCustomerOrderStatusMessageLocalized({
      orderNumber: "SO-1",
      status: "pending_approval",
      customerName: "Omar",
      language: "de",
    });
    assert.match(de, /Wartet auf Freigabe/);
  });

  it("builds delivery dispatch with separate address lines", () => {
    const msg = buildDeliveryWorkerDispatchMessageLocalized({
      orderNumber: "SO-9",
      workerName: "Ali",
      customerName: "Sara",
      customerPhone: "+201000",
      addressLines: ["Cairo · Nasr City", "Street 10"],
      totalAmount: 100,
      currency: "EGP",
      language: "en",
    });
    assert.match(msg, /New delivery assignment/);
    assert.match(msg, /Street 10/);
    assert.equal(msg.split("\n").length > 5, true);
  });

  it("builds booking confirmation with ETA", () => {
    const msg = buildBookingCompleteCustomerMessageLocalized({
      orderNumber: "SO-2",
      customerName: "Omar",
      itemsSummary: "Widget ×2",
      totalAmount: 200,
      currency: "EGP",
      etaText: "2–3 business day(s)",
      language: "en",
    });
    assert.match(msg, /Order confirmation/);
    assert.match(msg, /Widget ×2/);
    assert.match(msg, /excluding official holidays/i);
  });
});

describe("sales-order-eta", () => {
  it("skips weekends and holidays for business days", () => {
    // 2026-12-01 is Tuesday
    const end = addBusinessDaysExcludingHolidays({
      startYmd: "2026-12-01",
      businessDays: 3,
      holidayYmds: ["2026-12-03"], // Thursday holiday
    });
    // Tue+1=Wed, skip Thu holiday, Fri, => 2026-12-05 Saturday? 
    // Wed (1), Fri (2), Mon Dec7 (3) — Dec5 Sat skip, Dec6 Sun skip
    assert.equal(end, "2026-12-07");
  });

  it("returns calendar window for day ETAs", () => {
    const win = computeEtaCalendarWindow({
      etaMin: 1,
      etaMax: 1,
      etaUnit: "days",
      from: new Date("2026-12-01T12:00:00Z"),
      holidayYmds: [],
    });
    assert.equal(win.minYmd, "2026-12-02");
    assert.ok(formatEtaRangeLocalized({
      etaMin: 1,
      etaMax: 2,
      etaUnit: "days",
      language: "ar",
      calendarHint: win.etaTextHint,
    }).includes("يوم"));
  });
});
