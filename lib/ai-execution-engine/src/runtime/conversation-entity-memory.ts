/**
 * Unified conversation entity memory — company/conversation-scoped.
 * Source of truth for product/booking/order/ticket focus across turns.
 * `catalogFocus` is a compatibility projection of product.primary/offered.
 */

import type { CatalogFocusProduct, ConversationCatalogFocus } from "./catalog-focus.js";
import { buildCatalogFocusPatch, readCatalogFocus } from "./catalog-focus.js";

export const ENTITY_MEMORY_METADATA_KEY = "entityMemory";

export type MemoryProduct = CatalogFocusProduct & {
  unitPrice?: number | null;
  currency?: string | null;
};

export type ConversationEntityMemory = {
  version: 1;
  updatedAt: string;
  workflow?: "sales" | "booking" | "support" | "general";
  product?: {
    primary?: MemoryProduct;
    offered?: MemoryProduct[];
    quantity?: number;
    rejectedIds?: string[];
  };
  customer?: { customerId?: string; pendingFields?: string[] };
  lead?: { leadId?: string };
  order?: {
    orderId?: string;
    status?: string;
    awaitingConfirmation?: boolean;
    summaryFingerprint?: string;
  };
  booking?: { bookingId?: string; serviceId?: string; slotStart?: string };
  ticket?: { ticketId?: string };
  pendingQuestions?: string[];
  lastConfirmation?: { kind: string; at: string };
  source?: string;
};

export type ProductSearchResolution =
  | { action: "search"; query: string; reason: string; product?: MemoryProduct }
  | { action: "clarify"; reason: string }
  | { action: "none"; reason: string };

function asTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function fold(value: string): string {
  return value
    .toLocaleLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Strip Arabic و-/ال- clitics from a folded token ("والجزمه" → "جزمه"). */
function stripArabicCliticToken(token: string): string {
  let next = token;
  if (next.startsWith("و") && next.length >= 4) {
    const withoutWaw = next.slice(1);
    if (withoutWaw.startsWith("ال") || withoutWaw.length >= 3) next = withoutWaw;
  }
  if (next.startsWith("ال") && next.length >= 4) next = next.slice(2);
  return next;
}

/** True when productId is a message-parsed synthetic ref (not a DB UUID). */
export function isSyntheticProductRef(productId: string): boolean {
  return productId.startsWith("sku:") || productId.startsWith("name:");
}

/**
 * Normalize SKU/name catalog rows into MemoryProduct without fabricating DB UUIDs.
 * Uses stable synthetic ids: `sku:<SKU>` or `name:<name>`.
 */
export function memoryProductFromSkuName(input: {
  sku?: string | null;
  name?: string | null;
  unitPrice?: number | null;
  currency?: string | null;
}): MemoryProduct | null {
  const sku = asTrimmedString(input.sku ?? "");
  const name = asTrimmedString(input.name ?? "");
  if (!sku && !name) return null;
  const productId = sku ? `sku:${sku}` : `name:${name}`;
  const unitPrice =
    typeof input.unitPrice === "number" && Number.isFinite(input.unitPrice) ? input.unitPrice : null;
  const currency = asTrimmedString(input.currency ?? "") || null;
  return {
    productId,
    sku,
    name: name || sku,
    ...(unitPrice != null ? { unitPrice } : {}),
    ...(currency ? { currency } : {}),
  };
}

export function normalizeOfferedCatalogRows(
  rows: Array<{ name?: string | null; sku?: string | null; unitPrice?: number | null; currency?: string | null }>,
): MemoryProduct[] {
  const out: MemoryProduct[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const product = memoryProductFromSkuName(row);
    if (!product || seen.has(product.productId)) continue;
    seen.add(product.productId);
    out.push(product);
  }
  return out;
}

export function readMemoryProduct(value: unknown): MemoryProduct | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const productId = asTrimmedString(row.productId);
  const sku = asTrimmedString(row.sku);
  const name = asTrimmedString(row.name);
  // Accept full MemoryProduct, or SKU/name-only rows via synthetic adapter.
  if (productId && (sku || name)) {
    const unitPrice =
      typeof row.unitPrice === "number" && Number.isFinite(row.unitPrice) ? row.unitPrice : null;
    const currency = asTrimmedString(row.currency) || null;
    return {
      productId,
      sku,
      name: name || sku,
      ...(unitPrice != null ? { unitPrice } : {}),
      ...(currency ? { currency } : {}),
    };
  }
  return memoryProductFromSkuName({
    sku,
    name,
    unitPrice: typeof row.unitPrice === "number" ? row.unitPrice : null,
    currency: asTrimmedString(row.currency) || null,
  });
}

