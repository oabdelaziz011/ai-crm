import { readIsoCurrency } from "./module-currency";

/** Shapes returned by the public restaurant website API. Prices are display-only copies of server fields. */

export type RestaurantWebsiteBranch = {
  id: string;
  name: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  pickupEnabled: boolean;
  deliveryEnabled: boolean;
  acceptingOrders: boolean;
  onlinePaymentEnabled?: boolean;
  currency: string | null;
  deliveryZones: RestaurantWebsiteZone[];
};

export type RestaurantWebsiteZone = {
  id: string;
  name: string;
  fee: number | null;
  coverageKind: string | null;
  coverage: unknown;
};

export type RestaurantWebsiteCategory = {
  id: string;
  name: string;
  description: string;
  sortOrder: number;
};

export type RestaurantWebsiteOption = {
  id: string;
  name: string;
  priceDelta: number | null;
  price: number | null;
};

export type RestaurantWebsiteOptionGroup = {
  id: string;
  name: string;
  required: boolean;
  minSelect: number;
  maxSelect: number;
  options: RestaurantWebsiteOption[];
};

export type RestaurantWebsiteMenuItem = {
  id: string;
  categoryId: string | null;
  name: string;
  description: string;
  price: number | null;
  originalPrice?: number | null;
  offerEnabled?: boolean;
  currency: string;
  imageUrls: string[];
  availableAtBranch: boolean | null;
  variants: RestaurantWebsiteOptionGroup[];
  modifiers: RestaurantWebsiteOptionGroup[];
};

export type RestaurantWebsiteMenu = {
  companyName: string;
  currency: string;
  branches: RestaurantWebsiteBranch[];
  categories: RestaurantWebsiteCategory[];
  items: RestaurantWebsiteMenuItem[];
};

export type RestaurantWebsiteCartItem = {
  id: string;
  productId: string;
  quantity: number;
  variantId: string | null;
  modifierIds: string[];
  specialInstructions: string | null;
};

export type RestaurantWebsiteCart = {
  id: string;
  branchId: string | null;
  currency: string | null;
  fulfillmentMethod: string | null;
  deliveryZoneId: string | null;
  items: RestaurantWebsiteCartItem[];
};

export type RestaurantWebsitePricingLine = {
  cartItemId: string | null;
  productId: string | null;
  name: string;
  quantity: number | null;
  lineSubtotal: number | null;
  currency: string | null;
};

export type RestaurantWebsitePricing = {
  currency: string | null;
  subtotal: number | null;
  deliveryFee: number | null;
  taxAmount: number | null;
  total: number | null;
  items: RestaurantWebsitePricingLine[];
};

export type RestaurantWebsiteOrderItem = {
  name: string;
  quantity: number | null;
  unitPrice: number | null;
  lineSubtotal: number | null;
  variant: string | null;
  modifiers: string[];
  specialInstructions: string | null;
};

export type RestaurantWebsiteOrder = {
  restaurantName: string | null;
  orderNumber: string | null;
  displayNumber: number | null;
  orderType: string | null;
  status: string | null;
  fulfillmentStatus: string | null;
  paymentStatus: string | null;
  paymentMethod: string | null;
  transactionRef: string | null;
  fulfillmentMethod: string | null;
  kitchenProgress: string | null;
  deliveryProgress: string | null;
  branchName: string | null;
  createdAt: string | null;
  currency: string | null;
  subtotal: number | null;
  deliveryFee: number | null;
  taxAmount: number | null;
  total: number | null;
  receiptAvailable: boolean;
  items: RestaurantWebsiteOrderItem[];
};

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function text(value: unknown, max = 300): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function money(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function count(value: unknown, fallback = 0): number {
  const parsed = money(value);
  if (parsed == null) return fallback;
  return Math.max(0, Math.trunc(parsed));
}

function flag(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function groups(value: unknown, kind: "variant" | "modifier"): RestaurantWebsiteOptionGroup[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const row = record(entry);
    const id = text(row?.id, 80);
    const name = text(row?.name, 120);
    if (!row || !id || !name) return [];
    const options = (Array.isArray(row.options) ? row.options : []).flatMap((option) => {
      const item = record(option);
      const optionId = text(item?.id, 80);
      const optionName = text(item?.name, 120);
      if (!item || !optionId || !optionName) return [];
      return [{
        id: optionId,
        name: optionName,
        priceDelta: money(item.priceDelta ?? item.price_delta),
        price: money(item.price),
      }];
    }).slice(0, 40);
    return [{
      id,
      name,
      required: kind === "variant" ? flag(row.required) : count(row.minSelect ?? row.min_select) > 0,
      minSelect: count(row.minSelect ?? row.min_select),
      maxSelect: count(row.maxSelect ?? row.max_select, kind === "variant" ? 1 : 20),
      options,
    }];
  }).slice(0, 12);
}

