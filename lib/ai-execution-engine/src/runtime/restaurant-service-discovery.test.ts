import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ToolCallLoopService } from "./tool-call-loop-service.js";
import type { RuntimeGatewayPort } from "../ports/runtime-ports.js";
import {
  looksLikeRestaurantServiceDiscoveryQuestion,
  parseRestaurantServiceFlags,
  restaurantDeliveryCoverageConfirmationReply,
  restaurantServiceDiscoveryReply,
} from "./restaurant-service-discovery.js";

const BRIEFING = [
  "RESTAURANT BRIEFING",
  "You represent ValueOR.",
  "Services enabled: pickup=true; delivery=true; dineIn=false; cash=true; onlinePayment=true.",
  "Local time: 03:53 Africa/Cairo. Ordering open now: true. Schedule status: open.",
].join("\n");

const UNAVAILABLE_BRIEFING = [
  "RESTAURANT BRIEFING",
  "Restaurant configuration could not be loaded. Tell the customer the restaurant information is temporarily unavailable. Do not invent services, hours, menu items, or prices.",
].join("\n");

const ctx = {
  userId: "user-1",
  companyId: "company-1",
  isSuperAdmin: false,
  hasPermission: () => true,
};

function restaurantTools() {
  return {
    allowedToolKeys: () => ["restaurant_get_ordering_context", "restaurant_browse_menu"],
    route: async (_ctx: unknown, req: { toolKey: string }) => ({
      toolKey: req.toolKey,
      executionId: `exec-${req.toolKey}`,
      status: "succeeded",
      output: { success: true },
      durationMs: 1,
      errorCode: null,
      errorMessage: null,
    }),
    listLlmTools: () => [],
  };
}

