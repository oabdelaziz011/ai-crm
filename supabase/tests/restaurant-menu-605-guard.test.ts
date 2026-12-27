import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const sql = readFileSync(resolve(here, "../migrations/605_restaurant_menu_dedupe.sql"), "utf8");

describe("migration 605 restaurant menu dedupe", () => {
  it("retires duplicate categories and same-version items without dropping photos", () => {
    assert.match(sql, /restaurant_menu_dedupe_existing/);
    assert.match(sql, /restaurant_menu_retire_duplicate_product/);
    assert.match(sql, /array_length\(p\.image_urls, 1\)/);
    assert.match(sql, /product_categories_restaurant_menu_name_uidx/);
    assert.match(sql, /duplicate_category/);
    assert.match(sql, /duplicate_item/);
    assert.match(sql, /restaurant_order_items/);
    assert.doesNotMatch(sql, /super_admin_cross_company/);
  });

  it("keeps uniqueness inside one company and one menu version", () => {
    assert.match(sql, /ip\.menu_version_id = p_menu_version_id/);
    assert.match(sql, /c\.company_id = v_company_id/);
    assert.match(sql, /internal\.current_company_id\(\)/);
  });
});
