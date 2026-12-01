/**
 * Sales journey stages 1–7 (mock catalog + tools). Prices come from tool outputs.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RuntimeGatewayPort } from "../ports/runtime-ports.js";
import { buildProductEntityMemoryPatch } from "./conversation-entity-memory.js";
import { ToolCallLoopService } from "./tool-call-loop-service.js";

const ctx = {
  userId: "sales-user",
  companyId: "company-sales",
  isSuperAdmin: false,
  hasPermission: () => true,
};

const svw = {
  productId: "6ec22958-25ff-4d40-827d-fb1a96756e32",
  name: "Sprint Verify Widget",
  sku: "SVW-001",
  productType: "product",
  summary: "Verification widget",
  description: "Helps verify website integrity",
  price: { status: "listed", amount: 1500, currency: "USD", taxIncluded: true },
};

describe("sales journey assessment (mock)", () => {
  it("stage1–2: discovery then price follow-up uses entity memory SKU", async () => {
    const queries: string[] = [];
    const gateway: RuntimeGatewayPort = {
      async chatCompletion() {
        throw new Error("deterministic sales path");
      },
    };
    const service = new ToolCallLoopService({
      gateway,
      tools: {
        allowedToolKeys: () => ["search_products", "get_product_details"],
        route: async (_c, request) => {
          if (request.toolKey === "get_product_details") {
            return {
              toolKey: request.toolKey,
              executionId: "d",
              status: "succeeded",
              durationMs: 1,
              output: { success: true, products: [svw] },
            };
          }
          queries.push(String(request.input?.query ?? ""));
          return {
            toolKey: request.toolKey,
            executionId: "s",
            status: "succeeded",
            durationMs: 1,
            output: { success: true, found: true, products: [svw] },
          };
        },
      },
    });

    const discovery = await service.run({
      ctx,
      conversationId: "sales-1",
      gatewayRequest: {
        messages: [{ role: "user", content: "I want to buy Sprint Verify Widget" }],
        providerKey: "mock",
        model: "mock",
        context: { companyId: ctx.companyId, conversationId: "sales-1", userId: ctx.userId },
      },
      tools: [
        { type: "function", function: { name: "search_products" } },
        { type: "function", function: { name: "get_product_details" } },
      ],
      allowedToolKeys: ["search_products", "get_product_details"],
    });
    assert.match(discovery.response.text, /Sprint Verify Widget|SVW-001/);
    assert.match(discovery.response.text, /1500 USD/);
    assert.ok(queries.some((q) => /Sprint Verify|SVW-001/i.test(q)));

    const patch = buildProductEntityMemoryPatch({
      productId: svw.productId,
      sku: svw.sku,
      name: svw.name,
      unitPrice: 1500,
      currency: "USD",
    });

    queries.length = 0;
    const price = await service.run({
      ctx,
      conversationId: "sales-1",
      gatewayRequest: {
        messages: [
          { role: "assistant", content: discovery.response.text },
          { role: "user", content: "What's the damage?" },
        ],
        providerKey: "mock",
        model: "mock",
        context: { companyId: ctx.companyId, conversationId: "sales-1", userId: ctx.userId },
      },
      tools: [
        { type: "function", function: { name: "search_products" } },
        { type: "function", function: { name: "get_product_details" } },
      ],
      allowedToolKeys: ["search_products", "get_product_details"],
      catalogFocus: patch.catalogFocus,
      entityMemory: patch.entityMemory,
    });
    assert.equal(queries[0], "SVW-001");
    assert.match(price.response.text, /Sprint Verify Widget|SVW-001|1500/);
    assert.doesNotMatch(price.response.text, /20%|half price|خصم\s*\d+/i);
    assert.doesNotMatch(queries.join("|"), /damage/i);
  });

  it("stage3: objection does not invent a discount", async () => {
    const patch = buildProductEntityMemoryPatch({
      productId: svw.productId,
      sku: svw.sku,
      name: svw.name,
      unitPrice: 1500,
      currency: "USD",
    });
    const gateway: RuntimeGatewayPort = {
      async chatCompletion() {
        throw new Error("deterministic path");
      },
    };
    const service = new ToolCallLoopService({
      gateway,
      tools: {
        allowedToolKeys: () => ["search_products", "get_product_details"],
        route: async (_c, request) => {
          if (request.toolKey === "get_product_details") {
            return {
              toolKey: request.toolKey,
              executionId: "d",
              status: "succeeded",
              durationMs: 1,
              output: { success: true, products: [svw] },
            };
          }
          return {
            toolKey: request.toolKey,
            executionId: "s",
            status: "succeeded",
            durationMs: 1,
            output: { success: true, found: true, products: [svw] },
          };
        },
      },
    });
    const result = await service.run({
      ctx,
      conversationId: "sales-2",
      gatewayRequest: {
        messages: [{ role: "user", content: "Can I get a better deal?" }],
        providerKey: "mock",
        model: "mock",
        context: { companyId: ctx.companyId, conversationId: "sales-2", userId: ctx.userId },
      },
      tools: [
        { type: "function", function: { name: "search_products" } },
        { type: "function", function: { name: "get_product_details" } },
      ],
      allowedToolKeys: ["search_products", "get_product_details"],
      catalogFocus: patch.catalogFocus,
      entityMemory: patch.entityMemory,
    });
    assert.doesNotMatch(result.response.text, /(?:20%|50%|half\s*price|خصم\s*\d+)/i);
  });

  it("entity memory patch projects catalogFocus for hydrate compatibility", () => {
    const patch = buildProductEntityMemoryPatch({
      productId: svw.productId,
      sku: "SVW-001",
      name: "Sprint Verify Widget",
      quantity: 2,
    });
    assert.equal(patch.entityMemory.product?.primary?.sku, "SVW-001");
    assert.equal(patch.entityMemory.product?.quantity, 2);
    assert.equal(patch.catalogFocus.primary?.sku, "SVW-001");
    assert.equal(patch.entityMemory.workflow, "sales");
  });
});
