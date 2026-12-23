/**
 * Phase 3 restaurant menu import wiring.
 * Run: pnpm exec tsx --test scripts/restaurant-menu-import-foundation.test.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { getDashboardRouteById } from "../src/config/dashboard-route-registry.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");

function read(rel: string) {
  return readFileSync(resolve(root, rel), "utf8");
}

function keyPaths(value: unknown, prefix = ""): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [prefix];
  return Object.entries(value).flatMap(([key, child]) => keyPaths(child, prefix ? `${prefix}.${key}` : key)).sort();
}

const sql = read("supabase/migrations/535_restaurant_menu_ai_import.sql");
const page = read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-menu-page.tsx");
const panel = read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-menu-import-panel.tsx");
const importLib = read("artifacts/login-app/src/lib/restaurants/restaurant-menu-import.ts");

describe("restaurant menu import phase 3 wiring", () => {
  it("keeps the menu route on restaurant-menu", () => {
    const route = getDashboardRouteById("restaurant-menu");
    assert.equal(route.path, "/dashboard/restaurant-menu");
    assert.equal(route.nestedPath, "/restaurant-menu");
    assert.equal(route.permission, "restaurant.menu.view");
    assert.match(page, /RestaurantMenuImportPanel/);
    assert.match(page, /restaurant\.menu\.import|RESTAURANT_MENU_IMPORT/);
  });

  it("labels restaurant.menu.import in the en, ar, and de catalogs", () => {
    for (const locale of ["en", "ar", "de"]) {
      const catalog = JSON.parse(read(`artifacts/login-app/src/locales/${locale}/permission-catalog.json`)) as {
        codes: Record<string, { name: string; description: string; group: string }>;
      };
      const code = catalog.codes["restaurant.menu.import"];
      assert.equal(code?.group, "restaurants", locale);
      assert.ok(code?.name, locale);
      assert.ok(code?.description, locale);
    }
  });

  it("defines the phase 3 import RPCs in migration 535", () => {
    for (const name of [
      "restaurant_menu_import_create",
      "restaurant_menu_import_attach_file",
      "restaurant_menu_import_mark_processing",
      "restaurant_menu_import_store_extraction",
      "restaurant_menu_import_mark_failed",
      "restaurant_menu_import_save_review",
      "restaurant_menu_import_confirm",
      "restaurant_menu_import_discard",
      "restaurant_menu_import_retry",
      "restaurant_menu_import_list",
      "restaurant_menu_import_get",
    ]) {
      assert.match(sql, new RegExp(`function public\\.${name}\\(`), name);
    }
  });

  it("keeps restaurantMenu.import keys aligned in en, ar, and de", () => {
    const importKeys: Record<string, string[]> = {};
    for (const locale of ["en", "ar", "de"]) {
      const common = JSON.parse(read(`artifacts/login-app/src/locales/${locale}/common.json`)) as {
        restaurantMenu: { import?: Record<string, unknown> };
      };
      importKeys[locale] = keyPaths(common.restaurantMenu.import);
      assert.ok(importKeys[locale]?.includes("title"), locale);
      assert.ok(importKeys[locale]?.includes("errors.providerUnavailable"), locale);
    }
    assert.deepEqual(importKeys.ar, importKeys.en);
    assert.deepEqual(importKeys.de, importKeys.en);
  });

  it("references import copy only from locale keys", () => {
    const common = JSON.parse(read("artifacts/login-app/src/locales/en/common.json")) as {
      restaurantMenu: Record<string, unknown>;
    };
    const menuKeys = keyPaths(common.restaurantMenu);
    const used = [...`${page}\n${panel}`.matchAll(/"restaurantMenu\.([A-Za-z.]+)"/g)].map((match) => match[1] ?? "");
    assert.ok(used.some((key) => key.startsWith("import.")));
    assert.deepEqual(used.filter((key) => !menuKeys.includes(key)), []);

    const errorBlock = importLib.match(/IMPORT_ERROR_KEYS[\s\S]*?\];/)?.[0] ?? "";
    const suffixes = [...errorBlock.matchAll(/"([A-Za-z]+)"\]/g)].map((match) => match[1] ?? "");
    assert.ok(suffixes.includes("providerUnavailable"));
    assert.deepEqual(suffixes.filter((suffix) => !menuKeys.includes(`import.errors.${suffix}`)), []);
  });
});
