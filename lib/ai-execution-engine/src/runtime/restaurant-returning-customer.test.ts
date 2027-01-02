import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ToolCallLoopService } from "./tool-call-loop-service.js";
import type { RuntimeGatewayPort } from "../ports/runtime-ports.js";

const ctx = {
  userId: "user-1",
  companyId: "company-1",
  isSuperAdmin: false,
  hasPermission: () => true,
};

const gateway: RuntimeGatewayPort = {
  async chatCompletion() {
    return {
      text: "model reply",
      model: "mock-gpt",
      providerKey: "mock",
      finishReason: "stop",
      usage: { inputTokens: 4, outputTokens: 4, totalTokens: 8 },
      latencyMs: 1,
    };
  },
};

function loopWith(handler: (toolKey: string, input: Record<string, unknown>) => Record<string, unknown>) {
  return new ToolCallLoopService({
    gateway,
    tools: {
      allowedToolKeys: () => [
        "restaurant_get_ordering_context",
        "restaurant_find_customer_orders",
        "restaurant_reorder_previous_order",
        "restaurant_list_saved_addresses",
        "restaurant_select_saved_address",
        "restaurant_browse_menu",
      ],
      route: async (_ctx, req) => ({
        toolKey: req.toolKey,
        executionId: `exec-${req.toolKey}`,
        status: "succeeded",
        output: handler(req.toolKey, req.input ?? {}),
        durationMs: 1,
        errorCode: null,
        errorMessage: null,
      }),
      listLlmTools: () => [],
    },
  });
}

describe("restaurant returning customer replies", () => {
  it("greets a known customer by saved name in Egyptian Arabic", async () => {
    const loop = loopWith((toolKey) => {
      if (toolKey === "restaurant_get_ordering_context") {
        return {
          success: true,
          returningCustomer: { known: true, name: "عمر", savedAddressCount: 1 },
        };
      }
      return { success: true, items: [] };
    });
    const response = await loop.run({
      ctx,
      conversationId: "conversation-returning-greeting",
      gatewayRequest: {
        messages: [
          { role: "system", content: "RESTAURANT BRIEFING\nYou represent ValueOR." },
          { role: "user", content: "السلام عليكم" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-returning-greeting", userId: "user-1" },
      },
      tools: [{ type: "function", function: { name: "restaurant_get_ordering_context" } }],
      allowedToolKeys: ["restaurant_get_ordering_context", "restaurant_browse_menu"],
    });
    assert.match(response.response.text, /أهلاً يا عمر/);
    assert.doesNotMatch(response.response.text, /010|email|CRM/i);
  });

  it("shows previous order history and does not invent another customer", async () => {
    const loop = loopWith((toolKey) => {
      if (toolKey === "restaurant_find_customer_orders") {
        return {
          success: true,
          orders: [{
            orderId: "order-1",
            orderNumber: "R-10",
            createdAt: "2026-12-01",
            total: 120,
            currency: "EGP",
            fulfillmentMethod: "delivery",
            status: "completed",
            items: [{ quantity: 2, name: "Burger" }],
          }],
        };
      }
      return { success: true };
    });
    const response = await loop.run({
      ctx,
      conversationId: "conversation-history",
      gatewayRequest: {
        messages: [
          { role: "system", content: "RESTAURANT BRIEFING\nYou represent ValueOR." },
          { role: "user", content: "عايز أعرف آخر أوردر" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-history", userId: "user-1" },
      },
      tools: [{ type: "function", function: { name: "restaurant_find_customer_orders" } }],
      allowedToolKeys: ["restaurant_find_customer_orders", "restaurant_get_ordering_context"],
    });
    assert.match(response.response.text, /R-10/);
    assert.match(response.response.text, /Burger/);
  });

  it("asks before replacing an active cart during reorder", async () => {
    const loop = loopWith((toolKey) => {
      if (toolKey === "restaurant_find_customer_orders") {
        return { success: true, orders: [{ orderId: "order-1", orderNumber: "R-10", items: [] }] };
      }
      if (toolKey === "restaurant_reorder_previous_order") {
        return { success: false, code: "restaurant_cart_already_active" };
      }
      return { success: true };
    });
    const response = await loop.run({
      ctx,
      conversationId: "conversation-reorder-active",
      gatewayRequest: {
        messages: [
          { role: "system", content: "RESTAURANT BRIEFING\nYou represent ValueOR." },
          { role: "user", content: "Repeat my last order" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-reorder-active", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_find_customer_orders" } },
        { type: "function", function: { name: "restaurant_reorder_previous_order" } },
      ],
      allowedToolKeys: ["restaurant_find_customer_orders", "restaurant_reorder_previous_order"],
    });
    assert.match(response.response.text, /open cart/i);
  });

  it("lists saved addresses and does not choose one automatically", async () => {
    const loop = loopWith((toolKey) => {
      if (toolKey === "restaurant_list_saved_addresses") {
        return {
          success: true,
          addresses: [
            { addressId: "a1", summary: "Home, Tahrir" },
            { addressId: "a2", summary: "Work, Abbas" },
          ],
        };
      }
      return { success: true };
    });
    const response = await loop.run({
      ctx,
      conversationId: "conversation-addresses",
      gatewayRequest: {
        messages: [
          { role: "system", content: "RESTAURANT BRIEFING\nYou represent ValueOR." },
          { role: "user", content: "توصيل" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-addresses", userId: "user-1" },
      },
      tools: [{ type: "function", function: { name: "restaurant_list_saved_addresses" } }],
      allowedToolKeys: ["restaurant_list_saved_addresses", "restaurant_get_ordering_context"],
    });
    assert.match(response.response.text, /Home, Tahrir/);
    assert.match(response.response.text, /Work, Abbas/);
    assert.match(response.response.text, /أنهي عنوان|which one/i);
  });

  it("asks to confirm a received location and does not treat receipt as approval", async () => {
    const calls: Array<{ toolKey: string; input: Record<string, unknown> }> = [];
    const loop = new ToolCallLoopService({
      gateway,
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
                channelPhone: "201000000000",
                cart: {
                  guestContact: { name: "Omar", phone: "201000000000" },
                  deliveryAddress: { line1: "12 Tahrir", locationReceived: true, locationConfirmed: false },
                  lines: [{ name: "Burger", quantity: 1 }],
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
            output: { success: true, locationSaved: true, locationReceived: true, locationConfirmed: false },
            durationMs: 1,
            errorCode: null,
            errorMessage: null,
          };
        },
        listLlmTools: () => [],
      },
    });
    const received = await loop.run({
      ctx,
      conversationId: "conversation-location-confirm",
      gatewayRequest: {
        messages: [
          { role: "system", content: "RESTAURANT BRIEFING\nYou represent ValueOR." },
          { role: "user", content: "توصيل" },
          { role: "assistant", content: "أكد اللوكيشن" },
          { role: "user", content: "30.05, 31.23" },
        ],
        providerKey: "mock",
        model: "mock-gpt",
        context: { companyId: "company-1", conversationId: "conversation-location-confirm", userId: "user-1" },
      },
      tools: [
        { type: "function", function: { name: "restaurant_get_ordering_context" } },
        { type: "function", function: { name: "restaurant_set_guest_contact" } },
        { type: "function", function: { name: "restaurant_collect_location" } },
      ],
      allowedToolKeys: ["restaurant_get_ordering_context", "restaurant_set_guest_contact", "restaurant_collect_location"],
    });
    assert.match(received.response.text, /أكد اللوكيشن|confirm this location/i);
    assert.equal(calls.some((call) => call.input.confirmLocation === true), false);
  });
});
