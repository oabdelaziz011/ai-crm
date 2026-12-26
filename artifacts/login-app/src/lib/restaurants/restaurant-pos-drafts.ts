import type { RestaurantCartPriceSnapshot } from "./restaurant-ordering";
import type { RestaurantOrderType, RestaurantPaymentMethod } from "./restaurant-phase7";

export type PosSavedCartItem = {
  productId: string;
  quantity: number;
  variantId: string | null;
  modifierIds: string[];
};

export type PosSavedDraft = {
  id: string;
  n: number;
  orderType: RestaurantOrderType;
  tableId: string;
  cart: { id: string; sessionKey: string; orderType: RestaurantOrderType } | null;
  preview: RestaurantCartPriceSnapshot | null;
  guestName: string;
  guestPhone: string;
  paymentMethod: RestaurantPaymentMethod;
  zoneId: string;
  address: string;
  addressGovernorate?: string;
  addressArea?: string;
  addressNotes?: string;
  deliveryApplied: boolean;
  discountAmount: string;
  taxPercent: string;
  servicePercent: string;
  customerId: string;
  items: PosSavedCartItem[];
  unsynced?: boolean;
};

export type PosLocalMenuItem = {
  id: string;
  name: string;
  basePrice: number;
  currency: string;
  variants: Array<{ options: Array<{ id: string; name: string; price: number }> }>;
  modifiers: Array<{ options: Array<{ id: string; name: string; price: number }> }>;
};

const sameIds = (left: string[], right: string[]) =>
  [...left].sort().join(",") === [...right].sort().join(",");

export function bumpLocalPosItems(
  items: PosSavedCartItem[],
  next: PosSavedCartItem,
  delta: 1 | -1,
): PosSavedCartItem[] {
  const index = items.findIndex((row) =>
    row.productId === next.productId
    && row.variantId === next.variantId
    && sameIds(row.modifierIds, next.modifierIds),
  );
  if (delta > 0) {
    if (index < 0) return [...items, { ...next, quantity: 1 }];
    return items.map((row, rowIndex) => rowIndex === index ? { ...row, quantity: Math.min(99, row.quantity + 1) } : row);
  }
  if (index < 0) return items;
  const current = items[index]!;
  if (current.quantity <= 1) return items.filter((_, rowIndex) => rowIndex !== index);
  return items.map((row, rowIndex) => rowIndex === index ? { ...row, quantity: row.quantity - 1 } : row);
}

export type PosFeeSettings = {
  currency: string;
  taxEnabled: boolean;
  taxMode: "inclusive" | "exclusive" | null;
  taxPercent: number;
  serviceEnabled: boolean;
  servicePercent: number;
};

