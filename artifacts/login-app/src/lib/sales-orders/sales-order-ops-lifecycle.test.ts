/**
 * Pure unit tests for sales order approve / reject / assign / notify rules (no Supabase).
 * Helpers mirror production checks in sales-orders-query.ts.
 */
process.env.VITE_SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.VITE_SUPABASE_ANON_KEY ??= "test-anon-key";
process.env.VITE_SUPABASE_PUBLISHABLE_KEY ??= "test-publishable-key";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SalesOrderStatus } from "./sales-order-types.js";
import type { SalesOrderDetail } from "./sales-order-types.js";

const { buildDeliveryNotifyIdempotencyKey, buildDeliveryWorkerDispatchMessage } = await import(
  "./sales-orders-query.js"
);

function evaluateApproveEligibility(status: SalesOrderStatus): { ok: true } | { ok: false; error: string } {
  if (status !== "pending_approval") {
    return { ok: false, error: "Only pending_approval orders can be approved." };
  }
  return { ok: true };
}

function evaluateRejectEligibility(status: SalesOrderStatus): { ok: true } | { ok: false; error: string } {
  if (status !== "pending_approval") {
    return { ok: false, error: "Only pending_approval orders can be rejected." };
  }
  return { ok: true };
}

type AssignEligibilityInput = {
  status: SalesOrderStatus;
  assignedDeliveryWorkerId: string | null;
  deliveryZoneId: string | null;
  workerActive: boolean;
  workerInZone: boolean;
  reassign: boolean;
  reassignmentReason?: string;
};

function evaluateAssignDelivery(
  input: AssignEligibilityInput,
): { ok: true } | { ok: false; error: string } {
  if (input.status === "cancelled") {
    return { ok: false, error: "Cancelled orders cannot be assigned or dispatched." };
  }

  if (input.reassign) {
    if (!input.assignedDeliveryWorkerId) {
      return { ok: false, error: "Order is not assigned; use assign instead of reassign." };
    }
    if (!input.reassignmentReason?.trim()) {
      return { ok: false, error: "Reassignment reason is required." };
    }
    if (
      input.status !== "out_for_delivery" &&
      input.status !== "processing" &&
      input.status !== "confirmed"
    ) {
      return { ok: false, error: "Order cannot be reassigned in its current status." };
    }
  } else {
    if (input.assignedDeliveryWorkerId) {
      return { ok: false, error: "Order is already assigned. Use reassign to change the worker." };
    }
    if (input.status !== "confirmed" && input.status !== "processing") {
      return { ok: false, error: "Only confirmed orders can be assigned to a delivery worker." };
    }
  }

  if (!input.deliveryZoneId) {
    return { ok: false, error: "Order has no delivery zone; cannot assign a worker." };
  }
  if (!input.workerActive) {
    return { ok: false, error: "Delivery worker not found or inactive." };
  }
  if (!input.workerInZone) {
    return { ok: false, error: "Worker is not mapped to this order delivery zone." };
  }
  return { ok: true };
}

/** Mirrors prepareDeliveryNotifyRetry skip when notify already sent for this assignment. */
function shouldSkipDeliveryNotifyRetry(detail: {
  deliveryNotifyStatus: string;
  deliveryNotifyIdempotencyKey: string | null;
  deliveryNotifyMessageId: string | null;
}): boolean {
  return (
    detail.deliveryNotifyStatus === "sent" &&
    !!detail.deliveryNotifyIdempotencyKey &&
    !!detail.deliveryNotifyMessageId
  );
}

const assignDefaults: AssignEligibilityInput = {
  status: "confirmed",
  assignedDeliveryWorkerId: null,
  deliveryZoneId: "zone-1",
  workerActive: true,
  workerInZone: true,
  reassign: false,
};

describe("sales order ops lifecycle (pure rules)", () => {
  it("pending_approval can approve and reject", () => {
    assert.deepEqual(evaluateApproveEligibility("pending_approval"), { ok: true });
    assert.deepEqual(evaluateRejectEligibility("pending_approval"), { ok: true });
    assert.equal(evaluateApproveEligibility("confirmed").ok, false);
    assert.equal(evaluateRejectEligibility("confirmed").ok, false);
  });

  it("rejected human path (cancelled) cannot dispatch or assign", () => {
    const result = evaluateAssignDelivery({
      ...assignDefaults,
      status: "cancelled",
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.error, /Cancelled orders cannot be assigned or dispatched/);
    }
  });

  it("pending_approval cannot dispatch (assign)", () => {
    const result = evaluateAssignDelivery({
      ...assignDefaults,
      status: "pending_approval",
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.error, /Only confirmed orders can be assigned/);
    }
  });

  it("confirmed and processing can assign when worker is in zone", () => {
    for (const status of ["confirmed", "processing"] as const) {
      const result = evaluateAssignDelivery({ ...assignDefaults, status });
      assert.deepEqual(result, { ok: true });
    }
  });

  it("worker outside zone is rejected", () => {
    const result = evaluateAssignDelivery({
      ...assignDefaults,
      workerInZone: false,
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.error, /not mapped to this order delivery zone/);
    }
  });

  it("already assigned requires reassign", () => {
    const result = evaluateAssignDelivery({
      ...assignDefaults,
      assignedDeliveryWorkerId: "worker-a",
      reassign: false,
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.error, /already assigned.*reassign/i);
    }

    const reassignOk = evaluateAssignDelivery({
      ...assignDefaults,
      status: "out_for_delivery",
      assignedDeliveryWorkerId: "worker-a",
      reassign: true,
      reassignmentReason: "Customer asked",
    });
    assert.deepEqual(reassignOk, { ok: true });
  });

  it("skips transport notify retry when status sent and messageId set", () => {
    const key = buildDeliveryNotifyIdempotencyKey({
      orderId: "ord-1",
      workerId: "w-1",
    });
    assert.equal(
      shouldSkipDeliveryNotifyRetry({
        deliveryNotifyStatus: "sent",
        deliveryNotifyIdempotencyKey: key,
        deliveryNotifyMessageId: "msg-1",
      }),
      true,
    );
    assert.equal(
      shouldSkipDeliveryNotifyRetry({
        deliveryNotifyStatus: "sent",
        deliveryNotifyIdempotencyKey: key,
        deliveryNotifyMessageId: null,
      }),
      false,
    );
    assert.equal(
      shouldSkipDeliveryNotifyRetry({
        deliveryNotifyStatus: "failed",
        deliveryNotifyIdempotencyKey: key,
        deliveryNotifyMessageId: "msg-1",
      }),
      false,
    );
  });

  it("buildDeliveryWorkerDispatchMessage includes order number and COD total", () => {
    const detail = {
      orderNumber: "SO-100",
      customerName: "Ali",
      customerPhone: "+201000000001",
      deliveryGovernorate: "Cairo",
      deliveryCityArea: "Nasr City",
      deliveryAddress: "Street 5",
      totalAmount: 500,
      currency: "EGP",
      itemsSummary: "Widget x2",
    } as SalesOrderDetail;
    const text = buildDeliveryWorkerDispatchMessage(detail, "Ahmed Driver");
    assert.match(text, /SO-100/);
    assert.match(text, /Ahmed Driver/);
    assert.match(text, /500 EGP/);
    assert.match(text, /Widget x2/);
  });
});