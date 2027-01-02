/**
 * Phase 4 restaurant CRM order wiring and locale parity.
 * Run: pnpm exec tsx --test scripts/restaurant-crm-orders-foundation.test.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { DASHBOARD_ROUTE_REGISTRY, DASHBOARD_SIDEBAR_GROUPS } from "../src/config/dashboard-route-registry.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const read = (rel: string) => readFileSync(resolve(root, rel), "utf8");

function keyPaths(value: unknown, prefix = ""): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [prefix];
  return Object.entries(value).flatMap(([key, child]) => keyPaths(child, prefix ? `${prefix}.${key}` : key)).sort();
}

describe("restaurant CRM orders phase 4 wiring", () => {
  it("keeps customer restaurant history off a standalone CRM orders page", () => {
    const ids = DASHBOARD_ROUTE_REGISTRY.map((route) => route.id);
    const restaurants = DASHBOARD_SIDEBAR_GROUPS.find((group) => group.id === "restaurants");
    const registry = read("artifacts/login-app/src/config/dashboard-route-registry.ts");
    const sectionIds = read("artifacts/login-app/src/config/dashboard-section-ids.ts");
    const outlet = read("artifacts/login-app/src/components/dashboard/dashboard-outlet.tsx");
    assert.equal(ids.includes("restaurant-crm-orders"), false);
    assert.equal((restaurants?.childIds ?? []).includes("restaurant-crm-orders"), false);
    assert.doesNotMatch(registry, /restaurant-crm-orders/);
    assert.doesNotMatch(sectionIds, /restaurant-crm-orders/);
    assert.match(outlet, /path="\/restaurant-crm-orders"/);
    assert.match(outlet, /Redirect to="\/customers"/);
  });

  it("keeps CRM list RPCs in SQL and loads customer order details on the customer tab", () => {
    const tab = read("artifacts/login-app/src/components/customer-workspace/tabs/workspace-restaurant-orders-tab.tsx");
    const sql = read("supabase/migrations/580_restaurant_orders_crm_integration.sql");
    const retrySql = read("supabase/migrations/581_restaurant_website_crm_attach_retry.sql");
    const unlinkedSql = read("supabase/migrations/582_restaurant_crm_unlinked_order_filter.sql");
    const scopeSql = read("supabase/migrations/607_restaurant_customer_orders_company_scope.sql");
    const store = read("artifacts/api-server/src/services/public-restaurant-website/supabase-restaurant-website-store.ts");
    assert.match(tab, /restaurant_customer_orders/);
    assert.match(tab, /restaurant_customer_crm_links/);
    assert.match(tab, /restaurant_crm_order_get/);
    assert.match(tab, /detail\.order\.customer_id !== customerId/);
    assert.match(scopeSql, /restaurant_crm_customer_company/);
    assert.match(scopeSql, /super_admin_cross_company/);
    assert.match(tab, /delivery_address_snapshot/);
    assert.match(tab, /deliveryAddressLabel/);
    assert.match(tab, /subtotal/);
    assert.match(tab, /delivery_fee/);
    assert.match(tab, /tax_amount/);
    assert.doesNotMatch(tab, /restaurant-crm-orders/);
    assert.match(unlinkedSql, /p_unlinked_only boolean default false/);
    assert.match(sql, /ambiguous_channel_identity/);
    assert.match(sql, /lead_conversion_history/);
    assert.match(sql, /restaurant_website_attach_customer/);
    assert.match(sql, /restaurant_crm_order_get/);
    assert.doesNotMatch(sql, /insert into public\.sales_orders/);
    assert.match(retrySql, /restaurant_crm_attach_attempts/);
    assert.match(retrySql, /restaurant_crm_attach_retry_tick/);
    assert.match(retrySql, /restaurant_crm_unlinked_order_list/);
    assert.match(store, /restaurant_website_crm_attach_mark_failed/);
    assert.doesNotMatch(store, /CRM linking is retried on the next confirm/);
  });

  it("labels customer restaurant order details in en, ar, and de", () => {
    const keys: Record<string, string[]> = {};
    for (const locale of ["en", "ar", "de"]) {
      const common = JSON.parse(read(`artifacts/login-app/src/locales/${locale}/common.json`)) as {
        dashboard: { customerWorkspace: { restaurantOrders: Record<string, unknown> } };
      };
      const restaurantOrders = common.dashboard.customerWorkspace.restaurantOrders;
      for (const key of ["items", "subtotal", "deliveryFee", "tax", "total", "deliveryAddress", "detailsLoading", "customerMissing", "forbidden"]) {
        assert.equal(typeof restaurantOrders[key], "string", `${locale}.${key}`);
      }
      keys[locale] = keyPaths(restaurantOrders);
    }
    assert.deepEqual(keys.ar, keys.en);
    assert.deepEqual(keys.de, keys.en);
  });
});
