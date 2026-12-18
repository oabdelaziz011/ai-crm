import { addMonths, endOfMonth, format, startOfMonth, subMonths } from "date-fns";
import { isInvoicePaidStatus } from "@/lib/dashboard/home/invoice-financial-status";
import type { MonthlyPoint } from "@/lib/dashboard/executive-metrics";

/** Past + upcoming months so scheduled future appointments still chart. */
export function buildBookingsChartMonths(
  now = new Date(),
  back = 4,
  forward = 3,
): Date[] {
  return Array.from({ length: back + 1 + forward }, (_, index) => {
    const offset = index - back;
    return offset < 0 ? subMonths(now, -offset) : addMonths(now, offset);
  });
}

export function monthlyFromPayments(
  payments: Array<{ amount_cents: number | null; paid_at: string | null; created_at: string | null }>,
  months: Date[],
): MonthlyPoint[] {
  return months.map((month) => {
    const start = startOfMonth(month).toISOString();
    const end = endOfMonth(month).toISOString();
    const cents = payments.reduce((sum, p) => {
      const ts = String(p.paid_at ?? p.created_at ?? "");
      if (!ts || ts < start || ts > end) return sum;
      return sum + Number(p.amount_cents ?? 0);
    }, 0);
    return {
      month: format(month, "yyyy-MM"),
      label: format(month, "MMM"),
      value: Math.round(cents) / 100,
    };
  });
}

function timestampInMonth(ts: string, month: Date): boolean {
  if (!ts) return false;
  const start = startOfMonth(month).toISOString();
  const end = endOfMonth(month).toISOString();
  // Full ISO timestamps compare lexicographically; date-only (CRM invoice_date) uses yyyy-MM-dd.
  if (ts.includes("T") || ts.length > 10) {
    return ts >= start && ts <= end;
  }
  const day = ts.slice(0, 10);
  const startDay = format(startOfMonth(month), "yyyy-MM-dd");
  const endDay = format(endOfMonth(month), "yyyy-MM-dd");
  return day >= startDay && day <= endDay;
}

/**
 * Fallback when customer_payments is empty.
 * Supports financial rows (paid_cents / total_cents) and CRM rows (amount + invoice_date).
 */
export function monthlyFromInvoiceCollections(
  invoices: Array<{
    paid_cents?: number | null;
    total_cents?: number | null;
    /** CRM major-unit amount when cents columns are absent. */
    amount?: number | null;
    status: string | null;
    paid_at?: string | null;
    issued_at?: string | null;
    invoice_date?: string | null;
    created_at?: string | null;
  }>,
  months: Date[],
): MonthlyPoint[] {
  return months.map((month) => {
    const cents = invoices.reduce((sum, inv) => {
      const paidCents = Number(inv.paid_cents ?? 0);
      if (!isInvoicePaidStatus(inv.status) && paidCents <= 0) return sum;
      const ts = String(inv.paid_at ?? inv.issued_at ?? inv.invoice_date ?? inv.created_at ?? "");
      if (!timestampInMonth(ts, month)) return sum;
      if (paidCents > 0) return sum + paidCents;
      const totalCents = Number(inv.total_cents ?? 0);
      if (totalCents > 0) return sum + totalCents;
      const major = Number(inv.amount ?? 0);
      if (major > 0) return sum + Math.round(major * 100);
      return sum;
    }, 0);
    return {
      month: format(month, "yyyy-MM"),
      label: format(month, "MMM"),
      value: Math.round(cents) / 100,
    };
  });
}

export function seriesHasPositiveValues(points: Array<{ value: number }> | null | undefined): boolean {
  return (points ?? []).some((p) => p.value > 0);
}
