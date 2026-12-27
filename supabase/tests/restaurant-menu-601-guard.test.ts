import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../migrations");
const sql = readFileSync(resolve(migrationsDir, "601_restaurant_kitchen_live_images.sql"), "utf8");
const kitchenPage = readFileSync(
  resolve(here, "../../artifacts/login-app/src/pages/dashboard/restaurants/restaurant-kitchen-page.tsx"),
  "utf8",
);

describe("migration 601 restaurant kitchen live images", () => {
  it("follows the current restaurant migrations and stays unique", () => {
    const files = readdirSync(migrationsDir).filter((name) => /^\d{3}_/.test(name));
    const numbers = files.map((name) => Number(name.slice(0, 3)));
    assert.ok(Math.max(...numbers) >= 601);
    assert.equal(numbers.filter((value) => value === 601).length, 1);
    assert.equal(files.includes("600_restaurant_discount_settings.sql"), true);
    assert.equal(files.includes("601_restaurant_kitchen_live_images.sql"), true);
  });

  it("returns newest kitchen tickets first and live published photos on the POS board", () => {
    assert.match(sql, /order by t\.created_at desc, t\.sequence desc/);
    assert.match(sql, /restaurant_menu_current_published_product_id/);
    assert.match(kitchenPage, /paginateRestaurantKitchenTickets/);
    assert.match(kitchenPage, /restaurantKitchenShouldRing/);
    assert.match(kitchenPage, /refetchIntervalInBackground: true/);
  });
});
