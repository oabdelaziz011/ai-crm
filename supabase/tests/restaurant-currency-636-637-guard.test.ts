import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../migrations");
const social = readFileSync(resolve(migrationsDir, "636_restaurant_social_menu_operational_currency.sql"), "utf8");
const branch = readFileSync(resolve(migrationsDir, "637_restaurant_branch_menu_currency.sql"), "utf8");

describe("restaurant menu currency migrations", () => {
  it("keeps 636 and 637 unique and presentation-only", () => {
    const files = readdirSync(migrationsDir).filter((name) => /^\d{3}_/.test(name));
    const numbers = files.map((name) => Number(name.slice(0, 3)));
    assert.equal(numbers.filter((value) => value === 636).length, 1);
    assert.equal(numbers.filter((value) => value === 637).length, 1);
    assert.match(social, /restaurant_social_menu/);
    assert.match(social, /'currency', v_currency/);
    assert.doesNotMatch(social, /update\s+public\.catalog_products/i);
    assert.doesNotMatch(social, /base_price/);
    assert.match(branch, /internal\.restaurant_menu_display_currency/);
    assert.match(branch, /restaurant_pos_menu/);
    assert.match(branch, /restaurant_social_menu/);
    assert.match(branch, /accepting_orders/);
    assert.match(branch, /created_at, b\.id/);
    assert.doesNotMatch(branch, /update\s+public\.catalog_products/i);
    assert.doesNotMatch(branch, /update\s+public\.restaurant_branch_settings/i);
    assert.doesNotMatch(branch, /base_price/);
    assert.doesNotMatch(branch, /update\s+public\.restaurant_settings/i);
    const assign = readFileSync(resolve(migrationsDir, "638_restaurant_website_zone_coverage_guard.sql"), "utf8");
    assert.match(assign, /coverage_kind is not null/);
    assert.match(assign, /restaurant_coverage_contains/);
    assert.match(assign, /restaurant_route_pickup/);
    assert.doesNotMatch(assign, /position\(lower\(v_zone.name\)/);
    assert.doesNotMatch(assign, /update\s+public\.restaurant_delivery_zones/i);
  });
});
