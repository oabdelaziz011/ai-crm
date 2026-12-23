import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../migrations");
const sql = readFileSync(resolve(migrationsDir, "537_restaurant_website_ordering.sql"), "utf8");
const publicRpcs = readFileSync(resolve(here, "../../lib/contabo-runtime/src/data-executor.ts"), "utf8");

function functionBody(name: string): string {
  const marker = name.startsWith("internal.")
    ? `create or replace function ${name}(`
    : `create or replace function public.${name}(`;
  const start = sql.indexOf(marker);
  assert.notEqual(start, -1, name);
  return sql.slice(start, sql.indexOf("\n$$;", start));
}

describe("migration 537 restaurant website ordering", () => {
  it("follows migration 536 and stays unique", () => {
    const files = readdirSync(migrationsDir).filter((name) => /^\d{3}_/.test(name));
    const numbers = files.map((name) => Number(name.slice(0, 3)));
    assert.equal(numbers.filter((value) => value === 537).length, 1);
    assert.equal(files.includes("536_restaurant_ordering_engine.sql"), true);
    assert.equal(files.includes("537_restaurant_website_ordering.sql"), true);
    const ordered = [...files].sort();
    assert.ok(ordered.indexOf("536_restaurant_ordering_engine.sql") < ordered.indexOf("537_restaurant_website_ordering.sql"));
  });

  it("stores checkout secrets as hashes and keeps both tables service_role only", () => {
    assert.match(sql, /create table if not exists public\.restaurant_website_checkout_sessions\b/);
    assert.match(sql, /create table if not exists public\.restaurant_order_tracking_tokens\b/);
    assert.match(sql, /session_token_hash text not null/);
    assert.match(sql, /csrf_secret text not null/);
    assert.match(sql, /tracking_token_hash text/);
    assert.match(sql, /token_hash text not null/);
    assert.match(sql, /Raw session tokens and tracking tokens are never stored/);
    assert.match(sql, /enable row level security/);
    assert.match(sql, /537 fail-closed: checkout tables are service_role only/);
    assert.match(sql, /537 fail-closed: checkout tables must not have policies/);
    assert.doesNotMatch(sql, /create policy /);
    assert.doesNotMatch(sql, /grant [^;]* on table [^;]* to anon/);
    assert.doesNotMatch(sql, /grant [^;]* on table [^;]* to authenticated/);
    assert.match(sql, /grant select, insert, update, delete on table public\.restaurant_website_checkout_sessions to service_role/);
    assert.match(sql, /grant select, insert, update, delete on table public\.restaurant_order_tracking_tokens to service_role/);
  });

  it("publishes the menu and tracking RPCs and keeps checkout context off anon", () => {
    const list = publicRpcs.slice(publicRpcs.indexOf("const PUBLIC_RPCS"), publicRpcs.indexOf("export function isPublicRpc"));
    assert.match(list, /"website_public_restaurant_menu"/);
    assert.match(list, /"website_public_restaurant_order_track"/);
    assert.doesNotMatch(list, /restaurant_website_service_context/);
    assert.doesNotMatch(list, /restaurant_cart_/);
    assert.match(sql, /grant execute on function public\.website_public_restaurant_menu\(text, text, uuid\) to anon, authenticated, service_role/);
    assert.match(sql, /grant execute on function public\.website_public_restaurant_order_track\(text, text, text\) to anon, authenticated, service_role/);
    assert.match(sql, /revoke all on function public\.restaurant_website_service_context\(text\) from public, anon, authenticated/);
    assert.match(sql, /grant execute on function public\.restaurant_website_service_context\(text\) to service_role/);
    assert.match(sql, /537 fail-closed: cart and order RPCs stay off anon/);
    assert.doesNotMatch(sql, /grant execute on function public\.restaurant_cart_/);
    assert.doesNotMatch(sql, /grant execute on function public\.restaurant_order_/);
  });

  it("reads only the published menu and resolves text requested, default, then original", () => {
    const menu = functionBody("website_public_restaurant_menu");
    assert.match(menu, /internal\.website_published_context\(p_slug\)/);
    assert.match(menu, /internal\.restaurant_module_enabled/);
    assert.match(menu, /public\.is_feature_enabled\(v_ctx\.company_id, 'restaurants'\)/);
    assert.match(menu, /internal\.restaurant_website_section_enabled/);
    assert.match(functionBody("internal.restaurant_website_section_enabled"), /sections->>'restaurant'/);
    assert.match(functionBody("internal.restaurant_website_section_enabled"), /sections->>'restaurant_menu'/);
    assert.match(menu, /mv\.status = 'published'/);
    assert.match(menu, /ip\.is_published/);
    assert.match(menu, /p\.deleted_at is null/);
    assert.match(menu, /product_type = 'restaurant_menu'/);
    assert.match(menu, /o\.is_available and o\.is_listed/);
    assert.match(menu, /price_override/);
    assert.match(menu, /internal\.restaurant_resolve_text/);
    assert.match(menu, /'companyName'/);
    assert.match(menu, /'availableAtBranch'/);
    assert.doesNotMatch(menu, /'companyId'/);
    assert.doesNotMatch(menu, /status = 'draft'/);
    assert.doesNotMatch(sql, /create or replace function public\.website_public_products/);
    assert.doesNotMatch(sql, /create or replace function public\.website_public_restaurant_branches/);
  });

  it("tracks an order without returning guest contact", () => {
    const track = functionBody("website_public_restaurant_order_track");
    assert.match(track, /internal\.restaurant_website_token_hash\(p_tracking_token\)/);
    assert.match(track, /internal\.website_published_context\(p_slug\)/);
    assert.match(track, /t\.token_hash = v_hash/);
    assert.match(track, /t\.expires_at > now\(\)/);
    assert.match(track, /'orderNumber'/);
    assert.match(track, /'fulfillmentStatus'/);
    assert.match(track, /'paymentStatus'/);
    assert.match(track, /'branchName'/);
    assert.doesNotMatch(track, /guest_contact/);
    assert.doesNotMatch(track, /'companyId'/);
    assert.doesNotMatch(track, /o\.phone|guest_contact->>'phone'|guest_contact->>'email'/);
  });

  it("does not add channel or payment integrations", () => {
    assert.doesNotMatch(sql, /whatsapp|messenger|instagram|online_payment/i);
    assert.doesNotMatch(sql, /insert into public\.plan_features/);
    assert.match(sql, /extensions\.digest\(p_token, 'sha256'\)/);
  });
});
