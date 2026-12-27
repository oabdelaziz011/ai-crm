import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../migrations");
const sql = readFileSync(resolve(migrationsDir, "598_restaurant_menu_publish_followup.sql"), "utf8");

describe("migration 598 restaurant menu publish followup", () => {
  it("follows the current restaurant migrations and stays unique", () => {
    const files = readdirSync(migrationsDir).filter((name) => /^\d{3}_/.test(name));
    const numbers = files.map((name) => Number(name.slice(0, 3)));
    assert.ok(Math.max(...numbers) >= 598);
    assert.equal(files.includes("599_restaurant_pos_draft_menu_refs.sql"), true);
    assert.equal(numbers.filter((value) => value === 598).length, 1);
    assert.equal(files.includes("597_restaurant_branch_currency_invoices.sql"), true);
    assert.equal(files.includes("598_restaurant_menu_publish_followup.sql"), true);
  });

  it("keeps item photos writable after publish and copies them to the live item", () => {
    const start = sql.indexOf("create or replace function public.restaurant_menu_item_image_save(");
    const body = sql.slice(start, sql.indexOf("\n$$;", start));
    assert.match(sql, /restaurant_menu_live_images/);
    assert.match(sql, /internal\.restaurant_menu_live_product_id/);
    assert.doesNotMatch(body, /restaurant_menu_assert_editable_product/);
  });

  it("syncs draft sizes and types onto the published POS menu", () => {
    assert.match(sql, /restaurant_menu_sync_live_options/);
    assert.match(sql, /restaurant_variants_live_sync/);
    assert.match(sql, /restaurant_cart_items/);
    assert.match(sql, /restaurant_cart_item_modifiers/);
  });

  it("blocks deleting a still-published item and fills missing publish names in SQL", () => {
    assert.match(sql, /item_still_published/);
    assert.match(sql, /insert into public\.restaurant_content_translations/);
    assert.match(sql, /restaurant_menu_items_set_published/);
    assert.match(sql, /restaurant_menu_cloned_from/);
    assert.match(sql, /restaurant_company_branch_currency/);
  });

  it("does not grant the new write RPCs to anonymous callers", () => {
    for (const name of [
      "restaurant_menu_item_image_save",
      "restaurant_variant_image_save",
      "restaurant_menu_items_set_published",
    ]) {
      assert.match(sql, new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon`));
      assert.match(sql, new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to authenticated, service_role`));
    }
  });
});
