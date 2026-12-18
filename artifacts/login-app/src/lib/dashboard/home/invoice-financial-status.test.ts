import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  invoiceOpenBalance,
  isInvoiceOutstandingStatus,
  isInvoiceOverdue,
  isInvoicePaidStatus,
  normalizeInvoiceStatus,
} from "./invoice-financial-status";

describe("invoice-financial-status", () => {
  it("normalizes legacy Title Case and Unpaid/Overdue aliases", () => {
    assert.equal(normalizeInvoiceStatus("Paid"), "paid");
    assert.equal(normalizeInvoiceStatus("Unpaid"), "issued");
    assert.equal(normalizeInvoiceStatus("Overdue"), "issued");
    assert.equal(normalizeInvoiceStatus("partially_paid"), "partially_paid");
  });

  it("treats paid as collected status and open statuses as outstanding", () => {
    assert.equal(isInvoicePaidStatus("paid"), true);
    assert.equal(isInvoicePaidStatus("Paid"), true);
    assert.equal(isInvoicePaidStatus("issued"), false);

    assert.equal(isInvoiceOutstandingStatus("issued"), true);
    assert.equal(isInvoiceOutstandingStatus("Unpaid"), true);
    assert.equal(isInvoiceOutstandingStatus("partially_paid"), true);
    assert.equal(isInvoiceOutstandingStatus("paid"), false);
    assert.equal(isInvoiceOutstandingStatus("cancelled"), false);
    assert.equal(isInvoiceOutstandingStatus("refunded"), false);
  });

  it("computes overdue only from due_date on open invoices", () => {
    const now = new Date("2026-12-18T12:00:00.000Z");
    assert.equal(
      isInvoiceOverdue({ status: "issued", dueDate: "2026-12-01T00:00:00.000Z", now }),
      true,
    );
    assert.equal(
      isInvoiceOverdue({ status: "issued", dueDate: "2026-12-31T00:00:00.000Z", now }),
      false,
    );
    assert.equal(isInvoiceOverdue({ status: "paid", dueDate: "2026-12-01T00:00:00.000Z", now }), false);
    assert.equal(isInvoiceOverdue({ status: "issued", dueDate: null, now }), false);
  });

  it("computes open balance from cents when available", () => {
    assert.equal(invoiceOpenBalance({ totalCents: 10000, paidCents: 2500 }), 7500);
    assert.equal(invoiceOpenBalance({ amount: 120 }), 120);
  });
});
