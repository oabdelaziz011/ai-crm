/**
 * Shared AI quote ports — quote-platform draft create + human send-request queue.
 * Never autonomous send, approve, convert, or payment.
 * Hosts inject price visibility; this module does not read browser or server secrets.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveEffectivePrice } from "@workspace/product-platform";
import { recordVerifiedProductInterestForConversation } from "@workspace/opportunity-platform";
import { applyStoredProductInterestAfterQualify } from "@workspace/opportunity-platform";
import {
  QUOTE_PERMISSIONS,
  createNoopQuoteEventPublisher,
  createQuotePlatformServices,
  type QuoteServiceContext,
} from "@workspace/quote-platform";
import type { QuoteAgentToolPorts } from "../tools/quote-agent-ports.js";
import type { QuoteDeliveryCommandDeps } from "../tools/quote-send-request.js";
import {
  createDraftQuoteFromVerifiedInterest,
  type QuoteDraftCommandDeps,
  type QuoteDraftPrepareResult,
} from "../tools/quote-draft-from-interest.js";
import { getQuoteDeliveryStatus, requestSendQuote } from "../tools/quote-send-request.js";
import {
  extractPurchaseContact,
  messageHasExplicitPurchase,
} from "../utils/explicit-purchase.js";

/** Domain permissions after ToolRouter + commercial gates. No send/approve/delete. */
const QUOTE_AGENT_DOMAIN_PERMISSIONS: ReadonlySet<string> = new Set([
  QUOTE_PERMISSIONS.view,
  QUOTE_PERMISSIONS.create,
  QUOTE_PERMISSIONS.edit,
]);

function buildQuoteContext(userId: string, companyId: string): QuoteServiceContext {
  return {
    userId,
    companyId,
    isSuperAdmin: false,
    hasPermission: (code: string) => QUOTE_AGENT_DOMAIN_PERMISSIONS.has(code),
  };
}

function readProductInterest(
  metadata: unknown,
): { productId: string; productName: string | null } | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const interest = (metadata as Record<string, unknown>).productInterest;
  if (!interest || typeof interest !== "object" || Array.isArray(interest)) return null;
  const productId =
    typeof (interest as Record<string, unknown>).productId === "string"
      ? String((interest as Record<string, unknown>).productId).trim()
      : "";
  if (!productId) return null;
  const nameRaw = (interest as Record<string, unknown>).productName;
  return {
    productId,
    productName: typeof nameRaw === "string" && nameRaw.trim() ? nameRaw.trim() : null,
  };
}

