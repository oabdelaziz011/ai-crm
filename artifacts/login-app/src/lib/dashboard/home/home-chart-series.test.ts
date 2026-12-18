import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildBookingsChartMonths,
  monthlyFromInvoiceCollections,
  monthlyFromPayments,
  seriesHasPositiveValues,
} from "@/lib/dashboard/home/home-chart-series";

const months = [
  new Date(2025, 9, 15), // Oct
  new Date(2025, 10, 15), // Nov
  new Date(2025, 11, 15), // Dec
];

describe("home-chart-series", () => {
  it("monthlyFromPayments buckets completed cash by paid_at", () => {
    const series = monthlyFromPayments(
      [
        { amount_cents: 10_000, paid_at: "2025-11-10T12:00:00.000Z", created_at: null },
        { amount_cents: 5_000, paid_at: null, created_at: "2025-12-01T08:00:00.000Z" },
      ],
      months,
    );
    assert.equal(series[0]?.value, 0);
    assert.equal(series[1]?.value, 100);
    assert.equal(series[2]?.value, 50);
    assert.equal(seriesHasPositiveValues(series), true);
  });

  it("monthlyFromInvoiceCollections falls back when payments are empty", () => {
    const series = monthlyFromInvoiceCollections(
      [
        {
          status: "paid",
          paid_cents: 25_000,
          total_cents: 25_000,
          paid_at: "2025-11-20T10:00:00.000Z",
          issued_at: null,
          created_at: "2025-11-01T00:00:00.000Z",
        },
        {
          status: "issued",
          paid_cents: 0,
          total_cents: 9_000,
          paid_at: null,
          issued_at: "2025-12-05T00:00:00.000Z",
          created_at: "2025-12-05T00:00:00.000Z",
        },
      ],
      months,
    );
    assert.equal(series[1]?.value, 250);
    assert.equal(series[2]?.value, 0);
  });

  it("monthlyFromInvoiceCollections supports CRM amount + invoice_date rows", () => {
    const series = monthlyFromInvoiceCollections(
      [
        {
          status: "Paid",
          amount: 1200,
          invoice_date: "2025-11-08",
          created_at: "2025-11-08T00:00:00.000Z",
        },
      ],
      months,
    );
    assert.equal(series[1]?.value, 1200);
    assert.equal(seriesHasPositiveValues(series), true);
  });

  it("buildBookingsChartMonths includes upcoming months for scheduled bookings", () => {
    const now = new Date(2025, 11, 15); // Dec 2025
    const series = buildBookingsChartMonths(now, 2, 2);
    assert.equal(series.length, 5);
    assert.equal(formatMonth(series[0]!), "2025-10");
    assert.equal(formatMonth(series[2]!), "2025-12");
    assert.equal(formatMonth(series[4]!), "2026-02");
  });
});

function formatMonth(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}
