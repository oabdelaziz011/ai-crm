import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const sql = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../migrations/484_sales_order_create_atomic.sql"),
  "utf8",
);

describe("migration 484 sales_order_create_atomic guard", () => {
  it("defines sales_order_create_atomic with p_order and p_items", () => {
    assert.match(sql, /create or replace function public\.sales_order_create_atomic/i);
    assert.match(sql, /p_order jsonb/);
    assert.match(sql, /p_items jsonb/);
  });

  it("inserts order header, line items, and initial status event", () => {
    assert.match(sql, /insert into public\.sales_orders/i);
    assert.match(sql, /insert into public\.sales_order_items/i);
    assert.match(sql, /insert into public\.sales_order_status_events/i);
  });

  it("handles fingerprint idempotency and unique_violation race", () => {
    assert.match(sql, /confirmation_fingerprint/);
    assert.match(sql, /already_existed/);
    assert.match(sql, /when unique_violation then/);
  });

  it("grants execute to authenticated and service_role only", () => {
    assert.match(sql, /revoke all on function public\.sales_order_create_atomic/);
    assert.match(sql, /grant execute on function public\.sales_order_create_atomic\(jsonb, jsonb\)/);
    assert.match(sql, /to authenticated, service_role/);
  });

  it("uses security definer and public search_path", () => {
    assert.match(sql, /security definer/);
    assert.match(sql, /set search_path = public/);
  });
});