export function createQuoteDraftCommandDeps(client: SupabaseClient): QuoteDraftCommandDeps {
  const platform = createQuotePlatformServices(client, {
    events: createNoopQuoteEventPublisher(),
  });

  const deps: QuoteDraftCommandDeps = {
    async loadLeadForConversation({ companyId, conversationId }) {
      const { data: conv, error: convError } = await client
        .from("conversations")
        .select("id, lead_id, company_id")
        .eq("id", conversationId)
        .eq("company_id", companyId)
        .is("deleted_at", null)
        .maybeSingle();
      if (convError) throw new Error(convError.message);
      let leadId = conv?.lead_id ? String(conv.lead_id) : "";
      if (!leadId && conversationId) {
        const { data: byConversation, error: byConversationError } = await client
          .from("leads")
          .select("id")
          .eq("company_id", companyId)
          .eq("conversation_id", conversationId)
          .is("deleted_at", null)
          .order("updated_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (byConversationError) throw new Error(byConversationError.message);
        if (byConversation?.id) {
          leadId = String(byConversation.id);
          await client
            .from("conversations")
            .update({ lead_id: leadId })
            .eq("id", conversationId)
            .eq("company_id", companyId)
            .is("lead_id", null);
        }
      }
      if (!leadId) return null;

      const { data: lead, error: leadError } = await client
        .from("leads")
        .select("id, metadata, customer_id, is_qualified, company_id")
        .eq("id", leadId)
        .eq("company_id", companyId)
        .is("deleted_at", null)
        .maybeSingle();
      if (leadError) throw new Error(leadError.message);
      if (!lead) return null;

      return {
        leadId: String(lead.id),
        isQualified: lead.is_qualified === true,
        customerId: lead.customer_id ? String(lead.customer_id) : null,
        productInterest: readProductInterest(lead.metadata),
      };
    },

    async findOpenOpportunityForLead({ companyId, leadId }) {
      const { data: rows, error } = await client
        .from("opportunities")
        .select(
          "id, lead_id, currency, country, market, name, customer_id, primary_contact_name, won_at, lost_at",
        )
        .eq("company_id", companyId)
        .eq("lead_id", leadId)
        .is("deleted_at", null)
        .order("updated_at", { ascending: false })
        .limit(5);
      if (error) throw new Error(error.message);
      const open = (rows ?? []).find((row) => !row.won_at && !row.lost_at);
      if (!open) return null;
      return {
        id: String(open.id),
        leadId: String(open.lead_id),
        currency: typeof open.currency === "string" ? open.currency : null,
        country: typeof open.country === "string" ? open.country : null,
        market: typeof open.market === "string" ? open.market : null,
        name: typeof open.name === "string" ? open.name : "Opportunity",
        customerId: open.customer_id ? String(open.customer_id) : null,
        primaryContactName:
          typeof open.primary_contact_name === "string" ? open.primary_contact_name : "",
        isOpen: true,
      };
    },

    async findCurrentDraftForOpportunity({ companyId, opportunityId }) {
      // Use a system-scoped view context for listing; actor is not needed for reads here
      // but QuoteQueryService still requires quotes.view on the context.
      const ctx = buildQuoteContext("system-quote-draft-read", companyId);
      const listed = await platform.queries.listQuotes(ctx, {
        companyId,
        opportunityId,
        status: "draft",
        currentOnly: true,
        limit: 5,
        offset: 0,
      });
      const draft = listed.items[0];
      if (!draft) return null;
      const lines = await platform.queries.listLines(ctx, companyId, draft.id);
      return {
        quoteId: draft.id,
        quoteNumber: draft.quoteNumber,
        status: draft.status,
        currency: draft.currency,
        grandTotal: draft.grandTotal,
        lines: lines.map((line) => ({
          productId: line.productId,
          unitPrice: line.unitPrice,
          quantity: line.quantity,
        })),
      };
    },

    async previewCatalogPrice({ companyId, productId, country, market }) {
      // Company-scoped catalog + regional rows (same sources quote-platform addCatalogProduct uses).
      const { data: row, error } = await client
        .from("catalog_products")
        .select(
          "id, base_price, currency, subscription_price, product_type, is_active, deleted_at",
        )
        .eq("id", productId)
        .eq("company_id", companyId)
        .is("deleted_at", null)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!row || row.is_active !== true) return null;

      const { data: regionalRows, error: regionalError } = await client
        .from("product_regional_prices")
        .select("country, market, region, local_price, currency_override, is_active")
        .eq("company_id", companyId)
        .eq("product_id", productId);
      if (regionalError) throw new Error(regionalError.message);

      const basePrice =
        row.product_type === "subscription" && row.subscription_price != null
          ? Number(row.subscription_price)
          : Number(row.base_price);
      const currency = typeof row.currency === "string" ? row.currency : "";
      if (!Number.isFinite(basePrice) || basePrice <= 0 || !currency) return null;

      const priced = resolveEffectivePrice({
        basePrice,
        currency,
        regionalPrices: (regionalRows ?? []).map((r, i) => ({
          id: String(i),
          companyId,
          productId,
          country: r.country ?? null,
          market: r.market ?? null,
          region: r.region ?? null,
          localPrice: Number(r.local_price),
          currencyOverride: r.currency_override ?? null,
          isActive: r.is_active === true,
          createdAt: "",
          updatedAt: "",
        })),
        country,
        market,
      });
      if (!Number.isFinite(priced.unitPrice) || priced.unitPrice <= 0) return null;
      return {
        unitPrice: priced.unitPrice,
        currency: priced.currency,
        source: priced.source,
      };
    },

    async createDraftFromOpportunity({ companyId, userId, opportunityId, title }) {
      const ctx = buildQuoteContext(userId, companyId);
      const result = await platform.commands.createFromOpportunity(ctx, {
        companyId,
        opportunityId,
        title,
      });
      return {
        quoteId: result.quote.id,
        quoteNumber: result.quote.quoteNumber,
        currency: result.quote.currency,
        grandTotal: result.quote.grandTotal,
      };
    },

    async ensurePricedCatalogLine({ companyId, userId, quoteId, productId, quantity }) {
      const ctx = buildQuoteContext(userId, companyId);
      const lines = await platform.queries.listLines(ctx, companyId, quoteId);
      const existing = lines.find((line) => line.productId === productId);
      if (existing && existing.unitPrice > 0) {
        const quote = await platform.queries.getQuote(ctx, companyId, quoteId);
        const preview = await deps.previewCatalogPrice({
          companyId,
          productId,
          country: quote?.country ?? null,
          market: quote?.market ?? null,
        });
        return {
          unitPrice: existing.unitPrice,
          currency: existing.currency,
          grandTotal: quote?.grandTotal ?? existing.total,
          priceSource: preview?.source ?? "global",
        };
      }

      if (existing && existing.unitPrice <= 0) {
        await platform.commands.removeLine(ctx, {
          companyId,
          quoteId,
          lineId: existing.id,
        });
      }

      const { line, quote } = await platform.commands.addCatalogProduct(ctx, {
        companyId,
        quoteId,
        productId,
        quantity,
      });
      if (!Number.isFinite(line.unitPrice) || line.unitPrice <= 0) {
        throw new Error("Catalog pricing returned a non-listable unit price.");
      }
      const preview = await deps.previewCatalogPrice({
        companyId,
        productId,
        country: quote.country,
        market: quote.market,
      });
      return {
        unitPrice: line.unitPrice,
        currency: line.currency,
        grandTotal: quote.grandTotal,
        priceSource: preview?.source ?? "global",
      };
    },

    async prepareLeadForQuote({ companyId, userId, conversationId, productId, productName }) {
      return prepareLeadForQuoteDraft(client, deps, {
        companyId,
        userId,
        conversationId,
        productId,
        productName,
      });
    },
  };

  return deps;
}

