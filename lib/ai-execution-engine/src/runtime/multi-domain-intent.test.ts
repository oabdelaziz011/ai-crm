import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ToolCallLoopService } from "./tool-call-loop-service.js";
import type { RuntimeGatewayPort } from "../ports/runtime-ports.js";
import {
  ambiguousMultiDomainClarifyReply,
  combinedServiceDiscoveryReply,
  looksLikeAppointmentAvailabilityQuestion,
  looksLikeCatalogOfferQuestion,
  looksLikeRestaurantOrderQuestion,
} from "./multi-domain-intent.js";

const BRIEFING = [
  "RESTAURANT BRIEFING",
  "You represent ValueOR.",
  "Services enabled: pickup=true; delivery=true; dineIn=false; cash=true; onlinePayment=true.",
  "Local time: 03:53 Africa/Cairo. Ordering open now: true. Schedule status: open.",
].join("\n");

const EMPTY_BOOKING_CATALOG = [
  "SCHEDULING CATALOG — keep operational clinic services and sales demos separate.",
  "Operational services (clinic/service appointments — use search_availability / find_next_available / recommend_appointment / create_booking; resourceId is required on create_booking):",
  "- (none configured)",
  "Sales demo types (published product-demo offerings — serviceId is the catalog product id returned by list_demo_types; use it with search_demo_availability / find_next_demo / create_demo_booking):",
  "- (none configured)",
  "Branches:",
  "- (none configured)",
].join("\n");

const BOOKING_CATALOG = [
  "SCHEDULING CATALOG — keep operational clinic services and sales demos separate.",
  "Operational services (clinic/service appointments — use search_availability / find_next_available / recommend_appointment / create_booking; resourceId is required on create_booking):",
  "- عيادة: serviceId=a8a6403e-1111-4111-8111-111111111111",
  "Sales demo types (published product-demo offerings — serviceId is the catalog product id returned by list_demo_types; use it with search_demo_availability / find_next_demo / create_demo_booking):",
  "- Clinic demo: serviceId=0b52b547-021b-45ef-838b-35e4ea654d34 offeringId=aaaaaaaa-1111-4111-8111-111111111111 durationMinutes=30",
  "Branches:",
  "- Cairo: branchId=1c6b7910-705a-451b-85e1-e1daef10aa34",
].join("\n");

const OFFER_PRODUCT = {
  productId: "0b52b547-021b-45ef-838b-35e4ea654d34",
  name: "ValueOR Clinic Management",
  sku: "VALUEOR-CLIN-YNS9",
  productType: "service",
  price: { status: "listed", amount: 250, currency: "EGP" },
  originalPrice: { status: "listed", amount: 300, currency: "EGP" },
  offer: true,
};

const PLAIN_PRODUCT = {
  productId: "1aa27f57-977f-4ed8-a3fa-4bbee78b562e",
  name: "ValueOR Clinic Management",
  sku: "PRD-SF3P",
  productType: "service",
  price: { status: "listed", amount: 300, currency: "EGP" },
};

const ctx = {
  userId: "user-1",
  companyId: "company-1",
  isSuperAdmin: false,
  hasPermission: () => true,
};

const MULTI_TOOLS = [
  "search_products",
  "get_product_details",
  "search_availability",
  "find_next_available",
  "create_booking",
  "list_demo_types",
  "restaurant_browse_menu",
  "restaurant_search_menu",
  "restaurant_get_menu_item",
  "restaurant_get_ordering_context",
];

function gatewayThatMustNotRun(): RuntimeGatewayPort {
  return {
    async chatCompletion() {
      throw new Error("LLM must not run for this deterministic turn");
    },
  };
}