function productKey(product: MemoryProduct): string {
  return product.sku || product.name || product.productId;
}

/**
 * Common product-topic nouns / synonyms. When the residual query is (or contains)
 * one of these and it does not match the sticky pool, treat it as a fresh search —
 * never reuse the previous SKU.
 */
export const PRODUCT_TOPIC_SWITCH_NOUNS = [
  "سيستم",
  "سيستمز",
  "نظام",
  "انظمه",
  "أنظمة",
  "برنامج",
  "برامج",
  "منصه",
  "منصة",
  "جزم",
  "جزمه",
  "جزمة",
  "احذيه",
  "أحذية",
  "كرسي",
  "كراسي",
  "مكتب",
  "موبايل",
  "موبايلات",
  "ايفون",
  "آيفون",
  "لاب",
  "لابتوب",
  "كمبيوتر",
  "بيتزا",
  "لبس",
  "ملابس",
  "عقارات",
  "عقار",
  "software",
  "system",
  "systems",
  "crm",
  "erp",
  "platform",
  "chair",
  "chairs",
  "shoe",
  "shoes",
  "phone",
  "phones",
] as const;

/** Synonym / plural packs so "كراسي" still resolves the focused "كرسي مكتب". */
export const PRODUCT_NOUN_SYNONYM_PACKS: readonly (readonly string[])[] = [
  ["كرسي", "كراسي", "chair", "chairs"],
  ["جزم", "جزمه", "جزمة", "احذيه", "احذية", "أحذية", "shoe", "shoes"],
  ["سيستم", "سيستمز", "نظام", "انظمه", "انظمة", "أنظمة", "برنامج", "برامج", "software", "system", "systems"],
  ["موبايل", "موبايلات", "ايفون", "ايفون", "آيفون", "phone", "phones", "iphone"],
  ["لبس", "ملابس", "clothing", "clothes"],
];

function expandProductNounSynonyms(token: string): Set<string> {
  const folded = fold(token);
  const out = new Set<string>(folded ? [folded] : []);
  if (!folded) return out;
  for (const pack of PRODUCT_NOUN_SYNONYM_PACKS) {
    const foldedPack = pack.map((item) => fold(item)).filter(Boolean);
    if (foldedPack.includes(folded)) {
      for (const item of foldedPack) out.add(item);
    }
  }
  return out;
}

function queryLooksLikeProductTopicSwitch(query: string): boolean {
  const q = fold(query);
  if (!q) return false;
  const tokens = q
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => stripArabicCliticToken(token))
    .filter((token) => token.length >= 2);
  const foldedQuery = tokens.join(" ");
  for (const noun of PRODUCT_TOPIC_SWITCH_NOUNS) {
    const foldedNoun = fold(noun);
    if (!foldedNoun) continue;
    if (foldedQuery === foldedNoun || tokens.includes(foldedNoun) || q === foldedNoun) return true;
    const synonyms = expandProductNounSynonyms(foldedNoun);
    if ([...synonyms].some((syn) => foldedQuery === syn || tokens.includes(syn) || q === syn)) {
      return true;
    }
  }
  return false;
}

function looksLikeSkuFragment(token: string): boolean {
  return /[a-z0-9]+[-_][a-z0-9._-]+/i.test(token) || /[-_]/.test(token);
}

function tokenOverlapsProductName(queryToken: string, nameToken: string): boolean {
  if (!queryToken || !nameToken) return false;
  if (queryToken === nameToken) return true;
  // Hyphenated SKU fragments must not soft-prefix-match across products
  // (e.g. "local-e2e" from CHAIR must not sticky-match "local-e2e-shoe").
  if (looksLikeSkuFragment(queryToken) || looksLikeSkuFragment(nameToken)) {
    return false;
  }
  if (queryToken.startsWith(nameToken) || nameToken.startsWith(queryToken)) return true;
  const querySyn = expandProductNounSynonyms(queryToken);
  const nameSyn = expandProductNounSynonyms(nameToken);
  for (const syn of querySyn) {
    if (nameSyn.has(syn)) return true;
  }
  return false;
}

