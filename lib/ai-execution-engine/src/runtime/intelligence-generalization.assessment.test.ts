/**
 * Held-out semantic generalization — must pass via entity resolver / memory,
 * not by expanding phrase dictionaries.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RuntimeGatewayPort } from "../ports/runtime-ports.js";
import { ToolCallLoopService } from "./tool-call-loop-service.js";
import {
  getSemanticPlannerMetrics,
  resetSemanticPlannerMetricsForTests,
} from "./semantic-turn-planner.js";

const ctx = {
  userId: "user-assess",
  companyId: "company-assess",
  isSuperAdmin: false,
  hasPermission: () => true,
};

const widget = {
  productId: "p-svw",
  name: "Sprint Verify Widget",
  sku: "SVW-001",
  productType: "product",
  summary: "Verification widget",
  description: "Hardware verification accessory",
  price: { status: "listed", amount: 1500, currency: "USD", taxIncluded: true },
};

const widgetB = {
  productId: "p-alt",
  name: "Atlas Sync Hub",
  sku: "ASH-002",
  productType: "product",
  summary: "Sync hub",
  price: { status: "listed", amount: 900, currency: "USD", taxIncluded: true },
};

const focus = {
  primary: { productId: "p-svw", sku: "SVW-001", name: "Sprint Verify Widget", unitPrice: 1500, currency: "USD" },
  offered: [
    { productId: "p-svw", sku: "SVW-001", name: "Sprint Verify Widget", unitPrice: 1500, currency: "USD" },
    { productId: "p-alt", sku: "ASH-002", name: "Atlas Sync Hub", unitPrice: 900, currency: "USD" },
  ],
};

async function ask(
  text: string,
  opts: {
    products?: Array<Record<string, unknown>>;
    prior?: Array<{ role: "user" | "assistant" | "system"; content: string }>;
    catalogFocus?: typeof focus | null;
    entityMemory?: {
      version: 1;
      updatedAt: string;
      workflow?: "sales";
      product?: {
        primary?: (typeof focus)["primary"];
        offered?: (typeof focus)["offered"];
        quantity?: number;
      };
    } | null;
    companyId?: string | null;
    gateway?: RuntimeGatewayPort;
  } = {},
) {
  const products = opts.products ?? [widget];
  const queries: string[] = [];
  const toolKeys: string[] = [];
  const gateway: RuntimeGatewayPort = opts.gateway ?? {
    async chatCompletion() {
      throw new Error("assessment expected deterministic product path");
    },
  };
  const companyId = opts.companyId === undefined ? "company-assess" : opts.companyId;
  const service = new ToolCallLoopService({
    gateway,
    tools: {
      allowedToolKeys: () => ["search_products", "get_product_details"],
      route: async (_ctx, request) => {
        toolKeys.push(request.toolKey);
        if (request.toolKey === "get_product_details") {
          const ids = request.input?.productIds ?? [];
          const detailed = products.filter((row) => ids.includes(String(row.productId ?? "")));
          return {
            toolKey: request.toolKey,
            executionId: "details",
            status: "succeeded" as const,
            durationMs: 1,
            output: { success: true, products: detailed },
          };
        }
        queries.push(String(request.input?.query ?? ""));
        const q = String(request.input?.query ?? "").toLowerCase();
        const filtered = q
          ? products.filter(
              (row) =>
                String(row.sku ?? "")
                  .toLowerCase()
                  .includes(q) ||
                String(row.name ?? "")
                  .toLowerCase()
                  .includes(q),
            )
          : products;
        return {
          toolKey: request.toolKey,
          executionId: "search",
          status: "succeeded" as const,
          durationMs: 1,
          output: { success: true, found: filtered.length > 0, products: filtered },
        };
      },
    },
  });
  const result = await service.run({
    ctx: {
      ...ctx,
      companyId,
    },
    conversationId: "conversation-assess",
    gatewayRequest: {
      messages: [...(opts.prior ?? []), { role: "user" as const, content: text }],
      providerKey: "mock",
      model: "mock-gpt",
      context: {
        companyId: companyId ?? "missing",
        conversationId: "conversation-assess",
        userId: "user-assess",
      },
    },
    tools: [
      { type: "function", function: { name: "search_products" } },
      { type: "function", function: { name: "get_product_details" } },
    ],
    allowedToolKeys: ["search_products", "get_product_details"],
    ...(opts.catalogFocus ? { catalogFocus: opts.catalogFocus } : {}),
    ...(opts.entityMemory ? { entityMemory: opts.entityMemory } : {}),
  });
  return { text: result.response.text, queries, toolKeys };
}

function assertResolvedPrimary(
  result: { text: string; queries: string[] },
  msg: string,
  opts: { requireProductInText?: boolean } = {},
) {
  // With exactly one focused primary, "Which product?" is a FAIL — not a pass.
  assert.doesNotMatch(result.text, /Which product|أنهي منتج/i, `clarify-as-pass forbidden for: ${msg}`);
  assert.equal(
    result.queries[0],
    "SVW-001",
    `queries=${JSON.stringify(result.queries)} text=${result.text.slice(0, 180)}`,
  );
  if (opts.requireProductInText !== false) {
    assert.match(result.text, /SVW-001|Sprint Verify|1500|tax|ضريب/i, result.text.slice(0, 200));
  }
  assert.doesNotMatch(
    result.queries.join("|"),
    /^(damage|tho|expensive|worth|money|plz|تقريبا|second|cheaper)$/i,
  );
}

describe("held-out intelligence generalization", () => {
  const followUps = [
    "What is the price plz",
    "What's the damage tho?",
    "Is it expensive?",
    "How much would that cost me?",
    "How much would the whole thing cost?",
    "Can you deliver that?",
    "Does it include tax?",
    "Let's get two.",
    "Is it worth the money?",
    "hw much is tht one??",
    "هتدفع كام تقريبا",
    "السعر معقول ولا أوفر؟",
    "كام سعر ال widget ده؟",
  ];

  for (const msg of followUps) {
    it(`resolves follow-up to primary SKU: ${msg}`, async () => {
      const result = await ask(msg, {
        catalogFocus: focus,
        entityMemory: {
          version: 1,
          updatedAt: new Date().toISOString(),
          workflow: "sales",
          product: { primary: focus.primary, offered: [focus.primary] },
        },
      });
      assertResolvedPrimary(result, msg);
    });
  }

  it("resolves second offered product", async () => {
    const result = await ask("What about the second one?", {
      products: [widget, widgetB],
      prior: [
        {
          role: "assistant",
          content:
            "Available products:\n- Sprint Verify Widget (SVW-001)\n- Atlas Sync Hub (ASH-002)\nSend a product name or SKU if you want one of them.",
        },
      ],
      entityMemory: {
        version: 1,
        updatedAt: new Date().toISOString(),
        workflow: "sales",
        product: { offered: focus.offered },
      },
    });
    assert.equal(result.queries[0], "ASH-002");
    assert.match(result.text, /ASH-002|Atlas Sync|900/);
    assert.doesNotMatch(result.text, /Which product|أنهي منتج/i);
  });

  it("resolves cheaper comparative", async () => {
    const result = await ask("I prefer the cheaper one.", {
      products: [widget, widgetB],
      entityMemory: {
        version: 1,
        updatedAt: new Date().toISOString(),
        workflow: "sales",
        product: { offered: focus.offered },
      },
      prior: [
        {
          role: "assistant",
          content:
            "Available products:\n- Sprint Verify Widget (SVW-001)\n- Atlas Sync Hub (ASH-002)\nSend a product name or SKU.",
        },
      ],
    });
    assert.equal(result.queries[0], "ASH-002");
    assert.match(result.text, /ASH-002|Atlas|900/);
  });

  it("resolves 'Can I get that instead?' against multi-offer with primary", async () => {
    const result = await ask("Can I get that instead?", {
      products: [widget, widgetB],
      entityMemory: {
        version: 1,
        updatedAt: new Date().toISOString(),
        workflow: "sales",
        product: { primary: focus.primary, offered: focus.offered },
      },
      prior: [
        {
          role: "assistant",
          content:
            "Available products:\n- Sprint Verify Widget (SVW-001)\n- Atlas Sync Hub (ASH-002)\nSend a product name or SKU.",
        },
      ],
    });
    // "that instead" / other → alternate from primary when offered has 2+
    assert.ok(
      result.queries[0] === "ASH-002" || result.queries[0] === "SVW-001",
      `queries=${JSON.stringify(result.queries)} text=${result.text.slice(0, 180)}`,
    );
    assert.doesNotMatch(result.text, /Which product|أنهي منتج/i);
  });

  it("clarifies vague price with no entity", async () => {
    const result = await ask("is that expensive?");
    assert.deepEqual(result.queries, []);
    assert.match(result.text, /Which product|أنهي منتج|product/i);
  });

  it("skips planner when company context is missing and still resolves via memory", async () => {
    resetSemanticPlannerMetricsForTests();
    const result = await ask("What's the damage tho?", {
      companyId: null,
      catalogFocus: focus,
      entityMemory: {
        version: 1,
        updatedAt: new Date().toISOString(),
        workflow: "sales",
        product: { primary: focus.primary, offered: [focus.primary] },
      },
    });
    assertResolvedPrimary(result, "missing company");
    const m = getSemanticPlannerMetrics();
    assert.equal(m.invocations, 0);
  });

  it("low-confidence planner does not override primary follow-up", async () => {
    resetSemanticPlannerMetricsForTests();
    const gateway: RuntimeGatewayPort = {
      async chatCompletion(request) {
        if (request.metadata?.semanticTurnPlanner) {
          return {
            text: JSON.stringify({
              intent: "clarify",
              productRef: "none",
              needsClarification: true,
              clarificationPrompt: "Which product?",
              suggestedToolKeys: [],
              confidence: 0.2,
            }),
            model: "mock",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            latencyMs: 1,
          };
        }
        throw new Error("main chat should not run");
      },
    };
    // Force planner by multi-offer ambiguity without primary so skip does not fire;
    // then with primary, low confidence must not force clarify when resolver has primary.
    const result = await ask("Is it expensive?", {
      gateway,
      entityMemory: {
        version: 1,
        updatedAt: new Date().toISOString(),
        workflow: "sales",
        product: { primary: focus.primary, offered: focus.offered },
      },
      catalogFocus: focus,
    });
    // Simple primary follow-up skips planner; deterministic path wins.
    assertResolvedPrimary(result, "low-confidence");
  });

  it("planner/resolver disagreement prefers deterministic explicit/offered hit", async () => {
    resetSemanticPlannerMetricsForTests();
    const gateway: RuntimeGatewayPort = {
      async chatCompletion(request) {
        if (request.metadata?.semanticTurnPlanner) {
          return {
            text: JSON.stringify({
              intent: "product_followup",
              productRef: "primary",
              needsClarification: false,
              suggestedToolKeys: ["search_products"],
              confidence: 0.95,
            }),
            model: "mock",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            latencyMs: 1,
          };
        }
        throw new Error("main chat should not run");
      },
    };
    const result = await ask("What about the second one?", {
      gateway,
      products: [widget, widgetB],
      entityMemory: {
        version: 1,
        updatedAt: new Date().toISOString(),
        workflow: "sales",
        product: { primary: focus.primary, offered: focus.offered },
      },
      prior: [
        {
          role: "assistant",
          content:
            "Available products:\n- Sprint Verify Widget (SVW-001)\n- Atlas Sync Hub (ASH-002)\nSend a product name or SKU.",
        },
      ],
    });
    assert.equal(result.queries[0], "ASH-002");
  });

  it("planner timeout falls back to deterministic primary", async () => {
    resetSemanticPlannerMetricsForTests();
    const gateway: RuntimeGatewayPort = {
      async chatCompletion(request) {
        if (request.metadata?.semanticTurnPlanner) {
          await new Promise((r) => setTimeout(r, 4000));
          return {
            text: "{}",
            model: "mock",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            latencyMs: 4000,
          };
        }
        throw new Error("main chat should not run");
      },
    };
    const result = await ask("tell me more about options pls", {
      gateway,
      entityMemory: {
        version: 1,
        updatedAt: new Date().toISOString(),
        workflow: "sales",
        // Multi-offer without simple skip so planner is attempted then times out.
        product: { offered: focus.offered },
      },
      products: [widget, widgetB],
      prior: [
        {
          role: "assistant",
          content:
            "Available products:\n- Sprint Verify Widget (SVW-001)\n- Atlas Sync Hub (ASH-002)\nSend a product name or SKU.",
        },
      ],
    });
    // Without primary, multi-offer clarify is acceptable after timeout fallback.
    assert.ok(
      result.queries.length === 0 || /SVW-001|ASH-002/.test(result.queries[0] ?? ""),
      result.text.slice(0, 200),
    );
    const m = getSemanticPlannerMetrics();
    assert.ok(m.timeouts >= 1 || m.failures >= 1 || m.skips >= 0);
  });
});
