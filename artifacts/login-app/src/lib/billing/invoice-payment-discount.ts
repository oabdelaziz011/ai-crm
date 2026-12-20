export type InvoiceDiscountInput = {
  kind: "amount" | "percent";
  value: string;
};

export type InvoiceDiscountResult = {
  discountAmount: number;
  discountPercent: number | null;
  netAmount: number;
  error: "invalid" | "exceeds" | "empty" | null;
};

export function resolveInvoicePaymentDiscount(
  baseAmount: number,
  input: InvoiceDiscountInput,
): InvoiceDiscountResult {
  const base = Number(baseAmount);
  if (!Number.isFinite(base) || base <= 0) {
    return { discountAmount: 0, discountPercent: null, netAmount: base, error: "invalid" };
  }
  const raw = input.value.trim();
  if (!raw) {
    return { discountAmount: 0, discountPercent: null, netAmount: base, error: null };
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    return { discountAmount: 0, discountPercent: null, netAmount: base, error: "invalid" };
  }
  if (input.kind === "percent") {
    if (value > 100) {
      return { discountAmount: 0, discountPercent: value, netAmount: base, error: "exceeds" };
    }
    const discountAmount = Math.round(base * value) / 100;
    const netAmount = Math.round((base - discountAmount) * 100) / 100;
    if (discountAmount > base || netAmount <= 0) {
      return { discountAmount, discountPercent: value, netAmount, error: "exceeds" };
    }
    return { discountAmount, discountPercent: value, netAmount, error: null };
  }
  const discountAmount = Math.round(value * 100) / 100;
  if (discountAmount > base) {
    return { discountAmount, discountPercent: null, netAmount: base, error: "exceeds" };
  }
  const netAmount = Math.round((base - discountAmount) * 100) / 100;
  if (netAmount <= 0) {
    return { discountAmount, discountPercent: null, netAmount, error: "exceeds" };
  }
  return { discountAmount, discountPercent: null, netAmount, error: null };
}

export function readPayableNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}
