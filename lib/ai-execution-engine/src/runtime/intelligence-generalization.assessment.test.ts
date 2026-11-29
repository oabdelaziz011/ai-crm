/**
 * Held-out semantic generalization — must pass via entity resolver / memory,
 * not by expanding phrase dictionaries.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RuntimeGatewayPort } from "../ports/runtime-ports.js";
import { ToolCallLoopService } from "./tool-call-loop-service.js";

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
  } = {},
) {
  const products = opts.products ?? [widget];
  const queries: string[] = [];
  const gateway: RuntimeGatewayPort = {
    async chatCompletion() {
      throw new Error("assessment expected deterministic product path");
    },
  };
  const service = new ToolCallLoopService({
    gateway,
    tools: {
      allowedToolKeys: () => ["search_products", "get_product_details"],
      route: async (_ctx, request) => {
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
    ctx,
    conversationId: "conversation-assess",
    gatewayRequest: {
      messages: [...(opts.prior ?? []), { role: "user" as const, content: text }],
      providerKey: "mock",
      model: "mock-gpt",
      context: {
        companyId: "company-assess",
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
  return { text: result.response.text, queries };
}

describe("held-out intelligence generalization", () => {
  const followUps = [
    "What is the price plz",
    "What's the damage tho?",
    "Is it expensive?",
    "How much would that cost me?",
    "Can you deliver that?",
    "Does it include tax?",
    "Let's get two.",
    "Is it worth the money?",
    "hw much is tht one??",
    "هتدفع كام تقريبا",
    "السعر معقول ولا أوفر؟",
  ];

  for (const msg of followUps) {
    it(`resolves follow-up without residual search: ${msg}`, async () => {
      const result = await ask(msg, {
        catalogFocus: focus,
        entityMemory: {
          version: 1,
          updatedAt: new Date().toISOString(),
          workflow: "sales",
          product: { primary: focus.primary, offered: focus.offered },
        },
      });
      assert.ok(
        result.queries[0] === "SVW-001" ||
          /SVW-001|1500|Sprint Verify|catalog|not list|مش مسج|Which product|أنهي منتج/i.test(result.text),
        `queries=${JSON.stringify(result.queries)} text=${result.text.slice(0, 180)}`,
      );
      // Residual tokens must never become the catalog search query.
      assert.doesNotMatch(result.queries.join("|"), /^(damage|tho|expensive|worth|money|plz|تقريبا)$/i);
      if (result.queries.length > 0) {
        assert.equal(result.queries[0], "SVW-001");
      }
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
    assert.ok(
      result.queries.some((q) => /ASH-002|Atlas/i.test(q)) || /ASH-002|Atlas Sync|900/.test(result.text),
      result.text.slice(0, 200),
    );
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
    assert.ok(
      result.queries.some((q) => /ASH-002|Atlas/i.test(q)) || /ASH-002|Atlas|900/.test(result.text),
      result.text.slice(0, 200),
    );
  });

  it("clarifies vague price with no entity", async () => {
    const result = await ask("is that expensive?");
    assert.deepEqual(result.queries, []);
    assert.match(result.text, /Which product|أنهي منتج|product/i);
  });
});