describe("restaurant service discovery", () => {
  it("detects Egyptian Arabic and English service questions", () => {
    assert.equal(looksLikeRestaurantServiceDiscoveryQuestion("إيه الخدمات اللي عندكم؟"), true);
    assert.equal(looksLikeRestaurantServiceDiscoveryQuestion("What services do you have?"), true);
    assert.equal(looksLikeRestaurantServiceDiscoveryQuestion("ازيك"), false);
    assert.equal(looksLikeRestaurantServiceDiscoveryQuestion("بتوصلوا للقاهرة؟"), false);
    assert.equal(looksLikeRestaurantServiceDiscoveryQuestion("المطعم مفتوح دلوقتي؟"), false);
    assert.equal(looksLikeRestaurantServiceDiscoveryQuestion("ممكن أشوف المنيو؟"), false);
  });

  it("asks for coverage confirmation instead of inventing delivery for a named place", () => {
    assert.match(
      restaurantDeliveryCoverageConfirmationReply("بتوصلو في اسيوط؟") ?? "",
      /محتاجة تأكيد|لوكيشن/,
    );
    assert.match(restaurantDeliveryCoverageConfirmationReply("بتوصلو في اسيوط؟") ?? "", /اسيوط/);
    assert.match(
      restaurantDeliveryCoverageConfirmationReply("بتوصلوا للقاهرة؟") ?? "",
      /القاهرة/,
    );
    assert.doesNotMatch(
      restaurantDeliveryCoverageConfirmationReply("بتوصلوا للقاهرة؟") ?? "",
      /أيوه|بنوفر|مدينة نصر|Downtown/,
    );
    assert.equal(restaurantDeliveryCoverageConfirmationReply("بتوصلوا؟"), null);
    assert.equal(
      restaurantDeliveryCoverageConfirmationReply("بتوصلوا للقاهرة؟ 30.0444, 31.2357"),
      null,
    );
    assert.equal(
      restaurantDeliveryCoverageConfirmationReply(
        "قدّم ملخص الطلب النهائي الرسمي من المطعم قبل أي تأكيد: الفرع، الاستلام، الأصناف، الحجم، الإضافات، الكمية، رسوم التوصيل أو الاستلام، الضريبة، والإجمالي. لو محتاج الاسم والرقم: local-order-verify و 201000009941. الدفع كاش. بعد الملخص اسألني أأكد ولا لأ. أنا لسه ما أكدتش.",
      ),
      null,
    );
  });

  it("parses enabled services and payment methods from the briefing", () => {
    assert.deepEqual(parseRestaurantServiceFlags(BRIEFING), {
      pickup: true,
      delivery: true,
      dineIn: false,
      cash: true,
      onlinePayment: true,
    });
  });

  it("answers restaurant service questions from the briefing without the scheduling fallback", async () => {
    for (const phrase of ["إيه الخدمات اللي عندكم؟", "What services do you have?"]) {
      const gateway: RuntimeGatewayPort = {
        async chatCompletion() {
          throw new Error("LLM must not run for a restaurant service-discovery question with briefing");
        },
      };
      const loop = new ToolCallLoopService({ gateway, tools: restaurantTools() });
      const result = await loop.run({
        ctx,
        conversationId: "conversation-restaurant-services",
        gatewayRequest: {
          messages: [
            { role: "system", content: BRIEFING },
            { role: "user", content: phrase },
          ],
          providerKey: "mock",
          model: "mock-gpt",
          context: {
            companyId: "company-1",
            conversationId: "conversation-restaurant-services",
            userId: "user-1",
          },
        },
        tools: [
          { type: "function", function: { name: "restaurant_get_ordering_context" } },
          { type: "function", function: { name: "restaurant_browse_menu" } },
        ],
        allowedToolKeys: ["restaurant_get_ordering_context", "restaurant_browse_menu"],
      });

      assert.doesNotMatch(result.response.text, /قوليلي الخدمة اللي تحب تعرف عنها/);
      assert.match(result.response.text, /pickup|الاستلام/i);
      assert.match(result.response.text, /delivery|التوصيل/i);
      assert.match(result.response.text, /cash|كاش/i);
      assert.match(result.response.text, /online|أونلاين/i);
      assert.match(result.response.text, /dine-in|التناول في المطعم/i);
      assert.equal(result.toolExecutions.length, 0);
    }
  });

  it("does not let the model invent restaurant coverage for a named place", async () => {
    const gateway: RuntimeGatewayPort = {
      async chatCompletion() {
        throw new Error("restaurant coverage must not call the model");
      },
    };
    const loop = new ToolCallLoopService({ gateway, tools: restaurantTools() });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-restaurant-coverage",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "بتوصلوا للقاهرة؟" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: {
          companyId: "company-1",
          conversationId: "conversation-restaurant-coverage",
          userId: "user-1",
        },
      },
      tools: [
        { type: "function", function: { name: "restaurant_check_delivery_coverage" } },
        { type: "function", function: { name: "restaurant_browse_menu" } },
      ],
      allowedToolKeys: ["restaurant_check_delivery_coverage", "restaurant_browse_menu"],
    });
    assert.match(result.response.text, /محتاجة تأكيد/);
    assert.doesNotMatch(result.response.text, /أيوه، بنوفر|مدينة نصر|Downtown/);
    assert.equal(result.toolExecutions.length, 0);
  });

  it("lets restaurant service questions continue when the briefing is missing", async () => {
    let called = false;
    const gateway: RuntimeGatewayPort = {
      async chatCompletion() {
        called = true;
        return {
          text: "هراجع إعدادات المطعم من الأدوات.",
          model: "mock-gpt",
          providerKey: "mock",
          finishReason: "stop",
          usage: { inputTokens: 8, outputTokens: 6, totalTokens: 14 },
          latencyMs: 4,
        };
      },
    };
    const loop = new ToolCallLoopService({ gateway, tools: restaurantTools() });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-missing-briefing",
      gatewayRequest: {
        messages: [{ role: "user", content: "إيه الخدمات اللي عندكم؟" }],
        providerKey: "mock",
        model: "mock-gpt",
        context: {
          companyId: "company-1",
          conversationId: "conversation-missing-briefing",
          userId: "user-1",
        },
      },
      tools: [{ type: "function", function: { name: "restaurant_get_ordering_context" } }],
      allowedToolKeys: ["restaurant_get_ordering_context", "restaurant_browse_menu"],
    });

    assert.equal(called, true);
    assert.doesNotMatch(result.response.text, /قوليلي الخدمة اللي تحب تعرف عنها/);
    assert.equal(result.response.text, "هراجع إعدادات المطعم من الأدوات.");
  });

  it("does not invent services when restaurant context is unavailable", async () => {
    const reply = restaurantServiceDiscoveryReply(
      [{ role: "system", content: UNAVAILABLE_BRIEFING }],
      "إيه الخدمات اللي عندكم؟",
    );
    assert.match(String(reply), /غير متاحة مؤقتًا|temporarily unavailable/);
    assert.doesNotMatch(String(reply), /الاستلام|التوصيل|pickup|delivery/);
  });

  it("keeps scheduling service questions on the scheduling path", async () => {
    const gateway: RuntimeGatewayPort = {
      async chatCompletion() {
        throw new Error("LLM must not run for a scheduling service catalog question");
      },
    };
    const loop = new ToolCallLoopService({
      gateway,
      tools: {
        allowedToolKeys: () => ["find_next_available", "create_booking"],
        route: async () => {
          throw new Error("scheduling catalog question must not call tools");
        },
        listLlmTools: () => [],
      },
    });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-scheduling-services",
      gatewayRequest: {
        messages: [
          {
            role: "system",
            content:
              "Services:\n- عيادة: serviceId=a8a6403e-1111-4111-8111-111111111111\n- اسنان: serviceId=efbad361-2222-4222-8222-222222222222",
          },
          { role: "user", content: "ايه الخدمات اللي عندك" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: {
          companyId: "company-1",
          conversationId: "conversation-scheduling-services",
          userId: "user-1",
        },
      },
      tools: [
        { type: "function", function: { name: "find_next_available" } },
        { type: "function", function: { name: "create_booking" } },
      ],
      allowedToolKeys: ["find_next_available", "create_booking"],
    });

    assert.match(result.response.text, /الخدمات المتاحة/);
    assert.match(result.response.text, /عيادة/);
    assert.match(result.response.text, /اسنان/);
  });

  it("lets a no-tools-needed greeting reach the model", async () => {
    let called = false;
    const gateway: RuntimeGatewayPort = {
      async chatCompletion() {
        called = true;
        return {
          text: "أهلاً بيك.",
          model: "mock-gpt",
          providerKey: "mock",
          finishReason: "stop",
          usage: { inputTokens: 8, outputTokens: 3, totalTokens: 11 },
          latencyMs: 4,
        };
      },
    };
    const loop = new ToolCallLoopService({ gateway, tools: restaurantTools() });
    const result = await loop.run({
      ctx,
      conversationId: "conversation-restaurant-greeting",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "ازيك" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: {
          companyId: "company-1",
          conversationId: "conversation-restaurant-greeting",
          userId: "user-1",
        },
      },
      tools: [{ type: "function", function: { name: "restaurant_get_ordering_context" } }],
      allowedToolKeys: ["restaurant_get_ordering_context", "restaurant_browse_menu"],
    });

    assert.equal(called, true);
    assert.equal(result.response.text, "أهلاً بيك.");
    assert.equal(result.toolExecutions.length, 0);
  });
});

