import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../migrations");
const sql = readFileSync(resolve(migrationsDir, "533_restaurant_settings_foundation.sql"), "utf8");
const publicRpcs = readFileSync(resolve(here, "../../lib/contabo-runtime/src/data-executor.ts"), "utf8");

describe("migration 533 restaurant settings foundation", () => {
  it("follows migration 532 and stays unique", () => {
    const files = readdirSync(migrationsDir).filter((name) => /^\d{3}_/.test(name));
    const numbers = files.map((name) => Number(name.slice(0, 3)));
    assert.equal(numbers.filter((value) => value === 533).length, 1);
    assert.equal(files.includes("532_company_workspace_super_admin_scope.sql"), true);
    assert.equal(files.includes("533_restaurant_settings_foundation.sql"), true);
  });

  it("reuses companies and branches without creating restaurant tenant tables", () => {
    assert.match(sql, /create table if not exists public\.restaurant_settings/);
    assert.match(sql, /create table if not exists public\.restaurant_branch_settings/);
    assert.match(sql, /references public\.companies\(id\)/);
    assert.match(sql, /references public\.branches\(id\)/);
    assert.doesNotMatch(sql, /create table if not exists public\.restaurants\b/);
    assert.doesNotMatch(sql, /create table if not exists public\.restaurant_branches\b/);
    assert.doesNotMatch(sql, /create table if not exists public\.customers\b/);
    assert.doesNotMatch(sql, /create table if not exists public\.web_presence_pages\b/);
    assert.doesNotMatch(sql, /alter table public\.sales_orders/);
    assert.doesNotMatch(sql, /alter table public\.conversations/);
  });

  it("adds optional branch coordinates and keeps payment and language decisions unset", () => {
    assert.match(sql, /add column if not exists latitude numeric\(9,6\)/);
    assert.match(sql, /add column if not exists longitude numeric\(9,6\)/);
    assert.match(sql, /Not used for automatic branch selection/);
    assert.match(sql, /default_content_language text/);
    assert.match(sql, /cart_ttl_minutes integer/);
    assert.match(sql, /check \(online_payment_enabled = false\)/);
    assert.match(sql, /new\.online_payment_enabled := false/);
    assert.match(sql, /insert into public\.restaurant_settings \(/);
    assert.equal((sql.match(/insert into public\.restaurant_settings/g) ?? []).length, 1);
    assert.match(sql, /create or replace function public\.restaurant_settings_save/);
    assert.doesNotMatch(sql, /insert into public\.plan_features/);
    assert.doesNotMatch(sql, /insert into public\.company_feature_overrides/);
  });

  it("defines the restaurants feature disabled by default and maps settings permissions", () => {
    assert.match(sql, /'restaurants'/);
    assert.match(sql, /false,\s*true,\s*true,\s*78/);
    assert.match(sql, /'restaurant\.settings\.view'/);
    assert.match(sql, /'restaurant\.settings\.manage'/);
    assert.match(sql, /\('restaurants', 'restaurant\.settings\.view'\)/);
    assert.match(sql, /\('restaurants', 'restaurant\.settings\.manage'\)/);
    assert.match(sql, /\('admin', 'restaurant\.settings\.manage'\)/);
    assert.match(sql, /\('manager', 'restaurant\.settings\.view'\)/);
  });

  it("scopes branch reads and keeps writes on RPCs with RLS", () => {
    assert.match(sql, /internal\.restaurant_can_access_branch/);
    assert.match(sql, /user_branch_assignments/);
    assert.match(sql, /manager_user_id = auth\.uid\(\)/);
    assert.match(sql, /restaurant\.settings\.manage/);
    assert.match(sql, /enable row level security/);
    assert.match(sql, /grant select on table public\.restaurant_settings to authenticated/);
    assert.match(sql, /grant select on table public\.restaurant_branch_settings to authenticated/);
    assert.doesNotMatch(sql, /grant (insert|update|delete) on table public\.restaurant_settings to authenticated/);
    assert.doesNotMatch(sql, /grant (insert|update|delete) on table public\.restaurant_branch_settings to authenticated/);
    assert.match(sql, /revoke all on function public\.restaurant_settings_save/);
    assert.match(sql, /internal\.restaurant_hours_are_valid/);
  });

  it("does not publish restaurant RPCs to anonymous callers", () => {
    // Phase 5 may list website_public_restaurant_* only; private restaurant_* stay off PUBLIC_RPCS.
    assert.doesNotMatch(publicRpcs, /"restaurant_/);
    assert.doesNotMatch(publicRpcs, /restaurant_settings_save/);
    assert.doesNotMatch(publicRpcs, /restaurant_accessible_branches/);
    assert.match(sql, /revoke all on function public\.restaurant_accessible_branches\(\) from public, anon/);
  });
});
