import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSalesOrderFromConfirmedConversation } from "./create-sales-order-from-conversation.js";
import type { SalesOrderToolPorts } from "./sales-order-ports.js";
import { linkOriginatingLeadToCustomerForPurchase } from "../adapters/supabase-sales-order-ports.js";

function basePorts(overrides: Partial<SalesOrderToolPorts> = {}): SalesOrderToolPorts {
  const zone = {
    id: "zone-1",
    governorate: "Cairo",
    zoneName: "Nasr City",
    deliveryFee: 40,
    etaMin: 1,
    etaMax: 2,
    etaUnit: "days" as const,
  };
  return {
    async loadOrderSettings() {
      return {
        aiOrderCollectionEnabled: true,
        requireHumanApproval: true,
        notifyOnPendingApproval: true,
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
        ok: true as const,
        currency: "EGP",
        subtotal: items.reduce((sum, item) => sum + item.quantity * 100, 0),
        lines: items.map((item) => ({
          productId: item.productId,
          productName: "Chair",
          productSku: "SKU",
          quantity: item.quantity,
          unitPrice: 100,
          lineTotal: item.quantity * 100,
          currency: "EGP",
        })),
      };
    },
    async loadConversationAttribution() {
      return {
        aiEmployeeId: "ai-1",
        assignedSalespersonId: "human-1",
        sourceChannel: "web_chat",
        leadId: "lead-b",
        existingCustomerId: null,
      };
    },
    async upsertCustomerByPhone() {
      throw new Error("should not create customer for pending_approval");
    },
    async nextOrderNumber() {
      return "SO-LEAD-0001";
    },
    async createSalesOrder(input) {
      return {
        orderId: "order-1",
        orderNumber: input.orderNumber,
        status: input.status,
        customerId: input.customerId,
        leadId: input.leadId,
        alreadyExisted: false,
      };
    },
    ...overrides,
  };
}

const input = {
  companyId: "co-1",
  conversationId: "conv-1",
  userId: "user-1",
  customerConfirmed: true as const,
  items: [{ productId: "prod-1", quantity: 1 }],
  customerName: "Prospect",
  customerPhone: "+201111111111",
  governorate: "Cairo",
  zoneName: "Nasr City",
  deliveryAddress: "Street 1",
};

describe("sales order lead lifecycle", () => {
  it("pending_approval captures lead_id and does not create a CRM customer", async () => {
    let upsertCalls = 0;
    let followUpCalls = 0;
    const ports = basePorts({
      async upsertCustomerByPhone() {
        upsertCalls += 1;
        return { customerId: "cust-1", created: true };
      },
      async cancelFollowUpAfterPurchase() {
        followUpCalls += 1;
      },
    });
    const result = await createSalesOrderFromConfirmedConversation(ports, input);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.status, "pending_approval");
    assert.equal(result.customerId, null);
    assert.equal(result.leadId, "lead-b");
    assert.equal(upsertCalls, 0);
    assert.equal(followUpCalls, 0);
  });

  it("missing conversation lead persists null lead attribution", async () => {
    const ports = basePorts({
      async loadConversationAttribution() {
        return {
          aiEmployeeId: "ai-1",
          assignedSalespersonId: "human-1",
          sourceChannel: "web_chat",
          leadId: null,
          existingCustomerId: null,
        };
      },
    });
    const result = await createSalesOrderFromConfirmedConversation(ports, input);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.leadId, null);
    assert.equal(result.customerId, null);
  });

  it("auto-confirmed purchase creates customer, links exact lead, cancels follow-up", async () => {
    const linked: Array<{ leadId: string; customerId: string }> = [];
    let followUpLead: string | null = null;
    const ports = basePorts({
      async loadOrderSettings() {
        return {
          ...(await basePorts().loadOrderSettings()),
          requireHumanApproval: false,
        };
      },
      async upsertCustomerByPhone() {
        return { customerId: "cust-new", created: true };
      },
      async linkOriginatingLeadToCustomer(args) {
        linked.push({ leadId: args.leadId, customerId: args.customerId });
      },
      async cancelFollowUpAfterPurchase(args) {
        followUpLead = args.leadId;
      },
      async createSalesOrder(createInput) {
        assert.equal(createInput.status, "confirmed");
        assert.equal(createInput.customerId, "cust-new");
        assert.equal(createInput.leadId, "lead-b");
        return {
          orderId: "order-2",
          orderNumber: createInput.orderNumber,
          status: "confirmed",
          customerId: createInput.customerId,
          leadId: createInput.leadId,
          alreadyExisted: false,
        };
      },
    });
    const result = await createSalesOrderFromConfirmedConversation(ports, input);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.status, "confirmed");
    assert.equal(result.customerId, "cust-new");
    assert.equal(result.leadId, "lead-b");
    assert.deepEqual(linked, [{ leadId: "lead-b", customerId: "cust-new" }]);
    assert.equal(followUpLead, "lead-b");
  });

  it("repeat purchase without lead keeps lead_id null after auto-confirm", async () => {
    const ports = basePorts({
      async loadOrderSettings() {
        return {
          ...(await basePorts().loadOrderSettings()),
          requireHumanApproval: false,
        };
      },
      async loadConversationAttribution() {
        return {
          aiEmployeeId: null,
          assignedSalespersonId: "human-1",
          sourceChannel: "whatsapp",
          leadId: null,
          existingCustomerId: "cust-existing",
        };
      },
      async upsertCustomerByPhone() {
        return { customerId: "cust-existing", created: false };
      },
      async createSalesOrder(createInput) {
        assert.equal(createInput.leadId, null);
        assert.equal(createInput.customerId, "cust-existing");
        return {
          orderId: "order-3",
          orderNumber: createInput.orderNumber,
          status: "confirmed",
          customerId: createInput.customerId,
          leadId: null,
          alreadyExisted: false,
        };
      },
    });
    const result = await createSalesOrderFromConfirmedConversation(ports, input);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.leadId, null);
    assert.equal(result.customerId, "cust-existing");
  });

  it("linkOriginatingLeadToCustomerForPurchase rejects cross-customer lead mismatch", async () => {
    const calls: Array<{ table: string; payload?: unknown }> = [];
    const client = {
      from(table: string) {
        return {
          select() {
            return {
              eq() {
                return {
                  eq() {
                    return {
                      is() {
                        return {
                          async maybeSingle() {
                            calls.push({ table });
                            return {
                              data: {
                                id: "lead-b",
                                company_id: "co-1",
                                customer_id: "cust-other",
                                lifecycle_status: "qualified",
                              },
                              error: null,
                            };
                          },
                        };
                      },
                    };
                  },
                };
              },
            };
          },
        };
      },
    } as never;

    await assert.rejects(
      () =>
        linkOriginatingLeadToCustomerForPurchase(client, {
          companyId: "co-1",
          leadId: "lead-b",
          customerId: "cust-new",
          userId: "user-1",
        }),
      /different CRM Customer/i,
    );
  });
});
