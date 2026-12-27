import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../migrations");
const sql = readFileSync(resolve(migrationsDir, "599_restaurant_pos_draft_menu_refs.sql"), "utf8");

describe("migration 599 restaurant POS draft menu refs", () => {
  it("follows the current restaurant migrations and stays unique", () => {
    const files = readdirSync(migrationsDir).filter((name) => /^\d{3}_/.test(name));
    const numbers = files.map((name) => Number(name.slice(0, 3)));
    assert.ok(Math.max(...numbers) >= 599);
    assert.equal(numbers.filter((value) => value === 599).length, 1);
    assert.equal(files.includes("598_restaurant_menu_publish_followup.sql"), true);
    assert.equal(files.includes("599_restaurant_pos_draft_menu_refs.sql"), true);
  });

  it("maps archived cart items onto the current published menu", () => {
    assert.match(sql, /restaurant_menu_current_published_product_id/);
    assert.match(sql, /restaurant_menu_remap_open_carts/);
    assert.match(sql, /restaurant_pos_resolve_menu_refs/);
    assert.match(sql, /internal\.restaurant_cart_remap/);
    assert.match(sql, /restaurant_operational_currency/);
    assert.doesNotMatch(sql, /upper\(btrim\(v_product\.currency\)\) <> v_currency/);
  });

  it("does not grant the resolve RPC to anonymous callers", () => {
    assert.match(sql, /revoke all on function public\.restaurant_pos_resolve_menu_refs\(uuid, uuid\[\], uuid\[\], uuid\[\]\) from public, anon/);
    assert.match(sql, /grant execute on function public\.restaurant_pos_resolve_menu_refs\(uuid, uuid\[\], uuid\[\], uuid\[\]\) to authenticated, service_role/);
  });
});
