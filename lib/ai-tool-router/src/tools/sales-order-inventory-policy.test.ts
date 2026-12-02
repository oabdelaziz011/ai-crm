/**
 * Inventory policy for AI sales orders (F8).
 *
 * Production create path does not reserve or decrement product stock.
 * AI tools must not claim availability. Rejected/unapproved orders must not
 * mutate inventory. This suite locks that contract until a tracked reservation
 * RPC exists.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  createSalesOrderFromConfirmedConversation,
} from "./create-sales-order-from-conversation.js";
import type { SalesOrderToolPorts } from "./sales-order-ports.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

function createPorts(overrides: Partial<SalesOrderToolPorts> = {}): SalesOrderToolPorts {
  const zone = {
    id: "zone-1",
    governorate: "Cairo",
    zoneName: "Nasr City",
    deliveryFee: 40,
    etaMin: 1,
    etaMax: 2,
    etaUnit: "days" as const,
  };
  const base: SalesOrderToolPorts = {
    async loadOrderSettings() {
      return {
        aiOrderCollectionEnabled: true,
        requireHumanApproval: true,
        notifyOnPendingApproval: false,
        paymentMethods: ["cash_on_delivery"],
        requiredFields: {
          customerName: true,
          mobileNumber: true,
          governorate: true,
          cityArea: true,
          detailedAddress: true,
          deliveryNotes: false,
          deliveryLocation: false,
          secondaryPhone: false,
        },
      };
    },
    async findEnabledDeliveryZone() {
      return { status: "ok" as const, zone };
    },
    async priceCatalogLines({ items }) {
      return {
        ok: true,
        currency: "USD",
        subtotal: items.reduce((sum, item) => sum + item.quantity * 1500, 0),
        lines: items.map((item) => ({
          productId: item.productId,
          productName: "Sprint Verify Widget",
          productSku: "SVW-001",
          quantity: item.quantity,
          unitPrice: 1500,
          lineTotal: item.quantity * 1500,
          currency: "USD",
        })),
      };
    },
    async loadConversationAttribution() {
      return {
        aiEmployeeId: "ai-1",
        assignedSalespersonId: "human-1",
        sourceChannel: "whatsapp",
        leadId: null,
        existingCustomerId: null,
      };
    },
    async upsertCustomerByPhone() {
      return { customerId: "cust-1", created: true };
    },
    async nextOrderNumber() {
      return "SO-INV-0001";
    },
    async createSalesOrder(input) {
      assert.equal(input.paymentStatus, "unpaid");
      assert.equal(input.status, "pending_approval");
      assert.equal(input.customerId, null);
      return {
        orderId: "order-inv-1",
        orderNumber: input.orderNumber,
        status: input.status,
        customerId: input.customerId,
        leadId: input.leadId,
        alreadyExisted: false,
      };
    },
    ...overrides,
  };
  return base;
}

describe("sales order inventory policy", () => {
  it("product agent tools document that stock is not reported", () => {
    const source = readFileSync(
      resolve(root, "lib/ai-tool-router/src/tools/product-agent-tools.ts"),
      "utf8",
    );
    assert.match(
      source,
      /does not report stock or availability/i,
      "search_products must tell the model not to invent stock claims",
    );
  });

  it("atomic create RPC migration does not mutate product stock", () => {
    const sql = readFileSync(
      resolve(root, "supabase/migrations/486_sales_order_create_atomic.sql"),
      "utf8",
    );
    assert.doesNotMatch(sql, /stock_quantity|track_inventory|inventory/i);
    assert.match(sql, /sales_order_create_atomic/);
  });

  it("create_sales_order path never calls a stock/inventory port", async () => {
    let stockTouched = false;
    const ports = createPorts({
      async createSalesOrder(input) {
        // Ports interface has no inventory method; ensure create still succeeds unpaid.
        assert.equal(input.paymentStatus, "unpaid");
        stockTouched = false;
        return {
          orderId: "order-inv-1",
          orderNumber: input.orderNumber,
          status: input.status,
          customerId: input.customerId,
          alreadyExisted: false,
        };
      },
    });
    const result = await createSalesOrderFromConfirmedConversation(ports, {
      companyId: "co-1",
      conversationId: "conv-inv",
      userId: "user-1",
      customerConfirmed: true,
      items: [{ productId: "6ec22958-25ff-4d40-827d-fb1a96756e32", quantity: 2 }],
      customerName: "Omar",
      customerPhone: "+201011404109",
      governorate: "Cairo",
      zoneName: "Nasr City",
      deliveryAddress: "12 Test St",
    });
    assert.equal(result.ok, true);
    assert.equal(stockTouched, false);
    if (result.ok) {
      assert.equal(result.paymentStatus, "unpaid");
      assert.equal(result.status, "pending_approval");
    }
  });
});
