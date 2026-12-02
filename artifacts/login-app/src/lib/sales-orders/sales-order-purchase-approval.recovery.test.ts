import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  confirmSalesOrderPurchaseCore,
  type ConfirmPurchaseDeps,
} from "./sales-order-purchase-approval.ts";
import type { SalesOrderDetail } from "./sales-order-types.ts";

const COMPANY = "d0000010-0001-4001-8001-000000000002";
const ORDER = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";
const USER = "d0000002-0001-4001-8001-000000000002";
const CUSTOMER = "33333333-3333-4333-8333-333333333333";

function pendingDetail(overrides: Partial<SalesOrderDetail> = {}): SalesOrderDetail {
  return {
    id: ORDER,
    orderNumber: "SO-TEST-1",
    status: "pending_approval",
    paymentMethod: "cash_on_delivery",
    customerName: "P1 Prospect",
    customerPhone: "+201099910101",
    itemsSummary: "",
    itemCount: 1,
    deliveryFee: 0,
    totalAmount: 100,
    currency: "EGP",
    createdAt: new Date().toISOString(),
    customerId: null,
    leadId: LEAD,
    conversationId: "44444444-4444-4444-8444-444444444444",
    deliveryZoneId: null,
    deliveryGovernorate: "Cairo",
    deliveryCityArea: "Nasr City",
    deliveryAddress: "E2E",
    deliveryNotes: "",
    deliveryLat: null,
    deliveryLng: null,
    deliveryLocationUrl: "",
    customerSecondaryPhone: "",
    etaMinSnapshot: null,
    etaMaxSnapshot: null,
    etaUnitSnapshot: null,
    assignedDeliveryWorkerId: null,
    assignedAt: null,
    assignedBy: null,
    assignedDeliveryWorkerName: null,
    assignedDeliveryWorkerPhone: null,
    assignmentPendingReason: null,
    deliveryAssignmentModeApplied: null,
    deliveryNotifyStatus: "none",
    deliveryNotifyMessageId: null,
    deliveryNotifyError: null,
    deliveryNotifyIdempotencyKey: null,
    deliveryAssignments: [],
    customerEmail: "",
    preferredLanguage: "en",
    sourceChannel: "web_chat",
    paymentStatus: "unpaid",
    aiEmployeeId: null,
    aiEmployeeName: null,
    assignedSalespersonId: null,
    assignedSalespersonName: null,
    createdByAi: true,
    subtotal: 100,
    requireHumanApproval: true,
    approvedAt: null,
    approvedBy: null,
    rejectedAt: null,
    rejectedBy: null,
    cancelledAt: null,
    cancellationSource: null,
    cancellationReason: null,
    cancelledFromStatus: null,
    cancellationNotifyStatus: "none",
    cancellationNotifyMessageId: null,
    cancellationNotifyError: null,
    pendingCancellationRequest: null,
    items: [],
    statusEvents: [],
    ...overrides,
  } as SalesOrderDetail;
}

function baseDeps(overrides: Partial<ConfirmPurchaseDeps> = {}): ConfirmPurchaseDeps {
  const state = {
    customersCreated: 0,
    convertCalls: 0,
    approveCalls: 0,
    preLinkCalls: 0,
    customerId: CUSTOMER,
  };
  const deps: ConfirmPurchaseDeps = {
    async assertCanApprovePurchase() {},
    async assertCanConvertLead() {},
    async upsertCustomerByPhone() {
      state.customersCreated += 1;
      return { customerId: state.customerId };
    },
    async loadLead() {
      return { id: LEAD, customerId: null, lifecycleStatus: "new" };
    },
    async preLinkLead() {
      state.preLinkCalls += 1;
    },
    async convertLead() {
      state.convertCalls += 1;
    },
    async approvePurchaseAtomic() {
      state.approveCalls += 1;
      return { customerId: state.customerId, leadId: LEAD, alreadyApproved: false };
    },
    ...overrides,
  };
  return Object.assign(deps, { __state: state });
}

const fakeClient = {} as SupabaseClient;

