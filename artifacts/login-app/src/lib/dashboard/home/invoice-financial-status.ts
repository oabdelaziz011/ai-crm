/**
 * Canonical invoice status helpers for dashboard metrics.
 * DB statuses (mig 158+): draft | pending | issued | partially_paid | paid | cancelled | refunded
 * Legacy Title Case values may still appear on older FE rows — normalize before compare.
 */

export const INVOICE_PAID_STATUSES = ["paid"] as const;
export const INVOICE_CLOSED_STATUSES = ["paid", "cancelled", "refunded"] as const;
export const INVOICE_OPEN_STATUSES = [
  "draft",
  "pending",
  "issued",
  "partially_paid",
] as const;

/** Legacy Title Case → lowercase DB statuses. */
const LEGACY_STATUS_MAP: Record<string, string> = {
  unpaid: "issued",
  overdue: "issued",
  paid: "paid",
  issued: "issued",
  pending: "pending",
  draft: "draft",
  partially_paid: "partially_paid",
  cancelled: "cancelled",
  refunded: "refunded",
};

export function normalizeInvoiceStatus(status: string | null | undefined): string {
  const raw = String(status ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_");
  return LEGACY_STATUS_MAP[raw] ?? raw;
}

/** Collected / paid invoice (status only — prefer customer_payments for cash collected). */
export function isInvoicePaidStatus(status: string | null | undefined): boolean {
  return normalizeInvoiceStatus(status) === "paid";
}

/** Open receivable — mirrors RevenueReportService outstanding filter. */
export function isInvoiceOutstandingStatus(status: string | null | undefined): boolean {
  const normalized = normalizeInvoiceStatus(status);
  return !(INVOICE_CLOSED_STATUSES as readonly string[]).includes(normalized);
}

/**
 * "Overdue" is not a stored status after mig 158.
 * Treat open invoices with due_date in the past as overdue when due_date is provided.
 * Without due_date, returns false (do not invent overdue from status alone).
 */
export function isInvoiceOverdue(input: {
  status: string | null | undefined;
  dueDate?: string | null;
  now?: Date;
}): boolean {
  if (!isInvoiceOutstandingStatus(input.status)) return false;
  if (!input.dueDate) return false;
  const due = new Date(input.dueDate);
  if (Number.isNaN(due.getTime())) return false;
  const now = input.now ?? new Date();
  return due.getTime() < now.getTime();
}

export function invoiceOpenBalance(input: {
  totalCents?: number | null;
  paidCents?: number | null;
  amount?: number | null;
}): number {
  if (input.totalCents != null) {
    return Math.max(0, Number(input.totalCents) - Number(input.paidCents ?? 0));
  }
  return Math.max(0, Number(input.amount ?? 0));
}
