import assert from "node:assert/strict";
import { describe, it, beforeEach } from "node:test";
import type { RuntimeGatewayPort } from "../ports/runtime-ports.js";
import { ToolCallLoopService } from "./tool-call-loop-service.js";
import {
  getSemanticPlannerMetrics,
  isPlannerPlanActionable,
  planSemanticTurn,
  preferDeterministicOnDisagreement,
  resetSemanticPlannerMetricsForTests,
  resolveProductQueryFromPlan,
  shouldSkipSemanticPlanner,
  validateSemanticTurnPlan,
} from "./semantic-turn-planner.js";

const svw = {
  productId: "p-svw",
  sku: "SVW-001",
  name: "Sprint Verify Widget",
  unitPrice: 1500,
  currency: "USD",
};

beforeEach(() => {
  resetSemanticPlannerMetricsForTests();
});

describe("semantic turn planner validation", () => {
  it("filters suggested tools to allowed keys and strips write tools", () => {
    const plan = validateSemanticTurnPlan(
      {
        intent: "product_followup",
        productRef: "primary",
        needsClarification: false,
        suggestedToolKeys: [
          "search_products",
          "drop_table",
          "get_product_details",
          "create_sales_order_from_conversation",
        ],
        confidence: 0.9,
      },
      ["search_products", "get_product_details", "create_sales_order_from_conversation"],
    );
    assert.ok(plan);
    assert.deepEqual(plan!.suggestedToolKeys, ["search_products", "get_product_details"]);
  });

  it("sales_confirm is never actionable authorization", () => {
    const plan = validateSemanticTurnPlan(
      {
        intent: "sales_confirm",
        productRef: "primary",
        needsClarification: false,
        suggestedToolKeys: ["search_products"],
        confidence: 0.99,
      },
      ["search_products", "create_sales_order_from_conversation"],
    );
    assert.equal(isPlannerPlanActionable(plan), false);
  });

  it("low confidence is not actionable", () => {
    const plan = validateSemanticTurnPlan(
      {
        intent: "product_followup",
        productRef: "primary",
        needsClarification: false,
        suggestedToolKeys: [],
        confidence: 0.4,
      },
      ["search_products"],
    );
    assert.equal(isPlannerPlanActionable(plan), false);
    assert.equal(
      resolveProductQueryFromPlan(plan!, {
        version: 1,
        updatedAt: new Date().toISOString(),
        product: { primary: svw },
      }),
      null,
    );
  });

  it("resolves primary product from high-confidence plan + entity memory", () => {
    const resolved = resolveProductQueryFromPlan(
      {
        intent: "product_followup",
        productRef: "primary",
        needsClarification: false,
        suggestedToolKeys: ["get_product_details"],
        confidence: 0.95,
      },
      { version: 1, updatedAt: new Date().toISOString(), product: { primary: svw } },
    );
    assert.ok(resolved && "query" in resolved);
    assert.equal((resolved as { query: string }).query, "SVW-001");
  });

  it("prefers deterministic on disagreement for explicit/offered reasons", () => {
    assert.equal(
      preferDeterministicOnDisagreement({
        planQuery: "SVW-001",
        resolverQuery: "ASH-002",
        resolverReason: "offered_ordinal",
      }),
      "ASH-002",
    );
  });

  it("skips planner without company id", () => {
    const decision = shouldSkipSemanticPlanner({
      companyId: null,
      utterance: "what's the damage",
    });
    assert.equal(decision.skip, true);
  });
});