/**
 * Honest CRM evidence for quote prepare: customer message text only.
 * Never inject synthetic buy/quote phrases or product ids — that fabricated
 * explicitBuyingIntent and qualified leads without real conversation proof.
 */
export function buildHonestQuotePrepareTexts(conversationTexts: readonly string[]): string[] {
  return conversationTexts
    .map((text) => (typeof text === "string" ? text.trim() : ""))
    .filter((text) => text.length > 0)
    .slice(-40);
}

async function loadIncomingConversationTexts(
  client: SupabaseClient,
  conversationId: string,
): Promise<string[]> {
  const { data, error } = await client
    .from("conversation_messages")
    .select("content")
    .eq("conversation_id", conversationId)
    .eq("message_type", "incoming")
    .order("created_at", { ascending: true })
    .limit(40);
  if (error) {
    console.warn(`[quote-agent] loadIncomingConversationTexts failed: ${error.message}`);
    return [];
  }
  return buildHonestQuotePrepareTexts((data ?? []).map((row) => String(row.content ?? "")));
}

async function linkLeadToConversation(
  client: SupabaseClient,
  input: { companyId: string; conversationId: string; leadId: string },
): Promise<void> {
  await client
    .from("conversations")
    .update({ lead_id: input.leadId, updated_at: new Date().toISOString() })
    .eq("id", input.conversationId)
    .eq("company_id", input.companyId)
    .is("deleted_at", null);
  await client
    .from("leads")
    .update({ conversation_id: input.conversationId, updated_at: new Date().toISOString() })
    .eq("id", input.leadId)
    .eq("company_id", input.companyId)
    .is("deleted_at", null)
    .is("conversation_id", null);
}

/**
 * Find or create a conversation-linked lead using real customer utterances only.
 * Never invents contact details. Prefer existing lead/customer by phone before create.
 */
