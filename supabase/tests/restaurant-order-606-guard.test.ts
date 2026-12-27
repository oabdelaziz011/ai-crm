import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../migrations");
const sql = readFileSync(resolve(migrationsDir, "606_restaurant_order_confirm_status.sql"), "utf8");

describe("migration 606 restaurant order confirm status", () => {
  it("follows migration 605 and stays unique", () => {
    const files = readdirSync(migrationsDir).filter((name) => /^\d{3}_/.test(name));
    const numbers = files.map((name) => Number(name.slice(0, 3)));
    assert.equal(numbers.filter((value) => value === 606).length, 1);
    assert.equal(files.includes("605_restaurant_menu_dedupe.sql"), true);
    const ordered = [...files].sort();
    assert.ok(ordered.indexOf("605_restaurant_menu_dedupe.sql") < ordered.indexOf("606_restaurant_order_confirm_status.sql"));
  });

  it("confirms accepted orders and leaves unpaid online orders pending", () => {
    assert.match(sql, /restaurant_order_mark_confirmed/);
    assert.match(sql, /status = 'confirmed'/);
    assert.match(sql, /payment_method = 'online'/);
    assert.match(sql, /payment_status is distinct from 'paid'/);
    assert.match(sql, /restaurant_order_after_confirm/);
    assert.match(sql, /restaurant_order_after_paid/);
    assert.doesNotMatch(sql, /update public\.restaurant_orders\s+set status = 'confirmed'\s+where status = 'pending'/);
  });
});
