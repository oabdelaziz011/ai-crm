/** ISO currency helpers. Display only; backend settings remain authoritative. */

export function readIsoCurrency(value: unknown): string | null {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

export function sameIsoCurrency(left: unknown, right: unknown): boolean {
  const a = readIsoCurrency(left);
  const b = readIsoCurrency(right);
  return Boolean(a && b && a === b);
}

export function requireIsoCurrency(value: unknown, code = "currency_mismatch"): string {
  const currency = readIsoCurrency(value);
  if (!currency) throw new Error(code);
  return currency;
}

export function assertCurrencyMatch(actual: unknown, expected: unknown): string {
  const left = requireIsoCurrency(actual);
  const right = requireIsoCurrency(expected);
  if (left !== right) throw new Error("currency_mismatch");
  return left;
}