describe("semantic planner drives tool args for unseen paraphrase", () => {
  it("uses LLM plan + entity memory instead of residual utterance tokens", async () => {
    const queries: string[] = [];
    const gateway: RuntimeGatewayPort = {
      async chatCompletion(request) {
        const isPlanner = Boolean(request.metadata?.semanticTurnPlanner);
        if (isPlanner) {
          return {
            text: JSON.stringify({
              intent: "product_followup",
              productRef: "primary",
              needsClarification: false,
              suggestedToolKeys: ["search_products", "get_product_details"],
              confidence: 0.93,
            }),
            model: "mock",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
            latencyMs: 1,
          };
        }
        throw new Error("main chat should not run when deterministic product path answers");
      },
    };
    const widget = {
      productId: "p-svw",
      name: "Sprint Verify Widget",
      sku: "SVW-001",
      productType: "product",
      summary: "Verification widget",
      price: { status: "listed", amount: 1500, currency: "USD", taxIncluded: true },
    };
    const service = new ToolCallLoopService({
      gateway,
      tools: {
        allowedToolKeys: () => ["search_products", "get_product_details"],
        route: async (_ctx, request) => {
          if (request.toolKey === "get_product_details") {
            return {
              toolKey: request.toolKey,
              executionId: "details",
              status: "succeeded",
              durationMs: 1,
              output: { success: true, products: [widget] },
            };
          }
          queries.push(String(request.input?.query ?? ""));
          return {
            toolKey: request.toolKey,
            executionId: "search",
            status: "succeeded",
            durationMs: 1,
            output: { success: true, found: true, products: [widget] },
          };
        },
      },
    });

    const result = await service.run({
      ctx: {
        userId: "u1",
        companyId: "c1",
        isSuperAdmin: false,
        hasPermission: () => true,
      },
      conversationId: "conv-plan",
      gatewayRequest: {
        messages: [{ role: "user", content: "whats the damage tho" }],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "c1", conversationId: "conv-plan", userId: "u1" },
      },
      tools: [
        { type: "function", function: { name: "search_products" } },
        { type: "function", function: { name: "get_product_details" } },
      ],
      allowedToolKeys: ["search_products", "get_product_details"],
      entityMemory: {
        version: 1,
        updatedAt: new Date().toISOString(),
        workflow: "sales",
        product: { primary: svw, offered: [svw] },
      },
      catalogFocus: { primary: svw, offered: [svw] },
    });

    assert.equal(queries[0], "SVW-001");
    assert.doesNotMatch(queries.join("|"), /damage|tho/i);
    assert.match(result.response.text, /Sprint Verify Widget|SVW-001|1500/);
  });

  it("planSemanticTurn parses gateway JSON and records metrics", async () => {
    const gateway: RuntimeGatewayPort = {
      async chatCompletion() {
        return {
          text: '{"intent":"clarify","productRef":"none","needsClarification":true,"clarificationPrompt":"Which product?","suggestedToolKeys":[],"confidence":0.4}',
          model: "mock",
          providerKey: "mock",
          finishReason: "stop",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          latencyMs: 1,
        };
      },
    };
    const plan = await planSemanticTurn({
      gateway,
      utterance: "is that expensive?",
      recentMessages: [],
      allowedToolKeys: ["search_products"],
      companyId: "c1",
      conversationId: "c",
    });
    assert.ok(plan);
    assert.equal(plan!.intent, "clarify");
    assert.equal(plan!.needsClarification, true);
    const m = getSemanticPlannerMetrics();
    assert.equal(m.invocations, 1);
    assert.equal(m.successes, 1);
    assert.ok(m.latenciesMs.length >= 1);
  });

  it("planSemanticTurn times out and returns null", async () => {
    const gateway: RuntimeGatewayPort = {
      async chatCompletion() {
        await new Promise((r) => setTimeout(r, 2000));
        return {
          text: "{}",
          model: "mock",
          providerKey: "mock",
          finishReason: "stop",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          latencyMs: 2000,
        };
      },
    };
    const plan = await planSemanticTurn({
      gateway,
      utterance: "is that expensive?",
      recentMessages: [],
      allowedToolKeys: ["search_products"],
      companyId: "c1",
      conversationId: "c",
      timeoutMs: 50,
    });
    assert.equal(plan, null);
    assert.ok(getSemanticPlannerMetrics().timeouts >= 1);
  });
});
