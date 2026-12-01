/**
 * Structured conversation catalog focus — company/conversation-scoped entity memory
 * for product follow-ups. Written from verified tool outcomes; read before building
 * search_products queries so residual chat tokens are never treated as the product.
 */

export type CatalogFocusProduct = {
  productId: string;
  sku: string;
  name: string;
};

export type ConversationCatalogFocus = {
  primary?: CatalogFocusProduct;
  offered?: CatalogFocusProduct[];
  setAt?: string;
  source?: string;
};

const META_KEY = "catalogFocus";

function asTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function readProduct(value: unknown): CatalogFocusProduct | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const productId = asTrimmedString(row.productId);
  const sku = asTrimmedString(row.sku);
  const name = asTrimmedString(row.name);
  if (!productId || (!sku && !name)) return null;
  return { productId, sku, name };
}

/** Read structured catalog focus from conversation metadata or pageContext. */
export function readCatalogFocus(
  source: Record<string, unknown> | null | undefined,
): ConversationCatalogFocus | null {
  if (!source || typeof source !== "object") return null;
  const raw = source[META_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const primary = readProduct(row.primary);
  const offered = Array.isArray(row.offered)
    ? row.offered.map(readProduct).filter((item): item is CatalogFocusProduct => Boolean(item))
    : [];
  if (!primary && offered.length === 0) return null;
  return {
    ...(primary ? { primary } : {}),
    ...(offered.length > 0 ? { offered } : {}),
    ...(typeof row.setAt === "string" ? { setAt: row.setAt } : {}),
    ...(typeof row.source === "string" ? { source: row.source } : {}),
  };
}

export function buildCatalogFocusPatch(input: {
  productId: string;
  sku?: string | null;
  name?: string | null;
  offered?: CatalogFocusProduct[];
  source?: string;
}): { catalogFocus: ConversationCatalogFocus } {
  const primary: CatalogFocusProduct = {
    productId: input.productId.trim(),
    sku: (input.sku ?? "").trim(),
    name: (input.name ?? "").trim() || (input.sku ?? "").trim() || input.productId.trim(),
  };
  return {
    catalogFocus: {
      primary,
      ...(input.offered && input.offered.length > 0 ? { offered: input.offered.slice(0, 8) } : {}),
      setAt: new Date().toISOString(),
      source: input.source?.trim() || "verified_product_tool",
    },
  };
}

/**
 * Resolve the product query for a follow-up turn.
 * Prefers structured conversation focus over residual free-text tokens.
 */
export function resolveCatalogFollowUpQuery(input: {
  catalogFocus?: ConversationCatalogFocus | null;
  /** Query derived from the latest customer utterance (may be residual filler). */
  utteranceQuery: string;
  /** True when this turn is about a previously identified product (price/detail/ref). */
  isFollowUp: boolean;
  /** Parsed from assistant text — fallback when metadata focus is missing. */
  stickySkuOrName?: string | null;
}): string {
  const focus = input.catalogFocus?.primary;
  if (input.isFollowUp && focus) {
    return focus.sku || focus.name;
  }
  const sticky = (input.stickySkuOrName ?? "").trim();
  if (input.isFollowUp && sticky) {
    return sticky;
  }
  return input.utteranceQuery.trim();
}

export function catalogFocusSearchKey(focus: CatalogFocusProduct | null | undefined): string {
  if (!focus) return "";
  return focus.sku || focus.name || focus.productId;
}

export const CATALOG_FOCUS_METADATA_KEY = META_KEY;
