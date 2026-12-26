import { isRestaurantContentLanguage, type RestaurantContentLanguage } from "./restaurant-settings.ts";

export const RESTAURANT_MENU_IMPORT = "restaurant.menu.import";

export const RESTAURANT_MENU_IMPORT_BUCKET = "entity-files";
export const RESTAURANT_MENU_IMPORT_MAX_BYTES = 10 * 1024 * 1024;
export const RESTAURANT_MENU_IMPORT_MAX_FILES = 10;
export const RESTAURANT_MENU_IMPORT_MAX_PAGES = 20;

export const RESTAURANT_MENU_IMPORT_ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
]);

const EXT_MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  pdf: "application/pdf",
};

const BLOCKED_EXTENSIONS = new Set([
  "exe", "bat", "cmd", "com", "scr", "msi", "dll", "ps1", "vbs", "js", "jar", "apk", "sh", "php",
]);

export type RestaurantMenuImportStatus =
  | "pending"
  | "uploading"
  | "processing"
  | "needs_review"
  | "importing"
  | "imported"
  | "failed"
  | "discarded";

export type RestaurantMenuImportConfidence = "high" | "low" | "missing" | "ambiguous";

export type RestaurantMenuImportOptionDraft = {
  name: string;
  price?: number | null;
  price_delta?: number | null;
  confidence: RestaurantMenuImportConfidence;
};

export type RestaurantMenuImportGroupDraft = {
  group_name: string;
  options: RestaurantMenuImportOptionDraft[];
};

export type RestaurantMenuImportItemDraft = {
  client_id: string;
  name: string;
  description: string | null;
  item_number: string | null;
  base_price: number | null;
  price_missing: boolean;
  confidence: RestaurantMenuImportConfidence;
  duplicate_of: string | null;
  confirmed: boolean;
  notes: string | null;
  image_url?: string | null;
  image_cleared?: boolean;
  variants: RestaurantMenuImportGroupDraft[];
  modifiers: RestaurantMenuImportGroupDraft[];
};

export type RestaurantMenuImportCategoryDraft = {
  client_id: string;
  name: string;
  description: string | null;
  sort_order: number;
  confirmed: boolean;
  items: RestaurantMenuImportItemDraft[];
};

export type RestaurantMenuImportReviewPayload = {
  currency: string | null;
  source_language: RestaurantContentLanguage;
  categories: RestaurantMenuImportCategoryDraft[];
};

export type RestaurantMenuImportFileValidationCode =
  | "too_many"
  | "unsupported_type"
  | "too_large"
  | "executable"
  | "empty"
  | "too_many_pages";

export type RestaurantMenuImportFileValidationResult =
  | { ok: true; files: File[]; mimeTypes: string[] }
  | { ok: false; reason: RestaurantMenuImportFileValidationCode; message: string };

export function restaurantMenuImportStoragePath(
  companyId: string,
  jobId: string,
  fileName: string,
): string {
  const safe = fileName.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120);
  const id = crypto.randomUUID();
  return `${companyId}/restaurant-menu-import/${jobId}/${id}-${safe}`;
}

function fileExtension(fileName: string): string {
  return fileName.split(".").pop()?.toLowerCase() ?? "";
}

export function resolveRestaurantMenuImportMime(file: File): string | null {
  if (BLOCKED_EXTENSIONS.has(fileExtension(file.name))) return null;
  const mime = file.type.toLowerCase();
  if (RESTAURANT_MENU_IMPORT_ALLOWED_MIME.has(mime)) return mime;
  const fromExt = EXT_MIME[fileExtension(file.name)];
  return fromExt && RESTAURANT_MENU_IMPORT_ALLOWED_MIME.has(fromExt) ? fromExt : null;
}

export function validateRestaurantMenuImportFiles(
  files: File[],
  options?: { maxFiles?: number; maxBytes?: number; existingCount?: number },
): RestaurantMenuImportFileValidationResult {
  const maxFiles = options?.maxFiles ?? RESTAURANT_MENU_IMPORT_MAX_FILES;
  const maxBytes = options?.maxBytes ?? RESTAURANT_MENU_IMPORT_MAX_BYTES;
  const existing = options?.existingCount ?? 0;
  if (existing + files.length > maxFiles) {
    return { ok: false, reason: "too_many", message: "too_many_files" };
  }
  const mimeTypes: string[] = [];
  for (const file of files) {
    if (!file.size) return { ok: false, reason: "empty", message: "empty_file" };
    if (BLOCKED_EXTENSIONS.has(fileExtension(file.name))) {
      return { ok: false, reason: "executable", message: "executable_file" };
    }
    const mime = resolveRestaurantMenuImportMime(file);
    if (!mime) return { ok: false, reason: "unsupported_type", message: "unsupported_type" };
    if (file.size > maxBytes) return { ok: false, reason: "too_large", message: "too_large" };
    mimeTypes.push(mime);
  }
  return { ok: true, files, mimeTypes };
}