export function priceLocalPosCart(
  saved: PosSavedCartItem[],
  menu: PosLocalMenuItem[],
  discountAmount: string,
  previous: RestaurantCartPriceSnapshot | null,
  orderType = "",
  fees: PosFeeSettings | null = null,
): RestaurantCartPriceSnapshot | null {
  if (saved.length === 0) return null;
  const lines = saved.map((row, index) => {
    const item = menu.find((entry) => entry.id === row.productId);
    const size = item?.variants.flatMap((group) => group.options).find((option) => option.id === row.variantId);
    const extras = row.modifierIds.map((id) =>
      item?.modifiers.flatMap((group) => group.options).find((option) => option.id === id),
    );
    const unit = (item?.basePrice ?? 0) + (size?.price ?? 0) + extras.reduce((sum, extra) => sum + (extra?.price ?? 0), 0);
    const counts = row.modifierIds.reduce<Record<string, number>>((current, id) => {
      current[id] = (current[id] ?? 0) + 1;
      return current;
    }, {});
    return {
      cart_item_id: `local-${index}`,
      product_id: row.productId,
      product_name: item?.name ?? row.productId,
      quantity: row.quantity,
      unit_price: unit,
      line_subtotal: Math.round(unit * row.quantity * 100) / 100,
      currency: fees?.currency || item?.currency || previous?.currency || "",
      variant_snapshot: size ? { id: size.id, name: size.name } : null,
      modifiers_snapshot: Object.entries(counts).map(([id, quantity]) => ({
        id,
        name: item?.modifiers.flatMap((group) => group.options).find((option) => option.id === id)?.name ?? id,
        quantity,
      })),
    };
  });
  const subtotal = Math.round(lines.reduce((sum, line) => sum + Number(line.line_subtotal), 0) * 100) / 100;
  const discount = Math.min(Math.max(Number(discountAmount || 0) || 0, 0), subtotal);
  const afterDiscount = Math.round((subtotal - discount) * 100) / 100;
  const serviceRate = orderType === "dine_in" && fees?.serviceEnabled
    ? Math.min(Math.max(Number(fees.servicePercent) || 0, 0), 100)
    : 0;
  const service = Math.round(afterDiscount * serviceRate) / 100;
  const taxable = Math.round((afterDiscount + service) * 100) / 100;
  const delivery = Number(previous?.delivery_fee ?? 0) || 0;
  const taxRate = fees?.taxEnabled ? Number(fees.taxPercent) || 0 : Number(previous?.tax_percent ?? 0) || 0;
  const taxMode = fees
    ? (fees.taxEnabled && taxRate > 0 ? fees.taxMode : null)
    : previous?.tax_mode ?? null;
  const tax = taxMode === "exclusive"
    ? Math.round(taxable * taxRate) / 100
    : taxMode === "inclusive" && taxRate > 0
      ? Math.round((taxable - taxable / (1 + taxRate / 100)) * 100) / 100
      : 0;
  const total = taxMode === "exclusive"
    ? Math.round((taxable + delivery + tax) * 100) / 100
    : Math.round((taxable + delivery) * 100) / 100;
  return {
    currency: lines[0]?.currency ?? previous?.currency ?? "",
    items: lines,
    subtotal,
    discount_amount: discount,
    service_percent: serviceRate,
    service_amount: service,
    delivery_fee: delivery,
    tax_mode: taxMode,
    tax_percent: taxRate,
    tax_amount: tax,
    total,
  };
}

const keyFor = (companyId: string, branchId: string) => `restaurant-pos-drafts:${companyId}:${branchId}`;
const menuKeyFor = (companyId: string, branchId: string) => `restaurant-pos-menu:${companyId}:${branchId}`;

export function readPosDrafts(companyId: string, branchId: string): PosSavedDraft[] {
  try {
    const raw = window.localStorage.getItem(keyFor(companyId, branchId));
    const parsed = raw ? JSON.parse(raw) as unknown : [];
    return Array.isArray(parsed) ? parsed.filter((row): row is PosSavedDraft => Boolean(row && typeof row === "object" && "id" in row)) : [];
  } catch {
    return [];
  }
}

export function writePosDrafts(companyId: string, branchId: string, drafts: PosSavedDraft[]) {
  window.localStorage.setItem(keyFor(companyId, branchId), JSON.stringify(drafts));
}

export function readPosMenuCache(companyId: string, branchId: string): unknown {
  try {
    const raw = window.localStorage.getItem(menuKeyFor(companyId, branchId));
    return raw ? JSON.parse(raw) as unknown : null;
  } catch {
    return null;
  }
}

export function writePosMenuCache(companyId: string, branchId: string, menu: unknown) {
  window.localStorage.setItem(menuKeyFor(companyId, branchId), JSON.stringify(menu));
}

export function isRestaurantNetworkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /failed to fetch|network|offline|load failed|timeout/i.test(message) || (typeof navigator !== "undefined" && navigator.onLine === false);
}

export async function withRestaurantPosTimeout<T>(run: Promise<T>, ms = 5000): Promise<T> {
  let timer = 0;
  try {
    return await Promise.race([
      run,
      new Promise<T>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error("network timeout")), ms);
      }),
    ]);
  } finally {
    window.clearTimeout(timer);
  }
}
