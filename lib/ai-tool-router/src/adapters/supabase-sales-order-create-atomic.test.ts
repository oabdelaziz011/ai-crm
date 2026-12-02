import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ToolCustomerServicePort } from "../tools/customer-service-port.js";
import type { CreateSalesOrderWriteInput } from "../tools/sales-order-ports.js";
import { createSupabaseSalesOrderPorts } from "./supabase-sales-order-ports.js";

const customerService = {} as ToolCustomerServicePort;

function minimalCreateInput(overrides: Partial<CreateSalesOrderWriteInput> = {}): CreateSalesOrderWriteInput {
  return {
    companyId: "co-1",
    actorUserId: "user-1",
    conversationId: "conv-1",
    orderNumber: "SO-0001",
    status: "pending_approval",
    requireHumanApproval: true,
    customerId: null,
    leadId: "lead-1",
    customerName: "Test",
    customerPhone: "+201000000001",
    customerEmail: "",
    preferredLanguage: "",
    deliveryZoneId: "zone-1",
    deliveryGovernorate: "Cairo",
    deliveryCityArea: "Nasr City",
    deliveryAddress: "Street 1",
    deliveryNotes: "",
    deliveryLat: null,
    deliveryLng: null,
    deliveryLocationUrl: "",
    customerSecondaryPhone: "",
    etaMinSnapshot: 1,
    etaMaxSnapshot: 2,
    etaUnitSnapshot: "days",
    deliveryFee: 0,
    subtotal: 100,
    totalAmount: 100,
    currency: "EGP",
    sourceChannel: "web_chat",
    paymentStatus: "unpaid",
    aiEmployeeId: "ai-1",
    assignedSalespersonId: "human-1",
    createdByAi: true,
    confirmationFingerprint: "fp-test-abc",
    items: [
      {
        productId: "prod-1",
        productName: "Item",
        productSku: "SKU-1",
        quantity: 1,
        unitPrice: 100,
        lineTotal: 100,
        currency: "EGP",
      },
    ],
    ...overrides,
  };
}

function clientWithRpc(
  handler: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>,
): SupabaseClient {
  return {
    rpc: (name: string, args: Record<string, unknown>) => handler(name, args),
    from: () => {
      throw new Error("from() not expected in createSalesOrder-only test");
    },
  } as unknown as SupabaseClient;
}

describe("createSupabaseSalesOrderPorts.createSalesOrder (atomic RPC)", () => {
  it("calls sales_order_create_atomic with p_order and p_items and maps already_existed", async () => {
    let captured: { p_order?: unknown; p_items?: unknown } = {};
    const client = clientWithRpc(async (name, args) => {
      assert.equal(name, "sales_order_create_atomic");
      captured = args;
      return {
        data: {
          order_id: "ord-existing",
          order_number: "SO-0001",
          status: "pending_approval",
          customer_id: null,
          lead_id: "lead-1",
          already_existed: true,
        },
        error: null,
      };
    });
    const ports = createSupabaseSalesOrderPorts(client, { customerService });
    const input = minimalCreateInput();
    const result = await ports.createSalesOrder(input);

    assert.ok(captured.p_order && typeof captured.p_order === "object");
    const order = captured.p_order as Record<string, unknown>;
    assert.equal(order.company_id, input.companyId);
    assert.equal(order.confirmation_fingerprint, input.confirmationFingerprint);
    assert.equal(order.lead_id, "lead-1");
    assert.equal(order.customer_id, null);
    assert.ok(Array.isArray(captured.p_items));
    const items = captured.p_items as Array<Record<string, unknown>>;
    assert.equal(items.length, 1);
    assert.equal(items[0]?.product_id, "prod-1");

    assert.equal(result.orderId, "ord-existing");
    assert.equal(result.alreadyExisted, true);
    assert.equal(result.leadId, "lead-1");
    assert.equal(result.customerId, null);
  });

  it("throws when rpc returns an error", async () => {
    const client = clientWithRpc(async () => ({
      data: null,
      error: { message: "SALES_ORDER_ITEMS_REQUIRED" },
    }));
    const ports = createSupabaseSalesOrderPorts(client, { customerService });
    await assert.rejects(
      () => ports.createSalesOrder(minimalCreateInput()),
      /SALES_ORDER_ITEMS_REQUIRED/,
    );
  });

  it("throws when rpc succeeds without order_id", async () => {
    const client = clientWithRpc(async () => ({
      data: { order_number: "SO-0001", already_existed: false },
      error: null,
    }));
    const ports = createSupabaseSalesOrderPorts(client, { customerService });
    await assert.rejects(
      () => ports.createSalesOrder(minimalCreateInput()),
      /sales_order_create_atomic returned no order_id/,
    );
  });
});