describe("confirmSalesOrderPurchaseCore failure recovery", () => {
  it("rejects without orders.approve before any write", async () => {
    const deps = baseDeps({
      async assertCanApprovePurchase() {
        throw new Error("Missing permission: orders.approve");
      },
      async upsertCustomerByPhone() {
        throw new Error("should not upsert");
      },
    });
    await assert.rejects(
      () =>
        confirmSalesOrderPurchaseCore(
          fakeClient,
          { companyId: COMPANY, orderId: ORDER, userId: USER, detail: pendingDetail() },
          deps,
        ),
      /orders\.approve/,
    );
  });

  it("rejects without leads.convert before customer upsert when lead-linked", async () => {
    let upserted = false;
    const deps = baseDeps({
      async assertCanConvertLead() {
        throw new Error("Missing permission: leads.convert");
      },
      async upsertCustomerByPhone() {
        upserted = true;
        return { customerId: CUSTOMER };
      },
    });
    await assert.rejects(
      () =>
        confirmSalesOrderPurchaseCore(
          fakeClient,
          { companyId: COMPANY, orderId: ORDER, userId: USER, detail: pendingDetail() },
          deps,
        ),
      /leads\.convert/,
    );
    assert.equal(upserted, false);
  });

  it("failure before customer creation leaves no side effects; retry succeeds", async () => {
    let failUpsert = true;
    let customers = 0;
    let converts = 0;
    let approves = 0;
    const deps = baseDeps({
      async upsertCustomerByPhone() {
        if (failUpsert) throw new Error("upsert boom");
        customers += 1;
        return { customerId: CUSTOMER };
      },
      async convertLead() {
        converts += 1;
      },
      async approvePurchaseAtomic() {
        approves += 1;
        return { customerId: CUSTOMER, leadId: LEAD, alreadyApproved: false };
      },
    });
    await assert.rejects(
      () =>
        confirmSalesOrderPurchaseCore(
          fakeClient,
          { companyId: COMPANY, orderId: ORDER, userId: USER, detail: pendingDetail() },
          deps,
        ),
      /upsert boom/,
    );
    failUpsert = false;
    const result = await confirmSalesOrderPurchaseCore(
      fakeClient,
      { companyId: COMPANY, orderId: ORDER, userId: USER, detail: pendingDetail() },
      deps,
    );
    assert.equal(result.customerId, CUSTOMER);
    assert.equal(customers, 1);
    assert.equal(converts, 1);
    assert.equal(approves, 1);
  });

  it("failure after customer upsert; retry does not duplicate convert/approve when deps are idempotent", async () => {
    let failConvert = true;
    let customers = 0;
    let converts = 0;
    let approves = 0;
    const deps = baseDeps({
      async upsertCustomerByPhone() {
        customers += 1;
        return { customerId: CUSTOMER };
      },
      async convertLead() {
        converts += 1;
        if (failConvert) throw new Error("convert boom");
      },
      async approvePurchaseAtomic() {
        approves += 1;
        return { customerId: CUSTOMER, leadId: LEAD, alreadyApproved: false };
      },
    });
    await assert.rejects(
      () =>
        confirmSalesOrderPurchaseCore(
          fakeClient,
          { companyId: COMPANY, orderId: ORDER, userId: USER, detail: pendingDetail() },
          deps,
        ),
      /convert boom/,
    );
    assert.equal(customers, 1);
    assert.equal(approves, 0);
    failConvert = false;
    // Idempotent upsert: same customer id on retry
    const result = await confirmSalesOrderPurchaseCore(
      fakeClient,
      { companyId: COMPANY, orderId: ORDER, userId: USER, detail: pendingDetail() },
      deps,
    );
    assert.equal(result.customerId, CUSTOMER);
    assert.equal(customers, 2); // phone-idempotent upsert may be called again
    assert.equal(converts, 2);
    assert.equal(approves, 1);
  });

  it("failure after convert before approve RPC; retry resumes and confirms once", async () => {
    let failApprove = true;
    let converts = 0;
    let approves = 0;
    const deps = baseDeps({
      async convertLead() {
        converts += 1;
      },
      async approvePurchaseAtomic() {
        approves += 1;
        if (failApprove) throw new Error("approve rpc boom");
        return { customerId: CUSTOMER, leadId: LEAD, alreadyApproved: false };
      },
    });
    await assert.rejects(
      () =>
        confirmSalesOrderPurchaseCore(
          fakeClient,
          { companyId: COMPANY, orderId: ORDER, userId: USER, detail: pendingDetail() },
          deps,
        ),
      /approve rpc boom/,
    );
    failApprove = false;
    const result = await confirmSalesOrderPurchaseCore(
      fakeClient,
      { companyId: COMPANY, orderId: ORDER, userId: USER, detail: pendingDetail() },
      deps,
    );
    assert.equal(result.alreadyApproved, false);
    assert.equal(converts, 2);
    assert.equal(approves, 2);
  });

  it("replay of already-approved order short-circuits without deps writes", async () => {
    let upserted = false;
    const deps = baseDeps({
      async upsertCustomerByPhone() {
        upserted = true;
        return { customerId: CUSTOMER };
      },
    });
    const result = await confirmSalesOrderPurchaseCore(
      fakeClient,
      {
        companyId: COMPANY,
        orderId: ORDER,
        userId: USER,
        detail: pendingDetail({ status: "confirmed", customerId: CUSTOMER }),
      },
      deps,
    );
    assert.equal(result.alreadyApproved, true);
    assert.equal(result.customerId, CUSTOMER);
    assert.equal(upserted, false);
  });

  it("orders without lead_id skip convert and still approve", async () => {
    let convertCalled = false;
    const deps = baseDeps({
      async convertLead() {
        convertCalled = true;
      },
      async approvePurchaseAtomic(input) {
        return { customerId: input.customerId, leadId: null, alreadyApproved: false };
      },
    });
    const result = await confirmSalesOrderPurchaseCore(
      fakeClient,
      {
        companyId: COMPANY,
        orderId: ORDER,
        userId: USER,
        detail: pendingDetail({ leadId: null }),
      },
      deps,
    );
    assert.equal(convertCalled, false);
    assert.equal(result.leadLinked, false);
    assert.equal(result.customerId, CUSTOMER);
  });
});
