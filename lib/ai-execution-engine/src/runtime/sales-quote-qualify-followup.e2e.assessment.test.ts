/**
 * Senior-tester E2E: quote request → draft + human approval queue,
 * buy intent → qualify evidence, unexpected / adversarial turns.
 *
 * Layers:
 * - REAL: ToolCallLoopService deterministic sales + product gates
 * - REAL: createDraftQuoteFromVerifiedInterest + requestSendQuote orchestration
 * - REAL: extractSalesEvidence / messageHasExplicitPurchase
 * - PERSISTED: in-memory lead/opportunity/quote/send-request maps
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { messageHasExplicitPurchase } from "@workspace/ai-tool-router";
import { createDraftQuoteFromVerifiedInterest } from "../../../ai-tool-router/src/tools/quote-draft-from-interest.js";
import { requestSendQuote } from "../../../ai-tool-router/src/tools/quote-send-request.js";
import { extractSalesEvidenceFromConversation } from "../../../lead-platform/src/policies/conversation-sales-evidence.js";
import type { RuntimeGatewayPort } from "../ports/runtime-ports.js";
import { buildProductEntityMemoryPatch } from "./conversation-entity-memory.js";
import {
  looksLikeQuoteRequest,
  productLabels,
  trySalesConversationTurn,
} from "./sales-conversation-turn.js";
import { ToolCallLoopService } from "./tool-call-loop-service.js";

const COMPANY = "company-quote-e2e";
const CONV = "conv-quote-e2e";
const USER = "user-quote-e2e";
const LEAD = "lead-quote-e2e";
const OPP = "opp-quote-e2e";
const PRODUCT = {
  productId: "prod-chair-1",
  name: "كرسي مكتب",
  sku: "LOCAL-E2E-CHAIR",
  productType: "physical",
  summary: "كرسي",
  price: { status: "listed" as const, amount: 500, currency: "EGP" },
};

const ctx = {
  userId: USER,
  companyId: COMPANY,
  isSuperAdmin: false,
  hasPermission: () => true,
};

describe("sales quote + qualify + follow-up E2E (senior tester)", () => {
  it("detects Arabic / Gulf / EN quote asks and extracts focus or SKU labels", () => {
    for (const text of [
      "عرض سعر",
      "عايز عرض السعر",
      "ابعتلي عرض سعر",
      "ابي عرض سعر",
      "Please send me a quote",
      "request a quote",
    ]) {
      assert.equal(looksLikeQuoteRequest(text), true, text);
    }
    assert.equal(looksLikeQuoteRequest("عايز اعرف السعر بس"), false);
    assert.deepEqual(productLabels("عرض سعر LOCAL-E2E-CHAIR"), ["LOCAL-E2E-CHAIR"]);
    assert.deepEqual(
      productLabels("عرض السعر", { productId: PRODUCT.productId, name: PRODUCT.name, sku: PRODUCT.sku }),
      [PRODUCT.sku, PRODUCT.name],
    );
  });

  it("happy path: عرض السعر with catalog focus drafts + queues human approval (never sends)", async () => {
    const traces: Array<{ toolKey: string; input: Record<string, unknown> }> = [];
    const sendRequests: Array<Record<string, unknown>> = [];
    const gateway: RuntimeGatewayPort = {
      async chatCompletion() {
        throw new Error("quote turn must stay deterministic");
      },
    };
    const loop = new ToolCallLoopService({
      gateway,
      tools: {
        allowedToolKeys: () => [
          "search_products",
          "get_product_details",
          "create_draft_quote",
          "request_send_quote",
        ],
        route: async (_c, request) => {
          const input = (request.input ?? {}) as Record<string, unknown>;
          traces.push({ toolKey: request.toolKey, input });
          if (request.toolKey === "search_products") {
            return {
              toolKey: request.toolKey,
              executionId: `s-${traces.length}`,
              status: "succeeded" as const,
              durationMs: 1,
              output: { success: true, found: true, products: [PRODUCT] },
            };
          }
          if (request.toolKey === "create_draft_quote") {
            assert.equal(input.productId, PRODUCT.productId);
            return {
              toolKey: request.toolKey,
              executionId: `d-${traces.length}`,
              status: "succeeded" as const,
              durationMs: 1,
              output: {
                success: true,
                draftOnly: true,
                quoteId: "quote-e2e-1",
                quoteNumber: "Q-E2E-1",
                productId: PRODUCT.productId,
                sent: false,
                approved: false,
              },
            };
          }
          if (request.toolKey === "request_send_quote") {
            sendRequests.push(input);
            return {
              toolKey: request.toolKey,
              executionId: `r-${traces.length}`,
              status: "succeeded" as const,
              durationMs: 1,
              output: {
                success: true,
                sent: false,
                status: "pending_human_approval",
                deliveryState: "pending_human_approval",
              },
            };
          }
          throw new Error(`unexpected ${request.toolKey}`);
        },
      },
    });

    const memory = buildProductEntityMemoryPatch({
      productId: PRODUCT.productId,
      name: PRODUCT.name,
      sku: PRODUCT.sku,
      offered: [
        {
          productId: PRODUCT.productId,
          name: PRODUCT.name,
          sku: PRODUCT.sku,
        },
      ],
      source: "e2e",
    });

    const result = await loop.run({
      ctx,
      conversationId: CONV,
      gatewayRequest: {
        messages: [{ role: "user", content: "عرض السعر" }],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: COMPANY, conversationId: CONV, userId: USER },
      },
      tools: [
        { type: "function", function: { name: "search_products" } },
        { type: "function", function: { name: "create_draft_quote" } },
        { type: "function", function: { name: "request_send_quote" } },
      ],
      allowedToolKeys: [
        "search_products",
        "create_draft_quote",
        "request_send_quote",
        "get_product_details",
      ],
      entityMemory: memory.entityMemory,
      catalogFocus: memory.catalogFocus,
    });

    assert.deepEqual(
      traces.map((row) => row.toolKey),
      ["create_draft_quote", "request_send_quote"],
    );
    assert.equal(sendRequests.length, 1);
    assert.match(result.response.text, /مسودة عرض السعر|موافقة/);
    assert.doesNotMatch(result.response.text, /اتبعت\.|تم الإرسال|has been sent/i);
  });

  it("unexpected: quote tools disabled → honest customer reply, no silent empty fallthrough", async () => {
    const reply = await trySalesConversationTurn({
      text: "عايز عرض السعر على الكرسي",
      allowedToolKeys: ["search_products"],
      route: async () => {
        throw new Error("must not route when quote tools are missing");
      },
    });
    assert.ok(reply);
    assert.match(reply!, /مش متاح|not enabled|nicht aktiv/i);
  });

  it("unexpected: bare عرض السعر without product or focus asks for the product", async () => {
    const reply = await trySalesConversationTurn({
      text: "عرض السعر",
      allowedToolKeys: ["search_products", "create_draft_quote", "request_send_quote"],
      route: async () => {
        throw new Error("must ask for product before routing");
      },
    });
    assert.match(reply ?? "", /لأي منتج|Which product|Für welches Produkt/);
  });

  it("buy intent: عايز اشتري / Gulf variants are explicit purchase evidence", () => {
    for (const text of ["عايز اشتري", "عاوزة اشتري", "ابي اشتري", "بدي اشتري", "أبغى اشتري", "I want to buy"]) {
      assert.equal(messageHasExplicitPurchase([text]), true, text);
      const evidence = extractSalesEvidenceFromConversation([text, "01012345678"]);
      assert.equal(evidence.explicitBuyingIntent, true, text);
      assert.equal(evidence.contactAvailable, true, text);
    }
    assert.equal(messageHasExplicitPurchase(["عايز اعرف السعر"]), false);
    assert.equal(extractSalesEvidenceFromConversation(["بكام الكرسي؟"]).explicitBuyingIntent ?? false, false);
  });

  it("buy + stored product interest qualifies evidence bar for B2C", () => {
    const texts = ["اتكلمنا عن كرسي مكتب", "عايز اشتري", "رقمي 01012345678"];
    assert.equal(messageHasExplicitPurchase(texts), true);
    const evidence = extractSalesEvidenceFromConversation(texts);
    assert.equal(evidence.explicitBuyingIntent, true);
    assert.equal(evidence.contactAvailable, true);
  });

  it("draft orchestration: prepareLeadForQuote upgrades unqualified lead then drafts", async () => {
    let prepared = false;
    let createCalls = 0;
    const result = await createDraftQuoteFromVerifiedInterest(
      {
        async loadLeadForConversation() {
          return {
            leadId: LEAD,
            isQualified: prepared,
            customerId: "cust-1",
            productInterest: prepared
              ? { productId: PRODUCT.productId, productName: PRODUCT.name }
              : null,
          };
        },
        async findOpenOpportunityForLead() {
          return prepared
            ? {
                id: OPP,
                leadId: LEAD,
                currency: "EGP",
                country: null,
                market: null,
                name: "Opp",
                customerId: "cust-1",
                primaryContactName: "Omar",
                isOpen: true,
              }
            : null;
        },
        async findCurrentDraftForOpportunity() {
          return null;
        },
        async previewCatalogPrice() {
          return { unitPrice: 500, currency: "EGP", source: "global" as const };
        },
        async createDraftFromOpportunity() {
          createCalls += 1;
          return { quoteId: "quote-prep-1", quoteNumber: "Q-PREP-1", currency: "EGP", grandTotal: 500 };
        },
        async ensurePricedCatalogLine() {
          return { unitPrice: 500, currency: "EGP", grandTotal: 500, priceSource: "global" as const };
        },
        async prepareLeadForQuote() {
          prepared = true;
          return {
            ok: true as const,
            lead: {
              leadId: LEAD,
              isQualified: true,
              customerId: "cust-1",
              productInterest: { productId: PRODUCT.productId, productName: PRODUCT.name },
            },
            opportunity: {
              id: OPP,
              leadId: LEAD,
              currency: "EGP",
              country: null,
              market: null,
              name: "Opp",
              customerId: "cust-1",
              primaryContactName: "Omar",
              isOpen: true,
            },
          };
        },
      },
      {
        companyId: COMPANY,
        userId: USER,
        conversationId: CONV,
        productId: PRODUCT.productId,
      },
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(prepared, true);
    assert.equal(createCalls, 1);
    assert.equal(result.quoteNumber, "Q-PREP-1");
    assert.match(result.message, /NOT sent/i);
  });

  it("send request stays pending_human_approval and never marks sent", async () => {
    const writes: Array<Record<string, unknown>> = [];
    const result = await requestSendQuote(
      {
        async loadQuoteForCompany() {
          return {
            quoteId: "quote-e2e-1",
            quoteNumber: "Q-E2E-1",
            status: "draft",
            companyId: COMPANY,
            opportunityId: OPP,
            metadata: {},
            lineCount: 1,
          };
        },
        async findLatestDraftQuoteForConversation() {
          return { quoteId: "quote-e2e-1" };
        },
        async loadLatestSendAttempt() {
          return null;
        },
        async writeAiSendRequest(input) {
          writes.push(input.request as Record<string, unknown>);
        },
      },
      {
        companyId: COMPANY,
        userId: USER,
        conversationId: CONV,
        quoteId: "quote-e2e-1",
      },
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.sent, false);
    assert.equal(result.deliveryState, "pending_human_approval");
    assert.equal(writes[0]?.status, "pending_human_approval");
  });

  it("adversarial: price-only question is not a quote request and does not invent a send", async () => {
    assert.equal(looksLikeQuoteRequest("بكام الكرسي؟"), false);
    assert.equal(looksLikeQuoteRequest("عايز اعرف السعر"), false);
    const reply = await trySalesConversationTurn({
      text: "بكام الكرسي؟",
      allowedToolKeys: ["search_products", "create_draft_quote", "request_send_quote"],
      focusProduct: PRODUCT,
      route: async () => {
        throw new Error("price question must not enter quote turn");
      },
    });
    assert.equal(reply, null);
  });
});