export function parseRestaurantWebsiteMenu(value: unknown): RestaurantWebsiteMenu | null {
  const row = record(value) ?? {};
  const branches = (Array.isArray(row.branches) ? row.branches : []).flatMap((entry) => {
    const branch = record(entry);
    const id = text(branch?.id, 80);
    const name = text(branch?.name, 160);
    if (!branch || !id || !name) return [];
    const deliveryZones = (Array.isArray(branch.deliveryZones) ? branch.deliveryZones : []).flatMap((zone) => {
      const item = record(zone);
      const zoneId = text(item?.id, 80);
      const zoneName = text(item?.name, 160);
      if (!item || !zoneId || !zoneName) return [];
      return [{
        id: zoneId,
        name: zoneName,
        fee: money(item.fee),
        coverageKind: text(item.coverageKind ?? item.coverage_kind, 20) || null,
        coverage: item.coverage ?? null,
      }];
    }).slice(0, 40);
    const latitude = Number(branch.latitude);
    const longitude = Number(branch.longitude);
    return [{
      id,
      name,
      address: text(branch.address, 300) || null,
      latitude: Number.isFinite(latitude) ? latitude : null,
      longitude: Number.isFinite(longitude) ? longitude : null,
      pickupEnabled: flag(branch.pickupEnabled),
      deliveryEnabled: flag(branch.deliveryEnabled),
      acceptingOrders: flag(branch.acceptingOrders),
      onlinePaymentEnabled: flag(branch.onlinePaymentEnabled),
      currency: readIsoCurrency(branch.currency),
      deliveryZones,
    }];
  }).slice(0, 40);
  const categories = (Array.isArray(row.categories) ? row.categories : []).flatMap((entry) => {
    const category = record(entry);
    const id = text(category?.id, 80);
    const name = text(category?.name, 160);
    if (!category || !id || !name) return [];
    return [{
      id,
      name,
      description: text(category.description, 500),
      sortOrder: count(category.sortOrder),
    }];
  }).slice(0, 80);
  const menuCurrency = readIsoCurrency(row.currency);
  if (!menuCurrency) return null;
  const items = (Array.isArray(row.items) ? row.items : []).flatMap((entry) => {
    const item = record(entry);
    const id = text(item?.id, 80);
    const name = text(item?.name, 160);
    if (!item || !id || !name) return [];
    const imageUrls = (Array.isArray(item.imageUrls) ? item.imageUrls : [])
      .flatMap((url) => {
        const image = text(url, 2048);
        return image.startsWith("https://") || image.startsWith("http://localhost") || image.startsWith("http://127.0.0.1") ? [image] : [];
      })
      .slice(0, 5);
    return [{
      id,
      categoryId: text(item.categoryId, 80) || null,
      name,
      description: text(item.description, 1000),
      price: money(item.price),
      originalPrice: item.originalPrice == null ? null : money(item.originalPrice),
      offerEnabled: item.offerEnabled === true,
      currency: readIsoCurrency(item.currency) ?? menuCurrency,
      imageUrls,
      availableAtBranch: typeof item.availableAtBranch === "boolean" ? item.availableAtBranch : null,
      variants: groups(item.variants, "variant"),
      modifiers: groups(item.modifiers, "modifier"),
    }];
  }).slice(0, 400);
  if (items.some((item) => !readIsoCurrency(item.currency))) return null;
  return {
    companyName: text(row.companyName, 160),
    currency: menuCurrency,
    branches,
    categories,
    items,
  };
}

export function parseRestaurantWebsiteCart(value: unknown): RestaurantWebsiteCart | null {
  const row = record(value);
  const id = text(row?.id, 80);
  if (!row || !id) return null;
  const items = (Array.isArray(row.items) ? row.items : []).flatMap((entry) => {
    const item = record(entry);
    const itemId = text(item?.id, 80);
    const productId = text(item?.productId ?? item?.product_id, 80);
    if (!item || !itemId || !productId) return [];
    const quantity = count(item.quantity, 1);
    return [{
      id: itemId,
      productId,
      quantity: quantity > 0 ? quantity : 1,
      variantId: text(item.variantId ?? item.variant_id, 80) || null,
      modifierIds: (Array.isArray(item.modifierIds) ? item.modifierIds : Array.isArray(item.modifier_ids) ? item.modifier_ids : [])
        .flatMap((modifier) => {
          const modifierId = text(modifier, 80);
          return modifierId ? [modifierId] : [];
        })
        .slice(0, 20),
      specialInstructions: text(item.specialInstructions ?? item.special_instructions, 500) || null,
    }];
  }).slice(0, 80);
  return {
    id,
    branchId: text(row.branchId ?? row.branch_id, 80) || null,
    currency: text(row.currency, 8) || null,
    fulfillmentMethod: text(row.fulfillmentMethod ?? row.fulfillment_method, 20) || null,
    deliveryZoneId: text(row.deliveryZoneId ?? row.delivery_zone_id, 80) || null,
    items,
  };
}

