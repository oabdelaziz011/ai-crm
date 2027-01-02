/**
 * `unspecified` is display-only: customer-facing replies must not mention tax.
 * Price math is identical to `inclusive` (the entered price is the customer total).
 */
export const PRODUCT_PRICE_TAX_MODES = ["inclusive", "exclusive", "unspecified"] as const;
export type ProductPriceTaxMode = (typeof PRODUCT_PRICE_TAX_MODES)[number];

export type ProductTaxBreakdown = {
  mode: ProductPriceTaxMode;
  taxPercent: number;
  entered: number;
  net: number;
  taxAmount: number;
  gross: number;
};

export function roundCatalogMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

export function normalizePriceTaxMode(value: unknown): ProductPriceTaxMode {
  if (value === "exclusive" || value === "unspecified") return value;
  return "inclusive";
}

export function normalizeTaxPercent(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(100, Math.max(0, Math.round(parsed * 1000) / 1000));
}

export function parseTaxPercentInput(value: unknown): number | null {
  if (value == null || value === "") return 0;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) return null;
  return Math.round(parsed * 1000) / 1000;
}

/** Staff-entered price plus tax mode/percent → net, VAT, and the customer total. */
export function computeProductTaxBreakdown(input: {
  enteredPrice: number;
  taxMode?: unknown;
  taxPercent?: unknown;
}): ProductTaxBreakdown {
  const entered = roundCatalogMoney(Math.max(0, Number.isFinite(input.enteredPrice) ? input.enteredPrice : 0));
  const mode = normalizePriceTaxMode(input.taxMode);
  const taxPercent = normalizeTaxPercent(input.taxPercent);
  const rate = taxPercent / 100;
  if (rate <= 0) {
    return { mode, taxPercent: 0, entered, net: entered, taxAmount: 0, gross: entered };
  }
  if (mode === "exclusive") {
    const net = entered;
    const taxAmount = roundCatalogMoney(net * rate);
    const gross = roundCatalogMoney(net + taxAmount);
    return { mode, taxPercent, entered, net, taxAmount, gross };
  }
  const gross = entered;
  const net = roundCatalogMoney(gross / (1 + rate));
  const taxAmount = roundCatalogMoney(gross - net);
  return { mode, taxPercent, entered, net, taxAmount, gross };
}

export type CatalogOfferFields = {
  basePrice: number;
  offerEnabled?: boolean | null;
  offerOriginalPrice?: number | null;
  offerPrice?: number | null;
};

export function catalogOfferActive(product: CatalogOfferFields): boolean {
  const original = product.offerOriginalPrice;
  const offer = product.offerPrice;
  return product.offerEnabled === true
    && original != null
    && offer != null
    && Number.isFinite(original)
    && Number.isFinite(offer)
    && offer < original;
}

export function catalogOfferDiscountPercent(product: CatalogOfferFields): number | null {
  if (!catalogOfferActive(product) || !product.offerOriginalPrice) return null;
  return roundCatalogMoney(((product.offerOriginalPrice - (product.offerPrice ?? 0)) / product.offerOriginalPrice) * 100);
}

/** Selling base before tax. Branch overrides keep their own amount, scaled by the same offer ratio. */
export function catalogOfferSellingPrice(regularPrice: number, product: CatalogOfferFields): number {
  const regular = roundCatalogMoney(regularPrice);
  if (!catalogOfferActive(product)) return regular;
  if (regular === roundCatalogMoney(product.basePrice)) return roundCatalogMoney(product.offerPrice ?? regular);
  const original = product.offerOriginalPrice ?? 0;
  if (original <= 0) return roundCatalogMoney(product.offerPrice ?? regular);
  return roundCatalogMoney(regular * ((product.offerPrice ?? regular) / original));
}

export function catalogOfferOriginalPrice(regularPrice: number, product: CatalogOfferFields): number | null {
  if (!catalogOfferActive(product)) return null;
  const regular = roundCatalogMoney(regularPrice);
  if (regular === roundCatalogMoney(product.basePrice)) return roundCatalogMoney(product.offerOriginalPrice ?? regular);
  return regular;
}

/** What the customer pays. Subscription amount wins when both are set and no offer is active. */
export function catalogCustomerUnitPrice(product: {
  basePrice: number;
  subscriptionPrice?: number | null;
  subscriptionInterval?: string | null;
  priceTaxMode?: unknown;
  taxPercent?: unknown;
  offerEnabled?: boolean | null;
  offerOriginalPrice?: number | null;
  offerPrice?: number | null;
  regularPrice?: number | null;
}): number {
  const regular = product.regularPrice ?? product.basePrice;
  const subscription = product.subscriptionPrice != null && product.subscriptionInterval;
  const entered = catalogOfferActive(product)
    ? catalogOfferSellingPrice(regular, product)
    : subscription
      ? product.subscriptionPrice ?? regular
      : regular;
  return computeProductTaxBreakdown({
    enteredPrice: entered,
    taxMode: product.priceTaxMode,
    taxPercent: product.taxPercent,
  }).gross;
}

export function catalogCustomerOriginalPrice(product: {
  basePrice: number;
  priceTaxMode?: unknown;
  taxPercent?: unknown;
  offerEnabled?: boolean | null;
  offerOriginalPrice?: number | null;
  offerPrice?: number | null;
  regularPrice?: number | null;
}): number | null {
  const original = catalogOfferOriginalPrice(product.regularPrice ?? product.basePrice, product);
  if (original == null) return null;
  return computeProductTaxBreakdown({
    enteredPrice: original,
    taxMode: product.priceTaxMode,
    taxPercent: product.taxPercent,
  }).gross;
}