/**
 * True when the residual query is a new product noun (e.g. سيستم) that must not
 * sticky-reuse an unrelated focused SKU (e.g. chair).
 */
export function isDistinctFreshProductQuery(query: string, pool: MemoryProduct[]): boolean {
  const q = fold(query);
  if (!q || q.length < 2) return false;
  if (
    /^(?:expensive|cheap|costly|damage|tho|pls|plz|please|second|first|last|other|one|it|that|this|those|them|available|availability|غالي|رخيص|بكام|بكم|كام|ده|دي|دا|متاح|متوفر)$/i.test(
      q,
    )
  ) {
    return false;
  }
  // English / Arabic follow-up questions are not product titles.
  if (/^(?:what|whats|is|how|can|does|do|will|would)\b/i.test(q)) return false;
  if (/^(?:هتدفع|بكام|بكم|كام|غالي|رخيص|متاح|فين|ازاي|امتى|ليه)(?:\s|$)/u.test(q)) return false;
  // Price / evaluative Arabic follow-ups without a product noun keep sticky context.
  if (
    /(?:هتدفع|بكام|بكم|تقريبا|غالي|رخيص)/u.test(q) &&
    !queryLooksLikeProductTopicSwitch(q)
  ) {
    return false;
  }
  // Multi-token Latin follow-ups ("is it expensive") keep sticky context.
  if (/[a-z]/i.test(q) && q.split(/\s+/).length >= 3 && !queryLooksLikeProductTopicSwitch(q)) {
    return false;
  }
  if (matchExplicitProductInUtterance(q, pool)) return false;
  for (const item of pool) {
    const blob = fold(`${item.name} ${item.sku}`);
    const sku = fold(item.sku);
    const name = fold(item.name);
    if ((sku && (blob.includes(q) || q.includes(sku))) || (name && (blob.includes(q) || q.includes(name)))) {
      return false;
    }
    // Soft stem / synonym overlap (كراسي vs كرسي مكتب) keeps sticky on the same family.
    const nameTokens = name.split(/\s+/).filter((token) => token.length >= 3);
    const queryTokens = q.split(/\s+/).filter(Boolean);
    if (
      nameTokens.some((nameToken) =>
        queryTokens.some((queryToken) => tokenOverlapsProductName(queryToken, nameToken)),
      )
    ) {
      return false;
    }
  }
  return true;
}

function readOptionalId(value: unknown): string | undefined {
  const id = asTrimmedString(value);
  return id || undefined;
}

const WORKFLOWS = new Set(["sales", "booking", "support", "general"]);