export function parseRestaurantWebsitePricing(value: unknown): RestaurantWebsitePricing | null {
  const row = record(value);
  if (!row) return null;
  const items = (Array.isArray(row.items) ? row.items : []).flatMap((entry) => {
    const item = record(entry);
    if (!item) return [];
    return [{
      cartItemId: text(item.cartItemId ?? item.cart_item_id, 80) || null,
      productId: text(item.productId ?? item.product_id, 80) || null,
      name: text(item.productName ?? item.product_name ?? item.name, 160),
      quantity: money(item.quantity),
      lineSubtotal: money(item.lineSubtotal ?? item.line_subtotal),
      currency: text(item.currency, 8) || null,
    }];
  }).slice(0, 80);
  return {
    currency: text(row.currency, 8) || null,
    subtotal: money(row.subtotal),
    deliveryFee: money(row.deliveryFee ?? row.delivery_fee),
    taxAmount: money(row.taxAmount ?? row.tax_amount),
    total: money(row.total),
    items,
  };
}

function snapshotName(value: unknown): string | null {
  const row = record(value);
  const name = text(row?.name, 160);
  return name || null;
}

export function parseRestaurantWebsiteOrder(value: unknown): RestaurantWebsiteOrder | null {
  const row = record(value);
  if (!row) return null;
  const items = (Array.isArray(row.items) ? row.items : []).flatMap((entry) => {
    const item = record(entry);
    const name = text(item?.name ?? item?.product_name, 160);
    if (!item || !name) return [];
    const modifiers = (Array.isArray(item.modifiers) ? item.modifiers : []).flatMap((modifier) => {
      const label = snapshotName(modifier) ?? text(modifier, 80);
      return label ? [label] : [];
    }).slice(0, 20);
    return [{
      name,
      quantity: money(item.quantity),
      unitPrice: money(item.unitPrice ?? item.unit_price),
      lineSubtotal: money(item.lineSubtotal ?? item.line_subtotal),
      variant: snapshotName(item.variant),
      modifiers,
      specialInstructions: text(item.specialInstructions ?? item.special_instructions, 240) || null,
    }];
  }).slice(0, 80);
  const paymentStatus = text(row.paymentStatus ?? row.payment_status, 40) || null;
  const receiptAvailable = row.receiptAvailable === true
    || paymentStatus === "paid"
    || paymentStatus === "partially_refunded"
    || paymentStatus === "refunded";
  return {
    restaurantName: text(row.restaurantName ?? row.restaurant_name, 160) || null,
    orderNumber: text(row.orderNumber ?? row.order_number, 80) || null,
    displayNumber: money(row.displayNumber ?? row.display_number),
    orderType: text(row.orderType ?? row.order_type, 20) || null,
    status: text(row.status, 40) || null,
    fulfillmentStatus: text(row.fulfillmentStatus ?? row.fulfillment_status, 40) || null,
    paymentStatus,
    paymentMethod: text(row.paymentMethod ?? row.payment_method, 20) || null,
    transactionRef: receiptAvailable ? text(row.transactionRef ?? row.transaction_ref, 120) || null : null,
    fulfillmentMethod: text(row.fulfillmentMethod ?? row.fulfillment_method, 20) || null,
    kitchenProgress: text(row.kitchenProgress ?? row.kitchen_progress, 40) || null,
    deliveryProgress: text(row.deliveryProgress ?? row.delivery_progress, 40) || null,
    branchName: text(row.branchName ?? row.branch_name, 160) || null,
    createdAt: text(row.createdAt ?? row.created_at, 40) || null,
    currency: text(row.currency, 8) || null,
    subtotal: money(row.subtotal),
    deliveryFee: money(row.deliveryFee ?? row.delivery_fee),
    taxAmount: money(row.taxAmount ?? row.tax_amount),
    total: money(row.total),
    receiptAvailable,
    items,
  };
}
