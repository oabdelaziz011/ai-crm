import { readIsoCurrency } from "../website/module-currency";

function isoSet(values: Iterable<unknown> | undefined): Set<string> {
  const codes = new Set<string>();
  for (const value of values ?? []) {
    const code = readIsoCurrency(value);
    if (code) codes.add(code);
  }
  return codes;
}

/** Unique ISO currency from the given values. Mixed or empty inputs return null. */
export function uniqueIsoCurrency(values: Iterable<unknown>): string | null {
  const codes = isoSet(values);
  if (codes.size !== 1) return null;
  return [...codes][0] ?? null;
}

/**
 * Display currency for a restaurant menu.
 * A selected or unique branch currency wins. Mixed branches use the restaurant
 * settings currency when that code is one of the branch currencies.
 * Never falls back to USD.
 */
export function resolveRestaurantMenuDisplayCurrency(input: {
  selectedBranchCurrency?: unknown;
  branchCurrencies?: Iterable<unknown>;
  settingsCurrency?: unknown;
  itemCurrencies?: Iterable<unknown>;
}): string | null {
  const selected = readIsoCurrency(input.selectedBranchCurrency);
  if (selected) return selected;

  const branchCurrency = uniqueIsoCurrency(input.branchCurrencies ?? []);
  if (branchCurrency) return branchCurrency;

  const settings = readIsoCurrency(input.settingsCurrency);
  const branches = isoSet(input.branchCurrencies);
  if (settings && (branches.size === 0 || branches.has(settings))) return settings;

  const itemCurrency = uniqueIsoCurrency(input.itemCurrencies ?? []);
  if (itemCurrency && (branches.size === 0 || branches.has(itemCurrency))) return itemCurrency;
  return null;
}

/** Keep a stored item currency when a branch already uses it. */
export function restaurantMenuItemStoredCurrency(item: {
  currency: string;
  storedCurrency?: string;
}): string {
  return (item.storedCurrency || item.currency).trim();
}

export function withRestaurantMenuDisplayCurrency<T extends { currency: string; storedCurrency?: string }>(
  item: T,
  displayCurrency: unknown,
  branchCurrencies?: Iterable<unknown>,
): T {
  const storedCurrency = restaurantMenuItemStoredCurrency(item);
  return {
    ...item,
    storedCurrency,
    currency: restaurantMenuItemDisplayCurrency(storedCurrency, displayCurrency, branchCurrencies),
  };
}

/**
 * Keep a stored item currency when it is one of the branch currencies.
 * A currency that is not used by any branch is shown in the branch/settings currency.
 */
export function restaurantMenuItemDisplayCurrency(
  itemCurrency: unknown,
  displayCurrency: unknown,
  branchCurrencies?: Iterable<unknown>,
): string {
  const item = readIsoCurrency(itemCurrency);
  const display = readIsoCurrency(displayCurrency);
  const branches = isoSet(branchCurrencies);
  if (item && branches.has(item)) return item;
  return display ?? item ?? "";
}
