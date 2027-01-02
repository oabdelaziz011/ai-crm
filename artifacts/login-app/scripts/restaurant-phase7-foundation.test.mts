/**
 * Phase 7 restaurant POS, payments, kitchen, delivery, and reporting wiring.
 * Run: pnpm exec tsx --test scripts/restaurant-phase7-foundation.test.mts
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { getDashboardRouteById, isDashboardRoutePermitted } from "../src/config/dashboard-route-registry.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const read = (rel: string) => readFileSync(resolve(root, rel), "utf8");

const ROUTES = [
  ["restaurant-pos", "restaurant.pos.manage"],
  ["restaurant-tables", "restaurant.tables.view"],
  ["restaurant-kitchen", "restaurant.kitchen.view"],
  ["restaurant-drivers", "restaurant.drivers.view"],
  ["restaurant-reports", "restaurant.reports.view"],
] as const;

describe("restaurant phase 7 wiring", () => {
  it("gates the new restaurant routes by permission and the restaurants feature", () => {
    for (const [id, permission] of ROUTES) {
      const route = getDashboardRouteById(id);
      assert.equal(route.permission, permission, id);
      assert.equal(route.commercialFeatureCode, "restaurants", id);
      assert.equal(
        isDashboardRoutePermitted(route, false, (code) => code === permission, () => true, (code) => code === "restaurants"),
        true,
        id,
      );
    }
    const tables = getDashboardRouteById("restaurant-tables");
    assert.equal(
      isDashboardRoutePermitted(tables, false, (code) => code === "restaurant.pos.manage", () => true, () => true),
      true,
    );
  });

  it("labels the new pages and permissions in en, ar, and de", () => {
    for (const locale of ["en", "ar", "de"]) {
      const common = JSON.parse(read(`artifacts/login-app/src/locales/${locale}/common.json`)) as Record<string, { title?: string }>;
      const catalog = JSON.parse(read(`artifacts/login-app/src/locales/${locale}/permission-catalog.json`)) as {
        codes: Record<string, { group: string }>;
      };
      for (const key of ["restaurantPos", "restaurantTables", "restaurantKitchen", "restaurantDrivers", "restaurantReports"]) {
        assert.ok(common[key]?.title, `${locale} ${key}`);
      }
      for (const code of [
        "restaurant.payments.view",
        "restaurant.pos.manage",
        "restaurant.pos.adjust",
        "restaurant.tables.manage",
        "restaurant.kitchen.manage",
        "restaurant.receipts.print",
        "restaurant.drivers.manage",
        "restaurant.delivery.assign",
        "restaurant.reports.view",
      ]) {
        assert.equal(catalog.codes[code]?.group, "restaurants", `${locale} ${code}`);
      }
    }
  });

  it("keeps merchant payments off subscription billing tables", () => {
    const sql = [
      "539_restaurant_merchant_payments.sql",
      "540_restaurant_pos_kitchen.sql",
      "541_restaurant_delivery_assignment.sql",
      "542_restaurant_reporting.sql",
      "543_restaurant_pos_access.sql",
      "544_restaurant_kitchen_served_dine_in.sql",
      "545_restaurant_website_receipt.sql",
      "546_restaurant_ops_permissions.sql",
      "547_restaurant_payment_refund_balance.sql",
    ].map((name) => read(`supabase/migrations/${name}`)).join("\n");
    const statements = sql.replace(/--.*$/gm, "");
    assert.match(sql, /restaurant_merchant_payment_accounts/);
    assert.match(sql, /restaurant_payment_attempts/);
    assert.doesNotMatch(statements, /billing_checkout_sessions|payment_intents|sales_orders/);
    assert.match(sql, /order_type is distinct from 'dine_in'/);
    assert.match(read("artifacts/api-server/src/services/restaurant-payments/paymob-restaurant-payment-provider.ts"), /hmac/i);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /restaurant_pos_menu/);
    assert.doesNotMatch(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /restaurant_delivery_zone_list/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-drivers-page.tsx"), /restaurant_delivery_trip_list/);
    assert.doesNotMatch(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-drivers-page.tsx"), /restaurant_delivery_dispatch_tick/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-drivers-page.tsx"), /restaurant_delivery_trip_list/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-kitchen-page.tsx"), /overflow-y-auto/);
    assert.match(read("supabase/migrations/560_restaurant_delivery_trip_dispatch.sql"), /restaurant_delivery_trips/);
    assert.match(read("supabase/migrations/561_restaurant_delivery_dispatch_worker.sql"), /restaurant_delivery_dispatch_worker_tick/);
    assert.match(read("supabase/migrations/574_restaurant_kitchen_cancelled_status.sql"), /kitchen_status = 'cancelled'/);
    assert.match(read("supabase/migrations/574_restaurant_kitchen_cancelled_status.sql"), /'cancelled'/);
    assert.match(read("supabase/migrations/561_restaurant_delivery_dispatch_worker.sql"), /max_orders_per_trip/);
    assert.match(read("artifacts/api-server/src/services/restaurant-delivery-dispatch-worker.ts"), /restaurant_delivery_dispatch_worker_tick/);
    assert.match(read("artifacts/api-server/src/index.ts"), /startRestaurantDeliveryDispatchWorker/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-orders-page.tsx"), /refundRestaurantOrder/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-orders-page.tsx"), /restaurant_payment_refund_balance/);
    assert.doesNotMatch(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-orders-page.tsx"), /useState\(String\(total\)\)/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-orders-page.tsx"), /restaurantRefundAmountProblem/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /restaurant_pos_add_items_to_open_order/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /p_order_type: type/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /restaurant_pos_customer_search/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /restaurant_pos_customer_create/);
    assert.match(read("supabase/migrations/558_restaurant_pos_customer_create.sql"), /delivery_address/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-customer-panel.tsx"), /restaurantPos.saveCustomer/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-item-card.tsx"), /onIncrease/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-item-card.tsx"), /onExtraQuantity/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /restaurant-pos-order-type/);
    assert.match(read("supabase/migrations/550_restaurant_pos_menu_images.sql"), /api\/storage\/object\/company-branding/);
    assert.match(read("supabase/migrations/552_restaurant_pos_extra_quantity.sql"), /m\.price \* qty\.quantity/);
    assert.match(read("supabase/migrations/553_restaurant_pos_draft_adjustments.sql"), /restaurant\.pos\.adjust/);
    assert.match(read("supabase/migrations/554_restaurant_pos_service_table_settle.sql"), /pos_service_percent/);
    assert.match(read("supabase/migrations/554_restaurant_pos_service_table_settle.sql"), /restaurant_table_settle/);
    assert.match(read("supabase/migrations/554_restaurant_pos_service_table_settle.sql"), /restaurant_customer_orders/);
    assert.match(read("supabase/migrations/555_restaurant_pos_order_board.sql"), /restaurant_pos_order_board/);
    assert.match(read("supabase/migrations/556_restaurant_pos_board_item_details.sql"), /variant_snapshot/);
    assert.match(read("supabase/migrations/557_restaurant_pos_board_item_prices.sql"), /line_subtotal/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-board.tsx"), /sm:grid-cols-2 xl:grid-cols-3/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-board.tsx"), /restaurantOrders.deliveryFee/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /restaurant_pos_order_board/);
    assert.doesNotMatch(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /bg-primary px-5 py-6/);
    assert.doesNotMatch(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /occupiedTables/);
    assert.doesNotMatch(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /restaurant_cashier_transition_status/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-board.tsx"), /onDiscardDraft/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-orders-page.tsx"), /OrderStatusMenu/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-tables-page.tsx"), /occupancyFilter/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /occupancy === "vacant"/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /restaurant_pos_fee_settings/);
    assert.doesNotMatch(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /restaurant-pos-tax/);
    assert.doesNotMatch(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /restaurant-pos-service/);
    assert.match(read("supabase/migrations/559_restaurant_settings_fees_kitchen_delivery.sql"), /restaurant_pos_fee_settings/);
    assert.match(read("supabase/migrations/559_restaurant_settings_fees_kitchen_delivery.sql"), /out_for_delivery/);
    assert.match(read("supabase/migrations/574_restaurant_kitchen_cancelled_status.sql"), /kitchen_status = 'cancelled'/);
    assert.match(read("supabase/migrations/574_restaurant_kitchen_cancelled_status.sql"), /'cancelled'/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-kitchen-page.tsx"), /out_for_delivery/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-settings-page.tsx"), /p_tax_enabled/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-settings-page.tsx"), /RestaurantBranchWorkspace/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-branch-workspace.tsx"), /restaurant_branch_profile_save/);
    assert.match(read("supabase/migrations/562_restaurant_branch_workspace.sql"), /restaurant_delivery_coverage_resolve/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-tables-page.tsx"), /restaurant_table_settle/);
    assert.match(read("artifacts/login-app/src/components/customer-workspace/tabs/workspace-restaurant-orders-tab.tsx"), /restaurant_customer_orders/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /restaurant_pos_cart_set_adjustments/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /printPrompt/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /applyDeliveryDetails/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /restaurant-pos-guest-name/);
    assert.match(read("artifacts/login-app/src/lib/restaurants/restaurant-print.ts"), /restaurantPrint.deliveryDetails/);
    assert.match(read("artifacts/login-app/src/pages/dashboard/restaurants/restaurant-pos-page.tsx"), /syncLocalDraft/);
    assert.match(read("artifacts/login-app/src/lib/restaurants/restaurant-pos-drafts.ts"), /restaurant-pos-drafts:/);
  });

  it("calls only RPCs that the restaurant migrations define", () => {
    const migrations = resolve(root, "supabase/migrations");
    const sql = readdirSync(migrations)
      .filter((name) => /^5(3[3-9]|[4-8]\d)_restaurant/.test(name))
      .map((name) => readFileSync(resolve(migrations, name), "utf8"))
      .join("\n");
    const pages = "artifacts/login-app/src/pages/dashboard/restaurants";
    const called = new Set<string>();
    for (const file of readdirSync(resolve(root, pages))) {
      const source = read(`${pages}/${file}`);
      for (const match of source.matchAll(/(?:callRestaurantRpc\(|\.rpc\(|name: )\s*"(restaurant_[a-z_]+)"/g)) {
        called.add(match[1]!);
      }
    }
    for (const name of ["restaurant_pos_confirm", "restaurant_kitchen_queue", "restaurant_report_summary", "restaurant_order_receipt_payload"]) {
      assert.ok(called.has(name), `expected a call to ${name}`);
    }
    for (const name of called) {
      assert.match(sql, new RegExp(`create or replace function public\\.${name}\\s*\\(`, "i"), name);
    }
  });

  it("keeps the payment UI write-only and away from sales and SaaS billing data", () => {
    const app = "artifacts/login-app/src";
    const page = read(`${app}/pages/dashboard/settings/company/company-payments-page.tsx`);
    const api = read(`${app}/lib/restaurants/restaurant-payments-api.ts`);
    const redirect = read(`${app}/pages/dashboard/restaurants/restaurant-payments-redirect.tsx`);
    assert.doesNotMatch(page + api, /sales_orders|billing_|payment_intents/);
    assert.match(redirect, /\/workspace\?tab=payments/);
    assert.doesNotMatch(page, /account\.(api_key|hmac_secret|webhook_secret|credentials)/);
    assert.match(read(`${app}/lib/restaurants/restaurant-print.ts`), /payment\.status === "paid" \? `<div class="paid">/);
  });
});
