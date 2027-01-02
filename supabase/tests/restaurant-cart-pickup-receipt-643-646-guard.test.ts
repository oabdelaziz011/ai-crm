import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../migrations");
const sql638 = readFileSync(resolve(migrationsDir, "643_restaurant_cart_ttl_activity.sql"), "utf8");
const sql639 = readFileSync(resolve(migrationsDir, "644_restaurant_pickup_branch_selection.sql"), "utf8");
const sql640 = readFileSync(resolve(migrationsDir, "645_restaurant_order_receipt_language.sql"), "utf8");
const sql641 = readFileSync(resolve(migrationsDir, "646_restaurant_order_line_price_snapshot.sql"), "utf8");

describe("proposed restaurant migrations 643-646", () => {
  it("keeps 643, 644, and 645 unique and unapplied drafts", () => {
    const files = readdirSync(migrationsDir).filter((name) => /^\d{3}_/.test(name));
    const numbers = files.map((name) => Number(name.slice(0, 3)));
    assert.equal(numbers.filter((value) => value === 643).length, 1);
    assert.equal(numbers.filter((value) => value === 644).length, 1);
    assert.equal(numbers.filter((value) => value === 645).length, 1);
    assert.equal(numbers.filter((value) => value === 646).length, 1);
    assert.match(sql638, /Proposed only/);
    assert.match(sql639, /Proposed only/);
    assert.match(sql640, /Proposed only/);
    assert.match(sql641, /Proposed only/);
  });

  it("caps cart TTL at 60 and clamps legacy settings before the new check", () => {
    assert.match(sql638, /where cart_ttl_minutes > 60/);
    assert.match(sql638, /cart_ttl_minutes >= 1 and cart_ttl_minutes <= 60/);
    assert.match(sql638, /invalid_cart_ttl/);
    assert.match(sql638, /p_cart_ttl_minutes > 60/);
    assert.match(sql638, /restaurant_cart_effective_ttl_minutes/);
    assert.match(sql638, /v_ttl := internal\.restaurant_cart_effective_ttl_minutes\(v_company_id\)/);
  });

  it("refreshes expiry only for customer cart activity and asserts open carts on summaries", () => {
    assert.match(sql638, /restaurant\.cart_customer_activity/);
    assert.match(sql638, /tg_table_name = 'restaurant_carts'/);
    assert.match(sql638, /v_cart_id := coalesce\(new\.id, old\.id\)/);
    assert.match(sql638, /restaurant_cart_add_item/);
    assert.match(sql638, /restaurant_cart_update_item/);
    assert.match(sql638, /restaurant_cart_remove_item/);
    assert.match(sql638, /restaurant_cart_set_fulfillment/);
    assert.match(sql638, /restaurant_cart_set_guest_contact/);
    assert.match(sql638, /restaurant_social_present_summary/);
    assert.match(sql638, /restaurant_social_assert_summary/);
    assert.equal((sql638.match(/restaurant_cart_assert_open/g) ?? []).length >= 7, true);
    assert.doesNotMatch(sql638, /inventory/);
    assert.match(sql638, /revoke all on function internal\.restaurant_cart_effective_ttl_minutes/);
    assert.equal((sql638.match(/\$function\$;/g) ?? []).length, 9);
    assert.doesNotMatch(sql638, /AS \$function\$;/);
  });

  it("selects pickup branches without assigning a delivery zone", () => {
    assert.match(sql639, /restaurant_social_select_pickup_branch/);
    assert.match(sql639, /fulfillment_zone_id = null/);
    assert.match(sql639, /p_cart.fulfillment_method = 'pickup'/);
    assert.match(sql639, /pickup_enabled = true/);
    assert.match(sql639, /accepting_orders = true/);
    assert.match(sql639, /restaurant_branch_schedule_status/);
    assert.match(sql639, /status = 'abandoned'/);
    assert.match(sql639, /p_cart.delivery_zone_id is distinct from p_context.fulfillment_zone_id/);
    assert.doesNotMatch(sql639, /order by z\.sort_order/);
    assert.doesNotMatch(sql639, /limit 1/);
    assert.match(sql639, /grant execute on function public\.restaurant_social_select_pickup_branch/);
  });

  it("freezes receipt language on the order and keeps historical rows unchanged until applied", () => {
    assert.match(sql640, /add column if not exists receipt_language text/);
    assert.match(sql640, /receipt_language in \('ar', 'en', 'de'\)/);
    assert.match(sql640, /old\.receipt_language :=|new\.receipt_language := old\.receipt_language/);
    assert.match(sql640, /v_language := 'en'/);
    assert.doesNotMatch(sql640, /update public\.restaurant_orders/);
  });

  it("freezes confirmed line prices without rewriting historical order items", () => {
    assert.match(sql641, /original_unit_price numeric/);
    assert.match(sql641, /discount_amount numeric/);
    assert.match(sql641, /catalog_offer_original_for_regular/);
    assert.match(sql641, /original_unit_price/);
    assert.match(sql641, /restaurant_order_item_freeze_price_snapshot/);
    assert.doesNotMatch(sql641, /update public\.restaurant_order_items/);
    assert.match(sql641, /revoke all on function internal\.restaurant_price_line/);
  });

  it("keeps 643 through 646 sequentially dependent only by number and preserves payment-module checks", () => {
    assert.match(sql638, /restaurant_cart_assert_open/);
    assert.match(sql639, /internal\.restaurant_cart_assert_open\(v_cart\)/);
    assert.match(sql639, /restaurant_branch_schedule_status/);
    assert.match(sql641, /company_payment_module_enabled/);
    assert.match(sql641, /catalog_offer_selling_price/);
    assert.match(sql641, /variant_snapshot/);
    assert.match(sql641, /modifiers_snapshot/);
    assert.doesNotMatch(sql638, /646_/);
    assert.doesNotMatch(sql639, /646_/);
    assert.doesNotMatch(sql640, /restaurant_order_confirm_core/);
  });
});