function recordingTools(
  handler?: (toolKey: string, input: Record<string, unknown>) => Record<string, unknown>,
  allowedToolKeys: string[] = MULTI_TOOLS,
) {
  const calls: Array<{ toolKey: string; input: Record<string, unknown> }> = [];
  return {
    calls,
    port: {
      allowedToolKeys: () => allowedToolKeys,
      route: async (_ctx: unknown, req: { toolKey: string; input?: Record<string, unknown> }) => {
        const input = req.input ?? {};
        calls.push({ toolKey: req.toolKey, input });
        if (req.toolKey.startsWith("restaurant_cart") || req.toolKey === "create_booking" || req.toolKey === "create_demo_booking") {
          throw new Error(`mutating tool must not run: ${req.toolKey}`);
        }
        const output = handler?.(req.toolKey, input) ?? { success: true };
        return {
          toolKey: req.toolKey,
          executionId: `exec-${req.toolKey}-${calls.length}`,
          status: "succeeded" as const,
          output,
          durationMs: 1,
          errorCode: null,
          errorMessage: null,
        };
      },
      listLlmTools: () => [],
    },
  };
}

async function runTurn(input: {
  text: string;
  prior?: string[];
  tools: ReturnType<typeof recordingTools>["port"];
  allowedToolKeys?: string[];
  system?: string[];
  allowModel?: boolean;
}) {
  const gateway: RuntimeGatewayPort = input.allowModel
    ? {
        async chatCompletion() {
          return {
            text: "Restaurant menu lookup.",
            model: "mock-gpt",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 4, outputTokens: 4, totalTokens: 8 },
            latencyMs: 1,
          };
        },
      }
    : gatewayThatMustNotRun();
  const loop = new ToolCallLoopService({ gateway, tools: input.tools });
  return loop.run({
    ctx,
    conversationId: "conversation-multi-domain",
    gatewayRequest: {
      messages: [
        ...(input.system ?? [BRIEFING, EMPTY_BOOKING_CATALOG]).map((content) => ({
          role: "system" as const,
          content,
        })),
        ...(input.prior ?? []).map((content) => ({ role: "user" as const, content })),
        { role: "user", content: input.text },
      ],
      providerKey: "mock",
      model: "mock-gpt",
      context: {
        companyId: "company-1",
        conversationId: "conversation-multi-domain",
        userId: "user-1",
      },
    },
    tools: (input.allowedToolKeys ?? MULTI_TOOLS).map((name) => ({ type: "function", function: { name } })),
    allowedToolKeys: input.allowedToolKeys ?? MULTI_TOOLS,
  });
}

