/**
 * Restaurant module entitlement and menu page layout wiring.
 * Run: pnpm exec tsx --test scripts/restaurant-menu-entitlement.test.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");

function read(rel: string) {
  return readFileSync(resolve(root, rel), "utf8");
}

describe("restaurant module entitlement and menu layout", () => {
  it("grants restaurants when the module is enabled and keeps an explicit disable", () => {
    const sql = read("supabase/migrations/596_restaurant_module_entitlement.sql");
    assert.match(sql, /internal\.restaurant_ensure_restaurants_grant/);
    assert.match(sql, /feature_not_entitled:restaurants/);
    assert.match(sql, /v_state = 'disabled' or v_source = 'trial'/);
    assert.match(sql, /create or replace function public\.restaurant_settings_save/);
  });

  it("uses numbered menu pages and wraps category filters", () => {
    const pager = read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-menu-pager.tsx");
    const items = read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-menu-items-panel.tsx");
    const imports = read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-menu-import-panel.tsx");
    const page = read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-menu-page.tsx");
    assert.match(pager, /buildNumberedPageWindow/);
    assert.match(pager, /if \(total <= 0\) return null/);
    assert.doesNotMatch(items, /overflow-x-auto/);
    assert.doesNotMatch(imports, /overflow-x-auto/);
    assert.match(imports, /restaurant-menu-import-files" className="sr-only w-px"/);
    assert.match(imports, /import-category-\$\{category\.client_id\}`\} className="sr-only w-px"/);
    assert.match(page, /overflow-x-hidden/);
    assert.match(page, /RestaurantMenuPager/);
    assert.doesNotMatch(page, /RestaurantDataTable/);
  });
});
