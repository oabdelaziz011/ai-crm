/** Catalog color and size options stored on the product and shown on the website. */

export type ProductVariantColor = {
  id: string;
  name: string;
  hex: string;
  imageUrl: string | null;
};

export type ProductVariantSize = {
  id: string;
  name: string;
};

export type ProductVariantCombination = {
  colorId: string;
  sizeId: string;
};

export type ProductVariants = {
  colors: ProductVariantColor[];
  sizes: ProductVariantSize[];
  /** Empty means every color is sold in every size. */
  combinations: ProductVariantCombination[];
};

const EMPTY_VARIANTS: ProductVariants = { colors: [], sizes: [], combinations: [] };
const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
const IMAGE = /^(https:\/\/[^\s]+|http:\/\/(localhost|127\.0\.0\.1)(:[0-9]+)?\/storage\/v1\/object\/public\/company-branding\/[^\s]+)$/;

function clip(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function readId(value: unknown, fallback: string): string {
  const id = clip(value, 40).toLowerCase();
  return ID.test(id) ? id : fallback;
}

export function productVariantId(name: string, fallback: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return ID.test(slug) ? slug : fallback;
}

export function emptyProductVariants(): ProductVariants {
  return { colors: [], sizes: [], combinations: [] };
}

/** Colors and sizes belong to catalog items whose type is product. */
export function catalogTypeSupportsVariants(productType: unknown): boolean {
  const type = String(productType ?? "").trim();
  return type === "" || type === "product";
}

export function productVariantsAreEmpty(variants: ProductVariants | null | undefined): boolean {
  return !variants || (variants.colors.length === 0 && variants.sizes.length === 0);
}

export function normalizeProductVariants(value: unknown): ProductVariants {
  if (!value || typeof value !== "object" || Array.isArray(value)) return emptyProductVariants();
  const raw = value as Record<string, unknown>;
  const colors: ProductVariantColor[] = [];
  const colorIds = new Set<string>();
  if (Array.isArray(raw.colors)) {
    for (const entry of raw.colors.slice(0, 12)) {
      if (!entry || typeof entry !== "object") continue;
      const row = entry as Record<string, unknown>;
      const name = clip(row.name, 40);
      if (!name) continue;
      const id = readId(row.id, productVariantId(name, `color-${colors.length + 1}`));
      if (colorIds.has(id)) continue;
      const hex = HEX.test(clip(row.hex, 7)) ? clip(row.hex, 7).toLowerCase() : "#111111";
      const imageUrl = IMAGE.test(clip(row.imageUrl, 2048)) ? clip(row.imageUrl, 2048) : null;
      colorIds.add(id);
      colors.push({ id, name, hex, imageUrl });
    }
  }

  const sizes: ProductVariantSize[] = [];
  const sizeIds = new Set<string>();
  if (Array.isArray(raw.sizes)) {
    for (const entry of raw.sizes.slice(0, 24)) {
      if (!entry || typeof entry !== "object") continue;
      const row = entry as Record<string, unknown>;
      const name = clip(row.name, 24);
      if (!name) continue;
      const id = readId(row.id, productVariantId(name, `size-${sizes.length + 1}`));
      if (sizeIds.has(id)) continue;
      sizeIds.add(id);
      sizes.push({ id, name });
    }
  }

  const combinations: ProductVariantCombination[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.combinations) && colors.length > 0 && sizes.length > 0) {
    for (const entry of raw.combinations.slice(0, 288)) {
      if (!entry || typeof entry !== "object") continue;
      const row = entry as Record<string, unknown>;
      const colorId = clip(row.colorId, 40).toLowerCase();
      const sizeId = clip(row.sizeId, 40).toLowerCase();
      if (!colorIds.has(colorId) || !sizeIds.has(sizeId)) continue;
      const key = `${colorId}:${sizeId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      combinations.push({ colorId, sizeId });
    }
  }

  if (colors.length === 0 && sizes.length === 0) return emptyProductVariants();
  return { colors, sizes, combinations };
}

export function readProductVariants(metadata: unknown): ProductVariants {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return emptyProductVariants();
  return normalizeProductVariants((metadata as Record<string, unknown>).variants);
}

export function sizesForColor(variants: ProductVariants, colorId: string | null): ProductVariantSize[] {
  if (variants.sizes.length === 0) return [];
  if (!colorId || variants.combinations.length === 0) return variants.sizes;
  const allowed = new Set(
    variants.combinations.filter((row) => row.colorId === colorId).map((row) => row.sizeId),
  );
  return variants.sizes.filter((size) => allowed.has(size.id));
}

export function productVariantSelectionReady(
  variants: ProductVariants,
  colorId: string | null,
  sizeId: string | null,
): boolean {
  if (productVariantsAreEmpty(variants)) return true;
  if (variants.colors.length > 0 && !variants.colors.some((color) => color.id === colorId)) return false;
  if (variants.sizes.length > 0) {
    return sizesForColor(variants, colorId).some((size) => size.id === sizeId);
  }
  return true;
}

export function productVariantLabel(
  variants: ProductVariants,
  colorId: string | null,
  sizeId: string | null,
): string {
  const color = variants.colors.find((item) => item.id === colorId)?.name ?? "";
  const size = variants.sizes.find((item) => item.id === sizeId)?.name ?? "";
  return [color, size].filter(Boolean).join(" / ");
}

export { EMPTY_VARIANTS };
