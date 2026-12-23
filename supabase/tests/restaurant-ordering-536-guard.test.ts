import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../migrations");
const sql = readFileSync(resolve(migrationsDir, "536_restaurant_ordering_engine.sql"), "utf8");
const publicRpcs = readFileSync(resolve(here, "../../lib/contabo-runtime/src/data-executor.ts"), "utf8");

const TABLES = [
  "restaurant_delivery_zones",
  "restaurant_carts",
  "restaurant_cart_items",
  "restaurant_cart_item_modifiers",
  "restaurant_orders",
  "restaurant_order_items",
];

const RPCS = [
  "restaurant_delivery_zone_save",
  "restaurant_delivery_zone_list",
  "restaurant_cart_create",
  "restaurant_cart_get",
  "restaurant_cart_set_fulfillment",
  "restaurant_cart_set_guest_contact",
  "restaurant_cart_add_item",
  "restaurant_cart_update_item",
  "restaurant_cart_remove_item",
  "restaurant_cart_price",
  "restaurant_order_confirm",
  "restaurant_order_get",
  "restaurant_order_list",
  "restaurant_order_transition_status",
  "restaurant_order_transition_fulfillment",
  "restaurant_order_mark_cod_collected",
];

function functionBody(name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  assert.notEqual(start, -1, name);
  return sql.slice(start, sql.indexOf("\n$$;", start));
}

