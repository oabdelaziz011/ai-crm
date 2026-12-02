/**
 * Phase 1 senior assessment: realistic multi-turn sales journeys.
 * Asserts tool keys used, product identity, CRM evidence honesty, and
 * human quote approval / order confirmation gates — not keyword mock success.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { messageHasExplicitPurchase } from "@workspace/ai-tool-router";
import {
  PROMPT_TEMPLATE_DEFAULT_TOOL_KEYS as SALES_TEMPLATE_TOOLS,
  resolveEntitledToolKeys,
  toolSatisfiesCommercialFeatures,
} from "../../../../artifacts/login-app/src/lib/ai-employees/utilities/ai-employee-capability-catalog.js";
import { extractSalesEvidenceFromConversation } from "../../../lead-platform/src/policies/conversation-sales-evidence.js";
import type { RuntimeGatewayPort } from "../ports/runtime-ports.js";
import { planCompoundSalesTurn } from "./compound-sales-turn-planner.js";
import {
  buildProductEntityMemoryPatch,
  resolveProductSearchQuery,
} from "./conversation-entity-memory.js";
import { looksLikeDemoRequest, looksLikeQuoteRequest } from "./sales-conversation-turn.js";
import { ToolCallLoopService } from "./tool-call-loop-service.js";

const ctx = {
  userId: "phase1-user",
  companyId: "phase1-company",
  isSuperAdmin: false,
  hasPermission: () => true,
};

const CHAIR = {
  productId: "chair-1",
  name: "كرسي مكتب",
  sku: "LOCAL-E2E-CHAIR",
  productType: "physical",
  summary: "كرسي",
  price: { status: "listed" as const, amount: 500, currency: "EGP" },
};

const SHOE = {
  productId: "shoe-1",
  name: "جزمة رياضية",
  sku: "LOCAL-E2E-SHOE",
  productType: "physical",
  summary: "جزمة",
  price: { status: "listed" as const, amount: 250, currency: "EGP" },
};

function silentGateway(): RuntimeGatewayPort {
  return {
    async chatCompletion() {
      throw new Error("Phase-1 assessment turn must stay deterministic");
    },
  };
}

describe("Phase 1 sales agent assessment (realistic multi-turn)", () => {
  it("Slice A: sales template + opportunities unlock sell-journey tools including demos", () => {
    for (const key of [
      "search_products",
      "create_draft_quote",
      "request_send_quote",
      "create_sales_order",
      "create_demo_booking",
      "qualify_lead",
    ]) {
      assert.ok(SALES_TEMPLATE_TOOLS.sales.includes(key), `sales template missing ${key}`);
    }
    const entitled = resolveEntitledToolKeys([
      "ai_employee",
      "customers",
      "leads",
      "opportunities",
      "omnichannel",
    ]);
    assert.ok(entitled.has("search_products"));
    assert.ok(entitled.has("create_demo_booking"));
    assert.equal(
      toolSatisfiesCommercialFeatures(
        "create_demo_booking",
        new Set(["ai_employee", "opportunities"]),
      ),
      true,
    );
  });

  it("multi-turn: chair → switch to shoe → identity ask never sticky-pitches chair", async () => {
    const traces: Array<{ tool: string; query?: string }> = [];
    const loop = new ToolCallLoopService({
      gateway: silentGateway(),
      tools: {
        allowedToolKeys: () => [
          "search_products",
          "get_product_details",
          "create_demo_booking",
          "escalate_to_human",
          "knowledge_search",
        ],
        route: async (_c, request) => {
          const query = String(request.input?.query ?? "");
          traces.push({ tool: request.toolKey, query });
          if (request.toolKey === "search_products") {
            const product = /جزم|جزمه|جزمة|shoe/i.test(query) ? SHOE : CHAIR;
            return {
              toolKey: request.toolKey,
              executionId: `s-${traces.length}`,
              status: "succeeded" as const,
              durationMs: 1,
              output: { success: true, found: true, products: [product] },
            };
          }
          throw new Error(`unexpected ${request.toolKey}`);
        },
      },
    });

    const turn1 = await loop.run({
      ctx,
      conversationId: "p1-multi",
      gatewayRequest: {
        messages: [{ role: "user", content: "عندك كرسي مكتب؟" }],
        providerKey: "mock",
        model: "mock",
        context: { companyId: ctx.companyId, conversationId: "p1-multi", userId: ctx.userId },
      },
      tools: [{ type: "function", function: { name: "search_products" } }],
      allowedToolKeys: [
        "search_products",
        "get_product_details",
        "create_demo_booking",
        "escalate_to_human",
      ],
    });
    assert.match(turn1.response.text, /LOCAL-E2E-CHAIR|كرسي مكتب/);
    assert.ok(traces.some((t) => t.tool === "search_products" && /كرسي/i.test(t.query ?? "")));

    const memory = buildProductEntityMemoryPatch({
      productId: CHAIR.productId,
      sku: CHAIR.sku,
      name: CHAIR.name,
      unitPrice: 500,
      currency: "EGP",
      offered: [CHAIR],
    });

    const switchQuery = resolveProductSearchQuery({
      utterance: "طيب والجزمة؟",
      utteranceQuery: "جزمة",
      primary: memory.entityMemory.product?.primary ?? null,
      offered: memory.entityMemory.product?.offered ?? [],
      stickySkuOrName: CHAIR.sku,
    });
    assert.equal(switchQuery.action, "search");
    if (switchQuery.action === "search") {
      assert.equal(switchQuery.query, "جزمة");
      assert.equal(switchQuery.reason, "fresh_distinct_product_query");
    }

    traces.length = 0;
    const turn2 = await loop.run({
      ctx,
      conversationId: "p1-multi",
      gatewayRequest: {
        messages: [
          { role: "assistant", content: `- ${CHAIR.name} (${CHAIR.sku}) — 500 EGP` },
          { role: "user", content: "طيب والجزمة؟" },
        ],
        providerKey: "mock",
        model: "mock",
        context: { companyId: ctx.companyId, conversationId: "p1-multi", userId: ctx.userId },
      },
      tools: [{ type: "function", function: { name: "search_products" } }],
      allowedToolKeys: ["search_products", "get_product_details"],
      catalogFocus: memory.catalogFocus,
      entityMemory: memory.entityMemory,
    });
    assert.match(turn2.response.text, /LOCAL-E2E-SHOE|جزمة/);
    assert.doesNotMatch(turn2.response.text, /LOCAL-E2E-CHAIR/);
    assert.ok(traces.every((t) => !/LOCAL-E2E-CHAIR/.test(t.query ?? "")));

    traces.length = 0;
    const identity = await loop.run({
      ctx,
      conversationId: "p1-multi",
      gatewayRequest: {
        messages: [
          { role: "assistant", content: `- ${SHOE.name} (${SHOE.sku})` },
          { role: "user", content: "انت مين؟" },
        ],
        providerKey: "mock",
        model: "mock",
        context: { companyId: ctx.companyId, conversationId: "p1-multi", userId: ctx.userId },
      },
      tools: [{ type: "function", function: { name: "search_products" } }],
      allowedToolKeys: ["search_products", "escalate_to_human", "knowledge_search"],
      catalogFocus: memory.catalogFocus,
    });
    assert.match(identity.response.text, /المساعد الذكي/);
    assert.deepEqual(traces, []);
    assert.doesNotMatch(identity.response.text, /LOCAL-E2E-CHAIR|LOCAL-E2E-SHOE|ملقتش/);
  });

  it("compound: price+demo sequences product tool then demo ask; never auto-books", async () => {
    const plan = planCompoundSalesTurn("كام سعر الكرسي وعاملين ديمو امتى؟");
    assert.equal(plan.isMixed, true);
    assert.ok(plan.clauses.some((c) => c.intent === "product"));
    assert.ok(plan.clauses.some((c) => c.intent === "demo"));
    assert.equal(looksLikeDemoRequest("عاملين ديمو امتى"), true);

    const traces: string[] = [];
    const loop = new ToolCallLoopService({
      gateway: silentGateway(),
      tools: {
        allowedToolKeys: () => ["search_products", "create_demo_booking", "list_demo_types"],
        route: async (_c, request) => {
          traces.push(request.toolKey);
          if (request.toolKey === "search_products") {
            return {
              toolKey: request.toolKey,
              executionId: "s1",
              status: "succeeded" as const,
              durationMs: 1,
              output: { success: true, found: true, products: [CHAIR] },
            };
          }
          throw new Error(`demo half must not route ${request.toolKey}`);
        },
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "p1-compound",
      gatewayRequest: {
        messages: [
          { role: "assistant", content: `- ${CHAIR.name} (${CHAIR.sku})` },
          { role: "user", content: "كام سعر الكرسي وعاملين ديمو امتى؟" },
        ],
        providerKey: "mock",
        model: "mock",
        context: { companyId: ctx.companyId, conversationId: "p1-compound", userId: ctx.userId },
      },
      tools: [
        { type: "function", function: { name: "search_products" } },
        { type: "function", function: { name: "create_demo_booking" } },
      ],
      allowedToolKeys: ["search_products", "create_demo_booking", "list_demo_types"],
      catalogFocus: {
        primary: { productId: CHAIR.productId, name: CHAIR.name, sku: CHAIR.sku },
        offered: [{ productId: CHAIR.productId, name: CHAIR.name, sku: CHAIR.sku }],
      },
    });
    assert.deepEqual(traces, ["search_products"]);
    assert.match(result.response.text, /500|LOCAL-E2E-CHAIR|كرسي/);
    assert.match(result.response.text, /اليوم والساعة|day and the start time|Tag und die Uhrzeit/i);
    assert.doesNotMatch(result.response.text, /تم حجز|booked|confirmed demo/i);
  });

  it("CRM honesty: price ask does not qualify; buy+contact does; quote ask is buying intent", () => {
    assert.equal(
      extractSalesEvidenceFromConversation(["بكام الكرسي؟"]).explicitBuyingIntent ?? false,
      false,
    );
    assert.equal(messageHasExplicitPurchase(["عايز اعرف السعر"]), false);
    assert.equal(looksLikeQuoteRequest("عرض سعر"), true);
    const quoteEvidence = extractSalesEvidenceFromConversation([
      "اتكلمنا عن كرسي مكتب",
      "ابعتلي عرض سعر",
      "رقمي 01012345678",
    ]);
    assert.equal(quoteEvidence.explicitBuyingIntent, true);
    assert.equal(quoteEvidence.contactAvailable, true);
    assert.equal(messageHasExplicitPurchase(["عايز اشتري"]), true);
  });

  it("quote happy path uses draft + request_send_quote (human approval), never invents sent", async () => {
    const traces: string[] = [];
    const loop = new ToolCallLoopService({
      gateway: silentGateway(),
      tools: {
        allowedToolKeys: () => ["search_products", "create_draft_quote", "request_send_quote"],
        route: async (_c, request) => {
          traces.push(request.toolKey);
          if (request.toolKey === "create_draft_quote") {
            return {
              toolKey: request.toolKey,
              executionId: "d1",
              status: "succeeded" as const,
              durationMs: 1,
              output: {
                success: true,
                quoteId: "q-1",
                quoteNumber: "Q-100",
                status: "draft",
                message: "Draft quote prepared for human review.",
              },
            };
          }
          if (request.toolKey === "request_send_quote") {
            return {
              toolKey: request.toolKey,
              executionId: "r1",
              status: "succeeded" as const,
              durationMs: 1,
              output: {
                success: true,
                status: "pending_approval",
                message: "Send request queued for a human teammate.",
              },
            };
          }
          throw new Error(`unexpected ${request.toolKey}`);
        },
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "p1-quote",
      gatewayRequest: {
        messages: [
          { role: "assistant", content: `- ${CHAIR.name} (${CHAIR.sku})` },
          { role: "user", content: "ابعتلي عرض سعر" },
        ],
        providerKey: "mock",
        model: "mock",
        context: { companyId: ctx.companyId, conversationId: "p1-quote", userId: ctx.userId },
      },
      tools: [
        { type: "function", function: { name: "create_draft_quote" } },
        { type: "function", function: { name: "request_send_quote" } },
      ],
      allowedToolKeys: ["create_draft_quote", "request_send_quote", "search_products"],
      catalogFocus: {
        primary: { productId: CHAIR.productId, name: CHAIR.name, sku: CHAIR.sku },
        offered: [{ productId: CHAIR.productId, name: CHAIR.name, sku: CHAIR.sku }],
      },
    });
    assert.ok(traces.includes("create_draft_quote"));
    assert.ok(traces.includes("request_send_quote"));
    // Honest Arabic copy says "ما اتبعتش" — assert we never claim it was already sent.
    assert.doesNotMatch(result.response.text, /تم الإرسال|sent the quote|quote was sent|already sent/i);
    assert.match(result.response.text, /مسودة|draft|موافقة|approval|pending|ما اتبعتش/i);
  });

  it("non-product / unclear turns clarify instead of pitching sticky catalog", async () => {
    const traces: string[] = [];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "placeholder",
            model: "mock",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["search_products"],
        route: async (_c, request) => {
          traces.push(request.toolKey);
          throw new Error(`must not route ${request.toolKey}`);
        },
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "p1-unclear",
      gatewayRequest: {
        messages: [
          { role: "assistant", content: `- ${CHAIR.name} (${CHAIR.sku})` },
          { role: "user", content: "عياده" },
        ],
        providerKey: "mock",
        model: "mock",
        context: { companyId: ctx.companyId, conversationId: "p1-unclear", userId: ctx.userId },
      },
      tools: [{ type: "function", function: { name: "search_products" } }],
      allowedToolKeys: ["search_products"],
      catalogFocus: {
        primary: { productId: CHAIR.productId, name: CHAIR.name, sku: CHAIR.sku },
        offered: [{ productId: CHAIR.productId, name: CHAIR.name, sku: CHAIR.sku }],
      },
    });
    assert.deepEqual(traces, []);
    assert.doesNotMatch(result.response.text, /LOCAL-E2E-CHAIR/);
    assert.match(result.response.text, /مش فاهم|وض.?ح|clarify|not sure|محتاج|how I can help/i);
  });
});
