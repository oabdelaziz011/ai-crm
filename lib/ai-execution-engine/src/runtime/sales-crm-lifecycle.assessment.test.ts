/**
 * Sales CRM lifecycle with an in-memory store — proves persistence contracts
 * (customer/lead/order) rather than mock-tool success without writes.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSalesOrderConfirmationFingerprint } from "../../../ai-tool-router/src/tools/create-sales-order-from-conversation.js";

type Customer = {
  id: string;
  companyId: string;
  phoneE164: string;
  name: string | null;
  source: string;
};

type Lead = {
  id: string;
  companyId: string;
  customerId: string;
  stage: string;
  source: string;
  productSku: string | null;
};

type OrderItem = {
  productId: string;
  sku: string;
  quantity: number;
  unitPrice: number;
  currency: string;
  taxIncluded: boolean;
};

type Order = {
  id: string;
  companyId: string;
  customerId: string;
  leadId: string | null;
  status: string;
  payment: "cod_unpaid";
  fingerprint: string;
  items: OrderItem[];
};

class InMemoryCrmStore {
  customers = new Map<string, Customer>();
  leads = new Map<string, Lead>();
  orders = new Map<string, Order>();
  private seq = 0;
  nextId(prefix: string) {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }

  findCustomerByPhone(companyId: string, phoneE164: string): Customer | null {
    for (const row of this.customers.values()) {
      if (row.companyId === companyId && row.phoneE164 === phoneE164) return row;
    }
    return null;
  }

  upsertCustomer(input: {
    companyId: string;
    phoneE164: string;
    name?: string | null;
    source: string;
  }): { customer: Customer; created: boolean } {
    const existing = this.findCustomerByPhone(input.companyId, input.phoneE164);
    if (existing) {
      if (input.name && !existing.name) existing.name = input.name;
      return { customer: existing, created: false };
    }
    const customer: Customer = {
      id: this.nextId("cust"),
      companyId: input.companyId,
      phoneE164: input.phoneE164,
      name: input.name ?? null,
      source: input.source,
    };
    this.customers.set(customer.id, customer);
    return { customer, created: true };
  }

  findLeadForCustomer(companyId: string, customerId: string): Lead | null {
    for (const row of this.leads.values()) {
      if (row.companyId === companyId && row.customerId === customerId) return row;
    }
    return null;
  }

  upsertLead(input: {
    companyId: string;
    customerId: string;
    source: string;
    productSku?: string | null;
    stage?: string;
  }): { lead: Lead; created: boolean } {
    const customer = this.customers.get(input.customerId);
    if (!customer || customer.companyId !== input.companyId) {
      throw new Error("tenant_isolation: customer not in company");
    }
    const existing = this.findLeadForCustomer(input.companyId, input.customerId);
    if (existing) {
      if (input.productSku) existing.productSku = input.productSku;
      if (input.stage) existing.stage = input.stage;
      return { lead: existing, created: false };
    }
    const lead: Lead = {
      id: this.nextId("lead"),
      companyId: input.companyId,
      customerId: input.customerId,
      stage: input.stage ?? "interested",
      source: input.source,
      productSku: input.productSku ?? null,
    };
    this.leads.set(lead.id, lead);
    return { lead, created: true };
  }

  orderFingerprint(input: {
    conversationId: string;
    phoneE164: string;
    governorate: string;
    zoneName: string;
    deliveryAddress: string;
    items: OrderItem[];
  }): string {
    return buildSalesOrderConfirmationFingerprint({
      conversationId: input.conversationId,
      customerPhone: input.phoneE164,
      governorate: input.governorate,
      zoneName: input.zoneName,
      deliveryAddress: input.deliveryAddress,
      items: input.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
    });
  }

  createOrder(input: {
    companyId: string;
    customerId: string;
    conversationId: string;
    governorate: string;
    zoneName: string;
    deliveryAddress: string;
    leadId?: string | null;
    items: OrderItem[];
    customerConfirmed: boolean;
  }): { order: Order; created: boolean; reason?: string } {
    if (!input.customerConfirmed) {
      throw new Error("confirmation_required");
    }
    const customer = this.customers.get(input.customerId);
    if (!customer || customer.companyId !== input.companyId) {
      throw new Error("tenant_isolation: customer not in company");
    }
    if (input.leadId) {
      const lead = this.leads.get(input.leadId);
      if (!lead || lead.companyId !== input.companyId || lead.customerId !== input.customerId) {
        throw new Error("tenant_isolation: lead mismatch");
      }
    }
    const fingerprint = this.orderFingerprint({
      conversationId: input.conversationId,
      phoneE164: customer.phoneE164,
      governorate: input.governorate,
      zoneName: input.zoneName,
      deliveryAddress: input.deliveryAddress,
      items: input.items,
    });
    for (const existing of this.orders.values()) {
      if (existing.companyId === input.companyId && existing.fingerprint === fingerprint) {
        return { order: existing, created: false, reason: "idempotent_fingerprint" };
      }
    }
    const order: Order = {
      id: this.nextId("ord"),
      companyId: input.companyId,
      customerId: input.customerId,
      leadId: input.leadId ?? null,
      status: "pending_approval",
      payment: "cod_unpaid",
      fingerprint,
      items: input.items.map((i) => ({ ...i })),
    };
    this.orders.set(order.id, order);
    return { order, created: true };
  }
}

const COMPANY_A = "company-a";
const COMPANY_B = "company-b";
const PHONE = "+201011404109";
const CONV = "conv-crm-lifecycle";
const ORDER_CTX = {
  conversationId: CONV,
  governorate: "Cairo",
  zoneName: "Nasr City",
  deliveryAddress: "12 Test Street, Nasr City",
};
const SVW = {
  productId: "6ec22958-25ff-4d40-827d-fb1a96756e32",
  sku: "SVW-001",
  quantity: 2,
  unitPrice: 1500,
  currency: "USD",
  taxIncluded: true,
};

describe("sales CRM lifecycle (in-memory persistence)", () => {
  it("product discovery → qualify → customer dedupe → lead upsert → confirmed order once", () => {
    const store = new InMemoryCrmStore();

    // Stage: interested prospect asks about product (no order yet).
    const first = store.upsertCustomer({
      companyId: COMPANY_A,
      phoneE164: PHONE,
      name: null,
      source: "whatsapp",
    });
    assert.equal(first.created, true);
    const lead1 = store.upsertLead({
      companyId: COMPANY_A,
      customerId: first.customer.id,
      source: "whatsapp",
      productSku: SVW.sku,
      stage: "interested",
    });
    assert.equal(lead1.created, true);
    assert.equal(lead1.lead.source, "whatsapp");

    // Same phone again → no duplicate customer / lead.
    const second = store.upsertCustomer({
      companyId: COMPANY_A,
      phoneE164: PHONE,
      name: "Omar Test",
      source: "whatsapp",
    });
    assert.equal(second.created, false);
    assert.equal(second.customer.id, first.customer.id);
    assert.equal(second.customer.name, "Omar Test");
    const lead2 = store.upsertLead({
      companyId: COMPANY_A,
      customerId: second.customer.id,
      source: "whatsapp",
      productSku: SVW.sku,
      stage: "ready_to_buy",
    });
    assert.equal(lead2.created, false);
    assert.equal(lead2.lead.id, lead1.lead.id);
    assert.equal(lead2.lead.stage, "ready_to_buy");

    // Order without confirmation must fail.
    assert.throws(
      () =>
        store.createOrder({
          companyId: COMPANY_A,
          customerId: second.customer.id,
          leadId: lead2.lead.id,
          ...ORDER_CTX,
          items: [SVW],
          customerConfirmed: false,
        }),
      /confirmation_required/,
    );
    assert.equal(store.orders.size, 0);

    // Confirmed create once.
    const created = store.createOrder({
      companyId: COMPANY_A,
      customerId: second.customer.id,
      leadId: lead2.lead.id,
      ...ORDER_CTX,
      items: [SVW],
      customerConfirmed: true,
    });
    assert.equal(created.created, true);
    assert.equal(created.order.status, "pending_approval");
    assert.equal(created.order.payment, "cod_unpaid");
    assert.equal(created.order.items[0]?.sku, "SVW-001");
    assert.equal(created.order.items[0]?.quantity, 2);
    assert.equal(created.order.items[0]?.unitPrice, 1500);
    assert.equal(created.order.items[0]?.taxIncluded, true);
    assert.equal(created.order.customerId, second.customer.id);
    assert.equal(created.order.leadId, lead2.lead.id);

    // Idempotent retry (ambiguous timeout replay) → same order.
    const replay = store.createOrder({
      companyId: COMPANY_A,
      customerId: second.customer.id,
      leadId: lead2.lead.id,
      ...ORDER_CTX,
      items: [SVW],
      customerConfirmed: true,
    });
    assert.equal(replay.created, false);
    assert.equal(replay.order.id, created.order.id);
    assert.equal(store.orders.size, 1);
  });

  it("enforces tenant isolation across companies", () => {
    const store = new InMemoryCrmStore();
    const a = store.upsertCustomer({
      companyId: COMPANY_A,
      phoneE164: PHONE,
      source: "whatsapp",
    });
    const b = store.upsertCustomer({
      companyId: COMPANY_B,
      phoneE164: PHONE,
      source: "whatsapp",
    });
    assert.notEqual(a.customer.id, b.customer.id);
    assert.equal(store.findCustomerByPhone(COMPANY_A, PHONE)?.id, a.customer.id);
    assert.equal(store.findCustomerByPhone(COMPANY_B, PHONE)?.id, b.customer.id);

    assert.throws(
      () =>
        store.upsertLead({
          companyId: COMPANY_B,
          customerId: a.customer.id,
          source: "whatsapp",
        }),
      /tenant_isolation/,
    );

    const leadA = store.upsertLead({
      companyId: COMPANY_A,
      customerId: a.customer.id,
      source: "whatsapp",
      productSku: SVW.sku,
    });
    assert.throws(
      () =>
        store.createOrder({
          companyId: COMPANY_B,
          customerId: a.customer.id,
          leadId: leadA.lead.id,
          ...ORDER_CTX,
          items: [SVW],
          customerConfirmed: true,
        }),
      /tenant_isolation/,
    );
  });

  it("qualification stages: questions / postpone / discount / ready do not invent orders", () => {
    const store = new InMemoryCrmStore();
    const { customer } = store.upsertCustomer({
      companyId: COMPANY_A,
      phoneE164: PHONE,
      source: "whatsapp",
    });
    for (const stage of ["asking_questions", "postponed", "discount_requested", "ready_to_buy"]) {
      store.upsertLead({
        companyId: COMPANY_A,
        customerId: customer.id,
        source: "whatsapp",
        productSku: SVW.sku,
        stage,
      });
    }
    assert.equal(store.leads.size, 1);
    assert.equal(store.findLeadForCustomer(COMPANY_A, customer.id)?.stage, "ready_to_buy");
    assert.equal(store.orders.size, 0);
  });

  it("different delivery addresses produce different fingerprints and orders", () => {
    const store = new InMemoryCrmStore();
    const { customer } = store.upsertCustomer({
      companyId: COMPANY_A,
      phoneE164: PHONE,
      source: "whatsapp",
    });
    const first = store.createOrder({
      companyId: COMPANY_A,
      customerId: customer.id,
      ...ORDER_CTX,
      items: [SVW],
      customerConfirmed: true,
    });
    const second = store.createOrder({
      companyId: COMPANY_A,
      customerId: customer.id,
      ...ORDER_CTX,
      deliveryAddress: "88 Another Road, Nasr City",
      items: [SVW],
      customerConfirmed: true,
    });
    assert.equal(first.created, true);
    assert.equal(second.created, true);
    assert.notEqual(first.order.fingerprint, second.order.fingerprint);
    assert.notEqual(first.order.id, second.order.id);
    assert.equal(store.orders.size, 2);
  });
});
