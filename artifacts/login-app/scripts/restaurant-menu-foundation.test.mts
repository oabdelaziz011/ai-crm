/**
 * Phase 2 restaurant menu wiring.
 * Run: pnpm exec tsx --test scripts/restaurant-menu-foundation.test.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { DASHBOARD_SIDEBAR_GROUPS, getDashboardRouteById, isDashboardRoutePermitted } from "../src/config/dashboard-route-registry.ts";
import { BILLING_FEATURE_CODES } from "../src/lib/billing/feature-code-map.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");

function read(rel: string) {
  return readFileSync(resolve(root, rel), "utf8");
}

function keyPaths(value: unknown, prefix = ""): string[] {
  if (!value || typeof value !== "object") return [prefix];
  return Object.entries(value).flatMap(([key, child]) => keyPaths(child, prefix ? `${prefix}.${key}` : key)).sort();
}

const sql = read("supabase/migrations/534_restaurant_menu_foundation.sql");
const page = read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-menu-page.tsx");
const MENU_PERMISSIONS = ["restaurant.menu.view", "restaurant.menu.edit", "restaurant.menu.publish"];

describe("restaurant menu phase 2 wiring", () => {
  it("gates the menu route by permission and the restaurants feature", () => {
    const route = getDashboardRouteById("restaurant-menu");
    assert.equal(route.path, "/dashboard/restaurant-menu");
    assert.equal(route.nestedPath, "/restaurant-menu");
    assert.equal(route.permission, "restaurant.menu.view");
    assert.equal(route.commercialFeatureCode, "restaurants");
    assert.ok((BILLING_FEATURE_CODES as readonly string[]).includes("restaurants"));
    const permitted = (permission: string, feature: boolean) =>
      isDashboardRoutePermitted(route, false, (code) => code === permission, () => true, () => feature);
    assert.equal(permitted("restaurant.menu.view", true), true);
    assert.equal(permitted("restaurant.menu.view", false), false);
    assert.equal(permitted("restaurant.settings.view", true), false);
  });

  it("places the menu first in the restaurants sidebar group", () => {
    const group = DASHBOARD_SIDEBAR_GROUPS.find((item) => item.id === "restaurants");
    const ids = group?.childIds ?? [];
    assert.equal(ids[0], "restaurant-menu");
    assert.equal(ids.includes("restaurant"), false);
  });

  it("labels the menu and its permissions in en, ar, and de", () => {
    const menuKeys: Record<string, string[]> = {};
    for (const locale of ["en", "ar", "de"]) {
      const common = JSON.parse(read(`artifacts/login-app/src/locales/${locale}/common.json`)) as {
        navigation: { restaurantMenu: string };
        restaurantMenu: Record<string, unknown>;
      };
      const catalog = JSON.parse(read(`artifacts/login-app/src/locales/${locale}/permission-catalog.json`)) as {
        codes: Record<string, { name: string; description: string; group: string }>;
      };
      assert.ok(common.navigation.restaurantMenu, locale);
      menuKeys[locale] = keyPaths(common.restaurantMenu);
      for (const code of MENU_PERMISSIONS) {
        assert.equal(catalog.codes[code]?.group, "restaurants", `${locale} ${code}`);
        assert.ok(catalog.codes[code]?.name, `${locale} ${code}`);
        assert.ok(catalog.codes[code]?.description, `${locale} ${code}`);
      }
    }
    assert.deepEqual(menuKeys.ar, menuKeys.en);
    assert.deepEqual(menuKeys.de, menuKeys.en);

    const used = [...page.matchAll(/"restaurantMenu\.([A-Za-z.]+)"/g)].map((match) => match[1] ?? "");
    assert.ok(used.length > 0);
    assert.deepEqual(used.filter((key) => !menuKeys.en?.includes(key)), []);
  });

  it("defines the menu tables and RPCs in migration 534 only for this phase", () => {
    for (const table of [
      "restaurant_menu_versions",
      "restaurant_item_profiles",
      "restaurant_variant_groups",
      "restaurant_variants",
      "restaurant_modifier_groups",
      "restaurant_modifiers",
      "restaurant_branch_item_overrides",
      "restaurant_content_translations",
    ]) {
      assert.match(sql, new RegExp(`create table if not exists public\\.${table}\\b`), table);
    }
    const created = [...sql.matchAll(/create table if not exists public\.(\w+)/g)].map((match) => match[1] ?? "");
    assert.deepEqual(created.filter((name) => /ocr|extraction|upload|cart|order/.test(name)), []);
  });

  it("calls only RPCs that migrations 533 and 534 define", () => {
    const settingsSql = read("supabase/migrations/533_restaurant_settings_foundation.sql");
    const called = new Set(
      [...page.matchAll(/(?:rpc\(|name: |\? |: )"(restaurant_(?:menu|variant|modifier|branch_item|content|accessible)\w*)"/g)]
        .map((match) => match[1] ?? "")
        .filter((name) => /_(save|publish|archive|draft|branches|delete|clear)$/.test(name)),
    );
    // Phase 2 write RPCs from 534 (including delete/clear) plus restaurant_accessible_branches from 533.
    assert.ok(called.size >= 12, `expected at least 12 menu RPCs, got ${[...called].join(", ")}`);
    for (const name of called) {
      assert.match(`${settingsSql}\n${sql}`, new RegExp(`create or replace function public\\.${name}\\(`), name);
    }
    for (const name of [
      "restaurant_variant_group_delete",
      "restaurant_variant_delete",
      "restaurant_modifier_group_delete",
      "restaurant_modifier_delete",
      "restaurant_content_translation_clear",
    ]) {
      assert.ok(called.has(name), name);
      assert.match(sql, new RegExp(`create or replace function public\\.${name}\\(`), name);
    }
  });

  it("keeps restaurant RPCs away from anonymous callers", () => {
    const executor = read("lib/contabo-runtime/src/data-executor.ts");
    const publicRpcs = executor.match(/const PUBLIC_RPCS = new Set\(\[([\s\S]*?)\]\)/)?.[1];
    assert.ok(publicRpcs);
    // Phase 5 allows only published-menu and token-gated tracking RPCs on the public list.
    assert.match(publicRpcs, /"website_public_restaurant_menu"/);
    assert.match(publicRpcs, /"website_public_restaurant_order_track"/);
    assert.doesNotMatch(publicRpcs, /"restaurant_/);
    assert.doesNotMatch(publicRpcs, /"restaurant_cart_/);
    assert.doesNotMatch(publicRpcs, /"restaurant_order_/);
    assert.doesNotMatch(publicRpcs, /"restaurant_menu_ensure_draft"/);
  });
});
