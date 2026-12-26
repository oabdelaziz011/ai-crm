/**
 * Phase 4 restaurant ordering dashboard wiring.
 * Run: pnpm exec tsx --test scripts/restaurant-ordering-foundation.test.mts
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
  if (!value || typeof value !== "object" || Array.isArray(value)) return [prefix];
  return Object.entries(value).flatMap(([key, child]) => keyPaths(child, prefix ? `${prefix}.${key}` : key)).sort();
}

const page = read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-orders-page.tsx");
const orderingSql = read("supabase/migrations/536_restaurant_ordering_engine.sql");
const settingsSql = read("supabase/migrations/533_restaurant_settings_foundation.sql");
const refundBalanceSql = read("supabase/migrations/547_restaurant_payment_refund_balance.sql");
const posAccessSql = read("supabase/migrations/543_restaurant_pos_access.sql");
const cashierSql = read("supabase/migrations/554_restaurant_pos_service_table_settle.sql");
const deliveryTripSql = read("supabase/migrations/560_restaurant_delivery_trip_dispatch.sql");
const coverageSql = read("supabase/migrations/563_restaurant_branch_coverage_clients.sql");
const ORDER_PERMISSIONS = ["restaurant.orders.view", "restaurant.orders.manage"];
const PAGE_RPCS = [
  "restaurant_order_list",
  "restaurant_order_get",
  "restaurant_cashier_transition_status",
  "restaurant_order_transition_fulfillment",
  "restaurant_order_mark_cod_collected",
  "restaurant_delivery_zone_list",
  "restaurant_accessible_branches",
  "restaurant_cart_create",
  "restaurant_cart_add_item",
  "restaurant_cart_set_fulfillment",
  "restaurant_cart_price",
  "restaurant_order_confirm",
  "restaurant_payment_refund_balance",
  "restaurant_pos_menu",
  "restaurant_delivery_trip_list",
  "restaurant_delivery_coverage_resolve",
];

describe("restaurant ordering phase 4 wiring", () => {
  it("gates the orders route by permission and the restaurants feature", () => {
    const route = getDashboardRouteById("restaurant-orders");
    assert.equal(route.path, "/dashboard/restaurant-orders");
    assert.equal(route.nestedPath, "/restaurant-orders");
    assert.equal(route.permission, "restaurant.orders.view");
    assert.equal(route.commercialFeatureCode, "restaurants");
    assert.equal(route.sidebarGroup, "restaurants");
    assert.ok((BILLING_FEATURE_CODES as readonly string[]).includes("restaurants"));
    const permitted = (permission: string, feature: boolean) =>
      isDashboardRoutePermitted(route, false, (code) => code === permission, () => true, () => feature);
    assert.equal(permitted("restaurant.orders.view", true), true);
    assert.equal(permitted("restaurant.orders.view", false), false);
    assert.equal(permitted("restaurant.orders.manage", true), true);
    assert.equal(permitted("restaurant.pos.manage", true), true);
    assert.equal(permitted("restaurant.menu.view", true), false);
  });

  it("places orders immediately after the menu in the restaurants group", () => {
    const group = DASHBOARD_SIDEBAR_GROUPS.find((item) => item.id === "restaurants");
    const ids = group?.childIds ?? [];
    assert.equal(ids.indexOf("restaurant-orders"), ids.indexOf("restaurant-menu") + 1);
    assert.equal(ids.includes("restaurant"), false);
    const hub = DASHBOARD_SIDEBAR_GROUPS.find((item) => item.id === "company-hub");
    assert.equal((hub?.childIds ?? []).includes("restaurant-orders"), false);
  });

  it("labels orders and their permissions in en, ar, and de", () => {
    const orderKeys: Record<string, string[]> = {};
    for (const locale of ["en", "ar", "de"]) {
      const common = JSON.parse(read(`artifacts/login-app/src/locales/${locale}/common.json`)) as {
        navigation: { restaurantOrders: string };
        restaurantOrders: Record<string, unknown>;
      };
      const catalog = JSON.parse(read(`artifacts/login-app/src/locales/${locale}/permission-catalog.json`)) as {
        codes: Record<string, { name: string; description: string; group: string }>;
      };
      assert.ok(common.navigation.restaurantOrders, locale);
      orderKeys[locale] = keyPaths(common.restaurantOrders);
      for (const code of ORDER_PERMISSIONS) {
        assert.equal(catalog.codes[code]?.group, "restaurants", `${locale} ${code}`);
        assert.ok(catalog.codes[code]?.name, `${locale} ${code}`);
        assert.ok(catalog.codes[code]?.description, `${locale} ${code}`);
      }
    }
    assert.deepEqual(orderKeys.ar, orderKeys.en);
    assert.deepEqual(orderKeys.de, orderKeys.en);

    const used = [...page.matchAll(/"restaurantOrders\.([A-Za-z0-9_.]+)"/g)].map((match) => match[1] ?? "");
    assert.ok(used.length > 0);
    assert.deepEqual(used.filter((key) => !orderKeys.en?.includes(key)), []);
    for (const key of [
      "statuses.pending",
      "statuses.out_for_delivery",
      "statuses.ready_for_pickup",
      "payments.cod_pending",
      "taxModes.none",
      "errors.paymentUnavailable",
      "errors.forbidden",
    ]) {
      assert.ok(orderKeys.en?.includes(key), key);
    }
  });

  it("calls ordering RPCs that migrations 533, 536, 543, and 547 define", () => {
    const called = [...new Set(
      [...page.matchAll(/"(restaurant_[a-z0-9_]+)"/g)].map((match) => match[1] ?? ""),
    )];
    assert.deepEqual([...called].sort(), [...PAGE_RPCS].sort());
    for (const name of called) {
      assert.match(
        `${settingsSql}\n${orderingSql}\n${posAccessSql}\n${refundBalanceSql}\n${cashierSql}\n${deliveryTripSql}\n${coverageSql}`,
        new RegExp(`create or replace function public\\.${name}\\(`),
        name,
      );
    }
    assert.match(page, /p_source_channel:\s*"internal"/);
    assert.doesNotMatch(page, /restaurant_order_mark_paid/);
    assert.doesNotMatch(page, /whatsapp|messenger|instagram/i);
    assert.doesNotMatch(page, /online_payment_enabled/);
  });
});
