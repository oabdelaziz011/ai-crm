import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../migrations");
const sql = readFileSync(resolve(migrationsDir, "534_restaurant_menu_foundation.sql"), "utf8");
const publicRpcs = readFileSync(resolve(here, "../../lib/contabo-runtime/src/data-executor.ts"), "utf8");

const TABLES = [
  "restaurant_menu_versions",
  "restaurant_item_profiles",
  "restaurant_variant_groups",
  "restaurant_variants",
  "restaurant_modifier_groups",
  "restaurant_modifiers",
  "restaurant_branch_item_overrides",
  "restaurant_branch_variant_overrides",
  "restaurant_branch_modifier_overrides",
  "restaurant_content_translations",
];

const RPCS = [
  "restaurant_menu_ensure_draft",
  "restaurant_menu_category_save",
  "restaurant_menu_item_save",
  "restaurant_menu_item_archive",
  "restaurant_variant_group_save",
  "restaurant_variant_save",
  "restaurant_modifier_group_save",
  "restaurant_modifier_save",
  "restaurant_branch_item_override_save",
  "restaurant_content_translation_save",
  "restaurant_menu_publish",
  "restaurant_resolve_content_text",
  "restaurant_menu_list_categories",
  "restaurant_menu_list_items",
];

function functionBody(name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  assert.notEqual(start, -1, name);
  return sql.slice(start, sql.indexOf("\n$$;", start));
}

describe("migration 534 restaurant menu foundation", () => {
  it("follows migration 533 and stays unique", () => {
    const files = readdirSync(migrationsDir).filter((name) => /^\d{3}_/.test(name));
    const numbers = files.map((name) => Number(name.slice(0, 3)));
    assert.ok(Math.max(...numbers) >= 534);
    assert.equal(numbers.filter((value) => value === 534).length, 1);
    assert.equal(files.includes("533_restaurant_settings_foundation.sql"), true);
    assert.equal(files.includes("534_restaurant_menu_foundation.sql"), true);
  });

  it("reuses the product catalog and creates only the menu tables", () => {
    const created = [...sql.matchAll(/create table if not exists public\.(\w+)/g)].map((match) => match[1]);
    assert.deepEqual([...created].sort(), [...TABLES].sort());
    assert.match(sql, /'real_estate',\s*'restaurant_menu'/);
    assert.match(sql, /references public\.catalog_products\(id\)/);
    assert.doesNotMatch(sql, /alter table public\.sales_orders/);
    assert.doesNotMatch(sql, /alter table public\.conversations/);
  });

  it("keeps OCR, carts, orders, and online payment out of this phase", () => {
    assert.doesNotMatch(sql, /create table if not exists public\.\w*(ocr|extraction|upload|cart|order|payment)\w*/);
    assert.doesNotMatch(sql, /insert into public\.plan_features/);
    assert.doesNotMatch(sql, /insert into public\.company_feature_overrides/);
  });

  it("maps the menu permissions to the restaurants feature and default roles", () => {
    for (const action of ["view", "edit", "publish"]) {
      assert.match(sql, new RegExp(`\\('restaurants', 'restaurant\\.menu\\.${action}'\\)`));
      assert.match(sql, new RegExp(`\\('admin', 'restaurant\\.menu\\.${action}'\\)`));
      assert.match(sql, new RegExp(`\\('manager', 'restaurant\\.menu\\.${action}'\\)`));
    }
  });

  it("enables RLS and keeps authenticated table access read-only", () => {
    for (const table of TABLES) {
      assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`), table);
    }
    assert.match(sql, /company_id = internal\.current_company_id\(\)/);
    assert.match(sql, /grant select on table public\.%I to authenticated/);
    assert.doesNotMatch(sql, /grant [^;]*\b(insert|update|delete)\b[^;]* to authenticated/);
  });

  it("checks edit or publish permission inside every write RPC", () => {
    for (const name of RPCS.filter((rpc) => /_(save|archive)$/.test(rpc))) {
      assert.match(functionBody(name), /'restaurant\.menu\.edit'/, name);
    }
    assert.match(functionBody("restaurant_menu_publish"), /'restaurant\.menu\.publish'/);
    assert.match(functionBody("restaurant_branch_item_override_save"), /internal\.restaurant_can_access_branch\(p_branch_id\)/);
  });

  it("stores translations separately and resolves requested, default, then original", () => {
    const save = functionBody("restaurant_content_translation_save");
    assert.match(save, /insert into public\.restaurant_content_translations/);
    assert.doesNotMatch(save, /update public\.(catalog_products|product_categories)/);
    const start = sql.indexOf("create or replace function internal.restaurant_resolve_text(");
    const resolver = sql.slice(start, sql.indexOf("\n$$;", start));
    const requested = resolver.indexOf("t.language = p_requested_language");
    const fallback = resolver.indexOf("t.language = p_default_language");
    const original = resolver.indexOf("coalesce(p_original, '')");
    assert.ok(requested > 0 && requested < fallback && fallback < original);
  });

  it("does not publish restaurant RPCs to anonymous callers", () => {
    // Phase 5 may list website_public_restaurant_* only; private restaurant_* stay off PUBLIC_RPCS.
    assert.doesNotMatch(publicRpcs, /"restaurant_/);
    assert.doesNotMatch(publicRpcs, /restaurant_menu_ensure_draft/);
    assert.doesNotMatch(publicRpcs, /restaurant_menu_item_save/);
    for (const name of RPCS) {
      assert.match(sql, new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon`), name);
    }
  });

  it("keeps restaurant menu items out of the public website products list", () => {
    assert.match(sql, /p\.product_type <> 'restaurant_menu'/);
    assert.match(sql, /create or replace function public\.website_public_products/);
  });

  it("clones the published menu into a new draft so later edits keep continuity", () => {
    assert.match(sql, /create or replace function internal\.restaurant_menu_clone_version/);
    const ensureDraft = sql.slice(sql.lastIndexOf("create or replace function public.restaurant_menu_ensure_draft("));
    assert.match(ensureDraft, /restaurant_menu_clone_version/);
  });
});