/** Match utterance against an offered/primary product by SKU or name tokens. */
export function matchExplicitProductInUtterance(
  utterance: string,
  pool: MemoryProduct[],
): MemoryProduct | null {
  const folded = fold(utterance);
  if (!folded || pool.length === 0) return null;
  let best: MemoryProduct | null = null;
  let bestScore = 0;
  for (const item of pool) {
    const sku = fold(item.sku);
    const name = fold(item.name);
    let score = 0;
    if (sku && (folded === sku || folded.includes(sku) || sku.includes(folded))) score += 10;
    if (name) {
      if (folded.includes(name) || name.includes(folded)) score += 8;
      for (const token of name.split(" ").filter((t) => t.length >= 3)) {
        if (folded.includes(token)) score += 2;
        for (const utteranceToken of folded.split(/\s+/).filter(Boolean)) {
          if (tokenOverlapsProductName(utteranceToken, token)) score += 3;
        }
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return bestScore >= 8 ? best : null;
}

export type OfferedSelection =
  | { kind: "ordinal"; index: "first" | "second" | "last" }
  | { kind: "comparative"; prefer: "cheaper" | "expensive" }
  | { kind: "other" }
  | null;

/** Structural list reference — not a phrase dictionary for product intent. */
export function detectOfferedSelection(utterance: string): OfferedSelection {
  const folded = fold(utterance);
  if (!folded) return null;
  if (/(?:باقي|باقى|بقية|كل المنتجات|جميع)/u.test(utterance)) return null;
  // "the last product I asked for" is previous-ref, not list ordinal.
  if (
    /(?:اللي فات|اللى فات|المنتج السابق|previous\s+product|last\s+product\s+i\s+asked|the\s+last\s+product\b)/i.test(
      folded,
    )
  ) {
    return null;
  }
  if (/(?:^|\s)(?:الاول|الاولى)(?:\s|$)|(?:\bthe\s+)?first(?:\s+one)?\b/i.test(folded)) {
    return { kind: "ordinal", index: "first" };
  }
  if (
    /(?:التاني|الثاني|التانى)|(?:\bthe\s+)?second(?:\s+one)?\b|(?:\bthe\s+)?other(?:\s+(?:one|option|product))?\b/i.test(
      folded,
    )
  ) {
    if (/\bother\b/i.test(folded) && !/\bsecond\b/i.test(folded)) return { kind: "other" };
    return { kind: "ordinal", index: "second" };
  }
  if (/(?:الاخير|الاخيره)|(?:\bthe\s+)?last(?:\s+one)\b/i.test(folded)) {
    return { kind: "ordinal", index: "last" };
  }
  if (/(?:\bcheaper\b|\bcheapest\b|\bless\s+expensive\b|الارخص|ارخص|الاقل سعر|اقل سعر)/i.test(folded)) {
    return { kind: "comparative", prefer: "cheaper" };
  }
  if (
    /(?:\bmore\s+expensive\b|\bexpensive\s+one\b|\bcostlier\b|الأغلى|اغلى|الأعلى سعر)/i.test(folded)
  ) {
    return { kind: "comparative", prefer: "expensive" };
  }
  return null;
}

export function pickFromOfferedList(
  selection: OfferedSelection,
  offered: MemoryProduct[],
  primary?: MemoryProduct | null,
): { product: MemoryProduct } | { clarify: true } | null {
  if (!selection || offered.length === 0) return null;
  if (selection.kind === "ordinal") {
    if (offered.length < 2) return { clarify: true };
    const index =
      selection.index === "first"
        ? 0
        : selection.index === "second"
          ? 1
          : Math.max(0, offered.length - 1);
    const picked = offered[index];
    return picked ? { product: picked } : { clarify: true };
  }
  if (selection.kind === "other") {
    if (offered.length < 2) return { clarify: true };
    if (primary) {
      const alt = offered.find((item) => item.productId !== primary.productId);
      return alt ? { product: alt } : { clarify: true };
    }
    return { product: offered[1]! };
  }
  if (selection.kind === "comparative") {
    const priced = offered.filter((item) => typeof item.unitPrice === "number");
    if (priced.length < 2) return offered.length >= 2 ? { clarify: true } : null;
    const sorted = [...priced].sort((a, b) => (a.unitPrice ?? 0) - (b.unitPrice ?? 0));
    const picked =
      selection.prefer === "cheaper" ? sorted[0]! : sorted[sorted.length - 1]!;
    return { product: picked };
  }
  return null;
}

/**
 * Entity-resolution precedence for catalog search queries.
 * Never returns residual chat tokens as a product name when context exists.
 */
export function resolveProductSearchQuery(input: {
  utterance: string;
  /** Tokens left after filler stripping — may be junk. */
  utteranceQuery: string;
  primary?: MemoryProduct | null;
  offered?: MemoryProduct[] | null;
  stickySkuOrName?: string | null;
}): ProductSearchResolution {
  const utterance = input.utterance.trim();
  const utteranceQuery = input.utteranceQuery.trim();
  const offered = (input.offered ?? []).filter(Boolean);
  const primary = input.primary ?? null;
  const pool = [
    ...(primary ? [primary] : []),
    ...offered.filter((item) => !primary || item.productId !== primary.productId),
  ];

  // 1. Explicit entity in the current message.
  const explicit = matchExplicitProductInUtterance(utterance, pool.length > 0 ? pool : offered);
  if (explicit) {
    return { action: "search", query: productKey(explicit), reason: "explicit_entity", product: explicit };
  }

  // 2–3. Offered list position / comparative / other.
  const selection = detectOfferedSelection(utterance);
  if (selection) {
    const picked = pickFromOfferedList(selection, offered.length > 0 ? offered : pool, primary);
    if (picked && "clarify" in picked) {
      return { action: "clarify", reason: "ambiguous_offered_selection" };
    }
    if (picked && "product" in picked) {
      return {
        action: "search",
        query: productKey(picked.product),
        reason: `offered_${selection.kind}`,
        product: picked.product,
      };
    }
  }

  const hasContext = Boolean(primary || offered.length > 0 || (input.stickySkuOrName ?? "").trim());

  // Utterance query matches an offered product → treat as explicit switch.
  if (utteranceQuery && pool.length > 0) {
    const fromQuery = matchExplicitProductInUtterance(utteranceQuery, pool);
    if (fromQuery) {
      return {
        action: "search",
        query: productKey(fromQuery),
        reason: "utterance_matches_offered",
        product: fromQuery,
      };
    }
  }

  // Fresh distinct product noun ("سيستم" after a chair focus) must NOT sticky-reuse primary.
  if (utteranceQuery && isDistinctFreshProductQuery(utteranceQuery, pool)) {
    return {
      action: "search",
      query: utteranceQuery,
      reason: "fresh_distinct_product_query",
    };
  }

  // 4. Context exists and residual tokens are not a product name → reuse primary/sticky.
  if (hasContext) {
    if (primary) {
      return {
        action: "search",
        query: productKey(primary),
        reason: "context_primary_followup",
        product: primary,
      };
    }
    if (offered.length === 1) {
      return {
        action: "search",
        query: productKey(offered[0]!),
        reason: "context_single_offered",
        product: offered[0],
      };
    }
    if (offered.length > 1) {
      return { action: "clarify", reason: "multi_offered_no_primary" };
    }
    const sticky = (input.stickySkuOrName ?? "").trim();
    if (sticky) {
      return { action: "search", query: sticky, reason: "context_sticky_fallback" };
    }
  }

  // 5. No context: empty/residual query → clarify; otherwise allow catalog search.
  if (!utteranceQuery) {
    return { action: "clarify", reason: "no_entity_empty_query" };
  }
  // Single non-product residual token with price/eval cues → clarify, never search "expensive".
  if (/^(expensive|cheap|costly|damage|tho|pls|plz|please|second|first|last|other|one)$/i.test(utteranceQuery)) {
    return { action: "clarify", reason: "residual_without_context" };
  }
  return { action: "search", query: utteranceQuery, reason: "fresh_catalog_search" };
}

export function readEntityMemory(
  source: Record<string, unknown> | null | undefined,
): ConversationEntityMemory | null {
  if (!source || typeof source !== "object") return null;
  const raw = source[ENTITY_MEMORY_METADATA_KEY];
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const row = raw as Record<string, unknown>;
    const productRaw =
      row.product && typeof row.product === "object" && !Array.isArray(row.product)
        ? (row.product as Record<string, unknown>)
        : null;
    const primary = productRaw ? readMemoryProduct(productRaw.primary) : null;
    const offered = productRaw && Array.isArray(productRaw.offered)
      ? productRaw.offered.map(readMemoryProduct).filter((item): item is MemoryProduct => Boolean(item))
      : [];
    const rejectedIds = productRaw && Array.isArray(productRaw.rejectedIds)
      ? productRaw.rejectedIds
          .map((id) => asTrimmedString(id))
          .filter(Boolean)
          .slice(0, 32)
      : [];
    const customerRaw =
      row.customer && typeof row.customer === "object" && !Array.isArray(row.customer)
        ? (row.customer as Record<string, unknown>)
        : null;
    const leadRaw =
      row.lead && typeof row.lead === "object" && !Array.isArray(row.lead)
        ? (row.lead as Record<string, unknown>)
        : null;
    const orderRaw =
      row.order && typeof row.order === "object" && !Array.isArray(row.order)
        ? (row.order as Record<string, unknown>)
        : null;
    const customerId = customerRaw ? readOptionalId(customerRaw.customerId) : undefined;
    const leadId = leadRaw ? readOptionalId(leadRaw.leadId) : undefined;
    const orderId = orderRaw ? readOptionalId(orderRaw.orderId) : undefined;
    const workflowRaw = asTrimmedString(row.workflow);
    const workflow = WORKFLOWS.has(workflowRaw)
      ? (workflowRaw as ConversationEntityMemory["workflow"])
      : undefined;
    const memory: ConversationEntityMemory = {
      version: 1,
      updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : new Date().toISOString(),
      ...(workflow ? { workflow } : {}),
      ...(primary || offered.length > 0
        ? {
            product: {
              ...(primary ? { primary } : {}),
              ...(offered.length > 0 ? { offered: offered.slice(0, 8) } : {}),
              ...(typeof productRaw?.quantity === "number" && Number.isFinite(productRaw.quantity)
                ? { quantity: productRaw.quantity }
                : {}),
              ...(rejectedIds.length > 0 ? { rejectedIds } : {}),
            },
          }
        : {}),
      ...(customerId
        ? {
            customer: {
              customerId,
              ...(Array.isArray(customerRaw?.pendingFields)
                ? {
                    pendingFields: customerRaw!.pendingFields
                      .map((f) => asTrimmedString(f))
                      .filter(Boolean)
                      .slice(0, 16),
                  }
                : {}),
            },
          }
        : {}),
      ...(leadId ? { lead: { leadId } } : {}),
      ...(orderId || orderRaw?.awaitingConfirmation === true
        ? {
            order: {
              ...(orderId ? { orderId } : {}),
              ...(asTrimmedString(orderRaw?.status) ? { status: asTrimmedString(orderRaw?.status) } : {}),
              ...(orderRaw?.awaitingConfirmation === true ? { awaitingConfirmation: true } : {}),
              ...(asTrimmedString(orderRaw?.summaryFingerprint)
                ? { summaryFingerprint: asTrimmedString(orderRaw?.summaryFingerprint) }
                : {}),
            },
          }
        : {}),
      ...(typeof row.source === "string" ? { source: row.source } : {}),
    };
    if (memory.product || memory.workflow || memory.customer || memory.lead || memory.order) {
      return memory;
    }
  }

  // Legacy catalogFocus → entity memory projection (only when entityMemory absent/invalid).
  const focus = readCatalogFocus(source);
  if (!focus?.primary && !(focus?.offered && focus.offered.length > 0)) return null;
  return {
    version: 1,
    updatedAt: focus.setAt ?? new Date().toISOString(),
    workflow: "sales",
    product: {
      ...(focus.primary ? { primary: focus.primary } : {}),
      ...(focus.offered && focus.offered.length > 0 ? { offered: focus.offered } : {}),
    },
    source: focus.source ?? "catalogFocus_legacy",
  };
}

export function projectCatalogFocus(memory: ConversationEntityMemory | null | undefined): ConversationCatalogFocus | null {
  if (!memory?.product) return null;
  const primary = memory.product.primary;
  const offered = memory.product.offered ?? [];
  if (!primary && offered.length === 0) return null;
  return {
    ...(primary ? { primary } : {}),
    ...(offered.length > 0 ? { offered } : {}),
    setAt: memory.updatedAt,
    source: memory.source ?? "entityMemory",
  };
}

/** Patch both entityMemory and catalogFocus for backward-compatible hydrate. */
export function buildProductEntityMemoryPatch(input: {
  productId: string;
  sku?: string | null;
  name?: string | null;
  unitPrice?: number | null;
  currency?: string | null;
  offered?: MemoryProduct[];
  quantity?: number;
  source?: string;
  prior?: ConversationEntityMemory | null;
}): { entityMemory: ConversationEntityMemory; catalogFocus: ConversationCatalogFocus } {
  const focusPatch = buildCatalogFocusPatch({
    productId: input.productId,
    sku: input.sku,
    name: input.name,
    offered: input.offered,
    source: input.source,
  });
  const primary: MemoryProduct = {
    ...focusPatch.catalogFocus.primary!,
    ...(typeof input.unitPrice === "number" ? { unitPrice: input.unitPrice } : {}),
    ...(input.currency ? { currency: input.currency } : {}),
  };
  const offered =
    input.offered && input.offered.length > 0
      ? input.offered.slice(0, 8)
      : focusPatch.catalogFocus.offered ?? [];
  const entityMemory: ConversationEntityMemory = {
    version: 1,
    updatedAt: new Date().toISOString(),
    workflow: "sales",
    product: {
      primary,
      ...(offered.length > 0 ? { offered } : {}),
      ...(typeof input.quantity === "number" ? { quantity: input.quantity } : {}),
      ...(input.prior?.product?.rejectedIds ? { rejectedIds: input.prior.product.rejectedIds } : {}),
    },
    ...(input.prior?.customer ? { customer: input.prior.customer } : {}),
    ...(input.prior?.lead ? { lead: input.prior.lead } : {}),
    ...(input.prior?.order ? { order: input.prior.order } : {}),
    source: input.source?.trim() || "verified_product_tool",
  };
  return { entityMemory, catalogFocus: focusPatch.catalogFocus };
}

export function catalogFocusFromEntityMemoryOrLegacy(
  source: Record<string, unknown> | null | undefined,
): ConversationCatalogFocus | null {
  const memory = readEntityMemory(source);
  const projected = projectCatalogFocus(memory);
  if (projected) return projected;
  return readCatalogFocus(source);
}
