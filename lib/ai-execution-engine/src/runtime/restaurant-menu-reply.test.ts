import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ToolCallLoopService } from "./tool-call-loop-service.js";
import type { RuntimeGatewayPort } from "../ports/runtime-ports.js";

const BRIEFING = [
  "RESTAURANT BRIEFING",
  "You represent ValueOR.",
  "Published menu: available=true; items=36; categories=8.",
].join("\n");

const ctx = {
  userId: "user-1",
  companyId: "company-1",
  isSuperAdmin: false,
  hasPermission: () => true,
};

const MENU_ITEMS = Array.from({ length: 36 }, (_, index) => ({
  productId: `item-${index + 1}`,
  categoryId: `cat-${(index % 8) + 1}`,
  name: index === 0 ? "Validation Burger" : index === 1 ? "شوربة عدس" : index === 2 ? "شوربة دجاج بالعدس" : `Dish ${index + 1}`,
  price: index === 0 ? 50 : 20,
  currency: "EGP",
  description: index === 0 ? "Browser validation item" : null,
  available: true,
  hasVariants: index === 0,
  requiresVariant: index === 0,
  hasAddOns: index === 0,
}));

const MENU_REPLY = [
  "المنيو المنشور",
  ...MENU_ITEMS.flatMap((item) => [`- ${item.name}`, `  السعر: ${item.price.toFixed(2)} EGP`]),
].join("\n");

const ITEM_REPLY = [
  "Validation Burger",
  "Price: 50.00 EGP",
  "Size (required, choose 1 to 1)",
  "- Regular: base price 50.00 EGP",
  "- Large: 65.00 EGP (+15.00 EGP)",
  "- Double: 75.00 EGP (+25.00 EGP)",
  "- Triple: 90.00 EGP (+40.00 EGP)",
  "Extras (optional, up to 2)",
  "- Cheese: +10.00 EGP",
  "- Sauce: +3.00 EGP",
  "Please choose the required size and any add-ons before I add this item to the cart.",
].join("\n");

