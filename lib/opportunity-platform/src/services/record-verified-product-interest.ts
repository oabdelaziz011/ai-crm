/**
 * Persist verified single-product interest onto the conversation lead.
 * Opportunity creation stays on applyStoredProductInterestAfterQualify.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { decideProductInterestOpportunity } from "./opportunity-product-interest.js";

export async function recordVerifiedProductInterestForConversation(
  client: SupabaseClient,
  input: {
    companyId: string;
    conversationId?: string | null;
    productId: string;
    productName: string | null;
    /** Audit source label; defaults to unambiguous search match. */
    source?: string;
  },
): Promise<{ linked: boolean; reason: string }> {
  const conversationId = input.conversationId?.trim() || null;
  if (!conversationId) return { linked: false, reason: "no_conversation" };

  const { data: conv, error: convError } = await client
    .from("conversations")
    .select("id, lead_id, customer_id, company_id, metadata")
    .eq("id", conversationId)
    .eq("company_id", input.companyId)
    .is("deleted_at", null)
    .maybeSingle();
  if (convError) throw new Error(convError.message);
  if (!conv) return { linked: false, reason: "conversation_not_found" };

  const leadId = conv.lead_id ? String(conv.lead_id) : null;

  const { data: product, error: productError } = await client
    .from("catalog_products")
    .select("id, company_id, name, sku")
    .eq("id", input.productId)
    .eq("company_id", input.companyId)
    .is("deleted_at", null)
    .maybeSingle();
  if (productError) throw new Error(productError.message);
  if (!product) return { linked: false, reason: "product_not_in_company" };

  // Always persist conversation-scoped catalog focus for semantic follow-ups
  // (price / details / "that one"), even when no lead is linked yet.
  // Keep dual catalogFocus + entityMemory shape compatible with execution-engine
  // buildProductEntityMemoryPatch / readEntityMemory (no cross-package import).
  const productName =
    input.productName ?? (typeof product.name === "string" ? product.name : null);
  const productSku = typeof product.sku === "string" ? product.sku : "";
  const priorMeta =
    conv.metadata && typeof conv.metadata === "object" && !Array.isArray(conv.metadata)
      ? ({ ...(conv.metadata as Record<string, unknown>) } as Record<string, unknown>)
      : {};
  const focusPrimary = {
    productId: String(product.id),
    sku: productSku,
    name: productName ?? (productSku || String(product.id)),
  };
  const focusSource =
    typeof input.source === "string" && input.source.trim()
      ? input.source.trim()
      : "search_products_unambiguous_match";
  const nowIso = new Date().toISOString();

  const readOfferedProduct = (value: unknown): { productId: string; sku: string; name: string } | null => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    const productId = typeof row.productId === "string" ? row.productId.trim() : "";
    const sku = typeof row.sku === "string" ? row.sku.trim() : "";
    const name = typeof row.name === "string" ? row.name.trim() : "";
    if (!productId || (!sku && !name)) return null;
    return { productId, sku, name: name || sku };
  };

  const priorEntity =
    priorMeta.entityMemory && typeof priorMeta.entityMemory === "object" && !Array.isArray(priorMeta.entityMemory)
      ? (priorMeta.entityMemory as Record<string, unknown>)
      : {};
  const priorProduct =
    priorEntity.product && typeof priorEntity.product === "object" && !Array.isArray(priorEntity.product)
      ? (priorEntity.product as Record<string, unknown>)
      : {};
  const priorOffered = Array.isArray(priorProduct.offered)
    ? priorProduct.offered.map(readOfferedProduct).filter((item): item is NonNullable<typeof item> => Boolean(item)).slice(0, 8)
    : [];
  const priorFocus =
    priorMeta.catalogFocus && typeof priorMeta.catalogFocus === "object" && !Array.isArray(priorMeta.catalogFocus)
      ? (priorMeta.catalogFocus as Record<string, unknown>)
      : null;
  const focusOffered = Array.isArray(priorFocus?.offered)
    ? priorFocus!.offered.map(readOfferedProduct).filter((item): item is NonNullable<typeof item> => Boolean(item)).slice(0, 8)
    : [];
  const offered = priorOffered.length > 0 ? priorOffered : focusOffered;

  priorMeta.catalogFocus = {
    primary: focusPrimary,
    ...(offered.length > 0 ? { offered } : {}),
    setAt: nowIso,
    source: focusSource,
  };
  priorMeta.entityMemory = {
    ...priorEntity,
    version: 1,
    updatedAt: nowIso,
    workflow: "sales",
    product: {
      ...priorProduct,
      primary: focusPrimary,
      ...(offered.length > 0 ? { offered } : {}),
    },
    source: focusSource,
  };
  await client
    .from("conversations")
    .update({ metadata: priorMeta, updated_at: new Date().toISOString() })
    .eq("id", conversationId)
    .eq("company_id", input.companyId);

  if (!leadId) return { linked: false, reason: "no_lead" };

  const decision = decideProductInterestOpportunity({
    companyId: input.companyId,
    leadId,
    customerId: conv.customer_id ? String(conv.customer_id) : null,
    catalogProductId: String(product.id),
    productName,
    matchCount: 1,
    productCompanyId: String(product.company_id),
  });
  if (decision.action !== "reuse_or_create") {
    return { linked: false, reason: decision.reason };
  }

  const { data: lead, error: leadError } = await client
    .from("leads")
    .select("id, metadata, customer_id, is_qualified, lifecycle_status")
    .eq("id", leadId)
    .eq("company_id", input.companyId)
    .is("deleted_at", null)
    .maybeSingle();
  if (leadError) throw new Error(leadError.message);
  if (!lead) return { linked: false, reason: "lead_missing" };

  const metadata =
    lead.metadata && typeof lead.metadata === "object" && !Array.isArray(lead.metadata)
      ? ({ ...(lead.metadata as Record<string, unknown>) } as Record<string, unknown>)
      : {};
  const existingInterest =
    metadata.productInterest && typeof metadata.productInterest === "object"
      ? (metadata.productInterest as Record<string, unknown>)
      : null;
  if (existingInterest?.productId === decision.catalogProductId) {
    return { linked: true, reason: "already_recorded" };
  }

  metadata.productInterest = {
    productId: decision.catalogProductId,
    productName: input.productName ?? product.name ?? null,
    source:
      typeof input.source === "string" && input.source.trim()
        ? input.source.trim()
        : "search_products_unambiguous_match",
    at: new Date().toISOString(),
  };
  metadata.productName =
    typeof input.productName === "string" && input.productName.trim()
      ? input.productName.trim()
      : typeof product.name === "string"
        ? product.name
        : metadata.productName;

  const { error: updateError } = await client
    .from("leads")
    .update({
      metadata,
      updated_at: new Date().toISOString(),
    })
    .eq("id", leadId)
    .eq("company_id", input.companyId);
  if (updateError) throw new Error(updateError.message);

  const { data: opportunities } = await client
    .from("opportunities")
    .select("id, won_at, lost_at")
    .eq("company_id", input.companyId)
    .eq("lead_id", leadId)
    .is("deleted_at", null)
    .order("updated_at", { ascending: false })
    .limit(5);
  const open = (opportunities ?? []).find((row) => !row.won_at && !row.lost_at);
  if (open?.id) {
    const { data: existingLine } = await client
      .from("opportunity_line_items")
      .select("id")
      .eq("company_id", input.companyId)
      .eq("opportunity_id", open.id)
      .eq("product_id", decision.catalogProductId)
      .is("deleted_at", null)
      .maybeSingle();
    if (!existingLine) {
      const productName =
        (typeof input.productName === "string" && input.productName.trim()) ||
        (typeof product.name === "string" ? product.name : "Product");
      await client.from("opportunity_line_items").insert({
        company_id: input.companyId,
        opportunity_id: open.id,
        product_id: decision.catalogProductId,
        product_name_snapshot: productName,
        quantity: 1,
        unit_price: 0,
        currency: "USD",
      });
    }
  }

  return { linked: true, reason: open?.id ? "lead_and_opportunity_updated" : "lead_interest_recorded" };
}