describe("restaurant tool execution lifecycle", () => {
  it("executes restaurant_browse_menu, injects the result, and uses it in the follow-up reply", async () => {
    const routed: string[] = [];
    let sawToolResult = false;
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
        sawToolResult = String(toolMessage.content).includes("Validation Burger");
        return {
          text: "المنيو المنشور فيه Validation Burger بسعر 50 SAR.",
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
        allowedToolKeys: () => ["restaurant_browse_menu", "restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          routed.push(req.toolKey);
          return {
            toolKey: req.toolKey,
            executionId: "exec-browse",
            status: "succeeded",
            output: {
              success: true,
              currency: "SAR",
              categories: [{ categoryId: "cat-1", name: "Burgers" }],
              items: [
                {
                  productId: "d12dd78c-2dbc-47e8-81d9-f4e995aff7aa",
                  name: "Validation Burger",
                  price: 50,
                  currency: "SAR",
                  hasVariants: true,
                  hasAddOns: true,
                },
              ],
            },
            durationMs: 2,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });

    const result = await loop.run({
      ctx,
      conversationId: "conversation-browse-menu",
      gatewayRequest: {
        messages: [
          { role: "system", content: BRIEFING },
          { role: "user", content: "اعرض المنيو المنشور وأسعار الأصناف" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-browse-menu", userId: "user-1" },
      },
      tools: [{ type: "function", function: { name: "restaurant_browse_menu" } }],
      allowedToolKeys: ["restaurant_browse_menu", "restaurant_get_ordering_context"],
    });

    assert.deepEqual(routed, ["restaurant_browse_menu"]);
    assert.equal(result.toolExecutions[0]?.toolKey, "restaurant_browse_menu");
    assert.equal(result.toolExecutions[0]?.status, "succeeded");
    assert.equal(sawToolResult, true);
    assert.match(result.response.text, /Validation Burger/);
    assert.match(result.response.text, /50/);
  });

  it("executes restaurant_get_ordering_context and injects backend services", async () => {
    const routed: string[] = [];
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
            toolCalls: [{ id: "call-context", name: "restaurant_get_ordering_context", arguments: {} }],
          };
        }
        assert.match(String(toolMessage.content), /"delivery":true/);
        return {
          text: "التوصيل والاستلام متاحين، والدفع كاش أو أونلاين.",
          model: "mock-gpt",
          providerKey: "mock",
          finishReason: "stop",
          usage: { inputTokens: 18, outputTokens: 10, totalTokens: 28 },
          latencyMs: 4,
        };
      },
    };
    const loop = new ToolCallLoopService({
      gateway,
      tools: {
        allowedToolKeys: () => ["restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          routed.push(req.toolKey);
          return {
            toolKey: req.toolKey,
            executionId: "exec-context",
            status: "succeeded",
            output: {
              success: true,
              configurationLoaded: true,
              timezone: "Africa/Cairo",
              services: {
                pickup: true,
                delivery: true,
                dineIn: false,
                cash: true,
                onlinePayment: true,
              },
            },
            durationMs: 2,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });

    const result = await loop.run({
      ctx,
      conversationId: "conversation-ordering-context",
      gatewayRequest: {
        messages: [
          { role: "system", content: "Answer restaurant questions from tools." },
          { role: "user", content: "Load the restaurant ordering context and list enabled services." },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: {
          companyId: "company-1",
          conversationId: "conversation-ordering-context",
          userId: "user-1",
        },
      },
      tools: [{ type: "function", function: { name: "restaurant_get_ordering_context" } }],
      allowedToolKeys: ["restaurant_get_ordering_context"],
    });

    assert.deepEqual(routed, ["restaurant_get_ordering_context"]);
    assert.equal(result.toolExecutions[0]?.status, "succeeded");
    assert.match(result.response.text, /التوصيل/);
  });

  it("denies a restaurant tool that is not authorized for the employee", async () => {
    const routed: string[] = [];
    const gateway: RuntimeGatewayPort = {
      async chatCompletion(input) {
        const toolMessage = input.messages.find((message) => message.role === "tool");
        if (!toolMessage) {
          return {
            text: "",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "tool_calls",
            usage: { inputTokens: 8, outputTokens: 0, totalTokens: 8 },
            latencyMs: 2,
            toolCalls: [{ id: "call-denied", name: "restaurant_browse_menu", arguments: {} }],
          };
        }
        assert.match(String(toolMessage.content), /not allowed|denied|TOOL_NOT_ALLOWED/i);
        return {
          text: "مش هقدر أعرض المنيو من الأداة دي.",
          model: "mock-gpt",
          providerKey: "mock",
          finishReason: "stop",
          usage: { inputTokens: 12, outputTokens: 8, totalTokens: 20 },
          latencyMs: 3,
        };
      },
    };
    const loop = new ToolCallLoopService({
      gateway,
      tools: {
        allowedToolKeys: () => ["restaurant_get_ordering_context"],
        route: async (_ctx, req) => {
          routed.push(req.toolKey);
          throw new Error("unauthorized tool must not execute");
        },
        listLlmTools: () => [],
      },
    });

    const result = await loop.run({
      ctx,
      conversationId: "conversation-denied-tool",
      gatewayRequest: {
        messages: [{ role: "user", content: "اعرض المنيو" }],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-denied-tool", userId: "user-1" },
      },
      tools: [{ type: "function", function: { name: "restaurant_get_ordering_context" } }],
      allowedToolKeys: ["restaurant_get_ordering_context"],
    });

    assert.deepEqual(routed, []);
    assert.equal(result.toolExecutions.length, 0);
  });
});