async function ensureLeadLinkedForQuoteConversation(
  client: SupabaseClient,
  deps: QuoteDraftCommandDeps,
  input: { companyId: string; userId: string; conversationId: string },
): Promise<
  | { ok: true; leadId: string }
  | { ok: false; missing: string[]; askCustomer: string; message: string }
> {
  const existing = await deps.loadLeadForConversation({
    companyId: input.companyId,
    conversationId: input.conversationId,
  });
  if (existing) return { ok: true, leadId: existing.leadId };

  const conversationTexts = await loadIncomingConversationTexts(client, input.conversationId);
  if (conversationTexts.length === 0) {
    return {
      ok: false,
      missing: ["lead"],
      askCustomer:
        "I need a short buying or quote request plus your name and mobile before I can open a sales lead and prepare a quote draft.",
      message: "No customer messages available to create a lead.",
    };
  }
  if (!messageHasExplicitPurchase(conversationTexts)) {
    return {
      ok: false,
      missing: ["lead"],
      askCustomer:
        "Tell me clearly that you want to buy or need a quote, with your name and mobile, then I can open a lead and prepare the draft for approval.",
      message: "Conversation lacks explicit purchase/quote evidence for lead creation.",
    };
  }

  let phoneE164: string | null = null;
  let contactName: string | null = null;
  for (const text of conversationTexts) {
    const contact = extractPurchaseContact(text);
    if (!phoneE164 && contact.phoneE164) phoneE164 = contact.phoneE164;
    if (!contactName && contact.name) contactName = contact.name;
  }
  if (!phoneE164 && !contactName) {
    return {
      ok: false,
      missing: ["contact"],
      askCustomer:
        "Please send your name and Egyptian mobile number so I can link a sales lead to this chat before preparing the quote draft.",
      message: "Contact name/phone missing for lead ensure.",
    };
  }

  const phoneDigits = phoneE164 ? phoneE164.replace(/\D/g, "") : "";
  const phoneCandidates = phoneE164
    ? Array.from(
        new Set([
          phoneE164,
          phoneDigits,
          phoneDigits.startsWith("20") ? `0${phoneDigits.slice(2)}` : "",
          phoneDigits.startsWith("20") ? phoneDigits.slice(2) : "",
        ].filter(Boolean)),
      )
    : [];

  if (phoneCandidates.length > 0) {
    const { data: byPhone } = await client
      .from("leads")
      .select("id")
      .eq("company_id", input.companyId)
      .in("phone", phoneCandidates)
      .is("deleted_at", null)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (byPhone?.id) {
      const leadId = String(byPhone.id);
      await linkLeadToConversation(client, {
        companyId: input.companyId,
        conversationId: input.conversationId,
        leadId,
      });
      return { ok: true, leadId };
    }

    const { data: customer } = await client
      .from("customers")
      .select("id")
      .eq("company_id", input.companyId)
      .or(
        [
          `phone_e164.eq.${phoneE164}`,
          ...phoneCandidates.map((p) => `phone.eq.${p}`),
        ].join(","),
      )
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (customer?.id) {
      const customerId = String(customer.id);
      const { data: leadByCustomer } = await client
        .from("leads")
        .select("id")
        .eq("company_id", input.companyId)
        .eq("customer_id", customerId)
        .is("deleted_at", null)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (leadByCustomer?.id) {
        const leadId = String(leadByCustomer.id);
        await linkLeadToConversation(client, {
          companyId: input.companyId,
          conversationId: input.conversationId,
          leadId,
        });
        return { ok: true, leadId };
      }
    }
  }

  try {
    const { createLeadPlatformServices, LEAD_PERMISSIONS } = await import("@workspace/lead-platform");
    const leadPlatform = createLeadPlatformServices(client, {});
    const leadCtx = {
      userId: input.userId,
      companyId: input.companyId,
      isSuperAdmin: false,
      hasPermission: (code: string) =>
        code === LEAD_PERMISSIONS.view ||
        code === LEAD_PERMISSIONS.edit ||
        code === LEAD_PERMISSIONS.qualify ||
        code === LEAD_PERMISSIONS.create,
    };
    const title =
      contactName?.trim() ||
      (phoneE164 ? `Quote lead ${phoneE164}` : "Web chat quote lead");
    const created = await leadPlatform.commands.createLead(leadCtx, {
      companyId: input.companyId,
      title,
      contactName: contactName ?? undefined,
      phone: phoneE164 ?? undefined,
      conversationId: input.conversationId,
      metadata: {
        source: "create_draft_quote_ensure_lead",
        quotePrepare: true,
      },
    });
    await linkLeadToConversation(client, {
      companyId: input.companyId,
      conversationId: input.conversationId,
      leadId: created.lead.id,
    });
    return { ok: true, leadId: created.lead.id };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[quote-agent] ensureLeadLinkedForQuoteConversation failed: ${message}`);
    return {
      ok: false,
      missing: ["lead"],
      askCustomer:
        "I could not open a sales lead for this chat yet. A teammate can create one, or send your name and mobile again.",
      message,
    };
  }
}

async function prepareLeadForQuoteDraft(
  client: SupabaseClient,
  deps: QuoteDraftCommandDeps,
  input: {
    companyId: string;
    userId: string;
    conversationId: string;
    productId: string;
    productName?: string | null;
  },
): Promise<QuoteDraftPrepareResult> {
  const ensured = await ensureLeadLinkedForQuoteConversation(client, deps, input);
  if (!ensured.ok) {
    return {
      ok: false,
      missing: ensured.missing,
      askCustomer: ensured.askCustomer,
      message: ensured.message,
    };
  }

  const interest = await recordVerifiedProductInterestForConversation(client, {
    companyId: input.companyId,
    conversationId: input.conversationId,
    productId: input.productId,
    productName: input.productName ?? null,
    source: "create_draft_quote_prepare",
  });
  if (!interest.linked && interest.reason === "no_lead") {
    return {
      ok: false,
      missing: ["lead"],
      askCustomer: "I need an active sales lead on this conversation before preparing a quote draft.",
      message: "No lead is linked to this conversation.",
    };
  }
  if (!interest.linked && interest.reason === "product_not_in_company") {
    return {
      ok: false,
      missing: ["productInterest"],
      askCustomer: "Which product should the quote cover? Send the catalog name or SKU.",
      message: "Product is not in this company catalog.",
    };
  }

  try {
    const { createLeadPlatformServices, LEAD_PERMISSIONS } = await import("@workspace/lead-platform");
    const leadPlatform = createLeadPlatformServices(client, {
      // Quote prepare must not schedule follow-up side-effects twice; publisher stays noop default.
    });
    const leadCtx = {
      userId: input.userId,
      companyId: input.companyId,
      isSuperAdmin: false,
      hasPermission: (code: string) =>
        code === LEAD_PERMISSIONS.view ||
        code === LEAD_PERMISSIONS.edit ||
        code === LEAD_PERMISSIONS.qualify ||
        code === LEAD_PERMISSIONS.create,
    };
    const linked = await deps.loadLeadForConversation({
      companyId: input.companyId,
      conversationId: input.conversationId,
    });
    if (!linked) {
      return {
        ok: false,
        missing: ["lead"],
        askCustomer: "I need an active sales lead on this conversation before preparing a quote draft.",
        message: "No lead is linked to this conversation.",
      };
    }
    const conversationTexts = await loadIncomingConversationTexts(client, input.conversationId);
    // Qualify only from real customer utterances. Empty history → skip (do not invent evidence).
    if (conversationTexts.length > 0) {
      await leadPlatform.commands.applyConversationQualification(leadCtx, {
        companyId: input.companyId,
        leadId: linked.leadId,
        messageId: `quote-prepare:${input.conversationId}:${input.productId}`,
        texts: conversationTexts,
      });
    }
    await applyStoredProductInterestAfterQualify(client, {
      companyId: input.companyId,
      leadId: linked.leadId,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[quote-agent] prepareLeadForQuote failed: ${message}`);
  }

  const lead = await deps.loadLeadForConversation({
    companyId: input.companyId,
    conversationId: input.conversationId,
  });
  if (!lead) {
    return {
      ok: false,
      missing: ["lead"],
      askCustomer: "I need an active sales lead on this conversation before preparing a quote draft.",
      message: "No lead is linked to this conversation.",
    };
  }
  const opportunity = await deps.findOpenOpportunityForLead({
    companyId: input.companyId,
    leadId: lead.leadId,
  });
  return { ok: true, lead, opportunity };
}

