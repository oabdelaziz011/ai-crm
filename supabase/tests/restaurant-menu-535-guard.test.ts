import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../migrations");
const sql = readFileSync(resolve(migrationsDir, "535_restaurant_menu_ai_import.sql"), "utf8");
const publicRpcs = readFileSync(resolve(here, "../../lib/contabo-runtime/src/data-executor.ts"), "utf8");

const TABLES = [
  "restaurant_menu_import_jobs",
  "restaurant_menu_import_files",
];

const RPCS = [
  "restaurant_menu_import_create",
  "restaurant_menu_import_attach_file",
  "restaurant_menu_import_mark_processing",
  "restaurant_menu_import_store_extraction",
  "restaurant_menu_import_mark_failed",
  "restaurant_menu_import_save_review",
  "restaurant_menu_import_confirm",
  "restaurant_menu_import_discard",
  "restaurant_menu_import_retry",
  "restaurant_menu_import_list",
  "restaurant_menu_import_get",
];

function functionBody(name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  assert.notEqual(start, -1, name);
  return sql.slice(start, sql.indexOf("\n$$;", start));
}

describe("migration 535 restaurant menu AI import", () => {
  it("is the next migration after 534 and stays unique", () => {
    const files = readdirSync(migrationsDir).filter((name) => /^\d{3}_/.test(name));
    const numbers = files.map((name) => Number(name.slice(0, 3)));
    assert.ok(Math.max(...numbers) >= 535);
    assert.equal(numbers.filter((value) => value === 535).length, 1);
    assert.equal(files.includes("534_restaurant_menu_foundation.sql"), true);
    assert.equal(files.includes("535_restaurant_menu_ai_import.sql"), true);
  });

  it("creates only the import job and file tables", () => {
    const created = [...sql.matchAll(/create table if not exists public\.(\w+)/g)].map((match) => match[1]);
    assert.deepEqual([...created].sort(), [...TABLES].sort());
    for (const table of TABLES) {
      assert.match(sql, new RegExp(`create table if not exists public\\.${table}\\b`), table);
    }
  });

  it("keeps carts, orders, checkout, payment, and website products out of this phase", () => {
    assert.match(sql, /No carts, orders, website, payment, or promotions/);
    assert.doesNotMatch(sql, /create table if not exists public\.\w*(cart|order|checkout|payment|promotion)\w*/);
    assert.doesNotMatch(sql, /website_public_products/);
    assert.doesNotMatch(sql, /insert into public\.plan_features/);
    assert.doesNotMatch(sql, /insert into public\.company_feature_overrides/);
  });

  it("maps restaurant.menu.import to the restaurants feature and default roles", () => {
    assert.match(sql, /'restaurant\.menu\.import', 'Restaurants'/);
    assert.match(sql, /\('restaurants', 'restaurant\.menu\.import'\)/);
    assert.match(sql, /\('admin', 'restaurant\.menu\.import'\)/);
    assert.match(sql, /\('manager', 'restaurant\.menu\.import'\)/);
    assert.match(sql, /535 fail-closed: missing restaurant menu import permission/);
  });

  it("enables RLS and keeps authenticated table access read-only", () => {
    for (const table of TABLES) {
      assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`), table);
    }
    assert.match(sql, /company_id = internal\.current_company_id\(\)/);
    assert.match(sql, /'restaurant\.menu\.import'/);
    assert.match(sql, /'restaurant\.menu\.view'/);
    assert.match(sql, /'restaurant\.settings\.view'/);
    assert.match(sql, /'restaurant\.settings\.manage'/);
    assert.match(sql, /grant select on table public\.%I to authenticated/);
    assert.doesNotMatch(sql, /grant [^;]*\b(insert|update|delete)\b[^;]* to authenticated/);
    assert.doesNotMatch(sql, /for (insert|update|delete) to authenticated/);
  });

  it("keeps raw provider output separate from the editable review payload", () => {
    assert.match(sql, /raw_provider_output jsonb/);
    assert.match(sql, /review_payload jsonb/);
    assert.match(sql, /Never merged into review_payload/);
    const store = functionBody("restaurant_menu_import_store_extraction");
    assert.match(store, /raw_provider_output = p_raw_provider_output/);
    assert.match(store, /review_payload = p_review_payload/);
    assert.doesNotMatch(store, /review_payload\s*=\s*p_raw_provider_output/);
    assert.doesNotMatch(store, /raw_provider_output\s*\|\|/);
    const review = functionBody("restaurant_menu_import_save_review");
    assert.match(review, /review_payload = p_review_payload/);
    assert.doesNotMatch(review, /raw_provider_output/);
  });

  it("confirms idempotently into the draft and validates uploads", () => {
    const confirm = functionBody("restaurant_menu_import_confirm");
    assert.match(confirm, /p_confirmation_token/);
    assert.match(confirm, /confirmation_token = p_confirmation_token/);
    assert.match(confirm, /import_already_confirmed/);
    assert.match(confirm, /invalid_price/);
    assert.match(confirm, /status = 'imported'/);
    assert.match(confirm, /confirmed_payload = review_payload/);
    assert.match(confirm, /'restaurant_menu'/);
    assert.match(confirm, /restaurant_item_profiles/);
    assert.match(confirm, /jsonb_build_object\('restaurant_menu', true\)/);
    assert.doesNotMatch(confirm, /raw_provider_output/);
    assert.doesNotMatch(confirm, /restaurant_branch_item_overrides/);
    assert.doesNotMatch(confirm, /website_public_products/);

    const attach = functionBody("restaurant_menu_import_attach_file");
    assert.match(attach, /image\/jpeg/);
    assert.match(attach, /image\/png/);
    assert.match(attach, /image\/webp/);
    assert.match(attach, /application\/pdf/);
    assert.match(attach, /10485760/);
    assert.match(attach, /p_size_bytes/);
    assert.match(attach, /p_page_count/);
    assert.match(attach, /status = 'uploading'/);

    const retry = functionBody("restaurant_menu_import_retry");
    assert.match(retry, /status = 'pending'/);
    assert.doesNotMatch(retry, /insert into public\.catalog_products/);
    assert.doesNotMatch(retry, /insert into public\.restaurant_item_profiles/);
    assert.doesNotMatch(retry, /delete from public\.restaurant_menu_import_files/);
  });

  it("checks import or edit permission on writes and view access on reads", () => {
    for (const name of [
      "restaurant_menu_import_create",
      "restaurant_menu_import_attach_file",
      "restaurant_menu_import_confirm",
      "restaurant_menu_import_save_review",
    ]) {
      assert.match(functionBody(name), /restaurant_menu_import_assert_access/, name);
    }
    assert.match(sql, /'restaurant\.menu\.import'/);
    assert.match(sql, /'restaurant\.menu\.edit'/);
    assert.match(functionBody("restaurant_menu_import_list"), /limit 50/);
    assert.match(functionBody("restaurant_menu_import_list"), /created_at desc/);
    assert.match(functionBody("restaurant_menu_import_get"), /'files'/);
  });

  it("does not publish restaurant import RPCs to anonymous callers", () => {
    assert.doesNotMatch(publicRpcs, /restaurant_menu_import_/);
    for (const name of RPCS) {
      assert.match(sql, new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon`), name);
      assert.match(sql, new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to authenticated, service_role`), name);
    }
  });
});