export function normalizeArabicIndicDigits(value: string): string {
  return value
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
}

/** Parse a price from AI/OCR text without inventing a value. */
export function parseExtractedMenuPrice(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw >= 0 ? Math.round(raw * 100) / 100 : null;
  }
  if (typeof raw !== "string") return null;
  const text = normalizeArabicIndicDigits(raw).replace(/,/g, ".").trim();
  const match = text.match(/-?\d+(?:\.\d{1,2})?/);
  if (!match) return null;
  const amount = Number(match[0]);
  if (!Number.isFinite(amount) || amount < 0) return null;
  return Math.round(amount * 100) / 100;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readConfidence(value: unknown): RestaurantMenuImportConfidence {
  return value === "high" || value === "low" || value === "missing" || value === "ambiguous"
    ? value
    : "ambiguous";
}

function newClientId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

function normalizeOption(raw: unknown, kind: "variant" | "modifier"): RestaurantMenuImportOptionDraft | null {
  const row = asRecord(raw);
  if (!row) return null;
  const name = typeof row.name === "string" ? row.name.trim() : "";
  if (!name) return null;
  const price = parseExtractedMenuPrice(row.price ?? row.price_delta);
  const confidence = price == null
    ? (row.price == null && row.price_delta == null ? readConfidence(row.confidence) : "missing")
    : readConfidence(row.confidence === "missing" ? "low" : row.confidence);
  if (kind === "variant") {
    return { name, price_delta: price, confidence };
  }
  return { name, price, confidence };
}

function normalizeGroup(raw: unknown, kind: "variant" | "modifier"): RestaurantMenuImportGroupDraft | null {
  const row = asRecord(raw);
  if (!row) return null;
  const groupName = typeof row.group_name === "string"
    ? row.group_name.trim()
    : typeof row.name === "string"
      ? row.name.trim()
      : "";
  if (!groupName) return null;
  const options = Array.isArray(row.options)
    ? row.options.map((option) => normalizeOption(option, kind)).filter((option): option is RestaurantMenuImportOptionDraft => Boolean(option))
    : [];
  return { group_name: groupName, options };
}

function normalizeItem(raw: unknown, index: number): RestaurantMenuImportItemDraft | null {
  const row = asRecord(raw);
  if (!row) return null;
  const name = typeof row.name === "string" ? row.name.trim() : "";
  if (!name) return null;
  const basePrice = parseExtractedMenuPrice(row.base_price ?? row.price);
  const priceMissing = basePrice == null;
  let confidence = readConfidence(row.confidence);
  if (priceMissing && confidence === "high") confidence = "missing";
  if (typeof row.ambiguous === "boolean" && row.ambiguous) confidence = "ambiguous";
  return {
    client_id: typeof row.client_id === "string" && row.client_id.trim()
      ? row.client_id.trim()
      : newClientId(`item${index}`),
    name,
    description: typeof row.description === "string" ? row.description.trim() || null : null,
    item_number: typeof row.item_number === "string" ? row.item_number.trim() || null : null,
    base_price: basePrice,
    price_missing: priceMissing,
    confidence,
    duplicate_of: typeof row.duplicate_of === "string" ? row.duplicate_of : null,
    confirmed: false,
    notes: typeof row.notes === "string" ? row.notes.trim() || null : null,
    variants: Array.isArray(row.variants)
      ? row.variants.map((group) => normalizeGroup(group, "variant")).filter((group): group is RestaurantMenuImportGroupDraft => Boolean(group))
      : [],
    modifiers: Array.isArray(row.modifiers)
      ? row.modifiers.map((group) => normalizeGroup(group, "modifier")).filter((group): group is RestaurantMenuImportGroupDraft => Boolean(group))
      : [],
  };
}

/**
 * Validates and normalizes provider JSON into a review payload.
 * Does not invent missing prices or names. Marks unclear fields for review.
 */