describe("migration 536 restaurant ordering foundation", () => {
  it("follows migration 535 and stays unique", () => {
    const files = readdirSync(migrationsDir).filter((name) => /^\d{3}_/.test(name));
    const numbers = files.map((name) => Number(name.slice(0, 3)));
    assert.ok(Math.max(...numbers) >= 536);
    assert.equal(numbers.filter((value) => value === 536).length, 1);
    assert.equal(files.includes("535_restaurant_menu_ai_import.sql"), true);
    assert.equal(files.includes("536_restaurant_ordering_engine.sql"), true);
    const ordered = [...files].sort();
    assert.ok(ordered.indexOf("535_restaurant_menu_ai_import.sql") < ordered.indexOf("536_restaurant_ordering_engine.sql"));
  });

  it("creates carts and orders without reusing sales orders or promotions", () => {
    const created = [...sql.matchAll(/create table if not exists public\.(\w+)/g)].map((match) => match[1]);
    assert.deepEqual([...created].sort(), [...TABLES].sort());
    for (const table of TABLES) {
      assert.match(sql, new RegExp(`create table if not exists public\\.${table}\\b`), table);
    }
    assert.match(sql, /create table if not exists public\.restaurant_carts\b/);
    assert.match(sql, /create table if not exists public\.restaurant_orders\b/);
    assert.doesNotMatch(sql, /alter table public\.sales_orders\b/);
    assert.doesNotMatch(sql, /alter table public\.sales_order_items\b/);
    assert.doesNotMatch(sql, /alter table public\.company_delivery_zones\b/);
    assert.doesNotMatch(sql, /create table if not exists public\.\w*promotion\w*/);
    assert.doesNotMatch(sql, /insert into public\.plan_features/);
    assert.doesNotMatch(sql, /insert into public\.company_feature_overrides/);
  });

  it("does not enable online payment or a staff mark-paid path", () => {
    assert.doesNotMatch(sql, /online_payment_enabled\s*(?:=|:=)\s*true/);
    assert.match(sql, /payment_status paid is only via trusted payment confirmation \(out of scope\)/);
    assert.match(sql, /COD uses cod_pending until collected/);
    assert.match(sql, /Online payment is not enabled/);
    assert.match(functionBody("restaurant_order_confirm"), /payment_unavailable/);
    assert.match(functionBody("restaurant_order_confirm"), /cod_pending/);
    assert.match(functionBody("restaurant_order_mark_cod_collected"), /payment_status is distinct from 'cod_pending'/);
    assert.match(functionBody("restaurant_order_mark_cod_collected"), /payment_status = 'paid'/);
    assert.doesNotMatch(sql, /function public\.restaurant_order_mark_paid\b/);
    assert.doesNotMatch(sql, /create table if not exists public\.\w*(payment|checkout|channel)\w*/);
  });

  it("maps order permissions to the restaurants feature and admin and manager templates", () => {
    assert.match(sql, /'restaurant\.orders\.view'/);
    assert.match(sql, /'restaurant\.orders\.manage'/);
    assert.match(sql, /\('restaurants', 'restaurant\.orders\.view'\)/);
    assert.match(sql, /\('restaurants', 'restaurant\.orders\.manage'\)/);
    assert.match(sql, /\('admin', 'restaurant\.orders\.view'\)/);
    assert.match(sql, /\('admin', 'restaurant\.orders\.manage'\)/);
    assert.match(sql, /\('manager', 'restaurant\.orders\.view'\)/);
    assert.match(sql, /\('manager', 'restaurant\.orders\.manage'\)/);
    assert.match(sql, /536 fail-closed: missing restaurant order permissions/);
    assert.match(sql, /536 fail-closed: restaurant order permissions not mapped to restaurants/);
    assert.match(sql, /536 fail-closed: admin or manager template missing restaurant order permissions/);
  });

  it("enables RLS and keeps authenticated table access read-only", () => {
    for (const table of TABLES) {
      assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`), table);
    }
    assert.match(sql, /company_id = internal\.current_company_id\(\)/);
    assert.match(sql, /internal\.company_has_permission\(company_id, ''restaurant\.orders\.view''\)/);
    assert.match(sql, /internal\.company_has_permission\(company_id, ''restaurant\.orders\.manage''\)/);
    assert.match(sql, /internal\.company_has_permission\(company_id, ''restaurant\.settings\.view''\)/);
    assert.match(sql, /internal\.company_has_permission\(company_id, ''restaurant\.settings\.manage''\)/);
    assert.match(sql, /internal\.super_admin_cross_company\(\)/);
    assert.match(sql, /grant select on table public\.%I to authenticated/);
    assert.doesNotMatch(sql, /grant [^;]*\b(insert|update|delete)\b[^;]* to authenticated/);
    assert.doesNotMatch(sql, /for (insert|update|delete) to authenticated/);
  });

  it("keeps idempotency unique per company and revokes anonymous execute", () => {
    assert.match(sql, /constraint restaurant_orders_company_idempotency_key unique \(company_id, idempotency_key\)/);
    assert.match(sql, /constraint restaurant_orders_company_order_number_key unique \(company_id, order_number\)/);
    assert.match(sql, /536 fail-closed: idempotency unique missing/);
    // Phase 5 may list website_public_restaurant_order_track; private restaurant_order_* stay quoted off the list.
    assert.doesNotMatch(publicRpcs, /"restaurant_order_/);
    assert.doesNotMatch(publicRpcs, /"restaurant_cart_/);
    for (const name of RPCS) {
      assert.match(sql, new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon`), name);
      assert.match(sql, new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to authenticated, service_role`), name);
    }
  });

  it("prices on the server and confirms from the published menu", () => {
    const price = functionBody("restaurant_cart_price");
    assert.match(price, /restaurant_cart_price_breakdown/);
    assert.match(price, /Never trusts client prices/);
    assert.match(sql, /internal\.restaurant_cart_default_ttl_minutes/);
    assert.match(sql, /select 60;/);
    assert.match(sql, /Does not update restaurant_settings/);
    assert.match(sql, /Changing content_language must not clear cart items/);
    assert.match(sql, /internal\.restaurant_module_enabled/);
    assert.match(sql, /internal\.restaurant_can_access_branch/);
    assert.match(sql, /internal\.restaurant_audit/);
    assert.match(sql, /product_type is distinct from 'restaurant_menu'/);
    assert.match(sql, /menu_not_published/);
    assert.match(sql, /round\(/);

    const confirm = functionBody("restaurant_order_confirm");
    assert.match(confirm, /idempotency_key = v_key/);
    assert.match(confirm, /restaurant_cart_price_breakdown/);
    assert.match(confirm, /payment_unavailable/);
    assert.match(confirm, /when unique_violation then/);
    assert.match(confirm, /status = 'confirmed'/);
    assert.doesNotMatch(confirm, /last_pricing_breakdown\)/);

    const guest = functionBody("restaurant_cart_set_guest_contact");
    assert.match(guest, /Does not set customer_id from phone/);
    assert.doesNotMatch(guest, /customer_id\s*=/);
    assert.doesNotMatch(guest, /from public\.customers/);

    assert.match(functionBody("restaurant_order_transition_status"), /restaurant_order_assert_status_transition/);
    assert.match(functionBody("restaurant_order_transition_fulfillment"), /restaurant_order_assert_fulfillment_transition/);
    assert.match(sql, /pending -> confirmed \| cancelled/);
    assert.match(sql, /completed and cancelled are terminal/);
  });
});