describe("multi-domain intent routing", () => {
  it("classifies offer, restaurant order, and appointment questions", () => {
    assert.equal(looksLikeCatalogOfferQuestion("Do you have discounts?"), true);
    assert.equal(looksLikeRestaurantOrderQuestion("I want to order food."), true);
    assert.equal(looksLikeAppointmentAvailabilityQuestion("What appointments are available?"), true);
  });

  it("searches the general catalog for products and keeps offer pricing", async () => {
    const tools = recordingTools((toolKey) => {
      if (toolKey === "search_products") return { success: true, products: [OFFER_PRODUCT, PLAIN_PRODUCT] };
      if (toolKey === "get_product_details") return { success: true, product: OFFER_PRODUCT };
      return { success: true };
    });
    const listed = await runTurn({ text: "What products do you have?", tools: tools.port });
    assert.match(listed.response.text, /VALUEOR-CLIN-YNS9|ValueOR Clinic Management/);
    assert.match(listed.response.text, /Price: 250 EGP/);
    assert.match(listed.response.text, /Was: 300 EGP/);
    assert.match(listed.response.text, /Discount: 16\.67%/);
    assert.doesNotMatch(listed.response.text, /Pumpkin Soup/);
    assert.equal(tools.calls.some((call) => call.toolKey === "search_products"), true);
    assert.equal(tools.calls.some((call) => call.toolKey.startsWith("restaurant_")), false);

    const priced = await runTurn({
      text: "How much is this product VALUEOR-CLIN-YNS9?",
      tools: tools.port,
    });
    assert.match(priced.response.text, /250/);
    assert.match(priced.response.text, /300/);
  });

  it("answers discount questions from active catalog offers only", async () => {
    const tools = recordingTools((toolKey) => {
      if (toolKey === "search_products") return { success: true, products: [OFFER_PRODUCT, PLAIN_PRODUCT] };
      return { success: true };
    });
    const result = await runTurn({ text: "Do you have discounts?", tools: tools.port });
    assert.match(result.response.text, /Active catalog offers/);
    assert.match(result.response.text, /250 EGP/);
    assert.match(result.response.text, /16\.67%/);
    assert.doesNotMatch(result.response.text, /PRD-SF3P/);
    assert.doesNotMatch(result.response.text, /Pumpkin Soup/);
  });

  it("says booking services and slots are unavailable when none are active", async () => {
    const tools = recordingTools();
    const book = await runTurn({ text: "I want to book an appointment.", tools: tools.port });
    assert.match(book.response.text, /No active booking services/);
    assert.doesNotMatch(book.response.text, /عيادة|Clinic demo|10:00|slot/i);
    assert.equal(tools.calls.length, 0);

    const slots = await runTurn({ text: "What appointments are available?", tools: tools.port });
    assert.match(slots.response.text, /No active booking services/);
    assert.equal(tools.calls.some((call) => call.toolKey === "search_availability"), false);
  });

  it("does not treat catalog service products or unpublished demos as booking services", async () => {
    const reply = combinedServiceDiscoveryReply({
      messages: [
        { role: "system", content: BRIEFING },
        { role: "system", content: BOOKING_CATALOG },
      ],
      latestCustomerText: "What services do you offer?",
      allowedToolKeys: MULTI_TOOLS,
    });
    assert.ok(reply);
    assert.match(reply, /pickup|الاستلام/i);
    assert.match(reply, /Booking services/);
    assert.match(reply, /عيادة/);
    assert.match(reply, /Demo services/);
    assert.match(reply, /Clinic demo/);
    assert.doesNotMatch(reply, /ValueOR Clinic Management/);
  });

  it("answers a general services question with restaurant and booking services, not catalog products", async () => {
    const tools = recordingTools((toolKey) => {
      if (toolKey === "search_products") return { success: true, products: [OFFER_PRODUCT, PLAIN_PRODUCT] };
      return { success: true };
    });
    const result = await runTurn({
      text: "ايه الخدمات اللي عندك",
      tools: tools.port,
      system: [BRIEFING, BOOKING_CATALOG],
    });
    assert.equal(tools.calls.some((call) => call.toolKey === "search_products"), false);
    assert.match(result.response.text, /الاستلام من الفرع|التوصيل/);
    assert.match(result.response.text, /المنيو المنشور/);
    assert.match(result.response.text, /المنتجات وخدمات الكتالوج/);
    assert.match(result.response.text, /خدمات الحجز/);
    assert.match(result.response.text, /عيادة/);
    assert.doesNotMatch(result.response.text, /الخدمات المتاحة من الكتالوج|VALUEOR-CLIN-YNS9|250 EGP/);
  });

  it("answers the live services question from enabled domains without inventing booking or demo names", async () => {
    const tools = recordingTools((toolKey) => {
      if (toolKey === "search_products") return { success: true, products: [OFFER_PRODUCT, PLAIN_PRODUCT] };
      return { success: true };
    });
    const result = await runTurn({
      text: "ايه الخدمات اللي بتقدمها ؟",
      tools: tools.port,
      system: [BRIEFING],
    });
    assert.equal(tools.calls.some((call) => call.toolKey === "search_products"), false);
    assert.match(result.response.text, /المنيو المنشور/);
    assert.match(result.response.text, /الاستلام من الفرع/);
    assert.match(result.response.text, /التوصيل/);
    assert.match(result.response.text, /كاش/);
    assert.match(result.response.text, /أونلاين/);
    assert.match(result.response.text, /التناول في المطعم/);
    assert.match(result.response.text, /المنتجات وخدمات الكتالوج/);
    assert.match(result.response.text, /حجز المواعيد/);
    assert.match(result.response.text, /مفيش خدمات مواعيد متاحة للحجز/);
    assert.match(result.response.text, /مفيش عرض تجريبي منشور/);
    assert.doesNotMatch(result.response.text, /VALUEOR-CLIN-YNS9|PRD-SF3P|عيادة|Clinic demo/);
    assert.doesNotMatch(result.response.text, /الخدمات المتاحة عندنا/);
  });

  it("keeps restaurant-only service discovery on restaurant services", async () => {
    const restaurantOnly = ["restaurant_browse_menu", "restaurant_get_ordering_context"];
    const tools = recordingTools(undefined, restaurantOnly);
    const result = await runTurn({
      text: "What services do you offer?",
      tools: tools.port,
      allowedToolKeys: restaurantOnly,
    });
    assert.match(result.response.text, /pickup|Published menu/i);
    assert.doesNotMatch(result.response.text, /Booking services/);
  });

  it("browses the restaurant menu without searching catalog products", async () => {
    const tools = recordingTools((toolKey) => {
      if (toolKey === "restaurant_browse_menu") {
        return {
          success: true,
          items: [{ productId: "f5e90d1f-2178-4b59-bba3-6cadd7c13662", name: "Pumpkin Soup", hasVariants: true, hasAddOns: true }],
        };
      }
      if (toolKey === "restaurant_get_menu_item") {
        return {
          success: true,
          item: {
            name: "Pumpkin Soup",
            variants: [{ name: "Regular", price: 3 }],
            addOns: [{ name: "Bread", price: 1 }],
          },
        };
      }
      return { success: true, products: [OFFER_PRODUCT] };
    });
    const menu = await runTurn({
      text: "Can I see the menu?",
      tools: tools.port,
      prior: ["What products do you have?"],
      allowModel: true,
    });
    assert.equal(tools.calls.some((call) => call.toolKey === "restaurant_browse_menu"), true);
    assert.equal(
      tools.calls.filter((call) => call.toolKey === "search_products").length,
      0,
    );
    assert.match(menu.response.text, /Pumpkin Soup|menu|منيو/i);

    tools.calls.length = 0;
    await runTurn({
      text: "What sizes and add-ons does Pumpkin Soup have?",
      tools: tools.port,
      allowModel: true,
    });
    assert.equal(tools.calls.some((call) => call.toolKey === "restaurant_get_menu_item"), true);
    assert.equal(tools.calls.some((call) => call.toolKey === "search_products"), false);

    tools.calls.length = 0;
    await runTurn({ text: "I want to order food.", tools: tools.port, allowModel: true });
    assert.equal(tools.calls.some((call) => call.toolKey.startsWith("restaurant_cart")), false);
    assert.equal(tools.calls.some((call) => call.toolKey === "search_products"), false);
  });

  it("asks one clarification for an ambiguous multi-domain request", async () => {
    const clarify = ambiguousMultiDomainClarifyReply({
      latestCustomerText: "How much?",
      allowedToolKeys: MULTI_TOOLS,
    });
    assert.equal(clarify, "Do you mean a catalog product, a booking appointment, or the restaurant menu?");
    const tools = recordingTools();
    const result = await runTurn({ text: "How much?", tools: tools.port });
    assert.match(result.response.text, /catalog product, a booking appointment, or the restaurant menu/);
    assert.equal(tools.calls.length, 0);
  });

  it("switches from booking back to products without reusing booking results", async () => {
    const tools = recordingTools((toolKey) => {
      if (toolKey === "search_products") return { success: true, products: [PLAIN_PRODUCT] };
      return { success: true };
    });
    const booked = await runTurn({ text: "I want to book an appointment.", tools: tools.port });
    assert.match(booked.response.text, /No active booking services/);
    const products = await runTurn({
      text: "What products do you have?",
      tools: tools.port,
      prior: ["I want to book an appointment."],
    });
    assert.match(products.response.text, /PRD-SF3P|ValueOR Clinic Management/);
    assert.doesNotMatch(products.response.text, /No active booking services/);
    assert.equal(tools.calls.some((call) => call.toolKey === "search_products"), true);
  });
});