export function normalizeRestaurantMenuImportExtraction(
  raw: unknown,
  options?: { defaultLanguage?: RestaurantContentLanguage | null },
): RestaurantMenuImportReviewPayload {
  const root = asRecord(raw) ?? {};
  const menu = asRecord(root.menu) ?? root;
  const languageRaw = menu.source_language ?? root.source_language ?? options?.defaultLanguage ?? "en";
  const sourceLanguage = typeof languageRaw === "string" && isRestaurantContentLanguage(languageRaw)
    ? languageRaw
    : "en";
  const currencyRaw = menu.currency ?? root.currency;
  const currency = typeof currencyRaw === "string" && /^[A-Za-z]{3}$/.test(currencyRaw.trim())
    ? currencyRaw.trim().toUpperCase()
    : null;

  const categoriesRaw = Array.isArray(menu.categories)
    ? menu.categories
    : Array.isArray(root.categories)
      ? root.categories
      : [];

  const categories: RestaurantMenuImportCategoryDraft[] = [];
  categoriesRaw.forEach((categoryRaw, categoryIndex) => {
    const category = asRecord(categoryRaw);
    if (!category) return;
    const name = typeof category.name === "string" ? category.name.trim() : "";
    if (!name) return;
    const items = Array.isArray(category.items)
      ? category.items
        .map((item, itemIndex) => normalizeItem(item, categoryIndex * 1000 + itemIndex))
        .filter((item): item is RestaurantMenuImportItemDraft => Boolean(item))
      : [];
    categories.push({
      client_id: typeof category.client_id === "string" && category.client_id.trim()
        ? category.client_id.trim()
        : newClientId(`cat${categoryIndex}`),
      name,
      description: typeof category.description === "string" ? category.description.trim() || null : null,
      sort_order: typeof category.sort_order === "number" ? category.sort_order : categoryIndex,
      confirmed: false,
      items,
    });
  });

  return markRestaurantMenuImportDuplicates({
    currency,
    source_language: sourceLanguage,
    categories,
  });
}

/** Flags exact name+price duplicates within the same extraction. Does not auto-remove. */
export function markRestaurantMenuImportDuplicates(
  payload: RestaurantMenuImportReviewPayload,
): RestaurantMenuImportReviewPayload {
  const seen = new Map<string, string>();
  const categories = payload.categories.map((category) => ({
    ...category,
    items: category.items.map((item) => {
      const key = `${item.name.trim().toLowerCase()}|${item.base_price ?? "missing"}`;
      const prior = seen.get(key);
      if (prior) {
        return {
          ...item,
          duplicate_of: prior,
          confidence: item.confidence === "high" ? "ambiguous" : item.confidence,
        };
      }
      seen.set(key, item.client_id);
      return { ...item, duplicate_of: item.duplicate_of };
    }),
  }));
  return { ...payload, categories };
}

export function countRestaurantMenuImportReviewStats(payload: RestaurantMenuImportReviewPayload) {
  let items = 0;
  let confirmed = 0;
  let lowConfidence = 0;
  let missingPrice = 0;
  let duplicates = 0;
  for (const category of payload.categories) {
    for (const item of category.items) {
      items += 1;
      if (item.confirmed) confirmed += 1;
      if (item.confidence === "low" || item.confidence === "ambiguous") lowConfidence += 1;
      if (item.price_missing || item.confidence === "missing") missingPrice += 1;
      if (item.duplicate_of) duplicates += 1;
    }
  }
  return { items, confirmed, lowConfidence, missingPrice, duplicates, categories: payload.categories.length };
}

const IMPORT_ERROR_KEYS: ReadonlyArray<readonly [string, string]> = [
  ["too_many_raster_pages", "tooManyRasterPages"],
  ["pdf_unreadable", "pdfUnreadable"],
  ["feature_not_entitled", "featureNotEntitled"],
  ["module_disabled", "moduleDisabled"],
  ["restaurant_menu_forbidden", "forbidden"],
  ["import_forbidden", "forbidden"],
  ["unsupported_type", "unsupportedType"],
  ["too_large", "tooLarge"],
  ["too_many_files", "tooManyFiles"],
  ["too_many_pages", "tooManyPages"],
  ["provider_unavailable", "providerUnavailable"],
  ["provider_timeout", "providerTimeout"],
  ["invalid_ai_response", "invalidAiResponse"],
  ["import_already_confirmed", "alreadyConfirmed"],
  ["invalid_name", "invalidName"],
  ["invalid_price", "invalidPrice"],
  ["empty_file", "emptyFile"],
  ["executable_file", "executable"],
  ["file_unreadable", "fileUnreadable"],
  ["no_files", "noFiles"],
  ["_forbidden", "forbidden"],
];

export function restaurantMenuImportErrorKey(message: string): string | null {
  const match = IMPORT_ERROR_KEYS.find(([code]) => includesErrorCode(message, code));
  return match ? `restaurantMenu.import.errors.${match[1]}` : null;
}

/** Match a code without treating too_many_pages as a prefix of too_many_raster_pages. */
function includesErrorCode(message: string, code: string): boolean {
  let from = 0;
  while (from < message.length) {
    const index = message.indexOf(code, from);
    if (index < 0) return false;
    const after = message[index + code.length] ?? "";
    if (after !== "_") return true;
    from = index + code.length;
  }
  return false;
}
