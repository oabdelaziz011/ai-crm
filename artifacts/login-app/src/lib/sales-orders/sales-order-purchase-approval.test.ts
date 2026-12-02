import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../../../../");

describe("sales order purchase approval boundary", () => {
  it("approveSalesOrder delegates to purchase confirmation core", () => {
    const query = readFileSync(
      resolve(root, "artifacts/login-app/src/lib/sales-orders/sales-orders-query.ts"),
      "utf8",
    );
    assert.match(query, /confirmSalesOrderPurchaseCore/);
    assert.match(query, /sales-order-purchase-approval/);
  });

  it("purchase approval module uses approve RPC and originating-lead linker", () => {
    const source = readFileSync(
      resolve(root, "artifacts/login-app/src/lib/sales-orders/sales-order-purchase-approval.ts"),
      "utf8",
    );
    assert.match(source, /sales_order_approve_purchase_atomic/);
    assert.match(source, /convertLead/);
    assert.match(source, /upsertCustomerByPhone/);
    assert.match(source, /orders\.approve/);
    assert.match(source, /ConfirmPurchaseDeps/);
    assert.doesNotMatch(source, /customer_id → leads|from customer's leads/i);
  });

  it("migration 492 adds orders.approve RBAC and hardens approve RPC", () => {
    const sql = readFileSync(
      resolve(root, "supabase/migrations/492_sales_order_purchase_approve_rbac.sql"),
      "utf8",
    );
    assert.match(sql, /orders\.approve/);
    assert.match(sql, /leads\.convert/);
    assert.match(sql, /has_company_permission\(p_company_id, 'orders\.approve'\)/);
    assert.match(sql, /sales_order_approve_purchase_atomic/);
  });

  it("reject path remains a status-only cancellation without customer upsert", () => {
    const query = readFileSync(
      resolve(root, "artifacts/login-app/src/lib/sales-orders/sales-orders-query.ts"),
      "utf8",
    );
    const rejectStart = query.indexOf("export async function rejectSalesOrder");
    const rejectEnd = query.indexOf("export function allowedLifecycleTransitionsFrom");
    assert.ok(rejectStart > 0 && rejectEnd > rejectStart);
    const rejectBody = query.slice(rejectStart, rejectEnd);
    assert.match(rejectBody, /pending_approval/);
    assert.match(rejectBody, /cancelled/);
    assert.doesNotMatch(rejectBody, /upsertCustomerByPhone|createCustomer|convertLead/);
  });

  it("migration 491 adds lead_id and approve RPC", () => {
    const sql = readFileSync(
      resolve(root, "supabase/migrations/491_sales_order_lead_attribution.sql"),
      "utf8",
    );
    assert.match(sql, /add column if not exists lead_id/);
    assert.match(sql, /sales_orders_enforce_lead_tenant/);
    assert.match(sql, /sales_order_approve_purchase_atomic/);
    assert.match(sql, /pending_approval.*v_customer_id := null/s);
  });
});
