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
  discountAmount?: string;
  discountApplied?: boolean;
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
  imageUrls?: string[];
  variants: Array<{ options: Array<{ id: string; name: string; price: number }> }>;
  modifiers: Array<{ options: Array<{ id: string; name: string; price: number }> }>;
};

export type PosMenuRef = {
  from: string;
  id: string;
  name: string;
  imageUrl?: string | null;
};

export type PosMenuRefs = {
  products: Record<string, PosMenuRef>;
  variants: Record<string, PosMenuRef>;
  modifiers: Record<string, PosMenuRef>;
};

export const emptyPosMenuRefs = (): PosMenuRefs => ({ products: {}, variants: {}, modifiers: {} });

export function readPosMenuRefs(value: unknown): PosMenuRefs {
  const refs = emptyPosMenuRefs();
  if (!value || typeof value !== "object") return refs;
  const row = value as { products?: unknown; variants?: unknown; modifiers?: unknown };
  const read = (list: unknown) => (Array.isArray(list) ? list : []).flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const item = entry as { from?: string; id?: string; name?: string; imageUrl?: string | null };
    if (!item.from || !item.id) return [];
    return [{ from: item.from, id: item.id, name: item.name ?? "", imageUrl: item.imageUrl ?? null }];
  });
  for (const item of read(row.products)) refs.products[item.from] = item;
  for (const item of read(row.variants)) refs.variants[item.from] = item;
  for (const item of read(row.modifiers)) refs.modifiers[item.from] = item;
  return refs;
}

export function remapPosSavedItems(
  items: PosSavedCartItem[],
  menu: PosLocalMenuItem[],
  refs: PosMenuRefs,
): PosSavedCartItem[] {
  const menuIds = new Set(menu.map((item) => item.id));
  return items.map((row) => {
    const mappedProduct = menuIds.has(row.productId) ? row.productId : refs.products[row.productId]?.id ?? row.productId;
    const menuItem = menu.find((item) => item.id === mappedProduct);
    const variantIds = new Set(menuItem?.variants.flatMap((group) => group.options.map((option) => option.id)) ?? []);
    const modifierIds = new Set(menuItem?.modifiers.flatMap((group) => group.options.map((option) => option.id)) ?? []);
    return {
      ...row,
      productId: mappedProduct,
      variantId: row.variantId
        ? (variantIds.has(row.variantId) ? row.variantId : refs.variants[row.variantId]?.id ?? row.variantId)
        : null,
      modifierIds: row.modifierIds.map((id) => modifierIds.has(id) ? id : refs.modifiers[id]?.id ?? id),
    };
  });
}

export function posDraftItemDisplay(
  row: PosSavedCartItem,
  menu: PosLocalMenuItem[],
  refs: PosMenuRefs,
): { name: string; size: string; extras: string[]; imageUrl: string | null } {
  const mapped = remapPosSavedItems([row], menu, refs)[0] ?? row;
  const item = menu.find((entry) => entry.id === mapped.productId);
  const size = item?.variants.flatMap((group) => group.options).find((option) => option.id === mapped.variantId)?.name
    ?? (row.variantId ? refs.variants[row.variantId]?.name ?? "" : "");
  const extraCounts = new Map<string, number>();
  for (const modifierId of mapped.modifierIds) extraCounts.set(modifierId, (extraCounts.get(modifierId) ?? 0) + 1);
  const extras = [...extraCounts.entries()].map(([modifierId, quantity]) => {
    const name = item?.modifiers.flatMap((group) => group.options).find((option) => option.id === modifierId)?.name
      ?? refs.modifiers[modifierId]?.name
      ?? modifierId;
    return quantity > 1 ? `${name} ×${quantity}` : name;
  });
  return {
    name: item?.name || refs.products[row.productId]?.name || refs.products[mapped.productId]?.name || row.productId,
    size,
    extras,
    imageUrl: item?.imageUrls?.[0] ?? refs.products[row.productId]?.imageUrl ?? null,
  };
}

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
  discountEnabled: boolean;
  discountType: "percent" | "amount";
  discountValue: number;
  discountPosEnabled: boolean;
};

export function configuredPosDiscountAmount(
  subtotal: number,
  fees: PosFeeSettings | null,
  applied: boolean,
): number {
  if (!applied || !fees?.discountEnabled || !fees.discountPosEnabled) return 0;
  const value = Number(fees.discountValue) || 0;
  if (value <= 0) return 0;
  const raw = fees.discountType === "amount"
    ? Math.round(value * 100) / 100
    : Math.round(subtotal * Math.min(value, 100)) / 100;
  return Math.min(Math.max(raw, 0), subtotal);
}

export function priceLocalPosCart(
  saved: PosSavedCartItem[],
  menu: PosLocalMenuItem[],
  discountApplied: boolean,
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
  const discount = configuredPosDiscountAmount(subtotal, fees, discountApplied);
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