export function createQuoteDeliveryCommandDeps(client: SupabaseClient): QuoteDeliveryCommandDeps {
  const platform = createQuotePlatformServices(client, {
    events: createNoopQuoteEventPublisher(),
  });
  const draftDeps = createQuoteDraftCommandDeps(client);

  return {
    async loadQuoteForCompany({ companyId, quoteId }) {
      const ctx = buildQuoteContext("system-quote-delivery-read", companyId);
      const quote = await platform.queries.getQuote(ctx, companyId, quoteId);
      if (!quote) return null;
      const lines = await platform.queries.listLines(ctx, companyId, quoteId);
      return {
        quoteId: quote.id,
        quoteNumber: quote.quoteNumber,
        status: quote.status,
        companyId: quote.companyId,
        opportunityId: quote.opportunityId,
        metadata: quote.metadata ?? {},
        lineCount: lines.length,
      };
    },

    async findLatestDraftQuoteForConversation({ companyId, conversationId }) {
      const lead = await draftDeps.loadLeadForConversation({ companyId, conversationId });
      if (!lead) return null;
      const opportunity = await draftDeps.findOpenOpportunityForLead({
        companyId,
        leadId: lead.leadId,
      });
      if (!opportunity) return null;
      const draft = await draftDeps.findCurrentDraftForOpportunity({
        companyId,
        opportunityId: opportunity.id,
      });
      return draft ? { quoteId: draft.quoteId } : null;
    },

    async loadLatestSendAttempt({ companyId, quoteId }) {
      const { data, error } = await client
        .from("quote_send_attempts")
        .select("status, channel, error_code, created_at")
        .eq("company_id", companyId)
        .eq("quote_id", quoteId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) return null;
      const status = data.status === "sent" || data.status === "failed" || data.status === "pending"
        ? data.status
        : null;
      if (!status) return null;
      return {
        status,
        channel: typeof data.channel === "string" ? data.channel : null,
        errorCode: typeof data.error_code === "string" ? data.error_code : null,
        createdAt: typeof data.created_at === "string" ? data.created_at : null,
      };
    },

    async writeAiSendRequest({ companyId, quoteId, userId, metadata, request }) {
      // Metadata-only write under company scope. Never calls QuoteSendService / channel dispatch.
      const { error } = await client
        .from("quotes")
        .update({
          metadata,
          updated_by: userId,
          updated_at: new Date().toISOString(),
        })
        .eq("id", quoteId)
        .eq("company_id", companyId)
        .is("deleted_at", null);
      if (error) throw new Error(error.message);

      const { error: historyError } = await client.from("quote_history").insert({
        company_id: companyId,
        quote_id: quoteId,
        event_type: "quote_send_requested",
        summary: `AI requested human send approval via ${request.channel}`,
        payload: {
          channel: request.channel,
          status: request.status,
          conversationId: request.conversationId,
          source: "ai_request_send_quote",
        },
        actor_user_id: userId,
      });
      if (historyError) {
        console.warn("[quote-agent] quote_send_requested history failed", historyError.message);
      }
    },
  };
}

export function createSupabaseQuoteAgentPorts(
  client: SupabaseClient,
  options?: { showProductPrices?: () => boolean },
): QuoteAgentToolPorts {
  const draftDeps = createQuoteDraftCommandDeps(client);
  const deliveryDeps = createQuoteDeliveryCommandDeps(client);
  return {
    showProductPrices() {
      return options?.showProductPrices?.() === true;
    },
    createDraftQuoteFromVerifiedInterest(input) {
      return createDraftQuoteFromVerifiedInterest(draftDeps, input);
    },
    requestSendQuote(input) {
      return requestSendQuote(deliveryDeps, input);
    },
    getQuoteDeliveryStatus(input) {
      return getQuoteDeliveryStatus(deliveryDeps, input);
    },
  };
}
