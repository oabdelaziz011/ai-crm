import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const COMPANY = "2d27f7fb-c15e-4d60-84e9-1793f36f2172";
const CAIRO = "1c6b7910-705a-451b-85e1-e1daef10aa34";
const SAUDI = "a1f15301-ffdf-4e8c-a4ff-eaf5558a98d2";
const BURGER = "d12dd78c-2dbc-47e8-81d9-f4e995aff7aa";
const PUMPKIN = "f5e90d1f-2178-4b59-bba3-6cadd7c13662";

const here = dirname(fileURLToPath(import.meta.url));
const migration = readFileSync(resolve(here, "../migrations/640_restaurant_menu_item_stored_currency.sql"), "utf8");

function sql(query: string): string {
  return execFileSync(
    "docker",
    ["exec", "supabase_db_project", "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", query],
    { encoding: "utf8" },
  ).trim();
}

function posMenu(branchId: string): string {
  return sql(`
    begin;
    select set_config('request.jwt.claim.role', 'service_role', true);
    select public.restaurant_pos_menu('${COMPANY}'::uuid, '${branchId}'::uuid, 'en')::text;
    rollback;
  `).split(/\r?\n/).find((line) => line.startsWith("{")) ?? "";
}

describe("restaurant menu item stored currency", () => {
  it("keeps 640 presentation-only and patches POS, website, and social menus", () => {
    assert.match(migration, /restaurant_menu_item_currency/);
    assert.match(migration, /restaurant_pos_menu/);
    assert.match(migration, /website_public_restaurant_menu/);
    assert.match(migration, /restaurant_social_menu/);
    assert.doesNotMatch(migration, /update\s+public\.catalog_products/i);
    assert.doesNotMatch(migration, /update\s+public\.restaurant_branch_settings/i);
    assert.doesNotMatch(migration, /update\s+public\.restaurant_orders/i);
    assert.doesNotMatch(migration, /base_price\s*=/);
  });

  it("keeps stored SAR, EUR, and EGP item currencies when Cairo or Saudi is the fallback", () => {
    assert.equal(sql(`select internal.restaurant_menu_item_currency('SAR', 'EGP')`), "SAR");
    assert.equal(sql(`select internal.restaurant_menu_item_currency('EUR', 'EGP')`), "EUR");
    assert.equal(sql(`select internal.restaurant_menu_item_currency('EGP', 'EGP')`), "EGP");
    assert.equal(sql(`select internal.restaurant_menu_item_currency('EUR', 'SAR')`), "EUR");
    assert.equal(sql(`select internal.restaurant_menu_item_currency('EGP', 'SAR')`), "EGP");
    assert.equal(sql(`select internal.restaurant_menu_item_currency('', 'EGP')`), "EGP");
    assert.notEqual(sql(`select internal.restaurant_menu_item_currency('SAR', 'EGP')`), "USD");
  });

  it("returns SAR for the published burger on Cairo and Saudi POS menus without changing 50.00", () => {
    const cairo = JSON.parse(posMenu(CAIRO)) as {
      currency: string;
      taxPercent: number;
      items: Array<{ id: string; name: string; price: number; currency: string; variants: Array<{ options: Array<{ name: string; priceDelta: number }> }>; modifiers: Array<{ options: Array<{ name: string; price: number }> }> }>;
    };
    const saudi = JSON.parse(posMenu(SAUDI)) as typeof cairo;
    const cairoBurger = cairo.items.find((item) => item.id === BURGER);
    const saudiBurger = saudi.items.find((item) => item.id === BURGER);
    assert.equal(cairo.currency, "EGP");
    assert.equal(saudi.currency, "SAR");
    assert.equal(cairoBurger?.currency, "SAR");
    assert.equal(saudiBurger?.currency, "SAR");
    assert.equal(cairoBurger?.price, 50);
    assert.equal(saudiBurger?.price, 50);
    assert.equal(cairo.taxPercent, 14);
    assert.equal(saudi.taxPercent, 14);
    assert.equal(cairoBurger?.variants[0]?.options.find((option) => option.name === "Large")?.priceDelta, 15);
    assert.equal(cairoBurger?.modifiers[0]?.options.find((option) => option.name === "جبنه")?.price, 10);
    assert.equal(cairo.items.every((item) => item.currency === "SAR"), true);
  });

  it("leaves unpublished website menu unpublished and keeps stored catalog currencies", () => {
    assert.equal(sql(`select public.website_public_restaurant_menu('valueor', 'en', '${CAIRO}'::uuid) is null`), "t");
    assert.equal(sql(`select currency || ',' || base_price::text from public.catalog_products where id = '${BURGER}'`), "SAR,50.00");
    assert.equal(sql(`select currency || ',' || base_price::text from public.catalog_products where id = '${PUMPKIN}'`), "EUR,7.50");
    assert.equal(
      sql(`select count(*) from public.catalog_products where company_id = '${COMPANY}' and deleted_at is null and product_type is distinct from 'restaurant_menu' and currency = 'EGP' and base_price = 300`),
      "2",
    );
    assert.equal(
      sql(`select pg_get_functiondef('internal.restaurant_price_line(uuid,uuid,uuid,uuid,uuid[],integer,text,uuid,text,text,integer)'::regprocedure) like '%selected branch currency is authoritative%'`),
      "t",
    );
  });
});