describe("restaurant menu reply presentation", () => {
  it("forces a full published browse when the model omits items, then keeps that result for a follow-up options turn", async () => {
    const routed: string[] = [];
    const gateway: RuntimeGatewayPort = {
      async chatCompletion() {
        return {
          text: "عندنا Validation Burger.",
          model: "mock-gpt",
          providerKey: "mock",
          finishReason: "stop",
          usage: { inputTokens: 8, outputTokens: 6, totalTokens: 14 },
          latencyMs: 2,
        };
      },
    };
    const loop = new ToolCallLoopService({
      gateway,
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          routed.push(req.toolKey);
          if (req.toolKey === "restaurant_get_menu_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-item",
              status: "succeeded",
              output: {
                success: true,
                currency: "EGP",
                customerReply: ITEM_REPLY,
                item: {
                  productId: "item-1",
                  name: "Validation Burger",
                  variantGroups: [{ name: "Size", options: [{ name: "Large", priceDelta: 15 }] }],
                  addOnGroups: [{ name: "Extras", options: [{ name: "Cheese", price: 10 }] }],
                },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: {
              success: true,
              currency: "EGP",
              complete: true,
              truncated: false,
              totalMatched: 36,
              categories: Array.from({ length: 8 }, (_, index) => ({ categoryId: `cat-${index + 1}`, name: `Category ${index + 1}` })),
              items: MENU_ITEMS,
              customerReply: MENU_REPLY,
            },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });

    const menuTurn = await loop.run({
      ctx,
      conversationId: "conversation-full-menu",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "ممكن أشوف المنيو؟" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-full-menu", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_get_ordering_context"],
    });

    assert.equal(routed.includes("restaurant_browse_menu"), true);
    assert.match(menuTurn.response.text, /Validation Burger/);
    assert.match(menuTurn.response.text, /Dish 36/);
    assert.match(menuTurn.response.text, /تحب تطلب إيه/);
    assert.equal(menuTurn.response.text.includes("عندنا Validation Burger."), false);

    const followUp = await loop.run({
      ctx,
      conversationId: "conversation-full-menu",
      gatewayRequest: {
        messages: [
          { role: "system", content: `${BRIEFING}\nLast published menu or item result:\n${menuTurn.response.text}` },
          { role: "user", content: "ممكن أشوف المنيو؟" },
          { role: "assistant", content: menuTurn.response.text },
          { role: "user", content: "إيه أحجام Validation Burger والإضافات؟" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-full-menu", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_get_ordering_context"],
    });

    assert.equal(routed.includes("restaurant_get_menu_item"), true);
    assert.match(followUp.response.text, /Large: 65\.00 EGP \(\+15\.00 EGP\)/);
    assert.match(followUp.response.text, /Triple: 90\.00 EGP \(\+40\.00 EGP\)/);
    assert.match(followUp.response.text, /Cheese: \+10\.00 EGP/);
    assert.match(followUp.response.text, /Sauce: \+3\.00 EGP/);
    assert.match(followUp.response.text, /required size/);
  });

  it("answers a dish order with the published item instead of an empty menu heading", async () => {
    const routed: Array<{ toolKey: string; input: Record<string, unknown> }> = [];
    const gateway: RuntimeGatewayPort = {
      async chatCompletion() {
        return {
          text: "المنيو المنشور",
          model: "mock-gpt",
          providerKey: "mock",
          finishReason: "stop",
          usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 },
          latencyMs: 1,
        };
      },
    };
    const loop = new ToolCallLoopService({
      gateway,
      tools: {
        allowedToolKeys: () => [
          "restaurant_browse_menu",
          "restaurant_get_menu_item",
          "restaurant_cart_add_item",
          "restaurant_get_ordering_context",
        ],
        route: async (_ctx, req) => {
          routed.push({ toolKey: req.toolKey, input: req.input ?? {} });
          if (req.toolKey === "restaurant_cart_add_item") {
            throw new Error("size is required before adding Validation Burger");
          }
          if (req.toolKey === "restaurant_get_menu_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-item",
              status: "succeeded",
              output: {
                success: true,
                currency: "EGP",
                customerReply: ITEM_REPLY,
                item: {
                  productId: "item-1",
                  name: "Validation Burger",
                  variantGroups: [{ name: "Size", required: true, options: [{ id: "regular", name: "Regular" }, { id: "large", name: "Large" }] }],
                  addOnGroups: [{ name: "Extras", options: [{ id: "cheese", name: "Cheese" }, { id: "sauce", name: "Sauce" }] }],
                },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          const queried = typeof req.input?.query === "string" && req.input.query.includes("validation");
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: {
              success: true,
              currency: "EGP",
              items: queried ? [] : MENU_ITEMS,
              customerReply: queried ? "المنيو المنشور" : MENU_REPLY,
              totalMatched: queried ? 0 : 36,
            },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });

    const result = await loop.run({
      ctx,
      conversationId: "conversation-dish-order",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "عايز واحد validation burger اضافه تشيز و صوص" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-dish-order", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
        { type: "function", function: { name: "restaurant_cart_add_item" } },
      ],
      allowedToolKeys: [
        "restaurant_browse_menu",
        "restaurant_get_menu_item",
        "restaurant_cart_add_item",
        "restaurant_get_ordering_context",
      ],
    });

    assert.equal(routed.some((call) => call.toolKey === "restaurant_get_menu_item"), true);
    assert.equal(routed.some((call) => call.toolKey === "restaurant_cart_add_item"), false);
    assert.match(result.response.text, /Validation Burger/);
    assert.match(result.response.text, /الكمية المطلوبة: 1/);
    assert.match(result.response.text, /تشيز/);
    assert.match(result.response.text, /صوص/);
    assert.match(result.response.text, /اختار الحجم/);
    assert.notEqual(result.response.text.trim(), "المنيو المنشور");
  });

  it("shows the full published menu when the customer asks to see the menu again", async () => {
    const routed: Array<{ toolKey: string; input: Record<string, unknown> }> = [];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "المنيو المنشور\n- تبولة",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          routed.push({ toolKey: req.toolKey, input: req.input ?? {} });
          const queried = typeof req.input?.query === "string" && req.input.query.trim().length > 0;
          return {
            toolKey: req.toolKey,
            executionId: queried ? "exec-browse-query" : "exec-browse-full",
            status: "succeeded",
            output: {
              success: true,
              currency: "EGP",
              items: queried ? [] : MENU_ITEMS,
              customerReply: queried ? "ملقيتش الصنف ده في المنيو المنشور. قول اسم الطبق، أو اطلب المنيو." : MENU_REPLY,
              totalMatched: queried ? 0 : 36,
            },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-menu-again",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "وربني المنيو تاني" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-menu-again", userId: "user-1" },
      },
      tools: [{ type: "function", function: { name: "restaurant_browse_menu" } }],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_ordering_context"],
    });
    assert.equal(routed.some((call) => call.toolKey === "restaurant_browse_menu" && !String(call.input.query ?? "").trim()), true);
    assert.equal(result.response.text.includes("ملقيتش الصنف"), false);
    assert.match(result.response.text, /شوربة عدس/);
    assert.match(result.response.text, /Validation Burger/);
  });

  it("shows the published menu when the customer only says they want to order", async () => {
    const routed: Array<{ toolKey: string; input: Record<string, unknown> }> = [];
    const gateway: RuntimeGatewayPort = {
      async chatCompletion() {
        return {
          text: ITEM_REPLY,
          model: "mock-gpt",
          providerKey: "mock",
          finishReason: "stop",
          usage: { inputTokens: 6, outputTokens: 8, totalTokens: 14 },
          latencyMs: 1,
        };
      },
    };
    const loop = new ToolCallLoopService({
      gateway,
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          routed.push({ toolKey: req.toolKey, input: req.input ?? {} });
          if (req.toolKey === "restaurant_get_menu_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-item",
              status: "succeeded",
              output: { success: true, currency: "EGP", customerReply: ITEM_REPLY, item: { productId: "item-1", name: "Validation Burger" } },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          const queried = typeof req.input?.query === "string" && req.input.query.trim().length > 0;
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: {
              success: true,
              currency: "EGP",
              items: queried ? [] : MENU_ITEMS,
              customerReply: queried ? "المنيو المنشور" : MENU_REPLY,
              totalMatched: queried ? 0 : 36,
            },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });

    const result = await loop.run({
      ctx,
      conversationId: "conversation-order-start",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "عايز واحد validation burger اضافه تشيز و صوص" },
          { role: "assistant", content: ITEM_REPLY },
          { role: "user", content: "عايز اطلب اوردر" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-order-start", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_get_ordering_context"],
    });

    assert.equal(routed.some((call) => call.toolKey === "restaurant_browse_menu" && !call.input.query), true);
    assert.match(result.response.text, /Dish 36/);
    assert.match(result.response.text, /Validation Burger/);
    assert.match(result.response.text, /تحب تطلب إيه/);
    assert.equal(result.response.text.includes("Please choose the required size"), false);
  });

  it("treats اعمل اوردر as an order start instead of an unmatched dish", async () => {
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "ملقيتش الأصناف دي في المنيو المنشور. اكتب أسماء الأطباق تاني.",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          const queried = typeof req.input?.query === "string" && req.input.query.trim().length > 0;
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: {
              success: true,
              currency: "EGP",
              items: queried ? [] : MENU_ITEMS,
              customerReply: queried ? "المنيو المنشور" : MENU_REPLY,
              totalMatched: queried ? 0 : 36,
            },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-order-start-aaamel",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "عايز اعمل اوردر" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-order-start-aaamel", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_get_ordering_context"],
    });
    assert.match(result.response.text, /Validation Burger/);
    assert.match(result.response.text, /تحب تطلب إيه/);
    assert.equal(result.response.text.includes("ملقيتش الأصناف دي"), false);
  });

  it("treats general start speech as an order start instead of unmatched dishes", async () => {
    for (const utterance of ["يلا نبداء ؟", "عايز اعمل  اوردو"]) {
      const loop = new ToolCallLoopService({
        gateway: {
          async chatCompletion() {
            return {
              text: "ملقيتش الأصناف دي في المنيو المنشور. اكتب أسماء الأطباق تاني.",
              model: "mock-gpt",
              providerKey: "mock",
              finishReason: "stop",
              usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
              latencyMs: 1,
            };
          },
        },
        tools: {
          allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_get_ordering_context"],
          route: async (_ctx, req) => {
            const queried = typeof req.input?.query === "string" && req.input.query.trim().length > 0;
            return {
              toolKey: req.toolKey,
              executionId: "exec-browse",
              status: "succeeded",
              output: {
                success: true,
                currency: "EGP",
                items: queried ? [] : MENU_ITEMS,
                customerReply: queried ? "المنيو المنشور" : MENU_REPLY,
                totalMatched: queried ? 0 : 36,
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          },
          listLlmTools: () => [],
        },
      });
      const result = await loop.run({
        ctx,
        conversationId: `conversation-general-${utterance}`,
        gatewayRequest: {
          messages: [
            { role: "system", content: BRIEFING },
            { role: "user", content: utterance },
          ],
          providerKey: "mock",
          model: "mock-gpt",
          context: { companyId: "company-1", conversationId: `conversation-general-${utterance}`, userId: "user-1" },
        },
        tools: [
          { type: "function", function: { name: "restaurant_browse_menu" } },
          { type: "function", function: { name: "restaurant_get_menu_item" } },
        ],
        allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_get_ordering_context"],
      });
      assert.match(result.response.text, /Validation Burger/);
      assert.match(result.response.text, /تحب تطلب إيه/);
      assert.equal(result.response.text.includes("ملقيتش الأصناف دي"), false);
    }
  });

  it("lists every named dish instead of reprinting the menu", async () => {
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: MENU_REPLY,
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_get_menu_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-item",
              status: "succeeded",
              output: {
                success: true,
                currency: "EGP",
                customerReply: ITEM_REPLY,
                item: {
                  productId: "item-1",
                  name: "Validation Burger",
                  variantGroups: [{ name: "Size", required: true, options: [{ id: "regular", name: "Regular" }, { id: "large", name: "Large" }] }],
                },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: { success: true, currency: "EGP", items: MENU_ITEMS, customerReply: MENU_REPLY, totalMatched: 36 },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-multi-dish",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "عايز اطلب شوربه عدس و شوربه دجاج و برجر validation" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-multi-dish", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_get_ordering_context"],
    });
    assert.match(result.response.text, /فهمت طلبك/);
    assert.match(result.response.text, /شوربة عدس/);
    assert.match(result.response.text, /شوربة دجاج بالعدس/);
    assert.match(result.response.text, /Validation Burger/);
    assert.match(result.response.text, /اختار الحجم/);
    assert.equal(result.response.text.includes("المنيو المنشور"), false);
  });

  it("matches a transliterated published dish instead of searching catalog products", async () => {
    const routed: string[] = [];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "ملقتش منتج بالوصف ده. ابعت اسم المنتج أو رمزه.",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "search_products", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          routed.push(req.toolKey);
          if (req.toolKey === "search_products") {
            throw new Error("catalog search must not run for a restaurant dish");
          }
          if (req.toolKey === "restaurant_get_menu_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-item",
              status: "succeeded",
              output: {
                success: true,
                currency: "EGP",
                customerReply: ITEM_REPLY,
                item: { productId: "item-1", name: "Validation Burger", variantGroups: [{ name: "Size", required: true, options: [{ id: "regular", name: "Regular" }, { id: "large", name: "Large" }] }] },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: { success: true, currency: "EGP", items: MENU_ITEMS, customerReply: MENU_REPLY, totalMatched: 36 },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-transliterated-dish",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "عايز فالديشن برجر" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-transliterated-dish", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
        { type: "function", function: { name: "search_products" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "search_products", "restaurant_get_ordering_context"],
    });
    assert.equal(routed.includes("search_products"), false);
    assert.match(result.response.text, /Validation Burger/);
    assert.equal(result.response.text.includes("ملقتش منتج"), false);
  });

  it("keeps a named dish order on the published item in English", async () => {
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "I can help.",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_get_menu_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-item",
              status: "succeeded",
              output: {
                success: true,
                currency: "EGP",
                customerReply: ITEM_REPLY,
                item: {
                  productId: "item-1",
                  name: "Validation Burger",
                  variantGroups: [{ name: "Size", required: true, options: [{ id: "regular", name: "Regular" }, { id: "large", name: "Large" }] }],
                },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: { success: true, currency: "EGP", items: MENU_ITEMS, customerReply: MENU_REPLY, totalMatched: 36 },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-english-dish",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "I want one validation burger with cheese and sauce" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-english-dish", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_get_ordering_context"],
    });
    assert.match(result.response.text, /Validation Burger/);
    assert.match(result.response.text, /Requested quantity: 1/);
    assert.match(result.response.text, /Which size should I add/);
  });

  it("still injects a browse tool result into the same-turn follow-up model call", async () => {
    let sawAllItems = false;
    const gateway: RuntimeGatewayPort = {
      async chatCompletion(input) {
        const toolMessage = input.messages.find((message) => message.role === "tool");
        if (!toolMessage) {
          return {
            text: "",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "tool_calls",
            usage: { inputTokens: 10, outputTokens: 0, totalTokens: 10 },
            latencyMs: 3,
            toolCalls: [{ id: "call-menu", name: "restaurant_browse_menu", arguments: {} }],
          };
        }
        sawAllItems = String(toolMessage.content).includes("Dish 36") && String(toolMessage.content).includes("Validation Burger");
        return {
          text: MENU_REPLY,
          model: "mock-gpt",
          providerKey: "mock",
          finishReason: "stop",
          usage: { inputTokens: 20, outputTokens: 12, totalTokens: 32 },
          latencyMs: 4,
        };
      },
    };
    const loop = new ToolCallLoopService({
      gateway,
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu"],
        route: async (_ctx, req) => ({
          toolKey: req.toolKey,
          executionId: "exec-browse",
          status: "succeeded",
          output: {
            success: true,
            currency: "EGP",
            items: MENU_ITEMS,
            customerReply: MENU_REPLY,
            totalMatched: 36,
          },
          durationMs: 1,
          errorCode: null,
          errorMessage: null,
        }),
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-browse-inject",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "اعرض المنيو المنشور وأسعار الأصناف" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-browse-inject", userId: "user-1" },
      },
      tools: [{ type: "function", function: { name: "restaurant_browse_menu" } }],
      allowedToolKeys: ["restaurant_browse_menu"],
    });
    assert.equal(sawAllItems, true);
    assert.match(result.response.text, /Dish 36/);
  });

  it("adds a published dish that has no sizes without asking for a size", async () => {
    const routed: Array<{ toolKey: string; input: Record<string, unknown> }> = [];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "اختار الحجم المطلوب لشوربة العدس عشان أقدر أضيفها للسلة.",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          routed.push({ toolKey: req.toolKey, input: req.input ?? {} });
          if (req.toolKey === "restaurant_get_menu_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-soup",
              status: "succeeded",
              output: {
                success: true,
                currency: "EGP",
                customerReply: "شوربة عدس\nالسعر: 20.00 EGP\nمتاح",
                item: {
                  productId: "item-2",
                  name: "شوربة عدس",
                  currency: "EGP",
                  hasVariants: false,
                  requiresVariant: false,
                  variantGroups: [],
                  addOnGroups: [],
                },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_add_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-cart",
              status: "succeeded",
              output: {
                success: true,
                cart: {
                  fulfillmentMethod: null,
                  deliveryZoneId: null,
                  deliveryAddress: null,
                  guestContact: { phone: null },
                  currency: "EGP",
                  lines: [{ productId: "item-2", name: "شوربة عدس", quantity: 1, variant: null, addOns: [], lineTotal: 20 }],
                },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: { success: true, currency: "EGP", items: MENU_ITEMS, customerReply: MENU_REPLY, totalMatched: 36 },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-soup-no-size",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "assistant", content: "اتضاف للسلة:\n- 1 × Validation Burger (تربل) + جبنه\nتحب الاستلام من الفرع ولا التوصيل؟" },
          { role: "user", content: "لسه عايز شربه عدس" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-soup-no-size", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
        { type: "function", function: { name: "restaurant_cart_add_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
    });
    assert.equal(routed.some((call) => call.toolKey === "restaurant_cart_add_item" && call.input.productId === "item-2"), true);
    assert.match(result.response.text, /شوربة عدس/);
    assert.equal(result.response.text.includes("اختار الحجم"), false);
    assert.equal(result.response.text.includes("Validation Burger"), false);
  });

  it("adds every spoken burger size instead of repeating one size and leftover cart lines", async () => {
    const cartLines: Array<Record<string, unknown>> = [
      { itemId: "old-soup", productId: "item-2", name: "شوربة عدس", quantity: 1, variant: null, addOns: [], lineTotal: 20 },
    ];
    const added: string[] = [];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "تم إضافة طلبك للسلة",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_get_menu_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-item",
              status: "succeeded",
              output: {
                success: true,
                currency: "EGP",
                customerReply: ITEM_REPLY,
                item: {
                  productId: "item-1",
                  name: "Validation Burger",
                  currency: "EGP",
                  hasVariants: true,
                  requiresVariant: true,
                  variantGroups: [{ name: "Size", required: true, options: [{ id: "triple", name: "تربل" }, { id: "double", name: "دابل" }] }],
                  addOnGroups: [{ name: "Extras", options: [{ id: "cheese", name: "جبنه" }] }],
                },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_add_item") {
            const variant = String(req.input?.variantId ?? "");
            added.push(variant);
            cartLines.push({
              itemId: `line-${added.length}`,
              productId: "item-1",
              name: "Validation Burger",
              quantity: 1,
              variant: variant === "double" || variant === "دابل" || variant === "دبل" ? "دابل" : "تربل",
              addOns: ["جبنه"],
              lineTotal: variant === "double" || variant === "دابل" || variant === "دبل" ? 85 : 100,
            });
            return {
              toolKey: req.toolKey,
              executionId: `exec-cart-${added.length}`,
              status: "succeeded",
              output: { success: true, cart: { fulfillmentMethod: null, currency: "EGP", lines: [...cartLines] } },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: { success: true, currency: "EGP", items: MENU_ITEMS, customerReply: MENU_REPLY, totalMatched: 36 },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-two-sizes",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "assistant", content: "Validation Burger\nالكمية المطلوبة: 1. اختار الحجم عشان أضيف الصنف." },
          { role: "user", content: "حجم تربل و واحد حجم دبل و اتنين اضافه جبنه" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-two-sizes", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
        { type: "function", function: { name: "restaurant_cart_add_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
    });
    assert.equal(added.length, 2);
    assert.match(result.response.text, /تربل/);
    assert.match(result.response.text, /دابل/);
    assert.equal(result.response.text.split("السلة دلوقتي")[0]?.includes("شوربة عدس"), false);
  });

  it("removes the named cart size instead of treating the cancel as a missing dish", async () => {
    const removed: string[] = [];
    let lines = [
      { itemId: "triple-1", productId: "item-1", name: "Validation Burger", quantity: 1, variant: "تربل", addOns: ["جبنه"], lineTotal: 100 },
      { itemId: "double-1", productId: "item-1", name: "Validation Burger", quantity: 1, variant: "دابل", addOns: ["جبنه"], lineTotal: 85 },
    ];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "تم إزالة حجم تربل من السلة.",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_cart_summary", "restaurant_cart_remove_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_cart_summary") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-summary",
              status: "succeeded",
              output: { success: true, cartEmpty: false, cart: { currency: "EGP", lines } },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_remove_item") {
            removed.push(String(req.input?.itemId ?? ""));
            lines = lines.filter((line) => line.itemId !== req.input?.itemId);
            return {
              toolKey: req.toolKey,
              executionId: "exec-remove",
              status: "succeeded",
              output: { success: true, cart: { currency: "EGP", lines } },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: { success: true, currency: "EGP", items: MENU_ITEMS, customerReply: MENU_REPLY, totalMatched: 36 },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-remove-triple",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "assistant", content: "اتضاف للسلة:\n- 1 × Validation Burger (تربل)\n- 1 × Validation Burger (دابل)" },
          { role: "user", content: "لا بلاش حجم تربل" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-remove-triple", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_cart_summary" } },
        { type: "function", function: { name: "restaurant_cart_remove_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_cart_summary", "restaurant_cart_remove_item", "restaurant_get_ordering_context"],
    });
    assert.deepEqual(removed, ["triple-1"]);
    assert.match(result.response.text, /شلت الصنف من السلة/);
    assert.match(result.response.text, /دابل/);
    assert.equal(result.response.text.includes("ملقيتش الأصناف دي"), false);
  });

  it("removes only one unit when the customer asks to remove one soup", async () => {
    const updates: Array<{ itemId: string; quantity: number }> = [];
    let lines = [
      { itemId: "soup-1", productId: "chicken", name: "شوربة دجاج بالعدس", quantity: 2, variant: null, addOns: [], lineTotal: 44 },
      { itemId: "lentil-1", productId: "lentil", name: "شوربة عدس", quantity: 2, variant: null, addOns: [], lineTotal: 40 },
    ];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "شلت الصنف من السلة.",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_cart_summary", "restaurant_cart_remove_item", "restaurant_cart_update_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_cart_summary") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-summary",
              status: "succeeded",
              output: { success: true, cartEmpty: false, cart: { currency: "EGP", lines } },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_update_item") {
            const quantity = Number(req.input?.quantity ?? 0);
            updates.push({ itemId: String(req.input?.itemId ?? ""), quantity });
            lines = lines.map((line) => line.itemId === req.input?.itemId ? { ...line, quantity, lineTotal: quantity * 22 } : line);
            return {
              toolKey: req.toolKey,
              executionId: "exec-update",
              status: "succeeded",
              output: { success: true, cart: { currency: "EGP", lines } },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_remove_item") {
            lines = lines.filter((line) => line.itemId !== req.input?.itemId);
            return {
              toolKey: req.toolKey,
              executionId: "exec-remove",
              status: "succeeded",
              output: { success: true, cart: { currency: "EGP", lines } },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: { success: true, currency: "EGP", items: MENU_ITEMS, customerReply: MENU_REPLY, totalMatched: 36 },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-remove-one-soup",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "assistant", content: "السلة دلوقتي فيها:\n- 2 × شوربة دجاج بالعدس — 44.00 EGP\n- 2 × شوربة عدس — 40.00 EGP" },
          { role: "user", content: "شيل واحده شربه دجاج بالعدس" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-remove-one-soup", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_cart_summary" } },
        { type: "function", function: { name: "restaurant_cart_remove_item" } },
        { type: "function", function: { name: "restaurant_cart_update_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_cart_summary", "restaurant_cart_remove_item", "restaurant_cart_update_item", "restaurant_get_ordering_context"],
    });
    assert.deepEqual(updates, [{ itemId: "soup-1", quantity: 1 }]);
    assert.match(result.response.text, /شلت واحدة من السلة/);
    assert.match(result.response.text, /1 × شوربة دجاج بالعدس/);
    assert.match(result.response.text, /2 × شوربة عدس/);
  });

  it("removes two units when the customer asks to remove two", async () => {
    const updates: Array<{ itemId: string; quantity: number }> = [];
    let lines = [
      { itemId: "burger-1", productId: "burger", name: "Validation Burger", quantity: 3, variant: "Regular", addOns: [], lineTotal: 150 },
    ];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "شلت الصنف من السلة.",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_cart_summary", "restaurant_cart_remove_item", "restaurant_cart_update_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_cart_summary") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-summary-two",
              status: "succeeded",
              output: { success: true, cartEmpty: false, cart: { currency: "EGP", lines } },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_update_item") {
            const quantity = Number(req.input?.quantity ?? 0);
            updates.push({ itemId: String(req.input?.itemId ?? ""), quantity });
            lines = lines.map((line) => line.itemId === req.input?.itemId ? { ...line, quantity, lineTotal: quantity * 50 } : line);
            return {
              toolKey: req.toolKey,
              executionId: "exec-update-two",
              status: "succeeded",
              output: { success: true, cart: { currency: "EGP", lines } },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-other-two",
            status: "succeeded",
            output: { success: true, currency: "EGP", items: [], cart: { currency: "EGP", lines } },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-remove-two-burgers",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "شيل اتنين Validation Burger" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-remove-two-burgers", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_cart_summary" } },
        { type: "function", function: { name: "restaurant_cart_remove_item" } },
        { type: "function", function: { name: "restaurant_cart_update_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_cart_summary", "restaurant_cart_remove_item", "restaurant_cart_update_item", "restaurant_get_ordering_context"],
    });
    assert.deepEqual(updates, [{ itemId: "burger-1", quantity: 1 }]);
    assert.match(result.response.text, /شلت 2 من السلة/);
    assert.match(result.response.text, /1 × Validation Burger/);
  });

  it("asks for delivery details instead of requiring a map pin", async () => {
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "من فضلك، شارك موقعك أو حط دبوس على الخريطة.",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_get_ordering_context", "restaurant_set_guest_contact", "restaurant_cart_summary"],
        route: async (_ctx, req) => ({
          toolKey: req.toolKey,
          executionId: "exec-context",
          status: "succeeded",
          output: {
            success: true,
            channel: "whatsapp",
            channelPhone: "201011404109",
            cart: { guestContact: null, lines: [{ name: "شوربة عدس", quantity: 1 }] },
          },
          durationMs: 1,
          errorCode: null,
          errorMessage: null,
        }),
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-delivery-details",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "تمام عايز توصيل" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-delivery-details", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_get_ordering_context" } },
        { type: "function", function: { name: "restaurant_set_guest_contact" } },
      ],
      allowedToolKeys: ["restaurant_get_ordering_context", "restaurant_set_guest_contact", "restaurant_cart_summary"],
    });
    assert.match(result.response.text, /الاسم/);
    assert.match(result.response.text, /201011404109/);
    assert.match(result.response.text, /العمارة/);
    assert.match(result.response.text, /الدور/);
    assert.match(result.response.text, /لوكيشن واتساب/);
    assert.equal(result.response.text.includes("دبوس"), false);
  });

  it("asks Messenger customers for a two-part name, mobile, address, building, and floor", async () => {
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "من فضلك، شارك موقعك أو حط دبوس على الخريطة.",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_get_ordering_context", "restaurant_set_guest_contact"],
        route: async (_ctx, req) => ({
          toolKey: req.toolKey,
          executionId: "exec-context",
          status: "succeeded",
          output: {
            success: true,
            channel: "messenger",
            channelPhone: null,
            cart: { guestContact: null, lines: [{ name: "شوربة عدس", quantity: 1 }] },
          },
          durationMs: 1,
          errorCode: null,
          errorMessage: null,
        }),
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-delivery-messenger",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "عايز توصيل" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-delivery-messenger", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_get_ordering_context" } },
        { type: "function", function: { name: "restaurant_set_guest_contact" } },
      ],
      allowedToolKeys: ["restaurant_get_ordering_context", "restaurant_set_guest_contact"],
    });
    assert.match(result.response.text, /الاسم ثنائي/);
    assert.match(result.response.text, /رقم الموبايل/);
    assert.match(result.response.text, /العمارة/);
    assert.match(result.response.text, /الدور/);
    assert.match(result.response.text, /لوكيشن واتساب/);
  });

  it("saves the delivery name, phone, and address after the customer sends them", async () => {
    const saved: Array<Record<string, unknown>> = [];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "تمام",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_get_ordering_context", "restaurant_set_guest_contact"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_set_guest_contact") {
            saved.push(req.input ?? {});
            return {
              toolKey: req.toolKey,
              executionId: "exec-contact",
              status: "succeeded",
              output: {
                success: true,
                guestContact: { name: req.input?.name ?? null, phone: req.input?.phone ?? null },
                deliveryAddress: req.input?.deliveryAddress ?? null,
                customerSaved: true,
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-context",
            status: "succeeded",
            output: { success: true, channel: "whatsapp", channelPhone: "201011404109", cart: { guestContact: null, lines: [{ name: "شوربة عدس", quantity: 1 }] } },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-delivery-save",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "تمام عايز توصيل" },
          { role: "assistant", content: "للتوصيل محتاج البيانات دي" },
          { role: "user", content: "عمر عبدالعزيز 201011404109 16 شارع الامام محمد عبده عمارة 3 الدور 2" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-delivery-save", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_get_ordering_context" } },
        { type: "function", function: { name: "restaurant_set_guest_contact" } },
      ],
      allowedToolKeys: ["restaurant_get_ordering_context", "restaurant_set_guest_contact"],
    });
    assert.equal(saved.length, 1);
    assert.equal(saved[0]?.phone, "201011404109");
    assert.match(String(saved[0]?.deliveryAddress ?? ""), /عمارة 3/);
    assert.match(String(saved[0]?.deliveryAddress ?? ""), /الدور 2/);
    assert.match(result.response.text, /سجلت/);
    assert.match(result.response.text, /لوكيشن واتساب/);
    assert.equal(saved[0]?.name, "عمر عبدالعزيز");
  });

  it("saves the live WhatsApp address confirmation instead of treating it as a menu order", async () => {
    const saved: Array<Record<string, unknown>> = [];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "ملقيتش الأصناف دي في المنيو المنشور. اكتب أسماء الأطباق تاني.",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_get_ordering_context", "restaurant_set_guest_contact", "restaurant_browse_menu"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_set_guest_contact") {
            saved.push(req.input ?? {});
            return {
              toolKey: req.toolKey,
              executionId: "exec-contact",
              status: "succeeded",
              output: {
                success: true,
                guestContact: { name: req.input?.name ?? null, phone: req.input?.phone ?? null },
                deliveryAddress: req.input?.deliveryAddress ?? null,
                customerSaved: true,
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_browse_menu") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-browse",
              status: "succeeded",
              output: { success: true, items: MENU_ITEMS, currency: "EGP" },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-context",
            status: "succeeded",
            output: {
              success: true,
              channel: "whatsapp",
              channelPhone: "201011404109",
              cart: { guestContact: null, lines: [{ name: "شوربة عدس", quantity: 1 }] },
            },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-delivery-live-address",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "عايز اعمل اوردر" },
          { role: "assistant", content: "للتوصيل محتاج البيانات دي:\n- الاسم\n- تأكيد رقم الموبايل اللي بتكلم منه: 201011404109\n- العنوان بالتفصيل\n- العمارة\n- الدور" },
          { role: "user", content: "عمر عبدالعزير\nنفس الرقم اللي بتكلم منه\n١٦ ش شارع النصر مدينه نصر\nعماره ١٦\nالدور الخامس" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-delivery-live-address", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_get_ordering_context" } },
        { type: "function", function: { name: "restaurant_set_guest_contact" } },
        { type: "function", function: { name: "restaurant_browse_menu" } },
      ],
      allowedToolKeys: ["restaurant_get_ordering_context", "restaurant_set_guest_contact", "restaurant_browse_menu"],
    });
    assert.equal(saved.length, 1);
    assert.equal(saved[0]?.name, "عمر عبدالعزير");
    assert.equal(saved[0]?.phone, "201011404109");
    assert.match(String(saved[0]?.deliveryAddress ?? ""), /شارع النصر/);
    assert.match(String(saved[0]?.deliveryAddress ?? ""), /عمارة 16|عماره ١٦|عمارة ١٦/);
    assert.match(String(saved[0]?.deliveryAddress ?? ""), /الدور/);
    assert.equal(result.response.text.includes("ملقيتش الأصناف"), false);
    assert.match(result.response.text, /سجلت|العنوان/);
  });

  it("does not collect delivery details after the cart expired", async () => {
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "للتوصيل محتاج البيانات دي",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_get_ordering_context", "restaurant_set_guest_contact"],
        route: async (_ctx, req) => ({
          toolKey: req.toolKey,
          executionId: "exec-context",
          status: "succeeded",
          output: { success: true, channel: "whatsapp", channelPhone: "201011404109", cart: null },
          durationMs: 1,
          errorCode: null,
          errorMessage: null,
        }),
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-delivery-expired-cart",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "تمام عايز توصيل" },
          { role: "assistant", content: "للتوصيل محتاج البيانات دي" },
          { role: "user", content: "عايز اعمل اوردر" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-delivery-expired-cart", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_get_ordering_context" } },
        { type: "function", function: { name: "restaurant_set_guest_contact" } },
      ],
      allowedToolKeys: ["restaurant_get_ordering_context", "restaurant_set_guest_contact"],
    });
    assert.match(result.response.text, /السلة السابقة انتهت|فاضية/);
    assert.equal(result.response.text.includes("للتوصيل محتاج"), false);
  });

  it("acknowledges a shared location only after the save succeeds", async () => {
    const calls: Array<{ toolKey: string; input: Record<string, unknown> }> = [];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "تمام",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_get_ordering_context", "restaurant_set_guest_contact", "restaurant_collect_location"],
        route: async (_ctx, req) => {
          calls.push({ toolKey: req.toolKey, input: req.input ?? {} });
          if (req.toolKey === "restaurant_get_ordering_context") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-context",
              status: "succeeded",
              output: {
                success: true,
                channel: "whatsapp",
                channelPhone: "201011404109",
                cart: {
                  guestContact: { name: "عمر", phone: "201011404109" },
                  deliveryAddress: { line1: "16 شارع النصر، عمارة 16، الدور 5" },
                  lines: [{ name: "شوربة عدس", quantity: 1 }],
                },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-location",
            status: "succeeded",
            output: {
              success: true,
              locationSaved: true,
              status: "COVERED",
              deliveryFee: 25,
              latitude: 30.037214279174805,
              longitude: 31.346052169799805,
            },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-delivery-location",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "تمام عايز توصيل" },
          { role: "assistant", content: "للتوصيل محتاج البيانات دي" },
          { role: "user", content: "عمر\n201011404109\n16 شارع النصر\nعمارة 16\nالدور 5" },
          { role: "assistant", content: "ابعت لوكيشن واتساب" },
          { role: "user", content: "30.037214279174805, 31.346052169799805" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-delivery-location", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_get_ordering_context" } },
        { type: "function", function: { name: "restaurant_set_guest_contact" } },
        { type: "function", function: { name: "restaurant_collect_location" } },
      ],
      allowedToolKeys: ["restaurant_get_ordering_context", "restaurant_set_guest_contact", "restaurant_collect_location"],
    });
    assert.equal(calls.some((call) => call.toolKey === "restaurant_collect_location"), true);
    assert.match(result.response.text, /استلمت اللوكيشن/);
    assert.match(result.response.text, /30\.037214279174805/);
    assert.match(result.response.text, /أكد اللوكيشن/);
    assert.doesNotMatch(result.response.text, /كاش ولا أونلاين/);
  });

  it("confirms a received location only after the customer says yes", async () => {
    const calls: Array<{ toolKey: string; input: Record<string, unknown> }> = [];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "تمام",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_get_ordering_context", "restaurant_set_guest_contact", "restaurant_collect_location"],
        route: async (_ctx, req) => {
          calls.push({ toolKey: req.toolKey, input: req.input ?? {} });
          if (req.toolKey === "restaurant_get_ordering_context") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-context",
              status: "succeeded",
              output: {
                success: true,
                channel: "whatsapp",
                channelPhone: "201011404109",
                cart: {
                  guestContact: { name: "عمر", phone: "201011404109" },
                  deliveryAddress: {
                    line1: "16 شارع النصر",
                    locationReceived: true,
                    locationConfirmed: false,
                    latitude: 30.05,
                    longitude: 31.23,
                  },
                  lines: [{ name: "شوربة عدس", quantity: 1 }],
                },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-confirm-location",
            status: "succeeded",
            output: { success: true, locationConfirmed: true, deliveryFee: 25 },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-delivery-location-yes",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "تمام عايز توصيل" },
          { role: "assistant", content: "أكد اللوكيشن ده قبل ما أستخدمه في التوصيل" },
          { role: "user", content: "نعم" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-delivery-location-yes", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_get_ordering_context" } },
        { type: "function", function: { name: "restaurant_set_guest_contact" } },
        { type: "function", function: { name: "restaurant_collect_location" } },
      ],
      allowedToolKeys: ["restaurant_get_ordering_context", "restaurant_set_guest_contact", "restaurant_collect_location"],
    });
    assert.equal(calls.some((call) => call.toolKey === "restaurant_collect_location" && call.input.confirmLocation === true), true);
    assert.match(result.response.text, /اللوكيشن اتأكد|كاش ولا أونلاين/);
  });

  it("does not claim a location was saved when the cart expired", async () => {
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "تمام",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_get_ordering_context", "restaurant_set_guest_contact", "restaurant_collect_location"],
        route: async (_ctx, req) => ({
          toolKey: req.toolKey,
          executionId: "exec-expired",
          status: "succeeded",
          output: req.toolKey === "restaurant_get_ordering_context"
            ? {
                success: true,
                channel: "whatsapp",
                channelPhone: "201011404109",
                cart: { guestContact: null, lines: [{ name: "شوربة عدس", quantity: 1 }] },
              }
            : { success: false, code: "cart_expired", locationSaved: false, cartExpired: true },
          durationMs: 1,
          errorCode: null,
          errorMessage: null,
        }),
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-delivery-location-expired",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "تمام عايز توصيل" },
          { role: "assistant", content: "للتوصيل محتاج البيانات دي" },
          { role: "user", content: "30.037214279174805, 31.346052169799805" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-delivery-location-expired", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_get_ordering_context" } },
        { type: "function", function: { name: "restaurant_set_guest_contact" } },
        { type: "function", function: { name: "restaurant_collect_location" } },
      ],
      allowedToolKeys: ["restaurant_get_ordering_context", "restaurant_set_guest_contact", "restaurant_collect_location"],
    });
    assert.match(result.response.text, /السلة السابقة انتهت/);
    assert.equal(result.response.text.includes("حفظته"), false);
  });

  it("answers an offers question with only the offered published dishes", async () => {
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: MENU_REPLY,
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => ({
          toolKey: req.toolKey,
          executionId: "exec-browse",
          status: "succeeded",
          output: {
            success: true,
            currency: "EGP",
            categories: [{ categoryId: "soups", name: "الشوربات" }],
            items: [
              { productId: "pumpkin", categoryId: "soups", name: "شوربة اليقطين", price: 3, originalPrice: 7.5, offerEnabled: true, available: true },
              { productId: "lentil", categoryId: "soups", name: "شوربة عدس", price: 20, offerEnabled: false, available: true },
            ],
            customerReply: "المنيو المنشور",
          },
          durationMs: 1,
          errorCode: null,
          errorMessage: null,
        }),
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-offers",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "عندكم عروض؟" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-offers", userId: "user-1" },
      },
      tools: [{ type: "function", function: { name: "restaurant_browse_menu" } }],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_ordering_context"],
    });
    assert.match(result.response.text, /العروض الحالية/);
    assert.match(result.response.text, /شوربة اليقطين/);
    assert.match(result.response.text, /قبل الخصم/);
    assert.equal(result.response.text.includes("شوربة عدس"), false);
  });

  it("keeps a mixed pizza and burger order instead of answering with only the last loaded dish", async () => {
    const added: string[] = [];
    const menuItems = [
      { productId: "pizza-1", name: "بيتزا مكسكية", price: 28, currency: "EGP", available: true, hasVariants: false, requiresVariant: false, hasAddOns: false },
      { productId: "item-1", name: "Validation Burger", price: 50, currency: "EGP", available: true, hasVariants: true, requiresVariant: true, hasAddOns: true },
      { productId: "crispy-1", name: "برجر تشكن كرسبي", price: 27, currency: "EGP", available: true, hasVariants: false, requiresVariant: false, hasAddOns: false },
    ];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "لإضافة Validation Burger اختار الحجم.",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_search_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_search_menu") {
            const query = String(req.input?.query ?? "");
            const items = menuItems.filter((item) => item.name.includes(query) || query.includes("بيتزا") && item.productId === "pizza-1" || query.includes("Validation") && item.productId === "item-1");
            return {
              toolKey: req.toolKey,
              executionId: `exec-search-${query}`,
              status: "succeeded",
              output: { success: true, currency: "EGP", items, customerReply: items.map((item) => item.name).join("\n"), totalMatched: items.length },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_get_menu_item") {
            const productId = String(req.input?.productId ?? "");
            const pizza = productId === "pizza-1";
            return {
              toolKey: req.toolKey,
              executionId: `exec-item-${productId}`,
              status: "succeeded",
              output: {
                success: true,
                currency: "EGP",
                customerReply: pizza ? "بيتزا مكسكية\nالسعر: 28.00 EGP\nمتاح" : ITEM_REPLY,
                item: pizza
                  ? { productId: "pizza-1", name: "بيتزا مكسكية", currency: "EGP", hasVariants: false, requiresVariant: false, variantGroups: [], addOnGroups: [] }
                  : {
                      productId: "item-1",
                      name: "Validation Burger",
                      currency: "EGP",
                      hasVariants: true,
                      requiresVariant: true,
                      variantGroups: [{ name: "Size", required: true, options: [{ id: "regular", name: "Regular" }, { id: "large", name: "Large" }] }],
                      addOnGroups: [{ name: "Extras", options: [{ id: "cheese", name: "جبنه" }, { id: "sauce", name: "صوص" }] }],
                    },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_add_item") {
            added.push(String(req.input?.productId ?? ""));
            return {
              toolKey: req.toolKey,
              executionId: `exec-cart-${added.length}`,
              status: "succeeded",
              output: {
                success: true,
                cart: {
                  currency: "EGP",
                  lines: [{ itemId: "pizza-line", productId: "pizza-1", name: "بيتزا مكسكية", quantity: 1, variant: null, addOns: [], lineTotal: 28 }],
                },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: { success: true, currency: "EGP", items: menuItems, customerReply: "المنيو المنشور", totalMatched: menuItems.length },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [
          { type: "function", function: { name: "restaurant_search_menu" } },
          { type: "function", function: { name: "restaurant_get_menu_item" } },
        ],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-mixed-pizza-burger",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "assistant", content: "المنيو المنشور" },
          { role: "user", content: "عايز واحد بيتزا مكسيكيه و واحد فالديشن برجر مع اضافه جبنه و صوص" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-mixed-pizza-burger", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_search_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
        { type: "function", function: { name: "restaurant_cart_add_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_search_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
    });
    assert.match(result.response.text, /بيتزا مكسكية/);
    assert.match(result.response.text, /Validation Burger/);
    assert.match(result.response.text, /اختار الحجم/);
    assert.deepEqual(added, ["pizza-1"]);
    assert.equal(result.response.text.trim() === "بيتزا مكسكية\nالسعر: 28.00 EGP\nمتاح", false);
  });

  it("adds triple, double, and regular burgers and keeps earlier cart lines visible", async () => {
    const added: string[] = [];
    const cartLines: Array<Record<string, unknown>> = [
      { itemId: "pizza-1", productId: "pizza-1", name: "بيتزا مارجريتا", quantity: 1, variant: null, addOns: [], lineTotal: 28 },
    ];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "تم إضافة الطلب.",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_get_menu_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-item",
              status: "succeeded",
              output: {
                success: true,
                currency: "EGP",
                customerReply: ITEM_REPLY,
                item: {
                  productId: "item-1",
                  name: "Validation Burger",
                  currency: "EGP",
                  hasVariants: true,
                  requiresVariant: true,
                  variantGroups: [{ name: "Size", required: true, options: [{ id: "regular", name: "Regular" }, { id: "double", name: "دابل" }, { id: "triple", name: "تربل" }] }],
                  addOnGroups: [{ name: "Extras", options: [{ id: "cheese", name: "جبنه" }, { id: "sauce", name: "صوص" }] }],
                },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_add_item") {
            const variant = String(req.input?.variantId ?? "");
            added.push(variant);
            const variantName = variant === "regular" || variant === "اساسي" ? "Regular" : variant === "double" || variant === "دابل" || variant === "دبل" ? "دابل" : "تربل";
            cartLines.push({
              itemId: `burger-${added.length}`,
              productId: "item-1",
              name: "Validation Burger",
              quantity: 1,
              variant: variantName,
              addOns: ["جبنه", "صوص"],
              lineTotal: 90,
            });
            return {
              toolKey: req.toolKey,
              executionId: `exec-cart-${added.length}`,
              status: "succeeded",
              output: { success: true, cart: { fulfillmentMethod: null, currency: "EGP", lines: [...cartLines] } },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: { success: true, currency: "EGP", items: MENU_ITEMS, customerReply: MENU_REPLY, totalMatched: 36 },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-three-burgers",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "assistant", content: "اتضاف للسلة:\n- 1 × بيتزا مارجريتا\nتحب تضيف حاجة تانية، ولا الاستلام من الفرع ولا التوصيل؟" },
          { role: "user", content: "برجر فالديشن تربل و وتحد دبل و واحد اساسي مع ٣ اضافات جبنه و ٣ صوص" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-three-burgers", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
        { type: "function", function: { name: "restaurant_cart_add_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
    });
    assert.equal(added.length, 3);
    assert.match(result.response.text, /تربل/);
    assert.match(result.response.text, /دابل/);
    assert.match(result.response.text, /Regular|اساسي/);
    assert.match(result.response.text, /بيتزا مارجريتا/);
    assert.match(result.response.text, /تضيف حاجة تانية/);
  });

  it("keeps burger sizes on the burger when the same order also names pizza and soup", async () => {
    const cartLines: Array<Record<string, unknown>> = [];
    const added: Array<{ productId: string; variantId: string; modifierIds: string[] }> = [];
    const menuItems = [
      { productId: "item-1", name: "Validation Burger", price: 50, currency: "EGP", available: true, hasVariants: true, requiresVariant: true, hasAddOns: true },
      { productId: "pizza-1", name: "بيتزا مارجريتا", price: 28, currency: "EGP", available: true, hasVariants: false, requiresVariant: false, hasAddOns: false },
      { productId: "item-2", name: "شوربة عدس", price: 20, currency: "EGP", available: true, hasVariants: false, requiresVariant: false, hasAddOns: false },
    ];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "تم إضافة الطلب.",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_get_menu_item") {
            const productId = String(req.input?.productId ?? "");
            const item = productId === "item-1"
              ? {
                  productId: "item-1",
                  name: "Validation Burger",
                  currency: "EGP",
                  hasVariants: true,
                  requiresVariant: true,
                  variantGroups: [{ name: "Size", required: true, options: [{ id: "regular", name: "Regular" }, { id: "double", name: "دابل" }, { id: "triple", name: "تربل" }] }],
                  addOnGroups: [{ name: "Extras", options: [{ id: "cheese", name: "جبنه" }, { id: "sauce", name: "صوص" }] }],
                }
              : {
                  productId,
                  name: productId === "pizza-1" ? "بيتزا مارجريتا" : "شوربة عدس",
                  currency: "EGP",
                  hasVariants: false,
                  requiresVariant: false,
                  variantGroups: [],
                  addOnGroups: [],
                };
            return {
              toolKey: req.toolKey,
              executionId: `exec-item-${productId}`,
              status: "succeeded",
              output: { success: true, currency: "EGP", customerReply: String(item.name), item },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_add_item") {
            const productId = String(req.input?.productId ?? "");
            const variantId = String(req.input?.variantId ?? "");
            const modifierIds = Array.isArray(req.input?.modifierIds) ? req.input.modifierIds.map((value) => String(value)) : [];
            added.push({ productId, variantId, modifierIds });
            const name = productId === "item-1" ? "Validation Burger" : productId === "pizza-1" ? "بيتزا مارجريتا" : "شوربة عدس";
            const variant = variantId === "triple" ? "تربل" : variantId === "double" ? "دابل" : variantId === "regular" ? "Regular" : null;
            cartLines.push({
              itemId: `line-${added.length}`,
              productId,
              name,
              quantity: 1,
              variant,
              addOns: modifierIds.includes("cheese") ? ["جبنه"] : [],
              lineTotal: productId === "item-1" ? 90 : productId === "pizza-1" ? 28 : 20,
            });
            return {
              toolKey: req.toolKey,
              executionId: `exec-cart-${added.length}`,
              status: "succeeded",
              output: { success: true, cart: { fulfillmentMethod: null, currency: "EGP", lines: [...cartLines] } },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: { success: true, currency: "EGP", items: menuItems, customerReply: "المنيو المنشور", totalMatched: menuItems.length },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-mixed-burger-pizza-soup",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "assistant", content: "المنيو المنشور" },
          { role: "user", content: "طيب محتاج فالديشن برجر تربل و واحد دبل و واحد اساسي و اتنين اضافه جبنه و بيتزا مرجريتا و شربه عدس" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-mixed-burger-pizza-soup", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
        { type: "function", function: { name: "restaurant_cart_add_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
    });
    assert.equal(result.response.text.includes("شوربة عدس (تربل)"), false);
    assert.equal(result.response.text.includes("شوربة عدس (دبل)"), false);
    assert.match(result.response.text, /Validation Burger \(تربل\)/);
    assert.match(result.response.text, /Validation Burger \(دابل\)/);
    assert.match(result.response.text, /بيتزا مارجريتا/);
    assert.match(result.response.text, /شوربة عدس/);
    assert.equal(added.filter((row) => row.productId === "item-1" && row.modifierIds.includes("cheese")).length, 2);
    assert.equal(added.some((row) => row.productId === "item-2" && row.modifierIds.length > 0), false);
  });

  it("answers cart contents and cart total from restaurant_cart_summary", async () => {
    for (const utterance of ["كده السله فيها ايه ؟", "كده الحساب كام ؟", "الإجمالي كام", "عندي إيه في الأوردر"]) {
      const routed: string[] = [];
      const loop = new ToolCallLoopService({
        gateway: {
          async chatCompletion() {
            return {
              text: utterance.includes("حساب") || utterance.includes("إجمالي") ? "الإجمالي 313.00 EGP" : "ملقتش منتج بالوصف ده. ابعت اسم المنتج أو رمزه.",
              model: "mock-gpt",
              providerKey: "mock",
              finishReason: "stop",
              usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
              latencyMs: 1,
            };
          },
        },
        tools: {
          allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_cart_summary", "search_products", "restaurant_get_ordering_context"],
          route: async (_ctx, req) => {
            routed.push(req.toolKey);
            if (req.toolKey === "search_products" || req.toolKey === "restaurant_browse_menu") {
              throw new Error(`${req.toolKey} must not run for a cart question`);
            }
            return {
              toolKey: req.toolKey,
              executionId: "exec-cart",
              status: "succeeded",
              output: {
                success: true,
                cartEmpty: false,
                customerReply: "السلة دلوقتي فيها:\n- 3 × Validation Burger\n\nالإجمالي: 313.00 EGP",
                cart: { currency: "EGP", total: 313, lines: [{ name: "Validation Burger", quantity: 3, variant: "تربل", addOns: ["جبنه"], lineTotal: 300 }] },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          },
          listLlmTools: () => [],
        },
      });
      const result = await loop.run({
        ctx,
        conversationId: `conversation-cart-${utterance}`,
        gatewayRequest: {
          messages: [
            { role: "system", content: BRIEFING },
            { role: "user", content: utterance },
          ],
          providerKey: "mock",
          model: "mock-gpt",
          context: { companyId: "company-1", conversationId: `conversation-cart-${utterance}`, userId: "user-1" },
        },
        tools: [
          { type: "function", function: { name: "restaurant_browse_menu" } },
          { type: "function", function: { name: "restaurant_cart_summary" } },
          { type: "function", function: { name: "search_products" } },
        ],
        allowedToolKeys: ["restaurant_browse_menu", "restaurant_cart_summary", "search_products", "restaurant_get_ordering_context"],
      });
      assert.equal(routed.includes("restaurant_cart_summary"), true, utterance);
      assert.equal(routed.includes("search_products"), false, utterance);
      assert.match(result.response.text, /313\.00 EGP/);
      assert.equal(result.response.text.includes("ملقيتش الأصناف دي"), false);
      assert.equal(result.response.text.includes("ملقتش منتج بالوصف ده"), false);
    }
  });

  it("reports the quantity added this turn when soup is added onto an existing line", async () => {
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "تم الإضافة",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_get_menu_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-soup",
              status: "succeeded",
              output: {
                success: true,
                currency: "EGP",
                customerReply: "شوربة عدس",
                item: { productId: "item-2", name: "شوربة عدس", currency: "EGP", hasVariants: false, requiresVariant: false, variantGroups: [], addOnGroups: [] },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_add_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-cart",
              status: "succeeded",
              output: {
                success: true,
                cart: {
                  currency: "EGP",
                  lines: [{ itemId: "soup-1", productId: "item-2", name: "شوربة عدس", quantity: 4, variant: null, addOns: [], lineTotal: 80 }],
                },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: { success: true, currency: "EGP", items: MENU_ITEMS, customerReply: MENU_REPLY, totalMatched: 36 },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-soup-delta",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "assistant", content: "السلة دلوقتي فيها:\n- 3 × شوربة عدس" },
          { role: "user", content: "لسه عايز شربه عدس" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-soup-delta", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
        { type: "function", function: { name: "restaurant_cart_add_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
    });
    assert.match(result.response.text, /1 × شوربة عدس/);
    assert.match(result.response.text, /4 × شوربة عدس/);
    const addedSection = result.response.text.split("السلة دلوقتي")[0] ?? "";
    assert.match(addedSection, /1 × شوربة عدس — 20\.00 EGP/);
    assert.equal(addedSection.includes("80.00"), false);
  });

  it("adds only the soups named after a chicken-soup browse that also returned sambosa", async () => {
    const added: string[] = [];
    const cartLines: Array<Record<string, unknown>> = [
      { itemId: "lentil-1", productId: "item-2", name: "شوربة عدس", quantity: 1, variant: null, addOns: [], lineTotal: 20 },
    ];
    const fullMenu = [
      ...MENU_ITEMS,
      { productId: "sambosa-1", categoryId: "cat-5", name: "سمبوسة دجاج", price: 20, currency: "EGP", description: null, available: true, hasVariants: false, requiresVariant: false, hasAddOns: false },
    ];
    const filtered = fullMenu.filter((item) => item.productId === "item-3" || item.productId === "item-2" || item.productId === "sambosa-1");
    let modelCalls = 0;
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          modelCalls += 1;
          if (modelCalls === 1) {
            return {
              text: "",
              model: "mock-gpt",
              providerKey: "mock",
              finishReason: "tool_calls",
              toolCalls: [{ id: "call-browse", name: "restaurant_browse_menu", arguments: { query: "شوربة دجاج" } }],
              usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
              latencyMs: 1,
            };
          }
          return {
            text: "تم إضافة:\n- شوربة عدس — 20.00 EGP\n- شوربة دجاج بالعدس — 22.00 EGP",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_browse_menu") {
            const query = String(req.input?.query ?? "").trim();
            const items = query ? filtered : fullMenu;
            return {
              toolKey: req.toolKey,
              executionId: query ? "exec-browse-query" : "exec-browse-full",
              status: "succeeded",
              output: { success: true, currency: "EGP", items, customerReply: MENU_REPLY, totalMatched: items.length },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_get_menu_item") {
            const productId = String(req.input?.productId ?? "");
            const item = fullMenu.find((row) => row.productId === productId);
            return {
              toolKey: req.toolKey,
              executionId: `exec-item-${productId}`,
              status: "succeeded",
              output: {
                success: true,
                currency: "EGP",
                item: { productId, name: item?.name ?? "", currency: "EGP", price: item?.price ?? 20, hasVariants: false, requiresVariant: false, variantGroups: [], addOnGroups: [] },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_add_item") {
            const productId = String(req.input?.productId ?? "");
            added.push(productId);
            const item = fullMenu.find((row) => row.productId === productId);
            const existing = cartLines.find((line) => line.productId === productId);
            if (existing) {
              existing.quantity = Number(existing.quantity) + 1;
              existing.lineTotal = Number(existing.quantity) * Number(item?.price ?? 20);
            } else {
              cartLines.push({
                itemId: `${productId}-line`,
                productId,
                name: item?.name ?? "",
                quantity: 1,
                variant: null,
                addOns: [],
                lineTotal: item?.price ?? 20,
              });
            }
            return {
              toolKey: req.toolKey,
              executionId: `exec-cart-${productId}`,
              status: "succeeded",
              output: { success: true, cart: { currency: "EGP", lines: cartLines.map((line) => ({ ...line })) } },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-other",
            status: "succeeded",
            output: { success: true },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-soup-sambosa",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "assistant", content: "اتضاف للسلة:\n- 1 × شوربة عدس — 20.00 EGP" },
          { role: "user", content: "عايز كمان شربه عدس و شربه دجاج" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-soup-sambosa", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
        { type: "function", function: { name: "restaurant_cart_add_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
    });
    assert.deepEqual(added.sort(), ["item-2", "item-3"]);
    assert.equal(result.response.text.includes("سمبوسة"), false);
    assert.match(result.response.text, /شوربة دجاج بالعدس/);
    assert.match(result.response.text, /شوربة عدس/);
    const addedSection = result.response.text.split("السلة دلوقتي")[0] ?? "";
    assert.match(addedSection, /1 × شوربة عدس — 20\.00 EGP/);
    assert.equal(addedSection.includes("40.00"), false);
  });

  it("does not add another chicken soup when the customer asks to replace it with plain chicken soup", async () => {
    const added: string[] = [];
    const removed: string[] = [];
    const menuItems = [
      ...MENU_ITEMS,
      { productId: "sambosa-1", categoryId: "cat-5", name: "سمبوسة دجاج", price: 20, currency: "EGP", description: null, available: true, hasVariants: false, requiresVariant: false, hasAddOns: false },
    ];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "فيه نوع واحد من شوربة الدجاج بالعدس في المنيو، بس مش موجودة شوربة دجاج فقط.",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_cart_summary", "restaurant_cart_remove_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_browse_menu") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-browse-full",
              status: "succeeded",
              output: { success: true, currency: "EGP", items: menuItems, customerReply: MENU_REPLY, totalMatched: menuItems.length },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_summary") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-summary",
              status: "succeeded",
              output: {
                success: true,
                cart: {
                  currency: "EGP",
                  lines: [{ itemId: "chicken-1", productId: "item-3", name: "شوربة دجاج بالعدس", quantity: 1, variant: null, addOns: [], lineTotal: 22 }],
                },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_add_item") added.push(String(req.input?.productId ?? ""));
          if (req.toolKey === "restaurant_cart_remove_item") removed.push(String(req.input?.itemId ?? ""));
          return {
            toolKey: req.toolKey,
            executionId: "exec-other",
            status: "succeeded",
            output: { success: true },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-replace-soup",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "assistant", content: "السلة دلوقتي فيها:\n- 1 × شوربة دجاج بالعدس" },
          { role: "user", content: "بدل شربه الدجاج بالعدس بشربه دجاج فقط" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-replace-soup", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_cart_summary" } },
        { type: "function", function: { name: "restaurant_cart_remove_item" } },
        { type: "function", function: { name: "restaurant_cart_add_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_cart_summary", "restaurant_cart_remove_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
    });
    assert.deepEqual(added, []);
    assert.deepEqual(removed, []);
    assert.equal(result.response.text.includes("اتضاف للسلة"), false);
    assert.match(result.response.text, /مش موجود في المنيو المنشور/);
    assert.match(result.response.text, /شوربة دجاج بالعدس/);
    assert.match(result.response.text, /السلة ما اتغيرتش/);
  });

  it("reports the quantity added to an empty cart", async () => {
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "تم الإضافة",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_get_menu_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-soup",
              status: "succeeded",
              output: {
                success: true,
                currency: "EGP",
                customerReply: "شوربة عدس",
                item: { productId: "item-2", name: "شوربة عدس", currency: "EGP", hasVariants: false, requiresVariant: false, variantGroups: [], addOnGroups: [] },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_add_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-cart",
              status: "succeeded",
              output: {
                success: true,
                cart: {
                  currency: "EGP",
                  lines: [{ itemId: "soup-1", productId: "item-2", name: "شوربة عدس", quantity: 1, variant: null, addOns: [], lineTotal: 20 }],
                },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: { success: true, currency: "EGP", items: MENU_ITEMS, customerReply: MENU_REPLY, totalMatched: 36 },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-soup-empty",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "لسه عايز شربه عدس" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-soup-empty", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
        { type: "function", function: { name: "restaurant_cart_add_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
    });
    assert.match(result.response.text, /1 × شوربة عدس/);
    assert.equal(result.response.text.includes("4 × شوربة عدس"), false);
  });

  it("reconciles cheese onto only two burger lines and can reduce cheese already on all three", async () => {
    const lines = [
      { itemId: "triple-1", productId: "item-1", name: "Validation Burger", quantity: 1, variant: "تربل", variantId: "triple", addOns: ["جبنه"], modifierIds: ["cheese"], lineTotal: 100 },
      { itemId: "double-1", productId: "item-1", name: "Validation Burger", quantity: 1, variant: "دابل", variantId: "double", addOns: ["جبنه"], modifierIds: ["cheese"], lineTotal: 85 },
      { itemId: "regular-1", productId: "item-1", name: "Validation Burger", quantity: 1, variant: "Regular", variantId: "regular", addOns: ["جبنه"], modifierIds: ["cheese"], lineTotal: 60 },
    ];
    const updates: Array<Record<string, unknown>> = [];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "تم تعديل الإضافات",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_summary", "restaurant_cart_update_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_get_menu_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-item",
              status: "succeeded",
              output: {
                success: true,
                item: {
                  productId: "item-1",
                  name: "Validation Burger",
                  variantGroups: [{ name: "Size", required: true, options: [{ id: "regular", name: "Regular" }, { id: "double", name: "دابل" }, { id: "triple", name: "تربل" }] }],
                  addOnGroups: [{ name: "Extras", options: [{ id: "cheese", name: "جبنه" }, { id: "sauce", name: "صوص" }] }],
                },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_update_item") {
            updates.push(req.input ?? {});
            const line = lines.find((row) => row.itemId === req.input?.itemId);
            if (line) {
              line.modifierIds = Array.isArray(req.input?.modifierIds) ? req.input.modifierIds.map((value) => String(value)) : line.modifierIds;
              line.addOns = line.modifierIds.includes("cheese") ? ["جبنه"] : [];
            }
            return {
              toolKey: req.toolKey,
              executionId: "exec-update",
              status: "succeeded",
              output: { success: true, cart: { currency: "EGP", total: 245, lines: lines.map((line) => ({ ...line })) } },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_summary") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-summary",
              status: "succeeded",
              output: { success: true, cart: { currency: "EGP", total: 265, lines: lines.map((line) => ({ ...line })) } },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: { success: true, currency: "EGP", items: MENU_ITEMS, customerReply: MENU_REPLY, totalMatched: 36 },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-cheese-two",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "assistant", content: "Validation Burger" },
          { role: "user", content: "اتنين اضافه جبنه" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-cheese-two", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
        { type: "function", function: { name: "restaurant_cart_summary" } },
        { type: "function", function: { name: "restaurant_cart_update_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_summary", "restaurant_cart_update_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
    });
    assert.equal(lines.filter((line) => line.modifierIds.includes("cheese")).length, 2);
    assert.equal(updates.length > 0, true);
    assert.match(result.response.text, /Validation Burger/);
    assert.equal(result.response.text.includes("ملقيتش الأصناف دي"), false);
  });

  it("applies cheese to only two of three burger lines and leaves the cart total from the backend", async () => {
    const lines = [
      { itemId: "triple-1", productId: "item-1", name: "Validation Burger", quantity: 1, variant: "تربل", variantId: "triple", addOns: [] as string[], modifierIds: [] as string[], lineTotal: 90 },
      { itemId: "double-1", productId: "item-1", name: "Validation Burger", quantity: 1, variant: "دابل", variantId: "double", addOns: [] as string[], modifierIds: [] as string[], lineTotal: 75 },
      { itemId: "regular-1", productId: "item-1", name: "Validation Burger", quantity: 1, variant: "Regular", variantId: "regular", addOns: [] as string[], modifierIds: [] as string[], lineTotal: 50 },
    ];
    const cartTotal = () => lines.reduce((sum, line) => sum + line.lineTotal, 0);
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "تم تعديل الإضافات",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_summary", "restaurant_cart_update_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_get_menu_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-item",
              status: "succeeded",
              output: {
                success: true,
                item: {
                  productId: "item-1",
                  name: "Validation Burger",
                  variantGroups: [{ name: "Size", required: true, options: [{ id: "regular", name: "Regular" }, { id: "double", name: "دابل" }, { id: "triple", name: "تربل" }] }],
                  addOnGroups: [{ name: "Extras", options: [{ id: "cheese", name: "جبنه" }, { id: "sauce", name: "صوص" }] }],
                },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_update_item") {
            const line = lines.find((row) => row.itemId === req.input?.itemId);
            if (line) {
              const hadCheese = line.modifierIds.includes("cheese");
              line.modifierIds = Array.isArray(req.input?.modifierIds) ? req.input.modifierIds.map((value) => String(value)) : line.modifierIds;
              line.addOns = line.modifierIds.includes("cheese") ? ["جبنه"] : [];
              if (!hadCheese && line.modifierIds.includes("cheese")) line.lineTotal += 10;
              if (hadCheese && !line.modifierIds.includes("cheese")) line.lineTotal -= 10;
            }
            return {
              toolKey: req.toolKey,
              executionId: "exec-update",
              status: "succeeded",
              output: { success: true, cart: { currency: "EGP", total: cartTotal(), lines: lines.map((line) => ({ ...line })) } },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_summary") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-summary",
              status: "succeeded",
              output: { success: true, cart: { currency: "EGP", total: cartTotal(), lines: lines.map((line) => ({ ...line })) } },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: { success: true, currency: "EGP", items: MENU_ITEMS, customerReply: MENU_REPLY, totalMatched: 36 },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const runOnce = () => loop.run({
      ctx,
      conversationId: "conversation-cheese-apply-two",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "assistant", content: "Validation Burger" },
          { role: "user", content: "اتنين اضافه جبنه" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-cheese-apply-two", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
        { type: "function", function: { name: "restaurant_cart_summary" } },
        { type: "function", function: { name: "restaurant_cart_update_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_summary", "restaurant_cart_update_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
    });
    const first = await runOnce();
    assert.equal(lines.filter((line) => line.modifierIds.includes("cheese")).length, 2);
    assert.equal(cartTotal(), 235);
    assert.match(first.response.text, /235\.00 EGP/);
    const second = await runOnce();
    assert.equal(lines.filter((line) => line.modifierIds.includes("cheese")).length, 2);
    assert.equal(cartTotal(), 235);
    assert.match(second.response.text, /235\.00 EGP/);
  });

  it("does not create an order from a model confirmation without an explicit latest yes", async () => {
    const routed: string[] = [];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion(input) {
          const sawTool = input.messages.some((message) => message.role === "tool");
          if (!sawTool) {
            return {
              text: "",
              model: "mock-gpt",
              providerKey: "mock",
              finishReason: "tool_calls",
              usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
              latencyMs: 1,
              toolCalls: [{ id: "call-confirm", name: "restaurant_confirm_order", arguments: { customerConfirmed: true, paymentMethod: "cash" } }],
            };
          }
          return {
            text: "تم تأكيد الطلب",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_confirm_order", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          routed.push(req.toolKey);
          throw new Error("confirm must not run without an explicit yes");
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-confirm-missing",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "كاش" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-confirm-missing", userId: "user-1" },
      },
      tools: [{ type: "function", function: { name: "restaurant_confirm_order" } }],
      allowedToolKeys: ["restaurant_confirm_order", "restaurant_get_ordering_context"],
    });
    assert.equal(routed.includes("restaurant_confirm_order"), false);
    assert.match(result.response.text, /أكد ملخص الطلب/);
    assert.equal(result.response.text.includes("تم تأكيد الطلب"), false);
  });

  it("replaces an unavailable claim when the cart add succeeds", async () => {
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "الصنف ده غير متاح",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_get_menu_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-soup",
              status: "succeeded",
              output: {
                success: true,
                item: { productId: "item-2", name: "شوربة عدس", available: true, hasVariants: false, requiresVariant: false, variantGroups: [], addOnGroups: [] },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_cart_add_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-cart",
              status: "succeeded",
              output: {
                success: true,
                cart: { currency: "EGP", lines: [{ productId: "item-2", name: "شوربة عدس", quantity: 1, variant: null, addOns: [], lineTotal: 20 }] },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: { success: true, currency: "EGP", items: MENU_ITEMS, customerReply: MENU_REPLY, totalMatched: 36 },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-available-soup",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "لسه عايز شربه عدس" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-available-soup", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
        { type: "function", function: { name: "restaurant_cart_add_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
    });
    assert.match(result.response.text, /شوربة عدس/);
    assert.equal(result.response.text.includes("غير متاح"), false);
  });

  it("explains a backend rejection when the cart add fails", async () => {
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion(input) {
          const sawTool = input.messages.some((message) => message.role === "tool");
          if (!sawTool) {
            return {
              text: "",
              model: "mock-gpt",
              providerKey: "mock",
              finishReason: "tool_calls",
              usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
              latencyMs: 1,
              toolCalls: [{ id: "call-add", name: "restaurant_cart_add_item", arguments: { productId: "item-2", quantity: 1 } }],
            };
          }
          return {
            text: "هقترح عليك بيتزا بدلها",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_cart_add_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-cart",
              status: "succeeded",
              output: { success: false, code: "restaurant_item_unavailable", reason: "That dish is not available at this branch." },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          if (req.toolKey === "restaurant_get_menu_item") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-soup",
              status: "succeeded",
              output: {
                success: true,
                item: { productId: "item-2", name: "شوربة عدس", available: false, hasVariants: false, requiresVariant: false, variantGroups: [], addOnGroups: [] },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: { success: true, currency: "EGP", items: MENU_ITEMS, customerReply: MENU_REPLY, totalMatched: 36 },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const failed = await loop.run({
      ctx,
      conversationId: "conversation-unavailable-soup",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "لسه عايز شربه عدس" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-unavailable-soup", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
        { type: "function", function: { name: "restaurant_cart_add_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
    });
    assert.match(failed.response.text, /not available at this branch|مش متاح|غير متاح/);
    assert.equal(failed.response.text.includes("اتضاف للسلة"), false);
  });

  it("does not put a new order's cheese onto an existing burger before the size is chosen", async () => {
    const updates: Array<Record<string, unknown>> = [];
    const loop = new ToolCallLoopService({
      gateway: {
        async chatCompletion() {
          return {
            text: "اختار الحجم",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
            latencyMs: 1,
          };
        },
      },
      tools: {
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_summary", "restaurant_cart_update_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          if (req.toolKey === "restaurant_cart_update_item") updates.push({ ...(req.input ?? {}) });
          if (req.toolKey === "restaurant_cart_summary") {
            return {
              toolKey: req.toolKey,
              executionId: "exec-summary-new-cheese",
              status: "succeeded",
              output: {
                success: true,
                cart: {
                  currency: "EGP",
                  lines: [{ itemId: "regular-1", productId: "item-1", name: "Validation Burger", quantity: 1, variant: "Regular", addOns: [], modifierIds: [], lineTotal: 50 }],
                },
              },
              durationMs: 1,
              errorCode: null,
              errorMessage: null,
            };
          }
          return {
            toolKey: req.toolKey,
            executionId: "exec-menu-new-cheese",
            status: "succeeded",
            output: {
              success: true,
              currency: "EGP",
              items: MENU_ITEMS,
              item: {
                productId: "item-1",
                name: "Validation Burger",
                variants: [{ name: "Size", options: [{ id: "regular", name: "Regular" }, { id: "triple", name: "تربل" }] }],
                addOnGroups: [{ name: "Extras", options: [{ id: "cheese", name: "جبنه" }] }],
              },
            },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    await loop.run({
      ctx,
      conversationId: "conversation-new-cheese-order",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "ضيف خمسه فلديشن برجر و اضافه ٥ جبنه" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-new-cheese-order", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_browse_menu" } },
        { type: "function", function: { name: "restaurant_get_menu_item" } },
        { type: "function", function: { name: "restaurant_cart_summary" } },
        { type: "function", function: { name: "restaurant_cart_update_item" } },
        { type: "function", function: { name: "restaurant_cart_add_item" } },
      ],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_menu_item", "restaurant_cart_summary", "restaurant_cart_update_item", "restaurant_cart_add_item", "restaurant_get_ordering_context"],
    });
    assert.deepEqual(updates, []);
  });
});
