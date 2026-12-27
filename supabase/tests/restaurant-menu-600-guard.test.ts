import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../migrations");
const sql = readFileSync(resolve(migrationsDir, "600_restaurant_discount_settings.sql"), "utf8");
const posPage = readFileSync(
  resolve(here, "../../artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"),
  "utf8",
);

describe("migration 600 restaurant discount settings", () => {
  it("follows the current restaurant migrations and stays unique", () => {
    const files = readdirSync(migrationsDir).filter((name) => /^\d{3}_/.test(name));
    const numbers = files.map((name) => Number(name.slice(0, 3)));
    assert.ok(Math.max(...numbers) >= 600);
    assert.equal(numbers.filter((value) => value === 600).length, 1);
    assert.equal(files.includes("599_restaurant_pos_draft_menu_refs.sql"), true);
    assert.equal(files.includes("600_restaurant_discount_settings.sql"), true);
  });

  it("stores discount settings and lets POS apply the configured value", () => {
    assert.match(sql, /discount_enabled boolean not null default false/);
    assert.match(sql, /discount_type text not null default 'percent'/);
    assert.match(sql, /discount_pos_enabled boolean not null default false/);
    assert.match(sql, /pos_discount_applied boolean not null default false/);
    assert.match(sql, /restaurant_settings_save_discount/);
    assert.match(sql, /p_discount_applied boolean/);
    assert.match(sql, /restaurant_company_branch_currency/);
    assert.match(sql, /restaurant_operational_currency/);
    assert.doesNotMatch(sql, /p_discount_amount numeric/);
    assert.match(posPage, /p_discount_applied/);
    assert.doesNotMatch(posPage, /restaurant-pos-discount/);
    assert.doesNotMatch(posPage, /setDiscountAmount/);
  });

  it("does not grant the discount save RPC to anonymous callers", () => {
    assert.match(sql, /revoke all on function public\.restaurant_settings_save_discount\(boolean, text, numeric, boolean\) from public, anon/);
    assert.match(sql, /grant execute on function public\.restaurant_settings_save_discount\(boolean, text, numeric, boolean\) to authenticated, service_role/);
  });
});
