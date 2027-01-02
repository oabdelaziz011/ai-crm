import { isRestaurantContentLanguage, type RestaurantContentLanguage } from "./restaurant-settings.ts";

export const RESTAURANT_MENU_VIEW = "restaurant.menu.view";
export const RESTAURANT_MENU_EDIT = "restaurant.menu.edit";
export const RESTAURANT_MENU_PUBLISH = "restaurant.menu.publish";
export const RESTAURANT_MENU_PRODUCT_TYPE = "restaurant_menu";

export type RestaurantMenuVersionRow = {
  id: string;
  version_number: number;
  status: "draft" | "review" | "published" | "archived";
  published_at: string | null;
};

export type RestaurantMenuCategoryRow = {
  id: string;
  name: string;
  description: string | null;
  sort_order: number;
  is_active: boolean;
};

export type RestaurantItemProfileRow = {
  product_id: string;
  sort_order: number;
  is_published: boolean;
  source_language: RestaurantContentLanguage;
};

/** Numeric columns arrive as strings from the first-party data API. */
export type RestaurantMenuProductRow = {
  id: string;
  category_id: string | null;
  name: string;
  description: string | null;
  base_price: number | string;
  offer_enabled?: boolean | null;
  offerEnabled?: boolean | null;
  offer_original_price?: number | string | null;
  offerOriginalPrice?: number | string | null;
  offer_price?: number | string | null;
  offerPrice?: number | string | null;
  currency: string;
  image_urls: string[] | null;
  metadata?: { restaurant_menu_image?: string | null } | null;
};

export type RestaurantMenuItem = {
  id: string;
  categoryId: string | null;
  name: string;
  description: string;
  basePrice: number;
  offerEnabled: boolean;
  offerOriginalPrice: number | null;
  offerPrice: number | null;
  currency: string;
  storedCurrency?: string;
  imageUrls: string[];
  imageCleared?: boolean;
  sortOrder: number;
  isPublished: boolean;
  sourceLanguage: RestaurantContentLanguage;
};

export type RestaurantOptionGroup = {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  options: Array<{ id: string; name: string; price: number; isAvailable: boolean; imageUrl?: string | null }>;
};

export type RestaurantBranchItemOverrideRow = {
  branch_id: string;
  price_override: number | string | null;
  is_available: boolean;
  is_listed: boolean;
};

export type RestaurantTranslationField = "name" | "description";

export type RestaurantTranslationRow = {
  field_name: string;
  language: string;
  value: string;
};

export type RestaurantTranslationsMap = Partial<Record<RestaurantContentLanguage, string | null>>;

/**
 * Same order as internal.restaurant_resolve_text: requested language, then the
 * default language, then the original. Returns null when none of them has text.
 */
export function resolveRestaurantContentText(
  requested: string | null | undefined,
  defaultLang: string | null | undefined,
  original: string | null | undefined,
  translationsMap: RestaurantTranslationsMap,
): string | null {
  for (const language of [requested, defaultLang]) {
    if (!isRestaurantContentLanguage(language)) continue;
    const value = translationsMap[language]?.trim();
    if (value) return value;
  }
  return original?.trim() || null;
}

export function restaurantTranslationsFor(
  rows: readonly RestaurantTranslationRow[],
  field: RestaurantTranslationField,
): RestaurantTranslationsMap {
  const map: RestaurantTranslationsMap = {};
  for (const row of rows) {
    if (row.field_name === field && isRestaurantContentLanguage(row.language)) map[row.language] = row.value;
  }
  return map;
}

/** The first-party RPC endpoint returns a bare object when a table function yields one row. */
export function restaurantRpcRows<T>(data: unknown): T[] {
  if (data == null) return [];
  return (Array.isArray(data) ? data : [data]) as T[];
}

/** Returns null for blank or invalid input so callers never save a guessed price. */
export function parseRestaurantPrice(value: string, options: { allowNegative?: boolean } = {}): number | null {
  const text = value
    .trim()
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
  if (!/^-?\d+(\.\d{1,2})?$/.test(text)) return null;
  const amount = Number(text);
  if (amount < 0 && !options.allowNegative) return null;
  return amount;
}

export function mergeRestaurantMenuItems(
  profiles: readonly RestaurantItemProfileRow[],
  products: readonly RestaurantMenuProductRow[],
): RestaurantMenuItem[] {
  const byId = new Map(products.map((product) => [product.id, product]));
  return profiles.flatMap((profile) => {
    const product = byId.get(profile.product_id);
    if (!product) return [];
    return [{
      id: product.id,
      categoryId: product.category_id,
      name: product.name,
      description: product.description ?? "",
      basePrice: Number(product.base_price),
      offerEnabled: product.offer_enabled === true || product.offerEnabled === true,
      offerOriginalPrice: product.offer_original_price == null && product.offerOriginalPrice == null
        ? null
        : Number(product.offer_original_price ?? product.offerOriginalPrice),
      offerPrice: product.offer_price == null && product.offerPrice == null
        ? null
        : Number(product.offer_price ?? product.offerPrice),
      currency: product.currency,
      storedCurrency: product.currency,
      imageUrls: product.image_urls ?? [],
      imageCleared: product.metadata?.restaurant_menu_image === "cleared",
      sortOrder: profile.sort_order,
      isPublished: profile.is_published,
      sourceLanguage: profile.source_language,
    }];
  });
}

const ERROR_KEYS: ReadonlyArray<readonly [string, string]> = [
  ["feature_not_entitled", "featureNotEntitled"],
  ["module_disabled", "moduleDisabled"],
  ["product_permission_denied", "productPermission"],
  ["default_content_language_required", "defaultLanguage"],
  ["default_language_name_required", "missingTranslation"],
  ["invalid_name", "invalidName"],
  ["duplicate_category", "duplicateCategory"],
  ["duplicate_item", "duplicateItem"],
  ["invalid_price", "invalidPrice"],
  ["invalid_currency", "invalidCurrency"],
  ["currency_mismatch", "currencyMismatch"],
  ["invalid_select_range", "invalidRange"],
  ["invalid_value", "invalidValue"],
  ["item_still_published", "stillPublished"],
  ["_forbidden", "forbidden"],
];

/** Translation key for a known menu RPC error, or null when the raw message should be shown. */
export function restaurantMenuErrorKey(message: string): string | null {
  const match = ERROR_KEYS.find(([code]) => message.includes(code));
  return match ? `restaurantMenu.errors.${match[1]}` : null;
}
