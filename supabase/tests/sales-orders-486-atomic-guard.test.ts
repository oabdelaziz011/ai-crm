import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const sql = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../migrations/486_sales_order_create_atomic.sql"),
  "utf8",
);

describe("migration 486 sales_order_create_atomic guard", () => {
  it("defines sales_order_create_atomic with p_order and p_items", () => {
    assert.match(sql, /create or replace function public\.sales_order_create_atomic\s*\(\s*p_order jsonb,\s*p_items jsonb\s*\)/i);
  });

  it("is security definer with explicit public search_path", () => {
    assert.match(sql, /security definer/i);
    assert.match(sql, /set search_path\s*=\s*public/i);
  });

  it("revokes PUBLIC and authenticated; grants service_role only", () => {
    assert.match(sql, /revoke all on function public\.sales_order_create_atomic\(jsonb, jsonb\) from public/i);
    assert.match(sql, /revoke all on function public\.sales_order_create_atomic\(jsonb, jsonb\) from authenticated/i);
    assert.match(sql, /grant execute on function public\.sales_order_create_atomic\(jsonb, jsonb\)\s+to service_role/i);
    assert.doesNotMatch(
      sql,
      /grant execute on function public\.sales_order_create_atomic\(jsonb, jsonb\)\s+to authenticated/i,
    );
  });

  it("rejects authenticated/anon JWT roles and forces COD unpaid", () => {
    assert.match(sql, /SALES_ORDER_FORBIDDEN_ROLE/);
    assert.match(sql, /'cash_on_delivery'/);
    assert.match(sql, /'unpaid'/);
    assert.match(sql, /SALES_ORDER_STATUS_INVALID/);
  });

  it("validates company and tenant FK scope for customer and zone", () => {
    assert.match(sql, /SALES_ORDER_COMPANY_REQUIRED/);
    assert.match(sql, /SALES_ORDER_CUSTOMER_TENANT_MISMATCH/);
    assert.match(sql, /SALES_ORDER_ZONE_TENANT_MISMATCH/);
  });

  it("inserts order header, line items, and initial status event", () => {
    assert.match(sql, /insert into public\.sales_orders/i);
    assert.match(sql, /insert into public\.sales_order_items/i);
    assert.match(sql, /insert into public\.sales_order_status_events/i);
  });

  it("handles fingerprint idempotency and unique_violation race", () => {
    assert.match(sql, /confirmation_fingerprint/);
    assert.match(sql, /already_existed/);
    assert.match(sql, /unique_violation/);
  });
});
