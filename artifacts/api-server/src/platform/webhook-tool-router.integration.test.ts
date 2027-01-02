import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createRuntimeToolPort,
  listRegisteredToolHandlerKeys,
} from "@workspace/ai-tool-router";
import { createEnterpriseRuntimeIntegrations } from "@workspace/ai-execution-engine";
import { createWebhookToolRouterIntegrations } from "./create-webhook-tool-router-integrations.js";
import { createChannelRuntimePort } from "./channel-platform-ports.js";
import type { RuntimeIntegrationServices } from "@workspace/runtime-integration";

const FULLY_WIRED_LLM_TOOLS = [
  "add_ticket_comment",
  "assign_lead",
  "assign_ticket",
  "booking_search",
  "cancel_booking",
  "change_ticket_priority",
  "change_ticket_status",
  "check_in",
  "check_out",
  "close_ticket",
  "confirm_order_cancellation",
  "convert_lead",
  "create_booking",
  "create_customer",
  "create_demo_booking",
  "create_draft_quote",
  "create_lead",
  "create_sales_order",
  "create_ticket",
  "escalate_to_human",
  "find_duplicate_customers",
  "find_next_available",
  "find_next_demo",
  "get_customer_order_status",
  "get_order_cancellation_eligibility",
  "get_product_details",
  "get_quote_delivery_status",
  "invoice_search",
  "knowledge_search",
  "list_customer_orders",
  "list_customer_orders_for_cancellation",
  "list_demo_types",
  "merge_lead",
  "preview_sales_order",
  "qualify_lead",
  "queue_handoff",
  "recommend_appointment",
  "request_send_quote",
  "reschedule_booking",
  "restaurant_browse_menu",
  "restaurant_cancel_order",
  "restaurant_cart_add_item",
  "restaurant_cart_remove_item",
  "restaurant_cart_summary",
  "restaurant_cart_update_item",
  "restaurant_check_delivery_coverage",
  "restaurant_check_item_availability",
  "restaurant_collect_location",
  "restaurant_confirm_order",
  "restaurant_create_payment_link",
  "restaurant_find_customer_orders",
  "restaurant_get_menu_images",
  "restaurant_get_menu_item",
  "restaurant_get_order_status",
  "restaurant_get_ordering_context",
  "restaurant_list_branches",
  "restaurant_list_saved_addresses",
  "restaurant_present_order_summary",
  "restaurant_read_customer_profile",
  "restaurant_read_payment_configuration",
  "restaurant_read_payment_status",
  "restaurant_reorder_previous_order",
  "restaurant_resolve_fulfillment_branch",
  "restaurant_save_customer_address",
  "restaurant_search_menu",
  "restaurant_select_branch",
  "restaurant_select_saved_address",
  "restaurant_send_payment_link",
  "restaurant_set_default_address",
  "restaurant_set_fulfillment",
  "restaurant_set_guest_contact",
  "restaurant_set_language",
  "restaurant_update_customer_address",
  "return_to_ai",
  "score_lead",
  "search_availability",
  "search_bookings",
  "search_customer",
  "search_demo_availability",
  "search_lead",
  "search_products",
  "search_ticket",
  "suggest_next_action",
  "update_customer",
  "update_lead",
  "update_ticket",
  "validate_delivery_zone",
];

const FULLY_WIRED_HANDLER_KEYS = [
  ...FULLY_WIRED_LLM_TOOLS,
  "import_customers",
  "merge_customers",
].sort();

const PARTIAL_PORT_LLM_TOOLS = [
  "add_ticket_comment",
  "assign_lead",
  "assign_ticket",
  "booking_search",
  "cancel_booking",
  "change_ticket_priority",
  "change_ticket_status",
  "check_in",
  "check_out",
  "close_ticket",
  "convert_lead",
  "create_booking",
  "create_customer",
  "create_demo_booking",
  "create_lead",
  "create_ticket",
  "escalate_to_human",
  "find_duplicate_customers",
  "find_next_available",
  "find_next_demo",
  "invoice_search",
  "knowledge_search",
  "list_demo_types",
  "merge_lead",
  "qualify_lead",
  "queue_handoff",
  "recommend_appointment",
  "reschedule_booking",
  "return_to_ai",
  "score_lead",
  "search_availability",
  "search_bookings",
  "search_customer",
  "search_demo_availability",
  "search_lead",
  "search_ticket",
  "suggest_next_action",
  "update_customer",
  "update_lead",
  "update_ticket",
];

describe("api-server webhook Tool Router wiring", () => {
  it("creates runtime tool port backed by ToolRouterService", () => {
    const mockClient = {
      from: () => ({
        select: () => ({
          eq: () => ({
            is: () => ({
              order: () => ({
                limit: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
              }),
            }),
          }),
        }),
      }),
    };

    const { tools, toolRouterServices, createOptions } = createWebhookToolRouterIntegrations(mockClient as never);
    assert.ok(toolRouterServices.router);
    assert.deepEqual(tools.allowedToolKeys().sort(), FULLY_WIRED_LLM_TOOLS);
    assert.equal(tools.listLlmTools().length, FULLY_WIRED_LLM_TOOLS.length);
    assert.deepEqual(listRegisteredToolHandlerKeys(createOptions).sort(), FULLY_WIRED_HANDLER_KEYS);
  });

  it("passes tools into createEnterpriseRuntimeIntegrations for webhook runtime", () => {
    const tools = createRuntimeToolPort(
      {
        router: {
          route: async () => ({
            executionId: "tool-exec-1",
            toolKey: "create_customer",
            status: "succeeded",
            output: { success: true },
            durationMs: 1,
          }),
        },
      } as never,
      {
        customerService: {} as never,
        crmAgentPorts: {} as never,
        schedulingToolPorts: {} as never,
        ticketAgentPorts: {} as never,
        handoffAgentPorts: {} as never,
        leadAgentPorts: {} as never,
      },
    );

    const integrations = createEnterpriseRuntimeIntegrations({
      promptRuntime: { execute: async () => ({ builtPrompt: {} }) } as never,
      gateway: { chatCompletion: async () => ({ text: "ok" }) } as never,
      tools,
    });

    assert.equal(integrations.tools, tools);
    assert.deepEqual(tools.allowedToolKeys().sort(), PARTIAL_PORT_LLM_TOOLS);
  });

  it("resolves a company actor user id before runtime execution for tool-capable webhook requests", async () => {
    let capturedUserId: string | null | undefined;
    let capturedIsSuperAdmin: boolean | undefined;
    const runtimeServices = {
      coordinator: {
        execute: async (ctx: { userId?: string | null; isSuperAdmin?: boolean }) => {
          capturedUserId = ctx.userId;
          capturedIsSuperAdmin = ctx.isSuperAdmin;
          return {
            executionId: "runtime-1",
            responseContent: { text: "done" },
            correlationId: "corr-1",
          };
        },
      },
    } as unknown as RuntimeIntegrationServices;

    const runtimePort = createChannelRuntimePort(
      runtimeServices,
      {
        userId: null,
        companyId: null,
        isSuperAdmin: true,
        hasPermission: () => true,
      },
      {
        resolveRuntimeActorUserId: async () => "company-owner-1",
      },
    );

    await runtimePort.execute({
      companyId: "company-a",
      conversationId: "conv-1",
      messageText: "hi",
      runtimeConfig: {
        providerConnectionId: null,
        knowledgeRetrieval: undefined,
        executionPolicy: undefined,
        pageContext: undefined,
      },
      correlationId: "c1",
    } as never);

    assert.equal(capturedUserId, "company-owner-1");
    assert.equal(capturedIsSuperAdmin, false);
  });
});
